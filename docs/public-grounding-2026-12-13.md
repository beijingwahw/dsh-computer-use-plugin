# 从指令到落点的公开评测

本轮评估本地 OCR 加自主策略的单击能力。日期为 2026 年 12 月 13 日。测试关闭外部视觉模型，使用 Windows 中文简体识别包。它覆盖了真实浏览器奖励与静态截图定位两种不同问题。只有前者实际派发了鼠标事件，事件局限在测试浏览器中。

## 实测结果

### 最终验收

**最后一轮浏览器实测中，旧版完成 21/60，新版完成 36/60。** 新增成功均来自处理分隔空格和编号的标签页任务。最终实验在每题开始前将测试浏览器指针移出操作区。两版收到的 60 条指令及 60 份 OCR 观察摘要逐条一致。其中 57 对初始截图也完全一致，这部分成功数为 21/57 和 35/57。

| 种子 40–59，每项 20 题 | 旧版成功 | 新版成功 | 新版未定位 | 点击前画面变化 |
| --- | ---: | ---: | ---: | ---: |
| 按钮 | 17 | 17 | 3 | 0 |
| 链接 | 3 | 3 | 17 | 0 |
| 标签页 | 1 | 16 | 0 | 4 |
| 合计 | 21 | 36 | 20 | 4 |

新版点击 36 次，均获得成功奖励。旧版有 2 次点击未成功。4 次画面变化触发的是测试脚本的全图复核，不能据此推断生产执行器也会拒绝这些点击。该子集没有验证跨应用、文本输入或长程任务，且静态截图上的命中率略降。按钮、链接和图标题仍是主要限制。

[最终配对统计](../bench/evidence/grounding-2026-12-13/controlled.json)附有[旧版逐题记录](../bench/evidence/grounding-2026-12-13/controlled-before.jsonl)和[新版逐题记录](../bench/evidence/grounding-2026-12-13/controlled-after.jsonl)。在同一组种子上，首次实测 40/60，调整原生依赖加载顺序后[再次实测](../bench/evidence/grounding-2026-12-13/post-preload.jsonl)为 34/60，最后一轮为 36/60。不同轮次不能独立相加，分数有波动，采用最后一轮作为当前结果。

### 早期浏览器对照

同一套原生 OCR 加两版决策策略。每种任务每轮 20 题，只允许一次点击。成功意味着浏览器内的任务返回原始奖励 1。所有未点击样本均进入失败分母。

| 测试范围 | 旧版成功 | 新版成功 | 旧版点击未成功 | 新版点击未成功 | 新版未点击 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 复测种子 20–39 | 20/60 | 31/60 | 1 | 0 | 29 |
| 保留种子 40–59 | 21/60 | 40/60 | 2 | 0 | 20 |
| 保留组的按钮 | 17/20 | 17/20 | 0 | 0 | 3 |
| 保留组的链接 | 3/20 | 3/20 | 1 | 0 | 17 |
| 保留组的标签页 | 1/20 | 20/20 | 1 | 0 | 0 |

保留组成功率从 35.0% 升至 66.7%，19 个新增成功全部来自标签页。原来 OCR 读出的 `Ta b # 3` 会在分词时失去数字。新版保留原顺序、数字和符号，对本地识别到的碎片做空格归一化，同时保留风险词识别。对照组保留相同的颜色分界与两尺度核验，因此这组差异只衡量策略变化。复测种子中的链接从 4/20 降至 3/20，损失来自少点了一次正确目标。两个批次中新版都没有出现点击后未获成功的样本，但样本不足以说明错误率为零。

每批有一对指令或截图哈希不同。只比较两者都完全一致的样本，复测组从 20/59 升至 31/59，保留组从 21/59 升至 39/59。原始记录可核对每个种子、画面摘要、指令摘要、是否点击和奖励。

- [复测统计](../bench/evidence/grounding-2026-12-13/miniwob.json)、[旧版记录](../bench/evidence/grounding-2026-12-13/miniwob-before.jsonl)和[新版记录](../bench/evidence/grounding-2026-12-13/miniwob-after.jsonl)
- [保留组统计](../bench/evidence/grounding-2026-12-13/held-out.json)、[旧版记录](../bench/evidence/grounding-2026-12-13/held-out-before.jsonl)和[新版记录](../bench/evidence/grounding-2026-12-13/held-out-after.jsonl)

最初未等待画面稳定的试跑在种子 20–39 上记录了 20/60 和 32/60，但有 8 对截图不一致。上表采用增加稳定检查和派发前复核后的结果。后续未改动决策策略，保留组不参与参数选择。

### 静态定位

[最终同图对照](../bench/evidence/grounding-2026-12-13/screenspot.json)使用新版 Windows OCR。两版策略读取同一份缓存。这里的误点指预测点落在标注框外，不涉及真实桌面操作。无落点包括没有找到、主动停止、返回其他动作或感知失败。

