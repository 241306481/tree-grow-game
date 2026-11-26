// js/game/GameState.js
import { Node } from './Node.js';
import { MAX_PLAYERS, isPlayerId, teamOf } from './PlayerConfig.js';

export class GameState {
    constructor({ turnOrder = ['red', 'blue'], teams = null } = {}) {
        this.nodes = [];
        this.turnOrder = turnOrder.filter(isPlayerId);
        if (this.turnOrder.length < 2) this.turnOrder = ['red', 'blue'];
        this.teams = teams && typeof teams === 'object'
            ? Object.fromEntries(this.turnOrder.map(id => [id, teams[id] || id]))
            : Object.fromEntries(this.turnOrder.map(id => [id, id]));
        this.eliminatedPlayers = [];
        this.currentTurn = this.turnOrder[0];
        this.nodeIdCounter = 0;
        this.isGameOver = false;
    }

    generateId() { return ++this.nodeIdCounter; }

    getTeam(owner) { return teamOf(this.teams, owner); }
    isFriendly(a, b) { return this.getTeam(a) === this.getTeam(b); }
    getFriendlyOwners(owner) {
        const team = this.getTeam(owner);
        return this.turnOrder.filter(id => this.getTeam(id) === team);
    }
    isPlayerEliminated(owner) { return this.eliminatedPlayers.includes(owner); }
    eliminatePlayer(owner) {
        if (isPlayerId(owner) && !this.eliminatedPlayers.includes(owner)) {
            this.eliminatedPlayers.push(owner);
        }
    }
    restorePlayer(owner) {
        this.eliminatedPlayers = this.eliminatedPlayers.filter(id => id !== owner);
    }
    addPlayer(owner, team = owner) {
        if (!isPlayerId(owner) || this.turnOrder.includes(owner) || this.turnOrder.length >= MAX_PLAYERS) {
            return false;
        }
        const normalizedTeam = typeof team === 'string' && team.trim() ? team.trim().slice(0, 12) : owner;
        this.turnOrder.push(owner);
        this.teams = { ...this.teams, [owner]: normalizedTeam };
        this.eliminatedPlayers = this.eliminatedPlayers.filter(id => id !== owner);
        return true;
    }
    removePlayer(owner) {
        if (!isPlayerId(owner) || !this.turnOrder.includes(owner) || this.turnOrder.length <= 2) {
            return false;
        }
        const wasCurrent = this.currentTurn === owner;
        const removedIndex = this.turnOrder.indexOf(owner);
        const removedNodeIds = new Set(this.nodes.filter(node => node.owner === owner).map(node => node.id));
        const remainingNodes = [];
        for (const node of this.nodes) {
            if (node.owner === owner) continue;
            node.childrenIds = node.childrenIds.filter(id => !removedNodeIds.has(id));
            if (node.parentId !== null && removedNodeIds.has(node.parentId)) {
                node.parentId = null;
                node.isRoot = true;
            }
            remainingNodes.push(node);
        }
        this.nodes = remainingNodes;
        const { [owner]: _removedTeam, ...teams } = this.teams;
        this.teams = teams;
        this.turnOrder = this.turnOrder.filter(id => id !== owner);
        this.eliminatedPlayers = this.eliminatedPlayers.filter(id => id !== owner);
        if (wasCurrent) {
            const start = Math.min(removedIndex, this.turnOrder.length - 1);
            let nextTurn = null;
            for (let step = 0; step < this.turnOrder.length; step++) {
                const candidate = this.turnOrder[(start + step) % this.turnOrder.length];
                if (!this.isPlayerEliminated(candidate)) {
                    nextTurn = candidate;
                    break;
                }
            }
            this.currentTurn = nextTurn || this.turnOrder[0];
        }
        return true;
    }
    getAlivePlayerIds() {
        return this.turnOrder.filter(id =>
            !this.isPlayerEliminated(id) && this.getPlayerRootNodes(id).length > 0
        );
    }

    addNode(parentId, x, y, areaId, owner) {
        if (this.isGameOver) return null;
        if (!isPlayerId(owner) || !this.turnOrder.includes(owner) ||
            !Number.isFinite(x) || !Number.isFinite(y) || !Number.isInteger(areaId) || areaId < 1) {
            console.warn('拒绝创建参数无效的节点。');
            return null;
        }
        if (parentId !== null && owner !== this.currentTurn) {
            console.warn(`现在是 ${this.currentTurn} 的回合，不能由 ${owner} 操作！`);
            return null;
        }
        const parentNode = parentId === null ? null : this.nodes.find(n => n.id === parentId && !n.isDestroyed);
        if (parentId !== null && (!parentNode || !this.isFriendly(parentNode.owner, owner))) {
            console.warn('拒绝创建节点：父节点不存在、已摧毁或属于敌方。');
            return null;
        }
        const newNode = new Node(this.generateId(), x, y, owner, parentId);
        newNode.areaId = areaId;
        this.nodes.push(newNode);
        if (parentId !== null) {
            parentNode.addChild(newNode.id);
            if (parentNode.isRoot) parentNode.hasUsedRootGrowth = true;
        } else {
            newNode.isRoot = true;
        }
        return newNode;
    }

