import test from 'node:test';
import assert from 'node:assert/strict';
import {
    canAddSeat,
    canRemoveSeat,
    shouldAutoRejoinSeat
} from './RosterPolicy.js';

test('local matches can add and remove both AI and human seats', () => {
    const turnOrder = ['red', 'blue', 'green'];
    const controllers = { red: 'human', blue: 'ai', green: 'human' };

    assert.equal(canAddSeat({ side: 'gold', controller: 'ai', turnOrder: ['red', 'blue'] }), true);
    assert.equal(canAddSeat({ side: 'gold', controller: 'human', turnOrder: ['red', 'blue'] }), true);
    assert.equal(canRemoveSeat({ side: 'red', controllers, turnOrder }), true);
    assert.equal(canRemoveSeat({ side: 'blue', controllers, turnOrder }), true);
    assert.equal(canRemoveSeat({ side: 'green', controllers, turnOrder }), true);
});

test('local matches still require a free side and at least two seats', () => {
    const turnOrder = ['red', 'blue'];
    const controllers = { red: 'human', blue: 'ai' };

    assert.equal(canAddSeat({ side: 'red', turnOrder }), false);
    assert.equal(canAddSeat({ side: 'green', turnOrder: [...turnOrder, 'green'], maxPlayers: 3 }), false);
    assert.equal(canRemoveSeat({ side: 'red', controllers, turnOrder }), false);
    assert.equal(canRemoveSeat({ side: 'green', controllers, turnOrder }), false);
});

test('LAN roster only lets the host add and remove AI seats', () => {
    const addOrder = ['red', 'blue'];
    const turnOrder = ['red', 'blue', 'green'];
    const controllers = { red: 'human', blue: 'ai', green: 'human' };

    assert.equal(canAddSeat({
        side: 'green', controller: 'ai', turnOrder: addOrder, isLan: true, isLanHost: true
    }), true);
    assert.equal(canAddSeat({
        side: 'green', controller: 'human', turnOrder: addOrder, isLan: true, isLanHost: true
    }), false);
    assert.equal(canAddSeat({
        side: 'green', controller: 'ai', turnOrder: addOrder, isLan: true, isLanHost: false
    }), false);
    assert.equal(canRemoveSeat({
        side: 'blue', controllers, turnOrder, isLan: true, isLanHost: true
    }), true);
    assert.equal(canRemoveSeat({
        side: 'red', controllers, turnOrder, isLan: true, isLanHost: true
    }), false);
    assert.equal(canRemoveSeat({
        side: 'blue', controllers, turnOrder, isLan: true, isLanHost: false
    }), false);
});

test('auto rejoin never restores an eliminated AI seat', () => {
    const controllers = { red: 'human', blue: 'ai' };

    assert.equal(shouldAutoRejoinSeat({
        allowRejoin: true, controllers, side: 'red'
    }), true);
    assert.equal(shouldAutoRejoinSeat({
        allowRejoin: true, controllers, side: 'blue'
    }), false);
    assert.equal(shouldAutoRejoinSeat({
        allowRejoin: false, controllers, side: 'red'
    }), false);
});
