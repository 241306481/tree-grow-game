import { GameState } from '../game/GameState.js';
import { MatchHistory } from '../game/MatchHistory.js';
import { MatchTracker } from '../game/MatchTracker.js';
import { MapManager } from '../core/MapManager.js';
import { DIFFICULTY_LEVELS } from '../ai/DifficultyProfiles.js';
import { PLAYER_IDS } from '../game/PlayerConfig.js';
import { DEFAULT_MAP_SETTINGS, normalizeMapSettings } from '../app/MapSettings.js';

// Compare JSON-shaped values without constructing two additional full-size
// serialized strings. Object key order is not semantically significant.
function same(a, b) {
    if (Object.is(a, b)) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
        if (!Object.prototype.hasOwnProperty.call(b, key) || !same(a[key], b[key])) return false;
    }
    return true;
}

function collectPlayerIds(rawData) {
    const candidates = new Set();
    if (Array.isArray(rawData.players)) {
        for (const player of rawData.players) {
            if (player && typeof player.id === 'string') candidates.add(player.id);
        }
    }
    for (const field of ['baseIds', 'controllers', 'difficulties']) {
        const value = rawData[field];
        if (value && typeof value === 'object') {
            for (const id of Object.keys(value)) candidates.add(id);
        }
    }
    if (rawData.redBaseId != null || rawData.blueBaseId != null) {
        candidates.add('red');
        candidates.add('blue');
    }
    if (candidates.size === 0) {
        candidates.add('red');
        candidates.add('blue');
    }
    const ids = [...candidates]
        .filter(id => PLAYER_IDS.includes(id))
        .sort((left, right) => PLAYER_IDS.indexOf(left) - PLAYER_IDS.indexOf(right));
    if (ids.length < 2) throw new TypeError('存档玩家数量不足');
    return ids;
}

function collectBaseIds(rawData, playerIds, areaIds) {
    const rawBases = rawData.baseIds && typeof rawData.baseIds === 'object' ? rawData.baseIds : {};
    const baseIds = {};
    for (const id of playerIds) {
        const candidate = rawBases[id] ?? (id === 'red' ? rawData.redBaseId : id === 'blue' ? rawData.blueBaseId : null);
        if (!Number.isInteger(candidate) || !areaIds.has(candidate)) {
            throw new TypeError('存档基地信息无效');
        }
        baseIds[id] = candidate;
    }
    const values = Object.values(baseIds);
    if (new Set(values).size !== values.length) throw new TypeError('存档基地区域重复');
    return baseIds;
}

function nextPlayerId(game, side) {
    const order = game.turnOrder;
    const start = order.indexOf(side);
    if (start < 0) return side;
    for (let step = 1; step <= order.length; step++) {
        const candidate = order[(start + step) % order.length];
        if (!game.isPlayerEliminated(candidate)) return candidate;
    }
    return side;
}

function validateSnapshot(snapshot, mapManager, areaIds, baseIds, playerIds, width, height) {
    if (!snapshot || typeof snapshot !== 'object' ||
        !snapshot.gameState || typeof snapshot.gameState !== 'object' ||
        !(snapshot.matchTracker === null || typeof snapshot.matchTracker === 'object') ||
        !(snapshot.lastMatchResult == null || typeof snapshot.lastMatchResult === 'object')) {
        throw new TypeError('棋谱快照结构无效');
    }

    const game = GameState.fromJSON(snapshot.gameState);
    for (const node of game.nodes) {
        if (node.x < 0 || node.x > width || node.y < 0 || node.y > height ||
            !areaIds.has(node.areaId) || mapManager.getAreaAtPoint(node.x, node.y) !== node.areaId) {
            throw new TypeError('棋谱节点坐标与所属地图区域不一致');
        }
        if (node.isRoot && baseIds[node.owner] != null && node.areaId !== baseIds[node.owner]) {
            throw new TypeError('棋谱根节点与所属方基地不一致');
        }
    }

    if (snapshot.matchTracker !== null) {
        const tracker = MatchTracker.fromJSON(snapshot.matchTracker);
        if (!tracker || tracker.events.some((event, index) =>
            !event || event.id !== index + 1 || !playerIds.includes(event.side) ||
            typeof event.type !== 'string' || !Number.isInteger(event.turn) ||
            !Number.isFinite(event.at))) {
            throw new TypeError('棋谱中的对局统计数据无效');
        }
    }
    if (snapshot.lastMatchResult != null &&
        (!Number.isInteger(snapshot.lastMatchResult.schemaVersion) ||
            !(snapshot.lastMatchResult.winner == null || playerIds.includes(snapshot.lastMatchResult.winner)))) {
        throw new TypeError('棋谱中的对局结果数据无效');
    }
    return game;
}

