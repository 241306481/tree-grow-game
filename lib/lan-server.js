import { randomInt } from 'node:crypto';
import { WebSocketServer } from 'ws';

let wss = null;
const rooms = new Map();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WAITING_ROOM_TTL_MS = 30 * 60 * 1000;
const PLAYER_IDS = ['red', 'blue', 'green', 'gold', 'purple', 'cyan', 'orange', 'pink'];
const MAX_PLAYERS = PLAYER_IDS.length;

function randomRoomCode() {
    for (let attempt = 0; attempt < 100; attempt++) {
        let code = '';
        for (let index = 0; index < 5; index++) {
            code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
        }
        if (!rooms.has(code)) return code;
    }
    throw new Error('无法生成房间号');
}

function cleanRoomName(value) {
    const name = String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 24);
    return name || '未命名房间';
}

function publicRoomSummaries() {
    return [...rooms.values()]
        .filter(room => room.visibility === 'public')
        .sort((left, right) => right.createdAt - left.createdAt)
        .map(room => {
            const playerCount = room.seats.size + room.aiSides.size;
            return {
                roomCode: room.code,
                name: room.name,
                playerCount,
                maxPlayers: room.maxPlayers,
                status: playerCount >= room.maxPlayers ? 'full' : 'waiting',
                started: !!room.started,
                createdAt: room.createdAt
            };
        });
}

function broadcastRoomList() {
    const message = JSON.stringify({ type: 'room-list', rooms: publicRoomSummaries() });
    for (const socket of wss.clients) {
        if (!socket.roomCode && socket.readyState === socket.OPEN) socket.send(message);
    }
}

function send(socket, message) {
    if (socket && socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(message));
    }
}

function seatOf(room, socket) {
    if (!room) return null;
    for (const [side, occupant] of room.seats) {
        if (occupant === socket) return side;
    }
    return null;
}

function occupiedSideSet(room) {
    return new Set([...room.seats.keys(), ...room.aiSides]);
}

function occupiedSeatCount(room) {
    return room.seats.size + room.aiSides.size;
}

function firstAvailableSide(room) {
    return PLAYER_IDS.find(id => !room.seats.has(id) && !room.aiSides.has(id)) || null;
}

function roomState(room) {
    return {
        roomCode: room.code,
        name: room.name,
        visibility: room.visibility,
        maxPlayers: room.maxPlayers,
        started: !!room.started,
        seats: [...room.seats.entries()].map(([side, socket]) => ({
            side,
            host: room.host === socket
        })),
        aiSides: [...room.aiSides]
    };
}

function broadcastRoomState(room) {
    const state = roomState(room);
    for (const [side, socket] of room.seats) send(socket, { type: 'room-state', ...state, side });
}

function leaveRoom(socket, notifyPeer = true) {
    const code = socket.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    socket.roomCode = null;
    if (!room) return;
    const side = seatOf(room, socket);
    room.seats.delete(side);
    if (socket === room.host) {
        for (const [otherSide, peer] of room.seats) {
            peer.roomCode = null;
            if (notifyPeer) send(peer, { type: 'peer-left', side: otherSide, message: '房主已离开房间，房间已关闭。' });
        }
        rooms.delete(code);
    } else {
        room.lastActivityAt = Date.now();
        if (notifyPeer && room.host) {
            send(room.host, { type: 'peer-left', side, message: '一名玩家已离开房间。' });
        }
        if (notifyPeer) broadcastRoomState(room);
    }
    if (notifyPeer) send(socket, { type: 'room-left' });
    broadcastRoomList();
}

