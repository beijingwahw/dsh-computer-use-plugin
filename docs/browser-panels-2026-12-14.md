# 搜索网页面板并核对点击后的状态

2026-12-14 · 构建 `46b6406cb87d` · [原始记录与复核材料](../bench/evidence/browser-panels-2026-12-14/)

## 何时使用

适合在一个已授权的网页里切换标签页或展开折叠区，查找并点击具名按钮或链接。也可以单独要求点击后出现指定的网页状态。在目标可见时直接操作。目标还不可见时，执行器每次只切换一个面板，核对结果后再决定下一步。

先按[浏览器接入说明](browser-goal-2026-12-14.md)配置宿主。须启用 `autonomyEnabled`，并提供本机调试端点 `autonomyBrowserEndpoint`、指定标签页 `autonomyBrowserTargetId` 和含查询及片段的完整网址 `autonomyBrowserPageUrl`。请使用隔离的可信页面，避免在网址中携带敏感数据。插件不会启动浏览器或自动挑选标签页。

**面板搜索默认关闭**。只有明确设置 `autonomyBrowserExplore: true` 且指令中明确要求切换或限定面板时才会启用。这里的“标签页”指页面内的内容区，浏览器窗口和实际浏览器标签页始终不变。独立的点击后状态核对无需打开面板搜索。

调用 `autonomous_run` 时，先预览一个搜索目标。

```json
{"goal":"切换标签页，找到并点击「帮助」链接","browser_goal":"preview"}
```

预览不会切换面板。若 `target_visible` 为 `false`，它只说明有可尝试的切换动作，其他面板内是否存在目标仍然未知。可用 `browser_goal: "execute"` 对相同指令重新观察并执行。知道目标所在面板时，可以直接限定范围。

```json
{"goal":"在「账户」标签页中点击「保存」按钮，然后确认状态「已保存」","browser_goal":"execute"}
```

| 需求 | 可用指令 |
| --- | --- |
| 在折叠区里查找 | `展开折叠区，找到并点击「常见问题」链接` |
| 只在指定折叠区内查找 | `在「订单」折叠区中点击「详情」按钮` |
| 只核对一次点击后出现的新状态 | `点击「保存」按钮，然后确认状态「已保存」` |
| 英文搜索 | `Switch between the tabs to find and click on the link "Help".` |
| 英文指定面板并要求回读 | `In the tab "Account", click button "Save", then verify status "Saved".` |

要求精确的可见文字、控件类型和引号。不同面板可能出现同名目标。未指明面板时，系统在当前可见的适用范围内要求唯一，按当前面板优先、其余按页面顺序查找。找到后就停止探索，**无法保证尚未展开的面板中没有同名项**。若面板身份影响操作含义，应明确指定面板。同一面板内的重名控件仍然会阻止点击。

## 如何判断任务完成

[指令与决策](../src/autonomy/browserGoal.ts)分离最终目标和面板操作，绑定原始指令、唯一判据和当前步号。每一步都重新进入[执行和审批流程](../src/autonomy/runtime.ts)，沿用时限、步数、画面新鲜度和风险检查。即便面板和最终目标同名，上一步的动作也不能重用。每次操作至少需要敏感级权限，最终目标的破坏性分类仍然生效，不探索被识别为破坏性操作的页签。预览和 `dryRun` 不会点击。

[面板检查](../src/autonomy/browserPanels.ts)支持单一、最多八项的面板组，使用标准 ARIA 标签页、部分早期组件库的折叠布局，以及标题内的展开按钮。要求控件与内容区通过唯一 ID 对应。只有活动内容区参与目标文字搜索。浏览器保留原始标题和面板节点，切换时复查对应关系、名称、选中或展开状态和实际显示状态。读到相同的有效布局至少两次且间隔不小于 100 毫秒，才会继续。搜索不重复切换已经访问过的面板。目标缺失、定位冲突、页面跳转或超时都可能中止搜索，**已发生的切换不会自动回滚**。

