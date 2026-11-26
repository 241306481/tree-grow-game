import test from 'node:test';
import assert from 'node:assert/strict';
import { GameState } from '../static/js/game/GameState.js';
import { MatchHistory } from '../static/js/game/MatchHistory.js';
import { ReplaySaveValidator } from '../static/js/replay/ReplaySaveValidator.js';

function createFixture({ includeHistory = true } = {}) {
    const seeds = Array.from({ length: 50 }, (_, i) => [
        90 + (i % 10) * 170,
        100 + Math.floor(i / 10) * 200
    ]);
    const initial = new GameState();
    initial.addNode(null, seeds[0][0], seeds[0][1], 1, 'red');
    initial.addNode(null, seeds[1][0], seeds[1][1], 2, 'blue');
    const before = MatchHistory.capture({ gameState: initial.toJSON(), matchTracker: null, lastMatchResult: null });
    const afterGame = initial.clone();
    const child = afterGame.addNode(1, seeds[2][0], seeds[2][1], 3, 'red');
    afterGame.currentTurn = 'blue';
    const after = MatchHistory.capture({ gameState: afterGame.toJSON(), matchTracker: null, lastMatchResult: null });
    const history = MatchHistory.start(before);
    history.recordAction({
        side: 'red',
        action: { type: 'growth', owner: 'red', parentNodeId: 1, targetAreaId: 3, nodeId: child.id, isAttack: false },
        beforeSnapshot: before,
        afterSnapshot: after,
        completedAt: 10
    });
    const data = {
        schemaVersion: 2,
        gameState: afterGame.toJSON(),
        mapSeeds: seeds,
        redBaseId: 1,
        blueBaseId: 2,
        gamePhase: 'playing',
        isAIMode: false,
        playerSide: 'red',
        difficulty: 'medium',
        matchTracker: null,
        lastMatchResult: null,
        ...(includeHistory ? { matchHistory: history.toJSON() } : {})
    };
    return { data, before, after };
}

test('validates a complete history and returns an isolated normalized save', () => {
    const { data } = createFixture();
    const result = ReplaySaveValidator.validate(data);
    assert.equal(result.history.actionCount, 1);
    assert.equal(result.warnings.length, 0);
    assert.equal(result.metadata.redBaseId, 1);
    result.data.matchHistory.actions.length = 0;
    assert.equal(data.matchHistory.actions.length, 1);
});

test('validates multiplayer bases and rotates through every player', () => {
    const seeds = Array.from({ length: 50 }, (_, i) => [
        90 + (i % 10) * 170,
        100 + Math.floor(i / 10) * 200
    ]);
    const initial = new GameState({ turnOrder: ['red', 'blue', 'green'] });
    initial.addNode(null, seeds[0][0], seeds[0][1], 1, 'red');
    initial.addNode(null, seeds[1][0], seeds[1][1], 2, 'blue');
    initial.addNode(null, seeds[2][0], seeds[2][1], 3, 'green');
    const first = MatchHistory.capture({ gameState: initial.toJSON(), matchTracker: null, lastMatchResult: null });
    const afterRed = initial.clone();
    const redChild = afterRed.addNode(1, seeds[3][0], seeds[3][1], 4, 'red');
    afterRed.currentTurn = 'blue';
    const second = MatchHistory.capture({ gameState: afterRed.toJSON(), matchTracker: null, lastMatchResult: null });
    const afterBlue = afterRed.clone();
    const blueChild = afterBlue.addNode(2, seeds[4][0], seeds[4][1], 5, 'blue');
    afterBlue.currentTurn = 'green';
    const third = MatchHistory.capture({ gameState: afterBlue.toJSON(), matchTracker: null, lastMatchResult: null });
    const afterGreen = afterBlue.clone();
    const greenChild = afterGreen.addNode(3, seeds[5][0], seeds[5][1], 6, 'green');
    afterGreen.currentTurn = 'red';
    const fourth = MatchHistory.capture({ gameState: afterGreen.toJSON(), matchTracker: null, lastMatchResult: null });
    const history = MatchHistory.start(first);
    history.recordAction({
        side: 'red',
        action: { type: 'growth', owner: 'red', parentNodeId: 1, targetAreaId: 4, nodeId: redChild.id, isAttack: false },
        beforeSnapshot: first,
        afterSnapshot: second
    });
    history.recordAction({
        side: 'blue',
        action: { type: 'growth', owner: 'blue', parentNodeId: 2, targetAreaId: 5, nodeId: blueChild.id, isAttack: false },
        beforeSnapshot: second,
        afterSnapshot: third
    });
    history.recordAction({
        side: 'green',
        action: { type: 'growth', owner: 'green', parentNodeId: 3, targetAreaId: 6, nodeId: greenChild.id, isAttack: false },
        beforeSnapshot: third,
        afterSnapshot: fourth
    });
    const data = {
        schemaVersion: 2,
        gameState: afterGreen.toJSON(),
        mapSeeds: seeds,
        baseIds: { red: 1, blue: 2, green: 3 },
        gamePhase: 'playing',
        players: [
            { id: 'red', team: 'A', controller: 'human', difficulty: 'medium' },
            { id: 'blue', team: 'B', controller: 'ai', difficulty: 'hard' },
            { id: 'green', team: 'A', controller: 'human', difficulty: 'medium' }
        ],
        teamMode: 'teams',
        teams: { red: 'A', blue: 'B', green: 'A' },
        controllers: { red: 'human', blue: 'ai', green: 'human' },
        difficulties: { red: 'medium', blue: 'hard', green: 'medium' },
        playerSide: 'red',
        matchTracker: null,
        lastMatchResult: null,
        matchHistory: history.toJSON()
    };
    const result = ReplaySaveValidator.validate(data);
    assert.deepEqual(result.metadata.playerIds, ['red', 'blue', 'green']);
    assert.deepEqual(result.metadata.baseIds, { red: 1, blue: 2, green: 3 });
    assert.equal(result.metadata.teamMode, 'teams');
    assert.deepEqual(result.metadata.teams, { red: 'A', blue: 'B', green: 'A' });
    assert.equal(result.metadata.mode, 'pve');
    assert.equal(result.history.actionCount, 3);
});

