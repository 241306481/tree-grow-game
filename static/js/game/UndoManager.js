import { isPlayerId } from './PlayerConfig.js';

const DEFAULT_SIDES = ['red', 'blue'];
const emptyState = () => ({ uses: 0, coolingDown: false });
export class UndoManager {
    constructor({ mode = 'pvp', playerSide = 'red', sides = DEFAULT_SIDES } = {}) {
        const normalizedSides = [...new Set((Array.isArray(sides) ? sides : DEFAULT_SIDES).filter(isPlayerId))];
        if (!['pvp', 'pve'].includes(mode) || !isPlayerId(playerSide) ||
            normalizedSides.length < 2 || !normalizedSides.includes(playerSide)) {
            throw new TypeError('悔棋管理器配置无效');
        }
        this.schemaVersion = 2; this.mode = mode; this.playerSide = playerSide;
        this.sides = normalizedSides;
        this.players = Object.fromEntries(this.sides.map(side => [side, emptyState()]));
    }
    getControlledSides() { return [...this.sides]; }
    getState(side) {
        if (!this.sides.includes(side)) throw new TypeError('阵营无效');
        return { ...this.players[side], remaining: Infinity };
    }
    canUndo(side, { history, gamePhase = 'playing', isAnimating = false, isAIThinking = false, isPaused = false } = {}) {
        if (!this.sides.includes(side) || gamePhase !== 'playing' ||
            isAnimating || isPaused || !history?.canUndo(side)) return false;
        return true;
    }
    consumeUndo(side) {
        if (!this.sides.includes(side)) throw new TypeError('阵营无效');
        this.players[side].uses++; return this.getState(side);
    }
    onActionCompleted(side) {
        if (!this.sides.includes(side)) throw new TypeError('行动方无效');
        this.players[side].coolingDown = false;
        return this.getState(side);
    }
    toJSON() {
        return JSON.parse(JSON.stringify({
            schemaVersion: this.schemaVersion, mode: this.mode, playerSide: this.playerSide,
            sides: this.sides, maxUses: null, players: this.players
        }));
    }
    static fromJSON(data) {
        const sides = Array.isArray(data?.sides)
            ? [...new Set(data.sides.filter(isPlayerId))]
            : DEFAULT_SIDES;
        if (!data || ![1, 2].includes(data.schemaVersion) ||
            !['pvp', 'pve'].includes(data.mode) || !isPlayerId(data.playerSide) ||
            !sides.includes(data.playerSide) || !data.players) throw new TypeError('悔棋状态存档无效');
        const unlimited = data.schemaVersion === 2 || data.maxUses == null ||
            data.maxUses === Infinity;
        if (!unlimited && (!Number.isInteger(data.maxUses) || data.maxUses < 1)) {
            throw new TypeError('悔棋次数配置无效');
        }
        const manager = new UndoManager({ mode: data.mode, playerSide: data.playerSide, sides });
        for (const side of sides) {
            const state = data.players[side];
            if (!state || !Number.isInteger(state.uses) || state.uses < 0 ||
                (state.coolingDown != null && typeof state.coolingDown !== 'boolean')) {
                throw new TypeError('悔棋次数或冷却状态无效');
            }
            manager.players[side] = { uses: state.uses, coolingDown: false };
        }
        return manager;
    }
}
