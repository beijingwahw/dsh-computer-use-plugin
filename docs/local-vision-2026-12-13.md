# 本地视觉定位与窗口约束

> 本页记录构建 `c74c6001fd4a`。后续发行包增加可选的全图上下文复核。最新结果和还原本页构建的补丁见[后续报告](context-view-2026-12-13.md#复现浏览器对照)。

2026 年 12 月 13 日，在 Windows 11 和 RTX 4060 Laptop 8 GB 上试验。图标定位默认关闭。现有 OCR 和框列表服务沿用原接口。

## 如何启用

在项目根目录运行下面的命令。安装器使用 Python 标准库，将约 2.3 GB 的模型和运行包保存到 `%LOCALAPPDATA%\dsh-computer-use\grounding`。已安装时直接用 `check`。安装和校验都核对权重、压缩包及解包后的每个文件，出现哈希不符会停止。

```powershell
$py = (Resolve-Path python_service\.venv\Scripts\python.exe).Path
& $py python_service/local_grounder.py install
& $py python_service/local_grounder.py check
```

在 PowerShell 7 中生成一次性密钥。让插件宿主与服务从同一会话继承 `DSH_LOCAL_GROUNDING_KEY`。可以先设好变量，再从这一会话打开继承环境的子终端运行宿主，在原终端运行模型服务。服务终端用 Ctrl+C 停止。无需把密钥写入配置、命令参数或仓库。

```powershell
$env:DSH_LOCAL_GROUNDING_KEY = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:DSH_POINT_ENDPOINT = 'http://127.0.0.1:18941/v1/chat/completions'
& $py python_service/local_grounder.py serve
```

插件配置示例

```yaml
localVisionApi: http://127.0.0.1:18941/v1/chat/completions
visionApiTimeoutMs: 30000
```

只读定位可调用 `extract_ui_vision({"target":"工具栏里的下载图标"})`。成功时读 `state_anchor.elements[0].center_normalized`。失败时没有坐标。旧式列表服务不传 `target`。参数 `DSH_POINT_ENDPOINT` 供测试脚本读取，插件从 `localVisionApi` 读取地址。

如需自主点击，同时启用 `autonomyEnabled`、`autonomyUiaPerception` 和 `autonomyW1Exec`。先通过 `list_windows` 获取主显示器上当前前台窗口的 `window_id`，再用它替换下例占位符。

```json
{
  "goal": "打开搜索",
  "windowId": "<当前前台窗口的 window_id>",
  "success_criteria": ["CLICK ICON: 工具栏里的放大镜"]
}
```

`CLICK 图标：工具栏里的放大镜` 也可用。目标文字限 256 个字符。若名称明确，写成 `CLICK ICON: 工具栏的“搜索”按钮` 可同时要求视觉位置和原生控件名称匹配。这里只结算点击动作。若要求证明搜索面板已打开，应再提供可独立核实的终局条件。前台专用绑定不会切换窗口，也不能覆盖宿主注入的目标。此类绑定不能直接从旧令牌恢复，需检查已完成步骤并重新绑定。显式由宿主提供目标窗口时仍走宿主的窗口策略。

### 运行边界

- 权重来自 [UI-Venus 1.5 2B](https://huggingface.co/inclusionAI/UI-Venus-1.5-2B) 的[第三方 Q5_K_M 量化](https://huggingface.co/noctrex/UI-Venus-1.5-2B-GGUF/tree/42af01579dbcd9a2269b29db6e478e455d711509)，推理使用 [llama.cpp b13170 的 Windows x64 Vulkan 版](https://github.com/ggml-org/llama.cpp/releases/tag/b13170)。固定文件及 SHA-256 见[启动器](../python_service/local_grounder.py)。未训练模型。默认设备为 `Vulkan0`，可用 `--device Vulkan1` 切换到另一块经确认的 Vulkan 设备。
- 该服务只监听 IPv4 回环地址，启动参数禁用 Web UI 和联网下载。实测未提供凭据时模型清单与推理请求返回 HTTP 401，带密钥的模型清单返回 HTTP 200。客户端只接受规范的 `http://127.0.0.1:端口/v1/chat/completions`，端口范围 1024–65535，不跟随重定向。此约束只适用于新点定位接口，旧框列表服务仍遵循原来的配置。
- 只读工具将整张截图交给指定的本机服务。前台绑定的图标策略只发送窗口裁图，并跳过普通场景与全屏模型查询。宿主已有的其他工具、独立感知端口或任务仍遵循各自配置。仅向信任的本机服务发送图像。不要误把端口绑定或密钥当成对服务进程的身份认证。
- 全图定位和局部复查共用一次超时预算。冷启动可能超过旧默认 5 秒，推荐预热并设为 30 秒。主显示器、原生 UIA、具名且可用的按钮或标签页是现阶段前台图标点击的适用范围。原生探针只读取控件名的前 40 个字符，策略保守地拒绝更长的名称。没有名字的图标仍可用只读工具定位。

## 当视觉判断与界面证据冲突

| 研究和版本 | 如何转化成工程决策 |
| --- | --- |
| [GUI-Spotlight，ICML 2026](https://proceedings.mlr.press/v306/lei26h.html) | 参考逐步缩小视野的思路。这里用已有模型走固定两次定位，未训练工具选择器。 |
| [GroundCascade，2026 年 11 月预印本](https://arxiv.org/abs/2611.13177) | 保留整屏与放大视图的比较。两个视图一致时保留第一次的坐标。分歧时放弃预测，未引入互补模型或第三次裁图。 |
| [Confidently Wrong，2026 年 12 月 4 日预印本](https://arxiv.org/abs/2612.07265) | 同一个模型可能在两种视图下犯相同错误。第二轮不画标记也不传第一轮答案。另测同一画面下目标缺失的情形，单列错误提议。 |
| [ClickWise，2026 年 12 月 8 日 v2 预印本](https://arxiv.org/abs/2612.11116) | 将目标是否可见和当前是否可操作分别检查。对屏幕坐标、窗口身份和可用性分层取证。弹窗、禁用、重叠控件、切窗或目标改变均会阻止图标派发。 |
| [EVIDENT，2026 年 11 月预印本](https://arxiv.org/abs/2611.20488) | 分别记录模型定位、真实浏览器事件及环境奖励。原生执行路径用离线控件替身测试，未将其算入浏览器奖励。 |

[点定位客户端](../src/vlm/pointGrounding.ts)按[上游坐标约定](https://github.com/inclusionAI/UI-Venus/blob/UI-Venus-1.5/models/grounding/ui_venus1_5_gd.py)解析整数坐标和 `[-1,-1]` 拒答。单一模型返回的文本不能触发工具。超出 0–1000、带额外说明、工具调用、截断或超出 32 KiB 的响应会被拒绝。对 1000 的投影限制在最后一个像素。

第一轮的落点决定第二轮裁图的位置。裁图宽高各约为原来的 55%，目标在其中的预期位置为横向 38%、纵向 62%，靠近边缘时平移裁图。两次坐标投影到同一帧后，容许距离为短边的 1.5%，限制在 4–24 像素。阈值是本项目的工程选择。视图一致只说明模型预测稳定，不能证明点击正确。

[图标策略](../src/autonomy/iconPolicy.ts)先复核感知帧摘要，再将预测点投回目标窗口的原生控件树。要求预测点和控件中心分别只命中同一个按钮或标签页。二次读取控件树后，名称、角色、矩形和窗口边界必须相同。对带引号的名称，再次在窗口内确认唯一匹配。如果另一处出现同名按钮，或大小写更准确的按钮取代了原匹配，则停止。视觉点与控件中心附近的像素再经[落点核对](visual-freshness-2026-12-13.md)。通过后只提出该原生控件的中心，风险取指令和控件名共同判断的结果。原有审批仍适用。

[执行器](../src/autonomy/runtime.ts)跳过图标的文字质心偏移和邻格重试，在预检和输入队列内分别核对同名、同类且明确启用的控件。[系统层](../src/system.ts)将守卫返回的窗口身份继续传到原生后端。重新取样并非原子操作，控件仍可能在最后一次检查之后变化。

## 浏览器实测

在 [MiniWoB++](https://miniwob.farama.org/) 1.1.0 的六种单击任务上，按种子 60–79 各运行 20 次。每次从页面读取任务指令，只有截图进入视觉工具。OCR 对照使用原生双尺度识别及发行版 PolicyEngine。两组都在独立的无头 Edge 内派发至多一次点击。成功要求实际点击、环境结束且原始奖励为 1。未点击一律计入失败。

| 任务 | OCR 成功 | 视觉成功 | 视觉点击但失败 | 视觉未点击 |
| --- | ---: | ---: | ---: | ---: |
| 按钮 | 14 | 20 | 0 | 0 |
| 链接 | 6 | 20 | 0 | 0 |
| 标签页 | 17 | 15 | 0 | 5 |
| 关闭对话框 | 0 | 20 | 0 | 0 |
| 颜色 | 0 | 9 | 0 | 11 |
| 形状 | 0 | 15 | 2 | 3 |
| **合计** | **37/120** | **99/120** | **2** | **19** |

视觉组 101 次点击中有两次负奖励，来自形状任务的种子 67 和 79。13 次弃答因两视图分歧，另有 6 次通过定位后被测试框架的全图稳定性检查拦下。OCR 组点击 37 次且均成功。119 对任务的初始截图及指令摘要完全相同，这些样本上两组分别成功 36 和 99 次，新增成功 66、丢失成功 3。另 1 对标签页任务的截图不同。核对[最终配对报告](../bench/evidence/local-vision-2026-12-13/mini-fixed.json)、[OCR 逐题记录](../bench/evidence/local-vision-2026-12-13/mini-ocr-fixed.jsonl)和[视觉逐题记录](../bench/evidence/local-vision-2026-12-13/mini-vision-fixed.jsonl)。

[首轮诊断](../bench/evidence/local-vision-2026-12-13/mini.json)的窗口仅为 160×210 CSS 像素。对话框使视口横向偏移，20 次看到同一张计时器截图。复查确认两种方法都未点击。最终实验使用包内 `miniwob/constants.py` 指定的 500×320 窗口，固定截取任务区域左上角 (0, 50) 起的 160×160 CSS 像素，设备缩放系数 2，并在截图及派发前检测非零滚动。修正后对两种方法全量重跑，首轮不计入最终统计。

浏览器实验测量发行版只读工具配合测试框架的单击能力。初次拍摄和复查来自浏览器，工具没有页面句柄。测试未调用 Windows 鼠标、未直接读取目标结构，也未验证完整桌面自主环。成功率不能外推到所有 MiniWoB++、长程任务或新应用。

## 公开截图定位

在 ScreenSpot-v2 的完整 1,272 条指令上，单次视觉定位命中 **1,177/1,272（92.53%）**。双视图保留 **885/1,272（69.58%）**。只统计给出坐标的情况，双视图为 **885/932（94.96%）**。这三个比例的分母不同。

| 方式 | 全部命中 | 框外预测 | 无落点 | 仅图标命中 | 仅文字命中 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Windows OCR 与发行版策略 | 396 | 331 | 545 | 9/554 | 387/718 |
| 单次视觉定位 | 1,177 | 95 | 0 | 488/554 | 689/718 |
| 双视图一致时给出坐标 | 885 | 47 | 340 | 420/554 | 465/718 |

| 任务来自 | 条数 | OCR 命中 | 单次命中 | 双视图命中 |
| --- | ---: | ---: | ---: | ---: |
| 桌面 | 334 | 95 | 317 | 253 |
| 网页 | 437 | 121 | 393 | 325 |
| 手机 | 501 | 180 | 467 | 307 |

复核拦下了 48 个错误和 292 个正确落点，339 次因坐标分歧，1 次因模型拒答。手机文字损失尤其明显，从 285/290 降至 149/290。统计中没有超时、服务失败或畸形响应。单次定位延时中位数为 789 毫秒，配对总延时中位数为 1,555 毫秒。前后两次定位共用同一首轮响应，计时含本机排队，运行时还有其他测试在进行。

[视觉计分](../bench/evidence/local-vision-2026-12-13/screenspot.json)和[逐题预测](../bench/evidence/local-vision-2026-12-13/points.jsonl)记录全量结果。评测保持原始顺序和全部重复项，模型只接收截图和文字指令，标注框、文件名、平台、任务类型均不传给模型。计分在预测完成后独立进行，落在原始 xywh 矩形内或边界上算命中。双视图是同模型的相关预测，只能筛掉一部分错误。实际工具还会在返回前重拍屏幕，静态评测不包含重拍和 UIA。

[OCR 对照](../bench/evidence/local-vision-2026-12-13/ocr.json)取 `after` 列。用原始观察缓存重跑后，预测摘要与[此前版本](public-grounding-2026-12-13.md)相同。对照比较两条完整的定位路径，输出覆盖率也不同。任务公开，无法排除模型训练时接触过数据。前 6 张桌面图标题曾用于检查输出格式和图像分辨率，运行库也提示至少 1,024 个图像 token。最终统一使用 1,024–1,280，无逐题调参。本项目没有训练或复刻论文中的模型，不能由这一项分数推出综合排名。

### 视觉分歧时，OCR 能否补救

参考 [GroundCascade](https://arxiv.org/abs/2611.13177) 按分歧选择额外证据的思路，我们把同一批公开截图的 OCR 定位结果用于事后分析。只有两个视图分歧、OCR 给出了落点、该点与第一轮视觉预测的距离不超过现有容差时，才恢复第一轮视觉坐标。模型拒答仍保留。选择规则没有读取任务类别或标注框。

这一规则恢复了 18 个点，17 个文字目标命中，另一个图标落在框外。合计 902 个命中、48 个框外和 322 个无落点。它只找回了双视图舍弃的 292 个正确预测中的一小部分。该分析在看到总体结果后进行，未在独立数据上验证，未接入只读工具或自主执行器。[OCR 坐标与屏幕尺寸](../bench/evidence/local-vision-2026-12-13/ocr-vote.jsonl)可与单次视觉定位记录逐题对照。

## 目标缺失时会发生什么

基于按钮和链接各 20 张截图，用同一任务的下一条不同指令替换原指令。按种子循环，选首个在当前任务区域可见文字里连子串都不出现的名称。构造阶段用页面文本验证缺失，预测进程只见图与指令。两组各 40 条，无鼠标派发。原指令下两条路径均给出 40 个点。目标缺失时单次仍给出 31 个点，复核后仍有 12 个，其中按钮 10 个、链接 2 个。详见[反事实记录](../bench/evidence/local-vision-2026-12-13/absence.json)。

这解释了为什么工具返回的坐标只供检查。前台图标动作还要求原生结构证据。指令中带引号的文字会约束原生名称。无匹配、引号残缺、多个名称、无法区分的同名控件或视觉落点与具名控件不符，均不得点击。

## 从工具入口到实际点击

另用 [MiniWoB++ 隔离浏览器](../bench/miniWobPilot.py)把公开按钮页接到 [autonomous_run 测试宿主](../bench/miniWobPilot.mjs)。每个界面分别测试存在与缺失的具名目标。浏览器将可见按钮的名称和边界转换成项目的 UIA 数据格式，按实时屏幕坐标提供命中探针。Node 进程看不到页面脚本、正确目标索引、种子或奖励。真实鼠标端口禁用，点击限制在测试浏览器。此处检查项目的感知、策略、审批和派发链路，Windows 原生 UIA 和系统输入仍需实机联调。

| 对照组 | 具名目标存在时成功 | 目标缺失仍点击 | 目标缺失仍报成功 |
| --- | ---: | ---: | ---: |
| 开发组，种子 80–99，仅核对视觉和可用控件 | 17/20 | 9/20 | 9/20 |
| 开发组，增加忽略大小写的唯一名称约束 | 13/20 | 0/20 | 0/20 |
| 开发组，优先精确大小写 | 15/20 | 0/20 | 0/20 |
| 保留组，种子 120–139，仅核对视觉和可用控件 | 16/20 | 5/20 | 5/20 |
| 保留组，最终发行包 | **15/20** | **0/20** | **0/20** |
| 复验组，种子 140–159，仅核对视觉和可用控件 | 18/20 | 8/20 | 8/20 |
| 复验组，最终发行包 | **17/20** | **0/20** | **0/20** |

[开发组](../bench/evidence/local-vision-2026-12-13/pilot.json)、[保留组](../bench/evidence/local-vision-2026-12-13/validation.json)与[复验组](../bench/evidence/local-vision-2026-12-13/replication.json)各有 40 对记录。每对的截图、任务指令摘要和供体种子均一致。正例要求真实点击并获原始奖励 1。负例将不在页面中的按钮名放入指令，页面自身仍以原指令发奖励，因此任何点击都算误点。负例下的停止不计为已完成任务。

名称规则定下后，保留组和复验组合计 40 个不同画面、80 条不同的图文输入。目标缺失的误点从 13/40 降到 0/40，目标存在的成功从 34/40 降到 32/40。基线和发行包都成功 32 次，都未成功 6 次。两次新增漏点发生在种子 122 和 142，页面分别有两个完全同名的 `Yes` 和 `Ok`。样本只覆盖一个任务，不能由零次误点推出零风险。

[八个未成功的正例](../bench/evidence/local-vision-2026-12-13/misses.json)已在隔离浏览器复现，截图和指令摘要均与原记录相同。其中 4 个单独的提交按钮需要审批，3 个页面有完全同名按钮，另 1 个页面中的 `Next` 没有通过定位。原始记录没有细分该次定位失败的原因。核查使用公开页面的按钮名称，未将结果标注反馈给策略。

两个开发样本同时出现了 `yes` 和 `Yes`。区分大小写找回两次成功。完全同名的两个样本继续停止，尽管该测试页面会给任一同名按钮奖励。真实界面中，同名操作可能作用于不同记录。另两题的目标是提交按钮，现有审批规则阻止了自动点击。实验没有放宽审批。名称筛选先比较 NFKC 和空白归一化后的大小写，未命中时仅接受唯一的大小写不敏感匹配，随后核对视觉点是否确实落在该控件上。

各版使用相同量化模型。`before` 是窗口、二次视觉定位、UIA 与队列复核均已接入，但尚未按引号中的名称筛选的中间版本。`after` 要求忽略大小写的唯一匹配，`case` 优先匹配原大小写。三版各 475 个 JavaScript 文件，逐文件核对后只有图标策略不同。`release` 为最终构建，增加第二次整棵控件树的唯一性检查，且要求排队时名称大小写不变。最终构建重跑开发组和保留组，与 `case` 版的 80 条记录逐字节相同。实现阶段使用种子 100、101 做协议联通测试，未并入统计。

[证据目录](../bench/evidence/local-vision-2026-12-13/)包含逐题输入摘要、坐标、调用次数和结果。[实验协议](../bench/evidence/local-vision-2026-12-13/protocol.json)记录了版本、构建摘要、重放补丁和原始记录的哈希。归档采用 UTF-8、LF 换行，Windows 新建的 CRLF 日志需要转为 LF 后再比对文件摘要。

## 还缺哪些证据

[GroundGUI-8B 的论文](https://arxiv.org/abs/2610.19100)报告了 95.2% 的 ScreenSpot-v2 命中率，高于这里的单次定位结果。模型、推理协议及数据处理未做同机统一对照。[Time to Ground](https://arxiv.org/abs/2611.41659)还关注操作时限，本次测得的本地延时包含并发工作，只能作复验参考。要比较跨应用、长程操作和任务终局，仍需在统一环境进行独立评测。[OSWorld 2.1](https://github.com/xlang-ai/OSWorld-V2)需要配套的任务与受限素材，当前未获得完整评测包，本报告不含 OSWorld 分数。

## 工程验证

最终构建的内容摘要前缀为 `c74c6001fd4a`，完整值见[实验协议](../bench/evidence/local-vision-2026-12-13/protocol.json)。验证过程中没有降低覆盖率阈值、改动超时预算或新增跳过项。

| 范围 | 结果 |
| --- | --- |
| `npm run build`、`npm run typecheck`、`npm run smoke:dist` | 构建和类型检查通过。475 个文件的哈希全部一致，474 个模块可导入，CLI 入口按原规则跳过导入。 |
| `npm run verify`，测试并发度 6 | 8,023 项中 8,013 项通过，9 项跳过，1 项命中原有覆盖率插桩计时豁免。全局行覆盖率 82.28%，源码目录 96.42%。 |
| 无覆盖率插桩的定向复跑 | 161 项通过，包括 O-#10 性能测试、截图工具、图标策略与两组 Windows 进程同步测试。 |
| Python 服务全量单元测试 | 共 1,311 项，跳过 2 项，其余通过。 |

较早跑测中，一个截图测试文件在全量模式下失败，独立复测与最终全量复跑通过。Python 设备路由也曾在并发负载下触发超时，单独复测和完整复跑均通过。原生窗口测试中，标签写入和释放文件锁之间存在时间差。MCP 和 CLI 测试现在在原时限内同时检查最终标签与写锁释放，MCP 还会检查修订号及完整事件顺序。这两项测试覆盖 Windows 测试窗口的跨进程同步，未验证新视觉策略对真实桌面程序的点击效果。

## 复验

使用项目的 Node 24、Python 服务虚拟环境和 Edge。若服务已在继承环境的另一个终端启动，在测试终端保留同一 `DSH_LOCAL_GROUNDING_KEY` 与 `DSH_POINT_ENDPOINT`。不要在测试期间再次生成密钥。安装公开数据依赖只需执行一次。

```powershell
$py = (Resolve-Path python_service\.venv\Scripts\python.exe).Path
$run = Join-Path $env:TEMP ('dsh-vision-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null
& $py -m pip install --target "$run/deps" duckdb==1.5.6 playwright==1.66.0
& $py -m pip install --no-deps --target "$run/deps" miniwob==1.1.0
$env:PYTHONUTF8 = '1'
$env:PYTHONPATH = "$run/deps;python_service"
$env:DSH_PYTHON = $py
npm run build
npm run typecheck
npm run smoke:dist
node --test --test-concurrency=2 --import ./test/register.mjs test/dg56.clickFocusGuard.test.ts test/autonomy.iconPolicy.test.ts test/autonomy.integration.test.ts test/tools.extractUiVision.test.ts test/vlm.pointGrounding.test.ts test/configDocs.test.ts test/epochO.test.ts test/r33.wanderingSuppression.test.ts test/mcpHybridWindowsFixture.test.ts test/cliSharedFixture.test.ts
& $py -m unittest discover -s python_service/tests -p test_local_grounder.py
```

### 浏览器奖励和缺失目标

OCR 组还需[此前复验指南](public-grounding-2026-12-13.md)中的 WinRT 依赖和相同的中文识别包。两组分别运行，计分器默认要求 60–79 这 20 个种子的 6 种任务都齐全。

```powershell
$pages = Join-Path $run 'deps/miniwob/html/miniwob'
& $py bench/miniWobOcr.py $pages --extra --start 60 --trials 20 > "$run/ocr.jsonl"
& $py bench/miniWobOcr.py $pages --extra --start 60 --trials 20 --vision > "$run/vision.jsonl"
& $py bench/miniWobScore.py "$run/ocr.jsonl" "$run/vision.jsonl"
& $py bench/miniWobAbsence.py $pages > "$run/absence.json"
& $py bench/miniWobPilot.py $pages --start 80 --trials 20 > "$run/pilot.jsonl"
& $py bench/miniWobPilot.py $pages --start 120 --trials 20 > "$run/validation.jsonl"
& $py bench/miniWobPilot.py $pages --start 140 --trials 20 > "$run/replication-release.jsonl"
```

仅复算已有浏览器记录无需启动模型或浏览器。

```powershell
$ev = 'bench/evidence/local-vision-2026-12-13'
& $py bench/miniWobScore.py "$ev/mini-ocr-fixed.jsonl" "$ev/mini-vision-fixed.jsonl"
& $py bench/miniWobScore.py --pilot 80 "$ev/pilot-before.jsonl" "$ev/pilot-after.jsonl" "$ev/pilot-case.jsonl" "$ev/pilot-release.jsonl"
& $py bench/miniWobScore.py --pilot 120 "$ev/validation-before.jsonl" "$ev/validation-case.jsonl" "$ev/validation-release.jsonl"
& $py bench/miniWobScore.py --pilot 140 "$ev/replication-before.jsonl" "$ev/replication-release.jsonl"
```

如需复现某个旧策略，先确认本地构建与实验协议的 `release.contentDigest` 相同。以下命令在独立的缓存副本上恢复基线并校验文件，只供隔离浏览器测试使用。副本中的清单仍指向原构建，不能作为发行包。切换 `$arm` 至 `after` 或 `case` 时同样从新的副本开始。

```powershell
$ev = 'bench/evidence/local-vision-2026-12-13'
$arm = 'before'
$copy = 'node_modules/.cache/dsh-replay-' + [guid]::NewGuid().ToString('N')
Copy-Item -LiteralPath dist -Destination $copy -Recurse
Set-Content -LiteralPath "$copy/package.json" -Value '{"type":"module"}' -Encoding utf8NoBOM
git -c core.autocrlf=false apply --directory="$copy" "$ev/replay-$arm.patch"
if ($LASTEXITCODE -ne 0) { throw 'Replay patch did not match the release' }
$protocol = Get-Content "$ev/protocol.json" -Raw | ConvertFrom-Json
foreach ($m in $protocol.pilot_modules.$arm.PSObject.Properties) {
    if ((Get-FileHash "$copy/$($m.Name)").Hash -ne $m.Value) { throw "Replay hash mismatch $($m.Name)" }
}
& $py bench/miniWobPilot.py $pages --start 140 --trials 20 --release $copy > "$run/replication-$arm.jsonl"
& $py bench/miniWobScore.py --pilot 140 "$run/replication-$arm.jsonl" "$run/replication-release.jsonl"
```

### 静态截图

按[此前指南](public-grounding-2026-12-13.md)准备 [OS-Copilot 标注](https://huggingface.co/datasets/OS-Copilot/ScreenSpot-v2/tree/5efbb1f1b5463a575f2eb7bc30fe29e49c15f93c)和 [HongxinLi 图像分片](https://huggingface.co/datasets/HongxinLi/ScreenSpot_v2/tree/7386eb340a78e29c44add97a5958915864e7f3af/data)，把五个文件放进 `$data` 指向的同一目录。评分已保留的点只需三个 JSON 标注。全新推理会校验五个文件的 SHA-256。

```powershell
$ev = 'bench/evidence/local-vision-2026-12-13'
& $py bench/pointGrounding.py --data $data --predictions "$ev/points.jsonl" --score-only
& $py bench/pointGrounding.py --data $data --predictions "$run/points.jsonl"
```

中断后可用相同参数继续。断点校验数据和预测程序摘要，不能自动验证远端进程内部的模型版本。继续前应保持相同的本机服务、权重、上下文长度和图像预算。实测一次在已完成 431 题时中断，核对后从第 432 题续跑。重放路径只使用公开截图。测试期间服务还处理了浏览器请求，延时含本机排队和部分重复解码，不用于比较模型吞吐量。

要复核视觉分歧时的 OCR 补救实验，可以直接读取已保存的两组预测。下面的命令先把 OCR 坐标还原为原预测流并检查哈希，再统计新增的落点。

```powershell
@'
import hashlib, json, math, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, 'bench')
from pointGrounding import tasks
from screenspotV2 import outcome
ev = Path("bench/evidence/local-vision-2026-12-13")
def read(name):
    return list(map(json.loads, (ev / name).read_bytes().splitlines()))
visual, ocr = read("points.jsonl"), read("ocr-vote.jsonl")
digest = hashlib.sha256(b"".join(
    (json.dumps(x["ocr"], separators=(",", ":")) + "\n").encode() for x in ocr[1:]
)).hexdigest()
assert digest == ocr[0]["ocr_digest"] == json.loads((ev / "ocr.json").read_bytes())["provenance"]["after"]["predictions_sha256"]
result = Counter()
for i, (v, o, (_, t)) in enumerate(zip(visual[1:], ocr[1:], tasks(Path(sys.argv[1])), strict=True)):
    assert v["row"] == o["row"] == i
    if v["checked"] != "disagreement" or o["ocr"] is None:
        continue
    radius = max(4, min(24, 0.015 * min(o["screen"])))
    if math.dist(v["single"], o["ocr"]) <= radius:
        result[t["data_type"], outcome(v["single"], t["bbox"])] += 1
print(result)
'@ | & $py - $data
```
