import { CanvasDrawer } from '../renderer/CanvasDrawer.js';
import { TutorialSession } from './TutorialSession.js';
import { resolveCombat } from '../game/CombatResolver.js';
import { TutorialAIController } from './TutorialAIController.js';
import { TutorialLessonEngine } from './TutorialLessonEngine.js';
import { LESSONS } from './TutorialLessons.js';
import { buildScenario, TUTORIAL_WIDTH, TUTORIAL_HEIGHT } from './TutorialScenarioBuilder.js';

export { buildScenario };

export class TutorialController {
    constructor({ onExit }) {
        this.onExit = onExit;
        this.screen = document.getElementById('tutorial-screen');
        this.container = document.getElementById('tutorial-canvas-container');
        this.canvas = document.getElementById('tutorialCanvas');
        this.drawer = new CanvasDrawer('tutorialCanvas');
        this.chapter = document.getElementById('tutorial-chapter');
        this.title = document.getElementById('tutorial-title');
        this.body = document.getElementById('tutorial-body');
        this.instruction = document.getElementById('tutorial-instruction');
        this.progress = document.getElementById('tutorial-progress');
        this.feedback = document.getElementById('tutorial-feedback');
        this.nextButton = document.getElementById('tutorial-next');
        this.resetButton = document.getElementById('tutorial-reset');
        this.retryButton = document.getElementById('tutorial-retry');
        this.exitButton = document.getElementById('tutorial-exit');
        this.index = this.loadProgress();
        this.session = null;
        this.selectedNodeId = null;
        this.legalAreaIds = new Set();
        this.completed = false;
        this.aiController = null;
        this.aiThinking = false;
        this.matchEnded = false;
        this.matchResult = null;
        this.nextButton.addEventListener('click', () => this.advance());
        this.resetButton.addEventListener('click', () => this.reset());
        this.retryButton.addEventListener('click', () => this.retryLesson());
        this.exitButton.addEventListener('click', () => this.exit());
        this.canvas.addEventListener('click', event => this.handleCanvasClick(event));
        window.addEventListener('resize', () => this.fit(), { passive: true });
    }

    loadProgress() {
        try {
            const value = Number(localStorage.getItem(PROGRESS_KEY));
            return Number.isInteger(value) ? Math.max(0, Math.min(LESSONS.length - 1, value)) : 0;
        } catch { return 0; }
    }

    saveProgress() {
        try { localStorage.setItem(PROGRESS_KEY, String(this.index)); } catch { /* Storage may be unavailable. */ }
    }

    setShowConnections(visible) {
        this.drawer.setShowConnections(visible);
        if (this.session && !this.screen.hidden) this.render();
    }

    open() {
        this.screen.hidden = false;
        this.startLesson();
        requestAnimationFrame(() => this.fit());
    }

    fit() {
        if (this.screen.hidden) return;
        this.drawer.fitToContainer(this.container);
        this.render();
    }

    startLesson() {
        const lesson = LESSONS[this.index];
        this.aiController?.cancel();
        this.aiThinking = false;
        this.matchEnded = false;
        this.matchResult = null;
        this.pendingLessonFeedback = null;
        this.retryButton.hidden = true;
        this.selectedNodeId = null;
        this.completed = ['info', 'structures', 'finish'].includes(lesson.mode);
        this.session?.exit();
        const scenario = buildScenario(lesson.mode, 'lesson-' + this.index);
        this.lessonEngine = new TutorialLessonEngine(lesson, scenario);
        this.session = new TutorialSession(scenario, { width: TUTORIAL_WIDTH, height: TUTORIAL_HEIGHT });
        this.chapter.textContent = lesson.chapter;
        this.title.textContent = lesson.title;
        this.body.textContent = lesson.body;
        this.instruction.textContent = lesson.instruction;
        this.feedback.textContent = lesson.mode === 'turn' ? '蓝方 AI 即将行动，请观察回合交替。' :
            lesson.mode === 'info' || lesson.mode === 'structures' ? '阅读本节内容后继续。' :
            lesson.mode === 'finish' ? '教程已完成。' :
            lesson.mode === 'practice' ? '你执红方先手。完成行动后，蓝方 AI 会自动回应。' : '等待你的操作。';
        this.nextButton.textContent = lesson.mode === 'finish' ? '完成教程' : '继续 →';
        this.nextButton.disabled = !this.completed;
        if (lesson.mode === 'turn' && this.session.runtime.game.currentTurn === 'blue') this.requestAIAction();
        this.progress.textContent = '第 ' + (this.index + 1) + ' / ' + LESSONS.length + ' 节';
        this.render();
    }

