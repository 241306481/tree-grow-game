import test from 'node:test';
import assert from 'node:assert/strict';
import { GameState } from '../game/GameState.js';
import { RuleEngine } from '../game/RuleEngine.js';
import { PLAYER_IDS } from '../game/PlayerConfig.js';
import { AIController } from './AIController.js';
import { TreeGrowAIAdapter } from './TreeGrowAIAdapter.js';
import { getDifficultyProfile } from './DifficultyProfiles.js';
import { getPositionKey } from './PositionKey.js';
import { SearchEngine } from './SearchEngine.js';
import { TacticalAnalyzer } from './TacticalAnalyzer.js';

function lineAdjacency(count) {
    const adjacency = {};
    for (let areaId = 1; areaId <= count; areaId++) {
        const neighbors = [];
        if (areaId > 1) neighbors.push(areaId - 1);
        if (areaId < count) neighbors.push(areaId + 1);
        adjacency[areaId] = neighbors;
    }
    return adjacency;
}

function centers(count) {
    return Array.from({ length: count }, (_, index) => [index * 10, 0]);
}

function addRoot(game, areaId, owner) {
    game.currentTurn = owner;
    return game.addNode(null, areaId * 10, 0, areaId, owner);
}

function createAdapter(adjacency, areaCenters) {
    return new TreeGrowAIAdapter({
        adjacency,
        areaCenters,
        profile: getDifficultyProfile('beginner')
    });
}

test('eight-player FFA AI returns a legal move for a non-red side', () => {
    const adjacency = lineAdjacency(24);
    const areaCenters = centers(24);
    const game = new GameState({ turnOrder: PLAYER_IDS });
    const roots = {};
    PLAYER_IDS.forEach((owner, index) => {
        roots[owner] = addRoot(game, 1 + index * 3, owner);
    });
    game.currentTurn = 'green';
    const baseIds = Object.fromEntries(
        PLAYER_IDS.map((owner, index) => [owner, 1 + index * 3])
    );

    const ai = new AIController('beginner', adjacency, areaCenters);
    const move = ai.getBestMove({ ...game.toJSON(), baseIds }, 'green');

    assert.ok(move);
    assert.equal(move.parentNodeId, roots.green.id);
    const restored = GameState.fromJSON(game.toJSON());
    restored.currentTurn = 'green';
    const validation = new RuleEngine({ adjacency }).canGrow(
        restored,
        restored.getNode(move.parentNodeId),
        move.targetAreaId,
        { ownBaseId: baseIds.green, enemyBaseId: null }
    );
    assert.equal(validation.allowed, true, validation.reason);
});

test('AI can extend a teammate root after it has already branched', () => {
    const adjacency = lineAdjacency(12);
    const areaCenters = centers(12);
    const teams = { red: 'A', green: 'A', blue: 'B', gold: 'B' };
    const game = new GameState({
        turnOrder: ['red', 'green', 'blue', 'gold'],
        teams
    });
    const redRoot = addRoot(game, 5, 'red');
    game.currentTurn = 'red';
    game.addNode(redRoot.id, 60, 0, 6, 'red');
    addRoot(game, 1, 'green');
    addRoot(game, 10, 'blue');
    addRoot(game, 12, 'gold');
    game.currentTurn = 'green';

    const adapter = createAdapter(adjacency, areaCenters);
    const bases = { red: 5, green: 1, blue: 10, gold: 12 };
    const moves = adapter.generateMoves(game, 'green', bases);

    assert.ok(moves.some(move =>
        move.parentNodeId === redRoot.id && move.targetAreaId === 4
    ));
});

test('capturing a base in multiplayer eliminates its owner without ending the match', () => {
    const adjacency = lineAdjacency(7);
    const areaCenters = centers(7);
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green', 'gold']
    });
    addRoot(game, 1, 'red');
    const blueRoot = addRoot(game, 2, 'blue');
    addRoot(game, 5, 'green');
    addRoot(game, 7, 'gold');
    game.currentTurn = 'blue';

    const adapter = createAdapter(adjacency, areaCenters);
    const bases = { red: 1, blue: 2, green: 5, gold: 7 };
    const next = adapter.simulateMove(game, {
        parentNodeId: blueRoot.id,
        targetAreaId: 1,
        x: 10,
        y: 0,
        attacks: true
    }, 'blue', bases, { alreadyValidated: true });

    assert.ok(next);
    assert.equal(next.isGameOver, false);
    assert.equal(next.isPlayerEliminated('red'), true);
    assert.equal(next.getPlayerRootNodes('red').length, 0);
    assert.equal(next.currentTurn, 'green');
    assert.ok(next.getAliveNodesByOwner('blue').some(node => node.areaId === 1));
});

