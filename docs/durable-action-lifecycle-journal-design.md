# Durable Action Lifecycle Journal Design

## 定位

Action Lifecycle 已能在内存中区分 preparing、reserved、dispatch boundary、settlement 与 finished，`actionSpineLifecycleAudit=true` 也会在结束时写一条脱敏 `ACTION_LIFECYCLE` marker。但该 marker 走普通异步主 JSONL 通道且 fail-open：进程在物理派发后、finalize 前崩溃时，磁盘上可能只有更早的 `AUDIT_PRE` 工具入口意图，没有与本次生命周期对应的 boundary 或 settlement 事实。工具入口审计、生命周期、补偿与 surface 因而缺少一个共同的、可在崩溃后对账的关联键。

本设计选择的下一个执行完整性升级是 **可选、同步 WAL、可恢复的 Action Lifecycle Journal**。它不改变审批、物理派发、验证或补偿执行，只把 lifecycle intent、dispatch boundary 与 settlement 变成可关联、可校验、可重建的写前/写后事实。`actionSpineLifecycleDurable=false` 缺省关闭；关闭时保留现有审计与性能路径。

## 现状审计

| 面 | 已有能力 | 真实缺口 |
| --- | --- | --- |
| 工具入口审计 | `appendPreDispatch` 在变更工具 execute 前同步写 `<journal>.wal`，带主链交叉锚、WAL 哈希链、genesis HMAC 与轮转 | 行只标识工具与脱敏参数，没有 lifecycle invocation id、physical boundary 或 settlement |
| 主 journal | 哈希链、容量有界、主 JSONL 组提交 | `appendMarker` 异步且 fail-open；崩溃可丢未冲刷 marker |
| lifecycle | 有界 trace、显式 `markDispatched()`、恰好一次结算 | trace 与 marker 只在内存/结束时存在；派发后崩溃无法判定动作是否跨边界 |
| compensation | escrow ledger/WAL 与独立补偿 tracker | 没有 lifecycle id 串联触发、attempt settlement 与补偿终局 |
| surface | canonical `host:<i>` / `android:<serial>` 与 durable plan binding | journal 行无统一 invocation 级 surface 关联，无法按面重建中断动作 |
| replay | invocation-local exact escrow plan 与 target binding | 宏步/sandbox 崩溃后同样缺少生命周期级可追索记录 |

结论：最高杠杆缺口不是再加一个成功/失败字段，而是建立 **执行事实的崩溃一致性与关联性**。否则更强的 planner、verifier 或 compensation 仍无法回答“这次动作到底有没有发生、应在哪个 surface 上人工复核”。

## 非目标

- 不把 journal 当作动作成功 oracle；世界判决仍由工具/observer 拥有。
- 不自动重放中断动作，不自动执行补偿，不自动批准或消费审批令牌。
- 不持久化原始 args、typed text、URL、OCR/UIA 值、密钥、token、截图或异常全文。
- 不改变旧 `appendPreDispatch` 的 schema、调用签名、返回面或 fail-closed 行为。
- 不宣称同步 `appendFileSync` 等于断电持久；本设计只保证交付 OS 与进程崩溃可恢复，断电语义需未来显式 fsync 开关。

## 架构决策

### 1. 复用 journal WAL，不另造第二套审计文件

新增通用同步 marker 提交原语，内部与 `appendPreDispatch` 共用既有：

- 主链哈希铸造；
- WAL 序号与链尖；
- genesis 写入；
- 2 MiB 轮转；
- `main_tip_before` 交叉锚；
- 成功后内存提交与主 JSONL 取证副本入队。

WAL 行新增一个明确的 `kind: 'action_lifecycle'` 域，`tool: 'ACTION_LIFECYCLE_EVENT'`，`args` 只包含封闭 schema 的事件载荷。旧 `AUDIT_PRE` 行无该字段，巡检器必须继续接受并保持旧统计语义。

为什么不另建文件：现有 WAL 已有轮转、隔离、HMAC genesis、哈希链与巡检事实源；第二套文件会扩大密钥、轮转、恢复和治理面。

### 2. 单一 invocation id 串联全部事实

