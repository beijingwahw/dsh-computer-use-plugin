# Evidence-Bound Workflow Stage Graph 设计

## 1. 定位

本设计把长程 computer-use 任务从“判据集合 + 压缩历史”升级为“显式阶段依赖图 + 证据绑定进展”。直接参考 Workflow-GYM 的 workflow stage omission / error propagation / objective drift 失败分类、openJiuwen 的状态/上下文管理、TAM 的 Verified Task Advancement，以及 Subgoal-aware Memory Graph 的子目标粒度。

能力名称：**Evidence-Bound Workflow Stage Graph**。

它是默认关闭、确定性、秘密安全的观察/规划 sidecar：

- 不执行动作、不调用模型、不访问桌面或网络；
- 不替代 Task State Ledger、Evidence Graph、Continuation Carriers、Action Spine、Verifier Ensemble 或独立 Final-State Observer；
- 不恢复授权、审批、物理租约、窗口焦点或完成权；
- 不把宿主阶段声明、模型叙述或帧变化升级为事实；
- 只回答“阶段是否满足进入条件、是否已验证、是否遗漏/漂移/错误传播”，不宣布任务成功。

## 2. 输入

### 2.1 显式阶段计划

```ts
interface WorkflowStagePlan {
  version: 1;
  stages: WorkflowStageDefinition[];
  terminalStageIds: string[];
}

interface WorkflowStageDefinition {
  id: string;
  kind: 'prepare' | 'operate' | 'verify' | 'finalize' | 'custom';
  title: string;
  required: boolean;
  dependsOn: string[];
  entryCriteria: number[];
  exitCriteria: number[];
  requiredCheckpointIds: string[];
  evidenceNodeIds: string[];
  requiredEvidenceKinds: EvidenceKind[];
}
```

约束：

- `id` 为 1–64 字符稳定标识，只允许小写字母、数字、`.`、`_`、`-`，且以字母开头；
- `title` 只用于计划摘要，不进入运行输出；
- `dependsOn` 必须引用本计划内 stage id，不允许自依赖、重复依赖或环；
- `entryCriteria / exitCriteria` 是 Task State 中有序判据下标，必须在当前 Task State 范围内；
- `requiredCheckpointIds` 必须引用 Task State checkpoint id；
- `evidenceNodeIds` 是宿主显式证据节点引用，必须存在于 Evidence Graph 且 session/surface 精确匹配；
- `requiredEvidenceKinds` 是封闭 EvidenceKind 集合；
- `terminalStageIds` 必须引用本计划内 stage id，至少一个；
- 计划最多 256 stages、每 stage 最多 32 dependencies、64 criteria、64 checkpoints、64 evidence refs、16 evidence kinds；
- 计划摘要使用 canonical SHA-256；原始 id/title 不进入运行快照。

### 2.2 每次 fold

```ts
interface WorkflowStageFoldInput {
  plan: WorkflowStagePlan;
  taskState: TaskStateSnapshot;
  evidenceGraph: {
    nodes: EvidenceNode[];
    edges: EvidenceEdge[];
    stats: EvidenceGraphStats;
  };
  evidenceAudit?: EvidenceGraphAuditSummary | null;
  behaviorNarrative?: BehaviorNarrative | null;
  asOf?: number;
}
```

可选宿主转移：

```ts
interface WorkflowStageTransition {
  stageId: string;
  status: 'active' | 'verified' | 'failed' | 'skipped';
  evidenceRefs?: string[];
  reasonCode?: string;
  at?: number;
}
```

`active / verified / failed / skipped` 只是宿主观察请求；ledger 在 fold 时重新用 Task State 与 Evidence Graph 验证，不直接信任状态声明。`skipped` 只允许非 required stage，且必须提供封闭 reason code。

## 3. 输出

```ts
interface WorkflowStageSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  planDigest: string;
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  goalLength: number;
  taskRevision: number;
  evidenceAuditDigest: string | null;
  behaviorNarrativeDigest: string | null;
  foldedAt: number;
  stages: WorkflowStageSnapshotStage[];
  summary: WorkflowStageSummary;
  diagnostics: WorkflowStageDiagnostic[];
  stats: WorkflowStageStats;
  digest: string;
}
```

### 3.1 Stage 快照

