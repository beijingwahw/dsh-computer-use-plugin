# 网页表单的最少点击与提交前核对

2026-12-14 · 构建 `ba09435017fd` · [任务成绩](../bench/evidence/browser-choices-2026-12-14/summary.json) · [交替计时](../bench/evidence/browser-choices-2026-12-14/timing.json) · [故障对照](../bench/evidence/browser-choices-2026-12-14/controls.json) · [构建校验](../bench/evidence/browser-choices-2026-12-14/validation.json)

**本地结果**　在同一标签页交替运行的 32 对任务中，网页路径和原生适配器均为 32/32。网页路径在每一对中用时都更少，调用中位数为 837.5 毫秒，原生适配器为 1,836.5 毫秒。这是四类选择任务的本地计时。页面上完成选项修改与后端完成写入分别验证。

## 使用

当网页上已经勾选了部分内容，重复点击会把正确选项取消。宿主启用 `autonomyBrowserChoices: true` 后，可以把一组目标选择和末尾要点击的按钮写在一条指令中。执行器根据初始勾选状态计算需要操作的选项，保护其余复选框和单选组，并在每次点击后核对整个选择集合。

按[浏览器接入说明](browser-goal-2026-12-14.md)启用 `autonomyEnabled`，指定可信本地 Chromium 的 `autonomyBrowserEndpoint`、`autonomyBrowserTargetId` 和完整的 `autonomyBrowserPageUrl`。只对受信任的页面启用。先向 `autonomous_run` 请求只读预览。

```json
{
  "goal": "勾选「摘要」，取消勾选「广告」，选择单选项「每周」，然后点击「保存」按钮，然后确认状态「已保存」",
  "browser_goal": "preview"
}
```

若摘要已勾选、广告仍开启、当前频率为每天，预览给出 `change_indices: [1, 2]` 和 `required_clicks: 3`。序号从零开始，遵循指令顺序。选择每周时，浏览器会取消同组的每天，程序将这一变化纳入核对。若当前选择都正确，仍需一次按钮点击。预览不保留执行授权。检查预览后将 `browser_goal` 换成 `"execute"`，系统会重新观察、计算并逐步执行。

同样可以使用英文。

```json
{
  "goal": "Check \"Digest\", uncheck \"Ads\", select radio \"Weekly\", then click button \"Save\", then verify status \"Saved\".",
  "browser_goal": "execute"
}
```

- **明确指定各项**。支持 1 至 16 个具名选项，中文用全角逗号连接，英文用逗号和空格连接。可以混用勾选、取消勾选和选择单选项。每个标签只允许出现一次，每一组单选按钮最多选择一个。必须明确指定末尾按钮。可省略最后的页面状态要求。
- **指定完整集合**。当页面只有一类选项时，`Select Alpha, Beta and click Apply.` 要求选中这两项且没有其他项被选中。简写只接受英文字母、数字、下划线和连字符。已有额外选择时拒绝，不会隐式清除。只有一个单选组时可以选择其中一项，旧选择与目标冲突时请用明确的 `select radio` 语法。`Select nothing and click Apply.` 要求所有复选框已经清空，页面上若存在名为 nothing 的选项则拒绝该简写。
- **权限和预算**。新能力默认关闭。一次选择或末尾按钮点击分别进入已有的风险、时间和步骤检查。整条指令至少要求敏感级别，任何目标被识别为破坏性时整组提高到相应等级。已知剩余步骤不足时会在第一次修改前拒绝。读取失败、检测到变化或预算耗尽后不会自动重试或回滚，较早的选项可能已改变。
- **独立验证**。配置 [`autonomyBrowserStatePath` 或 `browserStateSource`](browser-state-2026-12-14.md) 后，状态计划必须与完整指令逐字匹配。每次点击前要求独立数据源仍处在初始状态，最终按钮点击后检查指定的持久化变化。即时保存每个选项的应用不适用于这种核验方式。只校验文件可能无法发现主库没有更新。

### 在本机体验

直接打开[中文示例页](browser-choices-demo.html)即可手动试验。页面不联网，保存仅更新页面提示，不连接数据库。若要接入插件，用宿主指定该页的完整 `file:` URL、隔离标签页及调试端点，选择上面的中文指令。保持所有选项与保存按钮可见，初始示例不配置独立数据源。页面右侧显示收到的事件，工具回执另行确认是否符合要求。

