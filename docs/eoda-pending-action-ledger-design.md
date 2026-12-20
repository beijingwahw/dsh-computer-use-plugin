# Evidence-Bound EODA Pending-Action Temporal Ledger — 设计

## 1. 定位

本设计把 GUI agent 的 observation→action 过程拆为四个显式事件：**环境变化 E、观察可用 O、决策承诺 D、动作回执 A**（EODA），并维护一个可被新观察核对、修订或放弃的 pending action。直接参考 Chronotope 的 temporal failure 分类与 keep/update/redecide 思想，以及 NightWatch 对连续感知价值的论证。

能力名称：**Evidence-Bound EODA Pending-Action Temporal Ledger**。

它是默认关闭、确定性、秘密安全的观察/规划 sidecar：

- 不执行动作、不调用模型、不访问桌面或网络；
- 不自动更新坐标、文本或载荷，不自动派发，不替 planner 生成动作；
- 不替代 pre-dispatch freshness、Action Spine、DSS、Commit Contracts、宪法、审批、补偿或独立终局 oracle；
- 不把环境变化推断、宿主评估或 executor 自述升级为独立事实；
- 只回答“哪个时序阶段失效、当前 pending action 应 keep/update/redecide/abort、回执是否及时”，不宣布任务成功。

第一版不做：

- 不实现 NightWatch 0.8B watcher 或任何模型推断；
- 不实现 accelerator-resident 控制路径或 GPU 调度；
- 不自动 resolver 语义参数，不自动 late-bind 坐标/文本；
- 不持久化授权、审批、物理租约、窗口焦点或完成权；
- 不宣称复现 Chronotope 的 85.5% 延迟下降或 0%→100% 成功率收益。

## 2. 研究依据