```ts
interface WorkflowStageSnapshotStage {
  index: number;
  idDigest: string;
  kind: WorkflowStageDefinition['kind'];
  required: boolean;
  titleLength: number;
  titleDigest: string;
  dependsOn: number[];
  entryCriteria: number[];
  exitCriteria: number[];
  requiredCheckpointDigests: string[];
  requiredEvidenceKinds: EvidenceKind[];
  status: 'pending' | 'ready' | 'active' | 'blocked' | 'verified' | 'failed' | 'skipped' | 'stale';
  firstSeenAt: number;
  enteredAt: number | null;
  verifiedAt: number | null;
  updatedAt: number;
  evidenceRefs: WorkflowStageEvidenceRef[];
  evidenceOmitted: number;
  evidenceStatus: 'bound' | 'partial' | 'missing' | 'stale' | 'conflicted' | 'invalidated' | 'superseded' | 'expired';
  version: number;
  supersedes: string | null;
  digest: string;
}
```

原始 stage id/title、goal、session、surface、判据文本、checkpoint id、Evidence Graph subject/claim/value 都不进入输出；只保留 index、digest、length、封闭枚举、计数与证据节点 ID。

### 3.2 Evidence Ref

```ts
interface WorkflowStageEvidenceRef {
  nodeId: string;
  nodeDigest: string;
  kind: EvidenceKind;
  status: EvidenceStatus;
  relation: EvidenceRelation | null;
  at: number;
  expiredAsOf: boolean;
}
```

绑定规则：

1. Task State criterion 的 `evidenceRefs` 与 checkpoint 只接受现存 `ev:<n>` 节点；
2. 显式 `evidenceNodeIds` 必须存在，且 session/surface 与当前 Task State 精确一致；
3. 同一 stage 取显式 refs、entry/exit criteria refs、checkpoint refs 的并集，按 node id 稳定排序；
4. 缺节点、过期、冲突、失效、supersede 都如实反映在 `evidenceStatus`；
5. 非节点引用只保留 digest/计数，不伪装为图节点；
6. `workflow-stage:<planDigest>:<stageIndex>:` 前缀的孤儿证据节点产生 `orphan-evidence` 诊断。

### 3.3 Summary

```ts
interface WorkflowStageSummary {
  phase: string;
  stepIndex: number;
  taskRevision: number;
  total: number;
  required: number;
  verified: number;
  active: number;
  blocked: number;
  failed: number;
  skipped: number;
  stale: number;
  staleStageIndexes: number[];
  readyStageIndexes: number[];
  activeStageIndexes: number[];
  unmetRequiredStageIndexes: number[];
  terminalReady: boolean;
  planDrift: boolean;
}
```

`terminalReady` 只表示所有 required terminal stage 已验证，不表示任务成功。

## 4. 状态推导

ledger 每次 fold 按以下优先级推导 stage 状态：

1. **stale**：计划 digest 变化、goal binding 漂移或 session/surface 变化；
2. **failed**：任一 exit criterion `violated`、required checkpoint `fail/error`、显式失败证据或依赖失败；
3. **skipped**：仅非 required stage，且宿主显式 skip + reason code + 无未解决失败证据；
4. **verified**：所有 exit criteria `met`、required checkpoints `pass`、必需证据 bound 且未 stale/conflicted/invalidated/superseded/expired；
5. **blocked**：依赖未全部 verified、entry criterion `violated`、required stage 被请求 skip、checkpoint 缺失，或错误从依赖传播；
6. **active**：宿主请求 active 且存在有效证据；
7. **ready**：所有依赖 verified 且 entry criteria 均 `met`；
8. **pending**：其余情况。

状态只能由 `pending → ready → active → verified/failed/blocked` 或 `pending/ready → skipped` 转移；非法转移记 `invalid-transition`，不改变上一合法状态。

## 5. 诊断

封闭诊断码：

- `invalid-plan`、`duplicate-stage-id`、`unknown-dependency`、`self-dependency`、`dependency-cycle`、`invalid-terminal-stage`；
- `dependency-not-verified`、`entry-criteria-unmet`、`exit-criteria-unmet`；
- `checkpoint-pending`、`checkpoint-failed`、`checkpoint-missing`；
- `evidence-missing`、`evidence-partial`、`evidence-stale`、`evidence-conflicted`、`evidence-invalidated`、`evidence-superseded`、`evidence-expired`；
- `stage-omitted`、`required-stage-skipped`、`orphan-evidence`；
- `error-propagation`、`plan-drift`、`unverified-terminal`、`invalid-transition`。