每个进入 durable lifecycle 的实例生成随机 128-bit id，以 `ALC-` + 32 位小写 hex 表示。它只用于关联，不包含 token、target、surface 或用户数据。同步 intent 在任何 prepare/reserve 副作用之前写入；后续 boundary、settlement、finished 事件复用同一 id。

`AUDIT_PRE` 是工具入口事实，不追溯改写成 lifecycle intent。两者可通过时间窗与 action key 并列展示，但 recovery 只把 lifecycle intent 作为生命周期起点，避免把工具入口误判为物理派发。

### 3. 三类写前/写后事件，明确失败语义

| 事件 | 写入时机 | 失败语义 |
| --- | --- | --- |
| `intent` | lifecycle 开始，prepare 之前 | durable 模式且 journal 已启用时 fail-closed；无物理副作用，返回 `durability-unavailable` |
| `boundary` | `markDispatched()` 被调用，物理 backend 调用返回/抛错之后、settlement 之前 | fail-closed 于结算路径；写失败不得宣称已持久化 boundary，动作结果标为 uncertainty，并按既有 post-boundary 失败登记 attempt |
| `settlement` | 恰好一次 settlement 已计算，finished 之前 | fail-open 于工具结果，但 recovery 必须把仅有 intent/boundary 的实例列为 interrupted |

`boundary` 的同步写发生在物理边界已经发生后，因此它只能证明“调用方声称已跨边界”，不能证明 OS 已成功应用动作。世界效果仍由 verification 判定。若物理调用抛错且 boundary 未标记，写 `aborted` settlement；若已标记，写 `attempt-registered`/失败类 settlement，绝不回滚成未派发。

### 4. 明确 opt-in 组合

新增 `actionSpineLifecycleDurable: boolean = false`。

- 只有 `actionSpineLifecycle=true && actionSpineLifecycleDurable=true` 才启用。
- durable 模式要求 journal 已配置磁盘路径；内存 journal 或 `enableJournal=false` 视为 `durability-unavailable`，不得静默降级。
- `actionSpineLifecycleAudit` 仍控制结束型 `ACTION_LIFECYCLE` marker；durable journal 不删除或取代它，二者可并存。
- 所有已迁移工具、autonomy 与 replay 通过 lifecycle hooks 继承，不在各工具重复实现 WAL 逻辑。
- 默认关时零新增 WAL 行、零磁盘 I/O、零输出键变化。

## 封闭事件契约

```ts
type DurableActionLifecycleStage = 'intent' | 'boundary' | 'settlement';

interface DurableActionLifecycleEvent {
  v: 1;
  lifecycleId: string;       // ALC-[0-9a-f]{32}
  stage: DurableActionLifecycleStage;
  at: number;                // epoch ms
  actionKey?: string;        // 现有封闭 action key
  phase: ActionLifecyclePhase;
  dangerous: boolean;
  dryRun: boolean;
  dispatched?: boolean;      // boundary/settlement
  boundaryCrossed?: boolean; // settlement
  settlement?: ActionSettlementVerdict;
  reasonCode?: string;
  tokenId?: string;          // SHA-256 前 8 位，绝不存 token
  planId?: string;           // 现有 escrow plan id
  surface?: string;          // canonical host:<i> / android:<serial>
  windowId?: string;
  traceDigest?: string;      // 有界 trace 的 SHA-256
}
```

约束：

- schema 外字段拒绝写入；字符串长度、数组与 reason code 均有上限。
- `surface` 必须 canonical；不能从自由文本推导。
- `actionKey` 沿用现有白名单方言；`tokenId` 只接受现有 8 位 hex。
- 事件不包含 raw target hint、坐标、描述、文本、URL、OCR、异常 message 或审批确认码。
- 每个 lifecycle 最多一条 intent、一条 boundary、一条 settlement；重复 finalize 不得重复写 settlement。

## 崩溃恢复

新增纯读取恢复器，扫描当前 WAL 及 `.1`/`.2` 代中**通过现有逐行校验**的 `action_lifecycle` 行，按 `lifecycleId` 归并。损坏行隔离，不连坐后续好行；无法证明链路完整的片段只产生带 `integrity` 标记的报告，不自动执行动作。

