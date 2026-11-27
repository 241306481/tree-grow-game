// js/ai/TreeGrowAIAdapter.js
import { GameState } from '../game/GameState.js';
import { RuleEngine } from '../game/RuleEngine.js';
import { resolveCombat } from '../game/CombatResolver.js';
import { isPlayerId } from '../game/PlayerConfig.js';
import { PositionEvaluator } from './PositionEvaluator.js';
import { TacticalAnalyzer } from './TacticalAnalyzer.js';
import { getPositionKey } from './PositionKey.js';
import {
    getEnemyBaseIds,
    getFriendlyBaseIds,
    getFriendlyOwners,
    getLiveOpponentOwners,
    getTeamAliveNodes,
    getTeamRoots,
    isClassicDuel,
    isFriendly
} from './PlayerRelations.js';

/**
 * TreeGrow-specific bridge between the generic search controller and the
 * game's state, rules, combat resolution, tactical analysis, and evaluation.
 *
 * A future game mode can provide another adapter with the same public
 * methods without changing SearchEngine's search algorithm.
 */
export class TreeGrowAIAdapter {
    constructor({ adjacency, areaCenters, profile }) {
        this.adjacency = adjacency || {};
        this.areaCenters = areaCenters || [];
        this.ruleEngine = new RuleEngine({ adjacency: this.adjacency });
        this.tacticalAnalyzer = new TacticalAnalyzer();
        this.distanceCache = new WeakMap();
        this.positionEvaluator = new PositionEvaluator({
            adjacency: this.adjacency,
            distanceToBase: (...args) => this.distanceToBase(...args),
            softDistanceToBase: (...args) => this.softDistanceToBase(...args),
            getGrowthMetrics: (...args) => this.getGrowthMetrics(...args),
            simulateMove: (...args) => this.simulateMove(...args),
            profile
        });
    }

    createState(snapshot) {
        return GameState.fromJSON(snapshot);
    }

    getBases(snapshot) {
        const rawBases = snapshot?.baseIds && typeof snapshot.baseIds === 'object' &&
            !Array.isArray(snapshot.baseIds) ? snapshot.baseIds : {};
        const baseIds = {};
        for (const [owner, baseId] of Object.entries(rawBases)) {
            if (isPlayerId(owner) && Number.isInteger(baseId)) baseIds[owner] = baseId;
        }
        if (Number.isInteger(snapshot?.redBaseId)) baseIds.red = snapshot.redBaseId;
        if (Number.isInteger(snapshot?.blueBaseId)) baseIds.blue = snapshot.blueBaseId;

        const turnOrder = Array.isArray(snapshot?.turnOrder)
            ? snapshot.turnOrder.filter(isPlayerId)
            : Object.keys(baseIds).filter(isPlayerId);
        if (turnOrder.length < 2) throw new TypeError('AI 基地数据无效');

        const bases = {};
        const usedBaseIds = new Set();
        for (const owner of turnOrder) {
            const baseId = baseIds[owner];
            if (!Number.isInteger(baseId) || usedBaseIds.has(baseId)) {
                throw new TypeError('AI 基地数据无效');
            }
            bases[owner] = baseId;
            usedBaseIds.add(baseId);
        }
        return bases;
    }

    isValidSide(side) {
        return isPlayerId(side);
    }

    isFriendly(game, a, b) {
        return isFriendly(game, a, b);
    }

    getOpponentOwners(game, side) {
        return getLiveOpponentOwners(game, side);
    }

    createNoMoveExplanation() {
        return {
            title: 'AI 跳过回合',
            summary: '当前局面没有可执行的合法生长行动。',
            details: ['AI 未找到通过规则引擎验证的合法候选行动。'],
            search: null
        };
    }

    setSideToMove(state, side) {
        state.currentTurn = side;
    }

    getMoveKey(move) {
        return `${move.parentNodeId}:${move.targetAreaId}`;
    }

    toPublicMove(move) {
        return {
            parentNodeId: move.parentNodeId,
            targetAreaId: move.targetAreaId,
            x: move.x,
            y: move.y
        };
    }

