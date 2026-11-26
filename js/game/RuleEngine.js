// js/game/RuleEngine.js
export class RuleEngine {
    constructor(mapManager) {
        this.mapManager = mapManager;
        this.adjacency = mapManager.adjacency || {};
    }

    createGrowthContext(gameState, owner) {
        const aliveNodes = gameState.getAliveNodes();
        const friendlyOwners = new Set(
            typeof gameState.getFriendlyOwners === 'function'
                ? gameState.getFriendlyOwners(owner)
                : [owner]
        );
        const isFriendly = node => friendlyOwners.has(node.owner);
        const ownNodes = aliveNodes.filter(isFriendly);
        const enemyNodesByArea = new Map();
        for (const node of aliveNodes) {
            if (!isFriendly(node) && !enemyNodesByArea.has(node.areaId)) {
                enemyNodesByArea.set(node.areaId, node);
            }
        }
        return {
            gameState,
            owner,
            aliveNodes,
            occupiedAreas: new Set(aliveNodes.map(node => node.areaId)),
            ownAreas: new Set(ownNodes.map(node => node.areaId)),
            ownAreaCount: new Set(ownNodes.map(node => node.areaId)).size,
            enemyNodesByArea
        };
    }

    getAreaPath(startAreaId, endAreaId, blockedAreas = null) {
        if (startAreaId === endAreaId) return [startAreaId];
        if (!this.adjacency[startAreaId]) return null;
        const queue = [startAreaId];
        const previous = new Map([[startAreaId, null]]);
        for (let head = 0; head < queue.length; head++) {
            const current = queue[head];
            for (const neighbor of this.adjacency[current] || []) {
                if (previous.has(neighbor)) continue;
                if (blockedAreas?.has(neighbor) && neighbor !== endAreaId) continue;
                previous.set(neighbor, current);
                if (neighbor === endAreaId) {
                    const path = [];
                    let cursor = endAreaId;
                    while (cursor !== null) {
                        path.push(cursor);
                        cursor = previous.get(cursor);
                    }
                    return path.reverse();
                }
                queue.push(neighbor);
            }
        }
        return null;
    }

    getPlayerOccupiedAreasCount(gameState, owner) {
        return new Set(gameState.getAliveNodesByOwner(owner).map(node => node.areaId)).size;
    }

    getLegalGrowthAreas(gameState, parentNode, areaIds, options = {}) {
        if (!Array.isArray(areaIds)) {
            throw new TypeError('areaIds 必须是区域 ID 数组');
        }
        return areaIds.filter(areaId =>
            this.canGrow(gameState, parentNode, areaId, options).allowed
        );
    }

