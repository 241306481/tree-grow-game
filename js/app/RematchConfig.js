import { isPlayerId, normalizePlayers, MAX_PLAYERS } from '../game/PlayerConfig.js';
import { normalizeMapSeed } from '../core/MapSeed.js';
import { DIFFICULTY_LEVELS } from '../ai/DifficultyProfiles.js';

const MODES = new Set(['pvp', 'pve']);
const DIFFICULTIES = new Set(DIFFICULTY_LEVELS);
const CONTROLLERS = new Set(['human', 'ai']);
const ADVANCE_MODES = new Set(['auto', 'manual']);

function validControllerMap(value) {
    return !!value && typeof value === 'object' &&
        Object.keys(value).length >= 2 &&
        Object.entries(value).every(([id, item]) => isPlayerId(id) && CONTROLLERS.has(item));
}

function validDifficultyMap(value) {
    return !!value && typeof value === 'object' &&
        Object.keys(value).length >= 2 &&
        Object.entries(value).every(([id, item]) => isPlayerId(id) && DIFFICULTIES.has(item));
}

/** Create a fresh immutable configuration without carrying match state forward. */
export function createRematchConfig(previous) {
    if (!previous || !MODES.has(previous.mode) || !DIFFICULTIES.has(previous.difficulty) ||
        !isPlayerId(previous.playerSide) ||
        (previous.mode === 'pvp' && previous.playerSide !== 'red' && previous.players == null)) {
        throw new TypeError('Cannot rematch from an invalid match configuration');
    }
    const config = {
        mode: previous.mode,
        difficulty: previous.difficulty,
        playerSide: previous.playerSide
    };
    if (previous.players != null) {
        if (!Array.isArray(previous.players) || previous.players.length < 2 || previous.players.length > MAX_PLAYERS) {
            throw new TypeError('Cannot rematch from invalid players');
        }
        const players = normalizePlayers(previous.players);
        if (players.length !== previous.players.length) {
            throw new TypeError('Cannot rematch from invalid players');
        }
        config.players = players.map(player => Object.freeze({ ...player }));
        config.teamMode = previous.teamMode === 'teams' ? 'teams' : 'ffa';
    }
    if (previous.controllers != null) {
        if (!validControllerMap(previous.controllers)) {
            throw new TypeError('Cannot rematch from invalid side controllers');
        }
        config.controllers = Object.fromEntries(Object.entries(previous.controllers));
    }
    if (previous.advanceMode != null) {
        if (!ADVANCE_MODES.has(previous.advanceMode)) {
            throw new TypeError('Cannot rematch from an invalid turn advance mode');
        }
        config.advanceMode = previous.advanceMode;
    }
    if (previous.allowRejoin != null) {
        if (typeof previous.allowRejoin !== 'boolean') {
            throw new TypeError('Cannot rematch from an invalid rejoin setting');
        }
        config.allowRejoin = previous.allowRejoin;
    }
    if (previous.difficulties != null) {
        if (!validDifficultyMap(previous.difficulties)) {
            throw new TypeError('Cannot rematch from invalid per-side AI difficulties');
        }
        config.difficulties = Object.fromEntries(Object.entries(previous.difficulties));
    }
    if (previous.map != null) {
        const map = previous.map;
        if (typeof map !== 'object' ||
            !Number.isInteger(map.width) || map.width < 900 || map.width > 2147483647 ||
            !Number.isInteger(map.height) || map.height < 600 || map.height > 2147483647 ||
            !Number.isInteger(map.areaCount) || map.areaCount < 10 || map.areaCount > 300 ||
            (map.seed != null && normalizeMapSeed(map.seed) == null)) {
            throw new TypeError('Cannot rematch from invalid map settings');
        }
        config.map = { width: map.width, height: map.height, areaCount: map.areaCount };
        if (map.seed != null) config.map.seed = normalizeMapSeed(map.seed);
    }
    if (config.players) Object.freeze(config.players);
    if (config.controllers) Object.freeze(config.controllers);
    if (config.difficulties) Object.freeze(config.difficulties);
    if (config.map) Object.freeze(config.map);
    return Object.freeze(config);
}
