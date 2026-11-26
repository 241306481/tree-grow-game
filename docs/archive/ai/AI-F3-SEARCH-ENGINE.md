# Stage F3 — 搜索引擎与算法优化（第一轮）

## 本轮目标

将困难和专家难度从固定两层搜索升级为可控的迭代加深 Alpha-Beta 搜索，同时保证搜索预算中止时只返回最近一次完整迭代的决策。

## 当前实现

### SearchEngine

`static/js/ai/SearchEngine.js` 提供通用搜索内核：

- Minimax 最大化/最小化交替。
- Alpha-Beta 剪枝。
- 迭代加深：从深度 1 逐层增加。
- 置换表：使用完整序列化局面作为键，保存深度、评估值和 exact/lower/upper 界。
- 节点计数、剪枝次数、置换表命中次数和耗时统计。
- 无合法行动时按真实回合流程模拟跳过：解除当前行动方冻结状态并切换回合，避免搜索把“无棋可走”误判成静态终局。
- 时间预算与节点预算；在候选行动排序时也逐项检查时间预算，若当前深度未完整结束，保留上一次完整深度的行动和值。

搜索仅在 AI Worker 中同步运行，主线程仍不承担搜索计算。搜索模拟继续调用 AIController 的 `_simulateMove()`，规则由 GameState、RuleEngine 和 resolveCombat 提供，不复制战斗规则。

### 难度配置

| 难度 | 候选宽度 | 最大深度 | 时间预算 | 节点预算 |
|---|---:|---:|---:|---:|
| 困难 | 7 | 7 ply | 700 ms | 30,000 |
| 专家 | 10 | 8 ply | 1,200 ms | 60,000 |

预算是上限而非等待时间；计算提前完成就立即返回。简单和普通仍使用原有轻量选择策略，不进入深层搜索。

### 第一轮热点优化：距离搜索

在现有搜索框架上，先优化已经确认的重复 BFS 热点：

- 将“对每个己方节点分别 BFS”改为多源 BFS。所有己方存活节点同时作为距离 0 的起点，求到目标基地的最短可达距离；每次查询中每个可达区域最多入队一次。
- 对同一个不可变 GameState，按“阵营 + 目标基地”缓存距离结果，使用 WeakMap 挂载缓存，避免搜索候选评分反复计算同一局面的相同距离，也不会长期保留已释放的搜索状态。
- `GameState.clone()` 提供直接内存克隆，复制节点字段和子节点数组，跳过 JSON 序列化及存档完整性验证；搜索模拟和跳过回合均使用该路径。
- 候选生成时一次性建立敌方占用区域集合，避免每个候选目标重复扫描全部存活节点。
- `RuleEngine.createGrowthContext()` 在一次行动生成中预先构造占用区域、己方区域和敌方节点索引；`canGrow()` 复用这些只读集合，避免对每个候选重复构造 Set 和扫描节点。
- `RuleEngine.canGrow()` 对直接相邻目标直接构造一条边的路径，不再为普通生长候选执行 BFS；根节点第一枝和非相邻路径仍走完整路径搜索。新增带缓存/不带缓存的规则结果一致性测试。
- 根节点候选在进入搜索前已经完成评分和排序，迭代加深时直接复用，不再每一层重复模拟根行动。
- 候选排序阶段预先模拟每个内部节点的子局面，并将结果暂存于 WeakMap；搜索真正展开该行动时直接复用子局面，避免“排序评分模拟一次、Minimax 展开再模拟一次”的重复成本。根节点也复用启发式评分阶段已经生成的子局面。
- 对迭代加深中会重复访问的同一状态，缓存已经排序的行动列表和子局面映射，避免每增加一层深度就重新评分同一节点的所有候选。
- 同一不可变状态的置换表键通过 WeakMap 缓存，避免跨迭代深度反复执行 `toJSON()` 和 `JSON.stringify()`。
- F1 的紧急防守分析也复用根候选评分阶段生成的 `_nextState`，避免进入搜索前再次模拟每个己方候选行动。
- `_generateMoves()` 已通过 RuleEngine 验证候选行动；随后用于评分、战术分析和搜索排序的这些内部候选不再重复调用 `canGrow()`。`_simulateMove()` 默认仍验证未受信任的外部行动，只有明确来自本次不可变局面合法行动生成结果的内部调用才设置 `alreadyValidated`，避免将优化扩散到外部入口。
- 内部节点评分使用当前行动方自身视角，因此最大化与最小化节点都按当前行动方高分优先；在最小化节点，这会优先搜索对手最有威胁的回应，帮助 Alpha-Beta 尽早收窄窗口。
- 保留被敌我存活节点阻挡的路径语义；目标基地仍作为可进入的终点处理。
- 增加多起点、阻挡区域和缓存命中回归测试。