诊断只包含 code、stage index、dependency index、evidence node id 与 digest，不包含原始文本或异常消息。

## 6. Fold 算法

1. **校验**：完整验证计划、Task State、Evidence Graph、可选 audit/narrative；畸形输入返回 `null` 或保留上一快照，不部分水合；
2. **建索引**：stage id→index、checkpoint id、evidence node id、session/surface/subject；
3. **检查计划**：重复 id、未知依赖、自依赖、环、terminal 引用、判据/checkpoint 范围；
4. **绑定证据**：解析显式 refs、criteria refs、checkpoint refs，计算 evidenceStatus；
5. **推导状态**：按第 4 节优先级计算每个 stage；
6. **传播**：依赖 failed/blocked/stale 向 dependent 传播；后续 stage 先于依赖 verified 记 `dependency-not-verified`；
7. **遗漏/漂移**：终局相位或 finalStatus 非空时，required stage 未 verified 记 `stage-omitted`；计划/goal binding 变化记 `plan-drift`；
8. **差分继承**：stage 指纹不变时继承 version/firstSeenAt；变化时 version+1、supersedes=上一 digest；
9. **容量**：最多 256 stages、每 stage 16 evidence refs、128 diagnostics；FIFO 驱逐最旧诊断并累计 omitted；
10. **汇总**：生成 summary/stats/canonical SHA-256 digest；
11. **防御性**：`snapshot()` 返回深拷贝；外部修改不影响 ledger。

## 7. 生产接入

新增默认关闭配置：

```ts
autonomyWorkflowStages: boolean = false
```

建议依赖：`autonomyTaskStateLedger=true` 且 `autonomyEvidenceGraph=true`。阶段计划由宿主通过 `RuntimeDeps.workflowStagePlan` 显式注入；缺计划或依赖时 sidecar 不可用，不改变自主环结局。

接入点：

1. `buildAutonomyStack` 在配置开启、计划合法且 Task State/Evidence Graph 均在场时铸造 `WorkflowStageLedger`；显式 `RuntimeDeps.workflowStages` 注入优先；
2. `autoPilot` 每轮 Task State/Evidence 同步后、`policyDecide` 前 fold 一次；
3. `PolicyContext.workflowStages?: WorkflowStageSummary` 只暴露紧凑摘要；内置 `PolicyEngine` 忽略，自定义 policy 可消费；
4. 宿主可通过注入的 ledger 引用调用 `recordTransition()` 提交观察请求；policy/model 不能直接写阶段状态；
5. 运行结束用 final Task State、Evidence Graph audit 与 Behavior Narrative 做最终 fold；
6. `PilotResult.workflowStages?` 与 `autonomous_run` / `autonomy_resume` 锚点 `workflow_stages` 只在开启时出现；
7. 默认关闭时零新增读取、零输出形状变化、零策略行为变化。

第一版不持久化 stage ledger；未来持久化也只能恢复观察历史，不能恢复授权、审批、物理租约或完成权。`staleStageIndexes` 是摘要与快照 digest 的必需字段；缺少该字段的旧形状由 `verifyWorkflowStageSnapshot` 明确拒绝，不能静默补空后放行。

### 7.1 已实现接入

- `autonomyWorkflowStages` 默认 `false`；仅当配置开启、宿主注入合法 `workflowStagePlan`、Task State 与 Evidence Graph 均在场时铸造账本，显式 `workflowStages` 注入优先。
- `autoPilot` 在每轮策略决策前 fold，并向自定义 `PolicyContext.workflowStages` 提供秘密安全摘要；内置策略忽略该摘要。
- 终局使用 final Task State、Evidence Graph Audit 与 Behavior Narrative 做最终 fold；`PilotResult.workflowStages` 仅在成功 fold 时出现。
- `autonomous_run` / `autonomy_resume` 的正常、trust-vetoed 与失败锚点均按开启条件输出 `workflow_stages`；sidecar 异常不改变自主环结局。
- Evidence Graph 快照校验与证据 ref 投影提取到 `src/autonomy/evidenceGraphProjection.ts`，由 Continuation Carriers 与 Workflow Stage Graph 单源复用，避免验证语义漂移。

## 8. 测试与验收

### 8.1 纯核测试