test('accepts a recorded growth from a teammate node', () => {
    const seeds = Array.from({ length: 50 }, (_, i) => [
        90 + (i % 10) * 170,
        100 + Math.floor(i / 10) * 200
    ]);
    const teams = { red: 'A', blue: 'B', green: 'A' };
    const initial = new GameState({ turnOrder: ['red', 'blue', 'green'], teams });
    initial.addNode(null, seeds[0][0], seeds[0][1], 1, 'red');
    initial.addNode(null, seeds[1][0], seeds[1][1], 2, 'blue');
    initial.addNode(null, seeds[2][0], seeds[2][1], 3, 'green');
    const before = MatchHistory.capture({ gameState: initial.toJSON(), matchTracker: null, lastMatchResult: null });
    const afterGame = initial.clone();
    const child = afterGame.addNode(3, seeds[3][0], seeds[3][1], 4, 'red');
    afterGame.currentTurn = 'blue';
    const after = MatchHistory.capture({ gameState: afterGame.toJSON(), matchTracker: null, lastMatchResult: null });
    const history = MatchHistory.start(before);
    history.recordAction({
        side: 'red',
        action: { type: 'growth', owner: 'red', parentNodeId: 3, targetAreaId: 4, nodeId: child.id, isAttack: false, path: [3, 4] },
        beforeSnapshot: before,
        afterSnapshot: after
    });
    const data = {
        schemaVersion: 2,
        gameState: afterGame.toJSON(),
        mapSeeds: seeds,
        baseIds: { red: 1, blue: 2, green: 3 },
        gamePhase: 'playing',
        players: [
            { id: 'red', team: 'A', controller: 'human', difficulty: 'medium' },
            { id: 'blue', team: 'B', controller: 'ai', difficulty: 'hard' },
            { id: 'green', team: 'A', controller: 'human', difficulty: 'medium' }
        ],
        teamMode: 'teams',
        teams,
        controllers: { red: 'human', blue: 'ai', green: 'human' },
        difficulties: { red: 'medium', blue: 'hard', green: 'medium' },
        playerSide: 'red',
        matchTracker: null,
        lastMatchResult: null,
        matchHistory: history.toJSON()
    };

    const result = ReplaySaveValidator.validate(data);
    assert.equal(result.history.actionCount, 1);
    assert.deepEqual(result.data.gameState.teams, teams);
});

test('legacy save without history is replayable only as its saved position', () => {
    const { data } = createFixture({ includeHistory: false });
    const result = ReplaySaveValidator.validate(data);
    assert.equal(result.history.actionCount, 0);
    assert.equal(result.history.historyIncomplete, true);
    assert.equal(result.warnings.length, 1);
});

test('rejects invalid map, broken action chain, and mismatched history tip', () => {
    const invalidMap = createFixture().data;
    invalidMap.mapSeeds[0][0] = 9999;
    assert.throws(() => ReplaySaveValidator.validate(invalidMap), /地图种子/);

    const brokenChain = createFixture().data;
    brokenChain.matchHistory.actions[0].before.gameState.currentTurn = 'blue';
    assert.throws(() => ReplaySaveValidator.validate(brokenChain), /无法衔接/);

    const mismatchedTip = createFixture().data;
    mismatchedTip.gameState.currentTurn = 'red';
    assert.throws(() => ReplaySaveValidator.validate(mismatchedTip), /末端快照/);
});

