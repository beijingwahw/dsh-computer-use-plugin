# 在宿主指定的网页上点击一个控件

2026-12-14 · 构建 `3fefbd65d969` · [结果与文件校验值](../bench/evidence/browser-goal-2026-12-14/validation.json)

## 为什么单独做网页执行路径

上一版在 MiniWoB++ 原始 `click-link` 页面上完成了 0/16。页面用带下划线的文字和脚本实现链接。仅凭原生无障碍信息，插件无法确认这些文字可以点击。给页面补上 ARIA 角色能改变测试结果，实际遇到此类页面时却没有人替代理补标。

现在，宿主可以允许代理在指定的 Chromium 标签页内核实可见文字、角色、命中位置、节点和直接点击处理器。插件在浏览器内对同一节点发起一次点击，观察事件并报告。这个选项默认关闭，宿主和调用者都要明确选择它。原有桌面路径保持独立。

## 如何接入

宿主先启用 `autonomyEnabled`，再为本次操作提供下面三项配置。它们默认都是空字符串。宿主可改用注入的 `webBrowserDriver`，对应字段依次是 `endpoint`、`targetId` 和 `expectedPageUrl`。

| 宿主配置 | 要求 |
| --- | --- |
| `autonomyBrowserEndpoint` | 本机回环地址上的 HTTP 调试服务源，例如 `http://127.0.0.1:9222`。插件只查询这个服务，页面 WebSocket 必须匹配主机和端口 |
| `autonomyBrowserTargetId` | 由宿主选定的确切页面 ID。插件不负责启动浏览器或自动选择标签页 |
| `autonomyBrowserPageUrl` | 顶层页面的完整网址，包括查询和片段。支持 HTTP、HTTPS 和本地 file 页面。禁止用户名和密码，避免包含令牌或私人信息 |

仅对可信的隔离浏览器和已授权的页面操作开放调试访问。网页自身的事件处理器可以执行其他逻辑。同源链接限制只能约束点击前读取的目标地址，无法限制脚本或服务端重定向。

先向 `autonomous_run` 发送预览请求，核对目标、证据类型和风险等级。

```json
{"goal":"点击「帮助」链接","browser_goal":"preview"}
```

当宿主允许执行且操作符合授权策略时，可发送一次独立的执行请求。

```json
{"goal":"点击「帮助」链接","browser_goal":"execute"}
```

- 仅接收一个带引号的精确名称和一个控件类型，如 `点击「继续」按钮`、`Click on the link "Help".` 或 `Click on the "Next" button.`。可见文字合并空白后区分大小写，名称最长 128 个 UTF-16 代码单元。调用者无法通过这个参数传入选择器、网址或 JavaScript。
- 预览只观察。执行会重新选择、绑定并验证当时的唯一目标。两次调用之间不会保留节点，也不会把一次预览当作授权。不可混用 `success_criteria`、窗口参数、`native_goal` 或其他执行策略。`dryRun` 禁止执行。
- 所有网页点击至少按 `sensitive` 处理，破坏性标签按 `destructive` 处理。现有审批策略仍然适用。权限不足时检查 `ACTION_REQUIRED`。持久化的点击条件不能重新授权一次执行。
- 如返回 `state_anchor.browser_click`，其中 `event` 为 `observed`、`not_sent` 或 `uncertain`。分别表示观察到原节点上的点击事件、没有发出点击、无法确认是否生效。早期拒绝可能没有这一字段。所有事件回执的 `downstream_verified` 均为 `false`。回执丢失后应检查页面实际结果，插件不会重发或切换到系统鼠标。

## 执行时检查什么