    render() {
        if (!this.session?.runtime) return;
        const runtime = this.session.runtime;
        this.legalAreaIds = new Set();
        if (this.selectedNodeId !== null && !this.completed && !this.aiThinking && runtime.game.currentTurn === 'red') {
            const parent = runtime.game.getNode(this.selectedNodeId);
            if (parent) {
                this.legalAreaIds = new Set(runtime.ruleEngine.getLegalGrowthAreas(
                    runtime.game, parent, runtime.mapAreas.map(area => area.id),
                    { ownBaseId: runtime.redBaseId, enemyBaseId: runtime.blueBaseId }
                ));
            }
        }
        this.drawer.setPortals(runtime.mapManager.portals);
        this.drawer.renderMap(runtime.mapAreas, runtime.redBaseId, runtime.blueBaseId,
            runtime.mapManager.shortEdges || [], this.legalAreaIds, null,
            ['attack', 'combat'].includes(LESSONS[this.index].mode) ? runtime.lessonTargetAreaId ?? (LESSONS[this.index].mode === 'attack' ? runtime.blueBaseId : null) : null);
        this.drawer.renderNodes(runtime.game.getAliveNodes(), this.selectedNodeId, [],
            runtime.mapManager.portals);
    }

    handleCanvasClick(event) {
        const lesson = LESSONS[this.index];
        if (this.completed || this.aiThinking || !['grow', 'combat', 'attack', 'practice'].includes(lesson.mode)) return;
        if (this.session.runtime.game.currentTurn !== 'red') return;
        const point = this.drawer.getLogicalPoint(event.clientX, event.clientY);
        if (!point) return;
        const runtime = this.session.runtime;
        const areaId = runtime.mapManager.getAreaAtPoint(point.x, point.y);
        if (!areaId) return;
        const nodes = runtime.game.getAliveNodes();
        let clickedNode = [...nodes].reverse().find(node =>
            Math.hypot(node.x - point.x, node.y - point.y) <= 22
        );
        // An enemy-occupied legal destination is an attack target, not a selectable parent.
        if (clickedNode && clickedNode.owner !== 'red' && this.selectedNodeId !== null &&
            this.legalAreaIds.has(clickedNode.areaId)) clickedNode = null;
        if (clickedNode) {
            if (clickedNode.owner !== 'red') {
                this.feedback.textContent = '这是蓝方节点。请选择红色己方节点作为生长起点。';
                return;
            }
            const parentCheck = this.lessonEngine.validateParent(clickedNode);
            if (!parentCheck.accepted) {
                this.selectedNodeId = null;
                this.feedback.textContent = parentCheck.feedback;
                this.render();
                return;
            }
            this.selectedNodeId = clickedNode.id;
            this.feedback.textContent = '已选中红色节点。现在点击绿色高亮区域。';
            this.render();
            return;
        }
        if (this.selectedNodeId === null) {
            this.feedback.textContent = '请先点击红色根节点。';
            return;
        }
        const parentNode = runtime.game.getNode(this.selectedNodeId);
        const ruleResult = runtime.ruleEngine.canGrow(runtime.game, parentNode, areaId, {
            ownBaseId: runtime.redBaseId,
            enemyBaseId: runtime.blueBaseId
        });
        const teachingDecision = this.lessonEngine.evaluateAction({
            parentNode,
            targetAreaId: areaId,
            ruleResult
        });
        if (!teachingDecision.accepted) {
            this.feedback.textContent = teachingDecision.feedback;
            return;
        }
        const result = this.session.performGrowth({
            parentNodeId: this.selectedNodeId,
            targetAreaId: areaId,
            owner: 'red'
        });
        if (!result.ok) {
            this.feedback.textContent = '这一步不合法：' + result.reason + ' 请按提示重新选择。';
            return;
        }
        this.selectedNodeId = null;
        const outcome = this.resolveTutorialAction(result, 'red');
        if (outcome.ended) {
            this.render();
            return;
        }
        if (lesson.mode === 'practice' || lesson.mode === 'combat' || lesson.mode === 'attack') {
            const objectiveReached = lesson.mode === 'combat' &&
                areaId === runtime.lessonTargetAreaId && result.action.isAttack;

            if (objectiveReached) {
                this.completed = true;
                this.feedback.textContent = '战斗教学目标完成。观察目标枝条的清除结果，以及分叉祖先是否被冻结。';
                this.nextButton.disabled = false;
            } else {
                this.pendingLessonFeedback = teachingDecision.feedback || null;
                this.finishTutorialTurn('red');
                this.requestAIAction();
            }
        } else {
            this.finishTutorialTurn('red');
            this.completed = true;
            this.feedback.textContent = '生长成功。行动权已切换给蓝方，双方按回合轮流行动。';
            this.nextButton.disabled = false;
        }
        this.render();
    }

