import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let child;
let port;
let tempRoot;
let staticDir;
let templateDir;

function wait(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function openSocket() {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/lan`);
        const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 3000);
        socket.once('open', () => {
            clearTimeout(timer);
            resolve(socket);
        });
        socket.once('error', error => {
            clearTimeout(timer);
            reject(error);
        });
    });
}

function nextMessage(socket, predicate, timeoutMs = 3000) {
    return new Promise((resolve, reject) => {
        const finish = (callback, value) => {
            clearTimeout(timer);
            socket.off('message', onMessage);
            socket.off('close', onClose);
            callback(value);
        };
        const onMessage = raw => {
            let message;
            try {
                message = JSON.parse(String(raw));
            } catch {
                return;
            }
            if (predicate(message)) finish(resolve, message);
        };
        const onClose = () => finish(reject, new Error('Socket closed before expected message'));
        const timer = setTimeout(() => finish(reject, new Error('Message timeout')), timeoutMs);
        socket.on('message', onMessage);
        socket.once('close', onClose);
    });
}

function send(socket, message) {
    socket.send(JSON.stringify(message));
}

function closeSocket(socket) {
    return new Promise(resolve => {
        if (!socket || socket.readyState === WebSocket.CLOSED) {
            resolve();
            return;
        }
        socket.once('close', resolve);
        socket.close();
    });
}

before(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'treegrow-lan-server-'));
    staticDir = path.join(tempRoot, 'static');
    templateDir = path.join(tempRoot, 'templates');
    await mkdir(staticDir);
    await mkdir(templateDir);
    await writeFile(path.join(templateDir, 'index.html'), '<!doctype html><title>LAN test</title>');
    await writeFile(path.join(staticDir, 'asset.js'), 'console.log("asset");');
    await writeFile(path.join(tempRoot, 'secret.txt'), 'secret');

    child = spawn(process.execPath, ['server.js', '0'], {
        cwd: ROOT,
        env: {
            ...process.env,
            HOST: '127.0.0.1',
            PORT: '0',
            STATIC_DIR: staticDir,
            TEMPLATE_DIR: templateDir
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server start timeout: ${output}`)), 5000);
        child.stdout.on('data', chunk => {
            output += String(chunk);
            const match = output.match(/http:\/\/localhost:(\d+)/);
            if (!match) return;
            clearTimeout(timer);
            resolve(Number(match[1]));
        });
        child.stderr.on('data', chunk => { output += String(chunk); });
        child.once('exit', code => {
            clearTimeout(timer);
            reject(new Error(`Server exited with ${code}: ${output}`));
        });
    });
});

after(async () => {
    if (child && !child.killed) child.kill();
    await wait(100);
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
});

test('public rooms are listed, joinable, and update when players leave', async () => {
    const lobby = await openSocket();
    const initialList = nextMessage(lobby, message => message.type === 'room-list');
    assert.deepEqual((await initialList).rooms, []);

    const host = await openSocket();
    const createdPromise = nextMessage(host, message => message.type === 'room-created');
    const publicListPromise = nextMessage(lobby, message =>
        message.type === 'room-list' && message.rooms.some(room => room.name === '公开测试房'));
    send(host, { type: 'create-room', visibility: 'public', name: '公开测试房' });
    const created = await createdPromise;
    assert.equal(created.visibility, 'public');
    assert.equal(created.maxPlayers, 2);
    const publicList = await publicListPromise;
    const listed = publicList.rooms.find(room => room.name === '公开测试房');
    assert.equal(listed.roomCode, created.roomCode);
    assert.equal(listed.status, 'waiting');
    assert.equal(listed.playerCount, 1);

    const guest = await openSocket();
    const joinedPromise = nextMessage(guest, message => message.type === 'room-joined');
    const peerPromise = nextMessage(host, message => message.type === 'peer-joined');
    const fullListPromise = nextMessage(lobby, message =>
        message.type === 'room-list' &&
        message.rooms.some(room => room.roomCode === created.roomCode && room.status === 'full'));
    send(guest, { type: 'join-room', roomCode: created.roomCode });
    const joined = await joinedPromise;
    assert.equal(joined.roomCode, created.roomCode);
    await peerPromise;
    const fullList = await fullListPromise;
    assert.equal(fullList.rooms.find(room => room.roomCode === created.roomCode).playerCount, 2);

    const relayPromise = nextMessage(host, message => message.type === 'relay' && message.from === 'blue');
    send(guest, { type: 'relay', payload: { kind: 'test' } });
    assert.deepEqual((await relayPromise).payload, { kind: 'test' });

    const peerLeftPromise = nextMessage(host, message => message.type === 'peer-left');
    const waitingListPromise = nextMessage(lobby, message =>
        message.type === 'room-list' &&
        message.rooms.some(room => room.roomCode === created.roomCode && room.status === 'waiting'));
    await closeSocket(guest);
    await peerLeftPromise;
    assert.equal((await waitingListPromise).rooms.find(room => room.roomCode === created.roomCode).playerCount, 1);

    const emptyListPromise = nextMessage(lobby, message =>
        message.type === 'room-list' && !message.rooms.some(room => room.roomCode === created.roomCode));
    await closeSocket(host);
    await emptyListPromise;
    await closeSocket(lobby);
});