    nearestEnemyBase(game, side, bases) {
        const enemyBaseIds = getEnemyBaseIds(game, side, bases);
        let best = null;
        for (const baseId of enemyBaseIds) {
            const distance = this.distanceToBase(game, side, baseId);
            if (!best || distance < best.distance) best = { baseId, distance };
        }
        return best;
    }

    nearestThreatDistance(game, side, bases) {
        const friendlyBases = getFriendlyBaseIds(game, side, bases);
        if (!friendlyBases.length) return Infinity;
        let best = Infinity;
        for (const enemy of getLiveOpponentOwners(game, side)) {
            for (const baseId of friendlyBases) {
                const distance = this.distanceToBase(game, enemy, baseId);
                if (distance < best) best = distance;
            }
        }
        return best;
    }

    createDecisionExplanation(game, move, side, bases, rankedMoves, selectionReason, searchStats) {
        if (!move) return null;
        const enemyOwners = getLiveOpponentOwners(game, side);
        const selected = rankedMoves.find(candidate =>
            candidate.parentNodeId === move.parentNodeId &&
            candidate.targetAreaId === move.targetAreaId
        );
        const next = selected?._nextState || this.simulateMove(
            game, move, side, bases, { alreadyValidated: true }
        );
        const targetBaseOwner = enemyOwners.find(owner => bases[owner] === move.targetAreaId) || null;
        const details = [];
        let summary = '根据当前局面评估选择该行动。';

        if (targetBaseOwner && next?.isGameOver && getTeamRoots(next, side).length) {
            summary = '该行动可以直接进入敌方基地并结束对局。';
            details.push('检测到合法的立即获胜行动，战术规则优先选择了该行动。');
        } else if (targetBaseOwner) {
            summary = '该行动突入敌方基地，可淘汰该方。';
            details.push(`目标区域是 ${targetBaseOwner} 的基地。`);
        } else if (next) {
            const beforeEnemyNodes = enemyOwners.reduce((total, owner) =>
                total + game.getAliveNodesByOwner(owner).length, 0);
            const afterEnemyNodes = enemyOwners.reduce((total, owner) =>
                total + next.getAliveNodesByOwner(owner).length, 0);
            const beforeEnemyRoots = enemyOwners.reduce((total, owner) =>
                total + game.getPlayerRootNodes(owner).length, 0);
            const afterEnemyRoots = enemyOwners.reduce((total, owner) =>
                total + next.getPlayerRootNodes(owner).length, 0);
            const removedNodes = beforeEnemyNodes - afterEnemyNodes;
            const removedRoots = beforeEnemyRoots - afterEnemyRoots;
            if (removedRoots > 0) details.push(`模拟战斗可摧毁对手 ${removedRoots} 个根节点。`);
            if (removedNodes > 0) details.push(`模拟战斗可减少对手 ${removedNodes} 个存活节点。`);

            const nearestBefore = this.nearestEnemyBase(game, side, bases);
            if (nearestBefore) {
                const afterDistance = this.distanceToBase(next, side, nearestBefore.baseId);
                if (Number.isFinite(nearestBefore.distance) && Number.isFinite(afterDistance) &&
                    afterDistance < nearestBefore.distance) {
                    details.push(`推进路线：到敌方基地的图论距离从 ${nearestBefore.distance} 缩短到 ${afterDistance}。`);
                }
            }

            const beforeSafety = this.nearestThreatDistance(game, side, bases);
            const afterSafety = this.nearestThreatDistance(next, side, bases);
            if (Number.isFinite(beforeSafety) && Number.isFinite(afterSafety) && afterSafety > beforeSafety) {
                details.push(`防守收益：对手到己方基地的最短可行距离从 ${beforeSafety} 增加到 ${afterSafety}。`);
            }

            const beforeParent = game.getNode(move.parentNodeId);
            const afterParent = next.getNode(move.parentNodeId);
            if (beforeParent && afterParent && afterParent.childrenIds.length > beforeParent.childrenIds.length) {
                details.push(`结构扩张：父节点 #${move.parentNodeId} 的子枝数增加到 ${afterParent.childrenIds.length}。`);
            }
        }

        if (selectionReason === 'defense-priority') {
            details.unshift('战术筛选优先保留能最大限度减少对手立即获胜机会的行动。');
        }
        if (!details.length) details.push('该行动在当前难度配置的候选评分中排名靠前。');
        if (selectionReason === 'immediate-win') summary = '识别到立即获胜机会，优先执行胜利行动。';
        else if (selectionReason === 'defense-priority') summary = '当前存在紧急威胁，优先选择防守效果最好的候选行动。';

        const search = searchStats ? {
            completedDepth: searchStats.completedDepth,
            nodes: searchStats.nodes,
            elapsedMs: searchStats.elapsedMs,
            transpositionHits: searchStats.transpositionHits
        } : null;
        return { title: 'AI 行动分析', summary, details: details.slice(0, 4), search };
    }