    canGrow(gameState, parentNode, childAreaId, options = {}) {
        const { ownBaseId = null, enemyBaseId = null } = options;
        if (gameState.isGameOver) return { allowed: false, reason: '游戏已结束' };
        if (!parentNode || gameState.getNode(parentNode.id) !== parentNode || parentNode.isDestroyed) {
            return { allowed: false, reason: '父节点不存在或已被摧毁' };
        }
        const canControlParent = typeof gameState.isFriendly === 'function'
            ? gameState.isFriendly(parentNode.owner, gameState.currentTurn)
            : parentNode.owner === gameState.currentTurn;
        if (!canControlParent) return { allowed: false, reason: '不能操作敌方节点' };
        if (parentNode.isFrozen) return { allowed: false, reason: '该节点本回合被冻结' };
        const parentIsSharedBase = parentNode.isRoot &&
            parentNode.owner !== gameState.currentTurn &&
            canControlParent;
        if (parentNode.isRoot &&
            (parentNode.hasUsedRootGrowth || parentNode.childrenIds.length > 0) &&
            !parentIsSharedBase) {
            return { allowed: false, reason: '根节点只能生长第一根枝条，不能再次分叉' };
        }
        if (!Number.isInteger(childAreaId) || childAreaId < 1) {
            return { allowed: false, reason: '目标区域无效' };
        }
        if (ownBaseId !== null && childAreaId === ownBaseId) {
            return { allowed: false, reason: '禁止向己方基地生长' };
        }
        if (parentNode.areaId === childAreaId) return { allowed: false, reason: '不能在同一区域生长' };

        const context = options.context?.gameState === gameState &&
            (typeof gameState.isFriendly === 'function'
                ? gameState.isFriendly(options.context.owner, parentNode.owner)
                : options.context.owner === parentNode.owner)
            ? options.context
            : null;
        const aliveNodes = context?.aliveNodes || gameState.getAliveNodes();
        const occupied = context?.occupiedAreas ||
            new Set(aliveNodes.map(node => node.areaId));
        const actingOwner = context?.owner ?? gameState.currentTurn ?? parentNode.owner;
        const relayableAreas = new Set();
        if (typeof gameState.isFriendly === 'function') {
            for (const node of aliveNodes) {
                if (node.owner !== actingOwner && gameState.isFriendly(node.owner, actingOwner)) {
                    relayableAreas.add(node.areaId);
                }
            }
        }

        // Directly adjacent targets have a known one-edge legal path; avoid
        // allocating a BFS queue/map for the common ordinary-growth case.
        // Root first branches and non-adjacent validation still use full BFS.
        const directlyAdjacent = (this.adjacency[parentNode.areaId] || []).includes(childAreaId);
        let path;
        if (directlyAdjacent) {
            path = [parentNode.areaId, childAreaId];
        } else {
            // Find a legal route, not merely the graph's first shortest route:
            // another equally short route may avoid occupied intermediate cells.
            const blockedIntermediates = new Set(occupied);
            for (const areaId of relayableAreas) blockedIntermediates.delete(areaId);
            blockedIntermediates.delete(parentNode.areaId);
            blockedIntermediates.delete(childAreaId);
            path = this.getAreaPath(parentNode.areaId, childAreaId, blockedIntermediates);
        }
        if (!path) return { allowed: false, reason: '目标区域与父节点不连通，或所有可用路径均被敌方/己方占据区域阻挡' };
        const distance = path.length - 1;

        const isFirstRootBranch = parentNode.isRoot &&
            !parentNode.hasUsedRootGrowth && parentNode.childrenIds.length === 0;
        if (isFirstRootBranch) {
            const friendlyOwners = typeof gameState.getFriendlyOwners === 'function'
                ? gameState.getFriendlyOwners(parentNode.owner)
                : [parentNode.owner];
            const ownedCount = context?.ownAreaCount ?? new Set(
                friendlyOwners.flatMap(id =>
                    gameState.getAliveNodesByOwner(id).map(node => node.areaId)
                )
            ).size;
            const maxDistance = Math.min(ownedCount, 2);
            if (distance > maxDistance) {
                return { allowed: false, reason: `根节点第一枝最多跨越 ${maxDistance} 条边` };
            }
        } else if (distance !== 1) {
            return { allowed: false, reason: '普通生长必须进入共享边界直接相邻的区域' };
        }

        // Fortress attacks are illegal actions. Reject them before the
        // caller creates an invading node or advances the turn.
        const enemyNode = context
            ? context.enemyNodesByArea.get(childAreaId)
            : aliveNodes.find(node =>
                (typeof gameState.isFriendly === 'function'
                    ? !gameState.isFriendly(parentNode.owner, node.owner)
                    : node.owner !== parentNode.owner) &&
                node.areaId === childAreaId);
        if (enemyNode && enemyNode.getDegree() > 3) {
            return { allowed: false, reason: '堡垒节点不能作为攻击目标' };
        }

        const targetOwn = context
            ? context.ownAreas.has(childAreaId)
            : (typeof gameState.getFriendlyOwners === 'function'
                ? gameState.getFriendlyOwners(parentNode.owner)
                : [parentNode.owner]
            ).some(id => gameState.getAliveNodesByOwner(id).some(node => node.areaId === childAreaId));
        if (targetOwn && childAreaId !== enemyBaseId) {
            return { allowed: false, reason: '己方普通区域只能有一个节点' };
        }
        return { allowed: true, path };
    }
}
