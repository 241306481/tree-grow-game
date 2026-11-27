import {
    getFriendlyBaseIds,
    getFriendlyOwners,
    getEnemyBaseIds,
    getEnemyTeamRepresentatives,
    getLiveOpponentOwners,
    getTeamAliveNodes,
    getTeamRoots,
    isFriendly
} from './PlayerRelations.js';

const WIN_SCORE = 100000;

/**
 * Scores positions from one player's perspective.
 * Rule simulation remains injected from AIController so this module never
 * duplicates growth, combat, freeze, or turn-transition rules.
 */
export class PositionEvaluator {
    constructor({ adjacency, distanceToBase, softDistanceToBase, getGrowthMetrics, simulateMove, profile }) {
        this.adjacency = adjacency || {};
        this.distanceToBase = distanceToBase;
        this.softDistanceToBase = softDistanceToBase;
        this.getGrowthMetrics = getGrowthMetrics;
        this.metricsCache = new WeakMap();
        this.simulateMove = simulateMove;
        this.profile = profile;
    }

    _nearestBase(game, side, baseIds) {
        let best = null;
        for (const baseId of baseIds) {
            const distance = this.distanceToBase(game, side, baseId);
            if (!best || distance < best.distance) best = { baseId, distance };
        }
        return best;
    }

    _nearestThreat(game, side, bases) {
        const friendlyBases = getFriendlyBaseIds(game, side, bases);
        if (!friendlyBases.length) return Infinity;
        let best = Infinity;
        for (const enemy of getEnemyTeamRepresentatives(game, side)) {
            for (const baseId of friendlyBases) {
                const distance = this.distanceToBase(game, enemy, baseId);
                if (distance < best) best = distance;
            }
        }
        return best;
    }

    scoreMove(game, move, side, bases, simulatedNext = null) {
        const next = simulatedNext || this.simulateMove(game, move, side, bases);
        if (!next) return -WIN_SCORE;
        if (next.isGameOver) {
            return this.evaluateState(next, side, bases);
        }

        const enemyBaseIds = getEnemyBaseIds(game, side, bases);
        const nearestBefore = this._nearestBase(game, side, enemyBaseIds);
        const beforeDistance = nearestBefore?.distance ?? Infinity;
        const nextEnemyBaseIds = getEnemyBaseIds(next, side, bases);
        const sameBaseStillEnemy = nearestBefore && nextEnemyBaseIds.includes(nearestBefore.baseId);
        const afterDistance = sameBaseStillEnemy
            ? this.distanceToBase(next, side, nearestBefore.baseId)
            : (nearestBefore ? 0 : Infinity);
        const progress = Number.isFinite(beforeDistance) && Number.isFinite(afterDistance)
            ? beforeDistance - afterDistance
            : (Number.isFinite(afterDistance) ? 1 : 0);

        const profile = this.profile;
        let score = progress * 95 * profile.progressWeight;
        const enemyOwners = getLiveOpponentOwners(game, side);
        if (move.attacks) {
            const beforeEnemyNodes = enemyOwners.reduce((total, owner) =>
                total + game.getAliveNodesByOwner(owner).length, 0);
            const afterEnemyNodes = enemyOwners.reduce((total, owner) =>
                total + next.getAliveNodesByOwner(owner).length, 0);
            score += (beforeEnemyNodes - afterEnemyNodes) * 85 * profile.attackWeight;
            const beforeRoots = enemyOwners.reduce((total, owner) =>
                total + game.getPlayerRootNodes(owner).length, 0);
            const afterRoots = enemyOwners.reduce((total, owner) =>
                total + next.getPlayerRootNodes(owner).length, 0);
            score += (beforeRoots - afterRoots) * 900 * profile.rootAttackWeight;
        }

        const capturedOwners = enemyOwners.filter(owner => bases[owner] === move.targetAreaId);
        for (const owner of capturedOwners) {
            const beforeRoots = game.getPlayerRootNodes(owner).length;
            const afterRoots = next.getPlayerRootNodes(owner).length;
            if (beforeRoots > 0 && afterRoots === 0) {
                score += 3600 * profile.rootAttackWeight;
            } else {
                score += (beforeRoots - afterRoots) * 1200 * profile.rootAttackWeight;
            }
        }

        const ownAreaGain = getTeamAliveNodes(next, side).length -
            getTeamAliveNodes(game, side).length;
        score += ownAreaGain * 8 * profile.expansionWeight;

        const ownThreat = this._nearestThreat(next, side, bases);
        if (Number.isFinite(ownThreat)) score -= Math.max(0, 5 - ownThreat) * 24 * profile.safetyWeight;

        // Structural value: preserve branching flexibility and avoid leaving
        // the newly created frontier as an isolated, immediately vulnerable leaf.
        const newNode = next.getAliveNodes().find(node =>
            node.owner === side && node.areaId === move.targetAreaId
        );
        if (newNode) {
            const parent = next.getNode(newNode.parentId);
            if (parent && parent.childrenIds.length >= 2) score += 10 * profile.branchingWeight;
            if (parent && parent.isRoot) score += 6 * profile.structureWeight;
        }
        return score;
    }