- 在“正常保存”下执行，预期依次取消广告、选择每周、点击保存。用“重置表单”恢复初始选择与提示。
- 选择“页面额外修改安全提醒”或“页面撤销广告选项变更”，两者都应在第一次选项点击后停止。前者中安全提醒已经被页面关闭，插件不会悄悄改回。
- 选择“保存后不更新提示”时，页面会收到保存事件，工具按缺少指定提示处理，不能自动重发。

使用本版安装包记录了[六次示例运行](../bench/evidence/browser-choices-2026-12-14/demo.json)。进一步遍历摘要、广告、频率和安全提醒的 [16 种初始组合](../bench/evidence/browser-choices-2026-12-14/matrix.json)，先预览再执行。16 次预览都没有触发事件，所需点击数与实际一致。执行时有 2 组仅点击保存，6 组点击两次，6 组点击三次，2 组点击四次。合计修改 24 次选项，点击 16 次保存，安全提醒始终保持其原值。

### 如何读回执

`state_anchor.browser_click.form` 中的 `requested` 是指令列出的项数，`required` 是初始状态下需要点击的选项数，不含最终按钮。`edits` 按执行顺序给出每次尝试的指令序号、事件与整组回读结果。最外层 `event` 只描述末尾按钮。

| 看到的字段 | 能确认什么 |
| --- | --- |
| `edits[i].event: "observed"` | 指定选项收到 DOM 点击，尚需查看 `verified` |
| `edits[i].verified: true` | 这一步之后的整组选项符合预期，且两次一致的取样间隔至少 100 毫秒 |
| `event: "not_sent"` | 没有发出末尾按钮点击，前序选项仍可能已经改变 |
| `event: "uncertain"` | 无法确认该事件是否到达，先检查实际结果，避免重复点击 |
| `form.verified_at_button: true` | 在末尾按钮派发时再次核实整组选项，并观察到了该按钮事件 |
| `status_verified: true` | 按要求新出现了匹配的可见页面状态 |
| `downstream_verified: true` | 已配置的独立状态检查和其他适用终局判据也通过了，覆盖面取决于宿主提供的数据源 |

### 底层实现与边界

[指令与计划](../src/autonomy/browserChoices.ts)保留请求顺序，宿主独立计算最少操作的下标序列。在[隔离执行环境](../src/autonomy/browserChoiceWorld.ts)中，浏览器将每个标签绑定到唯一原生控件。对于每次需要的修改，预先推导一步之后每个选项的布尔状态。每个复选框最多切换一次，每个需变更的单选组只点击目标项。[排程函数验算](../bench/evidence/browser-choices-2026-12-14/planner.md)覆盖了 16 个复选框全部 65,536 种初始状态，针对固定的交替勾选目标，每一步都与独立的位运算结果相符。

[浏览器传输](../src/autonomy/browserTarget.ts)在第一次修改前绑定所有待操作节点和末尾按钮的直接点击、输入和更改处理器。执行前复查将要操作的节点与处理器。浏览器在派发点击的同一段同步代码内重读所有选项，包括未列入指令的项，核对控件和标签实例、角色、值、分组、顺序、几何位置、命中和状态。执行完一步后再次核对预期向量。[决策循环](../src/autonomy/browserGoal.ts)只在上一步确认后接收下一目标，历史步骤无法再次派发。进程内相同端点和标签页的两个选项执行请求不能同时工作。

- 支持当前顶层页面普通 DOM 中全部可见、可用并有唯一原生标签的复选框与单选按钮，最多 64 个。标签支持包裹控件或通过 `for` 关联。单选组必须具名。存在无法核实的其他选项时可能保守拒绝。要求选项与按钮同属一张表单或都不关联表单。关联表单的按钮必须为显式的 `type="button"`，不执行浏览器原生表单提交。
- 此功能使用脚本点击，不产生可信的物理输入事件。依赖真实用户手势、自动滚动、跨框架、Shadow DOM、自定义选择器、折叠面板联动、动态增删选项或每步重建节点的流程均不在本次支持范围内。
- 控件检查不覆盖整张网页和所有应用数据。使用脚本读取的标签与视觉外观仍可能有偏差。直接处理器核对无法穷尽事件委托、闭包内部变化和最后一次跨进程检查之后的变化。两次轮询之间的瞬时状态也可能漏检。选择正确无法保证后端一定接收、保留或正确解释每个值。

## 研究与评测