test('rejects invalid node coordinates and unknown action types', () => {
    const invalidNode = createFixture().data;
    invalidNode.gameState.nodes[0].x = 1799;
    assert.throws(() => ReplaySaveValidator.validate(invalidNode), /地图区域不一致/);

    const invalidAction = createFixture().data;
    invalidAction.matchHistory.actions[0].action.type = 'teleport';
    assert.throws(() => ReplaySaveValidator.validate(invalidAction), /未知行动类型/);
});

test('skip actions are retained as timeline steps without requiring a map change', () => {
    const { data, after } = createFixture();
    const history = MatchHistory.fromJSON(data.matchHistory);
    const skipped = structuredClone(after);
    skipped.gameState.currentTurn = 'red';
    history.recordAction({
        side: 'blue',
        action: { type: 'skip', owner: 'blue' },
        beforeSnapshot: after,
        afterSnapshot: skipped,
        completedAt: 20
    });
    data.matchHistory = history.toJSON();
    data.gameState = skipped.gameState;
    const result = ReplaySaveValidator.validate(data);
    assert.equal(result.history.actionCount, 2);
    assert.equal(result.history.actions[1].action.type, 'skip');
});

test('rejects a growth record whose path or node sequence is inconsistent', () => {
    const disconnectedPath = createFixture().data;
    disconnectedPath.matchHistory.actions[0].action.path = [1, 1, 3];
    assert.throws(() => ReplaySaveValidator.validate(disconnectedPath), /不连通的地图路径/);

    const invalidNodeSequence = createFixture().data;
    invalidNodeSequence.matchHistory.actions[0].action.nodeId = 9;
    assert.throws(() => ReplaySaveValidator.validate(invalidNodeSequence), /新节点编号/);
});

test('rejects a history action recorded for the wrong side to move', () => {
    const wrongTurn = createFixture().data;
    wrongTurn.matchHistory.initialSnapshot.gameState.currentTurn = 'blue';
    wrongTurn.matchHistory.actions[0].before.gameState.currentTurn = 'blue';
    assert.throws(() => ReplaySaveValidator.validate(wrongTurn), /行动方与行动前回合不一致/);
});

test('validates custom finite map dimensions and area counts', () => {
    const map = { width: 1200, height: 900, areaCount: 20, seed: 20261125 };
    const seeds = Array.from({ length: map.areaCount }, (_, i) => [
        100 + (i % 5) * 220,
        100 + Math.floor(i / 5) * 190
    ]);
    const initial = new GameState();
    initial.addNode(null, seeds[0][0], seeds[0][1], 1, 'red');
    initial.addNode(null, seeds[1][0], seeds[1][1], 2, 'blue');
    const before = MatchHistory.capture({ gameState: initial.toJSON(), matchTracker: null, lastMatchResult: null });
    const afterGame = initial.clone();
    const child = afterGame.addNode(1, seeds[2][0], seeds[2][1], 3, 'red');
    afterGame.currentTurn = 'blue';
    const after = MatchHistory.capture({ gameState: afterGame.toJSON(), matchTracker: null, lastMatchResult: null });
    const history = MatchHistory.start(before);
    history.recordAction({
        side: 'red',
        action: { type: 'growth', owner: 'red', parentNodeId: 1, targetAreaId: 3, nodeId: child.id, isAttack: false },
        beforeSnapshot: before,
        afterSnapshot: after,
        completedAt: 10
    });
    const data = {
        schemaVersion: 2,
        gameState: afterGame.toJSON(),
        mapSeeds: seeds,
        map,
        redBaseId: 1,
        blueBaseId: 2,
        gamePhase: 'playing',
        matchTracker: null,
        lastMatchResult: null,
        matchHistory: history.toJSON()
    };
    const result = ReplaySaveValidator.validate(data);
    assert.deepEqual(result.metadata.map, map);
    assert.deepEqual(result.data.map, map);
    assert.equal(result.mapManager.width, map.width);
    assert.equal(result.mapAreas.length, map.areaCount);

    data.map = { ...map, areaCount: 21 };
    assert.throws(() => ReplaySaveValidator.validate(data), /地图种子/);
});

test('validates and normalizes independent per-side AI difficulties', () => {
    const data = createFixture().data;
    data.isAIMode = true;
    data.controllers = { red: 'ai', blue: 'ai' };
    data.difficulties = { red: 'easy', blue: 'expert' };
    const result = ReplaySaveValidator.validate(data);
    assert.deepEqual(result.metadata.difficulties, { red: 'easy', blue: 'expert' });
    assert.deepEqual(result.data.difficulties, { red: 'easy', blue: 'expert' });

    const legacy = createFixture().data;
    const legacyResult = ReplaySaveValidator.validate(legacy);
    assert.deepEqual(legacyResult.metadata.difficulties, { red: 'medium', blue: 'medium' });

    const invalid = createFixture().data;
    invalid.difficulties = { red: 'easy', blue: 'unknown' };
    assert.throws(() => ReplaySaveValidator.validate(invalid), /AI 难度/);
});