    ensureAIController() {
        if (this.aiController) return;
        try {
            this.aiController = new TutorialAIController({
                onDecision: decision => this.handleAIResponse(decision),
                onError: error => {
                    this.aiThinking = false;
                    this.completed = true;
                    this.nextButton.disabled = false;
                    this.feedback.textContent = '蓝方 AI 暂时无法行动：' + error + '。本节可以继续，或重置后重试。';
                    this.render();
                }
            });
        } catch (error) {
            this.completed = true;
            this.nextButton.disabled = false;
            this.feedback.textContent = '当前环境无法启动教程 AI：' + (error?.message || String(error)) + '。你可以继续教程。';
        }
    }

    requestAIAction() {
        const runtime = this.session?.runtime;
        if (!runtime || runtime.game.isGameOver || runtime.game.currentTurn !== 'blue' || this.aiThinking || this.completed) return;
        this.ensureAIController();
        if (!this.aiController) return;
        this.aiThinking = true;
        this.selectedNodeId = null;
        this.nextButton.disabled = true;
        this.feedback.textContent = '蓝方 AI 正在分析当前局面……';
        this.render();
        try { this.aiController.request(runtime, 'easy'); }
        catch (error) {
            this.aiThinking = false;
            this.completed = true;
            this.nextButton.disabled = false;
            this.feedback.textContent = '蓝方 AI 请求失败：' + (error?.message || String(error)) + '。你可以继续教程。';
        }
    }

    handleAIResponse(decision) {
        const runtime = this.session?.runtime;
        if (!runtime || this.screen.hidden || runtime.game.isGameOver) return;
        this.aiThinking = false;
        const { parentNodeId, targetAreaId } = decision;
        if (parentNodeId === null && targetAreaId === null) {
            this.finishTutorialTurn('blue');
            this.afterBlueTurn();
            return;
        }
        const result = this.session.performGrowth({ parentNodeId, targetAreaId, owner: 'blue' });
        if (!result.ok) {
            this.completed = true;
            this.nextButton.disabled = false;
            this.feedback.textContent = '蓝方 AI 行动未通过规则验证：' + result.reason + '。本节可以继续，建议记录此问题。';
            this.render();
            return;
        }
        const outcome = this.resolveTutorialAction(result, 'blue');
        if (!outcome.ended) this.finishTutorialTurn('blue');
        this.afterBlueTurn();
    }