test('capturing the last opposing base ends the multiplayer match', () => {
    const adjacency = lineAdjacency(7);
    const areaCenters = centers(7);
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green']
    });
    addRoot(game, 1, 'red');
    const blueRoot = addRoot(game, 2, 'blue');
    addRoot(game, 5, 'green');
    game.currentTurn = 'green';
    game.deleteNodes(game.getPlayerRootNodes('green').map(node => node.id));
    game.currentTurn = 'blue';

    const adapter = createAdapter(adjacency, areaCenters);
    const bases = { red: 1, blue: 2, green: 5 };
    const next = adapter.simulateMove(game, {
        parentNodeId: blueRoot.id,
        targetAreaId: 1,
        x: 10,
        y: 0,
        attacks: true
    }, 'blue', bases, { alreadyValidated: true });

    assert.ok(next);
    assert.equal(next.isGameOver, true);
    assert.equal(next.isPlayerEliminated('red'), true);
    assert.equal(next.currentTurn, 'blue');
});

test('position key distinguishes owners, teams, turn order, and eliminations', () => {
    const createState = (rootOwner, teams = null, turnOrder = null) => {
        const order = turnOrder || ['red', 'blue', 'green', 'gold'];
        const game = new GameState({
            turnOrder: order,
            teams: teams || { red: 'A', blue: 'B', green: 'A', gold: 'B' }
        });
        addRoot(game, 1, rootOwner);
        game.currentTurn = order[0];
        return game;
    };

    const greenRoot = createState('green');
    const goldRoot = createState('gold');
    assert.notEqual(getPositionKey(greenRoot), getPositionKey(goldRoot));

    const swappedTeams = createState('green', {
        red: 'A', blue: 'B', green: 'B', gold: 'A'
    });
    assert.notEqual(getPositionKey(greenRoot), getPositionKey(swappedTeams));

    const reordered = createState('green', null, ['red', 'green', 'blue', 'gold']);
    assert.notEqual(getPositionKey(greenRoot), getPositionKey(reordered));

    const eliminated = createState('green');
    eliminated.eliminatePlayer('blue');
    assert.notEqual(getPositionKey(greenRoot), getPositionKey(eliminated));
});

test('search supports consecutive maximizing turns for teammates', () => {
    const engine = new SearchEngine({ now: () => 0 });
    const applyMove = (state, move) => ({
        currentTurn: 'red',
        ply: state.ply + 1,
        path: [...state.path, move],
        isGameOver: false
    });
    const generateMoves = state => state.path[0] === 0 ? [0, 100] : [50, 50];
    const result = engine.search({
        rootState: { currentTurn: 'red', ply: 0, path: [], isGameOver: false },
        rootMoves: [0, 1],
        maxDepth: 2,
        timeBudgetMs: 100,
        getPositionKey: state => `${state.ply}:${state.path.join('.')}`,
        applyMove,
        generateMoves,
        evaluate: state => state.path.length > 1 ? state.path[1] : 0,
        orderMoves: (state, moves) => moves,
        isMaximizing: state => state.currentTurn === 'red'
    });

    assert.equal(result.move, 0);
    assert.equal(result.value, 100);
    assert.equal(result.completedDepth, 2);
});

test('tactical analysis counts immediate wins from every opponent', () => {
    const nodes = {
        blue: { id: 1, areaId: 1, isRoot: true },
        red: { id: 2, areaId: 2, isRoot: true },
        green: { id: 3, areaId: 3, isRoot: true }
    };
    const game = {
        turnOrder: ['blue', 'red', 'green'],
        currentTurn: 'blue',
        isGameOver: false,
        getFriendlyOwners: side => [side],
        isFriendly: (a, b) => a === b,
        getTeam: owner => owner,
        getPlayerRootNodes: owner => nodes[owner] ? [nodes[owner]] : [],
        getAliveNodesByOwner: owner => nodes[owner] ? [nodes[owner]] : []
    };
    const generateMoves = (state, attacker) => attacker === 'blue'
        ? [{ targetAreaId: 2, attacks: false }, { targetAreaId: 3, attacks: false }]
        : [];
    const analyzer = new TacticalAnalyzer();

    const total = analyzer.countImmediateWinningMoves(
        game, 'blue', { blue: 1, red: 2, green: 3 }, generateMoves, () => null
    );

    assert.equal(total, 2);
});

test('adapter normalizes base ids for every player in an eight-player match', () => {
    const adjacency = lineAdjacency(8);
    const areaCenters = centers(8);
    const adapter = createAdapter(adjacency, areaCenters);
    const baseIds = Object.fromEntries(
        PLAYER_IDS.map((owner, index) => [owner, index + 1])
    );
    const bases = adapter.getBases({ turnOrder: PLAYER_IDS, baseIds });
    assert.deepEqual(bases, baseIds);

    assert.throws(() => adapter.getBases({
        turnOrder: PLAYER_IDS,
        baseIds: { ...baseIds, pink: 1 }
    }), /基地/);
    assert.throws(() => adapter.getBases({
        turnOrder: PLAYER_IDS,
        baseIds: Object.fromEntries(PLAYER_IDS.slice(0, 7).map((owner, index) => [owner, index + 1]))
    }), /基地/);
});
