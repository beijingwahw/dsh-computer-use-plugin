# Active ROI 与预测残差配对 A/B 证据契约

## 目的

在现有真实 Edge/Notepad 窗口裁剪基准上，把「单趟 grounding → legacy 主动感知 → Active ROI Planner → 预测残差优先观察」放在同一配对实验面中比较。该契约只证明给定截图、本地 UIA 证据与 VLM 下的相对行为，不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。

## 四臂语义

| 臂 | activePerception | activeRoiPlanner | residualTargets | 含义 |
| --- | ---: | ---: | ---: | --- |
| `single` | false | false | 无 | 历史单趟 VLM grounding + 保守本地精炼 |
| `active` | true | false | 无 | 既有 legacy 单目标主动感知，最多 2 趟 |
| `planned` | true | true | 无 | 有界信息增益/成本 Planner，可共享相邻多目标 ROI |
| `residual` | true | true | 有 | 在 Planner 上叠加一次性预测残差目标；残差来自已保存的先前 VLM raw prediction，不来自 ground truth |

`residual` 臂的残差是**历史模型输出先验**，不是当前 Planner 的真实世界模型转移，也不是元素事实。它只用于测量「错误或过时的模型先验把观察引向何处」；真实 `projectPredictiveResidual → consumePredictiveResidual → runtime.perceive` 链路由独立聚焦测试覆盖。

## 共享多目标三臂模式

`--shared-roi` 使用独立的四用例八目标实验面，比较 `single / active / planned`，不启用 residual 臂：

| 用例 | 目标 |
| --- | --- |
| Edge `edge-report-name-owner` | `REPORT NAME`、`OWNER` |
| Edge `edge-note-apply` | `NOTE`、`APPLY REPORT` |
| Notepad `notepad-file-edit` | `文件`、`编辑` |
| Notepad `notepad-new-tab-window` | `新建标签页`、`新建窗口` |

- 三臂使用同一源图、问题、候选标签、本地 UIA、注视中心、模型、温度与超时；`single` 最多 1 趟，`active` 与 `planned` 最多 3 趟，使 legacy 路径有机会顺序覆盖两个目标，而 Planner 可在一趟共享 ROI 中覆盖相邻目标。
- 每趟按两个目标的精确标签、IoU 与预测中心是否落在真值框内评分；汇总同时保留逐用例 `hitRate` 与按目标加权的 `targetHitRate`，不把两个目标折成一个布尔值。
- 判定要求至少出现一次真实 `shared-multi-target` Planner 趟次；没有共享趟次时即使质量相同也只能记 `INCONCLUSIVE`。任一精炼或原始比较出现质量回退即 `FAIL`，至少一项质量改善且无回退才记 `PASS`。
- `--shared-roi` 自动启用 Planner 与请求复用，但不能与 `--no-local-evidence` 同用；共享规划需要同帧本地结构框构造目标几何。
- 共享模式仍使用每 run 请求缓存、循环移位臂顺序、raw reply 保存与 canonical evidence digest；回放额外绑定 `sharedRoi=true` 与 `localEvidenceMode=uia`。

## 候选约束评分层

`--shared-roi --candidate-scope` 在共享三臂上启用 Grounding Spine 的 opt-in `candidateScoped` 过滤，用于检验误检抑制而非改写原始证据：

- `rawElements` / `rawScore` 始终保留未过滤的 VLM 合并结果；`candidateElements` / `candidateScore` 是本地精炼前按规范化候选标签精确过滤的子集；`elements` / `score` 是候选子集再经本地 UIA/OCR 精炼后的结果。
- `candidateFilter` 只含 `candidateLabelCount`、`inputCount`、`outputCount`、`removedCount`，不含标签、payload、typed text 或令牌。
- 候选层与精炼层分别汇总、分别比较；原始层继续报告作为诊断，但在候选模式下不把原始误检当作过滤门的失败，也不把候选过滤后的质量冒充原始 VLM 质量。
- 候选模式判定仍要求至少一次真实共享 Planner 趟次；候选层或精炼层任一质量回退即 `FAIL`，至少一项改善且无回退才记 `PASS`。
- evidence digest 绑定 `candidateScore`、`candidateFilter` 与 `candidateElements`；回放同时校验 `candidateScoped=true`，旧的无候选层共享证据保持兼容。

## 显式候选别名配对层