    resolveTutorialAction(result, owner) {
        const runtime = this.session.runtime;
        const game = runtime.game;
        const enemyBaseId = owner === 'red' ? runtime.blueBaseId : runtime.redBaseId;
        if (result.node.areaId === enemyBaseId) {
            game.isGameOver = true;
            this.finishTutorialMatch(owner, 'enemy_base_reached');
            return { ended: true };
        }
        const defender = game.getAliveNodes().find(node => node.id !== result.node.id && node.owner !== owner && node.areaId === result.node.areaId);
        if (defender) {
            const combat = resolveCombat(game, result.node, defender);
            game.deleteNodes(combat.nodesToDelete);
            if (combat.freezeTargetId !== null) {
                const frozen = game.getNode(combat.freezeTargetId);
                if (frozen) frozen.isFrozen = true;
            }
        }
        const enemy = owner === 'red' ? 'blue' : 'red';
        if (game.getPlayerRootNodes(enemy).length === 0) {
            game.isGameOver = true;
            this.finishTutorialMatch(owner, 'all_roots_destroyed');
            return { ended: true };
        }
        if (game.getPlayerRootNodes(owner).length === 0) {
            game.isGameOver = true;
            this.finishTutorialMatch(enemy, 'all_roots_destroyed');
            return { ended: true };
        }
        return { ended: false };
    }

    finishTutorialTurn(owner) {
        const game = this.session?.runtime?.game;
        if (!game || game.isGameOver) return;
        for (const node of game.getAliveNodesByOwner(owner)) node.isFrozen = false;
        game.switchTurn();
    }

    afterBlueTurn() {
        const lesson = LESSONS[this.index];
        const game = this.session?.runtime?.game;
        if (!game) return;
        this.render();
        if (game.isGameOver) return;
        if (lesson.mode === 'turn') {
            this.completed = true;
            this.nextButton.disabled = false;
            this.feedback.textContent = '蓝方 AI 已完成行动。现在轮到红方，双方按回合交替行动。';
        } else if (['practice', 'combat', 'attack'].includes(lesson.mode)) {
            if (lesson.mode === 'practice') {
                this.feedback.textContent = '蓝方 AI 已完成行动。现在轮到你，请继续选择红色节点并生长。';
            } else {
                const explanation = this.pendingLessonFeedback;
                this.pendingLessonFeedback = null;
                this.feedback.textContent = (explanation ? explanation + ' ' : '') +
                    '蓝方 AI 已完成回应。观察局面变化，继续尝试完成本节教学目标。';
            }
            this.nextButton.disabled = true;
        }
    }

    finishTutorialMatch(winner, reason) {
        this.matchEnded = true;
        this.matchResult = { winner, reason };
        this.retryButton.hidden = winner === 'red';
        this.completed = true;
        this.aiThinking = false;
        this.nextButton.disabled = false;
        const winnerLabel = winner === 'red' ? '你（红方）' : '蓝方 AI';
        const reasonLabel = reason === 'enemy_base_reached' ? '成功突入敌方基地' : '摧毁对方全部根节点';
        const deviationFeedback = winner === 'blue' && this.pendingLessonFeedback
            ? '此前的行动虽然符合规则，但偏离了本节目标。' + this.pendingLessonFeedback + ' 蓝方随后取得胜利。'
            : '';
        this.pendingLessonFeedback = null;
        this.feedback.textContent = '对局结束：' + winnerLabel + '获胜。结束原因：' + reasonLabel + '。' +
            deviationFeedback + '你可以继续教程，也可以选择重试本节。';
        this.instruction.textContent = '本局已经结束。观察胜负原因与行动后果，再决定继续教程或重试本节。';
    }
    advance() {
        if (!this.completed) return;
        if (LESSONS[this.index].mode === 'finish') {
            try { localStorage.removeItem(PROGRESS_KEY); } catch { /* Ignore storage errors. */ }
            this.exit();
            return;
        }
        this.index = Math.min(LESSONS.length - 1, this.index + 1);
        this.saveProgress();
        this.startLesson();
    }

    reset() {
        this.index = 0;
        this.saveProgress();
        this.startLesson();
    }

    retryLesson() {
        if (!this.matchEnded) return;
        this.startLesson();
    }

    exit() {
        this.aiController?.dispose();
        this.aiController = null;
        this.aiThinking = false;
        this.session?.exit();
        this.session = null;
        this.screen.hidden = true;
        this.onExit?.();
    }
}
