# 整屏定位复核与局部放大

2026-12-14 · 构建 `e40110204d88` · [交互演示](focus-grounding-demo.html) · [全量评分](../bench/evidence/focus-grounding-2026-12-14/osworld-g.json) · [核验记录](../bench/evidence/focus-grounding-2026-12-14/validation.json)

**默认仍使用严格双视图。** 本次增加一个可选的几何检查。首次全图定位与局部裁图定位分歧时，可以在新的整屏图中放大候选附近的行列，再让本机模型独立给出坐标。新检查能找回一些正确落点，也会放行一部分错误候选。它不能证明目标存在，不能独立授权鼠标操作。

## 何时使用

假设要找一行末尾的开关。直接裁图可能让左侧的行名消失，模型就难以在一列外观相同的开关中选对位置。放大视图会保留左侧行名和其他行的相对顺序。代价是外围区域会被压缩，过小的文字可能更难读。

打开[本地演示](focus-grounding-demo.html)，选择“行末开关”，把偏移调到 +12 像素。原图中的误差约为 5.40 像素，放大图中的误差约为 12.16 像素。两者上限均为 8.10 像素，因此该点被拒绝。演示完全离线，展示的是几何判断，画面中的蓝圈和橙圈不会出现在模型的定位请求中。

接入[本地 UI-Venus 服务](local-vision-2026-12-13.md)后，向只读工具 `extract_ui_vision` 传入参数。

```json
{
  "target": "项目更新这一行右侧的开关",
  "focusCheck": true
}
```

工具在两次定位相符时立即采用双视图结果，只有空间分歧才触发以下策略。模型明确拒答、响应损坏、超时和图像无效都会终止当前查找。额外视图没有重新选点的权限。返回前仍复拍屏幕，检查落点附近是否变化。

| 工具选项 | 发生分歧时的做法 | 最多定位次数 | 追加复核通过时的证据 |
| --- | --- | ---: | --- |
| 两项都关闭 | 停止 | 2 | 无 |
| `contextCheck` | 偏移整屏图再次定位 | 3 | `context-agreement` |
| `focusCheck` | 局部放大后的整屏图再次定位 | 3 | `focus-agreement` |
| 两项均为真 | 先偏移整屏，再局部放大。两项均须通过 | 4 | `consensus-agreement` |

`pixelCheck` 和 `actionabilityCheck` 仍可以否决候选。后者最多另加一次带标记的可用性检查，所有请求共用时间预算。工具返回的是原图坐标，附带原图尺寸、帧摘要和证据类型。

**原生操作有更严格的条件。** 自主环仅在宿主设置 `autonomyIconFocusCheck: true` 后才会使用放大复核。它仅适用于 `CLICK ICON` 路径中明确加引号、名称精确且在 UIA 中唯一的按钮或标签页。还需设置本机视觉端点、启用 `autonomyUiaPerception` 并绑定前台窗口。与 `autonomyIconContextCheck` 同开时按上表最后一行执行。任务参数无法增加这些权限。未给名称或只有大小写近似匹配时，分歧不能触发额外复核。

窗口、控件和禁用遮挡检查仍由[图标策略](../src/autonomy/iconPolicy.ts)执行。原始落点及控件中心都要命中同一个原生控件，再刷新控件树和截图。实际执行目标为复查过的控件中心。授权、队列检查、实时命中和执行后的结果核对继续生效。

## 研究与实现

