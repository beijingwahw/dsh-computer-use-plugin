# Evidence-Bound Claim Support Gate 设计

## 1. 定位

本设计在发布 `achieved` 前增加 **claim 级证据支持闸门**。它回答：每个已 met 的 success criterion 是否有精确同 session/surface、新鲜、active、可观察的证据支持；是否存在未解决反驳、失效、替代、跨域引用或循环自证。

直接参考：

- EVIDENT（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）：表面任务成功 TSR、必要证据观察 ESR 与 claim 级证据支持 GSR 必须分离。
- AgentHorizon（[arXiv:2610.11050](https://arxiv.org/abs/2610.11050)）：长轨迹 judge 仍会漏隐藏约束与副作用，需要定位并验证长历史中的关键证据。
- AgentMonBench / Evidence-Grounded Behavior Graph（[arXiv:2610.06406](https://arxiv.org/abs/2610.06406)）：来源绑定证据组织成行为图可改善决策识别与证据定位。
- WildAWM（[arXiv:2610.26828](https://arxiv.org/abs/2610.26828)）：cross-judge consistency 与 counterfactual probes 是验证器鲁棒性方向。

能力默认关闭、确定性、秘密安全，属于终局执法 sidecar：

- 不执行动作、不调用模型、不生成或修复证据；
- 不替代 Task State、Evidence Graph、Task State Evidence Projector、Trajectory Trust Gate 或独立 Final-State Observer；
- 不恢复授权、审批、物理租约、窗口焦点或完成权；
- `fail` 只阻止发布 `achieved`，不声明任务成功。

## 2. 输入

```ts
interface ClaimSupportInput {
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  spec: GoalSpec;
  asOf?: number;
}
```

约束：

1. `taskState` 必须通过完整结构校验；实现可通过临时 `TaskStateLedger.importSnapshot()` 往返后 canonical 比较，拒绝额外字段、规范化差异或计数矛盾。
2. `evidenceGraph` 必须通过共享 `validateEvidenceGraphSnapshot`。
3. `spec.goal` 与 `spec.successCriteria` 必须有界且非空；criterion 数量与顺序必须与 Task State 完全一致。
4. `asOf` 省略时使用 `taskState.updatedAt`；不得早于最新 criterion 节点或支持证据。
5. 同一输入必须产生相同 digest；调用方修改输入或输出不得改变 gate 内部状态。

## 3. Criterion 精确绑定

Task State Evidence Projector 使用以下 subject：

```text
task-criterion:<sessionId>:<surfaceKey>:<index>
```

其中 `sessionId`  trim 后最多 128 字符、空值回落 `_anon`；`surfaceKey` 为 trim 后最多 256 字符的 surface，空值回落 `main`。

对每个 criterion：

1. 按精确 subject、`sessionId`、`surface` 过滤 Evidence Graph 节点；
2. 只接受 `kind=fact` 的 criterion 节点；
3. 取 `at` 最大、再按 node id 字典序最大的节点作为当前 claim 节点；
4. 校验节点 `value.index`、`value.status` 与 `value.text` 和 Task State criterion 完全一致；
5. 节点必须 `status=active`、未过期、`at <= asOf`。

缺少节点、状态不符、过期、失效或未来节点均 fail-closed。

## 4. 支持证据

满足以下全部条件的节点才算有效支持：

- 与 criterion 节点同 `sessionId` 与 `surface`；
- `status=active`；
- `expiresAt === null || expiresAt > asOf`；
- `at <= asOf`；
- `kind` 属于 `observation / element / text / action / outcome / fact / final-state / recovery / input-hold-recovery`；
- `source` 属于可观察来源：`vlm / ocr / uia / local / pixel / audio / remote / system / user / final-state / perception / verifier`；
- 不是 criterion 节点自身，且 `sourceRef` 不指向 criterion 节点。

支持来源两类：

1. **supports 边**：从支持节点指向 criterion 节点的 `supports` 边，边 `at <= asOf`；
2. **显式 evidence ref**：Task State criterion 的 `evidenceRefs` 中直接引用有效 `ev:<n>` 节点。

`step:<n>` 等非 Evidence Graph 引用保留计数与 warning，但不冒充节点支持。`memory / model` 来源节点不能单独满足可观察支持；`prediction / prediction-outcome / task-state` 节点不能单独满足 claim 支持。

## 5. 反驳、失效与替代

- 指向 criterion 节点的未解决 `contradicts` 边产生 critical `unresolved-contradiction`；
- 已解决 `contradicts` 边保留 info 诊断，不否决；
- criterion 或支持节点的 `invalidated / superseded / conflicted / stale` 状态不满足支持；
- 支持节点过期、未来、跨 session 或跨 surface 均不满足支持；
- 显式 evidence ref 缺失、无效、过期、未来或跨域时按 closed reason code 披露；若没有其他有效支持，verdict 为 `fail`。

## 6. 输出

```ts
type ClaimSupportVerdict = 'pass' | 'warn' | 'fail';
type ClaimSupportSeverity = 'info' | 'warning' | 'critical';

interface ClaimSupportCriterion {
  index: number;
  taskStatus: TaskCriterionStatus;
  criterionNodeId: string | null;
  criterionNodeDigest: string | null;
  criterionNodeStatus: EvidenceStatus | null;
  supportRefs: EvidenceRefProjection[];
  contradictionRefs: EvidenceRefProjection[];
  explicitRefs: number;
  nonNodeRefs: number;
  reasonCodes: ClaimSupportReasonCode[];
}

interface ClaimSupportDiagnostic {
  code: ClaimSupportReasonCode;
  severity: ClaimSupportSeverity;
  criterionIndex: number | null;
  nodeId: string | null;
  count: number | null;
}

interface ClaimSupportSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'evidence-support-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  taskRevision: number;
  evaluatedAt: number;
  verdict: ClaimSupportVerdict;
  criteria: ClaimSupportCriterion[];
  diagnostics: ClaimSupportDiagnostic[];
  summary: {
    criteria: number;
    met: number;
    supported: number;
    unsupported: number;
    contradicted: number;
    supportRefs: number;
    contradictionRefs: number;
    nonNodeRefs: number;
    warnings: number;
    critical: number;
    omitted: number;
  };
  digest: string;
}
```

输出只包含 digest、封闭枚举、计数、时间、criterion index 与 Evidence Graph node id。原始 goal、criterion text、subject、claim、value、session/surface、窗口 ID、截图与审批令牌都不进入。

## 7. 封闭 reason code

| code | severity | 含义 |
| --- | --- | --- |
| `invalid-input` | critical | Task State、Evidence Graph 或 GoalSpec 非法 |
| `criterion-spec-mismatch` | critical | GoalSpec 与 Task State criterion 数量、顺序或文本不一致 |
| `criterion-node-missing` | critical | 找不到精确 criterion 节点 |
| `criterion-node-mismatch` | critical | criterion 节点 index/status/text 与 Task State 不一致 |
| `criterion-node-inactive` | critical | criterion 节点非 active |
| `criterion-node-expired` | critical | criterion 节点已过期 |
| `criterion-node-future` | critical | criterion 节点时间晚于 asOf |
| `support-missing` | critical | met criterion 没有有效支持 |
| `support-inactive` | warning | 候选支持节点非 active |
| `support-expired` | warning | 候选支持节点已过期 |
| `support-future` | warning | 候选支持节点时间晚于 asOf |
| `support-cross-session` | warning | 候选支持跨 session |
| `support-cross-surface` | warning | 候选支持跨 surface |
| `support-non-observable` | warning | 候选支持来源不可观察或为预测/任务状态自证 |
| `evidence-ref-missing` | critical | 显式 evidence ref 找不到节点 |
| `evidence-ref-invalid` | warning | 显式 evidence ref 非节点、无效或不可观察 |
| `unresolved-contradiction` | critical | criterion 存在未解决反驳 |
| `resolved-contradiction` | info | criterion 存在已解决反驳 |
| `criterion-not-met` | info | criterion 尚未 met，不参与支持判定 |
| `capacity-omission` | warning | 诊断或 ref 达到上限并被省略 |

## 8. 判定算法

1. 校验 Task State、Evidence Graph、GoalSpec 与 asOf；失败返回 `fail / invalid-input`。
2. 校验 GoalSpec 与 Task State criterion 完全一致；失败返回 `fail / criterion-spec-mismatch`。
3. 为每个 criterion 定位最新精确节点并校验身份、状态、时间与 value。
4. 收集 supports 边、显式 evidence refs 与 contradicts 边。
5. 对每个候选支持/反驳执行同域、active、新鲜度、kind/source 可观察性检查。
6. met criterion 至少一个有效支持，且无未解决反驳，才算 `supported`。
7. 非 met criterion 不要求支持，只记 `criterion-not-met` info。
8. 诊断按 code、criterion index、node id 稳定排序；超过 256 条时保留 critical/warning 并增加 `capacity-omission`。
9. verdict：任一 critical → `fail`；无 critical 但有 warning → `warn`；否则 `pass`。

## 9. 生产接入（已落地）

新增默认关闭配置：

```ts
autonomyClaimSupportGate: boolean = false
```

生产依赖：Task State、Evidence Graph 与 Task State Evidence Projector。启用但缺依赖时在首次感知/物理动作前 fail-closed；显式注入 gate 优先。

接入点：

1. `buildAutonomyStack` 仅在配置开启且 Task State/Evidence Graph/Task State Evidence 在场时构造 `ClaimSupportGate`；
2. `autoPilot` 在最终 Task State、Evidence Graph 与 audit 完成后调用 gate；
3. `PilotResult.claimSupport?` 保存秘密安全快照；
4. 若 `result.phase=achieved` 且 gate verdict=`fail`，将 phase 改为 `failed`，summary 追加封闭 reason code；
5. `autonomous_run` / `autonomy_resume` 输出 `claim_support` 锚点，覆盖正常、trust-vetoed 与失败路径；
6. 默认关零新增读取、零输出形状变化、零策略行为变化。

## 10. 测试与验收

### 10.1 纯核

- supports 边与显式 evidence ref 支持；
- criterion 节点缺失、value/status/text 不匹配、过期、未来、失效；
- 支持节点跨 session/surface、过期、未来、inactive、memory/model/prediction 自证；
- 未解决与已解决 contradicts；
- 非节点 `step:` 引用与缺失 ref；
- GoalSpec/Task State 不一致、畸形快照、额外字段、digest 篡改；
- 秘密安全、确定性、防御性副本、容量省略。

### 10.2 集成

- 默认关无 stack port、PilotResult 字段或锚点；
- 开启后依赖门与显式注入正确；
- 缺依赖在感知/物理动作前失败；
- 有有效支持时保持 achieved；
- 无支持或未解决反驳时 achieved → failed；
- trust-vetoed 与普通失败锚点仍保留可验证快照；
- 无模型调用、无网络、无物理派发。

### 10.3 发布

- TypeScript typecheck、build、smoke:dist、focused tests、full test/verify；
- 新文件登记 traversal census，新导出接线或明确豁免；
- config 文档再生成；
- 覆盖棘门不得下降；
- 真实长程收益与裁判校准留待后续配对 A/B，不把确定性闸门宣传为 SOTA。

### 10.4 生产集成验证 Snapshot（2026-12-07）

- `autonomyClaimSupportGate=false` 默认关闭；`buildAutonomyStack` 仅在 Task State、Evidence Graph 与 Task State Evidence Projector 均在场时构造 gate，显式注入优先。
- `autoPilot` 在最终 Task State/Evidence Graph/audit 后评估；critical、gate 抛错或非法快照在发布 `achieved` 前将 phase 改为 `failed`，并保留 `PilotResult.claimSupport`。
- `autonomous_run` / `autonomy_resume` 的 `claim_support` 锚点覆盖正常、trust-vetoed 与失败路径；缺依赖在感知/物理动作前 fail-closed。
- 测试：`test/autonomy.claimSupport.test.ts`（257 行，9 tests）、`test/autonomy.claimSupport.integration.test.ts`（284 行，8 tests）、`test/distClaimSupportCoverage.test.ts`（71 行，2 tests）；Claim Support/Compaction/Trajectory Trust 聚焦 **37/37 PASS**，发布 dist **4/4 PASS**。
- 构建：**448 files**，content digest **`4eccde9afd0b`**；`npm run smoke:dist` **447 dist modules import clean（1 skipped）**，manifest SHA-256 **`9f93937b15535575cf20bf2337cecfb4a89a81fcef27573aae032a232e220ac5`**。
- 全量：**7475 tests / 7466 pass / 0 fail / 9 skipped**；完整 verify **89.42%** 覆盖棘门通过（bench 90.05% · dist 69.34% · scripts 74.29% · src 96.38%），traversal **1350/1350**、wiring **775/775**、benchmark integrity **25/25**、mutation ratchet **100%**；BC-1..BC-5 零命中。
- 治理：新源/测试全部登记 traversal；Task State 快照校验提取为 `taskStateSnapshot.ts` 共享单源，Continuation Compaction 与 Claim Support 复用；config 文档再生为 **252 fields / 262 lines**。

## 11. 边界

本能力只证明“met criterion 可以被精确、新鲜、同域、可观察的证据支持或反驳”。它不证明证据语义正确、不证明模型裁判可靠、不证明 OSWorld 2.0/OS-Omni 长程收益、不证明跨平台泛化，也不替代独立终局 oracle。