- **Chronotope / One Step, Four Clocks**（[arXiv:2611.31522](https://arxiv.org/abs/2611.31522)）：E/O/D/A 四时钟；missed、stale、invalidated、late 分类；pending action 的 keep/update/redecide；Moving Balloon 更新 pending click 将成功率从 0% 提到 100%。
- **NightWatch**（[arXiv:2611.28947](https://arxiv.org/abs/2611.28947)）：0.8B System-1 watcher 连续监控；OSWorld 非推理墙钟 −33%、浪费 −53%，DynaCU-Bench 39.5%→44.2%。本项目先建立确定性事件/账本，再让未来 watcher 作为事件源接入。
- **Grounded Policy Learning**（[arXiv:2612.04357](https://arxiv.org/abs/2612.04357)）：动作必须对当前屏幕敏感，不能只由任务与历史推导。
- **Reliable Agentic Data Systems**（[arXiv:2611.36738](https://arxiv.org/abs/2611.36738)）：记录结果有效条件、输入变化、证据血缘与时间，在信息所在层确定性检查。

## 3. 总体结构

```text
host change notifier / observation adapter
              │ E / O
              ▼
   EodaPendingActionLedger ──► bounded EODA events + EDM
              ▲
              │ proposal / assessment
host policy + updater
              │
              ▼
   reconcile ──► keep / update / redecide / abort
              │
              │ commit D
              ▼
   Action Spine / DSS / Commit Contracts / executor
              │ receipt A
              ▼
   secret-safe snapshot + temporal diagnosis
```

事件源、语义评估器与参数 resolver 都是宿主可信端口。模型只能看到秘密安全摘要，不能直接写事件、评估结果或回执。

## 4. 核心类型

### 4.1 身份与时间

复用 `runtimeActionIdentity.ts`，避免与 DSS/Commit Contracts 漂移：

```ts
interface EodaActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

interface EodaEventTime {
  occurredAt: number | null; // 物理事件发生时间；未知为 null
  availableAt: number;       // 控制器获得该事件的时间
}
```

规则：

- `availableAt` 必须单调不减；回退事件记 `clock-rollback`，不改变旧状态；
- `occurredAt !== null` 时必须满足 `0 <= occurredAt <= availableAt`；
- D 的 `occurredAt` 不得早于其依赖 O 的 `availableAt`；
- A 的 `occurredAt` 已知时不得早于 D 的 `occurredAt`；
- 延迟到达的 E/A 可以携带较早 `occurredAt`，但 `availableAt` 仍须单调；
- evaluator-only 时间、任务 manifest 隐藏时间与未来信息不得作为控制器输入。

### 4.2 EODA 事件

```ts
type EodaEventKind = 'E' | 'O' | 'D' | 'A';
type EodaChangeOrigin = 'independent' | 'inferred' | 'unknown';
type EodaReceiptStatus = 'received' | 'failed' | 'unknown';

interface EodaEventInput {
  kind: EodaEventKind;
  time: EodaEventTime;
  topicDigests: string[];       // host-defined semantic topic SHA-256
  dependsOn: string[];          // earlier event ids only
  evidenceRefs: string[];       // Evidence Graph ev:<n>
  changeDigest?: string | null; // E only
  changeOrigin?: EodaChangeOrigin;
  observationDigest?: string | null; // O only, usually dHash
  action?: EodaActionIdentity;  // D only
  proposalId?: string;          // D only
  observationIds?: string[];    // O events used by D
  deadlineAt?: number | null;   // D only
  receiptDigest?: string | null; // A only
  receiptStatus?: EodaReceiptStatus;
  physicalDispatches?: number | null;
}

interface EodaEvent {
  eventId: string;              // eoda:evt:<n>
  kind: EodaEventKind;
  time: EodaEventTime;
  topicDigests: string[];
  dependsOn: string[];
  evidenceRefs: string[];
  changeDigest: string | null;
  changeOrigin: EodaChangeOrigin | null;
  observationDigest: string | null;
  action: EodaActionIdentity | null;
  proposalId: string | null;
  observationIds: string[];
  deadlineAt: number | null;
  receiptDigest: string | null;
  receiptStatus: EodaReceiptStatus | null;
  physicalDispatches: number | null;
  digest: string;
}
```

约束：

- 单事件最多 32 topic digests、16 dependencies、64 evidence refs、32 supporting observation ids；
- dependency 只能指向已可用事件，禁止自引用、前向引用与环；
- E 的 `changeOrigin=inferred` 必须依赖至少一个 O；`independent` 不得伪装成模型推断；
- O 必须具有非空 `observationDigest` 或至少一个 evidence ref；
- D 必须引用一个现存 proposal，且 `observationIds` 非空；
- A 必须引用已承诺 D，`receiptStatus=received/failed` 时必须提供 `receiptDigest`；`receiptStatus=unknown` 时不得伪造 `receiptDigest`；
- 原始 subject、claim、value、坐标、文本、窗口 ID、标题与载荷不进入事件。

### 4.3 Pending Action

```ts
type EodaPendingPhase = 'proposed' | 'committed' | 'receipted' | 'aborted' | 'expired' | 'unknown';

interface EodaArgumentBinding {
  nameDigest: string;          // SHA-256(argument name)
  valueDigest: string | null;  // null means explicitly unbound
  sourceObservationId: string | null;
  status: 'bound' | 'unbound' | 'stale' | 'unknown';
}

interface EodaPendingAction {
  proposalId: string;          // eoda:proposal:<digest>
  action: EodaActionIdentity;
  proposedAt: number;
  baseObservationIds: string[];
  requiredTopicDigests: string[];
  arguments: EodaArgumentBinding[];
  deadlineAt: number | null;
  phase: EodaPendingPhase;
  decisionEventId: string | null;
  receiptEventId: string | null;
  revision: number;
  supersedes: string | null;
  digest: string;
}
```

规则：

- 全局最多一个 pending action；新 proposal 仅在无 pending 或上一 pending 已终止时接受；
- proposal 的 action identity 必须与宿主注册/执行面即将评估的动作一致；
- `baseObservationIds` 必须引用已可用 O，且至少一个；
- `requiredTopicDigests` 用于判断哪些 E/O 与当前动作相关；话题语义由宿主定义，纯核只做 digest 集合运算；
- 参数绑定只存 name/value/source digest；`unbound` 是显式状态，不自动补值；
- `revision` 在 keep 时不增加，在成功 update 时增加；每次 update 必须保留 `supersedes` 链；
- `committed` 后 action identity 与参数绑定冻结，任何新观察只能产生诊断，不能改写已承诺动作；
- `receipted / aborted / expired / unknown` 都是终态；终态后新 proposal 使用新 ID。

### 4.4 宿主评估输入

纯核不理解“气球仍在移动”或“验证码已刷新”，只消费宿主可信评估：

```ts
type EodaOperationAssessment = 'valid' | 'invalid' | 'unknown';
type EodaArgumentAssessment = 'fresh' | 'stale' | 'unbound' | 'unknown';

interface EodaArgumentAssessmentInput {
  nameDigest: string;
  status: EodaArgumentAssessment;
  resolvedValueDigest?: string | null;
  sourceObservationId?: string | null;
}

interface EodaReconcileAssessment {
  assessedAt: number;
  basedOnObservationIds: string[];
  operation: EodaOperationAssessment;
  operationReasonCode?: string;
  arguments: EodaArgumentAssessmentInput[];
  evidenceRefs: string[];
}

interface EodaReconcileInput {
  at: number;
  assessment: EodaReconcileAssessment;
}
```

约束：

- `basedOnObservationIds` 必须引用已可用 O，且至少一个；
- `assessedAt <= at`，`at` 必须单调不减；
- 每个 argument name 最多出现一次；未知 argument 记 `unknown-argument`，不改变绑定；
- `operation=invalid` 必须带封闭 reason code；`unknown` 不得被当作 valid；
- resolver 只有提供 `resolvedValueDigest + sourceObservationId` 才能更新绑定；
- 评估异常、缺字段、空依据或跨 session/surface 证据均 fail-closed。

### 4.5 策略与限制

```ts
interface EodaTemporalPolicy {
  version: 1;
  maxObservationAgeMs: number;
  maxProposalAgeMs: number;
  maxCommitToReceiptMs: number;
  maxEvidenceAgeMs: number;
  requireIndependentChangeForInvalidation: boolean;
  allowInferredChanges: boolean;
}

interface EodaLedgerLimits {
  maxEvents?: number;
  maxPendingRevisions?: number;
  maxDiagnostics?: number;
  maxEvidenceRefsPerEvent?: number;
}
```

默认策略：`maxObservationAgeMs=2000`、`maxProposalAgeMs=10000`、`maxCommitToReceiptMs=5000`、`maxEvidenceAgeMs=60000`、`requireIndependentChangeForInvalidation=true`、`allowInferredChanges=true`。默认限制：512 events、32 pending revisions、128 diagnostics、64 evidence refs/event。所有列表有界 FIFO 驱逐并累计 omitted/evicted 计数；pending action 与其依赖事件在 pending 期间不可被驱逐。

## 5. 状态机

```text
idle ──propose──► proposed ──commit──► committed ──receipt──► receipted
                     │                     │
                     ├──abort──► aborted   ├──unknown──► unknown
                     └──expire──► expired  └──late/expire──► unknown
```

规则：

1. `propose` 仅在 idle 或上一 pending 已终态时接受；否则返回 `pending-action-exists`；
2. `reconcile` 只允许 proposed；committed 后只允许诊断，不允许 update/redecide；
3. `commit` 只允许 proposed，且 operation=valid、所有参数 bound/fresh、依据观察未超 policy 年龄；
4. `commit` 生成 D 事件并冻结 action identity、参数绑定与 deadline；
5. `receipt` 只允许 committed，生成 A 事件；receipt 的 availableAt 是控制器获得回执的时间，不冒充应用接收时间；
6. `abort` 允许 proposed，或 committed 但宿主明确证明未派发；已派发或派发未知只能记 unknown；
7. `expire` 允许 proposed 超过 deadline/maxProposalAge；committed 无回执只能记 `receipt-unknown` 或 `late`，不能伪造未派发；
8. 所有终态转换幂等；重复提交相同终局事件返回既有 receipt/diagnostic，不新增状态；
9. 非法转换记 `invalid-transition`，保留上一合法状态；
10. session/surface 变化、时钟回退、依赖环或证据绑定漂移都 fail-closed。

## 6. 时序诊断

封闭诊断码：

```ts
type EodaTemporalFailure = 'none' | 'missed' | 'stale' | 'invalidated' | 'late' | 'unknown';
type EodaRecommendation = 'keep' | 'update' | 'redecide' | 'abort' | 'none';
type EodaReasonCode =
  | 'invalid-event' | 'invalid-time' | 'clock-rollback' | 'invalid-dependency'
  | 'unknown-dependency' | 'dependency-cycle' | 'cross-session' | 'cross-surface'
  | 'pending-action-exists' | 'no-pending-action' | 'invalid-assessment'
  | 'observation-missing' | 'observation-stale' | 'evidence-missing' | 'evidence-stale'
  | 'evidence-conflicted' | 'evidence-invalidated' | 'evidence-superseded' | 'evidence-expired'
  | 'operation-invalid' | 'operation-unknown' | 'argument-stale' | 'argument-unbound'
  | 'argument-unknown' | 'unknown-argument' | 'proposal-expired' | 'deadline-passed'
  | 'missed' | 'stale' | 'invalidated' | 'late' | 'receipt-unknown'
  | 'invalid-transition' | 'capacity-exceeded' | 'keep' | 'update' | 'redecide' | 'abort';
```

判定顺序：

1. **unknown**：时间、依赖、证据或回执不足，无法证明时序；
2. **missed**：相关 E 的 `occurredAt` 早于 D，且 D 之前没有可用 O 覆盖该 topic；
3. **stale**：D 之前已有更新相关 O，但 D 的 `observationIds` 未包含它；
4. **invalidated**：相关 E 发生在 D 之后、A 之前；若 policy 要求 independent change，则 inferred E 只能产生 suspected/unknown，不能单独定论；
5. **late**：A 的 `occurredAt` 已知且晚于 D 的 `deadlineAt`；仅 `availableAt` 晚不证明应用接收晚；
6. **none**：以上均不成立，且 D 使用的观察新鲜、证据绑定有效。

E/O/D/A 间隔只使用已知时间：`E→O`、`O→D`、`D→A`、`E→A`；未知 occurredAt 的间隔为 null，不补零。

## 7. Reconcile 算法

```ts
interface EodaRecommendationResult {
  at: number;
  proposalId: string | null;
  phase: EodaPendingPhase | 'idle';
  recommendation: EodaRecommendation;
  temporalFailure: EodaTemporalFailure;
  reasonCodes: EodaReasonCode[];
  relevantEventIds: string[];
  supportingObservationIds: string[];
  digest: string;
}
```

pre-commit 规则：

1. 无 pending → `none/no-pending-action`；
2. 评估无效、缺证据、时钟回退或跨绑定 → `abort`，reason 保留封闭码；
3. operation=invalid → `redecide`；
4. operation=unknown → `redecide`，不得 keep；
5. deadline/maxProposalAge 已过 → `abort/deadline-passed`；
6. 存在 stale/unbound/unknown argument：
   - 若宿主提供 fresh resolved value + source O → `update`；
   - 否则 `redecide`；
7. 存在更新相关 O 或相关 E 未被当前依据覆盖 → `update` 或 `redecide`，取决于 operation 是否仍 valid；
8. operation=valid、所有参数 fresh/bound、依据观察新鲜且无相关新变化 → `keep`。

post-commit 规则：

- 只计算 `none/missed/stale/invalidated/late/unknown`，不再返回 update/redecide；
- A 未到达且超过 maxCommitToReceiptMs → `unknown/receipt-unknown`；
- A 到达后按第 6 节生成终局诊断；
- 诊断不能撤回已承诺 D，也不能把 executor 的 no_effect/error 升级为 progress。

## 8. Evidence Graph 绑定

每次 `fold` 接收：

```ts
interface EodaFoldInput {
  evidenceGraph: EvidenceGraphSnapshotData;
  asOf: number;
}
```

绑定规则：

1. 复用 `validateEvidenceGraphSnapshot` / `projectEvidenceRef`，避免与 DSS/Workflow 语义漂移；
2. 只接受 sessionId/surface 与 ledger 精确匹配的 `ev:<n>` 节点；
3. E/O/D/A 与 assessment 的 evidenceRefs 取并集，按 node id 稳定排序；
4. 缺节点、过期、冲突、失效、supersede、expired 都进入 reasonCodes；required 证据失败时 pre-commit fail-closed；
5. inferred E 必须能追溯到至少一个 O；independent E 必须由宿主显式声明，纯核不自行从像素推断；
6. Evidence Graph 只保存观察/事件投影，不保存授权、审批、物理租约或完成权；
7. 图故障不改变既有安全门，但启用 EODA 的世界动作不得因缺证据静默 allow。

## 9. 快照与统计

```ts
interface EodaEventSnapshot {
  eventId: string;
  kind: EodaEventKind;
  occurredAt: number | null;
  availableAt: number;
  topicDigests: string[];
  dependsOn: string[];
  evidenceRefs: EvidenceRefProjection[];
  changeDigest: string | null;
  changeOrigin: EodaChangeOrigin | null;
  observationDigest: string | null;
  actionDigest: string | null;
  proposalId: string | null;
  observationIds: string[];
  deadlineAt: number | null;
  receiptDigest: string | null;
  receiptStatus: EodaReceiptStatus | null;
  physicalDispatches: number | null;
  digest: string;
}

interface EodaPendingSnapshot {
  proposalId: string;
  actionDigest: string;
  proposedAt: number;
  baseObservationIds: string[];
  requiredTopicDigests: string[];
  arguments: EodaArgumentBinding[];
  deadlineAt: number | null;
  phase: EodaPendingPhase;
  decisionEventId: string | null;
  receiptEventId: string | null;
  revision: number;
  supersedes: string | null;
  evidenceRefs: EvidenceRefProjection[];
  digest: string;
}

interface EodaSummary {
  sessionDigest: string;
  surfaceDigest: string | null;
  phase: EodaPendingPhase | 'idle';
  pending: boolean;
  events: number;
  byKind: Record<EodaEventKind, number>;
  recommendations: Record<EodaRecommendation, number>;
  temporalFailures: Record<EodaTemporalFailure, number>;
  lastReasonCodes: EodaReasonCode[];
  pendingRevision: number;
}

interface EodaDiagnostic {
  code: EodaReasonCode;
  at: number;
  eventId?: string;
  proposalId?: string;
  digest: string;
}

interface EodaStats {
  eventsRecorded: number;
  evictedEvents: number;
  proposals: number;
  updates: number;
  commits: number;
  receipts: number;
  aborts: number;
  expirations: number;
  unknowns: number;
  reconciliations: number;
  omittedDiagnostics: number;
}

interface EodaSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  policyDigest: string;
  foldedAt: number;
  events: EodaEventSnapshot[];
  pending: EodaPendingSnapshot | null;
  lastRecommendation: EodaRecommendationResult | null;
  diagnostics: EodaDiagnostic[];
  summary: EodaSummary;
  stats: EodaStats;
  digest: string;
}
```

快照规则：

- `summary.events/byKind` 只统计当前 retained events；`stats.eventsRecorded` 统计历史总数，驱逐后不减少；recommendation/temporalFailure 计数统计历史累计；
- 原始 session/surface、action target/payload、坐标、文本、窗口 ID、标题、证据 subject/claim/value 都不进入；
- 事件、pending、recommendation、diagnostic 均使用 canonical SHA-256；
- `verifyEodaSnapshot(snapshot)` 重新计算所有 digest、dependency 引用、summary/stats 计数与终态一致性；
- 防御性副本：调用方修改 snapshot 不得改变 ledger；
- FIFO 驱逐不得破坏 pending 依赖；必须驱逐时先将 pending 保守置 unknown 并记 `capacity-exceeded`；
- snapshot 不包含授权、审批、物理租约或完成权。

## 10. 确定性纯核 API

```ts
interface EodaLedgerOptions {
  sessionId: string;
  surface: string | null;
  policy?: Partial<EodaTemporalPolicy>;
  limits?: EodaLedgerLimits;
  now?: () => number;
}

interface EodaLedgerPort {
  recordEvent(input: EodaEventInput): EodaEvent | null; // E/O only; D/A via commit/receipt
  propose(input: EodaProposalInput): EodaPendingAction | null;
  reconcile(input: EodaReconcileInput): EodaRecommendationResult;
  update(input: EodaUpdateInput): EodaPendingAction | null;
  commit(input: EodaCommitInput): EodaEvent | null;
  recordReceipt(input: EodaReceiptInput): EodaEvent | null;
  abort(input: { proposalId: string; at: number; reasonCode: EodaReasonCode; physicalDispatches?: number | null }): EodaPendingAction | null;
  expire(at: number): EodaPendingAction | null;
  fold(input: EodaFoldInput): EodaSnapshot | null;
  summary(): EodaSummary;
  snapshot(): EodaSnapshot;
  reset(): void;
}

interface EodaUpdateInput {
  proposalId: string;
  at: number;
  assessment: EodaReconcileAssessment;
  evidenceRefs: string[];
}

interface EodaCommitInput {
  proposalId: string;
  at: number;
  assessment: EodaReconcileAssessment;
  evidenceRefs: string[];
}

interface EodaProposalInput {
  action: EodaActionIdentity;
  proposedAt: number;
  baseObservationIds: string[];
  requiredTopicDigests: string[];
  arguments: EodaArgumentBinding[];
  deadlineAt: number | null;
  evidenceRefs: string[];
}

interface EodaReceiptInput {
  proposalId: string;
  time: EodaEventTime;
  receiptStatus: EodaReceiptStatus;
  receiptDigest?: string | null;
  physicalDispatches?: number | null;
  dependsOn?: string[];
  evidenceRefs?: string[];
}
```

行为：

- 所有写操作纯同步、无 I/O、无模型、无网络；
- 任一非法输入返回 null/封闭失败，不抛异常，不部分水合；
- `recordEvent` 只接受 E/O，不自动推断语义，只验证结构、时间、依赖与绑定；D/A 必须通过 `commit/recordReceipt` 生成；
- `reconcile` 只返回建议，不修改 pending；宿主显式调用 `update` 应用已解析参数，或调用 `commit` 冻结动作；
- `update` 只允许 proposed，重新验证 operation/argument/evidence/deadline，成功后 revision+1 并记录 supersedes；失败保留旧 pending；
- `commit` 不信任旧 recommendation，必须重新验证 operation=valid、参数 fresh/bound、证据新鲜且未过 deadline；
- committed 后调用 `abort` 必须提供 `physicalDispatches=0`；null 或正数只能进入 unknown；
- `fold` 只重验 Evidence Graph 与诊断，不恢复授权或完成权；
- `reset` 清除运行态与统计，不改变 policy。

### 10.1 生产 Runtime Adapter API（已落地）

```ts
class EodaRuntime {
  recordObservation(snapshot: WorldSnapshot, evidenceRefs?: readonly string[]): EodaEvent | null;
  recordChanges(observationIds?: readonly string[]): Promise<void>;
  propose(
    action: RuntimePolicyAction,
    observationId?: string | null,
    evidenceRefs?: readonly string[],
    deadlineAt?: number | null,
  ): EodaPendingAction | null;
  reconcile(
    observationIds?: readonly string[],
    evidenceRefs?: readonly string[],
    snapshotDhash?: string | null,
  ): Promise<EodaRecommendationResult | null>;
  ensureCommitted(action: RuntimePolicyAction, surface?: string | null): Promise<boolean>;
  recordReceipt(input: Omit<EodaReceiptInput, 'proposalId' | 'receiptStatus' | 'receiptDigest'> & {
    outcome: 'progress' | 'no_effect' | 'regress' | 'error';
  }): EodaEvent | null;
  settle(result: ExecOutcome, physicalDispatches: number | null, occurredAt?: number | null): void;
  close(at: number): void;
}
```

- `propose(..., deadlineAt)` 只接受宿主已知的绝对截止时间；省略为 null，不根据任务文本或模型输出推断 deadline。
- 异步 assessor 的 `assessedAt` 在调用前捕获；await 期间时钟前进不会把未来时间伪装成评估时间。
- `settle(..., occurredAt)` 只接受宿主独立已知的回执发生时间；未知保持 null，A 的 `receiptDigest` 也为 null。
- `recordReceipt` 将 `physicalDispatches=null` 映射为 unknown、正数映射为 received、零映射为 failed；runtime 不执行动作或升级 executor outcome。

## 11. 生产集成顺序（已落地）

生产集成已按以下顺序完成：

1. `src/autonomy/eodaLedger.ts`：纯核、快照验证器、封闭枚举与秘密安全投影；
2. `src/autonomy/eodaRuntime.ts`：把 autoPilot/runtime 事件翻译为 EODA 输入，构造 action identity，记录 dispatch attempt 与真实 receipt；
3. `buildAutonomyStack`：仅当 `autonomyEodaLedger=true` 且 session/surface/Evidence Graph 端口在场时铸栈；显式注入优先；
4. autoPilot：
   - 感知成功后记录 O；
   - policy 返回后记录 proposal，但在所有宪法/审批/DSS/Commit/freshness 门通过后才记录 D；
   - executor 返回后记录 A；`physicalDispatches` 未知保持 null；
   - 新观察到达时调用 reconcile，向自定义 policy 提供秘密安全摘要；
5. `PolicyContext.eoda`、`PilotResult.eoda`、`autonomous_run` / `autonomy_resume` 的 `eoda_ledger` 锚点；
6. 内置 `PolicyEngine` 第一版忽略摘要，不自动发明 update/redecide；
7. 动态 fixture A/B：moving target、disappearing opportunity、expiring value、displaced control、reversing action 与 no-regression；比较 stale dispatch、诊断准确率、更新成功率、延迟与清理（已完成，见 §16）。

EODA 与 DSS/Commit 的顺序：先评估 EODA recommendation，再过 DSS 与 Commit Contracts，最后进入 Action Spine。EODA 的 abort 只能阻止本次派发，不能覆盖其他安全门的 deny，也不能把其他门的 allow 升级为任务成功。

## 12. 测试与验收

纯核测试至少覆盖：

- E/O/D/A 基本生命周期与幂等终态；
- 相同 O→A 延迟下 missed/stale/invalidated/late 的区分；
- occurredAt 未知、availableAt 延迟、时钟回退与跨 session/surface；
- dependency 前向引用、未知引用、环与容量驱逐；
- keep/update/redecide/abort 规则与 unknown fail-closed；
- committed 后冻结，不能被新观察改写；
- Evidence Graph 缺失、过期、冲突、失效、supersede 与精确绑定；
- 秘密安全、防御性副本、canonical digest 与语义防篡改；
- 单 pending、revision 上限、diagnostic/event FIFO 与 omitted 计数；
- dist 直接模块导入，不拉入全栈 barrel。

验收门槛：

- typecheck、build、smoke:dist、focused tests、full test/verify 全绿；
- traversal/wiring/integrity/mutation 棘门通过；
- 真实动态 fixture A/B 只有在该诊断能减少 stale/invalidated/late 派发且 no-regression 不回退时才考虑继续；
- 任何模型收益、跨平台或 SOTA 声明都不在验收范围内。

## 13. 边界

EODA Ledger 只证明“宿主声明的事件、依赖、评估与回执可以被确定性记录、绑定和诊断”。它不证明环境语义正确、watcher 识别正确、resolver 更新正确或任务成功；不替代真实用户应用与长程任务验证。第一版保持默认关闭，不调用模型、不自动派发、不持久化授权。

## 14. 纯核实现验证 Snapshot（2026-12-05）

EODA Pending-Action Temporal Ledger 确定性纯核已实现并通过发布验证；本快照记录纯核阶段，随后已完成默认关闭的生产集成（见第 15 节）。

- 实现：`src/autonomy/eodaLedger.ts`（1179 行），公开 `EodaPendingActionLedger` 与 `verifyEodaSnapshot`；纯核测试 `test/autonomy.eodaLedger.test.ts`（276 行，7 tests）；发布 dist 测试 `test/distEodaLedgerCoverage.test.ts`（82 行，2 tests）。
- 聚焦验证：typecheck PASS；EODA 纯核与 dist **9/9 PASS**；`python scripts/bug_class_lint.py --strict` 零 BC-1..BC-5 命中。
- 构建：`npm run build` PASS，**444 files**，content digest **`f3e273a21e7d`**；`npm run smoke:dist` PASS，**443 dist modules import clean（1 skipped）**，manifest 444 files 哈希一致。
- 全量：**7408 tests / 7399 pass / 0 fail / 9 skipped**。首次全量出现 1 个 `r33.stepPace` 负载敏感失败，隔离复跑 **3/3 PASS**，未改代码；第二次全量复跑绿色。
- 完整 verify：PASS；覆盖棘门 **7408 tests / 7398 pass / 9 skipped**、全局行覆盖 **89.37%**（bench 89.87% · dist 69.06% · scripts 74.49% · src 96.34%）；traversal **1333/1333**；wiring **777/777**；benchmark integrity **25/25**；mutation ratchet **100%**。
- EODA 聚焦覆盖率：line **90.59%** · branch **71.51%** · functions **91.45%**。
- 治理：新源/测试文件已登记 traversal；`EodaPendingActionLedger` 以 `unwired-organ` 明确登记为“纯核已实现、生产集成下一任务”，`verifyEodaSnapshot` 以 `test-only` 登记；无幽灵豁免。
- 证据边界：上述结果只证明宿主声明的 E/O/D/A 事件、pending action、评估与回执可被确定性记录、绑定和诊断；不证明真实动态任务收益、watcher/resolver 语义正确、OSWorld 2.0、OS-Omni、跨平台能力或 SOTA。

## 15. 生产集成验证 Snapshot（2026-12-07）

EODA 已以 `autonomyEodaLedger=false` 默认关闭接入生产栈；只有宿主显式注入可信 assessor、Evidence Graph 与稳定 surface 绑定时才构造 ledger/runtime。自动环在完整感知后记录 O，在策略动作最终确定后创建 proposal，在 freshness/tutorial 门后消费 keep/update/redecide/abort；D 只在 DSS、Commit Contracts 与 Action Spine 前置门通过后、真实派发边界前记录，A 使用 executor 的真实 `physicalDispatches`，未知回执保持 `receiptStatus=unknown` 且不伪造 digest。

- 生产接线：`buildAutonomyStack` / `createExecute` / Action Spine / 输入保持 / 宏派发 / `autoPilot` / `PolicyContext.eoda` / `PilotResult.eoda` / `autonomous_run` 与 `autonomy_resume` 正常、trust-vetoed 和失败锚点；EODA recommendation 先于 DSS，D 后于 DSS/Commit，Action Spine 仍是最后物理边界。
- 故障语义：缺 assessor/Evidence Graph/surface 绑定在感知与物理动作前 fail-closed；assessor/change-source 故障、非法 proposal、非 keep recommendation、action/surface 不匹配均零物理派发；dispatch 后异常保守记录 unknown A。
- 秘密安全：快照只含 digest、封闭枚举、计数、时间和 Evidence Graph 投影；原始 session/surface、target、payload、文本、窗口 ID 与截图不进入锚点。resume 不恢复 pending、授权、审批、物理租约或完成权。
- 测试：`test/autonomy.eodaLedger.test.ts`（359 行，10 tests）、`test/autonomy.eodaRuntime.test.ts`（247 行，10 tests）、`test/autonomy.eoda.integration.test.ts`（415 行，11 tests）、`test/distEodaLedgerCoverage.test.ts`（82 行，2 tests）、`test/distEodaRuntimeCoverage.test.ts`（80 行，2 tests）、`test/eodaDynamicBenchmarkCore.test.ts`（149 行，4 tests）；EODA 源/发布/动态 A/B 与 DSS/Commit 回归联合聚焦 **69/69 PASS**。
- 构建：`npm run build` PASS，**445 files**，content digest **`d53dc468433b`**；`npm run smoke:dist` PASS，**444 dist modules import clean（1 skipped）**，manifest SHA-256 **`82166bb45ea3797d783ea937b1b1938708ab38ede423f2f2a57b7ce79c8eccc7`**。
- 全量 verify：PASS；**7438 tests / 7429 pass / 0 fail / 9 skipped**，全局行覆盖 **89.39%**（bench 90.05% · dist 68.98% · scripts 74.49% · src 96.37%）；traversal **1341/1341**、wiring **776/776**、benchmark integrity **25/25**、mutation ratchet **100%**；BC-1..BC-5 零命中。
- 治理：`EodaPendingActionLedger` 已生产接线并移出 `unwired-organ`；`verifyEodaSnapshot` 保持 `test-only`；新源/测试全部在 traversal 在册，无幽灵豁免。
- 证据边界：上述结果证明生产边界接线、确定性生命周期与故障语义；不包含 watcher 模型、自动 resolver、OSWorld 2.0/OS-Omni、跨平台或 SOTA 声明。

## 16. 真实动态 Fixture 配对 A/B Snapshot（2026-12-07）

新增 `bench/eodaDynamicBenchmarkCore.mjs` 与 `bench/probe-eoda-dynamic-fixture-ab.mjs`，在独立 Python/Tk Windows fixture 上运行 moving-target、disappearing-opportunity、expiring-value、displaced-control、reversing-action、no-regression 六场景；每场景两轮、轮内交替 control/eoda，共 24 行。探针使用生产 `buildAutonomyStack` / `createExecute` / Action Spine 与真实鼠标点击，assessor/change source/恢复控制器均由宿主可信注入。

- 结果：**24/24 行与 6/6 场景 PASS**。control 12 次物理派发中 8 次陈旧、2 次 decoy 错误命中；EODA 8 次物理派发中 0 陈旧、0 错误命中，4 次 update 后显式恢复全部正确命中，reversing 2/2 诊断 `invalidated`，no-regression 两臂均 2/2 正确命中。
- 诊断：EODA 12/12 正确；平均延迟 control **773ms**、EODA **772.58ms**，本实验不宣称延迟收益。
- 运行时补齐：`EodaRuntime.propose` 支持显式 `deadlineAt`；异步 assessor 使用调用前捕获的 `assessedAt`，不能伪造未来时间；`settle` 可接收宿主已知回执 `occurredAt`，未知仍默认 null；post-commit 诊断把 `invalidated/stale/late` 等封闭 failure 同步写入 reason codes。
- 证据：[`probe.json`](../bench/evidence/eoda-dynamic-fixture-ab/probe.json)；rows digest `9e865b883c4803a1d2f08c26cf49ba172c69b1cfdcd1ff46a1a792cfeee191a5`，report digest `42350311734840a2a379aea37be5ef30ab4cc0d7e6e66df0a9c8697de13717ef`；dist manifest SHA-256 `82166bb45ea3797d783ea937b1b1938708ab38ede423f2f2a57b7ce79c8eccc7` 与当前构建一致。
- 秘密安全：报告只保存 fixture/window digest、封闭枚举与计数，不保存原始 PID、坐标、executor note、文本或窗口 ID。
- 清理：fixture 退出、残留窗口 0、临时目录删除、backend 停止、fetch/click 恢复，零远程 fetch。
- 边界：更新后的重新观察与重试由探针宿主显式完成，不能归因于自动 resolver；invalidated 场景使用宿主已知回执时间，未知回执时间仍保持 unknown。受控 fixture 不证明真实长程任务、跨平台或 SOTA。
