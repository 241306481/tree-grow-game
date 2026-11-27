import test from 'node:test';
import assert from 'node:assert/strict';
import { CanvasDrawer } from './CanvasDrawer.js';

function createDrawer() {
    const calls = [];
    const styleChanges = [];
    const ctx = new Proxy({}, {
        get(target, property) {
            if (property in target) return target[property];
            if (property === 'calls') return calls;
            return (...args) => calls.push({ name: property, args });
        },
        set(target, property, value) {
            target[property] = value;
            styleChanges.push({ property, value });
            return true;
        }
    });
    const drawer = Object.create(CanvasDrawer.prototype);
    drawer.canvas = { width: 100, height: 100, getContext: () => ctx };
    drawer.ctx = ctx;
    drawer.mapCanvas = { width: 100, height: 100 };
    drawer.mapCtx = ctx;
    return { drawer, calls, styleChanges };
}

test('frozen nodes receive an ice halo and snowflake badge', () => {
    const { drawer, calls } = createDrawer();
    drawer.renderNodes([{
        id: 1, x: 100, y: 100, owner: 'red',
        parentId: null, isDestroyed: false, isFrozen: true
    }]);
    const arcs = calls.filter(call => call.name === 'arc');
    assert.equal(arcs.length, 3, 'node, frost halo, and snowflake badge circles are drawn');
    assert.ok(calls.some(call => call.name === 'save'));
    assert.ok(calls.some(call => call.name === 'restore'));
    assert.ok(calls.some(call => call.name === 'stroke'));
});

test('unfrozen nodes keep their normal appearance without frost overlays', () => {
    const { drawer, calls } = createDrawer();
    drawer.renderNodes([{
        id: 1, x: 100, y: 100, owner: 'blue',
        parentId: null, isDestroyed: false, isFrozen: false
    }]);
    const arcs = calls.filter(call => call.name === 'arc');
    assert.equal(arcs.length, 1, 'only the normal node circle is drawn');
});

test('nodes use each owner color instead of defaulting non-red players to blue', () => {
    const { drawer, styleChanges } = createDrawer();
    drawer.renderNodes([{
        id: 1, x: 100, y: 100, owner: 'green',
        parentId: null, isDestroyed: false, isFrozen: false
    }]);
    assert.ok(styleChanges.some(change =>
        change.property === 'fillStyle' && change.value === '#38b26c'
    ));
    assert.equal(styleChanges.some(change =>
        change.property === 'fillStyle' && change.value === '#4d79ff'
    ), false);
});

test('each node frame clears stale pixels and restores the cached map before drawing', () => {
    const { drawer, calls } = createDrawer();
    drawer.renderMap([{
        id: 1, vertices: [[0, 0], [80, 0], [80, 80], [0, 80]], center: [40, 40]
    }], 1, null);

    calls.length = 0;
    drawer.renderNodes([{
        id: 1, x: 20, y: 20, owner: 'red',
        parentId: null, isDestroyed: false, isFrozen: false
    }]);
    const firstClear = calls.findIndex(call => call.name === 'clearRect');
    const firstRestore = calls.findIndex(call => call.name === 'drawImage');
    const firstNode = calls.findIndex(call => call.name === 'arc');
    assert.ok(firstClear >= 0 && firstRestore > firstClear && firstNode > firstRestore,
        'the old frame is cleared, map restored, and current nodes drawn in order');

    calls.length = 0;
    drawer.renderNodes([]);
    assert.ok(calls.some(call => call.name === 'clearRect'),
        'the previous frame is cleared even when the new position has no nodes');
    assert.ok(calls.some(call => call.name === 'drawImage'),
        'the static map is restored for every frame');
    assert.equal(calls.some(call => call.name === 'arc'), false,
        'destroyed/absent nodes are not redrawn');
});