[浏览器提交代码](../src/autonomy/browserTarget.ts)沿用直接点击的页面、节点、处理器、命中和边界检查。最后一次网页调用内复查对应面板是否依然活动。每个节点只尝试提交一次。单击事件是脚本触发的，网站可能忽略它。必要时应单独核对实际业务结果。

在 `state_anchor.browser_click` 中可以分别判断以下结果。

- `navigation` 逐次记录尝试切换的面板下标（从 0 开始）、事件状态 `event` 和复核结果 `verified`。切换成功只表示取得进展。
- 顶层 `event` 只描述最终目标，可能是 `observed`、`not_sent` 或 `uncertain`。例如已展开两个面板但没有找到链接时，最终值为 `not_sent`。状态不确定时不可自动重试。
- 要求确认状态时，点击前须没有匹配的可见状态，点击后须有一个明确可见的 `role="status"` 区域，文字与要求完全一致。回读间隔至少 100 毫秒，须为同一个元素。默认每次等待上限约 2 秒，且受整个请求的预算约束。只有通过后 `status_verified` 才为 `true`。若提示没有出现或核对超时，工具会返回失败，点击可能已经生效。
- `downstream_verified` 始终为 `false`。网页提示无法独立证明后端已经持久化数据，也不能排除其他人同时更改页面。

## 研究依据

