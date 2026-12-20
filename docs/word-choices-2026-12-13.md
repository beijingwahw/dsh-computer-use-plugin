# 从英文词义选择到点击前复查

2026 年 12 月 13 日，发行构建 `5cfe53555c46`，主实验构建 `12d048cbc591`。在未改动的 MiniWoB++ 英文近义选词任务中，打开语义选择后，100 个配对样本里的满分数由 0 增至 51。另 49 个样本没有点击。固定代码与词库后，用最终 npm 包在另一批 100 个布局上复验，关闭时完成 0 个，开启时完成 63 个。单独测试短暂重绘恢复时，受控页面有改善，原版长表单结果有升有降。两个选项独立，**默认都关闭**。

## 在宿主中使用

沿用[具名控件配置](native-goal-2026-12-13.md)，启用 `autonomyEnabled`、`autonomyNativeControl`、`autonomyUiaPerception` 和 `autonomyW1Exec`。再按需要开启下列选项。

| 宿主选项 | 作用 |
| --- | --- |
| `autonomyNativeWordChoices` | 只在用户明确要求选英文同义词或相近词时，允许把单词解析成当前复选框的名称 |
| `autonomyNativeReobserve` | 允许具名选项在提出点击前，针对特定的画面变化做一次有时限的复查 |

先从 `list_windows` 取得主屏当前非模态前台窗口的 `window_id`，替换下方的编号。假设页面显示 `quick`、`big`、`orange` 三个选项和 `Next` 按钮。可向 `autonomous_run` 发送以下请求。

```json
{
  "goal": "请选中与「fast」和「large」同义的英文单词，然后点击「Next」。",
  "windowId": "win32:12345",
  "native_goal": "preview"
}
```

预览只读。目标顺序为 `quick`、`big` 和 `Next`，已勾选的目标只观察。查看 `state_anchor.steps[].word_match` 可以知道请求词、关系、是否用到名词词形和是否有向量佐证。例如第一项的证据如下。

```json
{
  "requested": "fast",
  "relation": "synset",
  "noun_inflection": false,
  "vector_corroborated": true
}
```

确认目标后可用相同指令将 `native_goal` 改为 `"execute"`。工具重新规划，仍受宿主的步数、时间、风险和审批限制。不要同时传入 `success_criteria`。提交按钮必须明确给出原名。页面文字无法添加动作，预览也不会授权执行。

- `Select synonyms of fast and click Next.` 要求同词、可还原的词形或同一同义词集。
- `Select words similar to fast, large and click Next.` 和“选择与 fast、large 意思相近的英文单词，再点击Next”允许更宽的词义关系，包括有证据的上下位关系。宽模式可能把相关词当成相近词，尤其要检查预览。
- `Check fast` 继续按名称精确查找。词义功能仅接受 1 至 16 个英文词和至多 32 个可见复选框，词和选项均须为 2 至 32 个 ASCII 字母。中文支持的是指令语法。没有中文词库、短语翻译、任意图标推断或跨窗口规划。

## 哪些研究改变了实现