function handleConnection(socket) {
    socket.isAlive = true;
    socket.on('pong', () => { socket.isAlive = true; });
    send(socket, { type: 'room-list', rooms: publicRoomSummaries() });

    socket.on('message', (raw) => {
        let message;
        try {
            message = JSON.parse(String(raw));
        } catch {
            send(socket, { type: 'error', message: '消息格式无效。' });
            return;
        }
        if (!message || typeof message.type !== 'string') {
            send(socket, { type: 'error', message: '消息缺少类型。' });
            return;
        }

        if (message.type === 'create-room') {
            leaveRoom(socket);
            const roomCode = randomRoomCode();
            const visibility = message.visibility === 'public' ? 'public' : 'private';
            const now = Date.now();
            const requestedMax = Number(message.maxPlayers);
            const maxPlayers = Number.isInteger(requestedMax)
                ? Math.max(2, Math.min(MAX_PLAYERS, requestedMax))
                : 2;
            const room = {
                code: roomCode,
                host: socket,
                seats: new Map([['red', socket]]),
                aiSides: new Set(),
                visibility,
                name: cleanRoomName(message.name),
                maxPlayers,
                started: false,
                createdAt: now,
                lastActivityAt: now
            };
            rooms.set(roomCode, room);
            socket.roomCode = roomCode;
            send(socket, {
                type: 'room-created',
                roomCode,
                side: 'red',
                visibility,
                name: room.name,
                maxPlayers: room.maxPlayers,
                seats: ['red'],
                aiSides: []
            });
            broadcastRoomList();
            return;
        }

        if (message.type === 'join-room') {
            const roomCode = String(message.roomCode || '').trim().toUpperCase();
            const room = rooms.get(roomCode);
            if (!room) {
                send(socket, { type: 'error', message: '房间不存在或已关闭。' });
                return;
            }
            if (seatOf(room, socket)) {
                send(socket, { type: 'error', message: '你已经在房间中。' });
                return;
            }
            if (room.started) {
                send(socket, { type: 'error', message: '对局已经开始。' });
                return;
            }
            const side = firstAvailableSide(room);
            if (!side || occupiedSeatCount(room) >= room.maxPlayers) {
                send(socket, { type: 'error', message: '房间已满。' });
                return;
            }
            leaveRoom(socket);
            room.seats.set(side, socket);
            room.lastActivityAt = Date.now();
            socket.roomCode = roomCode;
            send(socket, {
                type: 'room-joined',
                roomCode,
                side,
                visibility: room.visibility,
                name: room.name,
                maxPlayers: room.maxPlayers,
                seats: [...room.seats.keys()],
                aiSides: [...room.aiSides]
            });
            send(room.host, {
                type: 'peer-joined',
                side,
                seats: [...room.seats.keys()],
                aiSides: [...room.aiSides],
                maxPlayers: room.maxPlayers
            });
            broadcastRoomState(room);
            broadcastRoomList();
            return;
        }

        if (message.type === 'add-ai') {
            const room = rooms.get(socket.roomCode);
            if (!room || room.host !== socket) {
                send(socket, { type: 'error', message: '只有房主可以添加 AI。' });
                return;
            }
            const requestedSide = PLAYER_IDS.includes(message.side) ? message.side : null;
            const side = requestedSide && !occupiedSideSet(room).has(requestedSide)
                ? requestedSide
                : firstAvailableSide(room);
            if (!side) {
                send(socket, { type: 'error', message: '没有可添加 AI 的空位。' });
                return;
            }
            if (occupiedSeatCount(room) >= room.maxPlayers) {
                send(socket, { type: 'error', message: '房间已满，无法添加 AI。' });
                return;
            }
            room.aiSides.add(side);
            room.lastActivityAt = Date.now();
            broadcastRoomState(room);
            broadcastRoomList();
            return;
        }

        if (message.type === 'remove-ai') {
            const room = rooms.get(socket.roomCode);
            if (!room || room.host !== socket) {
                send(socket, { type: 'error', message: '只有房主可以移除 AI。' });
                return;
            }
            if (room.started && occupiedSeatCount(room) <= 2) {
                send(socket, { type: 'error', message: '至少需要保留两名玩家或 AI 席位。' });
                return;
            }
            const side = PLAYER_IDS.includes(message.side)
                ? message.side
                : [...room.aiSides].pop();
            if (!side || !room.aiSides.delete(side)) {
                send(socket, { type: 'error', message: '没有可移除的 AI 席位。' });
                return;
            }
            room.lastActivityAt = Date.now();
            broadcastRoomState(room);
            broadcastRoomList();
            return;
        }

        if (message.type === 'start-room') {
            const room = rooms.get(socket.roomCode);
            if (!room || room.host !== socket) {
                send(socket, { type: 'error', message: '只有房主可以开始对局。' });
                return;
            }
            if (occupiedSeatCount(room) < 2) {
                send(socket, { type: 'error', message: '至少需要两名玩家或 AI 席位。' });
                return;
            }
            room.started = true;
            room.lastActivityAt = Date.now();
            const state = roomState(room);
            for (const [side, peer] of room.seats) {
                send(peer, { type: 'room-started', ...state, side });
            }
            broadcastRoomList();
            return;
        }

        if (message.type === 'leave-room') {
            leaveRoom(socket);
            return;
        }

        if (message.type === 'list-rooms') {
            send(socket, { type: 'room-list', rooms: publicRoomSummaries() });
            return;
        }

        if (message.type === 'relay') {
            const room = rooms.get(socket.roomCode);
            if (!room) {
                send(socket, { type: 'error', message: '尚未加入房间。' });
                return;
            }
            const from = seatOf(room, socket);
            if (!from || !room.host) {
                send(socket, { type: 'error', message: '尚未加入房间。' });
                return;
            }
            room.lastActivityAt = Date.now();
            if (socket === room.host) {
                for (const [side, peer] of room.seats) {
                    if (peer !== socket) send(peer, { type: 'relay', from, payload: message.payload });
                }
            } else {
                send(room.host, { type: 'relay', from, payload: message.payload });
            }
            return;
        }

        send(socket, { type: 'error', message: `未知消息类型：${message.type}` });
    });

    socket.on('close', () => leaveRoom(socket));
    socket.on('error', () => leaveRoom(socket));
}

export function setupLanServer(server, { path = '/lan' } = {}) {
    if (wss) throw new Error('LAN server already initialized');
    wss = new WebSocketServer({ server, path });
    wss.on('connection', handleConnection);

    const heartbeat = setInterval(() => {
        for (const socket of wss.clients) {
            if (!socket.isAlive) {
                socket.terminate();
                continue;
            }
            socket.isAlive = false;
            socket.ping();
        }
    }, 30000);
    wss.on('close', () => clearInterval(heartbeat));

    const roomCleanup = setInterval(() => {
        const cutoff = Date.now() - WAITING_ROOM_TTL_MS;
        let changed = false;
        for (const [code, room] of rooms) {
            if (room.seats.size > 1 || room.started || room.lastActivityAt > cutoff) continue;
            if (room.host) {
                room.host.roomCode = null;
                send(room.host, { type: 'room-closed', roomCode: code, message: '房间等待超时，已关闭。' });
            }
            rooms.delete(code);
            changed = true;
        }
        if (changed) broadcastRoomList();
    }, 60 * 1000);
    wss.on('close', () => clearInterval(roomCleanup));

    return wss;
}
