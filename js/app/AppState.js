import { isPlayerId, normalizePlayers, teamOf, MAX_PLAYERS } from '../game/PlayerConfig.js';
import { normalizeMapSeed } from '../core/MapSeed.js';
import { DIFFICULTY_LEVELS } from '../ai/DifficultyProfiles.js';

const CONTROLLERS = new Set(['human', 'ai']);
const ADVANCE_MODES = new Set(['auto', 'manual']);
const DIFFICULTIES = new Set(DIFFICULTY_LEVELS);

function validControllerMap(value) {
    if (!value || typeof value !== 'object') return false;
    const entries = Object.entries(value);
    return entries.length >= 2 && entries.every(([id, controller]) =>
        isPlayerId(id) && CONTROLLERS.has(controller));
}

function validDifficultyMap(value) {
    if (!value || typeof value !== 'object') return false;
    const entries = Object.entries(value);
    return entries.length >= 2 && entries.every(([id, difficulty]) =>
        isPlayerId(id) && DIFFICULTIES.has(difficulty));
}

function validPlayers(value) {
    if (!Array.isArray(value) || value.length < 2 || value.length > MAX_PLAYERS) return false;
    const seen = new Set();
    return value.every(player => {
        if (!player || !isPlayerId(player.id) || seen.has(player.id) ||
            !CONTROLLERS.has(player.controller) || !DIFFICULTIES.has(player.difficulty)) return false;
        seen.add(player.id);
        return true;
    });
}

export class AppState {
    constructor() {
        this.screen = 'menu';
        this.matchConfig = null;
    }

    navigate(screen) {
        if (!['menu', 'setup', 'lan', 'game', 'result', 'replay'].includes(screen)) {
            throw new TypeError(`Unknown application screen: ${screen}`);
        }
        this.screen = screen;
        return screen;
    }

    openSetup() {
        return this.navigate('setup');
    }

    openReplay() {
        return this.navigate('replay');
    }

    startMatch(config) {
        if (!config || !['pvp', 'pve'].includes(config.mode) ||
            !DIFFICULTIES.has(config.difficulty) ||
            !isPlayerId(config.playerSide) ||
            (config.mode === 'pvp' && config.playerSide !== 'red' && config.players == null) ||
            (config.controllers != null && !validControllerMap(config.controllers)) ||
            (config.difficulties != null && !validDifficultyMap(config.difficulties)) ||
            (config.players != null && !validPlayers(config.players)) ||
            (config.teamMode != null && !['ffa', 'teams'].includes(config.teamMode)) ||
            (config.advanceMode != null && !ADVANCE_MODES.has(config.advanceMode)) ||
            (config.map != null && config.map.seed != null && normalizeMapSeed(config.map.seed) == null)) {
            throw new TypeError('Invalid match configuration');
        }
        const snapshot = { ...config };
        if (config.players != null) {
            snapshot.players = Object.freeze(normalizePlayers(config.players).map(player => Object.freeze({
                id: player.id,
                team: player.team,
                controller: player.controller,
                difficulty: player.difficulty
            })));
        }
        if (config.controllers != null) {
            snapshot.controllers = Object.freeze(Object.fromEntries(
                Object.entries(config.controllers).map(([id, controller]) => [id, controller])
            ));
        }
        if (config.difficulties != null) {
            snapshot.difficulties = Object.freeze(Object.fromEntries(
                Object.entries(config.difficulties).map(([id, difficulty]) => [id, difficulty])
            ));
        }
        if (config.teams != null && typeof config.teams === 'object') {
            snapshot.teams = Object.freeze(Object.fromEntries(
                Object.entries(config.teams).map(([id, team]) => [id, teamOf(config.teams, id)])
            ));
        }
        if (config.map != null) {
            snapshot.map = Object.freeze({
                width: config.map.width,
                height: config.map.height,
                areaCount: config.map.areaCount,
                ...(config.map.seed != null ? { seed: normalizeMapSeed(config.map.seed) } : {})
            });
        }
        this.matchConfig = Object.freeze(snapshot);
        this.screen = 'game';
        return this.matchConfig;
    }

    returnToMenu() {
        return this.navigate('menu');
    }
}