export class ReplaySaveValidator {
    static validate(rawData) {
        if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
            throw new TypeError('存档必须是 JSON 对象');
        }
        if (rawData.schemaVersion != null && ![1, 2].includes(rawData.schemaVersion)) {
            throw new TypeError('暂不支持该版本的存档');
        }
        if (!Array.isArray(rawData.mapSeeds) || rawData.mapSeeds.length < 10 || rawData.mapSeeds.length > 300) {
            throw new TypeError('存档地图种子无效或地图区域数量不正确');
        }
        const mapSettings = normalizeMapSettings(rawData.map || {
            width: DEFAULT_MAP_SETTINGS.width,
            height: DEFAULT_MAP_SETTINGS.height,
            areaCount: rawData.mapSeeds.length
        });
        if (rawData.mapSeeds.length !== mapSettings.areaCount ||
            !rawData.mapSeeds.every(seed => Array.isArray(seed) && seed.length === 2 &&
                Number.isFinite(seed[0]) && Number.isFinite(seed[1]) &&
                seed[0] >= 0 && seed[0] <= mapSettings.width &&
                seed[1] >= 0 && seed[1] <= mapSettings.height)) {
            throw new TypeError('存档地图种子无效或地图区域数量不正确');
        }
        if (rawData.gamePhase != null && rawData.gamePhase !== 'playing') {
            throw new TypeError('只有正式对局开始后的存档可以进入回放');
        }
        if (rawData.isAIMode != null && typeof rawData.isAIMode !== 'boolean') {
            throw new TypeError('存档对战模式字段无效');
        }
        if (rawData.playerSide != null && !PLAYER_IDS.includes(rawData.playerSide)) {
            throw new TypeError('存档玩家阵营字段无效');
        }
        if (rawData.difficulty != null && !DIFFICULTY_LEVELS.includes(rawData.difficulty)) {
            throw new TypeError('存档 AI 难度字段无效');
        }

        const playerIds = collectPlayerIds(rawData);
        const mapManager = new MapManager(mapSettings.width, mapSettings.height);
        const mapAreas = mapManager.loadMapFromSeeds(rawData.mapSeeds);
        const areaIds = new Set(mapAreas.map(area => area.id));
        const baseIds = collectBaseIds(rawData, playerIds, areaIds);

        const currentGame = GameState.fromJSON(rawData.gameState);
        for (const node of currentGame.nodes) {
            if (node.x < 0 || node.x > mapSettings.width || node.y < 0 || node.y > mapSettings.height ||
                !areaIds.has(node.areaId) || mapManager.getAreaAtPoint(node.x, node.y) !== node.areaId) {
                throw new TypeError('当前棋盘节点与地图区域不一致');
            }
            if (node.isRoot && baseIds[node.owner] != null && node.areaId !== baseIds[node.owner]) {
                throw new TypeError('根节点与所属方基地不一致');
            }
        }
        if (rawData.matchTracker != null && !MatchTracker.fromJSON(rawData.matchTracker)) {
            throw new TypeError('存档对局统计数据无效');
        }

        const currentSnapshot = MatchHistory.capture({
            gameState: currentGame.toJSON(),
            matchTracker: rawData.matchTracker ?? null,
            lastMatchResult: rawData.lastMatchResult ?? null
        });

        let history;
        const warnings = [];
        if (rawData.matchHistory == null) {
            history = MatchHistory.start(currentSnapshot, { historyIncomplete: true });
            warnings.push('该存档没有历史棋谱，只能查看保存时的局面，无法还原此前行动。');
        } else {
            history = MatchHistory.fromJSON(rawData.matchHistory);
        }

