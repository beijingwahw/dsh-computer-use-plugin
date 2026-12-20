# Frontier Predictive Planner

## 定位

Predictive Planner 是自主环的 **opt-in、滚动时域、预算感知规划 sidecar**。它不替代 `PolicyEngine`，不发明动作，也不绕过宪法、审批、派发新鲜度或终局验证；它只在策略已经产生的候选集合内，利用世界模型先验、反事实效用、证据图冲突与信息增益，预测哪条多步路径更值得先走。

首版采用 **抽象屏型 beam search**，不是像素级世界模型 rollout。每个真实动作执行后自动重新感知、重新规划；预测路径只用于选择当前第一步，绝不被当作已经发生的世界状态。

## 研究依据

- Agent S2 的 Proactive Hierarchical Planning 强调在观察变化时进行多时间尺度重规划；本设计采用 receding-horizon，每步重铸，而非一次性长计划。
- GUI-CC 指出单步看起来合理的屏幕生成不保证多步上下文一致；因此首版只把世界模型当转移先验，不把生成屏幕当可执行真相。
- UI-TARS-2 / OpenCUA 的原生 agent loop 强调感知、动作、记忆与验证统一；本规划器只补足“动作前比较候选路径”，不另起执行环。
- Dyna 式世界模型价值在于预测、执行、更新循环；本模块严格只读世界模型，学习仍由既有 prophecy/worldModel 回灌负责。

参考：

- Agent S2: <https://arxiv.org/abs/2504.00906>
- GUI-CC: <https://arxiv.org/abs/2512.15431>
- UI-TARS-2: <https://arxiv.org/abs/2509.02544>
- OpenCUA: <https://arxiv.org/abs/2508.09123>

## 非目标

- 不生成新的点击、键入、热键或宏动作；候选必须来自 `PolicyDecision.candidates`，并始终包含策略当前选择。
- 不直接调用物理后端、VLM、OCR、UIA 或文件系统。
- 不把预测节点提升为 `fact`，不改变 `WorldSnapshot`、`ExecOutcome`、`PilotResult` 或完成裁决。
- 不在首版实现像素级未来画面生成、持久化规划树或跨任务规划迁移。

## 核心契约

```ts
interface PredictivePlannerRequest {
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  candidates: readonly PolicyAction[];
  history: readonly { action: PolicyAction; outcome: StepOutcome }[];
  budgetRemaining: { steps: number; ms: number };
  sessionId?: string;
  surface?: string | null;
  worldModel?: PredictiveWorldModelPort;
  evidenceGraph?: EvidenceGraph;
  preferredActionKeys?: readonly string[];
  now?: () => number;
}

interface PredictivePlannerResult {
  chosen: PolicyAction;
  ranked: PredictiveCandidate[];
  path: PredictivePathStep[];
  score: number;
  reason: string;
  budget: {
    depth: number;
    nodes: number;
    modelReads: number;
    durationMs: number;
    exhausted: boolean;
  };
}
```

`PredictiveWorldModelPort` 是结构端口，兼容既有 `WorldModelReadPort` 的 `{top}` 方言，并可选携带 `distribution / evidence / entropyBits / successProb`。端口缺席、抛错或坏形状一律表示“无模型知识”，不得伪造置信。

## 算法

### 1. 候选归一化

- 丢弃空对象、缺 `kind` 或非法风险分层候选。
- 去重键使用既有 `actionSignature`，保留首次出现顺序。
- 若策略当前 `action` 不在候选中，追加到末尾，保证规划器永远不会把原动作从可选面删掉。
- 只有一个候选时直接回退，零模型读取、零图查询。

### 2. 一层反事实底座

复用 `counterfactual.rankTopK`，不复制三围评分公式：

- `progressProbability`：目标语义先验 × 重复折价 × 世界模型转移置信；
- `informationGain`：观察动作先验 + 点击新鲜度；
- `risk`：既有风险分层映射；
- `utility`：诚实预测效用，改选偏置只影响排序，不污染账面。