test('legal destination areas receive a translucent teal polygon overlay', () => {
    const { drawer, calls, styleChanges } = createDrawer();
    drawer.renderMap([{
        id: 1,
        vertices: [[0, 0], [80, 0], [80, 80], [0, 80]],
        center: [40, 40]
    }], 1, null, [], new Set([1]));

    assert.ok(styleChanges.some(change =>
        change.property === 'fillStyle' &&
        change.value === 'rgba(25, 178, 145, 0.30)'
    ));
    assert.equal(calls.filter(call => call.name === 'fill').length, 2,
        'the base fill and legal overlay are composited separately');
});

test('portal links and midpoint markers are drawn only when enabled', () => {
    const { drawer, calls } = createDrawer();
    const areas = [
        { id: 1, vertices: [[0, 0], [50, 0], [50, 100], [0, 100]], center: [25, 50] },
        { id: 2, vertices: [[50, 0], [100, 0], [100, 100], [50, 100]], center: [75, 50] }
    ];
    drawer.setPortals({
        '1:2': { a1: 1, a2: 2, p1: [50, 40], p2: [50, 60], length: 20 }
    });

    drawer.renderMap(areas);
    assert.equal(calls.some(call => call.name === 'setLineDash' && call.args[0]?.length), false,
        'connection lines stay hidden by default');

    calls.length = 0;
    drawer.setShowConnections(true);
    drawer.renderMap(areas);
    assert.ok(calls.some(call => call.name === 'setLineDash' &&
        Array.isArray(call.args[0]) && call.args[0].length > 0),
    'enabled connections draw a dashed center-to-center route');
    assert.ok(calls.some(call => call.name === 'arc' &&
        call.args[0] === 50 && call.args[1] === 50),
    'the shared boundary midpoint receives a marker');
});

test('setLogicalSize scales oversized maps while preserving world coordinates', () => {
    const { drawer, calls } = createDrawer();
    drawer.mapCanvas.getContext = () => drawer.mapCtx;
    const result = drawer.setLogicalSize(4800, 3200);
    assert.equal(result.scale, 0.5);
    assert.equal(result.width, 2400);
    assert.equal(result.height, 1600);
    assert.equal(drawer.canvas.width, 2400);
    assert.equal(drawer.canvas.height, 1600);
    assert.equal(drawer.mapCanvas.width, 2400);
    assert.equal(drawer.mapCanvas.height, 1600);
    assert.equal(drawer.worldWidth, 4800);
    assert.equal(drawer.worldHeight, 3200);
    assert.equal(drawer.renderScale, 0.5);
    drawer.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1200, height: 800 });
    assert.deepEqual(drawer.getLogicalPoint(600, 400), { x: 2400, y: 1600 });

    calls.length = 0;
    drawer.renderMap([{ id: 1, vertices: [[0, 0], [80, 0], [80, 80], [0, 80]], center: [40, 40] }]);
    assert.ok(calls.some(call => call.name === 'scale' && call.args[0] === 0.5 && call.args[1] === 0.5),
        'the map is drawn in scaled world coordinates');
});

test('canvas display size fits the available viewport without changing logical resolution', () => {
    const canvas = { width: 1800, height: 1200, style: {} };
    const drawer = Object.create(CanvasDrawer.prototype);
    Object.assign(drawer, { canvas, logicalWidth: 1800, logicalHeight: 1200, zoom: 1, fitSize: null });
    const fit = drawer.fitToContainer({ clientWidth: 1000, clientHeight: 500 });
    assert.equal(fit.width, 750);
    assert.equal(fit.height, 500);
    assert.equal(canvas.width, 1800);
    assert.equal(canvas.height, 1200);
    assert.equal(canvas.style.width, '750px');
    assert.equal(canvas.style.height, '500px');
});

test('manual zoom scales display dimensions while preserving logical canvas dimensions', () => {
    const canvas = { width: 1800, height: 1200, style: {} };
    const drawer = Object.create(CanvasDrawer.prototype);
    Object.assign(drawer, { canvas, logicalWidth: 1800, logicalHeight: 1200, zoom: 1, fitSize: null });
    drawer.fitToContainer({ clientWidth: 1000, clientHeight: 500 });
    drawer.setZoom(1.2);
    assert.equal(canvas.style.width, '900px');
    assert.equal(canvas.style.height, '600px');
    assert.equal(canvas.width, 1800);
    assert.equal(canvas.height, 1200);
});

