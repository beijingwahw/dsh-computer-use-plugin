# 全图上下文复核与桌面定位评测

2026 年 12 月 13 日，Windows 11、RTX 4060 Laptop 8 GB、Node 24.21.0。沿用[上一版安装步骤](local-vision-2026-12-13.md#如何启用)、UI-Venus 1.5 2B Q5_K_M、Vulkan 和固定图像预算。没有调整权重，也没有向云端模型发送截图。

## 什么时候值得多看一次

[上次 ScreenSpot-v2 评测](../bench/evidence/local-vision-2026-12-13/screenspot.json)中，双视图检查拦住了 48 个错误预测，也丢掉了 292 个正确预测。局部裁图可能切掉区分两个相似按钮所需的窗口标题、面板或邻居。

[MVP](https://arxiv.org/abs/2512.08529)研究了改变视图会带来的预测波动。[GroundCascade](https://arxiv.org/abs/2611.13177)在多次定位不一致时再引入补充模型。本次尝试在同一个 2B 模型上保留全图，改变目标在图像中的相对位置。它能检查位置稳定性，但两次回答仍然可能同时出错。[Confidently Wrong](https://arxiv.org/abs/2612.07265)和 [ClickWise](https://arxiv.org/abs/2612.11116)讨论的误接受风险也是本次单列拒答题的原因。

[定位客户端](../src/vlm/pointGrounding.ts)保持原来的前两次请求。若两次坐标相距超过短边的 1.5%（限制在 4–24 像素），可再请求一次。把原图放在灰色画布右上角，左侧和下方各补对应边长的八分之一，像素数向上取整。位置固定，图上没有预测标记，三次请求使用同一条指令。第三次落在补边上或与第一次相距超过原容差时停止。确认成功只返回第一次的坐标。拒答、异常、超时和取消一律停止，请求共用一个超时预算。

### 如何调用

[只读工具](../src/tools/extractUiVision.ts)默认保留双视图检查。已配置本机服务后，可这样开启额外复核。

```json
{"target":"工具栏中靠近标题的放大镜","contextCheck":true}
```

返回的 `state_anchor.evidence` 为 `two-views` 或 `context-agreement`。后者表示局部裁图曾有分歧。两种结果都要通过返回前的局部画面复拍。只读工具没有点击权限。

[自主策略](../src/autonomy/iconPolicy.ts)默认禁用该分支。需要在宿主配置中另行设置 `autonomyIconContextCheck: true`。任务文字或只读工具参数都无法修改这个开关。开启后仅在目标含一个带引号的明确名称、窗口内原生按钮或标签页有唯一精确匹配时允许第三视图。例如 `CLICK ICON: 工具栏的“搜索”按钮`。精确比较先统一 NFKC 和空白，再保留大小写。没有引号或只有不区分大小写的匹配时，仍需原先两次定位一致。无匹配或同名歧义时停止。无论哪种情况，候选都必须通过坐标命中、再次读取原生控件树、局部像素、审批和输入队列内的最终检查。第三张图仅在已经裁出的窗口图基础上生成，不会额外读取窗口外像素。

## OSWorld-G 原始指令全量评测

采用 [OSWorld-G，NeurIPS 2025 Spotlight](https://osworld-grounding.github.io/) 的[固定版本](https://github.com/xlang-ai/OSWorld-G/tree/daa6bd8e0e629f0917ad2984df930bf0bd967540/benchmark)。本机已有的 [MMInstruction 分片](https://huggingface.co/datasets/MMInstruction/OSWorld-G/tree/e387cfda6fbc69a98034decb2f6f52552883d3cc)只有 510 条可见目标，且把多边形压缩到了外接框。本次只从分片复用图片字节，补齐缺失的一张，并比对官方 Git 树的全部 251 个图片对象。计分直接读官方原始 JSON 的 470 个矩形、40 个多边形和 54 个拒答样本。未用精炼指令替换原始指令。

第三视图的偏移、容差和启用条件在正式计分前确定。运行时只给模型图片与自然语言指令。评测进程保留每题的模型响应，在请求体摘要一致的条件下，分别重放单次定位和双视图复核。三种策略共用相同的首轮以及可用的第二轮输出。推理总数按实际请求计，不把重放作为新的模型采样。

### 保留上下文的收益和代价

| 策略 | 可见目标命中 | 可见目标框外 | 可见目标未给点 | 拒答题仍给点 | 拒答题未给点 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 单次 | 298 | 209 | 3 | 52 | 2 |
| 双视图 | 237 | 80 | 193 | 31 | 23 |
| 分歧时增加保留上下文的视图 | 269 | 113 | 128 | 38 | 16 |

第三视图从 189 个可见目标分歧中恢复了 65 个点，其中 32 个命中、33 个框外。双视图已给出的落点均未改变。另有 20 条拒答题发生分歧，补查后有 7 条给出了原本被拦下的坐标。模型主动给出拒答标志的只有 3 条，其余 13 条未给点来自视图分歧。这是本次保留默认关闭策略的原因。

在可见目标上，仅统计已给出坐标的样本，双视图正确率为 237/317（74.76%），加入第三视图为 269/382（70.42%）。若按每条拒答题没有输出坐标得 1 分、每条可见题落入目标得 1 分，三组分别为 300/564、260/564、285/564。未给点包括复核分歧，不等同于模型主动拒答。所有输入均完成推理，计分器拒绝把服务故障或非法响应当作正确拒答。

[官方分类](https://github.com/xlang-ai/OSWorld-G/blob/daa6bd8e0e629f0917ad2984df930bf0bd967540/benchmark/classification_result.json)允许同一道题有多个标签。下表只统计可见目标，不能把各行相加。

| 分类 | 样本 | 单次命中 | 双视图命中 | 第三视图策略命中 | 相比双视图增加的框外点 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 文字匹配 | 240 | 161 | 123 | 145 | 13 |
| 控件识别 | 306 | 192 | 167 | 179 | 20 |
| 布局理解 | 239 | 147 | 112 | 128 | 17 |
| 精细操作 | 132 | 61 | 45 | 56 | 5 |

全量共 1,332 次模型调用。5 题一次调用结束，350 题两次，209 题三次。中位耗时 1,269 毫秒，第 95 百分位 2,206 毫秒，含本机排队与其他测试负载，未计离线重放时间。原图裁剪前后的坐标投影、矩形和多边形计分与[上游评测代码](https://github.com/xlang-ai/OSWorld-G/blob/daa6bd8e0e629f0917ad2984df930bf0bd967540/evaluation/eval.py)对应。另用 OpenCV 检查多边形并独立复算三组统计，结果相同。

可查看[逐题输出](../bench/evidence/context-view-2026-12-13/osg.jsonl)、[汇总](../bench/evidence/context-view-2026-12-13/osg.json)、[推理程序](../bench/contextGrounding.mjs)和[计分程序](../bench/contextGroundingScore.py)。评测使用公开样本，无法排除上游训练数据重叠。OSWorld-G 是截图定位测试，无法据此判断完整 OSWorld 的应用操作成功率。

## ScreenSpot-v2 历史分歧样本复跑

从[冻结的 1,272 条记录](../bench/evidence/local-vision-2026-12-13/points.jsonl)中选出双视图空间分歧的全部 339 条，不按正确与否筛选。历史上被模型拒答的 1 条没有进入本组。为每条重新请求原图和局部图，仍有分歧时再请求保留上下文的视图。没有向模型提供历史落点。

| 范围 | 原分歧样本 | 恢复正确落点 | 恢复框外落点 | 仍未给点 |
| --- | ---: | ---: | ---: | ---: |
| 桌面 | 76 | 37 | 5 | 34 |
| 网页 | 89 | 40 | 4 | 45 |
| 手机 | 174 | 86 | 5 | 83 |
| **合计** | **339** | **163** | **14** | **162** |

339 条再次出现双视图分歧，其中 338 条首轮坐标完全相同。另一条为从零开始计数的第 374 行，首轮纵坐标相差 3 像素，新的判定仍未给点。177 个恢复的坐标都与历史首轮相同。按目标类别划分，文字目标恢复 117 个正确落点和 5 个错误落点，图标恢复 46 个正确落点和 9 个错误落点。

这批样本恢复的 177 个点中有 163 个命中，而 OSWorld-G 可见任务中恢复的 65 个点只有 32 个命中。前者只包含历史分歧样本，未从头重跑整个 ScreenSpot-v2。两者的目标类型、图像和指令分布不同。不能把历史结果与本次恢复数相加后当作一次全量新成绩。[重跑代码](../bench/contextReplay.py)、[逐题记录](../bench/evidence/context-view-2026-12-13/recovery.jsonl)与[分组计分](../bench/evidence/context-view-2026-12-13/recovery.json)均保留。

## 隔离浏览器里的真实奖励

采用 MiniWoB++ 1.1.0 和无头 Edge。沿用[上一轮固定视口和稳定性检查](local-vision-2026-12-13.md#浏览器实测)。旧构建为 `c74c6001fd4a`，第三视图候选构建为 `daab36702db0`，最终构建为 `3737320cacab`。旧版和候选版均已包含视觉定位与目标名称约束，不是 OCR 对照。所有测试都固定原始奖励规则。两次浏览器运行分别请求本机模型，不复用另一组答案。

### 只读定位工具和浏览器单击

每个任务使用种子 160–179，旧版默认配置和候选版 `contextCheck: true` 各运行 120 条。模型能看见任务描述与当前截图。工具输出坐标后，测试框架复查画面并在浏览器中点击至多一次。以下是两个构建各自的实际成功数。

| 任务 | 双视图 | 开启第三视图 |
| --- | ---: | ---: |
| 按钮 | 18 | 20 |
| 链接 | 20 | 20 |
| 标签页 | 16 | 13 |
| 关闭对话框 | 20 | 20 |
| 颜色 | 4 | 8 |
| 形状 | 14 | 14 |
| 合计 | 92/120 | 95/120 |

[逐题配对](../bench/evidence/context-view-2026-12-13/six.json)中有 114 对初始截图和指令完全一致，两组成功数分别为 88 和 93。有 8 对从失败转为成功，3 对从成功转为失败。相同输入中，原先因两个视图分歧而被拦下的 8 次操作在第三视图复核后实际发生，其中 7 次得到正奖励，1 次在形状任务种子 177 得到负奖励。旧版没有负奖励点击。其余任务结果变化还可能受浏览器动态画面影响。标签页成功变失败的 6 次中有 4 次被测试框架的画面变化检查拦截，1 次截图不稳定，1 次被工具返回前的复拍检查拦截。

### 从指令到两个顺序动作

[测试宿主](../bench/miniWobPilot.mjs)将公开任务指令中明确给出的两个按钮名称转为两个有序的 `CLICK ICON` 判据，一次调用 `autonomous_run`。它没有使用正确按钮编号、坐标、种子或奖励来制定动作。浏览器只提供截图、按页面可见按钮构造的 UIA 替身、实时命中探针和限制在当前任务区域的点击端口。每一步都需重新感知，整题至多两次实际点击。只有两次点击后页面终止且环境原始奖励为 1 才算成功。这能检验给定子目标的有序执行，尚未检验自由任务规划、跨应用工作流或 Windows 原生鼠标派发。

[首组种子 200–219](../bench/evidence/context-view-2026-12-13/sequence.json)中，双视图完成 7/20，候选版完成 17/20。20 对截图和指令摘要一致，原有的 7 次成功全部保留。旧版 5 题只点了一次，候选版没有只完成一步的情况。两个版本都没有错误报成成功。最终版增加宿主开关后，显式启用并重跑同一组，[20 条记录](../bench/evidence/context-view-2026-12-13/final-context.jsonl)与候选版逐字节一致。

[新种子 220–239](../bench/evidence/context-view-2026-12-13/ordered.json)使用旧版和显式开启复核的最终发行包，相同的 20 个画面中分别成功 13 次和 18 次。合并两组，双视图完整成功 20/40，最终版 35/40。增加的 15 次均有两次实际点击和环境正奖励。所有原本成功的任务都保留了成功。两组都没有负奖励或错误的成功报告。

**40 个布局只对应一条任务指令。** 这可以说明对位置变化的适应能力，不能当作 40 个不同工作流。[事后几何核查](../bench/evidence/context-view-2026-12-13/ordered-geometry.json)中，在新建的无头浏览器中按种子重建初始页面，并逐张核对截图和指令摘要。通过相同的按钮边界提取器和实时命中探针检查两个中心。最终版失败的 5 题恰好是两个按钮的矩形在控件中心重叠的 5 题，均未派发点击。该结果与现有的唯一命中要求一致，但日志没有证实模型在每一题都运行到了这一步。没有为这些案例放宽重叠检查。

[具名目标缺失测试](../bench/evidence/context-view-2026-12-13/absent.json)另用种子 240–259 运行 20 个不同页面。每个页面分别使用原指令及经页面文字检查确认目标缺失的指令。两版对存在的目标都成功 17/20，缺失目标都没有点击或宣称成功。此处有原生控件名称替身提供额外证据，不能把结果套用到只能看见像素的任务上。

## 如何读这些证据

[实验记录与版本摘要](../bench/evidence/context-view-2026-12-13/protocol.json)列出固定依赖、脚本以及不同构建间全部发生变化的模块。候选版用于首轮对照，双视图旧版与候选版只有三个 JS 模块不同。最终版相对候选版修改配置、主机接线及自主图标策略。启动器、图像内容和模型提示保持不变。只读定位与自动执行的选择规则不同，前者返回待检查的位置，后者必须再次确认原生控件。

### 工程验证

最终版通过构建、类型检查和 `npm run verify`。8,037 项测试中 8,027 项通过，9 项按原规则跳过，O-#10 在开启覆盖率插桩时命中项目已有的计时豁免。无覆盖率插桩的 175 项定向复测全部通过，包括 O-#10。全局行覆盖率 82.28%，源码目录 96.41%。Python 全量共 1,318 项，2 项跳过，其余通过。发行包 475 个文件哈希一致，474 个模块可导入，CLI 入口按原规则不参与导入。

## 复验命令

从仓库根目录使用 PowerShell 7。先按[安装指南](local-vision-2026-12-13.md)准备 Python 虚拟环境、本地模型和浏览器依赖。复算现有 OSWorld-G 记录只需要原始标注、分类文件和 Python 标准库。完整重新推理使用另一终端中的本地服务，并让当前终端继承相同的 `DSH_LOCAL_GROUNDING_KEY` 与 `DSH_POINT_ENDPOINT`。不应在模型服务启动后重新生成密钥。

```powershell
$py = (Resolve-Path python_service\.venv\Scripts\python.exe).Path
$ev = 'bench/evidence/context-view-2026-12-13'
$run = Join-Path $env:TEMP ('dsh-context-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null
$osg = Join-Path $run 'OSWorld-G'
git clone --filter=blob:none --sparse https://github.com/xlang-ai/OSWorld-G.git $osg
git -C $osg config core.autocrlf false
git -C $osg sparse-checkout set benchmark
git -C $osg checkout --detach daa6bd8e0e629f0917ad2984df930bf0bd967540
$osdata = Join-Path $osg 'benchmark'
& $py bench/contextGroundingScore.py --categories $osdata "$ev/osg.jsonl"
& $py bench/contextGroundingScore.py --browser "$ev/six-strict.jsonl" "$ev/six-context.jsonl"
& $py bench/contextGroundingScore.py --sequence "$ev/sequence-strict.jsonl" "$ev/sequence-context.jsonl"
& $py bench/contextGroundingScore.py --sequence --start 220 "$ev/ordered-strict.jsonl" "$ev/ordered-context.jsonl"
& $py bench/miniWobScore.py --pilot 240 "$ev/absent-strict.jsonl" "$ev/absent-context.jsonl"
```

新一轮推理前先构建并检查。对中断的推理可以再次运行同一条命令。不要混用不同权重、图像设置或后端版本的断点。脚本会核对数据、预测程序与已保存的记录，不能验证正在运行的本机推理进程内部使用了哪一份权重。

```powershell
npm run build
npm run smoke:dist
npm run typecheck
node --test --import ./test/register.mjs test/vlm.pointGrounding.test.ts test/autonomy.iconPolicy.test.ts test/tools.extractUiVision.test.ts
& $py -m unittest discover -s python_service/tests -p test_context_grounding.py
& $py bench/contextGrounding.py $osdata "$run/osg.jsonl"
& $py bench/contextGroundingScore.py --categories $osdata "$run/osg.jsonl"
```

### 复查 ScreenSpot-v2 的历史分歧

按[公开数据准备说明](public-grounding-2026-12-13.md)准备 ScreenSpot-v2。设置 `$data` 指向三个 JSON 和两个图像分片所在目录。安装 DuckDB 和 Python 服务依赖，并在 `PYTHONPATH` 中加入 `python_service` 及依赖目录。只复算附带的诊断记录时不需要启动模型。

```powershell
& $py bench/contextReplay.py $data "$ev/recovery.jsonl" --score-only
& $py bench/contextReplay.py $data "$run/recovery.jsonl"
```

### 复现浏览器对照

沿用[浏览器依赖安装步骤](local-vision-2026-12-13.md#复验)，并将 `$pages` 设为安装目录内的 `miniwob/html/miniwob`。在新的运行目录中，通过两个补丁之一从当前发行构建还原旧构建或候选构建。以下命令只修改独立缓存副本，并核对全部模块的文件哈希。

```powershell
$revision = 'c74c6001fd4a'  # 候选版为 daab36702db0
$copy = 'node_modules/.cache/context-replay-' + [guid]::NewGuid().ToString('N')
New-Item -ItemType Directory -Path $copy | Out-Null
Copy-Item -LiteralPath dist -Destination "$copy/dist" -Recurse
Set-Content -LiteralPath "$copy/package.json" -Value '{"type":"module"}' -Encoding utf8NoBOM
git -c core.autocrlf=false apply --directory="$copy" --include="$copy/dist/*" "$ev/release-to-$revision.patch"
if ($LASTEXITCODE -ne 0) { throw '构建不符' }
$manifest = Get-Content "$copy/dist/.manifest.json" -Raw | ConvertFrom-Json
if (!$manifest.contentDigest.StartsWith($revision)) { throw '版本不符' }
foreach ($file in $manifest.files) {
    if ((Get-FileHash "$copy/dist/$($file.path)").Hash -ne $file.sha256) { throw $file.path }
}
```

从旧构建副本与当前发行包运行下面的对照。六类单击原始数据使用候选版，最终版的只读工具和推理模块哈希与候选版相同。刻意不传 `--context` 时，新版也将保持双视图默认值。

```powershell
& $py bench/miniWobOcr.py $pages --vision --extra --start 160 --trials 20 --release "$copy/dist" > "$run/six-strict.jsonl"
& $py bench/miniWobOcr.py $pages --vision --extra --start 160 --trials 20 --context > "$run/six-context.jsonl"
& $py bench/contextGroundingScore.py --browser "$run/six-strict.jsonl" "$run/six-context.jsonl"
& $py bench/miniWobPilot.py $pages --sequence --start 220 --trials 20 --release "$copy/dist" > "$run/ordered-strict.jsonl"
& $py bench/miniWobPilot.py $pages --sequence --start 220 --trials 20 --context > "$run/ordered-context.jsonl"
& $py bench/contextGroundingScore.py --sequence --start 220 "$run/ordered-strict.jsonl" "$run/ordered-context.jsonl"
& $py bench/miniWobPilot.py $pages --start 240 --trials 20 --release "$copy/dist" > "$run/absent-strict.jsonl"
& $py bench/miniWobPilot.py $pages --start 240 --trials 20 --context > "$run/absent-context.jsonl"
& $py bench/miniWobScore.py --pilot 240 "$run/absent-strict.jsonl" "$run/absent-context.jsonl"
```

归档 JSON 与 JSONL 统一保存为 UTF-8、LF。Windows 新生成日志需将 CRLF 转换为 LF 后再核对文件哈希。重复运行的计时、动态截图和环境奖励可能不同。
