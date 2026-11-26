import test from 'node:test';
import assert from 'node:assert/strict';
import { GameState } from '../static/js/game/GameState.js';

test('multiplayer turn order rotates through every player', () => {
    const game = new GameState({ turnOrder: ['red', 'blue', 'green'] });
    assert.deepEqual(game.turnOrder, ['red', 'blue', 'green']);
    game.addNode(null, 10, 10, 1, 'red');
    game.addNode(null, 30, 10, 2, 'blue');
    game.addNode(null, 50, 10, 3, 'green');
    assert.equal(game.currentTurn, 'red');
    assert.equal(game.switchTurn(), 'blue');
    assert.equal(game.switchTurn(), 'green');
    assert.equal(game.switchTurn(), 'red');
});

test('eliminated players are skipped and teams share friendly ownership', () => {
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green', 'gold'],
        teams: { red: 'A', blue: 'B', green: 'A', gold: 'B' }
    });
    assert.equal(game.isFriendly('red', 'green'), true);
    assert.equal(game.isFriendly('red', 'blue'), false);
    game.currentTurn = 'red';
    game.eliminatePlayer('blue');
    assert.equal(game.switchTurn(), 'green');
    game.currentTurn = 'green';
    assert.equal(game.switchTurn(), 'gold');
    game.currentTurn = 'gold';
    assert.equal(game.switchTurn(), 'red');
});

test('restoring a player removes the elimination marker', () => {
    const game = new GameState({ turnOrder: ['red', 'blue', 'green'] });
    game.eliminatePlayer('blue');
    game.eliminatePlayer('blue');
    game.restorePlayer('blue');
    assert.deepEqual(game.eliminatedPlayers, []);
    assert.equal(game.isPlayerEliminated('blue'), false);
});

test('teammates can share a node tree through serialization', () => {
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green'],
        teams: { red: 'A', blue: 'B', green: 'A' }
    });
    const redRoot = game.addNode(null, 10, 10, 1, 'red');
    game.currentTurn = 'green';
    const teammateNode = game.addNode(redRoot.id, 20, 20, 2, 'green');

    assert.ok(teammateNode);
    assert.equal(teammateNode.parentId, redRoot.id);
    const restored = GameState.fromJSON(game.toJSON());
    const restoredNode = restored.nodes.find(node => node.id === teammateNode.id);
    assert.equal(restoredNode.owner, 'green');
    assert.equal(restoredNode.parentId, redRoot.id);
    assert.equal(restored.nodes.find(node => node.id === redRoot.id).childrenIds.includes(teammateNode.id), true);
});

test('players can be added and removed dynamically during a match', () => {
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green'],
        teams: { red: 'A', blue: 'B', green: 'A' }
    });
    game.addNode(null, 10, 10, 1, 'red');
    game.addNode(null, 30, 10, 2, 'blue');
    game.addNode(null, 50, 10, 3, 'green');
    assert.equal(game.addPlayer('gold', 'B'), true);
    assert.deepEqual(game.turnOrder, ['red', 'blue', 'green', 'gold']);
    assert.equal(game.getTeam('gold'), 'B');
    assert.equal(game.addPlayer('gold', 'B'), false);
    game.currentTurn = 'gold';
    assert.equal(game.removePlayer('gold'), true);
    assert.deepEqual(game.turnOrder, ['red', 'blue', 'green']);
    assert.equal(game.currentTurn, 'green');
    assert.equal(game.removePlayer('blue'), true);
    assert.equal(game.removePlayer('green'), false);
});

test('removing a player promotes surviving teammate branches instead of deleting them', () => {
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green'],
        teams: { red: 'A', blue: 'B', green: 'A' }
    });
    const redRoot = game.addNode(null, 10, 10, 1, 'red');
    game.currentTurn = 'green';
    const teammateNode = game.addNode(redRoot.id, 20, 20, 2, 'green');
    assert.equal(game.removePlayer('red'), true);
    const survivor = game.nodes.find(node => node.id === teammateNode.id);
    assert.ok(survivor);
    assert.equal(survivor.parentId, null);
    assert.equal(survivor.isRoot, true);
    assert.equal(game.nodes.some(node => node.id === redRoot.id), false);
});

test('multiplayer serialization preserves order, teams, and eliminations', () => {
    const game = new GameState({
        turnOrder: ['red', 'blue', 'green'],
        teams: { red: 'A', blue: 'B', green: 'A' }
    });
    game.addNode(null, 10, 10, 1, 'red');
    game.eliminatePlayer('blue');
    const restored = GameState.fromJSON(game.toJSON());
    assert.deepEqual(restored.turnOrder, ['red', 'blue', 'green']);
    assert.deepEqual(restored.teams, { red: 'A', blue: 'B', green: 'A' });
    assert.deepEqual(restored.eliminatedPlayers, ['blue']);
});
