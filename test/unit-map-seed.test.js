import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeededRandom, normalizeMapSeed, MAX_MAP_SEED } from '../static/js/core/MapSeed.js';

test('map seeds accept unsigned 32-bit integers and reject invalid values', () => {
    assert.equal(normalizeMapSeed(0), 0);
    assert.equal(normalizeMapSeed('12345'), 12345);
    assert.equal(normalizeMapSeed(MAX_MAP_SEED), MAX_MAP_SEED);
    assert.equal(normalizeMapSeed(null), null);
    assert.equal(normalizeMapSeed(''), null);
    assert.equal(normalizeMapSeed(-1), null);
    assert.equal(normalizeMapSeed(MAX_MAP_SEED + 1), null);
    assert.equal(normalizeMapSeed(1.5), null);
    assert.equal(normalizeMapSeed('not-a-seed'), null);
});

test('the same seed always produces the same random sequence', () => {
    const first = createSeededRandom(20261125);
    const second = createSeededRandom(20261125);
    const third = createSeededRandom(20261126);
    const firstValues = Array.from({ length: 12 }, () => first());
    assert.deepEqual(firstValues, Array.from({ length: 12 }, () => second()));
    assert.notDeepEqual(firstValues, Array.from({ length: 12 }, () => third()));
});
