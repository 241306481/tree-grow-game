import { MAX_PLAYERS, PLAYER_IDS } from './PlayerConfig.js';

export function isAISeat(controllers, side) {
    return controllers?.[side] === 'ai';
}

export function canAddSeat({
    side,
    controller = 'ai',
    turnOrder,
    isLan = false,
    isLanHost = false,
    maxPlayers = MAX_PLAYERS
} = {}) {
    if (!PLAYER_IDS.includes(side) || !Array.isArray(turnOrder) || turnOrder.includes(side)) {
        return false;
    }
    if (turnOrder.length >= maxPlayers) return false;
    if (isLan && (!isLanHost || controller !== 'ai')) return false;
    return true;
}

export function canRemoveSeat({
    side,
    controllers,
    turnOrder,
    isLan = false,
    isLanHost = false
} = {}) {
    if (!Array.isArray(turnOrder) || !turnOrder.includes(side) || turnOrder.length <= 2) {
        return false;
    }
    if (isLan) return Boolean(isLanHost) && isAISeat(controllers, side);
    return true;
}

export function shouldAutoRejoinSeat({ allowRejoin, controllers, side } = {}) {
    return allowRejoin === true && !isAISeat(controllers, side);
}