| 研究线索 | 具体实现和限制 |
| --- | --- |
| [Do GUI Grounders Truly Understand UI Elements?，EACL Findings 2026](https://aclanthology.org/2026.findings-eacl.144/) 研究同一控件的不同描述如何影响定位 | 将用户描述、控件原名、点击位置分开记录。只有显式词义请求进入词义解析，保留原名对照 |
| [Semantic Specialization，TACL 2017](https://aclanthology.org/Q17-1022/) 使用同义和反义约束，[SimLex-999](https://aclanthology.org/J15-4004/) 区分相关与相似 | 先要求词典关系，再用词向量过滤候选。反义证据可以否决匹配。两个模式分别诊断 |
| [When to Look Again，12 月 7 日预印本](https://arxiv.org/abs/2612.12163) 研究何时需要新观察 | 保留逐步检查。仅在满足局部条件时追加两次整帧观察。这里使用确定性规则，未训练论文中的模型 |
| [ClickWise，12 月预印本](https://arxiv.org/abs/2612.11116) 区分控件可见性与可操作性，[Temporal UI State Inconsistency，预印本](https://arxiv.org/abs/2604.18860) 讨论检查和执行之间的状态变化 | 复查画面、控件树、命中身份与窗口一致性，保留派发前检查。专门测试透明遮挡、禁用和晚到的遮挡 |

### 为什么不会按屏幕顺序猜一个答案

[词义解析器](../src/autonomy/wordChoices.ts)把请求词和可见复选框构成二分图。先找出覆盖全部请求词的一对一匹配，再依次去掉已选的每条边重新求解。任意一次仍有完整匹配就停止。例如 `happy` 在 `glad` 和 `joyful` 之间有歧义，同时要求 `happy, glad` 时可以全局消歧。唯一性只对当前词图成立，多义词在上下文中的真实含义仍可能不同。

[规划器](../src/autonomy/nativeGoal.ts)把唯一匹配转换为原名和目标状态。存在禁用项、混入单选按钮、大小写重复、选项状态未知、置信度不足、未要求的已选项、风险词或不完整映射时，拒绝词义计划。执行时继续核对表单成员和目标。发生变化可能在中途停止，已经发生的点击不会自动回滚。

[离线构建脚本](../scripts/build_word_choices.py)使用 [Open English Wordnet 2025](https://en-word.net/downloads) 与固定版本的 [potion-base-8M](https://huggingface.co/minishlab/potion-base-8M/tree/bf8b056651a2c21b8d2565580b8569da283cab23)。只使用完整词的向量。两词有向量时，同义、相似和形容词簇的余弦门槛为 0.25，直接相关关系为 0.40。两跳上下位和跨义项的共享词关系必须有向量支持，门槛各为 0.60 和 0.55。向量无法单独生成候选。

压缩索引为 2,257,786 字节，含 404,087 对词（含否决记录）和 47,321 条名词词形。相同输入独立构建两次，压缩结果逐字节相同。运行时首次使用才解压，设有解压上限并核验原文 SHA-256。实际 npm 包的临时副本中，缺失或损坏的索引会阻止语义路径，按原名勾选仍可用。发布物包含[来源与许可证](../knowledge/word-choices/NOTICE.txt)，执行时无在线模型请求。

### 哪些画面变化允许复查

[复查逻辑](../src/autonomy/nativeReobserve.ts)仅用于预检过的原生计划和确需点击的低风险复选框、单选按钮。按钮、已正确的选项和已发出的点击不走恢复分支。

1. 在提出点击前，如果原有落点附近的分块比较发现变化，检查作用域、尺寸、整份归一化控件树和原计划所有落点。变化帧中，每个计划落点中心 9 × 9 像素的联合摘要必须未变。
2. 复核当前点命中的名称、类型、可用性和控件树。等待 60 毫秒取一帧，再等待 60 毫秒取一帧。两帧完整截图摘要都必须等于初始帧，每次都重查控件树和命中。
3. 进入检查须至少剩余 1,800 毫秒，复查从本步计时起须在 1,200 毫秒内通过。仍使用原始基准做派发检查，期间任何冲突都不能凭旧证据点击。没有自动重发点击。两次采样之间和最后检查之后仍可能发生变化。

## 配对证据

浏览器使用无头 Edge 和离线页面，输入为原始 `core.getUtterance()`、320 × 320 画面、无障碍树投影和独立命中探针。规划器看不到任务编号、隐藏答案或页面奖励。每对核查同一浏览器版本、初始截图哈希和指令。页面完成且原始奖励恰为 1 才计满分。点击由隔离浏览器执行，未操作用户桌面。只在离线测试宿主中允许合成表单的提交，审批对照除外。

### 词义选择

| 原版 MiniWoB++ 测试集 | 关闭词义选择 | 开启词义选择 |
| --- | ---: | ---: |
| `click-checkboxes-soft`，1100 至 1199 | 0/100 | **51/100** |
| 发行包追加复验，`click-checkboxes-soft`，1500 至 1599 | 0/100 | **63/100** |
| 普通按钮、复选框、单选按钮，各 10 个布局 | 30/30 | 30/30 |
| 旧版未完成的探索样本，500 至 519 和 880 至 889 | 0/30 | 17/30 |

首批 100 对中的 51 个满分样本共点击 175 次，其余 49 个样本无输入，没有把未完成任务报告为成功。三类普通对照的点击坐标完全相同。另取前 15 个样本仅允许低风险动作，9 个按相同前缀完成选词并在提交前返回 `ACTION_REQUIRED`，6 个更早停止，未发生提交。此组只验证审批边界。

[主结果](../bench/evidence/word-choices-2026-12-13/results.json)的七组共 305 条记录。首次试验和最终构建在同一批输入上复测，点击位置、回执状态、页面终态和原始奖励均一致，只计一次。旧版 30 个样本用于发现问题，不并入新样本。这里限定在英文选词，不能据此推算跨软件桌面任务成功率。

事后按请求词数分组，从 1 至 5 个词依次完成 19/26、10/18、8/18、9/23 和 5/15。100 张初始截图各不相同，有 98 条不同指令。125 个不同请求词中有 66 个也出现在旧的探索样本中。包含至少一个此前未见请求词的 74 个样本完成 34 个，其余 26 个完成 17 个。这里的“未见”只比较请求词的英文小写拼写与 30 个探索样本，不涉及词库或向量模型训练集。多词任务仍有明显缺口，词汇和难度同时变化，无法从该分组确定原因。

发行构建重跑首批 100 个开启样本，所有输入、点击、状态和得分一致。最终包追加的 100 对有 100 张不同的初始截图，与首批和探索样本均无截图重合。63 个满分样本共点击 203 次，其余 37 个未点击，没有错误成功。按 1 至 5 个请求词分组，分别完成 22/29、16/20、15/21、9/17 和 1/13。两批都是同一任务的不同布局，分数差异不能解释为又一次升级。合计 200 对中，关闭时 0 个满分，开启时 114 个。单词样本合计 41/55，五词样本仅 6/28。

[SimLex 诊断](../bench/evidence/word-choices-2026-12-13/simlex.json)将每对词的第二个词作为唯一可选项，按人工相似度分组。初期统计参与阈值选择，以下属于诊断数据。接受数既不代表相关系数，也无法衡量在多候选下选对的概率。

| 人工分数 | 词对数 | 同义模式接受 | 相近模式接受 |
| --- | ---: | ---: | ---: |
| [0, 2) | 217 | 0 | 0 |
| [2, 4) | 223 | 0 | 3 |
| [4, 6) | 235 | 4 | 10 |
| [6, 8) | 204 | 16 | 41 |
| [8, 10] | 120 | 34 | 82 |

### 短暂重绘恢复

[动态试验结果](../bench/evidence/word-choices-2026-12-13/temporal.json)分开记录受控页面和未修改的长表单。两组都关闭词义选择。

| 场景 | 关闭复查 | 开启复查 |
| --- | ---: | ---: |
| 受控页面，干净画面，完成数 | 16/16 | 16/16 |
| 受控页面，边缘短暂重绘，完成数 | 0/16 | **16/16** |
| 受控页面，8 类冲突，发生点击的样本数 | 0/128 | 0/128 |
| 原版 `click-checkboxes-large`，历史样本 700 至 729，满分数 | 28/30 | 30/30 |
| 同任务，新增样本 1300 至 1314，满分数 | **15/15** | 14/15 |

受控实验的 16 个布局交替使用复选框与单选按钮。第二次截图时，在中心右方 7 个 CSS 像素处显示 1 × 1 CSS 像素的标记，浏览器实际渲染截图。8 类冲突分别为中心变化、持续变化、反复变化、透明遮挡、身份更换、禁用、相邻控件变化、恢复时才出现遮挡。两组均未记录错误成功或重复点击。该实验验证的是预先设定的变化模式。最终包另在 1200 和 1201 两个布局上完成全部 4 个正常或边缘短暂变化样本，16 个冲突样本均未输入。

原版长表单里，721 和 724 由未完成变为满分，1309 由满分变为点击 1 次后停止。三项失败的已执行点击都与对应满分轨迹的前缀相同。首轮没有保存逐帧证据，无法把差异直接归因于恢复逻辑。随后仅针对这 3 个布局，交换两次运行的开关顺序并[保存观察摘要](../bench/evidence/word-choices-2026-12-13/long-trace.jsonl)。关闭时 6/6，开启时 5/6。1309 均完成，724 有一次在第 5 次点击后停止，之后 6 帧的摘要顺序为 A、A、A、B、A、A，期间控件树摘要相同。摘要无法说明具体哪个像素发生了变化。复跑单列，没有替换首轮结果。**现有证据不足以证明长表单整体受益。**

## 复查与复跑

[协议与 SHA-256 清单](../bench/evidence/word-choices-2026-12-13/protocol.json)包括构建、输入、原版页面、源码、原始记录和差异补丁。[验证记录](../bench/evidence/word-choices-2026-12-13/validation.json)列出构建、打包与回归结果。以下命令从仓库根目录运行，前两项评分仅用 Python 标准库。请保留相邻的上一版证据目录供历史对照使用。

```powershell
$py = (Resolve-Path python_service/.venv/Scripts/python.exe).Path
$ev = 'bench/evidence/word-choices-2026-12-13'
& $py bench/wordChoiceScore.py $ev
& $py bench/nativeReobservePilot.py --score $ev
```

本次使用 Windows x64、Node 24.21.0、Python 3.14.8、Edge 159.0.4402.55、Playwright 1.66.0 和 MiniWoB++ 1.1.0。复跑须安装仓库依赖和上述浏览器测试依赖。重新运行会得到新的耗时、观察顺序和可能不同的成绩。以下命令输出 JSON 或 JSONL 到终端，避免覆盖已有记录。

```powershell
$env:DSH_PYTHON = $py
npm run build
npm run smoke:dist
npm run verify:pack
$pkg = & $py -c "import importlib.util,pathlib; print(pathlib.Path(importlib.util.find_spec('miniwob').origin).parent)"
$pages = Join-Path $pkg 'html/miniwob'
& $py bench/nativeGoalPilot.py $pages --start 1100 --count 100 --fixture-submit --tasks click-checkboxes-soft
& $py bench/nativeGoalPilot.py $pages --start 1100 --count 100 --fixture-submit --word-choices --tasks click-checkboxes-soft
& $py bench/nativeGoalPilot.py $pages --start 1100 --count 15 --word-choices --tasks click-checkboxes-soft
& $py bench/nativeReobservePilot.py
& $py bench/nativeReobservePilot.py --reobserve
& $py bench/nativeGoalPilot.py $pages --start 1300 --count 15 --fixture-submit --tasks click-checkboxes-large
& $py bench/nativeGoalPilot.py $pages --start 1300 --count 15 --fixture-submit --reobserve --tasks click-checkboxes-large
& $py bench/nativeDriftTrace.py $pages
```

复跑发行包追加样本时，将前两条选词命令改为 `--start 1500 --count 100`，用 `--release` 指向已解包且可解析项目依赖的 `dist`。动态追加样本用 `--pilot --reobserve`。旧长表单范围用 `--start 700 --count 30`。其他词义组按协议的 `word_arms` 字段替换任务、起点、数量和两个开关。主实验构建中有两个旧版测试留下的临时 JS 文件。已将它们移出 `dist` 并排除临时测试源码。其余 477 个 JS 文件与发行构建逐字节相同。若需核对历史发行物，将当前 `dist` 和所需适配器复制到空临时目录。在临时目录中用 `git -c core.autocrlf=false apply` 先应用 `packaged-to-12d048cbc591.patch` 还原主实验构建，随后按需应用一份 `release-to-*.patch`。复原更早的 `c15c1dcda4dd` 适配器另用 `providers-to-c15c1dcda4dd.patch`。分别核对清单摘要和各模块 SHA-256，不要将反向补丁应用于工作目录。

打包范围限定为编译模块、清单、词库、许可、插件描述和 Python 运行源码等必需文件，去掉了本地探测截图、日志、报告、测试和安装元数据。`npm run verify:pack` 在临时目录实际打包并核对文件名、成员类型和所有字节。可运行 `python scripts/verify_package.py <包路径>` 核对已有包与当前检出内容。归档结果来自本地构建，未发布到注册表。

重建索引须有 NumPy、[原版 Wordnet 压缩包](https://en-word.net/downloads/english-wordnet-2025.zip)和上述固定版本模型的 `tokenizer.json`、`model.safetensors`。诊断需从 [SimLex-999 原始压缩包](https://fh295.github.io/SimLex-999.zip)提取文本并保留原始换行。假设输入存放在 `inputs` 下，可运行以下命令。

```powershell
& $py scripts/build_word_choices.py inputs/english-wordnet-2025.zip inputs/potion-base-8M "$env:TEMP/word-choices-rebuilt.tsv.gz"
node bench/wordChoiceSimLex.mjs inputs/SimLex-999.txt
```

跨平台核对优先比较解压后内容的 SHA-256，压缩库版本可能影响压缩结果。
