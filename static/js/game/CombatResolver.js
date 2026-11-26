// js/game/CombatResolver.js
/**
 * Resolve a successful invasion into an enemy-occupied area.
 * The function only calculates the result; callers own animation and mutation.
 */
export function resolveCombat(gameState, invadingNode, defenderNode, { capturedBaseOwner = null } = {}) {
    if (!gameState || !invadingNode || !defenderNode) {
        throw new TypeError('战斗结算需要有效的游戏状态、进攻节点和防守节点');
    }

    const getSubtreeIds = rootId => {
        const result = [];
        const visited = new Set();
        const stack = [rootId];
        while (stack.length > 0) {
            const id = stack.pop();
            if (visited.has(id)) continue;
            visited.add(id);
            const node = gameState.getNode(id);
            if (!node) continue;
            result.push(id);
            for (const childId of node.childrenIds) stack.push(childId);
        }
        return result;
    };

    // Find the nearest ancestor that is a branching point.
    let stopNode = null;
    let cursor = defenderNode;
    while (cursor) {
        // A branching point protects its sibling branches, but a root is
        // never a valid stopping point: reaching it destroys the whole tree.
        if (!cursor.isRoot && cursor.childrenIds.length >= 2) {
            stopNode = cursor;
            break;
        }
        cursor = cursor.parentId === null ? null : gameState.getNode(cursor.parentId);
    }

    if (defenderNode.getDegree() > 3) {
        throw new Error('堡垒节点不能作为攻击目标');
    }

    let nodesToDelete;
    let freezeTargetId = null;

    // A non-fortress branching point loses its complete subtree.
    if (defenderNode.childrenIds.length >= 2) {
        nodesToDelete = getSubtreeIds(defenderNode.id);
    } else {
        // Remove the defender-to-branch path and every descendant hanging
        // from that path. The branching point itself survives.
        nodesToDelete = [];
        cursor = defenderNode;
        while (cursor && (!stopNode || cursor.id !== stopNode.id)) {
            nodesToDelete.push(...getSubtreeIds(cursor.id));
            cursor = cursor.parentId === null ? null : gameState.getNode(cursor.parentId);
        }

        if (stopNode && !stopNode.isRoot && !nodesToDelete.includes(stopNode.id)) {
            freezeTargetId = stopNode.id;
        }
    }

    // Capturing a player's root/base area eliminates every remaining tree of
    // that player. A partial subtree cut would leave distant branches behind.
    if (capturedBaseOwner) {
        nodesToDelete.push(...gameState.getAliveNodesByOwner(capturedBaseOwner).map(node => node.id));
        freezeTargetId = null;
    }

    return {
        nodesToDelete: [...new Set(nodesToDelete)],
        freezeTargetId
    };
}
