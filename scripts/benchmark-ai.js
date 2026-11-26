import { performance } from 'node:perf_hooks';
import { GameState } from '../static/js/game/GameState.js';
import { AIController } from '../static/js/ai/AIController.js';

const AREA_COUNT = 50;
const ITERATIONS = 40;
const WARMUP = 5;

function createFixture() {
    const adjacency = {};
    const edges = Array.from({ length: AREA_COUNT + 1 }, () => new Set());
    const connect = (left, right) => {
        edges[left].add(right);
        edges[right].add(left);
    };
    for (let area = 1; area <= AREA_COUNT; area++) {
        connect(area, area === AREA_COUNT ? 1 : area + 1);
        connect(area, ((area + 12) % AREA_COUNT) + 1);
    }
    for (let area = 1; area <= AREA_COUNT; area++) {
        adjacency[area] = [...edges[area]];
    }
    const areaCenters = Array.from({ length: AREA_COUNT }, (_, index) => [index * 10, 0]);
    const game = new GameState();

    game.currentTurn = 'red';
    game.addNode(null, 0, 0, 1, 'red');
    const redBranch = game.addNode(1, 10, 0, 2, 'red');
    game.addNode(redBranch.id, 20, 0, 3, 'red');

    game.currentTurn = 'blue';
    game.addNode(null, 250, 0, 26, 'blue');
    const blueBranch = game.addNode(4, 260, 0, 27, 'blue');
    game.addNode(blueBranch.id, 270, 0, 28, 'blue');
    game.addNode(blueBranch.id, 270, 10, 37, 'blue');

    game.currentTurn = 'blue';
    return {
        snapshot: { ...game.toJSON(), redBaseId: 1, blueBaseId: 26 },
        adjacency,
        areaCenters
    };
}

function createPositionFixture(kind) {
    const base = createFixture();
    const game = new GameState();

    if (kind === 'branching') {
        game.currentTurn = 'red';
        const redRoot = game.addNode(null, 0, 0, 1, 'red');
        const redBranch = game.addNode(redRoot.id, 10, 0, 2, 'red');
        game.addNode(redBranch.id, 20, 0, 3, 'red');
        game.addNode(redBranch.id, 150, 0, 15, 'red');

        game.currentTurn = 'blue';
        const blueRoot = game.addNode(null, 250, 0, 26, 'blue');
        const blueBranch = game.addNode(blueRoot.id, 260, 0, 27, 'blue');
        game.addNode(blueBranch.id, 270, 0, 28, 'blue');
        game.addNode(blueBranch.id, 400, 0, 40, 'blue');
    } else if (kind === 'combat') {
        game.currentTurn = 'red';
        const redRoot = game.addNode(null, 0, 0, 1, 'red');
        const redBranch = game.addNode(redRoot.id, 130, 0, 14, 'red');
        game.addNode(redBranch.id, 140, 0, 15, 'red');

        game.currentTurn = 'blue';
        const blueRoot = game.addNode(null, 250, 0, 26, 'blue');
        const blueBranch = game.addNode(blueRoot.id, 260, 0, 27, 'blue');
        game.addNode(blueBranch.id, 270, 0, 28, 'blue');
    } else {
        throw new TypeError(`Unknown benchmark fixture: ${kind}`);
    }

    game.currentTurn = 'blue';
    return {
        name: kind,
        snapshot: { ...game.toJSON(), redBaseId: 1, blueBaseId: 26 },
        adjacency: base.adjacency,
        areaCenters: base.areaCenters
    };
}

