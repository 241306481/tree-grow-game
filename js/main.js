// js/main.js
import { GameState } from './game/GameState.js';
import { AppState } from './app/AppState.js';
import { MapManager } from './core/MapManager.js';
import { randomMapSeed } from './core/MapSeed.js';
import {
    DEFAULT_MAP_SETTINGS, MAP_ASPECT_RATIOS, CUSTOM_MAP_ASPECT,
    clampInteger, dimensionsFromAspectRatio, normalizeMapSettings
} from './app/MapSettings.js';
import { CanvasDrawer } from './renderer/CanvasDrawer.js';
import { RuleEngine } from './game/RuleEngine.js';
import { executeGrowthAction } from './game/GrowthActionService.js';
import { resolveCombat } from './game/CombatResolver.js';
import { PresentationController } from './presentation/PresentationController.js';
import { createCombatEvent } from './presentation/CombatEvent.js';
import { AudioController } from './presentation/AudioController.js';
import { MatchTracker } from './game/MatchTracker.js';
import { MatchHistory } from './game/MatchHistory.js';
import { UndoManager } from './game/UndoManager.js';
import { createRematchConfig } from './app/RematchConfig.js';
import { canAddSeat, canRemoveSeat, shouldAutoRejoinSeat } from './game/RosterPolicy.js';
import { getDifficultyLabel, DIFFICULTY_LEVELS } from './ai/DifficultyProfiles.js';
import { TutorialController } from './tutorial/TutorialController.js';
import { ReplaySession } from './replay/ReplaySession.js';
import { ReplayController } from './replay/ReplayController.js';
import { ReplayAnimationController } from './replay/ReplayAnimationController.js';
import { ReplayAudioScheduler } from './replay/ReplayAudioScheduler.js';
import { ReplayNavigationState } from './replay/ReplayNavigationState.js';
import { ReplaySaveValidator } from './replay/ReplaySaveValidator.js';
import { encodeSaveFile, decodeSaveFile } from './storage/SaveCodec.js';
import { formatReplayAction, formatReplayEvent } from './replay/ReplayFormatter.js';
import { computeTimelineWindow } from './replay/ReplayTimelineWindow.js';
import { LanClient } from './network/LanClient.js';
import {
    MAX_PLAYERS, MIN_PLAYERS, PLAYER_IDS, PLAYER_META,
    defaultPlayers, normalizePlayers, playerIds, teamsFromPlayers,
    controllersFromPlayers, difficultiesFromPlayers, friendlyOwners,
    playerLabel, playerColor, playerLightColor
} from './game/PlayerConfig.js';
import {
    SHORTCUT_DEFINITIONS, displayShortcutKey, normalizeShortcutBindings,
    resetShortcutBindings, shortcutKeyFromEvent, withShortcutBinding
} from './settings/ShortcutBindings.js';

// 1. 初始化各模块
const appState = new AppState();
let activeMatchConfig = null;
let matchTracker = null;
let matchHistory = null;
let undoManager = null;
let lastMatchResult = null;
const LAST_MATCH_KEY = 'treeGrow:lastMatch:v1';
let game = new GameState();
const BASE_AREA_MIN_DISTANCE = 4;
let mapSettings = { ...DEFAULT_MAP_SETTINGS };
let mapManager = new MapManager(mapSettings.width, mapSettings.height);
let mapAreas = [];
const drawer = new CanvasDrawer('gameCanvas');
const replayDrawer = new CanvasDrawer('replayCanvas');
let replaySession = null;
let replayController = null;
let replayAnimationController = null;
let replayMapManager = null;
let replayMapAreas = [];
let replayMetadata = null;
let replayImportWorker = null;
let replayImportRequestId = 0;
let replayTimelineEntries = [];
let replayPreviewStep = null;
let replayDragStartStep = null;
let replayDragActive = false;
let replaySeekToken = 0;
const replayNavigation = new ReplayNavigationState();
const REPLAY_TIMELINE_ROW_HEIGHT = 44;
let presentation;
let hoverAreaId = null;
let feedbackTimeoutId = null;
let ruleEngine = new RuleEngine(mapManager);

// 2. 游戏阶段与状态变量
let gamePhase = 'selectBases';
let redBaseId = null;
let blueBaseId = null;
let baseIds = {};
let baseSelectionOrder = [];
let baseSelectionIndex = 0;
let selectedNodeId = null;
let legalAreaIds = new Set();
let shortcutReturnFocus = null;

let dyingNodes = [];
let isAnimating = false;
let isPaused = false;
let combatTimeoutId = null;

// --- 实时控制配置 ---
let players = defaultPlayers(2);
let teamMode = 'ffa';
let sideControllers = { red: 'human', blue: 'human' };
let sideDifficulties = { red: 'medium', blue: 'medium' };
let advanceMode = 'auto';
let awaitingNextTurn = false;
let allowRejoin = false;

// --- 局域网联机 ---
let lanClient = null;
let lanRole = null;
let lanSide = null;
let lanRoomCode = null;
let lanClosing = false;
let lanPeerPresent = false;
let lanApplyingSnapshot = false;
let lanSeats = [];
let lanAiSides = [];
let lanMaxPlayers = 2;
let lanAiPlayerCount = 0;

function isLanHost() { return lanRole === 'host'; }
function isLanGuest() { return lanRole === 'guest'; }
function isLanMatch() { return lanRole === 'host' || lanRole === 'guest'; }

// --- AI 相关变量 ---
let isAIThinking = false;
let aiThinkingSide = null;
let aiProgress = null;
let aiTargetAreaId = null;
let aiWorker = null;
let aiRequestId = 0;         

function isAISide(side) { return sideControllers[side] === 'ai'; }
function hasAISide(controllers = sideControllers) {
    return Object.values(controllers || {}).includes('ai');
}
function humanSideOf(controllers) {
    return playerIdsForMatch().find(side => controllers?.[side] !== 'ai') ||
        playerIdsForMatch()[0] || 'red';
}
function modeOfControllers(controllers) { return hasAISide(controllers) ? 'pve' : 'pvp'; }
function playerIdsForMatch() {
    return Array.isArray(players) && players.length >= 2 ? playerIds(players) : ['red', 'blue'];
}
function copyControllers(controllers, ids = playerIdsForMatch()) {
    return Object.fromEntries(ids.map(id => [id, controllers?.[id] === 'ai' ? 'ai' : 'human']));
}
function controllersFromLegacy(isAIMode, playerSide) {
    const controllers = Object.fromEntries(playerIdsForMatch().map(id => [id, 'human']));
    if (isAIMode) controllers[playerSide === 'blue' ? 'red' : 'blue'] = 'ai';
    return controllers;
}
function copyDifficulties(difficulties, fallback = 'medium', ids = playerIdsForMatch()) {
    const fallbackValue = normalizeDifficulty(fallback);
    return Object.fromEntries(ids.map(id => [id, normalizeDifficulty(difficulties?.[id] ?? fallbackValue)]));
}
function teamMapForPlayers(playerList, mode = teamMode) {
    if (mode === 'teams') {
        return Object.fromEntries(playerList.map((player, index) => [player.id, index % 2 === 0 ? 'A' : 'B']));
    }
    return teamsFromPlayers(playerList);
}
function baseIdFor(owner) {
    if (owner === 'red') return redBaseId;
    if (owner === 'blue') return blueBaseId;
    return Number.isInteger(baseIds[owner]) ? baseIds[owner] : null;
}
function enemyBaseIdsFor(owner) {
    return game.turnOrder
        .filter(id => !game.isFriendly(owner, id))
        .map(baseIdFor)
        .filter(Number.isInteger);
}
function isClassicDuel() {
    return game.turnOrder.length === 2 && !game.isFriendly(game.turnOrder[0], game.turnOrder[1]);
}
function currentBaseChooser() {
    return baseSelectionOrder[baseSelectionIndex] || null;
}
function matchOwnerLabel(owner) { return playerLabel(owner); }
function teamSuffix(owner) {
    return teamMode === 'teams' ? `（${game.getTeam(owner)} 队）` : '';
}
function teamAwareLabel(owner) {
    return `${playerLabel(owner)}${teamSuffix(owner)}`;
}
function teamSummaryText() {
    if (teamMode !== 'teams') return '';
    const teams = [...new Set(game.turnOrder.map(id => game.getTeam(id)))];
    return teams.map(team => {
        const members = game.turnOrder
            .filter(id => game.getTeam(id) === team)
            .map(playerLabel)
            .join('/');
        return `${team} 队：${members}`;
    }).join(' vs ');
}
function mapSettingsFromInputs() {
    const aspectSelect = document.getElementById('map-aspect-select');
    const custom = aspectSelect?.value === CUSTOM_MAP_ASPECT;
    return normalizeMapSettings({
        aspectRatio: custom ? CUSTOM_MAP_ASPECT : aspectSelect?.value,
        width: custom ? document.getElementById('map-width-input')?.value : undefined,
        height: custom ? document.getElementById('map-height-input')?.value : undefined,
        areaCount: document.getElementById('map-area-count-input')?.value,
        seed: document.getElementById('map-seed-input')?.value
    });
}
function lanMapSettingsFromInputs() {
    const custom = lanMapAspectSelect?.value === CUSTOM_MAP_ASPECT;
    return normalizeMapSettings({
        aspectRatio: custom ? CUSTOM_MAP_ASPECT : lanMapAspectSelect?.value,
        width: custom ? document.getElementById('lan-map-width-input')?.value : undefined,
        height: custom ? document.getElementById('lan-map-height-input')?.value : undefined,
        areaCount: document.getElementById('lan-map-area-count-input')?.value,
        seed: document.getElementById('lan-map-seed-input')?.value
    });
}
function syncMapDimensionInputs(settings, aspectSelect, widthInput, heightInput) {
    if (aspectSelect) {
        const isCustom = settings.aspectRatio === CUSTOM_MAP_ASPECT ||
            !MAP_ASPECT_RATIOS[settings.aspectRatio];
        if (isCustom && !Array.from(aspectSelect.options).some(option => option.value === CUSTOM_MAP_ASPECT)) {
            const option = document.createElement('option');
            option.value = CUSTOM_MAP_ASPECT;
            option.textContent = '自定义尺寸';
            aspectSelect.appendChild(option);
        }
        aspectSelect.value = isCustom
            ? CUSTOM_MAP_ASPECT
            : (settings.aspectRatio || DEFAULT_MAP_SETTINGS.aspectRatio);
    }
    if (widthInput) widthInput.value = String(settings.width);
    if (heightInput) heightInput.value = String(settings.height);
}
function syncMapInputs(settings = mapSettings) {
    syncMapDimensionInputs(
        settings,
        document.getElementById('map-aspect-select'),
        document.getElementById('map-width-input'),
        document.getElementById('map-height-input')
    );
    const countInput = document.getElementById('map-area-count-input');
    if (countInput) countInput.value = String(settings.areaCount);
    const seedInput = document.getElementById('map-seed-input');
    if (seedInput) seedInput.value = settings.seed == null ? '' : String(settings.seed);
}
function applyPresetMapDimensions(aspectSelect, widthInput, heightInput) {
    if (!aspectSelect || aspectSelect.value === CUSTOM_MAP_ASPECT) return;
    const dimensions = dimensionsFromAspectRatio(aspectSelect.value);
    if (widthInput) widthInput.value = String(dimensions.width);
    if (heightInput) heightInput.value = String(dimensions.height);
}
function markMapDimensionsCustom(aspectSelect) {
    if (aspectSelect) aspectSelect.value = CUSTOM_MAP_ASPECT;
}
function getDifficultyForSide(side, difficulties = sideDifficulties) {
    return normalizeDifficulty(difficulties?.[side]);
}
function difficultySummary(controllers = sideControllers, difficulties = sideDifficulties) {
    return playerIdsForMatch()
        .filter(side => controllers?.[side] === 'ai')
        .map(side => `${playerLabel(side)} ${getDifficultyLabel(getDifficultyForSide(side, difficulties))}`)
        .join(' / ');
}
function primaryDifficulty(controllers = sideControllers, difficulties = sideDifficulties) {
    const aiSide = playerIdsForMatch().find(side => controllers?.[side] === 'ai') || 'red';
    return getDifficultyForSide(aiSide, difficulties);
}

// 3. 获取 UI 控件
const turnIndicator = document.getElementById('turnIndicator');
const gameHint = document.getElementById('game-hint');
const stageCaption = document.getElementById('stage-caption-text');
const endTurnBtn = document.getElementById('endTurn');
const undoRedBtn = document.getElementById('undo-red-btn');
const undoBlueBtn = document.getElementById('undo-blue-btn');
const undoPlayerBtn = document.getElementById('undo-player-btn');
const saveBtn = document.getElementById('saveBtn');
const loadBtn = document.getElementById('loadBtn');
const pauseBtn = document.getElementById('pauseBtn');
const restartBtn = document.getElementById('restartBtn');
const rejoinBtn = document.getElementById('rejoin-btn');
const menuBtn = document.getElementById('menuBtn');
const redNodeCount = document.getElementById('red-node-count');
const blueNodeCount = document.getElementById('blue-node-count');
const modeIndicator = document.getElementById('mode-indicator');
const mapSeedChip = document.getElementById('map-seed-chip');
const zoomOutBtn = document.getElementById('zoom-out-btn');
const zoomInBtn = document.getElementById('zoom-in-btn');
const fitMapBtn = document.getElementById('fit-map-btn');
const zoomLevel = document.getElementById('zoom-level');
const viewportModeBtn = document.getElementById('viewport-mode-btn');
const resetViewportBtn = document.getElementById('reset-viewport-btn');
const setupRedController = document.getElementById('red-controller-select');
const setupBlueController = document.getElementById('blue-controller-select');
const setupPlayerCountSelect = document.getElementById('player-count-select');
const setupTeamModeSelect = document.getElementById('team-mode-select');
const setupExtraPlayers = document.getElementById('setup-extra-players');
const extraLiveControls = document.getElementById('extra-live-controls');
const extraPlayerChips = document.getElementById('extra-player-chips');
const redDifficultySelect = document.getElementById('red-difficulty-select');
const blueDifficultySelect = document.getElementById('blue-difficulty-select');
const redDifficultyGroup = document.getElementById('red-difficulty-group');
const blueDifficultyGroup = document.getElementById('blue-difficulty-group');
const setupAdvanceModeSelect = document.getElementById('advance-mode-select');
const setupAllowRejoin = document.getElementById('allow-rejoin');
const lanAllowRejoin = document.getElementById('lan-allow-rejoin');
const setupMapAspectSelect = document.getElementById('map-aspect-select');
const setupMapWidthInput = document.getElementById('map-width-input');
const setupMapHeightInput = document.getElementById('map-height-input');
const lanMapWidthInput = document.getElementById('lan-map-width-input');
const lanMapHeightInput = document.getElementById('lan-map-height-input');
const liveRedController = document.getElementById('live-red-controller');
const liveBlueController = document.getElementById('live-blue-controller');
const liveRedDifficultySelect = document.getElementById('live-red-difficulty-select');
const liveBlueDifficultySelect = document.getElementById('live-blue-difficulty-select');
const liveAdvanceModeSelect = document.getElementById('live-advance-mode-select');
const startGameBtn = document.getElementById('start-game-btn');
const menuScreen = document.getElementById('menu-screen');
const setupScreen = document.getElementById('setup-screen');
const gameScreen = document.getElementById('game-screen');
const fullscreenTip = document.getElementById('fullscreen-tip');
const shortcutHelpBtn = document.getElementById('shortcut-help-btn');
const shortcutOverlay = document.getElementById('shortcut-overlay');
const shortcutCloseBtn = document.getElementById('shortcut-close-btn');
const shortcutList = document.getElementById('shortcut-list');
const shortcutStatus = document.getElementById('shortcut-status');
const shortcutResetBtn = document.getElementById('shortcut-reset-btn');
const shortcutDoneBtn = document.getElementById('shortcut-done-btn');
const pauseOverlay = document.getElementById('pause-overlay');
const resumePauseBtn = document.getElementById('resume-pause-btn');
function syncFullscreenTip() {
    if (!fullscreenTip) return;
    // F11 browser fullscreen usually resizes the page viewport without
    // triggering the Fullscreen API's fullscreenchange event.
    const viewportFillsScreen = window.screen
        && window.innerHeight >= window.screen.height - 80
        && window.innerWidth >= window.screen.width - 40;
    fullscreenTip.hidden = Boolean(document.fullscreenElement) || Boolean(viewportFillsScreen);
}
window.addEventListener('resize', syncFullscreenTip, { passive: true });
document.addEventListener('fullscreenchange', syncFullscreenTip);
syncFullscreenTip();
const resultScreen = document.getElementById('result-screen');
const replayScreen = document.getElementById('replay-screen');
const replayMenuBtn = document.getElementById('replay-menu-btn');
const replayMenuBtnTop = document.getElementById('replay-menu-btn-top');
const replayImportBtn = document.getElementById('replay-import-btn');
const replayEmptyImportBtn = document.getElementById('replay-empty-import-btn');
const replayFileInput = document.getElementById('replay-file-input');
const replayFileName = document.getElementById('replay-file-name');
const replayEmpty = document.getElementById('replay-empty');
const replayContent = document.getElementById('replay-content');
const replayError = document.getElementById('replay-error');
const replayWarning = document.getElementById('replay-warning');
const replayMetadataPanel = document.getElementById('replay-metadata');
const replayActionCount = document.getElementById('replay-action-count');
const replayActionList = document.getElementById('replay-action-list');
const replayPositionTitle = document.getElementById('replay-position-title');
const replayPositionMeta = document.getElementById('replay-position-meta');
const replayDetailStep = document.getElementById('replay-detail-step');
const replayActionDetail = document.getElementById('replay-action-detail');
const replayCurrentStep = document.getElementById('replay-current-step');
const replayTotalSteps = document.getElementById('replay-total-steps');
const replayProgress = document.getElementById('replay-progress');
const replayFirstBtn = document.getElementById('replay-first-btn');
const replayPrevBtn = document.getElementById('replay-prev-btn');
const replayPlayBtn = document.getElementById('replay-play-btn');
const replayNextBtn = document.getElementById('replay-next-btn');
const replayLastBtn = document.getElementById('replay-last-btn');
const replaySpeedSelect = document.getElementById('replay-speed-select');
const replayImportProgress = document.getElementById('replay-import-progress');
const replayImportProgressBar = document.getElementById('replay-import-progress-bar');
const replayImportProgressText = document.getElementById('replay-import-progress-text');
const replayImportCancelBtn = document.getElementById('replay-import-cancel-btn');
const resultTitle = document.getElementById('result-title');
const resultSubtitle = document.getElementById('result-subtitle');
const resultMeta = document.getElementById('result-meta');
const resultOverview = document.getElementById('result-overview');
const resultStrategy = document.getElementById('result-strategy');
const resultCombat = document.getElementById('result-combat');
const resultEvents = document.getElementById('result-events');
const resultEventsEmpty = document.getElementById('result-events-empty');
const resultMenuBtn = document.getElementById('result-menu-btn');
const resultSaveBtn = document.getElementById('result-save-btn');
const resultUndoRedBtn = document.getElementById('result-undo-red-btn');
const resultUndoBlueBtn = document.getElementById('result-undo-blue-btn');
const resultUndoPlayerBtn = document.getElementById('result-undo-player-btn');
const resultRematchBtn = document.getElementById('result-rematch-btn');
const newGameBtn = document.getElementById('new-game-btn');
const continueGameBtn = document.getElementById('continue-game-btn');
const loadMenuBtn = document.getElementById('load-menu-btn');
const backToMenuBtn = document.getElementById('back-to-menu-btn');
const rulesMenuBtn = document.getElementById('rules-menu-btn');
const rulesPanel = document.getElementById('rules-panel');
const closeRulesBtn = document.getElementById('close-rules-btn');
const settingsMenuBtn = document.getElementById('settings-menu-btn');
const settingsPanel = document.getElementById('settings-panel');
const closeSettingsBtn = document.getElementById('close-settings-btn');
const showConnectionsToggle = document.getElementById('show-connections-toggle');
const enableShortcutsToggle = document.getElementById('enable-shortcuts-toggle');
const settingsShortcutsBtn = document.getElementById('settings-shortcuts-btn');
const connectionToggleBtn = document.getElementById('connection-toggle-btn');
const lanScreen = document.getElementById('lan-screen');
const lanMenuBtn = document.getElementById('lan-menu-btn');
const lanBackBtn = document.getElementById('lan-back-btn');
const lanStatus = document.getElementById('lan-status');
const lanModeChooser = document.getElementById('lan-mode-chooser');
const lanModeBackBtn = document.getElementById('lan-mode-back-btn');
const lanChooseCreate = document.getElementById('lan-choose-create');
const lanChooseJoin = document.getElementById('lan-choose-join');
const lanCreatePanel = document.getElementById('lan-create-panel');
const lanJoinPanel = document.getElementById('lan-join-panel');
const lanCreateBtn = document.getElementById('lan-create-btn');
const lanJoinBtn = document.getElementById('lan-join-btn');
const lanRoomInput = document.getElementById('lan-room-input');
const lanRoomPanel = document.getElementById('lan-room-panel');
const lanRoomCodeEl = document.getElementById('lan-room-code');
const lanHostState = document.getElementById('lan-host-state');
const lanRoomNameInput = document.getElementById('lan-room-name');
const lanVisibilitySelect = document.getElementById('lan-visibility-select');
const lanMaxPlayersSelect = document.getElementById('lan-max-players');
const lanTeamModeSelect = document.getElementById('lan-team-mode-select');
const lanMapAspectSelect = document.getElementById('lan-map-aspect-select');
const lanMapAreaCountInput = document.getElementById('lan-map-area-count-input');
const lanAiFillToggle = document.getElementById('lan-ai-fill');
const lanAiDifficultySelect = document.getElementById('lan-ai-difficulty');
const lanAiSideSelect = document.getElementById('lan-ai-side-select');
const lanAddAiBtn = document.getElementById('lan-add-ai-btn');
const lanRemoveAiBtn = document.getElementById('lan-remove-ai-btn');
const lanAiSeatList = document.getElementById('lan-ai-seat-list');
const lanStartBtn = document.getElementById('lan-start-btn');
const lanRefreshBtn = document.getElementById('lan-refresh-btn');
const lanRoomList = document.getElementById('lan-room-list');
const lanRoomListEmpty = document.getElementById('lan-room-list-empty');
const lanRoomVisibility = document.getElementById('lan-room-visibility');
const liveControls = document.querySelector('.live-controls');
const gameAiManager = document.getElementById('game-ai-manager');
const gameAiSideSelect = document.getElementById('game-ai-side-select');
const gameAddAiBtn = document.getElementById('game-add-ai-btn');
const gameAddHumanBtn = document.getElementById('game-add-human-btn');
const gameRemoveAiBtn = document.getElementById('game-remove-ai-btn');
const themeToggle = document.getElementById('theme-toggle');
const THEME_KEY = 'treeGrow:theme';

function applyTheme(theme, persist = false) {
    const normalized = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = normalized;
    const label = normalized === 'light' ? '深色模式' : '浅色模式';
    const description = normalized === 'light' ? '切换到深色模式' : '切换到浅色模式';
    for (const button of document.querySelectorAll('.theme-toggle')) {
        button.textContent = label;
        button.setAttribute('aria-label', description);
        button.setAttribute('aria-pressed', normalized === 'light' ? 'true' : 'false');
    }
    const themeColor = document.querySelector('meta[name="theme-color"]');
    if (themeColor) themeColor.content = normalized === 'light' ? '#eef4f1' : '#101722';
    if (persist) {
        try { localStorage.setItem(THEME_KEY, normalized); } catch (error) { console.warn('保存主题设置失败：', error); }
    }
}
function toggleTheme() {
    applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light', true);
}
applyTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
themeToggle?.addEventListener('click', toggleTheme);
const CONNECTIONS_KEY = 'treeGrow:showConnections';
const SHORTCUTS_ENABLED_KEY = 'treeGrow:shortcutsEnabled';
const SHORTCUT_BINDINGS_KEY = 'treeGrow:shortcutBindings';
function readBooleanSetting(key, fallback) {
    try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : value === 'true';
    } catch (error) {
        return fallback;
    }
}
function writeBooleanSetting(key, value) {
    try { localStorage.setItem(key, value ? 'true' : 'false'); } catch (error) { /* Storage may be unavailable. */ }
}
function readJsonSetting(key, fallback = null) {
    try {
        const value = localStorage.getItem(key);
        return value === null ? fallback : JSON.parse(value);
    } catch (error) {
        return fallback;
    }
}
function writeJsonSetting(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) { /* Storage may be unavailable. */ }
}
let showConnections = readBooleanSetting(CONNECTIONS_KEY, false);
let shortcutsEnabled = readBooleanSetting(SHORTCUTS_ENABLED_KEY, true);
let shortcutBindings = normalizeShortcutBindings(readJsonSetting(SHORTCUT_BINDINGS_KEY));
let capturingShortcutAction = null;
drawer.setShowConnections(showConnections);
replayDrawer.setShowConnections(showConnections);
const actionFeedback = document.getElementById('action-feedback');
const combatExplanation = document.getElementById('combat-explanation');
const combatExplanationTitle = document.getElementById('combat-explanation-title');
const combatExplanationDetail = document.getElementById('combat-explanation-detail');
const combatExplanationMeta = document.getElementById('combat-explanation-meta');
const aiExplanation = document.getElementById('ai-explanation');
const aiSlotHeading = document.querySelector('.info-slot-ai .info-slot-heading');
const aiSlotEmpty = document.querySelector('.info-slot-ai .slot-empty-state');
const aiExplanationSummary = document.getElementById('ai-explanation-summary');
const aiExplanationDetails = document.getElementById('ai-explanation-details');
const aiExplanationStats = document.getElementById('ai-explanation-stats');

