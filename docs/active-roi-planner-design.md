# Active ROI Planner 设计

## 定位

Active ROI Planner 是 Grounding Spine 的 **opt-in 纯规划层**：在已有 VLM、OCR/UIA、fovea 与历史 ROI 证据上，选择下一次主动观察最有信息增益的裁剪区域。它不调用模型、不执行动作、不改变默认单趟路径，也不把预测当作事实。

研究依据：

- LASER 表明先预测 focus region、再裁剪定位能显著改善高分辨率 GUI grounding；
- RegionFocus 强调区域选择与图像分辨率预算本身是主动感知决策；
- 本仓现有主动感知只按“缺失 → 歧义 → 本地冲突 → 低置信”选择单个目标，无法让相邻多目标共享一次裁剪，也没有显式信息增益/成本审计。

## 输入与信号

规划器消费：

- `candidateLabels`：需要定位的标签；
- `elements`：当前 VLM 定位结果；
- `localElements`：OCR/UIA 结构专家框；
- `foveaCenter`：可选的归一化注视先验；
- `history`：已执行的 ROI 计划，用于重复区域扩张/降权；
- `residualTargets`：可选的预测残差目标，只提升观察优先级，永远不直接成为元素事实；当候选标签已有唯一本地结构化框时，残差目标被抑制并在计划 notes 记录 `predictive-residual-suppressed-by-local`。无唯一本地候选框时，残差还必须与当前 VLM 检测框有至少 25% 的重叠系数，且该检测为低置信或歧义；无佐证记录 `predictive-residual-uncorroborated`，已高置信覆盖记录 `predictive-residual-already-confident`。

目标信号：

1. `missing-label`：候选标签未出现；
2. `ambiguous`：同标签多个 VLM 框；
3. `low-confidence`：VLM 置信不足；
4. `local-disagreement`：VLM 与唯一本地专家框 IoU 过低；
5. `predictive-residual`：预测认为仍需观察的区域；
6. `fovea-prior`：无精确框时使用归一化注视中心。

每个信号转为有界目标框与权重；小目标、低置信、歧义、专家冲突和未覆盖残差获得更高权重。

## 共享多目标 ROI

规划器为每个目标生成外扩框，并构建两类候选：

- 单目标 ROI；
- 相邻目标 union ROI，仅在 union 面积不超过画布 `maxRoiAreaRatio` 且跨度不超过 `maxRoiSpanRatio` 时允许。

候选评分：

`score = informationGain / cost`

其中：

- `informationGain = Σ(weight × uncertainty × novelty)`；
- `novelty` 对历史已覆盖区域降权，重复目标在硬上限内扩张；
- `cost = roiAreaRatio + requestCost`；
- 同分时按 ROI 面积升序、目标标签 code-point 升序决胜，保证跨 host locale 确定。

最终只返回一个计划；下一次 pass 可根据新结果重新规划，从而在 `maxPasses` 内覆盖不同区域。

## 硬边界

- 最多 8 个目标、64 个候选；
- ROI 面积默认不超过画布 25%；
- 最小边至少 32 像素；
- 外扩默认 50%；
- 所有坐标有限、正面积并 clamp 到画布；
- 标签最长 128 字符，理由/note 有界；
- 无有效目标、无 fovea、无残差时返回 `null`；
- 任何畸形输入 fail-soft，不抛异常。

## Grounding Spine 接线

- 新选项 `activeRoiPlanner?: boolean`，缺省 `false`；
- 关闭时保留既有 `activePassPlan` 逐字节行为；
- 开启且 `activePerception=true`、`maxPasses>1` 时使用 `planActiveRoi`；
- `GroundingSpinePass.plan` 保存秘密安全计划摘要：ROI、目标标签/框/权重/信号、信息增益、成本与分数；
- planner 异常返回 `null`，回退原主动感知计划；
- 新配置 `vlmActiveRoiPlanner` 缺省 `false`，经 `grounding.activeRoiPlanner` 内核键进入生产感知；
- 新配置 `autonomyPredictiveResidualRoi` 缺省 `false`，仅在 `autonomyPredictivePlanner`、`vlmActivePerception` 与 `vlmActiveRoiPlanner` 同时开启时生效；
- Predictive Planner 只把模型支持的首步转移投影为一次性、秘密安全的 `predictive-residual` 记录；下一帧按量化屏型对账，高置信匹配不追加 ROI，错配/低置信/冲突才提升观察优先级；
- 窗口裁剪场景先把全帧残差框平移到 VLM 窗口坐标，run 开始/结束清槽，防止跨任务残留；
- 默认单趟与既有 active perception 路径不变。

## 安全与证据边界

- 规划器只读几何与标签，不读取 typed text、审批令牌或原始秘密；
- 预测残差只影响观察顺序，不进入 `rawElements` 或成功判定；
- 预测残差桥接不保存动作标签、payload、typed text、路径或令牌，只保留量化屏型、概率/证据/冲突与有界几何；
- 最终元素仍由 VLM 回执与本地精炼产生，runtime 独立回执仍是动作成功 oracle；
- 第一版只证明确定性脚本下“多目标可共享一次裁剪”，不宣称真实 VLM 命中率或 SOTA；
- 保持 opt-in，真实 Edge/Notepad/OSWorld 配对 A/B 前不默认开启。

2026-12-05 验证快照：`typecheck` 通过；`build` 生成 427 文件 manifest；全量 **7135 tests / 7126 pass / 0 fail / 9 skipped**；`smoke:dist` **426 模块 import 干净**；`verify` 通过，coverage gate **89.56% 全局行覆盖**（`bench 89.30%`、`dist 67.22%`、`scripts 74.29%`、`src 96.32%`），跳过身份 9/9 在册；遍历注册表 1272/1272。唯一本地候选框优先级门后的四臂真实 A/B 为 84 逻辑请求 / 27 网络请求 / 57 缓存命中，原始命中 `0/12、4/12、4/12、4/12`，残差趟次 12→0，实验 PASS（不退化）；未证明无本地证据场景的残差收益。
