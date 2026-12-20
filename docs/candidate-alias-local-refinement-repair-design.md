# 候选别名本地精炼修复与重复 canonical 合并设计

## 证据与根因

显式候选别名共享 ROI A/B 中，别名候选层与最终层质量完全相同（`alias→final` 三臂均 `tie`），即使 VLM 已给出目标候选，本地 UIA 精确框仍未修正几何。根因是 `refineGroundedElementsWithLocal` 只对 VLM 标签调用 `resolveLabel`，本地标签索引仍使用原始 `fold(label)`；当 canonical 与 VLM/本地原始标签都不同时，两侧 key 永远不相等。

另一限制是同一 canonical key 出现多个 VLM 检测时，现有逻辑全部拒绝精炼。真实数据中 VLM 会同时输出 `REPORT NAME` 与 `Report Name Field`，它们解析到同一 canonical，导致唯一 UIA 框无法被采用。

## 修复一：本地标签参与 canonical 解析

- `localsByLabel` 的 key 必须与 VLM 一样通过 `keyOf(label)` 计算；未提供 resolver 时 `keyOf` 回退到原有 NFKC/小写/空白规范化，旧路径逐字节不变。
- resolver 异常仍返回空 key，对应本地候选被忽略，不移动几何。
- `rawElements`、`candidateElements` 与 VLM 原始 label/confidence/source 不改写；只有最终 `elements` 可采用唯一本地框几何与交互角色。
- 该修复不是新默认能力：只在已有 `candidateAliases` 生效且 `candidateScoped=true` 时改变行为；无别名路径保持不变。

## 修复二：重复 canonical 检测合并（opt-in）

新增 `LocalRefinementOptions.consolidateDuplicateCanonical`，缺省 `false`；仅在 resolver 存在且显式开启时生效。

对每个 canonical key 的重复 VLM 组：

1. 必须存在唯一结构化 UIA 候选；同 key 多 UIA、只有 OCR、本地框非法或 resolver 异常时拒绝合并。
2. 确定性选择代表检测：置信度最高者优先；并列时与唯一 UIA 框 IoU 最大者；仍并列时取原始 VLM 顺序最前者。
3. 仅保留代表检测的原始 id/label/confidence/source，采用唯一 UIA 框几何与 center，并按既有规则提升非交互角色；已交互 VLM 角色不覆盖。
4. 其他重复检测只从最终 `elements` 移除，`rawElements` 与 `candidateElements` 完整保留。
5. 最终顺序按保留检测的原始 VLM 顺序确定，不按标签或几何重排。

报告只增加秘密安全计数：`duplicateGroups`、`consolidatedGroups`、`consolidatedElements`、`ambiguousDuplicateGroups`。关闭选项时不新增这些字段，保持旧输出形状。

## Grounding Spine 与生产接线

- 新 option `candidateAliasDuplicateConsolidation`，缺省 `false`；只有别名报告 `applied=true` 时才传给精炼器。
- 新配置 `vlmCandidateAliasDuplicateConsolidation`，缺省 `false`；新内核键 `grounding.candidateAliasDuplicateConsolidation`，范围 `0..1`。
- runtime 仅在 `vlmCandidateScoped=true`、别名 JSON 解析成功且主动感知路径使用 Spine 时消费；关闭时零行为变化。
- notes 只增加 `grounding-candidate-alias-consolidate:<groups>/<elements>/<ambiguous>`；runtime 注记只增加 `vlm-candidate-alias-consolidated:<groups>/<elements>/<ambiguous>`，不含标签或载荷。

## 共享 ROI 配对 A/B

为消除跨 run 采样混淆，使用同一份已保存 raw VLM replies 做三次确定性转换：

1. **修复前**：现有 `shared-roi-planner-ab-candidate-aliases` 证据，raw replies 保持不变；
2. **本地键修复**：在新输出目录用同一 raw replies 回放，关闭重复合并；
3. **重复合并**：在同一修复后代码上开启 `--candidate-alias-duplicate-consolidation`，再用同一 raw replies 回放。

三次使用相同用例、canonical 候选、别名表、臂顺序、请求身份与本地 UIA。新目录首次回放会与旧 digest 不同，这是预期的代码演化；写入新 digest 后必须再次零网络回放并 `replayMatches=true`。

判定同时报告：

- exact→alias 候选层：别名解析是否保留目标；
- alias→修复后 final：本地键修复是否采用 UIA 几何；
- 修复后 final→合并后 final：重复合并是否减少误检/提升命中且不回退；
- 原始层、候选层与最终层误检率、IoU、中心误差、请求/token/延迟。

任何最终层相对修复后基线质量回退即 `FAIL`；至少一项质量改善且无回退才 `PASS`；否则 `INCONCLUSIVE`。生产默认始终保持关闭，直到有独立真实任务证据才讨论默认变更。

## 真实结果

- 本地键修复：**PASS**，evidence digest `3873ebfee9b4a2d3169ad4e637eb875d0d7f1c8842ffcec64234bc744b8ca4d9`；三臂最终命中由 0/24、0/24、3/24 提升到 24/24、20/24、22/24，平均 IoU 为 0.9722、0.8074、0.8916，零网络回放 `replayMatches=true`。
- 重复 canonical 合并：**FAIL**，evidence digest `404d6acb7c33034b880ad881dfc84f43e0492f2a7816d6ab55c880d8e5091219`；合并 6 个重复组后 `active` / `planned` 命中与 IoU 改善，但误检率由 0.0833 / 0.0417 升至 0.1250 / 0.0833，触发不回退门槛，零网络回放 `replayMatches=true`。
- 两次转换复用同一批真实 VLM raw replies 与请求身份，没有新增网络采样；生产默认保持关闭。

## 明确非目标

- 不做模糊匹配、embedding 或按文本相似度合并。
- 不因合并而删除 raw/candidate 证据。
- 不把本地 UIA 框当作任务成功证据。
- 不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。