[WebDART，ACL Findings 2026](https://aclanthology.org/2026.findings-acl.568/) 研究如何在发现新页面信息后调整导航和执行计划。本次将“下一个要检查的面板”延迟到上一轮显示状态确认后才决定。[WebTraveler，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.903/) 讨论结构化的探索记忆，本次只保留访问集合、绑定对象和每次切换的回执。[WebRelay，2026 年 12 月预印本](https://arxiv.org/abs/2612.02298) 区分过程证据和最终结果，本次因而分别检查浏览器事件、插件判定和环境奖励。

面板关系参考 W3C 的[标签页](https://www.w3.org/WAI/ARIA/apg/patterns/tabs/)及[折叠区](https://www.w3.org/WAI/ARIA/apg/patterns/accordion/)模式。状态文本使用 [ARIA status 角色](https://developer.mozilla.org/en-US/docs/Web/Accessibility/ARIA/Reference/Roles/status_role)。本实现使用有界的确定性搜索，没有复现论文的训练、通用智能体或完整评测。

## 发布包实测

### 原始搜索指令与直接给出目标名

在本机离线的 Edge 临时配置中运行两份解压后的插件。使用宿主指定的回环调试服务和真实 WebSocket。原始任务来自 MiniWoB++ 1.1.0，使用 test 数据模式，保留页面原本的控件、脚本、倒计时和奖励，代理没有获得隐藏链接位置或任务答案。评测端单独记录点击事件、环境完成位和原始奖励。只有目标文字正确、实际收到一次目标点击、环境完成且原始奖励为 1，才计为实际完成。代理被禁止调用模型和桌面输入。

前两列使用[上版构建](browser-goal-2026-12-14.md) `3fefbd65d969`。第一列提交未改动的原始搜索指令，上版语法不支持。第二列把指令缩短为“点击这个具名链接”，测量只处理当前画面能达到的结果。第三列向新构建提交原始搜索指令。每列使用相同的 16 个种子（9700–9715）和页面。第四列只运行新版，使用另一批 24 个种子（9800–9823）。

| MiniWoB++ 模板 | 上版原指令 | 上版直接点链接 | 新版原指令 | 新版新种子 |
| --- | ---: | ---: | ---: | ---: |
| click-tab-2 | 0/16 | 4/16 | 16/16 | 24/24 |
| click-tab-2-easy | 0/16 | 16/16 | 16/16 | 24/24 |
| click-tab-2-medium | 0/16 | 6/16 | 6/16 | 10/24 |
| click-tab-2-hard | 0/16 | 5/16 | 16/16 | 24/24 |
| click-collapsible-2 | 0/16 | 0/16 | 16/16 | 24/24 |
| click-collapsible-2-nodelay | 0/16 | 0/16 | 16/16 | 24/24 |
| **合计** | **0/96** | **31/96** | **86/96** | **130/144** |

在配对样本中，原本可直接完成的 31 项仍全部成功，另外完成了 55 项。新版共切换面板 119 次，单任务最多 6 次页面点击。工具调用耗时中位数 373 毫秒，95 分位数 2135 毫秒。新种子中有 96 个任务发生切换，其中 82 个在切换后实际点中最终链接。两个折叠区模板共享生成逻辑，不宜将同种子变体当作独立网站。耗时仅为本机观察值，包含浏览器通信和状态等待，未计入创建浏览器及生成页面。

**为什么环境满分与实际完成数不同**　两批原始指令共 240 项全部获得原始奖励 1，其中只有 216 项实际点击了指定链接。其余 24 项都来自 `click-tab-2-medium`。该页面选取目标文字后会清空第二页。当第一页没有目标时，切至第二页本身就会获奖。实际记录中，这 24 次都只有切换事件，最终点击为 `not_sent`，插件均报告未完成。评测没有把这些样本剔除，也没有为了拿分而放宽任务判据。

[负例记录](../bench/evidence/browser-panels-2026-12-14/missing.jsonl)用另一组 36 个页面，将请求中的目标替换成页面词库不含的带散列名称。30 个任务共发生 73 次切换，目标点击 0 次，报告成功 0 次。改写后的指令与环境原有奖励条件不同，因此这组只衡量缺失时的派发行为。

### 可重复性与反例

首次跑批时，指令一致，但 96 组中有 9 组的首次任务区截图散列不完全相同。[首轮记录](../bench/evidence/browser-panels-2026-12-14/first/)保留原样。复跑要求点击前两次任务区截图（间隔至少 110 毫秒）逐字节相同，并记录首次及稳定后的散列。三个配对条件共 288 次观察中有 7 次在等待时发生像素变化。[渲染核对记录](../bench/evidence/browser-panels-2026-12-14/rendering.json)列出变化范围。稳定后 96 组的任务区截图和原始指令散列全部一致，两轮每条记录的操作序列、状态和环境结果一致。没有使用像素容差来放宽配对。

- [37 个独立网页场景](../bench/evidence/browser-panels-2026-12-14/controls.jsonl)核对实际切换、点击与工具状态。包括中文限定面板、延迟加载、遮挡、旧状态、短暂提示、错误状态、拓扑变更、宿主未开启搜索和审批不足。7 个执行正例与 1 个只读预览成功，28 个拒绝或核对失败，1 个要求审批。后置验证失败的样本中可能已发生点击。
- [15 个时序测试](../bench/evidence/browser-panels-2026-12-14/faults.jsonl)含 1 个正常对照、11 个页面变化和 3 次丢失回复。用受控传输向真实浏览器转发 CDP 请求，在指定调用前改变状态或丢弃响应。9 次页面变化前后截图完全相同，包括替换标题、面板、节点、处理器和改变选中属性，均未点击最终按钮。丢失最终点击回复时，页面实际收到了 1 次点击，插件记录 `uncertain` 并停止，没有重发。
- [7 个搜索深度场景](../bench/evidence/browser-panels-2026-12-14/depth.jsonl)测试带延迟加载的折叠区。查找第八个区域中的目标时，按序搜索触发 8 次展开和 1 次最终点击。直接指定面板时只触发 1 次展开和 1 次最终点击。两次都核对了点击后才出现的状态。其余样本覆盖三步预算、超出八个面板、其他面板也有同名按钮、搜索中途出现目标和同面板重名冲突。

以上是本地复测。固定模板、脚本点击、受信任的浏览器访问与公开网站上的长任务有明显差异，不能据此推断全平台成功率或国际排名。

### 旧路径回归

复跑[上一版单击测试](browser-goal-2026-12-14.md)时，在与全仓测试并行的首次控件测试中，同源链接未派发点击，断言停止。[首次失败回执](../bench/evidence/browser-panels-2026-12-14/first/single-click-control-failure.json)已保留，具体原因未确定。未修改插件或降低要求，重新单独运行控件组后 23 个场景全部通过。最终的 23 个控件场景、184 条受控传输记录和 320 条真实连接记录与上次归档统一换行后逐字节相同。

全仓首轮覆盖率运行另有一项与浏览器无关的文件证据测试失败。旧测试用 10 毫秒计时器循环改写文件，很难保证改写时机。[该测试](../test/autonomy.finalStateObserver.test.ts)现在先验证原内容通过，再在 [Node 发出 worker 创建事件](https://nodejs.org/docs/latest-v24.x/api/process.html#event-worker)时进行一次等长改写，要求最终证据被撤回。没有改变运行时校验逻辑、性能阈值或豁免范围。

## 复现和审计

在仓库根目录安装项目依赖，使用 Node 24.21.0、Python 3.14.8、Playwright 1.66.0、MiniWoB++ 1.1.0、Edge 159.0.4402.55。将 `$html` 设为 Python 包中 `miniwob/html/miniwob` 的绝对路径，`$old` 和 `$new` 分别指向两份构建包解压后的 `package/dist`。脚本只新建输出文件。先执行下面一条指令即可对仓库内的 468 条浏览器任务、37 个页面样例和 15 个时序测试做离线复核，无需启动浏览器。7 个深度样例由运行脚本直接断言，独立归档。

```powershell
python bench/browserPanels.py bench/evidence/browser-panels-2026-12-14 --mode audit --output "$env:TEMP/panel-summary.json"
```

以下命令重新执行页面任务和本地场景。数据文件包含操作时间，复跑时无需期望整份文件逐字节相同。

```powershell
$out = Join-Path $env:TEMP ("dsh-panels-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $out
python bench/browserPanels.py $html $old --mode previous --output "$out/previous.jsonl"
python bench/browserPanels.py $html $old --mode direct --output "$out/direct.jsonl"
python bench/browserPanels.py $html $new --mode search --output "$out/paired.jsonl"
python bench/browserPanels.py $html $new --mode search --start 9800 --count 24 --output "$out/independent.jsonl"
python bench/browserPanels.py $html $new --mode missing --start 9850 --count 6 --output "$out/missing.jsonl"
python bench/browserPanels.py $html $new --mode controls --output "$out/controls.jsonl"
python bench/browserPanels.py $html $new --mode faults --output "$out/faults.jsonl"
python bench/browserPanels.py $html $new --mode depth --output "$out/depth.jsonl"
python bench/browserPanels.py $out --mode audit --output "$out/summary.json"
```

[运行与审计脚本](../bench/browserPanels.py)可加 `--frames` 并指定本地目录，记录合成任务区域的 PNG。原始独立组和缺失组在加入两次截图稳定检查前已完成，归档中没有 `initial_frame`。配对复跑才使用了这一检查。比较详见[统计表](../bench/evidence/browser-panels-2026-12-14/summary.json)和[文件校验及测试记录](../bench/evidence/browser-panels-2026-12-14/validation.json)。

只保留新版包时，可以在**全新解压副本**的 `package` 目录用 `git -c core.autocrlf=false apply --whitespace=nowarn <补丁绝对路径>` 应用[逆向补丁](../bench/evidence/browser-panels-2026-12-14/release-to-3fefbd65d969.patch)，已复核还原后与上版 529 个文件逐字节相同。不要在开发工作区应用这个补丁。对照实验两组都使用[当前测试宿主](../bench/browserGoal.mjs)。另提供[上次测试宿主的还原补丁](../bench/evidence/browser-panels-2026-12-14/host-to-3fefbd65d969.patch)，只在需要复现上次单击测试源码散列时对独立副本使用。