| 已见事件 | recovery 分类 | 允许动作 |
| --- | --- | --- |
| intent，无 boundary | `aborted-or-not-dispatched` | 可人工确认无副作用；不自动重试 |
| intent + boundary，无 settlement | `interrupted-post-boundary` | 必须重新感知同 surface；危险动作转人工/补偿评估 |
| intent + boundary + settlement | `settled` | 按 settlement 与 verification 事实报告；不升级为成功 |
| settlement 无 intent/boundary | `orphan-settlement` | 完整性告警，人工调查 |
| 同 id 重复 terminal | `duplicate-terminal` | 完整性告警，不覆盖先见事实 |
| 跨代缺 prefix | `incomplete-history` | 诚实标记，不声称完整 |

恢复报告有界：最多跟踪 256 个 lifecycle、每个最多 3 个事件；FIFO 驱逐并返回 `evicted` 计数。报告只含 secret-safe 摘要与 WAL seq/hash，不含原始载荷。root 启动时只生成/记录报告；第一版不自动恢复审批 in-flight 状态，不自动调用 compensation。

## 失败与一致性矩阵

1. intent 写失败：零 reserve、零 backend 调用、零 attempt 消费。
2. intent 成功、prepare 失败：写 settlement=`not-applicable`/aborted；不补偿。
3. reserve denied：写 pre-dispatch settlement；不补偿。
4. backend 抛错且未跨边界：写 aborted settlement；不补偿。
5. backend 抛错且已跨边界：写 failed/attempt-registered settlement；按既有补偿 observer 处理。
6. backend 成功、verification 异常：仍恰好结算；journal 不得改变 verification 结果。
7. boundary 写失败：不报告 `durablyRecorded=true`；按 post-boundary uncertainty 处理。
8. settlement 写失败：保留工具真实结果，同时 recovery 能发现中断；不得伪报 settled。
9. 进程在任意两步之间退出：重启恢复器按上表分类，零物理动作。

## 可证伪验收标准

### 核心与 WAL

- 默认关：新增 durable 测试在 enable/disable 两臂证明旧路径 WAL 行数、工具输出与 journal marker 数完全一致。
- intent 先行：fake prepare/backend 可断言 intent 已落 WAL 且 `inspectJournalWal` 绿。
- 三事件顺序恒为 `intent → boundary → settlement`，seq 严格递增，hash/WAL 链连续。
- intent 失败时 reserve/backend/settlement 调用次数均为 0。
- boundary 失败不产生成功声明；settlement 失败可被 recovery 归类为 interrupted。
- 旧 `AUDIT_PRE` 行、旧 WAL 与旧调用保持兼容；新行不会破坏旧巡检断言。

### 生命周期集成

- 自动 runner 成功、prepare 失败、reserve denied、边界前/后失败、verify 异常均写恰好一条 settlement。
- deferred runner 在 finalize 前最多 intent/boundary；finalize 幂等，重复调用只写一条 settlement。
- dry-run 记录模拟 boundary，但 `dispatched`/settlement 明确保留 dry-run 语义。
- click/type/scroll/hotkey/pointer/replay/autonomy 至少各一条真实接线 canary，证明 flags 被传递而非只在 config 中存在。

### Recovery 与安全

- 构造 intent-only、boundary-only、complete、orphan、duplicate、损坏行、跨代缺 prefix 七类夹具，分类全部匹配上表。
- 恢复器对坏行隔离，对好行继续；报告有界且返回准确 evicted 计数。
- 含 typed text、URL、OCR、token、confirm code、坐标与异常全文的夹具不得出现在 WAL 事件或 recovery JSON。
- recovery 不调用 backend、approval、escrow 或 compensation；用 throwing spies 证明零调用。
- 同一 token 重铸、旧 settlement 与新 plan 的场景仍由既有 exact planId 绑定保护，durable id 不绕过它。

### 工程闸

