import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateCanvasFit, clampPanOffset, calculateZoomOffset } from '../static/js/renderer/Viewport.js';

test('pan limits align every map edge without leaving blank margins', () => {
    assert.equal(clampPanOffset(999, 300, 1000), 0);
    assert.equal(clampPanOffset(999, 1000, 300), 350);
    assert.equal(clampPanOffset(-999, 1000, 300), -350);
    assert.equal(clampPanOffset(999, 1000, 300) - 350, 0);
});

test('fit and zoom transforms stay finite', () => {
    const fit = calculateCanvasFit(800, 600, 1800, 1200);
    assert.deepEqual(fit, { width: 800, height: 533, scale: 800 / 1800 });
    assert.equal(calculateZoomOffset(10, 100, 1, 2), -80);
});
