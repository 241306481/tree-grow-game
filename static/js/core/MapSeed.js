export const MAX_MAP_SEED = 4294967295;

export function normalizeMapSeed(value) {
    if (value == null || value === '') return null;
    const number = Number(value);
    if (!Number.isInteger(number) || number < 0 || number > MAX_MAP_SEED) return null;
    return number >>> 0;
}

export function randomMapSeed() {
    const cryptoObject = globalThis.crypto;
    if (cryptoObject?.getRandomValues) {
        const values = new Uint32Array(1);
        cryptoObject.getRandomValues(values);
        return values[0];
    }
    return Math.floor(Math.random() * (MAX_MAP_SEED + 1)) >>> 0;
}

export function createSeededRandom(seed) {
    let state = normalizeMapSeed(seed) ?? randomMapSeed();
    return function random() {
        state = (state + 0x6D2B79F5) >>> 0;
        let value = state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
}