- 聚焦 core/journal/lifecycle/recovery/tool/replay 测试全绿。
- 完整 Node/Python、typecheck、build、source/dist smoke、traversal、wiring、cycle、discard、genesis 与 `git diff --check` 全绿。
- 新文件与新 config 字段进入 traversal registry/config docs；marker 不进入 replay、processScore 或 PROV action 视图。
- 文档明确证据边界：本版证明进程崩溃关联与恢复，不证明断电持久、真实跨平台 E2E 或任务成功率提升。

## 实施顺序

1. 在 journal 内提取通用同步 WAL commit，新增封闭 `action_lifecycle` marker 与有界读取原语；保持 `appendPreDispatch` 逐字节行为。
2. 新增中立 durable lifecycle journal adapter 与纯 recovery reducer；root 配置开关与磁盘路径校验。
3. 在 `src/actionLifecycle.ts` 的自动/deferred runner 接入 intent/boundary/settlement；所有工具自动继承。
4. 增加七类崩溃夹具、秘密排除、失败注入与真实工具/replay/autonomy 接线测试。
5. 更新 roadmap、config docs、traversal/wiring 与债务证据；执行完整验证后再评估是否值得进入默认开启 A/B。

## 实施证据

- `actionSpineLifecycleDurable=false` 缺省关闭；只有 `actionSpineLifecycle=true && actionSpineLifecycleDurable=true` 才创建同步 WAL 生命周期。关闭时零新增 WAL 行、零磁盘 I/O、零工具输出键变化。
- `src/actionLifecycleJournal.ts` 提供封闭事件 schema、canonical surface/tokenId/reason code 校验、随机 128-bit invocation id、trace digest 与有界恢复 reducer；未知字段、畸形 binding、raw token 与自由文本整行拒绝。
- `src/journal.ts` 提取通用同步 WAL commit，新增 `ACTION_LIFECYCLE_EVENT` / `kind:'action_lifecycle'`；旧 `AUDIT_PRE` 行 schema、哈希链、genesis HMAC、轮转与 fail-closed 行为保持不变。`readDurableActionLifecycleWal` 读取当前代与 `.1`/`.2`，坏行隔离、好行继续，并诚实标记缺失 genesis 或 boot>1 的不完整史。
- `src/actionLifecycleRecovery.ts` 组合读取与纯恢复；`registerAllGuards` 在 durable 开启且 journal 启用时于启动阶段生成只读恢复摘要。恢复器绝不调用 backend、approval、escrow 或 compensation。
- 自动与 deferred lifecycle 均按 `intent → boundary → settlement` 写入同一 invocation id。intent 失败在 prepare/reserve/dispatch 前拒绝；boundary 失败在物理调用前拒绝；settlement 失败保留真实工具结果，但恢复报告把仅有 intent/boundary 的实例列为 `interrupted-post-boundary`。deferred 重复 finalize 不重复写 settlement。
- click、drag、click_element、type、scroll、hotkey、replay、gated replay 与 autonomy 均透传 durable flag；live scroll、live replay 与 live autonomy click 测试证明真实接线，不只停留在 config 字段。
- 聚焦执法：durable core/journal/lifecycle/WAL 兼容 **76/76**；扩展 tool/replay/autonomy 回归 **170/170**；恢复/配置/genesis 收口 **49/49**。
- 完整 Node **6735 tests / 6726 pass / 0 fail / 9 skipped**（114899.5761ms）；完整 Python **1295 tests OK（2 skipped）**；typecheck PASS；build **400 files / 7128 KiB**、contentDigest **`9340e6d1864a`**；源码 smoke **398 modules**，dist smoke **399 modules + 400 hashes** 全部一致；配置文档 **210 字段 / 220 行**；遍历 **1171/1171**、wiring **764/764**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版证明进程崩溃后的执行事实关联、隔离与只读恢复；`appendFileSync` 仍只保证交付 OS，不宣称断电持久、真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。

## 暂缓项

- 真正断电持久需要 WAL `fsync` 与目录 fsync 的独立 opt-in，不能在本版把 `appendFileSync` 夸大为 power-loss safe。
- 跨进程并发写同一 WAL 需要文件锁/单写者治理，当前仍遵循 journal 单进程事实源。
- 自动恢复审批与补偿执行超出审计 journal 职权，必须另立安全设计。