- 计划完整性、重复 id、未知/自依赖、环、非法 terminal、判据/checkpoint 范围；
- 状态推导与合法/非法转移；
- criteria/checkpoint/evidence 的精确绑定与缺失/过期/冲突/失效/supersede 保真；
- 依赖未验证、错误传播、阶段遗漏、required skip、orphan evidence、plan drift；
- 跨 fold 差分继承与 supersedes 链；
- 容量驱逐、诊断上限与 omitted 计数；
- 原始 plan/title/goal/session/surface/criterion/checkpoint/evidence 文本不出现在输出；
- 相同输入确定性 digest、外部修改快照不影响 ledger、digest 篡改 fail-closed；
- 可选 audit/narrative digest 绑定与畸形输入保留旧快照。

### 8.2 集成测试

- 默认关无 `PolicyContext.workflowStages`、无 `PilotResult` 字段、无锚点；
- 开启但缺计划/依赖时 sidecar 不可用；
- 显式注入优先，自定义 policy 收到秘密安全摘要；
- 宿主 transition 请求在 fold 时被证据重新验证；
- 最终锚点包含防御性快照与 digest；
- sidecar 故障不改变自主环结局；
- 无模型调用、无物理派发、无网络访问。

### 8.3 发布面

- TypeScript typecheck、build、focused tests、full test/verify；
- 新增 dist 覆盖测试沿用子进程隔离大 barrel 导入，避免拉低全局覆盖率；
- 新文件登记 traversal census；
- 真实长程配对 A/B 留待后续，不把纯核通过宣传为任务收益或 SOTA。

### 8.4 本轮验证Snapshot（2026-12-05）

- `npm run typecheck`：通过；
- Workflow Stage Graph 纯核 + 集成 + 配置文档聚焦测试：**39/39 通过**；
- `npm run build`：通过，`dist` **437 个文件**，content digest `7fb3c80e3505e4d41a8a1e5047d75be01647892a2a35c4dddfd4ed2b23bf15d4`；
- `npm run smoke:dist`：**436 个 dist 模块 import 干净**（1 个 CLI 入口按既有规则跳过），manifest SHA-256 全部一致；
- 发布 dist 聚焦测试：**4/4 通过**；
- `npm test`：**7325 tests / 7316 pass / 0 fail / 9 skipped**；
- `npm run verify`：通过，coverage gate **7325 tests / 7315 pass / 9 skipped**，全局行覆盖 **89.38%**，`bench 89.63%`、`dist 68.15%`、`scripts 74.49%`、`src 96.33%`；遍历 **1312/1312**，接线豁免 **774/774**，bench integrity **25/25**，mutation ratchet **100%**；
- `python scripts/bug_class_lint.py --strict`：全库零命中；共享 Evidence Graph 投影单源消除了 Continuation Carriers 与 Workflow Stage Graph 的函数体克隆。

## 9. 边界

本能力只证明“长程工作流可以被显式建模、证据绑定地跟踪与审计”。它不证明 OSWorld 2.0、OS-Omni、跨平台长程任务或“世界上最好 computer use”。任何默认翻转都必须等待真实配对 A/B、成本测量与安全回归。

## 10. 恢复排序与根因闸

生产 `autonomyWorkflowStageRecovery` decorator 对多个 stale 阶段按依赖图排序，先处理没有未解决依赖的根阶段，再处理下游阶段。独立阶段保持稳定的 stage index 顺序。

若下游阶段存在恢复动作，但它依赖的 stale 根阶段没有宿主声明的恢复动作，策略返回 `workflow-recovery-root-unavailable`，不派发下游动作。这样可以避免把症状修补误记为根因恢复。该闸只阻断恢复 decorator，不改变内置策略、最终状态观察或授权边界。

恢复动作还要求目标标签、角色、几何框与中心保持一致。同名多几何目标、非有限坐标、反向矩形或缺失中心均返回 `workflow-recovery-target-unavailable`。

## 11. 预编译续接树

`autonomyAnticipatoryPolicyTree` 是一个默认关闭的预测执行旁路。Predictive Planner 产生至少两步且第一步由模型支持时，树只缓存第二步。缓存绑定量化屏幕类型、目标与规格摘要、第一步动作签名、第一步真实结果和第二步当前目标身份。下一轮消费必须通过全部绑定检查，且分支只允许使用一次并受 30 秒寿命限制。

目标移动、角色变化、同名多几何、规格修订、第一步失败、屏型漂移或超时都会销毁分支。销毁后闭环回到普通 `policy.decide`，不会把预测当作观察事实，也不会跳过能力路由、认识论闸门、宪法、审批、派发前新鲜度、Action Spine 或终局验证。