| 研究 | 在本项目中可复查的选择 |
| --- | --- |
| [FormFactory](https://arxiv.org/abs/2506.01520) 研究表单字段对齐、布局差异和多步操作 | 同时考察带标签的单选、复选、双栏长表单和混合表单。按最终选项和原始环境奖励计分 |
| [AutoWebWorld，ICML 2026](https://proceedings.mlr.press/v306/wu26ar.html) 使用有限状态机生成可验证网页环境 | 每次修改前后定义完整选择状态，允许一次点击只造成预期的向量变化 |
| [StateAct](https://arxiv.org/abs/2607.22798) 讨论外观相同但程序状态不同的情形 | 把标签关系、处理器和分组身份纳入验证，保留截图相同的故障样本 |
| [EVIDENT](https://arxiv.org/abs/2611.20488) 区分表面完成与可追溯证据 | 单独记录选项尝试、回读、按钮、页面反馈、持久化和环境得分 |
| [WebArena-Pro](https://arxiv.org/abs/2611.17955) 强调隔离、可复现及跨应用覆盖 | 使用隔离的浏览器与本地 HTTP 应用，保留每次指令、初始截图摘要、版本和真实页面事件。尚未运行其完整跨应用任务 |

这项实现借鉴论文中的方法，未复现论文模型或榜单。[MiniWoB++ 的四类任务](https://miniwob.farama.org/environments/list/)使用 1.1.0 包中的原始页面和英文指令。每次按照 test 模式重新生成页面，保留原始时间限制。页面完成且原始奖励恰好为 1 才计满分。独立监听器记录新网页路径真实触发的选项和按钮事件。执行器收不到正确选项列表、布局答案或奖励。脚本从测试环境读取合成指令，生产插件不会采信网页文字作为执行指令。

### 同一任务，三条路径

每类任务 20 个种子，共 80 个。三组的任务名、种子、原始指令和任务区域截图摘要逐条一致。旧版和新版网页路径由相同的测试宿主提供浏览器连接与授权，旧版没有网页选择语法。原生对照沿用之前的 [Edge 无障碍树适配器](../bench/nativeGoalPilot.py)，由测试宿主许可在本地页面点击提交，使用 Playwright 转发坐标点击。没有测量真实 Windows 桌面的物理输入时延。

| 路径 | 满分 | 实际点击 | 成功回执与奖励矛盾 | 调用中位耗时 |
| --- | ---: | ---: | ---: | ---: |
| [上版网页](../bench/evidence/browser-choices-2026-12-14/previous.jsonl) | 0/80 | 0 | 0 | 1 ms |
| [上版原生适配器](../bench/evidence/browser-choices-2026-12-14/native.jsonl) | 80/80 | 414 | 0 | 1,820 ms |
| [本版网页](../bench/evidence/browser-choices-2026-12-14/paired.jsonl) | 80/80 | 414 | 0 | 882 ms |

本版网页与原生适配器完成率持平。旧版网页路径立即拒绝了不支持的指令。新网页路径每次最多 13 次点击，包含末尾按钮。[另外 48 个新种子](../bench/evidence/browser-choices-2026-12-14/independent.jsonl)全部满分，共 237 次点击。[16 次缺项实验](../bench/evidence/browser-choices-2026-12-14/missing.jsonl)只修改输入指令，添加一个页面上不存在的目标，16 次均在第一次点击前拒绝。

首轮配对的部分任务与其他本地进程并行。两条路径的调用都从发送指令开始，到收到工具回执结束。比较覆盖了两套不同的测试适配器、截图与通信开销，不能把上述耗时差单独归因于规划算法。

### 同标签页交替计时

为分离不同构建包和执行先后顺序的影响，两条路径改用相同的新包，交替决定先运行哪一个。每个任务重新加载相同页面，按相同种子初始化。原生适配器最多允许 16 步，网页适配器允许 22 步，两者时间预算均为 20 秒。这 32 个任务没有一项需要超过 13 次点击。按每对任务实际用时相减，只有两条路径都得到满分的样本才进入速度比较。

[第一轮原始记录](../bench/evidence/browser-choices-2026-12-14/timing.jsonl)仍与全仓测试尾段重叠。网页路径 32/32，原生适配器 30/32。共同完成的 30 对均有相同的点击次数，网页路径 30 次都更快。两组调用耗时中位数分别为 892.5 和 1,806.5 毫秒。每对节省时间的中位数为 877.5 毫秒。原生路径在长表单种子 10500 和 10506 上分别点击了 10 次和 6 次，页面未完成，记录不足以确认中止原因。

[第二轮](../bench/evidence/browser-choices-2026-12-14/isolated.jsonl)在全仓测试退出后单独运行，初始任务截图摘要和原始指令与第一轮逐条一致。两条路径都完成了 32 次，包括上轮未完成的两个长表单，且每对的点击次数相同。第一轮的完成率差异没有复现。下表是这次[独立计时统计](../bench/evidence/browser-choices-2026-12-14/isolated.json)。

| 任务 | 配对数 | 原生适配器中位耗时 | 网页路径中位耗时 | 每对节省时间的中位数 |
| --- | ---: | ---: | ---: | ---: |
| 单选 `click-option` | 8 | 814.5 ms | 280.5 ms | 534.5 ms |
| 复选 `click-checkboxes` | 8 | 840.5 ms | 272.5 ms | 574 ms |
| 迁移 `click-checkboxes-transfer` | 8 | 2,236.5 ms | 1,047 ms | 1,189.5 ms |
| 双栏长表单 `click-checkboxes-large` | 8 | 3,238 ms | 1,633 ms | 1,605 ms |
| 全部 | 32 | 1,836.5 ms | 837.5 ms | 974.5 ms |

32 对里网页路径均用时更少，先执行原生和先执行网页的组各 16 对。每个模板只有 8 对，此处报告本地调用时间，不外推真实网站的提速比例。

### 部分填写、时序和后端对照

[混合表单的 47 次试验](../bench/evidence/browser-choices-2026-12-14/mixed.jsonl)包括 4 次完整执行通过，1 次只读预览通过，2 次需要审批，40 次失败或拒绝。页面含勾选、取消勾选、一个已选其他频率的单选组，以及一个不能被改变的无关选项。中文和英文任务都用 4 次点击完成。摘要已勾选时只需 3 次，全部已正确时只点击 1 次保存。

- 13 次在传输层检查结束与浏览器派发之间注入页面变化，全部在最终按钮前停止。8 次修改前后截图完全相同。另有更换后续控件处理器、修改已选状态、意外勾选、页面提前出现成功提示等测试。
- 在首次修改、选择单选项、点击保存和确认回读时分别丢弃 1 次响应，四次都未重发。保存响应丢失时，页面实际收到保存，工具报告不确定。还有一次点击已到达但页面没有出现要求的新提示，工具拒绝宣告完成。
- 这些拒绝并不意味着未发生任何修改。40 次失败或拒绝中有 22 次至少产生一次事件，其中两次已经按下保存。查看具体回执与业务状态后再采取下一步。

[本地应用](../bench/browserChoiceControls.py)另外进行了 12 种条件、3 组来源的对照。应用只在选择正确时向回环 HTTP 服务发送保存请求，服务在 SQLite 内处理与摘要偏好有关的写入，并生成导出文件。判分时重新打开只读连接。其他选项仅在页面层验证，数据库测试的声明范围是账户、摘要偏好、版本和受保护字段。

| 独立来源 | 发送保存 | 报告成功 | 成功但主库不符 |
| --- | ---: | ---: | ---: |
| [导出文件](../bench/evidence/browser-choices-2026-12-14/file.jsonl) | 8 | 3 | 1 |
| [主库](../bench/evidence/browser-choices-2026-12-14/database.jsonl) | 9 | 4 | 0 |
| [两者同时](../bench/evidence/browser-choices-2026-12-14/both.jsonl) | 8 | 2 | 0 |

三组均拒绝了写入后回滚、额外修改和空写入。仅更新导出文件时，文件检查通过，主库与双源均拒绝。仅主库更新时，主库组通过，双源拒绝。文件计划中途被替换时，引用计划的两组会在保存前停止。主库组不使用该文件，仍正常执行。增加 SQLite 组前的[首轮文件结果](../bench/evidence/browser-choices-2026-12-14/persisted.jsonl)也单独保留，除读取次数与后来加上的组名外一致，不重复计入 36 次统计。

这些样本反复使用少量页面模板。短标签、明确词序和预先绑定的页面降低了任务难度。公开网站的跨页流程、未知布局、长程推理、真实用户输入与未经授权的内容都无法用这里的成绩推断。

### 旧路径回归

[逐组比较](../bench/evidence/browser-choices-2026-12-14/regressions.json)以构建 `13edf18b8f7d` 的归档为参考。面板的 96 个 MiniWoB++ 样本、37 个控件场景、7 个深度场景与 15 个时序场景，在排除耗时和首次渲染后，记录全部一致。96 个面板任务里仍有 10 个未完成。

独立状态核验另外复跑了主库与双源各 17 个场景。[第一轮](../bench/evidence/browser-choices-2026-12-14/prior-state.jsonl)与全仓覆盖率测试并行。[第二轮](../bench/evidence/browser-choices-2026-12-14/repeat-state.jsonl)在大部分测试进程退出后运行。两轮各 34 条的点击、HTTP 请求、数据库和导出文件是否匹配、成功判断都与上版一致。

- 第一轮有 4 条失败的诊断状态不同。主库的回滚场景读到 `unchanged`。双源的无写入、回滚与导出落后场景返回 `unavailable`。测试应用在两个延迟场景中合计记录 3 次 Windows 错误 5，仅重试同一份临时导出文件的发布。两次保存均只发了一次请求。
- 第二轮仍有 2 条失败的诊断状态不同。主库回滚场景读到 `unchanged`，双源仅更新导出的场景返回 `unavailable`。短暂变化可能落在两次采样之间，接近截止时间时也可能拿不到完整读数。不能据这些状态区分确切原因。两轮均未重试按钮或放宽判据。

### 工程校验

`npm run build`、`npm run typecheck` 和发布目录加载检查通过。40 项浏览器相关测试通过。首次运行 `npm run verify` 时，PDF 教程的 1,048,576 字符边界测试失败，原因未确定。在同样的覆盖率插桩下单独运行该文件，21 项全部通过。随后使用[已有的 Windows 并发设置](visual-freshness-2026-12-13.md)重跑全仓，未更改测试阈值、时限或豁免范围。

```powershell
$env:DSH_TEST_CONCURRENCY = '6'
npm run verify
```

第二轮退出码为 0。共 8,311 项，8,301 项通过，9 项跳过，另 1 项 `O-#10` 使用既有的插桩计时豁免并在不插桩时单独通过。全局行覆盖率 82.29%，`src` 行覆盖率 96.50%。审计命令重建的任务统计和两份计时统计均与归档一致。13 种有意调整的记录均被审计拒绝，包括缺行、重复记录、改动帧摘要、篡改点击、验证状态或原始奖励。

本次安装包共 534 个文件，已与工作目录和独立解压目录逐字节核对。安装包 SHA-256 为 `147267dac49d594892fcf7a0402b7c53dd93086ed9d2aa3acb1081a0fa1a4ac2`。

## 复现

Windows，Edge 159.0.4402.55，Playwright 1.66.0，Node 24.21.0，Python 3.14.8，MiniWoB++ 1.1.0。使用具备相应 Python 包与项目依赖的环境。全部命令从仓库根目录运行。`$old` 和 `$new` 依次为上版 `13edf18b8f7d` 与本版 `ba09435017fd` 解压后的 `package/dist` 绝对路径。宿主使用本机 Edge 临时配置目录，浏览器任务只涉及本地文件、拦截的测试页面或回环 HTTP 应用。

只复核归档时，可以直接执行以下两条审计命令，无需启动浏览器。

```powershell
$archive = Resolve-Path bench/evidence/browser-choices-2026-12-14
$out = Join-Path $env:TEMP ("browser-choices-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $out
python bench/browserChoices.py $archive --mode audit --output "$out/archive-summary.json"
python bench/browserChoicesTiming.py "$archive/timing.jsonl" --audit --output "$out/archive-timing.json"
```

要重新执行对照，使用上面的空输出目录，并指定 MiniWoB++ 页面路径。每条命令写入新文件。

```powershell
$html = python -c "from pathlib import Path; from importlib.util import find_spec; print(Path(find_spec('miniwob').origin).parent/'html'/'miniwob')"
node --test --import ./test/register.mjs test/autonomy.browserChoices.test.ts test/autonomy.browserGoal.test.ts test/autonomy.browserState.test.ts
python bench/nativeGoalPilot.py $html --release $old --start 10000 --count 20 --fixture-submit --tasks click-option click-checkboxes click-checkboxes-transfer click-checkboxes-large > "$out/native.jsonl"
python bench/browserChoices.py $html $old --mode previous --output "$out/previous.jsonl"
python bench/browserChoices.py $html $new --mode paired --output "$out/paired.jsonl"
python bench/browserChoices.py $html $new --mode independent --start 10100 --count 12 --output "$out/independent.jsonl"
python bench/browserChoices.py $html $new --mode missing --start 10200 --count 4 --output "$out/missing.jsonl"
python bench/browserChoices.py $out --mode audit --output "$out/summary.json"
python bench/browserChoicesTiming.py $html $new --output "$out/timing.jsonl"
python bench/browserChoicesTiming.py "$out/timing.jsonl" --audit --output "$out/timing.json"
python bench/browserChoiceControls.py $new --mode mixed --output "$out/mixed.jsonl"
foreach ($arm in @('file','database','both')) {
  python bench/browserChoiceControls.py $new --mode persisted --arm $arm --output "$out/$arm.jsonl"
}
```

[评分脚本](../bench/browserChoices.py)检查样本数量、种子顺序、初始任务画面、原始指令、页面事件、回执和满分判据。[计时脚本](../bench/browserChoicesTiming.py)在每个配对样本中重新载入页面。回归组另运行[面板脚本](../bench/browserPanels.py)的 `controls`、`faults`、`depth`、`search` 模式，以及[独立状态脚本](../bench/browserState.py)的 `--arm database --arm both --count 1`。测试期间给[测试宿主](../bench/browserGoal.mjs)添加了仅在显式传入本地数据库路径时才使用的只读适配器。未修改发布包。

[上版发布目录逆向补丁](../bench/evidence/browser-choices-2026-12-14/release-to-13edf18b8f7d.patch)可还原全部 532 个上版文件。在**新解压的副本**的 `package` 目录运行 `git -c core.autocrlf=false apply --whitespace=nowarn <补丁绝对路径>`。另有[上版测试宿主补丁](../bench/evidence/browser-choices-2026-12-14/host-to-13edf18b8f7d.patch)可在单独的仓库副本根目录还原旧测试宿主，前述比较两版时均使用支持选项参数的宿主。不要将逆向补丁应用到开发工作区。

<details>
<summary>复核示例页所有初始组合的 Python 代码</summary>

在仓库根目录将下方代码保存为临时脚本，用 `python <脚本路径> $new` 运行。它向同一测试宿主传入固定中文指令，逐条断言每次预览与执行的效果。

```python
from contextlib import ExitStack
from itertools import product
from pathlib import Path
import json, sys
sys.path.insert(0, 'bench')
from browserPanels import host, send, receive

goal='勾选「摘要」，取消勾选「广告」，选择单选项「每周」，然后点击「保存」按钮，然后确认状态「已保存」'
path=Path('docs/browser-choices-demo.html').resolve()
with ExitStack() as stack:
    agent,page=host(stack, Path(sys.argv[1]).resolve())
    page.set_viewport_size({'width':1000,'height':720})
    for state in product([False,True], repeat=4):
        page.goto(path.as_uri())
        page.evaluate("""([summary,ads,weekly,alerts])=>{
          const inputs=document.querySelectorAll('input');
          [summary,ads,!weekly,weekly,alerts].forEach((v,i)=>inputs[i].checked=v);
          window.audit=[];
          document.querySelector('form').addEventListener('click',e=>audit.push(e.target.id),true);
        }""", state)
        edits=[i for i,want in enumerate([True,False,True]) if want!=state[i]]
        want=[['digest','ads','weekly'][i] for i in edits]+['save']
        for mode in ['preview','execute']:
            send(agent,dict(goal=goal,page=page.url,choices=True,grant=True,mode=mode))
            reply=receive(agent)
            events,fields=page.evaluate('[audit, [...document.querySelectorAll("input")].map(x=>x.checked)]')
            assert reply['status']=='SUCCESS', (state,mode,reply)
            if mode=='preview':
                assert not events and reply['indices']==edits and reply['required']==len(want)
                assert fields==[state[0],state[1],not state[2],state[2],state[3]]
            else:
                assert events==want and fields==[True,False,False,True,state[3]]
                form=reply['receipt']['form']
                assert form['verified_at_button'] and reply['receipt']['status_verified']
                assert [x['index'] for x in form['edits'] if x['verified']]==edits
        print(json.dumps(dict(initial=state,change_indices=edits,clicks=events,final=fields)),flush=True)
    agent.stdin.close()
    assert agent.wait(timeout=15)==0
```

</details>
