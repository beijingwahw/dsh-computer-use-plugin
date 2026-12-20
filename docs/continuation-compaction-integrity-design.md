# Evidence-Bound Continuation Compaction Integrity Gate 设计

## 1. 定位

本设计在 Evidence-Bound Continuation Carriers 之上增加独立的**压缩完整性闸门**。它不生成摘要、不调用模型、不执行动作，只审计一次 carrier fold 是否保留下继续执行所需的状态与证据。

直接参考：

- CompAct-Bench（[arXiv:2611.25673](https://arxiv.org/abs/2611.25673)）：压缩失败不仅是信息遗漏，还包括把未解决问题压成看似结论、忘记已建立结果，导致错误决策或重复执行。
- CarryOn（[arXiv:2610.18784](https://arxiv.org/abs/2610.18784)）：continuation carriers、execution context 与 live tail 是可复用进展基座，跨 fold 只修订受影响记录。

能力默认关闭、确定性、秘密安全，属于观察/规划与执行前执法 sidecar：

- 不替代 Continuation Carriers、Task State、Evidence Graph、Behavior Narrative、Verifier Ensemble 或独立 Final-State Observer；
- 不恢复授权、审批、物理租约、窗口焦点或完成权；
- 不把模型叙述、帧变化或压缩摘要升级为事实；
- `fail` 只阻止本次 policy/物理派发，不声明任务成功或失败。

## 2. 输入

```ts
interface ContinuationCompactionInput {
  before: ContinuationCarrierSnapshot | null;
  after: ContinuationCarrierSnapshot;
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  asOf?: number;
}
```

约束：

1. `after` 必须通过 `verifyContinuationCarrierSnapshot`；`before` 非 null 时同样必须通过。
2. `taskState` 必须通过完整结构校验；实现可通过临时 `TaskStateLedger.importSnapshot()` 往返后 canonical 比较，拒绝额外字段、规范化差异或计数矛盾。
3. `evidenceGraph` 必须通过共享 `validateEvidenceGraphSnapshot`。
4. `before=null` 表示基线 fold，只验证 after 与 task/evidence 身份，不执行保留差分。
5. 同一输入必须产生相同 digest；调用方修改输入或输出不得改变 gate 内部状态。

## 3. 输出

```ts
type ContinuationCompactionVerdict = 'pass' | 'warn' | 'fail';
type ContinuationCompactionSeverity = 'warning' | 'critical';

interface ContinuationCompactionDiagnostic {
  code: ContinuationCompactionReasonCode;
  severity: ContinuationCompactionSeverity;
  carrierId: string | null;
  carrierKind: ContinuationCarrierKind | null;
  beforeDigest: string | null;
  afterDigest: string | null;
  evidenceNodeId: string | null;
  count: number | null;
}

interface ContinuationCompactionSummary {
  checks: number;
  warnings: number;
  critical: number;
  retainedCarriers: number;
  missingCarriers: number;
  upgradedStatuses: number;
  droppedEvidenceRefs: number;
  duplicateActionRisks: number;
  capacityEvictions: number;
}

interface ContinuationCompactionSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  taskRevision: number;
  foldBefore: number | null;
  foldAfter: number;
  auditedAt: number;
  baseline: boolean;
  verdict: ContinuationCompactionVerdict;
  diagnostics: ContinuationCompactionDiagnostic[];
  summary: ContinuationCompactionSummary;
  digest: string;
}
```

输出只包含 digest、封闭枚举、计数、时间与结构化 carrier/evidence ID。原始 goal、criterion/constraint/fact 文本、action target/payload、session/surface、窗口 ID、截图与审批令牌都不进入。

## 4. 身份与时间不变量

以下任一违例产生 critical `identity-mismatch`、`revision-regression`、`fold-sequence-mismatch` 或 `clock-rollback`：

- after 的 `sessionDigest / surfaceDigest / goalDigest` 必须与 taskState 的规范化身份一致；
- before 非 null 时，三项身份必须与 after 完全一致；
- `after.taskRevision === taskState.revision`；
- `before.taskRevision <= after.taskRevision`；
- `after.foldedAt >= before.foldedAt`，且 `asOf >= after.foldedAt`；
- `after.stats.folds === before.stats.folds + 1`；基线 fold 不检查增量；
- `after.executionContext.taskRevision === after.taskRevision`。

## 5. 封闭 reason code

| code | severity | 含义 |
| --- | --- | --- |
| `invalid-input` | critical | 任一快照、Task State 或 Evidence Graph 非法 |
| `identity-mismatch` | critical | session/surface/goal 或 Task State 身份不一致 |
| `revision-regression` | critical | Task State revision 回退 |
| `fold-sequence-mismatch` | critical | fold 序号不连续或回退 |
| `clock-rollback` | critical | fold/audit 时间倒置 |
| `unresolved-carrier-missing` | critical | 未解决 criterion 或 pending/error checkpoint 消失或被驱逐 |
| `established-carrier-missing` | critical | met criterion、pass checkpoint 或 active fact 消失或被驱逐 |
| `active-constraint-missing` | critical | taskState 仍 active 的 constraint 消失、被驱逐或状态不一致 |
| `evidence-binding-lost` | critical | 原 bound carrier 变成 missing，且无 invalidated/superseded 原因 |
| `evidence-ref-silently-dropped` | critical | 原 bound evidence ref 被删除，但 omission 未增加且无失效解释 |
| `status-upgrade-without-evidence` | critical | unverified/pending 升级为 met/pass，但缺少新鲜 active 支持证据 |
| `status-regression` | warning | 已解决状态回退到未解决，保留审计信号 |
| `evidence-omission-increased` | warning | evidence ref 省略数增加 |
| `capacity-omission` | warning | carrier/constraint/live-tail 容量省略增加 |
| `live-tail-truncated` | warning | live tail 新发生截断 |
| `duplicate-action-risk` | warning | live tail 出现重复 `(kind, targetDigest)` 动作签名 |

`unknown` 不作为 verdict；任何无法机械证明的情况都落为 critical `invalid-input` 或对应 fail-closed reason。

## 6. 判定算法

### 6.1 校验与索引

1. 验证 before/after/taskState/evidenceGraph；失败返回 `fail / invalid-input`。
2. 计算规范化 session/surface/goal digest，校验身份、revision、fold 与时间。
3. 建立 before/after carrier map；Task State criterion/checkpoint/constraint/fact map；Evidence Graph node map。

### 6.2 关键 carrier 保留

对每个 before `lifecycle=active` carrier：

- criterion `unverified/violated`、checkpoint `pending/error`：after 必须存在且仍为 active，否则 `unresolved-carrier-missing`；
- criterion `met`、checkpoint `pass`、fact `active`：after 必须存在且仍为 active，否则 `established-carrier-missing`；
- constraint `active`：after 必须存在、active，且 taskState 中同 ID 仍为 active，否则 `active-constraint-missing`；
- action carrier 可因容量驱逐，但必须通过 capacity/duplicate 诊断披露。

### 6.3 证据保留

对同一 carrier id：

- before `evidenceStatus=bound` 且 after 丢失全部证据、变为 `missing`，同时 after 无 `invalidatedBy` 或 `supersedes`：`evidence-binding-lost`；
- before 的 evidence node id 在 after 消失，且 after `evidenceOmitted` 未增加、evidenceStatus 未变为 stale/invalidated/superseded/expired/conflicted：`evidence-ref-silently-dropped`；
- after `evidenceOmitted` 增加：`evidence-omission-increased`；
- after evidenceStatus 退化但存在明确失效/冲突/supersede 原因：保留 warning 或 critical 诊断，不伪造原因。

### 6.4 状态升级

- criterion `unverified → met` 或 checkpoint `pending → pass` 时，after 必须至少有一个未过期、status=active、relation 不是 contradicts/invalidates/supersedes 的 evidence ref；
- taskState 中对应 criterion/checkpoint 状态必须与 after 一致；
- 任一条件失败：`status-upgrade-without-evidence`。

### 6.5 重复动作与容量

- after liveTail.actions 中相同 `(kind, targetDigest)` 出现多次：`duplicate-action-risk` warning；
- after `stats.evictedCarriers / stats.omitted / liveTail.omitted` 相对 before 增加：`capacity-omission`；
- liveTail 从非截断变为截断：`live-tail-truncated`；
- 容量驱逐导致关键 carrier 丢失时，关键 reason 优先，capacity 只作附加 warning。

### 6.6 Verdict

- 任一 critical → `fail`；
- 无 critical 但有 warning → `warn`；
- 否则 → `pass`；
- 基线 fold 合法时为 `pass / baseline=true`。

## 7. 生产接入（已落地）

新增默认关闭配置：

```ts
autonomyContinuationCompaction: boolean = false
```

依赖：`autonomyContinuationCarriers=true`、Task State 与 Evidence Graph 均在座。启用但缺依赖时在首次感知/物理动作前 fail-closed；显式注入 gate 优先。

接入点：

1. `buildAutonomyStack` 仅在配置开启且 Carriers/Task State/Evidence Graph 存在时构造 `ContinuationCompactionGate`；
2. `autoPilot.continuationCarrierSync()` 在 fold 前保存 before，fold 后立即 audit；
3. `PolicyContext.continuationCompaction?` 只接收秘密安全 summary；内置 `PolicyEngine` 忽略；
4. audit 为 `fail`、抛错或返回非法结果时，记录零物理派发 error step 并升级，不调用 policy；
5. 最终 fold 同样 audit，结果进入 `PilotResult.continuationCompaction`；
6. `autonomous_run` / `autonomy_resume` 输出 `continuation_compaction` 锚点；
7. 默认关零新增读取、零输出形状变化、零策略行为变化。

## 8. 测试与验收

### 8.1 纯核

- 合法基线、正常 fold、身份/revision/fold/时间倒置；
- 未解决义务、已建立结果、活跃约束丢失；
- bound 证据丢失、静默 ref 删除、omission 增加；
- unverified/pending 无证据升级；
- 重复动作、容量驱逐、live-tail 截断；
- 畸形快照、额外字段、digest 篡改、防御性副本；
- 原始文本、session/surface、target/payload 不泄漏。

### 8.2 集成

- 默认关无 PolicyContext/PilotResult/锚点；
- 开启后自定义 policy 收到 summary，内置策略不变；
- critical fail 在 policy 与物理派发前阻止；
- warn 不阻断但完整披露；
- Carriers/Task State/Evidence Graph/gate 故障 fail-closed；
- 正常、trust-vetoed、失败与 resume 锚点均包含可验证快照；
- 无模型调用、无网络、无物理派发。

### 8.3 发布

- TypeScript typecheck、build、smoke:dist、focused tests、full test/verify；
- 新文件登记 traversal census，新导出接线或明确豁免；
- config 文档再生成；
- 覆盖棘门不得下降；
- 真实长程压缩收益留待后续配对 A/B，不把纯核通过宣传为 SOTA。

## 9. 生产集成验证 Snapshot（2026-12-07）

- `autonomyContinuationCompaction=false` 默认关闭；`buildAutonomyStack` 仅在 Carriers、Task State 与 Evidence Graph 均在场时构造 gate，显式注入优先。
- `autoPilot` 在每次 carrier fold 前保存 before，fold 后审计；`fail`、gate 抛错或非法快照记录零物理派发 error step，并在 policy 调用前以 `continuation-compaction` 升级。
- `PolicyContext.continuationCompaction` 只接收秘密安全 summary；`PilotResult.continuationCompaction` 与 `autonomous_run` / `autonomy_resume` 的 `continuation_compaction` 锚点覆盖正常、trust-vetoed 与失败路径。
- 测试：`test/autonomy.continuationCompaction.test.ts`（339 行，8 tests）、`test/autonomy.continuationCompaction.integration.test.ts`（296 行，8 tests）、`test/distContinuationCompactionCoverage.test.ts`（62 行，2 tests）；Compaction/Continuation 聚焦 **33/33 PASS**，发布 dist **2/2 PASS**。
- 构建：**446 files**，content digest **`2713e96cc350`**；`npm run smoke:dist` **445 dist modules import clean（1 skipped）**，manifest SHA-256 **`9516e02fc3f8d9d4384338cc5b2ec89eab1661dc4db99cd5a8399f6993a91f2e`**。
- 全量：**7456 tests / 7447 pass / 0 fail / 9 skipped**；完整 verify **89.41%** 覆盖棘门通过（bench 90.04% · dist 69.04% · scripts 74.49% · src 96.38%），traversal **1345/1345**、wiring **775/775**、benchmark integrity **25/25**、mutation ratchet **100%**；BC-1..BC-5 零命中。
- 治理：新源/测试全部登记 traversal；`auditContinuationCompaction` 已由生产故障路径接线，`verifyContinuationCarrierSnapshot` 因生产消费移出 test-only 豁免；config 文档再生为 **251 fields / 261 lines**。

## 10. 边界

本能力只证明“一次确定性 carrier fold 可以通过独立完整性审计”。它不证明模型压缩器语义正确、不证明 OSWorld 2.0/OS-Omni 长程收益、不证明跨平台泛化，也不替代独立终局 oracle。真实长程压缩配对 A/B 仍留待后续。