前一批底层优化没有缩小候选宽度，也没有降低搜索深度。确认多局面基准下重复计算明显减少后，本轮将困难目标深度从 4 提高到 7 ply、专家从 5 提高到 8 ply；根候选宽度、时间预算和节点预算保持不变。实际完成深度仍以每局面基准和预算中止结果为准。

### 测试

`SearchEngine.test.js` 覆盖：
- 最大最小决策是否正确选择 maximin 行动。
- 搜索预算耗尽时是否保留上一轮完整迭代结果。
- 无合法行动时是否模拟跳过回合并继续搜索。
- 在确定性三层博弈树上，将 Alpha-Beta 的最优行动和值与穷举 Minimax 结果逐项对照。

## 当前限制与下一步

1. 当前置换表使用完整 JSON 局面字符串，正确性优先，但生成键的成本可能较高；后续需要用基准判断是否值得引入增量 Zobrist 哈希。
2. 行动排序、候选模拟和置换表键已做对象级缓存；剩余主要开销是首次生成子局面时的完整节点复制，以及首次生成局面键时的序列化。
3. 当前 `GameState.clone()` 仍然复制所有节点对象；尚未实现紧凑状态、make/unmake 或增量评估。
4. Alpha-Beta 的实际收益依赖行动排序质量；需要在固定局面集上对比同深度未剪枝搜索的节点数、决策和值。
5. 本轮尚未实现 PVS、killer/history heuristic、搜索取消协议，也未在目标浏览器设备上做端到端压力测试。
6. 预算检查覆盖搜索节点入口与候选排序过程；单次规则模拟和单次规则生成本身仍是同步操作，若单次操作异常昂贵，预算检查无法在其内部抢占。

本轮不缩小 F2 的候选宽度以伪造性能提升。后续优化应先减少重复工作，再根据真实设备基准调整预算。

## CI 基准（多局面）

环境：GitHub Actions Ubuntu、Node.js v20.20.2、x64；50 区域地图；稀疏、分叉密集、战斗密集三种固定局面；每档每局面预热 5 次、采样 40 次。基准会检查后两种局面确实存在合法行动，避免把“AI 提前返回、根本没有搜索”的耗时误报为性能成绩。

| 局面 | 难度 | 合法行动数 | 平均耗时 | P95 | 平均节点 | 完成深度 |
|---|---|---:|---:|---:|---:|---:|
| 稀疏 | 困难 | 9 | 155.250 ms | 179.315 ms | 5,655 | 7 ply |
| 稀疏 | 专家 | 9 | 571.537 ms | 606.996 ms | 13,834 | 8 ply |
| 分叉密集 | 困难 | 7 | 5.823 ms | 6.763 ms | 394 | 7 ply |
| 分叉密集 | 专家 | 7 | 6.409 ms | 7.131 ms | 490 | 8 ply |
| 战斗密集 | 困难 | 5 | 1.369 ms | 2.198 ms | 62 | 7 ply |
| 战斗密集 | 专家 | 5 | 1.385 ms | 2.172 ms | 77 | 8 ply |

