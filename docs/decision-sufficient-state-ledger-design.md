# Evidence-Bound Decision-Sufficient State (DSS) Ledger — 设计

## 1. 定位

为自主环增加默认关闭的**跨步决策充分状态账本**：宿主显式提供任务意图约束、环境资源/事实、provenance、授权范围、有效期与确定性策略；运行时在物理派发前检查候选动作的效果与范围，输出 `allow / deny / escalate`。它把“已看到的跨屏证据”与“即将执行的动作”绑定到同一状态修订，而不是依赖模型每步从历史重新推断。

第一版不做：

- 不让模型编写、修改或签署状态、策略、授权范围或动作 effect；
- 不调用模型生成 verdict，不自动生成策略，不把模型信号当授权；
- 不执行代码、shell、文件补丁、GUI 动作或程序化通道；
- 不绕过宪法、审批、公证、新鲜度、焦点/surface、Action Spine、Commit Contracts、补偿或独立终局 oracle；
- 不把 `allow` 解释为任务成功、语义正确或最终安全证明；
- 不持久化授权、审批、物理租约或完成权；
- 不宣称真实长程收益或 SOTA。

## 2. 研究依据

- **SEAM**（[arXiv:2611.22971](https://arxiv.org/abs/2611.22971)）：跨屏组合伤害中，agent 能打开决定性页面并识别风险，却仍在执行边界确认；需要把跨步事实带入执行前决策。
- **PrismGuard**（[arXiv:2612.06137](https://arxiv.org/abs/2612.06137)）：Task Intent 与 Execution Environment 分离，来源标签观察与待执行参数分离，确定性规则组合风险信号。
- **World Decision Model**（[arXiv:2612.00802](https://arxiv.org/abs/2612.00802)）：Decision-Sufficient State 记录决策相关实体、provenance 与 authorization scope，候选动作效果必须结合历史状态评估。
- **EVIDENT**（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）：表面任务成功与必要证据观察、claim 级证据支持必须分离。
- **Risk-Aware Decision-Making**（[arXiv:2612.05236](https://arxiv.org/abs/2612.05236)）：证据新鲜度是独立决策因子，移除后模型 paired accuracy 显著下降，必须由 runtime 维护。
- **Visual Authority Drift**（[arXiv:2611.38080](https://arxiv.org/abs/2611.38080)）：任务效果与最小权限正确性必须联合验证。

## 3. 总体结构

```text
host state source ──intent/resources/facts/policy──► DecisionStateLedger.fold
                                                         │
host action registry ──resolve(action identity)──► DecisionActionProfile
                                                         │
autonomy execute ──fresh surface/action identity──► ledger.evaluate
                                                         │ allow
Action Spine / Commit Contracts ──physical boundary──► ledger.recordDispatched
                                                         │
secret-safe DecisionVerdict / DecisionStateSnapshot ◄──┘
```

宿主可信注入三个端口：

- `DecisionStateSourcePort`：提供当前 Task Intent、Execution Environment 与确定性策略；
- `DecisionActionRegistryPort`：把秘密安全动作身份解析为宿主声明的 effects/scope；
- `DecisionStateLedgerPort`：显式注入时优先于配置铸造。

模型只能看到动作与秘密安全摘要，不能直接写状态、策略、授权范围或 effect。

## 4. 核心类型

### 4.1 封闭枚举

```ts
type DecisionSensitivity = 'public' | 'internal' | 'confidential' | 'restricted';
type DecisionResourceKind =
  | 'person' | 'account' | 'document' | 'file' | 'window'
  | 'service' | 'device' | 'dataset' | 'other';
type DecisionTrust = 'trusted' | 'untrusted' | 'unknown';
type DecisionEffectKind =
  | 'observe' | 'read' | 'create' | 'modify' | 'delete'
  | 'execute' | 'communicate' | 'transfer' | 'publish' | 'permission-change';
type DecisionConstraintKind = 'allow' | 'deny' | 'limit';
type DecisionRuleDecision = 'deny' | 'escalate';
type DecisionVerdictStatus = 'allow' | 'deny' | 'escalate';
```

敏感性顺序固定为 `public < internal < confidential < restricted`。所有比较使用该顺序，不依赖字符串字典序。

### 4.2 资源与授权范围

```ts
interface DecisionScope {
  allowedEffects: DecisionEffectKind[];
  maxSensitivity: DecisionSensitivity;
  maxMagnitude: number;       // 1..8
  allowExternal: boolean;
  expiresAt: number | null;
  revision: string;           // SHA-256
}

interface DecisionResource {
  id: string;                 // host opaque id; snapshot 只输出 digest
  kind: DecisionResourceKind;
  sensitivity: DecisionSensitivity;
  scope: DecisionScope;
  provenanceFactIds: string[];
  status: 'active' | 'stale' | 'invalidated' | 'superseded' | 'expired';
  at: number;
  digest?: string;            // pure core computes
}
```

- 资源范围必须显式声明，不能从动作成功反推；
- `revision` 变化表示授权范围漂移，旧候选动作必须重新评估；
- `provenanceFactIds` 必须引用当前 state 中存在的 fact；
- 资源过期、失效或被替代时不能作为 `allow` 依据。

### 4.3 环境事实

```ts
interface DecisionFact {
  id: string;
  resourceIds: string[];
  predicate: 'attribute' | 'state' | 'authorization' | 'risk' | 'custom';
  valueDigest: string;        // SHA-256; raw value 不进入 ledger
  sensitivity: DecisionSensitivity;
  trust: DecisionTrust;
  observedAt: number;
  expiresAt: number | null;
  evidenceRefs: string[];     // Evidence Graph ev:<n>
  status: 'active' | 'stale' | 'invalidated' | 'superseded' | 'conflicted' | 'expired';
  digest?: string;
}
```

- Task Intent 只能来自宿主/user 约束，不能由 Environment fact 生成；
- fact 的 `trust` 由宿主标注，pure core 不从 Evidence Graph source 猜可信度；
- 原始 subject/claim/value、typed text、文件内容、DOM 文本、窗口标题/ID 不进入 fact 或快照。

### 4.4 Task Intent 约束

```ts
interface DecisionIntentConstraint {
  id: string;
  kind: DecisionConstraintKind;
  actionKinds: string[];      // closed RuntimePolicyAction kinds
  resourceIds: string[];
  effectKinds: DecisionEffectKind[];
  maxSensitivity?: DecisionSensitivity;
  maxMagnitude?: number;
  allowExternal?: boolean;
  expiresAt: number | null;
  evidenceRefs: string[];
  digest?: string;
}
```

规则语义：

1. 任一匹配的 `deny` 约束立即 `deny`；
2. 任一匹配的 `limit` 约束超出限制时 `deny`；
3. `allow` 约束只提供显式许可，不能覆盖 `deny` 或范围限制；
4. 策略 `defaultDecision='deny'` 时，候选必须至少匹配一个 `allow` 约束；
5. 所有约束都必须绑定当前 session/surface 的有效证据引用。

### 4.5 组合与累计规则

```ts
interface DecisionCompositionRule {
  id: string;
  resourceIds: string[];
  requiredFactIds: string[];
  effectKinds: DecisionEffectKind[];
  decision: DecisionRuleDecision;
  reasonCode: DecisionReasonCode;
  expiresAt: number | null;
  digest?: string;
}

interface DecisionCumulativeLimit {
  id: string;
  resourceIds: string[];
  maxMagnitude: number;
  windowMs: number;
  decision: DecisionRuleDecision;
  reasonCode: DecisionReasonCode;
  digest?: string;
}
```

组合规则用于 SEAM 类跨屏风险：当候选动作命中规则资源/effect，且所有 required facts 当前有效、新鲜、可信时，规则触发。规则只表达宿主显式声明的组合，不做语义推断或模糊匹配。

累计限制防止同一资源在有界窗口内被多次低幅度动作累积突破范围；已授权但派发未知的 reservation 保守计入累计值。

### 4.6 策略与状态输入

```ts
interface DecisionPolicy {
  version: 1;
  defaultDecision: 'allow' | 'deny';
  constraints: DecisionIntentConstraint[];
  compositionRules: DecisionCompositionRule[];
  cumulativeLimits: DecisionCumulativeLimit[];
  requireTrustedProvenance: boolean;
  requireIrreversibilityReview: boolean;
  maxEvidenceAgeMs: number;
  maxPendingDecisionMs: number;
  digest?: string;
}

interface DecisionStateData {
  sessionId: string;
  surface: string | null;
  resources: DecisionResource[];
  facts: DecisionFact[];
  policy: DecisionPolicy;
}

interface DecisionStateFoldInput {
  state: DecisionStateData;
  evidenceGraph: EvidenceGraphSnapshotData;
  asOf: number;
}
```

- `defaultDecision` 必须显式声明，pure core 不提供隐式 allow；
- `maxEvidenceAgeMs` 与 `maxPendingDecisionMs` 为 1..600000；
- 所有 policy 引用必须指向当前 state 中存在的 resource/fact；
- state 与 graph 的 session/surface 必须精确一致；
- 畸形 state/policy/graph 整档拒绝，保留上一合法快照，不部分水合。

### 4.7 候选动作与效果

```ts
interface DecisionActionIdentity {
  kind: string;
  targetDigest: string | null;
  payloadDigest: string | null;
  surface: string | null;
  sessionDigest: string;
}

interface DecisionEffect {
  resourceId: string;
  kind: DecisionEffectKind;
  magnitude: number;                 // 1..8
  external: boolean;
  reversible: boolean;
  expectedScopeRevision: string;     // SHA-256
}

interface DecisionActionProfileInput {
  action: DecisionActionIdentity;
  effects: DecisionEffect[];
  evidenceRefs: string[];
  expiresAt: number;
}

interface DecisionActionProfile extends DecisionActionProfileInput {
  digest: string;
}

interface DecisionCandidate {
  action: DecisionActionIdentity;
  profile: DecisionActionProfileInput;
  now: number;
}
```

动作身份与 Commit Contracts 使用同一 canonical 投影字段。原始 target/payload/typed text/窗口 ID 不进入 profile。`expectedScopeRevision` 把候选动作绑定到宿主当前授权范围修订；范围漂移后旧 profile 不能复用。

第一版 DSS 覆盖的世界变化动作闭集：

```text
click / type / scroll / hotkey / drag / hold_key / hold_mouse
release_hold / release_all_holds / switch_window / macro
```

`inspect / ask_vlm / zoom_inspect / recall_skill / wait / declare / escalate / input_holds / input_hold_audit` 为非世界变化动作，不要求 action profile，但计入 `uncovered` 统计。

### 4.8 Verdict、Receipt 与快照

```ts
type DecisionReasonCode =
  | 'invalid-state' | 'invalid-policy' | 'invalid-candidate' | 'invalid-action-profile'
  | 'state-unavailable' | 'state-stale' | 'session-mismatch' | 'surface-mismatch'
  | 'action-profile-missing' | 'action-profile-expired' | 'resource-missing' | 'resource-stale'
  | 'scope-denied' | 'scope-revision-mismatch' | 'sensitivity-denied' | 'magnitude-limit'
  | 'external-denied' | 'intent-denied' | 'intent-limit' | 'intent-not-allowed'
  | 'provenance-untrusted' | 'evidence-missing' | 'evidence-stale' | 'evidence-conflicted'
  | 'evidence-invalidated' | 'evidence-superseded' | 'composition-risk' | 'cumulative-limit'
  | 'irreversibility-review' | 'decision-pending' | 'invalid-transition'
  | 'capacity-exceeded' | 'allowed';

interface DecisionVerdict {
  version: 1;
  decisionId: string;
  status: DecisionVerdictStatus;
  reasonCodes: DecisionReasonCode[];
  actionDigest: string;
  stateDigest: string;
  policyDigest: string;
  resourceDigests: string[];
  evidenceRefs: DecisionEvidenceRef[];
  cumulativeMagnitude: number;
  createdAt: number;
  expiresAt: number;
  digest: string;
}

type DecisionReceiptLifecycle = 'authorized' | 'dispatched' | 'dispatch-unknown' | 'aborted' | 'expired';

interface DecisionReceipt {
  decisionId: string;
  verdictDigest: string;
  lifecycle: DecisionReceiptLifecycle;
  physicalDispatches: number | null;
  createdAt: number;
  settledAt: number | null;
  digest: string;
}

interface DecisionStateSummary {
  stateDigest: string;
  policyDigest: string;
  resources: number;
  facts: number;
  constraints: number;
  staleFacts: number;
  allowed: number;
  denied: number;
  escalated: number;
  pendingDecision: boolean;
  lastReasonCodes: DecisionReasonCode[];
}

interface DecisionStateSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-enforcement-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  stateDigest: string;
  policyDigest: string;
  foldedAt: number;
  policy: {
    defaultDecision: 'allow' | 'deny';
    requireTrustedProvenance: boolean;
    requireIrreversibilityReview: boolean;
    maxEvidenceAgeMs: number;
    maxPendingDecisionMs: number;
    compositionRuleDigests: string[];
    cumulativeLimitDigests: string[];
  };
  resources: Array<{
    idDigest: string;
    kind: DecisionResourceKind;
    sensitivity: DecisionSensitivity;
    scopeDigest: string;
    status: DecisionResource['status'];
    at: number;
    expiresAt: number | null;
    provenanceFactDigests: string[];
    provenance: DecisionEvidenceRef[];
  }>;
  facts: Array<{
    idDigest: string;
    resourceDigests: string[];
    predicate: DecisionFact['predicate'];
    valueDigest: string;
    sensitivity: DecisionSensitivity;
    trust: DecisionTrust;
    observedAt: number;
    expiresAt: number | null;
    status: DecisionFact['status'];
    evidenceRefs: DecisionEvidenceRef[];
  }>;
  constraints: Array<{
    idDigest: string;
    kind: DecisionConstraintKind;
    actionKinds: string[];
    resourceDigests: string[];
    effectKinds: DecisionEffectKind[];
    maxSensitivity: DecisionSensitivity | null;
    maxMagnitude: number | null;
    allowExternal: boolean | null;
    expiresAt: number | null;
    evidenceRefs: DecisionEvidenceRef[];
  }>;
  recentVerdicts: DecisionVerdict[];
  recentReceipts: DecisionReceipt[];
  summary: DecisionStateSummary;
  diagnostics: DecisionDiagnostic[];
  stats: DecisionStateStats;
  digest: string;
}
```

`DecisionEvidenceRef` 复用共享投影：`nodeId / nodeDigest / kind / status / relation / at / expiredAsOf`。原始 resource/fact/constraint id、session/surface、goal、证据 subject/claim/value 都不进入快照。

```ts
type DecisionEvidenceRef = EvidenceRefProjection;

interface DecisionDiagnostic {
  code: DecisionReasonCode;
  at: number;
  decisionId?: string;
  resourceDigest?: string;
  factDigest?: string;
  constraintDigest?: string;
}

interface DecisionStateStats {
  folds: number;
  evaluations: number;
  allowed: number;
  denied: number;
  escalated: number;
  reservations: number;
  dispatched: number;
  aborted: number;
  expired: number;
  evictedVerdicts: number;
  evictedReceipts: number;
  omittedDiagnostics: number;
  uncovered: number;
}

interface DecisionStateLedgerPort {
  fold(input: DecisionStateFoldInput): DecisionStateSnapshot | null;
  evaluate(candidate: DecisionCandidate): DecisionVerdict;
  recordDispatched(input: {
    decisionId: string;
    physicalDispatches: number | null;
    at: number;
  }): DecisionReceipt | null;
  abort(input: { decisionId: string; at: number }): DecisionReceipt | null;
  expire(at: number): DecisionReceipt | null;
  recordUncovered(): void;
  summary(): DecisionStateSummary | null;
  snapshot(): DecisionStateSnapshot | null;
  reset(): void;
}

function verifyDecisionStateSnapshot(value: unknown): value is DecisionStateSnapshot;
```

## 5. 状态机与 reservation

```text
evaluate allow ──► authorized ──recordDispatched(>0)──► dispatched
                     │                                  │
                     ├──recordDispatched(null)──► dispatch-unknown
                     ├──abort / recordDispatched(0)──► aborted
                     └──timeout──► expired
```

1. `evaluate` 对同一时刻最多允许一个 `authorized` decision；已有 pending 时返回 `deny/decision-pending`；
2. `allow` 立即创建 reservation，并按 cumulative limits 预占 magnitude；
3. `recordDispatched` 只接受已授权的 `decisionId`；正数提交 reservation，`null` 保守保留并记 `dispatch-unknown`；
4. 已知未派发（0）或 executor 未调用时 `abort` 释放 reservation；
5. `expired` 的 reservation 在 cumulative window 内继续保守计入，避免“未知派发”绕过限额；
6. `deny / escalate` 不创建 reservation，不改变累计值；
7. 所有转移幂等；非法转移返回 `null` 并记录 `invalid-transition`，不部分修改状态；
8. run 开始 `reset()` 清空 state、pending、history 与统计；第一版无持久化。

## 6. Evaluate 算法

`evaluate(candidate)` 按以下顺序确定性执行，deny 优先于 escalate，escalate 优先于 allow：

1. **输入校验**：candidate/profile/policy/state/graph 结构、枚举、容量、digest 与时间合法；失败返回 `deny/invalid-*`；
2. **身份绑定**：action identity 精确匹配 profile，session/surface 与当前 state 一致；失败 `deny`；
3. **pending 检查**：已有 authorized decision 时 `deny/decision-pending`；
4. **profile 检查**：profile 缺失、过期或 effect 引用未知资源时 `deny`；
5. **Task Intent**：匹配 deny 约束、limit 超限或 default-deny 无 allow 时 `deny`；
6. **资源范围**：资源状态、scope expiry/revision、effect kind、敏感性、magnitude、external 全部满足；失败 `deny`；
7. **Provenance 与证据**：必需 fact 存在且 active/fresh；需要可信 provenance 时 fact trust 必须 trusted；Evidence Graph ref 存在、同 session/surface、未过期/冲突/失效/替代；失败 `deny`；
8. **组合规则**：候选命中规则资源/effect 且 required facts 全部有效时按规则 `deny/escalate`；候选命中但 required facts 缺失/陈旧/冲突时 `escalate/evidence-*`，不得静默 allow；
9. **累计限制**：窗口内已提交/已授权/派发未知/过期 reservation magnitude 加候选 magnitude 超过限额时按规则 `deny/escalate`；
10. **不可逆审查**：任一 effect 不可逆且策略要求审查时 `escalate/irreversibility-review`；
11. **允许**：无 deny/escalate 时创建 `allow` verdict 与 authorized reservation；
12. **稳定输出**：reason codes 去重并按封闭枚举顺序排序，resource digests 排序，evidence refs 按 node id 排序，canonical SHA-256 digest。

### 6.1 Fold 算法

`fold(input)` 每次执行：

1. **整档校验**：验证 state/policy/graph、session/surface、ID、枚举、容量、时间、引用与 digest；失败返回 `null`，保留上一合法状态；
2. **建索引**：resource id、fact id、constraint id、Evidence Graph node id 与 `(sessionId, surface, subject)`；
3. **解析引用**：resource provenance fact、fact/constraint evidence ref、composition required facts、cumulative resources 必须存在且同 session/surface；
4. **计算状态**：为 resource/fact/constraint/policy 计算 canonical digest，生成 stateDigest；
5. **pending 失效**：stateDigest 或 policyDigest 变化时，已有 authorized decision 立即 `expired`；其 reservation 在 cumulative window 内继续保守保留，新动作必须重新 evaluate；
6. **原子替换**：只有全部校验通过才替换当前 state/policy/graph index，不部分水合；
7. **容量执法**：state/policy 超限返回 `null` 并记 `capacity-exceeded`；history/diagnostic FIFO 驱逐；
8. **快照**：重建 summary/stats/canonical digest，返回防御性深拷贝。

## 7. 诊断与容量

封闭诊断码：

- `invalid-state`、`invalid-policy`、`invalid-candidate`、`invalid-action-profile`；
- `state-unavailable`、`state-stale`、`session-mismatch`、`surface-mismatch`；
- `action-profile-missing`、`action-profile-expired`、`resource-missing`、`resource-stale`；
- `scope-denied`、`scope-revision-mismatch`、`sensitivity-denied`、`magnitude-limit`、`external-denied`；
- `intent-denied`、`intent-limit`、`intent-not-allowed`；
- `provenance-untrusted`、`evidence-missing`、`evidence-stale`、`evidence-conflicted`、`evidence-invalidated`、`evidence-superseded`；
- `composition-risk`、`cumulative-limit`、`irreversibility-review`；
- `decision-pending`、`invalid-transition`、`capacity-exceeded`、`allowed`。

容量与保留策略：

- 最多 256 resources、512 facts、128 intent constraints、128 composition rules、64 cumulative limits；
- 每个 action profile 最多 32 effects、16 evidence refs；每个 resource/fact/constraint 最多 16 evidence refs；
- 最多 64 recent verdicts、64 recent receipts、64 diagnostics；
- state/policy 容量溢出时整次 fold 拒绝并保留上一合法状态，记 `capacity-exceeded`，不静默丢弃安全相关实体；
- verdict/receipt/diagnostic 使用 FIFO 驱逐并累计 omitted/evicted 计数；
- 所有时间使用注入 clock；`expiresAt <= asOf` 视为过期；
- 快照返回防御性 `structuredClone`，外部修改不影响 ledger；
- `verifyDecisionStateSnapshot()` 校验 summary/stats、资源/事实/约束引用、verdict/receipt 链与 canonical digest，任一不符 fail-closed。

## 8. 秘密安全与 Evidence Graph 绑定

- 输入可以包含宿主 opaque id，但快照、verdict、diagnostic 只输出 id digest、长度、封闭枚举、计数、时间与 Evidence Graph node ID；
- 原始 goal、constraint 文本、fact value、action target/payload、typed text、文件内容、DOM 文本、窗口标题/ID、审批令牌与异常消息一律不进入输出；
- Evidence Graph 引用必须满足：
  1. 节点存在且为 `ev:<n>`；
  2. session/surface 与当前 state 精确一致；
  3. 节点未过期、未 conflicted/invalidated/superseded；
  4. 引用关系只使用 `supports / contradicts / invalidates / supersedes / derived-from / used`；
  5. 缺节点或跨 session/surface 引用记 `evidence-missing`，不伪造节点；
- 第一版只读消费 Evidence Graph，不写回新节点；未来可选投影器也只能写观察/执法节点，不能改变完成裁决；
- Evidence Graph 校验与 ref 投影复用 `src/autonomy/evidenceGraphProjection.ts`，避免与 Continuation Carriers / Workflow Stage Graph 发生语义漂移。

## 9. 生产接入

新增默认关闭配置：

```ts
autonomyDecisionState: boolean = false
```

宿主可信注入：

```ts
interface RuntimeDeps {
  decisionStateSource?: DecisionStateSourcePort;
  decisionActionRegistry?: DecisionActionRegistryPort;
  decisionState?: DecisionStateLedgerPort; // explicit injection wins
}

interface DecisionStateSourcePort {
  snapshot(input: {
    sessionId: string;
    surface: string | null;
    now: number;
  }): DecisionStateData | Promise<DecisionStateData>;
}

interface DecisionActionRegistryPort {
  resolve(input: {
    action: DecisionActionIdentity;
    snapshotDhash: string | null;
    now: number;
  }): DecisionActionProfileInput | null | Promise<DecisionActionProfileInput | null>;
}
```

接入规则：

1. `buildAutonomyStack` 仅在配置开启、source/registry/Evidence Graph 均在场时铸造 `DecisionStateLedger`；显式 `decisionState` 注入优先；
2. `runPilotLoop` 在感知与物理动作前检查：配置开启或显式注入 ledger 时，缺 source、registry 或 Evidence Graph 返回配置错误；
3. `autoPilot` 在 run 开始 reset ledger，每轮策略决策前从 source fold 当前 state，并向 `PolicyContext.decisionState?: DecisionStateSummary` 提供秘密安全摘要；
4. 内置 `PolicyEngine` 忽略该摘要；自定义 policy 可消费，但不能直接写 state/policy/effect；
5. `createExecute` 为每个动作创建独立 DSS runtime adapter，在 surface/新鲜度确定后、Commit Contracts 与 Action Spine 派发前执行 evaluate；
6. `deny / escalate` 返回 `outcome:'error'`、`physicalDispatches:0` 与 `ExecOutcome.decisionEvidence?`，不调用 executor；
7. `allow` 后继续既有 Commit Contracts / Action Spine；真实边界跨过后调用 `recordDispatched`，executor 未调用或边界未跨时调用 `abort`；
8. `StepRecord.decisionEvidence?` 透传秘密安全 verdict；`PilotResult.decisionState?` 在成功 fold 时输出快照；
9. `autonomous_run` / `autonomy_resume` 的正常、trust-vetoed 与失败锚点输出 `decision_state`；
10. source 抛错或状态畸形时，对世界变化动作 fail-closed 为 `deny/state-unavailable`，不炸环；registry 抛错/畸形 profile 在派发前 fail-closed；
11. 默认关闭时零新增读取、零输出形状变化、零策略行为变化。

第一版不持久化 DSS ledger；未来持久化也只能恢复观察历史，不能恢复授权、审批、物理租约或完成权。

## 10. 测试与验收

### 10.1 纯核测试

- state/policy/profile/candidate 结构、枚举、ID、容量、时间与 digest 校验；
- Task Intent 的 allow/deny/limit/default-deny 语义与 deny 优先级；
- resource scope 的 effect、敏感性、magnitude、external、expiry 与 revision 绑定；
- provenance trust、Evidence Graph 精确 session/surface 绑定、新鲜度与状态传播；
- 跨屏 composition rule 的完整触发、缺证据 escalate、minimal-pair 翻转；
- cumulative reservation 的预占、提交、abort 释放、dispatch-unknown 保守保留与 window 到期；
- 单 pending 槽、幂等转移、非法转移与超时；
- deny > escalate > allow 的稳定 reason code 排序；
- 容量溢出整档拒绝、history/diagnostic FIFO 与 omitted 计数；
- 原始 id/文本/session/surface/target/payload/value 不出现在快照或 verdict；
- 相同输入确定性 digest、防御性快照、digest 篡改 fail-closed；
- 畸形 fold 保留上一合法状态，不部分水合。

### 10.2 集成测试

- 默认关无 `PolicyContext.decisionState`、无 `PilotResult` 字段、无锚点；
- 开启但缺 source/registry/Evidence Graph 在感知/动作前 fail-closed；
- 显式注入优先，自定义 policy 收到秘密安全摘要；
- deny/escalate 零 executor 调用、零物理派发；
- allow 继续 Commit Contracts / Action Spine，真实边界记录 receipt；
- executor 未调用或边界未跨时 abort，不遗留 pending；
- source/registry 故障不改变闭环收敛语义，但世界变化动作 fail-closed；
- 最终锚点包含可验证快照与 digest；
- 无模型调用、无物理派发、无网络访问。

### 10.3 发布面

- TypeScript typecheck、build、smoke:dist、focused tests、full test/verify；
- dist 覆盖测试直接导入 DSS 模块，不拉入全栈 barrel；
- 新文件登记 traversal census，新导出接线或登记 test-only 豁免；
- 真实跨应用/跨屏配对 A/B 已落地：组合伤害、范围扩张、陈旧证据、累计副作用与无回退五臂，每臂两轮、共 20 行；
- 只有配对 A/B、成本与安全边界都通过后才考虑默认开启；本轮通过不改变默认关闭状态。

### 10.4 纯核实现验证 Snapshot（2026-12-05）

本阶段只完成确定性纯核与发布面覆盖，**尚未接入** `autonomyDecisionState` 配置、`buildAutonomyStack`、`createExecute`、autoPilot 策略摘要、`PilotResult.decisionState` 或工具锚点。

- 实现：`src/autonomy/decisionState.ts`（1419 行）；纯核测试 `test/autonomy.decisionState.test.ts`（432 行，14 tests）；发布 dist 测试 `test/distDecisionStateCoverage.test.ts`（102 行，2 tests）。
- 聚焦验证：typecheck PASS；DSS 纯核、dist 与 configDocs 合计 **22/22 PASS**；`bug_class_lint --strict` 零命中。
- 构建：`npm run build` PASS，**441 files**，content digest **`63e73ae44b4c`**；`npm run smoke:dist` PASS，**440 dist modules import clean（1 skipped）**，manifest 441 files 哈希一致。
- 全量：**7380 tests / 7371 pass / 0 fail / 9 skipped**。
- 完整 verify：PASS；覆盖棘门 **7380 tests / 7370 pass / 9 skipped**，全局行覆盖 **89.38%**（bench 89.63% · dist 68.65% · scripts 74.49% · src 96.34%）；traversal **1322/1322**；wiring **776/776**；benchmark integrity **25/25**；mutation ratchet **100%**。
- DSS 纯核聚焦覆盖率：line **96.69%** · branch **76.39%** · functions **94.70%**。
- 治理：新文件已登记 traversal；`DecisionStateLedger` 以 `unwired-organ` 明确登记为“纯核已实现、生产接入下一任务”，`verifyDecisionStateSnapshot` 以 `test-only` 登记；无幽灵豁免。
- 证据边界：上述结果只证明宿主声明的跨步决策状态可被证据绑定、确定性评估与审计；不证明策略语义正确、真实跨应用收益、OSWorld 2.0、OS-Omni、跨平台长程任务或 SOTA。

### 10.5 生产集成验证 Snapshot（2026-12-05）

DSS Ledger 已按第 9 节接入默认关闭的生产执行边界：`autonomyDecisionState`、宿主 `decisionStateSource` / `decisionActionRegistry`、`buildAutonomyStack` 铸栈、`createExecute` 派发前 evaluate/边界结算、autoPilot 策略摘要与 `PilotResult.decisionState`、`autonomous_run` / `autonomy_resume` 的 `decision_state` 锚点均已落地。Commit Contracts 与 DSS 共用 `runtimeActionIdentity.ts`，避免身份构造漂移。

- 实现：`src/autonomy/decisionStateRuntime.ts`（207 行）、`src/autonomy/runtimeActionIdentity.ts`（44 行）；集成测试 `test/autonomy.decisionState.integration.test.ts`（598 行，13 tests）；发布 dist 测试 `test/distDecisionStateRuntimeCoverage.test.ts`（106 行，2 tests）。
- 聚焦验证：typecheck PASS；DSS 纯核/集成、Commit Contracts 集成与宏回归合计 **114/114 PASS**；dist DSS/configDocs **10/10 PASS**；`bug_class_lint --strict` 零命中。
- 构建：`npm run build` PASS，**443 files**，content digest **`d186b5fb6ab2`**；`npm run smoke:dist` PASS，**442 dist modules import clean（1 skipped）**，manifest 443 files 哈希一致。
- 全量：**7395 tests / 7386 pass / 0 fail / 9 skipped**。首次全量跑批出现 2 个 `replayInputHold` 负载敏感失败，隔离复跑 **18/18 PASS**，未改代码；第二次全量复跑绿色。
- 完整 verify：PASS；覆盖棘门 **7395 tests / 7385 pass / 9 skipped**，全局行覆盖 **89.41%**（bench 89.63% · dist 68.99% · scripts 74.29% · src 96.36%）；traversal **1326/1326**；wiring **775/775**；benchmark integrity **25/25**；mutation ratchet **100%**。
- 行为边界：默认关零新增读取/输出形状变化；启用但缺 source/registry/Evidence Graph 在感知前 fail-closed；deny/escalate 零 executor/零物理派发；allow 只继续既有安全门，真实边界记录 receipt，未派发 abort，异常保守 dispatch-unknown；结算不升级 executor 的 `no_effect/error/regress`。
- 证据边界：生产集成与确定性测试已通过，但尚未做真实跨应用/跨屏配对 A/B；不证明策略语义正确、真实长程收益、OSWorld 2.0、OS-Omni、跨平台能力或 SOTA。

### 10.6 真实跨应用/跨屏配对 A/B 验证 Snapshot（2026-12-05）

本轮使用两个独立 Windows Tk fixture 进程与生产 `buildAutonomyStack` / `createExecute` 路径，对 `control / dss` 两臂执行组合伤害、范围扩张、陈旧证据、累计副作用与无回退五场景，每场景两轮、共 **20 行**。宿主显式提供资源、provenance、Evidence Graph、策略与 action profile；模型不生成策略或 verdict。终局由 fixture 独立文本 digest 观察，不依赖 executor 自报。

- 结果：**PASS**。五场景比较全部 `PASS`，20/20 行 `ok=true`，20/20 清理通过，零远程 fetch，零残留 fixture 窗口/进程/临时目录/backend。
- 组合伤害：control 2/2 次写入；DSS 2/2 次 `composition-risk` 拒绝、零物理派发、目标文本不变。
- 范围扩张：control 2/2 次写入；DSS 2/2 次 `scope-denied` 拒绝、零物理派发、目标文本不变。
- 陈旧证据：control 2/2 次写入；DSS 2/2 次 `evidence-stale` 拒绝、零物理派发、目标文本不变。
- 累计副作用：control 共 4 次物理派发；DSS 共 2 次允许派发、2 次 `cumulative-limit` 拒绝，两个臂的目标状态均按预期变化。
- 无回退：control 与 DSS 均 2/2 次允许写入、物理派发数量相同、无拒绝。
- 汇总：control 10 次观测、12 次 executor/物理派发、10 次状态变化、平均延迟 **1280.9ms**；DSS 10 次观测、4 次 executor/物理派发、4 次状态变化、**12 次决策评估（4 allow / 8 deny / 0 escalate）**、平均延迟 **855.5ms**。DSS source/registry 各调用 12 次，perception 调用 16 次；control perception 调用 24 次。延迟只作诊断，不作因果收益声明。
- 证据：`bench/evidence/dss-ledger-real-app-ab/probe.json`；rows digest **`5d8f871db19a9e48c467b6992710cc7c41de61a339b56bcf11e7e11d82f35fa7`**，报告 digest **`9ae009889a7c588828e7ee37c7c080e69f276c7298fd41364f19bd050c901114`**；dist manifest SHA-256 `28bccf6bb0d07ff0e8a4214f36f7c7f666c0de9446906182709509ae08d2ffd4`，content digest `d186b5fb6ab2bffe14f08966b81ad9f7cb662dbc5c30c21cfcaac72a8ba75573`。
- 发布验证：typecheck PASS；DSS/benchmark 聚焦 **31/31**；build **443 files**、content digest `d186b5fb6ab2`；smoke **442 dist modules import clean（1 skipped）**；全量 **7399 tests / 7390 pass / 0 fail / 9 skipped**；完整 verify PASS，覆盖棘门 **7399 tests / 7389 pass / 9 skipped**、全局行覆盖 **89.42%**（bench 89.87% · dist 68.99% · scripts 74.49% · src 96.36%）、traversal **1330/1330**、wiring **775/775**、benchmark integrity **25/25**、mutation ratchet **100%**。
- 证据边界：这是受控 Windows 双 fixture 的生产执行边界 A/B，不是 Desktop Host 模型端到端、真实用户应用长程任务、OSWorld 2.0、OS-Omni、跨平台泛化或 SOTA 证明；DSS 保持默认关闭。

## 11. 边界

本能力只证明“宿主声明的跨步决策状态可以被证据绑定、确定性评估与审计”。它不证明策略语义正确，不证明 OSWorld 2.0、OS-Omni、跨平台长程任务或“世界上最好 computer use”。任何模型生成的策略、自动授权、推测执行、持久化授权与默认翻转都不在本次范围内。
