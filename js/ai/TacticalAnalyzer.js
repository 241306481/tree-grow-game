import {
    getFriendlyBaseIds,
    getLiveOpponentOwners,
    getTeamAliveNodes,
    getTeamRoots
} from './PlayerRelations.js';

function opponentSidesFor(game, side, provided = null) {
    if (Array.isArray(provided)) return provided;
    if (typeof provided === 'string') return [provided];
    if (typeof provided === 'function') return provided(game, side);
    return getLiveOpponentOwners(game, side);
}

/**
 * Tactical pattern detection over legal moves and authoritative simulations.
 * Opponent replies are generated and simulated once per position so immediate
 * wins and structural losses share the same authoritative result.
 */
export class TacticalAnalyzer {
    findImmediateWinningMove(moves, side, bases, isWinningMove = null) {
        if (typeof isWinningMove === 'function') {
            const winning = moves.find(isWinningMove);
            if (winning) return winning;
        }
        const terminalWin = moves.find(move => {
            const next = move._nextState;
            if (!next?.isGameOver) return false;
            return typeof next.getPlayerRootNodes !== 'function' ||
                getTeamRoots(next, side).length > 0;
        });
        if (terminalWin) return terminalWin;

        const baseKeys = bases && typeof bases === 'object' ? Object.keys(bases) : [];
        if (baseKeys.length === 2 && baseKeys.includes('red') && baseKeys.includes('blue')) {
            const enemyBaseId = bases[side === 'red' ? 'blue' : 'red'];
            return moves.find(move => move.targetAreaId === enemyBaseId) || null;
        }
        return null;
    }

    analyzeOpponentReplies(game, defenderSide, attackerSide, bases, generateMoves, simulateMove) {
        const risk = {
            immediateWinningMoves: 0,
            rootLossReplies: 0,
            maxRootLoss: 0,
            maxNodeLoss: 0,
            maxCascadeLoss: 0
        };
        const beforeNodes = getTeamAliveNodes(game, defenderSide);
        const beforeIds = new Set(beforeNodes.map(node => node.id));
        const beforeRoots = getTeamRoots(game, defenderSide);
        const beforeRootIds = new Set(beforeRoots.map(node => node.id));
        if (game.isGameOver || !beforeRoots.length) return risk;

        const attackers = Array.isArray(attackerSide) ? attackerSide : [attackerSide];
        const friendlyBaseIds = getFriendlyBaseIds(game, defenderSide, bases);
        const originalTurn = game.currentTurn;
        try {
            for (const attacker of attackers) {
                game.currentTurn = attacker;
                const replies = generateMoves(game, attacker, bases);
                for (const move of replies) {
                    if (friendlyBaseIds.includes(move.targetAreaId)) {
                        risk.immediateWinningMoves++;
                        continue;
                    }
                    if (!move.attacks) continue;

                    const next = move._nextState || simulateMove(game, move, attacker, bases);
                    if (!next) continue;
                    if (next.isGameOver && !getTeamRoots(next, defenderSide).length) {
                        risk.immediateWinningMoves++;
                    }

                    const afterNodes = getTeamAliveNodes(next, defenderSide);
                    const afterIds = new Set(afterNodes.map(node => node.id));
                    const removedIds = [...beforeIds].filter(id => !afterIds.has(id));
                    const afterRootIds = new Set(getTeamRoots(next, defenderSide).map(node => node.id));
                    const rootLoss = [...beforeRootIds].filter(id => !afterRootIds.has(id)).length;
                    const directTarget = beforeNodes.find(node => node.areaId === move.targetAreaId);
                    const directTargetId = directTarget?.id;
                    const cascadeLoss = removedIds.filter(id =>
                        id !== directTargetId && !beforeRootIds.has(id)
                    ).length;

                    if (rootLoss > 0) risk.rootLossReplies++;
                    risk.maxRootLoss = Math.max(risk.maxRootLoss, rootLoss);
                    risk.maxNodeLoss = Math.max(risk.maxNodeLoss, removedIds.length);
                    risk.maxCascadeLoss = Math.max(risk.maxCascadeLoss, cascadeLoss);
                }
            }
        } finally {
            game.currentTurn = originalTurn;
        }
        return risk;
    }