    getStructuralMetrics(game, side, bases) {
        let cache = this.metricsCache.get(game);
        if (!cache) {
            cache = new Map();
            this.metricsCache.set(game, cache);
        }
        const enemyBaseIds = getEnemyBaseIds(game, side, bases);
        const friendlyOwners = getFriendlyOwners(game, side);
        const cacheKey = `${side}:${friendlyOwners.join(',')}:${bases[side] ?? ''}:${enemyBaseIds.join(',')}:${getFriendlyBaseIds(game, side, bases).join(',')}`;
        if (cache.has(cacheKey)) return cache.get(cacheKey);

        let unsafeRoots = 0;
        let rootChainRisk = 0;
        for (const root of getTeamRoots(game, side)) {
            const firstChild = root.childrenIds
                .map(childId => game.getNode(childId))
                .find(Boolean);
            if (!firstChild || firstChild.getDegree() <= 3) {
                unsafeRoots++;
                let cursor = firstChild;
                const visited = new Set();
                while (cursor && !visited.has(cursor.id)) {
                    visited.add(cursor.id);
                    rootChainRisk++;
                    if (cursor.childrenIds.length !== 1) break;
                    cursor = game.getNode(cursor.childrenIds[0]);
                }
            }
        }

        const growth = this.getGrowthMetrics(game, side, bases);
        const enemyBaseIdSet = new Set(enemyBaseIds);
        const siegePreFortressIds = new Set();
        const siegeFortressIds = new Set();
        for (const node of getTeamAliveNodes(game, side)) {
            const adjacent = this.adjacency[node.areaId] || [];
            if (!adjacent.some(areaId => enemyBaseIdSet.has(areaId))) continue;
            if (node.getDegree() > 3) {
                siegeFortressIds.add(node.id);
            } else if (node.getDegree() === 3 && growth.growthParentIds.has(node.id)) {
                siegePreFortressIds.add(node.id);
            }
        }

        // Soft distance is only a fallback when the hard legal route is blocked.
        // Keep it lazy so ordinary reachable positions avoid an unnecessary Dijkstra pass.
        const evaluator = this;
        let softDistanceResolved = false;
        let softDistanceValue;
        const metrics = Object.freeze({
            unsafeRoots,
            rootChainRisk,
            get softDistanceToBase() {
                if (!softDistanceResolved) {
                    softDistanceValue = enemyBaseIds.length
                        ? Math.min(...enemyBaseIds.map(baseId =>
                            evaluator.softDistanceToBase(game, side, baseId)))
                        : Infinity;
                    softDistanceResolved = true;
                }
                return softDistanceValue;
            },
            growthHeadroom: growth.growthHeadroom,
            baseThreatCount: growth.baseThreatCount,
            siegePreFortressCount: siegePreFortressIds.size,
            siegeFortressCount: siegeFortressIds.size,
            siegeCount: siegePreFortressIds.size + siegeFortressIds.size
        });
        cache.set(cacheKey, metrics);
        return metrics;
    }

    _terminalValue(game, perspective) {
        if (!getTeamRoots(game, perspective).length) return -WIN_SCORE;
        if (!getEnemyTeamRepresentatives(game, perspective).length) return WIN_SCORE;
        return isFriendly(game, game.currentTurn, perspective) ? WIN_SCORE : -WIN_SCORE;
    }