简单与普通在这三个局面中的平均决策时间均低于 0.5 ms。与加入批量规则上下文前的最近一次同局面运行相比，困难/专家平均耗时分别下降约 24–54%，而节点数与完成深度保持不变；继续加入预计算子局面、跨迭代行动排序缓存、置换表键缓存和战术防守阶段的子局面复用后，又进一步降低了重复模拟、重复评分和重复序列化。由于 CI 环境存在波动，该比例仅作为观察结果。与首轮稀疏局面基线相比，困难平均耗时从 20.940 ms 降至 15.537 ms（约 25.8%），专家从 60.970 ms 降至 42.748 ms（约 29.9%）；对应节点数和完成深度保持不变。不同 CI 运行存在明显波动，本表只记录一次完整运行，不将单次耗时当作稳定保证。所有搜索难度在三个局面中均完成新的 7/8 ply 配置深度；最慢的稀疏专家局面 P95 约 607 ms，仍低于 1,200 ms 预算。这些数据不代表浏览器 Worker 端到端延迟，也不能代表随机地图上的最坏情况；仍需在目标设备实测。


### Compact transposition keys

- Search positions now use a compact deterministic key instead of calling
  `GameState.toJSON()` followed by `JSON.stringify()` at every first visit.
- The key includes side to move, game-over state, node ID counter, ownership,
  parent/child topology, area IDs, and root/destroyed/frozen flags.
- Render coordinates are omitted because they do not affect AI legality or
  evaluation; if future AI logic starts using coordinates, the key must be extended.
- A dedicated test verifies key stability and sensitivity to turn, ID counter,
  and freeze-state changes, while ensuring no JSON snapshot is requested.

## Transposition-table move ordering

Search entries now retain the best move key found at that position. When iterative deepening revisits a position at a greater depth, the retained move is promoted ahead of the heuristic ordering. The root also promotes the best move from the previous completed iteration before searching the next depth.

This improves alpha-beta's chance of reaching useful bounds early without reducing candidate width, search depth, or node/time budgets. The move key is supplied by AIController as the stable `parentNodeId:targetAreaId` pair; it does not alter move legality or evaluation. A regression test verifies that a cached reply is promoted on a deeper revisit.

## Principal Variation Search

After the first ordered child establishes a principal variation, later siblings are first searched with a narrow alpha-beta window. A full-window re-search is performed only when the probe indicates a value that can improve the current bound without already causing a cutoff. This preserves the same minimax result while reducing unnecessary full-window exploration in well-ordered trees.

The feature is enabled by default and can be disabled in tests to compare against full-window alpha-beta. Regression coverage compares the selected move and value across a deterministic four-ply tree.

## PVS benchmark parity

The AI benchmark now runs hard/expert fixtures in both full-window alpha-beta mode and PVS mode. Before timing, it asserts that both modes select the same root action, return the same evaluation value, and complete the same configured depth. Timings and node counts are then reported separately for each variant across sparse, branching-heavy, and combat-heavy fixtures.

PVS is applied only when a node has at least four legal moves. Lower-branching nodes stay on ordinary alpha-beta because narrow-window probes provide little pruning benefit there and can add overhead. This is a search-strategy choice only; no legal candidates are removed.

### Latest PVS comparison (CI observation)

On the 50-area, three-fixture benchmark (40 samples after 5 warmups), both modes selected the same root move and evaluation and completed the same target depth. The PVS mode retained full candidate widths and the configured 7/8-ply targets.

| Fixture | Difficulty | Full-window alpha-beta mean | PVS mean | Nodes: alpha-beta → PVS |
|---|---:|---:|---:|---:|
| Sparse | Hard | 119.151 ms | 89.528 ms | 5,184 → 4,266 |
| Sparse | Expert | 540.945 ms | 424.763 ms | 14,234 → 11,520 |
| Branching | Hard | 4.904 ms | 4.899 ms | 400 → 400 |
| Branching | Expert | 5.544 ms | 5.492 ms | 496 → 496 |
| Combat | Hard | 1.206 ms | 1.099 ms | 62 → 62 |
| Combat | Expert | 1.218 ms | 1.234 ms | 77 → 77 |

The largest gains appear in the sparse fixture, where the search tree is substantially larger. Branching and combat fixtures show mostly neutral or marginal timing differences; the four-move threshold avoids paying probe overhead at low-branching nodes. CI runner load causes noticeable timing variance, so these are observational comparisons, not target-device guarantees.