| 题目 | 旧版命中 | 新版命中 | 旧版误点 | 新版误点 | 新版无落点 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 全部 1,272 | 400 | 396 | 343 | 331 | 545 |
| 桌面 334 | 97 | 95 | 75 | 69 | 170 |
| 网页 437 | 123 | 121 | 148 | 146 | 170 |
| 移动 501 | 180 | 180 | 120 | 116 | 205 |
| 文字 718 | 391 | 387 | 152 | 144 | 187 |
| 图标 554 | 9 | 9 | 191 | 187 | 358 |

新版总体命中率 31.13%，旧版 31.45%。逐题看，13 道原来误点的题转为无落点，1 道由误点转为正确。原来正确的题中 3 道转为无落点，2 道转为误点。因此减少误点的同时出现了新的错误，不能声称全面提升。730 次 L2 提取有 1 次超过 10 秒预算，相关的 1 题记作失败。用时中位数 922 毫秒，95 分位 2,697 毫秒。采集时另有测试运行，数值仅描述这轮观测。

两项补充实验用于判断改动来源。

- [加入颜色边界前的观察缓存](../bench/evidence/grounding-2026-12-13/locked.json) 上，旧版命中 396、误点 346，新版命中 392、误点 334。采用颜色边界后两版都多命中 4 题。两轮采集负载不同，且后一轮出现超时，不能据此隔离出颜色边界的全部因果效应。
- [收窄动词范围的离线实验](../bench/evidence/grounding-2026-12-13/narrow.json) 只对 click、press、tap、点击和单击使用目标短语排序，命中 399、误点 341。比最终方案多命中 3 道，也多误点 10 道。工程上优先减少错误操作，保留较宽的动词范围。这个取舍不等于提高准确率。

