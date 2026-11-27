import test from 'node:test';
import assert from 'node:assert/strict';
import {
    DEFAULT_SHORTCUT_BINDINGS,
    SHORTCUT_DEFINITIONS,
    displayShortcutKey,
    normalizeShortcutBindings,
    normalizeShortcutKey,
    resetShortcutBindings,
    shortcutKeyFromEvent,
    withShortcutBinding
} from './ShortcutBindings.js';

test('default shortcut bindings cover every action without duplicates', () => {
    const keys = SHORTCUT_DEFINITIONS.map(definition => DEFAULT_SHORTCUT_BINDINGS[definition.id]);
    assert.equal(keys.length, SHORTCUT_DEFINITIONS.length);
    assert.equal(new Set(keys).size, keys.length);
});

test('partial stored bindings keep defaults and reject duplicate assignments', () => {
    assert.deepEqual(normalizeShortcutBindings({ pause: 'x' }), {
        ...DEFAULT_SHORTCUT_BINDINGS,
        pause: 'x'
    });
    assert.deepEqual(normalizeShortcutBindings({ pause: 'e' }), { ...DEFAULT_SHORTCUT_BINDINGS });
});

test('a shortcut can be changed and conflicts are reported', () => {
    const changed = withShortcutBinding(DEFAULT_SHORTCUT_BINDINGS, 'pause', 'x');
    assert.equal(changed.ok, true);
    assert.equal(changed.bindings.pause, 'x');

    const conflict = withShortcutBinding(changed.bindings, 'endTurn', 'x');
    assert.equal(conflict.ok, false);
    assert.match(conflict.error, /暂停/);
});

test('shortcut keys are normalized for display and keyboard events', () => {
    assert.equal(normalizeShortcutKey('P'), 'p');
    assert.equal(normalizeShortcutKey(' '), 'Space');
    assert.equal(normalizeShortcutKey('Esc'), 'Escape');
    assert.equal(normalizeShortcutKey('F2'), 'F2');
    assert.equal(normalizeShortcutKey('Tab'), null);
    assert.equal(displayShortcutKey('p'), 'P');
    assert.equal(displayShortcutKey('Escape'), 'Esc');

    assert.equal(shortcutKeyFromEvent({ key: 'P' }), 'p');
    assert.equal(shortcutKeyFromEvent({ key: '?', shiftKey: true }), '?');
    assert.equal(shortcutKeyFromEvent({ key: 'p', ctrlKey: true }), null);
    assert.equal(shortcutKeyFromEvent({ key: 'Shift' }), null);
});

test('resetting restores a fresh copy of the defaults', () => {
    const reset = resetShortcutBindings();
    assert.deepEqual(reset, DEFAULT_SHORTCUT_BINDINGS);
    assert.notEqual(reset, DEFAULT_SHORTCUT_BINDINGS);
});