function percentile(sorted, fraction) {
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

const fixtures = [
    { name: 'sparse', ...createFixture() },
    createPositionFixture('branching'),
    createPositionFixture('combat')
];
const results = [];

for (const fixture of fixtures) {
    for (const difficulty of ['easy', 'medium', 'hard', 'expert']) {
        const variants = ['hard', 'expert'].includes(difficulty)
            ? ['alpha-beta', 'pvs']
            : ['heuristic'];
        const createAI = variant => {
            const ai = new AIController(difficulty, fixture.adjacency, fixture.areaCenters);
            if (variant === 'alpha-beta') {
                const search = ai.searchEngine.search.bind(ai.searchEngine);
                ai.searchEngine.search = options => search({
                    ...options,
                    principalVariationSearch: false
                });
            }
            return ai;
        };
        if (['hard', 'expert'].includes(difficulty)) {
            const baselineAI = createAI('alpha-beta');
            const optimizedAI = createAI('pvs');
            const baselineMove = baselineAI.getBestMove(fixture.snapshot, 'blue');
            const optimizedMove = optimizedAI.getBestMove(fixture.snapshot, 'blue');
            const sameMove = baselineMove?.parentNodeId === optimizedMove?.parentNodeId &&
                baselineMove?.targetAreaId === optimizedMove?.targetAreaId;
            const baselineStats = baselineAI.lastSearchStats;
            const optimizedStats = optimizedAI.lastSearchStats;
            if (!sameMove || baselineStats.value !== optimizedStats.value ||
                baselineStats.completedDepth !== optimizedStats.completedDepth) {
                throw new Error(
                    `PVS parity failed for ${fixture.name}/${difficulty}: ` +
                    `baseline=${JSON.stringify({ baselineMove, baselineStats })}, ` +
                    `optimized=${JSON.stringify({ optimizedMove, optimizedStats })}`
                );
            }
        }
        for (const variant of variants) {
        const ai = createAI(variant);
        const probe = GameState.fromJSON(fixture.snapshot);
        probe.currentTurn = 'blue';
        const legalMoveCount = ai._generateMoves(probe, 'blue', {
            red: fixture.snapshot.redBaseId,
            blue: fixture.snapshot.blueBaseId
        }).length;
        if (difficulty === 'hard' || difficulty === 'expert') {
            if (legalMoveCount === 0 && fixture.name !== 'sparse') {
                throw new Error(`Benchmark fixture ${fixture.name} has no legal blue moves`);
            }
        }
        for (let index = 0; index < WARMUP; index++) {
            ai.getBestMove(fixture.snapshot, 'blue');
        }

        const samples = [];
        const searchStats = [];
        for (let index = 0; index < ITERATIONS; index++) {
            const start = performance.now();
            ai.getBestMove(fixture.snapshot, 'blue');
            samples.push(performance.now() - start);
            if (ai.lastSearchStats) searchStats.push(ai.lastSearchStats);
        }
        samples.sort((a, b) => a - b);
        results.push({
            fixture: fixture.name,
            legalMoveCount,
            difficulty,
            searchVariant: variant,
            samples: samples.length,
            meanMs: Number((samples.reduce((sum, value) => sum + value, 0) / samples.length).toFixed(3)),
            p50Ms: Number(percentile(samples, 0.50).toFixed(3)),
            p95Ms: Number(percentile(samples, 0.95).toFixed(3)),
            maxMs: Number(samples.at(-1).toFixed(3)),
            meanNodes: searchStats.length
                ? Math.round(searchStats.reduce((sum, item) => sum + item.nodes, 0) / searchStats.length)
                : 0,
            maxNodes: searchStats.length ? Math.max(...searchStats.map(item => item.nodes)) : 0,
            completedDepthMin: searchStats.length
                ? Math.min(...searchStats.map(item => item.completedDepth))
                : 0,
            completedDepthMax: searchStats.length
                ? Math.max(...searchStats.map(item => item.completedDepth))
                : 0
        });
        }
    }
}

console.log(JSON.stringify({
    benchmark: 'tree-grow-ai-multi-position',
    node: process.version,
    platform: process.platform,
    architecture: process.arch,
    areas: AREA_COUNT,
    fixtures: fixtures.map(fixture => fixture.name),
    warmup: WARMUP,
    iterations: ITERATIONS,
    results
}, null, 2));