    countImmediateWinningMoves(game, side, bases, generateMoves, simulateMove, opponentSides = null) {
        const defenders = opponentSidesFor(game, side, opponentSides);
        let total = 0;
        for (const defender of defenders) {
            total += this.analyzeOpponentReplies(
                game, defender, side, bases, generateMoves, simulateMove
            ).immediateWinningMoves;
        }
        return total;
    }

    measureAttackRisk(game, defenderSide, attackerSide, bases, generateMoves, simulateMove) {
        const { immediateWinningMoves, ...risk } = this.analyzeOpponentReplies(
            game, defenderSide, attackerSide, bases, generateMoves, simulateMove
        );
        return risk;
    }

    rankDefenses(game, moves, side, bases, simulateMove, generateMoves, opponentSides = null) {
        const opponents = opponentSidesFor(game, side, opponentSides);
        const originalTurn = game.currentTurn;
        const analysisCache = new WeakMap();
        const analyze = state => {
            let result = analysisCache.get(state);
            if (!result) {
                result = this.analyzeOpponentReplies(
                    state, side, opponents, bases, generateMoves, simulateMove
                );
                analysisCache.set(state, result);
            }
            return result;
        };

        let currentThreats;
        try {
            currentThreats = this.analyzeOpponentReplies(
                game, side, opponents, bases, generateMoves, simulateMove
            ).immediateWinningMoves;
        } finally {
            game.currentTurn = originalTurn;
        }

        // Immediate wins remain the highest-priority tactical threat.
        if (currentThreats) {
            const ranked = moves.map(move => {
                const next = move._nextState || simulateMove(game, move, side, bases);
                if (!next) return { move, remainingThreats: Infinity };
                const remainingThreats = !getTeamRoots(next, side).length
                    ? Infinity
                    : next.isGameOver
                        ? 0
                        : analyze(next).immediateWinningMoves;
                return { move, remainingThreats };
            });
            const minimum = Math.min(...ranked.map(item => item.remainingThreats));
            return ranked
                .filter(item => item.remainingThreats === minimum)
                .map(item => item.move);
        }

        // Analyze each resulting position once. The same reply simulations
        // provide immediate-win, root-loss, total-loss, and cascade metrics.
        const rootRisk = moves.map(move => {
            const next = move._nextState || simulateMove(game, move, side, bases);
            if (!next || !getTeamRoots(next, side).length) {
                return { move, immediateWinningMoves: Infinity, maxRootLoss: Infinity,
                    rootLossReplies: Infinity, maxCascadeLoss: Infinity };
            }
            if (next.isGameOver) {
                return { move, immediateWinningMoves: 0, maxRootLoss: 0,
                    rootLossReplies: 0, maxCascadeLoss: 0 };
            }
            return { move, ...analyze(next) };
        });
        const finiteRisk = rootRisk.filter(item => Number.isFinite(item.maxRootLoss));
        if (!finiteRisk.length) return moves;

        const minimumImmediateWins = Math.min(...finiteRisk.map(item => item.immediateWinningMoves));
        const immediateSafe = finiteRisk.filter(item => item.immediateWinningMoves === minimumImmediateWins);
        const minimumRootLoss = Math.min(...immediateSafe.map(item => item.maxRootLoss));
        const rootSafe = immediateSafe.filter(item => item.maxRootLoss === minimumRootLoss);
        const minimumRootLossReplies = Math.min(...rootSafe.map(item => item.rootLossReplies));
        const rootStable = rootSafe.filter(item => item.rootLossReplies === minimumRootLossReplies);
        const minimumCascadeLoss = Math.min(...rootStable.map(item => item.maxCascadeLoss));
        return rootStable
            .filter(item => item.maxCascadeLoss === minimumCascadeLoss)
            .map(item => item.move);
    }
}