presentation = new PresentationController({ render: () => renderGame() });
const audio = new AudioController();
const audioMuteBtn = document.getElementById('audio-mute-btn');
const audioVolume = document.getElementById('audio-volume');
const replayAudioMuteBtn = document.getElementById('replay-audio-mute-btn');
const replayAudioVolume = document.getElementById('replay-audio-volume');
function syncAudioControls() {
    for (const button of [audioMuteBtn, replayAudioMuteBtn]) {
        if (!button) continue;
        button.textContent = audio.muted ? '音效：关' : '音效：开';
        button.setAttribute('aria-pressed', String(audio.muted));
    }
    for (const control of [audioVolume, replayAudioVolume]) {
        if (control) control.value = String(audio.volume);
    }
}
document.addEventListener('pointerdown', () => { audio.unlock(); }, { capture: true, passive: true });
document.addEventListener('keydown', event => {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) audio.unlock();
}, { capture: true });
syncAudioControls();
function showFeedback(message, type = 'info', duration = 1900) {
    if (!actionFeedback) return;
    actionFeedback.textContent = message;
    actionFeedback.dataset.type = type;
    actionFeedback.hidden = false;
    if (feedbackTimeoutId !== null) window.clearTimeout(feedbackTimeoutId);
    feedbackTimeoutId = window.setTimeout(() => { actionFeedback.hidden = true; feedbackTimeoutId = null; }, duration);
}
function showCombatExplanation(event) {
    if (!combatExplanation) return;
    combatExplanationTitle.textContent = event.title;
    combatExplanationDetail.textContent = event.description;
    combatExplanationMeta.textContent = event.meta;
    combatExplanation.hidden = false;
}
function clearCombatExplanation() { if (combatExplanation) combatExplanation.hidden = true; }
function showAIExplanation(explanation) {
    if (!aiExplanation || !explanation) return;
    aiExplanationSummary.textContent = explanation.summary || '';
    aiExplanationDetails.replaceChildren();
    for (const detail of (Array.isArray(explanation.details) ? explanation.details : [])) {
        const item = document.createElement('li');
        item.textContent = String(detail);
        aiExplanationDetails.appendChild(item);
    }
    const stats = explanation.search;
    aiExplanationStats.textContent = stats
        ? `搜索完成：深度 ${stats.completedDepth} · ${stats.nodes} 个节点 · ${Number(stats.elapsedMs).toFixed(1)} ms · 置换命中 ${stats.transpositionHits}`
        : '行动由当前难度的候选评估与战术规则选出。';
    aiExplanation.hidden = false;
}
function clearAIExplanation() {
    if (aiExplanation) aiExplanation.hidden = true;
    if (aiExplanationDetails) aiExplanationDetails.replaceChildren();
}
function formatAIProgress(progress) {
    if (!progress) return '正在启动计算…';
    if (progress.phase === 'generating') return '正在生成合法候选行动…';
    if (progress.phase === 'evaluating') return `候选评估 ${progress.completedCandidates}/${progress.totalCandidates}`;
    if (progress.phase === 'tactics') return '正在检查战术威胁与防守回应…';
    if (progress.phase === 'search') {
        return `搜索深度 ${progress.completedDepth}/${progress.maxDepth} · ${progress.nodes} 节点 · ${Number(progress.elapsedMs).toFixed(0)} ms`;
    }
    if (progress.phase === 'complete') return '计算完成，准备执行行动…';
    return '正在分析当前局面…';
}
function normalizeDifficulty(value) {
    return DIFFICULTY_LEVELS.includes(value) ? value : 'medium';
}
function applyDifficultyValues() {
    for (const [side, select] of [
        ['red', redDifficultySelect],
        ['blue', blueDifficultySelect],
        ['red', liveRedDifficultySelect],
        ['blue', liveBlueDifficultySelect]
    ]) {
        if (select) select.value = getDifficultyForSide(side);
    }
}
function syncLiveDifficultyAvailability() {
    if (liveRedDifficultySelect) liveRedDifficultySelect.disabled = !isAISide('red');
    if (liveBlueDifficultySelect) liveBlueDifficultySelect.disabled = !isAISide('blue');
    extraLiveControls?.querySelectorAll('select[data-kind="difficulty"]').forEach(select => {
        select.disabled = !isAISide(select.dataset.playerId);
    });
}
function updateRuntimeMatchConfig() {
    const controllers = copyControllers(sideControllers);
    const difficulties = copyDifficulties(sideDifficulties);
    const teams = game.teams || {};
    activeMatchConfig = Object.freeze({
        ...(activeMatchConfig || {}),
        mode: modeOfControllers(controllers),
        playerSide: humanSideOf(controllers),
        difficulty: primaryDifficulty(controllers, difficulties),
        difficulties: Object.freeze(difficulties),
        controllers: Object.freeze(controllers),
        players: Object.freeze(players.map(player => Object.freeze({ ...player }))),
        teamMode,
        teams: Object.freeze({ ...teams }),
        advanceMode,
        allowRejoin,
        map: normalizeMapSettings(activeMatchConfig?.map || mapSettings)
    });
    appState.matchConfig = activeMatchConfig;
    if (matchTracker) {
        matchTracker.mode = activeMatchConfig.mode;
        matchTracker.difficulty = activeMatchConfig.difficulty;
    }
}
function setupPlayerCount() {
    return clampInteger(setupPlayerCountSelect?.value, MIN_PLAYERS, MAX_PLAYERS, 2);
}
function readSetupPlayers() {
    const count = setupPlayerCount();
    return PLAYER_IDS.slice(0, count).map((id, index) => {
        const controller = id === 'red'
            ? setupRedController?.value
            : id === 'blue'
                ? setupBlueController?.value
                : document.getElementById(`player-${id}-controller-select`)?.value;
        const difficulty = id === 'red'
            ? redDifficultySelect?.value
            : id === 'blue'
                ? blueDifficultySelect?.value
                : document.getElementById(`player-${id}-difficulty-select`)?.value;
        return {
            id,
            team: (setupTeamModeSelect?.value === 'teams' ? (index % 2 === 0 ? 'A' : 'B') : id),
            controller: controller === 'ai' ? 'ai' : 'human',
            difficulty: normalizeDifficulty(difficulty)
        };
    });
}
function ensureSetupExtraRows() {
    if (!setupExtraPlayers) return;
    const count = setupPlayerCount();
    setupExtraPlayers.querySelectorAll('.setup-extra-row').forEach(row => {
        const index = PLAYER_IDS.indexOf(row.dataset.playerId);
        if (index < 2 || index >= count) row.remove();
    });
    for (let index = 2; index < count; index++) {
        const id = PLAYER_IDS[index];
        if (setupExtraPlayers.querySelector(`[data-player-id="${id}"]`)) continue;
        const meta = PLAYER_META[id];
        const row = document.createElement('div');
        row.className = 'setup-extra-row';
        row.dataset.playerId = id;
        row.innerHTML = `<div class="setup-field"><label for="player-${id}-controller-select">${meta.label}控制</label><select id="player-${id}-controller-select"><option value="human" selected>人工</option><option value="ai">AI</option></select></div><div class="setup-field" id="player-${id}-difficulty-group" hidden><label for="player-${id}-difficulty-select">${meta.label} AI 难度</label><select id="player-${id}-difficulty-select"><option value="beginner">入门</option><option value="easy">简单</option><option value="medium" selected>普通</option><option value="advanced">进阶</option><option value="hard">困难</option><option value="expert">专家</option></select></div>`;
        row.querySelector(`#player-${id}-controller-select`)?.addEventListener('change', syncSetupAvailability);
        setupExtraPlayers.appendChild(row);
    }
    syncSetupAvailability();
}
function syncExtraPlayerControls() {
    if (!extraLiveControls) return;
    const extras = playerIdsForMatch().filter(id => id !== 'red' && id !== 'blue');
    extraLiveControls.replaceChildren();
    for (const id of extras) {
        const meta = PLAYER_META[id];
        const controllerLabel = document.createElement('label');
        controllerLabel.className = 'live-control';
        controllerLabel.append(document.createTextNode(meta.label));
        const controller = document.createElement('select');
        controller.dataset.playerId = id;
        controller.dataset.kind = 'controller';
        controller.innerHTML = '<option value="human">人工</option><option value="ai">AI</option>';
        controller.value = sideControllers[id] || 'human';
        controllerLabel.appendChild(controller);
        const difficultyLabel = document.createElement('label');
        difficultyLabel.className = 'live-control';
        difficultyLabel.append(document.createTextNode(`${meta.short}难度`));
        const difficulty = document.createElement('select');
        difficulty.dataset.playerId = id;
        difficulty.dataset.kind = 'difficulty';
        difficulty.innerHTML = '<option value="beginner">入门</option><option value="easy">简单</option><option value="medium">普通</option><option value="advanced">进阶</option><option value="hard">困难</option><option value="expert">专家</option>';
        difficulty.value = sideDifficulties[id] || 'medium';
        difficulty.disabled = controller.value !== 'ai';
        difficultyLabel.appendChild(difficulty);
        extraLiveControls.append(controllerLabel, difficultyLabel);
    }
}
function syncPlayerChips() {
    if (!extraPlayerChips) return;
    extraPlayerChips.replaceChildren();
    for (const id of playerIdsForMatch().filter(id => id !== 'red' && id !== 'blue')) {
        const chip = document.createElement('span');
        chip.className = 'status-chip extra-player-chip';
        chip.style.borderColor = playerColor(id);
        const dot = document.createElement('span');
        dot.className = 'extra-chip-dot';
        dot.style.background = playerColor(id);
        chip.append(dot, document.createTextNode(`${playerLabel(id)}${teamSuffix(id)}节点 `));
        const count = document.createElement('strong');
        count.dataset.playerNodeCount = id;
        count.textContent = String(game.getAliveNodesByOwner(id).length);
        chip.appendChild(count);
        extraPlayerChips.appendChild(chip);
    }
}
function setupConfigFromInputs() {
    const nextPlayers = readSetupPlayers();
    const controllers = Object.fromEntries(nextPlayers.map(player => [player.id, player.controller]));
    const difficulties = Object.fromEntries(nextPlayers.map(player => [player.id, player.difficulty]));
    const ids = nextPlayers.map(player => player.id);
    return {
        mode: modeOfControllers(controllers),
        playerSide: ids.find(id => controllers[id] === 'human') || 'red',
        difficulty: primaryDifficulty(controllers, difficulties),
        difficulties,
        controllers,
        players: nextPlayers,
        teamMode: setupTeamModeSelect?.value === 'teams' ? 'teams' : 'ffa',
        advanceMode: setupAdvanceModeSelect?.value === 'manual' ? 'manual' : 'auto',
        allowRejoin: setupAllowRejoin?.checked === true,
        map: mapSettingsFromInputs()
    };
}
function describeControllers(controllers = sideControllers) {
    return playerIdsForMatch()
        .map(id => `${playerLabel(id)}${controllers?.[id] === 'ai' ? 'AI' : '人工'}`)
        .join(' · ');
}
function captureHistorySnapshot() {
    return MatchHistory.capture({ gameState: game.toJSON(), matchTracker: matchTracker?.toJSON() || null, lastMatchResult });
}

function recordCompletedGrowth(owner, action, beforeSnapshot) {
    if (!matchHistory || !undoManager || !beforeSnapshot) {
        if (isLanHost()) broadcastLanState();
        return;
    }
    matchHistory.recordAction({ side: owner, action, beforeSnapshot, afterSnapshot: captureHistorySnapshot() });
    undoManager.onActionCompleted(owner);
    updateUndoControls();
    persistLastMatch();
    if (isLanHost()) broadcastLanState();
}

function undoMatchAction(side = null) {
    const targetSide = side || matchHistory?.getLatestUndoActionSide();
    if (!targetSide ||
        !undoManager?.canUndo(targetSide, { history: matchHistory, gamePhase, isAnimating, isAIThinking, isPaused })) return false;
    const result = matchHistory.undoLatestAction(side);
    if (!result) return false;
    undoManager.consumeUndo(result.targetAction.side);
    invalidateAIRequest();
    presentation.cancel();
    if (combatTimeoutId !== null) { clearTimeout(combatTimeoutId); combatTimeoutId = null; }
    isAnimating = false; isPaused = false; dyingNodes = []; selectedNodeId = null;
    hoverAreaId = null; aiTargetAreaId = null; legalAreaIds = new Set();
    awaitingNextTurn = false;
    clearCombatExplanation(); clearAIExplanation();
    game = GameState.fromJSON(result.snapshot.gameState);
    matchTracker = result.snapshot.matchTracker ? MatchTracker.fromJSON(result.snapshot.matchTracker) : null;
    lastMatchResult = result.snapshot.lastMatchResult || null;
    if (game.isGameOver || appState.screen === 'result') showAppScreen('game');
    updateUI(); renderGame();
    if (isLanHost()) broadcastLanState();
    if (gamePhase === 'playing' && !game.isGameOver && !isPaused && isAISide(game.currentTurn)) {
        if (advanceMode === 'manual') {
            awaitingNextTurn = true;
            updateUI();
            renderGame();
        } else {
            triggerAITurn();
        }
    }
    return true;
}

function finishMatch(winner, reason) {
    if (game.isGameOver) return;
    game.isGameOver = true;
    awaitingNextTurn = false;
    lastMatchResult = matchTracker?.finish(winner, reason, game) || null;
    try { localStorage.removeItem(LAST_MATCH_KEY); } catch (error) { console.warn('清理已结束对局恢复记录失败：', error); }
    if (lastMatchResult) { renderMatchResult(lastMatchResult); showAppScreen('result'); }
}
function formatMatchDuration(milliseconds) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600), minutes = Math.floor((seconds % 3600) / 60), remainder = seconds % 60;
    return hours ? hours + '小时 ' + minutes + '分' : minutes ? minutes + '分 ' + remainder + '秒' : remainder + '秒';
}
function formatRate(value) { return value === null || !Number.isFinite(value) ? '—' : (value * 100).toFixed(1) + '%'; }
function resultSideLabel(side, result) {
    const sideLabel = playerLabel(side);
    if (result.mode === 'pve' || hasAISide()) {
        return `${sideLabel} · ${isAISide(side) ? 'AI' : '玩家'}`;
    }
    return sideLabel;
}
function appendResultText(parent, tag, className, value) { const el = document.createElement(tag); if (className) el.className = className; el.textContent = String(value); parent.appendChild(el); return el; }
function renderResultComparison(container, result, rows) {
    container.replaceChildren();
    const sides = Object.keys(result.players || {});
    const columns = `1.2fr repeat(${sides.length}, minmax(90px, 1fr))`;
    const head = document.createElement('div'); head.className = 'result-compare-head'; head.style.gridTemplateColumns = columns;
    appendResultText(head, 'span', '', '统计指标');
    sides.forEach(side => appendResultText(head, 'span', '', resultSideLabel(side, result)));
    container.appendChild(head);
    for (const [label, getter] of rows) {
        const row = document.createElement('div'); row.className = 'result-compare-row'; row.style.gridTemplateColumns = columns;
        appendResultText(row, 'span', '', label);
        sides.forEach(side => appendResultText(row, 'strong', '', getter(result.players[side], side, result)));
        container.appendChild(row);
    }
}
function describeMatchEvent(event, result) {
    const side = resultSideLabel(event.side, result);
    switch (event.type) {
        case 'GROWTH': return { title: side + (event.isAttack ? ' 发起区域攻击' : ' 完成生长'), detail: '进入区域 #' + event.areaId };
        case 'COMBAT': return { title: side + ' 触发战斗 · ' + event.destroyedNodes + ' 个节点被摧毁', detail: event.outcome === 'branch-cut' ? '切断目标枝条' : event.outcome === 'branch-destroyed' ? '摧毁分叉节点及其后代' : event.outcome === 'tree-destroyed' ? '摧毁整棵防守树' : '完成战斗结算' };
        case 'FREEZE': return { title: side + ' 的节点被冻结', detail: '节点 #' + event.nodeId + ' · 由' + resultSideLabel(event.causedBy, result) + '的攻击造成' };
        case 'ROOT_DESTROYED': return { title: side + ' 根节点被摧毁', detail: '本次损失 ' + event.count + ' 个，剩余 ' + event.remaining + ' 个' };
        case 'VICTORY': return { title: side + ' 获胜', detail: event.reason === 'enemy_base_reached' ? '成功突入敌方基地' : '摧毁对方全部根节点' };
        default: return null;
    }
}
function renderMatchResult(result) {
    const winnerTeam = teamMode === 'teams' ? game.getTeam(result.winner) : null;
    const winnerMembers = winnerTeam
        ? game.turnOrder.filter(id => game.getTeam(id) === winnerTeam)
        : [];
    const winnerLabel = winnerTeam
        ? `${winnerTeam} 队（${winnerMembers.map(playerLabel).join('、')}）`
        : resultSideLabel(result.winner, result);
    const sides = Object.keys(result.players || {});
    resultTitle.textContent = winnerLabel + '获胜';
    resultSubtitle.textContent = result.winReason === 'enemy_base_reached'
        ? '胜利条件：成功突入敌方基地'
        : sides.length > 2 || teamMode === 'teams' ? '胜利条件：成为最后一支存活的队伍' : '胜利条件：摧毁对方全部根节点';
    resultMeta.replaceChildren();
    const aiDifficulties = difficultySummary();
    const formatLabel = teamMode === 'teams' ? '组队对抗' : sides.length > 2 ? `${sides.length} 方混战` : '双人对战';
    const meta = [
        result.mode === 'pve' || hasAISide() ? `${formatLabel} · AI 难度：${aiDifficulties || getDifficultyLabel(result.difficulty)}` : formatLabel,
        describeControllers(),
        '获胜方：' + winnerLabel
    ];
    if (result.historyIncomplete) meta.push('部分历史数据不可用'); meta.forEach(value => appendResultText(resultMeta, 'span', '', value));
    const overview = [['对局时长', formatMatchDuration(result.durationMs)], ['总回合数', result.totalTurns]];
    sides.forEach(side => overview.push([`${playerLabel(side)}最终存活`, result.players[side].survivingNodes + ' 节点 / ' + result.players[side].survivingRoots + ' 根']));
    resultOverview.replaceChildren(); for (const [label, value] of overview) { const card = document.createElement('div'); card.className = 'result-overview-card'; appendResultText(card, 'small', '', label); appendResultText(card, 'strong', '', value); resultOverview.appendChild(card); }
    renderResultComparison(resultStrategy, result, [['历史最大存活节点数', p => p.maxTreeSize], ['最大分支数', p => p.maxBranching], ['最大生长深度', p => p.maxDepth], ['历史覆盖区域数', p => p.uniqueAreas.length]]);
    renderResultComparison(resultCombat, result, [['攻击次数', p => p.attackCount], ['造成摧毁的攻击次数', p => p.successfulAttackCount], ['攻击摧毁转化率', p => formatRate(p.attackConversionRate)], ['摧毁节点总数', p => p.destroyedNodes], ['单次最大摧毁规模', (p, side, r) => r.maxDestructionPerAttack[side]], ['冻结次数', p => p.freezeCount], ['根节点损失数', p => p.rootDestroyedCount]]);
    resultEvents.replaceChildren(); const important = result.events.filter(e => e.type !== 'GROWTH' || e.isAttack).slice(-5).reverse(); resultEventsEmpty.hidden = important.length > 0;
    important.forEach((event, index) => { const d = describeMatchEvent(event, result); if (!d) return; const item = document.createElement('li'); item.className = 'result-event'; appendResultText(item, 'span', 'result-event-index', String(index + 1).padStart(2, '0')); const content = document.createElement('div'); appendResultText(content, 'strong', '', d.title); appendResultText(content, 'small', '', '第 ' + event.turn + ' 回合 · ' + d.detail); item.appendChild(content); resultEvents.appendChild(item); });
}
function flashTurnIndicator() {
    if (!turnIndicator) return;
    turnIndicator.classList.remove('turn-flash');
    void turnIndicator.offsetWidth;
    turnIndicator.classList.add('turn-flash');
}
// --- AI Worker 初始化 ---
function failAITurn(message) {
    console.error('AI 对战不可继续:', message);
    invalidateAIRequest();
    awaitingNextTurn = false;
    game.isGameOver = true;
    updateUI();
    renderGame();
    alert('AI 对战发生错误，已停止本局游戏。请重新开始或将该方切换为人工。');
}

if (window.Worker) {
    try {
        aiWorker = new Worker(new URL('./ai/AIWorker.js', import.meta.url), { type: 'module' });
    } catch (error) {
        console.error('AI Worker 初始化失败:', error);
        aiWorker = null;
    }
}

if (aiWorker) {
    aiWorker.onerror = function(e) {
        e.preventDefault();
        failAITurn(e.message || 'Worker 加载或运行失败');
    };

    // 接收 AI 动作并复核后接入主战场逻辑
    aiWorker.onmessage = function(e) {
        if (!e.data || e.data.requestId !== aiRequestId) {
            console.log('【AI 响应丢弃】请求已失效:', e.data?.requestId);
            return;
        }
        if (e.data.type === 'progress') {
            if (isAIThinking) {
                aiProgress = e.data.progress || null;
                updateUI();
            }
            return;
        }
        if (e.data.type && e.data.type !== 'decision') {
            console.warn('忽略未知 AI Worker 消息类型:', e.data.type);
            return;
        }
        // 1. 优先判断 AI 有没有抛出致命报错
        if (e.data.error) {
            console.error('❌ 收到 AI 内部报错:', e.data.error);
            failAITurn(e.data.error);
            return;
        }

        console.log('【AI 追踪 4】主线程收到了 Worker 的返回值:', e.data);
        const { parentNodeId, targetAreaId } = e.data;
        const actingSide = aiThinkingSide || game.currentTurn;
        isAIThinking = false;
        aiThinkingSide = null;
        aiProgress = null;
        updateUI();

        if (!isAISide(actingSide) || game.currentTurn !== actingSide) {
            console.log('【AI 响应丢弃】当前行动方已切换为人工或已变化。');
            return;
        }

        // Null/Null is the only valid representation of "no legal move".
        if (parentNodeId === null && targetAreaId === null) {
            showAIExplanation(e.data.explanation);
            console.log('【AI 判定】当前无合法落子点，自动跳过回合。');
            performSkipTurn();
            return;
        }
        if (!Number.isSafeInteger(parentNodeId) || parentNodeId < 1 ||
            !Number.isSafeInteger(targetAreaId) || targetAreaId < 1) {
            failAITurn('AI 返回了格式无效的落子结果');
            return;
        }

        const beforeActionSnapshot = captureHistorySnapshot();
        const growthResult = executeGrowthAction({
            gameState: game,
            ruleEngine,
            mapAreas,
            parentNodeId,
            targetAreaId,
            owner: actingSide,
            ownBaseId: baseIdFor(actingSide),
            enemyBaseId: isClassicDuel() ? enemyBaseIdsFor(actingSide)[0] ?? null : null
        });
        if (!growthResult.ok) {
            failAITurn(`AI 行动未通过统一规则验证：${growthResult.reason}`);
            return;
        }
        const newNode = growthResult.node;

        console.log(`【AI执行】父节点 ${parentNodeId} -> 新节点 ${newNode.id} (区域 ${targetAreaId})`);
        showAIExplanation(e.data.explanation);
        aiTargetAreaId = targetAreaId;
        selectedNodeId = null;
        renderGame();
        processSuccessfulGrowth(newNode, actingSide, beforeActionSnapshot, growthResult.action);
    };
} else {
    console.warn('浏览器不支持 Web Worker，AI 模式无法运行。');
}