    getPositionKey(state) {
        return Array.isArray(state.nodes)
            ? getPositionKey(state)
            : JSON.stringify(state.toJSON());
    }

    isTerminal(state) {
        return Boolean(state.isGameOver);
    }

    getSideToMove(state) {
        return state.currentTurn;
    }

    getRootGrowthTargets(parent, context) {
        const maxDistance = Math.min(context.ownAreaCount, 2);
        if (maxDistance <= 0) return [];

        const targets = [];
        const visited = new Set([parent.areaId]);
        const queue = [{ areaId: parent.areaId, distance: 0 }];
        for (let head = 0; head < queue.length; head++) {
            const current = queue[head];
            if (current.distance >= maxDistance) continue;
            for (const next of this.adjacency[current.areaId] || []) {
                if (visited.has(next)) continue;
                visited.add(next);
                if (this.areaCenters[next - 1]) targets.push(next);

                // An occupied area can be an attack destination, but cannot
                // serve as an intermediate cell on a root's first-branch path.
                if (!context.occupiedAreas.has(next)) {
                    queue.push({ areaId: next, distance: current.distance + 1 });
                }
            }
        }
        return targets;
    }

    generateMoves(game, side, bases) {
        const friendlyOwners = new Set(getFriendlyOwners(game, side));
        const friendlyNodes = getTeamAliveNodes(game, side);
        const friendlyAreas = new Set(friendlyNodes.map(node => node.areaId));
        const enemyAreas = new Set(game.getAliveNodes()
            .filter(node => !friendlyOwners.has(node.owner))
            .map(node => node.areaId));
        const growthContext = this.ruleEngine.createGrowthContext(game, side);
        const enemyBaseIds = getEnemyBaseIds(game, side, bases);
        const classicEnemyBaseId = isClassicDuel(game) ? enemyBaseIds[0] ?? null : null;
        const moves = [];
        for (const parent of friendlyNodes) {
            if (parent.isFrozen) continue;
            const sharedBaseParent = parent.isRoot && parent.owner !== side &&
                friendlyOwners.has(parent.owner);
            if (parent.isRoot && (parent.hasUsedRootGrowth || parent.childrenIds.length > 0) &&
                !sharedBaseParent) {
                continue;
            }
            const isFirstRootBranch = parent.isRoot && !parent.hasUsedRootGrowth &&
                parent.childrenIds.length === 0;
            const targets = isFirstRootBranch
                ? this.getRootGrowthTargets(parent, growthContext)
                : (this.adjacency[parent.areaId] || []);
            for (const targetAreaId of targets) {
                if (!this.areaCenters[targetAreaId - 1] || friendlyAreas.has(targetAreaId)) continue;
                const result = this.ruleEngine.canGrow(game, parent, targetAreaId, {
                    ownBaseId: bases[side],
                    enemyBaseId: classicEnemyBaseId,
                    context: growthContext
                });
                if (!result.allowed) continue;
                const center = this.areaCenters[targetAreaId - 1];
                moves.push({
                    parentNodeId: parent.id,
                    targetAreaId,
                    x: center[0],
                    y: center[1],
                    attacks: enemyAreas.has(targetAreaId)
                });
            }
        }
        return moves;
    }

