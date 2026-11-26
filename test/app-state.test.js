import test from 'node:test';
import assert from 'node:assert/strict';
import { AppState } from '../static/js/app/AppState.js';
import { defaultPlayers } from '../static/js/game/PlayerConfig.js';

test('application starts at the main menu', () => {
    const app = new AppState();
    assert.equal(app.screen, 'menu');
    assert.equal(app.matchConfig, null);
});

test('setup navigation does not create a match', () => {
    const app = new AppState();
    assert.equal(app.openSetup(), 'setup');
    assert.equal(app.matchConfig, null);
});

test('starting a match stores an immutable configuration snapshot', () => {
    const app = new AppState();
    const config = { mode: 'pve', difficulty: 'hard', playerSide: 'red' };
    const saved = app.startMatch(config);
    config.difficulty = 'easy';
    assert.equal(app.screen, 'game');
    assert.equal(saved.difficulty, 'hard');
    assert.equal(Object.isFrozen(saved), true);
});

test('invalid match configurations are rejected', () => {
    const app = new AppState();
    assert.throws(() => app.startMatch({ mode: 'coop', difficulty: 'hard', playerSide: 'red' }), TypeError);
    assert.equal(app.startMatch({ mode: 'pvp', difficulty: 'expert', playerSide: 'red' }).difficulty, 'expert');
    assert.throws(() => app.startMatch({ mode: 'pvp', difficulty: 'hard', playerSide: 'blue' }), TypeError);
});

test('application state accepts an eight-player match', () => {
    const app = new AppState();
    const players = defaultPlayers(8);
    const config = app.startMatch({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red', players,
        controllers: Object.fromEntries(players.map(player => [player.id, 'human'])),
        teamMode: 'ffa'
    });
    assert.equal(config.players.length, 8);
});

test('returning to the menu does not mutate the match configuration', () => {
    const app = new AppState();
    app.startMatch({ mode: 'pvp', difficulty: 'medium', playerSide: 'red' });
    app.returnToMenu();
    assert.equal(app.screen, 'menu');
    assert.equal(app.matchConfig.mode, 'pvp');
});

test('result, replay, and LAN room are valid navigation states', () => {
    const app = new AppState();
    app.startMatch({ mode: 'pvp', difficulty: 'medium', playerSide: 'red' });
    assert.equal(app.navigate('result'), 'result');
    assert.equal(app.openReplay(), 'replay');
    assert.equal(app.navigate('lan'), 'lan');
    assert.equal(app.screen, 'lan');
    assert.throws(() => app.navigate('unknown'), TypeError);
});

test('all four AI difficulty levels are accepted by application state', () => {
    for (const difficulty of ['easy', 'medium', 'hard', 'expert']) {
        const app = new AppState();
        const config = app.startMatch({ mode: 'pve', difficulty, playerSide: 'blue' });
        assert.equal(config.difficulty, difficulty);
        assert.equal(config.playerSide, 'blue');
        assert.equal(app.screen, 'game');
    }
});

test('per-side controllers and turn advance mode are validated and snapshotted', () => {
    const app = new AppState();
    const config = app.startMatch({
        mode: 'pve', difficulty: 'hard', playerSide: 'red',
        controllers: { red: 'ai', blue: 'human' }, advanceMode: 'manual'
    });
    assert.deepEqual(config.controllers, { red: 'ai', blue: 'human' });
    assert.equal(config.advanceMode, 'manual');
    assert.equal(Object.isFrozen(config.controllers), true);
    assert.throws(() => app.startMatch({
        mode: 'pve', difficulty: 'hard', playerSide: 'red',
        controllers: { red: 'robot', blue: 'human' }
    }), TypeError);
    assert.throws(() => app.startMatch({
        mode: 'pve', difficulty: 'hard', playerSide: 'red', advanceMode: 'later'
    }), TypeError);
});

test('map seeds are validated and included in the match snapshot', () => {
    const app = new AppState();
    const config = app.startMatch({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 1200, height: 900, areaCount: 30, seed: 20261125 }
    });
    assert.deepEqual(config.map, { width: 1200, height: 900, areaCount: 30, seed: 20261125 });
    assert.throws(() => app.startMatch({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 1200, height: 900, areaCount: 30, seed: -1 }
    }), TypeError);
});

test('per-side AI difficulties are validated and snapshotted', () => {
    const app = new AppState();
    const config = app.startMatch({
        mode: 'pve', difficulty: 'hard', playerSide: 'red',
        controllers: { red: 'ai', blue: 'ai' },
        difficulties: { red: 'easy', blue: 'expert' }
    });
    assert.deepEqual(config.difficulties, { red: 'easy', blue: 'expert' });
    assert.equal(Object.isFrozen(config.difficulties), true);
    assert.throws(() => app.startMatch({
        mode: 'pve', difficulty: 'hard', playerSide: 'red',
        difficulties: { red: 'unknown', blue: 'expert' }
    }), TypeError);
});