function disableUnsupportedAIOptions() {
    if (aiWorker) return;
    for (const select of [setupRedController, setupBlueController, liveRedController, liveBlueController]) {
        select?.querySelectorAll('option[value="ai"]').forEach(option => { option.disabled = true; });
        if (select?.value === 'ai') select.value = 'human';
    }
}
disableUnsupportedAIOptions();

function chooseRejoinArea(owner) {
    const occupied = new Set(game.getAliveNodes().map(node => node.areaId));
    const candidates = mapAreas.filter(area => !occupied.has(area.id));
    const spaced = candidates.filter(area => !baseAreaSpacingConflict(area.id, owner));
    const pool = spaced.length ? spaced : candidates;
    const enemies = game.getAliveNodes().filter(node => !game.isFriendly(owner, node.owner));
    return pool.sort((left, right) => {
        const score = area => enemies.length
            ? Math.min(...enemies.map(node => baseAreaDistance(area.id, node.areaId)))
            : 0;
        return score(right) - score(left);
    })[0] || null;
}

function respawnPlayer(owner, areaOverride = null, { announce = true } = {}) {
    const area = areaOverride || chooseRejoinArea(owner);
    if (!area) return false;
    const previousBaseId = baseIds[owner];
    baseIds = { ...baseIds, [owner]: area.id };
    if (owner === 'red') redBaseId = area.id;
    if (owner === 'blue') blueBaseId = area.id;
    game.restorePlayer(owner);
    const roots = generateRootNodesInArea(area.id, owner, 3);
    if (roots.length === 0) {
        game.eliminatePlayer(owner);
        if (Number.isInteger(previousBaseId)) baseIds = { ...baseIds, [owner]: previousBaseId };
        else delete baseIds[owner];
        if (owner === 'red') redBaseId = Number.isInteger(baseIds.red) ? baseIds.red : null;
        if (owner === 'blue') blueBaseId = Number.isInteger(baseIds.blue) ? baseIds.blue : null;
        return false;
    }
    matchTracker?.syncAfterMutation(game);
    if (announce) {
        showFeedback(`${playerLabel(owner)}阵亡后在区域 ${area.id} 重新加入。`, 'success', 3400);
    }
    return true;
}

function rejoinEliminatedPlayers() {
    if (gamePhase !== 'playing' || game.isGameOver || isAnimating || isAIThinking || isPaused || isLanGuest()) {
        return false;
    }
    const targets = game.turnOrder.filter(id =>
        game.isPlayerEliminated(id) || game.getPlayerRootNodes(id).length === 0
    );
    if (targets.length === 0) {
        showFeedback('当前没有被淘汰或缺少根节点的阵营。', 'warning', 2600);
        return false;
    }
    let rejoined = 0;
    for (const owner of targets) {
        if (respawnPlayer(owner)) rejoined++;
    }
    if (rejoined === 0) {
        showFeedback('没有可用的空区域供阵亡方重新加入。', 'warning', 3200);
        return false;
    }
    // 重入会更换基地并创建新的根节点，旧棋谱无法再通过基地一致性校验，
    // 因此从当前完整局面重新开始记录。管理员重入不占用普通行动回合。
    matchHistory = MatchHistory.start(captureHistorySnapshot(), { historyIncomplete: true });
    undoManager = new UndoManager({
        mode: activeMatchConfig?.mode || modeOfControllers(sideControllers),
        playerSide: activeMatchConfig?.playerSide || humanSideOf(sideControllers),
        sides: game.turnOrder
    });
    awaitingNextTurn = false;
    selectedNodeId = null;
    legalAreaIds = new Set();
    showFeedback(`已让 ${rejoined} 个阵亡方重新加入；棋谱从当前局面重新记录。`, 'success', 4200);
    updateUI();
    renderGame();
    persistLastMatch();
    if (isLanHost()) broadcastLanState();
    return true;
}

function nextTeamForNewPlayer() {
    if (teamMode !== 'teams') return null;
    const counts = { A: 0, B: 0 };
    for (const id of game.turnOrder) {
        const team = game.getTeam(id);
        counts[team] = (counts[team] || 0) + 1;
    }
    return counts.A <= counts.B ? 'A' : 'B';
}

function resetHistoryForRosterChange() {
    if (gamePhase !== 'playing') return;
    if (matchTracker) matchTracker.historyIncomplete = true;
    matchHistory = MatchHistory.start(captureHistorySnapshot(), { historyIncomplete: true });
    undoManager = new UndoManager({
        mode: activeMatchConfig?.mode || modeOfControllers(sideControllers),
        playerSide: activeMatchConfig?.playerSide || humanSideOf(sideControllers),
        sides: [...game.turnOrder]
    });
}

function addPlayerSide(owner, { controller = 'ai', difficulty = null } = {}) {
    const seatController = controller === 'human' ? 'human' : 'ai';
    if (!PLAYER_IDS.includes(owner) || game.turnOrder.includes(owner) || isLanGuest()) return false;
    if (!['selectBases', 'playing'].includes(gamePhase) || game.isGameOver) return false;
    if (isAnimating || isAIThinking) {
        showFeedback(`请等待当前动画或 AI 行动结束后再加入${seatController === 'ai' ? ' AI' : '人工玩家'}。`, 'warning', 2800);
        return false;
    }
    if (game.turnOrder.length >= MAX_PLAYERS) {
        showFeedback('对局已达到 8 方上限。', 'warning', 2600);
        return false;
    }
    if (!canAddSeat({
        side: owner,
        controller: seatController,
        turnOrder: game.turnOrder,
        isLan: isLanMatch(),
        isLanHost: isLanHost(),
        maxPlayers: MAX_PLAYERS
    })) return false;
    const team = teamMode === 'teams' ? nextTeamForNewPlayer() : owner;
    const seatDifficulty = normalizeDifficulty(
        difficulty || (isLanMatch() ? lanAiDifficultySelect?.value : activeMatchConfig?.difficulty || 'medium')
    );
    const area = gamePhase === 'playing' ? chooseRejoinArea(owner) : null;
    if (gamePhase === 'playing' && !area) {
        showFeedback(`没有可用空区域，无法加入${seatController === 'ai' ? ' AI' : '人工玩家'}。`, 'warning', 3000);
        return false;
    }
    if (!game.addPlayer(owner, team)) return false;
    sideControllers = { ...sideControllers, [owner]: seatController };
    sideDifficulties = { ...sideDifficulties, [owner]: seatDifficulty };
    players = [...players.filter(player => player.id !== owner), {
        id: owner, team, controller: seatController, difficulty: seatDifficulty
    }];
    matchTracker?.addSide(owner, game);

    if (gamePhase === 'selectBases') {
        if (!baseSelectionOrder.includes(owner)) baseSelectionOrder = [...baseSelectionOrder, owner];
        baseSelectionIndex = Object.keys(baseIds).length;
        updateRuntimeMatchConfig();
        updateUI();
        renderGame();
        persistLastMatch();
        if (isLanHost()) broadcastLanState();
        showFeedback(`${playerLabel(owner)}${seatController === 'ai' ? ' AI' : '人工玩家'} 已加入对局，等待选择基地。`, 'success', 3400);
        maybeAutoChooseBase();
        return true;
    }

    if (!respawnPlayer(owner, area, { announce: false })) {
        matchTracker?.removeSide(owner);
        game.removePlayer(owner);
        const nextControllers = { ...sideControllers };
        const nextDifficulties = { ...sideDifficulties };
        delete nextControllers[owner];
        delete nextDifficulties[owner];
        sideControllers = nextControllers;
        sideDifficulties = nextDifficulties;
        players = players.filter(player => player.id !== owner);
        updateRuntimeMatchConfig();
        updateUI();
        showFeedback(`没有可用空区域，${seatController === 'ai' ? 'AI' : '人工玩家'}加入失败。`, 'warning', 3200);
        return false;
    }

    updateRuntimeMatchConfig();
    resetHistoryForRosterChange();
    awaitingNextTurn = false;
    selectedNodeId = null;
    legalAreaIds = new Set();
    updateUI();
    renderGame();
    persistLastMatch();
    if (isLanHost()) broadcastLanState();
    showFeedback(`${playerLabel(owner)}${seatController === 'ai' ? ' AI' : '人工玩家'} 已加入对局，基地在区域 ${baseIds[owner]}。`, 'success', 3600);
    if (isAISide(game.currentTurn) && !isAIThinking) triggerAITurn();
    return true;
}

function addAIPlayer(owner, options = {}) {
    return addPlayerSide(owner, { ...options, controller: 'ai' });
}

function removePlayerSide(owner) {
    if (isLanGuest() || !game.turnOrder.includes(owner)) return false;
    if (!['selectBases', 'playing'].includes(gamePhase) || game.isGameOver) return false;
    if (isAnimating || isAIThinking) {
        showFeedback('请等待当前动画或 AI 行动结束后再剔除席位。', 'warning', 2800);
        return false;
    }
    if (!canRemoveSeat({
        side: owner,
        controllers: sideControllers,
        turnOrder: game.turnOrder,
        isLan: isLanMatch(),
        isLanHost: isLanHost()
    })) {
        if (game.turnOrder.length <= 2) {
            showFeedback('至少需要保留两名玩家或 AI 席位。', 'warning', 3000);
        }
        return false;
    }
    const removedAI = isAISide(owner);
    matchTracker?.removeSide(owner);
    if (!game.removePlayer(owner)) return false;
    const nextControllers = { ...sideControllers };
    const nextDifficulties = { ...sideDifficulties };
    delete nextControllers[owner];
    delete nextDifficulties[owner];
    sideControllers = nextControllers;
    sideDifficulties = nextDifficulties;
    players = players.filter(player => player.id !== owner);
    if (Number.isInteger(baseIds[owner])) {
        baseIds = { ...baseIds };
        delete baseIds[owner];
    }
    if (owner === 'red') redBaseId = null;
    if (owner === 'blue') blueBaseId = null;
    baseSelectionOrder = baseSelectionOrder.filter(id => id !== owner);
    baseSelectionIndex = Object.keys(baseIds).length;
    updateRuntimeMatchConfig();
    if (gamePhase === 'playing') {
        resetHistoryForRosterChange();
        awaitingNextTurn = false;
        selectedNodeId = null;
        legalAreaIds = new Set();
    }
    updateUI();
    renderGame();
    persistLastMatch();
    if (gamePhase === 'playing') {
        finishIfLastTeam(owner, { announce: false });
        if (!game.isGameOver && isAISide(game.currentTurn) && !isAIThinking) triggerAITurn();
    }
    if (isLanHost()) broadcastLanState();
    if (!game.isGameOver) {
        showFeedback(`${playerLabel(owner)}${removedAI ? ' AI' : '人工玩家'} 已从对局中剔除。`, 'success', 3200);
    }
    return true;
}

function removeAIPlayer(owner) {
    return removePlayerSide(owner);
}

function liveAIControlsVisible() {
    return !game.isGameOver && !isLanGuest() &&
        (gamePhase === 'playing' || gamePhase === 'selectBases');
}

function updateLiveAIControls() {
    if (!gameAiManager || !gameAiSideSelect) return;
    const visible = liveAIControlsVisible();
    gameAiManager.hidden = !visible;
    if (!visible) return;
    const label = gameAiManager.querySelector('.game-ai-manager-label');
    if (label) label.textContent = isLanMatch() ? 'AI 席位' : '席位';
    const previous = gameAiSideSelect.value;
    const entries = PLAYER_IDS.map(id => {
        const inGame = game.turnOrder.includes(id);
        const ai = inGame && isAISide(id);
        const status = ai ? 'AI' : inGame ? '人工' : '空位';
        return { id, status };
    });
    gameAiSideSelect.replaceChildren(...entries.map(({ id, status }) => {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = `${playerLabel(id)}（${status}）`;
        return option;
    }));
    if (entries.some(entry => entry.id === previous)) gameAiSideSelect.value = previous;
    else gameAiSideSelect.value = (entries.find(entry => entry.status === '空位') || entries.find(entry => entry.status === 'AI') || entries[0]).id;
    const selected = gameAiSideSelect.value;
    const selectedInGame = game.turnOrder.includes(selected);
    const busy = isAnimating || isAIThinking;
    const seatOptions = {
        side: selected,
        turnOrder: game.turnOrder,
        isLan: isLanMatch(),
        isLanHost: isLanHost(),
        maxPlayers: MAX_PLAYERS
    };
    const canAddAI = canAddSeat({ ...seatOptions, controller: 'ai' });
    const canAddHuman = !isLanMatch() && canAddSeat({ ...seatOptions, controller: 'human' });
    const canRemove = canRemoveSeat({
        side: selected,
        controllers: sideControllers,
        turnOrder: game.turnOrder,
        isLan: isLanMatch(),
        isLanHost: isLanHost()
    });
    if (gameAddAiBtn) {
        gameAddAiBtn.disabled = busy || !canAddAI;
        gameAddAiBtn.title = selectedInGame ? '该阵营已在对局中' : '加入所选阵营的 AI';
    }
    if (gameAddHumanBtn) {
        gameAddHumanBtn.hidden = isLanMatch();
        gameAddHumanBtn.disabled = busy || !canAddHuman;
        gameAddHumanBtn.title = selectedInGame ? '该阵营已在对局中' : '加入所选阵营的人工玩家';
    }
    if (gameRemoveAiBtn) {
        gameRemoveAiBtn.disabled = busy || !canRemove;
        gameRemoveAiBtn.title = !selectedInGame
            ? '请选择一个对局中的阵营'
            : isAISide(selected)
                ? '从对局中剔除所选 AI'
                : '从对局中剔除所选人工玩家';
    }
}

function addLiveSide(side = gameAiSideSelect?.value, controller = 'ai') {
    if (!side || game.turnOrder.includes(side)) return false;
    if (isLanMatch()) {
        if (controller !== 'ai' || !isLanHost()) return false;
        addLanAiSide(side);
        return true;
    }
    return addPlayerSide(side, { controller });
}

function removeLiveSide(side = gameAiSideSelect?.value) {
    if (!side) return false;
    if (isLanMatch()) {
        if (!isLanHost() || !isAISide(side)) return false;
        removeLanAiSide(side);
        return true;
    }
    return removePlayerSide(side);
}

function finishIfLastTeam(triggerOwner, { announce = true } = {}) {
    for (const id of game.turnOrder) {
        if (game.getPlayerRootNodes(id).length > 0 || game.isPlayerEliminated(id)) continue;
        if (shouldAutoRejoinSeat({ allowRejoin, controllers: sideControllers, side: id }) &&
            respawnPlayer(id)) continue;
        game.eliminatePlayer(id);
    }
    const alive = game.getAlivePlayerIds();
    const aliveTeams = [...new Set(alive.map(id => game.getTeam(id)))];
    if (aliveTeams.length > 1 || alive.length === 0) return false;
    const winner = alive.includes(triggerOwner) ? triggerOwner : alive[0];
    const reason = 'all_roots_destroyed';
    finishMatch(winner, reason);
    if (announce) {
        showFeedback(`${playerLabel(winner)}所在的${game.getTeam(winner) === winner ? '阵营' : ` ${game.getTeam(winner)} 队`}获得胜利。`, 'success', 3600);
        audio.play('victory');
    }
    return true;
}

// --- 【核心提取】通用成长后处理函数（人类和 AI 共用） ---
function processSuccessfulGrowth(newNode, owner, beforeActionSnapshot, action) {
    const classicEnemyBaseId = isClassicDuel() ? enemyBaseIdsFor(owner)[0] ?? null : null;
    const isAttack = newNode.areaId !== classicEnemyBaseId && game.getAliveNodes().some(node =>
        node.id !== newNode.id && !game.isFriendly(node.owner, owner) && node.areaId === newNode.areaId
    );
    matchTracker?.recordGrowth(game, newNode, { isAttack });
    audio.play('growth');
    selectedNodeId = null;
    const parentNode = newNode.parentId === null ? null : game.getNode(newNode.parentId);
    isAnimating = true;
    updateUI();

    const finishGrowth = () => {
        isAnimating = false;
        if (isAISide(owner)) {
            aiTargetAreaId = null;
            renderGame();
        }
        if (classicEnemyBaseId !== null && newNode.areaId === classicEnemyBaseId) {
            finishMatch(owner, 'enemy_base_reached');
            showFeedback(`${playerLabel(owner)}成功突入敌方基地，获得胜利。`, 'success', 3600);
            audio.play('victory');
            updateUI(); renderGame();
            recordCompletedGrowth(owner, action, beforeActionSnapshot);
            return;
        }
        const rivalNode = game.getAliveNodes().find(node =>
            node.id !== newNode.id && !game.isFriendly(node.owner, owner) && node.areaId === newNode.areaId
        );
        if (!rivalNode) {
            showFeedback(`生长成功：进入区域 ${newNode.areaId}。`, 'success');
            if (!finishIfLastTeam(owner)) performTurnSwitch();
            recordCompletedGrowth(owner, action, beforeActionSnapshot);
            return;
        }
        const capturedOwner = newNode.areaId === baseIdFor(rivalNode.owner) ? rivalNode.owner : null;
        const combat = resolveCombat(game, newNode, rivalNode, { capturedBaseOwner: capturedOwner });
        const nodesToDelete = [...new Set(combat.nodesToDelete)];
        const freezeTargetId = combat.freezeTargetId;
        const combatEvent = createCombatEvent(game, newNode, rivalNode, combat);
        matchTracker?.recordCombat(combatEvent, combat);
        showCombatExplanation(combatEvent);
        showFeedback(combatEvent.title, 'warning', 2600);
        audio.play('combat');

        const finishCombat = () => {
            game.deleteNodes(nodesToDelete);
            matchTracker?.syncAfterMutation(game);
            dyingNodes = [];
            if (nodesToDelete.length > 0) audio.play('destroy');
            if (freezeTargetId) {
                const targetNode = game.getNode(freezeTargetId);
                if (targetNode) { targetNode.isFrozen = true; audio.play('freeze'); }
            }
            isAnimating = false;
            if (!finishIfLastTeam(owner)) performTurnSwitch();
            recordCompletedGrowth(owner, action, beforeActionSnapshot);
            updateUI();
            renderGame();
        };

        if (nodesToDelete.length === 0) {
            if (freezeTargetId) {
                const targetNode = game.getNode(freezeTargetId);
                if (targetNode) { targetNode.isFrozen = true; audio.play('freeze'); }
            }
            matchTracker?.syncAfterMutation(game);
            isAnimating = false;
            if (!finishIfLastTeam(owner)) performTurnSwitch();
            recordCompletedGrowth(owner, action, beforeActionSnapshot);
            updateUI();
            renderGame();
            return;
        }

        isAnimating = true;
        dyingNodes = [];
        updateUI();
        presentation.playCombat({
            event: combatEvent,
            duration: Math.min(1050, 620 + nodesToDelete.length * 70),
            onComplete: finishCombat
        });
    };

    if (!parentNode) { finishGrowth(); return; }
    presentation.playGrowth({
        node: { id: newNode.id, x: newNode.x, y: newNode.y, owner: newNode.owner },
        parent: { id: parentNode.id, x: parentNode.x, y: parentNode.y },
        duration: 280,
        onComplete: finishGrowth
    });
}

// --- 切换回合（包含 AI 触发） ---
function performTurnSwitch() {
    if (game.isGameOver || gamePhase !== 'playing' || isAnimating) return;

    // 以 GameState.currentTurn 为唯一权威来源，避免调用方传错属主。
    // 这里清理的是刚结束行动的玩家；防守方被冻结节点仍保留到其行动结束。
    const endingOwner = game.currentTurn;
    const aliveOwnNodes = game.getAliveNodesByOwner(endingOwner);
    let unfrozenCount = 0;
    for (const node of aliveOwnNodes) {
        if (node.isFrozen) {
            node.isFrozen = false;
            unfrozenCount++;
        }
    }
    if (unfrozenCount > 0) {
        console.log(`【解冻】${endingOwner} 完成行动，解除 ${unfrozenCount} 个冻结节点。`);
    }

    game.switchTurn();
    audio.play('turn');
    selectedNodeId = null;
    awaitingNextTurn = advanceMode === 'manual';
    flashTurnIndicator();
    updateUI();
    renderGame();

    if (!awaitingNextTurn && isAISide(game.currentTurn) && !game.isGameOver && !isAIThinking) {
        triggerAITurn();
    }
}

// --- 手动推进到下一回合 ---
function continueToNextTurn() {
    if (!awaitingNextTurn || game.isGameOver || gamePhase !== 'playing' || isAnimating || isPaused) return;
    awaitingNextTurn = false;
    updateUI();
    renderGame();
    if (isLanHost()) broadcastLanState();
    if (isAISide(game.currentTurn) && !isAIThinking) triggerAITurn();
}

// --- 主动跳过回合（针对玩家或 AI 无棋可走） ---
function performSkipTurn() {
    const skippingSide = game.currentTurn;
    const beforeSkipSnapshot = matchHistory ? captureHistorySnapshot() : null;
    matchTracker?.recordSkip(skippingSide);
    // Skipping is a turn completion, not a separate state transition.
    // Reuse the authoritative cleanup/switch/AI path so frozen nodes and
    // AI scheduling cannot diverge from a normal completed action.
    performTurnSwitch();
    if (matchHistory && beforeSkipSnapshot) {
        matchHistory.recordAction({
            side: skippingSide,
            action: { type: 'skip', owner: skippingSide },
            beforeSnapshot: beforeSkipSnapshot,
            afterSnapshot: captureHistorySnapshot()
        });
        persistLastMatch();
    }
    if (isLanHost()) broadcastLanState();
}

function invalidateAIRequest() {
    aiRequestId++;
    isAIThinking = false;
    aiThinkingSide = null;
    aiProgress = null;
}

// --- 触发 AI 运算 ---
function triggerAITurn() {
    console.log('【AI 追踪 1】检测到 AI 回合，准备发送消息给 Worker');
    const aiSide = game.currentTurn;
    if (isPaused || isAnimating || awaitingNextTurn || !isAISide(aiSide) ||
        isAIThinking || game.isGameOver || gamePhase !== 'playing') return;
    if (!aiWorker) {
        failAITurn('当前环境不支持 AI Worker');
        return;
    }
    isAIThinking = true;
    aiThinkingSide = aiSide;
    aiProgress = { phase: 'starting' };
    clearAIExplanation();
    updateUI();

    const gameStateData = game.toJSON();

    // 【核心改动】把地图拓扑结构和区域中心直接传过去！
    const adjacency = ruleEngine.adjacency;
    const areaCenters = mapAreas.map(area => area.center);

    const requestId = ++aiRequestId;
    try {
        aiWorker.postMessage({
            requestId,
            gameStateData: gameStateData,
            adjacency: adjacency,
            areaCenters: areaCenters,
            difficulty: getDifficultyForSide(aiSide),
            playerSide: aiSide,
            redBaseId: redBaseId,
            blueBaseId: blueBaseId,
            baseIds: { ...baseIds }
        });
    } catch (error) {
        failAITurn(error?.message || '无法向 AI Worker 发送请求');
    }
}

// 界面更新函数
function updateUndoControls() {
    const targetSide = matchHistory?.getLatestUndoActionSide() || null;
    const canUndo = Boolean(targetSide && undoManager?.canUndo(targetSide, {
        history: matchHistory, gamePhase, isAnimating, isAIThinking, isPaused
    }));
    for (const button of [undoRedBtn, undoBlueBtn, resultUndoRedBtn, resultUndoBlueBtn]) {
        if (button) button.hidden = true;
    }
    for (const [button, visible] of [[undoPlayerBtn, gamePhase === 'playing'], [resultUndoPlayerBtn, game.isGameOver]]) {
        if (!button) continue;
        button.hidden = !visible;
        button.textContent = '悔棋';
        button.disabled = !canUndo;
        button.title = targetSide
            ? `撤销全局最近一次行动（${playerLabel(targetSide)}），不分方`
            : '暂无可撤销的行动';
    }
}

