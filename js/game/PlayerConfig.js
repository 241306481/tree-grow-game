export const MAX_PLAYERS = 8;
export const MIN_PLAYERS = 2;
export const PLAYER_IDS = Object.freeze(['red', 'blue', 'green', 'gold', 'purple', 'cyan', 'orange', 'pink']);
export const PLAYER_META = Object.freeze({
    red: { label: '红方', short: '红', color: '#ff4d4d', light: '#ff9999', dark: '#d93636' },
    blue: { label: '蓝方', short: '蓝', color: '#4d79ff', light: '#99bbff', dark: '#3157cc' },
    green: { label: '绿方', short: '绿', color: '#38b26c', light: '#8ad9a9', dark: '#247c4a' },
    gold: { label: '金方', short: '金', color: '#d6a23a', light: '#f0cd7a', dark: '#a67820' },
    purple: { label: '紫方', short: '紫', color: '#a15ee0', light: '#c99cf0', dark: '#7436ad' },
    cyan: { label: '青方', short: '青', color: '#23aeb8', light: '#8bdce2', dark: '#137c84' },
    orange: { label: '橙方', short: '橙', color: '#f08a3c', light: '#f7bd8a', dark: '#b8611e' },
    pink: { label: '粉方', short: '粉', color: '#e85d9e', light: '#f4a8ca', dark: '#b13670' }
});
export const TEAM_IDS = Object.freeze(['A', 'B', 'C']);
const CONTROLLERS = new Set(['human', 'ai']);
const DIFFICULTIES = new Set(['easy', 'medium', 'hard', 'expert']);

export function isPlayerId(value) {
    return PLAYER_IDS.includes(value);
}

export function playerLabel(id) {
    return PLAYER_META[id]?.label ?? id;
}

export function playerColor(id) {
    return PLAYER_META[id]?.color ?? '#888888';
}

export function playerLightColor(id) {
    return PLAYER_META[id]?.light ?? '#bbbbbb';
}

export function defaultPlayers(count = 2, teamMode = 'ffa') {
    const safeCount = Math.max(MIN_PLAYERS, Math.min(MAX_PLAYERS, Math.round(Number(count) || 2)));
    return PLAYER_IDS.slice(0, safeCount).map((id, index) => ({
        id,
        team: teamMode === 'teams' ? (index % 2 === 0 ? 'A' : 'B') : id,
        controller: 'human',
        difficulty: 'medium'
    }));
}

export function normalizePlayers(value, fallbackCount = 2, fallbackTeamMode = 'ffa') {
    if (!Array.isArray(value)) return defaultPlayers(fallbackCount, fallbackTeamMode);
    const seen = new Set();
    const players = [];
    for (const raw of value) {
        if (!raw || !isPlayerId(raw.id) || seen.has(raw.id)) continue;
        seen.add(raw.id);
        players.push({
            id: raw.id,
            team: typeof raw.team === 'string' && raw.team.trim() ? raw.team.trim().slice(0, 12) : raw.id,
            controller: CONTROLLERS.has(raw.controller) ? raw.controller : 'human',
            difficulty: DIFFICULTIES.has(raw.difficulty) ? raw.difficulty : 'medium'
        });
    }
    if (players.length < MIN_PLAYERS) {
        for (const player of defaultPlayers(Math.max(MIN_PLAYERS, players.length), fallbackTeamMode)) {
            if (players.length >= MIN_PLAYERS) break;
            if (!seen.has(player.id)) {
                players.push(player);
                seen.add(player.id);
            }
        }
    }
    return players.slice(0, MAX_PLAYERS);
}

export function playerIds(players) {
    return players.map(player => player.id);
}

export function teamsFromPlayers(players) {
    return Object.fromEntries(players.map(player => [player.id, player.team || player.id]));
}

export function controllersFromPlayers(players) {
    return Object.fromEntries(players.map(player => [player.id, player.controller]));
}

export function difficultiesFromPlayers(players) {
    return Object.fromEntries(players.map(player => [player.id, player.difficulty]));
}

export function friendlyOwners(playersOrTeams, owner) {
    const teams = Array.isArray(playersOrTeams)
        ? teamsFromPlayers(playersOrTeams)
        : (playersOrTeams && typeof playersOrTeams === 'object' ? playersOrTeams : {});
    const team = teams[owner] ?? owner;
    return Object.keys(teams).filter(id => (teams[id] ?? id) === team);
}

export function teamOf(playersOrTeams, owner) {
    const teams = Array.isArray(playersOrTeams)
        ? teamsFromPlayers(playersOrTeams)
        : (playersOrTeams && typeof playersOrTeams === 'object' ? playersOrTeams : {});
    return teams[owner] ?? owner;
}

export function teamLabel(team) {
    return team === 'A' ? 'A 队' : team === 'B' ? 'B 队' : team === 'C' ? 'C 队' : String(team);
}