- [FoveaFocus，2026 年 12 月预印本](https://arxiv.org/abs/2612.05094) 使用多次采样和区域聚类，结合整屏非均匀缩放与局部核验。这里采用[文中逐轴密度映射的思路](https://arxiv.org/html/2612.05094v1)，只检查第一个候选。未使用多候选聚类、训练或替换模型。
- [InnerZoom，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.843/) 研究如何把模型内部的区域信息带入坐标预测。本机推理接口不提供其所需的中间层信号，本次只依赖截图和模型输出的坐标。
- [Argus，NeurIPS 2026](https://arxiv.org/abs/2606.25760) 研究定位不确定性指标在不同模型和数据集间的迁移。这里保留每种策略的命中、误点、未给点和推理成本，不把多个相关视图的同意次数解释为成功概率。

[坐标映射](../src/vlm/focusAxis.ts)在两个轴上分别累加正密度。离焦点越近，密度越高。距离按该轴长度归一化，使用 `1 + 2.5 × exp(−0.5 × (距离 / 0.105)²)`。累加结果归一到原轴长度，两端固定，序关系不变。通过二分查找反解每个输出像素中心对应的原图位置，再进行双线性插值。

[渲染器](../src/vlm/focusView.ts)将工作图限制到 4,194,304 像素以内。更大的图片先等比例缩小，最终误差折算到原始分辨率。短边小于 40 像素、长宽比超过 8、工作图包含不透明度小于 255 的像素或变换前后像素完全相同，均不能作为新证据。渲染按行让出事件循环，可在追加推理前中止。

[定位客户端](../src/vlm/pointGrounding.ts)保留原始候选，分别计算原图中的反投影距离和放大图中的重投影距离。两者都要小于等于短边的 1.5%，下限为 4 像素，上限为 24 像素。原始像素、最终复拍和带标记的可用性检查都不使用放大图。使用首个候选决定放大中心会带来相关性，多个视图仍可能一致地指向错误位置。

## OSWorld-G 完整对照

采用 [OSWorld-G 论文](https://proceedings.neurips.cc/paper_files/paper/2025/hash/22c868099177ee278eb7baccec649f35-Abstract-Datasets_and_Benchmarks_Track.html)对应的[固定版本](https://github.com/xlang-ai/OSWorld-G/tree/daa6bd8e0e629f0917ad2984df930bf0bd967540/benchmark)，使用原始英文指令。251 张独立截图上共有 564 条任务，包括 470 个矩形、40 个原始多边形及 54 条拒答题。使用本地 UI-Venus 1.5 2B Q5_K_M。单次定位仅用作诊断。

| 策略 | 可见命中 | 可见框外 | 可见未给点 | 缺失仍给点 | 缺失未给点 | 综合正确 / 564 | 推理次数 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 单次 | 298 | 209 | 3 | 52 | 2 | 300 | 564 |
| 严格双视图 | 237 | 80 | 193 | 31 | 23 | 260 | 1,123 |
| 追加偏移整屏 | 269 | 113 | 128 | 38 | 16 | 285 | 1,332 |
| 追加局部放大 | 254 | 93 | 163 | 35 | 19 | 273 | 1,332 |
| 两次追加复核都通过 | 249 | 88 | 173 | 34 | 20 | 269 | 1,404 |

“综合正确”只将可见目标命中和拒答题未给点相加。可见任务未给点与给错点均得零分，但两者在实际应用中的后果不同。未给点也包括视图意见不一致，不等于模型主动拒答。框外包括多边形外。该表只衡量静态截图选点，不能推导端到端 OSWorld 成功率。

- 与严格双视图相比，放大复核追加了 34 个坐标，17 个命中、13 个落在可见目标外、4 个位于拒答题。综合正确增加 13 题，差值为 +2.305 个百分点。
- 与同成本的偏移整屏复核相比，放大复核少给了 20 个框外坐标和 3 个缺失目标坐标，但净少命中 15 题，综合正确减少 12 题。
- 两种追加检查同时开启时，相比单独偏移整屏少给了 25 个框外坐标和 4 个缺失目标坐标，也少了 20 个正确落点。严格双视图仍给出最少的错误坐标。
- 以截图为单位做 5,000 次配对自助抽样，保留同一截图上的关联任务。放大相对严格双视图的综合正确率差值，95% 百分位区间为 +0.692 至 +3.985 个百分点。相对偏移整屏为 −4.014 至 −0.341 个百分点。该区间描述这批图片的重采样波动，不覆盖模型重训、分布变化或策略选择带来的不确定性。

[基线](../bench/evidence/focus-grounding-2026-12-14/base.jsonl)由 `71d0e8c00742` 重新推理得到。三种旧策略的输出与[上次评测](../bench/evidence/context-view-2026-12-13/osg.jsonl)逐项一致。[新旧配对记录](../bench/evidence/focus-grounding-2026-12-14/pairs.jsonl)用完整模型请求体的 SHA-256 绑定输入，保留 1,332 个原始回复。209 次空间分歧各增测一个放大视图，合计实际调用 1,541 次。两次追加复核的策略先要求偏移整屏通过，72 个分歧样本满足该条件，再用同一份放大回复重放。各策略调用数按单独运行计算，不应相加。测试与本机其他进程并行，不用响应耗时推断速度提升。


## 额外的坐标检查拦住了什么

只在发生分歧的样本中，把同一份放大视图回复分别映射回原图和放大图。用独立的 Python 实现计算两种距离，再对照首个候选的真实标签。下表的三列依次是首个候选命中、框外、目标缺失时给点的数量。它们描述被检查的候选，其中被拒绝的候选不会用于执行。

| 数据 | 两项通过 | 只在原图通过 | 两项都未通过 |
| --- | ---: | ---: | ---: |
| OSWorld-G 的 209 个分歧 | 17 / 13 / 4 | 11 / 4 / 1 | 33 / 111 / 15 |
| ScreenSpot-v2 的 339 个分歧 | 113 / 11 / 0 | 45 / 5 / 0 | 133 / 32 / 0 |

两组都没有只在放大图通过的样本。在 OSWorld-G 上，额外要求放大图误差合格，拦住了 5 个错误坐标，同时放弃了 11 个正确坐标。在 ScreenSpot-v2 上，这两个数字分别是 5 和 45。这里沿用实测前的两个限制。取消其中一项的影响只作事后分析，尚未在独立任务上验证。

## ScreenSpot-v2 已有分歧

从[上一批固定记录](../bench/evidence/context-view-2026-12-13/recovery.jsonl)取出全图与裁图位置不一致的 339 项，保留初始落点和偏移整屏回复，只新增 339 次放大定位。全部目标都有标注框，严格双视图在这一子集上全部未给点。表中数字只适用于这个子集。详见[分平台统计](../bench/evidence/focus-grounding-2026-12-14/screenspot.json)和[逐项回复](../bench/evidence/focus-grounding-2026-12-14/screenspot-disagreements.jsonl)。

| 分歧后的策略 | 命中 | 框外 | 未给点 |
| --- | ---: | ---: | ---: |
| 偏移整屏 | 163 | 14 | 162 |
| 局部放大 | 113 | 11 | 215 |
| 两者都通过 | 75 | 6 | 258 |

局部放大独自找回了偏移整屏没找到的 38 项，反过来有 88 项。桌面、网页、移动端三组里，偏移整屏都找回了更多正确目标。在移动端，放大策略还多给了 1 个框外坐标。仅凭这些实验，没有依据统一切换到新策略。

## 浏览器里的两步操作

在 MiniWoB++ 1.1.0 原版 `click-button-sequence` 页面上，用测试种子 12600 至 12619 生成 20 种布局。四种视觉策略轮换执行顺序，每轮重载页面，核对同一布局的初始截图和指令完全一致。任务均为先点 ONE，再点 TWO。把公开指令里的两个名字转成两条 `CLICK ICON` 判据，插件从屏幕定位并用 Edge 无障碍树和实时命中核对控件。浏览器接收鼠标输入，记录点击事件、结束标志和任务原始奖励。只有两个事件按顺序命中、任务已结束且奖励为 1 才算完成。

| 策略 | 完成 / 20 | 只点第一步 | 没有点击 | 错点 | 误报成功 | 模型请求 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 严格双视图 | 13 | 1 | 6 | 0 | 0 | 68 |
| 偏移整屏 | 17 | 0 | 3 | 0 | 0 | 80 |
| 局部放大 | 15 | 1 | 4 | 0 | 0 | 77 |
| 两项均通过 | 15 | 1 | 4 | 0 | 0 | 82 |

仅在同一种子内复用请求体完全一致的回复，四组累计 307 个逻辑请求，实际推理 85 次。种子 12600 和 12614 在严格双视图下没有点击，其余三组都完成了。种子 12602 在放大策略中只完成第一步，实际使用中要考虑部分操作已生效的情况。详见[汇总](../bench/evidence/focus-grounding-2026-12-14/sequence.json)和[事件及请求记录](../bench/evidence/focus-grounding-2026-12-14/sequence.jsonl)。

### 为什么有三个布局所有视觉策略都停住了

[重放页面核对的矩形和实际命中](../bench/evidence/focus-grounding-2026-12-14/overlap.json)显示，种子 12608、12613、12615 的 ONE 中心都被 TWO 盖住了。前两个布局的模型首个候选也落在重叠区。最后一个布局中，首个候选只落在 ONE 上，但是直接移到中心就会点到 TWO。图标路径要求两处都属于唯一的同一控件，因此四种策略都没有发出点击。其余 17 种布局的 ONE 中心都只属于 ONE。

随后在完全相同的初始截图和指令上补跑了[具名控件对照](../bench/evidence/focus-grounding-2026-12-14/native-reference.jsonl)。这组把已知的两个按钮名交给 `CLICK CONTROL`，由[原生落点算法](../src/autonomy/nativeLanding.ts)计算避开其他控件的内部区域。20 轮均得到两次点击、任务结束、原始奖励 1，未使用视觉推理。例如种子 12615 的中心是 (142, 124)，实际按下的位置是 (142, 149)。

**任务已指定准确名称、原生控件树可靠时，优先使用[具名控件](control-identity-2026-12-13.md)。** 该对照是看到失败布局后的补测，使用项目已有的能力。视觉复核拒绝后不会自动切换路径。这里使用独立页面和 Edge 无障碍适配器，没有操作用户桌面，也没有测量 Windows 原生注入、自由规划或跨应用任务。80 轮视觉策略的零错点记录不保证其他界面也能避免误点。

## 工程核验

- 构建、类型检查和 192 项针对性测试通过。首个候选构建在装配检查中暴露了仅供同文件调用和测试的导出，现已拆开坐标计算与图像渲染，未添加豁免。最终构建校验 494 份编译文件，导入 493 份，跳过命令行入口。
- `npm run verify` 退出码为 0。8,331 项中，8,321 项通过，9 项跳过，1 项计时测试适用项目已有的插桩豁免，去掉覆盖率插桩单跑通过。全局行覆盖率为 82.29%，源码为 96.51%。两份浏览器评测脚本在全量批次启动后加入，后续补跑了基准完整性、依赖环、装配、实跑审计、字段检查与文件遍历检查。
- 使用解包后的发行构建重放 564 组 OSWorld-G 和 339 组 ScreenSpot-v2 记录。独立计算两套距离，核对模型请求体和落点。损坏记录测试中 16 例均被发现。另在模型关闭后重新运行 80 轮浏览器视觉任务，核对了事件、点击坐标、状态、奖励和请求摘要。[演示检查](../bench/evidence/focus-grounding-2026-12-14/demo.json)覆盖 390 和 1,160 像素两种屏宽下的 24 组交互状态。

## 复核方法

本次在 Windows 和 RTX 4060 Laptop 8 GB 上运行。版本、源码与证据哈希见[核验记录](../bench/evidence/focus-grounding-2026-12-14/validation.json)。归档仅包含公开任务的回复、摘要与计数，不保存用户屏幕。测试样本是公开数据，无法排除与上游模型训练集的重叠。

在仓库根目录运行。假设 `$root` 是含 `OSWorld-G.json`、`classification_result.json` 及 `images` 子目录的固定版本目录，`$data` 含 [ScreenSpot-v2 的标注和两份图像分片](local-vision-2026-12-13.md)，`$html` 是 MiniWoB++ 的 `html/miniwob`。Python 环境需能导入项目物理服务、DuckDB、Pillow、Playwright，且安装 Edge。请保留 Python 断言。对于解包版，`$dist` 指向 `package/dist`，包所在的父级路径能解析项目运行依赖。

以下命令只重放模型回复或打分，无需启动推理服务。请求重放仍需要对应的原始公开图片。最后两条命令会启动隔离的无头 Edge，按回执或具名判据在网页上点击，不操作用户桌面。

```powershell
$log = "bench/evidence/focus-grounding-2026-12-14"
$dist = "tmp/verified-e40110204d88/package/dist"
$env:PYTHONPATH = "python_service;$env:PYTHONPATH"
python bench/focusGrounding.py audit $root $dist "$env:TEMP/focus-replay.jsonl" --saved "$log/pairs.jsonl"
python bench/focusScore.py $root $dist "$log/base.jsonl" "$log/pairs.jsonl"
python bench/focusScreenSpot.py $data $dist "$log/screenspot-disagreements.jsonl" --replay
python bench/focusSequence.py $html $dist "$log/sequence.jsonl" --replay --layouts "$log/overlap.json"
python bench/miniWobPilot.py $html --release $dist --native --sequence --ax --start 12600 --trials 20
```

重做推理须先按[本地服务说明](local-vision-2026-12-13.md)准备同一模型。让服务和测试进程继承相同的随机密钥。将 `DSH_POINT_ENDPOINT` 设为实际的本机推理端点，另用空目录 `$out` 保存结果。旧包目录用 `$old` 表示。可在独立的新版解包副本内从 `package` 根目录用 `git -c core.autocrlf=false apply` 应用[回退补丁](../bench/evidence/focus-grounding-2026-12-14/release-to-71d0e8c00742.patch)，已逐文件验证恢复后的 534 份内容。不要在工作区或当前使用的插件上直接应用补丁。

```powershell
$env:DSH_POINT_ENDPOINT = "http://127.0.0.1:18941/v1/chat/completions"
python bench/focusGrounding.py base $root $old "$out/base.jsonl"
python bench/focusGrounding.py compare $root $dist "$out/pairs.jsonl" --saved "$out/base.jsonl"
python bench/focusScore.py $root $dist "$out/base.jsonl" "$out/pairs.jsonl"
python bench/focusScreenSpot.py $data $dist "$out/screenspot-disagreements.jsonl"
python bench/focusSequence.py $html $dist "$out/sequence.jsonl"
```

[配置说明](config-schema.md) · [源码与编译包测试](../test/vlm.pointGrounding.test.ts) · [原生图标测试](../test/autonomy.iconPolicy.test.ts) · [独立计分](../bench/focusScore.py) · [拒绝的损坏记录](../bench/evidence/focus-grounding-2026-12-14/rejected.json)