    evaluateState(game, perspective, bases) {
        const ownRoots = getTeamRoots(game, perspective).length;
        const enemyRepresentatives = getEnemyTeamRepresentatives(game, perspective);
        const enemyRootCounts = enemyRepresentatives.map(owner =>
            getTeamRoots(game, owner).length);
        const enemyRoots = enemyRootCounts.length ? Math.max(...enemyRootCounts) : 0;
        if (ownRoots === 0) return -WIN_SCORE;
        if (!enemyRepresentatives.length || enemyRoots === 0) return WIN_SCORE;
        if (game.isGameOver) return this._terminalValue(game, perspective);

        const enemyBaseIds = getEnemyBaseIds(game, perspective, bases);
        const ownNearest = this._nearestBase(game, perspective, enemyBaseIds);
        const ownDistance = ownNearest?.distance ?? Infinity;
        const enemyDistance = this._nearestThreat(game, perspective, bases);
        const ownNodes = getTeamAliveNodes(game, perspective).length;
        const enemyNodeCounts = enemyRepresentatives.map(owner =>
            getTeamAliveNodes(game, owner).length);
        const enemyMaxNodes = enemyNodeCounts.length ? Math.max(...enemyNodeCounts) : 0;
        const enemyAverageNodes = enemyNodeCounts.length
            ? enemyNodeCounts.reduce((total, value) => total + value, 0) / enemyNodeCounts.length
            : 0;
        const enemyAverageRoots = enemyRootCounts.length
            ? enemyRootCounts.reduce((total, value) => total + value, 0) / enemyRootCounts.length
            : 0;
        const ownMetrics = this.getStructuralMetrics(game, perspective, bases);
        const enemyMetricsList = enemyRepresentatives.map(owner =>
            this.getStructuralMetrics(game, owner, bases));
        const maxEnemyMetric = key => enemyMetricsList.length
            ? Math.max(...enemyMetricsList.map(metrics => metrics[key]))
            : 0;
        const enemyMetrics = {
            unsafeRoots: maxEnemyMetric('unsafeRoots'),
            rootChainRisk: maxEnemyMetric('rootChainRisk'),
            growthHeadroom: maxEnemyMetric('growthHeadroom'),
            baseThreatCount: maxEnemyMetric('baseThreatCount'),
            siegePreFortressCount: maxEnemyMetric('siegePreFortressCount'),
            siegeFortressCount: maxEnemyMetric('siegeFortressCount')
        };
        let enemySoftDistanceResolved = false;
        let enemySoftDistanceValue;
        const enemySoftDistance = () => {
            if (!enemySoftDistanceResolved) {
                enemySoftDistanceValue = enemyMetricsList.length
                    ? Math.min(...enemyMetricsList.map(metrics => metrics.softDistanceToBase))
                    : Infinity;
                enemySoftDistanceResolved = true;
            }
            return enemySoftDistanceValue;
        };

        const distanceValue = distance =>
            Number.isFinite(distance) ? Math.max(-500, 180 - distance * 42) : -260;
        const softDistanceValue = distance =>
            Number.isFinite(distance) ? Math.max(-260, 120 - distance * 24) : -260;
        const ownDistanceScore = Number.isFinite(ownDistance)
            ? distanceValue(ownDistance)
            : -260 + (softDistanceValue(ownMetrics.softDistanceToBase) + 260) *
                this.profile.softDistanceWeight;
        const enemyDistanceScore = Number.isFinite(enemyDistance)
            ? distanceValue(enemyDistance)
            : -260 + (softDistanceValue(enemySoftDistance()) + 260) *
                this.profile.softDistanceWeight;

        const ownStructure = this._structureValue(game, perspective);
        const enemyStructure = enemyRepresentatives.length
            ? Math.max(...enemyRepresentatives.map(owner => this._structureValue(game, owner)))
            : 0;
        const structuralScore =
            (enemyMetrics.unsafeRoots - ownMetrics.unsafeRoots) * this.profile.rootSafetyWeight +
            (enemyMetrics.rootChainRisk - ownMetrics.rootChainRisk) * this.profile.rootChainRiskWeight +
            (ownMetrics.growthHeadroom - enemyMetrics.growthHeadroom) * this.profile.growthHeadroomWeight +
            (ownMetrics.baseThreatCount - enemyMetrics.baseThreatCount) * this.profile.baseThreatWeight +
            (ownMetrics.siegePreFortressCount - enemyMetrics.siegePreFortressCount) * this.profile.siegePreparationWeight +
            (ownMetrics.siegeFortressCount - enemyMetrics.siegeFortressCount) * this.profile.siegeFortressWeight;

        return (ownDistanceScore - enemyDistanceScore) +
            (ownNodes - enemyMaxNodes) * 5 +
            (ownNodes - enemyAverageNodes) * 2 +
            (ownRoots - enemyRoots) * 160 +
            (ownRoots - enemyAverageRoots) * 60 +
            (ownStructure - enemyStructure) * this.profile.structureWeight +
            structuralScore;
    }

    _structureValue(game, side) {
        let value = 0;
        for (const node of getTeamAliveNodes(game, side)) {
            const degree = node.getDegree();
            if (node.isRoot) value += 8;
            if (node.childrenIds.length >= 2) value += 12 + node.childrenIds.length * 3;
            if (degree > 3) value += 18;
            if (node.isFrozen) value -= 10;
            if (node.childrenIds.length === 0 && !node.isRoot) value += 1;
        }
        return value;
    }
}