function updateUI() {
    const lanMatch = isLanMatch();
    if (liveControls) liveControls.hidden = lanMatch;
    updateLiveAIControls();
    if (pauseBtn) { pauseBtn.textContent = isPaused ? '继续' : '暂停'; pauseBtn.disabled = lanMatch || gamePhase !== 'playing' || game.isGameOver || isAnimating || isAIThinking; }
    if (pauseOverlay) { pauseOverlay.hidden = !isPaused; if (resumePauseBtn) resumePauseBtn.disabled = !pauseBtn || pauseBtn.disabled; }
    if (saveBtn) saveBtn.disabled = lanMatch;
    if (loadBtn) loadBtn.disabled = lanMatch;
    if (restartBtn) restartBtn.disabled = lanMatch || isAnimating || isAIThinking;
    if (rejoinBtn) {
        const rejoinable = gamePhase === 'playing' && !game.isGameOver && !isAnimating && !isAIThinking &&
            !isPaused && !isLanGuest() &&
            game.turnOrder.some(id => game.isPlayerEliminated(id) || game.getPlayerRootNodes(id).length === 0);
        rejoinBtn.hidden = isLanGuest();
        rejoinBtn.disabled = !rejoinable;
        rejoinBtn.title = rejoinable
            ? '让所有已淘汰或没有根节点的阵营在当前空区域重新加入'
            : '当前没有可重入的阵亡方';
    }
    if (menuBtn) menuBtn.disabled = isAnimating || isAIThinking;
    if (redNodeCount) redNodeCount.textContent = String(game.getAliveNodesByOwner('red').length);
    if (blueNodeCount) blueNodeCount.textContent = String(game.getAliveNodesByOwner('blue').length);
    syncPlayerChips();
    if (modeIndicator) {
        const playerCount = game.turnOrder.length || playerIdsForMatch().length;
        const teamSummary = teamSummaryText();
        const teamRuleHint = teamMode === 'teams'
            ? '\n组队规则：可借队友区域延伸第一枝；已分叉的队友基地可继续协防生长。'
            : '';
        if (lanMatch) {
            modeIndicator.textContent = `局域网 · ${teamAwareLabel(lanSide)} · ${playerCount} 方`;
            modeIndicator.title = `${teamSummary}${teamRuleHint}`;
        } else {
            const summary = difficultySummary();
            const formatLabel = teamMode === 'teams'
                ? '组队对抗'
                : playerCount > 2 ? `${playerCount} 方混战` : '双人对战';
            modeIndicator.textContent = teamMode === 'teams'
                ? `${formatLabel} · A 队 vs B 队`
                : summary ? `${formatLabel} · ${summary}` : formatLabel;
            modeIndicator.title = `${teamSummary || modeIndicator.textContent}${teamRuleHint}`;
        }
    }
    if (mapSeedChip) {
        const canShowSeed = !lanMatch || isLanHost();
        mapSeedChip.hidden = !canShowSeed;
        mapSeedChip.textContent = `种子 ${mapSettings?.seed ?? '未记录'}`;
        mapSeedChip.title = '地图随机种子（单人或局域网房主可见）';
    }
    if (aiSlotHeading) aiSlotHeading.textContent = lanMatch ? '联机状态' : 'AI 行动分析';
    if (aiSlotEmpty) aiSlotEmpty.textContent = lanMatch ? '局域网对战由双方玩家操作，无 AI 决策。' : '等待 AI 决策信息';
    syncLiveDifficultyAvailability();
    if (resultSaveBtn) resultSaveBtn.disabled = lanMatch;
    if (resultRematchBtn) {
        resultRematchBtn.hidden = lanMatch && lanSide !== 'red';
        resultRematchBtn.disabled = lanMatch && (!lanPeerPresent || lanSide !== 'red');
        if (!lanMatch) resultRematchBtn.textContent = '再来一局 ↻';
        else if (lanSide === 'red') resultRematchBtn.textContent = lanPeerPresent ? '局域网再来一局 ↻' : '等待对手加入…';
    }
    if (isPaused) { turnIndicator.textContent = '对局已暂停'; endTurnBtn.disabled = true; }
    else if (lanMatch && !lanPeerPresent) {
        turnIndicator.innerHTML = '⚠ <strong>对手已离开房间</strong>';
        endTurnBtn.disabled = true;
    } else if (gamePhase === 'selectBases') {
        const chooser = currentBaseChooser();
        const waiting = lanMatch && chooser !== lanSide;
        turnIndicator.innerHTML = waiting
            ? `⏳ <strong>等待${teamAwareLabel(chooser)}选择基地</strong>`
            : `🎯 <strong>请为${teamAwareLabel(chooser)}选择基地</strong>，点击地图上的区域。`;
        endTurnBtn.disabled = true;
    } else if (isAIThinking) {
        turnIndicator.innerHTML = `🤖 <strong>AI ${teamAwareLabel(aiThinkingSide)}</strong> 正在思考…<small class="ai-progress-detail">${formatAIProgress(aiProgress)}</small>`;
        endTurnBtn.textContent = 'AI 思考中';
        endTurnBtn.disabled = true;
    } else if (awaitingNextTurn) {
        const nextLabel = teamAwareLabel(game.currentTurn);
        const nextController = isAISide(game.currentTurn) ? 'AI' : '人工';
        turnIndicator.innerHTML = `⏸ <strong>本回合已结束</strong> · 等待进入：${nextLabel}（${nextController}）`;
        endTurnBtn.textContent = '▶ 下一回合';
        endTurnBtn.disabled = game.isGameOver || (lanMatch && game.currentTurn !== lanSide);
    } else {
        const currentLabel = teamAwareLabel(game.currentTurn);
        const controllerLabel = isAISide(game.currentTurn) ? '🤖 AI' : '👤 人工';
        turnIndicator.innerHTML = lanMatch && game.currentTurn !== lanSide
            ? `当前回合：${currentLabel} · ${players.length === 2 ? '等待对方行动' : '等待其他玩家行动'}`
            : `当前回合：${currentLabel} · ${controllerLabel}`;
        endTurnBtn.textContent = '⏭️ 跳过回合';
        endTurnBtn.disabled = game.isGameOver || (lanMatch && game.currentTurn !== lanSide);
    }

    updateUndoControls();

    if (stageCaption && gameHint) {
        if (isPaused) {
            stageCaption.textContent = '已暂停';
            gameHint.textContent = '对局已暂停。点击“继续”恢复操作。';
        } else if (game.isGameOver) {
            stageCaption.textContent = '对局结束';
            gameHint.textContent = '本局已结束。';
        } else if (lanMatch && !lanPeerPresent) {
            stageCaption.textContent = '等待对手';
            gameHint.textContent = '对方已离开房间，请等待新的对手加入。';
        } else if (gamePhase === 'selectBases') {
            const chooser = currentBaseChooser();
            stageCaption.textContent = '基地部署';
            gameHint.textContent = lanMatch && chooser !== lanSide
                ? `等待${teamAwareLabel(chooser)}选择基地。`
                : `点击地图区域，为${teamAwareLabel(chooser)}选择基地。`;
        } else if (lanMatch && game.currentTurn !== lanSide) {
            stageCaption.textContent = '等待其他玩家';
            gameHint.textContent = `当前由${teamAwareLabel(game.currentTurn)}行动。`;
        } else if (awaitingNextTurn) {
            stageCaption.textContent = '等待下一回合';
            gameHint.textContent = advanceMode === 'manual'
                ? '本回合已结束。点击“下一回合”继续，或把推进方式切换为自动。'
                : '正在进入下一回合…';
        } else {
            stageCaption.textContent = '对局进行中';
            gameHint.textContent = isAIThinking
                ? 'AI 正在思考…'
                : isAISide(game.currentTurn)
                    ? '当前由 AI 行动，可在顶部实时切回人工。'
                    : teamMode === 'teams'
                        ? `当前为 ${game.getTeam(game.currentTurn)} 队行动：可选择己方或队友的可生长节点。`
                        : '选择己方可生长节点，查看合法目标区域。';
        }
    }
}


function generateRootNodesInArea(areaId, owner, count = 3) {
    const area = mapAreas.find(a => a.id === areaId);
    if (!area) return [];
    const center = area.center;
    const nodes = [];
    let attempts = 0;
    while (nodes.length < count && attempts < 1000) {
        attempts++;
        const dx = (Math.random() - 0.5) * 80;
        const dy = (Math.random() - 0.5) * 80;
        const px = center[0] + dx;
        const py = center[1] + dy;
        if (mapManager.getAreaAtPoint(px, py) === areaId) {
            let tooClose = false;
            for (let n of nodes) { const dist = Math.hypot(n.x - px, n.y - py); if (dist < 15) { tooClose = true; break; } }
            if (!tooClose) {
                const node = game.addNode(null, px, py, areaId, owner);
                if (node) nodes.push(node);
            }
        }
    }
    // If random placement failed, scan deterministic offsets but still verify
    // point-location. Never create a node whose coordinates belong to another cell.
    for (let radius = 2; nodes.length < count && radius <= 40; radius += 2) {
        for (let angle = 0; angle < 360 && nodes.length < count; angle += 15) {
            const radians = angle * Math.PI / 180;
            const px = center[0] + Math.cos(radians) * radius;
            const py = center[1] + Math.sin(radians) * radius;
            if (mapManager.getAreaAtPoint(px, py) !== areaId) continue;
            if (nodes.some(n => Math.hypot(n.x - px, n.y - py) < 15)) continue;
            const node = game.addNode(null, px, py, areaId, owner);
            if (node) nodes.push(node);
        }
    }
    console.log(`【开局】在区域 ${areaId} 为 ${owner} 生成了 ${nodes.length} 个根节点`);
    return nodes;
}

drawer.renderMap(mapAreas);
drawer.renderNodes(game.getAliveNodes(), selectedNodeId);
updateUI();
showAppScreen('menu');

// 存读档逻辑
async function getGameBlob() {
    if (isAnimating || isAIThinking) {
        alert('当前战斗动画或 AI 运算尚未结束，请稍后再保存。');
        return null;
    }
    if (gamePhase !== 'playing') {
        alert('请先完成双方基地选择并正式开始游戏，再进行保存。');
        return null;
    }
    const data = {
        schemaVersion: 2,
        gameState: game.toJSON(),
        mapSeeds: mapManager.seeds,
        map: { ...mapSettings },
        redBaseId: redBaseId,
        blueBaseId: blueBaseId,
        baseIds: { ...baseIds },
        gamePhase: gamePhase,
        isAIMode: hasAISide(),
        playerSide: humanSideOf(sideControllers),
        difficulty: primaryDifficulty(),
        difficulties: copyDifficulties(sideDifficulties),
        controllers: copyControllers(sideControllers),
        players: players.map(player => ({ ...player })),
        teamMode,
        teams: { ...game.teams },
        advanceMode,
        allowRejoin,
        awaitingNextTurn,
        matchTracker: matchTracker?.toJSON() || null,
        matchHistory: matchHistory?.toJSON() || null,
        undoManager: undoManager?.toJSON() || null,
        lastMatchResult
    };
    return encodeSaveFile(data);
}

