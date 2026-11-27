// js/ai/AIWorker.js
import { AIController } from './AIController.js';
import { DIFFICULTY_LEVELS, getDifficultyProfile } from './DifficultyProfiles.js';
import { AI_MODES, createAIAdapter } from './AIAdapterRegistry.js';
import { isPlayerId } from '../game/PlayerConfig.js';

console.log('【AI 追踪 0】AIWorker 脚本已被浏览器成功加载！');

let activeRequestId = null;

function postWorkerMessage(payload) {
    try {
        self.postMessage(payload);
    } catch (error) {
        console.error('AI Worker 无法发送响应:', error);
    }
}

self.onerror = function(message, source, lineno) {
    console.error('❌【AI Worker 致命报错】:', message, '行号:', lineno);
    postWorkerMessage({
        requestId: activeRequestId,
        error: String(message || 'AI Worker 发生未捕获错误')
    });
};

self.onmessage = function(event) {
    const request = event.data;
    const requestId = request?.requestId ?? null;
    activeRequestId = requestId;

    try {
        if (!request || !Number.isSafeInteger(requestId) || requestId < 1) {
            throw new TypeError('AI 请求编号无效');
        }
        const {
            gameStateData, adjacency, areaCenters, difficulty,
            playerSide, redBaseId, blueBaseId, baseIds: rawBaseIds,
            mode = 'tree-grow'
        } = request;

        if (!gameStateData || typeof gameStateData !== 'object' ||
            !adjacency || typeof adjacency !== 'object' || Array.isArray(adjacency) ||
            !Array.isArray(areaCenters) ||
            !areaCenters.every(center => Array.isArray(center) && center.length >= 2 &&
                Number.isFinite(center[0]) && Number.isFinite(center[1])) ||
            !isPlayerId(playerSide) ||
            !DIFFICULTY_LEVELS.includes(difficulty) ||
            !AI_MODES.includes(mode) ||
            !Array.isArray(gameStateData.turnOrder) ||
            !gameStateData.turnOrder.every(isPlayerId) ||
            !gameStateData.turnOrder.includes(playerSide)) {
            throw new TypeError('AI 请求数据字段无效');
        }

        const suppliedBases = rawBaseIds && typeof rawBaseIds === 'object' &&
            !Array.isArray(rawBaseIds) ? rawBaseIds : {};
        const baseIds = {};
        const usedBaseIds = new Set();
        for (const owner of gameStateData.turnOrder) {
            const baseId = suppliedBases[owner] ??
                (owner === 'red' ? redBaseId : owner === 'blue' ? blueBaseId : null);
            if (!Number.isInteger(baseId) || usedBaseIds.has(baseId)) {
                throw new TypeError('AI 请求数据字段无效');
            }
            baseIds[owner] = baseId;
            usedBaseIds.add(baseId);
        }

        const snapshot = {
            ...gameStateData,
            baseIds,
            redBaseId: baseIds.red ?? null,
            blueBaseId: baseIds.blue ?? null
        };
        const adapter = createAIAdapter(mode, {
            adjacency,
            areaCenters,
            profile: getDifficultyProfile(difficulty)
        });
        const ai = new AIController(difficulty, adjacency, areaCenters, adapter);
        ai.onProgress = progress => postWorkerMessage({
            requestId,
            type: 'progress',
            progress
        });
        postWorkerMessage({
            requestId,
            type: 'progress',
            progress: { phase: 'starting' }
        });
        const decision = ai.getBestMove(snapshot, playerSide);

        postWorkerMessage({
            requestId,
            type: 'decision',
            parentNodeId: decision?.parentNodeId ?? null,
            targetAreaId: decision?.targetAreaId ?? null,
            explanation: ai.lastDecisionExplanation,
            searchStats: ai.lastSearchStats
        });
    } catch (error) {
        console.error('❌【AI 计算过程报错】:', error);
        postWorkerMessage({
            requestId,
            error: error?.message || String(error)
        });
    }
};