`--shared-roi --candidate-scope --candidate-aliases-file <path>` 在共享三臂上启用显式别名挑战，用于验证「规范化精确候选」与「VLM 原始标签」不一致时，别名层能否在不改写 raw 证据的前提下保留目标并继续本地精炼。该模式默认关闭；`--candidate-aliases-file` 必须与 `--shared-roi --candidate-scope` 同用，非法 JSON、结构或跨组冲突在发起任何网络请求前 fail-closed。

- 别名表是静态、可复跑的 `{ canonical, aliases[] }` JSON，遵循生产解析器的 64 组、16 别名/组、256 字符与 NFKC/小写/空白规范化规则；不使用编辑距离、embedding 或语义模糊匹配。
- 为形成受控挑战，共享用例可声明与 VLM 常见标签不同的 `candidateLabels`（如 `Report Name Field`、`File Menu`）。别名表只把这些任务语义 canonical/alias 与 VLM 标签显式配对，不读取 ground truth 框、评分或命中结果来构造别名。
- 每臂同时保留四层：`rawElements/rawScore`；由同一 raw 元素和 canonical `candidateLabels` 计算的 `exactCandidateElements/exactCandidateScore/exactCandidateFilter`；Grounding Spine 实际别名过滤后的 `candidateElements/candidateScore/candidateFilter`；别名候选再经本地精炼的 `elements/score`。exact 层仅用于同帧配对诊断，不冒充生产别名路径。
- `candidateAlias` 只披露组数、别名数、解析/歧义计数、`applied` 与 digest；行级证据绑定 `candidateLabels` 与别名源文件 SHA-256，报告显式 `groundTruthUsedForAliases=false`。原始 VLM label、confidence、source 与几何始终不改写。
- 别名模式的实验因子是「显式别名解析」而非 Planner，因此判定不再以 `sharedRoiPasses>=1` 为资格：别名报告未 applied、请求/计账/回放失败、别名候选层相对 exact 候选层质量回退，或最终层相对别名候选层质量回退均记 `FAIL`；别名候选层至少一项质量改善且最终层无回退记 `PASS`；其余记 `INCONCLUSIVE`。共享 Planner 趟次仍作为诊断报告。
- evidence digest 绑定 exact/alias 候选评分、候选计数、候选元素、`candidateAlias`、`candidateLabels` 与别名源 digest；零网络回放额外校验 `candidateAliases=true` 和别名源 digest。旧共享证据保持兼容。
- 真实结果必须同时报告 exact 与 alias 层，不能只展示改善臂；若 VLM 本来就输出 canonical 标签、别名层没有可测差异，则诚实记 `INCONCLUSIVE`，不把成本或 Planner 活动冒充别名收益。
- 真实结果：84 个逻辑请求 / 46 次网络请求 / 38 次缓存命中，36/36 观测 applied；exact 层三臂均 0/24，别名候选层 `planned` 3/24，`active` / `planned` 误检率分别由 0.1667 / 0.0833 降至 0.0833 / 0.0417，alias→final 均 tie，记 **PASS（别名因子窄口径改善且无回退）**。最终命中仍为 0/24、0/24、3/24 且仍有误检，不能宣传为整体质量提升。

## 本地精炼充分性早停层

`--shared-roi --local-sufficiency` 在共享三臂上启用 Grounding Spine 的 opt-in `localRefinementSufficiency`，用于量化冗余 ROI 趟次的成本：

- 每个候选标签在合并 VLM 证据中恰出现一次、且每个候选都有唯一结构化本地框时，判定后续 ROI 趟次冗余并提前停止；本地精炼继续修正几何与角色。
- `localSufficiency` 只含候选数、唯一 VLM 标签数、唯一本地标签数、充分性与跳过趟数，不含标签、payload 或令牌。
- 候选缺失、重复检测或本地框不唯一时不早停，继续原主动感知路径；`single` 本身最多一趟，因此充分性报告的跳过趟数为 0。
- 基准分别汇总充分性观测、充分性通过与跳过趟数，并将 `localSufficiency` 绑定进 canonical evidence digest；回放额外校验 `localSufficiency=true`。
- 该层只衡量成本与最终质量，不把早停后的原始命中改善冒充为新增感知收益；默认关闭，旧共享证据保持兼容。
- 真实结果：36 个逻辑请求 / 12 次网络请求 / 24 次缓存命中，三臂最终均 24/24 命中、IoU 0.9722、无误检；`active` 与 `planned` 各跳过 24 趟。因 `sharedRoiPasses=0`，当前判定为 `INCONCLUSIVE`，成本节省不能替代共享质量收益资格。

