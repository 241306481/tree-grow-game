import { isPlayerId } from './PlayerConfig.js';
import { DIFFICULTY_LEVELS } from '../ai/DifficultyProfiles.js';

const DEFAULT_SIDES = ['red', 'blue'];
const empty = () => ({ growthCount: 0, attackCount: 0, successfulAttackCount: 0, destroyedNodes: 0, freezeCount: 0, rootDestroyedCount: 0, maxTreeSize: 0, maxBranching: 0, maxDepth: 0, uniqueAreas: [] });
const copy = value => JSON.parse(JSON.stringify(value));
const freeze = value => { if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); Object.values(value).forEach(freeze); } return value; };

export class MatchTracker {
    constructor({ startedAt = Date.now(), mode = 'pvp', difficulty = 'medium', historyIncomplete = false, sides = DEFAULT_SIDES } = {}) {
        const normalizedSides = [...new Set((Array.isArray(sides) ? sides : DEFAULT_SIDES).filter(isPlayerId))];
        if (!Number.isFinite(startedAt) || !['pvp', 'pve'].includes(mode) ||
            !DIFFICULTY_LEVELS.includes(difficulty) || normalizedSides.length < 2) {
            throw new TypeError('对局统计初始化参数无效');
        }
        this.startedAt = startedAt; this.endedAt = null; this.mode = mode; this.difficulty = difficulty;
        this.historyIncomplete = !!historyIncomplete; this.totalTurns = 0; this.sides = normalizedSides;
        this.players = Object.fromEntries(this.sides.map(side => [side, empty()]));
        this.events = []; this.maxDestructionPerAttack = Object.fromEntries(this.sides.map(side => [side, 0]));
        this.rootCounts = Object.fromEntries(this.sides.map(side => [side, 0])); this.finished = false;
    }

    static start(game, config = {}, options = {}) {
        const sides = Array.isArray(game?.turnOrder) ? game.turnOrder : DEFAULT_SIDES;
        const tracker = new MatchTracker({ ...options, mode: config.mode || 'pvp', difficulty: config.difficulty || 'medium', sides });
        tracker.observe(game);
        tracker.rootCounts = Object.fromEntries(tracker.sides.map(side => [side, game.getPlayerRootNodes(side).length]));
        return tracker;
    }

    static fromJSON(data) {
        try {
            const sides = Array.isArray(data?.sides)
                ? [...new Set(data.sides.filter(isPlayerId))]
                : DEFAULT_SIDES;
            if (!data || data.schemaVersion !== 1 || !Number.isFinite(data.startedAt) ||
                !['pvp', 'pve'].includes(data.mode) || !data.players ||
                !Array.isArray(data.events) || !Number.isInteger(data.totalTurns) ||
                data.totalTurns < 0 || sides.length < 2) return null;
            const tracker = new MatchTracker({
                startedAt: data.startedAt, mode: data.mode, difficulty: data.difficulty,
                historyIncomplete: data.historyIncomplete, sides
            });
            for (const side of sides) {
                const player = data.players[side];
                if (!player || !['growthCount', 'attackCount', 'successfulAttackCount', 'destroyedNodes',
                    'freezeCount', 'rootDestroyedCount', 'maxTreeSize', 'maxBranching', 'maxDepth']
                    .every(key => Number.isInteger(player[key]) && player[key] >= 0) ||
                    !Array.isArray(player.uniqueAreas)) return null;
                tracker.players[side] = copy(player);
            }
            if (data.endedAt != null && !Number.isFinite(data.endedAt)) return null;
            tracker.endedAt = data.endedAt ?? null; tracker.totalTurns = data.totalTurns;
            tracker.events = copy(data.events);
            tracker.maxDestructionPerAttack = Object.fromEntries(sides.map(side =>
                [side, Math.max(0, Number(data.maxDestructionPerAttack?.[side]) || 0)]
            ));
            tracker.rootCounts = Object.fromEntries(sides.map(side =>
                [side, Math.max(0, Number(data.rootCounts?.[side]) || 0)]
            ));
            tracker.finished = !!data.finished;
            return tracker;
        } catch {
            return null;
        }
    }

    addSide(owner, game = null) {
        if (!isPlayerId(owner) || this.finished || this.sides.includes(owner)) return false;
        this.sides.push(owner);
        this.players[owner] = empty();
        this.maxDestructionPerAttack[owner] = 0;
        this.rootCounts[owner] = 0;
        if (game) this.syncAfterMutation(game);
        return true;
    }

    removeSide(owner) {
        if (!isPlayerId(owner) || this.finished || !this.sides.includes(owner) || this.sides.length <= 2) {
            return false;
        }
        this.sides = this.sides.filter(side => side !== owner);
        delete this.players[owner];
        delete this.maxDestructionPerAttack[owner];
        delete this.rootCounts[owner];
        return true;
    }