async function saveGame() {
    let blob = null;
    try {
        blob = await getGameBlob();
        if (!blob) return;

        // 方案一：使用现代浏览器 API 弹出系统原生“另存为”对话框
        if ('showSaveFilePicker' in window) {
            const handle = await window.showSaveFilePicker({
                suggestedName: 'growth_tree_save.sav',
                types: [{
                    description: '生长树存档文件',
                    accept: { 'application/octet-stream': ['.sav'] }
                }]
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            alert(`✅ 存档已成功保存到：${handle.name}`);
        } else {
            // 方案二：浏览器不支持系统弹窗时的兜底下载方案
            fallbackDownload(blob);
        }
    } catch (err) {
        if (err.name !== 'AbortError') {
            console.error('保存出错：', err);
            if (blob) fallbackDownload(blob);
            else alert('❌ 存档生成失败，请检查控制台报错。');
        }
    }
}

// 兜底下载方案
function fallbackDownload(blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'growth_tree_save.sav';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    alert('💾 游戏已以 .sav 文件下载，请在浏览器下载文件夹中查找。');
}

async function loadGame() {
    try {
        let file;
        if ('showOpenFilePicker' in window) {
            const [handle] = await window.showOpenFilePicker({
                types: [{ description: '生长树存档文件', accept: { 'application/octet-stream': ['.sav'], 'application/json': ['.json'] } }],
                multiple: false
            });
            file = await handle.getFile();
        } else {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.sav,.json';
            const filePromise = new Promise(resolve => {
                input.addEventListener('change', event => resolve(event.target.files?.[0] ?? null), { once: true });
                input.addEventListener('cancel', () => resolve(null), { once: true });
            });
            input.click();
            file = await filePromise;
            if (!file) return;
        }
        applyLoadedGameData(await decodeSaveFile(file), file.name);
    } catch (err) {
        if (err.name !== 'AbortError') {
            console.error('读档出错：', err);
            alert('❌ 读取存档失败，请检查文件或控制台报错。');
        }
    }
}

function applyLoadedGameData(data, sourceName = '存档') {
        lastMatchResult = null;
        const restoredMapSettings = normalizeMapSettings(data.map || {
            width: DEFAULT_MAP_SETTINGS.width,
            height: DEFAULT_MAP_SETTINGS.height,
            areaCount: Array.isArray(data.mapSeeds) ? data.mapSeeds.length : DEFAULT_MAP_SETTINGS.areaCount
        });
        // 先在临时对象中完整验证存档，失败时不触碰当前游戏。
        if (!Array.isArray(data.mapSeeds) || data.mapSeeds.length !== restoredMapSettings.areaCount ||
            !data.mapSeeds.every(seed => Array.isArray(seed) && seed.length === 2 &&
                Number.isFinite(seed[0]) && Number.isFinite(seed[1]) &&
                seed[0] >= 0 && seed[0] <= restoredMapSettings.width &&
                seed[1] >= 0 && seed[1] <= restoredMapSettings.height) ||
            !['selectBases', 'selectBlue', 'playing'].includes(data.gamePhase)) {
            throw new TypeError('存档地图或阶段字段无效');
        }

        const restoredGame = GameState.fromJSON(data.gameState);
        const restoredIds = [...restoredGame.turnOrder];
        const rawPlayers = Array.isArray(data.players) ? data.players : [];
        const fallbackPlayers = defaultPlayers(restoredIds.length, data.teamMode);
        const restoredPlayers = normalizePlayers(restoredIds.map((id, index) => {
            const raw = rawPlayers.find(player => player?.id === id);
            return raw ? { ...raw } : fallbackPlayers[index];
        }), restoredIds.length, data.teamMode);
        const restoredTeamMode = data.teamMode === 'teams' ? 'teams' : 'ffa';
        const restoredTeams = data.teams && typeof data.teams === 'object'
            ? Object.fromEntries(restoredIds.map(id => [id, data.teams[id] || id]))
            : teamMapForPlayers(restoredPlayers, restoredTeamMode);
        const restoredBases = {};
        for (const id of restoredIds) {
            const candidate = data.baseIds?.[id] ?? (id === 'red' ? data.redBaseId : id === 'blue' ? data.blueBaseId : null);
            if (Number.isInteger(candidate)) restoredBases[id] = candidate;
        }
        const baseValues = Object.values(restoredBases);
        if (new Set(baseValues).size !== baseValues.length ||
            Object.keys(restoredBases).length < 1 ||
            (data.gamePhase === 'playing' && Object.keys(restoredBases).length !== restoredIds.length)) {
            throw new TypeError('存档基地字段无效');
        }

        // Rebuild on a temporary manager so a bad save cannot mutate the active map.
        const restoredMapManager = new MapManager(restoredMapSettings.width, restoredMapSettings.height);
        restoredMapManager.seed = restoredMapSettings.seed;
        const restoredMapAreas = restoredMapManager.loadMapFromSeeds(data.mapSeeds);
        const areaIds = new Set(restoredMapAreas.map(area => area.id));
        if (baseValues.some(baseId => !areaIds.has(baseId)) ||
            restoredGame.nodes.some(node => !areaIds.has(node.areaId))) {
            throw new TypeError('存档节点或基地引用了不存在的区域');
        }

        // Validate all persisted match metadata against the detached game before
        // mutating the currently active match.
        const restoredIsAIMode = typeof data.isAIMode === 'boolean' ? data.isAIMode : restoredPlayers.some(player => player.controller === 'ai');
        const restoredPlayerSideForConfig = restoredIds.includes(data.playerSide) ? data.playerSide : restoredIds[0];
        const restoredControllers = data.controllers && typeof data.controllers === 'object'
            ? copyControllers(data.controllers, restoredIds)
            : controllersFromLegacy(restoredIsAIMode, restoredPlayerSideForConfig);
        const restoredDifficulties = copyDifficulties(data.difficulties, data.difficulty, restoredIds);
        const restoredAdvanceMode = data.advanceMode === 'manual' ? 'manual' : 'auto';
        const restoredAllowRejoin = data.allowRejoin === true;
        const restoredConfig = Object.freeze({
            mode: modeOfControllers(restoredControllers),
            difficulty: primaryDifficulty(restoredControllers, restoredDifficulties),
            difficulties: Object.freeze({ ...restoredDifficulties }),
            playerSide: restoredIds.find(id => restoredControllers[id] !== 'ai') || restoredIds[0],
            controllers: Object.freeze({ ...restoredControllers }),
            players: Object.freeze(restoredPlayers.map(player => Object.freeze({ ...player }))),
            teamMode: restoredTeamMode,
            teams: Object.freeze({ ...restoredTeams }),
            advanceMode: restoredAdvanceMode,
            allowRejoin: restoredAllowRejoin,
            map: Object.freeze({ ...restoredMapSettings })
        });
        const restoredTracker = MatchTracker.fromJSON(data.matchTracker) ||
            MatchTracker.start(restoredGame, restoredConfig, { historyIncomplete: true });
        const restoredResult = data.lastMatchResult || null;
        const restoredSnapshot = {
            gameState: restoredGame.toJSON(),
            matchTracker: restoredTracker?.toJSON() || null,
            lastMatchResult: restoredResult
        };
        const restoredHistory = data.matchHistory
            ? MatchHistory.fromJSON(data.matchHistory)
            : MatchHistory.start(restoredSnapshot, { historyIncomplete: true });
        const historyTip = restoredHistory.actions.length
            ? restoredHistory.actions[restoredHistory.actions.length - 1].after
            : restoredHistory.initialSnapshot;
        if (JSON.stringify(historyTip) !== JSON.stringify(restoredSnapshot)) {
            throw new TypeError('存档棋谱末端与当前对局状态不一致');
        }
        const restoredUndo = data.undoManager
            ? UndoManager.fromJSON(data.undoManager)
            : new UndoManager({ mode: restoredConfig.mode, playerSide: restoredConfig.playerSide, sides: restoredIds });

        invalidateAIRequest();
        presentation.cancel();
        if (combatTimeoutId !== null) {
            clearTimeout(combatTimeoutId);
            combatTimeoutId = null;
        }
        isAnimating = false;
        isPaused = false;
        dyingNodes = [];
        clearCombatExplanation();
        mapManager = restoredMapManager;
        mapSettings = restoredMapSettings;
        drawer.setLogicalSize(mapSettings.width, mapSettings.height);
        syncMapInputs(mapSettings);
        mapAreas = restoredMapAreas;
        game = restoredGame;

        // 恢复实时控制配置；旧存档没有这些字段时按原有人机模式推导。
        players = restoredPlayers;
        teamMode = restoredTeamMode;
        sideControllers = copyControllers(restoredControllers, restoredIds);
        sideDifficulties = copyDifficulties(restoredDifficulties, 'medium', restoredIds);
        advanceMode = restoredAdvanceMode;
        allowRejoin = restoredAllowRejoin;
        awaitingNextTurn = advanceMode === 'manual' && data.awaitingNextTurn === true &&
            !restoredGame.isGameOver && data.gamePhase === 'playing';
        if (setupRedController) setupRedController.value = sideControllers.red;
        if (setupBlueController) setupBlueController.value = sideControllers.blue;
        if (setupPlayerCountSelect) setupPlayerCountSelect.value = String(restoredPlayers.length);
        if (setupTeamModeSelect) setupTeamModeSelect.value = teamMode;
        if (setupAdvanceModeSelect) setupAdvanceModeSelect.value = advanceMode;
        if (setupAllowRejoin) setupAllowRejoin.checked = allowRejoin;
        ensureSetupExtraRows();
        syncExtraPlayerControls();
        if (liveRedController) liveRedController.value = sideControllers.red;
        if (liveBlueController) liveBlueController.value = sideControllers.blue;
        if (liveAdvanceModeSelect) liveAdvanceModeSelect.value = advanceMode;
        applyDifficultyValues();
        syncSetupAvailability();
        syncLiveDifficultyAvailability();

        // 恢复变量
        redBaseId = restoredBases.red ?? null;
        blueBaseId = restoredBases.blue ?? null;
        baseIds = { ...restoredBases };
        baseSelectionOrder = [...restoredIds];
        baseSelectionIndex = Object.keys(restoredBases).length;
        gamePhase = data.gamePhase === 'playing' ? 'playing' : 'selectBases';
        selectedNodeId = null;
        legalAreaIds = new Set();

        // 重建规则引擎
        ruleEngine = new RuleEngine(mapManager);

        activeMatchConfig = restoredConfig;
        matchTracker = restoredTracker;
        lastMatchResult = restoredResult;
        matchHistory = restoredHistory;
        undoManager = restoredUndo;
        appState.startMatch(activeMatchConfig);
        renderGame();
        updateUI();
        if (game.isGameOver && lastMatchResult) {
            renderMatchResult(lastMatchResult);
            showAppScreen('result');
        } else {
            showAppScreen('game');
        }
        if (gamePhase === 'playing' && !game.isGameOver && !awaitingNextTurn && isAISide(game.currentTurn)) {
            triggerAITurn();
        }
        console.log('【读档成功】已恢复之前进度！');
        if (sourceName !== '最近一次对局') alert(`✅ 读档成功！读取到文件：${sourceName}`);
}

saveBtn.addEventListener('click', saveGame);
resultSaveBtn?.addEventListener('click', saveGame);
loadBtn.addEventListener('click', loadGame);

function syncSetupAvailability() {
    const setupPlayers = readSetupPlayers();
    const controllers = Object.fromEntries(setupPlayers.map(player => [player.id, player.controller]));
    if (redDifficultyGroup) redDifficultyGroup.hidden = controllers.red !== 'ai';
    if (blueDifficultyGroup) blueDifficultyGroup.hidden = controllers.blue !== 'ai';
    if (redDifficultySelect) redDifficultySelect.disabled = controllers.red !== 'ai';
    if (blueDifficultySelect) blueDifficultySelect.disabled = controllers.blue !== 'ai';
    for (const player of setupPlayers.slice(2)) {
        const group = document.getElementById(`player-${player.id}-difficulty-group`);
        const select = document.getElementById(`player-${player.id}-difficulty-select`);
        if (group) group.hidden = player.controller !== 'ai';
        if (select) select.disabled = player.controller !== 'ai';
    }
}
setupRedController?.addEventListener('change', syncSetupAvailability);
setupBlueController?.addEventListener('change', syncSetupAvailability);
setupPlayerCountSelect?.addEventListener('change', () => {
    ensureSetupExtraRows();
    syncSetupAvailability();
});
setupTeamModeSelect?.addEventListener('change', syncSetupAvailability);

function handleLiveControllerChange(override = null) {
    const ids = playerIdsForMatch();
    const next = copyControllers(override || {
        ...sideControllers,
        red: liveRedController?.value ?? sideControllers.red,
        blue: liveBlueController?.value ?? sideControllers.blue
    }, ids);
    if (JSON.stringify(next) === JSON.stringify(sideControllers)) return;
    sideControllers = next;
    players = players.map(player => ({ ...player, controller: next[player.id] || 'human' }));
    if (isAIThinking && aiThinkingSide && !isAISide(aiThinkingSide)) invalidateAIRequest();
    if (isAISide(game.currentTurn)) {
        selectedNodeId = null;
        hoverAreaId = null;
        legalAreaIds = new Set();
    }
    if (setupRedController) setupRedController.value = sideControllers.red;
    if (setupBlueController) setupBlueController.value = sideControllers.blue;
    syncExtraPlayerControls();
    syncSetupAvailability();
    updateRuntimeMatchConfig();
    updateUI();
    renderGame();
    if (gamePhase === 'playing' && !game.isGameOver && !isAnimating &&
        !awaitingNextTurn && !isAIThinking && isAISide(game.currentTurn)) {
        triggerAITurn();
    }
    persistLastMatch();
}

function handleLiveDifficultyChange(side, valueOverride = null) {
    const select = side === 'red'
        ? liveRedDifficultySelect
        : side === 'blue'
            ? liveBlueDifficultySelect
            : extraLiveControls?.querySelector(`select[data-kind="difficulty"][data-player-id="${side}"]`);
    const value = normalizeDifficulty(valueOverride ?? select?.value);
    sideDifficulties = { ...sideDifficulties, [side]: value };
    players = players.map(player => player.id === side ? { ...player, difficulty: value } : player);
    applyDifficultyValues();
    syncExtraPlayerControls();
    updateRuntimeMatchConfig();
    updateUI();
    persistLastMatch();
    if (isAIThinking && aiThinkingSide === side && !isAnimating) {
        invalidateAIRequest();
        triggerAITurn();
    }
}

function handleAdvanceModeChange() {
    advanceMode = liveAdvanceModeSelect?.value === 'manual' ? 'manual' : 'auto';
    if (setupAdvanceModeSelect) setupAdvanceModeSelect.value = advanceMode;
    const wasAwaiting = awaitingNextTurn;
    if (advanceMode === 'auto' && awaitingNextTurn) awaitingNextTurn = false;
    updateRuntimeMatchConfig();
    updateUI();
    renderGame();
    persistLastMatch();
    if (wasAwaiting && !awaitingNextTurn && gamePhase === 'playing' &&
        !game.isGameOver && !isAnimating && isAISide(game.currentTurn) && !isAIThinking) {
        triggerAITurn();
    }
}

liveRedController?.addEventListener('change', handleLiveControllerChange);
liveBlueController?.addEventListener('change', handleLiveControllerChange);
liveRedDifficultySelect?.addEventListener('change', () => handleLiveDifficultyChange('red'));
liveBlueDifficultySelect?.addEventListener('change', () => handleLiveDifficultyChange('blue'));
extraLiveControls?.addEventListener('change', event => {
    const select = event.target.closest('select[data-player-id]');
    if (!select) return;
    const { playerId, kind } = select.dataset;
    if (kind === 'controller') {
        handleLiveControllerChange({ ...sideControllers, [playerId]: select.value === 'ai' ? 'ai' : 'human' });
    } else {
        handleLiveDifficultyChange(playerId, select.value);
    }
});
liveAdvanceModeSelect?.addEventListener('change', handleAdvanceModeChange);

setupMapAspectSelect?.addEventListener('change', () => {
    applyPresetMapDimensions(setupMapAspectSelect, setupMapWidthInput, setupMapHeightInput);
});
setupMapWidthInput?.addEventListener('input', () => markMapDimensionsCustom(setupMapAspectSelect));
setupMapHeightInput?.addEventListener('input', () => markMapDimensionsCustom(setupMapAspectSelect));
lanMapAspectSelect?.addEventListener('change', () => {
    applyPresetMapDimensions(lanMapAspectSelect, lanMapWidthInput, lanMapHeightInput);
});
lanMapWidthInput?.addEventListener('input', () => markMapDimensionsCustom(lanMapAspectSelect));
lanMapHeightInput?.addEventListener('input', () => markMapDimensionsCustom(lanMapAspectSelect));
syncMapInputs(mapSettings);
applyPresetMapDimensions(lanMapAspectSelect, lanMapWidthInput, lanMapHeightInput);

function showAppScreen(screen) {
    if (screen !== 'replay') {
        replaySeekToken++;
        replayNavigation.clear();
        if (replayController?.isPlaying) replayController.pause();
        else replayAnimationController?.cancel();
    }
    appState.navigate(screen);
    menuScreen.hidden = screen !== 'menu';
    setupScreen.hidden = screen !== 'setup';
    lanScreen.hidden = screen !== 'lan';
    gameScreen.hidden = screen !== 'game';
    resultScreen.hidden = screen !== 'result';
    replayScreen.hidden = screen !== 'replay';
    document.body.dataset.screen = screen;
    if (screen !== 'game') closeShortcuts();
    if (screen === 'game') requestAnimationFrame(() => fitGameCanvas());
    if (screen === 'replay' && replaySession) requestAnimationFrame(() => fitReplayCanvas());
    if (screen === 'menu') updateMenuUI();
}

function setLanStatus(message, type = 'info') {
    if (!lanStatus) return;
    lanStatus.textContent = message;
    lanStatus.dataset.type = type;
}

function sortedLanSides(values) {
    return [...new Set((Array.isArray(values) ? values : []).filter(id => PLAYER_IDS.includes(id)))]
        .sort((left, right) => PLAYER_IDS.indexOf(left) - PLAYER_IDS.indexOf(right));
}

function lanOccupiedSeatCount() {
    return sortedLanSides([...lanSeats, ...lanAiSides]).length;
}

function projectedLanSeatCount() {
    return lanAiFillToggle?.checked ? lanMaxPlayers : lanOccupiedSeatCount();
}

function renderLanAiSeatList() {
    if (!lanAiSeatList) return;
    lanAiSeatList.replaceChildren();
    for (const side of lanAiSides) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'lan-ai-seat-chip';
        chip.textContent = `${playerLabel(side)} AI ×`;
        chip.disabled = !isLanHost();
        chip.title = isLanHost() ? `移除${playerLabel(side)} AI` : '只有房主可以管理 AI 席位';
        chip.addEventListener('click', () => removeLanAiSide(side));
        lanAiSeatList.append(chip);
    }
    if (lanAiSides.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'lan-room-item-meta';
        empty.textContent = '尚未添加 AI 席位';
        lanAiSeatList.append(empty);
    }
}

function updateLanAiControls() {
    const humans = new Set(lanSeats);
    const ais = new Set(lanAiSides);
    const available = PLAYER_IDS.filter(id => !humans.has(id) && !ais.has(id));
    if (lanAiSideSelect) {
        const previous = lanAiSideSelect.value;
        lanAiSideSelect.replaceChildren(...available.map(side => {
            const option = document.createElement('option');
            option.value = side;
            option.textContent = playerLabel(side);
            return option;
        }));
        if (available.includes(previous)) lanAiSideSelect.value = previous;
        lanAiSideSelect.disabled = !isLanHost() || available.length === 0 || lanOccupiedSeatCount() >= lanMaxPlayers;
    }
    if (lanAddAiBtn) lanAddAiBtn.disabled = !isLanHost() || !lanAiSideSelect?.value ||
        lanOccupiedSeatCount() >= lanMaxPlayers;
    if (lanRemoveAiBtn) lanRemoveAiBtn.disabled = !isLanHost() || lanAiSides.length === 0;
    renderLanAiSeatList();
}

function updateLanSeatUi() {
    lanSeats = sortedLanSides(lanSeats.filter(id => !lanAiSides.includes(id)));
    lanAiSides = sortedLanSides(lanAiSides.filter(id => !lanSeats.includes(id)));
    lanAiPlayerCount = lanAiSides.length;
    const occupied = lanOccupiedSeatCount();
    const projected = projectedLanSeatCount();
    lanPeerPresent = projected > 1;
    if (lanStartBtn) {
        lanStartBtn.hidden = !isLanHost() || gamePhase === 'playing' || game.isGameOver;
        lanStartBtn.disabled = !isLanHost() || projected < 2;
        lanStartBtn.textContent = projected >= lanMaxPlayers
            ? (lanAiFillToggle?.checked && lanAiSides.length < lanMaxPlayers - lanSeats.length
                ? '满员 · 开始对局（AI 补足）'
                : '满员 · 开始对局')
            : `提前开始（${projected}/${lanMaxPlayers}）`;
    }
    if (lanHostState) {
        const humans = lanSeats.map(playerLabel).join('、') || '等待玩家加入';
        const aiSummary = lanAiSides.length
            ? ` · AI：${lanAiSides.map(playerLabel).join('、')}`
            : '';
        lanHostState.textContent = `${humans}${aiSummary} · ${occupied}/${lanMaxPlayers}`;
    }
    updateLanAiControls();
}

function setLanSeats(seats, maxPlayers = lanMaxPlayers, aiSides = lanAiSides) {
    lanMaxPlayers = Math.max(2, Math.min(MAX_PLAYERS, Number(maxPlayers) || 2));
    lanSeats = Array.isArray(seats) ? seats : [];
    lanAiSides = Array.isArray(aiSides) ? aiSides : [];
    updateLanSeatUi();
}

function showLanSection(section = 'chooser') {
    const chooser = section === 'chooser';
    if (lanModeChooser) lanModeChooser.hidden = !chooser;
    if (lanCreatePanel) lanCreatePanel.hidden = section !== 'create';
    if (lanJoinPanel) lanJoinPanel.hidden = section !== 'join';
    if (lanModeBackBtn) lanModeBackBtn.hidden = chooser || isLanMatch();
    if (section === 'join') {
        setLanStatus('正在获取公开房间列表…');
        refreshLanRoomList();
    } else if (section === 'create') {
        updateLanSeatUi();
    }
}

function addLanAiSide(side = lanAiSideSelect?.value) {
    if (!isLanHost() || !side || !PLAYER_IDS.includes(side)) return;
    if (lanOccupiedSeatCount() >= lanMaxPlayers || lanSeats.includes(side) || lanAiSides.includes(side)) return;
    if (!gameScreen.hidden && (isAnimating || isAIThinking)) {
        showFeedback('请等待当前动画或 AI 行动结束后再加入 AI。', 'warning', 2800);
        return;
    }
    lanClient?.addAi(side);
}

function removeLanAiSide(side = lanAiSides[lanAiSides.length - 1]) {
    if (!isLanHost() || !side || !lanAiSides.includes(side)) return;
    if (!gameScreen.hidden && game.turnOrder.length <= 2) {
        showFeedback('至少需要保留两名玩家或 AI 席位。', 'warning', 3000);
        return;
    }
    if (!gameScreen.hidden && (isAnimating || isAIThinking)) {
        showFeedback('请等待当前动画或 AI 行动结束后再剔除 AI。', 'warning', 2800);
        return;
    }
    lanClient?.removeAi(side);
}

function syncLiveAiRoster(previousAiSides) {
    if (!isLanHost() || gameScreen.hidden || game.isGameOver ||
        (gamePhase !== 'playing' && gamePhase !== 'selectBases')) return;
    const previous = new Set(previousAiSides);
    const next = new Set(lanAiSides);
    for (const side of previousAiSides) {
        if (next.has(side) || !game.turnOrder.includes(side) || !isAISide(side)) continue;
        if (!removeAIPlayer(side)) lanClient?.addAi(side);
    }
    for (const side of lanAiSides) {
        if (previous.has(side) || game.turnOrder.includes(side)) continue;
        if (!addAIPlayer(side)) lanClient?.removeAi(side);
    }
}

function syncLanAiFillSeats() {
    if (!isLanHost() || !lanAiFillToggle?.checked) return;
    const occupied = new Set([...lanSeats, ...lanAiSides]);
    let remaining = Math.max(0, lanMaxPlayers - occupied.size);
    for (const side of PLAYER_IDS) {
        if (remaining <= 0) break;
        if (occupied.has(side)) continue;
        lanClient?.addAi(side);
        occupied.add(side);
        remaining--;
    }
}

function resetLanRoomUi() {
    if (lanRoomPanel) lanRoomPanel.hidden = true;
    if (lanRoomCodeEl) lanRoomCodeEl.textContent = '-----';
    if (lanRoomVisibility) lanRoomVisibility.textContent = '私有房间';
    if (lanHostState) lanHostState.textContent = '等待玩家加入…';
    if (lanCreateBtn) lanCreateBtn.disabled = false;
    if (lanJoinBtn) lanJoinBtn.disabled = false;
    if (lanRoomInput) lanRoomInput.disabled = false;
    if (lanStartBtn) lanStartBtn.hidden = true;
    lanSeats = [];
    lanAiSides = [];
    lanMaxPlayers = 2;
    lanAiPlayerCount = 0;
    showLanSection('chooser');
}

function renderLanRoomList(rooms) {
    if (!lanRoomList || !lanRoomListEmpty) return;
    const entries = Array.isArray(rooms) ? rooms : [];
    lanRoomList.replaceChildren();
    lanRoomList.hidden = entries.length === 0;
    lanRoomListEmpty.hidden = entries.length > 0;
    for (const room of entries) {
        const item = document.createElement('div');
        item.className = 'lan-room-item';
        const main = document.createElement('div');
        main.className = 'lan-room-item-main';
        const name = document.createElement('span');
        name.className = 'lan-room-item-name';
        name.textContent = room.name || '未命名房间';
        const meta = document.createElement('span');
        meta.className = 'lan-room-item-meta';
        meta.textContent = `房间 ${room.roomCode} · ${room.playerCount || 1}/${room.maxPlayers || 2} 人`;
        main.append(name, meta);
        const status = document.createElement('span');
        status.className = `lan-room-item-status ${room.status === 'full' ? 'full' : 'waiting'}`;
        status.textContent = room.status === 'full' ? '已满员' : '等待中';
        const joinButton = document.createElement('button');
        joinButton.className = 'button button-secondary';
        joinButton.type = 'button';
        joinButton.textContent = '加入';
        joinButton.disabled = Boolean(isLanMatch()) || room.status === 'full';
        joinButton.addEventListener('click', () => {
            if (isLanMatch()) return;
            const client = ensureLanClient();
            lanJoinBtn.disabled = true;
            lanCreateBtn.disabled = true;
            lanRoomInput.disabled = true;
            setLanStatus(`正在加入公开房间 ${room.roomCode}…`);
            client.joinRoom(room.roomCode);
        });
        item.append(main, status, joinButton);
        lanRoomList.append(item);
    }
}

function refreshLanRoomList() {
    if (!lanRoomList) return;
    ensureLanClient().requestRoomList();
}

function joinLanRoom(code) {
    if (isLanMatch()) return;
    const normalized = String(code || '').trim().toUpperCase();
    if (normalized.length !== 5) {
        setLanStatus('请输入 5 位房间号。', 'error');
        lanRoomInput?.focus();
        return;
    }
    const client = ensureLanClient();
    lanJoinBtn.disabled = true;
    lanCreateBtn.disabled = true;
    lanRoomInput.disabled = true;
    setLanStatus('正在加入房间…');
    client.joinRoom(normalized);
}

function ensureLanClient() {
    if (lanClient) return lanClient;
    lanClient = new LanClient({
        onStatus: (message, type) => setLanStatus(message, type),
        onRoomCreated: (message) => {
            lanRole = 'host';
            lanSide = 'red';
            lanRoomCode = message.roomCode;
            setLanSeats(message.seats || ['red'], message.maxPlayers, message.aiSides || []);
            if (lanCreateBtn) lanCreateBtn.disabled = true;
            if (lanJoinBtn) lanJoinBtn.disabled = true;
            if (lanRoomInput) lanRoomInput.disabled = true;
            if (lanRoomPanel) lanRoomPanel.hidden = false;
            if (lanRoomCodeEl) lanRoomCodeEl.textContent = message.roomCode;
            if (lanRoomVisibility) lanRoomVisibility.textContent = message.visibility === 'public' ? '公开房间' : '私有房间';
            showLanSection('create');
            setLanStatus(`房间 ${message.roomCode} 已创建，等待玩家加入（${lanMaxPlayers} 人房）。`, 'success');
        },
        onRoomJoined: (message) => {
            lanRole = 'guest';
            lanSide = message.side || 'blue';
            lanRoomCode = message.roomCode;
            setLanSeats(message.seats || [lanSide], message.maxPlayers, message.aiSides || []);
            if (lanCreateBtn) lanCreateBtn.disabled = true;
            if (lanJoinBtn) lanJoinBtn.disabled = true;
            if (lanRoomInput) lanRoomInput.disabled = true;
            if (lanRoomVisibility) lanRoomVisibility.textContent = message.visibility === 'public' ? '公开房间' : '私有房间';
            showLanSection('join');
            setLanStatus(`已加入房间 ${message.roomCode}，你被分配到${playerLabel(lanSide)}，等待房主开始对局…`, 'success');
        },
        onRoomState: (message) => {
            const previousAiSides = [...lanAiSides];
            setLanSeats(
                message.seats?.map(seat => seat.side) || lanSeats,
                message.maxPlayers,
                message.aiSides || lanAiSides
            );
            if (isLanHost()) syncLiveAiRoster(previousAiSides);
            if (isLanGuest() && lanRoomCode) {
                const aiSummary = lanAiSides.length ? ` · AI：${lanAiSides.map(playerLabel).join('、')}` : '';
                setLanStatus(`房间 ${lanRoomCode} · ${lanSeats.map(playerLabel).join('、')}${aiSummary} · 等待房主开始…`, 'info');
            }
        },
        onRoomStarted: (message) => {
            setLanSeats(
                message.seats?.map(seat => seat.side) || lanSeats,
                message.maxPlayers,
                message.aiSides || lanAiSides
            );
            if (isLanGuest()) setLanStatus('房主已开始对局，正在同步地图…', 'success');
        },
        onPeerJoined: (message) => {
            if (message?.seats) setLanSeats(message.seats, message.maxPlayers, message.aiSides || lanAiSides);
            else lanPeerPresent = true;
            if (isLanHost()) {
                setLanStatus(`${playerLabel(message?.side)}已加入房间。`, 'success');
                if (lanOccupiedSeatCount() >= lanMaxPlayers) {
                    window.setTimeout(() => {
                        if (isLanHost() && lanOccupiedSeatCount() >= lanMaxPlayers && gamePhase !== 'playing') {
                            lanStartBtn?.click();
                        }
                    }, 80);
                }
            }
        },
        onPeerLeft: (message, side) => {
            if (isLanHost()) {
                if (side) lanSeats = lanSeats.filter(id => id !== side);
                lanPeerPresent = projectedLanSeatCount() > 1;
                updateLanSeatUi();
                setLanStatus(`${playerLabel(side)}已离开房间，可等待新玩家加入。`, 'error');
                if (gamePhase === 'playing' && side && game.currentTurn === side && !isAnimating && !isAIThinking) {
                    performSkipTurn();
                }
                return;
            }
            lanClosing = true;
            lanClient?.close();
            lanClient = null;
            lanClosing = false;
            lanRole = null;
            lanSide = null;
            lanRoomCode = null;
            resetLanRoomUi();
            showAppScreen('lan');
            setLanStatus(message, 'error');
        },
        onRoomList: rooms => renderLanRoomList(rooms),
        onRoomClosed: (message) => {
            lanPeerPresent = false;
            lanRole = null;
            lanSide = null;
            lanRoomCode = null;
            resetLanRoomUi();
            setLanStatus(message.message || '房间已关闭。', 'error');
            showAppScreen('lan');
            refreshLanRoomList();
        },
        onRelay: (from, payload) => handleLanRelay(from, payload),
        onError: (message) => {
            setLanStatus(message, 'error');
            if (isLanMatch() && !gameScreen.hidden) showFeedback(message, 'warning');
            if (lanCreateBtn && !lanRole) lanCreateBtn.disabled = false;
            if (lanJoinBtn && !lanRole) lanJoinBtn.disabled = false;
        },
        onClose: (wasInRoom) => {
            if (lanClosing) return;
            const wasLanMatch = isLanMatch();
            lanPeerPresent = false;
            lanRole = null;
            lanSide = null;
            lanRoomCode = null;
            resetLanRoomUi();
            const message = wasInRoom ? '局域网连接已断开。' : '局域网连接已关闭。';
            setLanStatus(message, 'error');
            if (wasLanMatch && !gameScreen.hidden) showFeedback(message, 'warning');
        }
    });
    return lanClient;
}

function leaveLanRoom(showMenu = false) {
    lanClosing = true;
    try { lanClient?.close(); } catch { /* ignore */ }
    lanClient = null;
    lanClosing = false;
    lanRole = null;
    lanSide = null;
    lanRoomCode = null;
    lanPeerPresent = false;
    resetLanRoomUi();
    if (showMenu) showAppScreen('menu');
}

function lanSnapshot() {
    return {
        mapSeeds: mapManager.seeds.map(seed => [...seed]),
        map: { ...mapSettings },
        gameState: game.toJSON(),
        gamePhase,
        redBaseId,
        blueBaseId,
        baseIds: { ...baseIds },
        players: players.map(player => ({ ...player })),
        teamMode,
        teams: { ...game.teams },
        controllers: copyControllers(sideControllers),
        difficulties: copyDifficulties(sideDifficulties),
        advanceMode,
        allowRejoin,
        awaitingNextTurn,
        matchTracker: matchTracker?.toJSON() || null,
        matchHistory: matchHistory?.toJSON() || null,
        undoManager: undoManager?.toJSON() || null,
        lastMatchResult
    };
}

function broadcastLanState() {
    if (!isLanHost() || !lanClient?.roomCode) return;
    lanClient.relay({ kind: 'state', snapshot: lanSnapshot() });
}

function applyLanSnapshot(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.mapSeeds) || !snapshot.gameState) {
        setLanStatus('收到无效的对局状态。', 'error');
        return;
    }
    try {
        const nextMapSettings = normalizeMapSettings(snapshot.map || mapSettings);
        const mapLayoutChanged = nextMapSettings.width !== mapSettings.width ||
            nextMapSettings.height !== mapSettings.height ||
            nextMapSettings.areaCount !== mapSettings.areaCount;
        const seedsChanged = mapLayoutChanged || JSON.stringify(mapManager.seeds) !== JSON.stringify(snapshot.mapSeeds);
        mapSettings = nextMapSettings;
        syncMapInputs(mapSettings);
        if (seedsChanged) {
            mapManager = new MapManager(mapSettings.width, mapSettings.height);
            mapManager.seed = mapSettings.seed;
            drawer.setLogicalSize(mapSettings.width, mapSettings.height);
            mapAreas = mapManager.loadMapFromSeeds(snapshot.mapSeeds);
            ruleEngine = new RuleEngine(mapManager);
            drawer.resetViewport();
            updateZoomUI();
        } else {
            mapManager.seed = mapSettings.seed;
        }
        game = GameState.fromJSON(snapshot.gameState);
        const ids = [...game.turnOrder];
        players = normalizePlayers(
            Array.isArray(snapshot.players)
                ? ids.map((id, index) => snapshot.players.find(player => player?.id === id) || defaultPlayers(ids.length)[index])
                : defaultPlayers(ids.length),
            ids.length,
            snapshot.teamMode
        );
        teamMode = snapshot.teamMode === 'teams' ? 'teams' : 'ffa';
        gamePhase = snapshot.gamePhase === 'playing' ? 'playing' : 'selectBases';
        baseIds = snapshot.baseIds && typeof snapshot.baseIds === 'object' ? { ...snapshot.baseIds } : {};
        if (Number.isInteger(snapshot.redBaseId)) baseIds.red = snapshot.redBaseId;
        if (Number.isInteger(snapshot.blueBaseId)) baseIds.blue = snapshot.blueBaseId;
        redBaseId = Number.isInteger(baseIds.red) ? baseIds.red : null;
        blueBaseId = Number.isInteger(baseIds.blue) ? baseIds.blue : null;
        baseSelectionOrder = [...ids];
        baseSelectionIndex = Object.keys(baseIds).length;
        sideControllers = copyControllers(snapshot.controllers || Object.fromEntries(ids.map(id => [id, 'human'])), ids);
        sideDifficulties = copyDifficulties(snapshot.difficulties, 'medium', ids);
        advanceMode = snapshot.advanceMode === 'manual' ? 'manual' : 'auto';
        allowRejoin = snapshot.allowRejoin === true;
        awaitingNextTurn = Boolean(snapshot.awaitingNextTurn);
        matchTracker = snapshot.matchTracker ? MatchTracker.fromJSON(snapshot.matchTracker) : null;
        try { matchHistory = snapshot.matchHistory ? MatchHistory.fromJSON(snapshot.matchHistory) : null; } catch { matchHistory = null; }
        try { undoManager = snapshot.undoManager ? UndoManager.fromJSON(snapshot.undoManager) : null; } catch { undoManager = null; }
        lastMatchResult = snapshot.lastMatchResult || null;
        activeMatchConfig = Object.freeze({
            mode: 'pvp',
            difficulty: primaryDifficulty(sideControllers, sideDifficulties),
            difficulties: Object.freeze({ ...sideDifficulties }),
            playerSide: lanSide || 'red',
            controllers: Object.freeze({ ...sideControllers }),
            players: Object.freeze(players.map(player => Object.freeze({ ...player }))),
            teamMode,
            teams: Object.freeze({ ...game.teams }),
            advanceMode,
            allowRejoin,
            map: Object.freeze({ ...mapSettings })
        });
        appState.matchConfig = activeMatchConfig;
        selectedNodeId = null;
        legalAreaIds = new Set();
        hoverAreaId = null;
        aiTargetAreaId = null;
        dyingNodes = [];
        isAnimating = false;
        isAIThinking = false;
        isPaused = false;
        presentation.cancel();
        if (setupPlayerCountSelect) setupPlayerCountSelect.value = String(players.length);
        if (setupTeamModeSelect) setupTeamModeSelect.value = teamMode;
        ensureSetupExtraRows();
        syncExtraPlayerControls();
        if (liveRedController) liveRedController.value = sideControllers.red;
        if (liveBlueController) liveBlueController.value = sideControllers.blue;
        if (liveAdvanceModeSelect) liveAdvanceModeSelect.value = advanceMode;
        applyDifficultyValues();
        syncLiveDifficultyAvailability();
        drawer.renderMap(mapAreas, redBaseId, blueBaseId, [], new Set(), null, null, baseIds);
        drawer.renderNodes(game.getAliveNodes(), selectedNodeId);
        updateUI();
        renderGame();
        if (game.isGameOver && lastMatchResult) {
            renderMatchResult(lastMatchResult);
            showAppScreen('result');
        } else {
            showAppScreen('game');
        }
    } catch (error) {
        console.error('应用局域网状态失败：', error);
        setLanStatus('无法应用局域网对局状态，请重新加入房间。', 'error');
    }
}