    getPlayerRootNodes(owner) {
        return this.nodes.filter(n => n.owner === owner && n.isRoot && !n.isDestroyed);
    }

    getAliveNodes() { return this.nodes.filter(n => !n.isDestroyed); }
    getAliveNodesByOwner(owner) { return this.nodes.filter(n => n.owner === owner && !n.isDestroyed); }
    getNode(id) { return this.nodes.find(n => n.id === id); }
    switchTurn() {
        if (this.isGameOver) return;
        // Frozen nodes remain unavailable until their owner completes a full turn.
        const start = Math.max(0, this.turnOrder.indexOf(this.currentTurn));
        for (let step = 1; step <= this.turnOrder.length; step++) {
            const next = this.turnOrder[(start + step) % this.turnOrder.length];
            if (!this.isPlayerEliminated(next)) {
                this.currentTurn = next;
                return this.currentTurn;
            }
        }
        return this.currentTurn;
    }

    deleteNodes(nodeIds) {
        // Deleting a node must also delete every descendant.
        const byId = new Map(this.nodes.map(node => [node.id, node]));
        const idSet = new Set();
        const stack = [...nodeIds];

        while (stack.length > 0) {
            const id = stack.pop();
            if (idSet.has(id)) continue;
            const node = byId.get(id);
            if (!node) continue;
            idSet.add(id);
            for (const childId of node.childrenIds) stack.push(childId);
        }

        for (const node of this.nodes) {
            if (!idSet.has(node.id)) {
                node.childrenIds = node.childrenIds.filter(childId => !idSet.has(childId));
            }
        }
        this.nodes = this.nodes.filter(node => !idSet.has(node.id));
        return [...idSet];
    }

    // Create a detached in-memory copy for search simulation. Unlike a
    // toJSON()/fromJSON() round trip, this avoids serialization and save-data
    // validation while still copying every mutable node field and child list.
    clone() {
        const copy = new GameState();
        copy.nodes = this.nodes.map(source => {
            const node = new Node(source.id, source.x, source.y, source.owner, source.parentId);
            Object.assign(node, source, { childrenIds: [...source.childrenIds] });
            return node;
        });
        copy.turnOrder = [...this.turnOrder];
        copy.teams = { ...this.teams };
        copy.eliminatedPlayers = [...this.eliminatedPlayers];
        copy.currentTurn = this.currentTurn;
        copy.nodeIdCounter = this.nodeIdCounter;
        copy.isGameOver = this.isGameOver;
        return copy;
    }

    // Return a detached, JSON-safe snapshot. Callers may validate or modify it
    // without gaining a mutable reference to the live game state.
    toJSON() {
        return {
            nodes: this.nodes.map(node => ({
                id: node.id,
                x: node.x,
                y: node.y,
                owner: node.owner,
                parentId: node.parentId,
                childrenIds: [...node.childrenIds],
                isRoot: node.isRoot,
                hasUsedRootGrowth: node.hasUsedRootGrowth,
                isDestroyed: node.isDestroyed,
                isFrozen: node.isFrozen,
                areaId: node.areaId
            })),
            currentTurn: this.currentTurn,
            turnOrder: [...this.turnOrder],
            teams: { ...this.teams },
            eliminatedPlayers: [...this.eliminatedPlayers],
            nodeIdCounter: this.nodeIdCounter,
            isGameOver: this.isGameOver
        };
    }

