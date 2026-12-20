# FoveaFocus Grounding 升级设计

## 研究来源

FoveaFocus（[arXiv:2612.05094](https://arxiv.org/abs/2612.05094)）指出，高分辨率专业界面中的单趟 grounding 同时存在区域级歧义与细粒度坐标误差；简单 crop-and-zoom 又会切掉用于消歧的远处标签或表头。论文以冻结模型的预测坐标为唯一驱动，先做宽度搜索，再做一致性门控的深度精炼。

本项目不复制论文的模型采样与训练管线，而是把其中可确定性验证的部分接入现有 Grounding Spine：**坐标簇宽度搜索 + 密度 warp ROI + 一致性门控深度精炼**。

## 缺口

现有 Active ROI Planner 已能消费候选缺失、歧义、低置信、本地专家冲突、历史覆盖与预测残差，但它不知道：

- 多个预测坐标是否聚集为同一候选区域；
- 密集坐标簇是否应获得更大的上下文余量；
- 新一轮预测是否只是重复同一区域，还是正在收敛；
- 何时应停止继续 crop，避免把预算耗在已一致的结果上。

## 机制

`planFoveaFocus` 是纯函数，不调用模型、不执行动作：

1. 读取当前 grounding 元素的有效 bbox/center/confidence，最多使用 64 个样本；截断数量显式披露；
2. 以短边 5.5%（夹取下限 4px）为半径，用确定性并查集聚类相邻坐标；
3. 每个簇计算密度 warp `min(1.8, 1 + log2(n+1) × 0.18)`，生成保留上下文的 ROI；
4. 候选标签只影响簇排序，不创建坐标、不过滤 raw VLM 证据；
5. 唯一本地 UIA/OCR 结构化框与坐标簇冲突时，以本地框为验证中心；先尝试 Active Planner 的整数框扩展与硬界，越界时回退 legacy 浮点扩展；
6. 历史 ROI 覆盖降低新颖性；重复区域不会无限扩张；
7. 上一轮同簇且中心一致性低于 0.92 时进入深度精炼，输出 `fovea-depth` 或 `fovea-consistency`；
8. 同簇高一致性或超过深度上限时停止；宽度候选、深度、面积比、省略计数均受硬上限约束。

## 生产接线

- 配置：`vlmFoveaFocus`，缺省 `false`；
- 内核键：`grounding.foveaFocus`，由配置铸造；
- 仅在 `vlmActivePerception=true` 且已有主动感知信号时消费；
- 无有效坐标时回退既有 Active ROI Planner / legacy active plan；
- 仍受 `vlmActiveMaxPasses`、既有 fresh perception、候选约束、本地精炼与安全门约束；
- `GroundingSpinePass.fovea` 与 `GroundingSpineResult.foveaFocus` 只暴露计数、封闭 reason、几何审计与一致性，不包含标签、文本、载荷或令牌；
- 配置：`vlmConservativeActiveMerge`，缺省 `false`；内核键：`grounding.conservativeActiveMerge`，仅在主动感知开启时消费；
- 同标签 secondary 仅在置信度至少提高 0.15，或唯一本地框以 IoU ≥ 0.5 验证时替换 primary；否则保留 primary，新标签仍可加入；
- `GroundingSpineResult.activeMerge` 只暴露 `comparisons/primaryRetained/secondaryAdopted/secondaryAdded/confidenceImproved/locallyVerified` 六项计数，审计注记不含标签、坐标、文本或令牌；
- 配置：`vlmFoveaFocusCrossFrame`，缺省 `false`；内核键：`grounding.foveaFocusCrossFrame`，仅在主动感知与 FoveaFocus 均开启时消费；
- `createPerceive` 在每个感知流闭包内维护 prior state，并绑定候选标签、VLM 图像尺寸、窗口 crop 偏移与窗口身份；候选、尺寸、窗口变化或接地失败即使 prior 失效；
- `GroundingSpineResult.foveaState` 只包含秘密安全 plan/ROI/中心/深度/一致性/计数注记，不含标签、文本、载荷或令牌；prior 永远不是元素事实。
- 配置：`vlmOcrAnchorRefinement`，缺省 `false`；内核键：`grounding.ocrAnchorRefinement`。开启后，OCR 来源的本地词框可参与“唯一精确标签”本地精炼；关闭时仍只允许带结构化角色提示的 OCR/UIA 框精炼。歧义或重复标签不移动几何，raw VLM 标签/置信/来源保持保真。

## 执法

- `test/foveaFocus.test.ts`：聚类、候选引导、宽度/深度/面积上限、一致性停止、历史降权、样本截断、秘密安全与畸形输入；
- `test/vlm.foveaFocus.test.ts`：默认关零变化、crop 坐标回注、无坐标回退、无信号不增趟；
- `test/autonomy.foveaFocusPerception.test.ts`：生产 `createPerceive` 的内核键接线、关闭语义、保守合并，以及跨帧 prior 的候选/窗口坐标域失效；
- `test/foveaProductionCrossFrameBenchmarkCore.test.ts`：生产跨帧基准纯核、脚本化 `createPerceive` 深度触发、OCR 模式、可见墨迹评分与离线 CLI；
- `test/vlm.groundingSpine.test.ts`：OCR 精确标签锚点默认关闭、opt-in 生效与歧义标签拒绝；
- `test/foveaRealScreenCrossFrameProbe.test.ts`：可见墨迹真值、`--ocr-anchors`、`--replay-from`、fixture 复制/哈希校验与零网络同回复跨模式回放；
- `test/distFoveaFocusCoverage.test.ts`：发布 `dist` 模块、完整 Grounding Spine 路径、OCR 锚点与跨帧 state 输出/消费。

## 真实 VLM 配对 A/B

`bench/probe-grounding-spine-active-ab.mjs --fovea-focus --runs 3` 在 4 个已验收 Edge/Notepad 窗口裁剪上比较 `single / active / planned / fovea`：

- 84 个逻辑请求、27 次 canonical 网络请求、57 次缓存命中；
- 原始命中 `0/12、4/12、4/12、4/12`；`fovea` 与 `planned` 的平均 IoU/中心误差完全一致；
- 最终四臂均 `12/12` 命中、平均 IoU `0.970328`；
- `fovea` 产生 12 次 `fovea-width` 趟次，最大深度 1；
- 零网络回放 `replayMatches=true`，digest `15493aea4db3dac9e5fee2bcfbb04e1f7609a551a7dc5d1b0bf587519a13b145`。

状态为 **INCONCLUSIVE**：没有证明准确率、token、延迟或长程净收益。`fovea` 的低观测延迟来自与 `planned` 同请求后的缓存复用，不是单臂固有成本。详细证据见 [FoveaFocus 四臂真实 VLM A/B](../bench/evidence/fovea-focus-grounding-ab/README.md)。

## 三趟真实 VLM 深度 A/B

`bench/probe-grounding-spine-active-ab.mjs --fovea-depth --runs 3` 在同一批 4 个 Edge/Notepad 窗口裁剪上把非单趟臂上限提高到 3：

- 108 个逻辑请求、27 次 canonical 网络请求、81 次缓存命中；
- 最终四臂均 `12/12` 命中、平均 IoU `0.970328`；
- `fovea` 仍只产生 12 次 `fovea-width`，最大深度 1；
- 零网络回放 `replayMatches=true`，digest `e56b3c5739debd8962c183ec08c0296914c4154119d16c4a98cd5f8915f9c18a`；
- 状态 **INCONCLUSIVE**，未证明真实深度精炼收益。

原因已定位：四个用例第二趟都由唯一本地 UIA 框执行 `local-disagreement-verified`，第三上一轮相对中心与当前本地验证中心距离均为 0、一致性均为 1.0，`planFoveaFocus` 按 `0.92` 停止阈值正确返回 `null`，随后回退 legacy `local-disagreement`。这验证了高一致性停止行为，但不是真实深度精炼证据。详细证据见 [FoveaFocus 三趟真实 VLM 深度 A/B](../bench/evidence/fovea-focus-depth-real-ab/README.md)。

## 无静态本地锚三趟真实 VLM A/B

`bench/probe-grounding-spine-active-ab.mjs --fovea-depth-unanchored --runs 3` 进一步关闭本地证据注入与 ground-truth fovea 中心，检验没有静态 UIA 锚时是否触发深度。结果为 **INCONCLUSIVE**：48 个逻辑请求、12 次 canonical 网络请求、36 次缓存命中；四臂均只执行 1 趟，`foveaFocusPasses=0`、最大深度 0，原始与最终命中均 0/12，平均 IoU 0.085192、中心误差 82.31px，平均逻辑请求/token 均为 1/310。零网络回放 `replayMatches=true`，digest `ff818c24cc670765896fda56b555d8837595a86fdcf711c01b9a53b4c13e9704`。

无本地证据时，四个目标首趟均被真实 VLM 判为存在且高置信，没有 missing-label、歧义、低置信或 local-disagreement 信号，因此 `activePassPlan` 返回 `null`，FoveaFocus 按设计不凭空增加 ROI。静态无锚夹具无法提供深度精炼所需的主动感知信号；后续应使用目标移动、遮挡、低置信歧义或跨帧变化的动态夹具。详细证据见 [FoveaFocus 无静态本地锚三趟真实 VLM A/B](../bench/evidence/fovea-focus-depth-unanchored-real-ab/README.md)。

## 跨帧动态真实 VLM 深度 A/B

`runGroundingSpine` 新增可选 `foveaState`，允许宿主把上一帧真实 VLM 产生的 FoveaFocus plan 作为 prior 传入下一帧；状态经过形状校验，非法状态 fail-soft，默认不开启且不把 prior 当事实。`bench/probe-fovea-focus-dynamic-depth.mjs --runs 3` 用两帧 1000×700 合成动态夹具验证：第一帧同时可见 `TARGET` 与 `OCCLUDED`，第二帧移除 `OCCLUDED` 并移动 `TARGET` 0/10/20px；prior 只来自第一帧 VLM 预测，ground truth 不参与构造。

正式结果为 **FAIL（真实深度机制已触发，但质量回退）**：72 个逻辑请求、37 次 canonical 网络请求、35 次缓存命中；`fovea` 最大深度 **2**，产生 5 次 `fovea-consistency` 与 2 次 `fovea-width`。`single / active / planned / fovea` 命中均 **4/9、0/9、0/9、0/9**，平均 IoU **0.3720、0、0、0.2197**；`fovea` 相对 `single` 下降 44.44pp。2 个观测因高一致性正确停止并回退 legacy `missing-label`。零网络回放 `replayMatches=true`，digest `a49bcef444a3def9b8f05a4c4a50c4fbfba1b2626bc9b0ae05d4f3e742f59c9b`。

本轮首次证明真实 VLM 在无静态本地锚条件下可进入深度 2，但也暴露当前“追加 ROI 后同标签 secondary 覆盖 primary”的合并策略在该动态夹具上替换掉更好的首帧预测。默认继续保持关闭；下一步应研究保守合并/保留 primary 证据的裁决，而不是把深度触发当作质量收益。详细证据见 [FoveaFocus 跨帧动态真实 VLM 深度 A/B](../bench/evidence/fovea-focus-dynamic-depth-real-ab/README.md)。

## 保守主动感知合并与同回复对照

针对上述回归，Grounding Spine 新增默认关闭的 `conservativeActiveMerge`。合并器仍按规范化标签匹配：secondary 只有满足“置信度 ≥ primary 最佳置信度 + 0.15”或“唯一本地结构化框与 secondary 的 IoU ≥ 0.5”之一才替换同标签 primary；否则保留 primary。新标签继续加入，关闭时完整保留 legacy replacement。报告只含六项计数，并绑定进 A/B evidence digest。

独立真实运行 `node bench/probe-fovea-focus-dynamic-depth.mjs --conservative-active-merge --runs 3` 为 **PASS（mechanism-only）**：72 个逻辑请求、36 次 canonical 网络请求、36 次缓存命中；`fovea` 最大深度 2、6 次 `fovea-consistency`；四臂命中均 5/9，平均 IoU 均 0.391250，平均中心误差均 23.0717px。三个非单趟臂的 9 次同标签比较全部保留 primary。零网络精确回放 `requestCount=0`、`replayMatches=true`，digest `0f27247eef06d3ef2724ff2727245b615eb7723ac8f05c75b23dfffee88f14b5`。

独立采样不能直接归因于合并规则，因此又用 `--replay-from` 复用 replace-mode 基线的同一批真实 VLM 回复，只切换保守合并：零网络回放为 **PASS**，`fovea` 命中由 0/9 升至 4/9，平均 IoU 由 0.219702 升至 0.372021，中心误差由 28.9808 降至 23.7704px，与 `single` 完全一致；深度、请求与 token 计数不变。该对照证明这批回复上的 secondary 覆盖回归被消除，但不证明主动感知相对单趟有净收益。证据见 [保守合并真实 VLM A/B](../bench/evidence/fovea-focus-dynamic-depth-conservative-real-ab/README.md) 与 [同回复保守合并对照](../bench/evidence/fovea-focus-dynamic-depth-conservative-same-reply-ab/README.md)。

## 生产感知跨帧真实 VLM A/B

此前动态基准直接调用 `runGroundingSpine`，prior 由探针手工从第一帧预测构造。为验证生产链路，Grounding Spine 新增 opt-in `foveaCrossFrame` 输出，`createPerceive` 新增默认关闭的 `vlmFoveaFocusCrossFrame` / `grounding.foveaFocusCrossFrame`：每个感知流闭包保存上一帧秘密安全 state，并绑定候选标签、VLM 图像尺寸、窗口 crop 偏移与窗口身份；候选、尺寸、窗口变化或接地失败时失效，关闭时保持原路径。

`bench/probe-fovea-focus-production-cross-frame.mjs --runs 3` 在生产 `createPerceive` 上比较 `single / active / fovea / fovea-cross-frame`。两帧 1000×700 合成动态夹具第一帧同时可见 `TARGET` 与 `OCCLUDED`，第二帧移除 `OCCLUDED` 并移动 `TARGET` 0/10/20px。探针现在显式区分 `localEvidenceMode=none|uia`：默认 `none` 只注入 `0,0,1,1` 候选占位框，`--local-evidence` 才注入结构化本地框；模式进入逐臂记录、摘要、manifest、边界报告与 canonical digest。ground truth 不参与 prior，场景语义 `chat` 为确定性脚本，接地 `chatJson` 使用真实 GLM VLM。

审计发现此前默认 `runProductionArm` 实际注入了结构化 UIA 框，却误报 `localEvidenceInjected=false`；旧 `fovea-focus-production-cross-frame-real-ab` 的 9/9 结果因此失效，不再作为无本地证据或 VLM-only 证据。修复后的默认无本地证据真实运行与零网络精确回放均为 **PASS（mechanism-only）**：81 个逻辑请求、21 次 canonical 网络请求、60 次缓存命中；`fovea-cross-frame` 的 9/9 观测均输出 state、消费 prior 并触发深度 2；四臂命中均 **4/9**、平均 IoU 均 **0.357501**、平均中心误差均 **17.7159px**。跨帧臂平均请求/观测为 3，基线臂为 2；第二帧平均请求为 2 vs 1，平均逻辑 token 为 1880.22 vs 1868。零网络回放 `requestCount=0`、`replayMatches=true`，digest `ef97bda27b5000f50550c10182e67ae17bf4e8904bfb40760ed554e8848d3510`。

显式 `--local-evidence` 轮为 **PASS（mechanism-only）**：四臂均 8/9、平均 IoU 0.723390、平均中心误差 10.0525px，digest `06714c8e6d9a43584ce7c1e092123af5fcca5c870c5d459819d6d09662946aa5`。该轮用于复现旧证据所处条件；两轮是独立真实采样，不把差值直接解释为严格同回复因果效应。跨帧深度均没有证明质量净收益，且增加一次请求。

这证明生产感知跨帧接线、prior 消费、深度可达与预算约束；但不证明深度精炼相对单趟有质量净收益。证据见 [无本地证据轮](../bench/evidence/fovea-focus-production-cross-frame-no-local-real-ab/README.md) 与 [显式本地证据轮](../bench/evidence/fovea-focus-production-cross-frame-local-evidence-real-ab/README.md)。

## 真实屏幕跨帧动态 VLM A/B

为排除“合成帧才可触发”的可能，新增 `bench/native-fovea-dynamic-fixture.py` 与 `bench/probe-fovea-focus-real-screen-cross-frame.mjs`。原生 Win32 夹具在第一帧显示 `TARGET` 与 `OCCLUDED`，第二帧把 `TARGET` 移动 0/10/20px 并隐藏 `OCCLUDED`；`GetWindowRect` 独立提供评分真值，候选标签只含空角色占位框，不注入结构化本地证据，ground truth 不参与 prior。探针真实捕获 Windows 屏幕、按窗口矩形裁剪，并继续使用生产 `createPerceive` 与真实 GLM 接地 VLM；场景语义 `chat` 为确定性脚本。

修复 schema 后的真实屏幕无本地证据重跑与零网络精确回放均为 **FAIL（真实深度机制已触发，但质量回退）**：81 个逻辑请求、30 次 canonical 网络请求、51 次缓存命中；`fovea-cross-frame` 的 9/9 观测均输出 state、消费 prior，其中 1/9 触发深度 2。四臂命中均 0/9；跨帧臂平均 IoU 0.042258、中心误差 40.6452px，基线臂分别为 0.046932、40.7852px。跨帧臂平均请求/观测为 3，基线臂为 2；第二帧平均请求为 2 vs 1，平均逻辑 token 为 790.33 vs 732。零网络回放 `requestCount=0`、`replayMatches=true`，digest `7a09824cd5ca03bc449d3ce778c2cfd125afa3c9526e56a450c161f2ee830ae8`；夹具退出、残留窗口、backend、fetch 与临时目录清理全部通过。

这证明真实屏幕跨帧接线、prior 消费、深度可达与预算约束；但跨帧臂平均 IoU 回退且四臂均 0/9，按既有质量门记 FAIL，不能把深度触发宣传为准确率或成本净收益。旧目录同样是 `localEvidenceMode=none`，但缺少显式模式/digest 绑定且采样结果不同；不把两轮差异解释为机制因果效应。证据见 [无本地证据重跑](../bench/evidence/fovea-focus-real-screen-cross-frame-no-local-real-ab/README.md)。

## 真实屏幕无本地证据根因与 OCR 锚点

真实屏幕无本地证据轮四臂均 0/9。根因审计排除捕获/编码几何错误与固定坐标偏移：可见 `TARGET` 墨迹在编码后仍位于源像素 `x=301..365, y=254..267`，但真实 VLM 在受控位置扫描中常返回稳定的语义/布局先验而非跟随文字像素。legacy Tesseract 能以置信度 96 读出 `TARGET`，其词框中心均落在原生控制框内，因此新增默认关闭的 OCR 精确标签锚点，而不是用 constant translation 或 ground truth 修补坐标。

`bench/probe-fovea-focus-real-screen-cross-frame.mjs --runs 3 --ocr-anchors` 的独立真实 Windows/GLM/OCR 运行为 **PASS（mechanism-only）**：108 个逻辑请求、30 次 canonical 网络请求、78 次缓存命中，prompt/completion tokens 17,259/1,895；四臂原生命中均 3/9、平均 IoU 0.516367、中心误差 5.2737px，可见墨迹命中均 6/9、平均 IoU 0.785068、中心误差 0.3333px。`fovea-cross-frame` 9/9 输出 state、消费 prior，3/9 触发深度 2；`single/active` 平均请求 2，`fovea/fovea-cross-frame` 为 4，跨帧深度没有质量净收益。零网络精确回放 `requestCount=0`、`replayMatches=true`，digest `e89682dcb98f6293c93efa75ca42ed68d29d2a6902bfd90bb49939bc8b89430b`。

再用 `--replay-from` 复用无本地证据基线的同一批真实 VLM 回复，只切换 OCR 锚点：零网络同回复对照为 **PASS**，原生命中由 0/9 升至 3/9、平均 IoU 由 0.046932 升至 0.516367、中心误差由 40.7852px 降至 5.2737px，digest `4748f225629a91e39bbbe1b13fa17100bac5c5abbd3aff165ee69bd5967d3708`。OCR 精炼减少了部分主动趟次，逻辑请求由 81 降至 72，因此不是完全相同请求序列的逐字回放。该结果证明这一稀疏夹具上的 OCR 锚点机制，不证明任意桌面任务收益、FoveaFocus 深度净收益、跨平台或 SOTA。证据见 [OCR 真实 A/B](../bench/evidence/fovea-focus-real-screen-cross-frame-ocr-real-ab/README.md) 与 [OCR 同回复对照](../bench/evidence/fovea-focus-real-screen-cross-frame-ocr-same-reply-ab/README.md)。

## 深度精炼确定性 A/B

`bench/probe-fovea-focus-depth.mjs --runs 3` 在 800×600 合成夹具上使用三回脚本化 VLM 策略，实际触发 `fovea-width` 与 `fovea-consistency` 深度路径：

- `fovea` 产生 3 次 `fovea-width`、3 次 `fovea-consistency`，最大深度 2；
- 每臂最多 3 趟/3 个逻辑请求，第三回坐标按绝对 crop 原点正确回注；
- 脚本夹具内 `fovea` 最终 3/3 命中、平均 IoU 1.0，`single / active / planned` 均 0/3；
- 零网络回放 `replayMatches=true`，digest `6ffee6f866ab5baaca703fef49f306cf16b3ff6791b2d6347abef4da3c64f439`；
- 状态 **PASS（mechanism-only）**，只证明深度机制、预算与回放正确，不证明真实模型质量或净收益。

脚本模型最后一回使用 ground truth 构造，因此该 3/3 不能外推为 FoveaFocus 的真实模型增益。详细证据见 [FoveaFocus 深度精炼确定性 A/B](../bench/evidence/fovea-focus-depth-ab/README.md)。

## 诚实边界

本版证明确定性规划、本地验证锚点、生产接线、发布面、真实窗口 VLM 配对回放、脚本夹具深度机制、跨帧动态真实 VLM 深度 2、生产 `createPerceive` 跨帧 prior 消费，以及真实 Windows 屏幕跨帧机制可达；动态真实 A/B 曾暴露 legacy secondary 覆盖 primary 的质量回退，保守合并已在同一批真实回复上消除该回退。生产跨帧基准现已显式区分 `localEvidenceMode=none|uia|ocr` 并绑定 digest；旧默认轮误报无本地证据，旧 9/9 结果失效。修复后的无本地证据轮四臂均 4/9，显式本地证据轮四臂均 8/9；真实屏幕无本地证据重跑四臂均 0/9 且跨帧臂 IoU 回退，按质量门记 FAIL。新增默认关闭的 OCR 精确标签锚点后，真实屏幕 OCR 轮四臂均 3/9、可见墨迹 6/9，同回复对照把原生命中从 0/9 提升到 3/9，但跨帧深度仍无质量净收益且成本更高。尚未证明深度精炼相对单趟有命中或成本净收益，也未证明 Desktop Host 模型 E2E、跨平台或长程任务收益。FoveaFocus 论文的模型采样宽度搜索与本仓的“单帧坐标簇宽度排序”不是同一实现，不能把论文分数外推为本仓成绩。`vlmOcrAnchorRefinement`、`vlmFoveaFocus`、`vlmConservativeActiveMerge` 与 `vlmFoveaFocusCrossFrame` 默认保持关闭，真实长程 A/B 通过前不翻转生产默认。
