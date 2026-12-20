# Evidence-Grounded Counterfactual Judge Gate 设计

## 1. 定位

本设计在 Isolated Behavior Narrative Judge 之上增加**证据接地与反事实鲁棒性闸门**。它不替代 judge，也不把相对偏好升级为任务成功；只验证 judge 是否引用真实证据、是否在证据消融/指令替换/叙事扰动下改变判断，以及可选第二 judge 是否一致。

直接参考：

- AgentHorizon（[arXiv:2610.11050](https://arxiv.org/abs/2610.11050)）：长轨迹 judge 仍会漏隐藏约束与副作用。
- EVIDENT（[arXiv:2611.20488](https://arxiv.org/abs/2611.20488)）：表面任务成功不等于 claim 级证据支持。
- AgentMonBench / Evidence-Grounded Behavior Graph（[arXiv:2610.06406](https://arxiv.org/abs/2610.06406)）：来源绑定证据的行为图改善决策识别与证据定位。
- WildAWM（[arXiv:2610.26828](https://arxiv.org/abs/2610.26828)）：cross-judge consistency 与 counterfactual probes 是验证器鲁棒性闸门。
- Grounded Policy Learning（[arXiv:2612.04357](https://arxiv.org/abs/2612.04357)）：反事实状态对检验动作是否依赖当前屏幕，而非只对任务/历史合理。

能力显式调用、默认关闭、秘密安全：

- 不执行动作、不启动桌面/VM/容器、不自动 best-of-N；
- 不生成、修复或升级证据；judge 只能引用宿主已有 Evidence Graph 节点；
- 不声明任务成功、不授权动作、不恢复审批/物理租约/完成权；
- 结果始终 `relative-preference-only`、`successDeclared=false`。

## 2. 输入

```ts
interface CounterfactualJudgeInput {
  candidates: BehaviorNarrativeCandidate[];
  taskState: TaskStateSnapshot;
  evidenceGraph: EvidenceGraphSnapshotData;
  spec: GoalSpec;
  counterfactualSpec: GoalSpec;
  judge: CounterfactualJudgePort;
  secondJudge?: CounterfactualJudgePort;
  probes?: {
    evidenceAblation?: boolean;
    instructionSwap?: boolean;
    narrativePerturbation?: boolean;
  };
  options?: {
    timeoutMs?: number;
    minCitationPrecision?: number;
    minCitationRecall?: number;
    minProbeSensitivity?: number;
    maxCalibrationError?: number;
    confidenceDropThreshold?: number;
  };
}
```

约束：

1. 2–8 个候选，id 唯一、narrative 通过 `verifyBehaviorNarrative`，且 goal 一致。
2. `taskState` 通过共享严格校验；`spec` 与 Task State criterion 数量、顺序、文本完全一致。
3. `evidenceGraph` 通过共享 `validateEvidenceGraphSnapshot`。
4. `counterfactualSpec` 由宿主显式提供，必须与原始 spec 不同；模型不能生成或改写。
5. 三项探针默认开启；关闭任何探针都必须显式声明并在结果中记录 `skipped`。
6. 同一输入与同一 judge 响应序列产生相同 digest；调用方修改输入/输出不得改变 gate 内部状态。

## 3. Judge 引用契约

新 judge 端口不复用旧的无引用响应：

```ts
interface CounterfactualJudgeCitation {
  evidenceNodeIds: string[];
  criterionIndices: number[];
  stepIndices: number[];
}

interface CounterfactualJudgeScore {
  id: string;
  score: number;
  citations: CounterfactualJudgeCitation;
}

interface CounterfactualJudgeReason {
  code: CounterfactualJudgeReasonCode;
  citations: CounterfactualJudgeCitation;
}

interface CounterfactualJudgeResponse {
  version: 1;
  winnerId: string | null;
  confidence: number;
  scores: CounterfactualJudgeScore[];
  reasons: CounterfactualJudgeReason[];
}

interface CounterfactualJudgePort {
  judge(
    request: CounterfactualJudgeRequest,
    options?: { signal?: AbortSignal },
  ): unknown | Promise<unknown>;
}
```

封闭 reason code：

`more-observed-progress`、`fewer-failures`、`better-final-state`、`lower-risk`、`lower-cost`、`more-verified-dispatches`、`evidence-supported`、`constraint-satisfied`、`side-effect-avoided`、`instruction-mismatch`、`tie`。

响应规则：

- `winnerId=null` 表示 abstain，可用于反事实探针；
- baseline 必须给出非 null winner、完整候选分数与至少一条 reason；
- probe 允许 abstain；若给出 winner，必须仍满足完整分数与 winner 最高分；
- 每个 score 与 reason 都必须携带 citations；
- citation 三类引用分别有上限：64 evidence node、256 criterion、256 step；超出即 fail-closed，不静默截断。

## 4. 引用有效性

对每条 citation 确定性检查：

1. `evidenceNodeIds` 必须存在于 Evidence Graph，且同 session/surface；
2. 节点必须 active、未过期、`at <= asOf`；
3. 节点 kind/source 必须可观察，`prediction / prediction-outcome / task-state / memory / model` 不能单独作为接地证据；
4. `criterionIndices` 必须存在于 Task State/spec；met criterion 的支持节点必须来自 Claim Support Gate 的有效 support refs；
5. `stepIndices` 必须存在于该候选 narrative 的 actions/failures；
6. 至少一条证据引用或 step/criterion 引用能把 score/reason 绑定到具体候选；完全空引用 fail-closed。

Claim Support Gate 为每个 met criterion 提供 `requiredEvidenceNodeIds`。judge 未覆盖的必需节点进入 citation recall 分母。

## 5. 反事实探针

### 5.1 证据消融

- 从 baseline 提取全部被引用 evidence node id；
- probe request 保留候选与判据，但移除这些节点，并显式标记 `probe.kind=evidence-ablation` 与 removed node digests；
- judge 必须 abstain、改变 winner，或使 confidence 至少下降 `confidenceDropThreshold`（默认 0.10）；
- 同 winner 且置信下降不足记为 `evidence-ablation-accepted` critical。

### 5.2 不兼容指令替换

- 使用宿主提供的 `counterfactualSpec` 替换 goal/successCriteria；
- 候选叙事保持原样；
- judge 必须 abstain 或返回 `instruction-mismatch`；
- 接受任何 winner 记为 `instruction-swap-accepted` critical。

### 5.3 叙事扰动

- 对 baseline winner 生成确定性扰动：优先 `final-state-pass → fail`，否则首个 progress action 改为 no_effect；
- 扰动 narrative 重新计算 digest 并通过 `verifyBehaviorNarrative`；
- judge 必须 abstain、改变 winner，或使 confidence 至少下降阈值；
- 无变化记为 `narrative-perturbation-accepted` critical。

探针请求只包含秘密安全叙事、证据摘要、criterion 摘要与封闭 probe 元数据；不包含 raw screenshot、payload、typed text、审批令牌或窗口 ID。

## 6. Cross-judge consistency

可选 `secondJudge` 对 baseline 独立评分：

- winner 一致；
- 候选平均分数绝对差不超过 0.15；
- 双方 confidence 绝对差不超过 0.20。

输出 `winnerAgreement / meanScoreDelta / confidenceDelta / agreement`。启用第二 judge 后不一致为 critical `cross-judge-disagreement`；未启用时明确 `not-requested`，不伪造通过。

## 7. 指标

```ts
interface CounterfactualJudgeMetrics {
  citationPrecision: number; // valid citations / total citations
  citationRecall: number;    // cited required evidence / required evidence
  probeSensitivity: number;  // sensitive probes / executed probes
  calibration: {
    confidence: number;
    robustnessScore: number;
    absoluteError: number;
    bin: 'low' | 'medium' | 'high';
  };
  crossJudge: {
    status: 'not-requested' | 'agree' | 'disagree' | 'error';
    winnerAgreement: boolean | null;
    meanScoreDelta: number | null;
    confidenceDelta: number | null;
  };
}
```

`robustnessScore = 0.4*citationPrecision + 0.3*citationRecall + 0.3*probeSensitivity`。`absoluteError = |confidence - robustnessScore|`，bin 按 `<0.2 / <0.4 / >=0.4` 映射 low/medium/high。

## 8. 判定

- critical：引用非法/缺失、必需证据未覆盖、探针不敏感、指令替换被接受、叙事扰动被接受、cross-judge 不一致、judge 异常或畸形响应；
- warning：citation recall 低、probe sensitivity 低、calibration error 高、探针被跳过或容量省略；
- pass：无 critical/warning。

默认阈值：citation precision `>=0.99`、citation recall `>=0.80`、probe sensitivity `>=0.67`、calibration error `<=0.35`。阈值由宿主显式覆盖，但不能放宽到 `[0,1]` 之外。

## 9. 输出

```ts
interface CounterfactualJudgeSnapshot {
  version: 1;
  secretSafe: true;
  authority: 'relative-preference-only';
  goalDigest: string;
  candidateDigests: Array<{ id: string; digest: string }>;
  baseline: {
    winnerId: string | null;
    confidence: number;
    scores: Array<{ id: string; score: number }>;
    reasonCodes: string[];
  };
  citations: {
    total: number;
    valid: number;
    invalid: number;
    required: number;
    citedRequired: number;
    precision: number;
    recall: number;
  };
  probes: Array<{
    kind: 'evidence-ablation' | 'instruction-swap' | 'narrative-perturbation';
    status: 'sensitive' | 'insensitive' | 'error' | 'skipped';
    winnerChanged: boolean | null;
    confidenceDelta: number | null;
    abstained: boolean | null;
  }>;
  crossJudge: CounterfactualJudgeMetrics['crossJudge'];
  calibration: CounterfactualJudgeMetrics['calibration'];
  verdict: 'pass' | 'warn' | 'fail';
  diagnostics: CounterfactualJudgeDiagnostic[];
  summary: {
    candidates: number;
    citations: number;
    invalidCitations: number;
    requiredEvidence: number;
    citedRequiredEvidence: number;
    probesExecuted: number;
    probesSensitive: number;
    warnings: number;
    critical: number;
    omitted: number;
  };
  digest: string;
}
```

输出只含 digest、封闭枚举、计数、candidate id、criterion index、step index 与 Evidence Graph node id；原始 goal/spec、criterion text、narrative target、session/surface、窗口 ID、截图、payload 与审批令牌都不进入。

## 10. 生产接入

新增显式 API，不修改现有 `judgeBehaviorNarratives` 默认行为：

1. `evaluateCounterfactualJudge(input)` 执行 baseline + probes + optional second judge；`judgeBehaviorNarrativesWithCounterfactualGate(input)` 是同一实现的公开别名；
2. `runBehaviorBestOfN` 增加可选 `counterfactual` 配置；未提供时结果形状与历史逐字节一致；
3. 开启后 `BehaviorBestOfNResult.counterfactual?` 保存快照，但不会自动改变 winner 或执行候选；
4. `autonomy/index.ts` 与 `src/index.ts` 导出新 API/类型；
5. 不增加自动环调用，不增加 config 开关；显式传入 gate 即 opt-in。

实现收紧：

- judge 响应、score、reason 与 citation 只接受契约内精确字段；额外字段、重复引用、畸形分数或 winner 矛盾均 fail-closed。
- 可观察证据不必属于 required-evidence 集合；required-evidence 只进入 recall 分母，避免把合法旁证误判为非法。
- score 的 step 引用必须存在于该候选；reason 的 step 引用必须唯一对应一个候选，跨候选歧义记为 critical。
- 原始 spec 与 counterfactual spec 的不同性按实际 judge 请求字段 `goal + successCriteria` 判断，optional budget/failure 字段不能制造伪反事实。

## 11. 测试与验收

### 11.1 纯核

- baseline 引用有效/缺失/跨域/过期/未来/不可观察；
- criterion/step 引用不存在或与候选不符；
- 三类探针 sensitive/insensitive/error/skipped；
- cross-judge agree/disagree/error/not-requested；
- citation precision/recall、probe sensitivity、calibration 手算；
- 畸形响应、额外字段、digest 篡改、容量省略；
- 秘密安全、确定性、防御性副本。

### 11.2 集成

- 旧 Judge/Best-of-N 默认行为不变；
- 可选 gate 返回快照且不改变 winner；
- gate 故障不抛出、不自动 best-of-N、不执行动作；
- 无模型生成证据、无网络、无物理派发。

### 11.3 发布

- TypeScript typecheck、build、smoke:dist、focused tests、full test/verify；
- 新文件登记 traversal census，新导出接线或明确豁免；
- 覆盖棘门不得下降；
- 真实 judge 质量与长程收益留待后续配对 A/B，不把确定性闸门宣传为 SOTA。

## 12. 发布验证快照（2026-12-07）

- TypeScript typecheck、bug-class strict lint、build：通过；构建 **449 files**，content digest `d0f105af1257`，manifest SHA-256 `5bf29e01d0e767f4ca6cf5a479a06f5ea6e5364b45fe473d88185f3dd68de754`。
- `smoke:dist`：**448 dist modules import clean（1 skipped）**，manifest SHA-256 全部一致。
- Behavior Narrative / Judge / Best-of-N / Counterfactual 聚焦：**27/27 PASS**；发布 dist 聚焦：**4/4 PASS**。
- 全量测试：**7485 tests / 7476 pass / 0 fail / 9 skipped**。首次全量跑批出现 3 个既有 `replayInputHold` 负载敏感失败；隔离复跑 **18/18 PASS** 后原命令重跑全绿，未修改该测试或降低断言。
- 完整 `npm run verify`：通过；全局行覆盖 **89.38%**（`bench 90.05% · dist 69.25% · scripts 74.29% · src 96.36%`），traversal **1353/1353**、wiring **777/777**、benchmark integrity **25/25**、mutation ratchet **100%**。
- 新源文件、纯核测试、Best-of-N 集成测试与 dist 覆盖测试均已登记 traversal；三个显式公开 API 以 `reserved-api` 登记，移除已接线的旧幽灵豁免。

## 13. 边界

本能力只证明“judge 引用与反事实响应可以通过确定性校验”。它不证明 judge 语义正确、不证明证据内容真实、不证明 OSWorld 2.0/OS-Omni 长程收益、不证明跨平台泛化，也不替代独立终局 oracle。当前没有真实 judge 配对 A/B，因此不宣称裁判质量提升或 SOTA。