test('private rooms are hidden from lists but remain joinable by code', async () => {
    const lobby = await openSocket();
    const host = await openSocket();
    const createdPromise = nextMessage(host, message => message.type === 'room-created');
    send(host, { type: 'create-room', visibility: 'private', name: '私有测试房' });
    const created = await createdPromise;
    assert.equal(created.visibility, 'private');

    const listPromise = nextMessage(lobby, message => message.type === 'room-list');
    send(lobby, { type: 'list-rooms' });
    const list = await listPromise;
    assert.equal(list.rooms.some(room => room.roomCode === created.roomCode), false);
    assert.equal(list.rooms.some(room => room.name === '私有测试房'), false);

    const guest = await openSocket();
    const joinedPromise = nextMessage(guest, message => message.type === 'room-joined');
    send(guest, { type: 'join-room', roomCode: created.roomCode });
    assert.equal((await joinedPromise).roomCode, created.roomCode);

    await closeSocket(guest);
    await closeSocket(host);
    await closeSocket(lobby);
});

test('host can add AI seats, reserve sides for guests, and start without a second human', async () => {
    const host = await openSocket();
    const createdPromise = nextMessage(host, message => message.type === 'room-created');
    send(host, { type: 'create-room', visibility: 'private', name: 'AI 测试房', maxPlayers: 4 });
    const created = await createdPromise;
    assert.deepEqual(created.aiSides, []);

    const statePromise = nextMessage(host, message =>
        message.type === 'room-state' && message.aiSides.includes('blue'));
    send(host, { type: 'add-ai', side: 'blue' });
    const state = await statePromise;
    assert.deepEqual(state.aiSides, ['blue']);

    const guest = await openSocket();
    const joinedPromise = nextMessage(guest, message => message.type === 'room-joined');
    send(guest, { type: 'join-room', roomCode: created.roomCode });
    const joined = await joinedPromise;
    assert.equal(joined.side, 'green');
    assert.deepEqual(joined.aiSides, ['blue']);

    const startedPromise = nextMessage(host, message => message.type === 'room-started');
    send(host, { type: 'start-room' });
    const started = await startedPromise;
    assert.deepEqual(started.aiSides, ['blue']);
    assert.deepEqual(started.seats.map(seat => seat.side).sort(), ['green', 'red']);

    await closeSocket(guest);
    await closeSocket(host);
});

test('host can start a room with only AI opponents', async () => {
    const host = await openSocket();
    const createdPromise = nextMessage(host, message => message.type === 'room-created');
    send(host, { type: 'create-room', visibility: 'private', name: '单人 AI 房', maxPlayers: 2 });
    const created = await createdPromise;

    const statePromise = nextMessage(host, message =>
        message.type === 'room-state' && message.aiSides.includes('blue'));
    send(host, { type: 'add-ai' });
    await statePromise;

    const startedPromise = nextMessage(host, message => message.type === 'room-started');
    send(host, { type: 'start-room' });
    const started = await startedPromise;
    assert.deepEqual(started.aiSides, ['blue']);
    assert.deepEqual(started.seats.map(seat => seat.side), ['red']);

    await closeSocket(host);
});

test('host can add and remove AI seats during an active match', async () => {
    const host = await openSocket();
    const createdPromise = nextMessage(host, message => message.type === 'room-created');
    send(host, { type: 'create-room', visibility: 'private', name: '动态 AI 房', maxPlayers: 4 });
    const created = await createdPromise;

    const blueStatePromise = nextMessage(host, message =>
        message.type === 'room-state' && message.aiSides.includes('blue'));
    send(host, { type: 'add-ai', side: 'blue' });
    await blueStatePromise;

    const startedPromise = nextMessage(host, message => message.type === 'room-started');
    send(host, { type: 'start-room' });
    const started = await startedPromise;
    assert.equal(started.started, true);

    const greenStatePromise = nextMessage(host, message =>
        message.type === 'room-state' && message.aiSides.includes('green'));
    send(host, { type: 'add-ai', side: 'green' });
    const withGreen = await greenStatePromise;
    assert.deepEqual(withGreen.aiSides.sort(), ['blue', 'green']);

    const withoutGreenPromise = nextMessage(host, message =>
        message.type === 'room-state' && !message.aiSides.includes('green'));
    send(host, { type: 'remove-ai', side: 'green' });
    const withoutGreen = await withoutGreenPromise;
    assert.deepEqual(withoutGreen.aiSides, ['blue']);

    const errorPromise = nextMessage(host, message => message.type === 'error');
    send(host, { type: 'remove-ai', side: 'blue' });
    assert.match((await errorPromise).message, /至少需要保留两名/);

    await closeSocket(host);
    assert.ok(created.roomCode);
});

test('static files are served with a path traversal guard', async () => {
    const root = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /LAN test/);

    const asset = await fetch(`http://127.0.0.1:${port}/static/asset.js`);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type') || '', /javascript/);

    const head = await fetch(`http://127.0.0.1:${port}/static/asset.js`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.ok(Number(head.headers.get('content-length')) > 0);
    assert.equal(await head.text(), '');

    const missingAsset = await fetch(`http://127.0.0.1:${port}/static/missing.js`);
    assert.equal(missingAsset.status, 404);

    const fallback = await fetch(`http://127.0.0.1:${port}/missing-route`);
    assert.equal(fallback.status, 200);
    assert.match(await fallback.text(), /LAN test/);

    const traversal = await fetch(`http://127.0.0.1:${port}/%2e%2e%2fsecret.txt`);
    assert.equal(traversal.status, 403);

    const post = await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' });
    assert.equal(post.status, 405);
});