function startLanMatchAsHost() {
    if (!isLanHost()) return;
    const humanIds = [...new Set(lanSeats.filter(id => PLAYER_IDS.includes(id)))];
    const explicitAiIds = lanAiSides.filter(id => !humanIds.includes(id));
    const aiFillCount = lanAiFillToggle?.checked
        ? Math.max(0, lanMaxPlayers - humanIds.length - explicitAiIds.length)
        : 0;
    const autoAiIds = PLAYER_IDS.filter(id => !humanIds.includes(id) && !explicitAiIds.includes(id))
        .slice(0, aiFillCount);
    const aiIds = PLAYER_IDS.filter(id => explicitAiIds.includes(id) || autoAiIds.includes(id));
    const ids = PLAYER_IDS.filter(id => humanIds.includes(id) || aiIds.includes(id));
    if (ids.length < 2) return;
    lanAiPlayerCount = aiIds.length;
    lanAiSides = [...aiIds];
    lanPeerPresent = humanIds.length > 1 || lanAiPlayerCount > 0;
    const teamMode = lanTeamModeSelect?.value === 'teams' ? 'teams' : 'ffa';
    const aiDifficulty = normalizeDifficulty(lanAiDifficultySelect?.value);
    const teams = teamMode === 'teams'
        ? Object.fromEntries(ids.map((id, index) => [id, index % 2 === 0 ? 'A' : 'B']))
        : Object.fromEntries(ids.map(id => [id, id]));
    const matchPlayers = ids.map(id => ({
        id,
        team: teams[id],
        controller: humanIds.includes(id) ? 'human' : 'ai',
        difficulty: humanIds.includes(id) ? 'medium' : aiDifficulty
    }));
    if (lanStartBtn) lanStartBtn.hidden = true;
    beginNewMatch({
        mode: matchPlayers.some(player => player.controller === 'ai') ? 'pve' : 'pvp',
        playerSide: 'red',
        difficulty: aiDifficulty,
        controllers: Object.fromEntries(matchPlayers.map(player => [player.id, player.controller])),
        difficulties: Object.fromEntries(matchPlayers.map(player => [player.id, player.difficulty])),
        players: matchPlayers,
        teamMode,
        advanceMode: 'auto',
        allowRejoin: lanAllowRejoin?.checked === true,
        map: lanMapSettingsFromInputs()
    });
    setLanStatus(`对局已开始（${ids.length} 方，${aiIds.length} 个 AI 补位），请为红方选择基地。`, 'success');
    broadcastLanState();
}

function hostExecuteLanGrowth(side, payload) {
    if (gamePhase !== 'playing' || game.isGameOver || isAnimating || isAIThinking || isPaused || awaitingNextTurn) {
        lanClient?.relay({ kind: 'error', message: '当前不能执行生长。' });
        return;
    }
    if (game.currentTurn !== side) {
        lanClient?.relay({ kind: 'error', message: '还没有轮到你行动。' });
        return;
    }
    const parentNodeId = Number.isInteger(payload.parentNodeId) ? payload.parentNodeId : null;
    const targetAreaId = Number.isInteger(payload.targetAreaId) ? payload.targetAreaId : null;
    if (parentNodeId === null || targetAreaId === null) {
        lanClient?.relay({ kind: 'error', message: '生长请求缺少目标。' });
        return;
    }
    const parentNode = game.getNode(parentNodeId);
    if (!parentNode || parentNode.isDestroyed || !game.isFriendly(parentNode.owner, side)) {
        lanClient?.relay({ kind: 'error', message: '父节点无效或不属于你的队伍。' });
        return;
    }
    const beforeActionSnapshot = captureHistorySnapshot();
    const ownBaseId = baseIdFor(side);
    const enemyBaseId = isClassicDuel() ? enemyBaseIdsFor(side)[0] ?? null : null;
    const growthResult = executeGrowthAction({
        gameState: game,
        ruleEngine,
        mapAreas,
        parentNodeId,
        targetAreaId,
        owner: side,
        ownBaseId,
        enemyBaseId
    });
    if (!growthResult.ok) {
        lanClient?.relay({ kind: 'error', message: `无法生长：${growthResult.reason}` });
        return;
    }
    selectedNodeId = null;
    processSuccessfulGrowth(growthResult.node, side, beforeActionSnapshot, growthResult.action);
}

function handleLanRelay(from, payload) {
    if (isLanGuest()) {
        if (from !== 'red' || !payload) return;
        if (payload.kind === 'state') applyLanSnapshot(payload.snapshot);
        else if (payload.kind === 'error') {
            showFeedback(payload.message || '房主无法执行该操作。', 'warning');
            selectedNodeId = null;
            legalAreaIds = new Set();
            renderGame();
        }
        return;
    }
    if (!isLanHost() || !payload || !PLAYER_IDS.includes(from) || from === 'red') return;
    if (!lanSeats.includes(from)) return;
    if (payload.kind === 'base') {
        if (gamePhase !== 'selectBases' || currentBaseChooser() !== from) return;
        if (!chooseBase(from, Number(payload.areaId))) {
            lanClient?.relay({ kind: 'error', message: '该区域不可选：已被占用，或与其它根区域不足 4 步。' });
        }
        return;
    }
    if (payload.kind === 'growth') {
        hostExecuteLanGrowth(from, payload);
        return;
    }
    if (payload.kind === 'skip') {
        if (gamePhase !== 'playing' || awaitingNextTurn || game.currentTurn !== from) return;
        performSkipTurn();
        return;
    }
    if (payload.kind === 'next-turn') {
        if (!awaitingNextTurn || game.currentTurn !== from) return;
        continueToNextTurn();
        return;
    }
    if (payload.kind === 'undo') {
        if (payload.side && payload.side !== from) return;
        if (undoMatchAction()) broadcastLanState();
    }
}

function fitReplayCanvas() {
    if (!replaySession || replayScreen.hidden) return;
    replayDrawer.fitToContainer(document.getElementById('replay-canvas-container'));
    renderReplayPosition(replaySession.getCurrentSnapshot(), replaySession.currentStep);
}

function appendReplayMeta(label, value) {
    const item = document.createElement('div');
    item.className = 'replay-meta-item';
    const caption = document.createElement('small');
    caption.textContent = label;
    const content = document.createElement('strong');
    content.textContent = String(value);
    item.append(caption, content);
    replayMetadataPanel.appendChild(item);
}

function replayPlayerIds() {
    const candidates = Array.isArray(replayMetadata?.playerIds)
        ? replayMetadata.playerIds
        : Array.isArray(replayMetadata?.players)
            ? replayMetadata.players.map(player => player?.id)
            : Object.keys(replayMetadata?.baseIds || {});
    const ids = [...new Set(candidates.filter(id => PLAYER_IDS.includes(id)))];
    return ids.length >= 2 ? ids : ['red', 'blue'];
}

function replayBaseIds() {
    const bases = replayMetadata?.baseIds && typeof replayMetadata.baseIds === 'object'
        ? { ...replayMetadata.baseIds }
        : {};
    if (Number.isInteger(replayMetadata?.redBaseId)) bases.red = replayMetadata.redBaseId;
    if (Number.isInteger(replayMetadata?.blueBaseId)) bases.blue = replayMetadata.blueBaseId;
    return bases;
}

function renderReplayMetadata(fileName, warnings) {
    replayFileName.textContent = fileName || '已导入存档';
    replayMetadataPanel.replaceChildren();
    const ids = replayPlayerIds();
    appendReplayMeta('对战模式', replayMetadata.mode === 'pve'
        ? '人机对战'
        : (ids.length === 2 ? '双人对战' : `${ids.length} 方对战`));
    if (replayMetadata.controllers) {
        const difficulties = replayMetadata.difficulties || {};
        for (const id of ids) {
            appendReplayMeta(`${playerLabel(id)}控制`, replayMetadata.controllers[id] === 'ai' ? 'AI' : '人工');
            if (replayMetadata.controllers[id] === 'ai') {
                appendReplayMeta(`${playerLabel(id)} AI 难度`, getDifficultyLabel(difficulties[id] || replayMetadata.difficulty));
            }
        }
    } else if (replayMetadata.mode === 'pve') {
        appendReplayMeta('玩家阵营', playerLabel(replayMetadata.playerSide));
        appendReplayMeta('AI 难度', getDifficultyLabel(replayMetadata.difficulty));
    }
    const bases = replayBaseIds();
    for (const id of ids) {
        appendReplayMeta(`${playerLabel(id)}基地`, '区域 ' + bases[id]);
    }
    appendReplayMeta('历史记录', replaySession.historyIncomplete ? '不完整' : '完整');
    replayWarning.textContent = warnings.join(' ') || '';
    replayWarning.hidden = warnings.length === 0;
    replayActionCount.textContent = replaySession.totalSteps + ' 步';
}

function summarizeReplayEvents(events) {
    const summaries = [];
    for (const event of events || []) {
        if (event.type === 'COMBAT' && event.destroyedNodes > 0) summaries.push(`摧毁 ${event.destroyedNodes} 个节点`);
        else if (event.type === 'FREEZE') summaries.push(`冻结节点 #${event.nodeId}`);
        else if (event.type === 'ROOT_DESTROYED') summaries.push(`根节点损失 ${event.count} 个`);
        else if (event.type === 'VICTORY') summaries.push(`${playerLabel(event.side)}获胜`);
    }
    return summaries.join(' · ');
}

function renderReplayTimelineWindow() {
    if (!replaySession || replayTimelineEntries.length === 0) return;
    const range = computeTimelineWindow(replayTimelineEntries.length, replayActionList.scrollTop,
        replayActionList.clientHeight || REPLAY_TIMELINE_ROW_HEIGHT * 8, REPLAY_TIMELINE_ROW_HEIGHT, 8);
    replayActionList.replaceChildren();
    const spacer = height => {
        if (height <= 0) return;
        const li = document.createElement('li');
        li.className = 'replay-timeline-spacer';
        li.setAttribute('aria-hidden', 'true');
        li.style.height = height + 'px';
        replayActionList.appendChild(li);
    };
    spacer(range.top);
    for (let index = range.start; index < range.end; index++) {
        const entry = replayTimelineEntries[index];
        const li = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'replay-action-item' + (entry.step === (replayPreviewStep ?? replaySession.currentStep) ? ' active' : '');
        button.dataset.step = String(entry.step);
        const stepLabel = document.createElement('span');
        stepLabel.className = 'replay-action-index';
        stepLabel.textContent = entry.step === 0 ? 'START' : String(entry.step).padStart(3, '0');
        const copy = document.createElement('span');
        copy.className = 'replay-action-copy';
        const heading = document.createElement('strong');
        heading.textContent = entry.title;
        const sub = document.createElement('small');
        sub.textContent = entry.detail;
        copy.append(heading, sub);
        button.append(stepLabel, copy);
        button.addEventListener('click', () => { void commitReplaySeek(entry.step); });
        li.appendChild(button);
        replayActionList.appendChild(li);
    }
    spacer(range.bottom);
}

function ensureReplayTimelineStepVisible(step) {
    const top = step * REPLAY_TIMELINE_ROW_HEIGHT;
    const bottom = top + REPLAY_TIMELINE_ROW_HEIGHT;
    if (top < replayActionList.scrollTop) replayActionList.scrollTop = top;
    else if (bottom > replayActionList.scrollTop + replayActionList.clientHeight)
        replayActionList.scrollTop = Math.max(0, bottom - replayActionList.clientHeight);
    renderReplayTimelineWindow();
}

function renderReplayTimeline() {
    replayTimelineEntries = [{
        step: 0,
        title: replaySession.historyIncomplete ? '可恢复历史起点' : '开局初始局面',
        detail: replaySession.historyIncomplete ? '此存档仅保留该历史段及之后的行动' : '双方基地与根节点部署完成'
    }];
    for (let step = 1; step <= replaySession.totalSteps; step++) {
        const entry = replaySession.getTimelineEntryAt(step);
        const formatted = formatReplayAction({ side: entry.side, action: entry.action }, replayMetadata);
        replayTimelineEntries.push({
            step, title: formatted.title,
            detail: [formatted.detail, summarizeReplayEvents(entry.events)].filter(Boolean).join(' · ')
        });
    }
    replayActionList.scrollTop = 0;
    renderReplayTimelineWindow();
}

function renderReplayStats(gameState, snapshot) {
    const ids = replayPlayerIds();
    const aliveNodes = ids.flatMap(id => gameState.getAliveNodesByOwner(id));
    const occupiedAreas = new Set(aliveNodes.map(node => node.areaId)).size;
    const frozenNodes = aliveNodes.filter(node => node.isFrozen).length;
    const winner = snapshot?.lastMatchResult?.winner;
    const stats = document.createElement('div');
    stats.className = 'replay-stats';
    const values = [
        ...ids.flatMap(id => [
            [`${playerLabel(id)}节点`, gameState.getAliveNodesByOwner(id).length],
            [`${playerLabel(id)}根节点`, gameState.getPlayerRootNodes(id).length]
        ]),
        ['占据区域', occupiedAreas],
        ['冻结节点', frozenNodes],
        ['当前行动方', playerLabel(gameState.currentTurn)],
        ['对局状态', winner ? `${playerLabel(winner)}获胜` : gameState.isGameOver ? '已结束' : '进行中']
    ];
    for (const [label, value] of values) {
        const item = document.createElement('div');
        item.className = 'replay-stat';
        const caption = document.createElement('small');
        caption.textContent = label;
        const content = document.createElement('strong');
        content.textContent = String(value);
        item.append(caption, content);
        stats.appendChild(item);
    }
    return stats;
}

function renderReplayPosition(snapshot, step) {
    if (!replaySession || !replayMapManager || !replayMetadata) return;
    replayPreviewStep = null;
    const replayGame = GameState.fromJSON(snapshot.gameState);
    replayDrawer.renderNodes(replayGame.getAliveNodes(), null, [], replayMapManager.portals);
    const record = step > 0 ? replaySession.getActionViewAt(step) : null;
    const timelineEntry = step > 0 ? replaySession.getTimelineEntryAt(step) : null;
    replayPositionTitle.textContent = record
        ? formatReplayAction(record, replayMetadata).title
        : (replaySession.historyIncomplete ? '历史起点（不完整）' : '开局初始局面');
    replayPositionMeta.textContent = `第 ${step} / ${replaySession.totalSteps} 步 · ${playerLabel(replayGame.currentTurn)}行动`;
    replayDetailStep.textContent = step === 0
        ? (replaySession.historyIncomplete ? '历史起点' : '开局')
        : '第 ' + step + ' 步';
    replayCurrentStep.textContent = String(step);
    replayTotalSteps.textContent = String(replaySession.totalSteps);
    replayProgress.max = String(replaySession.totalSteps);
    replayProgress.value = String(step);
    replayFirstBtn.disabled = step === 0;
    replayPrevBtn.disabled = step === 0;
    replayNextBtn.disabled = step >= replaySession.totalSteps;
    replayLastBtn.disabled = step >= replaySession.totalSteps;
    replayPlayBtn.disabled = step >= replaySession.totalSteps && !replayController?.isPlaying;
    replayPlayBtn.textContent = replayController?.isPlaying ? '暂停' : '播放';

    ensureReplayTimelineStepVisible(step);

    replayActionDetail.replaceChildren();
    const title = document.createElement('p');
    title.className = 'replay-detail-title';
    const subtitle = document.createElement('p');
    subtitle.className = 'replay-detail-subtitle';
    if (record) {
        const formatted = formatReplayAction(record, replayMetadata);
        title.textContent = formatted.title;
        subtitle.textContent = formatted.detail;
    } else {
        title.textContent = replaySession.historyIncomplete ? '可恢复历史起点' : '双方根节点部署完成';
        subtitle.textContent = replaySession.historyIncomplete
            ? '该存档没有完整的开局记录，无法还原此历史段之前的行动。'
            : '这是棋谱记录的第一个可恢复局面。';
    }
    replayActionDetail.append(title, subtitle, renderReplayStats(replayGame, snapshot));

    if (record) {
        const events = timelineEntry?.events || [];
        const eventList = document.createElement('ul');
        eventList.className = 'replay-event-list';
        if (events.length === 0) {
            const item = document.createElement('li');
            const text = document.createElement('small');
            text.textContent = record.action.type === 'skip'
                ? '跳过回合：棋盘没有发生变化。'
                : '本步没有额外记录战斗或特殊事件。';
            item.appendChild(text);
            eventList.appendChild(item);
        } else {
            for (const event of events) {
                const formatted = formatReplayEvent(event, replayMetadata);
                const item = document.createElement('li');
                const heading = document.createElement('strong');
                heading.textContent = formatted.title;
                const detail = document.createElement('small');
                detail.textContent = formatted.detail;
                item.append(heading, detail);
                eventList.appendChild(item);
            }
        }
        replayActionDetail.appendChild(eventList);
    }
}

function renderReplayPreview(step) {
    if (!replaySession || !replayMapManager || !replayMetadata) return;
    const boundedStep = Math.max(0, Math.min(replaySession.totalSteps, Math.trunc(step)));
    const snapshot = replaySession.getSnapshotViewAt(boundedStep);
    const replayGame = GameState.fromJSON(snapshot.gameState);
    replayPreviewStep = boundedStep;
    replayDrawer.renderNodes(replayGame.getAliveNodes(), null, [], replayMapManager.portals);
    replayCurrentStep.textContent = String(boundedStep);
    replayProgress.value = String(boundedStep);
    replayPositionMeta.textContent = `预览第 ${boundedStep} / ${replaySession.totalSteps} 步 · 松开以定位`;
    ensureReplayTimelineStepVisible(boundedStep);
}

async function commitReplaySeek(step, { animateAdjacent = true } = {}) {
    if (!replaySession || !replayController) return false;
    const request = replayNavigation.request(
        Number(step), replaySession.currentStep, replaySession.totalSteps
    );
    const { fromStep, target, changed } = request;
    replayDragActive = false;
    replayPreviewStep = null;
    if (!changed) {
        if (target === replaySession.currentStep) {
            renderReplayPosition(replaySession.getCurrentSnapshotView(), target);
        }
        return false;
    }

    const token = ++replaySeekToken;
    replayController.pause();
    if (animateAdjacent && target === fromStep + 1 && replayAnimationController) {
        try {
            const completed = await replayAnimationController.playStep(target);
            if (token !== replaySeekToken) return false;
            if (completed) {
                replayNavigation.clear();
                replayController.goTo(target);
                return true;
            }
        } catch (error) {
            console.error('回放定位动画失败：', error);
        }
    }
    if (token !== replaySeekToken) return false;
    replayNavigation.clear();
    replayController.goTo(target);
    return true;
}

function renderReplayMap() {
    if (!replayMapAreas || !replayMapManager) return;
    const bases = replayBaseIds();
    replayDrawer.setPortals(replayMapManager.portals);
    replayDrawer.renderMap(replayMapAreas, bases.red ?? null, bases.blue ?? null,
        [], new Set(), null, null, bases);
}

function installValidatedReplay(validated, fileName = '存档') {
    replaySeekToken++;
    replayNavigation.clear();
    replayController?.dispose();
    replayAnimationController?.destroy();
    replayAnimationController = null;
    replaySession = new ReplaySession(validated.data, {
        history: validated.history,
        validatedHistory: validated.validatedHistory === true
    });
    replayMapManager = validated.mapManager;
    replayMapAreas = validated.mapAreas;
    replayMetadata = validated.metadata;
    replayDrawer.setMode('locked');
    replayDrawer.resetViewport();
    renderReplayMap();
    replaySpeedSelect.value = '1';
    replayContent.hidden = false;
    replayEmpty.hidden = true;
    replayError.hidden = true;
    renderReplayMetadata(fileName, validated.warnings);
    renderReplayTimeline();
    replayAnimationController = new ReplayAnimationController({
        session: replaySession,
        renderFrame: frame => replayDrawer.renderNodes(
            frame.nodes, null, [], replayMapManager?.portals || {},
            frame.animationState || null, frame.combatState || null
        ),
        audioScheduler: new ReplayAudioScheduler({ audioController: audio })
    });
    replayController = new ReplayController(replaySession, {
        onChange: event => {
            if (event.type !== 'speed') renderReplayPosition(event.snapshot, event.currentStep);
        },
        animateStep: ({ toStep }) => replayAnimationController.playStep(toStep),
        cancelAnimation: () => replayAnimationController?.cancel(),
        setAnimationSpeed: speed => replayAnimationController?.setSpeed(speed),
        onError: error => {
            console.error('回放动画执行失败：', error);
            showFeedback('回放动画发生错误，已停止播放。', 'warning');
        }
    });
    replayController.goTo(0);
    requestAnimationFrame(() => fitReplayCanvas());
}

function openReplayFromSave(rawData, fileName = '存档') {
    installValidatedReplay(ReplaySaveValidator.validate(rawData), fileName);
}

function setReplayImportProgress(progress, message) {
    if (!replayImportProgress) return;
    replayImportProgress.hidden = false;
    if (replayImportProgressBar) {
        replayImportProgressBar.value = Math.max(0, Math.min(100, progress));
    }
    if (replayImportProgressText) replayImportProgressText.textContent = message;
}

function finishReplayImport() {
    replayImportWorker?.terminate();
    replayImportWorker = null;
    if (replayImportProgress) replayImportProgress.hidden = true;
    if (replayImportCancelBtn) replayImportCancelBtn.disabled = false;
}

function cancelReplayImport() {
    if (!replayImportWorker) return;
    replayImportRequestId++;
    finishReplayImport();
    if (replayImportProgressText) replayImportProgressText.textContent = '已取消导入';
}

function installWorkerValidatedReplay(result, fileName) {
    const history = result.data.matchHistory;
    const width = result.data.map?.width ?? 1800;
    const height = result.data.map?.height ?? 1200;
    const mapManager = new MapManager(width, height);
    const mapAreas = mapManager.loadMapFromSeeds(result.data.mapSeeds);
    installValidatedReplay({
        data: result.data, history, validatedHistory: true, mapManager, mapAreas,
        warnings: result.warnings || [], metadata: result.metadata
    }, fileName);
}