    distanceToBase(game, side, baseId) {
        let positionCache = this.distanceCache.get(game);
        if (!positionCache) {
            positionCache = new Map();
            this.distanceCache.set(game, positionCache);
        }
        const cacheKey = `${side}:${baseId}`;
        if (positionCache.has(cacheKey)) return positionCache.get(cacheKey);

        const occupied = new Set(game.getAliveNodes().map(node => node.areaId));
        const queue = [];
        const distance = new Map();
        for (const node of getTeamAliveNodes(game, side)) {
            if (distance.has(node.areaId)) continue;
            distance.set(node.areaId, 0);
            queue.push(node.areaId);
        }

        let best = Infinity;
        for (let head = 0; head < queue.length; head++) {
            const current = queue[head];
            const currentDistance = distance.get(current);
            if (current === baseId) {
                best = currentDistance;
                break;
            }
            for (const next of this.adjacency[current] || []) {
                if (distance.has(next)) continue;
                if (occupied.has(next) && next !== baseId) continue;
                distance.set(next, currentDistance + 1);
                queue.push(next);
            }
        }

        positionCache.set(cacheKey, best);
        return best;
    }

    softDistanceToBase(game, side, baseId) {
        let positionCache = this.distanceCache.get(game);
        if (!positionCache) {
            positionCache = new Map();
            this.distanceCache.set(game, positionCache);
        }
        const cacheKey = `soft:${side}:${baseId}`;
        if (positionCache.has(cacheKey)) return positionCache.get(cacheKey);

        const friendlyOwners = new Set(getFriendlyOwners(game, side));
        const enemyOccupied = new Set(game.getAliveNodes()
            .filter(node => !friendlyOwners.has(node.owner))
            .map(node => node.areaId));
        const distances = new Map();
        const heap = [];
        const push = item => {
            heap.push(item);
            let index = heap.length - 1;
            while (index > 0) {
                const parent = Math.floor((index - 1) / 2);
                if (heap[parent].distance <= item.distance) break;
                heap[index] = heap[parent];
                index = parent;
            }
            heap[index] = item;
        };
        const pop = () => {
            const first = heap[0];
            const last = heap.pop();
            if (heap.length) {
                let index = 0;
                while (true) {
                    const left = index * 2 + 1;
                    const right = left + 1;
                    if (left >= heap.length) break;
                    const child = right < heap.length &&
                        heap[right].distance < heap[left].distance ? right : left;
                    if (heap[child].distance >= last.distance) break;
                    heap[index] = heap[child];
                    index = child;
                }
                heap[index] = last;
            }
            return first;
        };

        for (const node of getTeamAliveNodes(game, side)) {
            if (distances.has(node.areaId)) continue;
            distances.set(node.areaId, 0);
            push({ areaId: node.areaId, distance: 0 });
        }

        let best = Infinity;
        while (heap.length) {
            const current = pop();
            if (current.distance !== distances.get(current.areaId)) continue;
            if (current.areaId === baseId) {
                best = current.distance;
                break;
            }
            for (const next of this.adjacency[current.areaId] || []) {
                const stepCost = next !== baseId && enemyOccupied.has(next) ? 3 : 1;
                const nextDistance = current.distance + stepCost;
                if (nextDistance >= (distances.get(next) ?? Infinity)) continue;
                distances.set(next, nextDistance);
                push({ areaId: next, distance: nextDistance });
            }
        }

        positionCache.set(cacheKey, best);
        return best;
    }

