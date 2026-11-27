import { PLAYER_IDS } from '../game/PlayerConfig.js';

const OWNER_CODES = new Map(PLAYER_IDS.map((id, index) => [id, index.toString(36)]));

function ownerCode(owner) {
    return OWNER_CODES.get(owner) ?? `x${owner}`;
}

/**
 * Build a compact search key without allocating a JSON snapshot.
 *
 * Coordinates are intentionally omitted: AI legality and evaluation depend on
 * area ownership/topology, not rendered node positions. Node IDs, parent/child
 * links, root-growth history, frozen state, turn and the ID counter are retained
 * because they can affect future legal actions or tree structure.
 */
export function getPositionKey(state) {
    const turnOrder = Array.isArray(state.turnOrder)
        ? state.turnOrder.map(ownerCode).join(',')
        : '';
    const eliminated = Array.isArray(state.eliminatedPlayers)
        ? state.eliminatedPlayers.map(ownerCode).join(',')
        : '';
    const teams = state.teams && typeof state.teams === 'object'
        ? JSON.stringify(Object.keys(state.teams).sort().map(owner =>
            [ownerCode(owner), String(state.teams[owner])]))
        : '';
    let key = `${ownerCode(state.currentTurn)}|${state.nodeIdCounter}|${state.isGameOver ? 1 : 0}|${turnOrder}|${eliminated}|${teams}|`;
    for (const node of state.nodes) {
        key += node.id + ','
            + ownerCode(node.owner) + ','
            + (node.parentId ?? 0) + ','
            + node.areaId + ','
            + (node.isRoot ? 1 : 0)
            + (node.hasUsedRootGrowth ? 1 : 0)
            + (node.isDestroyed ? 1 : 0)
            + (node.isFrozen ? 1 : 0) + ',';
        for (const childId of node.childrenIds) key += childId + '.';
        key += ';';
    }
    return key;
}
