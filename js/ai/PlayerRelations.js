import { isPlayerId } from '../game/PlayerConfig.js';

export function isFriendly(game, a, b) {
    if (game && typeof game.isFriendly === 'function') return game.isFriendly(a, b);
    return a === b;
}

export function getFriendlyOwners(game, side) {
    if (game && typeof game.getFriendlyOwners === 'function') {
        const owners = game.getFriendlyOwners(side);
        if (Array.isArray(owners) && owners.length) return owners;
    }
    return [side];
}

export function getOpponentOwners(game, side) {
    if (game && Array.isArray(game.turnOrder)) {
        return game.turnOrder.filter(id => !isFriendly(game, side, id));
    }
    return isPlayerId(side) && side !== 'red' ? ['red'] : ['blue'];
}

export function isAlivePlayer(game, owner) {
    if (!game) return false;
    if (typeof game.isPlayerEliminated === 'function' && game.isPlayerEliminated(owner)) {
        return false;
    }
    if (typeof game.getPlayerRootNodes === 'function') {
        return game.getPlayerRootNodes(owner).length > 0;
    }
    return true;
}

export function getLiveOpponentOwners(game, side) {
    return getOpponentOwners(game, side).filter(owner => isAlivePlayer(game, owner));
}

export function getTeamRoots(game, side) {
    const roots = [];
    for (const owner of getFriendlyOwners(game, side)) {
        if (typeof game?.getPlayerRootNodes !== 'function') continue;
        roots.push(...game.getPlayerRootNodes(owner));
    }
    return roots;
}

export function getTeamAliveNodes(game, side) {
    const nodes = [];
    for (const owner of getFriendlyOwners(game, side)) {
        if (typeof game?.getAliveNodesByOwner !== 'function') continue;
        nodes.push(...game.getAliveNodesByOwner(owner));
    }
    return nodes;
}

export function getEnemyTeamRepresentatives(game, side) {
    const representatives = [];
    const seenTeams = new Set();
    for (const owner of getLiveOpponentOwners(game, side)) {
        const team = game && typeof game.getTeam === 'function' ? game.getTeam(owner) : owner;
        if (seenTeams.has(team)) continue;
        seenTeams.add(team);
        representatives.push(owner);
    }
    return representatives;
}

export function getEnemyBaseIds(game, side, bases) {
    const ids = [];
    for (const owner of getLiveOpponentOwners(game, side)) {
        const baseId = bases?.[owner];
        if (Number.isInteger(baseId) && !ids.includes(baseId)) ids.push(baseId);
    }
    return ids;
}

export function getFriendlyBaseIds(game, side, bases) {
    const ids = [];
    for (const owner of getFriendlyOwners(game, side)) {
        const baseId = bases?.[owner];
        if (Number.isInteger(baseId) && !ids.includes(baseId)) ids.push(baseId);
    }
    return ids;
}

export function isClassicDuel(game) {
    return Boolean(game && Array.isArray(game.turnOrder) && game.turnOrder.length === 2 &&
        !isFriendly(game, game.turnOrder[0], game.turnOrder[1]));
}