test('zoom is clamped to the supported range', () => {
    const drawer = Object.create(CanvasDrawer.prototype);
    Object.assign(drawer, { canvas: { style: {} }, zoom: 1, fitSize: null });
    assert.equal(drawer.setZoom(0.1), 0.5);
    assert.equal(drawer.setZoom(3), 2);
    assert.throws(() => drawer.setZoom(NaN), TypeError);
});


function createViewportDrawer() {
    const drawer = Object.create(CanvasDrawer.prototype);
    const classes = new Set();
    const canvas = {
        width: 1800, height: 1200, style: {},
        classList: { toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); } },
        getBoundingClientRect() { return { left: 100, top: 50, width: 900, height: 600 }; }
    };
    Object.assign(drawer, {
        canvas, logicalWidth: 1800, logicalHeight: 1200, zoom: 1,
        fitSize: null, container: null, offsetX: 0, offsetY: 0, mode: 'locked'
    });
    return { drawer, canvas, classes };
}

test('viewport pan is bounded and reflected in the canvas transform', () => {
    const { drawer, canvas } = createViewportDrawer();
    drawer.fitToContainer({ clientWidth: 1000, clientHeight: 500 });
    drawer.setZoom(2);
    const pan = drawer.setPan(10000, -10000);
    assert.deepEqual(pan, { x: 322, y: -322 });
    assert.equal(canvas.style.transform, 'translate3d(322px, -322px, 0)');
});

test('resetViewport restores default zoom and centered position', () => {
    const { drawer, canvas } = createViewportDrawer();
    drawer.fitToContainer({ clientWidth: 1000, clientHeight: 500 });
    drawer.setZoom(1.6);
    drawer.setPan(100, -80);
    drawer.resetViewport();
    assert.equal(drawer.zoom, 1);
    assert.equal(drawer.offsetX, 0);
    assert.equal(drawer.offsetY, 0);
    assert.equal(canvas.style.transform, 'translate3d(0px, 0px, 0)');
});

test('screen coordinates map back to the unchanged logical canvas coordinates', () => {
    const { drawer } = createViewportDrawer();
    const point = drawer.getLogicalPoint(550, 350);
    assert.deepEqual(point, { x: 900, y: 600 });
});

test('viewport mode toggles the pan cursor state without changing game data', () => {
    const { drawer, classes } = createViewportDrawer();
    assert.equal(drawer.isLocked, true);
    drawer.setMode('unlocked');
    assert.equal(drawer.isLocked, false);
    assert.ok(classes.has('is-pan-mode'));
    drawer.setMode('locked');
    assert.equal(drawer.isLocked, true);
    assert.ok(!classes.has('is-pan-mode'));
    assert.throws(() => drawer.setMode('dragging'), TypeError);
});

test('resizing the viewport recalculates fit while preserving the current zoom level', () => {
    const { drawer, canvas } = createViewportDrawer();
    drawer.fitToContainer({ clientWidth: 1000, clientHeight: 500 });
    drawer.setZoom(1.2);
    drawer.fitToContainer({ clientWidth: 800, clientHeight: 600 });
    assert.equal(drawer.zoom, 1.2);
    assert.equal(canvas.style.width, '960px');
    assert.equal(canvas.style.height, '640px');
});


test('AI target areas receive a distinct amber overlay and border', () => {
    const { drawer, calls, styleChanges } = createDrawer();
    drawer.renderMap([{
        id: 7,
        vertices: [[0, 0], [80, 0], [80, 80], [0, 80]],
        center: [40, 40]
    }], null, null, [], new Set(), null, 7);

    assert.ok(styleChanges.some(change =>
        change.property === 'fillStyle' &&
        change.value === 'rgba(236, 174, 65, 0.28)'
    ));
    assert.ok(styleChanges.some(change =>
        change.property === 'strokeStyle' && change.value === '#d18a16'
    ));
    assert.equal(calls.filter(call => call.name === 'fill').length, 2,
        'the normal area fill and AI target overlay are composited separately');
});
