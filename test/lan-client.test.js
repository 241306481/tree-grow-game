import test from 'node:test';
import assert from 'node:assert/strict';
import { LanClient } from '../static/js/network/LanClient.js';

class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;
    static instances = [];

    constructor(url) {
        this.url = url;
        this.readyState = FakeSocket.CONNECTING;
        this.listeners = new Map();
        this.sent = [];
        FakeSocket.instances.push(this);
    }

    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }

    emit(type, event = {}) {
        for (const listener of this.listeners.get(type) || []) listener(event);
    }

    open() {
        this.readyState = FakeSocket.OPEN;
        this.emit('open');
    }

    receive(message) {
        this.emit('message', { data: JSON.stringify(message) });
    }

    send(raw) {
        this.sent.push(JSON.parse(raw));
    }

    close() {
        this.readyState = FakeSocket.CLOSED;
        this.emit('close');
    }
}

function setup() {
    FakeSocket.instances = [];
    const events = { created: [], joined: [], peer: [], left: [], rooms: [], closedRooms: [], relay: [], errors: [], closed: [] };
    const client = new LanClient({
        WebSocketImpl: FakeSocket,
        onRoomCreated: message => events.created.push(message),
        onRoomJoined: message => events.joined.push(message),
        onPeerJoined: () => events.peer.push('joined'),
        onPeerLeft: message => events.left.push(message),
        onRoomList: rooms => events.rooms.push(rooms),
        onRoomClosed: message => events.closedRooms.push(message),
        onRelay: (from, payload) => events.relay.push({ from, payload }),
        onError: message => events.errors.push(message),
        onClose: wasInRoom => events.closed.push(wasInRoom)
    });
    return { client, events };
}

test('LAN client queues room creation until the socket opens', () => {
    const { client, events } = setup();
    client.createRoom();
    const socket = FakeSocket.instances[0];
    assert.equal(socket.url, 'ws://localhost/lan');
    assert.deepEqual(socket.sent, []);
    socket.open();
    assert.deepEqual(socket.sent, [{ type: 'create-room', visibility: 'private', name: '' }]);
    socket.receive({ type: 'room-created', roomCode: 'ABCDE', side: 'red' });
    assert.equal(client.role, 'host');
    assert.equal(client.side, 'red');
    assert.equal(client.roomCode, 'ABCDE');
    assert.deepEqual(events.created, [{ type: 'room-created', roomCode: 'ABCDE', side: 'red' }]);
});

test('LAN client joins a room and relays actions to the host', () => {
    const { client, events } = setup();
    client.joinRoom('abcde');
    const socket = FakeSocket.instances[0];
    socket.open();
    assert.deepEqual(socket.sent, [{ type: 'join-room', roomCode: 'ABCDE' }]);
    socket.receive({ type: 'room-joined', roomCode: 'ABCDE', side: 'blue' });
    assert.equal(client.role, 'guest');
    assert.equal(client.side, 'blue');
    client.relay({ kind: 'base', areaId: 7 });
    assert.deepEqual(socket.sent.at(-1), { type: 'relay', payload: { kind: 'base', areaId: 7 } });
    socket.receive({ type: 'relay', from: 'red', payload: { kind: 'state' } });
    assert.deepEqual(events.relay.at(-1), { from: 'red', payload: { kind: 'state' } });
    socket.receive({ type: 'peer-left', message: '房主已离开房间。' });
    assert.deepEqual(events.left, ['房主已离开房间。']);
});

test('LAN client rejects blank room codes and reports server errors', () => {
    const { client, events } = setup();
    client.joinRoom('  ');
    assert.deepEqual(events.errors, ['请输入房间号。']);
    client.createRoom();
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.receive({ type: 'error', message: '房间已满。' });
    assert.deepEqual(events.errors.at(-1), '房间已满。');
});

test('LAN client requests and receives public room lists', () => {
    const { client, events } = setup();
    client.requestRoomList();
    const socket = FakeSocket.instances[0];
    socket.open();
    assert.deepEqual(socket.sent, [{ type: 'list-rooms' }]);
    const rooms = [{ roomCode: 'ABCDE', name: '公开房', playerCount: 1, maxPlayers: 2, status: 'waiting' }];
    socket.receive({ type: 'room-list', rooms });
    assert.deepEqual(client.rooms, rooms);
    assert.deepEqual(events.rooms, [rooms]);
    socket.receive({ type: 'room-closed', roomCode: 'ABCDE', message: '房间等待超时，已关闭。' });
    assert.equal(client.roomCode, null);
    assert.deepEqual(events.closedRooms, [{ type: 'room-closed', roomCode: 'ABCDE', message: '房间等待超时，已关闭。' }]);
});

test('LAN client sends public visibility and sanitized room name', () => {
    const { client } = setup();
    client.createRoom({ visibility: 'public', name: '  好友房  ' });
    const socket = FakeSocket.instances[0];
    socket.open();
    assert.deepEqual(socket.sent, [{ type: 'create-room', visibility: 'public', name: '好友房' }]);
});

test('LAN client tracks host-managed AI seats and sends add/remove controls', () => {
    const { client } = setup();
    client.createRoom({ maxPlayers: 4 });
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.receive({ type: 'room-created', roomCode: 'ABCDE', side: 'red', seats: ['red'], aiSides: [] });
    assert.deepEqual(client.aiSides, []);
    client.addAi('blue');
    assert.deepEqual(socket.sent.at(-1), { type: 'add-ai', side: 'blue' });
    socket.receive({
        type: 'room-state',
        roomCode: 'ABCDE',
        maxPlayers: 4,
        seats: [{ side: 'red', host: true }],
        aiSides: ['blue']
    });
    assert.deepEqual(client.aiSides, ['blue']);
    client.removeAi('blue');
    assert.deepEqual(socket.sent.at(-1), { type: 'remove-ai', side: 'blue' });
});

test('LAN client clears room state and notifies on unexpected close', () => {
    const { client, events } = setup();
    client.createRoom();
    const socket = FakeSocket.instances[0];
    socket.open();
    socket.receive({ type: 'room-created', roomCode: 'ABCDE', side: 'red' });
    socket.close();
    assert.equal(client.roomCode, null);
    assert.equal(client.role, null);
    assert.deepEqual(events.closed, [true]);
});