图标题命中率仅 1.62%。对没有文字的按钮，还需要在相同输入和计分口径下验证视觉模型。当前结果无法支持总体领先的判断。[OSWorld‑V2.1 官方说明](https://github.com/xlang-ai/OSWorld-V2)要求匹配版本的任务、素材和环境。本机缺少授权任务与素材，本报告不包含该项成绩。

### 后端兼容与耗时

在这轮实测后，发现同一进程先调用原生 OCR 再首次加载 RapidOCR 可能在 ONNX Runtime 导入期间发生访问冲突。这会影响仍使用 RapidOCR 的截图脱敏路径。Windows 后端现会先导入项目依赖的 ONNX Runtime，首次导入失败时返回不可用。Windows 上新增了独立 Python 进程的回归测试，依次调用原生识别、初始化脱敏引擎、再次原生识别。手工复测还在两次原生识别之间实际执行了 RapidOCR。修复后的 Python 全量测试运行 1,306 项，跳过 2 项，无失败。

[耗时原始记录](../bench/evidence/grounding-2026-12-13/latency.json)使用第一个 Parquet 文件中按出现顺序去重的前 8 张图。两个后端分别在新 Python 进程中串行执行，包含首次初始化，单张观测预算 60 秒。Windows OCR 的耗时中位数为 697 毫秒，RapidOCR 1.2.3 为 6,344 毫秒，两者的最慢一张都在 10 秒内。样本很小，不能外推到其他设备或推断谁识别得更准。导入顺序修复前后，抽查的 8 张图中每个观察的文字、坐标、分数与来源均一致。未为此重新跑全部 730 张图。

## 研究怎样改变实现

[ClickWise](https://arxiv.org/abs/2612.11116) 把可见性和可操作性分开评估。项目现有 UIA 禁用检查继续生效，本轮补充了策略层的保守处理。明确指定的引号标签需要唯一、几何有效且未被标为不可交互的候选。遇到同名目标可以用同一行或列中的文字作参照。例如 `点击“张三”右侧的“编辑”` 只会考虑与“张三”垂直重叠至少一半且完全位于其右侧的同名项。参照不唯一、位置冲突或没有落点时，策略向上游请求补充证据。完整遮挡检测仍有待验证。

[MHVF](https://arxiv.org/abs/2610.17792) 研究了多候选搜索和局部验证。这里采用了适合本地 OCR 的简化方法。在原图和第二个尺度上分别读字，比较同名文字的位置。面积交并比至少为 0.5 才提供可供图像定位路径消费的分数。Windows OCR 本身没有返回识别概率，`score_kind=cross-scale-iou` 表示两次定位的一致性。两次都读错同一个词依然可能得到高分。只读树可以保留缺少分数的文字。缩放后再核对文字无法单独证明控件可点击。

[Time to Ground](https://arxiv.org/abs/2611.41659) 把定位准确率和用时放在一起考察。评测记录每张图的 L2 耗时，超时或无动作也进入分母。机器负载和语言包会影响结果。没有采集人类计时，不能用这些数据报告 H-GATE。

### 启用与恢复

默认后端仍是 RapidOCR。可选的 Windows 路径在有对应系统语言包时可用。以下命令供从仓库根目录启动的新进程使用。自主环还要在项目配置中启用 `enableOcr` 才会优先使用服务端图像识别。

```powershell
$py = (Resolve-Path python_service\.venv\Scripts\python.exe).Path
& $py -m pip install -e "./python_service[windows-ocr]"
$env:DSH_PHYSICAL_L2_BACKEND = 'windows-ocr'
$env:DSH_PHYSICAL_OCR_LANGUAGES = 'en,ch'
```

列表按顺序选第一个已安装的识别语言。找不到依赖或语言包时报告不可用。恢复默认可将 `DSH_PHYSICAL_L2_BACKEND` 设为 `rapidocr` 后重启物理服务。截图脱敏沿用原通道。

## 可复现实验

两项实验都将 L2 输出按同一几何和测量门槛转为本地元素，送入发行版 `PolicyEngine.decide`。输入仅为指令、画面尺寸与 OCR 观察。元素没有 DOM 或 UIA 角色提示，不提供模型、历史动作、答案框或候选索引。只取一次点击中心。未产生点击统一记作无落点，不能假设这些情况都是正确拒绝。

### 准备同一版本的基线

工作区在本轮开始前已有未提交改动，单用 Git 提交号无法还原旧版。下列补丁仅作用于新建的临时副本，将两个实际执行的策略模块还原到改动前的字节。基线与新版共享同一 OCR，比较的是策略差异。评测依赖建议装在单独的虚拟环境，以下示例使用当前项目的 Python，附加包安装到临时目录。

```powershell
npm run build
$py = (Resolve-Path python_service\.venv\Scripts\python.exe).Path
$run = Join-Path $env:TEMP ("dsh-replay-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $run | Out-Null
$base = Join-Path $run 'baseline'
Copy-Item -LiteralPath dist -Destination $base -Recurse
Copy-Item -LiteralPath package.json -Destination $run
$patch = (Resolve-Path bench/evidence/grounding-2026-12-13/restore-policy.patch).Path
git -c core.autocrlf=false -C $base apply --check $patch
git -c core.autocrlf=false -C $base apply $patch
Get-FileHash "$base/autonomy/policyEngine*.js"
& $py -m pip install --target "$run/deps" duckdb==1.5.6 playwright==1.66.0
& $py -m pip install --target "$run/deps" --no-deps miniwob==1.1.0
$env:PYTHONPATH = "python_service;$run/deps"
$env:PYTHONUTF8 = '1'
```

### ScreenSpot-v2

从 [OS-Copilot 的标注版本](https://huggingface.co/datasets/OS-Copilot/ScreenSpot-v2/tree/5efbb1f1b5463a575f2eb7bc30fe29e49c15f93c) 获取 desktop、web、mobile 三个 JSON，从 [HongxinLi 的图像版本](https://huggingface.co/datasets/HongxinLi/ScreenSpot_v2/tree/7386eb340a78e29c44add97a5958915864e7f3af/data) 获取两个 Parquet 文件，保持文件名并放入同一目录。脚本校验五个文件的 SHA-256。只从 Parquet 读取文件名和图像字节。类别按原始 JSON 所属文件划分，框使用原始像素 xywh，点击中心位于含边界的矩形内即为命中。公开标注中的重复任务和边界异常均未剔除。每个文件名只提取一次 OCR，共 730 个文件名、727 种图像内容、1,272 道题。

```powershell
$data = Read-Host '包含 5 个数据文件的目录'
& $py bench/screenspotV2.py ocr $data "$run/observations.jsonl"
& $py bench/screenspotV2.py compare $data "$run/observations.jsonl" --baseline $base
```

重放时重新核对每张图的大小和摘要，两个策略子进程退出后再单独计分。缓存属于本地观察，摘要只保证可核对性，无法独立证明识别过程。仓库只保留统计和哈希。对同一批公开题做过多次评估，不应当作未见测试集成绩。

### MiniWoB++

使用 [MiniWoB++](https://miniwob.farama.org/) 1.1.0 自带的三个单击任务、测试模式和无头 Edge。每题重新加载，页面大小为 160 × 210 CSS 像素，设备缩放系数为 2，裁去顶端 50 像素的指令区。环境提供文字指令，目标位置只从截图得到。通过进程内 FastAPI 测试客户端调用真实的 `/v1/ocr_image` 路由，检查图片摘要，再将坐标换回 CSS 像素。仅在前后画面稳定时派发一次点击。必须有点击且环境结束并返回原始奖励 1 才记成功。无点击、过期、错误和未完成均计失败。浏览器渲染、环境初始化及读取奖励由测试脚本完成。这是局部测试，未覆盖完整 MiniWoB++ 套件或桌面长任务。

```powershell
$pages = Join-Path $run 'deps/miniwob/html/miniwob'
& $py bench/miniWobOcr.py $pages --release $base --start 20 --trials 20 > "$run/before.jsonl"
& $py bench/miniWobOcr.py $pages --release dist --start 20 --trials 20 > "$run/after.jsonl"
```

最初用种子 0–19 诊断问题。20–39 用于后续对照。首次对照发现部分画面哈希不一致，增加稳定检查后重新运行同一组种子。再次使用种子 40–59 独立复测时，将命令行中的 `--start` 改成 `40`。逐条比对指令与截图哈希。
