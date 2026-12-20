# Evidence-Bound Continuation Carriers 设计

## 1. 定位

本设计把长程 agent 的上下文从“反复压缩交互历史”改为“维护可复用进展对象”。直接参考 CarryOn 的 continuation carriers / execution context / live tail 分层，并吸收 AgentHorizon 与 ExeVR 对长轨迹隐藏证据、约束和副作用的审计要求。

能力名称：**Evidence-Bound Continuation Carriers**。

它是默认关闭、确定性、秘密安全的观察/规划 sidecar：

- 不执行动作、不调用模型、不访问桌面或网络；
- 不替代 Task State Ledger、Evidence Graph、Behavior Narrative、Verifier Ensemble 或独立 Final-State Observer；
- 不恢复授权、审批、物理租约、窗口焦点或完成权；
- 不把任务叙述、模型判断或帧变化升级为事实。

## 2. 输入

```ts
interface ContinuationCarrierInput {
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

约束：

- `taskState` 必须来自 `TaskStateLedger.snapshot()`，或通过其完整结构校验；
- Evidence Graph 快照必须来自 `EvidenceGraph.snapshot()`，节点/边引用完整；
- 可选 audit 必须版本、digest 与计数结构合法；
- 可选 narrative 必须通过 `verifyBehaviorNarrative`；
- 缺依赖时能力不可用，不伪造 carrier；默认关闭时完全不读取这些输入。

## 3. 输出

```ts
interface ContinuationCarrierSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'observation-and-planning-only';
  sessionDigest: string;
  surfaceDigest: string | null;
  goalDigest: string;
  goalLength: number;
  taskRevision: number;
  foldedAt: number;
  carriers: ContinuationCarrier[];
  executionContext: ContinuationExecutionContext;
  liveTail: ContinuationLiveTail;
  evidence: ContinuationEvidenceSummary;
  stats: ContinuationCarrierStats;
  digest: string;
}
```

### 3.1 Carrier

```ts
interface ContinuationCarrier {
  id: string;
  kind: 'criterion' | 'constraint' | 'fact' | 'action' | 'checkpoint';
  status: string;               // 封闭状态枚举，按 kind 校验
  revision: number;             // 该 carrier 最后一次变化时的 Task State revision
  firstSeenAt: number;
  lastSeenAt: number;
  version: number;              // 指纹变化次数，从 1 开始
  textLength: number;
  textDigest: string;
  evidenceRefs: ContinuationEvidenceRef[];
  evidenceOmitted: number;      // 因 evidence ref 上限省略的引用数
  evidenceStatus: 'bound' | 'partial' | 'missing' | 'stale' | 'conflicted' | 'invalidated' | 'superseded' | 'expired';
  invalidatedBy: string[];      // carrier id 或 evidence node id
  supersedes: string | null;    // 上一版本 carrier digest
  lifecycle: 'active' | 'evicted';
  digest: string;
}
```

原始 goal、criterion text、constraint text、fact subject/claim、action target、checkpoint evidence、session/surface 原文都不进入输出；只保留长度、SHA-256 摘要、封闭枚举、计数与证据节点 ID。

### 3.2 Evidence Ref

```ts
interface ContinuationEvidenceRef {
  nodeId: string;
  nodeDigest: string;
  kind: EvidenceKind;
  status: EvidenceStatus;
  relation: 'supports' | 'contradicts' | 'invalidates' | 'supersedes' | null;
  at: number;
  expiredAsOf: boolean;
}
```

绑定规则：

1. Task State Evidence Projector 的 subject 必须是精确同 session、同 surface、同实体；
2. 同一 subject 取 `at` 最大、再按 node id 字典序最大的节点；
3. `criteria[].evidenceRefs` 只有命中现存 `ev:<n>` 节点才作为显式证据；`step:<n>` 等非节点引用只保留 digest，不伪装成图节点；
4. `facts[].evidenceRef` 同理；
5. checkpoint 通过 projector 的 `supports` / `contradicts` 边绑定 criterion；
6. 缺节点、过期、冲突、失效或 supersede 都如实反映在 `evidenceStatus`，不补造证据。

## 4. Execution Context

`executionContext` 是给自定义 policy 的紧凑、秘密安全视图：

- `phase`、`stepIndex`、`taskRevision`、`specRevisionDigest`；
- `unmetCriteria: number[]`；
- `activeConstraints: Array<{ idDigest: string; keyDigest: string; textLength: number }>`；
- `staleFacts`、`pendingCheckpoints`、`failedCheckpoints`；
- `recentActionCounts` 与 `recentOutcomeCounts`；
- `finalStateStatus` 与 `partialScore`；
- `evidenceAuditDigest`、`behaviorNarrativeDigest`。

内置 `PolicyEngine` 忽略该字段；自定义 policy 可消费。原始判据/约束正文仍由既有 `PolicyContext.taskState` 提供，本层不扩大秘密暴露面。

## 5. Live Tail

`liveTail` 只保留最近有界交互：

- 最多 32 个 Task State action；
- 最多 32 个 Task State event；
- 可选合并最多 32 个 Behavior Narrative action/failure；
- 每项只含 index/seq、kind、outcome、effect、riskTier、physicalDispatches、frameChanged、at、targetDigest/targetLength；
- 明确报告 `truncated` 与 `omitted` 计数；
- 不保存 typed text、payload、note、截图、窗口 ID 或原始标题。

## 6. Fold 算法

`ContinuationCarrierLedger.fold(input)` 每次执行：

1. **校验**：完整验证 Task State、Evidence Graph、可选 audit/narrative；任何畸形输入返回 `null` 或保持上一快照，不部分水合。
2. **建索引**：按 `(sessionId, surface, subject)` 与显式 node id 建只读索引；边按 from/to/relation 索引。
3. **解析证据**：为 criterion/constraint/fact/action/checkpoint 解析直接节点、支持/反驳/失效/替代边与过期状态。
4. **生成候选**：每个实体产生确定性 carrier id 与指纹；指纹覆盖 kind、status、text digest/length、证据引用和失效原因，不包含全局 Task State revision，避免无关动作导致全体 carrier 升版；
5. **差分继承**：
   - id 与指纹均不变：继承 `firstSeenAt`、version 与上一版本引用，只更新 `lastSeenAt`；
   - 指纹变化：`version + 1`，`supersedes = 上一版本 digest`，保留 `firstSeenAt`；
   - 实体因 Task State容量驱逐消失：若历史 carrier 仍存在则标记 `lifecycle=evicted`，否则只增加 omitted 计数；
   - 新 session/surface：清空历史，避免跨任务污染。
6. **容量**：默认最多 256 carriers、每 carrier 16 evidence refs、64 execution constraints、32 live-tail 项；FIFO 驱逐最旧 `lastSeenAt`，同时间按 kind/id 稳定排序，累计 evicted/omitted 计数。
7. **汇总**：从最终 carriers 重建 executionContext、evidence summary、stats与 canonical SHA-256 digest。
8. **防御性**：`snapshot()` 返回深拷贝；外部修改不能影响 ledger。

## 7. 失效与冲突传播

- Task State 的 `stale / invalidated / superseded / conflicted` 原样映射；
- Evidence Graph 的过期、冲突、失效、替代边使 carrier 的 `evidenceStatus` 对应降级；
- semantic update 导致 Task State revision 前进时，所有指纹受影响 carrier 必须产生新版本；
- 未受影响 carrier 必须继承 version 与 firstSeenAt，不能整体重建；
- carrier 永远不宣布任务成功；`finalStateStatus=pass` 只是记录独立 observer 的输入事实。

## 8. 生产接入

新增默认关闭配置：

```ts
autonomyContinuationCarriers: boolean = false
```

建议依赖：`autonomyTaskStateLedger=true` 且 `autonomyEvidenceGraph=true`。缺依赖时 sidecar 不可用，不改变自主环结局。

接入点：

1. `buildAutonomyStack` 在两项依赖存在时创建 `ContinuationCarrierLedger`；
2. `autoPilot` 每轮 Task State/Evidence 同步后、`policyDecide` 前 fold 一次；
3. `PolicyContext.continuation?: ContinuationExecutionContextSummary` 只暴露紧凑摘要；
4. 运行结束用 final Task State、Evidence Graph audit 与 Behavior Narrative 做最终 fold；
5. `PilotResult.continuationCarriers?` 与 `autonomous_run` 锚点 `continuation_carriers` 只在开启时出现；
6. 默认关闭时零新增读取、零输出形状变化、零策略行为变化。

第一版不持久化 carrier ledger；未来若增加持久化，也只能恢复观察历史，不能恢复授权或完成权。

## 9. 测试与验收

### 9.1 纯核测试

- 结构/枚举/容量/digest 校验；
- 同 session/surface/subject 精确绑定，跨会话或跨 surface 拒绝；
- 缺证据、过期、冲突、失效、supersede 状态保真；
- fold 未变继承、变更版本递增、supersedes 链正确；
- Task State容量驱逐与 carrier FIFO 驱逐计数；
- 原始文本、session、surface、target、payload 不出现在输出；
- 相同输入确定性 digest，外部修改快照不影响 ledger；
- 可选 narrative/audit 的截断与 omitted 计数。

### 9.2 集成测试

- 默认关无 `PolicyContext.continuation`、无 `PilotResult` 字段、无锚点；
- 开启后自定义 policy 收到摘要，内置策略行为不变；
- 最终锚点包含防御性快照与 digest；
- Task State/Evidence Graph 故障不改变自主环结局；
- 无模型调用、无物理派发、无网络访问。

### 9.3 发布面

- TypeScript typecheck、build、focused tests、full test/verify；
- 新增 dist 覆盖测试沿用子进程隔离大 barrel 导入，避免拉低全局覆盖率；
- 新文件登记 traversal census；
- 真实长程配对 A/B 留待后续，不把纯核通过宣传为任务收益或 SOTA。

## 10. 边界

本能力只证明“长程进展可以被证据绑定地 compact、继承与审计”。它不证明 OSWorld 2.0、OS-Omni、跨平台长程任务或“世界上最好 computer use”。任何默认翻转都必须等待真实配对 A/B、成本测量与安全回归。