    static fromJSON(data) {
        if (!data || !Array.isArray(data.nodes) ||
            !isPlayerId(data.currentTurn) ||
            !Number.isInteger(data.nodeIdCounter) || data.nodeIdCounter < 0 ||
            typeof data.isGameOver !== 'boolean') {
            throw new TypeError('存档游戏状态字段无效');
        }

        const ids = new Set();
        for (const raw of data.nodes) {
            if (!raw || !Number.isInteger(raw.id) || raw.id < 1 || ids.has(raw.id) ||
                !Number.isFinite(raw.x) || !Number.isFinite(raw.y) ||
                !Number.isInteger(raw.areaId) || raw.areaId < 1 ||
                !isPlayerId(raw.owner) ||
                !(raw.parentId === null || (Number.isInteger(raw.parentId) && raw.parentId > 0)) ||
                !Array.isArray(raw.childrenIds) ||
                typeof raw.isRoot !== 'boolean' || typeof raw.isDestroyed !== 'boolean' ||
                typeof raw.isFrozen !== 'boolean' ||
                (raw.hasUsedRootGrowth !== undefined && typeof raw.hasUsedRootGrowth !== 'boolean')) {
                throw new TypeError('存档包含无效节点');
            }
            ids.add(raw.id);
        }

        if (data.nodes.some(node => node.id > data.nodeIdCounter)) {
            throw new TypeError('存档节点编号超过计数器');
        }

        const serializedTeams = data.teams && typeof data.teams === 'object' ? data.teams : {};
        const serializedTeam = owner => serializedTeams[owner] || owner;
        const byId = new Map(data.nodes.map(node => [node.id, node]));
        for (const raw of data.nodes) {
            const visited = new Set([raw.id]);
            let parentId = raw.parentId;
            while (parentId !== null) {
                if (visited.has(parentId)) throw new TypeError('存档节点存在循环父链');
                visited.add(parentId);
                const parent = byId.get(parentId);
                if (!parent) break;
                parentId = parent.parentId;
            }
        }
        for (const raw of data.nodes) {
            if (raw.isRoot !== (raw.parentId === null)) {
                throw new TypeError('存档根节点与父节点关系不一致');
            }
            if (raw.isRoot && raw.childrenIds.length > 0 && raw.hasUsedRootGrowth === false) {
                throw new TypeError('存档根节点生长历史与子节点关系不一致');
            }
            if (!raw.isRoot && raw.hasUsedRootGrowth === true) {
                throw new TypeError('非根节点不能具有根节点首次生长标记');
            }
            if (raw.parentId !== null) {
                const parent = byId.get(raw.parentId);
                if (!parent || serializedTeam(parent.owner) !== serializedTeam(raw.owner) || parent.isDestroyed ||
                    !parent.childrenIds.includes(raw.id)) {
                    throw new TypeError('存档父子节点关系无效');
                }
            }
            const childSet = new Set();
            for (const childId of raw.childrenIds) {
                if (!Number.isInteger(childId) || childId < 1 || childId === raw.id || childSet.has(childId)) {
                    throw new TypeError('存档子节点列表无效');
                }
                childSet.add(childId);
                const child = byId.get(childId);
                if (!child || child.parentId !== raw.id || serializedTeam(child.owner) !== serializedTeam(raw.owner)) {
                    throw new TypeError('存档子节点引用无效');
                }
            }
            if (raw.isFrozen && raw.isDestroyed) {
                throw new TypeError('已摧毁节点不能处于冻结状态');
            }
        }

        const owners = [...new Set(data.nodes.map(node => node.owner))];
        const fallbackOrder = ['red', 'blue'].filter(id => owners.includes(id) || id === data.currentTurn);
        const rawOrder = Array.isArray(data.turnOrder) ? data.turnOrder : fallbackOrder;
        const turnOrder = [...new Set(rawOrder.filter(isPlayerId))];
        if (!turnOrder.includes(data.currentTurn)) turnOrder.push(data.currentTurn);
        for (const owner of owners) if (!turnOrder.includes(owner)) turnOrder.push(owner);
        if (turnOrder.length < 2) {
            for (const id of ['red', 'blue']) if (!turnOrder.includes(id)) turnOrder.push(id);
        }
        const rawTeams = data.teams && typeof data.teams === 'object' ? data.teams : {};
        const teams = Object.fromEntries(turnOrder.map(id => [id, rawTeams[id] || id]));
        const eliminatedPlayers = Array.isArray(data.eliminatedPlayers)
            ? data.eliminatedPlayers.filter(id => turnOrder.includes(id))
            : [];
        const state = new GameState({ turnOrder, teams });
        state.nodes = data.nodes.map(raw => {
            const node = new Node(raw.id, raw.x, raw.y, raw.owner, raw.parentId);
            Object.assign(node, raw, {
                childrenIds: [...raw.childrenIds],
                // Older saves did not store this history flag. A surviving child
                // is sufficient evidence that the root has already grown.
                hasUsedRootGrowth: raw.hasUsedRootGrowth ?? (raw.isRoot && raw.childrenIds.length > 0)
            });
            return node;
        });
        state.currentTurn = data.currentTurn;
        state.eliminatedPlayers = [...new Set(eliminatedPlayers)];
        state.nodeIdCounter = data.nodeIdCounter;
        state.isGameOver = data.isGameOver;
        return state;
    }
}
