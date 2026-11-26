import { PLAYER_IDS } from '../game/PlayerConfig.js';

const normalizeSide = side => PLAYER_IDS.includes(side) ? side : 'red';

export class LanClient {
    constructor(options = {}) {
        this.WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
        const protocol = globalThis.location?.protocol === 'https:' ? 'wss:' : 'ws:';
        this.url = options.url || `${protocol}//${globalThis.location?.host || 'localhost'}/lan`;
        this.socket = null;
        this.pending = [];
        this.role = null;
        this.side = null;
        this.roomCode = null;
        this.rooms = [];
        this.maxPlayers = 2;
        this.seats = [];
        this.aiSides = [];
        this.handlers = {
            status: options.onStatus || (() => {}),
            roomCreated: options.onRoomCreated || (() => {}),
            roomJoined: options.onRoomJoined || (() => {}),
            roomState: options.onRoomState || (() => {}),
            roomStarted: options.onRoomStarted || (() => {}),
            peerJoined: options.onPeerJoined || (() => {}),
            peerLeft: options.onPeerLeft || (() => {}),
            roomList: options.onRoomList || (() => {}),
            roomClosed: options.onRoomClosed || (() => {}),
            relay: options.onRelay || (() => {}),
            error: options.onError || (() => {}),
            close: options.onClose || (() => {})
        };
    }

    connect() {
        if (!this.WebSocketImpl) {
            this.handlers.error('当前浏览器不支持 WebSocket。');
            return;
        }
        if (this.socket && (this.socket.readyState === this.WebSocketImpl.OPEN || this.socket.readyState === this.WebSocketImpl.CONNECTING)) {
            return;
        }
        this.handlers.status('正在连接局域网房间…', 'info');
        const socket = new this.WebSocketImpl(this.url);
        this.socket = socket;
        socket.addEventListener('open', () => {
            if (this.socket !== socket) return;
            this.handlers.status('已连接局域网服务。', 'success');
            for (const message of this.pending.splice(0)) {
                socket.send(JSON.stringify(message));
            }
        });
        socket.addEventListener('message', (event) => this.handleMessage(event.data));
        socket.addEventListener('error', () => {
            if (this.socket === socket) this.handlers.status('局域网连接失败，请确认服务已启动。', 'error');
        });
        socket.addEventListener('close', () => {
            if (this.socket !== socket) return;
            this.socket = null;
            this.pending = [];
            const wasInRoom = Boolean(this.roomCode);
            this.roomCode = null;
            this.role = null;
            this.side = null;
            this.rooms = [];
            this.seats = [];
            this.aiSides = [];
            this.maxPlayers = 2;
            this.handlers.close(wasInRoom);
        });
    }

    handleMessage(raw) {
        let message;
        try {
            message = JSON.parse(raw);
        } catch {
            this.handlers.error('收到无法解析的局域网消息。');
            return;
        }
        if (!message || typeof message.type !== 'string') return;
        switch (message.type) {
            case 'room-created':
                this.role = 'host';
                this.side = normalizeSide(message.side);
                this.roomCode = message.roomCode;
                this.maxPlayers = Number(message.maxPlayers) || 2;
                this.seats = Array.isArray(message.seats) ? message.seats : [this.side];
                this.aiSides = Array.isArray(message.aiSides) ? message.aiSides : [];
                this.handlers.roomCreated(message);
                break;
            case 'room-joined':
                this.role = 'guest';
                this.side = normalizeSide(message.side);
                this.roomCode = message.roomCode;
                this.maxPlayers = Number(message.maxPlayers) || 2;
                this.seats = Array.isArray(message.seats) ? message.seats : [this.side];
                this.aiSides = Array.isArray(message.aiSides) ? message.aiSides : [];
                this.handlers.roomJoined(message);
                break;
            case 'room-state':
                this.maxPlayers = Number(message.maxPlayers) || this.maxPlayers;
                this.seats = Array.isArray(message.seats) ? message.seats.map(seat => seat.side) : this.seats;
                this.aiSides = Array.isArray(message.aiSides) ? message.aiSides : this.aiSides;
                this.handlers.roomState(message);
                break;
            case 'room-started':
                this.maxPlayers = Number(message.maxPlayers) || this.maxPlayers;
                this.seats = Array.isArray(message.seats) ? message.seats.map(seat => seat.side) : this.seats;
                this.aiSides = Array.isArray(message.aiSides) ? message.aiSides : this.aiSides;
                this.handlers.roomStarted(message);
                break;
            case 'peer-joined':
                this.handlers.peerJoined(message);
                break;
            case 'peer-left':
                this.handlers.peerLeft(message.message || '对方已离开房间。', message.side ?? null);
                break;
            case 'room-list':
                this.rooms = Array.isArray(message.rooms) ? message.rooms : [];
                this.handlers.roomList(this.rooms);
                break;
            case 'room-closed':
                this.roomCode = null;
                this.role = null;
                this.side = null;
                this.seats = [];
                this.aiSides = [];
                this.maxPlayers = 2;
                this.handlers.roomClosed(message);
                break;
            case 'room-left':
                this.roomCode = null;
                this.role = null;
                this.side = null;
                this.seats = [];
                this.aiSides = [];
                this.maxPlayers = 2;
                break;
            case 'relay':
                this.handlers.relay(message.from, message.payload);
                break;
            case 'error':
                this.handlers.error(message.message || '局域网操作失败。');
                break;
            default:
                break;
        }
    }

    sendMessage(message) {
        this.connect();
        if (this.socket?.readyState === this.WebSocketImpl?.OPEN) {
            this.socket.send(JSON.stringify(message));
        } else {
            this.pending.push(message);
        }
    }

    createRoom(options = {}) {
        const visibility = options.visibility === 'public' ? 'public' : 'private';
        const name = String(options.name || '').trim().slice(0, 24);
        const message = { type: 'create-room', visibility, name };
        if (options.maxPlayers != null) {
            message.maxPlayers = Math.max(2, Math.min(PLAYER_IDS.length, Number(options.maxPlayers) || 2));
        }
        this.connect();
        this.sendMessage(message);
    }

    requestRoomList() {
        this.connect();
        this.sendMessage({ type: 'list-rooms' });
    }

    joinRoom(roomCode) {
        const code = String(roomCode || '').trim().toUpperCase();
        if (!code) {
            this.handlers.error('请输入房间号。');
            return;
        }
        this.connect();
        this.sendMessage({ type: 'join-room', roomCode: code });
    }

    relay(payload) {
        this.sendMessage({ type: 'relay', payload });
    }

    startRoom() {
        this.sendMessage({ type: 'start-room' });
    }

    addAi(side = null) {
        const message = { type: 'add-ai' };
        if (PLAYER_IDS.includes(side)) message.side = side;
        this.sendMessage(message);
    }

    removeAi(side = null) {
        const message = { type: 'remove-ai' };
        if (PLAYER_IDS.includes(side)) message.side = side;
        this.sendMessage(message);
    }

    leaveRoom() {
        this.sendMessage({ type: 'leave-room' });
        this.roomCode = null;
        this.role = null;
        this.side = null;
        this.seats = [];
        this.aiSides = [];
        this.maxPlayers = 2;
    }

    close() {
        this.pending = [];
        if (this.socket) {
            const socket = this.socket;
            this.socket = null;
            socket.close();
        }
        this.roomCode = null;
        this.role = null;
        this.side = null;
        this.rooms = [];
        this.seats = [];
        this.aiSides = [];
        this.maxPlayers = 2;
    }
}
