import { normalizeMapSeed } from '../core/MapSeed.js';

export const DEFAULT_MAP_SETTINGS = Object.freeze({
    width: 1800,
    height: 1200,
    areaCount: 50,
    aspectRatio: '3:2',
    seed: null
});
export const MAX_MAP_DIMENSION = 2_147_483_647;
export const MAP_ASPECT_RATIOS = Object.freeze({
    '16:9': 16 / 9,
    '3:2': 3 / 2,
    '4:3': 4 / 3,
    '1:1': 1,
    '3:4': 3 / 4,
    '9:16': 9 / 16
});
export const MAP_LONG_SIDE = 1800;
export const CUSTOM_MAP_ASPECT = 'custom';

export function clampInteger(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, Math.round(number)));
}

export function parseAspectRatio(value) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
    const text = String(value ?? '').trim();
    const match = text.match(/^(\d+(?:\.\d+)?)\s*[:/xX]\s*(\d+(?:\.\d+)?)$/);
    if (match) {
        const width = Number(match[1]);
        const height = Number(match[2]);
        if (width > 0 && height > 0) return width / height;
    }
    const number = Number(text);
    return Number.isFinite(number) && number > 0 ? number : null;
}

export function reducedAspectRatioLabel(width, height) {
    const left = Math.max(1, Math.round(Number(width) || 1));
    const right = Math.max(1, Math.round(Number(height) || 1));
    const gcd = (a, b) => b ? gcd(b, a % b) : a;
    const divisor = gcd(left, right);
    return `${left / divisor}:${right / divisor}`;
}

export function normalizeAspectRatioLabel(value, width, height) {
    const text = String(value ?? '').trim();
    if (MAP_ASPECT_RATIOS[text]) return text;
    const ratio = parseAspectRatio(text);
    if (ratio) {
        const matched = Object.entries(MAP_ASPECT_RATIOS)
            .find(([, optionRatio]) => Math.abs(optionRatio - ratio) < 0.0005);
        if (matched) return matched[0];
    }
    return reducedAspectRatioLabel(width, height);
}

export function dimensionsFromAspectRatio(value) {
    const ratio = parseAspectRatio(value) ?? MAP_ASPECT_RATIOS[DEFAULT_MAP_SETTINGS.aspectRatio];
    if (ratio >= 1) {
        return { width: MAP_LONG_SIDE, height: Math.max(600, Math.round(MAP_LONG_SIDE / ratio)) };
    }
    return { width: Math.max(900, Math.round(MAP_LONG_SIDE * ratio)), height: MAP_LONG_SIDE };
}

export function normalizeMapSettings(value) {
    const hasDimensions = Number.isFinite(Number(value?.width)) && Number.isFinite(Number(value?.height)) &&
        Number(value?.width) > 0 && Number(value?.height) > 0;
    const customAspect = String(value?.aspectRatio ?? '').trim() === CUSTOM_MAP_ASPECT;
    const dimensions = hasDimensions
        ? {
            width: clampInteger(value.width, 900, MAX_MAP_DIMENSION, DEFAULT_MAP_SETTINGS.width),
            height: clampInteger(value.height, 600, MAX_MAP_DIMENSION, DEFAULT_MAP_SETTINGS.height)
        }
        : dimensionsFromAspectRatio(value?.aspectRatio);
    return {
        width: dimensions.width,
        height: dimensions.height,
        areaCount: clampInteger(value?.areaCount, 10, 300, DEFAULT_MAP_SETTINGS.areaCount),
        aspectRatio: customAspect
            ? CUSTOM_MAP_ASPECT
            : normalizeAspectRatioLabel(value?.aspectRatio, dimensions.width, dimensions.height),
        seed: normalizeMapSeed(value?.seed)
    };
}