        let previousSnapshot = history.initialSnapshot;
        // The initial position is validated once. Each subsequent "before"
        // snapshot must equal the already-validated previous "after" snapshot,
        // so validating it again would repeat all node and tracker checks.
        let beforeGame = validateSnapshot(
            previousSnapshot, mapManager, areaIds, baseIds, playerIds, mapSettings.width, mapSettings.height
        );
        for (const [index, actionRecord] of history.actions.entries()) {
            if (!same(actionRecord.before, previousSnapshot)) {
                throw new TypeError(`棋谱第 ${index + 1} 步与前一步状态无法衔接`);
            }

            const action = actionRecord.action;
            const afterGame = validateSnapshot(
                actionRecord.after, mapManager, areaIds, baseIds, playerIds, mapSettings.width, mapSettings.height
            );
            if (!playerIds.includes(actionRecord.side)) {
                throw new TypeError(`棋谱第 ${index + 1} 步的行动方无效`);
            }
            if (beforeGame.isGameOver || beforeGame.currentTurn !== actionRecord.side) {
                throw new TypeError(`棋谱第 ${index + 1} 步的行动方与行动前回合不一致`);
            }
            const nextSide = nextPlayerId(afterGame, actionRecord.side);
            if (!afterGame.isGameOver && afterGame.currentTurn !== nextSide) {
                throw new TypeError(`棋谱第 ${index + 1} 步结束后没有正确切换行动方`);
            }
            if (action.type === 'growth') {
                if (!Number.isInteger(action.parentNodeId) || action.parentNodeId < 1 ||
                    !Number.isInteger(action.targetAreaId) || !areaIds.has(action.targetAreaId) ||
                    !Number.isInteger(action.nodeId) || action.nodeId < 1 ||
                    typeof action.isAttack !== 'boolean' ||
                    (action.path != null && (!Array.isArray(action.path) || action.path.length < 2 ||
                        !action.path.every(id => Number.isInteger(id) && areaIds.has(id))))) {
                    throw new TypeError(`棋谱第 ${index + 1} 步的生长行动字段无效`);
                }
                const parent = beforeGame.getNode(action.parentNodeId);
                if (!parent || parent.owner !== actionRecord.side || parent.isDestroyed ||
                    action.nodeId !== beforeGame.nodeIdCounter + 1 ||
                    afterGame.nodeIdCounter !== action.nodeId) {
                    throw new TypeError(`棋谱第 ${index + 1} 步引用了无效的父节点或新节点编号`);
                }
                if (action.path != null) {
                    if (action.path[0] !== parent.areaId ||
                        action.path[action.path.length - 1] !== action.targetAreaId) {
                        throw new TypeError(`棋谱第 ${index + 1} 步的生长路径端点无效`);
                    }
                    for (let pathIndex = 1; pathIndex < action.path.length; pathIndex++) {
                        const from = action.path[pathIndex - 1];
                        const to = action.path[pathIndex];
                        if (!(mapManager.adjacency[from] || []).includes(to)) {
                            throw new TypeError(`棋谱第 ${index + 1} 步包含不连通的地图路径`);
                        }
                    }
                }
            } else if (action.type === 'skip') {
                if (afterGame.nodeIdCounter !== beforeGame.nodeIdCounter) {
                    throw new TypeError(`棋谱第 ${index + 1} 步的跳过回合状态无效`);
                }
            } else {
                throw new TypeError(`棋谱第 ${index + 1} 步包含未知行动类型`);
            }
            previousSnapshot = actionRecord.after;
            beforeGame = afterGame;
        }

        if (!same(previousSnapshot, currentSnapshot)) {
            throw new TypeError('棋谱末端快照与存档当前棋盘不一致');
        }
        if (history.historyIncomplete && warnings.length === 0) {
            warnings.push('该棋谱只包含一个不完整历史段；历史起点之前的行动不可恢复。');
        }

        // ReplaySession only consumes the normalized history and metadata.
        // Shallow-copy the top-level save instead of duplicating every map and
        // current-position field. The validated history is passed separately.
        const normalizedData = {
            ...rawData,
            // The validated MatchHistory instance is returned separately. Keeping
            // the parsed JSON reference here avoids another full history clone.
            matchTracker: currentSnapshot.matchTracker,
            lastMatchResult: currentSnapshot.lastMatchResult
        };
        const playerSide = playerIds.includes(rawData.playerSide) ? rawData.playerSide : playerIds[0];
        const controllers = rawData.controllers && typeof rawData.controllers === 'object'
            ? Object.fromEntries(playerIds.map(id => [id, rawData.controllers[id] === 'ai' ? 'ai' : 'human']))
            : Object.fromEntries(playerIds.map(id => [id, rawData.isAIMode && id !== playerSide ? 'ai' : 'human']));
        const difficulties = rawData.difficulties && typeof rawData.difficulties === 'object'
            ? Object.fromEntries(playerIds.map(id => [
                id, DIFFICULTY_LEVELS.includes(rawData.difficulties[id]) ? rawData.difficulties[id] : 'medium'
            ]))
            : Object.fromEntries(playerIds.map(id => [id, rawData.difficulty || 'medium']));
        return {
            data: normalizedData,
            history,
            mapManager,
            mapAreas,
            currentGame,
            warnings,
            metadata: {
                mode: rawData.isAIMode ? 'pve' : 'pvp',
                playerSide,
                difficulty: rawData.difficulty || 'medium',
                redBaseId: baseIds.red ?? null,
                blueBaseId: baseIds.blue ?? null,
                baseIds: { ...baseIds },
                playerIds: [...playerIds],
                players: Array.isArray(rawData.players)
                    ? rawData.players.filter(player => player && playerIds.includes(player.id)).map(player => ({ ...player }))
                    : playerIds.map(id => ({ id })),
                controllers,
                difficulties
            }
        };
    }
}