async function importReplayFile(file) {
    if (!file) return;
    replaySeekToken++;
    replayNavigation.clear();
    replayController?.pause();
    cancelReplayImport();
    const requestId = ++replayImportRequestId;
    replayError.hidden = true;
    if (replayImportCancelBtn) replayImportCancelBtn.disabled = typeof Worker !== 'function';
    setReplayImportProgress(3, '正在启动后台导入…');
    try {
        if (typeof Worker === 'function') {
            const worker = new Worker(new URL('./replay/ReplayImportWorker.js', import.meta.url), { type: 'module' });
            replayImportWorker = worker;
            worker.onmessage = event => {
                if (requestId !== replayImportRequestId || replayImportWorker !== worker) return;
                const message = event.data || {};
                if (message.type === 'progress') {
                    setReplayImportProgress(message.progress, message.message);
                    return;
                }
                finishReplayImport();
                if (message.type === 'complete') {
                    try {
                        installWorkerValidatedReplay(message.result, file.name);
                        if (replayImportProgressText) replayImportProgressText.textContent = '导入完成';
                    } catch (error) {
                        replayError.textContent = '导入失败：' + (error?.message || '无法创建回放会话');
                        replayError.hidden = false;
                    }
                } else {
                    replayError.textContent = '导入失败：' + (message.error || '存档格式无效');
                    replayError.hidden = false;
                }
            };
            worker.onerror = event => {
                if (requestId !== replayImportRequestId) return;
                finishReplayImport();
                replayError.textContent = '后台导入失败：' + (event.message || 'Worker 执行异常');
                replayError.hidden = false;
            };
            worker.postMessage({ type: 'import', file });
            return;
        }
        setReplayImportProgress(15, '当前环境不支持后台线程，正在主线程解析存档…');
        const data = await decodeSaveFile(file);
        setReplayImportProgress(35, '正在验证棋谱…');
        openReplayFromSave(data, file.name);
        if (replayImportProgressText) replayImportProgressText.textContent = '导入完成';
    } catch (error) {
        finishReplayImport();
        console.error('导入回放存档失败：', error);
        replayError.textContent = '导入失败：' + (error?.message || '存档格式无效');
        replayError.hidden = false;
    }
}

replayMenuBtn?.addEventListener('click', () => showAppScreen('replay'));
replayMenuBtnTop?.addEventListener('click', () => showAppScreen('menu'));
replayImportBtn?.addEventListener('click', () => replayFileInput?.click());
replayEmptyImportBtn?.addEventListener('click', () => replayFileInput?.click());
replayImportCancelBtn?.addEventListener('click', cancelReplayImport);
replayActionList?.addEventListener('scroll', renderReplayTimelineWindow, { passive: true });
replayFileInput?.addEventListener('change', event => {
    const file = event.target.files?.[0] || null;
    event.target.value = '';
    importReplayFile(file);
});
replayFirstBtn?.addEventListener('click', () => { replaySeekToken++; replayNavigation.clear(); replayController?.first(); });
replayPrevBtn?.addEventListener('click', () => {
    if (!replaySession) return;
    const base = replayNavigation.getBaseStep(replaySession.currentStep);
    void commitReplaySeek(base - 1, { animateAdjacent: false });
});
replayNextBtn?.addEventListener('click', () => {
    if (!replaySession) return;
    const base = replayNavigation.getBaseStep(replaySession.currentStep);
    void commitReplaySeek(base + 1);
});
replayLastBtn?.addEventListener('click', () => { replaySeekToken++; replayNavigation.clear(); replayController?.last(); });
replayPlayBtn?.addEventListener('click', () => {
    if (!replayController) return;
    replaySeekToken++;
    replayNavigation.clear();
    if (replayController.isPlaying) replayController.pause();
    else replayController.play();
    renderReplayPosition(replaySession.getCurrentSnapshot(), replaySession.currentStep);
});
replayProgress?.addEventListener('pointerdown', () => {
    if (!replaySession) return;
    replayNavigation.clear();
    replaySeekToken++;
    replayController?.pause();
    replayDragStartStep = replaySession.currentStep;
    replayDragActive = true;
});
replayProgress?.addEventListener('input', event => {
    if (!replaySession) return;
    if (!replayDragActive) {
        replayNavigation.clear();
        replaySeekToken++;
        replayController?.pause();
        replayDragStartStep = replaySession.currentStep;
        replayDragActive = true;
    }
    renderReplayPreview(Number(event.target.value));
});
function finishReplayTimelineDrag() {
    if (!replayDragActive || replayDragStartStep === null) return;
    const target = Number(replayProgress.value);
    replayDragActive = false;
    replayDragStartStep = null;
    void commitReplaySeek(target, { animateAdjacent: true });
}
replayProgress?.addEventListener('pointerup', finishReplayTimelineDrag);
replayProgress?.addEventListener('pointercancel', finishReplayTimelineDrag);
replayProgress?.addEventListener('change', finishReplayTimelineDrag);
replayProgress?.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) return;
    if (!replayDragActive && replaySession) {
        replayNavigation.clear();
        replayController?.pause();
        replayDragStartStep = replaySession.currentStep;
        replayDragActive = true;
    }
});
replayProgress?.addEventListener('keyup', finishReplayTimelineDrag);
window.addEventListener('pointerup', finishReplayTimelineDrag, { passive: true });
window.addEventListener('pointercancel', finishReplayTimelineDrag, { passive: true });
replaySpeedSelect?.addEventListener('change', event => {
    replayController?.setSpeed(Number(event.target.value));
});
window.addEventListener('resize', () => {
    if (appState.screen === 'replay') fitReplayCanvas();
}, { passive: true });

function hasRecoverableMatch() {
    try {
        const data = JSON.parse(localStorage.getItem(LAST_MATCH_KEY) || 'null');
        const hasBase = Number.isInteger(data?.redBaseId) ||
            (data?.baseIds && typeof data.baseIds === 'object' && Object.values(data.baseIds).some(Number.isInteger));
        return !!data && Array.isArray(data.mapSeeds) &&
            ['selectBases', 'selectBlue', 'playing'].includes(data.gamePhase) && hasBase;
    } catch { return false; }
}

function updateMenuUI() {
    continueGameBtn.disabled = !hasRecoverableMatch();
}

function persistLastMatch() {
    if (isLanMatch()) return;
    if (game.isGameOver || !['selectBases', 'selectBlue', 'playing'].includes(gamePhase) || baseSelectionIndex === 0) return;
    if (isAnimating || isAIThinking) return;
    try {
        localStorage.setItem(LAST_MATCH_KEY, JSON.stringify({
            schemaVersion: 2, gameState: game.toJSON(), mapSeeds: mapManager.seeds,
            map: { ...mapSettings },
            redBaseId, blueBaseId, baseIds: { ...baseIds }, gamePhase, isAIMode: hasAISide(),
            playerSide: humanSideOf(sideControllers),
            difficulty: primaryDifficulty(),
            difficulties: copyDifficulties(sideDifficulties),
            controllers: copyControllers(sideControllers),
            players: players.map(player => ({ ...player })),
            teamMode,
            teams: { ...game.teams },
            advanceMode,
            allowRejoin,
            awaitingNextTurn,
            matchTracker: matchTracker?.toJSON() || null,
            matchHistory: matchHistory?.toJSON() || null,
            undoManager: undoManager?.toJSON() || null,
            lastMatchResult
        }));
    } catch (error) { console.warn('最近对局自动保存失败：', error); }
}

function beginNewMatch(configOverride = null) {
    lastMatchResult = null;
    const config = createRematchConfig(configOverride || setupConfigFromInputs());
    const nextPlayerCount = Array.isArray(config.players) ? config.players.length : 2;
    players = normalizePlayers(
        config.players || defaultPlayers(2, config.teamMode || 'ffa'),
        nextPlayerCount,
        config.teamMode || 'ffa'
    );
    teamMode = config.teamMode === 'teams' ? 'teams' : 'ffa';
    const ids = playerIds(players);
    const teams = teamMapForPlayers(players, teamMode);
    const controllers = config.controllers
        ? copyControllers(config.controllers, ids)
        : controllersFromLegacy(config.mode === 'pve', config.playerSide);
    const difficulties = copyDifficulties(config.difficulties, config.difficulty, ids);
    const nextMapSettings = normalizeMapSettings(config.map || mapSettings);
    if (nextMapSettings.seed == null) nextMapSettings.seed = randomMapSeed();
    const normalizedConfig = Object.freeze({
        mode: modeOfControllers(controllers),
        difficulty: primaryDifficulty(controllers, difficulties),
        difficulties: Object.freeze({ ...difficulties }),
        playerSide: humanSideOf(controllers),
        controllers: Object.freeze({ ...controllers }),
        players: Object.freeze(players.map(player => Object.freeze({ ...player }))),
        teamMode,
        teams: Object.freeze({ ...teams }),
        advanceMode: config.advanceMode === 'manual' ? 'manual' : 'auto',
        allowRejoin: config.allowRejoin === true,
        map: Object.freeze({ ...nextMapSettings })
    });
    sideControllers = copyControllers(controllers, ids);
    sideDifficulties = copyDifficulties(difficulties, 'medium', ids);
    advanceMode = normalizedConfig.advanceMode;
    allowRejoin = normalizedConfig.allowRejoin;
    mapSettings = nextMapSettings;
    awaitingNextTurn = false;
    if (setupRedController) setupRedController.value = sideControllers.red;
    if (setupBlueController) setupBlueController.value = sideControllers.blue;
    if (setupPlayerCountSelect) setupPlayerCountSelect.value = String(players.length);
    if (setupTeamModeSelect) setupTeamModeSelect.value = teamMode;
    if (setupAdvanceModeSelect) setupAdvanceModeSelect.value = advanceMode;
    if (setupAllowRejoin) setupAllowRejoin.checked = allowRejoin;
    syncMapInputs(mapSettings);
    ensureSetupExtraRows();
    syncExtraPlayerControls();
    if (liveRedController) liveRedController.value = sideControllers.red;
    if (liveBlueController) liveBlueController.value = sideControllers.blue;
    if (liveAdvanceModeSelect) liveAdvanceModeSelect.value = advanceMode;
    applyDifficultyValues();
    syncSetupAvailability();
    syncLiveDifficultyAvailability();
    try { localStorage.removeItem(LAST_MATCH_KEY); } catch (error) { console.warn('清理上一局自动恢复记录失败：', error); }
    if (feedbackTimeoutId !== null) { clearTimeout(feedbackTimeoutId); feedbackTimeoutId = null; }
    if (actionFeedback) actionFeedback.hidden = true;
    audio.stopAll();
    activeMatchConfig = normalizedConfig;
    appState.startMatch(normalizedConfig);
    invalidateAIRequest();
    presentation.cancel();
    clearCombatExplanation();
    if (combatTimeoutId !== null) {
        clearTimeout(combatTimeoutId);
        combatTimeoutId = null;
    }

    // 重置整个游戏到开局状态
    game = new GameState({ turnOrder: ids, teams });
    matchTracker = null;
    matchHistory = null;
    undoManager = null;
    mapManager = new MapManager(mapSettings.width, mapSettings.height);
    mapAreas = mapManager.generateMap(mapSettings.areaCount, 6, mapSettings.seed);
    ruleEngine = new RuleEngine(mapManager);
    drawer.setLogicalSize(mapSettings.width, mapSettings.height);
    
    gamePhase = 'selectBases';
    redBaseId = null;
    blueBaseId = null;
    baseIds = {};
    baseSelectionOrder = [...ids];
    baseSelectionIndex = 0;
    selectedNodeId = null;
    legalAreaIds = new Set();
    hoverAreaId = null;
    presentation.cancel();
    audio.stopAll();
    dyingNodes = [];
    isAnimating = false;
    isAIThinking = false;
    aiThinkingSide = null;
    awaitingNextTurn = false;
    isPaused = false;
    
    // 重置地图视口与交互模式，避免上一局的缩放/拖动状态泄漏。
    drawer.setMode('locked');
    drawer.resetViewport();
    updateViewportModeUI();
    updateZoomUI();

    // 重新渲染地图
    drawer.renderMap(mapAreas);
    drawer.renderNodes(game.getAliveNodes(), selectedNodeId);
    updateUI();
    showAppScreen('game');
    console.log(`【新游戏】已重置，等待${playerLabel(currentBaseChooser())}选择基地。`);
    maybeAutoChooseBase();
}

newGameBtn.addEventListener('click', () => {
    rulesPanel.hidden = true;
    if (settingsPanel) settingsPanel.hidden = true;
    players = defaultPlayers(2);
    teamMode = 'ffa';
    sideControllers = { red: 'human', blue: 'human' };
    sideDifficulties = { red: 'medium', blue: 'medium' };
    advanceMode = 'auto';
    allowRejoin = false;
    if (setupAllowRejoin) setupAllowRejoin.checked = false;
    if (setupRedController) setupRedController.value = 'human';
    if (setupBlueController) setupBlueController.value = 'human';
    if (setupPlayerCountSelect) setupPlayerCountSelect.value = '2';
    if (setupTeamModeSelect) setupTeamModeSelect.value = 'ffa';
    ensureSetupExtraRows();
    syncExtraPlayerControls();
    if (liveRedController) liveRedController.value = 'human';
    if (liveBlueController) liveBlueController.value = 'human';
    applyDifficultyValues();
    if (setupAdvanceModeSelect) setupAdvanceModeSelect.value = 'auto';
    if (liveAdvanceModeSelect) liveAdvanceModeSelect.value = 'auto';
    syncSetupAvailability();
    syncLiveDifficultyAvailability();
    appState.openSetup();
    showAppScreen('setup');
});
backToMenuBtn.addEventListener('click', () => showAppScreen('menu'));
rulesMenuBtn.addEventListener('click', () => {
    const willOpen = rulesPanel.hidden;
    rulesPanel.hidden = !willOpen;
    if (willOpen && settingsPanel) settingsPanel.hidden = true;
});
closeRulesBtn.addEventListener('click', () => { rulesPanel.hidden = true; });
function syncSettingsControls() {
    if (showConnectionsToggle) showConnectionsToggle.checked = showConnections;
    if (enableShortcutsToggle) enableShortcutsToggle.checked = shortcutsEnabled;
    if (connectionToggleBtn) {
        connectionToggleBtn.setAttribute('aria-pressed', String(showConnections));
        connectionToggleBtn.textContent = showConnections ? '隐藏连接' : '显示连接';
    }
}
function applyShowConnections(value, { persist = true, rerender = true } = {}) {
    showConnections = Boolean(value);
    if (persist) writeBooleanSetting(CONNECTIONS_KEY, showConnections);
    drawer.setShowConnections(showConnections);
    replayDrawer.setShowConnections(showConnections);
    tutorialController?.setShowConnections(showConnections);
    syncSettingsControls();
    if (!rerender) return;
    if (!gameScreen.hidden && mapAreas.length) renderGame();
    if (!replayScreen.hidden && replaySession) {
        renderReplayMap();
        renderReplayPosition(replaySession.getCurrentSnapshotView(), replaySession.currentStep);
    }
}
settingsMenuBtn?.addEventListener('click', () => {
    const willOpen = settingsPanel?.hidden;
    if (settingsPanel) settingsPanel.hidden = !willOpen;
    if (willOpen) {
        rulesPanel.hidden = true;
        settingsPanel?.scrollIntoView?.({ block: 'nearest' });
    }
});
closeSettingsBtn?.addEventListener('click', () => { if (settingsPanel) settingsPanel.hidden = true; });
showConnectionsToggle?.addEventListener('change', event => {
    applyShowConnections(event.target.checked);
});
enableShortcutsToggle?.addEventListener('change', event => {
    shortcutsEnabled = Boolean(event.target.checked);
    writeBooleanSetting(SHORTCUTS_ENABLED_KEY, shortcutsEnabled);
    syncSettingsControls();
});
settingsShortcutsBtn?.addEventListener('click', openShortcuts);
connectionToggleBtn?.addEventListener('click', () => {
    applyShowConnections(!showConnections);
});
renderShortcutList();
continueGameBtn.addEventListener('click', () => {
    try {
        const data = JSON.parse(localStorage.getItem(LAST_MATCH_KEY) || 'null');
        if (!data) throw new Error('没有可继续的对局');
        applyLoadedGameData(data, '最近一次对局');
    } catch (error) {
        console.error('恢复最近对局失败：', error);
        alert('无法恢复最近一次对局，请重新开始或读取存档。');
        updateMenuUI();
    }
});
loadMenuBtn.addEventListener('click', loadGame);
startGameBtn.addEventListener('click', () => beginNewMatch());

lanMenuBtn?.addEventListener('click', () => {
    rulesPanel.hidden = true;
    if (!isLanMatch()) leaveLanRoom(false);
    resetLanRoomUi();
    setLanStatus('请创建房间、加入公开房间，或输入房间号加入。');
    showAppScreen('lan');
    refreshLanRoomList();
});
lanBackBtn?.addEventListener('click', () => leaveLanRoom(true));
lanChooseCreate?.addEventListener('click', () => showLanSection('create'));
lanChooseJoin?.addEventListener('click', () => showLanSection('join'));
lanModeBackBtn?.addEventListener('click', () => {
    if (isLanMatch()) return;
    setLanStatus('请选择创建房间或加入房间。');
    showLanSection('chooser');
});
lanCreateBtn?.addEventListener('click', () => {
    if (isLanMatch()) return;
    const client = ensureLanClient();
    lanCreateBtn.disabled = true;
    lanJoinBtn.disabled = true;
    lanRoomInput.disabled = true;
    setLanStatus('正在创建房间…');
    client.createRoom({
        visibility: lanVisibilitySelect?.value === 'public' ? 'public' : 'private',
        name: lanRoomNameInput?.value || '',
        maxPlayers: Number(lanMaxPlayersSelect?.value) || 2
    });
});
lanStartBtn?.addEventListener('click', () => {
    if (!isLanHost() || projectedLanSeatCount() < 2) return;
    lanStartBtn.disabled = true;
    syncLanAiFillSeats();
    lanClient?.startRoom();
    startLanMatchAsHost();
});
lanAddAiBtn?.addEventListener('click', () => addLanAiSide());
lanRemoveAiBtn?.addEventListener('click', () => removeLanAiSide());
gameAddAiBtn?.addEventListener('click', () => addLiveSide(undefined, 'ai'));
gameAddHumanBtn?.addEventListener('click', () => addLiveSide(undefined, 'human'));
gameRemoveAiBtn?.addEventListener('click', () => removeLiveSide());
gameAiSideSelect?.addEventListener('change', updateLiveAIControls);
lanAiFillToggle?.addEventListener('change', updateLanSeatUi);
lanMaxPlayersSelect?.addEventListener('change', () => {
    const next = Math.max(2, Math.min(MAX_PLAYERS, Number(lanMaxPlayersSelect.value) || 2));
    if (lanAiSides.length > next - 1) {
        for (const side of [...lanAiSides].slice(next - 1)) removeLanAiSide(side);
    }
    updateLanSeatUi();
});
lanJoinBtn?.addEventListener('click', () => {
    joinLanRoom(lanRoomInput?.value);
});
lanRefreshBtn?.addEventListener('click', () => {
    setLanStatus('正在刷新公开房间列表…');
    refreshLanRoomList();
});
lanRoomInput?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') lanJoinBtn?.click();
});
lanRoomInput?.addEventListener('input', () => {
    lanRoomInput.value = lanRoomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
});

const tutorialController = new TutorialController({
    onExit: () => showAppScreen('menu')
});
document.getElementById('tutorial-menu-btn').addEventListener('click', () => {
    rulesPanel.hidden = true;
    if (settingsPanel) settingsPanel.hidden = true;
    showAppScreen('menu');
    menuScreen.hidden = true;
    tutorialController.setShowConnections(showConnections);
    tutorialController.open();
});

resultMenuBtn.addEventListener('click', () => {
    isPaused = false;
    if (isLanMatch()) {
        leaveLanRoom(true);
        return;
    }
    showAppScreen('menu');
});
resultRematchBtn.addEventListener('click', () => {
    if (isLanMatch()) {
        if (!isLanHost() || !lanPeerPresent) return;
        startLanMatchAsHost();
        return;
    }
    if (!activeMatchConfig) return;
    beginNewMatch(activeMatchConfig);
});

// ==========================================
// 画布点击事件
// ==========================================
function startBattleAfterBases() {
    gamePhase = 'playing';
    for (const owner of baseSelectionOrder) {
        generateRootNodesInArea(baseIdFor(owner), owner, 3);
    }
    matchTracker = MatchTracker.start(game, activeMatchConfig || {
        mode: modeOfControllers(sideControllers),
        difficulty: primaryDifficulty()
    });
    matchHistory = MatchHistory.start(captureHistorySnapshot());
    undoManager = new UndoManager({
        mode: activeMatchConfig?.mode || 'pvp',
        playerSide: activeMatchConfig?.playerSide || 'red',
        sides: game.turnOrder
    });
    awaitingNextTurn = false;
    selectedNodeId = null;
    drawer.renderMap(mapAreas, redBaseId, blueBaseId, [], new Set(), null, null, baseIds);
    drawer.renderNodes(game.getAliveNodes(), selectedNodeId);
    updateUI();
    persistLastMatch();
    if (isLanHost()) broadcastLanState();
    if (isAISide(game.currentTurn)) triggerAITurn();
}

function baseAreaDistance(startAreaId, endAreaId) {
    if (startAreaId === endAreaId) return 0;
    const queue = [[startAreaId, 0]];
    const visited = new Set([startAreaId]);
    for (let head = 0; head < queue.length; head++) {
        const [areaId, distance] = queue[head];
        for (const next of ruleEngine.adjacency[areaId] || []) {
            if (visited.has(next)) continue;
            if (next === endAreaId) return distance + 1;
            visited.add(next);
            queue.push([next, distance + 1]);
        }
    }
    return Infinity;
}

function baseAreaSpacingConflict(areaId, owner = null) {
    return Object.entries(baseIds).some(([existingOwner, existingAreaId]) =>
        existingOwner !== owner &&
        Number.isInteger(existingAreaId) &&
        baseAreaDistance(areaId, existingAreaId) < BASE_AREA_MIN_DISTANCE
    );
}

function chooseBase(owner, areaId, { allowSpacingFallback = false } = {}) {
    if (owner !== currentBaseChooser()) return false;
    if (!Number.isInteger(areaId) || Object.values(baseIds).includes(areaId)) {
        showFeedback('该区域已经被其他玩家占领，请选择其他区域。', 'warning');
        return false;
    }
    if (!allowSpacingFallback && baseAreaSpacingConflict(areaId, owner)) {
        const hasAlternative = mapAreas.some(candidate =>
            !Object.values(baseIds).includes(candidate.id) &&
            !baseAreaSpacingConflict(candidate.id, owner)
        );
        if (hasAlternative) {
            showFeedback(`根区域附近 ${BASE_AREA_MIN_DISTANCE - 1} 步内不能有其它根区域，请选择更远的区域。`, 'warning', 2600);
            return false;
        }
        showFeedback('当前区域不足，已放宽根区域间距，请增加区域数量或地图尺寸以获得更远间距。', 'warning', 3600);
    }
    baseIds = { ...baseIds, [owner]: areaId };
    if (owner === 'red') redBaseId = areaId;
    if (owner === 'blue') blueBaseId = areaId;
    baseSelectionIndex++;
    if (baseSelectionIndex >= baseSelectionOrder.length) {
        startBattleAfterBases();
        return true;
    }
    drawer.renderMap(mapAreas, redBaseId, blueBaseId, [], new Set(), null, null, baseIds);
    drawer.renderNodes(game.getAliveNodes(), selectedNodeId);
    updateUI();
    persistLastMatch();
    if (isLanHost()) broadcastLanState();
    maybeAutoChooseBase();
    return true;
}

function maybeAutoChooseBase() {
    const chooser = currentBaseChooser();
    if (gamePhase !== 'selectBases' || !chooser || !isAISide(chooser)) return;
    if (isLanMatch() && !isLanHost()) return;
    const used = new Set(Object.values(baseIds));
    const candidates = mapAreas.filter(candidate => !used.has(candidate.id));
    const valid = candidates.filter(candidate => !baseAreaSpacingConflict(candidate.id, chooser));
    const existing = Object.values(baseIds).filter(Number.isInteger);
    const area = valid[0] || candidates.sort((left, right) =>
        existing.reduce((sum, id) => sum + baseAreaDistance(right.id, id), 0) -
        existing.reduce((sum, id) => sum + baseAreaDistance(left.id, id), 0)
    )[0];
    if (!area) return;
    setTimeout(() => {
        if (gamePhase === 'selectBases' && currentBaseChooser() === chooser) {
            chooseBase(chooser, area.id, { allowSpacingFallback: valid.length === 0 });
        }
    }, 220);
}

