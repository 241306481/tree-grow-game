export const SHORTCUT_DEFINITIONS = Object.freeze([
    { id: 'pause', label: '暂停 / 继续对局', defaultKey: 'p' },
    { id: 'endTurn', label: '跳过当前回合', defaultKey: 'e' },
    { id: 'undo', label: '悔棋（当前可用方）', defaultKey: 'u' },
    { id: 'save', label: '保存对局存档', defaultKey: 's' },
    { id: 'restart', label: '使用新地图重新开始', defaultKey: 'r' },
    { id: 'menu', label: '返回主菜单', defaultKey: 'm' },
    { id: 'cancel', label: '取消选择 / 暂停或继续', defaultKey: 'Escape' },
    { id: 'help', label: '显示 / 隐藏快捷键面板', defaultKey: '?' }
]);

export const DEFAULT_SHORTCUT_BINDINGS = Object.freeze(Object.fromEntries(
    SHORTCUT_DEFINITIONS.map(definition => [definition.id, definition.defaultKey])
));

const REJECTED_KEYS = new Set(['Tab', 'Enter', 'Backspace', 'Delete', 'Insert', 'ContextMenu', 'Dead']);
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock']);

export function normalizeShortcutKey(value) {
    if (typeof value !== 'string' || !value || value.length > 16) return null;
    if (value === ' ') return 'Space';
    if (value === 'Esc') return 'Escape';
    if (value === 'Escape' || value === 'Space') return value;
    if (/^F([1-9]|1[0-2])$/i.test(value)) return value.toUpperCase();
    if (value.length === 1 && !/\s/.test(value)) return value.toLowerCase();
    if (value.length <= 16 && !REJECTED_KEYS.has(value)) return value;
    return null;
}

export function displayShortcutKey(key) {
    if (key === 'Escape') return 'Esc';
    if (key === 'Space') return 'Space';
    if (key.length === 1) return key.toUpperCase();
    return key;
}

export function normalizeShortcutBindings(raw) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const bindings = {};
    const used = new Set();
    for (const definition of SHORTCUT_DEFINITIONS) {
        const candidate = normalizeShortcutKey(source[definition.id]) || DEFAULT_SHORTCUT_BINDINGS[definition.id];
        if (used.has(candidate)) return { ...DEFAULT_SHORTCUT_BINDINGS };
        bindings[definition.id] = candidate;
        used.add(candidate);
    }
    return bindings;
}

export function withShortcutBinding(bindings, actionId, key) {
    const definition = SHORTCUT_DEFINITIONS.find(item => item.id === actionId);
    if (!definition) return { ok: false, error: '未知的快捷键操作。', bindings };
    const normalized = normalizeShortcutKey(key);
    if (!normalized) return { ok: false, error: '不支持该按键，请换一个。', bindings };
    const conflict = SHORTCUT_DEFINITIONS.find(item =>
        item.id !== actionId && (bindings?.[item.id] ?? DEFAULT_SHORTCUT_BINDINGS[item.id]) === normalized
    );
    if (conflict) return { ok: false, error: `该按键已用于“${conflict.label}”。`, bindings };
    return { ok: true, bindings: { ...bindings, [actionId]: normalized } };
}

export function resetShortcutBindings() {
    return { ...DEFAULT_SHORTCUT_BINDINGS };
}

export function shortcutKeyFromEvent(event) {
    if (!event || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null;
    if (MODIFIER_KEYS.has(event.key)) return null;
    return normalizeShortcutKey(event.key);
}
