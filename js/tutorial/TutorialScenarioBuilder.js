import { MapManager } from '../core/MapManager.js';
import { GameState } from '../game/GameState.js';

export const TUTORIAL_WIDTH = 1800;
export const TUTORIAL_HEIGHT = 1200;

function createSeeds() {
    const seeds = [];
    for (let row = 0; row < 5; row++) {
        for (let col = 0; col < 10; col++) {
            const jitterX = ((row * 17 + col * 13) % 19) - 9;
            const jitterY = ((row * 11 + col * 7) % 17) - 8;
            seeds.push([90 + col * 180 + jitterX, 120 + row * 240 + jitterY]);
        }
    }
    return seeds;
}

export function buildScenario(mode, id) {
    const mapManager = new MapManager(TUTORIAL_WIDTH, TUTORIAL_HEIGHT);
    const mapSeeds = createSeeds();
    const areas = mapManager.loadMapFromSeeds(mapSeeds);
    const game = new GameState();
    let redBaseId = 1;
    let blueBaseId = areas.length;
    let lessonTargetAreaId = null;

    if (mode === 'structures') {
        let layout = null;
        for (const fortressId of areas.map(area => area.id)) {
            const fortressNeighbors = mapManager.adjacency[fortressId] || [];
            if (fortressNeighbors.length < 4) continue;
            for (const branchId of fortressNeighbors) {
                const branchNeighbors = mapManager.adjacency[branchId] || [];
                const parentId = branchNeighbors.find(id => id !== fortressId);
                const siblingId = branchNeighbors.find(id => id !== fortressId && id !== parentId);
                const fortressChildren = fortressNeighbors.filter(id =>
                    id !== branchId && id !== parentId && id !== siblingId
                );
                if (parentId && siblingId && fortressChildren.length >= 3) {
                    layout = { parentId, branchId, fortressId, siblingId, children: fortressChildren.slice(0, 3) };
                    break;
                }
            }
            if (layout) break;
        }
        if (!layout) throw new Error('教程地图无法构造分叉与堡垒示例');
        const used = new Set([layout.parentId, layout.branchId, layout.fortressId, layout.siblingId, ...layout.children]);
        blueBaseId = areas.map(area => area.id).find(id => !used.has(id));
        if (!blueBaseId) throw new Error('教程地图缺少蓝方基地区域');
        redBaseId = layout.parentId;
        const add = (parentId, areaId, owner = 'red') =>
            game.addNode(parentId, ...areas[areaId - 1].center, areaId, owner);
        const root = add(null, layout.parentId);
        const branch = add(root.id, layout.branchId);
        const fortress = add(branch.id, layout.fortressId);
        const frozenExample = add(branch.id, layout.siblingId);
        for (const childAreaId of layout.children) add(fortress.id, childAreaId);
        frozenExample.isFrozen = true;
        add(null, blueBaseId, 'blue');
    } else if (mode === 'combat') {
        const redBase = 1;
        let layout = null;
        for (const attackAreaId of mapManager.adjacency[redBase] || []) {
            for (const branchId of mapManager.adjacency[attackAreaId] || []) {
                if (branchId === redBase) continue;
                const neighbors = mapManager.adjacency[branchId] || [];
                const rootAreaId = neighbors.find(id => id !== attackAreaId && id !== redBase);
                const siblingAreaId = neighbors.find(id => id !== attackAreaId && id !== redBase && id !== rootAreaId);
                if (rootAreaId && siblingAreaId) {
                    layout = { attackAreaId, branchId, rootAreaId, siblingAreaId };
                    break;
                }
            }
            if (layout) break;
        }
        if (!layout) throw new Error('教程地图无法构造战斗与冻结示例');
        redBaseId = redBase;
        blueBaseId = layout.rootAreaId;
        lessonTargetAreaId = layout.attackAreaId;
        game.addNode(null, ...areas[redBaseId - 1].center, redBaseId, 'red');
        game.currentTurn = 'blue';
        const blueRoot = game.addNode(null, ...areas[blueBaseId - 1].center, blueBaseId, 'blue');
        const branch = game.addNode(blueRoot.id, ...areas[layout.branchId - 1].center, layout.branchId, 'blue');
        game.addNode(branch.id, ...areas[layout.attackAreaId - 1].center, layout.attackAreaId, 'blue');
        game.addNode(branch.id, ...areas[layout.siblingAreaId - 1].center, layout.siblingAreaId, 'blue');
        game.currentTurn = 'red';
    } else {
        const redBase = 1;
        const neighbor = mapManager.adjacency[redBase]?.[0];
        if (!neighbor) throw new Error('教程地图无法生成基地相邻区域');
        redBaseId = redBase;
        blueBaseId = mode === 'attack' ? neighbor : areas.length;
        if (mode === 'attack') lessonTargetAreaId = blueBaseId;
        game.addNode(null, ...areas[redBaseId - 1].center, redBaseId, 'red');
        game.addNode(null, ...areas[blueBaseId - 1].center, blueBaseId, 'blue');
        game.currentTurn = mode === 'turn' ? 'blue' : 'red';
    }
    return { id, mapSeeds, gameState: game.toJSON(), redBaseId, blueBaseId, lessonTargetAreaId };
}