function chooseRedBase(areaId) { return chooseBase('red', areaId); }
function chooseBlueBase(areaId) { return chooseBase('blue', areaId); }

document.getElementById('gameCanvas').addEventListener('click', (e) => {
    if (!drawer.isLocked) return;
    if (isPaused || isAnimating || isAIThinking) return; 
    if (isLanMatch() && !lanPeerPresent) {
        showFeedback('对方已离开房间，请等待新的对手加入。', 'warning');
        return;
    }
    if (gamePhase === 'playing' && awaitingNextTurn) {
        showFeedback('本回合已结束，请点击“下一回合”继续。', 'info');
        return;
    }
    if (gamePhase === 'playing' && isAISide(game.currentTurn)) {
        showFeedback('当前由 AI 行动，可在顶部把该方切换为人工。', 'info');
        return;
    }
    if (isLanMatch() && gamePhase === 'playing' && game.currentTurn !== lanSide) {
        showFeedback('等待对方完成行动。', 'info');
        return;
    }
    const point = drawer.getLogicalPoint(e.clientX, e.clientY);
    if (!point) return;
    const { x, y } = point;

    const clickedAreaId = mapManager.getAreaAtPoint(x, y);
    if (clickedAreaId === null) return;

    if (gamePhase === 'selectBases') {
        const chooser = currentBaseChooser();
        if (Object.values(baseIds).includes(clickedAreaId)) {
            showFeedback('该区域已经被其他玩家占领，请选择其他区域。', 'warning');
            return;
        }
        if (isLanMatch()) {
            if (chooser !== lanSide) {
                showFeedback(`等待${playerLabel(chooser)}选择基地。`, 'info');
                return;
            }
            if (isLanGuest()) {
                lanClient?.relay({ kind: 'base', areaId: clickedAreaId });
                showFeedback('已发送基地选择，等待房主同步…', 'info');
            } else {
                chooseBase(chooser, clickedAreaId);
            }
            return;
        }
        chooseBase(chooser, clickedAreaId);
        return;
    }

    if (game.isGameOver) return;
    const aliveNodes = game.getAliveNodes();
    let clickedNode = null;
    const nodeHitRadius = 16 / (drawer.renderScale || 1);
    for (let i = aliveNodes.length - 1; i >= 0; i--) {
        const node = aliveNodes[i];
        const dx = node.x - x;
        const dy = node.y - y;
        if ((dx * dx + dy * dy) <= nodeHitRadius * nodeHitRadius) { clickedNode = node; break; }
    }

    // A highlighted enemy-occupied area is a valid attack destination.
    // Clicking the enemy node itself must therefore fall through to target-area handling.
    if (clickedNode && clickedNode.owner !== game.currentTurn &&
        selectedNodeId !== null && legalAreaIds.has(clickedNode.areaId)) {
        clickedNode = null;
    }

    if (clickedNode) {
        // 1. 所有拦截判断：利用卫语句提前阻断非法操作

        // 1.1 敌方节点不能操作；组队模式下队友节点可以作为生长起点。
        if (!game.isFriendly(clickedNode.owner, game.currentTurn)) {
            showFeedback('这是敌方节点，不能作为生长起点。', 'warning');
            selectedNodeId = null;
            renderGame();
            return;
        }

        // 1.2 如果是处于冻结状态的节点，直接拦截
        if (clickedNode.isFrozen) {
            showFeedback('该节点本回合处于冻结状态，无法作为生长起点。', 'warning');
            selectedNodeId = null;
            renderGame();
            return;
        }

        // 1.3 己方根节点只能生长第一根枝条；队友基地可作为共享基地协防分叉。
        const isSharedBaseParent = clickedNode.isRoot &&
            clickedNode.owner !== game.currentTurn &&
            game.isFriendly(clickedNode.owner, game.currentTurn);
        if (clickedNode.isRoot && clickedNode.childrenIds.length > 0 && !isSharedBaseParent) {
            showFeedback('根节点不能作为分叉点再次生长。', 'warning');
            selectedNodeId = null;
            renderGame();
            return;
        }

        // 2. 核心选中逻辑：通过所有拦截后，执行选中
        selectedNodeId = clickedNode.id;
        const teammateLabel = `队友${playerLabel(clickedNode.owner)}`;
        const sourceLabel = clickedNode.owner === game.currentTurn
            ? '己方'
            : isSharedBaseParent && clickedNode.childrenIds.length > 0
                ? `${teammateLabel}共享基地`
                : teammateLabel;
        showFeedback(`已选中${sourceLabel}节点 #${clickedNode.id}，请选择高亮区域。`, 'info', 1500);
        console.log(`已选中父节点 ID: ${selectedNodeId}`);
        renderGame();
        return;
    }

    if (selectedNodeId === null) {
        showFeedback(teamMode === 'teams'
            ? '请先选择一个可生长的己方或队友节点。'
            : '请先选择一个可生长的己方节点。', 'warning');
        return;
    }

    if (isLanGuest()) {
        lanClient?.relay({ kind: 'growth', parentNodeId: selectedNodeId, targetAreaId: clickedAreaId });
        selectedNodeId = null;
        legalAreaIds = new Set();
        showFeedback('已发送行动，等待红方同步…', 'info');
        renderGame();
        return;
    }

    const owner = game.currentTurn;
    const ownBaseId = baseIdFor(owner);
    const enemyBaseId = isClassicDuel()
        ? enemyBaseIdsFor(owner)[0] ?? null
        : null;
    const beforeActionSnapshot = captureHistorySnapshot();
    const growthResult = executeGrowthAction({
        gameState: game,
        ruleEngine,
        mapAreas,
        parentNodeId: selectedNodeId,
        targetAreaId: clickedAreaId,
        owner,
        ownBaseId,
        enemyBaseId
    });
    if (!growthResult.ok) {
        showFeedback(`无法生长：${growthResult.reason}`, 'warning');
        return;
    }

    const newNode = growthResult.node;
    console.log(`【生长成功】父节点 ID: ${growthResult.action.parentNodeId}，新节点 ID: ${newNode.id}，位于区域 ${clickedAreaId}`);
    processSuccessfulGrowth(newNode, owner, beforeActionSnapshot, growthResult.action);
});

pauseBtn.addEventListener('click', () => {
    if (gamePhase !== 'playing' || game.isGameOver || isAnimating || isAIThinking) return;
    isPaused = !isPaused;
    audio.play(isPaused ? 'pause' : 'resume');
    selectedNodeId = null; updateUI(); renderGame();
    if (!isPaused && !awaitingNextTurn && isAISide(game.currentTurn) && !isAIThinking) triggerAITurn();
});
restartBtn.addEventListener('click', () => {
    if (isLanMatch() || isAnimating || isAIThinking || !confirm('重新开始会保留当前对局参数，使用新的地图。是否继续？')) return;
    beginNewMatch();
});
rejoinBtn?.addEventListener('click', () => {
    if (isLanHost()) {
        rejoinEliminatedPlayers();
        return;
    }
    if (isLanMatch()) return;
    rejoinEliminatedPlayers();
});
menuBtn.addEventListener('click', () => {
    if (isAnimating || isAIThinking) return;
    if (isLanMatch()) {
        if (!confirm('退出局域网对局并返回主菜单？')) return;
        leaveLanRoom(true);
        return;
    }
    if (!confirm('返回主菜单？当前对局会自动保存，可从主菜单继续。')) return;
    isPaused = false; selectedNodeId = null; showAppScreen('menu');
});
function setShortcutStatus(message, type = 'info') {
    if (!shortcutStatus) return;
    shortcutStatus.textContent = message || '';
    if (message) shortcutStatus.dataset.type = type;
    else delete shortcutStatus.dataset.type;
}
function renderShortcutList() {
    if (!shortcutList) return;
    const fragment = document.createDocumentFragment();
    for (const definition of SHORTCUT_DEFINITIONS) {
        const capturing = capturingShortcutAction === definition.id;
        const row = document.createElement('div');
        row.dataset.shortcutAction = definition.id;
        const term = document.createElement('dt');
        const keyButton = document.createElement('button');
        keyButton.type = 'button';
        keyButton.className = 'shortcut-key-button';
        keyButton.dataset.shortcutAction = definition.id;
        keyButton.classList.toggle('is-capturing', capturing);
        keyButton.setAttribute('aria-pressed', String(capturing));
        keyButton.setAttribute('aria-label', capturing
            ? `正在修改“${definition.label}”快捷键，请按下新按键`
            : `修改“${definition.label}”快捷键`);
        const keyLabel = document.createElement('kbd');
        keyLabel.textContent = capturing ? '按下新键…' : displayShortcutKey(shortcutBindings[definition.id]);
        keyButton.appendChild(keyLabel);
        term.appendChild(keyButton);
        const description = document.createElement('dd');
        description.textContent = definition.label;
        row.append(term, description);
        fragment.appendChild(row);
    }
    shortcutList.replaceChildren(fragment);
    const canvas = document.getElementById('gameCanvas');
    if (canvas) {
        canvas.setAttribute('aria-keyshortcuts', SHORTCUT_DEFINITIONS.map(definition => {
            const key = shortcutBindings[definition.id];
            return key === 'Escape' ? 'Escape' : displayShortcutKey(key);
        }).join(' '));
    }
    if (shortcutHelpBtn) {
        shortcutHelpBtn.title = `键盘快捷键 (${displayShortcutKey(shortcutBindings.help)})`;
        shortcutHelpBtn.setAttribute('aria-keyshortcuts', shortcutBindings.help);
    }
    if (settingsShortcutsBtn) settingsShortcutsBtn.textContent = '管理快捷键';
}
function beginShortcutCapture(actionId) {
    capturingShortcutAction = actionId;
    renderShortcutList();
    setShortcutStatus('请按下新的快捷键；按 Esc 取消。');
    shortcutList?.querySelector(`.shortcut-key-button[data-shortcut-action="${actionId}"]`)?.focus();
}
function applyShortcutBinding(actionId, key) {
    const definition = SHORTCUT_DEFINITIONS.find(item => item.id === actionId);
    if (!definition) return;
    const result = withShortcutBinding(shortcutBindings, actionId, key);
    if (!result.ok) {
        setShortcutStatus(result.error, 'error');
        renderShortcutList();
        return;
    }
    shortcutBindings = result.bindings;
    writeJsonSetting(SHORTCUT_BINDINGS_KEY, shortcutBindings);
    capturingShortcutAction = null;
    renderShortcutList();
    setShortcutStatus(`已设置“${definition.label}”为 ${displayShortcutKey(shortcutBindings[actionId])}。`, 'success');
}
function resetShortcutBindingsToDefaults() {
    shortcutBindings = resetShortcutBindings();
    writeJsonSetting(SHORTCUT_BINDINGS_KEY, shortcutBindings);
    capturingShortcutAction = null;
    renderShortcutList();
    setShortcutStatus('已恢复默认快捷键。', 'success');
}
function openShortcuts() {
    if (!shortcutOverlay) return;
    capturingShortcutAction = null;
    setShortcutStatus('');
    renderShortcutList();
    shortcutReturnFocus = document.activeElement;
    shortcutOverlay.hidden = false;
    shortcutCloseBtn?.focus();
}
function closeShortcuts() {
    if (!shortcutOverlay || shortcutOverlay.hidden) return;
    capturingShortcutAction = null;
    setShortcutStatus('');
    shortcutOverlay.hidden = true;
    if (shortcutReturnFocus && shortcutReturnFocus.isConnected && typeof shortcutReturnFocus.focus === 'function') {
        shortcutReturnFocus.focus();
    }
    shortcutReturnFocus = null;
}
function toggleShortcuts() {
    if (!shortcutOverlay) return;
    if (shortcutOverlay.hidden) openShortcuts();
    else closeShortcuts();
}
function isEditableShortcutTarget(target) {
    return target instanceof Element && Boolean(target.closest('input, select, textarea, [contenteditable="true"]'));
}
function triggerShortcutButton(button) {
    if (!button || button.hidden || button.disabled) return false;
    button.click();
    return true;
}
shortcutHelpBtn?.addEventListener('click', toggleShortcuts);
shortcutCloseBtn?.addEventListener('click', closeShortcuts);
shortcutOverlay?.addEventListener('click', event => {
    if (event.target === shortcutOverlay) closeShortcuts();
});
shortcutList?.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('.shortcut-key-button');
    if (!button || !shortcutList.contains(button)) return;
    beginShortcutCapture(button.dataset.shortcutAction);
});
shortcutResetBtn?.addEventListener('click', resetShortcutBindingsToDefaults);
shortcutDoneBtn?.addEventListener('click', closeShortcuts);
document.addEventListener('keydown', event => {
    if (!capturingShortcutAction) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.isComposing) return;
    if (event.key === 'Escape') {
        capturingShortcutAction = null;
        renderShortcutList();
        setShortcutStatus('已取消修改。');
        return;
    }
    const key = shortcutKeyFromEvent(event);
    if (!key) return;
    applyShortcutBinding(capturingShortcutAction, key);
}, { capture: true });
resumePauseBtn?.addEventListener('click', () => {
    if (pauseBtn && !pauseBtn.disabled) pauseBtn.click();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && shortcutOverlay && !shortcutOverlay.hidden) {
        event.preventDefault();
        closeShortcuts();
        return;
    }
    if (gameScreen.hidden || isEditableShortcutTarget(event.target)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!shortcutsEnabled) return;
    const key = shortcutKeyFromEvent(event);
    if (!key) return;
    if (event.repeat) return;
    if (key === shortcutBindings.help) {
        event.preventDefault();
        toggleShortcuts();
        return;
    }
    if (shortcutOverlay && !shortcutOverlay.hidden) return;
    if (key === shortcutBindings.cancel) {
        event.preventDefault();
        if (selectedNodeId !== null) {
            selectedNodeId = null;
            legalAreaIds = new Set();
            hoverAreaId = null;
            updateUI();
            renderGame();
            showFeedback('已取消当前选择。', 'info', 1200);
        } else if (pauseBtn && !pauseBtn.disabled) {
            pauseBtn.click();
        }
        return;
    }
    if (key === shortcutBindings.pause) { event.preventDefault(); triggerShortcutButton(pauseBtn); }
    else if (key === shortcutBindings.endTurn) { event.preventDefault(); triggerShortcutButton(endTurnBtn); }
    else if (key === shortcutBindings.undo) {
        event.preventDefault();
        if (!triggerShortcutButton(undoPlayerBtn)) showFeedback('当前无法悔棋。', 'warning', 1400);
    } else if (key === shortcutBindings.save) { event.preventDefault(); triggerShortcutButton(saveBtn); }
    else if (key === shortcutBindings.restart) { event.preventDefault(); triggerShortcutButton(restartBtn); }
    else if (key === shortcutBindings.menu) { event.preventDefault(); triggerShortcutButton(menuBtn); }
});

for (const button of [audioMuteBtn, replayAudioMuteBtn]) {
    button?.addEventListener('click', () => {
        audio.setMuted(!audio.muted);
        syncAudioControls();
        if (!audio.muted) { audio.unlock().then(() => audio.play('resume')); }
    });
}
for (const control of [audioVolume, replayAudioVolume]) {
    control?.addEventListener('input', event => {
        audio.setVolume(Number(event.target.value));
        syncAudioControls();
    });
}

for (const button of [undoPlayerBtn, resultUndoPlayerBtn]) {
    button?.addEventListener('click', () => {
        if (isLanGuest()) {
            lanClient?.relay({ kind: 'undo' });
            return;
        }
        if (!undoMatchAction()) {
            showFeedback('当前无法悔棋：请检查行动记录或对局状态。', 'warning');
        }
    });
}

endTurnBtn.addEventListener('click', () => {
    if (isPaused || game.isGameOver || gamePhase !== 'playing' || isAnimating || isAIThinking) return;
    if (isLanGuest()) {
        if (game.currentTurn !== lanSide) return;
        if (awaitingNextTurn) lanClient?.relay({ kind: 'next-turn' });
        else {
            selectedNodeId = null;
            lanClient?.relay({ kind: 'skip' });
        }
        return;
    }
    if (isLanHost() && game.currentTurn !== lanSide) return;
    if (awaitingNextTurn) {
        continueToNextTurn();
        return;
    }
    if (isAISide(game.currentTurn)) return;
    selectedNodeId = null;
    // 所有跳过回合入口统一处理解冻、切换回合及 AI 触发。
    performSkipTurn();
});

function refreshLegalAreaHighlights() {
    legalAreaIds = new Set();

    // The preview is for the human player's current action only. Never expose
    // AI destinations or legal moves while waiting for the next turn.
    if (gamePhase !== 'playing' || game.isGameOver || isAnimating || isAIThinking ||
        awaitingNextTurn || isAISide(game.currentTurn) || selectedNodeId === null) {
        return;
    }

    const parentNode = game.getNode(selectedNodeId);
    if (!parentNode || parentNode.isDestroyed || !game.isFriendly(parentNode.owner, game.currentTurn)) {
        return;
    }

    const ownBaseId = baseIdFor(game.currentTurn);
    const enemyBaseId = isClassicDuel() ? enemyBaseIdsFor(game.currentTurn)[0] ?? null : null;
    const areaIds = mapAreas.map(area => area.id);
    legalAreaIds = new Set(ruleEngine.getLegalGrowthAreas(
        game,
        parentNode,
        areaIds,
        {
            ownBaseId,
            enemyBaseId,
            context: ruleEngine.createGrowthContext(game, game.currentTurn)
        }
    ));
}

function renderGame() {
    refreshLegalAreaHighlights();
    // 将地图拓扑与合法目标区域交给绘制层；规则仍由 RuleEngine 独占。
    drawer.setPortals(mapManager.portals);
    drawer.renderMap(
        mapAreas,
        redBaseId,
        blueBaseId,
        mapManager.shortEdges || [],
        legalAreaIds,
        hoverAreaId,
        aiTargetAreaId,
        baseIds
    );
    drawer.renderNodes(game.getAliveNodes(), selectedNodeId, dyingNodes, mapManager.portals, presentation?.animationState || null, presentation?.combatState || null);
    persistLastMatch();
}
// Expose a lightweight startup diagnostic after the game module and UI event
// handlers have initialized. The browser smoke test uses this without touching
// gameplay state or requiring a test-only code path.
const canvasContainer = document.getElementById('canvas-container');
const gameCanvas = document.getElementById('gameCanvas');
const viewportModeHint = document.getElementById('viewport-mode-hint');
let zoomAnchorX = 0;
let zoomAnchorY = 0;
let panGesture = null;
let suppressNextCanvasClick = false;

function updateZoomUI() {
    if (zoomLevel) zoomLevel.textContent = `${Math.round(drawer.zoom * 100)}%`;
    if (zoomOutBtn) zoomOutBtn.disabled = drawer.zoom <= 0.5;
    if (zoomInBtn) zoomInBtn.disabled = drawer.zoom >= 2;
}
function updateViewportModeUI() {
    if (!viewportModeBtn) return;
    viewportModeBtn.textContent = drawer.isLocked ? '解锁地图' : '锁定地图';
    viewportModeBtn.setAttribute('aria-pressed', String(!drawer.isLocked));
    viewportModeBtn.setAttribute('aria-label', drawer.isLocked ? '解锁地图并启用拖动浏览' : '锁定地图并恢复游戏操作');
    if (canvasContainer) {
        canvasContainer.dataset.viewportMode = drawer.mode;
        canvasContainer.setAttribute('aria-describedby', 'viewport-mode-hint');
    }
    if (gameScreen) gameScreen.dataset.viewportMode = drawer.mode;
    if (viewportModeHint) viewportModeHint.textContent = drawer.isLocked
        ? '锁定状态：点击地图进行游戏操作'
        : '解锁状态：按住鼠标左键拖动地图；游戏操作暂时禁用';
}
function fitGameCanvas() {
    if (!canvasContainer || gameScreen.hidden) return;
    drawer.fitToContainer(canvasContainer);
    updateZoomUI();
}
function resetMapViewport(recalculateFit = false) {
    if (recalculateFit) fitGameCanvas();
    drawer.resetViewport();
    updateZoomUI();
}
function setViewportMode(mode) {
    drawer.setMode(mode);
    panGesture = null;
    updateViewportModeUI();
    gameCanvas.classList.remove('is-panning');
}
zoomOutBtn.addEventListener('click', () => { drawer.setZoom(drawer.zoom - 0.1, zoomAnchorX, zoomAnchorY); updateZoomUI(); });
zoomInBtn.addEventListener('click', () => { drawer.setZoom(drawer.zoom + 0.1, zoomAnchorX, zoomAnchorY); updateZoomUI(); });
fitMapBtn.addEventListener('click', () => resetMapViewport(true));
resetViewportBtn.addEventListener('click', () => resetMapViewport(false));
viewportModeBtn.addEventListener('click', () => setViewportMode(drawer.isLocked ? 'unlocked' : 'locked'));

for (const control of [pauseBtn, saveBtn, loadBtn, restartBtn, menuBtn, endTurnBtn]) {
    control?.addEventListener('click', event => {
        if (!drawer.isLocked) {
            event.preventDefault();
            event.stopImmediatePropagation();
        }
    }, true);
}

gameCanvas.addEventListener('mousemove', event => {
    if (!drawer.isLocked || isPaused || isAnimating || isAIThinking || awaitingNextTurn ||
        isAISide(game.currentTurn) || gamePhase !== 'playing' || selectedNodeId === null) {
        if (hoverAreaId !== null) { hoverAreaId = null; renderGame(); }
        return;
    }
    const point = drawer.getLogicalPoint(event.clientX, event.clientY);
    const areaId = point ? mapManager.getAreaAtPoint(point.x, point.y) : null;
    const nextHover = areaId !== null && legalAreaIds.has(areaId) ? areaId : null;
    if (nextHover !== hoverAreaId) { hoverAreaId = nextHover; renderGame(); }
});
gameCanvas.addEventListener('mouseleave', () => {
    if (hoverAreaId !== null) { hoverAreaId = null; renderGame(); }
});

gameCanvas.addEventListener('pointerdown', event => {
    if (drawer.isLocked || event.button !== 0 || !canvasContainer) return;
    event.preventDefault();
    panGesture = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: drawer.offsetX,
        originY: drawer.offsetY,
        moved: false
    };
    gameCanvas.setPointerCapture?.(event.pointerId);
    gameCanvas.classList.add('is-panning');
});
gameCanvas.addEventListener('pointermove', event => {
    if (canvasContainer) {
        const rect = canvasContainer.getBoundingClientRect();
        zoomAnchorX = event.clientX - (rect.left + rect.width / 2);
        zoomAnchorY = event.clientY - (rect.top + rect.height / 2);
    }
    if (!panGesture || panGesture.pointerId !== event.pointerId) return;
    const dx = event.clientX - panGesture.startX;
    const dy = event.clientY - panGesture.startY;
    if (Math.hypot(dx, dy) > 3) panGesture.moved = true;
    if (panGesture.moved) {
        event.preventDefault();
        drawer.setPan(panGesture.originX + dx, panGesture.originY + dy);
    }
});
function finishPanGesture(event) {
    if (!panGesture || (event && panGesture.pointerId !== event.pointerId)) return;
    const moved = panGesture.moved;
    panGesture = null;
    gameCanvas.classList.remove('is-panning');
    if (moved) {
        suppressNextCanvasClick = true;
        window.setTimeout(() => { suppressNextCanvasClick = false; }, 0);
    }
}
gameCanvas.addEventListener('pointerup', finishPanGesture);
gameCanvas.addEventListener('pointercancel', finishPanGesture);
gameCanvas.addEventListener('lostpointercapture', finishPanGesture);
gameCanvas.addEventListener('click', event => {
    if (!drawer.isLocked || suppressNextCanvasClick) {
        event.stopImmediatePropagation();
        event.preventDefault();
    }
}, true);

if ('ResizeObserver' in window && canvasContainer) {
    const canvasResizeObserver = new ResizeObserver(() => {
        fitGameCanvas();
        if (!gameScreen.hidden && mapAreas.length) renderGame();
    });
    canvasResizeObserver.observe(canvasContainer);
} else {
    window.addEventListener('resize', () => { fitGameCanvas(); if (!gameScreen.hidden && mapAreas.length) renderGame(); });
}
updateViewportModeUI();
updateZoomUI();
applyShowConnections(showConnections, { persist: false, rerender: false });
document.documentElement.dataset.treeGrowAppReady = 'true';
document.documentElement.dataset.treeGrowAiWorkerAvailable = String(!!aiWorker);