    getGrowthMetrics(game, side, bases) {
        const previousTurn = game.currentTurn;
        this.setSideToMove(game, side);
        try {
            const context = this.ruleEngine.createGrowthContext(game, side);
            const enemyBaseIds = getEnemyBaseIds(game, side, bases);
            const enemyBaseIdSet = new Set(enemyBaseIds);
            const classicEnemyBaseId = isClassicDuel(game) ? enemyBaseIds[0] ?? null : null;
            const friendlyOwners = new Set(getFriendlyOwners(game, side));
            const growthParentIds = new Set();
            let baseThreatCount = 0;

            for (const parent of getTeamAliveNodes(game, side)) {
                if (parent.isFrozen) continue;
                const sharedBaseParent = parent.isRoot && parent.owner !== side &&
                    friendlyOwners.has(parent.owner);
                if (parent.isRoot && (parent.hasUsedRootGrowth || parent.childrenIds.length > 0) &&
                    !sharedBaseParent) {
                    continue;
                }
                const isFirstRootBranch = parent.isRoot && !parent.hasUsedRootGrowth &&
                    parent.childrenIds.length === 0;
                const targets = isFirstRootBranch
                    ? this.getRootGrowthTargets(parent, context)
                    : (this.adjacency[parent.areaId] || []);
                const options = {
                    ownBaseId: bases[side],
                    enemyBaseId: classicEnemyBaseId,
                    context
                };

                let hasLegalMove = false;
                let hasBaseThreat = false;
                for (const targetAreaId of targets) {
                    if (!this.areaCenters[targetAreaId - 1]) continue;
                    const allowed = this.ruleEngine.canGrow(
                        game, parent, targetAreaId, options
                    ).allowed;
                    if (!allowed) continue;
                    if (enemyBaseIdSet.has(targetAreaId)) {
                        hasBaseThreat = true;
                    }
                    hasLegalMove = true;
                }
                if (hasBaseThreat) baseThreatCount++;
                if (hasLegalMove) growthParentIds.add(parent.id);
            }

            return {
                growthHeadroom: growthParentIds.size,
                baseThreatCount,
                growthParentIds
            };
        } finally {
            this.setSideToMove(game, previousTurn);
        }
    }

    simulateMove(game, move, side, bases, { alreadyValidated = false } = {}) {
        const next = game.clone();
        next.currentTurn = side;
        const parent = next.getNode(move.parentNodeId);
        if (!parent) return null;
        if (!alreadyValidated) {
            const enemyBaseIds = getEnemyBaseIds(next, side, bases);
            const validation = this.ruleEngine.canGrow(next, parent, move.targetAreaId, {
                ownBaseId: bases[side],
                enemyBaseId: isClassicDuel(next) ? enemyBaseIds[0] ?? null : null
            });
            if (!validation.allowed) return null;
        }
        const child = next.addNode(parent.id, move.x, move.y, move.targetAreaId, side);
        if (!child) return null;

        const targetBaseOwner = getLiveOpponentOwners(game, side)
            .find(owner => bases[owner] === move.targetAreaId) || null;
        if (isClassicDuel(game) && targetBaseOwner) {
            next.isGameOver = true;
            return next;
        }

        const defender = next.getAliveNodes().find(node =>
            node.id !== child.id && !isFriendly(next, node.owner, side) &&
            node.areaId === move.targetAreaId
        );
        if (defender) {
            const capturedBaseOwner = targetBaseOwner &&
                bases[targetBaseOwner] === move.targetAreaId ? targetBaseOwner : null;
            const combat = resolveCombat(next, child, defender, { capturedBaseOwner });
            if (combat.nodesToDelete.length) next.deleteNodes(combat.nodesToDelete);
            if (combat.freezeTargetId) {
                const frozen = next.getNode(combat.freezeTargetId);
                if (frozen) frozen.isFrozen = true;
            }
        }

        for (const owner of next.turnOrder) {
            if (!next.getPlayerRootNodes(owner).length && !next.isPlayerEliminated(owner)) {
                next.eliminatePlayer(owner);
            }
        }
        const aliveTeams = new Set(next.getAlivePlayerIds().map(owner => next.getTeam(owner)));
        if (aliveTeams.size <= 1) {
            next.isGameOver = true;
            return next;
        }
        if (!getTeamRoots(next, side).length) {
            next.isGameOver = true;
            return next;
        }

        for (const node of next.getAliveNodesByOwner(side)) node.isFrozen = false;
        next.switchTurn();
        return next;
    }

    simulatePass(game, side) {
        const next = game.clone();
        next.currentTurn = side;
        for (const node of next.getAliveNodesByOwner(side)) node.isFrozen = false;
        next.switchTurn();
        return next;
    }
}