1. [入口与审批](../src/tools/autonomousRun.ts) 固定宿主配置。[浏览器驱动](../src/autonomy/webBrowser.ts) 连接指定的标签页。[控件绑定](../src/autonomy/browserTarget.ts) 核对顶层 frame、loader 和网址，在 [CDP 隔离环境](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-createIsolatedWorld) 中保存对原节点的引用。
2. 页面必须可见且自报有焦点。扫描受节点数、文字量和候选数限制。目标须在视口内、可用且唯一。中心点及上下左右各偏移 2 个 CSS 像素都要命中控件或其后代。模态框、透明遮挡、禁用、同名冲突和无障碍名称冲突等情况会使检查失败。
3. 支持没有关联表单的普通按钮、同源 HTTP(S) 链接，以及有限的自定义控件。链接排除下载、ping 和在新窗口打开等情况。自定义控件须有手形指针样式和相应角色，链接还可用下划线作为角色线索。仅凭样式不能通过检查。
4. 通过 `DOM.describeNode` 和 `DOM.resolveNode` 对应到页面主环境，使用 [DOMDebugger.getEventListeners](https://chromedevtools.github.io/devtools-protocol/tot/DOMDebugger/#method-getEventListeners) 按原节点 ID 核对直接点击处理器。自定义控件要求恰好一个，原生控件允许零到八个。提交前再核对函数引用和捕获、被动、单次执行选项。无需分析处理器源码，也不把整页 DOM 送给模型。
5. [一次性执行策略](../src/autonomy/browserGoal.ts) 限制目标、时限和尝试次数。在最后一次 [Runtime.callFunctionOn](https://chromedevtools.github.io/devtools-protocol/tot/Runtime/#method-callFunctionOn) 中同步复查可见性、唯一性、节点引用、链接地址、边界、视口、滚动位置和缩放相关信息，再用 `HTMLElement.prototype.click` 触发并监听事件。没有系统指针动作，也没有设置浏览器用户手势。

**适用边界**　这是脚本触发的点击，[事件的 isTrusted 为 false](https://developer.mozilla.org/en-US/docs/Web/API/Event/isTrusted)。页面可能忽略它，也可能阻止默认行为。页面的焦点模拟可影响 `hasFocus()`，它不能证明操作系统前台窗口身份。处理器检查与最后的同步调用之间仍有时间间隙，无法排除期间更换处理器、全局监听器或闭包状态变化。命中检查不能覆盖所有视觉伪装。此路径不进入 iframe 和 Shadow DOM，不支持仅靠祖先事件委托的自定义控件。

## 结果与失败样本

使用临时 Edge 配置目录、隔离的回环调试端口和真实 WebSocket，运行从发布包加载的 `autonomous_run`。任务页面来自 MiniWoB++ 1.1.0，保留了原始控件，没有补 ARIA 角色。测试端计数页面事件并读取环境奖励，仅当出现点击、任务完成且原始奖励为 1 时计为成功。插件本身不读取奖励。缺失目标来自同一任务的另一条真实指令，先检查目标文字未出现在当前任务区。页面不访问外站，测试宿主禁止调用模型和系统输入。

| 条件 | 原始链接成功 | 按钮成功 | 目标缺失时发生点击 |
| --- | ---: | ---: | ---: |
| [上版原生控件路径](../bench/evidence/control-identity-2026-12-13/browser.jsonl)，9200–9215 | 0/16 | 14/16 | 0/32 |
| [本版网页路径](../bench/evidence/browser-goal-2026-12-14/socket.jsonl)，9200–9215 | 16/16 | 14/16 | 0/32 |
| 本版网页路径，新种子 9300–9363 | 64/64 | 57/64 | 0/128 |

前两行逐项对齐 64 条输入的任务区截图与指令散列。两版拥有的观测权限和执行方式不同。提升依赖宿主提供网页访问能力，无法据此推断纯视觉能力提升。新种子下完成 **121/128（94.53%）**。两批共 9 次未完成，复查原始截图散列及同名元素后，均有两个同名按钮。[逐例记录](../bench/evidence/browser-goal-2026-12-14/misses.json) 保留两组边界框。缺少消歧条件时，系统不按坐标或文档顺序猜选。

### 改变页面和中断响应

[184 条受控传输记录](../bench/evidence/browser-goal-2026-12-14/instrumented.jsonl) 使用真实浏览器，在测试进程转发 CDP 消息时插入变化。原始的 64 条正负对照与真实 WebSocket 的事件、状态和回执一致。其余样本单独统计。

| 操作 | 实际干预次数 | 页面点击事件 |
| --- | ---: | ---: |
| 第二次截图前换成外观相同的新节点 | 30 | 0 |
| 最后一次提交调用前换成外观相同的新节点 | 30 | 0 |
| 保留原节点，只替换直接处理器 | 30 | 0 |
| 删除自定义链接处理器，保留外观 | 16 | 0 |

前三项每项均有 32 次尝试，其中 2 个同名按钮在干预前就被拒绝。另测透明遮挡、重复控件、禁用、网址改变、预览、缺少授权和试运行，每种一次，均无点击。最后一例故意丢掉浏览器的提交回复。页面得到一次点击和奖励 1，工具返回 `FAILED` 和 `uncertain`，没有第二次提交。

[23 个本地网页样例](../bench/evidence/browser-goal-2026-12-14/controls.jsonl) 使用真实驱动，页面内容由测试端拦截并在本地提供。5 个正例各收到一次点击，18 个反例均未收到点击。覆盖不同源链接、下载、表单提交、弹窗、无直接处理器、后台标签页等。后台用例先关闭测试框架的焦点模拟并验证失焦。样例阻止默认跳转，只测点击行为。

这些是两个公开任务模板的新种子和本地回归用例。它们无法衡量任意网站、跨应用长任务或全套基准的排名。

## 复现

在仓库根目录准备项目依赖和已解压的构建包。测试环境使用 Node 24.21.0、Python 3.14.8、Playwright 1.66.0、MiniWoB++ 1.1.0 和 Edge 159.0.4402.55。将 `$html` 设为 Python 包中 `miniwob/html/miniwob` 的绝对路径，`$dist` 指向解压后的 `package/dist`。每次运行请使用未占用的输出路径。截图散列受浏览器版本、字体和渲染环境影响，若不匹配，脚本会停止配对比较。

```powershell
python bench/browserGoal.py $html $dist --socket --output "$env:TEMP/browser-raw.jsonl"
python bench/browserGoal.py $html $dist --count 0 --output "$env:TEMP/browser-faults.jsonl"
python bench/browserGoal.py $html $dist --socket --controls --output "$env:TEMP/browser-controls.jsonl"
python bench/browserGoal.py $html $dist --diagnose "$env:TEMP/browser-raw.jsonl" --output "$env:TEMP/browser-misses.json"
```

前三项预期分别为 320、184 和 23 条记录。最后一项仅重放未完成的正例，核对截图、指令和同名元素位置，不调用代理。已用归档数据重放，得到相同的 9 组边界框。[测试编排](../bench/browserGoal.py) 控制页面和注入时机，[Node 宿主](../bench/browserGoal.mjs) 从构建包创建工具。仅测试宿主在已授权的样例中放行敏感操作，正式配置保持原审批规则。更多边界见[单元测试](../test/autonomy.browserGoal.test.ts)。

[逆向补丁](../bench/evidence/browser-goal-2026-12-14/release-to-634873723be4.patch) 用于复核上版发布目录。在全新解压副本的 `package` 目录内，以补丁绝对路径执行 `git -c core.autocrlf=false apply --whitespace=nowarn <补丁路径>`，已逐字节比对上版 527 个文件。不要在开发工作区应用此补丁。

## 研究依据

- [BrowserGym，TMLR 2025](https://www.servicenow.com/research/publication/thibault-le-sellier-de-chezelles-the-tmlr2025.html) 讨论浏览器代理的统一评测。本次固定页面、指令和奖励来源，并分开记录代理回执和环境结果。
- [IGG，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.2703/) 讨论受可见性限制的交互定位。[ClickWise，2026 年 12 月预印本](https://arxiv.org/abs/2612.11116) 分开评估缺失、遮挡和禁用。本次把这些情况分开构造，并额外引入像素相同但节点或处理器改变的测试。
- [Signal-Driven Observation，ICML 2026 FAGEN 研讨会](https://arxiv.org/abs/2606.06708) 讨论如何减少无关的整页观测。本次把目标证据限制在本地，返回控件类型和事件状态。浏览器仍需在提交时重新扫描和检查目标。

这些论文提供设计和评测思路。本次没有复现上述论文的完整实验，也没有使用其分数进行横向排名。