    observe(game) {
        for (const side of this.sides) {
            const nodes = game.getAliveNodesByOwner(side), player = this.players[side];
            const byId = new Map(nodes.map(node => [node.id, node]));
            player.maxTreeSize = Math.max(player.maxTreeSize, nodes.length);
            player.maxBranching = Math.max(player.maxBranching, ...nodes.map(node => node.childrenIds.length), 0);
            let depthMax = 0;
            for (const node of nodes) {
                let cursor = node, depth = 0, seen = new Set();
                while (cursor && cursor.parentId !== null && !seen.has(cursor.id)) {
                    seen.add(cursor.id); depth++; cursor = byId.get(cursor.parentId);
                }
                depthMax = Math.max(depthMax, depth);
            }
            player.maxDepth = Math.max(player.maxDepth, depthMax);
            const areas = new Set(player.uniqueAreas);
            nodes.forEach(node => areas.add(node.areaId));
            player.uniqueAreas = [...areas].sort((a, b) => a - b);
        }
    }

    push(type, side, details = {}, at = Date.now()) {
        this.events.push({ id: this.events.length + 1, type, side, turn: this.totalTurns, at, ...copy(details) });
    }

    recordGrowth(game, node, { isAttack = false, at = Date.now() } = {}) {
        if (this.finished || !node || !this.sides.includes(node.owner)) return;
        const player = this.players[node.owner];
        player.growthCount++; if (isAttack) player.attackCount++;
        this.totalTurns++; this.push('GROWTH', node.owner, { nodeId: node.id, areaId: node.areaId, isAttack }, at); this.observe(game);
    }

    recordSkip(side) {
        if (!this.finished && this.sides.includes(side)) this.totalTurns++;
    }

    recordCombat(event, result, at = Date.now()) {
        if (this.finished || !event || !result || !this.sides.includes(event.attacker?.owner)) return;
        const side = event.attacker.owner, player = this.players[side];
        const destroyed = [...new Set(result.nodesToDelete || [])].length;
        if (destroyed) player.successfulAttackCount++;
        player.destroyedNodes += destroyed;
        this.maxDestructionPerAttack[side] = Math.max(this.maxDestructionPerAttack[side], destroyed);
        this.push('COMBAT', side, { outcome: event.outcome, attackerNodeId: event.attacker.id, defenderNodeId: event.defender.id, destroyedNodes: destroyed, freezeTargetId: result.freezeTargetId || null }, at);
        if (result.freezeTargetId) {
            player.freezeCount++;
            this.push('FREEZE', event.defender?.owner || side, { nodeId: result.freezeTargetId, causedBy: side }, at);
        }
    }

    syncAfterMutation(game, at = Date.now()) {
        if (this.finished) return;
        for (const side of this.sides) {
            const count = game.getPlayerRootNodes(side).length;
            const lost = Math.max(0, this.rootCounts[side] - count);
            if (lost) {
                this.players[side].rootDestroyedCount += lost;
                this.push('ROOT_DESTROYED', side, { count: lost, remaining: count }, at);
            }
            this.rootCounts[side] = count;
        }
        this.observe(game);
    }

    finish(winner, reason, game, at = Date.now()) {
        if (this.finished) return this.getResult(game);
        if (!this.sides.includes(winner) || !['enemy_base_reached', 'all_roots_destroyed'].includes(reason)) {
            throw new TypeError('胜利结果无效');
        }
        this.syncAfterMutation(game, at); this.endedAt = Math.max(at, this.startedAt);
        this.finished = true; this.push('VICTORY', winner, { reason }, this.endedAt); return this.getResult(game);
    }

    getResult(game, at = Date.now()) {
        const ended = this.endedAt ?? Math.max(at, this.startedAt), players = copy(this.players);
        for (const side of this.sides) {
            players[side].survivingNodes = game.getAliveNodesByOwner(side).length;
            players[side].survivingRoots = game.getPlayerRootNodes(side).length;
            players[side].finalOccupiedAreas = [...new Set(game.getAliveNodesByOwner(side).map(node => node.areaId))].length;
            players[side].attackConversionRate = players[side].attackCount ? players[side].successfulAttackCount / players[side].attackCount : null;
        }
        const victory = [...this.events].reverse().find(event => event.type === 'VICTORY');
        return freeze({
            schemaVersion: 1, mode: this.mode, difficulty: this.mode === 'pve' ? this.difficulty : null,
            startedAt: this.startedAt, endedAt: this.endedAt,
            durationMs: Math.max(0, ended - this.startedAt), totalTurns: this.totalTurns,
            winner: victory?.side ?? null, winReason: victory?.reason ?? null,
            historyIncomplete: this.historyIncomplete, players,
            maxDestructionPerAttack: copy(this.maxDestructionPerAttack), events: copy(this.events)
        });
    }

    toJSON() {
        return copy({
            schemaVersion: 1, startedAt: this.startedAt, endedAt: this.endedAt, mode: this.mode,
            difficulty: this.difficulty, historyIncomplete: this.historyIncomplete,
            totalTurns: this.totalTurns, sides: this.sides, players: this.players, events: this.events,
            maxDestructionPerAttack: this.maxDestructionPerAttack, rootCounts: this.rootCounts,
            finished: this.finished
        });
    }
}