### 3. 证据图调整

查询当前 `sessionId + surface` 的活跃 observation/action/outcome/fact：

- 有支持当前动作或判据的活跃事实：小幅加分；
- 有未解决 `contradicts` 或当前 surface 的终局失败：扣分并保留理由；
- 过期、被替代、失效或跨 surface 证据：不加分；
- 图查询失败：按无证据中性处理，绝不阻塞规划。

证据调整只改变候选排序，不把图节点写成已验证事实。

### 4. 抽象屏型 Beam Search

每个搜索节点携带：

- 当前抽象屏型；
- 已走动作路径；
- 累积概率；
- 累积效用；
- 最弱证据量；
- 冲突计数。

扩展时：

1. 从当前节点复制候选集，按一层反事实效用排序；
2. 读取世界模型 `predict(currentType, actionKey)`；
3. 有分布时按概率展开 top destinations，无分布时以中性概率留在当前抽象屏型；
4. 子节点效用 = 父效用 + 折扣 ×（反事实效用 + 模型先验 + 证据调整 − 冲突成本）；
5. 只保留 beam width 个最佳节点，直到最大深度或预算耗尽。

首版默认 `depth=3`、`beamWidth=4`、`maxNodes=32`、`maxModelReads=64`、`maxDurationMs=25ms`。所有上限均有硬钳制；预算耗尽时返回当前最佳部分路径并置 `exhausted=true`，不伪造完整计划。

### 5. 输出与守恒

- 只返回路径的 **第一步** 给自主环；完整路径用于审计、解释与后续 prediction 证据。
- 最终动作仍逐一通过 epistemic gate、宪法、审批、动作闸与派发前新鲜度闸。
- 若规划器异常、预算不足或候选不足，原策略动作逐字节回退。
- 相同输入、相同模型/图快照与相同注入时钟产生相同排序和路径。

## 接入策略

1. 新增纯核 `src/autonomy/predictivePlanner.ts`，零 IO、零网络、零物理副作用。
2. `AutonomyDeps.predictivePlanner?: PredictivePlannerPort` 为唯一环内端口；`RuntimeDeps` 可显式注入同一对象。
3. `buildAutonomyStack` 仅在 `autonomyPredictivePlanner=true` 时铸规划器，使用既有世界模型只读面与可选 EvidenceGraph；显式注入优先。
4. `autoPilot.policyDecide` 在策略返回后、探索/宪法/派发前调用；仅对多候选决策重排，单动作、弹窗、显式有序判据与 escalate 保持旧路径。
5. 规划结果可写为 EvidenceGraph `prediction` 节点，`derived-from` 当前 observation；预测不得写成 fact。
6. 配置默认 `autonomyPredictivePlanner=false`；深度与 beam width 仅作有界运营参数。

## 安全与失败语义

- **候选封闭**：规划器不能创造候选，不能扩大动作空间。
- **安全门后置**：重排不是授权；任何危险动作仍必须经过既有安全链。
- **Fail-soft**：模型、图、时钟或规划器故障统一回退原策略动作。
- **预算优先**：剩余步数或时间不足时不做深搜，避免规划税吞掉执行预算。
- **秘密最小化**：prediction 证据只存动作签名、路径、分数、模型证据量与冲突计数，不存键入原文、令牌或凭据。
- **预测非事实**：世界模型转移先验与证据图支持都不能替代真实执行后的独立验证。

## 验收

- 核心测试：确定性、候选封闭、模型分布展开、证据冲突扣分、信息增益、深度/beam/节点/模型读取/时长预算、部分路径诚实降级、坏输入 fail-soft。
- 集成测试：默认关 parity、opt-in 多候选重排、单候选零开销、显式注入优先、预测证据写入、模型/图故障回退、最终动作仍过宪法。
- 全量门禁：typecheck、build、source/dist smoke、traversal、wiring、cycle、genesis、完整 Node 套件与 `git diff --check`。