## 配对与顺序

- 固定复用 `SEMANTIC_FOVEA_CASES` 的 4 个已验收窗口用例，每个用例默认 3 轮。
- 每轮四臂使用同一源图、问题、候选标签、模型、温度与超时；默认注入同帧本地 UIA 与注视中心，`--no-local-evidence` 则不读取本地证据文件、不注入本地框，也不使用 ground-truth fovea 中心。
- 臂顺序按轮次确定性循环移位，平衡位置效应；不得按结果挑臂或挑轮。
- 同一 run 内，image、prompt、system、温度、maxTokens、jsonMode、图片数量与 MIME 完全相同的请求复用首个成功回复；跨 run 不共享缓存，保留真实方差。`requestSha256` 与 `cacheHit` 进入审计和 evidence digest。
- 回放遇到同一请求身份对应不同保存回复时 fail-closed，防止旧独立采样证据重新引入混淆。
- 候选标签存在唯一本地结构化框时，Planner 抑制预测残差目标并记录 `predictive-residual-suppressed-by-local`；无唯一本地候选框时，残差必须与当前 VLM 检测框存在至少 25% 重叠系数，且检测为低置信或歧义。无佐证与已高置信覆盖分别记录 `predictive-residual-uncorroborated` / `predictive-residual-already-confident`。该门只改变 opt-in Planner 的观察优先级，不改变默认路径。
- `--no-local-evidence` 必须与 `--roi-planner` 同用，使用独立输出目录；候选标签仍来自任务语义，但不提供任何目标几何或本地结构证据。
- 旧 `single/active` 两臂模式保持默认不变；新增 `--roi-planner` 才启用四臂模式，旧证据与旧回放键保持兼容。

## 指标

每臂同时报告原始 VLM 与本地精炼后结果：

- 质量：命中数/命中率、平均目标 IoU、平均标签匹配率、平均中心误差、请求失败数。
- 成本：总/平均逻辑请求数、总/平均未缓存请求数、缓存命中数、总/平均趟数、总/平均逻辑与未缓存估算 token、平均延迟。
- Planner：有计划趟数、共享 ROI 趟数、残差趟数、计划原因计数、未解析标签观测数。
- 失败：封闭失败码与计数；不得把失败观测静默从分母删除。

比较输出同时包含质量差、成本差与三态结论。质量提升但成本上升必须同表展示，不能自动改写生产默认。

## 回放与完整性

- 每个 `case:run:arm` 保存独立 raw reply 序列；重复键、缺臂、轮次跳号、请求序列耗尽均 fail-closed。
- `--replay-only` 零网络，重新计算 evidence digest；与原 `runs.json` 不一致即失败。
- digest 覆盖用例/轮次/臂、请求身份与缓存命中、请求尺寸与 token 代理、原始/精炼评分、元素、趟次与秘密安全计划摘要。
- 报告保留 `realScreen`、`desktopHostModelE2E=false`、`crossPlatform=false`、`comparativeBestInWorldEvidence=false`、`topLevelGoalComplete=false` 边界。

## 安全与秘密边界

- Planner 摘要只含 reason、ROI 几何、目标数量、信号、score、informationGain、cost 与 notes；不含 typed text、payload、审批令牌或原始动作签名。
- 预测残差永不成为元素事实、动作回执、判据证明或完成证据。
- 四臂均不绕过宪法、审批、新鲜度、surface、lifecycle、verifier 或终局 oracle。
- 基准失败只影响实验结论，不改变自主环默认行为。

## 验收

1. 纯核测试覆盖四臂汇总、配对校验、质量/成本比较、失败码与空输入。
2. 发布测试覆盖 Planner 共享 ROI、残差一次性、嵌套坐标与失败软化。
3. 离线探针验证 4 个真实夹具与零 VLM 请求；真实探针在有保存连接时运行，无连接时诚实 `SKIP_NO_CREDENTIAL`。
4. 全量 typecheck/build/test/smoke/verify/遍历/接线普查通过后，才把结果写入研究与路线图。
