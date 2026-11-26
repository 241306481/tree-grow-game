import test from 'node:test';
import assert from 'node:assert/strict';
import { createRematchConfig } from '../static/js/app/RematchConfig.js';

test('rematch preserves PVP configuration as a fresh immutable snapshot', () => {
    const previous = Object.freeze({ mode: 'pvp', difficulty: 'medium', playerSide: 'red' });
    const next = createRematchConfig(previous);
    assert.deepEqual(next, previous);
    assert.notEqual(next, previous);
    assert.equal(Object.isFrozen(next), true);
});

test('rematch preserves PVE mode and every supported AI difficulty', () => {
    for (const difficulty of ['easy', 'medium', 'hard', 'expert']) {
        assert.deepEqual(
            createRematchConfig({ mode: 'pve', difficulty, playerSide: 'blue' }),
            { mode: 'pve', difficulty, playerSide: 'blue' }
        );
    }
});

test('rematch rejects incomplete or invalid configuration', () => {
    assert.throws(() => createRematchConfig(null), TypeError);
    assert.throws(() => createRematchConfig({ mode: 'pve', difficulty: 'unknown', playerSide: 'red' }), TypeError);
    assert.throws(() => createRematchConfig({ mode: 'pvp', difficulty: 'easy', playerSide: 'blue' }), TypeError);
    assert.deepEqual(createRematchConfig({ mode: 'pve', difficulty: 'hard', playerSide: 'red' }),
        { mode: 'pve', difficulty: 'hard', playerSide: 'red' });
});

test('rematch preserves live per-side controllers and turn advance mode', () => {
    const next = createRematchConfig({
        mode: 'pve', difficulty: 'expert', playerSide: 'blue',
        controllers: { red: 'ai', blue: 'human' }, advanceMode: 'manual'
    });
    assert.deepEqual(next, {
        mode: 'pve', difficulty: 'expert', playerSide: 'blue',
        controllers: { red: 'ai', blue: 'human' }, advanceMode: 'manual'
    });
    assert.equal(Object.isFrozen(next.controllers), true);
    assert.throws(() => createRematchConfig({
        mode: 'pve', difficulty: 'hard', playerSide: 'red',
        controllers: { red: 'robot', blue: 'human' }
    }), TypeError);
    assert.throws(() => createRematchConfig({
        mode: 'pve', difficulty: 'hard', playerSide: 'red', advanceMode: 'later'
    }), TypeError);
});

test('rematch preserves independent per-side AI difficulties', () => {
    const next = createRematchConfig({
        mode: 'pve', difficulty: 'expert', playerSide: 'red',
        controllers: { red: 'ai', blue: 'ai' },
        difficulties: { red: 'easy', blue: 'expert' }
    });
    assert.deepEqual(next.difficulties, { red: 'easy', blue: 'expert' });
    assert.equal(Object.isFrozen(next.difficulties), true);
    assert.throws(() => createRematchConfig({
        mode: 'pve', difficulty: 'hard', playerSide: 'red',
        difficulties: { red: 'easy', blue: 'unknown' }
    }), TypeError);
});

test('rematch preserves the rejoin setting and the expanded player limit', () => {
    const players = ['red', 'blue', 'green', 'gold', 'purple', 'cyan', 'orange', 'pink']
        .map(id => ({ id, team: id, controller: 'human', difficulty: 'medium' }));
    const next = createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red', players, allowRejoin: true
    });
    assert.equal(next.players.length, 8);
    assert.equal(next.allowRejoin, true);
    assert.throws(() => createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red', allowRejoin: 'yes'
    }), TypeError);
});

test('rematch preserves finite map dimensions and rejects invalid map settings', () => {
    const map = { width: 2400, height: 1600, areaCount: 80 };
    const next = createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red', map
    });
    assert.deepEqual(next.map, map);
    assert.notEqual(next.map, map);
    assert.equal(Object.isFrozen(next.map), true);
    assert.throws(() => createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 100, height: 1600, areaCount: 80 }
    }), TypeError);
    assert.throws(() => createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 2400, height: 1600, areaCount: 500 }
    }), TypeError);
    const maxMap = createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 2147483647, height: 2147483647, areaCount: 50 }
    });
    assert.equal(maxMap.map.width, 2147483647);
    assert.equal(maxMap.map.height, 2147483647);

    const seeded = createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 2400, height: 1600, areaCount: 80, seed: 20261125 }
    });
    assert.deepEqual(seeded.map, { width: 2400, height: 1600, areaCount: 80, seed: 20261125 });
    assert.throws(() => createRematchConfig({
        mode: 'pvp', difficulty: 'medium', playerSide: 'red',
        map: { width: 2400, height: 1600, areaCount: 80, seed: 'invalid' }
    }), TypeError);
});
