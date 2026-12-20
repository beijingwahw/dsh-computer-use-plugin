# Candidate Alias Resolver 设计

## 定位

`CandidateAliasResolver` 为 Grounding Spine 的候选约束层提供显式、可审计的标签别名解析。它只回答“这个 VLM 标签是否属于某个候选”，不执行动作、不修改 raw VLM 证据、不使用编辑距离或 embedding 模糊放行。

默认关闭；`vlmCandidateAliases` 为空时保持历史精确候选匹配。

## 输入

```ts
interface CandidateAliasGroup {
  canonical: string;
  aliases: string[];
}
```

- 最多 64 组，每组最多 16 个别名；
- canonical/alias 均须为非空字符串，最长 256 字符；
- 规范化：NFKC、小写、连续空白折叠、首尾去空白；
- 同组重复别名去重；不同组的同一规范化键冲突时整个别名表判定无效。

## 解析契约

```ts
interface CandidateAliasReport {
  groupCount: number;
  aliasCount: number;
  resolvedCandidateCount: number;
  ambiguousCandidateCount: number;
  applied: boolean;
  digest: string;
}
```

- 每个候选标签先按别名表解析；命中唯一 canonical 则用 canonical key；
- 未命中别名表时回退到规范化候选标签本身，保持旧精确匹配；
- 候选标签命中多个 canonical、别名表冲突或结构非法时，`applied=false`，候选约束整体 no-op，保留未过滤 raw 与历史路径；
- VLM 元素标签同样先解析别名；无法解析时回退到自身规范化 key；
- 报告只含计数与 canonical digest，不含标签、别名、payload 或令牌。

## Grounding Spine 接线

- 新 option `candidateAliases`；
- 新 result `candidateAlias`；
- 仅在 `candidateScoped=true` 且候选非空时构建 resolver；
- `candidateElements` 仍保留原始 VLM 标签与几何，不把别名改写为 canonical；
- `rawElements` 始终未过滤；
- notes 只增加 `grounding-candidate-alias:1` 与无标签歧义计数；
- 本地 OCR/UIA 精炼接收可选 `resolveLabel`，VLM 与本地标签都先解析为 canonical key 后再做唯一性匹配；VLM 原始 label/confidence/source 始终保留，只采用本地几何与角色提升；
- 同一 canonical key 出现重复 VLM 检测、多个本地框或解析器异常时拒绝移动几何，保持原元素；
- 本地标签索引与 VLM 一样通过 canonical resolver 计算 key；未提供 resolver 时保持旧规范化路径；
- 新增 opt-in `consolidateDuplicateCanonical`：重复 canonical 组仅在唯一结构化 UIA 框存在时确定性保留一个代表检测并采用本地几何，raw/candidate 证据不改写；详见 [候选别名本地精炼修复设计](candidate-alias-local-refinement-repair-design.md)；
- 未提供 resolver 时精确匹配路径逐字节不变；
- 别名生效时，Grounding Spine 构建仅用于规划/覆盖/充分性的 canonical shadow 视图：候选标签、本地元素与当前 VLM 元素标签在视图中解析为 canonical key，原始 raw/candidate/final 证据不改写；
- Active ROI Planner、legacy 主动计划、本地框匹配、候选覆盖与 `localRefinementSufficiency` 使用 shadow 视图，避免把别名误判为缺失或歧义；
- `unresolvedLabels` 仍返回原始候选标签；冲突/非法别名表不启用 shadow，保持旧精确路径。

## 生产配置

- 新配置 `vlmCandidateAliases: string`，缺省 `""`；
- 值为 JSON 数组，非法 JSON/结构在 runtime 感知中 fail-soft 为无别名，并只记录 `vlm-candidate-alias-invalid`；
- 只有 `vlmCandidateScoped=true` 才消费别名；
- 默认空值保持历史路径与输出形状。

## 明确非目标

- 不做模糊字符串相似度、编辑距离、embedding 或语义自动匹配；
- 不改写 VLM raw label；
- 不把别名解析当作任务成功证据；
- 不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。

## 验收

1. 纯核测试覆盖规范化、显式别名、冲突、歧义、容量、计数与 digest。
2. Grounding Spine 测试覆盖 raw 保真、候选别名过滤、无效表 no-op、默认关。
3. 生产感知测试覆盖 JSON 配置、默认空值、非法值 fail-soft 与计数注记。
4. 发布测试覆盖 dist resolver 与 Spine。
5. 共享 ROI 配对 A/B 使用静态别名表与受控 canonical 候选标签，同帧比较 exact 候选层、别名候选层与最终精炼层；别名源 digest 进入证据，ground truth 不参与别名构造。
6. 真实 A/B 已跑：84 个逻辑请求 / 46 次网络请求 / 38 次缓存命中，36/36 观测 applied；exact 层三臂均 0/24，别名候选层 `planned` 3/24，`active` / `planned` 误检率分别由 0.1667 / 0.0833 降至 0.0833 / 0.0417，alias→final 均 tie，记 **PASS（别名因子窄口径改善且无回退）**。最终命中仍低且仍有误检，不能宣传为整体质量提升。
7. 全量 typecheck/build/test/smoke/verify/遍历/接线普查通过后更新研究与路线图。
