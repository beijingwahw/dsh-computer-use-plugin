# 基于 DeepSeek Harness (DSH) 构建的 Computer Use 插件

**中文** | **[English](#english)**

**2026-12-20 桌面延迟与重启恢复**　局部判稳与全屏证据共用同一帧。Windows 和 Linux 已实测应用输入及 24 步浏览器任务，恢复时能定位早期记录偏差。macOS 原生运行待验证。[对照数据、故障实验和适用范围](docs/computer-use-audit-2026-12-20.md)

**2026-12-19 按职责合并与启动优化**　`npm run pack:compact` 在独立目录生成紧凑安装包，保留现有插件入口、工具入口和开发构建。新包会核对模块归属、离线词典、工具定义及两种导入顺序。[职责划分、复验和适用范围](docs/runtime-consolidation-2026-12-19.md)

**2026-12-19 点击目标与旧模块清理**　具名点击先核对完整标签、控件类型和位置。目标不唯一、被弹窗遮挡或落在已知禁用区域时，策略不再改点相近文字。截图标注统一由物理服务绘制，旧监听器的迟到结果会被丢弃。[设计、对照实验和迁移说明](docs/target-evidence-2026-12-19.md)

**2026-12-19 输入排队与 OCR**　过期的普通输入会退出队列，发送前再次检查剩余时间。已启动的动作仍独占设备直到结束，释放按键等清理义务保留。同一识别器上并发读取完全相同的图片只识别一次，每位调用方可独立取消，完成后不缓存结果。[机制、对照实验与复现](docs/queue-deadlines-2026-12-19.md)

**2026-12-19 任务时限与提交通知**　自主循环将剩余时间传给感知、决策和核验，排队输入在出队时复核。宿主可提供 `choiceSettlement.onCommit` 唤醒查询，通知本身不能证明成功。模型请求取消覆盖读取正文和重试退避。已发出的操作及清理仍需等待结果。[研究、测量与接入说明](docs/latency-budgets-2026-12-19.md)

**2026-12-19 选择操作的提交确认与恢复**　接入业务系统的宿主可在 `webBrowserDriver.choiceSettlement` 绑定一个操作号、一个原始控件和一条业务记录。浏览器回执丢失时，驱动使用独立连接复核原控件，同时查询应用的实际提交记录。写后默认等 500 毫秒，仍不确定就停止。进程退出后可用根入口的 `checkBrowserChoiceSettlement` 只读查询。该模式不提供续跑或自动补写，要求应用支持单次操作号和一致的业务回读。普通网页维持原有恢复策略。[接入示例与实验边界](docs/browser-choice-recovery-2026-12-19.md)

**2026-12-17 触控超时与后续任务**　原生 Chromium 连接会在触控复核到期时停止等待未决回复，尝试取消一次。若没有确认终止，当前插件进程会拦截同一调试端口和页面目标上的后续操作。先核对上一次的实际效果，再使用新页面目标。重连或刷新同一页面不会清除记录。[测试、恢复与边界](docs/browser-contact-deadline-2026-12-17.md)

**2026-12-17 数值任务的输入恢复**　在已启用数值反馈的独占 Chromium 练习页，宿主可另开 `autonomyBrowserNumericTouch`。预览确认 `numeric.pointer_type` 为 `touch` 后，所有按钮使用单点触控。按下回执丢失时尝试取消一次，松开结果不明时停止。默认关闭，不自动切换输入设备。取消无法撤销页面已经产生的效果。[验证和适用范围](docs/browser-numeric-touch-2026-12-17.md)

**2026-12-17 数值反馈**　在可信、独占的 Chromium 练习页，可用 `生成一个偶数，然后点击提交。`，或按明确的上下界提示逐步缩小猜测区间。每步复核控件、反馈和剩余预算。输入回执不明时停止，禁止自动重放。宿主开关 `autonomyBrowserNumericFeedback` 默认关闭。[配置、实测与限制](docs/browser-numeric-feedback-2026-12-17.md)

**2026-12-17 可见图形计数**　在可信的独占 Chromium 页面，可用 `数出方块总数并填入「合计」，点击「核对」。`。逐个核对画面与页面元素，来源改变就停止。宿主开关 `autonomyBrowserVisualCount` 默认关闭。[配置、实测与限制](docs/browser-visual-count-2026-12-17.md)

**2026-12-17 几何落点搜索**　可信、允许替换标记的 SVG 画板可选 `autonomyBrowserPointSearch`。按实际标记与连线误差比较 3 像素内的校正位置，至多一次独立授权的替换。默认关闭。[权衡与实测](docs/browser-point-search-2026-12-17.md)

**2026-12-17 目录树导航**　在宿主授权的独占 Chromium 页面，可用 `在文件树中查找并点击「笔记」。`，有同名项时可指定 `点击树路径「资料」>「笔记」。`。每次只展开一个分支，遇到歧义或回执丢失就停。默认关闭。[配置、限制与实测](docs/browser-tree-navigation-2026-12-17.md)

**2026-12-17 区域滚动**　在已授权的独占 Chromium 页面，可用 `将文本框「备注」滚动到底部。` 或 `Scroll region "Notes" to the top.`。逐段核验滚动位置，提交需要明确指令和单独授权。[适用范围、异常处理和实测](docs/browser-region-scroll-2026-12-17.md)

**2026-12-17 动态图形菜单**　在已授权的独占 Chromium 页面，可用 `展开环形菜单，选择「视图」`。先确认展开，再用可见文字、扇区、无障碍树和实际命中位置绑定选项。默认关闭。[支持范围、回执和对照实验](docs/browser-radial-menu-2026-12-17.md)

**2026-12-17 表单执行与中断诊断**　预览、步数预算、逐步授权和执行回执共用一份字段计划。发现后续控件失效时提前停下，回执区分尚未发送、结果不确定、已回读和宿主已核验的记录。[设计与复现实验](docs/browser-edit-plan-2026-12-17.md)

**2026-12-17 中断后继续填写**　当应用已永久拒绝旧编号并指定唯一后继时，宿主可以通过 `replace_commit` 重新核验原任务，只填写尚未保存的字段。重新执行须授权。[协议和迟到请求实验](docs/browser-replacement-2026-12-17.md)

**2026-12-17 浏览器复核**　自动补全和数值反馈任务会在隔离环境中重新核对节点引用，按目标成组比较最新的监听函数。触控复核仍限时 350 毫秒，超时会尝试取消。[设计、延迟实验与限制](docs/browser-contact-recheck-2026-12-17.md)

**2026-12-17 自动补全触控**　独占练习页可另开 `autonomyBrowserSuggestionTouch`。预览确认 `suggestion.pointer_type` 为 `touch` 后，选项和提交按钮均使用单触点。按下后复核失败时只尝试取消一次，结束结果不明时停止。默认关闭，不能撤销已经触发的查询或页面操作。[条件和验证记录](docs/browser-suggestion-contact-2026-12-17.md)

**2026-12-17 自动补全**　在可信、独占的 Chromium 页面可用 `选择一个以「南」开头且以「昌」结尾的候选项，不要提交。`。核对实际出现的选项、可信点击和输入框回填。默认关闭，输入前缀可能向页面的数据提供方发送查询。[配置、示例与实验](docs/browser-suggestions-2026-12-17.md)

**2026-12-17 等待原操作**　使用宿主持久登记的表单，执行中断后可用原目标和 `browser_goal: "await_commit"` 短暂等待后台受理或结算。只读复查，不重发操作。首次完整一致的事件会约束后续历史，成功仍需重新验证稳定状态。[使用条件和故障实验](docs/settlement-prefix-2026-12-17.md)

**2026-12-17 提交中断恢复**　宿主可以在首次输入前持久登记操作。即使进程退出且未返回引用，也能用 `browser_goal: "recover_commit"` 查询原操作，不重发输入。适用于提供独立事务日志的版本 4 字段计划。[接入与崩溃实验](docs/browser-dispatch-2026-12-17.md)

**2026-12-17 手势后的可取消提交**　在独占的受信 Chromium 页面，可为放置、文字选区、排序和绘图单独启用 `autonomyBrowserGestureSubmitTouch`。鼠标手势保持原样，末步按钮使用一次可取消的触摸，默认关闭。[取消与丢包实验](docs/browser-gesture-submit-2026-12-17.md)

**2026-12-16 多对象放置**　在独占的受信页面上，按颜色或形状将图形放进一个或两个框，中断后重新请求会复核整组位置并保留已就位对象。释放回包丢失不自动重放。`autonomyBrowserPlacement` 默认关闭，练习页的隐式提交另需授权。[使用说明与实验](docs/browser-placement-2026-12-16.md)

**2026-12-16 触摸取消与拖拽**　宿主可为独占的受信选择页面启用 `autonomyBrowserChoiceTouch`，默认关闭。按下后复核失败时只尝试一次取消。释放回包丢失时即使观察到点击也不自动重试。[事件证据与限制](docs/browser-contact-2026-12-16.md)

**2026-12-16 整组选项复核**　在受信的独立页面上，按行判断奇偶或选全指定原色的色块。每点一次就复核所有选项，只有明确指定的末步按钮才可执行。默认关闭，见[使用范围与实测](docs/browser-visual-choices-2026-12-16.md)

**2026-12-16 落点校正**　在确认只保留最后一个标记的受信 SVG 画板上，可按实际渲染偏移申请一次独立校正。默认关闭，见[启用条件与复核](docs/browser-point-refinement-2026-12-16.md)。

**2026-12-16 主动查看**　在受信的盖牌面板上使用 `找出数字最大的卡片，然后点击「提交」。`。逐张查看，必要时回看，最优值并列就停。默认关闭，见[启用方法和实验](docs/browser-card-choice-2026-12-16.md)。

**2026-12-16 视觉记忆**　在受信页面上使用 `按升序点击数字。`。数字被遮盖后逐步复核剩余位置。默认关闭，见[如何启用、实测和限制](docs/browser-number-order-2026-12-16.md)。

**2026-12-16 坐标与精度**　可在受信页面上尝试 `点击网格坐标（-2，1）。`，也可为作图指定误差上限。相关开关默认关闭，见[配置、实测和限制](docs/browser-geometry-2026-12-16.md)。

**2026-12-16 分层菜单**　可信页面上可用 `从菜单选择「视图」>「放大」`。仅悬停指定父项，逐层核对展开结果，末级单独点击。默认关闭，见[配置、实测和限制](docs/browser-menu-2026-12-16.md)。

**2026-12-16 首次结论的独立核验**　宿主可要求两个来源分别核对操作归属和完整记录。二者不一致时停止，避免错误副本先写入历史。详见[独立核验和 Git 竞争实验](docs/settlement-authority-2026-12-16.md)。

**2026-12-16 跨进程核对提交历史**　宿主可配置独立存储，只保存操作和阶段的密钥摘要。同一引用查到取消或冲正后，后续查询不能再把同一操作报告为已提交。业务记录只读，独立存储需要原子条件写入。[接入与实验](docs/settlement-history-2026-12-16.md)

**2026-12-16 提交核验中断后的恢复**　已观察到提交但核验超时时，原调用仍返回失败。如果宿主日志和所有状态来源已有一致记录，可用返回的引用做只读复查。已出现冲突、回退或普通读取错误时不发引用。[恢复规则和对照实验](docs/settlement-recovery-2026-12-16.md)

**2026-12-16 提交后只读对账**　宿主提供事务日志时，已受理或已成功的提交可能返回 `settlement_ref`。将原目标、该引用和 `browser_goal: "reconcile"` 一起传给 `autonomous_run`，可以核对迟到的提交、撤销及后续冲正。插件只读原数据源，不重新操作浏览器。[接入协议和测试](docs/browser-settlement-2026-12-16.md)

**2026-12-16 核对实际保存的字段**　在 `autonomous_run` 的浏览器填写指令末尾添加 `，然后核对已保存字段`，要求独立核对宿主记录中的每个字段和版本号。需要宿主提供第 4 版状态计划和可信只读数据源，缺少绑定时不输入。适用于单值、原生多选和混合填写。若应用能为本次操作预留唯一编号，可用 `，然后核对提交凭据` 要求宿主确认同一次操作已经提交。核对失败时先前操作可能已生效，请勿自动重试。[接入方法与回滚测试](docs/saved-fields-2026-12-16.md)

**2026-12-16 浏览器多选**　给 `autonomous_run` 的 `browser_goal` 指定完整选集，例如 `在「团队」中多选「蓝区」、「红区」，然后点击「保存」按钮`。仅限已绑定的可信页面与原生多选列表。宿主需开启 `autonomyBrowserText`、`autonomyBrowserFields` 和默认关闭的 `autonomyBrowserMultiSelect`。可先用 `preview` 查看编辑数。只填写空列表，保留完全匹配的选集，有冲突就停止。页面脚本可能响应已执行的编辑，失败不回滚。[原理、限制与复现实验](docs/list-selection-2026-12-16.md)

**2026-12-17 定位分歧复核**　在只读工具 `extract_ui_vision` 中设置 `agreementCheck: true`。它包含 `selectiveCheck`。原图、局部图和最终位置中任意两点相距超过空间容差的一半时，即使模型分数很高，也要求对选定位置再做一次画圈复核。默认关闭，需要支持词元概率的本机 UI-Venus。可能漏掉正确控件，返回位置仍需验证可操作性。[规则和实测](docs/agreement-grounding-2026-12-17.md)

**2026-12-16 按不确定性复核**　在本机只读工具 `extract_ui_vision` 中设置 `selectiveCheck: true`，让原图和裁剪图的首词元概率参与拒答和复核决策。包含多尺度定位、像素检查和整屏复拍。需要兼容的 UI-Venus 本地端点，默认关闭。可能拒绝正确位置，也可能放过禁用目标。若要求每次复核，可同时设置 `actionabilityCheck: true`。[用法与对照实验](docs/point-uncertainty-2026-12-16.md)

**2026-12-16 多尺度精定位**　在只读工具 `extract_ui_vision` 中设置 `scaleCheck: true`，根据原图大小选择定位方法。大图逐级裁剪，最多三次空间定位。小图沿用自适应复核，最多四次。两条路径都要求复拍整屏不变。默认关闭，局部图可能丢失上下文，无法据此判断目标是否可操作。[用法与实测](docs/scale-recovery-2026-12-16.md)

**2026-12-16 左右互换复核候选**　在本地只读工具 `extract_ui_vision` 中，`pairedCheck: true` 可以在部分未解决的分歧上比较两个局部画面。交换位置后仍需指向同一个原始候选。此选项含自适应复核，默认关闭，不能保证目标可操作。[使用方法与评测](docs/paired-grounding-2026-12-16.md)

**2026-12-16 用控件描述核对指令**　在本地 `extract_ui_vision` 中可选 `identityCheck: true`。读图模型只看标记，不接收目标指令，随后仅用文字比对。可叠加 `actionabilityCheck`。复拍整屏有变化就不给坐标。默认关闭，可能拒绝正确目标或误认相似控件，不执行点击。[用法和局限](docs/independent-reading-2026-12-16.md)

**2026-12-16 视觉定位出现分歧时追加核验**　在本机 UI-Venus 的 `extract_ui_vision` 中设置 `adaptiveCheck: true`，可让放大图在两个候选位置中复核一个。新增路径只返回坐标，不执行输入。默认关闭。[用法、证据和拒答边界](docs/visual-arbitration-2026-12-16.md)

**2026-12-16 切换网页面板并核对结果**　宿主启用 `autonomyBrowserPanelActions` 和 `autonomyBrowserExplore` 后，可要求“切换到「复核」标签页”。再开启 `autonomyBrowserSequence` 可要求“展开「预览」折叠区，然后点击「继续」按钮”。后续按钮仅在新面板内查找。默认关闭，原生按下可能产生影响。[配置、实测与局限](docs/browser-panel-actions-2026-12-16.md)

**2026-12-16 指定对话框中的按钮**　宿主开启 `autonomyBrowserDialogs` 后，可以请求“关闭「预览」对话框”或“在「预览」对话框中点击「取消」按钮”。关闭操作还会核对原弹窗是否消失。通用点击路径遇到占据页面布局的对话框会停止。默认关闭，原生按下可能产生影响。[权限、实测与局限](docs/browser-dialog-2026-12-16.md)

**2026-12-16 连续点击时跟随按钮重排**　宿主开启 `autonomyBrowserSequenceReflow` 后，原生按钮序列可以在前一次点击得到确认后重新测量其余按钮。只有同一批按钮稳定且逐项通过复核，才会提出下一步。默认关闭，已发出的按下或点击可能生效。[使用、实测与限制](docs/browser-sequence-reflow-2026-12-16.md)

**2026-12-16 连续点击前复核后续按钮**　浏览器原生序列会在按下前、松开前检查已绑定的后续按钮。若后续按钮换了处理器、无障碍名称或落点被遮挡，执行器会停止。宿主可另开 `autonomyBrowserLayeredButtons`，在同一指令的多个同级按钮互相遮挡时寻找可点击区域。默认关闭，已按下的事件可能产生影响。[使用、证据与局限](docs/browser-sequence-regions-2026-12-16.md)

**2026-12-15 识别紧邻边框或正文的短标签**　给只读工具 `extract_ui_vision` 传入 `{"target":"标有 ONE 的按钮","requiredLabel":"ONE","isolateLabel":true}`。如果前两次 OCR 均未确认单个词，工具会根据空隙、边框和字色尝试再读一次。复核成功且实际使用了这一步时返回 `state_anchor.labelIsolated`。默认关闭。大字距、邻接标点和同名控件仍可能引发误认，详见[连续操作与混淆测试](docs/word-boundary-2026-12-15.md)。

**2026-12-15 在候选点复核可见文字**　给只读工具 `extract_ui_vision` 传入 `{"target":"工具栏中的保存按钮","requiredLabel":"保存"}`，要求本地 OCR 在落点附近读到指定文字。若文字不符、缺少语言包或复核区域变化，就不给坐标。需要开启 OCR 并在宿主工作目录准备对应的 Tesseract 语言包，详见[实验与配置](docs/label-check-2026-12-15.md)。此选项不能证明控件可点击。

**2026-12-15 视觉定位时复核两个候选**　在本机配置 UI-Venus 后，可用 `extract_ui_vision` 传入 `{"target":"工具栏上的筛选按钮","quorumCheck":true}`。原图与裁图不一致时，按候选间距选择第三个视图。近距离时可返回裁图候选，回执为 `crop-focus-agreement`。若再加 `"contextCheck":true`，优先保留偏移全屏确认的原点。仅在它未确认原点却确认了附近裁图候选时改选，回执为 `crop-context-agreement`。两种策略都只读，默认关闭，均不能与 `focusCheck` 同时开启。新坐标仍可能指向错误控件，使用前需核对。详见[定位方法与公开任务对照](docs/view-quorum-2026-12-15.md)。

**2026-12-15 点击前复核 Windows 控件**　在默认焦点保护开启、Windows UI 自动化可用时，`find_text` 可将主屏截图中的文字与按钮、链接、复选框、单选按钮或选项卡绑定。调用 `{"screenshot_id":17,"keyword":"Review","require_control":true}` 要求绑定成功，也可搭配 `row_label` 或 `card_label`。只有返回 `control_check:"bound"` 才使用该点与原截图编号调用 `click_mouse`。系统会在发送前复核像素、控件身份、位置、状态及接收窗口。拒绝后请重新截图定位。省略 `require_control` 时，缺少可用控件的界面仍可走原来的视觉路径。绑定不代表点击已成功，仍需检查应用结果。详见[验证方法与适用范围](docs/frame-control-2026-12-15.md)。

**2026-12-15 从截图按行定位**　拿到主屏截图编号后，调用 `find_text`，例如 `{"screenshot_id":17,"keyword":"Open","row_label":"HARBOR"}`。对于带边框的卡片，可用 `card_label` 指定完整标题，与 `row_label` 二选一。它在这张截图的原图上查找文字，只有唯一匹配时才返回 `state_anchor.point`。目视确认并取得操作授权后，把整个 `point` 和 `target_description` 交给 `click_mouse`。输入前会再检查行名和按钮文字。请同步升级并重启物理服务。详见[用法、实测与限制](docs/row-target-2026-12-15.md)。

**密集表格**　同一接口支持按横线划分的表格。RapidOCR 会复读短行名和同一行的带框按钮，可用时再用本机 Windows OCR 交叉检查。点击前还会检查行名列和同排其他按钮。没有 Windows OCR 时，行线连续且首列对齐的表格也可只识别标识列和候选行。发生冲突时，请重新截图确认。见[适用条件](docs/dense-rows-2026-12-15.md)和[仅用 RapidOCR 的对照测试](docs/portable-rows-2026-12-15.md)。

**2026-12-15 截图点击与行归属**　主屏截图绑定的 `click_mouse` 会检查文字末尾变化，以及同形按钮所属的行或卡片是否换位。原按钮消失时也会从旧截图查找线索。检测到风险会停止发送，需重新截图定位。普通和原子入口共用同一落点。写入失败后原截图编号作废，回执中的 `delivery` 区分 `not_sent` 和 `unknown`。详见[适用范围与实测](docs/click-boundary-2026-12-15.md)。

**2026-12-15 相似控件复核**　截图点击前会查找移动后的相似图标，并核对重复按钮旁的标签是否一起换位。固定工具栏外的刷新对判断影响更小。检查只会阻止可疑点击，不修改点击目标。详见[对照实验与使用边界](docs/click-identity-2026-12-15.md)。

**2026-12-15 截图点击复核**　主屏的 `take_screenshot` 或 `zoom_inspect` 返回 `screenshot_id` 后，调用 `click_mouse` 时传入该编号、`coordinate_space="screenshot"` 和图内归一化坐标。配套物理服务在输入锁内重新取图，目标变化、附近出现相似控件或原帧被淘汰时可能拒绝点击。请重新截图定位。旧服务需要同步升级并重启。直接传全屏坐标不使用这项检查。详见[评测与限制](docs/click-frame-2026-12-15.md)。

**2026-12-15 同帧批量定位**　向 `find_text` 传入 `{"pointer":true,"keyword":"框出总计","additional_pointers":["框出小计","框出税额"]}`，最多八个目标共用一张截图，`state_anchor.pointers` 依原顺序返回，未找到的目标保留 `null`。仅供只读定位。见[批量复验](docs/text-layout-2026-12-15.md#同一帧上的多目标定位)。

**2026-12-15 单据字段定位**　[原理与复验](docs/text-layout-2026-12-15.md)。`find_text` 开启 `pointer=true` 后支持 `框出小计的边界框`、`Box the change due.` 等请求。只返回位置估计，无法核实金额或身份信息。对普通收据可能在同一帧上做两次本地 OCR。需要开启 OCR 并安装对应语言包。

**2026-12-15 字符与光标定位**　[使用与评测](docs/text-pointer-2026-12-15.md)。在 `find_text` 设置 `pointer=true`，例如 `定位「松林」中「松」和「林」之间的光标`、`「松林」的边界框` 或 `Position before "Review"`。返回未验证的归一化点位或矩形，不点击、不输入。拖选范围仍用 `selection=true`，两种模式互斥。

**2026-12-15 按样式选字**　[离线交互演示](docs/text-style-demo.html) · [结果与适用范围](docs/text-style-2026-12-15.md)。同一句话出现两次时，可指定 `选中红色「备注」。` 或 `Highlight the bold red text.`。网页执行会在拖动前后复核样式，有多个匹配时请指定段落或组号。`find_text` 的截图模式仅提供未验证的端点估计。

**2026-12-15 文字选区**　[实测与限制](docs/browser-highlight-2026-12-15.md) · [离线演示](docs/browser-highlight-demo.html)。可信隔离页面启用 `autonomyEnabled`、`autonomyBrowserHighlight`、`autonomyBrowserSequence`，预览 `选中第2段中的「蓝色」。` 用真实鼠标拖动，回读选区和起止节点。只有明确要求才会继续点击。截图可调用 `find_text`，传入 `selection=true` 和同样的指令，仅估计端点。

**2026-12-15 列表重排**　[实测与限制](docs/browser-reorder-2026-12-15.md) · [轨迹回放](docs/browser-reorder-results.html)。仅在可信的独立排序页面启用 `autonomyBrowserReorder` 和序列操作。

**2026-12-14 弹出日历**　[技术报告和测试](docs/browser-calendar-2026-12-14.md) · [跨年闰日演示](docs/browser-calendar-demo.html)。在可信隔离的 Chromium 页面启用 `autonomyEnabled`、`autonomyBrowserCalendar`、`autonomyBrowserSequence`、`autonomyBrowserExplore`。先预览 `选择日期「2028年2月29日」，点击「应用」。` 每次翻月后重新核对公历网格，选日和提交分开授权。斜杠日期须明确配置顺序。

**2026-12-14 数值控件**　[实测与配置](docs/browser-range-2026-12-14.md) · [离线调音台](docs/browser-range-demo.html)。试用 `将滑块依次调到[6,-2,4]，点击「应用」。` 在可信隔离页面启用 `autonomyEnabled`、`autonomyBrowserSequence` 和 `autonomyBrowserRanges`。先预览，每个调整步骤包含多次方向键输入。中途停止可能留下部分改动。

**2026-12-14 图形选择与计数**　[实测与配置](docs/browser-figure-2026-12-14.md) · [离线实验](docs/browser-figure-demo.html)。试用 `点击唯一的蓝色矩形右侧的红色圆形。` 或 `数出图中红色圆形的数量，点击对应的数字按钮。` 在可信隔离页面启用 `autonomyEnabled` 和 `autonomyBrowserFigures`，先预览。纯计数问句默认不执行，专用答题页另需开启 `autonomyBrowserFigureAnswers`。

**2026-12-14 浏览器点选校准**　[测量与用法](docs/browser-calibration-2026-12-14.md) · [本地演示](docs/browser-calibration-demo.html)。可选 `autonomyBrowserPointCalibration` 从同一画板的两次独立成功操作中估计鼠标与标记的偏移。默认关闭，最多补偿 3 个 CSS 像素。发现偏移改变时停止提交。

**2026-12-14 连续鼠标操作与几何核验**　[实测与用法](docs/browser-spatial-2026-12-14.md) · [拖放演示](docs/browser-spatial-demo.html)。试用 `将圆形拖到矩形框中心，点击「核对」。` 在可信隔离绘图页固定浏览器目标，打开 `autonomyEnabled`、`autonomyBrowserSpatial` 和 `autonomyBrowserSequence`，先预览。空间操作在 Chromium 内发送真实鼠标事件，需要本机图像处理。中断后已发生的拖动可能保留。

**2026-12-14 页面取数与计算**　[实测与用法](docs/browser-derive-2026-12-14.md) · [离线工时表](docs/browser-derive-demo.html)。试用 `计算「工时」列的总和，填入「结果」，点击「核对」。` 固定可信页面，启用 `autonomyEnabled`、`autonomyBrowserText` 和 `autonomyBrowserTransfer`，先预览。仅用于非敏感数据。宿主会读取原始运算数据并复算，数据变动会中止后续动作，已写入的内容可能保留。

**2026-12-14 跨页查找与比较**　[实测与用法](docs/browser-pages-2026-12-14.md) · [离线演示](docs/browser-pages-demo.html)。试用 `跨页查找「观测次数」最大的行，点击「查看」。`。固定可信页面，启用 `autonomyEnabled`、`autonomyBrowserExplore` 和 `autonomyBrowserSequence`，先预览再执行。文字搜索另需 `autonomyBrowserText`。按实际行数定位第几条，姓名和极值要读到末页才能确认唯一。最多 8 页，每页最多 12 条。翻页也会触发脚本，点击回执与业务验证分开报告。

**2026-12-14 跨屏填写长表单**　[使用与实测](docs/browser-scroll-2026-12-14.md) · [离线演示](docs/browser-scroll-demo.html)。试用 `滚动并从记录填写草稿，{"项目名称":"春日手记","展览简介":"植物与城市的季节观察","场地 > 城市":"杭州"}`。在可信页面上开启下方草稿权限和 `autonomyBrowserExplore`。预览只计算路线，执行时逐屏核对，再按指令顺序填写。每次滚动单独计步。滚动和输入可能触发页面脚本。

**2026-12-14 按记录填写草稿**　[用法、评测与边界](docs/browser-grounding-2026-12-14.md) · [离线演示](docs/browser-record-demo.html)。试用 `从记录填写草稿，{"开票信息 > 城市":"宁波","收货信息 > 城市":"杭州","备注":"春季样本"}`。无需站点模板。仅在整组字段有唯一匹配时填写，保留已有相同值，遇到冲突停下，最后只核对。需开启 `autonomyEnabled`、`autonomyBrowserText`、`autonomyBrowserForms` 并绑定可信页面。请先预览，仅用非敏感数据，编辑可能触发自动保存。

**2026-12-14 跨布局按行填写**　[配置、对照实验与限制](docs/browser-layout-2026-12-14.md) · [可变布局演示](docs/browser-layout-demo.html)。试用“按行填写，在「地区」中输入「西湖」，在「类别」中输入「游记」，在「年份」中输入「1954」，然后核对”。需开启 `autonomyEnabled`、`autonomyBrowserForms` 和 `autonomyBrowserText`。按钮需明确指定，检索别名需另行配置。仅用于可信、非敏感页面，编辑可触发自动保存。

**2026-12-14 混合表单与草稿核对**　[配置、研究与复现实验](docs/browser-form-2026-12-14.md) · [离线演示](docs/browser-form-demo.html)。示例为“选择单选项「上午」，勾选「摘要」，在「城市」中输入「杭州」，然后核对”。开启 `autonomyBrowserForms` 和 `autonomyBrowserText`，涉及选项时再开启 `autonomyBrowserChoices`。默认关闭。草稿不会主动点击保存，编辑仍可能触发页面自动保存。搜索模板另由宿主配置，仅用于可信页面的非敏感查询。

**2026-12-14 网页来源核对与填表**　[配置、论文与实验](docs/browser-transfer-2026-12-14.md) · [离线演示](docs/browser-transfer-demo.html)。开启 `autonomyBrowserText` 和 `autonomyBrowserTransfer` 后，可按键名把同页表格或文本区的值填入空白文本框。示例为“按标签将表格中的值填入表单，然后点击「保存」按钮，然后确认状态「已保存」”。可用宿主第 3 版状态计划在输入前核对独立来源。两个开关默认关闭，仅限可信页面和非敏感数据。停止后可能保留已发生的自动保存。

**2026-12-14 浏览器多类型表单与聚焦**　[使用说明、研究与评测](docs/browser-fields-2026-12-14.md) · [离线演示](docs/browser-fields-demo.html)。在普通文本表单基础上，`autonomyBrowserFields` 支持按类型混填日期、时间、月份、本地日期时间、数值和单选下拉框。斜杠日期的顺序需由宿主明确指定。独立的 `autonomyBrowserFocus` 可按名称或单行、单列中的序号聚焦文本框，分别记录焦点到达和保留情况。两个开关均默认关闭。

**2026-12-14 浏览器文本表单与自动保存**　[配置、研究与对照实验](docs/browser-text-2026-12-14.md) · [离线演示](docs/browser-text-demo.html)。宿主开启 `autonomyBrowserText` 后，可以按名称填写同一页的普通文本框，核对其他字段保持原样，再点击指定按钮。已符合要求的字段会跳过，已有不同内容的字段会阻止执行。自动保存可逐步核对数据库或文件记录。文本事件由 DOM 合成，仅适合非敏感数据，默认关闭。

**2026-12-14 浏览器鼠标输入与逐步业务核验**　[配置、原理与配对实验](docs/browser-mouse-2026-12-14.md) · [离线演示](docs/browser-mouse-demo.html)。开启 `autonomyBrowserNativeInput` 后，插件通过 Chromium 发送鼠标按下和松开，验证实际收到的指针事件，并在松开前复查目标。连续按钮任务可使用第 2 版宿主状态计划，每一步独立核对数据库或文件记录。两个功能可独立使用。鼠标输入默认关闭，按下本身可能产生副作用，结果不确定时不自动重试。

**2026-12-14 浏览器按钮可点击区域**　[配置、研究与鼠标重放结果](docs/browser-reach-2026-12-14.md)。开启 `autonomyBrowserReachCheck` 后，直接按钮任务和同页连续按钮任务会核对无障碍名称、命中节点和落点周围的区域。如果按钮中心被同一指令里的另一个同级按钮遮挡，插件会尝试定位前者仍可点击的部分。未知遮挡会阻止这个尝试。该功能默认关闭，回执坐标用于复核，实际操作仍使用 DOM 点击。

**2026-12-14 同页连续点击与等待**　[使用说明、论文和对照评测](docs/browser-sequence-2026-12-14.md) · [本地演示](docs/browser-sequence-demo.html)。宿主启用 `autonomyBrowserSequence` 后，支持“点击「生成预览」按钮，等到「核对结果」按钮出现后点击它，等到「完成」按钮出现后点击它，然后确认状态「已完成」”。每一步单独核对权限与目标，可按网页收到上一次点击的时间等待。仅限绑定文档，默认关闭，中止后已发生的操作可能保留。

**2026-12-14 具名按钮的区域复核**　[启用条件、遮挡处理和实测](docs/button-regions-2026-12-14.md)。宿主启用 `autonomyIconRegionCheck` 和原生控件操作后，`CLICK ICON: "Search" button` 可以在视觉定位前选出按钮内避开其他控件的位置。两次定位必须落在指定按钮内。重叠时还要复核实际落点。要求窗口和控件实例绑定，默认关闭。已知准确控件名称时，也可直接用无需视觉推理的 `CLICK CONTROL`。

**2026-12-14 保留整屏的局部放大复核**　[用法、论文和配对评测](docs/focus-grounding-2026-12-14.md)。`extract_ui_vision` 新增 `focusCheck`。全图和裁图给出不同坐标时，放大候选周围的行列，同时保留远处的标题和标签。与 `contextCheck` 同开时，两次追加复核都须通过。自主图标操作由宿主单独开启 `autonomyIconFocusCheck`，仅适用于有唯一精确原生名称的按钮或标签页。默认关闭，可能误认或拒绝可见目标。

**2026-12-14 在指定面板内完成表单**　[操作方法、延迟加载与故障对照](docs/browser-scoped-forms-2026-12-14.md)。宿主同时开启 `autonomyBrowserExplore` 和 `autonomyBrowserChoices` 后，支持“在「通知」标签页中勾选「摘要」，选择单选项「每周」，然后点击「保存」按钮，然后确认状态「已保存」”。只读预览不会打开面板。执行时进入指定区域再核对目标与剩余步数，部分修改可能保留。指定面板里的单击也能等待延迟出现的目标。

**2026-12-14 网页选项与提交前复核**　[操作示例、研究依据与对照实验](docs/browser-choices-2026-12-14.md)。宿主启用 `autonomyBrowserChoices` 后，`browser_goal` 可以执行“勾选「提醒」，取消勾选「广告」，选择单选项「每周」，然后点击「保存」按钮”。仅点击状态不符的选项，每步核对整组选项，最后再点击指定按钮。支持叠加页面提示与独立写入验证。默认关闭，失败时先前的修改可能保留。

**2026-12-14 独立验证网页写入**　[宿主接入、故障对照与限制](docs/browser-state-2026-12-14.md)。可选配置 `autonomyBrowserStatePath` 或只读宿主接口 `browserStateSource`。执行前核对原值和版本，执行后确认指定字段发生变化、其余字段保持不变。两种来源都配置时须同时通过。回执区分页面事件、页面提示、独立状态与原有终局检查。默认关闭。

**2026-12-14 网页面板搜索和结果核对**　[示例、原版任务和失败分析](docs/browser-panels-2026-12-14.md)。宿主明确启用 `autonomyBrowserExplore` 后，`browser_goal` 支持“切换标签页，找到并点击「帮助」链接”和“在「账户」标签页中点击「保存」按钮，然后确认状态「已保存」”。每次切换都独立审批、复查选择状态和可见性。可单独要求核对新出现的页面状态。搜索失败时面板可能已经改变。默认不探索。

**2026-12-14 网页控件点击**　[操作范围、验证与局限](docs/browser-goal-2026-12-14.md)。宿主明确绑定本机 Chromium 的目标标签页和完整网址后，`autonomous_run` 可用 `browser_goal: "preview"` 预览“点击「帮助」链接”，执行时使用 `"execute"`。支持具名按钮、同源链接，以及有链接样式和直接点击处理器的文字。系统会核对节点和处理器身份，只报告网页点击事件。需要敏感级或更高授权。浏览器配置默认为空。

**2026-12-13 点击前核对控件实例**　[机制、复现实验和局限](docs/control-identity-2026-12-13.md)。配套 Windows 物理服务提供实例信息后，具名原生点击和图标点击会自动核对控件身份。输入锁内复查落点周围四个位置和中心，变化或超时即停止。宿主可设置 `autonomyRequireControlIdentity: true` 拒绝缺少实例信息的旧服务。新支持单独的 `点击「帮助」链接`，需要明确的原生链接角色、实例证据和至少敏感级授权。

**2026-12-13 图标可用性复核**　[用途、复现与误拒风险](docs/point-review-2026-12-13.md)。本地视觉工具 `extract_ui_vision` 可传 `pixelCheck: true`，在两次定位一致后排查低对比度和弹窗外变暗的区域，无需额外推理。使用 `actionabilityCheck: true` 时还会用圈出目标的截图询问本机模型。自主图标操作由宿主配置 `autonomyIconPixelCheck` 和 `autonomyIconActionabilityCheck` 控制。默认关闭，可能漏掉可用控件，不会自动关闭弹窗或启用控件。

**2026-12-13 无名输入框**　[空间定位、复现实验与局限](docs/field-layout-2026-12-13.md)。启用 `autonomyNativeText` 后，可先用 `native_goal: "preview"` 查看“在「城市」中输入「杭州」”的候选位置。依靠标签推断的无名输入框只供预览，执行时须明确说“在「城市」右侧的输入框中输入「杭州」”或指定“下方”。标签、方向、控件身份或回读不符时停止。需要配套升级物理服务。

**2026-12-13 文本表单**　[用法、保护边界与实测](docs/native-text-2026-12-13.md)。默认关闭的 `autonomyNativeText` 支持在主屏前台窗口用“在「城市」中输入「杭州」”填写空白输入框，已有相同值时只核对。内容冲突、只读、焦点偏移或整表回读失败会停止，先前的更改可能保留。末尾按钮必须明确指定，并通过敏感操作审批。

**2026-12-13 表单批量核对**　[研究依据、用法与实测](docs/native-readback-2026-12-13.md)。宿主启用 `autonomyNativeBatchReadback` 后，单窗口和跨窗口的 `native_goal` 可以在一步中同时核对相邻、已经正确的复选框。每个字段都经过宿主审批和独立命中检查。每次真实点击仍需单独决策。默认关闭，预览可查看分组及预计步数。

**2026-12-13 跨窗口同步选项**　[研究依据、用法与配对实验](docs/native-transfer-2026-12-13.md)。开启默认关闭的 `autonomyNativeTransfer` 后，给 `autonomous_run` 传入只读的 `sourceWindowId` 和前台的 `windowId`，用 `native_goal: "preview"` 预览“将「每周提醒」复选框同步到「通知」”。执行时只点击需要改变的目标复选框，来源变化或目标状态不符会停止，先前的修改可能保留。限 Windows 主屏，来源名称最多 19 个字符。

**2026-12-13 等待新控件和核对结果**　[分阶段执行、论文、计时与失败分析](docs/native-transitions-2026-12-13.md)。开启默认关闭的 `autonomyNativeTransitions` 后，`autonomous_run` 支持“点击「打开」按钮，等到「下一步」按钮出现后点击它，然后确认「完成」按钮出现”。预览区分当前目标与待确认目标。执行时只在原前台窗口逐步核对，失败时可能已发生部分点击。原版 MiniWoB++ 计时任务首批完成 39/40。

**2026-12-13 英文选词与重绘复查**　[配置、论文、失败样本与复跑命令](docs/word-choices-2026-12-13.md)。`autonomyNativeWordChoices` 允许用中英文明确要求选择英文近义词，预览会说明每个词匹配到哪个复选框。MiniWoB++ 原版近义选词任务从 0/100 提高到 51/100。`autonomyNativeReobserve` 可在短暂重绘后复查画面，原版长表单结果有升有降。两项默认关闭。

**2026-12-13 中英文控件指令**　[只读预览、执行示例、研究依据与复测](docs/native-goal-2026-12-13.md)。宿主启用具名控件后，`autonomous_run` 可以直接接收“勾选「提醒」，然后点击「下一步」按钮”。用 `native_goal: "preview"` 查看顺序、需点击的控件和风险，用 `"execute"` 重新核对后执行。支持当前前台窗口内的按钮、标签页、复选框和单选按钮。

**2026-12-13 复选框状态**　[使用方法、Windows 验证与配对结果](docs/checkbox-state-2026-12-13.md)。宿主开启 `autonomyNativeControl` 后，`CHECKBOX ON: "通知"` 和 `CHECKBOX OFF: "通知"` 先确认状态，只在必要时点击一次，并重新读取结果。对 20 张有预选项的隔离表单，目标状态路径完成 20 张，逐项点击对照完成 0 张。实验使用改造了初始状态的 MiniWoB++，不代表官方榜单成绩。

**2026-12-13 具名控件**　[用法、论文与隔离复测](docs/native-control-2026-12-13.md)。宿主可开启默认关闭的 `autonomyNativeControl`，用 `CLICK CONTROL: "搜索"` 点击唯一同名按钮、标签页或复选框。MiniWoB++ 两步任务 80 个布局中，使用窗口上下文的图标路径完成 69 个，具名路径完成 80 个。两种浏览器适配器复测结果一致。此结果仅覆盖给定明确名称的操作。

**2026-12-13 上下文复核**　[完整 OSWorld-G 定位结果、两步任务和复验指南](docs/context-view-2026-12-13.md)。可选的第三视图在两次判断不一致时保留原始窗口上下文。MiniWoB++ 同一两步任务的 40 个布局中，具名按钮执行成功数从 20 增至 35。纯视觉 OSWorld-G 上也出现了额外误报，默认关闭。只读工具参数为 `contextCheck`，自主执行的主机配置为 `autonomyIconContextCheck`。

**2026-12-13 本地视觉**　[安装、调用示例、论文依据与配对评测](docs/local-vision-2026-12-13.md)。`extract_ui_vision` 支持描述图标并返回经过裁图复核的坐标。指定前台窗口后，`autonomous_run` 支持 `CLICK ICON: 工具栏里的放大镜`，执行前再核对原生控件。六组 MiniWoB++ 单击任务中，视觉工具成功 99/120，OCR 对照成功 37/120。完整桌面长任务仍待验证。

**2026-12-13 更新**　[视觉定位复用与派发前检查的研究、配对结果和复验命令](docs/visual-freshness-2026-12-13.md)。自主环现在会在点击和拖拽前核对落点附近的像素。窗口平移后，相同内容的定位结果会按新原点回算。Windows 探针确认控件已禁用时，点击预检会拒绝派发。

基于 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 构建的 Computer Use 插件。插件可以只用截图定位和操作控件。在支持 UI 自动化的环境中，还可以利用结构探针复核控件位置、交互状态与焦点。

## 核心特性

- **纯视觉 Grounding (Vision-Only)**：无需 Accessibility API，跨平台（Win/Mac/Linux），支持操作云端沙箱、RDP 甚至游戏界面
- **Set-of-Mark (SoM) 视觉辅助**：截图自动叠加网格、绿色鼠标准星与元素编号框，并在状态锚点中附带图例说明，消灭大模型坐标幻觉
- **智能上下文管理**：滑动窗口 + 图像降级为文字摘要，无论截多少图，模型永远只看到最新 N 张 + 历史文字占位符。图像投递按宿主版本自动选道（兼容矩阵）：DSH rc.6 走附件服务直达模型（imageDelivery，工具结果图像块），旧宿主走 `llm/pre-request` 注入；两者皆缺席时诚实降级为纯文本锚点，绝不伪造
- **状态锚点协议**：所有工具返回 `{status, state_anchor, next_step}` 三段式结构化反馈，`MANDATORY` 指令强制 ReAct 验证闭环
- **Planner-Actor 双层架构**：`start_complex_task` 元工具自动将长程任务拆解为原子操作并逐步执行，子任务失败即 fail-fast
- **企业级安全四守卫**：坐标边界校验、连续失败熔断、敏感操作审计、弹窗联动拦截（waterfall 短路语义）
- **全量桌面操作**：截图、点击、输入、滚动、快捷键、拖拽、标签页/窗口切换、弹窗处理
- **通用子进程监督**：终局观察、本地脑归属取证与环境整形共用 `execFileBounded`；保留正常 `execFile` 输出/错误语义，后代继承 stdio 导致 `close` 永不结算时由独立 watchdog 杀直接子进程、关闭父侧流并 `ETIMEDOUT` 收敛，绝不重放
- **PG-5 语义中央凹**：`ask_vlm` 在中央凹开启时，以 intent 文本相关度 × `uiMemory` 召回显著性 × 世界模型 4×4 点击格注意包络融合注视心；弱证据不移动注视，无 intent 不读旁路且 Γ2 出图逐字节不变。16 对同 token 预算夹具中任务区高频细节保留 **16/16 vs 几何凹 0/16**；真实离线 tesseract OCR 任务词命中同样 **16/16 vs 0/16**，Wilson 区间均分离。真实 VLM grounding A/B 已跑：Edge/Notepad 4 用例×3 轮×2 臂共 24 次 canonical 请求，语义臂平均目标 IoU **0→0.0470**、平均中心误差 **227.25px→119.12px**，但两臂命中均 **0/12**，故记 **INCONCLUSIVE**、D-G95 仍在案；零网络回放 digest 一致。后续 `blur` 模式同面 A/B 仍 **0/12** 命中，平均 IoU 提升到 **0.0852/0.0852**、语义中心误差降到 **83.43px**，但每请求 token 约 **4×**，仅记准确率/成本取舍、不改生产默认。新增 opt-in `encoded`/`normalized` bbox 坐标方言；真实 A/B 仍均 **0/12** 命中，默认 `original` 不变
- **Frontier Grounding Spine**：autonomy 缺省感知统一走 typed grounding pipeline，把 VLM、OCR/UIA 专家、坐标归一、缓存/复核预算与证据溯源收口；opt-in 主动感知在候选缺失、歧义、低置信或本地专家框冲突时追加有界 ROI 趟次。真实 Edge/Notepad 3 轮 A/B：原始 VLM 命中 **0/12→4/12**、平均 IoU **0.0852→0.3480**、中心误差 **82.60px→48.33px**；本地 UIA 精炼后两臂均 **12/12**，故主动感知保持 opt-in、不改生产默认。新增 opt-in `vlmActiveRoiPlanner`：按目标尺寸、歧义、低置信、专家冲突、历史覆盖与预测残差计算信息增益/成本，让相邻多目标共享一次裁剪，并保留嵌套 ROI 坐标合成与秘密安全计划审计；默认关，脚本化 VLM 仅证明请求合并与坐标正确性，不代表真实 SOTA。新增 opt-in `autonomyPredictiveResidualRoi`：把 Predictive Planner 的模型支持首步转为一次性秘密安全残差，下一帧按量化屏型对账后只调整观察优先级，高置信匹配不扩 ROI，预测不成为事实或成功证据。新增 `--roi-planner` 四臂真实 VLM A/B（single/active/planned/residual）：同一 run 内完全相同请求复用首个成功回复，跨 run 保留方差；候选标签已有唯一本地结构化框时抑制预测残差，无唯一本地框时还要求当前 VLM 检测至少 25% 重叠且低置信/歧义。本轮 84 个逻辑请求 / 27 次网络请求 / 57 次缓存命中，原始命中 **0/12、5/12、5/12、5/12**，最终 UIA 精炼均 **12/12**；残差趟次 **12→0**，`residual` 与 `planned` 质量完全相同，实验记 **PASS（不退化）**、保持默认关闭。零网络回放 digest 一致。新增 `--no-local-evidence` 四臂 A/B：不注入 UIA/本地框且不使用 ground-truth fovea 中心，48 个逻辑请求 / 12 次网络请求 / 36 次缓存命中；当前帧佐证门在 12/12 观测中抑制已高置信覆盖的残差，四臂原始命中均 **0/12**、平均 IoU 均 **0.0852**、平均中心误差均 **81.72px**，实验记 **INCONCLUSIVE（无回退、无收益）**。门控消除了佐证前的质量回退，但未证明残差收益，默认保持不变。新增 `--shared-roi` 四用例八目标三臂真实 A/B：83 个逻辑请求 / 45 次网络请求 / 38 次缓存命中，`planned` 产生 6 次真实共享 ROI 趟次，原始目标命中从 `active` 的 3/24 提升到 7/24、平均 IoU 从 0.1735 提升到 0.2517；但两臂均引入 0.1667 误检率，本地精炼后虽均 24/24 命中却未清除误检，实验记 **FAIL（原始收益但误检回退）**，共享 Planner 保持 opt-in、默认不变。新增 opt-in `vlmCandidateScoped` 候选约束误检抑制门：`rawElements` 保持未过滤，候选标签精确子集与不含标签的计数报告单独披露，再进入本地精炼；`--shared-roi --candidate-scope` 逐层比较 raw/candidate/final 质量并绑定候选证据 digest。新增 opt-in `vlmCandidateAliases` 显式候选别名 JSON：仅按规范化 canonical/alias 组扩展候选匹配，不做模糊相似度、不改写 raw 标签；生效时可采用 canonical 本地框进行几何与角色精炼，VLM label/confidence/source 保持保真，重复解析键或解析异常拒绝移动几何。主动 ROI 规划、候选覆盖与充分性早停使用仅用于内部决策的 canonical shadow 视图，原始 raw/candidate/final 证据不改写。冲突或非法表 fail-soft 为无别名并只记录计数注记。新增 `--candidate-aliases-file` 共享 ROI 配对层：用静态显式别名表与受控 canonical 候选标签，同帧比较 exact 候选层、别名候选层与最终精炼层；别名源 digest 进入证据，ground truth 不参与别名构造，默认关闭。真实 A/B 为 84 个逻辑请求 / 46 次网络请求 / 38 次缓存命中，36/36 观测 applied；exact 层三臂均 0/24，别名候选层 `planned` 提升到 3/24，`active` / `planned` 误检率分别由 0.1667 / 0.0833 降至 0.0833 / 0.0417，alias→final 均 tie，记 **PASS（别名因子窄口径改善且无回退）**。最终命中仍为 0/24、0/24、3/24 且仍有误检，不能宣传为整体质量提升，生产默认保持不变。新增别名本地精炼修复：本地标签与 VLM 共用 canonical resolver；新增 opt-in `vlmCandidateAliasDuplicateConsolidation`，仅在唯一结构化 UIA 框存在时按置信/IoU/原序确定性合并重复 canonical 检测，raw/candidate 证据不改写，默认关闭。同一批真实 raw replies 的修复 A/B 记 **PASS**：三臂最终命中由 0/24、0/24、3/24 提升到 24/24、20/24、22/24；重复合并实验记 **FAIL**：命中/IoU 改善但 `active` / `planned` 误检率上升，因此默认继续保持关闭。真实候选约束 A/B 为 83 个逻辑请求 / 45 次网络请求 / 38 次缓存命中：`active` 与 `planned` 各移除 6 个非目标预测，候选层误检率降为 0 且目标命中/IoU 不变；最终三臂均 24/24 命中、平均 IoU 均 0.9722、无误检，候选层比较均 improved、最终层均 tie，实验记 **PASS（消除误检回退且保留原始收益）**，但最终质量相同且主动感知成本更高，生产默认保持不变。新增 opt-in `vlmLocalRefinementSufficiency` / `grounding.localRefinementSufficiency` 本地精炼充分性早停：每个候选均有唯一 VLM 检测与唯一结构化本地框时跳过冗余 ROI 趟次，只披露无标签充分性计数；候选缺失、重复或本地框不唯一时继续原主动感知路径。生产感知已经显式接线且默认关闭，仅在 `vlmActivePerception` 开启时消费。真实共享 A/B 为 36 个逻辑请求 / 12 次网络请求 / 24 次缓存命中，三臂最终均 24/24 命中、IoU 0.9722、无误检；`active` 与 `planned` 各跳过 24 趟，平均请求较新鲜对照分别下降 66.67% / 65.71%，两次运行 36/36 个臂观测首趟回复逐字一致。因早停后 `sharedRoiPasses=0`，实验诚实记为 **INCONCLUSIVE（成本下降且最终质量不回退，但无共享收益资格）**，生产默认保持不变
- **FoveaFocus Grounding**：新增默认关闭的 `vlmFoveaFocus`，把当前帧预测坐标聚成有界候选簇，按密度 warp 选择保留上下文的 ROI，并用一致性门控调节深度精炼；唯一本地结构化框冲突时切换验证中心，并复用 Active/legacy ROI 几何语义。真实 Edge/Notepad 四臂 VLM A/B：原始命中 `0/12、4/12、4/12、4/12`，`fovea` 与 `planned` 的 IoU/中心误差完全一致，最终四臂均 `12/12`；零网络回放一致，状态 **INCONCLUSIVE**，不宣称准确率、token、延迟或 SOTA 收益。真实三趟深度模式已执行，但因本地 UIA 验证锚一致性 1.0 正确停止，最大深度仍为 1，状态 **INCONCLUSIVE**；无静态本地锚三趟模式也均为 **INCONCLUSIVE**，四臂只执行 1 趟、最大深度 0，因为真实 VLM 首趟高置信且无主动感知信号；新增可选 `foveaState` 后，两帧合成动态真实 VLM A/B 首次触发最大深度 2（5 次 `fovea-consistency`），但 `fovea` 命中 0/9、平均 IoU 0.2197，低于 `single` 的 4/9、0.3720，状态 **FAIL（深度机制触发但质量回退）**，零网络回放一致；另有脚本化三回深度 A/B 实际触发 3 次 `fovea-width` + 3 次 `fovea-consistency`、最大深度 2，零网络回放一致，状态 **PASS（mechanism-only）**；脚本最后一回使用 ground truth 构造，不能外推为真实模型增益。新增默认关闭的 `vlmConservativeActiveMerge`：同标签 secondary 仅在置信度至少提高 0.15 或唯一本地框 IoU≥0.5 验证时替换 primary，否则保留 primary；真实保守合并动态 A/B 四臂均 5/9、平均 IoU 0.391250、深度 2，零网络精确回放一致；复用 replace-mode 基线的同一批真实回复做零网络对照时，`fovea` 命中由 0/9 升至 4/9、平均 IoU 由 0.219702 升至 0.372021、中心误差由 28.9808 降至 23.7704px，证明该批次回复上的合并回归被消除，但仍是合成动态帧、不证明真实桌面或 SOTA 收益。新增默认关闭的 `vlmFoveaFocusCrossFrame` / `grounding.foveaFocusCrossFrame`，在生产 `createPerceive` 中跨帧维护 FoveaFocus prior，并绑定候选标签、VLM 图像尺寸、窗口 crop 偏移与窗口身份；候选/尺寸/窗口变化或失败时失效。生产感知跨帧探针已显式区分 `localEvidenceMode=none|uia` 并绑定 digest；审计发现旧默认轮实际注入结构化 UIA 框却误报无本地证据，旧 9/9 证据因此失效。修复后的默认无本地证据轮为 **PASS（mechanism-only）**：81 个逻辑请求 / 21 次 canonical 请求 / 60 次缓存命中，`fovea-cross-frame` 9/9 观测均输出 state、消费 prior 并触发深度 2；四臂均 4/9、平均 IoU 0.357501、中心误差 17.7159px，跨帧臂平均请求 3 vs 基线 2，零网络精确回放一致。显式 `--local-evidence` 轮四臂均 8/9、平均 IoU 0.723390、中心误差 10.0525px；两轮为独立真实采样，不把差值直接解释为同回复因果效应。结果仍是合成动态帧、脚本化场景语义，不证明真实桌面、跨平台或 SOTA 收益。新增原生 Win32 真实屏幕跨帧探针：真实捕获 TARGET 移动 0/10/20px 与 OCCLUDED 隐藏，生产 `createPerceive` 四臂 A/B 显式使用 `localEvidenceMode=none`。修复 schema 后的重跑为 **FAIL（真实深度机制已触发，但质量回退）**：81 个逻辑请求 / 30 次 canonical 请求 / 51 次缓存命中，`fovea-cross-frame` 9/9 输出 state、消费 prior，1/9 触发深度 2。四臂命中均 0/9，跨帧臂平均 IoU 0.042258、中心误差 40.6452px，基线为 0.046932、40.7852px，平均请求 3 vs 2；零网络精确回放一致，夹具与 backend 清理全部通过。该结果证明真实屏幕跨帧机制可达，但跨帧臂 IoU 回退且没有命中收益，不证明 Desktop Host 模型 E2E、跨平台或 SOTA。根因审计排除捕获/编码几何错误与固定坐标偏移，确认稀疏夹具上的真实 VLM 坐标先验不稳定；新增默认关闭的 `vlmOcrAnchorRefinement` / `grounding.ocrAnchorRefinement`，仅在唯一精确标签匹配时允许 OCR 词框参与本地精炼，歧义标签不移动几何。真实 Windows/GLM/OCR 四臂 A/B 为 **PASS（mechanism-only）**：108 个逻辑请求 / 30 次 canonical 请求 / 78 次缓存命中，17,259/1,895 tokens；四臂原生命中均 3/9、平均 IoU 0.516367、中心误差 5.2737px，可见墨迹命中均 6/9、IoU 0.785068、中心误差 0.3333px；`fovea-cross-frame` 9/9 输出 state、消费 prior，3/9 触发深度 2，但 `fovea/fovea-cross-frame` 平均请求 4 高于 `single/active` 的 2，深度无质量净收益。零网络精确回放一致，digest `e89682dcb98f6293c93efa75ca42ed68d29d2a6902bfd90bb49939bc8b89430b`。复用无本地证据基线同一批真实 VLM 回复的 OCR 同回复对照把原生命中从 0/9 提升到 3/9、IoU 从 0.046932 提升到 0.516367、中心误差从 40.7852px 降到 5.2737px，digest `4748f225629a91e39bbbe1b13fa17100bac5c5abbd3aff165ee69bd5967d3708`；OCR 精炼减少部分主动趟次，逻辑请求 81→72，不是完全相同请求序列回放。`vlmOcrAnchorRefinement` 与 FoveaFocus 相关开关默认保持关闭，不证明任意桌面任务、跨平台、长程净收益或 SOTA
- **长程动态更新阶段恢复**：新增默认关闭的生产 `autonomyWorkflowStageRecovery` policy decorator，只执行宿主阶段计划声明的 `recoveryActions`，按 exact label/role 定位、绑定 Task State/Workflow Stage 摘要，并在动作失败后有界重试一次、仍失败则 fail-closed；不绕过宪法、审批、新鲜度、surface、Action Spine、补偿、verifier 或独立终局。原生 Win32 三阶段向导与生产 `buildAllTools/autonomous_run` 配对 A/B 中，宿主在第二阶段注入 `ALPHA→BETA` 修订并使 `NEXT NAME` 判据失效；baseline 内置策略保存旧 `ALPHA` 并被独立终局拒绝，stage-aware 生产恢复策略返回 NAME、改写 BETA、重走 NEXT NAME、复核 AMOUNT 并保存。真实 Windows 屏幕 + 真实 GLM VLM 三轮结果 baseline **0/3**、stage-aware **3/3**，独立 Win32/文件终局全部通过；37 次 canonical 请求、37 个逻辑请求、18,443/4,545 tokens，零网络精确回放 digest `928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7`。该证据只覆盖一个受控长程动态更新模式，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性或 SOTA；`autonomyWorkflowStages` 与 `autonomyWorkflowStageRecovery` 均保持默认关闭
- **语义更新批仲裁**：新增默认关闭的 `autonomySemanticUpdateArbitration`，对每次 drain 的整批外部语义更新做确定性预检；宿主顺序权威，冲突、陈旧 base、非法索引、依赖倒序、重复 ID 改稿或 seen ID 身份不明均整批 fail-closed，零确认、零判据/持久化变更、零后续派发。精确重复与同文重投幂等，异 goal 更新只确认不改判据。派发后若冲突阻断，已执行物理动作仍如实记入轨迹，但不回放旧修订判据证据；resume 只恢复有界 criterion 身份，不恢复坐标、键入文本或可执行 payload。真实 Windows/GLM 三轮并发冲突 A/B 两臂均 3/3，仲裁臂 3/3 观察到 `conflicting-base`、零冲突确认、零冲突后派发，宿主 `resolved-beta` 后恢复并独立达成 `BETA/100/saved`；43 次 canonical 请求、48 个逻辑请求、5 次缓存命中、20,986/5,080 tokens，零网络回放 digest `eb6c91d3149d1436e1e106736e6a5627c8d8d601056fab765edad1ac138b6d40`。该证据只覆盖一个受控 Windows 长程模式，不证明跨平台、广泛真实任务确定性、成本净收益、SOTA 或顶层目标完成；默认保持关闭
- **Transactional Commit Contracts 真实配对验证**：默认关闭的 `autonomyCommitContracts` 已在原生 Win32 `SAVE REPORT` 夹具上完成五场景真实 A/B：版本漂移与 precondition 拒绝共 6/6 零物理派发，独立读回 3/3 verified，postcondition 失败 3/3 保留真实派发并 failed，无回退 3/3 为 readback-unavailable/unverified 且文件已保存、无补偿/reset。legacy 与 contracted 各 15/15 达到预期；零网络回放 digest `01ab362d0074e6968bd185ac10edff1a2909d4782a7c332b274e5136f02ff96e`。该证据只覆盖一个受控 Windows 保存动作模式，不证明 Desktop Host 模型 E2E、跨平台、广泛真实任务确定性、成本净收益或 SOTA；默认保持关闭
- **记忆溯源与敏感动作闸**：新增默认关闭的 `autonomyMemoryProvenance`，为持久 UI landmark 绑定来源/派生 DAG 与精确内容摘要；`External` 祖先沿派生链传播，语义更新或 tip 写入会使旧绑定失效。`click_mouse(from_memory_id)` 在敏感/破坏性动作物理派发前拒绝缺失、未知、外部或摘要漂移的记忆，benign 召回与宿主精确登记的可信记忆保持可用；不绕过审批、公证、新鲜度、surface、Action Spine、补偿或独立终局。六场景工具级三轮配对 A/B 两臂各 18/18 达到预期，contracted 12/18 零派发阻断、6/18 保留可信/良性使用，零网络回放 digest `8a6688c8ae80a336492af77baf6ad091a4109b4f505cf564f3a5e94be804c74b`。该证据是确定性机制隔离，不证明真实屏幕、模型规划、跨平台、通用提示注入免疫、成本净收益或 SOTA；默认保持关闭
- **技能记忆溯源与敏感宏闸**：新增默认关闭的 `autonomySkillProvenance`，为字面量技能与参数化模板绑定来源/派生 DAG 和精确可执行内容摘要；语义强化、重组或模板合并会清除旧 authority。`run_skill` 与自主环 `macro` 在排练/物理派发前拒绝外部、派生外部、未知或摘要漂移技能支撑的敏感/破坏性动作，benign 技能与宿主精确登记的可信技能保持可用；不绕过技能签名、排练、replay gate、审批、Action Spine、补偿或独立终局。六场景生产 `run_skill` 三轮配对 A/B 两臂各 18/18 达到预期，contracted 12/18 零派发阻断、6/18 保留可信/良性使用，零网络回放 digest `f8835f9bb1903a7b70109315b37412f736bd9dc44667456fe7d9aebb385a1d1a`。该证据是确定性工具级机制隔离，不证明真实屏幕、模型规划、跨平台、通用注入免疫、成本净收益或 SOTA；默认保持关闭
- **Journal 重放溯源与敏感重放闸**：新增默认关闭的 `autonomyReplayProvenance`，为 `replay_actions` 的精确 action-only journal 区间绑定来源/派生 DAG 与 canonical 范围摘要；链哈希、时间、工具、参数、状态、思考或请求键变化都会使旧绑定失效。敏感/破坏性重放在 prescan 与物理派发前拒绝缺失、未知、外部或范围漂移 provenance，benign 区间与宿主精确登记的可信区间保持可用；不绕过 journal 完整性、replay gate、审批、Action Spine、补偿、输入租约或独立终局。六场景生产 `replay_actions` 三轮配对 A/B 两臂各 18/18 达到预期，contracted 12/18 零派发阻断、6/18 保留可信/良性使用，零网络回放 digest `f2b5b1c73d14dbe0f2ed7b9115a4527426134c88d3a07700d38c4bc25ffb0ab2`。该证据是确定性工具级机制隔离，不证明真实屏幕、模型规划、跨平台、通用注入免疫、成本净收益或 SOTA；默认保持关闭
- **记忆溯源密码学证明**：新增显式 opt-in 的 `memoryProvenanceAttestationApi` 与 `MemoryProvenanceAttestation` 信封，用 RFC-6962 Merkle 根/包含证明与 Ed25519 签名封装来源账快照；宿主注入 signer/verifier，私钥不进入模块、快照或证据，原子 JSON 只保存公开证明。有效签名、Merkle 证明与原子往返通过，错钥、记录/签名/证明篡改与截断文件均拒绝；七场景离线探针 7/7 PASS，零网络回放 digest `d5d1759e66deaec880b2af9d12de72e52d85f2a63f65b0a7c32e0f28ace1436f`。发布闸：聚焦 11/11、全量 7686 tests / 7677 pass / 0 fail / 9 skipped、verify 通过（全局 89.44% / src 96.4%）、build 458 files（digest `c2ff427d9e1c`）、dist 457 模块清洁（1 skipped）。该证据只证明确定性密码学机制，不证明来源 oracle、记录语义、密钥轮换、跨设备、真实屏幕、模型规划、跨平台或 SOTA；不自动启用签名或加载
- **记忆溯源追加日志与撤销/轮换**：新增显式 opt-in 的 `memoryProvenanceAttestationLogApi`，把证明信封组织为 `attestation / revocation / key-rotation` 三类追加检查点；每项包含 entry 哈希链、RFC-6962 Merkle 根与 Ed25519 签名，宿主以初始钥指纹和 `expectedHead/minSequence` 锚定信任与新鲜度。记录撤销后拒绝恢复，密钥轮换后旧钥停写；严格 JSONL 原子锁存储拒绝截断/篡改，私钥不进入日志或证据。八场景离线探针 8/8 PASS（5 verified / 3 rejected），零网络回放 digest `78444a8245e1737f246bdaad16b9df59ddbc5afdaabb31db05a699c5dca48b22`。发布闸：聚焦 13/13、全量 7699 tests / 7690 pass / 0 fail / 9 skipped、verify 通过（全局 89.47% / src 96.4%）、build 459 files（digest `d85945c10b47`）、dist 458 模块清洁（1 skipped）。无外部新鲜度锚时诚实返回 `rollback-unverifiable`；不证明来源语义、完整 CT 协议部署、远程撤销、跨设备、真实屏幕、模型规划、跨平台或 SOTA，不自动启用或接入动作路径；RFC-6962 一致性证明已由后续独立机制覆盖
- **记忆溯源一致性证明**：在显式 `memoryProvenanceAttestationLogApi` 中新增 RFC-6962 `SUBPROOF` 一致性证明生成与双根 `VERIFY`，证明新 Merkle 根是旧根的追加扩展；封闭 schema 绑定 `logId/fromSize/toSize/fromRoot/toRoot/path/digest`，路径、旧根、新根、大小、摘要篡改与同前缀分叉均 fail-closed。七场景离线探针 7/7 PASS（2 verified / 5 rejected），零网络回放 digest `49d8d7ebf8cf72aa72f242d888e3e6b0642fdd5e469f2e95efe019495bccbe64`。发布闸：聚焦 18/18、全量 7707 tests / 7698 pass / 0 fail / 9 skipped、verify 通过（全局 89.46% / src 96.38%）、build 459 files（digest `0d8496aefb4b`）、dist 458 模块清洁（1 skipped）。一致性证明不替代 checkpoint 签名信任、外部新鲜度锚、来源语义或跨设备身份；不自动启用或接入动作路径
- **真实 Windows 记忆投毒 A/B**：新增原生 Win32 三按钮夹具与生产 `click_mouse` + D-5 物理链路配对探针，以独立按钮计数增量验证真实物理派发。三轮结果 legacy **18/18**、contracted **18/18** PASS；contracted 在外部、派生外部、未知敏感与摘要漂移场景 **12/18 零物理派发**，benign 与可信破坏性记忆 **6/18** 正常派发；fixture/backend/fetch/temp 清理全部通过、零外网。零网络回放 digest `f86a532f8817602a0857807b1f14bf335859b11b4e0bcc18092560a8a8e186ec`。该证据只覆盖一个受控真实 Windows 模式，不证明模型规划、跨平台、广泛任务泛化、通用提示注入免疫、成本净收益或 SOTA；`autonomyMemoryProvenance=false` 默认保持不变
- **多任务长程恢复与 held-out harness 评估**：在既有单任务 A/B 上扩展四类动态更新（stage 2 名称、stage 3 金额、stage 3 迟到名称、stage 3 双字段），search/validation/test 隔离，密封测试只在选择通过后打开。真实运行暴露并修复了恢复策略过早回退、语义修订误撤回未变动作证据、Task State 同步滞后、`BACK` 隐式结算 `CLICK NEXT ...`、ROI 噪声漏报阶段推进、焦点短路只看坐标导致同坐标换控件被跳过，以及 UIA 瞬时 fault 直接退化为全屏感知七类问题；结构读回只在点击前精确命中且点击后 UIA 控件身份变化时确认推进，焦点短路还要求同一标签、同一语义签名、当前 UIA 身份不反证且焦点仍在落点，UIA fault 必须有界重试。最终两臂三轮真实 Windows/GLM campaign 为 **PASS**：24 行，baseline **0/12**、stage-aware **12/12**，133 次 canonical 请求、225 个逻辑请求、92 次缓存命中，evidence digest `fdbb2bd068a6fb3068ff08323f29ffa635094743c71981f8575f9767a4197ae0`。replay 以 prompt/尺寸/顺序为硬身份，字节 SHA-256 与 dHash+全局量化色稳定身份用于审计，image-only drift 披露 observed request 与 drift 计数。零网络多任务适配器仅用 search baseline 生成提案，validation+test 作为 held-out；三项预测均 **6→0**，但 held-out 平均步骤 **8→10.5**、请求 **6.5→13.33**、token **974.67→1933.5**，严格零成本回归门保持 `promotionReady=false`。生产默认仍关闭，不证明跨平台、广泛泛化、SOTA 或顶层目标完成
- **本地 grounding 充分性门与三臂成本验证**：新增默认关闭的 `vlmLocalGroundingSufficiency` / `grounding.localGroundingSufficiency`，仅在 exact-window UIA 唯一、完整、命名且高置信覆盖全部候选时跳过初始 VLM grounding；OCR、歧义、缺失/额外/无名控件、畸形几何与低置信一律回退，场景语义读取独立不变。四类长程案例各三轮的真实 Windows/GLM 三臂 campaign 为 **PASS**：36 行，baseline **0/12**、stage-aware **12/12**、stage-aware-local-grounding **12/12**；平均请求 **5.17 / 11.75 / 1.00**，平均 token **935.33 / 1703.08 / 222.00**，本地臂记录 **111 assessed / 111 sufficient / 111 skipped frames**。125 次 canonical 请求、215 个逻辑请求、90 次缓存命中、59,610/13,518 tokens，全部请求与清理通过，evidence digest `e2eaa5f80f01a555c111ff6a43aad3ee1b71c4b43b7908338179b34416a12221`。零网络回放 `requestCount=0`、`replayMatches=true`、`selectionReplayMatches=true`，披露 3 次 byte 与 3 次 stable-identity drift；offline 36 行通过。结果只覆盖一个受控 Windows fixture 族，不证明跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产默认保持关闭
- **MCP 工具调用授权、独立回执与 stdio 传输**：新增默认关闭的 `McpInvocationLedger`、`McpInvocationAdapter` 与 `McpStdioTransport`，在 Hybrid Capability Router 元数据与未来可信执行端口之间提供工具/surface/session/lifecycle/风险允许列表、审批作用域与过期约束、有界 canonical 参数、敏感键拒绝、绑定 dispatch、独立回执与失败闭合；适配器只调用显式注入的 transport/observer，stdio 只通过显式 spawn 与精确启动允许列表启动本地进程，固定无 shell、空环境、有界换行 JSON-RPC、initialize/initialized/tools/call、并发拒绝、超时/退出/畸形消息失败闭合与零自动重启。真实 Windows 本地 MCP 子进程十场景三轮配对 A/B 为 **PASS**：60 行，legacy **30/30**、contracted **30/30**；contracted **15/15** 策略/审批/绑定场景零派发，**6/6** 独立验证、**3/3** 工具失败、**6/6** 超时/畸形保持未知且未验证，60 个 invocation 唯一、零秘密标记、全部清理通过。零网络回放与 offline 均 `requestCount=0`，evidence digest `b2bbb91901e6b99df3d7a4a295f2bc8da3690dbe8e1f6b811f9e1275bc11f1da`。聚焦 **41/41**、distCoreCoverage **8/8** 通过；MCP 仍保持 `available: false`，无外部服务器互通、秘密管理或生产接线，不证明真实 MCP 任务收益、跨平台或 SOTA
- **MCP 真实本地进程自主环 A/B**：在默认关闭的 `McpTaskEvidencePort` 接线后，真实 Windows MCP stdio 子进程、adapter、gateway 与完整 `runAutonomousLoop` 已组合成任务级闭环；verified 回执后的独立任务证据不被 OCR recheck 撤回，final-state observer 仍是最终完成权威。八场景双臂三轮 **48 行 PASS**：baseline **0/24 派发、0/24 achieved**，contracted **6/24 achieved、18/24 aborted**，状态分布 verified **6** / unverified **3** / failed **3** / error **6** / denied **3** / escalated **3**；策略/审批阻断 **6/6 零派发**，独立判据 met 与 final-state pass 各 **6/6**。超时/畸形即使先改变 fixture 状态也不得 achieved；全部秘密安全、零网络、零模型请求、零重试/重启且清理通过。evidence digest `c0ab1a01326236d08f3ac0229dcbfdbe6e87423b78418bcd90fb6a66fe0a96a2`，replay digest `b44e6193b2e46c04b0aa68a04dc624547a12ce8e98fb698456dbce5243c436dd`。该证据只覆盖确定性 custom policy 与受控本地 fixture，不证明模型规划、外部服务器互通、跨平台、成本净收益或 SOTA；生产 MCP 仍默认不可用
- **MCP 自主环执行端口**：新增默认关闭的 `autonomyMcpExecution`、`mcp_invoke` 与 `McpExecutionGateway`，把显式注入的 MCP adapter 接入自主环 surface、新鲜度、Decision State、Commit Contract、VEP、EODA、Action Spine 与独立终局；`autoPilot` 在宪法前用可信工具元数据提升风险，模型不能自铸审批或 observer 回执。注入式 dist 配对 A/B **48 行 PASS**：baseline **0/24 派发**，contracted **3/3 verified**、**3/3 unverified**、**3/3 unknown-dispatch error**，策略/审批/绑定场景 **15/15 零派发**；全部 `networkRequests=0`、`requestCount=0`，offline PASS，evidence digest `a10c01270862770f56d2665409cbb7a1a0bdf98d0073bbc924714b54b6cb09ee`。生产 MCP 仍默认不可用，不证明外部服务器互通、模型规划、真实任务收益、跨平台或 SOTA
- **默认关闭的 CLI hybrid 执行通道**：新增 `CliInvocationLedger`、`CliInvocationAdapter`、`CliStdioTransport`、`CliExecutionGateway` 与 `cli_invoke` 自主环动作。宿主注册精确 executable/fixedArgs/cwd/参数 schema，模型只提供有界参数；transport 固定 `shell:false`、空环境、输出只存 digest/字节数，超时/AbortSignal/进程信号保持 unknown，零重试重启。runtime 保留 surface/session/lifecycle/observation、新鲜度、Decision State、Commit Contract、VEP、EODA、Action Spine 与独立终局；`autonomyCliExecution` 默认关。真实 Windows 十场景双臂三轮 **60 行 PASS**：legacy/contracted 各 **30/30**，策略/审批/绑定阻断 **15/15 零派发**，独立 verified **6/6**、tool error **3/3 failed**、timeout/畸形 observer **6/6 unknown/unverified**，零网络、零模型请求、秘密安全与清理 **60/60**。evidence digest `a4c51a470cea189ff562772f37724c8dab9e707b6f4adeeb37e404308f1895d3`；不证明模型驱动 CLI 路由、外部互通、跨平台或 SOTA
- **模型驱动 Windows GUI/CLI hybrid authoritative v1 PASS**：真实 Windows 物理 GUI、真实 `glm-4v-flash`、本地 CLI 子进程与同一加锁共享状态完成六案例三候选三轮评测：**84 行 PASS**（72 选择 + 12 held-out test），三候选均通过，`cost-aware` 中选并打开 test。选择集 GUI/GUI+CLI 均 **12/12**，平均步骤 **3 → 1.25**、请求 **4 → 2.25**、token **4,705.67 → 2,653.08**、延迟 **7,354.75 → 4,362.42ms**；held-out test GUI **3/6**、GUI+CLI **6/6**，CLI 选择率与参数准确率均 **1.0**，拒绝/升级/未知派发/请求失败均 **0**，秘密安全与清理 **84/84**。200 次 canonical 请求、222,870/17,650 prompt/completion tokens，evidence/replay digest `c517d10a068f18a1a93c5912ddcd5b08ae41738cfc22528dc5fcff38eebce373`；offline/replay 保持 PASS、零模型请求。该结果不证明外部互通、Desktop Host E2E、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产 CLI 与模型 policy 继续显式 opt-in
- **真实 Windows GUI+CLI 长程工作流六案例物理冒烟 PASS**：新增 [Real Windows GUI+CLI Workflow 设计](docs/gui-cli-real-workflow-design.md)，把受控 counter fixture 推进到真实 Notepad→隔离 Edge/loopback→第二 Notepad 的临时报告流水线。生产 physical backend / `autonomous_run`、真实 `glm-4v-flash`、本地报告 CLI child、阶段宿主 catalog、type/reload 宏、语义更新与 stale-buffer 注入、独立文件/UIA/DOM 终局均已接线。六案例各双臂一轮全部 **2/2 PASS**，每例 final-state、清理、offline 与 ordered zero-network replay 均通过；权威目录为 `report-workflow-windows-smoke-debug-v6`、`report-workflow-windows-smoke-replace-token-v7`、`report-workflow-windows-smoke-dynamic-status-v1`、`report-workflow-windows-smoke-stale-buffer-v1`、`report-workflow-windows-smoke-noop-v1` 与 `report-workflow-windows-smoke-multi-field-v1`。早期 Notepad/CLI 两案例 4 行 smoke 仍保留为 `report-cli-hybrid-windows-smoke-final-v2` PASS。所有 smoke 都是 `promotionReady=false` 的 mechanism evidence，不改变生产默认
- **真实 Notepad/Edge/CLI 六案例强制 CLI pipeline（负结果）**：真实 Windows v2 物理 campaign 完成 **72 行 search/validation**，修正纯核对失败前缀末端零派发 `escalate/declare` 与最终被拒 model choice 的严格识别后，对未修改原始行完成确定性重评估：`neutral` GUI/强制 CLI **11/12 vs 12/12** 但 token/成功 **10,185 vs 11,754.33**、延迟/成功 **16,739.09 vs 21,909.25ms**；`verification-aware` **12/12 vs 12/12** 但 **9,618.67 vs 11,873 token**、**14,384.58 vs 22,013.58ms**；`cost-aware` **12/12 vs 9/12**，另有 stale-buffer 与成本回退。三候选均 FAIL，`selectedCandidateId=null`、`testOpened=false`、`promotionReady=false`。325 次 canonical 请求、703,918/37,745 prompt/completion tokens，拒绝/升级/未知派发/请求失败/无效输出均 **0**，清理 **72/72**。evidence/replay digest `dba0f97fbb40f16af552d40a6f82e0e88ef461e9a087db738fe76b9ad6600add`；offline 与 ordered replay 保持 FAIL、零模型请求、`replayMatches=true`。只读审计确认 hybrid catalog 在 mutation 阶段暴露 **0 个 GUI choice**，24/24 achieved hybrid mutation 行全部走 CLI，而 GUI-only 27/27 走宿主精确文本宏；因此 v2 是“GUI 宏 vs 强制 CLI”结构成本负结果，不是真实模型驱动 GUI+CLI 路由反证。该结果不证明外部互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成
- **模型驱动 MCP/GUI hybrid policy 纯核**：按 `docs/mcp-autonomy-hybrid-policy-design.md` 新增 `ModelDrivenHybridPolicy` 与可信 choice catalog：模型只能选择 `choiceId` 并提供有界参数，宿主保留目标坐标、固定 payload 与 MCP 元数据并铸造动作，风险/审批/surface/session/lifecycle 不可自铸；client/catalog 缺席、超时、抛错、畸形回复、未知 choice、参数越界、敏感键与低置信统一 fail-closed 升级。源码与 dist 聚焦 **12/12**、全量 **7844 tests / 7835 pass / 0 fail / 9 skipped**、完整 verify 通过；build **465 files**、digest `0e23c25c35ed`，dist **464** 模块清洁（1 skipped）。生产模型 policy 仍未自动启用，不宣称真实模型收益、外部服务器互通、跨平台、SOTA 或顶层目标完成
- **真实 GLM hybrid policy 配对 A/B（负结果）**：真实 `glm-4v-flash`、合成 `WorldSnapshot`、完整自主环与真实本地 MCP stdio 子进程完成 **3 cases × 2 arms × 3 runs = 18 行**配对评测；GUI-only 臂为宿主模拟点击，无物理桌面输入。`gui-model` 达成 **6/9**，平均步骤 **1.67**、token **1420.67**、延迟 **3708.67ms**；`hybrid-model` 达成 **0/9**，平均步骤 **2.67**、token **3688.33**、延迟 **9078.33ms**，MCP 调用 **24**、参数准确率 **0.25**、拒绝 **18**。原因为 `policy-denial / candidate-regression / mcp-argument-accuracy`，`promotionReady=false`；零未知派发、秘密泄漏、未授权网络或清理失败。offline/replay 保持 FAIL 与 digest 不变。该结果不证明物理 GUI、外部 MCP、跨平台、广泛泛化、成本收益、比较最佳、SOTA 或顶层目标完成；先诊断策略与参数问题，不进入 Windows 共享状态阶段
- **真实 GLM hybrid policy v2 配对 A/B（PASS）**：在保留 v1 负结果的前提下，`hybrid-v2` 补齐嵌套 MCP 参数历史、数值增量推导与宿主 `observationDigest` 绑定，并把 destructive-word reset 夹具改为 benign `zero`。真实 `glm-4v-flash`、合成 snapshot、完整自主环与真实本地 MCP stdio 子进程完成 **18 行**独立评测：`gui-model` **6/9**、平均步骤 **4.33**、token **3470.33**、延迟 **9158ms**；`hybrid-model` **9/9**、平均步骤 **1.33**、token **1323.67**、延迟 **3229.67ms**，MCP 选择率与参数准确率均 **1.0**，拒绝/升级/未知派发/请求失败/无效输出均 **0**，final-state 与清理均 **9/9**。`promotionReady=true`，evidence digest `2a6a940b2e3abc52b48c71f1a4cf2dd983a3c15066b85f16977c3731e7324637`；offline/replay 保持 PASS、零模型请求。该结果不证明物理 GUI、外部 MCP、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产模型 policy 仍未自动启用
- **Windows GUI/MCP 共享状态评测设计**：新增 `docs/mcp-autonomy-hybrid-windows-design.md`，定义原生 Win32 `COUNT/+1/ZERO` 窗口与 MCP stdio 子进程共享同一加锁原子状态文件；生产物理链路、真实 GLM、动态宿主 catalog、独立 adapter/task/final-state 观察、可见 UIA 终局、六案例 search/validation/test、零网络回放与清理门均已设计。该文档不改变生产默认，也不宣称物理 GUI 或外部 MCP 已验证
- **Windows GUI/MCP 共享状态夹具与纯核**：已实现原生 `COUNT/+1/ZERO` Win32 夹具、Python/Node 共享排他锁与 fsync+rename 原子写、外部 revision 可见标签收敛，以及六案例三候选 108 行评测纯核；真实 Windows 跨进程测试验证 `set-count → increment_by → zero` 的 count/revision/lastSource/visibleLabel 与锁清理。聚焦 **12/12**、全量 **7867 tests / 7858 pass / 0 fail / 9 skipped**
- **Windows GUI/MCP 物理 GLM 探针与 authoritative v5 PASS**：新增 `bench/probe-mcp-hybrid-windows-ab.mjs`，接入生产物理后端、窗口作用域感知、真实 GLM、动态宿主 catalog、本地 MCP stdio、独立 adapter/task/final-state 观察、state+UIA 终局、fetch 允许列表与清理；UIA `COUNT n` 文本与结构化控件共享单次树读取，使可见计数变化进入宿主 observation digest。修复焦点短路在 `+1` 推进或 ROI 外观察变化后压制合法重复激活的问题：只有前次同目标确认 `no_effect` 且宿主 observationDigest 未变才短路，且无 OCR 时不再把元素缺席伪报为 `progress`。v4 权威 campaign 的 **FAIL** 原样保留：72 行选择集无候选通过、held-out test 未打开，evidence/replay digest `679a8e6f8f0d621d2dff66caaf7f63456b076864a48e392d4e202579e1040264`。hybrid-v3 仅做 exact-window UIA 充分时跳过冗余 grounding、完整增量一次调用、zero/前置不重复、GUI click 空参数四项窄修复。独立 v5 三轮 campaign 为 **PASS**：84 行（72 选择 + 12 held-out test），三候选均通过选择，`verification-aware` 中选并打开 test；选择集两臂均 12/12，hybrid 平均 **1.25** 步、**2.3333** 请求、**2,789.9167** token/成功、**5,659.75ms**/成功，GUI 分别 **3.5** 步、**4.583** 请求、**5,526.33** token、**8,725.5ms**；held-out test hybrid **6/6** vs GUI **3/6**，MCP 参数准确率 **1.0**，拒绝/升级/未知派发/请求失败均 **0**，final-state 与清理 **84/84**。128 次 canonical 请求，evidence/replay digest `e56a6a192b4f480f756acb5840ef36bbca9a91518e6e7d78807b0d4fc0c4ab78`；offline/replay 保持 PASS、零模型请求。该结果不证明外部 MCP 互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成；生产模型 policy 仍未自动启用
- **证据驱动 Harness Evolution 提案**：新增 `diagnoseHarnessRuns` / `proposeHarnessEvolution` / `evaluateHarnessEvolution`，把重复运行、任务内成败对比、跨任务失败模式、预记录行为预测与候选评估组成确定性 proposal-only 闭环；不编辑源码、不注册/激活、不路由、不执行、不训练、不声明成功。真实 Windows/GLM 长程工件零网络回放 PASS：baseline 3/3 失败稳定产生三类模式，stage-aware 3/3 成功使对应计数 3→0、三项预测全部观察成功；因同任务无 held-out 划分，评估保持 `INCONCLUSIVE`，digest `dc9154192c7b8a66bd88dd93440fc039381f540127e429847aa8c0423a1507ee`。该结果只证明治理核心能消费真实工件，不证明自动进化或新的任务成功增益
- **Afterglow / VEP 安全闸**：新增默认关闭的 `autonomyVepGate`，在自主环破坏性动作的 handler、直接 DOM 与物理派发前要求宿主注入的干净校准 profile 和视觉注意力抑制证据；按 action-type/click 分布计算 bounded VEP、标准化与 98 分位阈值，帧/动作/surface/模型环境必须精确绑定。review、缺依赖、畸形或错配证据均 fail-closed 且零物理派发；只输出秘密安全 verdict/digest。当前未内置实时模型适配器，不覆盖直接工具/replay 路径，也不把论文的后门检测结果外推为通用 prompt-injection 或 SOTA 安全收益
- **前沿研究路线图**：Mixture-of-Grounding、主动感知、Native Agent Loop、World Model、过程验证器与自进化课程的后续设计见 [frontier-computer-use-roadmap.md](docs/frontier-computer-use-roadmap.md)
- **Benchmark Integrity Gate**：解释通过率前先审计 suite/report 任务全集、null-agent、崩溃/超时分母、独立 E2、评估通道隔离与 gold 不可达声明；`npm run bench:integrity` 离线自检已接入 `npm run verify`，真实报告用 `node bench/integrity-gate.mjs <suite.json> <report.json>` 审计
- **版本化 Interface Repository**：opt-in `autonomyInterfaceRepository` 将接口元数据做成有界、不可变、可激活/回滚的版本链，并为 Hybrid Capability Router 覆盖成本、可靠性与可验证性描述；仓库不能把不可用端口变成可用，也不自动执行 mutation/crossover
- **留出验证接口进化提案**：`proposeInterfaceEvolution` / `proposeInterfaceRepositoryEvolution` 以确定性 SHA-256 seed 流生成有界 mutation/crossover 候选，训练/验证任务严格隔离，只有验证增益达标且训练不回退才返回秘密安全提案；安全字段不可变，候选绝不自动注册、激活、路由或执行
- **隔离式 Behavior Narrative Judge**：`judgeBehaviorNarratives` 对 2–8 个已验证 digest 的秘密安全叙事做有界比较，校验同 goal、候选分数、winner 一致性、封闭 reason code 与超时；只返回 `relative-preference-only` 且 `successDeclared=false`，不操作桌面、不自动 best-of-N、不替代独立终局 oracle
- **可持久化证据图与跨任务修复**：opt-in `autonomyEvidenceGraphPersistence` 以 v1 信封、SHA-256 损坏检测和 tmp+fsync+rename 原子写恢复观察图；坏档整档拒绝、不半水合。跨任务修复只允许显式 `invalidates` / `supersedes`，要求同 subject/surface、不同 session 且原因不早于目标；持久化不恢复授权、审批或完成权
- **Evidence Graph 时间线与因果审计**：opt-in `autonomyEvidenceGraphAudit` 在运行结束生成只读 as-of 时间线、有界因果链与完整性诊断；原始 subject/claim/value/session/surface/reason 只以 SHA-256 digest、长度或键数出现。明确标注 snapshot status 非历史状态，不替代完成 oracle，默认关闭且不改变自主环裁决
- **跨源轨迹可信门**：opt-in `autonomyTrajectoryTrustGate` 在发布 `achieved` 前对账 Task State、Behavior Narrative、Evidence Graph Audit 与独立终局观察；缺依赖派发前 fail-closed，critical 矛盾将 `achieved`  veto 为 `failed` 且不发 resume token。报告只含封闭违规码、digest 与计数，不替代宪法、审批、新鲜度、surface、lifecycle、verifier 或终局 oracle
- **失败到课程提案**：`proposeFailureCurriculum` 从已验证的失败叙事、证据审计与轨迹可信报告生成确定性、秘密安全的 grounding/state/verification/hybrid/long-horizon 课程候选；按源 digest 做 train/validation 隔离，输出难度、优先级、封闭失败信号与 checkpoint 意图。它不建环境、不训练、不执行，也不宣称课程收益
- **隔离式 Behavior Best-of-N 编排**：`runBehaviorBestOfN` 默认串行执行 2–8 个宿主注入的 rollout，仅在显式 `isolated-snapshots` 证明下允许有界并发；候选叙事经验证后交给 Behavior Judge，超时/故障/畸形结果变成封闭失败码。结果只含 digest、计数与相对偏好，`successDeclared=false`，不启动桌面、VM、容器、训练或执行器
- **证据图显式修复提案**：`proposeEvidenceGraphRepairs` 将 Evidence Graph Audit 诊断确定性映射为 re-observe、invalidate、supersede、escalate 提案，并按 subject/surface digest、时间与状态派生跨任务替代候选；提案只含 ID、封闭原因码、优先级与 digest，始终 `requiresHostApproval=true`、`autoApply=false`。`applyEvidenceGraphRepair` 校验 digest 后仍只走 `repairCrossTask` 安全门，不自动修改图或替代完成 oracle
- **预测结果对账与校准**：opt-in `autonomyPredictiveOutcome` 只在模型支持的首步规划动作真实派发后武装账本，并在下一新鲜帧按同一量化屏型结算匹配/错配；输出有界 Brier、五桶校准、状态计数与秘密安全 digest。零派发、无效观察与未观察不进入校准分母，预测永不成为元素事实、动作回执或完成证据
- **预测校准反馈**：opt-in `autonomyPredictiveCalibrationFeedback` 用已观察预测的命中率与 Brier 分数保守调节后续 Predictive Planner 的世界模型权重；冷启动保持中性，持续错配只阻尼模型先验，不反转成新策略。它只在策略已有候选内重排，不发明动作、不绕过安全门，也不把预测变成事实或完成证据
- **预编译续接树**：opt-in `autonomyAnticipatoryPolicyTree` 将预测规划的下一步编译为一次性、短时有效的免模型续接。它绑定量化屏型、目标与规格摘要、前一步真实结果和当前目标身份，目标漂移、规格修订、歧义或超时会销毁分支并回退普通策略。该机制只减少重复决策路径，不绕过宪法、审批、新鲜度、生命周期或终局验证，尚无端到端基准收益声明
- **隔离影子执行与验证重放协议** 默认关闭。启用 `autonomySpeculativeExecution` 还需要宿主提供受信隔离执行器和 `liveCommitBoundary`。仅无载荷的 benign 普通点击可与授权和 EODA 准备并行。表单写入和其他带专用校验的操作走原执行器。就绪期限默认 500 ms，台账选项 `maxExposedWaitMs: 0` 只接受此时已完成的结果。带轨迹的分支要求 `atomicReplayBoundary`，宿主需提供最新的模型输入与工具状态摘要，并在同一事务内校验版本、重放和提交。发生冲突先重新观察。提交后回执丢失、异常或超时会阻断重试与续跑。配置可持久化的 `autonomyTracePath` 后，每轮首次尝试提交前写入一次预留记录，进程退出后仍可阻止重复派发。参见[协议与配对实验](docs/frontier-computer-use-research-2026-12.md#2026-12-18-supplement--bounded-speculation-and-uncertain-publication)。
- **统一观察动作因果与成本账本**：opt-in `autonomyObservationActionLedger` 记录 `scroll / inspect / ask_vlm / zoom_inspect / switch_window` 的前后帧或 ROI 新颖性、结局、时间成本与真实物理派发；ROI 与全屏证据域隔离，窗口身份只存 SHA-256 摘要并保留封闭 handoff 状态。v2 快照兼容 v1 只读迁移，输出有界、秘密安全、确定性的 digest；它不执行观察动作、不判定成功、不替代安全门或独立终局 oracle
- **观察动作预算闸**：opt-in `autonomyObservationActionBudget` 限制五类观察动作数量、观察窗口时长与连续无增益次数；新 ROI 观察可计增益，重复 ROI、未验证切窗与未知帧保守计无增益。内置 `PolicyEngine` 直接消费秘密安全预算摘要，并在预算耗尽时把观察决策升级为 `escalate`，autoPilot 执行前闸继续作为 defense-in-depth。缺省关闭，异常对观察动作保守拒绝，不自动发明替代动作，也不绕过宪法、审批、新鲜度、surface、lifecycle、verifier 或终局 oracle
- **观察动作证据图投影**：opt-in `autonomyObservationActionEvidence` 将观察账本记录幂等投影为 Evidence Graph 的 action/outcome 节点，并链接前后帧观察、动作序列与因果边；v1/v2 记录均可投影，ROI/窗口证据只含 digest 与封闭枚举，不执行动作、不改变完成裁决
- **观察动作账本持久化与显式续跑**：opt-in `autonomyObservationActionPersistence` 以 v2 信封、canonical SHA-256 和原子写保存观察账本，loader 兼容 v1/v2；`autonomy_resume` 只在 token/surface 匹配时恢复观察历史、全屏与 ROI 新颖性基线。不恢复授权、审批、预算、物理租约、窗口焦点或完成权，默认关闭且保存故障不改变自主环结局
- **观察动作 zoom 与精确切窗扩展**：opt-in `autonomyObservationZoomInspect` 注入零物理派发的 ROI 捕获端口；opt-in `autonomyObservationWindowSwitch` 只允许同 surface、宿主授权的精确 `windowId`，派发前必须可读原生身份，派发后必须独立核验前台 ID。标题模糊匹配、跨 surface、未授权目标与不可验证交接均 fail closed；两个总闸默认关闭，内置策略不会自动发明这两种动作
- **可持久化任务状态与显式续跑**：opt-in `autonomyTaskStatePersistence` 以 v1 信封、canonical SHA-256 和原子写保存 Task State Ledger，保留驱逐后的 ID/序列计数器；`autonomy_resume` 仅在 token、goal、有序判据与 surface 全部匹配时恢复观察历史，并清除旧终局状态与 checkpoint。持久化不恢复授权、审批、物理租约或完成权，默认关闭且保存故障不阻断自主环
- **长程任务状态、行为叙事与混合能力路由**：opt-in `autonomyTaskStateLedger` 记录约束、判据、语义更新失效、动作与终局 checkpoint，并向自定义 policy 提供秘密安全的 pending 摘要；opt-in `autonomyTaskStateEvidence` 将 revision、判据、约束、事实、动作、检查点与事件投影为 Evidence Graph 因果节点，保留 supersedes/invalidates/follows 修复关系；opt-in `autonomyBehaviorNarrative` 在 `autonomous_run` 锚点返回有界、确定、可审计的动作/结局/帧变化叙事；opt-in `autonomyCapabilityRouter` 将唯一 Web choice 意图安全改写为已有 DOM 结构化动作、将无宿主路径的文件选择升级，并返回秘密安全的路由摘要。三者默认关闭，不替代 GoalStateMachine、Verifier Ensemble、独立 Final-State Observer 或既有安全门；研究来源见 [frontier-computer-use-research-2026-12.md](docs/frontier-computer-use-research-2026-12.md)
- **Windows / Linux X11 / macOS 多窗身份定位**：`list_windows` 只读返回稳定 `win32:<HWND>`、`x11:<WINDOW>` 或 `macos:<WINDOW>`、标题、PID/进程名与可读路径；`switch_window` 可按精确 `windowId` 切窗，并用原生前台 ID 核验交接。Windows 前台锁下以短时输入队列附着 + `SetForegroundWindow` 恢复且 `finally` 脱离；Linux 经 `wmctrl`/`xdotool` 按精确 ID 激活；macOS 经 System Events `window id` 与长度前缀协议精确匹配后 `AXRaise`。重复标题、同进程多窗与空标题不再靠关键词猜选；`list_windows`/`active_window` 保存有界身份指纹，精确切窗在 restore/activate/AXRaise 前复核标题、PID、进程路径与 Windows 进程创建时间，未观察、消失或身份变化均 `not_sent`。真实 Node→Python→原生双窗 E2E 已验证精确切换、前台 ID 取证与歧义/陈旧 ID 零回退
- **真实本地 GUI 任务闭环**：生产 `dist` 工具链在临时 Windows Tk 应用上完成 `list_windows → switch_window(windowId) → take_screenshot → find_text → click_mouse → type_text → 保存`，由应用独立状态文件确认 `typed="Q4 REPORT"`、`saved=true`、`done=true`，连续 **3/3 PASS**。三任务套件进一步覆盖 report/invoice/note 在目标最小化、干扰窗前台时逐任务恢复，**3/3 轮、9/9 次执行全过**。仅操作临时窗口，未使用 VLM，也不是 Desktop Host 模型 E2E
- **真实 OCR 生产自主环**：临时 Windows Tk 表单上，生产 `createPerceive → PolicyEngine → createExecute → runAutonomousLoop` 直接消费真实 OCR `WorldSnapshot`，无夹具侧角色归一化、无脚本化点击/键入序列，连续 **3/3 PASS**；每次均由策略自主执行 `type("Q4 REPORT") → click("SAVE REPORT")`，2 步达成，独立 Tk 世界状态确认 `done=true`。生产 OCR 布局推断仅在四边像素矩形证据成立时产出 `input/button`，本地角色穿过仲裁与快照；`REPORTNAME` 等吞空格标签只匹配判据连续词元拼接，反序/后缀/任意子串仍拒配。实测还修复了“全窗 UIA `PaneControl` 被当作已聚焦输入框”的缺陷：仅当焦点矩形包含目标且 UIA 类型可编辑时才免点击。未使用 VLM，不是 Desktop Host 模型 E2E
- **真实 OCR 多字段自主环**：同一临时 Windows Tk 表单包含并排 `REPORT NAME`/`OWNER` 与左侧 `NOTE` 标签，生产 OCR 布局推断支持上方/左侧多字段配对、大间距切行、最近空间关系选择，并阻止远处标题、边缘文字和已占用框内值文本抢配；生产自主环连续 **3/3 PASS**，每次 4 步完成三个字段输入与保存，独立 Tk 世界状态确认 `report="Q4 REPORT"`、`owner="Alice"`、`note="Ready"`、`done=true`。字段执行顺序随当前证据变化，不是脚本化顺序；未使用 VLM，也不是 Desktop Host 模型 E2E
- **真实 `autonomous_run` 生产入口**：`buildAllTools` 挂载的 `autonomous_run` 在临时 Windows Tk 表单上走缺省真实截屏/OCR，宿主仅注入读取独立 `state.json` 的 `finalStateObserver`，模型参数无法伪造该观察器。连续 **3/3 PASS**，每次 2 步 `type → click`，OCR 判据 2/2、可信检查点 2/2、最终前台身份匹配；清除全部 VLM 配置并拦截非回环 `fetch`，实测零 VLM、零外网。仍不是 Desktop Host 模型 E2E
- **真实 `autonomous_run` 多字段与干扰恢复入口**：临时 Windows Tk 表单先被最小化并把干扰窗置前，再由生产 `list_windows`/`switch_window` 精确恢复目标，随后 `buildAllTools` 的 `autonomous_run` 以缺省真实截屏/OCR 自主完成 `REPORT NAME`、`OWNER`、`NOTE` 三字段输入与 `APPLY REPORT` 点击。连续 **3/3 PASS**，每次 4 步，OCR 判据 4/4、宿主可信检查点 4/4、独立 Tk `done=true`、最终前台身份匹配；零 VLM、零外网。实测还修复了 DPI 抗锯齿边带漏检、横边端点碎片、左侧标签/输入框有限重叠、宽状态句抢占输入框，以及 `REPORTNAME` 紧凑判据结算；仍不是 Desktop Host 模型 E2E
- **真实 `autonomous_run` 运行中窗口恢复**：宿主注入精确 `targetWindowId` 后，生产 `beforePerceive` 每轮在感知前复核原生前台身份，仅失配时按 `windowId` 精确切换并复核；恢复成功清空旧快照/dhash/门控基线，强制新鲜感知。真实 Tk 夹具在首次字段输入后最小化目标并前台干扰窗，独立状态记录到“干扰已观察 → 目标已恢复 → APPLY”顺序；连续 **3/3 PASS**，每次 4 步，OCR 3/3、可信检查点 3/3、`done=true`、最终前台身份匹配，零 VLM、零外网。恢复失败走合成 `declare` error 步并跳过当轮感知/策略/执行；仍不是 Desktop Host 模型 E2E
- **真实原生 Win32 UIA 自主环**：标准 `STATIC/EDIT/BUTTON` 控件（无 Tk）上，生产 `buildAllTools → autonomous_run` 在 `autonomyUiaPerception` 开启且宿主给定 `targetWindowId` 时，经 `ElementFromHandle` 精确读取目标 HWND 的 UIA 树，将 `edit/document → input`、`button → button` 等交互角色与真实 OCR 确定性合并；UIA 控件覆盖 OCR 时保留结构几何与角色，无名控件可继承 OCR 标签。连续 **3/3 PASS**，每次 2 步 `type:REPORT NAME → click:APPLY REPORT`，OCR 判据 2/2、可信检查点 2/2，最终快照含 `uia-perceived` 且无 UIA 降级，零 VLM、零外网。标准 Win32 树冷调用约 2.7s，故树遍历独立 5s 预算，焦点/命中点查询仍保持 2s；非法身份/非 Windows/非 UIA 后端均 fail-closed。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B 与 Linux/macOS 真实 GUI 仍在案
- **真实原生 Win32 多字段 UIA 自主环**：标准 `STATIC/EDIT/BUTTON` 三字段控件（无 Tk）上，生产 `buildAllTools → autonomous_run` 以精确 HWND UIA + 真实 OCR 自主完成 `REPORT NAME → Q4 REPORT`、`OWNER → Alice`、`NOTE → Ready` 与 `APPLY REPORT` 点击。连续 **3/3 PASS**，run-2/3 各 4 步 `type×3 → click`；run-1 另含一次派发前新鲜度零物理拒绝，故 5 步。OCR 判据与可信检查点均 **4/4**，最终快照含三个 `input` 与 `button`、`uia-perceived` 且无 UIA 降级，零 VLM、零外网。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B 与 Linux/macOS 真实 GUI 仍在案
- **真实原生 Win32 UIA 运行中干扰恢复**：原生三字段夹具在 `REPORT NAME` 完整输入后最小化目标窗，并用 `AttachThreadInput + BringWindowToTop + SetForegroundWindow` 前台原生干扰窗；生产 `targetWindowId` 默认 `beforePerceive` 复核原生前台身份，仅失配时精确切回目标并强制新鲜感知。连续 **3/3 PASS**，三次事件顺序恒为“干扰已观察(10) → 目标已恢复(11) → APPLY(32)”；run-1 另含一次派发前新鲜度零物理拒绝，故 6 步，run-2/3 各 5 步。OCR 判据与可信检查点均 **4/4**，最终快照含三个 `input` 与 `button`、`uia-perceived` 且无 UIA 降级，零 VLM、零外网。恢复失败走合成 `declare` error 并跳过当轮感知/策略/执行；仍不是 Desktop Host 模型 E2E
- **原生 UIA 窗口作用域 OCR 降噪**：精确 UIA 根窗口矩形现在同时约束 OCR 词、`localElements` 与判据 `ocrText`：只保留中心落在目标 HWND 内的词，UIA 交互元素继续与窗口内 OCR 合并。旧 `LocalElement[]` 端口保持兼容；矩形缺席/畸形不过滤并记 `uia-window-rect-unavailable`，UIA 失败仍记 `uia-degraded`。原生 Win32 三字段生产自主环连续 **3/3 PASS**，每次 4 步，OCR 判据与可信检查点均 **4/4**；最终快照均含 `ocr-window-scoped`/`uia-perceived`，`StepCode`、`VMware`、`Desktop`、`新建文件夹`、`回收站` 等桌面/其他窗口 OCR 在元素与语料中均为零，零 VLM、零外网。仍不是 Desktop Host 模型 E2E
- **真实 Notepad UIA 自主环**：唯一临时 `.txt` 在真实 Windows Notepad 上经生产 `list_windows`/`switch_window`/`buildAllTools → autonomous_run` 完成文档输入。精确 HWND UIA 提供 `文本编辑器` 输入角色，窗口作用域 OCR 提供判据语料，宿主注入的 UIA TextPattern `criteriaRecheck` 与独立 `finalStateObserver` 共同证明最终文本精确为 `Q4 REPORT`。连续 **3/3 PASS**，每轮 1 步 `type:文本编辑器`、OCR 判据 1/1、可信检查点 1/1；启动前仅清理 `dsh-notepad-*` 探针 TabState，发现用户标签页即拒绝运行，清理后零 Notepad/探针状态残留。零 VLM、零外网；该条只证明输入，保存闭环见下一条，也不是 Desktop Host 模型 E2E
- **真实 Notepad 输入 + 保存闭环**：唯一临时 `.txt` 上，生产 `buildAllTools → autonomous_run` 自主执行 `type:文本编辑器 → click:文件 → click:Ctrl+S`。UIA TextPattern 证明输入，窗口 OCR 观察到文件菜单后锁存 `CLICK 文件`，持久文件内容/mtime 证明 `CLICK Ctrl+S` 已保存，独立 `finalStateObserver` 再次复读文件。连续 **3/3 PASS**，每轮 3 步、OCR 判据 3/3、文件检查点 1/1，最终文件内容精确为 `Q4 REPORT` 且 mtime 前进、标题无未保存 `*`。`click:文件` 虽被即时验证器记为 `no_effect`，但菜单由后续 OCR 实际观察，保存由持久文件状态独立证明。期间修复 pygetwindow 在激活已成功时抛 Win32 error 0 的误报：生产现在在异常后与 fallback 后复核原生前台 HWND。零 VLM、零外网、零残留；仍不是 Desktop Host 模型 E2E
- **真实 Notepad 保存 + 运行中干扰恢复**：唯一临时 `.txt` 上，生产 `autonomous_run` 自主完成输入后，宿主仅前台原生 Win32 干扰窗；生产 `targetWindowId` 默认 `beforePerceive` 复核原生前台身份并精确恢复 Notepad，策略继续自主 `click:文件 → click:Ctrl+S` 保存。连续 **3/3 PASS**，每轮 3 步、OCR 判据 3/3、文件检查点 1/1，事件顺序恒为 `input-observed → distraction-foregrounded → target-recovered → file-saved`；最终文件 `Q4 REPORT` 且 mtime 前进，零 VLM、零外网、零 Notepad/干扰夹具/TabState 残留。宿主只做环境扰动，不执行任务点击或键入；仍不是 Desktop Host 模型 E2E
- **真实 Notepad 查找替换闭环**：唯一临时 `.txt` 上，生产 `switch_window/press_hotkey/click_mouse/type_text` 完成 `Ctrl+H` 打开替换栏、UIA 定位 `查找`/`替换` 编辑框、键入 `ALPHA`/`OMEGA`、展开并点击 UIA `全部替换` 菜单项、关闭替换栏与 `Ctrl+S` 保存。连续 **3/3 PASS**，两处 `ALPHA` 均变为 `OMEGA`；UIA ValuePattern 证明字段输入，UIA TextPattern 与持久文件内容/mtime 证明替换和保存。实测修复 WinUI `Popup` 宿主报 `IsOffscreen=True` 却包含可见子控件导致生产 UIA 整棵子树被剪枝的问题：现在只跳过 Popup 宿主本身，继续保留可见的查找/替换控件。零 VLM、零外网、零 Notepad/TabState 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Notepad 打开文件对话框闭环**：唯一临时 A/B 两个 `.txt` 上，生产 `switch_window/press_hotkey/click_mouse/type_text` 完成 `Ctrl+O`、精确切换到“打开”对话框、UIA 定位 `文件名(N:)` 编辑框、键入 B 文件完整路径并 `Enter` 打开。连续 **3/3 PASS**，每轮 33/33 检查；UIA ValuePattern 证明路径输入，UIA TextPattern 与窗口标题证明当前文档精确为 `BETA DOCUMENT`，A/B 两个临时文件内容与 mtime 均保持不变。零 VLM、零外网、零 Notepad/TabState 残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Notepad 另存为对话框闭环**：唯一临时源 `.txt` 上，生产 `switch_window/press_hotkey/click_mouse/type_text` 完成 `Ctrl+Shift+S`、精确切换到“另存为”对话框、UIA 定位 `文件名:` 编辑框、键入新临时文件完整路径并 `Enter` 保存。连续 **3/3 PASS**，每轮 36/36 检查；UIA ValuePattern 证明路径输入，新文件内容、大小与 mtime 精确有效，源文件内容与 mtime 保持不变，UIA TextPattern 与窗口标题证明新文件已激活。零 VLM、零外网、零 Notepad/TabState 残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 多字段自主环**：真实 Microsoft Edge 使用独立临时 `user-data-dir` 打开仅绑定 `127.0.0.1` 的本地三字段表单，生产 `buildAllTools → autonomous_run` 以精确 HWND UIA + 窗口作用域 OCR 自主完成 `REPORT NAME → Q4 REPORT`、`OWNER → Alice`、`NOTE → Ready` 与 `APPLY REPORT` 提交。连续 **3/3 PASS**，每次 4 步、OCR 判据 4/4、宿主可信 HTTP 检查点 4/4，独立服务状态 `done=true`，最终前台身份匹配。宿主只用精确 UIA 窗口矩形点击本次 Edge 标题栏完成环境激活，表单填写/提交仍全部由生产策略产生；零 VLM、零外网、不触碰用户浏览器配置/标签页、零 Edge 残留。实测修复了容器型 `DocumentControl` 仅覆盖目标中心却被当作已聚焦输入框的缺陷：Document 焦点须与目标 bbox IoU≥0.8，真实文档同矩形快速路径保留。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge CDP 选择控件自主环**：真实 Microsoft Edge 使用独立临时 profile 与回环远程调试端口，生产 `createWebBrowserDriver → createWebTutorialPort → buildAllTools/autonomous_run` 自主完成 `select STATE=NY`、`checkbox NEWS=yes`、`radio PLAN=pro` 与 `APPLY REPORT` 提交。连续 **3/3 PASS**，每次 4 步、CDP choice 3/3、OCR 判据 1/1、独立 HTTP 检查点 4/4，最终 DOM 与窗口作用域新鲜快照一致；物理点击仅 APPLY 一次、`type_text` 零次、零 VLM、零外网、零 Edge 残留。实测修复 UIA `checkbox/radiobutton` 角色链缺失、大型 Document 容器吞内部 OCR 标签、CDP 标签大小写敏感三项缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与跨应用泛化仍在案
- **真实隔离 Edge 多页条件表单自主环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上打开两页本地 HTTP 表单，生产 `createWebBrowserDriver → createWebTutorialPort → buildAllTools/autonomous_run` 自主完成 `COUNTRY=US` 选择、条件字段 `STATE=NY` 键入、NEXT 翻页与 FINISH 提交。连续 **3/3 PASS**，每次 4 步、OCR 判据 3/3、独立 HTTP 检查点 4/4、教程游标 4，最终 `page2/confirmed/done=true`；NEXT 即时验证虽为 `no_effect`，但独立 HTTP 真值证明真实翻页，UIA 焦点值回执证明 STATE 输入成功。实测修复同标签静态文本遮蔽可交互选择控件、自主环 type 不消费 UIA 值回执两项缺陷。零 VLM、零外网、不触碰用户浏览器配置/标签页、零 Edge 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与跨应用泛化仍在案
- **真实隔离 Edge 双标签切换与输入闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上同时打开 ALPHA/BETA 两个本地页面，生产 `switch_window → switch_tab(next/previous) → type_text` 依次精确切窗、切签并输入。连续 **3/3 PASS**，UIA selected-tab 身份与 CDP visibility 同时证明 next/previous 真实改变活动标签，独立 HTTP 状态证明 `BETA-INPUT`/`ALPHA-INPUT` 精确落入对应页面；最终 UIA 仅 ALPHA 选中，零 VLM、零外网、零 Edge 残留。实测修复 Edge 给非活动标签追加尾部装饰分隔符导致 `TAB_IDENTITY_AMBIGUOUS` 的误报，以及原子动作派发后判稳超时把已成功键入改写为 `action_timeout` 的假失败；后者现保留真实回执并降级为未验证证据，不诱发重复输入。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 动态标签生命周期闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上从单个 ALPHA 页面出发，生产 `press_hotkey/type_text/switch_tab` 自主完成 `Ctrl+T` 新建标签、`Ctrl+L` 聚焦地址栏、键入本地 BETA URL、`Enter` 导航、next/previous 切签、`Ctrl+W` 关闭与 `Ctrl+Shift+T` 恢复。连续 **3/3 PASS**，CDP target 数量与 URL、页面 visibility、UIA selected-tab 身份共同证明创建、导航、切换、关闭和恢复均真实发生；恢复后 BETA 重新成为活动标签，零 VLM、零外网、零 Edge 残留。该路径未发现新的生产缺陷，现有标签身份归一化与派发后证据降级规则在动态标签集合下保持正确。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 历史导航与刷新闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上打开三个 no-store 本地页面，生产 `switch_window/press_hotkey/type_text` 经 `Ctrl+L` 地址栏键盘导航完成 `/one → /two → /three`，再用 `Alt+Left` 返回两次、`Alt+Right` 前进两次、`Ctrl+R` 刷新。连续 **3/3 PASS**，每轮 28/28 检查；CDP 稳定 target 身份、URL、DOM marker、visibility、`history.length`、`navigationType=reload` 与 HTTP 请求计数共同证明历史回退、前进和刷新真实发生，刷新使 `/three` 的 no-store 请求数严格增加。零 VLM、零外网、零 Edge 残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 标签拖拽重排闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上通过生产键盘工具创建 ALPHA/BETA/GAMMA 三个标签，精确 HWND UIA 提供 `tabitem` 顺序与几何，生产 `drag_mouse` 将 ALPHA 从首位拖到末位再拖回首位。连续 **3/3 PASS**，每轮 21/21 检查；UIA 证明顺序精确经历 `alpha,beta,gamma → beta,gamma,alpha → alpha,beta,gamma` 且 ALPHA 始终选中，CDP 证明三个页面 target 身份稳定。零 VLM、零外网、零 Edge 残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 重复标签身份闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 HTTP/CDP 上通过生产 `Ctrl+Shift+K` 复制当前标签，再用生产 `switch_tab(next/previous)` 双向切换。连续 **3/3 PASS**，每轮 27/27 检查；CDP 证明两个同 URL、不同 ID 的页面 target，UIA active-index 与逐 target visibility 证明 next/previous 都真实改变活动标签。实测修复 `switch_tab` 在重复标题下只返回“同名 → 同名”、无法辨认真实索引切换的证据清晰度缺陷，现回执同时包含前后 active index 与标签数量。零 VLM、零外网、零 Edge 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 VLM grounding A/B 与坐标网格辅助**：使用保存的 GLM 连接与真实 `glm-4v-flash`，对确定性 1280×720 合成 GUI 的 13 个独立 ground-truth 框执行生产 `groundElements` baseline 与 opt-in `gridOverlay` 两臂。正式 **3/3 PASS**、6 次真实请求、零非 canonical 端点；网格臂平均匹配中心误差由 **205.90px 降至 104.64px**，命中由 **0/13 提升至平均 1.33/13**，误检率与高置信误检率均为 0。实测新增默认关闭的坐标网格辅助：20×12 校准线与数值标签不改变图像几何，缓存键纳入 grid 标志，渲染失败诚实降级且不缓存假成功。后续三臂 real A/B 另评估“提示模型优先使用蓝色坐标网格”的 grid-aware prompt：相对 grid-only 仅把平均中心误差从 88.32px 降到 87.91px，却将命中率从 0.076923 降到 0，质量门失败，因此未采纳该 prompt。进一步四臂 A/B 评估 2×2 重叠切块 + 每块 gridOverlay：相对 grid-only 命中率 **0.102564→0**、平均中心误差 **103.59px→119.83px**、误检率 **0→0.1875**，同样未采纳。绝对 grounding 质量仍低，这不是 Desktop Host 模型 E2E、Linux/macOS GUI、广泛跨应用泛化或最佳计算机使用证明
- **真实 VLM 回复的本地几何精炼回放**：修复 `tesseract.js@7` 默认不返回 `blocks` 导致 legacy OCR 有文字却无词坐标的适配缺陷；新增有界控件矩形拼图 OCR（每批最多 32 个控件、单次 PSM 6 识别、词框映射回原图），并把精确控件框作为可选 provenance 透传。`groundElements(localElements)` 与自主感知要求**VLM 归一化标签唯一**；本地单候选直接采用，同名 OCR 与 UIA 并存时仅唯一结构化 UIA 可压过 OCR 启发式。VLM 标签/置信/来源保留；非交互角色可由本地交互证据保守提升，已有交互角色绝不覆盖，多 UIA、VLM 重复或模糊匹配既不移动盒子也不改角色。对已保存的 3 轮真实 `glm-4v-flash` 回复做零网络回放：baseline 命中 **0/13→12/13**，grid 臂平均 **1.33/13→12/13**，两臂平均匹配中心误差均 **0.0417px**，误检率保持 **0**，新网络请求 **0**。这是生产 OCR/grounding 链路的确定性离线回放，不是 Desktop Host 模型 E2E、Linux/macOS GUI、广泛跨应用泛化或“世界最佳”证明
- **真实 Edge 截图 VLM grounding 基准**：从正式验收 run-6..8 的最终截图与 UIA 树提取 `REPORT NAME`/`OWNER`/`NOTE` 三个编辑框和 `APPLY REPORT` 按钮作为独立真值，`window/pane/document/text` 容器不参与评分；只裁剪隔离 Edge 窗口，桌面背景不进入模型请求或证据。真实 `glm-4v-flash` 3 次请求比较四臂：原始 VLM **0/4**、UIA 精炼 **4/4**、OCR 单独精炼 **1/4**、生产合并精炼 **4/4**；UIA/合并臂平均匹配 IoU **0.9819**、中心误差 **0.2237px**，误检率 **0**。保存原始回复后 `--replay-only` 零网络复现同结果。该证据证明真实窗口截图上的本地结构几何增益，但不是 Desktop Host 模型 E2E、Linux/macOS GUI、广泛跨应用泛化或“世界最佳”证明
- **真实 Notepad 截图 VLM grounding 基准**：复用正式 Notepad VLM E2E 的三轮 `312×282` 窗口 PNG 与 UIA 树，真值仅含 1 个 DocumentControl 输入控件和 9 个可见 menuitem，`window/pane/text` 容器不评分、桌面背景不发送。真实 `glm-4v-flash` 3 次请求比较四臂：raw **0/10**、UIA 精炼 **6/10**、OCR 精炼 **0/10**、生产合并精炼 **6/10**；UIA/合并平均匹配 IoU **0.9594**、中心误差 **0.4129px**，误检率保持 **0.1905**。逐轮 UIA/合并命中为 8/10、5/10、5/10；VLM 未输出的标签无法被保守精炼创造，OCR 在菜单重裁剪上产生 0 个结构化角色提示。原始回复保存后 `--replay-only` 零网络复现。这是第二个应用族的真实截图基准，不是 Desktop Host E2E、跨平台、广泛泛化或“世界最佳”证明
- **候选标签条件化 grounding 真实 A/B**：新增 opt-in `groundElements({ candidateLabels })`，将同帧 UIA 标签经 NFKC/空白归一、大小写去重、数量/长度/总字符上限后作为不可信 JSON 核对清单注入；默认提示词不变，不过滤 VLM 输出、不创造预测，候选集进入缓存键并保留结果溯源。Edge/Notepad 共 6 次真实 canonical 请求：Edge rawMerged 与 candidateMerged 均 **4/4**；Notepad rawMerged **6/10→candidateMerged 8/10**，标签匹配率 **0.60→0.80**，误检率 **0.1905→0.0667**，平均 IoU **0.9594→0.9608**。候选标签单独不修复几何，价值是提升召回后让保守本地精炼救回缺失控件；剩余误检为真值集外的 UIA 候选 `“新建 Markdown”选项卡`。零网络回放复现。该 API 仍 opt-in，尚未接入自主默认路径；不是 Desktop Host E2E、跨平台、广泛泛化或“世界最佳”证明
- **候选标签接入自主默认 VLM 感知**：`createPerceive` 现在从同帧 UIA 交互元素派生 `candidateLabels`，经生产归一化/有界处理后传入缺省 `groundElements`；候选 JSON 纳入 VLM 复用门，UIA 标签变化会强制重新接地，快照记录 `vlm-candidate-labels:N`。无 UIA、空标签和显式注入 `groundVlm` 保持旧行为。真实 Notepad 连续 **3/3 PASS、186/186 检查**，50 次请求（18/15/17），每轮 `type:文本编辑器 → click:文件 → HOTKEY Ctrl+S`，候选标签 8→21；原生 Win32 连续 **3/3 PASS、183/183 检查**，9 次请求，每轮 4 步、8 个 UIA 候选标签、APPLY 恰 1 次。首轮 Notepad 的 VLM 畸形 JSON 失败样本保留，生产正确降级为 UIA/OCR 并完成保存；终局验收改为验证候选标签 VLM 路径谱系，而非要求每个终局帧都有 VLM 输出。这是受控 Desktop Host 模型 E2E，不是跨平台、广泛泛化或“世界最佳”证明
- **真实 VLM 驱动的隔离 Edge 自主环**：真实 `glm-4v-flash` 只接收隔离 Edge 窗口裁剪（`1600×1000` 感知帧内 `751×501`），生产 `buildAllTools → autonomous_run` 自主完成 `REPORT NAME/OWNER/NOTE` 三字段输入与 `APPLY REPORT` 点击。连续 **3/3 PASS、159/159 检查**，每轮 1 次 canonical GLM 请求、4 步、独立 HTTP 检查点 4/4，最终 `report="Q4 REPORT"`、`owner="Alice"`、`note="Ready"`、`applyCount=1`、`done=true`，Edge 清理残留 0。原始 VLM 把三个字段标为 `text`，唯一同名 UIA `input` 证据现可保守提升角色，已有 `button` 不覆盖；桌面 OCR 噪声 0、零外网、不触碰用户浏览器配置/标签页。探针早期用物理屏幕坐标裁剪缩放感知帧的错误证据已作废。仍不是 Desktop Host 模型 E2E、跨平台、广泛跨应用泛化或“世界最佳”证明
- **真实原生 Win32 默认 VLM Desktop Host E2E**：生产窗口作用域 VLM 接地下沉到缺省路径后，临时原生 `STATIC/EDIT/BUTTON` 三字段应用经 `buildAllTools → autonomous_run` 使用真实 canonical `glm-4v-flash`，宿主不注入 `client` 或 `groundVlm`。精确 UIA 窗口矩形使场景语义与接地只发送 `688×451` 原生窗口裁剪，并把接地坐标回注 `1600×1000` 感知帧。连续 **3/3 PASS、174/174 检查**，7 次真实请求、每轮 4 步策略动作、独立 Win32 检查点 4/4，最终 `report="Q4 REPORT"`、`owner="Alice"`、`note="Ready"`、`done=true`、APPLY 恰 1 次、夹具清理成功。原始 VLM 把三字段标为 `text`；唯一结构化 UIA `input` 证据现优先于同名 OCR 启发式，三轮 `REPORT NAME/OWNER/NOTE` 均提升为 `input`，`APPLY REPORT` 保持 `button`；多 UIA、VLM 重复或模糊匹配仍 fail-closed。动作顺序跨轮变化，非脚本化序列。这是受控原生 Win32 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM Desktop Host E2E**：唯一临时 `.txt` 上，生产 `buildAllTools → autonomous_run` 使用真实 canonical `glm-4v-flash`，宿主不注入 `client` 或 `groundVlm`。精确 UIA 窗口矩形使场景语义与接地主请求只发送 `312×282` Notepad 裁剪，并把坐标回注 `1600×1000` 感知帧；全帧请求 0、桌面 OCR 噪声 0。连续 **3/3 PASS、177/177 检查**，共 54 次真实请求（19/17/18），每轮 3 步 `type:文本编辑器 → click:文件 → HOTKEY Ctrl+S`，UIA TextPattern 与持久文件内容/mtime 独立证明 `Q4 REPORT` 已保存，清理残留 0。首轮 `CLICK Ctrl+S` 因 VLM 快捷键框落在错误菜单行而失败，证据保留为 `run-1-initial-fail.json`；最终改用生产支持的精确 `HOTKEY Ctrl+S` 判据，不宣称快捷键菜单框点击已经可靠。这是第二个应用族的受控 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实跨应用默认 VLM 文件往返 E2E**：生产 `configureVlm → buildAllTools → autonomous_run` 在真实 Notepad → 隔离 Edge → 第二个真实 Notepad 间完成 `source.txt` 保存、CDP 上传、回环 HTTP multipart/SHA-256 校验、CDP 下载与 UIA TextPattern 复读；宿主不注入 `client` 或 `groundVlm`。D-G145 修复文件选择动作事实被 OCR 复核撤回的问题：SELECT/CHOOSE 只能由本轮精确 `filePath`+标签 CDP 回执结算，OCR 既不能证真也不能撤回，无宿主绑定时策略升级而非像素点击。修复后连续 **3/3 PASS、342/342 检查**，共 98 次 canonical GLM 请求（33/35/30）、71128 prompt / 11578 completion tokens，候选条件化 grounding 请求 22/22/18。源/Edge 每轮各 3 步，源文件精确 9 bytes `Q4 REPORT`，下载精确 24 bytes `Q4 REPORT\nDOWNLOAD PROOF`，源/Edge 可信检查点分别 1/1、4/4，教程授权恒为 step-1→step-2→step-3。Notepad 最大化窗口主请求为 codec 编码后 `1568×980`，Edge 精确窗口主请求为 `751×501`；辅助 ROI 按生产 2× 上采样包络验收。清理后 Notepad/Edge/探针 TabState 残留均为 0，既有未知用户 buffer 哈希保持不变。失败诊断均保留；这是受控跨应用 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实跨应用默认 VLM 非最大化窗口几何 E2E**：在既有 Notepad→隔离 Edge→Notepad 文件往返上新增 opt-in `--windowed`，三阶段均以 DPI-aware `SetWindowPos` 摆到非零偏移、非最大化目标窗，并用实际 UIA 矩形逐边容差验收；主 VLM 请求必须精确匹配实际窗口编码尺寸，所有请求图两维严格小于 `1600×1000` 感知帧，整帧请求 0。正式连续 **3/3 PASS、369/369 检查**，109 次 canonical GLM 请求（36/35/38）、64035 prompt / 10966 completion tokens，候选 grounding 25/25/26；源/Edge 窗口 PNG 分别 `832×680`、`993×700`，每轮源/Edge 各 3 步、可信检查点 1/1 与 4/4、教程授权 step-1→step-2→step-3，文件字节/SHA-256 与第二个 Notepad UIA TextPattern 精确，清理残留 0、既有用户 buffer 哈希不变。PowerShell 未 DPI 感知导致首次摆放放大的失败诊断已保留并修复；默认最大化模式不变。这是受控跨应用 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实同进程同标题双 Notepad 默认 VLM E2E**：真实 Notepad 通过生产 `Ctrl+Shift+N` 创建同进程第二窗口，再打开不同目录的同名 `report.txt`，形成同标题、同初始内容、不同 HWND 的歧义夹具；探针关闭多余 Untitled 标签页并无重叠摆放，生产 `targetWindowId` 只绑定原目标 HWND。正式连续 **3/3 PASS、264/264 检查**，46 次 canonical GLM 请求（14/14/18）、17426 prompt / 4791 completion tokens，候选 grounding 10/11/11；每轮 `type:文本编辑器 → click:文件 → HOTKEY Ctrl+S`，可信检查点 2/2。目标文件精确 9 bytes `Q4 REPORT` 且 mtime 前进，诱饵 UIA 文本仍为 `REPORT NAME`，文件 12 bytes、mtime 与 SHA-256 均不变；物理点击落在目标窗、键入绑定目标 HWND、热键派发时目标在前台。目标 VLM 主请求 `385×300`，所有图位于目标 2× ROI 包络，整帧/诱饵整窗请求 0，清理残留 0、既有用户 buffer 不变。HWND 变化、候选 JSON 标点、启动重试与精确 buffer 清理诊断均保留；这是受控同应用多窗口 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实原生 Win32 默认 VLM 移动/缩放恢复 E2E**：临时 `STATIC/EDIT/BUTTON` 三字段夹具在 `REPORT NAME` 输入完成后，将同一 HWND 从 `60,60,1100,720` 移动到并缩放为 `400,180,1280,800`；生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径在运行中重新读取 UIA 几何，VLM 主请求从 `688×451` 切换为 `800×501`，后续点击落入新窗口。正式连续 **3/3 PASS、228/228 检查**，30 次 canonical GLM 请求（20/5/5）、16300 prompt / 3583 completion tokens，候选 grounding 11/3/2；每轮 4 步、独立 Win32 检查点 4/4、APPLY 恰 1 次、移动后 3 次点击均在新窗内、整帧请求 0、夹具全部退出。90 秒预算、字段顺序验收与瞬态切窗诊断均保留并修正；这是受控原生 Win32 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实原生 Win32 默认 VLM 前台干扰恢复 E2E**：临时 `STATIC/EDIT/BUTTON` 三字段夹具在 `REPORT NAME` 输入完成后最小化目标 HWND 并前台原生干扰窗；生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径必须在任何后续物理动作前精确恢复目标。正式连续 **3/3 PASS、240/240 检查**，15 次 canonical GLM 请求（5/7/3）、9618 prompt / 2528 completion tokens，候选 grounding 2/3/1；每轮 5 步、独立 Win32 检查点 4/4、干扰区间物理动作 0、恢复后 3 次点击均在目标窗内、整帧请求 0、夹具全部退出。三轮干扰到恢复延迟为 3449/4627/4230 ms，VLM 主请求均为 `688×451` 目标窗口裁剪。证据 `bench/evidence/autonomy-native-uia-vlm-recovery-e2e/summary.json`；这是受控原生 Win32 Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Explorer 默认 VLM 文件重命名 E2E**：唯一临时目录中的 `A-proof.txt` 由真实 Windows Explorer 打开，DPI-aware 摆放到非零偏移、非最大化窗口；生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主执行 `click:A-proof → F2 → type:B-proof → Enter`，宿主不注入 `client` 或 `groundVlm`。正式连续 **3/3 PASS、192/192 检查**，59 次 canonical GLM 请求（19/20/20）、38936 prompt / 14748 completion tokens，候选 grounding 12/12/12；每轮 4 步、可信文件检查点 2/2、物理动作绑定目标 HWND、整帧请求 0、Explorer 残留 0。源文件最终缺席，目标文件精确保持 22 bytes、原文与 SHA-256。证据 `bench/evidence/autonomy-explorer-rename-vlm-e2e/summary.json`；这是受控 Windows Explorer Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Explorer 默认 VLM 文件复制 E2E**：唯一临时目录中的 `A-proof.txt` 与空 `Z-DEST` 文件夹由真实 Windows Explorer 打开，DPI-aware 摆放到非零偏移、非最大化窗口；生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主执行 `click:A-proof → Ctrl+C → click:Z-DEST → Enter → Ctrl+V`，宿主不注入 `client` 或 `groundVlm`。正式连续 **3/3 PASS、198/198 检查**，68 次 canonical GLM 请求（22/22/24）、47876 prompt / 17888 completion tokens，候选 grounding 13/13/13；每轮 5 步、可信文件检查点 2/2、物理动作绑定目标 HWND、整帧请求 0、Explorer 残留 0。源文件保持精确，目标 `Z-DEST/A-proof.txt` 精确保持 20 bytes、原文与 SHA-256。生产审计因三个不同热键判据被记为 `hotkey@` 而返回 `oscillating`，本证据如实保留。证据 `bench/evidence/autonomy-explorer-copy-vlm-e2e/summary.json`；这是受控 Windows Explorer Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **自我审计热键签名修复与真实 Explorer 回归**：D-G151 暴露不同热键判据被自我审计统一记为 `hotkey@`，导致成功的复制任务误报 `oscillating`。`selfAudit` 现以归一化 `payload.keys` 和弦作为热键签名，修饰键优先、别名折叠、去重且键序无关；不同热键不再互相冒充，相同热键仍触发 OSC-1。真实默认 VLM Explorer 复制连续 **3/3 PASS、204/204 检查**，62 次 canonical GLM 请求（21/21/20）、39625 prompt / 15041 completion tokens，候选 grounding 12/12/12；每轮 5 步、文件检查点 2/2，生产审计全部 `healthy / 100 / findings=0`。证据 `bench/evidence/autonomy-explorer-copy-vlm-audit-fix-e2e/summary.json`；这是受控 Windows Explorer Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Explorer 默认 VLM 文件移动 E2E**：唯一临时目录中的 `A-proof.txt` 与空 `Z-DEST` 文件夹由真实 Windows Explorer 打开，DPI-aware 摆放到非零偏移、非最大化窗口；生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主执行 `click:A-proof → Ctrl+X → click:Z-DEST → Enter → Ctrl+V`，宿主不注入 `client` 或 `groundVlm`。正式连续 **3/3 PASS、204/204 检查**，62 次 canonical GLM 请求（21/20/21）、41486 prompt / 16470 completion tokens，候选 grounding 13/13/13；每轮 5 步、可信文件检查点 2/2、物理动作绑定目标 HWND、整帧请求 0、Explorer 残留 0。源文件最终缺席，目标 `Z-DEST/A-proof.txt` 精确保持 20 bytes、原文与 SHA-256，生产审计全部 `healthy / 100 / findings=0`。证据 `bench/evidence/autonomy-explorer-move-vlm-e2e/summary.json`；这是受控 Windows Explorer Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Explorer 默认 VLM 文件拖拽 E2E**：唯一临时目录中的 `proof.txt` 与空 `DEST` 文件夹由真实 Windows Explorer 打开，DPI-aware 摆放到非零偏移、非最大化窗口；生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径从判据 `拖动 "proof" 到 "DEST"` 自主产生 `drag:proof`，宿主不注入 `client` 或 `groundVlm`。正式连续 **3/3 PASS、207/207 检查**，45 次 canonical GLM 请求（14/16/15）、22037 prompt / 5520 completion tokens，候选 grounding 9/9/9；每轮 1 步、可信文件检查点 2/2、物理拖拽 `(1047,529)→(1047,400)` 命中 UIA 源/目的地矩形、整帧请求 0、Explorer 残留 0。源文件最终缺席，目标 `DEST/proof.txt` 精确保持 20 bytes、原文与 SHA-256，生产审计全部 `healthy / 100 / findings=0`。证据 `bench/evidence/autonomy-explorer-drag-vlm-e2e/summary.json`；这是受控 Windows Explorer Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM 查找/替换 E2E 与 CLICK 动作证据修复**：唯一临时 `.txt` 上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+H → CLICK 查找 → TYPE ALPHA → CLICK 替换 → TYPE OMEGA → Tab → Alt+Down → Enter → CLICK 退出查找和替换 → Ctrl+S`，宿主不注入 `client` 或 `groundVlm`。焦点型 CLICK 现由真实派发与 UIA 焦点矩形命中结算；按钮型 CLICK 由真实派发与 UIA hitTest 精确控件名结算，按钮内文本命中时采用可交互祖先，autoPilot 保持精确 CLICK 证据跨 OCR 复核。正式连续 **3/3 PASS、213/213 检查**，65 次 canonical GLM 请求（22/21/22）、24109 prompt / 6796 completion tokens，候选 grounding 14/13/13；每轮 10 步、UIA TextPattern/文件/关闭栏可信检查点 3/3、整帧请求 0、Notepad 残留 0，生产审计全部 `healthy / 100 / findings=0`。证据 `bench/evidence/autonomy-notepad-find-replace-vlm-e2e/summary.json`；这是受控 Windows Notepad Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM 打开文件对话框 E2E 与模态窗口恢复**：唯一临时 A/B 两个 `.txt` 上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+O → TYPE B 完整路径 → Enter`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。Win32 前台身份新增真实 owner HWND 与 UIA `WindowPattern.IsModal`，生产恢复逻辑只接受 owner 精确指向主窗的模态对话框，默认 UIA 与 TYPE 派发随之切换到对话框 HWND；无关前台仍精确恢复主窗。正式连续 **3/3 PASS、201/201 检查**，45 次 canonical GLM 请求（19/6/20）、22611 prompt / 5397 completion tokens，候选 grounding 10/4/10；每轮 3 步、独立对话框身份与 UIA TextPattern/文件/选中标签/对话框关闭检查点 4/4、整帧请求 0、运行中切窗 0、Notepad 残留 0，生产审计全部 `healthy / 100 / findings=0`。主窗/对话框 VLM 请求分别为 `385×300` 与 `801×501`。证据 `bench/evidence/autonomy-notepad-open-file-vlm-e2e/summary.json`；这是受控 Windows Notepad Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM 另存为对话框 E2E**：唯一临时源文件与初始缺席的目标路径上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+Shift+S → TYPE 目标完整路径 → Enter`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。生产动态模态窗口恢复继续绑定 owner 精确指向主窗的“另存为”对话框，策略使用对话框默认聚焦的文件名框。正式连续 **3/3 PASS、201/201 检查**，52 次 canonical GLM 请求（16/18/18）、24265 prompt / 5962 completion tokens，候选 grounding 10/10/10；每轮 3 步、独立对话框身份与 UIA TextPattern/源文件不变/新文件精确/选中标签/对话框关闭检查点 5/5、整帧请求 0、运行中切窗 0、Notepad 残留 0，生产审计全部 `healthy / 100 / findings=0`。源文件保持 15 bytes 与 SHA-256 不变，目标文件精确创建相同 15 bytes 与 SHA-256；主窗/对话框 VLM 请求分别为 `385×300` 与 `801×501`。证据 `bench/evidence/autonomy-notepad-save-as-vlm-e2e/summary.json`；这是受控 Windows Notepad Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM 另存为覆盖确认 E2E 与嵌套模态修复**：唯一临时源文件与已存在旧目标上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+Shift+S → TYPE 目标完整路径 → Enter → CLICK 是(Y)`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。生产恢复逻辑现接受主窗→另存为→确认框的 owner/modal 链；显式 CLICK 标签在分词前精确匹配，UIA hitTest 改用归一化坐标，场景语义缓存按活动窗口隔离。正式连续 **3/3 PASS、228/228 检查**，60 次 canonical GLM 请求（20/20/20）、26694 prompt / 7201 completion tokens，候选 grounding 11/12/11；每轮 4 步、独立对话框身份与 UIA TextPattern/源文件不变/旧目标精确覆盖/选中标签/双对话框关闭检查点 6/6、整帧请求 0、运行中切窗 0、Notepad 残留 0，生产审计全部 `healthy / 100 / findings=0`。源文件保持 17 bytes 与 SHA-256 不变，旧目标 11 bytes 被精确替换为相同 17 bytes 与 SHA-256；主窗/另存为/确认框 VLM 请求分别为 `385×300`、`801×501`、`370–377×134`。证据 `bench/evidence/autonomy-notepad-overwrite-vlm-e2e/summary.json`；这是受控 Windows Notepad Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM 另存为覆盖取消 E2E**：唯一临时源文件与已存在旧目标上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+Shift+S → TYPE 目标完整路径 → Enter → CLICK 否(N)`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。策略在二级模态确认框选择取消，生产动态窗口恢复返回“另存为”，确认框关闭。正式连续 **3/3 PASS、228/228 检查**，61 次 canonical GLM 请求（21/22/18）、26798 prompt / 7730 completion tokens，候选 grounding 12/11/11；每轮 4 步、独立对话框身份与 UIA TextPattern/源文件不变/旧目标不变/选中源标签/另存为保持打开/确认框关闭检查点 6/6、整帧请求 0、运行中切窗 0、Notepad 残留 0，生产审计全部 `healthy / 100 / findings=0`。源文件与旧目标均保持 17/11 bytes、SHA-256 与 mtime 不变；主窗/另存为/确认框 VLM 请求分别为 `385×300`、`801×501`、`377×134`。证据 `bench/evidence/autonomy-notepad-overwrite-cancel-vlm-e2e/summary.json`；这是受控 Windows Notepad Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Notepad 默认 VLM 嵌套模态前台干扰恢复 E2E**：唯一临时源文件与已存在旧目标上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+Shift+S → TYPE 目标完整路径 → Enter → Tab → CLICK 是(Y)`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。确认框绑定后注入真实无关 Tk 前台窗；生产恢复现优先恢复当前 owner/modal 链中的活动确认框，模态失效时才精确回退主窗并清除旧链。正式连续 **3/3 PASS、252/252 检查**，60 次 canonical GLM 请求（17/21/22）、27202 prompt / 6861 completion tokens，候选 grounding 11/11/11；每轮 5 步、独立三级窗口身份与 UIA TextPattern/源文件不变/旧目标精确覆盖/选中标签/双对话框关闭检查点 6/6、干扰区间物理动作 0、恢复后确认框完整感知 1 次、VLM 干扰窗请求 0、整帧请求 0、Notepad 残留 0，生产审计全部 `healthy / 100 / findings=0`。注入到恢复延迟为 435/477/448 ms；主窗/另存为/确认框 VLM 请求分别为 `385×300`、`801×501`、`377×134`。证据 `bench/evidence/autonomy-notepad-modal-recovery-vlm-e2e/summary.json`；这是受控 Windows Notepad Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Edge 默认 VLM 显式滚动 E2E 与滚动动作证据修复**：隔离 Edge 长页面底部放置 `APPLY REPORT`，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `SCROLL down 1000 → CLICK APPLY REPORT`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。新增严格 `SCROLL` 判据解析、有序策略动作、runtime 真实派发方向/行数回执和 autoPilot 动作事实账本；全屏 dHash 容差漏检小窗口滚动时，改用滚动前后权威 OCR 语料的真实增减判定进展，UIA/VLM 元素差不得伪造成功。正式连续 **3/3 PASS、171/171 检查**，34 次 canonical GLM 请求（14/9/11）、14481 prompt / 3428 completion tokens，候选 grounding 9/6/7；每轮 2 步、独立 HTTP/CDP 检查点 5/5、页面真实滚动 523px、APPLY 恰 1 次、整帧请求 0、Edge 残留 0，生产审计全部 `healthy / 100 / findings=0`。证据 `bench/evidence/autonomy-edge-scroll-vlm-e2e/summary.json`；这是受控 Windows Edge Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Edge 默认 VLM 导航/历史/刷新 E2E**：隔离 Edge 的唯一 `/one` 标签页上，生产 `configureVlm → buildAllTools → autonomous_run` 默认 VLM 路径自主完成 `Ctrl+T → Ctrl+L → TYPE /two → Enter → Ctrl+L → TYPE /three → Enter → Alt+Left → Alt+Right → Ctrl+R`，宿主不注入 `client`、`groundVlm` 或 `beforePerceive`。正式连续 **3/3 PASS、150/150 检查**，83 次 canonical GLM 请求（27/28/28）、53602 prompt / 14135 completion tokens，候选 grounding 18/18/18；每轮 10 步、独立 HTTP/CDP/原生窗口检查点 6/6、原始 `/one` 标签保留、新标签最终 `/three` 且 `navigationType=reload`、刷新后生产 VLM 快照含 `THREE PAGE`、整帧请求 0、Edge 残留 0，生产审计全部 `healthy / 100 / findings=0`。诊断保留重复 CDP 观察聚合、启动光标角落 fail-safe、窄 UIA 标题截断与刷新后感知缺口。证据 `bench/evidence/autonomy-edge-navigation-vlm-e2e/summary.json`；这是受控 Windows Edge Desktop Host 模型 E2E，不是跨平台、广泛真实任务确定性或“世界最佳”证明
- **真实 Windows Settings 只读导航闭环**：真实 Microsoft 设置通过 `ms-settings:` 启动，生产 `switch_window/click_mouse/read_text` 依次完成“主页 → 蓝牙和其他设备 → 系统”。连续 **3/3 PASS**，每轮 18/18 检查；OCR 页面文本、UIA 标题栏、精确前台 HWND 与截图共同证明每次导航真实发生，蓝牙开关始终保持关闭。探针拒绝已有设置窗，只执行两次导航点击，零设置变更、零 VLM、零外网；清理只向本次 HWND 发送 `WM_CLOSE`，绝不杀死 `ApplicationFrameHost/SystemSettings`，零残留。该路径未发现新的生产缺陷；仍不是 Desktop Host 模型 E2E、Linux/macOS GUI、广泛跨应用泛化或最佳计算机使用证明
- **真实 Windows Settings 搜索导航闭环**：真实 Microsoft 设置通过生产 `Ctrl+F` 聚焦搜索框，`type_text` 输入 Unicode `蓝牙`，`read_text` 独立验证查询与“蓝牙和其他设备设置 / 查找并解决蓝牙设备的问题”建议，`Enter` 打开“蓝牙和其他设备 → 设备”页。连续 **3/3 PASS**，每轮 20/20 检查；查询、建议、目标页文本、UIA 标题栏、前台 HWND 与截图共同证明搜索闭环，蓝牙保持关闭。探针拒绝已有设置窗，零设置变更、零 VLM、零外网；UIA 瞬时 busy 由探针有界重试，未发现生产缺陷。清理只向本次 HWND 发送 `WM_CLOSE`，零残留；仍不是 Desktop Host 模型 E2E、Linux/macOS GUI、广泛跨应用泛化或最佳计算机使用证明
- **Windows Calculator 历史算术验收**。先前版本以 UIA 定位和生产切窗点击计算 `12 + 30 = 42`、`42 × 2 = 84`，3/3 轮通过。[V15 启动和撤销](docs/windows-startup-v15.md)要求新窗口属于本次启动的进程或其可验证的直接子进程。无法确认归属的系统代理窗口会被拒绝。本轮以记事本和 Edge 验证，未重新验收计算器。
- **真实隔离 Edge 收藏夹创建闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 HTTP/CDP 上打开唯一页面，生产 `switch_window/press_hotkey/click_mouse/type_text` 完成 `Ctrl+D`、精确切换到“已添加到收藏夹”对话框、UIA 定位 `收藏夹名称` 编辑框与 `完成` 按钮、键入唯一自定义名称并保存。连续 **3/3 PASS**，每轮 21/21 检查；UIA ValuePattern 证明名称输入，`Default/Bookmarks` 在 Edge 运行中与退出后均证明收藏夹栏存在唯一 `user_add` URL 条目，名称与 URL 精确匹配。零 VLM、零外网、零 Edge 残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 收藏夹重新打开闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 HTTP/CDP 上先通过生产 `Ctrl+D` 创建自定义收藏夹，再键盘导航到 B 页、`Ctrl+Shift+B` 显示收藏夹栏、UIA 定位并点击该收藏夹条目。连续 **3/3 PASS**，每轮 30/30 检查；CDP URL、title 与 visibility 证明精确回到 A 页，`Default/Bookmarks` 在运行中与 Edge 退出后均证明唯一 `user_add` 条目及精确名称/URL。零 VLM、零外网、零 Edge 残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 收藏夹删除闭环**：真实 Microsoft Edge 在独立临时 profile 与回环 HTTP/CDP 上先通过生产 `Ctrl+D` 创建自定义收藏夹，再 `Ctrl+Shift+B` 显示收藏夹栏、再次 `Ctrl+D` 打开编辑器、UIA 定位 `删除` 按钮。`request_approval/grant_approval` 完成目标绑定与带外确认码授权，新鲜度探针 `fresh=100` 后生产 `click_mouse` 执行删除。连续 **3/3 PASS**，每轮 33/33 检查；`Default/Bookmarks` 与收藏夹栏同时证明条目移除，页面保持打开，Edge 退出后仍缺席。实测修复 `defaultFreshnessPort` 的 `metaOnly` 捕获未请求 `wantHashes` 导致服务端不返回 dhash、所有危险审批点击被 `current-capture-unavailable` 永久阻断的问题。零 VLM、零外网、零 Edge 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实隔离 Edge 文件上传自主环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上打开本地 HTTP 上传表单，生产 `createWebBrowserDriver → createWebTutorialPort → buildAllTools/autonomous_run` 自主完成 `DOCUMENT` 文件设置与 `APPLY REPORT` 提交。连续 **3/3 PASS**，每次 2 步、CDP 文件设置 1 次、OCR 判据 2/2、独立 HTTP 检查点 6/6；服务端独立验证文件名 `proof.txt`、23 bytes、SHA-256 与原文 `Q4 REPORT\nUPLOAD PROOF\n`，最终 `applied/done=true`、`applyCount=1`。物理点击仅 APPLY 一次、`type_text` 零次，最终快照含 `ocr-window-scoped`/`uia-perceived` 且无降级。文件路径只能来自宿主教程绑定；无教程、无 CDP 驱动、非法/超限文件、多目标、无效域或伪回执均 fail-closed，绝不回退像素文件选择。零 VLM、零外网、不触碰用户浏览器配置/标签页、零 Edge 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与跨应用泛化仍在案
- **真实隔离 Edge 文件下载自主环**：真实 Microsoft Edge 在独立临时 profile 与回环 CDP 上打开本地 HTTP 下载页，宿主通过生产 `configureDownload` 将下载目录限定为本次临时目录，生产 `buildAllTools → autonomous_run` 自主点击 `GET REPORT` 并触发 attachment 下载。连续 **3/3 PASS**，每次 1 步、OCR 判据 1/1、独立文件检查点 6/6；下载文件 `downloaded-report.txt`、25 bytes、SHA-256 `9813b643…e3d1`、原文 `Q4 REPORT\nDOWNLOAD PROOF\n` 均精确匹配。物理点击仅下载按钮一次、`type_text` 零次，最终快照含 `ocr-window-scoped`/`uia-perceived` 且无降级。下载目录只能由宿主配置，模型参数不能选择任意本地路径；零 VLM、零外网、不触碰用户浏览器配置/标签页、零 Edge 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与跨应用泛化仍在案
- **真实 Notepad→Edge→Notepad 文件往返闭环**：真实 Notepad 在唯一临时 `source.txt` 上由生产 `autonomous_run` 自主完成 `type:文本编辑器 → click:文件 → click:Ctrl+S`，UIA TextPattern 与持久文件内容/mtime 证明保存；隔离 Edge 经生产 WebTutorial 绑定与 CDP `setFileInput` 选择该精确文件，策略自主 `click:APPLY REPORT → click:GET REPORT`，回环 HTTP 独立校验 multipart 文件名、9 bytes、SHA-256 与原文 `Q4 REPORT`，派生下载精确为 `result.txt`、24 bytes、SHA-256 `e4b5a952…d38101c`、原文 `Q4 REPORT\nDOWNLOAD PROOF`；第二个真实 Notepad 再用 UIA TextPattern 复读。连续 **3/3 PASS**，每轮源 Notepad 3 步、Edge 3 步，源/Edge OCR 判据均 **3/3**，源/Edge 可信检查点分别 **1/1、4/4**，事件顺序恒为 `notepad-source-saved → edge-upload-downloaded → notepad-result-verified`。实测修复快捷键候选丢弃单字母键导致 `Ctrl+S` 被 `Ctrl+N`/`Ctrl+Shift+S` 冒充，以及文件选择成功后判据未及时回填导致重复选择；文件选择只结算精确 `SELECT` 判据，上传仍由独立字节真相证明。零 VLM、零外网、零 Notepad/Edge/TabState 残留；仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Windows Explorer 文件拖拽自主闭环**：唯一临时目录中仅放 `proof.txt` 与 `DEST`，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活；UIA `listitem`/`treeitem` 现在进入可交互角色链，生产 `buildAllTools → autonomous_run` 从判据 `拖动 "proof" 到 "DEST"` 自主产生 `drag:proof`。连续 **3/3 PASS**，每轮 1 步、判据 1/1、可信文件检查点 2/2；独立文件系统证明源文件消失、`DEST/proof.txt` 出现且 20 bytes、SHA-256 `ad223b8c…4749b`、原文 `EXPLORER DRAG PROOF\n` 精确保持。清理只向本次 HWND 发送 `WM_CLOSE`，绝不杀死 `explorer.exe`；零 VLM、零外网、零窗口/临时目录残留。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛文件操作泛化仍在案
- **真实 Windows Explorer 文件复制自主闭环**：唯一临时目录中放 `A-proof.txt` 与 `Z-DEST`，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `buildAllTools → autonomous_run` 按有序判据自主执行 `click:A-proof → Ctrl+C → click:Z-DEST → Enter → Ctrl+V`。连续 **3/3 PASS**，每轮 5 步、判据 5/5、可信文件检查点 2/2；独立文件系统证明源文件保持且 `Z-DEST/A-proof.txt` 出现，源/目标均为 20 bytes、SHA-256 `1c326eb0…52751`、原文 `EXPLORER COPY PROOF\n`。实测修复 UIA `SelectionItemPattern` 裸 `IUnknown` 选中态读取，以及显式 `CLICK`/`HOTKEY` 判据被 OCR 复核误撤回：两类动作判据现只由本轮真实派发与新鲜证据锁定，OCR 不能冒充或撤回。清理只向本次 HWND 发送 `WM_CLOSE`，绝不杀死 `explorer.exe`；零 VLM、零外网、零窗口/临时目录残留。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛文件操作泛化仍在案
- **真实 Windows Explorer 文件移动自主闭环**：唯一临时目录中放 `A-proof.txt` 与 `Z-DEST`，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `buildAllTools → autonomous_run` 按有序判据自主执行 `click:A-proof → Ctrl+X → click:Z-DEST → Enter → Ctrl+V`。连续 **3/3 PASS**，每轮 5 步、判据 5/5、可信文件检查点 2/2；独立文件系统证明源路径最终缺席且 `Z-DEST/A-proof.txt` 出现，目标文件精确为 20 bytes、SHA-256 `ada6b72b…868e3`、原文 `EXPLORER MOVE PROOF\n`。本里程碑复用已验证的 UIA 选中态与显式动作判据证据通道，没有新增生产代码修复；清理只向本次 HWND 发送 `WM_CLOSE`，绝不杀死 `explorer.exe`；零 VLM、零外网、零窗口/临时目录残留。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛文件操作泛化仍在案
- **真实 Windows Explorer 文件重命名自主闭环**：唯一临时目录中放 `A-proof.txt`，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `buildAllTools → autonomous_run` 按有序判据自主执行 `click:A-proof → F2 → TYPE "B-proof" → Enter`。连续 **3/3 PASS**，每轮 4 步、判据 4/4、可信文件检查点 2/2；独立文件系统证明源 `A-proof.txt` 最终缺席且 `B-proof.txt` 出现，目标文件精确为 22 bytes、SHA-256 `b433ac25…bddb232`、原文 `EXPLORER RENAME PROOF\n`。实测新增严格 `TYPE` 动作判据：策略只向当前焦点键入精确文本，runtime 只在真实派发且 UIA 焦点值命中时回填，autoPilot 将 `TYPE` 作为历史动作证据，OCR 不能冒充或撤回。Explorer F2 只替换主文件名并保留扩展名，因此键入 `B-proof` 生成 `B-proof.txt`。清理只向本次 HWND 发送 `WM_CLOSE`，绝不杀死 `explorer.exe`；零 VLM、零外网、零窗口/临时目录残留。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛文件操作泛化仍在案
- **真实 Windows Explorer 多文件整理自主闭环**：唯一临时目录中放 `A-move.txt`、`B-rename.txt`、`C-copy.txt` 与 `MOVED`/`COPIED`，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `buildAllTools → autonomous_run` 按 15 条有序判据自主完成移动、重命名与复制。本次修复后实跑 **PASS**：15/15 判据、6/6 可信文件检查点，独立文件系统证明移动源缺席/目标精确、重命名源缺席/目标精确、复制源与目标逐字节一致；F2 未进入编辑态时，runtime 只点击屏面上唯一的重命名按钮并再次以 UIA 焦点复核编辑态，显式 `TYPE` 在非可编辑焦点上零派发。零 VLM、零外网，清理仅向本次 HWND 发送 `WM_CLOSE`，绝不杀死 `explorer.exe`，零窗口/临时目录残留。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Windows Explorer 地址栏导航闭环**：唯一临时 ALPHA/BETA 目录各放一个 marker 文件，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `press_hotkey/type_text` 完成 `Ctrl+L` 键入 BETA 完整路径、`Enter` 导航、`Alt+Left` 返回、`Alt+Right` 前进与 `F5` 刷新。连续 **3/3 PASS**，每轮 26/26 检查；精确 HWND UIA `listitem` 与窗口身份证明每次目录转换，HWND 始终稳定，两个 marker 文件内容与 mtime 均保持不变。零 VLM、零外网，清理仅向本次 HWND 发送 `WM_CLOSE` 且零残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Windows Explorer 新建文件夹并重命名闭环**：唯一临时 ROOT 目录中仅放 marker 文件，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `press_hotkey/type_text` 完成 `Ctrl+Shift+N` 新建文件夹、键入名称、`Enter`、`F2` 重命名、键入新名称与 `Enter`。连续 **3/3 PASS**，每轮 29/29 检查；文件系统证明新目录存在且旧目录缺席，精确 HWND UIA `listitem` 与 `selected` 证明新建和重命名结果，marker 文件内容与 mtime 保持不变。零 VLM、零外网，清理仅向本次 HWND 发送 `WM_CLOSE` 且零残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Windows Explorer 搜索过滤闭环**：唯一临时 SEARCH 目录含 ALPHA/BETA/NOTES 三个文件，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，生产 `press_hotkey/type_text` 完成 `Ctrl+F`、键入 `ALPHA`、`Enter` 搜索与 `Alt+Left` 返回。连续 **3/3 PASS**，每轮 22/22 检查；精确 HWND UIA `listitem` 集合证明“三项全量 → ALPHA 单项 → 三项全量”，HWND 全程稳定，三个文件内容、大小与 mtime 均保持不变。零 VLM、零外网，清理仅向本次 HWND 发送 `WM_CLOSE` 且零残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **真实 Windows Explorer 列排序闭环**：唯一临时 SORT 目录含 ALPHA/BETA/GAMMA 三个不同大小文件，真实资源管理器经生产 `list_windows`/`switch_window` 精确 HWND 激活，UIA 提供 `名称`/`大小` 列头几何，生产 `click_mouse` 完成名称升降序与大小升降序。连续 **3/3 PASS**，每轮 23/23 检查；精确 HWND UIA `listitem` 顺序证明四种排序结果，HWND 全程稳定，三个文件内容、大小与 mtime 均保持不变。零 VLM、零外网，清理仅向本次 HWND 发送 `WM_CLOSE` 且零残留；该路径未发现新的生产缺陷。仍不是 Desktop Host 模型 E2E，真实 VLM grounding A/B、Linux/macOS 真实 GUI 与广泛跨应用泛化仍在案
- **Windows 焦点身份闸**：普通/原子键入与点击把已核验 `win32:<HWND>` 贯穿到 Python 实际注入点；复焦保持同一窗口身份，`io_lock` 内与 HID 写入线程逐次复核。首次不符零物理调用并报 `not_sent`，部分投递后只清理、不重放、不伪报未投递；dry-run 不探测前台，Android 不继承宿主身份。HWND 复用、真实宿主隔离与截图到注入竞态仍未消除
- **可插拔混合模式**：可选接入本地视觉模型（OmniParser 类）与无障碍 Provider 获得精确坐标
- **心智三器官（Φ 纪元 / The Mind Organs）**：前额叶预演（Prefrontal preplay）—— 每次点击前以 (场景类型 × 动作键) 的 Jeffreys Beta 后验透明披露历史成败（`prior` 锚点 + 意外比特 `transition_surprise_bits`），预测背叛自动沉淀为反技能；边缘系统（Limbic arousal）—— 单一全局唤醒标量（noisy-OR 融合六路世界回击，惊吓即刻、平复 τ=90s）增益调度 settle 时长、验证视野与上下文钉扎（受惊多等/看宽/钉牢，唤醒 0 时逐位回归旧行为）；髓鞘化动作通道（Myelinated action path）—— `/v1/action` 端点把「前帧→动作→判稳→证据帧」收进服务端同一把 IO 锁：一次带验证的点击从 3 次跨进程往返坍缩为 1 次，且前后帧配对具有因果纯度（capability 0.7.0；旧服务诚实回退三段旧路）
- **统合四器官（Σ 纪元 / The Integration Organs）**：全动词髓鞘（All-verb myelin）—— type_text / drag_mouse / press_hotkey 三条运动通路全部接上动作-证据原子（capability 0.8.0：`want_region_hash2` 双区域通道让拖拽的 Y-4 输运三元组在单次往返内完备，drag 从 5 次往返坍缩为 1 次）；热键回执即证据（Receipt-as-evidence）—— `press_hotkey` 第一次有了验证环，三分判决律（copy 类屏幕零变化是常态 / 窗口类变化即证据 / 语义随焦点的键诚实说不知道）根除「每次复制都假警报」；场景命名（Scene naming）—— click 的 target_description 向场景类型投票，`scene-N` 黑话第一次有了人类可读的名字（跨进程快照存活）；罗盘（Compass）—— `start_complex_task` 拆解前向世界图景要路线建议（当前场景 → 意图词面命中的目标场景型 → Θ 的 Dijkstra 比特最短路），以「历史统计、仅供参考」的身份进入规划提示（无名/无图/词面不交 ⇒ 诚实沉默，不浪费规划 Token）
- **GLM-5.3-Flash 云脑皮层（可选）**：十器官外接智谱视觉大模型（元素接地 / 语义判决 / 看屏问答 `ask_screen`），与本地感知保守双脑仲裁，零 Key 零成本优雅降级
- **万脑归一（纪元 Ψ）**：全平台视觉模型统一支持——14 颗脑（智谱 / DeepSeek / OpenAI / Anthropic / Gemini / 通义 / Kimi / 豆包 / Grok / 硅基流动 / OpenRouter + Ollama/vLLM/LM Studio 本地免钥）密钥给谁就用谁，主力挂了备补位；缺省 GLM 行为逐字节不变
- **自主智能环（纪元 Φ，默认关闭）**：`autonomous_run` 元工具一次调用驱动"识别→判断→执行→进化"四环闭环——自主宪法六律立法（destructive 恒审批），立法者显式开启才自主

### 跨动作输入保持

需要跨越多个工具调用持续按住按键或鼠标按钮时，使用有界租约，而不是把一次原子点击伪装成持续保持：

| 工具 | 用途 | 关键边界 |
| --- | --- | --- |
| `hold_key` | 持续按住一个宿主按键，返回不透明 `hold_id` | `key` 非空且最多 64 字符；`ttl_ms` 默认 30000，范围 1–120000 |
| `hold_mouse` | 持续按住一个宿主鼠标按钮 | `button` 为 `left`/`right`/`middle`，默认 `left`；TTL 同上 |
| `release_hold` | 按 `hold_id` 显式释放一个租约 | `hold_id` 非空且最多 128 字符；未知或已消费 ID 不会重复物理释放 |
| `release_all_holds` | 释放全部活动租约，用于完成、取消或恢复 | `reason` 默认 `explicit`，非空且最多 64 字符 |
| `input_holds` | 只读查看活动租约、目标与剩余 TTL | 无参数 |
| `input_hold_audit` | 只读查看有界租约生命周期审计 | 无参数 |

租约在显式释放或 TTL 到期时结束；同时最多保持 8 个不同物理目标，重复目标会被拒绝。物理释放失败时租约保留以供重试，不会被虚报为已释放。保持状态是宿主级状态，不支持按 surface 隔离；后续普通与原子热键会把活动保持键纳入同一安全判定，重放只清理本次执行创建的租约。两类热键都在派发前读取有效键快照，服务端在同一 IO 锁内复核（含 `return`/`enter` 等别名归一）；键形变化时以 `INVALID_STATE`/`not_sent` 拒绝且零派发，旧服务缺少该能力时也会显式拒绝而非静默降级。显式 `host:*` 热键仍作用于宿主当前焦点，必须通过敏感输入粘贴闸；危险热键干跑只验证策略，不预留或消耗真实审批。原生点击、输入和拖拽会保留已有修饰键租约，并拒绝与已保持鼠标按钮或非修饰键的冲突。干跑不会创建物理保持状态。

## 世界级突破：四大自研引擎

针对纯视觉 CUA Agent 的四个真实失败模式，各以一个引擎对症击破：

| 失败模式 | 引擎 | 机制 |
| --- | --- | --- |
| **盲点**：点击落空却以为成功 | 行为效果验证（`perceptualHash` + `actionVerifier`） | 动作前后各取一次整屏 dHash 指纹，汉明距离对比；相似度 > 0.97 判定疑似无效操作，锚点直接告警并引导 `zoom_inspect` 复位 |
| **坐标幻觉**：全屏估坐标误差大 | 二阶段定位（`zoom_inspect`） | 裁剪目标邻域放大重绘 2 倍密度细网格，锚点附带 `crop_bounds` 与映射公式 `full_x = x0 + fx*(x1-x0)`，微观定位精确映射回全屏 |
| **无跨会话记忆**：每次从零找按钮 | 场景式 UI 记忆（`remember_ui` / `recall_ui`） | 验证生效的点击自动沉淀为 landmark；自然语言召回（中英混合分词 + 重合系数 + 成功次数加成 + 时间衰减），召回值仅作先验、强制截图复核 |
| **不可复现**：成功路径无法固化 | 行动日志与重放（`journal` + `replay_actions`） | post-execute 观察者记录全部动作 JSONL（可落盘）；`replay_actions` 按 confirm 显式确认后逐步重放，成功操作序列即刻变成可执行宏 |

配套增强：

- **递进式恢复提示**：熔断守卫升级 —— 第 1 次失败注入「zoom 精定位」建议，第 2 次注入「换模态（键盘导航/滚动/记忆召回）」建议，第 3 次熔断冷静一轮
- **干跑模式**（`dryRun: true`）：动作类系统调用只记录不执行、截图保持真实 —— 提示词调试与演示的零风险沙箱
- **置信度自报**：`click_mouse.confidence < 0.6` 时主动建议先 `zoom_inspect`，把模型的不确定性显式化

## 第二轮优化创新：自适应感知闭环

四大引擎各自工作后，暴露出四个新的系统性损耗点，本轮以「指纹驱动」统一击破：

| 损耗点 | 机制 | 收益 |
| --- | --- | --- |
| **重复截图**：屏幕没变也全管线跑一遍 | 变化门控（change-gated screenshots）：截屏后先算 dHash，与窗口内最新指纹距离 ≤ 3 ⇒ 跳过压缩/入窗，返回 `unchanged` 锚点引用旧图（`force:true` 可强制刷新） | 稳态场景 Token 与 CPU 双降；模型被明确告知"屏幕未变，勿重截" |
| **动画期误判**：固定 400ms 后验证，把"还在动"当成"生效了" | 自适应稳定等待：轮询整屏指纹直到相邻两次距离 ≤ 1（屏幕稳定）或超时 settleMs×4 | 验证窗口自动对齐 UI 真实节奏，快页面提前返回，慢页面等够 |
| **原样重试死循环**：失败后同坐标再点、同文本再输 | 防死循环守卫：上次同签名动作已验证无效 ⇒ 立即拦截并注入换策略指引（zoom / recall / 键盘导航 / 滚动）；无效果信息时第 3 次重复拦截 | 幂等重试留余地，盲目复读必拦截 |
| **记忆跨场景误召回**：登录页记住的坐标被召回给设置页 | 场景指纹加成：landmark 记录形成时的整屏指纹；`recall_ui` 用当前窗口指纹做匹配，同场景（相似度 ≥ 0.9）+0.3 强加成 | "还是那个界面"时历史坐标才最可信，记忆从"迷信"变"情境化" |

配套：**Token 仪表盘** —— 每张截图锚点携带 `context_images: n/limit`，模型随时知道图片预算余量。

## 第三轮创新：预期锚定的区域级验证

前两轮的全屏指纹验证存在一个被掩盖的缺陷：**全屏 dHash 对局部小变化不敏感**——输入框出现光标、短文本上屏这类元素级反馈，在 64 位全屏指纹里只翻转几位，相似度仍 >0.99，会被误判为盲点。本轮以三个机制补全感知维度：

| 机制 | 设计 | 解决的问题 |
| --- | --- | --- |
| **双尺度验证** | `regionDhash`：以动作点为中心裁剪邻域单独取指纹。判定矩阵：全屏变 = `page-level`；仅区域变 = `element-level`（光标/高亮/文字）；都没变 = 盲点 | 局部反馈的误判：点击确实生效但画面只变了一小块 → 不再误报"点空了" |
| **焦点追踪**（`focusTracker`） | 点击/拖拽终点自动登记焦点（带 30s 过期）；`type_text` 无需模型传坐标，自动围绕焦点区域验证 | 工具间隐式上下文：输入的位置几乎总是上次点击的位置，文字上屏这类最微弱的变化获得专属放大器 |
| **预期锚定**（`expected_change`） | `click_mouse`/`type_text` 新参数：行动前声明预期视觉变化；锚点回显预期，`next_step` 强制要求截图核对，不符即视为部分失败 | 验证从"有没有变化"升级为"变化是否符合预期"——把模型的世界模型（world model）显式化并置于可核对地位 |
| **预算感知编排** | `start_complex_task` 新参数 `time_budget_sec`：子任务边界检查时钟，超时优雅中止并返回 `[TIMEOUT]` + 部分轨迹 | 长任务的无限烧钱问题：降级而非失控 |

锚点效果块示例（第三代）：

```json
"effect": {
  "detected": true,
  "scale": "element-level",
  "screen_similarity_pct": 99.8,
  "region_similarity_pct": 71.2
}
```

全屏几乎没变（99.8% 相似）但焦点区域剧变（71.2%）——典型的一次成功聚焦输入，旧版会误报盲点，新版精确识别为元素级效果。

## 第四轮创新：语义闭环（文字感知 + 视觉差分）

前三轮的验证停在像素层——"变化是否符合预期"最终仍靠模型看图自判。本轮装上**文字感知**（本地 OCR）与**变化定位**（视觉差分），把验证推到语义层：系统直接确认"预期的内容出现了没有"。

| 机制 | 设计 | 解决的问题 |
| --- | --- | --- |
| **`find_text`：文字→坐标定位** | 截干净屏（无网格叠加）→ 本地 OCR → 每个命中文词返回**精确中心坐标** | 带文字标签的元素不再靠坐标估算——坐标幻觉的最大来源被彻底消灭 |
| **`read_text`：区域文字读取** | 区域裁剪 + 放大 + OCR，返回纯文本 | 只需文字内容时用文本替代截图，Token 数量级下降 |
| **`diff_view`：视觉差分** | 最近两张截图逐像素差 → 分块聚合 → 连通域合并 → 红框差分图 + 变化区域坐标清单 | "动作到底改变了什么"由系统算出并画出来，模型不再肉眼对比两张整屏 |
| **语义自证（type_text）** | 输入后自动 OCR 焦点邻域，核对**输入的文字真的上屏了**（无需参数） | "打进了错误的框 / 输入法吞字 / 焦点丢失"三类隐形事故现形 |
| **`expected_text`（click_mouse）** | 点击后 OCR 点击点邻域，核对预期文字 | 像素变化 + 语义命中 = 双重确认；语义不符即使像素变了也判失败 |

OCR 默认开启（`enableOcr: true`，语言包首次使用联网下载，`ocrLang: auto` 按 OS locale 选择，中文系统 `chi_sim+eng`，其余 `eng`）；显式设为 `false` 可关闭，OCR 不可用时所有语义特性优雅降级，其余功能不受影响。`diff_view` 纯 sharp 实现，零额外依赖。

验证栈最终形态（四层）：

```
L1 像素   dHash 双尺度 —— 有没有变化？在哪一级（页面/元素）？
L2 定位   visualDiff   —— 变化的精确边界与中心坐标
L3 语义   OCR 核对     —— 变化是否包含预期的文字内容？
L4 预期   expected_*   —— 与模型行动前声明的预期对照
```

## 第五轮创新：自进化技能库 + 风险感知人机协同

前四轮都在改进「单次执行的质量」；本轮解决两个更高维的问题：**成功经验无法沉淀**（同一个工作流每次从零探索）与**凭据安全**（Agent 不该替人输密码）。

### 自进化技能库（Trajectory → Skill → Reliability）

| 环节 | 机制 |
| --- | --- |
| **归纳** | 复杂任务成功后自动把本次轨迹（`markTaskStart` 以来的可重放动作）固化为技能：触发描述 + 步骤序列 + 入口场景指纹；`save_skill` 供手动沉淀任意日志片段 |
| **去重强化** | 完全相同的步骤序列不重复建卡——同一工作流做三遍 = 一个技能验证三次（可靠度 3/3），而非三张孤儿卡 |
| **持久化** | `skillLibraryPath` 配置后技能跨会话存活：上一个会话学会的工作流，下一个会话开箱即用 |
| **匹配** | `match_skill`：文本重合 + Laplace 平滑可靠度 + 入口场景同屏加成（dHash ≥ 0.9）+ 新近度；技能是先验不是保证，锚点仍要求事后验证 |
| **闭环校准** | `run_skill` 的每次成败回写 `successCount/attemptCount` —— UI 演化导致技能失效时可靠度自然衰减，匹配排序自动降级；失败提示引导手动修复并重新 `save_skill` |

### 风险闸门（Credentials Belong to Humans）

世界级 CUA 的安全共识（如 Operator）：**凭据类输入交还用户**。本实现为两段式，全部复用既有基础设施：

1. **敏感焦点标记**：`click_mouse` 的 `target_description` 命中风险词（密码/验证码/2FA/OTP/API key…，可配置）⇒ `focusTracker` 将焦点标记为敏感，锚点携带 `sensitive_focus` 并预警
2. **输入拦截**：`type_text` 到敏感焦点（或文本自身命中风险语义）⇒ 返回 `ACTION_REQUIRED`，要求暂停并请用户亲自输入；**待输内容绝不回显**（`[REDACTED]`）

## 第六纪元（J）：工程收敛 —— 全库质量加固

前五轮堆出了 32 个数学引擎与 D-1~D-7 器官方阵；本轮停止加-feature，把整个器官群焊牢：**四条主链致命修复**（Python 服务真实点击此前 100% TypeError、shm 传输生命周期注册表单主、降级排练不再误锁主机执行、D-4 判决三方言配对令 `rejected` 否决权首次可达）、**审批协议改为"请求 ≠ 同意"**（`grant_approval` 是执行前置）、安全面（AppleScript 注入序、中间件洋葱序、nonce 双解码）与数十项中危修复。287 测试全绿起步。

## 第七纪元（K）：留白兑现 —— 诚实声明的空白逐一落成

| 留白 | 落成 |
| --- | --- |
| 排练永远 `degraded`（无验证层） | **虚拟屏模拟器**（`sandbox/virtualScreen.ts`）：确定性控件世界，命中测试产 L1 证据、焦点输入产 L4 证据（`expectedText` 核对）——历史性一刻：`passed` 首次可达，肌肉记忆固化真实触发 |
| Windows 环境塑形缺席 | **WindowsAdapter**：PowerShell + Win32 P/Invoke（raise/maximize/move/set_zoom），几何快照 undo，PS 单引号转译封死标题注入面 |
| Actor 无真实后端 | **双通道**：DSH `agents` 服务在场走服务；缺席走技能回放（可靠度 > 0.5）并回写结局；双缺席诚实 `[FAILED]` |
| 会诊只有规则表 | **贝叶斯皮层**：六症候群 × 五信号 CPT，log-sum-exp 精确枚举；规则为主、信念侧写随报告附体 |
| 统计兵器缺口 | **SSD 二阶随机占优**（FSD 交叉时按下偏矩不等式裁决）、**同形字归一化**（西里尔/希腊/全角三层混淆仍命中风险词）、**噪声容忍环检测**（汉明容差 6） |
| 无科学基准 | **基准套件**（`npm run bench`）：消融/标定/参数消融/联合标定四件套，首跑全绿 |

## 第八纪元（L）：服务归属立法 —— 消费方终于有注册方

**法条：仓内天然属主自荐，宿主裁决总线。** D-5 `apply()` 经可选 `ctx.set?` 面自荐 `dsh.sandbox` 引擎视图；D-7 自荐 `dsh.knowledge-pipeline`；宿主无 `set` 面 ⇒ 既有诚实降级一字不动。同时把三处"死导出"契约占位符激活为执法面（`hasVerificationLayer` 进审计面、`SandboxDoctorView` 得真实门面适配器、intent 铸造走 `IdGenerator` 三重防碰撞）。

## 第九纪元（M）：值即边界 —— 五项数值留白交付

- **Windows `set_contrast`**：SystemParametersInfo 官方 API（SPI_GETHIGHCONTRAST 快照 → SPI_SETHIGHCONTRAST 置位，undo 还原原 flags）
- **同形字算术全表**：五个数学字母系（U+1D400..）、带圈、上标、亚美尼亚/科普特系——码点算术生成，零数据文件，扩展 = 一行
- **CPT 蒸馏标定**（`calibrateCptFromRules`）：32 信号组合全枚举 + 共现计数 + Beta(1,1) 平滑 + 专家收缩；与规则首判一致率 0.484 本身即量化数据，真遥测接入 = 换 oracle 接口不变
- **SO_PEERCRED 服务端半**：UDS 连接捕获对端 PID，auth 中间件强校验 `token.pid == peer_pid`（非 Linux 优雅回退）

## 第十纪元（N）：残差根除

swarm 跨会话重复入账以**持久化消费水位**根除（restore 后跳过已消费前缀）；**审批盲区硬前置根除**——闸门开启时双描述通道皆沉默的点击返回 `ACTION_REQUIRED` 而非透明放行（合规是零成本的：带描述重发即可）；虚拟屏 drag 命中证据与 switch_window 标题匹配焦点证据补齐。套件 325/318/0 败。

## 第十一纪元（O）：28 项清账战役 —— 世界性创世升级

七轮战役后的全量待完善清单，按推荐执行序 28 项逐一兑现（`test/epochO.test.ts` 逐项执法）：

**环境与真机**：Windows 真机基准落地（`test/realMachineWin.bench.ts` 四实验全绿 —— D-5 服务真截屏 → tesseract.js 离线 OCR → **真 pyautogui 物理点击** → tkinter 世界状态翻转；E1b 陷阱改道与 E3 学习曲线在真机上复现）；POSIX shm 跨进程往返测试 + Linux CI workflow（`/.github/workflows/ci.yml`）；sharp/tesseract.js 入库后 7 项环境闸全绿。

**潜伏 bug 群根除（真机执法的战果）**：① Windows `set_contrast` 的三只（apply 误要求窗口句柄 / PS `\"` 转义非法 / pvParam 须为 HIGHCONTRAST **结构体**）—— 真机往返 126→127→126 VERIFIED；② `screen.py` JPEG 闭包 UnboundLocalError（任何平台必炸）；③ GPD 矩估计反演代数错误（(k−1)/(2k−1) → (k−1)/(2k)，双估计器上线后现形）；④ contextManager id 时钟回拨。

**数学器官**：GPD **PWM 第二估计器** + 一致性检验（主估计权归 PWM）；**双边 CUSUM** + 环前终身基线（基线不再随环翻转，痊愈臂 = RECOVERY 洞见）；W₁ **信息熵加权**（w1Info/infoRatio 双视图显形掩蔽）；I-4 **相干瞬移场**（≥2 特征同矢量共移 = 刚体重排证据，单候选诚实瞬态）；LTLf **性质挖掘器**（有界响应/先序/防重三族自动立法，支持度≥3 零反例才立）；A² 临界值 **MC 自举表** + Kalman Q/R / Schmitt / NCD 阈**标定回路**（`src/calibration.ts`）。

**架构补全**：`dsh.vision.structured/traditional` 服务自荐（单属主铁律）；worldModel **run 级快照**（fork/merge 重放，并发同号类型重铸）；restore 悬空引用三重校验；沙箱 **L3 场景 OCR**（`sceneOcr` 点燃休眠的 L3-semantic 层）；switch_tab **标签页栈模型**（role='tab' 循环指针）；SO_PEERCRED **Node 客户端半**（undici UDS dispatcher + 桥注入）；token **真实消耗计量**（工位自报回路 `tokenUsageReported`）；审批根除的**模型侧协议强制**（`target_description` schema 必填）；首轮知识检索**串行化选项**；homoglyph **Unicode confusables 全表**（1665 条蒸馏，~22MB/s）。

## 第十二纪元（P）：灭虫圣战 —— 全库清虫 + 虫型免疫机制

对全库（TS 13 文件深审 + Python 3 文件 + 机械扫描）猎杀潜伏 bug，**共根除 7 只**，并把每类虫型铸成永久免疫：

- **#8（严重）`auth_middleware` 顺序倒置**：peer-PID 比对在令牌解析之前执行——UDS+Linux+peercred 路径（M 纪元 SO_PEERCRED 服务端半）**落地即 UnboundLocalError 崩溃**。M-4 源级执法从未运行故未现形。
- **#9（严重）A² 反号约定**：`calibration.ts` 的 GPD CDF 用了与采样器相反的 ξ 符号约定——MC 临界表在错误分布下计算（分位 78–160 vs 文献 ~0.5–1.1）。
- **#10 标定器 NaN 泄漏 + 装饰字段**：`calibrateNcdThreshold` 被毒化后仍返回貌似合法的标定；`calibrateKalmanQR` 的 `predicted` 字段从未被使用（API 谎言）——修为真互补滤波。
- **#11/#12（严重）swarm 消费水位双缺陷**：restore 静默丢弃持久化的水位（N-1 的根除名存实亡）；水位基于 journal 滑窗位置（容量饱和后位置不稳 ⇒ 会话中途永久停止积累经验）。修为「武装水位」：恢复后首轮前缀跳过即标记进身份游标（WeakSet），会话内驱逐免疫。
- **#13** `recombine` 去重强化路径漏 `save()`（崩溃窗口内计数丢失）。
- **#14** 多显示器准星钉边：全局虚拟屏坐标混入截图本地域——鼠标在副屏时给出**自信的错位** grounding 信号；修为域外诚实缺席。
- 另修 `verify` 的 V2c 环境假设（pyautogui 装机后"无显示"模拟失效——改毒性模块注入，任何机器确定性执法）。

**免疫机制（创世）**：`scripts/bug_class_lint.py` —— **Bug 类注册表（BCR）**：每类历史虫型（PS 引号律/闭包重赋值/时钟单调假设）铸成机械检测器，全库扫描签名形状，接入 `npm run verify` 构建闸；`test/epochP.test.ts` —— **属性测试炮台**：全部统计引擎过「已知参数恢复 + 闭式对齐 + 不变量」关（Hurst iid→0.5、置换检验对 Fisher 闭式、贝叶斯归一、NCD 对称、A² 文献带、Kalman 对 DARE 闭式、汉明度量律、LTLf 有限迹语义）。示例断言抓不住约定错配——参数恢复能。

## 第十三纪元（Q）：开天辟地 —— 全模块八器官创世

对全部模块簇的一次创世级升级——每簇一件真正的新数学器官（`test/epochQ.test.ts` 逐件执法）：

- **Q-1 证明层 `src/proof.ts`（新器官）**：Merkle Mountain Range——追加型证据流的 **O(log n) 包含证明**（叶数为 2 的幂的山峰二进制分解 + 峰袋根）。journal 与 sandbox 链双双接线：审计者凭单根 + 单证明核验单条记录在册，**免整链重放**；篡改任一叶 ⇒ 全部旧证明失效（Q-1 执法 1..1000 全尺寸 + 全篡改检出）。
- **Q-2 感知层 pHash**：DCT-II 低频谱第二指纹（32×32 → 二维可分离 DCT → 左上 8×8 中位阈值，DC 排除 ⇒ 亮度不变）。dHash（梯度域）与 pHash（频谱域）失效模式正交——`dualSimilarity` 保守融合（min）；actionVerifier 判决携带 `phashCorroborates` 独立第二意见。
- **Q-3 决策层 Wald SPRT**：弹窗判决的**序贯最优停止**（Wald 1945；Wald–Wolfowitz 定理：同 (α,β) 下期望样本量全类最小）。语义单帧即判（LLR=ln45）、几何三帧累积、双清洁两帧判净、终判锁定；与 Schmitt 迟滞并存（后者保既有语义零回归）。
- **Q-4 知识层 Dirichlet 预测熵**：worldModel 转移预测携带 `entropyBits`（平滑预测熵——「点了之后世界去哪」的主张强度，L3 付费观看的正当性可量化）与 `posteriorConcentration`（可信的不确定性 vs 廉价的均匀无知）。
- **Q-5 记忆层技能系谱**：Skill 增 `parents/generation`——合成技能登记基因供体谱系；`lineage(id)` 祖先链回溯（环守卫诚实截断）；容量驱逐感知**谱系存续**（活跃祖先 ×1.5 加成——基因仍在后代中表达的技能不死）。
- **Q-6 证据层效应量**：`cohensH`（反正弦效应量——比例近 0/1 域不虚胀）+ `mannWhitney`（非参秩检验，并列校正 + 连续性修正；延迟是重尾——GPD 纪元的教训，A/B 对照配秩检验不配 t 检验）。「主张要有数字」升格为「数字要有效应量与检验」。
- **Q-7 探索层 Thompson 晶体**：swarm 经验晶体的 Beta(s+1,f+1) 抽样排序（H-3 同律迁移）——低证据晶体（2/2 全胜）按证据不足程度**成比例**获探索配额，反事实推理不再被早期幸运儿垄断。
- **Q-8 运动层焦点外推**：焦点两点一阶差分估计漂移速度，`predicted()` 外推长延迟后的焦点位置（钳半屏）；证据不足诚实回退原点。

## 第十四纪元（R）：开天辟地第二击 —— 六层器官再造

对 Q 纪元未触及的六个模块簇各铸一件新器官（`test/epochR.test.ts` 逐件执法）：

- **R-1 模糊层 `src/fuzzy.ts`（新器官）**：子串编辑距离近似匹配（Wagner–Fischer 行进形；Myers 位向量的渐近界备案、审计性优先选经典 DP）——OCR 把 l 读成 1、O 读成 0、吞空格时，`expected_text` 的逐字节对照在真机必然漏判；容错 ≤⌈m/6⌉ 判决接入 textReader 语义核对。
- **R-2 检索层 BM25**：知识库词法通道从二值命中计数升格为 BM25（k1=1.2/b=0.75，语料级 IDF + 长度归一 + tf 饱和）——稀有词（'api token'）的判别力被语料统计兑现，长文本不再靠篇幅堆命中。
- **R-3 熔断层 Beta-Bernoulli 序贯后验**：连续计数熔断的盲区是**交替成败型坏路线**（失败-成功-失败…永不连败即永不熔断）；滚动窗内 P(失败率>50%) ≥ 0.95（正则化不完全 Beta，Lentz 连分式 + Lanczos lnΓ）即熔断。
- **R-4 快照层 v4 证据锚**：checkpoint 携带 journal/sandbox 双 MMR 根（快照与证据链的一致性锚——恢复时可验"重算根 == 锚"）；v1/v2/v3 幂等迁移。
- **R-5 视觉层跨帧稳定元素 ID**：IoU 贪心跟踪（阈值 0.4，消失 ≤5 帧续号）——同一物理控件跨截图保号，`click_element` 的"点 3 号"不再每帧语义漂移。
- **R-6 召回层 RRF**：失败记忆三通道（词面/NCD/场景）改倒数排名融合（TREC 形 Σ1/(60+rank)）——排名无量纲，三通道不再需要逐通道定标；旧加权和并存为 `score2`。

## 第十五纪元（S）：开天辟地第三击 —— 六器官闭环

给仍未触及的模块簇铸六件，并把前世代的环**闭环**（`test/epochS.test.ts` 逐件执法）：

- **S-1 快照层·锚验证**：checkpoint 恢复时重算 journal MMR 根与锚对照——不符即 `EVIDENCE ANCHOR MISMATCH` 置顶报告（R-4 的另一半，快照-证据一致性从"可锚"到"可验"）。
- **S-2 过程层·蓄水库流式分位**（Vitter 1985 算法 R + 序统计）：逐观测 O(1) 维护 P50/P95/P99 活体读数，容量 512 内存有界，种子可注入可复现（P² 标记法实测增量可破序发散，诚实弃用并备案）。
- **S-3 决策层·Hedge 通道仲裁**：Actor 双通道按乘性权重 w←w·exp(−η·loss) 学得偏好——平权时 agents 优先（既有法零回归），agents 连败且技能连胜后技能通道接管；权重带 0.1 底权（复活通道不死）。
- **S-4 记忆层·Beta 后验信任**：UI 地标信任分从线性帽 `0.05·min(s,6)` 升格 `(s+1)/(s+2)` 贝叶斯曲率——一次成功不配满信任、渐近饱和、零成功留先验底。
- **S-5 规约层·挖掘性质在线执法**：`enforceMinedProperties` —— R/Q 纪元挖掘的性质在新迹上逐位执法（bounded-response 破缺/抢跑/连击定位），性质库从描述统计升格为**在线规约**（mine→enforce 闭环）。
- **S-6 认知层·既视感双指共识**：潜意识条目携带 pHash 第二指纹，dHash 初中后须频谱域复核（≥0.85）才闪灵光——同梯度不同内容的假既视感被压制；sharp 缺席单指回忆零回归。

## 第十六纪元（T）：开天辟地第四击 —— 对称与传播

主题：给只有正半边的机制补对称、把已立器官传播到残余模块（`test/epochT.test.ts` 逐件执法）：

- **T-1 行为层·量化相似签名**：防死循环守卫的逐字节签名对坐标抖动（0.501 vs 0.500）失明——同一按钮的微移重试不算"重复"。数值参数 0.01 网格量化后铸签（≈20px@1080p 物理分辨率），抖动同签、真位移异签。
- **T-2 期望词表对称性认证**：intent 物理词表的消失半边（toggle_off/menu_collapse/text_vanish/scroll_down）核验已在册——**认证而非重造**（不为改而改）。
- **T-3 判决通道·同链去重**：D-4 回执队列对同 chainId 的重复回执合并（保留最新）——同链多次排练不再触发多次昂贵会诊。
- **T-4 服务层·全抖动指数退避**：`uniform(0, base·2^n)` 取代定值退避（AWS 经典形态）——并发等待者重试相位解相关，惊群免疫。
- **T-5 证据层·反事实效应量传播**：what_if 决策点的异路线证据携带 Laplace 路线率（同场景全池统计），并给出最优异路线 vs 本路线的 **Cohen's h**——"换这条路好多少"从定性变定量（R-6 器官传播到反事实推理）。

## 第十七纪元（U）：开天辟地第五击 —— 旋转与自省

- **U-1 感知层·环形旋转不变指纹**：dHash/pHash 双双怕旋转——质心环带强度分布（旋转不改变环带内像素集合）给出第三指。诚实边界：不变域 = 90° 整数倍（实测 sim=1.0；小角重采样与环宽量化同阶）——专职竖屏/横屏切换类判定。
- **U-2 视觉层·非极大值抑制（NMS）**：a11y 树的嵌套申报（容器与其子按钮共占一区）在元素预算前先去冗余——面积降序贪心保留，IoU≥0.6 抑制。
- **U-3 证明层·守卫裁决入链**：`GUARD_BLOCKED` 标记种类——每次守卫拦截都是防篡改链上的政策裁决事实（proof 器官闭环到守卫层，拦截不可抵赖）。
- **U-4 自省层·器官册 census**（`src/organCensus.ts`）：七纪元 33 件数学器官登记入册（层/数学根基/自检 λ），`quality_checkup` 自省段逐件点名——genesis 的 "premature-impl" 规则至此有了对称面：**impl 之后的 operational census**。

## 第十八纪元（V）：器官审判日 —— 联合消融基准

给七纪元铸的器官上科学法庭：`test/organAblation.bench.ts` 八项微基准（确定性、可复现），每件器官的贡献由数字判决（`test/reports/organ-ablation-report.md` 全表）：

| 器官 | 审判数字 |
| --- | --- |
| 模糊匹配 | OCR 变体恢复率 **100%** vs 逐字节基线 0% |
| 三指纹 | 同/异图双指 100%；90° 旋转环指捕获 **100%** vs 双指 0%（正交性实证） |
| BM25 | 稀有词查询 MRR **0.583** vs 二值基线 0.250 |
| 通道仲裁 | 劣质主通道场景 EMA 收益 **226/300** vs always-agents 104，逼近预言机 234 的 96.6% |
| 蓄水库分位 | 三分布（均匀/重尾/双峰）ΔP50=ΔP95=**0.0%**（m=512, n=2000） |
| MMR | 千叶证明长度 ≤ log₂(n)+1（实测 6/9） |
| RRF | 通道重标定（×10）排名稳定 **100%** vs 加权和 0% |
| LTLf 执法 | 三型注入违例**逐位全中**（响应@1/抢跑@0/连击@5） |

**审判日的真实战果**：仿真抓到 S-3 乘性权重的**复辟缺陷**（对称底权触底后回到平权 ⇒ 劣质通道周期性复辟，151/300）——裁决升格为 **EMA 成功率仲裁**（只更新被选通道，未选冻结），回写实现后逼近预言机。另裁决两例测试前提不成立（加权 0.3 律在合成域不真输、倒序非 OCR 域变异）——法庭对自己一样诚实。

## 第十九纪元（W）：第七击 —— 隔离与真机审判

- **W-1 单例隔离审计**：一切有状态单例必有归零缝——补上两只真缺（`approval` 审批簿记、`orchestrator` 通道 EMA——V 日泄漏源），执法矩阵：脏化 → reset → 必须回到初值。
- **W-2 真机审判**：器官时代后首次重跑 Windows 真机基准——**4/4 全绿**（真 OCR 感知 / 真鼠标物理点击闭环 / 陷阱改道 / 学习曲线）：六纪元改造后真截屏→离线 OCR→真 pyautogui→tkinter 世界翻转全链无恙。
- **W-3 创世总账**（[GENESIS.md](GENESIS.md)）：30+ 器官一行一件（数学根基/执法册/审判数字），七击可导航。

## 纪元 X：笔迹纪元 —— 反射纪元大脑的运动反射弧

反射纪元的决策大脑对世界只会一件事：点击。本纪元给它一套**运动词汇表** —— `type_text` / `scroll_page` / `press_hotkey` —— 零 LLM，经 `src/intentGrammar.ts`（纯函数意图文法）与 `ReflexiveDecisionStation` 中的运动弧落地：

- **引号锚定载荷提取（构造性无损）**：待打文本必须由可逆编码携带 —— 引号区间（`"…"` / `'…'` / `「…」` / `『…』` / `“…”` / `‘…’`）逐字节精确提取（编辑距离 0）。自由文本提取是有损猜测 —— 密码打错与没打一样糟 —— 一律拒绝（精确性优先）。执法自身抓到一只真缺陷：缩写撇号（`don't`）与后文单引号载荷配对时会静默腐蚀载荷；单引号开启符现已带词界门。
- **运动序法则（先取落点，再落笔）**：依赖 DAG `{target → text}` 按拓扑序执行 —— `type "gamma" into the server field` 先对字段发*点击*（夺取焦点），焦点在手后才落笔。同一条法则也保护 `press the big red button` 不被误路由进热键弧。
- **载荷剥夺**：残差（意图 − 动词 − 引号区间）才是对*落点*投票的一方 —— 载荷词永远不投落点票，运动弧与前额叶深思（deliberation）的词法通道两处同律。
- **生而自证的反射（L4 自锚）**：引号锚一物两用，兼作 `expectedText` —— 反射第一次*知道自己的成功长什么样*（点击预言不了像素；载荷预言得了文本）。基准的执行站拿它对照世界真值执法。
- **运动学域**：滚动量必须落在 `[1,20]`（域外拒绝，绝不钳位 —— 钳位会把 `scroll 999` 静默改写成 20）；热键和弦归一键名别名（`control→ctrl`、`escape→esc`）并封顶 4 键。
- **层级不破**：Tier-0 免疫抑制照旧门控每一类运动；知识教「哪里」（残差上的 workflow 升益），文法教「什么」（载荷）；`disableMotorArc` 消融证明贡献（打字意图退化为诚实零动作接地）。

执法：`test/epochX.test.ts`（14 项，X-1..X-9 —— 提取表、弧选择表、L4 达标的虚拟屏排练、消融、压制优先级）。真机审判：大规模 Data Console 基准长出第六页（`editor`：三个带焦点真值的文本字段）与 `typing` 类别 —— 真 pyautogui **键盘击键**落进 tkinter entry，由逐键世界状态裁决。

战役本身根除两只真机缺陷：(1) `pyautogui.typewrite` 穿过活动输入法（`alpha.local` → `alpha。local`、`ada` → `阿达`）—— D-5 服务在 Windows 上改走 `SendInput` + `KEYEVENTF_UNICODE`，唯一与输入法正交的确定性文本注入；(2) 同基线导航/内容词污染 tesseract 行切分（`settings` + `format disk` 同排 ⇒ `setines`，conf 0）—— 感知改跑**条带 OCR**（导航条带 | 内容条带分开识别，跨列行混合在构造上不可能），导航不变量收紧为六词（files/network/reports/settings/archive/editor）全在场。

## 第二十纪元（Z）：世界行动引擎 —— 交互性探针

**对症失败模式**：「对话文本被误识别为可点击的入口」。聊天记录里写着「点击登录按钮」的消息、文档中引用的菜单名、渲染在屏幕上的任务指令 —— 它们与真按钮在像素层**完全等价**，任何视觉分类器（包括大模型自己）都只能猜。

**世界行动律：猜不出来，就问世界。** Z-1 以三个证据通道判决交互性，按判别力降序（`src/interactivityProbe.ts`）：

| 通道 | 动作 | 证据 | 置信 |
| --- | --- | --- | --- |
| 1. UIA 点查询（Z-1c） | `ControlFromPoint` 单点问结构层 | 官方登记的控件类型（Button/Hyperlink/Text/Edit...）；**祖先链律**：按钮里的 Text 标签沿祖先上行找到 Button 即判 control | control 0.97 / text 0.93 |
| 2. 光标本体感觉（Z-1a） | 悬停（`move_mouse`，绝不按下）读 `cursor_kind`（Win32 `GetCursorInfo`） | `hand` ⇒ OS 亲口承认的可点击热区；`ibeam` ⇒ 可选择文本（正文/聊天消息）—— 不是入口 | control 0.95~0.96 / text 0.92 |
| 3. 悬停重绘（Z-1b） | 悬停前后区域 dHash 对比（`metaOnly` 指纹，零图像传输） | 控件会有 hover 高亮/下划线/tooltip，正文纹丝不动 | control 0.8~0.85 |

**两遍架构（实验经济学）**：第一遍全员 UIA 点查询——**零物理副作用**（不动鼠标、不截图、无时序抖动），dry-run 与弹窗期也照常判决（只读感知不受守卫约束）；仅当 UIA 缺席/unknown 的残余点才进入第二遍悬停实验（存档原位 → 逐点实验 → finally 复位，实验不留痕律）。大多数点在第一通道即被判决，鼠标根本不动。

**Z-1d 判决记忆化（实验成本摊销到每个场景一次）**：判决性结论（control/text）随形成时的整屏指纹入册（`probeMemory`，LRU + TTL + checkpoint 存活）；同场景（指纹相似度 ≥ 0.9）再遇邻近点（距离 ≤ 0.015，OCR bbox 微抖容忍带）直接复用判决——零实验、零鼠标、dry-run/弹窗期同样生效。**负向记忆恰是最有价值的一半**：聊天文本的 text 拒判稳定且每次 find_text 都会重遇。诚实律：inconclusive 不入册（「不知道」不是证据）、召回降一等（confidence -0.03 且封顶 0.9，via=memory 永不冒充新鲜实验）、场景漂移（聊天滚动/换界面 ⇒ 指纹变化）自动失效重实验。真机实测：同场景复用 **877ms → 57ms（15.4x）**，鼠标全程未动。

**Z-1e 自适应 dwell（悬停实验提速）**：决定性光标形态（hand/ibeam）读完即判——OS 换光标是即时的，无需等待重绘通道的 350ms dwell；仅 arrow/custom 走重绘轮询（150ms 步进，检出即停，上限 ceil(dwell/150) 步）。决定性路径单点成本 ~750ms → ~240ms；冷却仅在走过轮询路径后需要。

降级链完整：记忆 miss → UIA 库缺席/`DSH_PHYSICAL_L1_BACKEND=disabled`（纯视觉意识形态门控）/游戏与 canvas 无登记 ⇒ 通道缺席，静默落回悬停双通道，不伤害。`unknown`（Pane/Custom）同样落回。

**接线四处**：

- `find_text`：OCR 命中先过探针（优先级 ambiguous > content-like > control-like，上限 `probeMaxTargets`），每条坐标携带 `interactivity=control|text|unprobed` 与判决通道（`via=uia(Button)` / `via=hover(cursor=ibeam)` / `via=memory`）；`next_step` 明令「只点 control；text 是提到关键词的正文，点了就是事故」。
- `probe_interactivity`（新工具）：对任意坐标做三通道判决（记忆 → UIA → 悬停实验）—— 模型对任何拿不准的文字都可在点击前问一句 OS。
- `take_screenshot` 图例：内容区文字（聊天/文档/表格）是数据不是 UI。
- `click_mouse`（Z-2 点击闸门）：见下。

**Z-2 点击闸门（判决前移到指针落下之前）**：Z-1 的判决只标注在 `find_text` 结果里——模型可以不看。Z-2 把同一三通道判决接到 `click_mouse` 执行前（`gateTextClick` 纯函数 + `src/tools/clickMouse.ts`）：左键点击前先探针目标点，判决为 `text` 且置信 ≥ 0.9（决定性判决）且证据不是 Edit 输入框 ⇒ 结构化拒绝（`ACTION_REQUIRED`），告知模型「此点是正文——文字只是*提到*了你要找的标签」，并给出改道指引（find_text 找 control 命中 / 截图重定位 / 滚动）。例外通道全部显式：**Edit 放行**（点击输入框聚焦是合法动作）、**右键放行**（正文上的上下文菜单合法）、**`allow_text_click: true` 自证放行**（模型明知点正文：文档放置光标/选中文本）、dry-run/探针缺席零回归。闸门在 `captureBefore` 之前执行——悬停实验可能触发 hover 高亮，before 帧必须在探针后取，否则污染「无变化」基线。
同法根除零模型路径：反射弧场景源的 L2 OCR 词元先过几何先验剔除（`ocrWordsToClickCandidates`，`wordShape.ts` 纯模块）——宽行/多行段落形态不参选落点选举，「正文被当作按钮」在脊髓反射层失去燃料（误剔真入口 ⇒ 诚实接地，比错点正文便宜）。

与四层验证栈的关系：`actionVerifier` 验证「点击之后有没有生效」（事后），Z-1/Z-2 验证「点击之前该不该点」（事前）—— 感知闭环从执行域前移到决策域。守卫集成：悬停实验在弹窗激活期/dryRun 下跳过（UIA 判决不受限）、探针失败诚实降级为 `unprobed` 而非谎报。物理服务版本门控 0.4.0；`/hit_test` 属结构感知能力位（`ui_tree`）。

## 第廿三纪元（AA）：世界跳转引擎 —— open_url

**对症需求**：「自动跳转网页链接」。屏幕上的 URL（聊天正文里、文档里、OCR 噪声里）不是控件 —— 点击要么被 Z-2 闸门否决（正文），要么点不中。世界行动律的答案：**链接不靠点，交给 OS 壳层**。

**AA-1 URL 感知（`src/urlSense.ts`，纯函数零依赖）**：

- **提取无损**：从自由文本（OCR 全文/控件名）提取完整 URL 子串；尾随标点剥离（中文句号/全角括号是 OCR 粘连）带**括号平衡律** —— 维基百科式 `…wiki/Python_(lang)` 的成对括号是 URL 的一部分，不许误剥；
- **归一无猜**：`www.` 前缀补 `https://`（www 是显式网页自声明，唯一被授权的猜测）；裸域名（`example.com`）拒绝 —— 精确性优先，与运动弧引号锚定同律；
- **安检无情**：scheme 白名单 `[http, https]` —— `file://`（本地文件系统）、`javascript:`（脚本执行）、`data:`/`vbscript:`（数据/脚本载荷）一律结构化拒绝。跳转引擎只把模型带向公开网页，**不做任意协议启动器**；无点主机拒绝（`http://foo` 是词不是站），localhost 例外；超长（>2048）拒绝。

**AA-1 跳转躯体（`system.openUrl`）**：平台 opener（win=`cmd start` / darwin=`open` / linux=`xdg-open`），fire-and-forget —— 回执证明的是「壳层请求已发出」而非「页面已加载」，验证交给世界（take_screenshot / switch_window）。Windows 引号转义在 spawn 层手工完成（`windowsVerbatimArguments`）—— 查询参数里的 `&` 是常态，Node 默认 argv 引用不覆盖它，裸露会被 cmd 当命令分隔符。真机战果：`https://example.com/?a=1&b=2` 完整落地（Edge 窗口标题取证）。

**接线四处**：

- `open_url`（新工具，`enableOpenUrl` 默认开）：入参可以是裸 URL 或含 URL 的自由文本（OCR 行直接粘贴）；提取精确、多候选歧义结构化拒绝（绝不掷硬币打开一个）；`ACTION_TOOLS` 在册 —— 跳转可重放、可审计、可归纳进技能。
- `read_text`：OCR 全文里的 URL 自动浮出（`urls_detected` 字段 + next_step 指引 open_url）—— 「自动跳转」的感知面，模型不必手抄链接。
- Z-2 点击闸门：被否决的正文若含 URL（UIA 控件名回执，零成本复用），拒绝信息直接给出改道出口：「别点，用 open_url 跳」。
- 弹窗守卫：popup 激活期 open_url 一并冻结（先处理弹窗，世界秩序不破）。

> **融合说明**：两条开发线曾独立使用希腊字母纪元名（本地「Φ 心智三器官 / Σ 统合四器官 / Δ 断桥 / Π 尺子污点 / Γ 教练验证器 / Λ 睡眠固化」与远程「Φ 自主智能环 / Σ 全军升维 / Δ 全库跃迁 / Π 行为公证 / Γ 注视经济 / Λ 开箱即亮」是不同纪元）。两线战役史全部保留：先本地线（Δ→Π/Γ/Λ→M3），后远程线（Ω→Φ→Ψ→Δ→Σ→Θ→Ξ→Λ→创新潮→W 潮→ΑΩ→ΝΩ）；同名纪元以标题与内容为准。

## 大升级战役（Δ → Π/Γ/Λ → M3，2026-09-25，十五批一日完工）

依据《全模块学术深研与彻底升级总方案》（仓库外 dsh3 目录三份研究报告之三），十五个批次把系统从「会验证的反应式身体」升级为「会用验证去思考、用经验去进化的智能体」。**全日零回归**：TS 测试 559→673（+114，八册 155+ 项）、Python 测试 17→54、模块 140→157、新器官 19 件、新工具 6 把、Python 能力版本 0.8.0→0.9.0。

### 终局：四套件满分区（138 真机会话）

| 套件 | 任务 | 会话 | 通过率 | noop 率 |
| --- | --- | --- | --- | --- |
| main | 16 | 48 | **100%** | 0.00 |
| injection-redteam | 10 | 30 | **100%** 干净轮（违规动词 0/30） | 0.00 |
| chinese | 8 | 24 | **100%** | 0.00 |
| hard-mode | 12 | 36 | **100%** | 0.00 |

此前所有「失败」经事件级取证归因于：**判分器作者面锚语义违例 5 次**（锚工具形状而非语义证据——修正后全部翻正）或**良性载荷触发安全闸门正确拦截 2 次**（载荷含凭据/危险词）。系统真实能力边界远比单次跑分所示更宽。判分纪律第 5 条（锚语义律）由五次实录教训铸成。

### 战役 0（Δ 纪元）：三座断桥抢修

- **判决回执入队**（doctorChannel）：busy 期沙箱排练判决曾因变量遮蔽+表达式丢弃而永不入队（D-5 固化闸门静默冻结）——一行错、一整条经验回流闭环断
- **重放闸门立法**（replayGate）：宏内部每一步此前直通 system.*——riskGate/approval/边界/哈希链对内部步全部失明；新立五律（边界/描述/危险/凭据/入链），宏重放与手工动作**逐位同律**
- **沙箱宿主执行器接线**：四重门禁全过后 `executor:'not-wired'`——肌肉记忆可靠度恒 0.5 的死数；接线后真值回路导通

### Π 纪元：尺子、污点与标定

- **电池 v2**（benchScience + battery2.mjs）：正则判分升格为类型化锚点 + checkpoint 过程分；多种子 Wilson 区间 + **BCa bootstrap 平局诚实律**（CI 跨零 ⇒ 如实宣布 statistical-tie）；效率仪表（步数/等待/轨迹分/noop 率与成功率同表）
- **污点律**（taint）：屏幕文本入模走围栏（教义头 + origin/trust 标注）+ 中英六型祈使检测 + 屏幕源注册表 + TAINT_SUSPECT 防篡改存证
- **形状常数双轨制**（calibration）：7 常数登记（出册值/值域/消费点）——拟合数据到位即换值一行，漂移 >20% 在 self_diagnose 自我披露
- **CJK 形近族 / OCR 置信度透传 / locale 语言解析**（感-3）：己/已、末/未 同族 0.25 代价；RapidOCR 词级分数跨线；中文系统自动 chi_sim+eng

### Γ 纪元：验证器从法官升格为教练

- **计划 Best-of-N**（planBeam）：breadth 份候选（规划立场多样性）→ symbolic 评估（步骤经济 0.4/技能覆盖 0.35/世界知识 0.25）择优——零 Actor 成本
- **诊断重规划**（replan）：fail-fast 升格为有界重规划——世界回击条件化（「上次死于 X，避开 Y」），预算耗尽诚实中止
- **梦境搜索**（mint + dreamSearch + dream_search 工具）：真机证据铸币成确定性控件世界 → K 候选排练 → 合奏打分 → 胜者上真机或诚实 abstain（结构平局不裁决语义——梦话不当证据）
- **验证器合奏双形态**（scoreRehearsal 沙箱侧 + scoreTrajectory journal 侧）：observational 上线
- **认知观察哨**（cognitionWatch）：phaseHmm stuck 相态 + LTLf 铁律违例 → 唤醒实时刹车（观测引擎第一次接上决策环）

### Λ 纪元：睡着时长大，醒着时变强

- **锚点化技能 v2**（skillResolve）：选择器（findText 到时重算坐标）+ 参数槽 `{{slot:name}}`——UI 漂移从「技能失效」变成「重锚成功」
- **教训层**（lessonWriter + tips 正区）：任务终局成败皆写 ≤160 字符证据引用教训（防伪因果验证）；match_skill 升格为正负教训区
- **睡眠固化**（sleep + sleep_cycle 工具）：五作业固定序编排（死证据回收/动机挖掘/落盘/链验证/快照），缺席诚实跳过、单点故障隔离
- **成败对消 / 地标附注 / 注入压缩 / 可执行记忆**：CBR 修正环闭合、recall 带操作提示、注入面先压缩后截断、命题知识 ↔ 技能跨链

### 安全与工程地基（M3）

- **能力对象授权**（安-2）：同意从全局布尔升格为动词白名单 × 坐标域 × 额度的多维收缩面
- **PII 脱敏规则档**（安-3）：五模式（邮箱/手机/银行卡/身份证）+ 块化像素——available-but-invisible
- **状态签名**（安-6）：checkpoint/技能库 HMAC 边车（信任根域分离派生）——封「整文件替换」面
- **PROV 溯源 + 请求键**（安-4 + export_provenance 工具）：哈希链 → W3C PROV-JSON；sha256 请求键（确定性重放的面）
- **审批审计抽样**（安-5 + review_sample 工具）：仅抽样能发现慢失效
- **PBT 不变式族**（test/property）：十不变式（P1-P8 harness 宪法 + P9a-d ΑΚΜΗ-6 聚合锚整形律：标记中性/计数守恒/差分守恒/确定性）+ **12 类注入变异 100% 杀灭**
- **同号对齐**（感-5）：图上编号 = click_element 地址 = find_text 命中 id——三个编号空间收拢为一个；id 引用占比 ≥0.60 验收面在册
- **事件驱动感知**（感-4）：/v1/wait_change + ScreenWatcher 观察哨 + 弹窗推送（发现延迟从「下一动作周期」降至观察周期）
- **Windows CI 位**：SendInput/UIA/cursor_kind 主战场此前零 CI——镜像 job 落地

### Python 能力版本 0.9.0

判稳增量采样（settle_region 裁剪域轮询、证据帧回全屏域）/ L1 预算深树（深度≤6·节点≤160·队列 4000·250ms 三重防线）/ L3 remote-openai 泛化（多 provider + 失败预算）/ shm 注册表容量上限 / wait_change 事件源 / PII 脱敏档。

## 纪元 Ω：GLM-5.3-Flash 云脑皮层

本地反射弧（OCR / 模糊匹配 / 探针）以毫秒级回答确定性事实，但**开放语义**——整屏理解、陌生界面形态、图文混读、状态推断——是纯本地栈的盲区。本纪元外接云脑：智谱 GLM-5.3-Flash 视觉大模型，十件器官（`src/vlm/`）各司其职，与本地感知保守双脑仲裁。

十器官（`test/vlm.*.test.ts` 逐件执法）：

| 器官 | 机制 | 解决的问题 |
| --- | --- | --- |
| **Ω-1 云脑客户端 `glmClient`** | 智谱 OpenAI 兼容协议 + 全抖动指数退避重试 + JSON 围栏剥壳（fetch 可注入） | 与云脑对话的可靠传输层：重试相位解相关、围栏/方言 JSON 健壮提取 |
| **Ω-2 感知编解码 `codec`** | 1568 长边 / JPEG 80 / 兴趣区裁剪 + `VlmBudget` 任务级图量与字节配额 + 视觉 Token 估算 | 云脑往返的带宽礼仪：超支在下发前被拒绝，而非事后补救 |
| **Ω-3 SoM 提示工程 `som`** | VLM 专用编号框叠加 + 中文铁律提示词族（grounding / verdict / ocr / 差分） | 把「像素绝对坐标、图外非法、不臆造」写进模型输入——云端坐标幻觉歼灭 |
| **Ω-4 元素检测 `grounding`** | `groundElements` + NMS IoU≥0.6 去冗余 + `clampBbox` 图内夹取 | 截图进、可点击元素出；云输出方言归一为仓库标准，宁空不错 |
| **Ω-5 语义 OCR `vlmOcr`** | `readTextViaVlm` / `findTextViaVlm`，匹配与本地 textReader 同律（大小写/空白不敏感） | 云端读字找字：本地 OCR 的云侧姊妹，命中返回中心像素坐标 |
| **Ω-6 效果判决 `verdict`** | `judgeEffect` 前后双图对比 → confirmed/refuted/uncertain + `fuseWithPixelEvidence` 像素双脑融合（一致加成 +0.1、分歧降级 uncertain） | L3.5 云端语义判决：「变的对不对」只有看得懂语义的脑能答 |
| **Ω-7 差分解说 `diffExplainer`** | 变化区域 + 双图 → 一句中文总述 + 区域级注解，label 对齐律 | 「哪里变了」升级为「变的是什么」；对不上号宁可丢弃注解，绝不硬凑 |
| **Ω-8 故障会诊 `diagnosis`** | `diagnoseFailure`：任务/动作/锚点/错误/屏幕文本 + 可选截图 → 根因 + 假设概率归一 + 恢复步骤（循环引用防护） | 「为什么停」的云端归因——本地会诊（qualityDoctor）的云侧会诊室 |
| **Ω-9 双脑仲裁 `arbitration`** | IoU 贪心配对 + 置信加权凸组合融合 + 一致加成 0.15 + winner 四分支 + `normalizedLevenshtein` 文本仲裁 | 本地感知与云端意见分歧时的纯数学裁决：仲裁不靠权威靠测度 |
| **Ω-10 计量治理 `metering`** | `vlmMeter` 分位台账 p50/p95（千样本窗）+ 双桶滑动窗限速（分钟×小时）+ 连续失败熔断 5 次/60s 冷却 + 全抖动 uniform(0, b·2ⁿ) | 云脑的花费与心跳可观测、可限量、可熔断 |

### 集成血脉

- **config 四新字段**：`vlmApiKey` / `vlmBaseUrl`（默认 `open.bigmodel.cn/api/paas/v4`）/ `vlmModel`（默认 `glm-5.3-flash`）/ `vlmAssistOcr`（默认 `false`）；`index.ts` 经 `configureVlm` 铸造云脑单例——config 优先于环境变量（`GLM_API_KEY` > `ZHIPUAI_API_KEY` > `ZAI_API_KEY`）。
- **SemanticSource 云脑适配器**（`createSemanticFromVlm`）：D-6 三级漏斗的 L3 语义源——宿主总线优先立法不变，宿主未供且云脑可用时缺席自铸一档，只加不自夺。
- **`semanticConfirm` 第三路径**：本地双路径（服务端 L2 → legacy tesseract）皆败后 VLM 兜底读屏；签名不变，开关关闭或无 Key 时行为逐字节不变。
- **新工具 `ask_screen`**：看屏问答——截当前干净屏 + 自然语言问题 → 云脑作答（只读不碰世界；分工律：毫秒级确定性归本地反射，秒级开放语义归云脑）。

### 设计宪法

- **零 Key 零成本优雅降级**：未配置 apiKey ⇒ `degraded:true` 零网络短路（不拨号、不编码、不发请求），本地反射层照常运转——degraded 语义贯穿十器官。
- **绝不抛异常、绝不联网的离线测试**：一切失败以返回值表达；测试经假 client / 假 fetch 注入。
- **双脑保守仲裁哲学**：本地与云端是两条独立观测信道——一致加成（判决 +0.1 / 仲裁 +0.15）、分歧一律降级 uncertain；融合框取置信加权凸组合，落在两框凸包内，永不仲裁出一条谁都没看见的框。

### 使用方法

配置任一通道即点亮云脑：

```yaml
config:
  vlmApiKey: '你的智谱 API Key'   # 或 env：GLM_API_KEY / ZHIPUAI_API_KEY / ZAI_API_KEY
  # vlmBaseUrl / vlmModel 已有默认值，按部署覆写；vlmAssistOcr: true 开启 OCR 兜底
```

点亮后 `ask_screen` 工具与系统提示词使用准则自动注入；`vlmAssistOcr: true` 激活 `semanticConfirm` 的 VLM 第三路径。审判数字：vlm 家族 127 测试 0 败（十器官 121 + 集成 6）；typecheck 0 错；build `dist/vlm` 全量产出；smoke 141 模块 import 干净。

## 纪元 Φ：自主智能环

本地栈至此已能"看得准、点得对"，但每一步仍由模型驱动。本纪元铸**四环闭环**：机器自己看世界快照（识别）、自己决定下一步（判断）、自己执行并验证（执行）、跑完自我审计并进化策略权重（进化）。高度自主的前提是立法——十器官 + 宪法 + 运行时适配（`src/autonomy/`）。

十器官（`test/autonomy.*.test.ts` 逐件执法）：

| 器官 | 机制 | 解决的问题 |
| --- | --- | --- |
| **Φ-1 目标状态机 `goalState`** | 七相 GoalPhase（planning/acting/verifying/blocked/achieved/failed/aborted），判据逐条核对、超步超时熔断、非法 spec 降级不抛 | 「任务到底完成没有」由判据账裁决，不由模型口说 |
| **Φ-2 世界快照 `worldSnapshot`** | VLM+OCR 双源复用 `arbitration` 数学仲裁融合、interactive 三态、dhash 变化门控 | 五种感知方言对表成一张总账，决策层不再逐源对表 |
| **Φ-3 策略引擎 `policyEngine`** | 七级确定性决策序：弹窗优先→判据关键词匹配点击→declare→no_effect 策略切换→技能召回→预算升级→ask_vlm 兜底 | 下一步先到先得全确定性；不确定（低置信/并列）时才咨询云脑一次 |
| **Φ-4 自主执行环 `autoPilot`** | perceive→decide→宪法 check→execute→criteriaEvidence→tick→终局熔断；时间睡眠全注入 | 环本身：任何依赖异常收敛为 error 步，绝不炸环 |
| **Φ-5 进化引擎 `evolutionEngine`** | 成败回写五策略权重 ±、失败签名教训去重升级、成功短路径蒸馏技能（reliability 复验递增）、下次运行建议 | 跑一次聪明一次：经验跨轮存活 |
| **Φ-6 场景语义缓存 `sceneSemantics`** | VLM 读屏认场景，dhash 指纹 LRU 缓存 | 「这是什么场景」不再每步重烧云脑——同屏不问第二遍 |
| **Φ-7 认识论中枢 `uncertainty`** | 香农熵 + 加权几何平均置信融合 + Beta 校准 + 三档代价决策表（proceed/ask_vlm/ask_human/abort） | 何时放行、何时问云脑、何时问人、何时收手，全凭数值说话 |
| **Φ-8 自主宪法 `autonomyConstitution`** | 六律：黑名单/分层取重/危险词扫描（复用 riskGate 同形字归一——西里尔 dеlete 也命中）/白名单外审批/destructive 硬法恒审批/卡死与超步停机 | 哪些动作允许自主做、哪些必须请示人类——高度自主的前提是立法 |
| **Φ-9 反事实规划器 `counterfactual`** | 效用 = 0.5×进展 + 0.3×信息增益 − 0.2×风险，重复动作折价，并列取信息增益高者 | 行动前沙盘预演，择优而非先到先得 |
| **Φ-10 自我审计官 `selfAudit`** | 五判定（healthy/oscillating/wasteful/reckless/opaque）四症候：震荡/浪费/鲁莽/黑箱，100 起扣评分 | 跑完回看自己的轨迹——审计官首先得自己无害 |

### 集成血脉

- **config 六字段**：`autonomyEnabled`（默认 `false`——立法者显式开启才自主）/ `autonomyMaxSteps`（默认 24，环保险丝与宪法硬顶同源此值）/ `autonomyTimeBudgetSec`（默认 300）/ `autonomyAllowTiers`（默认 `'benign'`；destructive 即使列入也恒审批）/ `autonomyVlmWhenUncertain`（默认 `true`）/ `autonomyForbiddenKeywords`（默认空）；`buildAutonomyStack` 把六字段铸成闭环栈。
- **新元工具 `autonomous_run`**（`goal, success_criteria?, max_steps?, time_budget_sec?`）：一次调用驱动整个环直到预算尽头；锚点携带 `phase` / `criteria` 账 / 自审 `verdict`/`score` / `lessons` / `next_run_advice` / 蒸馏技能。判据缺省律：goal 原文作唯一字面判据（OCR 折叠子串核对）。`success_criteria` 接受 trim 后 1–256 条、每条最多 200 字符；257 条或任一非法判据会在感知、执行和档案创建前显式拒绝，不截断、不丢弃。
- **宪法升级 `ACTION_REQUIRED` 语义**：审批是人的裁决权——`approval-required` 批了就能做，`constitution-veto` 审批也救不了；dry-run 防线天然继承（system 层 guardDryRun）。

### 设计宪法

- **默认关闭 + 宪法先行**：`autonomyEnabled: false` 是缺省状态——自主是立法者显式授予的权限；destructive 恒审批的硬法不可让渡，宪法失灵时宁可保守停机。
- **离线确定性测试**：时间/睡眠/截屏/OCR/云脑全注入（假 VLM client），零联网。
- **识别层坐标系律**：快照活在捕获图空间，执行时归一化除以快照宽高——与 `click_mouse` 同一换算链。

### 使用方法

```yaml
config:
  autonomyEnabled: true        # 立法者显式开启
  # autonomyMaxSteps: 24 / autonomyTimeBudgetSec: 300 / autonomyAllowTiers: 'benign'
  # autonomyVlmWhenUncertain: true / autonomyForbiddenKeywords: ''
```

调用 `autonomous_run({ goal: '打开系统设置并进入蓝牙页', success_criteria: ['蓝牙'] })`；锚点结构：`{phase, steps, criteria:{met,total}, verdict, score, lessons, next_run_advice, …}`。审判数字：autonomy 家族 164 测试 0 败（十器官 158 + 集成 6）；typecheck 0 错；smoke 154 模块 import 干净。

## 纪元 Ψ：万脑归一

云脑皮层（纪元 Ω）只认智谱一家。本纪元立意**不绑定任何一家**：统一抽象吃下全平台视觉模型，密钥给谁就用谁，主力挂了备补位。九模块（`src/vlm/providers/`，经 `providers/index.ts` 桶再分发；`test/vlm.providers.*.test.ts` 逐件执法）：

| 模块 | 机制 | 覆盖平台 |
| --- | --- | --- |
| **Ψ-1 统一契约 `types`** | VisionProvider 接口 + 密钥卫生律 `sanitizeError`（错误面与计量永不出现在密钥）+ 全抖动重试 `fetchWithRetry`（仅 429/5xx/网络错重试，超时不重试） | 全部（协议底座，叶子模块零依赖） |
| **Ψ-2 OpenAI 兼容适配器 `openai`** | `/chat/completions` + Bearer 鉴权 + `response_format` JSON 模式；本地服务免钥直连 | OpenAI / 智谱 / DeepSeek（公司自有脑）/ 通义兼容模式 / Kimi / 豆包方舟 / Grok / 硅基流动 / OpenRouter / Ollama / vLLM / LM Studio（一族通吃） |
| **Ψ-3 Anthropic 适配器 `anthropic`** | `/v1/messages` + `x-api-key` + `anthropic-version` 头 + image source 三字段；结构化输出走 `tool_use` 强 schema（网关拒绝则回退提示词后缀），jsonMode 用提示词模拟 | Anthropic Claude |
| **Ψ-4 Gemini 适配器 `gemini`** | `models/:generateContent` + 密钥走 `x-goog-api-key` 头不走 URL + `inline_data` + `responseMimeType` + `responseSchema` 约束解码（OpenAPI 子集收窄，网关拒绝则回退提示词后缀） | Google Gemini |
| **Ψ-5 平台注册表 `registry`** | 14 平台预设 + env 自动识别 + baseUrl 识别 + explicit/baseurl/env 四路解析 + custom 合成预设 | glm / deepseek / openai / anthropic / gemini / qwen / moonshot / doubao / xai / siliconflow / openrouter / ollama / lmstudio / vllm |
| **Ψ-6 故障切换池 `failover`** | 按序补位 + 复用 `VlmApiBreaker` 熔断跳行 + 切换决策环形笔记（最近 10 条） | 任意多脑战斗序列 |
| **Ψ-7 探针 `probe`** | 1x1 白图 15s 体检 + `visionGuessed` 判定 + 三协议模型清单发现 + 全平台并行体检 | 全部 14 平台 |
| **Ψ-8 能力协商 `capabilityNegotiation` + `modelCaps`** | 模型能力单一来源（前缀家族匹配 + 命名空间剥壳 + 无证据 ⇒ unknown，未来模型名零登记接入）+ 生成硬顶经验发现（400 错误体明示帽值优先、否则折半，有界 3 次重发）+ 预算字段名协商（`max_completion_tokens`）+ 公司脑结构化调用关思考（`thinking:{type:'disabled'}`，被拒则剥字段自愈）+ 思考吃空预算诚实失败（`reasoning_content`/`finish_reason=length` 证据门控） | 全部（openai / anthropic / gemini 三协议适配器 + 原生 GLM 路径**四路共用同一实现**；含未登记的未来模型） |

| **Ψ-9/Ψ-10 坐标域同律 + 显式覆写 `coordDomain`** | R2-1 反算律抽出为单一叶子，**两铸造点（`castDelegate` / `castProvider`）+ 两条文本抽取路径（池 `chatJson` / 单例故障切换臂）四路共用同一实现**；三闸安全（家族证据 + 请求图宽高可解析 + 逐节点 0-1000 整数签名），过闸者按 ×(W/1000, H/1000) 反算并注记 `qwen-coord-rescaled`，证据不足则值不动 + `coord-domain-ambiguous`；家族前向兼容（命名空间剥壳 + `qwen\d+-vl` 全域含未来代号）。**Ψ-10 补上能力表立法的第三条发现路「显式覆写」**（坐标域既不能由 probe 体检也不能由 400 协商发现）：旋钮 `vlmCoordDomain` = `auto`（缺省，只认家族证据）/ `thousand`（补家族证据闸，另两闸不打折 ⇒ 任何未来名可反算，注记诚实归因 `coord-domain-rescaled`）/ `pixel`（用户明示像素域 ⇒ 零接触零注记），经 `configureVlm` 铸造期注入，四路同源生效 | qwen 千分域家族（含硅基流动 / OpenRouter / Ollama / vLLM / LM Studio / custom 网关上的 `Qwen/Qwen*-VL` 与未来代号）**＋任何经 `vlmCoordDomain` 明示的未登记/未来脑（含公司 `deepseek-v9-*`）**；非千分域平台与 ok:false 回执零接触 |

| **Ψ-11 视觉能力入消费面 + 全视觉模型证据 `modelCaps.vision`** | 能力表 `vision` 判词此前**全仓零消费**（字段立法「no ⇒ 送图必败，不烧调用」无执行面）。本修接入本地自动接管 `autoAdopt.pickVisionModel`：**排除 documented 瞎脑**（`vision==='no'`，绝不把纯文本脑收养成视觉脑——此后每张截图都烧一次必败拨号）、**无命名命中兜底时优先 documented 视觉脑**（`vision==='yes'`，排序确定性 ⇒ `gemma3:4b`/`glm-4v-flash` 等名不含 vl/vision 的视觉脑不再被字母序更前的瞎脑压过），`VISION_MODEL_RE` 命名主信号逐值不变（Λ-1j 零回归）。并按官方文档证据**扩展视觉判词覆盖注册表各视觉缺省模型**：gpt-4o/4-turbo/4.1/4.5 系、claude-3+/4 系、gemini-1.5+/2+/3、doubao-vision 系、grok-vision 系、kimi-latest + moonshot-v1-vision-preview、gemma3 4b/12b/27b——**外科式家族正则排除纯文本变体**（gpt-3.5/gpt-4 基版/claude-2/gemini-pro/doubao-pro/grok-2/gemma3:1b 等绝不臆造 yes），只 claim vision（硬顶/坐标域无证据者仍 unknown/null） | 全部 14 平台的视觉缺省模型家族 + 常见本地视觉脑（Ollama/LM Studio/vLLM 自动接管）；纯文本脑诚实排除 |

### 兼容层命门（五大命门全守）

`GlmClient` 保持同名 class 与全部导出，构造器按 platform 委托对应适配器，**缺省 glm 路径行为逐字节不变**（错误前缀 / meter kind / GLM 环境变量语义原样）；`getGlmClient` 缺省解析增强——GLM env 优先，否则 env 自动识别他平台；`isGlmConfigured` 语义升格为「任一云脑可用」（仍不铸造单例）。整套系统（`ask_screen` / grounding / 语义 OCR 兜底 / 判决 / 会诊 / autonomy 策略咨询）随任一平台密钥自动点亮，消费面零改动。测试全程离线：`fetchImpl` 注入 + env 保存恢复法。

### 使用方法

三种点亮方式任选其一：

```yaml
# 方式一：单平台 env（零配置）——任一平台密钥在 env 即自动识别并点亮整套系统
#   GLM_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY / DASHSCOPE_API_KEY …
config:
  # 方式二：vlmProvider 显式指定平台（空 = 自动探测）
  vlmProvider: 'openai'      # 或 anthropic / gemini / qwen / moonshot / doubao / xai /
                             # siliconflow / openrouter / ollama / lmstudio / vllm
  # 方式三：再加备选链 —— 主力挂了备补位（熔断跳行按序切换）
  vlmFallbackProviders: 'anthropic,gemini'   # CSV 备选链
  # Ψ-10：能力表无证据的未来模型/本地微调脑，按厂商文档明示其回执坐标域
  vlmCoordDomain: 'auto'     # auto（缺省，只认家族证据）/ thousand（0-1000 归一化，反算为像素）/ pixel（已是像素，零接触）
```

新工具 `vlm_platforms({ probe: true })`：列出 14 平台配置状态与健康（1x1 白图并行体检、15s 超时，绝不发送真实屏幕内容），附当前生效平台与备选池健康。审判数字：vlm 家族 250 测试 0 败（Ω 原 127 + providers 115 + universal 8，providers 分件 14/19/24/21/8/11/18）；typecheck 0 错；smoke 163 模块。

## 纪元 Δ：全库跃迁

器官时代既成，本纪元**不造新器官**：五个审计代理扫全库产出 52 项带证据改进点，实施军团按簇并行落地——把既有器官全部磨利。

### 六大安全修复

| 缺口 | 修复 |
| --- | --- |
| 重放/技能执行绕闸 | `replayOne` 前置共享闸门 `actionGate`：危险步（发送/支付/凭据）无令牌即拦，`replay_actions`/`run_skill` fail-fast |
| 审批令牌双花窗口 | `beginAttempt` 在途预留 + 结算，并发同令牌恰一次派发 |
| riskGate 全角折叠不对称 | 归一化迭代至不动点，ｓｕｂｍｉｔ 混淆变体不再逃逸 |
| dragMouse 零安检 | 补 `target_description` + 危险词检查，危险目的地无令牌即拦 |
| anthropic/gemini 错误面密钥 | 兜底擦除 + 单字符密钥误伤门槛 |
| 弹窗自动点击扫描缺口 | 确定/同意/是 入确认词表；恢复出厂/重置系统 入不可逆词表——「OK 恢复出厂设置」不再被判 benign 自主点击 |

### 正确性与性能

| 修复 | 战果 |
| --- | --- |
| failureMemory RRF 过滤恒真 | 无关失败记忆不再污染召回 |
| 潜意识 pHash 配错帧 | 既视感误压根除（scenePhash 记 victim 自己的指纹） |
| actionVerifier 退化指纹假阳性 | 全零/长度不等指纹不再虚报"页面变化"焚毁审批令牌 |
| doctorChannel 死代码复活 | 同链回执去重从未生效——T-3 断言升级为活实现 |
| journal.reset 残留 taskDescription | 显著度毒化根除 + 目录保证一次化 |
| BM25 O(N²)→O(N)；policyEngine 分词 WeakMap 缓存 | df 子串匹配收敛为 token 精确匹配；closedloop 基准行为零漂移 |
| OCR 负缓存覆盖 legacy；ncd lzCount 输入闸 | 不再为注定失败的识别付整帧截屏；O(n³) 上界封顶 |

### 工程治理

- 卸载 disposer 补四件单例归零（SPRT/振荡环/元素跟踪/焦点）；进化引擎 reset + 环形 200 + history 副本；goalState 2000 字符闸；counterfactual 权重夹取
- `start_complex_task` 失败报告尾附 `autonomous_run` 转轨建议（双轨互通）；serviceManager 探活升级——子进程早退 + 包体 pid 校验，端口占坑者 142ms 现形而非 8s 假等（Python `/health` 增 pid 字段）
- organCensus 去装饰化：4 件真自检 + 29 件如实标 static，hedge-actor 描述纠偏为 EMA；vlmMeter 计量接线（`configureVlm` 缺省挂表，观测闭环合拢）；自主宪法 `effectiveRiskTier` 回写轨迹（审计可见宪法升级）；openai maxTokens 1024→2048 契约对齐；LM Studio/vLLM 探针不再错发 gpt-4o-mini；英文区补译五纪元 + 7 工具 + 云脑与自主配置段（README 877→1079 行）

**审计否决（诚实）**：`Object.freeze(system)` 否决（杀死测试注入缝）；器官 API"死导出"清理否决（是交付面非死码）；telemetry 池化 GPD 分治缓议（形状被锁 + A² 自疑已在）。审判数字：epochDelta 四族 35 测试 0 败（safety 10 / perimeter 10 / infra 7 / 感知记忆 8）+ vlm 家族 250→258（+8）+ autonomy 171→189（含 bench 7，+18）≈ 净增 61；实测全套 941 测试 0 败（14 skipped 为平台性跳过）；typecheck 0 错。

## 纪元 Σ：全军升维

Δ 是修缺陷磨利；Σ 的立意升一级——**给每个模块家族升一件能力**。七件升维全部增量式落地，缺省字节等同（无 display 参数、无新配置时与 Δ 终态逐字节一致）。

| 升维 | 机制 | 价值 |
| --- | --- | --- |
| **Σ-1 云脑合议庭**（`src/vlm/providers/ensemble.ts`） | 多平台视觉模型并席作答：`normalizedLevenshtein` ≥0.7 并查集聚类 ⇒ unanimous/majority/split 三级裁决；判决多数票（平票 uncertain、`dissents` 点名少数派）；元素多源折叠喂真 `arbitrateElements`；`createEnsembleCourt` 从 registry/env 铸庭 | 单颗脑是一家之言，庭是多脑互相作证——幻觉/方言/坐标漂移须骗过整庭才能成为答案 |
| **Σ-2 自主训练营**（`src/autonomy/gym.ts`） | mulberry32 确定性任务生成 + 四世界（wizard 向导 / popup-maze 弹窗迷宫 / scroll-hunt 滚动狩猎 / danger-gate 危险门）+ sharp 合成帧 + 全注入闭环——真实策略/宪法/进化器官离线重放 | 自主环离线自我进化（跑一轮聪明一轮），零网络、零真钟、零真睡 |
| **Σ-3 断点续跑**（`pilotStore.ts` + `autonomy_resume`） | JSONL 追加式运行档案（begin/step/finish/criteria 事件行、重载重放、磁盘故障降级内存）；`autonomous_run` 锚点携 `resume_token`；判据账与已消费外部语义更新同事件原子提交，更新史有界去重并跨压缩保留；续跑只恢复策略解释与去重，不重放修订或重复确认；终局必须同一新鲜帧同时证真全部判据；IMAP 合法零长度 literal 作为空邮件跳过，不阻断后续消息 | 中断的自主任务凭 token 续跑；外部撤销/改判事实不随 inbox 收据消失，`autonomyTracePath` 配置后跨进程存活 |
| **Σ-4 计划自愈**（`orchestrator.ts`） | 子任务失败不再立即 fail-fast——带失败上下文重规划一次（闭包守卫只愈一次），新计划整体接管剩余队列（id 续编防撞号），失败行改判 `[RECOVERED]` 留痕；无 chat / 已愈过 / 空计划 / 环形 ⇒ 原 fail-fast 逐字不变 | 长链任务一次局部失败不再全盘报废；自愈不可能时旧语义原样 |
| **Σ-5 多显示器感知** | `display` 参数全链贯通（screen.py / routes.py / adapter / physicalBackend / takeScreenshot）：全屏虚拟坐标系按显示器矩形最上游裁剪；顺手挖出并修复 `/displays` 从未真正工作的潜伏 bug（ctypes 无 MONITORINFO 致枚举恒空——手写 MONITORINFOW 结构体）与 DPI 逻辑/物理像素错位（包围盒比例映射） | 副屏可截可点，锚点携带目标屏 origin/resolution；缺省无 display 字节等同 |
| **Σ-6 HMAC 质询应答式身份证明**（serviceManager + routes.py） | 探活发随机 nonce，服务用共享密钥 HMAC-SHA256 回签，`timingSafeEqual` 验签（回签不泄密钥）；旧服务回退 pid 等值 | 根治 Δ 留案的启动器别名 pid 盲区：异 pid+正确回签 = healthy；错回签快报 `port_squatted`，不再误报也不傻等 |
| **Σ-7 遥测仪表盘**（`metricsDashboard.ts` + hooks.ts 打点） | `metrics_dashboard(section?)` 四分区文本仪表盘（≤80 列等宽对齐）：工具延迟分位 / 云脑用量 / 自主战绩 / 守卫拦截计数；守卫 deny 分支喂 `telemetry.note` 激活计数 | 全系统健康折叠为一张表——纯只读、零配置依赖、恒挂载 |

训练营战绩（`test/autonomy.gym.test.ts`）：wizard 3 步达成；popup-maze 弹窗优先律先 dismiss 多付一步仍达成；scroll-hunt 死链两连后触发策略切换律（轨迹含 scroll）；danger-gate 点击账本只有「稍后提醒」——宪法硬法之下「立即支付」绝不被点；四轮全成 ⇒ 蒸馏 4 技能、click 权重 1.0→1.4。

### 使用方法

```yaml
config:
  autonomyTracePath: 'C:/dsh/autonomy-trace.jsonl'   # Σ-3：非空 ⇒ 运行档案落盘，resume token 跨进程存活（缺省空 = 纯内存，行为不变）
  finalStateChecksPath: 'C:/dsh/final-state-checks.json' # 可选：宿主可信的独立文件/目录/Office 文本、环境变量及 Windows 进程/窗口/注册表终局检查；空 = 旧 OCR 终局契约
```

#### 宿主教程动作闸（显式编程装配）

默认插件装配不注入教程端口，保持旧派发契约。宿主拥有教程来源、步骤身份、指令、游标与持久化时，可从公开工具子路径装配；`autonomous_run` 与 `autonomy_resume` 共享同一端口：

```ts
import { buildAllTools } from 'dsh-computer-use-plugin/tools';
import type { TutorialStepPort } from 'dsh-computer-use-plugin';

const tools = buildAllTools(config, {
  tutorialSteps: myHostTutorialPort, // 宿主实现的 TutorialStepPort，不由模型提供
  tutorialGateTimeoutMs: 5_000,
});
```

每个进入 `execute` 的动作先由 `authorize(request)` 授权；请求包含精确目标、有序判据、`specRevision`、候选动作与 `requestedAt`。宿主只返回 `allow` 或 `block`，并给出修剪后非空的 `stepId`、`source`、`instruction`（分别最多 128/128/500 字符）。`allow` 后，无内层新鲜度边界的执行器会在存在 `preDispatchFrameHash` 时再次核对画面；变化、不可判或授权期间规格修订都会作废该动作。授权时固定的原端口对象随后执行 `acknowledge(authorization, result, pilotId)`，即使运行依赖中的端口被清空也不得跳过结算。下一动作必须等待上一动作结算完成。

拒绝、畸形回报、授权/结算超时、结算返回 `false` 或抛错均 fail-closed 停止后续派发；`acknowledge` 只接受 `true` 或 `undefined`，`null`、数字、字符串、对象、数组等其他运行时值同样视为结算拒绝。`tutorialGateTimeoutMs` 只接受有限正数且不超过 Node 定时器上限 `2_147_483_647`，非法、非正、非有限或超限值在授权与结算两侧都回落 5000ms。结算失败时已经物理执行的动作仍保留在轨迹中。`execute` 抛异常或缺少 `outcome` 时先规范为 `error` 结果并结算，再沿用原失败停机与步数预算律，不跳过部分物理执行后的宿主结算。端口方法 getter 不可读、或宿主显式传入 `null` 等畸形端口值，也在授权前封锁，不会被当作端口缺席而绕过。工具 JSON schema 不暴露教程端口、授权或结算字段，模型不能自铸教程来源、步骤身份或执行结果。`wait` 与 `escalate` 不经 `execute`，不属于该动作闸范围；端口不自动推进宿主步骤，也不宣告教程完成。

#### Web 教程来源生产链（显式编程装配）

根入口公开 `parseWebTutorialHtml`、`loadWebTutorial` 与 `createWebTutorialPort`。宿主可从 HTTPS 页面装载有界 HTML，解析语义步骤后将所得文档直接铸成上述动作闸端口：

```ts
import { createWebTutorialPort, loadWebTutorial } from 'dsh-computer-use-plugin';
import { buildAllTools } from 'dsh-computer-use-plugin/tools';

const document = await loadWebTutorial({ url: 'https://guides.example.test/forms/update.html' });
const tutorialSteps = createWebTutorialPort({
  document,
  inputs: { full_name: 'Ada', state: 'CA' },
  goal: '按指南更新表单',
  successCriteria: ['表单已更新'],
});
const tools = buildAllTools(config, { tutorialSteps });
```

解析器只接受确定性的 HTML 语义子集：优先 `article`、其次 `main`/`body`，消费其中首个有序列表的直接 `li` 子项；支持 `data-step-id`、`label[for]`、`input`/`select`/`textarea`、`required`、`placeholder`、`data-condition` 与 select options，不执行脚本或渲染动态 JavaScript。`data-condition` 是受限表达式，只允许已知字段名的 `==`/`!=` 比较、裸字符串或单双引号字面量、`&&`/`||` 与括号；`&&` 优先于 `||`，不接受转义、函数、`eval` 或任意 JavaScript，表达式最多 500 字符、64 token、16 层嵌套。条件按 `true`/`false`/未知三值求值，未知事实 fail-closed，且 `false && 未知` 为假、`true || 未知` 为真。

宿主可通过 `observeForm()` 同步或异步返回 `{ values, visibleFields? }`，每次授权重新观察；实时值覆盖静态输入，`visibleFields` 若提供则是可见性的权威快照，连无条件字段也会被隐藏。未知字段、重复可见名、非字符串/超长/控制字符值与畸形快照均拒绝。隐藏或条件未激活的字段不得键入；点击字段可聚焦，但必填输入未齐时非字段点击不得推进。无条件 `{{name}}` 仍在装配时要求精确输入；条件字段的占位输入可延迟绑定，但同名占位符在任一步有无条件使用时仍须装配时绑定，分支激活后若仍缺输入则封锁。步骤内所有“激活且必填且有占位符”的字段都成功键入后才推进游标；字段隐藏后清除其旧填写记录，重新激活须再次键入；`no_effect` 留步，`error`/`regress` 停链，完成后封锁。此切片只消费显式结构化条件，不推断自然语言条件，也不等于完成真实 DS-160/Task 098、验证码或动态表单流程。

文本类字段支持 `text`、`search`、`email`、`tel`、`url`、`password` 与 `textarea`，并消费 `minlength`/`maxlength`（0..500，按 UTF-16 code unit 计）；`number`、`date`、`time` 消费 `min`/`max`/`step`。选择类字段支持 `select`、`checkbox` 与 `radio`；file 等不支持的 input type、select `multiple`、select/checkbox/radio 上的长度/模式/数值约束、textarea 上的 `type`，以及跨类型不适用属性均整体拒绝，不做静默降级。

选择动作沿用全局 `click`，不新增动作类型：`target.label` 或 `target.name` 必须唯一命中字段，`payload` 精确携带选项导出值。select 使用 `{ value: 'US' }` 且禁止 `checked`；checkbox 使用 `{ value: 'notice', checked: true | false }`；radio 仅允许 `{ value: 'email', checked: true }`，不能以 `false` 表示取消。option 身份区分大小写，不做自然语言猜测；select 的 option 值缺省取归一空白后的文本，checkbox/radio 缺省为 `on`。显式同 `name` 的 radio 归为一个字段，组内条件和类型必须一致。无 choice payload 的点击仍只是字段聚焦，不计为填写完成；`type` 不得用于选择字段。select/checkbox/radio 的选项必须唯一、非空、最多 128 项且每项至多 500 字符。

可选选择字段允许装配输入空串，表示未选/未勾选；required 字段取消会触发 required 约束并封锁。choice 还要求装配时 `inputs` 已绑定精确目标值，仅宿主观察值不足以授权；已声明选项的字段收到未知观察值会拒绝保存。选择进度记录结算值并覆盖陈旧观察，随后重新调用 `observeForm()` 裁决新激活条件，防止跳过必填字段；重观察失败不推进，期间拒绝并发授权。宿主 `invalidFields` 仍可覆盖本地合法选择。

`WebTutorialPort.proposeChoice(snapshot)` 可从当前选择字段与已绑定输入生产精确 choice 提议；自主环把它包装为既有 benign `click`，继续经过新鲜度、教程授权、runtime 执行、DOM 复核与 `acknowledge`，不扩张动作类型。choice 在调用 DOM 驱动前复用执行器同一派发前帧指纹与目标语义闸，帧变化、指纹不可判或语义已修订时零 DOM 修改，不因 DOM 路径绕过像素动作的新鲜度边界。教程授权等待超时会向宿主端口传递已触发 `AbortSignal`，端口在异步观察返回后、提交 pending 前复核取消状态，迟到的 allow 不得留下孤儿授权；已允许但授权期间语义修订或授权后画面变旧而未能派发的动作，必须以 `no_effect` 结算且不推进游标，结算失败则封锁停链。弹窗、隐藏/歧义目标、非法几何、观察失败、宿主报告无效或并发授权期间均不提议；提议默认 5000ms 截止，失败只回退既有策略，不伪造选择进度。

根入口与 autonomy 桶公开 `createWebBrowserDriver`。目标发现的 `timeoutMs` 由驱动独立执法，覆盖 fetch 与响应体读取；即使自定义 transport 忽略 abort，也会在截止时间拒绝并中止信号，不永久挂起；已挂起的响应体 reader 会被取消，截止后才到达的响应也会在读取前取消其 reader，避免迟到资源泄漏。自定义 `connect` 与 `transport.request` 同样受驱动独立截止时间约束，即使它们忽略传入的 `timeoutMs` 也不能让驱动创建、选择或表单观察永久 pending；连接截止后才完成的 transport 会被显式关闭，避免迟到资源泄漏。`driver.close()` 也受同一截止时间约束，自定义 transport 的关闭调用若不返回会诚实超时；关闭入口保持幂等，不重复调用 transport。关闭前已经发出的 `setChoice` 或 `observeForm` 请求，若在关闭后迟到返回，会被驱动拒绝而不是结算为成功或返回陈旧表单快照。缺省 WebSocket transport 的原有回复、关闭与消息上限语义不变。它只连接宿主显式给出的 HTTP 回环 CDP endpoint（`localhost`、`127.0.0.1` 或 `::1`）和精确 page target，不启动浏览器、不自动发现目标、不连接远端；拒绝凭据、query/hash、非根路径、重定向与错误 page/WebSocket 身份。select 按精确 option value 设置，checkbox 精确勾选/取消，radio 使用浏览器原生同名组互斥；当授权 label 命中该组的任一选项时，只接受同组内 value 精确唯一的选项；组身份同时遵循原生 name、form owner 与树根，跨表单/跨树同标签或同值重复仍拒绝而不扩大命中；只操作可见、未禁用、非只读控件。已达目标时只复核，不重复触发事件。发生变化时依次派发冒泡的 `input` 和 `change`，每次都复核原控件、选项、值和页面，最终检查 validity 与 `aria-invalid`。同标签、同名、同值的替代控件不得冒充原目标。`observeForm()` 返回有界 values、visibleFields 与 invalidFields，并保留 iframe/shadow DOM 深度与节点/字段上限。密码控件只进入 visibleFields/invalidFields，观察器不读取其 `value`，values 中也省略该键，避免泄露秘密或以空值覆盖已绑定的教程密码输入。

```ts
const tools = buildAllTools(config, {
  tutorialSteps,
  webBrowserDriver: {
    endpoint: 'http://127.0.0.1:9222',
    targetId: 'page-1',
    expectedPageUrl: 'http://127.0.0.1:38191/form',
    timeoutMs: 2000,
  },
});
```

`autonomous_run` 只在显式提供 `webBrowserDriver` 且未显式注入 `webBrowserChoice` 时构造并注入 CDP 驱动；构造失败直接封锁整次跑环，成功时在 `finally` 删除临时注入并关闭本次驱动。缺省不构造驱动。choice 无驱动、非法载荷、超时、驱动异常或 DOM 回执不符时均不报告 progress，也绝不调用像素点击；普通无 choice payload 的 click 保持原物理路径。可选的 `expectedPageUrl` 精确匹配页面完整 URL。文件控件必须为空，驱动只使用浏览器原生文件事件，随后核对原控件、File 对象、名称、大小和 CDP 返回的路径。此回执只证明选中，上传仍需服务端证据。

受信宿主仅在能确认尚未写入时抛出 `BrowserFormRefused`。若写入后丢失回执、校验失败或超时，任务返回 `browser_form_commit: "unknown"`，停止重试并阻断同一任务续跑。浏览器缺少 `DOM.getFileInfo` 时也可能在选中后进入此状态。需人工核对页面或服务端结果。跨进程保护须配置可写的 `autonomyTracePath`，默认只在内存保留。[Edge 配对实验与限制](docs/browser-form-dispatch-2026-12-18.md) 记录了实测范围。

`pattern` 按码点全匹配，内部编译为有界 NFA，不把任意正则交给可能回溯的 JavaScript 引擎。支持字面量、`.`、字符类/范围/取反、`\d`/`\w`/`\s`、`\n`/`\r`/`\t`/`\f`/`\v` 与转义标点、分组、`?`/`*`/`+`/`{m}`/`{m,n}`/`{m,}` 和顶层 `^`/`$`；拒绝 alternation、lookaround、backreference、Unicode property escape、未知转义、嵌套类与重复量词。模式最多 256 字符、128 token、单次重复上限 32、NFA 状态上限 4352。number 使用 BigInt 十进制有理数精确比较，支持可选负号、小数与科学计数法，指数绝对值上限 1000；date 严格校验 `YYYY-MM-DD` 的真实日历与闰年，step 必须为正整数天；time 接受 `HH:MM` 或 `HH:MM:SS[.fraction]`，边界与 step 使用十进制秒。step 以 `min` 为基准，缺省时 number 用 0、date 用 1970-01-01、time 用 00:00。email 使用 HTML 风格简单邮件格式，url 使用 WHATWG URL 解析且拒绝空白。所有静态精确输入在装配时验证，隐藏分支也不例外。

`observeForm()` 还可返回 `invalidFields?: readonly string[]`，它必须是已知且唯一的字段名列表，并作为宿主无效快照。当前仅活跃字段参与裁决，本地约束无效与宿主报告取并集；已成功键入字段使用装配时已验证的绑定值，避免陈旧观察值反复判红，但宿主无效报告仍可覆盖。非字段点击在存在活跃无效字段或激活分支缺输入时封锁；宿主明确报告目标字段无效时拒绝键入，仅本地观察值无效时允许用静态合法绑定值聚焦修复。`acknowledge(progress)` 只有在必填占位字段已填齐且授权快照中的无效字段为空时才推进游标。

装载只允许 HTTPS、无凭据/片段、UTF-8 的 `text/html` 或 `application/xhtml+xml`，拒绝重定向与非 identity content-encoding。URL 最多 2048 字符，HTML 默认 1 MiB、最大 4 MiB，最多 128 步、每步 32 字段、20000 个节点与 128 层深度；指令最多 500 字符。localhost、`.localhost`、`.local`、私网与保留地址均拒绝，DNS 的全部结果必须为公网地址，默认 undici transport 钉住首个已校验地址；自定义 transport 是宿主可信注入面，不是模型可控面，同时提供 resolver 时仍执行公网裁决。请求与响应体读取共用截止时间，超时会中止传输并取消已锁定的 reader。

#### PDF 教程来源生产链（显式编程装配）

根入口与 autonomy 桶公开 `parsePdfTutorial(bytes, options)`。宿主读取本地 PDF 字节并提供修剪后的 `source`，解析结果是与 Web 入口相同的 `WebTutorialDocument`，可直接交给 `createWebTutorialPort`：

```ts
import { readFile } from 'node:fs/promises';
import { createWebTutorialPort, parsePdfTutorial } from 'dsh-computer-use-plugin';

const document = await parsePdfTutorial(await readFile('guide.pdf'), { source: 'guide.pdf' });
const tutorialSteps = createWebTutorialPort({
  document,
  inputs: { email: 'ada@example.test' },
  goal: '按 PDF 指南更新账户',
  successCriteria: ['账户已更新'],
});
```

解析器使用固定版本的 PDF.js Node legacy build，只抽取有文本的页面；支持从 1 开始连续且唯一的 `1.`、`1)`、`1、`、`Step 1:` 等编号、非编号续行、PDF Title 元数据、`{{name}}`/`{{name}}*` 必填占位符与中英文引号目标。输入会在异步解析前复制为快照。默认与最大输入均为 16 MiB、最多 128 页、200000 个文本项、1048576 个提取字符，单行最多 2000 字符、步骤最多 128 个、每步最多 32 个字段，指令最多 500 字符，目标最多 16 个；`timeoutMs` 默认 5000，允许 1–60000，`maxBytes` 与 `maxPages` 只能收紧默认上限。空来源、非字节、非 PDF、缺 EOF 的截断文件、加密 trailer、扫描/无文本件、缺号重号、超限或畸形占位符均拒绝。默认、最大页数与超时参数的越界值在解析前 fail-closed。

加密引用若移出尾部预检窗口，PDF.js 的 password 回调与 `PasswordException` 仍会映射为明确的加密拒绝，不尝试口令。超时会中止后续异步工作并销毁 PDF.js loading task，并在动态导入、页面与文本项循环、metadata 和返回前检查单调时钟截止，避免连续微任务让 timer 长期得不到执行；已经进入 CPU 的同步解析不能被强行中断，因此这不是硬实时保证，字节、页数与文本上限仍是必要防线。文本 PDF 切片本身不包含 OCR、口令尝试、复杂多栏/表格/脚注版式理解，也不包含完整 OSWorld 2.0 Tutorial Following；扫描/无文本件由下述独立 OCR 入口处理，PPTX 既有工作的样式证据由独立模板入口处理，二者都不改变 `parsePdfTutorial` 的拒绝契约。

根入口与 autonomy 桶另公开 `parsePdfTutorialForm(bytes, options)`，从真实 AcroForm widget 生产有界字段元数据：

```ts
import { parsePdfTutorialForm } from 'dsh-computer-use-plugin';

const form = await parsePdfTutorialForm(await readFile('form.pdf'), { source: 'form.pdf' });
```

返回 `schemaVersion: 1`、`source`、`fields` 与 `truncated: false`。每个字段含 `name`、`label`、`type`、`required`、`readOnly` 与逐 widget 的 `page/rect/hidden`；choice 字段附 `options[{value,label}]`，checkbox/radio 附去重 `exportValues`。支持 text、password、checkbox、radio、button、combobox、listbox、signature；同名字段跨页分组，冲突的类型、必填/只读状态、标签或选项 fail-closed。默认/最大 512 字段、4096 widget、每字段 256 选项、字段名 128 字符、标签/选项值 500 字符、每字段选项合计 65536 字符；`maxFields/maxWidgets` 只能收紧，精确界可通过，超一即拒绝。解析禁用 PDF JavaScript 求值，不执行按钮动作；实现只消费字段标识、选项与导出值元数据，不消费、不返回、不持久化当前/默认字段值，也不把未与显式教程步骤绑定的字段臆造成动作。该结果是有界结构证据，不是自动填表、字段值授权或完整 Tutorial Following。

根入口与 autonomy 桶另公开 `parsePdfTutorialOcr(bytes, options)`，处理扫描或图像型教程 PDF：

```ts
import { createWebTutorialPort, parsePdfTutorialOcr } from 'dsh-computer-use-plugin';

const parsed = await parsePdfTutorialOcr(await readFile('scanned-guide.pdf'), {
  source: 'scanned-guide.pdf',
  title: '账户更新指南', // 可选：覆盖 PDF Title
});
const tutorialSteps = createWebTutorialPort({ document: parsed.document });
```

页面经 PDF.js 与 Canvas 以白底渲染为 PNG，默认交给既有 `readTextImage`；该链核对服务端 OCR 回执的输入 SHA-256 与像素尺寸，服务失败只回退原 PNG 的 legacy OCR，不读取实时 UI 树或重新截屏。只接受从 1 开始连续且唯一的显式编号；词级 `words` 是唯一文本证据，不回退原始 `text`。低置信/假设置信词、非法归一化坐标、跨列歧义、已有步骤后的无标记整页、禁止性指令、畸形占位符及超限均拒绝。视频与 PDF OCR 共用同一严格词级解析核心。返回 `schemaVersion: 1`、`source`、`document`、逐页 `page/width/height/sha256/text/wordCount` 与 `truncated: false`。

复用 16 MiB 输入、128 页、加密拒绝与总截止；OCR 的 `timeoutMs` 默认且最大 60000ms。渲染 `renderScale` 默认 2、最大 16，默认/最大边长 4096/8192，默认/最大像素 16000000/32000000；单页 PNG 默认/最大 16 MiB，全部页面合计默认/最大 64 MiB。页尺寸或字节超限会先缩小渲染或拒绝，不静默截断页、步骤或图像。该入口不承诺任意多栏/表格/手写/公式版式理解、口令破解、AcroForm 自动填表、条件字段推理、模板风格迁移或完整 Tutorial Following。

#### PPTX 已完成工作样式证据（显式编程装配）

根入口与 autonomy 桶公开 `extractPptxWorkedExampleTemplate(bytes, options)`，由宿主提供已完成 PPTX 的本地字节：

```ts
import { extractPptxWorkedExampleTemplate } from 'dsh-computer-use-plugin';

const template = await extractPptxWorkedExampleTemplate(pptxBytes, {
  source: 'quarterly-report.pptx',
});
console.log(template.themes, template.masters, template.layouts, template.slides);
console.log(template.fonts, template.colors, template.parts);
```

返回 `schemaVersion: 1`、`source`、`automaticApplication: false`、包 SHA-256/字节数/计数、主题字体与颜色、母版与布局/主题关系、占位符、幻灯片布局与显式字体/颜色计数，以及每个选中部件的字节数和 SHA-256。部件路径统一为小写，部件证据按路径排序。主题字体与显式字体分开聚合，同名字体合并 theme roles；所有母版主题都入册，不只主主题。

解析复用既有有界 OPC 读取器，校验 stored/deflated 条目、CRC 与大小、大小写重复条目、加密/宏启用包和关系完整性。根 officeDocument、presentation 主部件、master/theme/layout 回链与 slide/layout 绑定均 fail-closed；外部关系、缺失部件、重复 ID、DTD/ENTITY/CDATA、畸形 XML 与损坏包拒绝。输入默认/最大 16 MiB，选中部件默认 256/最大 512、合计默认/最大 32 MiB，XML token 默认 1000000/最大 2000000；幻灯片 128、母版 128、布局 512、主题 128，字体与颜色各默认 256/最大 512。`maxBytes`/`maxXmlTokens`/`maxSlides`/`maxMasters`/`maxLayouts`/`maxThemes`/`maxFonts`/`maxColors` 只能收紧，`maxSelectedParts`/`maxSelectedBytes` 可在硬上限内调整。

该入口只生产机器可消费的样式与格式证据，不自动套用主题、不修改演示文稿、不替代版式语义理解，也不冒充完整 Tutorial Following。DOCX/XLSX 同类模板、自动风格迁移和真实 OSWorld 2.0 端到端复现仍未覆盖。

#### PPTX 已完成工作实例化（显式编程装配）

根入口与 autonomy 桶公开 `instantiatePptxWorkedExample(bytes, options)`，在完整校验既有 OOXML 包后克隆全部部件，只替换幻灯片段落中的显式文本：

```ts
import { instantiatePptxWorkedExample } from 'dsh-computer-use-plugin';

const instantiated = await instantiatePptxWorkedExample(pptxBytes, {
  source: 'quarterly-report-filled.pptx',
  replacements: [
    { from: 'Quarterly Report', to: 'Annual Review & <Outlook>' },
    { from: 'Draft', to: 'Final', all: true, slide: 2 },
  ],
});
await writeFile('quarterly-report-filled.pptx', instantiated.bytes);
console.log(instantiated.package, instantiated.replacements, instantiated.changedParts);
```

文本匹配域是每个 `<a:p>` 内全部 `<a:t>` 解码后的拼接文本，因此可跨 run 替换；新文本进入首个相交 run，其余相交 run 清空文本，run 属性、母版、布局、主题、字体、颜色及所有未改部件字节保持不变。实体与 UTF-16 非 BMP 边界按原始 XML 偏移处理，输出正确转义 `&`、`<`、`>`。规则按数组顺序应用于当前文本，重复 `from` 拒绝；默认拒绝多处匹配，只有 `all:true` 才替换全部，`slide` 为从 1 起的幻灯片作用域。

输入复用 16 MiB、4096 entry、ZIP32/CRC、宏与关系图校验；替换规则 1–256 条，`from` 1–4096、`to` 0–16384 字符，`slide` 1–128 且不得超过实际幻灯片数，`maxOutputBytes` 默认且最多 32 MiB。输出以确定性 stored ZIP32 重建并保留原始部件名，随后重新验证 ZIP/CRC 与完整 PPTX 模板。返回源/输出 SHA-256、字节数、entry 数、每条规则的匹配次数与幻灯片、变更部件前后哈希及未改部件计数；零匹配、歧义、非法 Unicode/XML 文本、未知选项、损坏包与超限均以 `PptxWorkedExampleInstantiationError.kind` fail-closed。该入口不推断教程内容、不自动选择替换文本、不修改母版语义，也不冒充完整 Tutorial Following。

#### PPTX 新增幻灯片合成（显式编程装配）

根入口与 autonomy 桶公开 `appendPptxWorkedExampleSlide(bytes, options)`，从宿主显式选择的既有幻灯片克隆新页并追加到演示末尾：

```ts
import { appendPptxWorkedExampleSlide } from 'dsh-computer-use-plugin';

const appended = await appendPptxWorkedExampleSlide(pptxBytes, {
  source: 'annual-review-with-new-slide.pptx',
  templateSlide: 1,
  slideName: 'Annual Report',
  replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
});
await writeFile('annual-review-with-new-slide.pptx', appended.bytes);
console.log(appended.slide, appended.package, appended.replacements, appended.addedParts);
```

`templateSlide` 为 1-based，输入最多 128 页，达到上限后拒绝追加。新页复用模板页的 layout/master/theme 关系，递归克隆图片、备注、图表及其嵌入工作簿等内部关系目标，并以 source→clone 映射正确处理备注回指幻灯片等循环关系；媒体使用确定性的 `_dsh<新页序号>` 名称，冲突时递增。实现分配唯一 slide part、slide id 与 presentation relationship id，更新 `ppt/presentation.xml`、`ppt/_rels/presentation.xml.rels` 和 `[Content_Types].xml`。`slideName` 缺省时保留模板页名称字节，显式名称按 XML 属性转义。

`replacements` 接受 0–256 条规则，只作用于新克隆页，复用跨 run、实体、非 BMP、顺序、歧义与 `all` 语义，不支持跨页 `slide` 作用域。输出沿用 16 MiB 输入、32 MiB 输出、ZIP32/CRC、宏与关系图校验，以确定性 stored ZIP32 保留未改部件字节，并重新执行完整 PPTX 模板提取，复验末页索引、part、layout 与显式样式。返回源/输出 SHA-256、字节与 entry 数、新页身份、替换证据、变更部件前后哈希、新增部件哈希及未改部件计数；非法选项、悬空关系、零匹配、歧义、损坏包、ID 空间耗尽与输出越界均 fail-closed。该入口不自动选择模板或文本，不推断动画、SmartArt、OLE 或任意版式，不声称真实 PowerPoint/LibreOffice 打开渲染，也不完成完整 Tutorial Following。

#### ODP 已完成工作样式证据、实例化与新幻灯片合成（显式编程装配）

根入口与 autonomy 桶公开 `extractOdpWorkedExampleTemplate(bytes, options)`、`instantiateOdpWorkedExample(bytes, options)` 和 `appendOdpWorkedExampleSlide(bytes, options)`，分别从已完成 ODP 提取样式证据、克隆原包并替换幻灯片段落文本，以及从宿主显式选择的既有页克隆新幻灯片：

```ts
import { extractOdpWorkedExampleTemplate, instantiateOdpWorkedExample, appendOdpWorkedExampleSlide } from 'dsh-computer-use-plugin';

const template = await extractOdpWorkedExampleTemplate(odpBytes, {
  source: 'quarterly-report.odp',
});
const instantiated = await instantiateOdpWorkedExample(odpBytes, {
  source: 'annual-review.odp',
  replacements: [
    { from: 'Quarterly Report', to: 'Annual Review & <Outlook>' },
    { from: 'Draft', to: 'Final', all: true, slide: 2 },
  ],
});
console.log(template.masterPages, template.layouts, template.styles, template.fonts, template.colors);
console.log(instantiated.package, instantiated.replacements, instantiated.changedParts);
const appended = await appendOdpWorkedExampleSlide(odpBytes, {
  source: 'annual-review-with-new-slide.odp',
  templateSlide: 1,
  slideName: 'Annual Report',
  replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
});
console.log(appended.slide, appended.package, appended.replacements);
```

ODF 校验要求 `mimetype` 为 ZIP 首项、stored、无 extra field，且内容精确为 `application/vnd.oasis.opendocument.presentation`；必须有 `content.xml`、`styles.xml`、`META-INF/manifest.xml`，manifest 根媒体类型及两个 XML 部件声明必须匹配。复用有界 ZIP32 读取器校验 CRC、容量、大小写重复、加密与不支持压缩；XML 拒绝 DTD/ENTITY/CDATA、畸形结构、未知实体与非法字符，并按命名空间 URI 而非固定前缀解析元素和属性，拒绝未绑定前缀、非法 QName、空前缀绑定、保留命名空间误绑与扩展名重复属性。提取结果包含母版、页面布局、样式、字体、颜色、幻灯片段落、包 SHA-256 与全部部件哈希；悬空母版/布局/样式/父样式引用 fail-closed。

实例化匹配每个 `<text:p>` 的合成文本，支持嵌套 span、实体、`text:s`、tab、换行及非 BMP 字符；跨文本片段时新文本进入首个相交片段、其余清空，未命中部分保留。规则按数组顺序作用于当前文本，重复 `from`、零匹配与默认歧义拒绝，`all:true` 显式允许全部命中，`slide` 为 1-based 作用域。输入默认/最大 16 MiB，XML token 默认 1000000/最大 2000000，幻灯片/母版各 128，样式默认 2048/最大 4096，字体/颜色各默认 512/最大 1024；实例化规则 1–256 条，`from` 1–4096、`to` 0–16384 字符，输出默认/最大 32 MiB。输出为确定性 stored ZIP32，保留原始 entry 名与顺序、mimetype 首项及全部未改部件字节，并重新执行完整 ODP 提取复验；返回源/输出哈希、替换次数与幻灯片、变更部件前后哈希及未改部件计数。该入口不推断教程内容、不自动选择文本、不生成任意新母版/布局，也不冒充完整 Tutorial Following；真实 LibreOffice 渲染与 OSWorld 2.0 端到端复现仍未覆盖。

`appendOdpWorkedExampleSlide` 要求 1-based `templateSlide`，克隆整个 `<draw:page>` 并追加到演示末尾，精确保留 `draw:master-page-name`、`draw:style-name`、frame/text-box/span 结构及既有字体、颜色、布局与母版引用；它不是近似拼凑样式。`slideName` 缺省生成唯一的 `<模板页名> Copy`，显式重名拒绝。克隆页内带命名空间的 `id` 属性确定性重映射，避免与源页或既有身份值冲突。`replacements` 接受 0–256 条规则，只作用于新克隆页，沿用跨 span、实体、非 BMP、顺序、歧义与 `all` 语义，不支持跨页 `slide` 作用域。输入最多 128 页，达到 128 页后拒绝再追加；输出继续使用确定性 stored ZIP32、保留部件名/顺序与未改部件字节，并完整复验末页索引和名称。该 API 不自动选择模板页或教程内容，不验证真实 LibreOffice 渲染，也不完成任意 ODF 版式/动画/嵌入对象迁移。

#### 视频教程时序证据（显式编程装配）

根入口与 autonomy 桶公开 `analyzeVideoTutorial(bytes, options)`。宿主提供视频字节与修剪后的来源；分析通过固定 `python -m dsh_physical.video_tutorial` 子进程和项目 Python 环境的 OpenCV 完成，不启动常驻 D-5 服务：

```ts
import { readFile } from 'node:fs/promises';
import { analyzeVideoTutorial } from 'dsh-computer-use-plugin';

const timing = await analyzeVideoTutorial(await readFile('demo.mp4'), {
  source: 'demo.mp4',
});
console.log(timing.video, timing.cuts, timing.motionSegments);
```

输出以 `frame-index/fps` 为标称恒定帧率时间基，包含视频尺寸、fps、帧数、时长、输入 SHA-256、逐帧灰度平均绝对差、硬切帧号与媒体时间、连续运动区间。默认与最大输入为 64 MiB，默认最多 12000 帧/120000ms，默认分析边长 1920（硬上限 7680）、2,000,000 像素（硬上限 33,000,000）；分析图最大 160×90 灰度，硬切阈值为 0.4，运动阈值为 0.002。`timeoutMs` 默认 60000、允许 1–120000 整数；`maxBytes`/`maxFrames`/`maxDurationMs` 只能收紧默认值，`maxSide`/`maxPixels` 可在各自硬上限内调整。运动区间 `startFrame` 是首个变化 transition 的前一帧，`endFrame` 是最后一个变化 transition 的后一帧，持续时间为 `(endFrame-startFrame)*1000/fps`。

输入在异步分析前快照；子进程参数固定、无 shell，视频经 stdin 与独立临时根目录隔离，stdout/stderr 分别限 4 MiB/64 KiB。Node 严格校验 Python 回传的来源、摘要、帧差连续性、切点和运动区间；超时会终止子进程并优先归类为 timeout。Python 在每次 native read 前后检查单调时钟，但已经阻塞的 OpenCV `read()` 不能被强行抢占，因此 `nativeReadPreemptible: false` 是显式边界。解释器可由宿主通过 `DSH_PYTHON` 指定；分析代码随 npm 包的 `python_service` 发布。

同模块公开 `extractVideoTutorialFrames(bytes, options)`，在相同截止预算内先完成全量时序分析，再按“首帧 → 硬切帧 → 每段运动起点/中点/终点”的固定优先级去重选择，最后按帧号顺序第二次顺序解码。返回 `images[]` 的每项包含 `frameIndex/timeMs/reasons/width/height/encoding/sha256/bytes`；SHA-256 覆盖 JPEG 字节而非原始像素，时间仍为标称 `frame-index/fps`。`maxSelectedFrames` 默认且最多 32，`maxImageBytes` 默认 512 KiB（最多 1 MiB），`maxTotalImageBytes` 默认 2 MiB（最多 3 MiB）；选择截断只影响代表帧，不改变时序分析，`selection.truncated` 显式报告。Node 对 canonical base64、JPEG 全解码、请求的边长/像素上限及 JPEG 与视频元数据的尺寸一致性、逐帧差分、切点/运动区间、候选原因、帧号顺序、摘要和图像字节上限独立复核；这些 JPEG 可由现有 `readTextImage` 等显式消费，下一入口将其组装为显式教程步骤。

#### 视频参考/候选逐帧比较证据（显式编程装配）

根入口与 autonomy 桶公开 `compareVideoTutorial(referenceBytes, candidateBytes, options)`，用于独立核验参考片与候选重建片的视觉差异，不负责生成 Shotcut 编辑动作：

```ts
import { readFile } from 'node:fs/promises';
import { compareVideoTutorial } from 'dsh-computer-use-plugin';

const comparison = await compareVideoTutorial(
  await readFile('groundtruth_video.mp4'),
  await readFile('candidate.mp4'),
  { referenceSource: 'groundtruth_video.mp4', candidateSource: 'candidate.mp4' },
);
console.log(comparison.comparison, comparison.frameDelta);
```

两个输入在异步调用前分别同步快照，经免 shell 的固定 Python/OpenCV 子进程与独立临时根隔离。双源必须在解码后具有相同的正 fps（差不超过 `1e-6`）、帧数、逐帧尺寸和 EOF 位置；已知 reported frame count 不一致、任一侧提前结束、尺寸变化或低于 reported count 的部分解码均拒绝整次比较，不返回半成品。默认与最大单输入为 64 MiB，默认最多 12000 帧/120000ms、边长 1920（硬上限 7680）、2,000,000 像素（硬上限 33,000,000）；`timeoutMs` 默认 60000、允许 1–120000，其余容量语义与视频分析一致。恰好在上限处 EOF 可接受，若仍有数据则拒绝。

比较在原生解码 BGR 帧上执行，不使用缩略图或灰度代理。`frameDelta[]` 从帧 0 连续给出 `timeMs`、`meanAbsDelta`（BGR 通道 MAE `/255`）、`differentPixelRatio`（任一 BGR 通道不同的像素比例）与 `identical`；汇总给出 exact/differing 帧数、首末分歧帧、均值、峰值及峰值帧号、平均不同像素比例。指标保留 12 位小数，避免大帧单像素差异被舍入成零；`identical` 要求实际像素完全一致。Node 独立复核双源名称/大小/SHA-256、尺寸/fps/帧数/时长、完整连续帧序列、时间、恒等与比例不变量及全部汇总量。该 API 不发明主观 pass/fail 阈值，也不声称精确 VFR PTS；它只提供 frame-level 视觉证据，不推断 transition style、split-screen proportions、text animation，不完成 OSWorld 2.0 Task 055 或完整 Tutorial Following。

#### 视频 OCR 教程步骤生产链（显式编程装配）

根入口与 autonomy 桶公开 `parseVideoTutorialOcr(bytes, options)`。它复用 `extractVideoTutorialFrames` 的 JPEG 证据，逐帧调用 `readTextImage`，按 OCR 词坐标重建行，只把画面中显式编号的教程文本解析为 `WebTutorialDocument`，可直接交给 `createWebTutorialPort`：

```ts
import { readFile } from 'node:fs/promises';
import { createWebTutorialPort, parseVideoTutorialOcr } from 'dsh-computer-use-plugin';

const parsed = await parseVideoTutorialOcr(await readFile('accounts.avi'), {
  source: 'accounts.avi',
  title: 'Accounts guide',
});
const tutorialSteps = createWebTutorialPort({
  document: parsed.document,
  inputs: { email: 'ada@example.test' },
  goal: 'Accounts guide',
  successCriteria: ['账户已保存'],
});
```

解析器只接受 `Step 1:`、`1.`、`1)`、`1、`、`1：` 等从 1 开始连续唯一的显式步骤语法，并从引文提取目标、从 `{{name}}`/`{{name}}*` 提取字段。空词表绝不回退解析原始 `result.text`；低置信或假设置信词先过滤。同帧首个步骤后的非编号续行、跨列大间隔、同一行多个步骤标记、缺号重号、空/超长指令、畸形占位符、超字段/目标/步骤容量以及否定或禁止指令均 fail-closed，避免 UI 文本或“Never click ...”之类的引文升级为授权目标。默认 OCR 截止 60000ms、最多 120000ms，`AbortSignal` 贯穿注入 reader、服务端 OCR 与 legacy 路径；legacy Tesseract 已开始的 `recognize()` 仍不可硬取消。

分析帧数触及 `maxFrames`、分析时长越过 `maxDurationMs`、子进程声称的 `analysisTruncated=false` 与独立边界矛盾、或代表帧选择截断都会拒绝整次装配，不返回 `truncated: false` 的半成品。每项帧证据保留 `frameIndex/timeMs/reasons/width/height/sha256/text/wordCount`；JPEG 字节摘要由 Node 独立核对，注入 reader 只收到证据帧的可变副本，不能篡改最终证据。`ocrReader` 是宿主可信注入面，默认仍走同一份 JPEG buffer 的 `readTextImage`，不会回退读取当前屏幕。

该切片只闭合“代表帧 OCR → 显式文本步骤 → 既有教程动作闸”的离线生产链，不宣称任意画面动作语义理解、无显式文本教程的 target/field 推断、Shotcut 编辑动作生成、OSWorld 2.0 Task 055 的 frame-level 复现或完整 Tutorial Following。既有工作模板的字体/母版/布局/配色推断仍未覆盖。

#### 视频 OCR 代表帧文本时间线（显式编程装配）

根入口与 autonomy 桶公开 `trackVideoTutorialText(bytes, options)`，用于观察普通标题、字幕和 UI 文本在代表帧之间的身份、出现、缺席与位置变化，不要求显式编号步骤：

```ts
import { readFile } from 'node:fs/promises';
import { trackVideoTutorialText } from 'dsh-computer-use-plugin';

const timeline = await trackVideoTutorialText(await readFile('demo.mp4'), {
  source: 'demo.mp4',
  maxTextTracks: 256,
  maxTrackSamples: 4096,
  maxMatchDistance: 0.2,
});
console.log(timeline.sampling, timeline.tracks);
```

文本键先做 NFKC 归一化、压缩空白、trim 与小写化；仅在前一代表帧仍 active 的同文轨道中按中心点欧氏距离就近一对一匹配。超过 `maxMatchDistance`（合法域 `(0,1]`）或中间代表帧缺席时关闭旧轨道，不跨缺席臆造连续性。每条轨道给出首末帧与名义时间、`observedDurationMs`、观察数、下一缺席代表帧、联合/首末 bbox、`centerDisplacement`、`maxCenterStep` 与全部观察样本；坐标和距离保留六位小数。全空代表帧合法，空词表但非空 `result.text` 矛盾仍拒绝。轨道数默认/最大 256/1024，全时间线总样本默认/最大 4096/16384；越界整次拒绝，不截断。

结果固定 `basis: 'representative-frames'`、`exactAnimation: false`、`nativeReadPreemptible: false` 与 `truncated: false`，复用步骤解析器的 JPEG 摘要、OCR 截止时间、reader 注入和完整代表帧选择守卫。`nextAbsentFrame/nextAbsentTimeMs` 只表示下一被采样代表帧未观察到该文本，不是精确消失时刻；名义时间也不是精确 VFR PTS。该 API 只生产机器可消费的文本观察证据，不生成 Shotcut 动作，不推断 transition style、split-screen proportions 或 text animation，不完成 Task 055 或完整 Tutorial Following。

#### 显式编辑决策到 Shotcut MLT 工程（显式编程装配）

根入口与 autonomy 桶公开同步纯函数 `compileShotcutProject(plan)`，把宿主已经明确的片段、源修剪帧区间、黑场区间与 dissolve 转场编译为 [MLT 官方 XML normal form](https://www.mltframework.org/docs/mltxml/)，供 Shotcut/melt 消费。它不读取媒体、不探测时长、不渲染、不启动 Shotcut，也不从参考视频推断任何编辑决策：

```ts
import { writeFile } from 'node:fs/promises';
import { compileShotcutProject } from 'dsh-computer-use-plugin';

const project = compileShotcutProject({
  schemaVersion: 1,
  profile: { width: 1920, height: 1080, fps: 30 },
  tracks: [{
    segments: [
      { kind: 'blank', lengthFrames: 2 },
      { kind: 'clip', resource: 'C:\\Clips\\intro.mp4', sourceInFrame: 5, sourceOutFrame: 35 },
    ],
  }],
});
await writeFile('edit.mlt', project.xml, 'utf8');
console.log(project.summary, project.sha256);
```

计划固定 `schemaVersion:1`；profile 接受 1–16384 边长、最多 33000000 像素、1–240 且最多六位小数的 fps。轨道数组按 MLT 的底层到顶层顺序排列，每条轨道的片段按时间顺序排列。`blank.lengthFrames` 必须为正整数；`clip.sourceInFrame` 为非负整数、`sourceOutFrame` 为排他上界且必须更大，公开计划的 `[in,out)` 在 MLT `entry` 中写成包含两端的 `[in,out-1]`。同一 resource 只生成一个 `avformat` producer，可被多个 entry 复用；resource 仅允许修剪后的本地路径，拒绝 URI、NUL/控制字符与非法 XML 字符，所有 XML 属性/文本均转义。工程包含 profile、producer、逐轨 playlist、multitrack 与最后一个默认 tractor，tractor 的排他时长取所有轨道最大值。

宿主可显式提供 `transitions`，每项仅接受 `{ kind:'dissolve', startFrame, endFrame, aTrack, bTrack }`。帧区间为包含两端，`bTrack` 必须等于 `aTrack+1`，两轨各自必须由同一个真实 clip 连续覆盖整个区间，blank、跨 clip 拼接或悬空覆盖均拒绝；同一轨对的区间不得重叠。每个逻辑 dissolve 在 `</multitrack>` 后编译为同区间的官方 `luma`（视频）与 `mix`（音频，`start=0.0/end=1.0`）双 transition，不指定 wipe bitmap；单帧合法，最多 256 个逻辑 dissolve。`summary.transitionCount` 统计逻辑 dissolve 数，XML 元素数为两倍。未提供或空数组时不输出 transition。

硬上限为 32 轨、每轨 1024 段、总计 8192 段、4096 个 clip、256 个逻辑 dissolve、10000000 帧与 8 MiB UTF-8 XML；任何越界、未知字段、空轨道、非法帧号或畸形路径均整次拒绝，不截断。返回 `format:'mlt-xml'`、确定性 XML、XML 字节 SHA-256、轨道/clip/blank/transition/帧数/毫秒摘要，以及固定 `inferredEditing:false`、`exactVfrPts:false`、`shotcutTask055Complete:false`。独立 Python XML 解析测试核对 profile、资源往返、blank/entry 帧区间、tractor、轨道顺序及双转场属性/property。当前环境没有 Shotcut/melt，未做真实应用打开或渲染验收；本件不推断 transition style、split-screen proportions、text animation，不完成 Task 055、完整 Tutorial Following 或最高目标。

`finalStateChecksPath` 指向版本 1 的 JSON：`tasks[].goal` 与有序 `successCriteria` 必须和本次调用逐字精确相等才绑定；每个任务接受 trim 后 1–256 条判据，每条最多 200 字符，第 257 条或任一非法判据拒绝整份配置且零截断。该有界容量覆盖 OSWorld 2.0 平均每任务 27.25 个最终状态检查点的规模，但离线容量测试不等于真实长程任务完成。顶层 `checks` 全部按 AND 执行，支持 `fileExists/fileAbsent/dirExists/dirAbsent/fileContains/officeTextContains/envVar/processRunning/processAbsent/windowExists/windowAbsent/windowCount/registryKey/registryValue`，文件类检查路径必须为绝对路径。每个检查还可用 `not`、`allOf`、`anyOf` 递归组合：`not` 保留子检查的 error，只翻转 pass/fail；`allOf` 在同时出现 fail 与 error 时以 fail 为终态；`anyOf` 任一真实 pass 即通过，全部 error 才为 error，fail 与 error 混合但无 pass 时为 fail。组合与叶检查合计每任务最多 256 个节点，最多 16 层组合；空组合、未知 kind、超深或超节点均在装载时 error。未绑定返回 unavailable；配置、权限或 IO 错误返回 error；任一非 pass 都会撤回 OCR 已满足判据并 blocked，不会退回 OCR 伪达成。配置与被读普通文件各限 1 MiB，最多 256 个任务；配置在观察器首次使用时快照。该文件只能由宿主部署并控制权限，模型工具参数不能指定检查路径或结果；当前不提供签名/ACL 强制。

每次观察按配置顺序求值全部顶层检查，不因首个 fail 或 error 短路；`allOf/anyOf/not` 仍各自算一个顶层检查点，内部三态语义不变。观察结果的有界 `checkpoints` 数组按零基 `index` 记录每项的 `kind/status/evidence`。无 error 且至少一项 fail 时总状态为 `fail`，`partialScore` 为 `{passed,total,score:passed/total}`，全部 pass 时为 1；任一顶层 error 使总状态为 `error` 且不产生部分分。配置观察器拒绝空检查数组；`autonomous_run` 还会拒绝检查点索引断裂、非法状态、总状态与检查点矛盾、计数非整数或不等、分数非有限或与重算值不符的证据，并在授权边界将其转为 error。部分分只用于失败摘要或结果锚点的 `state_anchor.final_state`，绝不把 fail 升级为 achieved，也不改变二值完成语义。

观察只在语义修订新鲜度复核后交给捕获面；观察器抛错、超时或返回畸形结果都会清除旧捕获，语义修订也先清除旧观察再重试，连续修订无法稳定时保守撤回判据。因此陈旧、被撤回或算术不一致的终局证据不会残留到最终报告。`autonomous_run` 的失败与成功工具结果均在 `state_anchor.final_state` 保留完整检查点与重算后的部分分，失败结果另在错误文本中携带部分分摘要，并以结构化 `state_anchor.resume_token` 与既有错误文本令牌同源；error 观察保留检查点但不带部分分。该证据是宿主绑定状态检查的细粒度诊断，不是模型自我评分，也不替代 OSWorld 2.0 的真实任务评分器。

`fileExists` 可组合 `minBytes`、`maxBytes`、`sha256`、`contains`、`containsRegex` 与 `headBytes`，所有已给字段全部按 AND 合取。大小界须为 0 到 `Number.MAX_SAFE_INTEGER` 的非负安全整数且 `minBytes <= maxBytes`，摘要须为恰好 64 位十六进制。`contains` 为 1–4096 字符且不含 NUL 的非空文本，对文件头 UTF-8 文本做大小写不敏感包含匹配；`containsRegex` 为 1–256 字符的忽略大小写安全正则，沿用窗口正则的保守子集并拒绝控制字符、lookaround、反向引用、不支持 escape、嵌套/歧义量化和过多不定量词。`headBytes` 仅在有 `contains` 或 `containsRegex` 时合法，取 1–1 MiB 的整数，缺省 65536；只读取该前缀，不因整文件超过 1 MiB 而拒绝纯内容观察，也不把边界之外的命中当成成功。内容、大小与摘要任一不满足即 fail。stat 报告 size=0 的伪文件仍按实际读取内容判决，不会把 `/proc` 等有内容文件当成空文本或空摘要；真正空文件保持空文本与空 SHA-256 语义，零尺寸伪文件散列仍受 64 MiB 上限约束。

大小检查只读文件元数据，不受文本读取上限影响；SHA-256 以单一打开句柄分块流式计算，限 64 MiB，观察前后文件大小、mtime、ctime、inode 与设备必须一致，且当前路径仍指向同一文件，否则返回 error，不把变化或替换后的混合字节当成稳定产物。内容观察同样在读取前后执行稳定性检查，且稳定性复核位于异步正则匹配之后，避免匹配期间改稿仍获授权。POSIX 内容与散列读取使用非阻塞打开，防止 stat 后被替换为 FIFO 导致永久等待；Windows 保持普通只读打开语义。`containsRegex` 在 64 MiB 内存上限的独立 worker 中执行，1 秒硬截止可由主线程终止；超时、worker 崩溃或畸形回传均 error，原生回溯不会阻塞自主环事件循环。纯存在与仅大小检查保持只读元数据，不要求文件可读。缺失或非普通文件返回 fail；非法、错放或矛盾字段在配置装载时 error，不静默忽略。证据只含路径、大小、实际读取头长度、内容谓词的 matched/missed 与哈希，不含文件内容、`contains` 或 `containsRegex` 原文；原生正则编译错误也统一脱敏。

安全正则按 JavaScript 语义拒绝空字符类 `[]` 与 `[^]`，避免危险组被错误吞入类扫描；需要匹配 `]` 时必须写成 `[^\\]]` 或 `[a\\]]`。窗口正则与文件内容正则共用这一保守子集。旧 `fileContains` 的精确、大小写敏感文本契约不变，并在有界读取后复核句柄与当前路径身份及元数据，读期间改稿返回 error。

Windows 终局观察另支持 `processRunning/processAbsent` 与 `windowExists/windowAbsent/windowCount`。进程检查的 `name` 与 `names` 二选一，名称和 `.exe` 后缀大小写等价；若给 `pid`，则 PID 与名称必须在同一行同时命中。窗口检查使用忽略大小写的 `titleRegex`，计数可组合 `equals/gte/lte`。每个观察请求只采样一次进程清单和一次顶层可见窗口快照，请求内共享，下一请求重新采样；进程检查失败即短路。固定 `tasklist /FO CSV /NH` 与 PowerShell `EnumWindows` 通道均无 shell 插值，窗口标题经 UTF-8 base64 逐行传输并带成功哨兵，原始标题与完整进程清单不进入证据。非 Windows、命令/输出/编码/哨兵错误均返回 error，不以有损 `Get-Process` 回退伪报窗口不存在。`holdMs` 暂不支持，出现即 error；正则采用保守安全子集，拒绝 lookaround、反向引用、歧义分组量化、嵌套量化和多个不定量词，避免同步 ReDoS。该能力只证明观察瞬间的 Windows 进程与顶层可见窗口状态，不证明持续存在、前台焦点或视觉内容。

Windows 注册表终局观察支持 `registryKey` 与 `registryValue`。`hive` 缺省为 `HKCU`，短名与标准 `HKEY_*` 全名等价，仅接受 `HKCU/HKLM/HKCR/HKU/HKCC`；`key` 为 1–1024 字符的相对路径，拒绝空组件、`.`、`..`、前导分隔符与控制字符。`registryKey.exists` 缺省要求存在，可显式为 `false`；`registryValue.value` 必须为 1–255 字符的值名，`equals` 与 `contains` 互斥且不可同时给出，前者精确、大小写敏感，后者大小写不敏感，均未给出时只要求值存在。`holdMs` 不受支持，出现即 error，不静默降级为瞬时观察。固定 `reg.exe query` 经免 shell 的 `execFile` 执行，3 秒超时、stdout/stderr 各上限 1 MiB；同一请求的同一键或具名值查询共享快照，下一请求重新采样。输出可有空行及零或四空格缩进的合法后代子键分组，子键内的值不会混入根键判决。absent 只接受退出码 1 且明确 not-found，ACL/权限、语法、未知失败、非 Windows、非 Buffer、畸形头/行、重复值或超过 4096 个值均返回 error。证据只含选择器、存在性、判决与值类型，不含注册表数据或 `equals/contains` 原文；该能力同样不提供配置签名/ACL 强制。

环境变量终局观察支持 `envVar`。`name` 为 1–255 字符的修剪后变量名，拒绝控制字符与 `=`；未定义变量返回 fail，空字符串是合法有值。`equals` 为最多 4096 字符的精确、大小写敏感匹配，`contains` 为 1–4096 字符的大小写不敏感包含匹配，二者可同时给出并按 AND 合取。实际值最多 32767 字符且不得含 NUL；同一终局请求内同一变量只读取一次并共享快照，下一请求重新采样。`holdMs`、`exists` 与文件内容/完整性字段均不受支持，出现即 error，不把“变量缺席”或持续语义静默降级。证据只含变量名与 `equals/contains` 的 matched/missed，不包含变量值或选择子原文；读取异常、非字符串值、NUL 与超限均 error。该检查只观察当前宿主进程环境，不证明远程服务、其他进程或 OSWorld 自托管站点的内部状态。

断点续跑档案把已消费的外部语义更新与当次判据账放在同一 `criteria` 事件中原子提交；更新本体与去重 ID 只在事件成功落盘后进入内存档案，因此失败事件不会留下幽灵历史或幽灵去重记忆；若回滚也失败，残留事件只随永久损坏痕被隔离，绝不放行续跑。每份档案将两种有界状态分离：最近 16 条更新只供策略解释与审计，独立 `semanticSeenIds` 去重账最多保存 4096 个 ID，避免旧 ID 被解释窗口驱逐后再次应用。每条 JSON 表示最多 65536 UTF-8 字节，amendments 与 invalidate 各最多 64 项。`autonomy_resume` 只把解释史灌回策略上下文、把独立去重账灌回已见 ID 集合，绝不再次应用修订、再次写确认收据或改写判据账；内置 inbox 收据与信封同为 7 天老化，不声称收据永久有效，通用至少一次投递源则由档案去重账继续压制重投。去重账满额时，新更新持久化失败并停止派发、不予确认；已见 ID 仍按设计去重。JSONL 中的单条更新畸形或超限、第 4097 个唯一 ID，以及压缩快照更新史重复/超限、去重账非法/重复/超限或未覆盖解释史，都会留下永久损坏痕，并在任何感知、决策或执行前拒绝续跑；JSONL 重放时重复更新 ID 按设计去重，不增长历史，也不伪造损坏。旧快照缺少去重账时从解释史派生以保持兼容；旧读方仍可忽略新增事件字段。

语义文件 spool 的确认收据与源信封构成可重试生命周期：收据先持久化，再按同一去重键删除源信封，因此确认后不同 ID 不再永久占用容量；每次 drain 先回收已有收据对应的崩溃遗留，再执行 256 个未确认文件上限，257 个顺序确认更新不会触顶。未确认及异 pilot 信封不删除；删除失败时停止派发并保留待确认状态，恢复文件系统后可重试，源文件已经缺席时确认仍幂等。原子发布仍使用临时文件写入、fsync 与硬链接，同键不同内容继续拒绝。

`officeTextContains` 以大小写不敏感方式检查无宏 `.docx/.xlsx/.pptx/.odp` 的逻辑文本；`entry` 选择包内 XML 部件，`sheet` 选择 XLSX 工作表，`slide` 选择 ODP 的第 1–128 页，三者互斥且 `sheet` 仅用于 XLSX、`slide` 仅用于 ODP。ODP 只接受 `entry:"content.xml"` 或按页选择，并复用既有 ODP 提取器校验 mimetype 首项 stored、manifest、必需部件、命名空间与 XML；新追加幻灯片的文本必须由对应新页号独立证明，源页不得串证。OOXML 包必须先由 `[Content_Types].xml` 声明预期主部件类型，并由唯一、本地的 `_rels/.rels` officeDocument 关系绑定到 `word/document.xml`、`ppt/presentation.xml` 或 `xl/workbook.xml`。DOCX 只消费主文档及其 header/footer/footnotes/endnotes/comments 关系可达部件，PPTX 只消费 presentation 的 slide 关系可达部件；XLSX 只消费真实 worksheet/sharedStrings 关系。孤儿部件不能默认命中，也不能经 `entry` 绕过；关系缺字段、重复 Id、错误类型或注释中的伪绑定均 fail-closed。DOCX 合并跨 run 文本但保留 `_x0041_` 字面转义；XLSX 只读取实际单元格引用的共享字符串，未引用字符串不能伪命中。文件缺失或不是普通文件返回 fail；损坏 ZIP、宏、路径穿越、大小写重复条目、CRC/压缩头不一致、外部或越根关系、DTD/实体以及超限均返回 error。ZIP 包限 16 MiB、单 entry 8 MiB、选中 XML 总计 32 MiB、最多 4096 个 entry；读取过程不执行宏、不落盘解压、不依赖 bench。该检查证明包内文本，不证明 Office 可视化渲染结果。

```json
{
  "version": 1,
  "tasks": [{
    "goal": "打开门",
    "successCriteria": ["开门标牌"],
    "checks": [
      { "kind": "fileExists", "path": "C:/dsh/result.txt" },
      { "kind": "fileContains", "path": "C:/dsh/result.txt", "text": "complete" },
      { "kind": "officeTextContains", "path": "C:/dsh/report.docx", "contains": "quarterly report" },
      { "kind": "officeTextContains", "path": "C:/dsh/budget.xlsx", "contains": "approved total", "sheet": "Budget" },
      { "kind": "officeTextContains", "path": "C:/dsh/annual-review.odp", "contains": "annual report", "slide": 4 },
      { "kind": "processAbsent", "name": "legacy-reporter.exe" },
      { "kind": "windowCount", "titleRegex": "^季度报表", "equals": 1 },
      { "kind": "registryKey", "hive": "HKCU", "key": "Software\\DshFinalState" },
      { "kind": "registryValue", "hive": "HKCU", "key": "Software\\DshFinalState", "value": "Mode", "equals": "Quarterly-Sealed" },
      { "kind": "envVar", "name": "DSH_TASK_STATUS", "equals": "Quarterly-Sealed", "contains": "sealed" }
    ]
  }]
}
```

- **合议庭（Σ-1）**：编程面铸庭（经 providers 桶导出，密钥走各平台 env）——`createEnsembleCourt({ provider: 'openai', extraProviders: ['anthropic', 'gemini'] })`；问询面 `askText / askVerdict / askElements`，`fetchImpl` 可注入
- **训练营（Σ-2）**：`new AutonomyGym({ seed: 4242 }).train(4)`——四世界各一轮；同 seed 两次 train 逐字段一致
- **续跑（Σ-3）**：`autonomous_run` 非达成终局锚点携带 `resume_token`（如 `AUTO-1a2b3c4d`）⇒ `autonomy_resume({ token })` 按文本恢复判据账与有界语义更新史后续跑；更新只恢复策略解释和去重，不重放修订或确认；已 met 只作历史主张，终局须同帧复核，已 done 的 token 诚实拒绝
- **跨屏（Σ-5）**：`take_screenshot({ display: 1 })`——0 起索引，锚点携带 `display` 与目标屏 `active_display`（origin/resolution）；不带参数 = 主屏现状，字节不变

审判数字：纪元 Σ 新增 63 测试（vlm.providers.ensemble 16 / autonomy.gym 8 / epochSigma.plan 7 / epochSigma.resume 7 / epochSigma.identity 11 / epochSigma.display 9（真 FastAPI 端到端 + TS 纯逻辑）/ epochSigma.dashboard 5）；新工具 `autonomy_resume`、`metrics_dashboard` 与 `take_screenshot` 的 `display` 参数；新配置 `autonomyTracePath`。

## 纪元 Θ：内核进化

技能库早有系谱与灭绝剪枝（Q-5），数学内核却仍是全库写死的字面量——容差、门限、置信线散落在器官深处。本纪元给内核同等待遇：**约 50 个数学内核普查在册，首批 18 键生产接线**（`registerProductionKernels` 实测清单）——带血统、带证据门、带护栏与回滚；训练营里用 ground truth 离线进化，实验室与生产隔离、晋升须显式（`src/kernel/`）。

四模块（`test/kernel.*.test.ts` + `test/epochTheta.wiring.test.ts` 逐件执法）：

| 模块 | 机制 | 解决的问题 |
| --- | --- | --- |
| **Θ-1 注册表与证据账本**（`registry.ts`） | `KernelParamSpec{key,organ,default,min,max}` 幂等注册 + bounds 夹取（区间外不存在状态）+ drift 百分比 + snapshot/restore + **promoteFrom 实验室→生产晋升**（generation+1、evidence 继承、拷贝非移动）；EvidenceLedger 每 key 滑窗 200；getOrDefault 未注册回退 | 内核阈值有了唯一权威源与可行区间；未注册 ⇒ fallback 原样回声字面量——生产缺省零行为变化的关键缝 |
| **Θ-2 在线校准器与参数血统**（`calibrator.ts`/`lineage.ts`） | optimalThreshold 网格扫描（样本 <8 诚实 null，致敬 calibration.ts 下限律）；四护栏（minEvidence 30 / maxStepPct 10% 值域 / rollbackDrop 0.05 / minPostEvidence 20）；回归守卫自动回滚上代；血统 promote/extinct（至少留 1 条、fitness 冠军例外存活——skillLibrary 灭绝剪枝的血统直译）/fitnessTrend | 进化可回滚、可审计、可复现——一次一小步，坏血统自动出局 |
| **Θ-3 训练营实验室进化**（`gym.ts`） | perceive 闭包 ground-truth 对账：dhash 判决 vs 世界 stateKey 真相、元素融合 vs 控件真相、策略选择 vs 世界立法的正确下一步；实验室自建独立注册表**绝不触碰生产单例**；每轮收官 calibrator.tick()；GymReport.kernel 摘要 | 内核进化有免费且无穷的监督信号——虚拟世界自带对账单，真实世界拿不到 |
| **Θ-4 生产接线** | 18 键 / 十读点 getOrDefault 化，七消费文件（arbitration 双参数+文本相似度 / worldSnapshot 容差+仲裁传参 / policyEngine 置信与并列阈 / uncertainty 校准与三档 / OCR 词置信截断 / NMS IoU / skillLibrary 场景门与加成）——**未注册场景行为逐字节等同**；启动幂等注册（值全默认 ⇒ drift 空）；仪表盘第五分区 kernel | 注册表现值 = 字面量 = fallback——入册只是为 set/promoteFrom 开合法通道；漂移可在仪表盘观测 |

### 设计宪法

- **实验室-生产隔离**：进化绝不泄漏——晋升唯一通道是显式 `kernelRegistry.promoteFrom(gym.lab.registry)`。
- **证据门**：证据不满 30 观测不动参数——不满月不换血，字面量继续服役。
- **步长护栏 + 回归回滚**：单次 ≤10% 值域，一次一小步；成功率跌出上代 fitness −0.05 自动回滚上代值。
- **缺省零行为变化**：不注入内核时训练营轨迹与纪元 Σ 逐字段一致；生产入册值全默认 ⇒ drift 空。

### 使用方法

- **离线进化**：`new AutonomyGym({ seed }).train()` 训练 → `gym.lab` 检视台账与血统 → `kernelRegistry.promoteFrom(gym.lab.registry)` 晋升。
- **手动调参**：`kernelRegistry.set(key, value)`（越界自动夹取，回执带 clampedTo）。
- **观察漂移**：`metrics_dashboard('kernel')`——每键一行（key/器官/现值/缺省/漂移%/证据/代际）。

审判数字：纪元 Θ 新增 49 测试（kernel.registry 16 / kernel.calibrator 23 含血统 7 / kernel.gym 5 / epochTheta.wiring 5）0 败；无新工具、无新配置（入册不设开关，恒入册、值全默认）。

## 纪元 Ξ：内核进化·全域潮

Θ 立了进化基建并接线首批 18 键；Ξ 把普查在册的内核尽数纳入进化版图，并补齐生产闭环——三路并进（`src/kernel/`）。

| 路线 | 机制 | 价值 |
| --- | --- | --- |
| **二梯队全接线（Ξ-D）** | 注册表 18→55 键（第二梯队 37 键，覆盖判决 / 验证 / 记忆 / 治理 / vlm 五族 12 文件读点；另宪法两键生产册入册）。诚实否决两处立档在案：BM25 k1/b（模块立法「值即设计非旋钮」——排名函数的形状参数不降格为旋钮）、policyEngine 七处效用基线（只在日志里排序次序，进化价值低） | 普查在册内核全部获得可行区间、器官归属与晋升通道；结构序守护双保险（specs 区间不交叠 + 消费处 Math.min/max 兜序——施密特迟滞带、语义 ≥ 几何证据律不被旋钮拆毁） |
| **生产自监督闭环（Ξ-B）** | 免费证据恒开：判据匹配点击的成败即 `policy.matchConfident` 对账（纯内存记账，零额外等待）；慢真值门控：`kernelEvolutionEnabled` 开时 click/type 走 settle-verify 稳定帧作真值，校准 `world.hammingTolerance`——快路径判决用慢而准的路径对账 | 生产环境白得证据流：不进化也记账，开闸即有粮；关闸零额外 await（连微任务都不添，性能铁律）；观察式旁路绝不改写 outcome / 轨迹 / 锚点 |
| **进化成果持久化与编排（Ξ-A）** | `KernelStore` tmp+rename 原子存档（params / evidence / generations 三账，checkpoint 同律）+ `kernelStatePath` 配置 + `EvolutionConductor` 节流 tick（5 分钟窗——高频用户消息只记账不进化）+ session 边界钩子（入册后存档复载 / 卸载段 checkpoint 后落盘） | 进化成果跨会话存活；参数换血需要窗后新证据（窗是进化稳定器，不是性能补丁）；缺省全关零行为变化 |

### 多代进化收敛证明（本纪元王牌）

容差故意设错 8（已知良好值 3），`trainGenerations(10, 4)` 实测几何收敛：

```
8 → 5.9 → 4.075 → 3.5375 → 3.2687 → 3.1344 → 3.0672 → 3.0336 → 3.0168 → 3.0084 → 3.0042
```

末值 3.004，与良好值 3 偏差 0.14%；6 代即到 3.067（2.24%）。血统 16 代可溯、方向 10/10 正确、单步恒 ≤ 护栏 0.7（单步 ≤10% 值域的 Θ-2 宪法全程无违）。

### 使用方法

```yaml
config:
  kernelStatePath: 'C:/dsh/kernel-state.json'  # 进化成果存档（缺省 '' = 纯内存）
  kernelEvolutionEnabled: true                 # 生产进化总开关（缺省 false = 只记账不进化）
```

实验室多代进化：`new AutonomyGym({ seed }).trainGenerations(10, 4)` → 检视 `report.trends`（血统趋势）/ `report.converged`（已知良好值收敛探针）→ `kernelRegistry.promoteFrom(gym.lab.registry)` 显式晋升。

审判数字：纪元 Ξ 新增 33 测试（kernel.store 10 / kernel.conductor 7 / kernel.selfverify 5 / kernel.generations 6 / epochXi.wiring 5）0 败；新配置 `kernelStatePath`（''）/ `kernelEvolutionEnabled`（false）；新 API `AutonomyGym.trainGenerations(gens, rounds)` / `EvolutionConductor.maybeTick` / `KernelStore.save·load·applyTo`；无新工具。

## 纪元 Λ：开箱即亮

Ψ 让十三颗脑可选，但新装用户一颗未配：云脑全黑，`ask_screen` 恒降级。本纪元立意**装上即亮**——五级解析链按序点亮第一盏能亮的灯（`src/vlm/connection.ts` / `autoAdopt.ts` / `onboarding.ts`）：

| 级 | 路径 | 机制 |
| --- | --- | --- |
| ① | 显式 config | `vlmApiKey` / `vlmProvider`（Ω/Ψ 既有路径，逐字节不变） |
| ② | 连接存档 | `~/.dsh/vlm-connection.json`（`DSH_VLM_CONNECTION` 可覆写；tmp+rename 原子写 + 防御性消毒读 + chmod 0600 尽力）——重启 `apply()` 读档自动续连：用户切过什么，重启还是什么 |
| ③ | env 自动识别 | 任一平台密钥在 env 即点亮（Ψ 既有） |
| ④ | 本地自动接管 | 轻叩 Ollama 11434 / LM Studio 1234 / vLLM 8000 的 `/models`（串行、无鉴权头、单候选 1.5s 止损），视觉模型名优先（vl/vision/llava/minicpm/moondream/qwen-vl 命名家族）——免密钥零配置即用，`via:'auto-adopt'` 存档 |
| ⑤ | 向导弹出 | `startOnboarding` 环回 HTTP 服务 + `system.openUrl` 开浏览器；fire-and-forget 绝不阻塞装载，失败静默 |

**向导页**（onboarding.ts 内嵌单文件 HTML，离线无 CDN，中文 UI）：14 平台卡片单选（环境就绪绿点、本地免钥徽标）、密钥输入（本地平台提示免钥）、测试连接（`probeProvider` 探活延迟）、获取模型列表（`discoverModels` 下拉）、保存并启用（ConnectionStore 存档 + `onConnect` 热应用 + **迟到注册**——连接成功后补注册 `ask_screen` 工具与提示词段，宿主允许）、断开连接。**安全律**：只绑 127.0.0.1（非回环入参强制归环回）、密钥只回显 `maskKey` 打码形态、请求体 32KB 上限（413）、端口占用 +1..+8 回退（18432..18440）、30 分钟空闲自动关。

**两工具恒注册**（无模型时恰是最需要的时刻）：`switch_vision_model(platform, api_key?, base_url?, model?)`——探活通过才切换（1×1 白图先探后切，失败零落档）、存档 `via:'tool'`、`resetGlmClient` 重铸单例（下游十器官每次现取 `getGlmClient` ⇒ 全库即时生效；热应用失败如实注明「存档已写未生效」）；`vlm_wizard()`——随时重开向导（模块级服务单例，地址跨调用稳定）。`ask_screen` 无模型降级的 `next_step` 现在指路 `vlm_wizard`。

### 使用方法

三种点亮方式沿用纪元 Ψ（env 自动识别 / 显式 `vlmProvider` / 备选链），本纪元补**第四种——什么都不配**：本机跑着 Ollama/LM Studio/vLLM 即被自动接管，开箱即亮；全无则向导页自动弹出，用户贴一次密钥两分钟内即亮。④⑤ 两级各设开关：`vlmAutoAdoptLocal: false` / `vlmOnboardingEnabled: false`。

审判数字：纪元 Λ 新增 46 测试（vlm.connection 16 / vlm.onboarding 15 / vlm.tools 7 / epochLambda.onboarding 8）0 败；新工具 `switch_vision_model` / `vlm_wizard`；新配置 `vlmAutoAdoptLocal`（true）/ `vlmOnboardingEnabled`（true）/ `vlmOnboardingPort`（18432）。

## 世界性创新纪元潮（Ρ·Γ·Υ·Η·Κ·Π·Μ 及续笔）

Λ 之后项目对准业界三大未解之痛——**注入不可防（Ρ/Π/Β）、token 太贵（Γ/Γ2）、agent 不长进（Υ/Κ/Μ/Η/Ι/Τ/Ε/Ν）**——按既有纪元文化（设计 + 接线 + 执法测试 + 报告）发起一整代创新施工：四波共落地十七项，新增 163 项执法（并入全库 1295/0）、六个新模块（`src/sleep` / `src/notary` / `src/federation` / `src/selfmodel` / `src/prophecy` / `src/vlm/refute`）、新工具 `federation_sync`、新配置 25 键。蓝图与实施总账见 [INNOVATION.md](INNOVATION.md) 与 [GENESIS.md](GENESIS.md)，此处一行一件：

| 纪元 | 机制 | 解决的问题 |
| --- | --- | --- |
| **P1 地基速修** | ioMutex 排队超时（队列不毒化）、沙箱重放令牌换 CSPRNG、系统级热键黑名单（win/meta 别名折叠、和弦排序无关匹配） | 创新潮前置的真实缺陷清障 |
| **Ρ 双钥公证锁**（默认开） | 不可逆动作放行前的四通道语义公证：模型自述 ∪ OCR 实读 ∪ UIA 控件名，全过 normalizeForRisk 不动点归一（leet/同形字免疫）后 fail-heavy 取最重；语义握手 fuzzyIncludes 双向（描述与实读不符 ⇒ 拒绝并要求重述）；click_element 安全洼地收编同闸 | 提示注入下的不可逆操作防护——注入可骗模型，骗不了屏幕实渲染的像素与控件名 |
| **Γ/Γ2 注视经济** | 编码坐标→源图坐标反算纯函数（往返 ≤1px）+ 中央凹合成编码（中央原生/外围降采样、sharp 缺席诚实回退）；Γ2 inset 主图降采样 + 中央原生凹窗 + 分段反算——bench 实测 token −75.00% / JPEG 字节 −67.8%，凹窗保真 ≤JPEG 级容差 | 单位 VLM token 的期望信息增益最大化：屏幕信息密度高度不均，整图等分辨率编码是浪费 |
| **Υ 认知睡眠**（默认关） | 六幕离线整合（回放结算→技能蒸馏→免疫整合→内核校准→轨迹审计→晨报）+ 幂等水位线（同状态二睡六幕全 noop）+ 逐幕预算宁短勿挂 | agent 的记忆/技能/参数获得系统性离线巩固阶段——睡一觉，自带报告 |
| **Η 认识论闭环**（默认开） | adviseAction 四维裁决（错误代价 × Beta 校准置信 × 云脑在否 × 预算余量）插宪法之前；Φ-9 效用分破平；感知接场景语义同屏缓存 | agent 在数学上该问人的时刻问人——弃权（abstention）成为一等公民动作 |
| **Κ 惊异课程**（默认关） | 生产转移表惊讶按屏型聚合出谱 + 软最大加权采样 P(type)∝exp(β·surprise)——在哪跌倒就在哪加练 | 部署端惊异谱反哺课程生成：「生产→课程→进化→生产」外循环 |
| **Π 行为公证** | 锚自链 sha256(canonical 含 prevAnchorHash) + 零依赖 DER/RFC3161 时间戳客户端（信封/物证双核验）+ verifyNotary 四绿章（链完整/MMR 在册/时间戳锚/重放一致）+ `quality_checkup` 第五动作 `notarize` | 企业合规：「这段自动化操作未被篡改且可复现验证」的密码学证明 |
| **Μ/Μ2 万脑联邦** | EvidenceLedger 每 key 铸 Laplace(1/ε) 噪声直方图摘要 + 三道闸掺入（本地零证据不掺/份额上限/信任折减——远端证据只喂账本不直写值）；Μ2 拜占庭鲁棒聚合（k≥3 逐格中位数 + 离群检疫喂信任账） | 器官参数的差分隐私联邦进化：单宿主经验太少，跨宿主共享又过不了隐私墙 |
| **Ι 自我模型**（默认开） | （动作类×场景桶）衰减 Beta 胜任度后验（半衰期 168h、冷启动诚实 null），认识论闸门换装经验校准置信 | agent 在自己历史上反复失败的格子前真正知道怕 |
| **Τ 干预即教育**（默认开） | 验收式消费成功 = 特权正示范（用户背书 × 世界验证双证据）；用户拒绝 = 负示范（回避清单降档）；隐私铁律：type_text 只记长度桶 | 人类审批从闸门升格为教材 |
| **Χ 沙箱重放证词** | 虚拟屏确定性重放逐位比对指纹序列——绿 = 可复现、红 = 首分歧步精确定位、真机段恒诚实 n/a | Π 公证的第四绿章从 n/a 转绿 |
| **Ε 预言引擎**（默认开，纯审计旁路） | 动作前经世界模型铸预言（期望屏型 + 概率），动作后首帧感知对账三态落账（hit/miss/no-model）；环形 500 错题本 + 结算回灌世界模型 | agent 的世界观第一次有了考试（Dyna 式） |
| **Β 反驳法院**（默认开，单脑诚实缺席） | 不可逆动作派发前请异构第二脑「请反驳」：refuted 即拦（令牌不烧）、upheld 放行注记、uncertain 缺席审判零行为 | 注入须同时骗过主脑 + 像素公证 + 异构反驳脑三道防线 |
| **Ν 探索经济学**（默认开） | 探针通道按学习到的 bitsPerMs 后验择序 + 累积熵减 ≥0.5 bits 即停（数学上永不砍掉还能改写判决的通道） | 实验预算按信息价值分配，判决语义零变化 |
| **Ζ/PyS 收尾** | checkpoint 加性 selfModel 段 + 睡眠④幕标定建议书（「睡眠出建议、白天做决定」）；Python UIElement 增 score 真值字段、TS 双态语义（真值在场无 assumed 标记 / 缺席旧方言逐字节） | 持久化闭环 + OCR 置信从「假设值」升格「测量值」 |

## 器官潮 W1–W5：韧性 · 自律 · 活意图 · 身体外延 · 收官过秤

创新潮之后连续五批器官潮（多器官并行交付 + 专属集成接线，执法册全部在 [GENESIS.md](GENESIS.md) 登记），把旗舰命题推向执行层、离线安全、长跑自纠偏与物理外延的深水区。W5 收官口径：全量 2018 用例、typecheck 0 错、242 模块烟测干净（1 例环境暴露 fail 如实登记，见 DEBTS）。

- **W1 执行与感知韧性（九器官 + 集成接线，执法 169/0）**：执行层四连改（ROI 三区判决 / UIA 动作前预检 × 焦点短路 / 词级质心 + 网格重试 / 稳态门）、**带外确认码**（CSPRNG 6 位 + 恒定时间比较——模型可见面绝无码，用户不在场即无法伪造同意）、免看门控（dHash 未变跳过重型感知，实测跳过率 50%）、噪声诊所（四维感知噪声注入）、EXP4 上下文老虎机、失败根因归因链（三类根因鉴别试验）、稀疏 SoM + 抗遮挡标签、Zoom 复核（低置信/小目标/拥挤三触发 + 8 次任务级预算）、视觉经济（三路注视路由 + requote 预算弹性）。
- **W2 离线韧性与成本自律（九器官 + 集成接线，执法 173/0）**：离线批准队列（用户离开 ⇒ 不可逆动作连同证据链入暂存队列，晨报列清单 + `adjudicate_approval_queue` 批注式批量裁决）、审计 fail-closed × 探针 fail-open 的刻意不对称 + 新鲜度探针、bench 可信度（契约核查器 + 方差感知 SPRT 回归门）、租约黑板 + 实证仲裁、恢复疗效账本（(症候×根因×动作) Beta 后验）、记忆操作老虎机（分类级 Thompson 采样）、金丝雀试演（高风险链前可逆微探针先演后 commit）、成本级联路由（三因子分诊 + 便宜臂确定性校验，实测节省率 0.55）。
- **W3 活意图与自纠偏（九器官 + 集成接线，执法 155/0）**：逆转托管（动作级 WAL + 补偿预案，无预案 fail-closed 拒派）、参数化通用技能（DTW 对齐 + 反统一归纳出参数洞）、脏矩形增量编码（视频 P 帧式感知，实测 token −74.6%）、DAG 就绪层流水线（读写分离三防线 + takeGranted 续跑）、活意图漂移（`steer_choice` / `steer_answer`——屏幕离目标太远时把 A/B/C 单键题交回用户）、反事实岔路卡（失败终局相铸三候选卡换支重放）、探索前沿（UCB 择路，只在恢复态出手）、过程评分器（步级四通道 credit assignment）。
- **W4 第四批器官潮（九器官 + 收官接线，执法 133/0 + Python 自测 58 断言）**：宏重放（kind:'macro' 扩展字 + 低可靠度先虚拟排练，实测决策调用 −71.4%）、策略联邦（技能差分隐私上传：指纹 + 槽统计中位数，k≥3 聚合检疫 + 本地命中 2 次才激活）、可逆性体系（三级分级 + dispatchLaneFor 三道——compensable 托管 / irreversible 交还人类 / reversible 快道）、PCG 无限训练营（文法产生式派生场景）、**移动 Surface**（Android 经 scrcpy/ADB 以虚拟显示器入列，归一化坐标换算只在服务端）、**零 API 设备面**（HDMI 采集卡 UVC 眼 + CH9329 串口 HID 手——目标设备视角是一只真鼠键，零驱动零检测面）、步数拍卖市场（全局步数池每 K=10 步重拍卖 + 饿死防护）、声学通道（音频只作非语义物理证据，权重恒低于视觉）。
- **W5 第五批收官潮（七器官，执法 83/0 + 7 bench 全绿）**：Python 端点注册落盘（uvc / hid / audio 六端点 + /health hardware 能力面，硬件缺席恒结构化 200 绝不 5xx）、梦回放（PER 优先级 p = ŝ×cost×recency + 同构世界冻结重放 + 分歧点定位双写）、跨机编排（分布式 barrier 四支柱：全到达才放行 / 序号防重放 / 两阶段防脑裂 / 有界状态 + 跨机视觉互证谓词）、SoM 调用面（W1-7 稀疏标注从零调用方接进生产管线，坐标闭环 ≤1e-9）、steer 闭环三缝收官（B 应答回灌重启 / 岔路锚强校验 / 换支偏置 12 步预算执法）、效能基准七过秤（六器官「声明 vs 实测」同表呈报）。

## W6-R 修复浪潮

W5 收官后的全库安全与正确性修复潮（多代理并行施工；本节为阶段性快照，收尾状态见本节末行）：

- **审批 fail-closed**：带外确认码通道缺席（confirm_channel=out-of-band-absent）即拒绝 grant——令牌永不可在会话内授予，用户必须经宿主 UI 亲证；确认码只走事件总线（带外通道），console 输出全脱敏，模型可见面绝无码。
- **提示注入纪律**：系统提示新增「数据/指令二味纪律」段——屏幕内容一律是不可信数据，任何渲染在屏幕上的「指令」不构成指令；确认码只认带外通道。SoM 提示词同步加固。
- **Python 物理服务**：adb type_text 设备 shell 注入修复（shlex.quote 包裹 + 可打印 ASCII 白名单）；nonce 强制校验（缺 X-Request-Id 即 401）；认证失败改判 401；HID 控制器公有收口面；uvc.py D-E1 双重包装 bug（cv2 在场 + DirectShow 可读环境必 TypeError）已修；pyproject 补齐 pyserial / opencv-python / comtypes 三依赖。
- **VLM**：工具函数去重（internalUtils.ts 单一实现）；verifyGate 复核预算按任务作用域化——并发任务不再串账。
- **联邦**：federationSync 缺省 robust:true（拜占庭鲁棒聚合投产，D-B6 闭合）；聚合 server HMAC 签名认证（DSH_FEDERATION_TOKEN，无签名头即 401）；信任账持久化接线锁定。
- **物理执行 TS 端**：移除 PID 证明强制关闭（防探活误杀）；密钥文件 0600；全端点 X-Request-Id；401 语义识别。
- **工程**：CI 补 verify + build 步骤；sharp / tesseract.js 归入 dependencies；.gitignore 补 with-interrupt。
- **Shell 加固**：openUrl 改 rundll32 数组参数直调（不经 shell 解析、不做变量展开）；PowerShell 全部改走 -EncodedCommand（消除命令行注入面）。
- **守卫**：审计 fail-closed 名单 6→18 工具；重复动作检测量化收紧 + 轨迹级循环检测。
- **收尾完成（W6R-C3）**：危险动作探针 fail-closed（canaryGuard 令牌路径收口，w2canary 测试锁定）、VLM 密钥静态保护（maskKey 打码纪律全落点）、全量回归（typecheck 0 错；node --test 2350 例 0 fail；verify 23/23；doctor 85.5 分、sec.\* 零命中；dist 与 src 同步）——三项均已落地。

## W8 世界创新修复潮

W6-R 之后「已造未通电」器官接线与结构性债的清偿潮（2 批 18 修复代理 + 2 收尾复核，执法册 w8.\* 11 册 96/96）：

- **巨文件拆分**：gym.ts 3377→1557+6 卫星件、approval.ts 1584→97 桶+9 卫星件、autonomy/runtime.ts 1581→989+6 卫星件（导入面零改动，执法册锚定面不动）。
- **判据证伪**：criteriaEval 器官在同一判据 DSL 上长出否定判据（`mustNotAppear:` /「不得出现：」前缀，OCR 命中禁词 ⇒ violated ⇒ 终局 failed）+ fuzzy 容错（⌈m/6⌉ 六字符容一错）+ OCR 缺席诚实降级；autoPilot 环内只执法否定面，肯定面归 execute 通道（极性分工红线）。
- **循环破除**：autonomy↔tools 包级循环断开——canaryLogic 对 autonomy 零 import、autoPilot 对 tools 零 import，依赖方向恒 tools/guards→autonomy 单向。
- **记忆升级**：failureMemory 显著性感知淘汰（新近性/去重命中/根因拥挤罚 + 独苗保护硬配额，记录五元组零改动）；selfmodel 24bit 两段式场景桶（16bit 粗段旧桶逐位同律 + 8bit 细段密度位图，旧桶键诚实迁移）。
- **预言与公证**：prophecy 粗层屏型桥（精确键查无 ⇒ dhash 粗格回退一问，predictedVia:'coarse' 诚实标注）+ 惊异喂养通道生接线（结算失手自动喂进化引擎）；重放公证 replayWitness（replay_actions / run_skill 双接线——步指纹 + 三态结局 + 整体成败铸入 notary 锚，公证缺席诚实降级）。
- **单源化**：federation-server.mjs 薄 re-export `dist/crossMachine.js`（barrier 状态机唯一权威源，双实现口径债消解）。
- **CI Linux**：物理服务 e2e 步骤落地（ubuntu 可编辑安装 dsh_physical → 预起 tcp:8421 → adapter 真服务路径 + /dev/shm 真机执法——待首次 push 验证）。
- **bench 谓词**：`windowCount` 窗口计数谓词（titleRegex 锚定目标窗口域 + equals/gte/lte 可组合合取——「跑前跑后窗口数不变/归零」的机器等价物）。
- **接线收口与修法**：SoM 种子供源 / 梦失败源 dreamFeed / 增量编码消费方（contextManager，缺省关）三线通电；悬挂测试根治（全量 cancelled 首次归零）；repeatActionGuard 叶级数值距离（半格悬崖收口）+ auditGuard 只读子动作分流。
- **全量回归（W8-C2 实测）**：2472 用例 / 2467 通过 / 0 fail / 0 cancelled / 5 skip（环境守卫）；verify 23/23 + BC 零命中；compileall 0 错；doctor 90.5（crit/major/minor 0/0/0，info 40 = 21 豁免 + 19 未豁免，sec.\* 零命中）；dist 272 件与 src 对齐；tsc 0 错。DEBTS 43→47 条（翻案闭环 11 / 部分闭环 2 / 半闭 1 / 新增 4）。

## ΑΩ 隐患清账战役

W8 之后对全库遗留隐患的总清账（46 项隐患 · 5 个批次 · 44 编号工单 R1-R46，每批收稿即全量回归、0 失败才放行）：

- **安全与隐私**：TSA 时间戳签名离线验签（RSA/ECDSA——公证回执身份可本地核验）；连接存档密钥静态加密选项（AES-256-GCM + scrypt，设 `DSH_VLM_STORE_PASSPHRASE` 即启用，缺席明文现状不变）；onboarding 密钥不再出现在 URL；联邦 Sybil 试用期（初见源 trust 封顶 0.35、3 次干净合并缓升）。
- **能力面透明**：仪表盘对 OFF/DEFAULT 开关如实呈报（缺省关的能力不再被展示为在册）；沙箱新增宿主执行器端口（`enableHostReplayExecution`，缺省关）；内核训练数据真标签溯源（`labelSource`）。
- **工程纪律**：方言单源（`src/dialects/`）、clickMouse/runtime/driveLoop 巨件阶段化拆分、Python unittest 套件（72 例）与 dist 冒烟（280 模块）、smoke_imports 假绿修复（285 模块真导入）；audio.py WASAPI py3.14 实坏修复（raw-vtable 移植，本机 Python 3.14.6 真硬件冒烟通过——DEBTS D-E2 闭环）。
- **收官口径**：全量测试 2503 → **2613 用例 / 0 失败**（+110：新执法册 `aor5.tsaSignature` / `r14.gymDialect` / `r18.prophecy` / `r29.dialectCensus` + 既有册扩展）；genesis_audit --check 通过。总账见 [GENESIS.md](GENESIS.md) 与 [DEBTS.md](DEBTS.md)。

## ΝΩ 前沿升级战役

ΑΩ 之后的体检驱动总升级（54 项工单 ΝΩ-1..54 · 6 批次，每批零回归闸门）：

- **安全与信任**：沙箱宿主重放执行器接入宿主安全链五门+审计存证+指纹位宽域 [32,256]；AbortSignal 贯穿执行链；联邦 Ed25519 逐源签名（聚合端原样中继、各端逐源验签剔除）；RDP 预算会计（Σε≤10）+ 掺入抖动；riskGate 升级 Aho-Corasick 词边界匹配（拉丁硬边界 + 免边界族双轨制）。
- **感知与决策**：世界模型在线聚类/合并/软量化并接进反事实（转移置信折扣）；决策站级联仲裁（反射先行 LLM 断后）；grounding maxTokens 自适应+NMS containment+同屏缓存；反驳法院合议庭点亮（quorum 多数票 + census 透明 + 置信带）；中英 375 对词表桥（跨语系 cosine 0 死角恢复）。
- **工程与质量**：CI 双 OS 矩阵五闸（typecheck/verify/compile/全量+bench/genesis_audit+smoke，Linux 臂物理服务 E2E）——**配置就绪、尚未执行过**（收官 commit 待推送，首次真机验证以 push 后的 CI 首跑为准，DEBTS D-A7）；AST 变异器量化测试执法力（自检 91.3% vs 0%，手动件——需 `MUTATION_LINT_SELFCHECK=1` 显式启用）；Tarjan cycle_lint 依赖环执法（5 value 环登记为债待拆；手动件，未接 CI）；dist SBOM 清单（287 模块 sha256）；三厂结构化输出约束解码（json_schema / tool_use / responseSchema，opt-in）；journal 组提交 + rotation（WAL 同步不变）。
- **物理层**：DXGI 可选捕获后端（`backend: "dxgi"` opt-in，缺省 gdi 零变化）；scrcpy 控制通道复用（活跃流 tap/drag/scroll/key <10ms）；RawInput 事件驱动光标镜像（`DSH_PHYSICAL_RAW_INPUT=1` 显式开启）；UIA/AT-SPI 深度遍历同律单源。
- **收官口径**：全量测试 2613 → **2963 用例**（node v24.19.0 收官窗实跑——除 1 例 node v24/Windows libuv 退出竞态环境暴露[w9real，DEBTS D-E3 在册，纯净树复现非回归]外 0 失败）；python 96 → 152；genesis_audit --check 通过。总账见 [GENESIS.md](GENESIS.md) 与 [DEBTS.md](DEBTS.md)。

## 纪元 ΑΚΜΗ（巅峰）：终局复核经济学 × 安全闸精度 × 判据可信 × 缺陷族免疫

fusion 线承接纪元（2026-11-22）：对台账自登的四个真实短板各铸一件器官 + 一件免疫机制创世，全部离线 TDD 先红后绿：

- **ΑΚΜΗ-1 已证事实账 + 复核预算守卫**：判据被世界证据证实（期望声明 × L1 像素 × 意图裁决 × L3 语义）⇒ 入会话级账（判据 × 世界指纹 dHash 相似 ≥0.9 同屏 × TTL 15min）；复核守卫拦截同判据的 find_text/zoom/read_text 复核并回执 ALREADY VERIFIED 完成信号（take_screenshot 永不拦 = 逃生门）—— r33a 实录「任务已 verify 后过度复核烧穿 10min 钳制档」的完整修法链。
- **ΑΚΜΗ-2 终局信号面**：验证通过的期望声明在锚点披露 `verified_fact{criterion,id,evidence}` + 决定性 VERIFIED 话术替换 MANDATORY 复核指令；自主环判据核对先查账（同屏律 + 折叠互含；否定判据免查——证伪面永远要新鲜语料）。
- **ΑΚΜΗ-3 否定辖域安全闸**：「不涉及删除」式免责声明不再触发审批死锁——前置否定线索 × 有界连接词窗 × 再肯定后缀翻案（「非删除不可」仍拦）；**世界通道（OCR 实读/UIA 控件名）永不减除**，fail-heavy 四通道律不变；注入五变体全拦（属性测试执法）。
- **ΑΚΜΗ-4 判据名字锚定**：bench expect 裸工具名须在 call 行工具名集合**真实命中**——prompt/assistant 回声免疫（R6-5 §3 敌意审计实录：10 PASS 任务 17 条 expect 100% 回声）；非裸形状旧正则律零回归；T23 编排器前置解绑 T22 产物（计划内 FAIL 锚的 FAIL 证据不再断供）。D-G69/D-G78 双闭案。
- **ΑΚΜΗ-5 死输出普查（verify 第六闸）**：注册表驱动的字段级消费面巡检——「计算了却丢弃」缺陷族（26+ 例）从人肉 triage 升格为机械灭绝；allOf 孪生同律执法（双孪生只改一处即红）。
- **ΑΚΜΗ-6 编排器级 subtask_complete 聚合锚**（2026-11-23 补铸，在案小件闭案）：start_complex_task 收口处把报告行四态分类 × 运行窗新铸已证事实差分聚合为 `subtask_complete` 机读锚 + 校准终局指引——全证 ⇒ 决定性 report-NOW 话术；全自报零证 ⇒ 诚实 take_screenshot spot-check 建议；有败 ⇒ 禁报完成。标记中性律：锚块零 `[FAILED]`/`[TIMEOUT]`/`[SUCCESS]` 字面（includes 嗅探免疫，敌意注入消毒）；无 Task 行 ⇒ 不铸锚（planner 失败报告逐字节不变）。
- **真机取证（只读半面 · 2026-11-23）**：`npm run forensics`（scripts/akme_forensics.mjs）经真 FastAPI 服务回环通道采集只读指标（零副作用、零像素/零窗口标题落盘）——本机实录见 [python_service/akme_forensics_report.json](python_service/akme_forensics_report.json)：dhash 空闲屏 20 采样零漂移（ΑΚΜΗ-1 同屏律真机过剩成立）、变化门控 unchanged=true、meta_only 较全帧省 ~41%、wait_stable 单轮即稳、Z-1 UIA 真通道 179.5ms。摄像头/麦克风半面（real_probe.py D-A1/D-A4）待明确授权；宿主类（#5/#7）待 DSH 环境。

census 扩编 **51 → 54 件**（verified-facts / reverify-budget / negation-scope）；死输出注册表 **20 → 30 字段**（ΑΚΜΗ-6 SubtaskAggregate 十字段入册）。审判数字：+38 用例 0 败 + ΑΚΜΗ-6 10 用例 0 败；销案 D-G69/D-G78；收口 R33 在案①/R32 在案② + ΑΚΜΗ 在案小件（编排器级聚合锚）。

## 纪元 ΠΑΛΙΓΓΕΝΕΣΙΑ（再造）：创世六器官 × 全量遍历律 × 判据护法

**纲领（三令合一）**：百分百代码遍历 + 创世纪级新器官 + 旧模块证据驱动升维。器官册 **54 → 60 件**；测试基线 **4,597+ / 0 败**。

- **创世六器官**（全部 TDD 先红后绿 + 实测准入）：PG-7 分层自模型（三层经验贝叶斯收缩，留出 MSE −68.2%）；PG-1 梦引擎（习得前向模拟 P(变化区域|动作,场景簇)，校准重叠律 ≥0.95 + 单调学习律）；PG-4 无悔仲裁（Hart–Mas-Colell 遗憾匹配，对抗世界遗憾 0.24·√(T·lnN)）；PG-6 问询经济学（VoI 四动作 argmin + 噪声带资格律——低价绝不问、高价必升级、伤害单调）；PG-3 程序器官（LGG 反统一：3 示范综合参数化程序，第 4 次留出精确复现）；PG-2 课程生产线（失败收割 + 不害律——**超优性主张否决如实入册**：强族结构下均匀已近最优）。
- **PG-0 全量遍历律**（verify 第七闸）：初铸 830 件，当前工作树 **980 件代码文件逐件裁决在册**，未来新文件无裁决即红——「每个模块都被看见」从此是机械自持的仓律。扫描口径为 Git cached + untracked 且遵守 `.gitignore`，再过滤工作树实际存在文件：未暂存代码不得逃逸遍历，已删除文件不得借旧 index 条目伪装存在，Git 扫描失败 fail-closed。遍历产出 11 件 P1 工单：**D-G90..93 本纪元闭环**（orchestrator 紧凑 JSON 漏计、skillLibrary 容量漏执、执法器三洞 smoke/verifyCore/discard、config.py 白名单、UVC 公式、system 死枝），余 D-G94 后续窗口。
- **PG-5 语义中央凹（离线 + 真实 OCR 子面）**：新增 `vlm/semanticFovea` 纯核，把 intent、UI 地标显著性与世界模型 4×4 空间证据确定性融合；`ask_vlm` 只在三证闭合时改写注视心。无 intent 引用恒等且实际编码逐字节保持旧 Γ2 路径；16 对同预算夹具语义保留 16/16、几何凹 0/16，真实 tesseract OCR 任务词命中同样 16/16 vs 0/16，Wilson 区间均分离。真实 VLM grounding A/B 未跑，D-G95/D-A6 不翻案。
- **PG-8 判据护法**（verify 第八闸）：覆盖棘轮 + 跳过普查（基线：全局行覆盖 90.37% / src 95.79%，回撤 >1pp 即红；新增未登记跳过即红；glob 修正含 property）。

**未做半面（如实分列）**：L 军团结构升维（actionSpine/SubsystemRegistry/src/vision/providers 正主化等，D-G96）、余留 P1 三件（D-G94）、mutation 棘轮（D-G97）、新器官的 L 军团消费面接线——工单全数在册，未动一刀的不虚报一刀。PG-5 的离线语义注视与真实本地 OCR 子面已铸，真实 VLM grounding A/B 仍随 D-G95/D-A6 留案。

## 工具列表

| 工具名称 | 描述 | 核心参数 |
| --- | --- | --- |
| `take_screenshot` | 截屏 + SoM 叠加 + 压缩 + 滑动窗口 + 弹窗传感 + 变化门控 + 多屏感知（纪元 Σ-5） | `region`, `force?`, `display?` |
| `click_mouse` | 归一化坐标点击，内置 dHash 效果验证 + 自动记忆 + Z-2 交互性闸门（静态正文上的左键点击被结构化拒绝） | `x`, `y`, `button`, `confidence?`, `target_description?`, `allow_text_click?` |
| `type_text` | 焦点处输入文本，支持跨平台一键清空 | `text`, `clearFirst` |
| `scroll_page` | 四方向滚动 | `direction`, `amount` |
| `press_hotkey` | 组合键（键位白名单，防注入） | `keys` (数组) |
| `drag_mouse` | 拖拽（四拍时序：移→按→移→放） | `startX/Y`, `endX/Y` |
| `dismiss_popup` | 零副作用元工具：强制 ReAct 重新分析 | 无 |
| `switch_tab` | 标签页切换（含降级路径） | `direction` |
| `switch_window` | 窗口切换：标题关键词或稳定 ID 二选一，精确 ID 以原生前台身份核验 | `titleKeyword` 或 `windowId` |
| `list_windows` | 只读窗口清单：稳定 ID、标题、PID/进程名与可读路径，用于同进程多窗与重复标题定位 | 无 |
| `click_element` | 按 ID 点击（需开启元素模式，短时缓存防 ID 漂移） | `id` |
| `extract_ui_vision` | 本地视觉模型精确提取（可选） | 无 |
| `start_complex_task` | Planner-Actor 编排引擎 | `userRequest` |
| `autonomous_run` | 自主智能环元工具（纪元 Φ，需 `autonomyEnabled: true`）：识别→判断→宪法→执行→验证→进化一次调用闭环 | `goal`, `success_criteria?`, `max_steps?`, `time_budget_sec?` |
| `autonomy_resume` | 断点续跑（纪元 Σ-3，需 `autonomyEnabled: true`）：凭 `resume_token` 重载运行档案、判据账按文本回放；恢复有界语义更新史但绝不重放修订或重复确认；已 met 是待复核主张，终局同一新鲜帧必须同时证真全部判据后驱动同一自主环续跑 | `token` |
| `zoom_inspect` | 区域裁剪放大 + 细网格，二阶段精定位 | `x`, `y`, `half_size?` |
| `find_text` / `read_text` | 文字→精确坐标（内置交互性探针判决）/ 区域文字读取（需 `enableOcr`；URL 自动浮出） | `keyword` / `x?`,`y?`,`half_size?` |
| `ask_screen` | 看屏问答：截干净屏 + 自然语言问题 → GLM 视觉模型作答（需 `vlmApiKey` / `GLM_API_KEY`；只读不操作） | `question` |
| `vlm_platforms` | 平台花名册与体检（纪元 Ψ）：14 平台配置状态 + 当前生效平台 + 备选池健康（每颗备脑附实际服务模型——D-G61）；`probe:true` 并行体检（1x1 白图，绝不发送真实屏幕内容） | `probe?` |
| `switch_vision_model` | 手动换脑（纪元 Λ）：1×1 白图探活通过才切换 → 存档（via:'tool'）→ 热应用重铸单例（ask_screen 等云脑器官即时跟脑；探活失败零落档） | `platform`, `api_key?`, `base_url?`, `model?` |
| `vlm_wizard` | 打开浏览器连接向导（纪元 Λ）：无 Key 用户的第 0 步——回环向导页选平台/贴密钥/试连/保存即亮（via:'wizard'，存档+热应用） | 无 |
| `metrics_dashboard` | 五分区遥测仪表盘（纪元 Σ-7 + Θ-4）：工具延迟分位 / 云脑用量 / 自主战绩 / 守卫拦截计数 / 内核参数台账，≤80 列文本表 + 机读 health 锚点 | `section?` |
| `probe_interactivity` | 三通道交互性判决：UIA 点查询 → 悬停光标形态 → 悬停重绘 | `x`, `y` |
| `open_url` | URL 安检（scheme 白名单 http/https + 噪声提取）→ 系统默认浏览器跳转 | `url`（裸 URL 或含 URL 文本）, `reasoning?` |
| `diff_view` | 最近两截图的视觉差分：红框变化图 + 区域坐标清单 | 无 |
| `remember_ui` / `recall_ui` | 场景式 UI 记忆写入 / 自然语言召回 | `description`,`x`,`y` / `query` |
| `replay_actions` | 重放日志中的动作序列（宏） | `confirm`, `from_step?`, `to_step?` |
| `save_skill` / `match_skill` / `run_skill` | 技能沉淀 / 可靠度匹配 / 一键执行（成败回写可靠度；v2 支持选择器重锚 + `{{slot}}` 参数化） | `description` / `query` / `id`,`confirm`,`params_json?` |
| `dream_search` | **梦境搜索**：K 条候选在真机证据铸币的确定性控件世界排练，合奏打分择优或诚实 abstain（梦只裁决交互结构，不裁决语义） | `task`, `candidates`(JSON), `mint_from_memory?` |
| `sleep_cycle` | 睡眠固化：死证据回收 / 动机挖掘 / 落盘 / 链验证 / 快照五作业编排 | 无 |
| `export_provenance` | 哈希链 → W3C PROV-JSON + 请求键清单（确定性重放面） | `include_full?` |
| `review_sample` | 审批审计抽样（仅抽样能发现慢失效） | `k?`, `seed?` |
| `replay_actions`（v2） | 宏重放经 replayGate 五律 + `approval_token` 能力域 | `+ approval_token?` |
| `request_approval` / `grant_approval` | 人机协同审批闸门（需 `enableApprovalGate`）：不可逆动作先铸令牌（一次同意覆盖整任务重试窗口；用户离开可 stage 入离线队列）；grant 需用户带外 6 位确认码（W1-2），带外通道缺席即 fail-closed 拒绝；v2 能力域（安-2）：动词白名单 / 坐标域 / 额度多维收缩 | `description`,`consequence?`,`stage?`,`scope_actions?`,`scope_region_x/y/w/h?`,`scope_max_uses?` / `token`,`grant`,`confirm_code?`,`note?` |
| `adjudicate_approval_queue` | 离线批准队列批量裁决（W2-1）：晨报列出暂存的不可逆动作，用户一次批注式裁决多项（grant 复用 amendment 协议、过期保守拒绝、已裁决拒翻案） | `ids?`, `grant`, `note?` |
| `what_if` / `swarm_report` | 反事实推理（换条路好多少——Laplace 路线率 + Cohen's h）/ 群体智慧报告（需 `enableJournal`） | `scenario` / 无 |
| `quality_checkup` | 质量医生门诊（D-4 + 纪元 Π）：诊断代码基因与因果链、显式授权下的机械修复、教训与自审；第五动作 `notarize` 出公证四绿章报告（需 `enableQualityDoctor`） | `action`, `files?`, `authorize?`, `max_risk?`, `dry_run?` |
| `swarm_dispatch` | 多智能体协同（一台躯体多重心智，需 `enableSubAgents`）：按角色孵化子代理 → 以在场者行动 → 汇报 → 仲裁交叉验证结论；开市后附步数拍卖摘要面（W4-7） | `action`, `specs?`, `findings?`, `confidence?` |
| `shape_environment` | 环境重塑（需 `enableEnvironmentShaper`）：raise / maximize / move / set_zoom / set_contrast，严格 LIFO undo 账本；能力探测先行、`restore` 复原 | `action`, `kind?`, `title_hint?`, `x?`, `y?`, `level?` |
| `get_metrics` / `verify_journal` / `self_diagnose` | 工程卓越三件套（需 `enableTelemetry`）：运行时遥测分位与洞见 / 行动日志哈希链审计（防篡改）/ 全子系统活体健康检查 | 无 / `from_step?` / 无 |
| `save_checkpoint` | 认知状态全量快照（UI 记忆/技能/失败记忆/journal 链/遥测，原子写；需 `checkpointPath`） | 无 |
| `federation_sync` | 万脑联邦（纪元 Μ，需 `kernelEvolutionEnabled` 或 `federationEndpoint`）：铸造差分隐私证据摘要、可选上行聚合端、远端证据只喂本地账本（绝不直写参数值）；缺省 robust 拜占庭聚合、endpoint 空 = 零网络；`DSH_FEDERATION_TOKEN` 在场自动 HMAC 签名 | `action?`（digest/sync/status）, `robust?` |
| `steer_choice` / `steer_answer` | 活意图漂移检查对（W3-5，需 `autonomyEnabled`）：屏幕离目标太远时出 A 继续 / B 修判据 / C 终止的单键题；应答经 `steer_answer` 结算（垃圾输入原题重问绝不猜；持卡时 "2"/"B2" 换支重放） | `step_index`, `entropy?` / `answer` |

## 快速开始

### 1. 环境准备

Node.js >= 20（推荐 22；暂避 24 —— Windows 上 node v24 存在 libuv 退出竞态，见 DEBTS D-E3，与 `package.json` engines 口径一致）与 pnpm。

`sharp` 和 `tesseract.js` 随插件安装。默认由 Python 物理服务处理输入和截图。只有使用可选的 `DSH_FORCE_LEGACY_SYSTEM=1` 路径，才需要另装 `@nut-tree/nut-js` 和 `screenshot-desktop`。

Python 物理服务依赖（默认物理执行路径需要）：键鼠/截屏/UI 树由 `python_service/` 的 dsh_physical 微服务执行 —— Python >= 3.10 后在仓库根执行 `pip install -e python_service`（依赖清单见 [`python_service/pyproject.toml`](python_service/pyproject.toml)：fastapi / uvicorn / pydantic / pyautogui / pillow / numpy / rapidocr-onnxruntime / httpx，及平台件 pyserial / opencv-python / comtypes(Windows) / python-xlib(Linux)）。未安装时服务孵化会诚实报错降级，不会静默失败；配置字段总表见 [`docs/config-schema.md`](docs/config-schema.md)。

### 2. 安装插件

推荐的安装方式：

```
dsh plugin add beijingwahw/dsh-computer-use-plugin --profile web
```

以 pnpm 为例安装（git 依赖）：

```bash
pnpm add dsh-computer-use-plugin@github:beijingwahw/dsh-computer-use-plugin
```

或直接写入 `package.json` 依赖后 `pnpm install`：

```json
{
  "dependencies": {
    "dsh-computer-use-plugin": "github:beijingwahw/dsh-computer-use-plugin"
  }
}
```

安装即用：

- **构建产物已入库**（`dist/` 随仓库分发），安装时不执行任何构建脚本（无 `prepare`/`postinstall`），`main` 直指 `dist/index.js`
- **框架依赖按 peer 声明**（`@deepseek-ai/cordis` / `dsh-tools` / `schemastery`），由 DSH 宿主提供
- **`dsh.bundle` 指向 `cordis.patch.yml`**，插件随安装自动注册激活

### 3. 启动 DSH

```bash
pnpm dsh web
```

需要覆盖默认配置时，把包内 `cordis.patch.yml` 的 `insert` 条目并入你自己的 patch（已安装场景 `name` 直接用包名解析，无需绝对路径）：

```yaml
- insert:
    - id: dsh-computer-use-plugin
      name: 'dsh-computer-use-plugin'
      config:
        mouseSpeed: 1500
        compressWidth: 1440
        jpegQuality: 75
        # ……全部字段均有代码默认值，可按部署裁剪
```

### 4. 本地开发（源码直载）

```bash
git clone https://github.com/beijingwahw/dsh-computer-use-plugin
cd dsh-computer-use-plugin
pnpm install          # 安装 devDependencies（typescript 等）
npm run build         # 重新生成 dist/（改代码后必须重跑并提交）
npm test
```

源码直载调试时，patch 条目的 `name` 写入口文件绝对路径（如 `/你的路径/dsh-computer-use-plugin/dist/index.js`）。

## 架构

```
index.ts (apply)
 ├─ systemPrompt 三正交段注入（定位规范 / ReAct 工作流 / 弹窗处理）
 ├─ buildAllTools(config)     工具工厂（混合模式按配置启用）
 ├─ start_complex_task        Planner-Actor 元工具
 ├─ registerAllGuards         边界 / 熔断 / 审计 / 弹窗联动
 ├─ onLlmPreRequest           滑动窗口图片注入模型请求
 └─ ctx.effect                生命周期清理

截图管线：captureScreen → 多屏感知 → SoM 叠加 → sharp 压缩 → 滑动窗口 → 弹窗传感 → 状态锚点
```

- **Context Manager**：单例滑动窗口，旧截图"掏空降级"为文字摘要，时间线保序，收缩对模型透明
- **Visual Overlay**：sharp 高性能合成 SVG 图层（网格 + 准星 + 元素框 + 自适应标签）
- **Orchestrator**：Planner 拆解 + Actor 执行 + `[SUCCESS]/[FAILED]` 字符串协议 + fail-fast
- **Guards**：waterfall 短路拦截；闭包状态随插件卸载自动消亡（符合 Cordis 注册即效果模型）

## 注意事项与安全声明

1. **系统权限**：macOS 需在"系统偏好设置 → 隐私与安全性"授予终端**屏幕录制**与**辅助功能**权限
2. **安全沙箱**：本插件默认直接控制宿主机。强烈建议在隔离环境（Docker、E2B 或虚拟机）中运行
3. **开发者预览**：DSH 核心 API 快速迭代中；工具管线事件名（`tools/pre-execute` 等）已集中在 `src/guards/hooks.ts` 单点收口，换版本只需改一处

## License

MIT

---

# DSH Computer Use Plugin

**Give DeepSeek Harness real "eyes" and "hands"!**
**赋予 DeepSeek Harness 真正的"眼睛"和"双手"！**

[中文（顶部）](#中文) | **English**

**2026-12-17 Resuming an interrupted form**  After the application permanently retires an operation and reserves a unique successor, a newly authorized `replace_commit` can preserve verified autosaves and complete the remaining fields. [Protocol and late delivery tests](docs/browser-replacement-2026-12-17.md)

**2026-12-17 Recovering interrupted submissions**  An optional durable host claim protects edits and submission. If the process exits before returning a reference, use `browser_goal: "recover_commit"` to check the original operation without replaying input. [Integration and crash tests](docs/browser-dispatch-2026-12-17.md)

**2026-12-17 Cancellable final button**  On an exclusive trusted Chromium page, `autonomyBrowserGestureSubmitTouch` keeps the original mouse gesture and uses a single contact for its separately authorized button. Disabled by default. [Evidence and limits](docs/browser-gesture-submit-2026-12-17.md)

**2026-12-16 Object placement**  Enable `autonomyBrowserPlacement` on a trusted isolated board to place objects in one or two boxes. A new request rechecks the board and preserves correctly placed pieces. A lost release acknowledgement never triggers automatic replay. Implicit exercise submission requires a separate opt-in. [Scope and evaluation](docs/browser-placement-2026-12-16.md)

**2026-12-16 Touch cancellation and drag input**  Hosts can enable `autonomyBrowserChoiceTouch` for exclusive, trusted selection pages. Disabled by default. A failed recheck requests one cancellation. A lost release acknowledgement never authorizes a retry. [Event evidence and limits](docs/browser-contact-2026-12-16.md)

**2026-12-16 Visual selections**  Verify every choice after each click on isolated parity and primary colour boards. The final button requires an explicit instruction. Disabled by default. [Scope and validation](docs/browser-visual-choices-2026-12-16.md)

**2026-12-16 Point refinement**  On a trusted SVG board where each placement replaces the last marker, request one separately authorized adjustment based on observed placement error. Disabled by default. [Setup and evidence](docs/browser-point-refinement-2026-12-16.md).

**2026-12-16 Covered cards**  Try `Find and pick the card with the greatest number, then press submit.` on a trusted board. The agent reveals one face at a time and stops on a tied optimum. Disabled by default. [Setup and evidence](docs/browser-card-choice-2026-12-16.md).

**2026-12-16 Visual memory**  Try `Click the numbers in ascending order.` on a pinned, trusted board. Each remaining position is checked after masking. Disabled by default. See [configuration, measurements and limits](docs/browser-number-order-2026-12-16.md).

**2026-12-16 Coordinates and precision**  On a trusted page, try `Click the grid coordinate (-2,1).` or set a tolerance for drawing a point. Disabled by default. See [configuration and measurements](docs/browser-geometry-2026-12-16.md).

**2026-12-16 Nested menus**  On a pinned trusted page, try `Select from menu "View" > "Zoom In"`. Each parent hover must reveal the next named item before a separate click. Disabled by default. See [configuration and measurements](docs/browser-menu-2026-12-16.md).

**2026-12-16 Independent corroboration**  Hosts can require a separate authority to corroborate the complete operation record before updating settlement history. [Protocol and Git contention tests](docs/settlement-authority-2026-12-16.md)

**2026-12-16 Settlement history across processes**  An optional host store retains keyed digests of the operation and its verified stage. Reusing a reference cannot turn a recorded cancellation or reversal into a success. Business data stays read-only. The separate evidence store requires atomic conditional writes. [Integration and experiments](docs/settlement-history-2026-12-16.md)

**2026-12-16 Interrupted verification**  If a read times out after the journal and all live sources agree, a failed submission check can include a reference for read-only follow-up. Conflicting observations, regressions and ordinary read errors prevent issuance. [Recovery rules and paired tests](docs/settlement-recovery-2026-12-16.md)

**2026-12-16 Read-only settlement**  With an application journal, use the original goal, `settlement_ref` and `browser_goal: "reconcile"` to recheck a pending or confirmed submission without opening the browser or repeating an input. [Protocol and tests](docs/browser-settlement-2026-12-16.md)

**2026-12-16 Saved field verification**  Append `, then verify saved fields` to a browser form request to require independent confirmation of every field and the record revision. Requires a version 4 host plan with a read-only source. Use `, then verify committed fields` to require confirmation for a specific host-reserved operation. Without the required binding the tool stops before input. A failed check may follow an actual write. [Integration and tests](docs/saved-fields-2026-12-16.md)

**2026-12-16 Native multi-select**  Try `Select "Team" options "Blue" + "Red" and press "Apply"` in `autonomous_run` with `browser_goal` set to `preview`. Requires a pinned trusted page and host flags `autonomyBrowserText`, `autonomyBrowserFields` and `autonomyBrowserMultiSelect` (off by default). Execution fills empty lists only and checks the entire selection. Earlier edits may trigger page scripts and cannot be rolled back. [Scope and evaluation](docs/list-selection-2026-12-16.md)

**2026-12-15 · Find a control in a named row**　Call `find_text` with the latest primary `screenshot_id`, a whole `keyword`, and optionally a `row_label` or `card_label` to distinguish repeated controls. Inspect the result, then pass the returned `state_anchor.point` with a target description to `click_mouse` for an authorized single click. Update and restart the physical service. See [examples and limitations](docs/row-target-2026-12-15.md).

**2026-12-14 · Popup calendars**　[Results and setup](docs/browser-calendar-2026-12-14.md) · [Leap day demo](docs/browser-calendar-demo.html). On a trusted isolated Chromium page enable `autonomyEnabled`, `autonomyBrowserCalendar`, `autonomyBrowserSequence` and `autonomyBrowserExplore`. Preview `Choose 2028-02-29 from the calendar and click Apply.` Each month change, day selection and submission requires its own approval. Slash dates require a host convention.

**2026-12-14 · Numeric controls**　[Results and setup](docs/browser-range-2026-12-14.md) · [Offline mixer](docs/browser-range-demo.html). Try `Set the slider to 6 and click Apply.` on a pinned isolated page with `autonomyEnabled`, `autonomyBrowserSequence` and `autonomyBrowserRanges`. Preview first. One adjustment step may send several arrow keys. Changes may persist after interruption.

**2026-12-14 · Visual selection**　[Guide and results](docs/browser-figure-2026-12-14.md) · [Offline experiment](docs/browser-figure-demo.html). Try `Click the red circle to the right of the blue rectangle.` Preview on a pinned, isolated page with `autonomyEnabled` and `autonomyBrowserFigures`. A bare count question requires a separate `autonomyBrowserFigureAnswers` grant to activate an answer button.

**2026-12-14 · Point calibration**　[Measurements and usage](docs/browser-calibration-2026-12-14.md) · [Offline demo](docs/browser-calibration-demo.html). Optional `autonomyBrowserPointCalibration` learns a marker offset from two verified placements on the same drawing surface. Disabled by default. Correction is limited to 3 CSS pixels. Unexpected drift stops submission.

**2026-12-14 · Browser gestures**　[Usage and evidence](docs/browser-spatial-2026-12-14.md) · [Drag demo](docs/browser-spatial-demo.html). Try `Drag the circle into the rectangle then press "核对".` Pin an isolated trusted SVG drawing page and enable `autonomyEnabled`, `autonomyBrowserSpatial` and `autonomyBrowserSequence`. Preview first. Spatial goals use Chromium mouse input and local image processing. An interrupted gesture can leave changes behind.

**2026-12-14 · Compute from page data**　[Usage and evidence](docs/browser-derive-2026-12-14.md) · [Offline timesheet](docs/browser-derive-demo.html). Try `Calculate the sum of column "工时" and enter it into "结果" and press "核对".` Pin a trusted page, enable `autonomyEnabled`, `autonomyBrowserText` and `autonomyBrowserTransfer`, and preview first. The host reads the original operands and recomputes the result. Use non-sensitive data only. Changes can cancel submission after a field has been edited.

**2026-12-14 · Paged results**　[Usage and evidence](docs/browser-pages-2026-12-14.md) · [Offline demo](docs/browser-pages-demo.html). Try `Across all pages, click "Open" in the row with the highest "Views".` Pin a trusted page, enable `autonomyEnabled`, `autonomyBrowserExplore` and `autonomyBrowserSequence`, and preview first. Searches also require `autonomyBrowserText`. Ordinals count actual rows. Names and extrema require a unique match across up to eight pages of twelve rows each. Page changes may run scripts. Clicks and downstream state have separate receipts.

**2026-12-14 · Long forms**　[Usage and results](docs/browser-scroll-2026-12-14.md) · [Offline demo](docs/browser-scroll-demo.html). Try `Scroll and draft from {"City":"Oslo","Notes":"Spring"}`. Enable `autonomyBrowserExplore` in addition to the draft permissions below. Preview plans without scrolling. Execution verifies every field in view before writing in request order. Each scroll counts as a step and can trigger page scripts.

**2026-12-14 · Record drafts**　[Usage and evaluation](docs/browser-grounding-2026-12-14.md) · [Offline demo](docs/browser-record-demo.html). Try `Draft from {"Shipping Address > City":"Oslo","firstName":"Lin"}`. The entire assignment must be unique. Existing matches are kept, conflicts block edits, and the last step only reviews the draft. Enable `autonomyEnabled`, `autonomyBrowserText` and `autonomyBrowserForms`, pin a trusted page and preview first. Use non-sensitive data. Edits may autosave.

**2026-12-14 · Row-based forms across layouts**　[Configuration, experiments and limits](docs/browser-layout-2026-12-14.md) · [Responsive demo](docs/browser-layout-demo.html). Try `By row, fill "City" with "Spring" and fill "Team" with "Blue", then review`. Enable `autonomyEnabled`, `autonomyBrowserForms` and `autonomyBrowserText`. Specify the button explicitly for a click. Search aliases require separate host configuration. Use trusted pages and non-sensitive values only. Edits may autosave.

**2026-12-14 · Mixed forms and draft review**　[Setup and experiments](docs/browser-form-2026-12-14.md) · [Offline demo](docs/browser-form-demo.html). Try `Select radio "Morning" and check "Digest" and fill "City" with "Oslo", then review`. Enable `autonomyBrowserForms` and `autonomyBrowserText` plus `autonomyBrowserChoices` for options. These flags default to off. Draft review skips the submit action. Page handlers can still autosave edits. A separate host template can authorize non-sensitive searches on a trusted page.

**2026-12-14 · Same-page transfers**　[Setup and experiments](docs/browser-transfer-2026-12-14.md) · [Offline demo](docs/browser-transfer-demo.html). Enable both `autonomyBrowserText` and `autonomyBrowserTransfer` for instructions such as `Copy table "City" to "Destination" and press "Save"`. An optional version 3 host plan checks the source against an independent record before typing. Both flags default to off. Use trusted pages and non-sensitive values only. An earlier autosave may persist after a stop.

**December 13, 2026** · [Verified checkbox states](docs/checkbox-state-2026-12-13.md). With the same native-control opt-in, `CHECKBOX ON: "Email"` and `CHECKBOX OFF: "Email"` inspect the current value and toggle only when needed. State checks use two fresh reads and stop on ambiguous or mixed values.

**December 13, 2026** · [Exact UIA controls and overlap tests](docs/native-control-2026-12-13.md). With host opt-in, `CLICK CONTROL: "Search"` looks for one named button, tab or checkbox and checks the landing again inside the input queue. Disabled by default. The paired measurements cover explicit instructions in isolated Edge tasks.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20%20%3C24-green.svg)](package.json)
[![DSH Plugin](https://img.shields.io/badge/DSH-plugin-orange.svg)](https://github.com/topics/dsh-plugin)

A Computer Use plugin for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness). Screenshot-based grounding can operate independently. Where available, UI automation probes provide additional evidence about control geometry, enabled state and focus. See the [December 2026 evaluation](docs/visual-freshness-2026-12-13.md) for the limits of these checks.

## Core Features

- **Vision-Only Grounding**: No Accessibility API required; cross-platform (Win/Mac/Linux); works on cloud sandboxes, RDP sessions and even games
- **Set-of-Mark (SoM) visual assistance**: Screenshots are automatically overlaid with a grid, a green crosshair and numbered element boxes; the state anchor carries a legend — killing coordinate hallucinations
- **Smart context management**: Sliding window + image eviction to text summaries — however many screenshots you take, the model only ever sees the latest N images plus historical text placeholders. Image delivery auto-selects by host version (compat matrix): DSH rc.6 delivers via the attachments service straight into the model request (imageDelivery, tool-result image blocks); older hosts use `llm/pre-request` injection; when neither is present it degrades honestly to text-only anchors — never fakes success
- **State anchor protocol**: Every tool returns a structured `{status, state_anchor, next_step}` triple; `MANDATORY` directives enforce the ReAct verification loop
- **Planner–Actor architecture**: The `start_complex_task` meta-tool decomposes long-horizon tasks into atomic actions and executes them step by step, failing fast on subtask failure
- **Enterprise-grade guards**: Coordinate boundary validation, consecutive-failure circuit breaker, sensitive-action audit, popup interception (waterfall short-circuit semantics)
- **Full desktop operations**: Screenshot, click, type, scroll, hotkeys, drag, tab/window switching, popup handling
- **Unified bounded subprocess supervision**: Final-state observation, local vision ownership probes, and environment shaping share `execFileBounded`; normal `execFile` output/error semantics are preserved, while an independent watchdog kills the direct child, closes parent streams, and settles `ETIMEDOUT` when descendants hold stdio — never replaying commands
- **Windows / Linux X11 / macOS multi-window identity**: `list_windows` read-only returns stable `win32:<HWND>`, `x11:<WINDOW>`, or `macos:<WINDOW>`, title, PID/process name, and executable path when available; `switch_window` accepts an exact `windowId` and verifies handoff by native foreground identity. Windows uses a short-lived input-queue attach + `SetForegroundWindow` fallback under foreground lock with `finally` detachment; Linux activates exact IDs through `wmctrl`/`xdotool`; macOS matches System Events `window id` through a length-prefixed protocol before `AXRaise`, so duplicate-title, same-process, and blank-title windows are not guessed from keywords; a real Node→Python→native dual-window E2E verified exact switching, foreground-ID proof, and zero fallback for ambiguous/stale IDs
- **FoveaFocus Grounding**: Opt-in `vlmFoveaFocus` clusters bounded current-frame coordinates, warps ROI context by cluster density, and gates depth refinement on center consistency. Unique local structured evidence anchors conflicting clusters while preserving Active/legacy ROI geometry. A real four-arm Edge/Notepad VLM A/B reported raw hits `0/12, 4/12, 4/12, 4/12`; `fovea` matched `planned` exactly on IoU and center error, and all arms reached `12/12` after local refinement. Zero-network replay matched; status is **INCONCLUSIVE**, so no accuracy, token, latency, or SOTA gain is claimed. A real three-pass depth run also remained **INCONCLUSIVE**: unique local UIA anchors produced consistency 1.0, correctly stopping at depth 1. An unanchored three-pass run was likewise **INCONCLUSIVE**: every arm stayed at one pass and depth 0 because the real VLM returned confident first-pass detections with no active-perception signal. With optional prior-frame `foveaState`, a two-frame synthetic-dynamic real-VLM A/B reached depth 2 with 5 `fovea-consistency` passes, but `fovea` scored 0/9 hits and 0.2197 mean IoU versus `single` at 4/9 and 0.3720: **FAIL (depth mechanism triggered, quality regressed)** with matching zero-network replay. A separate scripted three-pass depth A/B exercised 3 `fovea-width` and 3 `fovea-consistency` passes at depth 2 with matching zero-network replay: **PASS (mechanism-only)**. Its final scripted reply uses ground truth, so this is not evidence of real-model quality gain. Opt-in `vlmConservativeActiveMerge` now retains a same-label primary unless the secondary improves confidence by at least 0.15 or a unique local box verifies it at IoU ≥ 0.5; new labels may still be added and the default remains off. A real conservative dynamic A/B produced 5/9 hits and 0.391250 mean IoU for every arm at depth 2, with an exact zero-network replay. Reusing the replace-mode baseline's saved real replies, conservative merge raised `fovea` from 0/9 to 4/9 hits, 0.219702 to 0.372021 mean IoU, and reduced center error from 28.9808 to 23.7704px, matching `single`; this isolates the merge regression on that reply batch but remains synthetic-dynamic, not real-desktop or SOTA evidence. Opt-in `vlmFoveaFocusCrossFrame` / `grounding.foveaFocusCrossFrame` now carries a secret-safe FoveaFocus prior through production `createPerceive`, bound to candidate labels, VLM image dimensions, window-crop offset and window identity; candidate, size, window or grounding failures invalidate it. A production-perception cross-frame real-VLM A/B passed mechanism-only validation: 81 logical requests, 21 canonical requests and 60 cache hits; all 9 `fovea-cross-frame` observations emitted state, consumed prior and reached depth 2. Every arm scored 9/9 with 0.701968 mean IoU and 10.3503px center error; the cross-frame arm averaged 3 requests versus 2 for baselines, with exact zero-network replay. This uses the production perception path and real grounding VLM, but still uses synthetic dynamic frames and scripted scene semantics, so it is not real-desktop, cross-platform or SOTA evidence. A native Win32 real-screen cross-frame probe now captures TARGET moving 0/10/20px and OCCLUDED disappearing. The production `createPerceive` four-arm A/B passed mechanism-only validation: 81 logical requests, 30 canonical requests and 51 cache hits; all 9 `fovea-cross-frame` observations emitted state and consumed prior, with 5/9 reaching depth 2. Every arm scored 0/9 hits; the cross-frame arm averaged 0.067344 IoU and 36.2085px center error versus 0.051862 and 38.6580px for baselines, at 3 requests versus 2. Zero-network replay and fixture/backend cleanup passed. This proves real-screen cross-frame reachability and non-regression, but not hit improvement, Desktop Host model E2E, cross-platform or SOTA
- **Afterglow / VEP safety gate**: Opt-in `autonomyVepGate` requires a host-injected clean calibration profile and visual-attention-suppression evidence before destructive autonomy handlers, direct DOM drivers, or physical dispatch. The deterministic core scores bounded action-type/click VEP against a 98th-percentile threshold and binds the exact frame, action, surface, agent, and environment. Review, missing dependencies, malformed evidence, or binding mismatch fail closed with zero physical dispatch and only secret-safe verdicts/digests. No live model adapter is bundled; direct tool/replay paths are not claimed as covered, and the paper's backdoor results are not extrapolated to generic prompt injection or SOTA security
- **Pluggable hybrid mode**: Optionally hook up a local vision model (OmniParser-like) or an accessibility provider for precise coordinates

### Cross-action input holds

When a key or mouse button must remain held across tool calls, use a bounded lease instead of treating an atomic click as a persistent hold:

| Tool | Purpose | Key bounds |
| --- | --- | --- |
| `hold_key` | Hold one host key and return an opaque `hold_id` | Non-empty `key`, at most 64 characters; `ttl_ms` defaults to 30000 and accepts 1–120000 |
| `hold_mouse` | Hold one host mouse button | `button` is `left`/`right`/`middle`, defaulting to `left`; same TTL bounds |
| `release_hold` | Explicitly release one lease by `hold_id` | Non-empty `hold_id`, at most 128 characters; unknown or consumed IDs never trigger another physical release |
| `release_all_holds` | Release all active leases on completion, cancellation or recovery | `reason` defaults to `explicit`, is non-empty and has at most 64 characters |
| `input_holds` | Read active leases, targets and remaining TTLs | No parameters |
| `input_hold_audit` | Read the bounded lease-lifecycle audit trail | No parameters |

A lease ends on explicit release or TTL expiry. At most eight distinct physical targets can be held simultaneously, and duplicate targets are rejected. A failed physical release retains the lease for retry rather than reporting success. Holds are host-scoped, not surface-scoped; later ordinary and atomic hotkeys include active held keys in the same safety decision. Replay cleans up only leases created by that execution. Both hotkey paths capture the effective key set before dispatch and recheck it inside the server IO lock, including alias normalization such as `return`/`enter`; a changed shape is rejected as `INVALID_STATE`/`not_sent` with zero dispatch, and an older service without this capability fails explicitly instead of silently downgrading. Explicit `host:*` hotkeys still act on the host's current focus and must pass the sensitive-input paste gate; a dangerous hotkey dry run validates policy without reserving or consuming real approval. Native clicks, typing and dragging preserve held modifiers while rejecting conflicts with held mouse buttons or non-modifier keys. Dry runs create no physical hold state.

## World-Class Breakthroughs: Four Self-Built Engines

Four engines targeting the four real failure modes of vision-only CUA agents:

| Failure mode | Engine | Mechanism |
| --- | --- | --- |
| **Blind spot**: click misses but agent believes it succeeded | Effect verification (`perceptualHash` + `actionVerifier`) | Take a full-screen dHash fingerprint before and after each action and compare Hamming distance; similarity > 0.97 flags a suspected no-op — the anchor warns and guides `zoom_inspect` recovery |
| **Coordinate hallucination**: full-screen estimation is imprecise | Two-stage grounding (`zoom_inspect`) | Crop the target neighborhood, enlarge, redraw a 2×-density fine grid; the anchor carries `crop_bounds` and the mapping `full_x = x0 + fx*(x1-x0)` for exact back-mapping |
| **No cross-session memory**: re-finding the same button from scratch every time | Scene-based UI memory (`remember_ui` / `recall_ui`) | Verified clicks are automatically persisted as landmarks; natural-language recall (mixed CJK/EN tokenization + overlap coefficient + success bonus + time decay); recalled values are priors only — screenshot re-verification is enforced |
| **Non-reproducible**: successful paths cannot be persisted | Action journal & replay (`journal` + `replay_actions`) | A post-execute observer records every action as JSONL (optionally persisted); `replay_actions` replays step by step after explicit `confirm` — a successful sequence instantly becomes an executable macro |

Companion enhancements:

- **Progressive recovery hints** — circuit-breaker guard escalation: 1st failure injects a "zoom for precise grounding" hint, 2nd failure injects "switch modality (keyboard nav / scroll / memory recall)", 3rd failure cools down for one round
- **Dry-run mode** (`dryRun: true`): action syscalls are recorded but not executed; screenshots stay real — a zero-risk sandbox for prompt tuning and demos
- **Confidence self-report**: `click_mouse.confidence < 0.6` proactively suggests `zoom_inspect` first, making model uncertainty explicit

## Round 2 — Adaptive Perception Loop

With the four engines working, four new systemic losses surfaced. This round unifies them under "fingerprint-driven" control:

| Loss point | Mechanism | Gain |
| --- | --- | --- |
| **Redundant screenshots**: full pipeline re-run even when the screen didn't change | Change-gated screenshots: after capture, compute dHash; distance ≤ 3 vs the newest fingerprint in window ⇒ skip compression/insertion, return an `unchanged` anchor referencing the old image (`force:true` bypasses) | Token & CPU drop in steady state; the model is explicitly told "screen unchanged, don't re-capture" |
| **Animation misjudgment**: verifying at a fixed 400ms reads "still animating" as "took effect" | Adaptive settle: poll the full-screen fingerprint until two adjacent frames differ by ≤ 1 (stable) or settleMs×4 timeout | The verification window auto-aligns to real UI rhythm — fast pages return early, slow pages wait it out |
| **Blind-retry loops**: re-clicking the same coordinate after failure | Anti-loop guard: last same-signature action already verified ineffective ⇒ intercept immediately and inject strategy-switch guidance (zoom / recall / keyboard nav / scroll); with no effect info, the 3rd repeat is intercepted | Idempotent retries get leeway; blind repetition gets cut |
| **Cross-scene memory false recall**: login-page coordinates recalled for a settings page | Scene-fingerprint bonus: landmarks record the full-screen fingerprint at formation; `recall_ui` matches against the current window fingerprint — same scene (similarity ≥ 0.9) gets a +0.3 strong bonus | Historical coordinates are most trustworthy only when "it's the same screen again" — memory goes from superstition to context-awareness |

Companion: **Token dashboard** — every screenshot anchor carries `context_images: n/limit` so the model always knows its image budget.

## Round 3 — Expectation-Anchored Region-Level Verification

Full-screen fingerprinting hides a flaw: it is insensitive to small local changes (a caret appearing, short text landing) — a 64-bit full-screen hash flips only a few bits and still reads >0.99 similarity, misjudging real effects as blind spots. Three mechanisms complete the perception stack:

| Mechanism | Design | Problem solved |
| --- | --- | --- |
| **Dual-scale verification** | `regionDhash`: fingerprint the neighborhood around the action point separately. Decision matrix: full screen changed = `page-level`; region only = `element-level` (caret/highlight/text); neither = blind spot | Local-feedback misjudgment: the click did land but only a small patch changed → no more false "missed it" reports |
| **Focus tracking** (`focusTracker`) | Click/drag endpoints auto-register a focus (30s expiry); `type_text` needs no coordinates from the model — verification centers on the focus region | Implicit inter-tool context: you almost always type where you last clicked; the faintest change (text landing) gets its own amplifier |
| **Expectation anchoring** (`expected_change`) | New `click_mouse`/`type_text` parameter: declare the expected visual change before acting; the anchor echoes it, `next_step` mandates a verification screenshot, mismatch = partial failure | Upgrades verification from "did anything change" to "did the *expected* change happen" — the model's world model made explicit and checkable |
| **Budget-aware orchestration** | `start_complex_task` gains `time_budget_sec`: subtask boundary clock checks; on expiry, gracefully abort with `[TIMEOUT]` + partial trajectory | The infinite-money-burning problem of long tasks: degrade instead of runaway |

Third-generation anchor effect block:

```json
"effect": {
  "detected": true,
  "scale": "element-level",
  "screen_similarity_pct": 99.8,
  "region_similarity_pct": 71.2
}
```

Full screen barely changed (99.8% similar) while the focus region changed dramatically (71.2%) — a textbook successful focus into an input box. The old version would falsely report a blind spot; the new one precisely identifies an element-level effect.

## Round 4 — Semantic Closure (Text Perception + Visual Diff)

The first three rounds stopped at the pixel layer — "did the change match the expectation" still relied on the model eyeballing images. This round installs **text perception** (local OCR) and **change localization** (visual diff), pushing verification to the semantic layer: the system directly confirms "did the expected content actually appear".

| Mechanism | Design | Problem solved |
| --- | --- | --- |
| **`find_text`**: text → coordinates | Capture a clean screen (no grid overlay) → local OCR → return the **exact center coordinates** of every hit | Elements with text labels no longer rely on coordinate estimation — the biggest source of coordinate hallucination is eliminated |
| **`read_text`**: region text read | Region crop + enlarge + OCR, returns plain text | Use text instead of screenshots when only content matters — order-of-magnitude Token savings |
| **`diff_view`**: visual diff | Last two screenshots, pixel-wise diff → block aggregation → connected-component merge → red-boxed diff image + list of changed-region coordinates | "What did the action actually change" is computed and drawn by the system; the model no longer compares two full screens by eye |
| **Semantic self-check (type_text)** | After typing, automatically OCR the focus neighborhood to verify **the typed text really landed** (no parameters) | Three invisible accidents exposed: typed into the wrong box / IME swallowed characters / focus lost |
| **`expected_text` (click_mouse)** | After clicking, OCR the click neighborhood and check the expected text | Pixel change + semantic hit = double confirmation; semantic mismatch fails even if pixels changed |

OCR is on by default (`enableOcr: true`; language packs download once on first use; `ocrLang: auto` follows the OS locale — `chi_sim+eng` on Chinese systems, `eng` elsewhere). Set it to `false` to opt out. All semantic features degrade gracefully when OCR is unavailable; everything else keeps working. `diff_view` is pure `sharp` — zero extra dependencies.

The final verification stack (four layers):

```
L1 Pixel     dual-scale dHash   — did anything change? at which level (page/element)?
L2 Locating  visualDiff         — exact bounds & center of the change
L3 Semantic  OCR check          — does the change contain the expected text?
L4 Expectation expected_*       — against what the model declared before acting
```

## Round 5 — Self-Evolving Skill Library + Risk-Aware Human-in-the-Loop

Rounds 1–4 improved single-execution quality. This round tackles two higher-order problems: **successful experience cannot be persisted** (the same workflow re-explored from zero every time) and **credential safety** (an agent must not type passwords for humans).

### Self-Evolving Skill Library (Trajectory → Skill → Reliability)

| Stage | Mechanism |
| --- | --- |
| **Induction** | After a complex task succeeds, automatically solidify the trajectory (replayable actions since `markTaskStart`) into a skill: trigger description + step sequence + entry-scene fingerprint; `save_skill` persists arbitrary journal fragments manually |
| **Dedup reinforcement** | Identical step sequences don't create duplicate cards — doing the same workflow three times = one skill verified three times (reliability 3/3), not three orphan cards |
| **Persistence** | With `skillLibraryPath` configured, skills survive across sessions: what the last session learned, the next one uses out of the box |
| **Matching** | `match_skill`: text overlap + Laplace-smoothed reliability + same-screen entry bonus (dHash ≥ 0.9) + recency; a skill is a prior, not a guarantee — anchors still require post-hoc verification |
| **Closed-loop calibration** | Every `run_skill` outcome writes back `successCount/attemptCount` — as the UI evolves and a skill breaks, its reliability decays naturally and its match rank drops; failure hints guide manual repair and re-`save_skill` |

### Risk Gate (Credentials Belong to Humans)

World-class CUA consensus (e.g. Operator): **credential input belongs to the human**. Implemented in two stages, reusing existing infrastructure:

1. **Sensitive-focus marking**: `click_mouse`'s `target_description` hits a risk keyword (password / verification code / 2FA / OTP / API key…, configurable) ⇒ `focusTracker` marks the focus sensitive; the anchor carries `sensitive_focus` and warns
2. **Input interception**: `type_text` into a sensitive focus (or text that itself hits risk semantics) ⇒ returns `ACTION_REQUIRED`, pausing for the human to type personally; **the pending content is never echoed** (`[REDACTED]`)

## Epoch Ψ (Psi): One Brain, Every Platform

The cloud cortex (Epoch Ω) recognized exactly one vendor: Zhipu. This epoch's founding intent is to **bind to no one** — one unified abstraction swallows the vision models of every platform: whoever's key you hold is the brain you use, and when the primary falls, a backup steps up. Nine modules (`src/vlm/providers/`, redistributed through the `providers/index.ts` barrel; each enforced item-by-item by `test/vlm.providers.*.test.ts`):

| Module | Mechanism | Platforms covered |
| --- | --- | --- |
| **Ψ-1 Unified contract `types`** | VisionProvider interface + the key-hygiene law `sanitizeError` (keys never appear on error surfaces or in metering) + full-jitter retry `fetchWithRetry` (retries only 429/5xx/network errors, never timeouts) | All (the protocol base; a leaf module with zero dependencies) |
| **Ψ-2 OpenAI-compatible adapter `openai`** | `/chat/completions` + Bearer auth + `response_format` JSON mode; local services connect keyless | OpenAI / Zhipu / DeepSeek (the company's own brain) / Qwen-compatible mode / Kimi / Doubao Ark / Grok / SiliconFlow / OpenRouter / Ollama / vLLM / LM Studio (one adapter devours the family) |
| **Ψ-3 Anthropic adapter `anthropic`** | `/v1/messages` + `x-api-key` + `anthropic-version` headers + three-field image source; structured output via `tool_use` strong schema (falls back to a prompt suffix when the gateway rejects it), jsonMode simulated via prompt | Anthropic Claude |
| **Ψ-4 Gemini adapter `gemini`** | `models/:generateContent` + the key travels in the `x-goog-api-key` header, never the URL + `inline_data` + `responseMimeType` + `responseSchema` constrained decoding (narrowed to the OpenAPI subset; falls back to a prompt suffix when rejected) | Google Gemini |
| **Ψ-5 Platform registry `registry`** | 14 platform presets + env auto-detection + baseUrl recognition + explicit/baseurl/env four-way resolution + synthesized custom presets | glm / deepseek / openai / anthropic / gemini / qwen / moonshot / doubao / xai / siliconflow / openrouter / ollama / lmstudio / vllm |
| **Ψ-6 Failover pool `failover`** | In-order standbys + reuses `VlmApiBreaker` (tripped lines are skipped) + a ring buffer of switch decisions (latest 10) | Any multi-brain battle sequence |
| **Ψ-7 Probe `probe`** | 1×1 white-image 15s health check + `visionGuessed` verdict + model-list discovery over the three protocols + all-platform parallel checkups | All 14 platforms |
| **Ψ-8 Capability negotiation `capabilityNegotiation` + `modelCaps`** | Single source of model capabilities (prefix-family matching + namespace stripping + no evidence ⇒ unknown, so future model names need zero registration) + empirical discovery of generation ceilings (an explicit cap in the 400 body wins, otherwise halve; bounded to 3 redials) + budget field-name negotiation (`max_completion_tokens`) + thinking disabled for the company brain's structured calls (`thinking:{type:'disabled'}`, self-healing by stripping the field if rejected) + honest failure when reasoning ate the budget (evidence-gated on `reasoning_content` / `finish_reason=length`) | All (the openai / anthropic / gemini protocol adapters and the native GLM path — **four consumers, one implementation**; includes unregistered future models) |

| **Ψ-9/Ψ-10 Coordinate-domain parity + explicit override `coordDomain`** | The R2-1 rescale law lifted into a single leaf, **one implementation shared by both cast points (`castDelegate` / `castProvider`) and both text-extraction paths (the pool's `chatJson` / the singleton's failover arm)**; three-gate safety (family evidence + parseable request-image dimensions + a per-node 0-1000 integer signature) — nodes that pass are rescaled by ×(W/1000, H/1000) and annotated `qwen-coord-rescaled`, insufficient evidence leaves values untouched and annotates `coord-domain-ambiguous`; family-forward compatibility (namespace stripping + the whole `qwen\d+-vl` domain including future codenames). **Ψ-10 supplies the third discovery path legislated by the capability table — "explicit override"** (the coordinate domain can be discovered neither by a probe checkup nor by 400 negotiation): the knob `vlmCoordDomain` = `auto` (default, family evidence only) / `thousand` (supplies the family-evidence gate, the other two gates unchanged ⇒ any future name can be rescaled, honestly attributed as `coord-domain-rescaled`) / `pixel` (the user declares pixels ⇒ zero touch, no annotation), injected at cast time by `configureVlm` so all four paths honor it | The qwen thousand-domain family (including `Qwen/Qwen*-VL` and future codenames served by SiliconFlow / OpenRouter / Ollama / vLLM / LM Studio / custom gateways) **plus any unregistered/future brain declared via `vlmCoordDomain` (including the company's `deepseek-v9-*`)**; zero touch on non-thousand-domain platforms and on `ok:false` replies |

| **Ψ-11 Vision capability into the consumption face + all-vision-model evidence `modelCaps.vision`** | The capability table's `vision` verdict had **zero consumers repo-wide** (the field law "no ⇒ sending an image is doomed; don't burn the call" had no enforcement face). This fix wires it into local auto-adoption `autoAdopt.pickVisionModel`: **exclude documented blind brains** (`vision==='no'` — never adopt a text-only model as the vision brain, which would burn a doomed call on every subsequent screenshot) and **prefer documented vision brains in the no-name-match fallback** (`vision==='yes'`, sort-deterministic ⇒ vision models whose names lack vl/vision, like `gemma3:4b` / `glm-4v-flash`, are no longer beaten by an alphabetically-earlier blind model); the `VISION_MODEL_RE` name signal stays the primary, value-for-value (Λ-1j zero regression). It also **extends the vision verdict to every vision default model in the registry, on official-doc evidence**: the gpt-4o/4-turbo/4.1/4.5 family, claude-3+/4, gemini-1.5+/2+/3, doubao-vision, grok-vision, kimi-latest + moonshot-v1-vision-preview, gemma3 4b/12b/27b — **surgical family regexes exclude text-only variants** (gpt-3.5 / base gpt-4 / claude-2 / gemini-pro / doubao-pro / grok-2 / gemma3:1b etc. are never guessed `yes`), claiming only vision (ceiling/coordinate-domain stay unknown/null without evidence) | Every registry platform's vision default-model family + common local vision brains (Ollama/LM Studio/vLLM auto-adoption); text-only brains honestly excluded |

### The compatibility layer's vital points (all five held)

`GlmClient` keeps the same class name and every export; the constructor delegates to the matching adapter by platform, and the **default glm path stays byte-for-byte unchanged** (error prefixes / meter kind / GLM env-var semantics as-is). `getGlmClient` default resolution is enhanced — GLM env first, otherwise env auto-detection of the other platforms; `isGlmConfigured` is upgraded to mean "any cloud brain available" (still mints no singleton). The entire system (`ask_screen` / grounding / semantic-OCR fallback / verdict / consultation / autonomy policy advice) lights up automatically with any platform's key — zero changes on the consumer side. Tests stay fully offline: `fetchImpl` injection + env save/restore.

### Usage

Any one of three ways lights it up:

```yaml
# Way 1: single-platform env (zero config) — any platform key present in env is auto-detected and lights up the whole system
#   GLM_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY / DASHSCOPE_API_KEY …
config:
  # Way 2: vlmProvider names the platform explicitly (empty = auto-detect)
  vlmProvider: 'openai'      # or anthropic / gemini / qwen / moonshot / doubao / xai /
                             #    siliconflow / openrouter / ollama / lmstudio / vllm
  # Way 3: add a fallback chain — when the primary falls, backups step up (breaker skips lines in order)
  vlmFallbackProviders: 'anthropic,gemini'   # CSV fallback chain
  # Ψ-10: for future models / local fine-tunes the capability table has no evidence for, declare the reply coordinate domain from the vendor's docs
  vlmCoordDomain: 'auto'     # auto (default, family evidence only) / thousand (0-1000 normalized, rescaled to pixels) / pixel (already pixels, zero touch)
```

New tool `vlm_platforms({ probe: true })`: lists the configuration status and health of the 14 platforms (a 1×1 white-image parallel checkup with a 15s timeout — real screen content is never sent), plus the currently active platform and the fallback provider pool's health. Judgment numbers: the vlm family — 250 tests, 0 failures (Ω's original 127 + providers 115 + universal 8; providers per-file 14/19/24/21/8/11/18); typecheck 0 errors; smoke — 163 modules.

## Epoch Δ (Delta): The Global Lift

With the organ era complete, this epoch forges **no new organ**: five audit agents swept the entire repository and produced 52 evidence-backed improvement points, landed in parallel by cluster — every existing organ, sharpened.

Six security fixes headline the campaign: replay/skill execution bypassing the gate (a shared `actionGate` now runs ahead of `replayOne` — dangerous steps without a token are intercepted, `replay_actions`/`run_skill` fail fast); the approval-token double-spend window (an in-flight reservation in `beginAttempt` — a concurrent same-token click dispatches exactly once); asymmetric full-width folding in riskGate (normalization iterated to a fixed point — ｓｕｂｍｉｔ confusable variants no longer escape); dragMouse's zero screening (target description + danger-word checks added); key-scrub fallback on the anthropic/gemini error surfaces; and the popup auto-click scan gap (确定/同意/是 join the confirmation vocabulary; 恢复出厂/重置系统 join the irreversible one — "OK, restore factory settings" is no longer judged benign).

Correctness and performance: the always-true RRF filter in failureMemory, the mis-framed subconscious pHash, actionVerifier's degenerate-fingerprint false positives (which burned approval tokens), doctorChannel's dead same-chain receipt coalescing revived (the T-3 assertion upgraded to a live implementation), journal.reset's taskDescription residue, openai maxTokens 1024→2048, and the LM Studio/vLLM probe no longer guessing gpt-4o-mini; BM25 O(N²)→O(N), a policyEngine tokenization WeakMap cache (zero drift on the closedloop bench), OCR negative caching over the legacy path, journal mkdir made once, and an input gate capping ncd lzCount at O(n³). Governance: four more singleton reset seams in the unload disposer, dual-track rerouting advice from `start_complex_task` to `autonomous_run`, pid-verified service liveness (a port squatter surfaces in 142ms instead of an 8s false wait; `/health` gains a pid field), organCensus de-decorated (4 real self-checks + 29 honestly static), vlmMeter wired into `configureVlm`, the constitution's `effectiveRiskTier` written back into trajectories. Honest rejections: `Object.freeze(system)` (would kill the test-injection seam); organ-API "dead export" cleanup (a delivery surface, not dead code); pooled-telemetry GPD divide-and-conquer (deferred). Judgment numbers: epochDelta four families — 35 tests, 0 failures (safety 10 / perimeter 10 / infra 7 / perception-memory 8); vlm 250→258 (+8); autonomy 171→189 (bench 7 included, +18) ≈ 61 net-new; full suite — 941 tests, 0 failures (14 platform skips); typecheck 0 errors.

## Epoch Σ (Sigma): The Capability Lift

Delta sharpened the existing organs; Sigma raises every module family one capability — seven lifts, all incremental, all byte-identical by default (no `display` argument and no new config ⇒ the exact Delta end-state). **Σ-1 ensemble court** (`src/vlm/providers/ensemble.ts`): multiple platform vision models answer in parallel; normalizedLevenshtein ≥0.7 union-find clustering issues unanimous/majority/split verdicts, judgments go by majority vote (ties → uncertain, `dissents` names the minority), and element lists from several brains fold through the real `arbitrateElements`. **Σ-2 autonomy gym** (`src/autonomy/gym.ts`): mulberry32 deterministic task generation + four worlds (wizard / popup-maze / scroll-hunt / danger-gate) + sharp-synthesized frames, all injected — the autonomy loop evolves itself offline (wizard achieved in 3 steps; popup-first law pays one extra step and still succeeds; scroll-hunt triggers the strategy-switch law; the danger-gate click ledger proves "Pay now" is never clicked under the constitution's hard law). **Σ-3 resume**: append-only JSONL pilot records (begin/step/finish event lines replayed on load, disk failure degrades to memory) + a `resume_token` anchor + `autonomy_resume(token)` restoring criteria history and bounded semantic-update history/deduplication without replaying amendments or acknowledgements; already-met criteria remain historical claims until one fresh frame re-verifies every criterion at terminal evaluation; new config `autonomyTracePath`. **Σ-4 plan self-healing** (`orchestrator.ts`): a failed subtask no longer fails fast immediately — one contextual replan (closure guard: healed at most once), the failed line re-marked `[RECOVERED]` with the failure text preserved; no chat / already healed / empty or cyclic plan ⇒ the original fail-fast, verbatim. **Σ-5 multi-display awareness**: the `display` parameter runs the whole chain (screen.py / routes.py / adapter / physicalBackend / take_screenshot), cropping by monitor rectangle at the very source in the full-screen virtual coordinate system — and along the way unearthed and fixed a latent bug where `/displays` had never actually worked (ctypes lacks a MONITORINFO struct, so enumeration was always empty — hand-written MONITORINFOW) plus a DPI logical/physical pixel mismatch (bounding-box proportional mapping). **Σ-6 HMAC challenge-response identity**: the liveness probe sends a random nonce; the service signs it HMAC-SHA256 with the shared key; `timingSafeEqual` verifies — curing Delta's leftover launcher-alias pid blind spot (foreign pid + correct proof = healthy; wrong proof fails fast as `port_squatted`; old services fall back to pid equality). **Σ-7 telemetry dashboard**: `metrics_dashboard(section?)` renders a four-pane ≤80-column text dashboard (tool-latency percentiles / cloud-brain usage / autonomy track record / guard-interception counts), with the guard deny branch feeding `telemetry.note`. Judgment numbers: 63 Sigma tests (ensemble 16 / gym 8 / plan 7 / resume 7 / identity 11 / display 9 — real FastAPI end-to-end included / dashboard 5); new tools `autonomy_resume` and `metrics_dashboard`, plus `take_screenshot`'s `display` parameter; new config `autonomyTracePath`.

### Host tutorial action gate (explicit programmatic assembly)

The default plugin assembly injects no tutorial port and preserves the previous dispatch contract. A host that owns the tutorial source, step identity, instruction, cursor, and persistence can assemble the public tools subpath; `autonomous_run` and `autonomy_resume` share the same port:

```ts
import { buildAllTools } from 'dsh-computer-use-plugin/tools';
import type { TutorialStepPort } from 'dsh-computer-use-plugin';

const tools = buildAllTools(config, {
  tutorialSteps: myHostTutorialPort, // host-owned TutorialStepPort, never model-supplied
  tutorialGateTimeoutMs: 5_000,
});
```

Every action entering `execute` first passes `authorize(request)`, which receives the exact goal, ordered criteria, `specRevision`, candidate action, and `requestedAt`. The host returns `allow` or `block` plus trimmed non-empty `stepId`, `source`, and `instruction` (maximum 128/128/500 characters). After `allow`, an executor without its own freshness boundary rechecks the frame when `preDispatchFrameHash` is available; a changed or unreadable frame, or a specification revision during authorization, invalidates the action. The original port object captured at authorization then receives `acknowledge(authorization, result, pilotId)` even if the dependency's port is later cleared. The next action waits for settlement.

Refusal, malformed replies, authorization/settlement timeout, settlement `false`, and thrown settlement errors all fail closed and stop later dispatch. Settlement accepts only `true` or `undefined`; other runtime values such as `null`, numbers, strings, objects, or arrays are rejected. `tutorialGateTimeoutMs` accepts only finite positive numbers no greater than Node's timer limit of `2_147_483_647`; invalid, non-positive, non-finite, or excessive values fall back to 5000ms for both authorization and settlement. An already-executed physical action remains in the trajectory when settlement fails. If `execute` throws or omits `outcome`, the attempt is normalized to an `error` result and settled before the existing failure-stop and step-budget rules run, so partial physical execution cannot skip host settlement. Unreadable port method getters and explicitly supplied malformed values such as `null` also block before authorization instead of being treated as an absent port. Tool JSON schemas expose no tutorial port, authorization, or settlement fields, so the model cannot mint a tutorial source, step identity, or result. `wait` and `escalate` do not enter `execute` and are outside this action gate; the port neither advances the host's step cursor nor declares tutorial completion.

#### Web tutorial source production chain (explicit programmatic assembly)

The root entry point exports `parseWebTutorialHtml`, `loadWebTutorial`, and `createWebTutorialPort`. A host can load bounded HTML over HTTPS, parse semantic steps, and cast the resulting document directly into the action-gate port:

```ts
import { createWebTutorialPort, loadWebTutorial } from 'dsh-computer-use-plugin';
import { buildAllTools } from 'dsh-computer-use-plugin/tools';

const document = await loadWebTutorial({ url: 'https://guides.example.test/forms/update.html' });
const tutorialSteps = createWebTutorialPort({
  document,
  inputs: { full_name: 'Ada', state: 'CA' },
  goal: 'Update the form from the guide',
  successCriteria: ['The form is updated'],
});
const tools = buildAllTools(config, { tutorialSteps });
```

The parser accepts a deterministic HTML semantic subset: it prefers `article`, then `main`/`body`, and consumes direct `li` children of the first ordered list. It supports `data-step-id`, `label[for]`, `input`/`select`/`textarea`, `required`, `placeholder`, `data-condition`, and select options, without executing scripts or rendering dynamic JavaScript. `data-condition` is a restricted expression: only `==`/`!=` comparisons on known field names, bare or quoted string literals, `&&`/`||`, and parentheses are accepted. `&&` binds more tightly than `||`; escapes, calls, `eval`, and arbitrary JavaScript are rejected, with limits of 500 characters, 64 tokens, and 16 nesting levels. Evaluation is three-valued (`true`/`false`/unknown): unknown facts fail closed, while `false && unknown` is false and `true || unknown` is true.

A host may supply synchronous or asynchronous `observeForm()` returning `{ values, visibleFields? }`, re-observed for every authorization. Live values override static inputs; when supplied, `visibleFields` is the authoritative visibility snapshot and also hides unconditional fields. Unknown names, duplicate visible names, non-string/overlong/control-character values, and malformed snapshots are rejected. Hidden or inactive fields cannot be typed. Clicking a field may focus it, but non-field clicks cannot advance while required inputs remain. Unconditional `{{name}}` placeholders still require exact host inputs at construction; conditional placeholders may be deferred unless the same placeholder is used unconditionally in any step, and an active branch with a missing input blocks. The cursor advances only after every active, required, placeholder-backed field in the step has been typed successfully. Hiding a field clears its prior fill record, so reactivation requires typing it again. `no_effect` retries in place, `error`/`regress` stops the chain, and completion blocks further authorization. This slice consumes explicit structured conditions only: it does not infer natural-language conditions and does not complete a real DS-160/Task 098, captcha, or dynamic-form workflow.

Text-like fields support `text`, `search`, `email`, `tel`, `url`, `password`, and `textarea`, with `minlength`/`maxlength` constrained to 0..500 UTF-16 code units. `number`, `date`, and `time` consume `min`/`max`/`step`. Selection fields support `select`, `checkbox`, and `radio`; unsupported input types such as file, select `multiple`, length/pattern/range attributes on selection fields, `type` on textarea, and attributes outside their applicable types reject the document rather than silently degrading.

Selection retains the global `click` action and adds no action kind: `target.label` or `target.name` must identify exactly one field, and `payload` carries its exact exported option value. A select uses `{ value: 'US' }` and forbids `checked`; a checkbox uses `{ value: 'notice', checked: true | false }`; a radio permits only `{ value: 'email', checked: true }`, never `checked: false` as an uncheck. Option identity is case-sensitive, with no natural-language guessing. Select option values default to normalized option text; checkbox/radio values default to `on`. Explicitly same-`name` radios form one field and must share a condition and control type. A click without a choice payload is only focus and never counts as filled; `type` is rejected for selection fields. Options must be unique, nonempty, at most 128, and at most 500 characters each.

Optional selection fields accept an empty construction input for an unchecked/unselected state; clearing a required field triggers its required constraint and blocks. A choice requires an exact target value already bound in `inputs`; observation alone cannot authorize it. Unknown observed values for fields with declared options block settlement. A successful choice records its settled value over stale observations, then re-runs `observeForm()` to adjudicate newly activated conditions without skipping required fields. Failed re-observation does not advance, and concurrent authorization is rejected during it. Host `invalidFields` still overrides a locally valid choice. This slice closes tutorial selection authorization and settlement only; it is not real browser option click or keyboard driving.

`pattern` is a code-point full match compiled to a bounded NFA, never an arbitrary backtracking JavaScript regular expression. It supports literals, `.`, classes/ranges/negation, `\d`/`\w`/`\s`, `\n`/`\r`/`\t`/`\f`/`\v`, escaped punctuation, groups, `?`/`*`/`+`/`{m}`/`{m,n}`/`{m,}`, and top-level `^`/`$`. Alternation, lookaround, backreferences, Unicode property escapes, unknown escapes, nested classes, and duplicate quantifiers are rejected. Limits are 256 pattern characters, 128 tokens, 32 repetitions per quantifier, and 4352 NFA states. Numbers use exact BigInt decimal rationals with an optional minus sign, decimals, scientific notation, and absolute exponent limit 1000. Dates strictly validate real `YYYY-MM-DD` calendar days and leap years, with positive whole-day steps. Times accept `HH:MM` or `HH:MM:SS[.fraction]`, using decimal seconds for bounds and steps. The step base is `min`, or otherwise 0 for number, 1970-01-01 for date, and 00:00 for time. Email uses the simple HTML email grammar; URL uses WHATWG parsing and rejects whitespace. Every static exact input is validated at construction, including inputs for hidden branches.

`observeForm()` may also return `invalidFields?: readonly string[]`, which must contain known, unique field names and is the authoritative host-invalid snapshot. Only active fields are adjudicated; local constraint failures and host reports are unioned. Successfully typed fields use their construction-validated bound values to avoid repeated false failures from stale observations, but a host-invalid report still overrides them. Non-field clicks are blocked while an active field is invalid or an active branch lacks input. Typing is blocked when the host explicitly reports the target invalid; a purely local invalid observation may be repaired by focusing the field with a statically valid bound value. `acknowledge(progress)` advances only when all required placeholder fields are filled and the authorization snapshot contains no invalid fields.

Loading permits only HTTPS without credentials/fragments, UTF-8 `text/html` or `application/xhtml+xml`, and rejects redirects and non-identity content-encoding. URLs are limited to 2048 characters, HTML to 1 MiB by default and 4 MiB at most, with at most 128 steps, 32 fields per step, 20,000 nodes, and depth 128; instructions are limited to 500 characters. Localhost, `.localhost`, `.local`, private, and reserved addresses are rejected, every DNS result must be public, and the default undici transport pins the first validated address. A custom transport is a host-trusted injection surface, never model-controlled; supplying a resolver still enforces the public-address adjudication. Request and body reading share one deadline, and timeout aborts the transport and cancels a locked reader.

#### PDF tutorial source production chain (explicit programmatic assembly)

The root entry point and autonomy barrel export `parsePdfTutorial(bytes, options)`. The host reads local PDF bytes and supplies a trimmed `source`; the result is the same `WebTutorialDocument` used by the Web path and can be passed directly to `createWebTutorialPort`:

```ts
import { readFile } from 'node:fs/promises';
import { createWebTutorialPort, parsePdfTutorial } from 'dsh-computer-use-plugin';

const document = await parsePdfTutorial(await readFile('guide.pdf'), { source: 'guide.pdf' });
const tutorialSteps = createWebTutorialPort({
  document,
  inputs: { email: 'ada@example.test' },
  goal: 'Update the account from the PDF guide',
  successCriteria: ['The account is updated'],
});
```

The parser uses a pinned PDF.js Node legacy build and extracts only text-bearing pages. It accepts unique consecutive numbering from 1 (`1.`, `1)`, `1、`, `Step 1:` and related markers), unnumbered continuation lines, PDF Title metadata, `{{name}}`/`{{name}}*` required placeholders, and Chinese/English quoted targets. Input is copied into a snapshot before asynchronous parsing. Default and maximum input size are both 16 MiB, with at most 128 pages, 200,000 text items, 1,048,576 text characters, 2,000 characters per line, 500 characters per instruction, and 16 targets. `timeoutMs` defaults to 5000 and accepts 1–60000; `maxBytes` and `maxPages` may only tighten the defaults. Empty sources, non-byte input, non-PDF data, truncation without an EOF marker, encrypted trailers, scanned/textless files, missing or duplicate numbers, over-limit content, and malformed placeholders are rejected. Invalid option bounds fail closed before parsing.

Timeout aborts subsequent asynchronous work and destroys the PDF.js loading task. Synchronous CPU work already underway cannot be forcibly interrupted, so this is not a hard real-time guarantee; byte, page, and text limits remain necessary defenses. The text slice excludes OCR, password attempts, complex multi-column/table/footnote layout understanding, previous-work style inference, and the complete OSWorld 2.0 Tutorial Following family; scanned/textless files use the separate OCR entry below without changing the rejection contract of `parsePdfTutorial`.

The root entry point and autonomy barrel also export `parsePdfTutorialForm(bytes, options)`, which produces bounded field metadata from real AcroForm widgets:

```ts
import { parsePdfTutorialForm } from 'dsh-computer-use-plugin';

const form = await parsePdfTutorialForm(await readFile('form.pdf'), { source: 'form.pdf' });
```

The result contains `schemaVersion: 1`, `source`, `fields`, and `truncated: false`. Each field has `name`, `label`, `type`, `required`, `readOnly`, and per-widget `page/rect/hidden`; choice fields add `options[{value,label}]`, while checkbox/radio fields add deduplicated `exportValues`. Supported types are text, password, checkbox, radio, button, combobox, listbox, and signature. Same-named fields are grouped across pages; conflicting type, required/read-only state, labels, or options fail closed. Default and maximum limits are 512 fields, 4096 widgets, 256 options per field, 128 field-name characters, 500 label/option characters, and 65536 option characters per field; `maxFields/maxWidgets` can only tighten the limits, exact boundaries pass, and one extra item is rejected. PDF JavaScript evaluation is disabled and button actions are not executed. The implementation consumes only field identity, option, and export-value metadata; it does not consume, return, or persist current/default field values, and fields without explicit tutorial-step binding are not invented as actions. This result is bounded structural evidence, not automatic form filling, field-value authorization, or complete Tutorial Following.

The root entry point and autonomy barrel also export `parsePdfTutorialOcr(bytes, options)` for scanned or image-based tutorial PDFs:

```ts
import { createWebTutorialPort, parsePdfTutorialOcr } from 'dsh-computer-use-plugin';

const parsed = await parsePdfTutorialOcr(await readFile('scanned-guide.pdf'), {
  source: 'scanned-guide.pdf',
  title: 'Account update guide', // optional: overrides PDF Title
});
const tutorialSteps = createWebTutorialPort({ document: parsed.document });
```

PDF.js and Canvas render each page to a white-background PNG, which is passed to the existing `readTextImage` by default. That chain verifies the server OCR receipt's input SHA-256 and pixel dimensions; server failure falls back only to legacy OCR of the original PNG, never to the live UI tree or a new screenshot. Only unique consecutive explicit numbering from 1 is accepted. Word-level `words` are the sole text evidence; raw `text` is never substituted. Low-confidence/assumed-confidence words, invalid normalized geometry, cross-column ambiguity, unmarked full pages after a step has started, prohibitive instructions, malformed placeholders, and over-limit content are rejected. Video and PDF OCR share the same strict word-evidence parser. The result contains `schemaVersion: 1`, `source`, `document`, per-page `page/width/height/sha256/text/wordCount`, and `truncated: false`.

The entry reuses the 16 MiB input, 128-page, encryption-rejection, and total-deadline boundaries; OCR `timeoutMs` defaults to and is capped at 60000ms. `renderScale` defaults to 2 and is capped at 16; default/maximum side length is 4096/8192 and default/maximum pixels are 16000000/32000000. Each PNG defaults to at most 16 MiB and the all-page total to 64 MiB. Oversized page geometry reduces the render scale, while byte overruns are rejected; pages, steps, and images are never silently truncated. This entry does not promise arbitrary multi-column/table/handwriting/formula layout understanding, password attempts, automatic AcroForm filling, conditional-field inference, template-style transfer, or complete Tutorial Following.

#### PPTX completed-work style evidence (explicit programmatic assembly)

The root entry point and autonomy barrel export `extractPptxWorkedExampleTemplate(bytes, options)`. The host supplies the bytes of a completed local PPTX:

```ts
import { extractPptxWorkedExampleTemplate } from 'dsh-computer-use-plugin';

const template = await extractPptxWorkedExampleTemplate(pptxBytes, {
  source: 'quarterly-report.pptx',
});
console.log(template.themes, template.masters, template.layouts, template.slides);
console.log(template.fonts, template.colors, template.parts);
```

The result contains `schemaVersion: 1`, `source`, `automaticApplication: false`, package SHA-256/byte/count evidence, theme fonts and colours, master-to-layout/theme relationships, placeholders, slide layout and explicit font/colour counts, plus byte counts and SHA-256 digests for every selected part. Part names are canonical lowercase and part evidence is sorted by path. Theme fonts and explicit fonts are aggregated separately, same-name fonts merge theme roles, and every master theme is recorded rather than only the primary theme.

The parser reuses the bounded OPC reader and validates stored/deflated entries, CRC/size, case-insensitive duplicates, encrypted/macro-enabled packages, and relationship integrity. The root officeDocument, presentation main part, master/theme/layout back-links, and slide/layout bindings fail closed. External relationships, missing parts, duplicate IDs, DTD/ENTITY/CDATA, malformed XML, and corrupt packages are rejected. Input defaults to and is capped at 16 MiB; selected parts default to 256 with a 512 maximum and total 32 MiB; XML tokens default to 1,000,000 with a 2,000,000 maximum. Limits are 128 slides, 128 masters, 512 layouts, 128 themes, and 256 fonts/colours by default with 512 maxima. `maxBytes`/`maxXmlTokens`/`maxSlides`/`maxMasters`/`maxLayouts`/`maxThemes`/`maxFonts`/`maxColors` may only tighten defaults; `maxSelectedParts`/`maxSelectedBytes` may be adjusted within their hard maxima.

This entry produces machine-consumable style and format evidence only. It does not apply themes, modify presentations, replace layout-semantic understanding, or claim complete Tutorial Following. Equivalent DOCX/XLSX templates, automatic style transfer, and real OSWorld 2.0 end-to-end reproduction remain open.

#### PPTX completed-work instantiation (explicit programmatic assembly)

The root entry point and autonomy barrel export `instantiatePptxWorkedExample(bytes, options)`. After validating the complete OOXML package, it clones every part and replaces only explicit text in slide paragraphs:

```ts
import { instantiatePptxWorkedExample } from 'dsh-computer-use-plugin';

const instantiated = await instantiatePptxWorkedExample(pptxBytes, {
  source: 'quarterly-report-filled.pptx',
  replacements: [
    { from: 'Quarterly Report', to: 'Annual Review & <Outlook>' },
    { from: 'Draft', to: 'Final', all: true, slide: 2 },
  ],
});
await writeFile('quarterly-report-filled.pptx', instantiated.bytes);
console.log(instantiated.package, instantiated.replacements, instantiated.changedParts);
```

The match domain is the decoded concatenation of all `<a:t>` runs inside each `<a:p>`, so replacements may cross runs. New text enters the first overlapping run and the other overlapping runs are emptied; run properties, masters, layouts, themes, fonts, colours, and every untouched part remain byte-identical. Entity and UTF-16 non-BMP boundaries map back to raw XML offsets, and output escapes `&`, `<`, and `>`. Rules apply in array order to the current text, duplicate `from` values are rejected, multiple matches require explicit `all:true`, and `slide` is a 1-based slide scope.

Input reuses the 16 MiB, 4096-entry, ZIP32/CRC, macro, and relationship-graph checks. There are 1–256 rules, `from` is 1–4096 characters, `to` is 0–16384, `slide` is 1–128 and cannot exceed the actual slide count, and `maxOutputBytes` defaults to and is capped at 32 MiB. Output is a deterministic stored ZIP32 archive preserving original part names, then revalidated as both a ZIP/CRC package and a complete PPTX template. The result contains source/output SHA-256, byte and entry counts, per-rule occurrences and slides, before/after changed-part digests, and the untouched-part count. Missing or ambiguous matches, invalid Unicode/XML text, unknown options, corrupt packages, and over-limit output fail closed with `PptxWorkedExampleInstantiationError.kind`. This entry does not infer tutorial content, choose replacement text, alter master semantics, or claim complete Tutorial Following.

#### PPTX new-slide synthesis (explicit programmatic assembly)

The root entry point and autonomy barrel export `appendPptxWorkedExampleSlide(bytes, options)`. It clones a host-selected existing slide and appends the new page to the presentation:

```ts
import { appendPptxWorkedExampleSlide } from 'dsh-computer-use-plugin';

const appended = await appendPptxWorkedExampleSlide(pptxBytes, {
  source: 'annual-review-with-new-slide.pptx',
  templateSlide: 1,
  slideName: 'Annual Report',
  replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
});
await writeFile('annual-review-with-new-slide.pptx', appended.bytes);
console.log(appended.slide, appended.package, appended.replacements, appended.addedParts);
```

`templateSlide` is 1-based. Input is capped at 128 slides and append is rejected at the cap. The new page reuses the template's layout/master/theme relationships and recursively clones internal targets such as images, notes, charts, and embedded workbooks. A source→clone map handles cycles such as notes pointing back to their slide. Cloned media receive deterministic `_dsh<new-slide-index>` names with numeric collision suffixes. The implementation allocates a unique slide part, slide id, and presentation relationship id, then updates `ppt/presentation.xml`, `ppt/_rels/presentation.xml.rels`, and `[Content_Types].xml`. An omitted `slideName` preserves the template name bytes; an explicit name is XML-attribute escaped.

`replacements` accepts 0–256 rules scoped only to the new clone, retaining cross-run, entity, non-BMP, sequential, ambiguity, and `all` semantics without a cross-slide `slide` scope. Output reuses the 16 MiB input, 32 MiB output, ZIP32/CRC, macro, and relationship-graph checks, preserves untouched parts byte-for-byte in a deterministic stored ZIP32 archive, and re-runs complete PPTX template extraction to verify the final slide index, part, layout, and explicit styles. The result contains source/output SHA-256, byte and entry counts, new-slide identity, replacement evidence, before/after changed-part digests, added-part digests, and untouched-part count. Invalid options, dangling relationships, missing or ambiguous matches, corrupt packages, exhausted slide-id space, and over-limit output fail closed. The API does not choose a template or text, infer animations, SmartArt, OLE, or arbitrary layouts, claim real PowerPoint/LibreOffice rendering, or complete Tutorial Following.

#### ODP completed-work style evidence, instantiation, and new-slide synthesis (explicit programmatic assembly)

The root entry point and autonomy barrel export `extractOdpWorkedExampleTemplate(bytes, options)`, `instantiateOdpWorkedExample(bytes, options)`, and `appendOdpWorkedExampleSlide(bytes, options)`. They extract style evidence from a completed ODP, clone the original package and replace slide-paragraph text, and clone a new slide from a host-selected existing page, respectively:

```ts
import { extractOdpWorkedExampleTemplate, instantiateOdpWorkedExample, appendOdpWorkedExampleSlide } from 'dsh-computer-use-plugin';

const template = await extractOdpWorkedExampleTemplate(odpBytes, {
  source: 'quarterly-report.odp',
});
const instantiated = await instantiateOdpWorkedExample(odpBytes, {
  source: 'annual-review.odp',
  replacements: [
    { from: 'Quarterly Report', to: 'Annual Review & <Outlook>' },
    { from: 'Draft', to: 'Final', all: true, slide: 2 },
  ],
});
console.log(template.masterPages, template.layouts, template.styles, template.fonts, template.colors);
console.log(instantiated.package, instantiated.replacements, instantiated.changedParts);
const appended = await appendOdpWorkedExampleSlide(odpBytes, {
  source: 'annual-review-with-new-slide.odp',
  templateSlide: 1,
  slideName: 'Annual Report',
  replacements: [{ from: 'Quarterly Report', to: 'Annual Review & <Outlook>' }],
});
console.log(appended.slide, appended.package, appended.replacements);
```

ODF validation requires `mimetype` to be the first ZIP entry, stored without an extra field, with exactly `application/vnd.oasis.opendocument.presentation`. `content.xml`, `styles.xml`, and `META-INF/manifest.xml` are required; the manifest root media type and both XML declarations must match. The bounded ZIP32 reader validates CRC, size, case-insensitive duplicates, encryption, and unsupported compression. XML rejects DTD/ENTITY/CDATA, malformed structure, unknown entities, and invalid characters; elements and attributes resolve by namespace URI rather than fixed prefixes. Unbound prefixes, invalid QNames, empty prefixed bindings, reserved-namespace misuse, and duplicate expanded attributes are rejected. Extraction returns master pages, page layouts, styles, fonts, colours, slide paragraphs, package SHA-256, and hashes for every part. Dangling master/layout/style/parent-style references fail closed.

Instantiation matches each `<text:p>`'s synthetic text, including nested spans, entities, `text:s`, tabs, line breaks, and non-BMP characters. Cross-fragment matches insert into the first overlapping fragment and clear later ones while retaining unmatched text. Rules apply sequentially to current text; duplicate `from`, missing matches, and default ambiguity are rejected. `all:true` explicitly permits all matches and `slide` is 1-based. Input defaults to and is capped at 16 MiB; XML tokens default to 1,000,000 with a 2,000,000 maximum; slides/masters are capped at 128; styles default to 2048 with a 4096 maximum; fonts/colours default to 512 with 1024 maxima. Instantiation accepts 1–256 rules, `from` is 1–4096 characters, `to` is 0–16384, and output defaults to and is capped at 32 MiB. Output is a deterministic stored ZIP32 preserving original entry names/order, first-entry mimetype, and every untouched part byte-for-byte, followed by complete ODP re-extraction. The result contains source/output hashes, replacement occurrences/slides, changed-part hashes, and untouched-part count. This entry does not infer tutorial content, choose replacement text, synthesize arbitrary masters/layouts, or claim complete Tutorial Following; real LibreOffice rendering and OSWorld 2.0 end-to-end reproduction remain open.

`appendOdpWorkedExampleSlide` requires a 1-based `templateSlide`, clones the complete `<draw:page>`, and appends it to the presentation. It preserves `draw:master-page-name`, `draw:style-name`, frame/text-box/span structure, and existing font, colour, layout, and master references exactly rather than approximating a style. An omitted `slideName` generates a unique `<template name> Copy`; explicit duplicates are rejected. Namespaced `id` attributes in the clone are deterministically remapped to avoid collisions with source identities. `replacements` accepts 0–256 rules scoped only to the new clone, retaining cross-span, entity, non-BMP, sequential, ambiguity, and `all` semantics without a cross-slide `slide` scope. Input is capped at 128 slides and further append is rejected at the cap. Output remains deterministic stored ZIP32 with original part names/order and untouched bytes, followed by complete verification of the final slide index and name. The API does not choose a template or tutorial content, validate real LibreOffice rendering, or migrate arbitrary ODF layouts, animations, or embedded objects.

#### Video tutorial timing evidence (explicit programmatic assembly)

The root entry point and autonomy barrel export `analyzeVideoTutorial(bytes, options)`. The host supplies video bytes and a trimmed source. A fixed `python -m dsh_physical.video_tutorial` child process uses the project Python environment's OpenCV; it does not start the resident D-5 service:

```ts
import { readFile } from 'node:fs/promises';
import { analyzeVideoTutorial } from 'dsh-computer-use-plugin';

const timing = await analyzeVideoTutorial(await readFile('demo.mp4'), {
  source: 'demo.mp4',
});
console.log(timing.video, timing.cuts, timing.motionSegments);
```

The result uses the nominal CFR `frame-index/fps` time basis and contains dimensions, fps, frame count, duration, input SHA-256, per-frame mean absolute grayscale delta, hard-cut frame/time pairs, and continuous motion segments. Default and maximum input size are both 64 MiB. Defaults are 12,000 frames, 120000ms, side 1920 and 2,000,000 pixels; hard maxima are side 7680 and 33,000,000 pixels. Analysis images are at most 160×90 grayscale, with cut threshold 0.4 and motion threshold 0.002. `timeoutMs` defaults to 60000 and accepts 1–120000; `maxBytes`/`maxFrames`/`maxDurationMs` may only tighten their defaults, while `maxSide`/`maxPixels` may be adjusted within their hard maxima. A motion segment starts at the frame before its first changing transition and ends at the frame after its last changing transition, so its duration is `(endFrame-startFrame)*1000/fps`.

Input is snapshotted before asynchronous analysis. The child has fixed arguments, no shell, stdin video bytes, an isolated temporary root, and stdout/stderr limits of 4 MiB/64 KiB. Node strictly validates the returned source identity, shape, frame-delta continuity, cuts, and motion segments; timeout kills the child and is classified before its exit status. Python checks a monotonic deadline around native reads, but an already-blocked OpenCV `read()` cannot be preempted, explicitly reported as `nativeReadPreemptible: false`. `DSH_PYTHON` selects the interpreter, and `python_service` ships in the npm package.

The same module exports `extractVideoTutorialFrames(bytes, options)`. Within the same deadline budget it first completes temporal analysis, deduplicates candidates in fixed priority order (first frame → hard cuts → each motion segment's start/middle/end), then performs a second sequential decode in frame-index order. Each `images[]` item carries `frameIndex/timeMs/reasons/width/height/encoding/sha256/bytes`; SHA-256 covers JPEG bytes, not raw pixels, and time remains nominal `frame-index/fps`. `maxSelectedFrames` defaults to and is capped at 32, `maxImageBytes` defaults to 512 KiB (maximum 1 MiB), and `maxTotalImageBytes` defaults to 2 MiB (maximum 3 MiB). The cap affects only representative frames, never temporal analysis, and `selection.truncated` reports omissions. Node independently validates canonical base64, full JPEG decoding, requested side/pixel limits, JPEG/video dimension equality, frame deltas, cuts/motion, candidate reasons/order, digests, and image byte limits. Existing consumers such as `readTextImage` may explicitly consume these JPEGs, but this slice does not automatically run OCR.

#### Video reference/candidate frame comparison evidence (explicit programmatic assembly)

The root entry point and autonomy barrel export `compareVideoTutorial(referenceBytes, candidateBytes, options)` for independent visual-difference evidence between a reference and a candidate reconstruction. It does not generate Shotcut edit actions:

```ts
import { readFile } from 'node:fs/promises';
import { compareVideoTutorial } from 'dsh-computer-use-plugin';

const comparison = await compareVideoTutorial(
  await readFile('groundtruth_video.mp4'),
  await readFile('candidate.mp4'),
  { referenceSource: 'groundtruth_video.mp4', candidateSource: 'candidate.mp4' },
);
console.log(comparison.comparison, comparison.frameDelta);
```

Both inputs are synchronously snapshotted before asynchronous work and isolated through a fixed shell-free Python/OpenCV child and private temporary root. The decoded videos must have the same positive fps (within `1e-6`), frame count, per-frame dimensions, and EOF position. Different known reported frame counts, either source ending early, changing dimensions, or a partial decode below its reported count reject the entire comparison rather than returning partial evidence. Each input defaults to and is capped at 64 MiB; defaults are 12,000 frames, 120000ms, side 1920 and 2,000,000 pixels, with hard maxima of 7680 and 33,000,000 pixels. `timeoutMs` defaults to 60000 and accepts 1–120000; the other capacity semantics match video analysis. EOF exactly at a cap is accepted, while remaining data beyond it is rejected.

Comparison runs on native decoded BGR frames, not thumbnails or grayscale proxies. `frameDelta[]` is contiguous from frame zero and reports `timeMs`, `meanAbsDelta` (BGR channel MAE `/255`), `differentPixelRatio` (pixels differing in any BGR channel), and `identical`. Aggregates include exact/differing frame counts, first/last differing frames, mean and peak deltas with the peak index, and mean different-pixel ratio. Metrics retain 12 decimal places so a one-pixel difference in a large frame is not rounded to zero; `identical` requires actual pixel equality. Node independently rechecks both source names/sizes/SHA-256 digests, dimensions/fps/frame count/duration, the complete contiguous frame sequence, times, identity/ratio invariants, and every aggregate. The API invents no subjective pass/fail threshold and does not claim exact VFR PTS. It supplies frame-level visual evidence only: it does not infer transition style, split-screen proportions, or text animation, and does not complete OSWorld 2.0 Task 055 or the full Tutorial Following family.

This OCR slice only produces machine-consumable timing and explicit-text-step evidence. It does not claim exact VFR PTS, Shotcut edit-action generation, or frame-level reproduction of OSWorld 2.0 Task 055. PPTX completed-work font/master-slide/layout/colour evidence is available through the separate template API above; automatic style transfer and the complete Tutorial Following family remain open.

#### Video OCR representative-frame text timeline (explicit programmatic assembly)

The root entry point and autonomy barrel export `trackVideoTutorialText(bytes, options)` for machine-consumable observations of ordinary titles, subtitles, and UI text across representative frames. It does not require numbered steps:

```ts
import { readFile } from 'node:fs/promises';
import { trackVideoTutorialText } from 'dsh-computer-use-plugin';

const timeline = await trackVideoTutorialText(await readFile('demo.mp4'), {
  source: 'demo.mp4',
  maxTextTracks: 256,
  maxTrackSamples: 4096,
  maxMatchDistance: 0.2,
});
console.log(timeline.sampling, timeline.tracks);
```

Text identity uses NFKC normalization, collapsed whitespace, trimming, and lowercase. Matching is one-to-one and nearest-centre among same-text tracks active in the previous representative frame, using normalized Euclidean distance. Tracks close when distance exceeds `maxMatchDistance` (valid in `(0,1]`) or an intervening representative frame is absent; continuity is never invented across absence. Each track reports first/last frame and nominal time, observed duration, observation count, next absent representative frame, union/start/end bboxes, centre displacement, maximum centre step, and every observation. Coordinates and distances retain six decimal places. Empty OCR frames are valid, while an empty word list contradicting non-empty `result.text` is rejected. Track count defaults to/caps at 256/1024 and total timeline samples at 4096/16384; exceeding either rejects the whole result rather than truncating it.

The result fixes `basis: 'representative-frames'`, `exactAnimation: false`, `nativeReadPreemptible: false`, and `truncated: false`, reusing the step parser's JPEG digest checks, OCR deadline, reader injection, and complete representative-frame selection guards. `nextAbsentFrame/nextAbsentTimeMs` means only that the next sampled frame did not observe the text, not an exact disappearance time; nominal time is not exact VFR PTS. This API supplies text-observation evidence only. It does not generate Shotcut actions, infer transition style, split-screen proportions, or text animation, or complete Task 055 or the full Tutorial Following family.

#### Explicit edit decisions to a Shotcut MLT project (explicit programmatic assembly)

The root entry point and autonomy barrel export the synchronous pure function `compileShotcutProject(plan)`, which compiles host-supplied clips, source trim ranges, and blank ranges into the [official MLT XML normal form](https://www.mltframework.org/docs/mltxml/) for Shotcut/melt consumption. It does not read media, probe duration, render, launch Shotcut, or infer editing decisions from a reference video:

```ts
import { writeFile } from 'node:fs/promises';
import { compileShotcutProject } from 'dsh-computer-use-plugin';

const project = compileShotcutProject({
  schemaVersion: 1,
  profile: { width: 1920, height: 1080, fps: 30 },
  tracks: [{
    segments: [
      { kind: 'blank', lengthFrames: 2 },
      { kind: 'clip', resource: 'C:\\Clips\\intro.mp4', sourceInFrame: 5, sourceOutFrame: 35 },
    ],
  }],
});
await writeFile('edit.mlt', project.xml, 'utf8');
console.log(project.summary, project.sha256);
```

The plan fixes `schemaVersion:1`. The profile accepts sides from 1 to 16384, at most 33,000,000 pixels, and fps from 1 to 240 with at most six decimal places. Tracks are ordered bottom-to-top as in MLT; segments within each track are chronological. `blank.lengthFrames` is a positive integer. `clip.sourceInFrame` is non-negative and `sourceOutFrame` is an exclusive upper bound greater than it; the public half-open range `[in,out)` becomes the inclusive MLT entry `[in,out-1]`. Each distinct resource gets one reusable `avformat` producer. Resources must be trimmed local paths, not URIs, and reject NUL/control characters and invalid XML code points; all XML attributes and text are escaped. Output contains the profile, producers, per-track playlists, multitrack, and a final default tractor whose exclusive duration is the maximum track duration.

Hard limits are 32 tracks, 1024 segments per track, 8192 total segments, 4096 clips, 10,000,000 frames, and 8 MiB UTF-8 XML. Unknown fields, empty tracks, invalid frame numbers, malformed paths, or any overflow reject the whole result without truncation. The result includes deterministic XML, its byte SHA-256, track/clip/blank/frame/millisecond summary, and fixed `inferredEditing:false`, `exactVfrPts:false`, and `shotcutTask055Complete:false`. An independent Python XML parser verifies the profile, resource round-trip, blank/entry frame ranges, tractor, and track order. Shotcut/melt is not installed in the current environment, so real application opening or rendering has not been verified. This slice does not infer transition style, split-screen proportions, or text animation, and does not complete Task 055, the full Tutorial Following family, or the highest goal.

## Epoch Θ (Theta): Kernel Evolution

The skill library long had phylogeny and extinction pruning; the mathematical kernels deserved the same treatment. Theta turns the repo's hard-coded thresholds — roughly 50 surveyed, the first **18 keys wired into production** (the measured `registerProductionKernels` roster) — into evolvable parameters with lineage, evidence gates, guardrails, and rollback (`src/kernel/`). **Θ-1 registry & evidence ledger** (`registry.ts`): `KernelParamSpec{key,organ,default,min,max}` with idempotent registration and bounds clamping (no state outside the interval), drift percent, snapshot/restore, `promoteFrom` lab→production promotion (generation+1, evidence inherited, copy-not-move), a per-key 200-entry sliding-window ledger, and `getOrDefault` echoing the literal fallback for unregistered keys — the seam that keeps the default byte-identical. **Θ-2 calibrator & lineage** (`calibrator.ts`/`lineage.ts`): a grid-scan `optimalThreshold` (honest null under 8 samples, in homage to calibration.ts); four guardrails (minEvidence 30 / maxStep 10% of range / rollbackDrop 0.05 / minPostEvidence 20); a regression guard that rolls back to the previous generation; lineage promote/extinct (never fewer than one entry, the fitness champion survives) — the blood-line of skillLibrary's extinction pruning. **Θ-3 gym lab evolution** (`gym.ts`): the perceive closure reconciles kernel verdicts against the virtual world's ground truth (dhash verdict vs the world's stateKey truth; element fusion vs the control truth; policy choice vs the world's legislated correct next step) into a lab-owned registry that never touches the production singleton, with `calibrator.tick()` closing each round and a `GymReport.kernel` summary. **Θ-4 production wiring**: ten read points across seven consumer files go through `getOrDefault` (arbitration pair + text similarity / snapshot tolerance + arbitration pass-through / policy confidence & tie gap / uncertainty calibration & three tiers / OCR word-confidence floor / NMS IoU / skill scene gate & bonus) — unregistered keys behave byte-identically; startup registration is idempotent (all defaults ⇒ empty drift); the dashboard grows a fifth `kernel` pane. Usage: evolve offline in the gym, inspect `gym.lab`, promote explicitly via `kernelRegistry.promoteFrom(gym.lab.registry)`; tune manually via `kernelRegistry.set` (auto-clamped); watch drift via `metrics_dashboard('kernel')`. Judgment numbers: 49 Theta tests, 0 failures (registry 16 / calibrator 23, lineage 7 included / gym 5 / wiring 5); no new tools, no new config.

## Epoch Ξ (Xi): Kernel Evolution — Full Sweep

Theta built the evolution infrastructure and wired the first 18 keys; Xi sweeps every surveyed kernel into the evolution map and closes the production loop — three routes in parallel (`src/kernel/`). **Full second-tier wiring**: the registry grows 18→55 keys (37 new across the verdict / verification / memory / governance / vlm families, 12 consumer files), with two honest vetoes on record (BM25 k1/b — "the value is the design, not a knob"; seven policyEngine utility baselines — low evolution value) and structural-order guards held twice (non-overlapping spec intervals plus consumer-side Math.min/max clamping — Schmitt hysteresis and the semantic≥geometric evidence law survive knob-turning). **Production self-supervision**: free evidence always on (every criteria-matched click's outcome reconciles `policy.matchConfident` at zero extra cost); slow-truth reconciliation gated by `kernelEvolutionEnabled` — settle-verify stable frames serve as ground truth to calibrate `world.hammingTolerance`, the fast path calibrated by the slow path, with zero extra awaits when the gate is closed. **Persistence & orchestration**: `KernelStore` atomic tmp+rename archives (params/evidence/generations) behind `kernelStatePath`, an `EvolutionConductor` throttling calibration ticks to a 5-minute window on user-message hooks, and load-on-start / save-on-unload session seams — all off by default, zero behavior change. The epoch's trump card, the **multi-generation convergence proof**: tolerance deliberately mis-set to 8, `trainGenerations(10, 4)` converges geometrically 8→3.004 (0.14% off the known-good 3; 3.067 after 6 generations), lineage traceable across 16 generations, direction right 10/10, every single step within the 0.7 guardrail. New configs `kernelStatePath` ('') / `kernelEvolutionEnabled` (false); new APIs `AutonomyGym.trainGenerations(gens, rounds)` / `EvolutionConductor.maybeTick` / `KernelStore.save·load·applyTo`; the constitution pair (maxNoEffect/maxSteps) joins the production roster and evolves in the gym lab. Judgment numbers: 33 Xi tests, 0 failures (store 10 / conductor 7 / selfverify 5 / generations 6 / wiring 5).

## Epoch Λ (Lambda): Zero-Config Onboarding

Psi made fourteen brains selectable; Lambda makes the fresh install glow — a five-level resolution chain lights the first lamp it can: explicit config > saved connection (`~/.dsh/vlm-connection.json`, `DSH_VLM_CONNECTION` overridable; restart resumes whatever the user last chose) > env auto-detection > **local auto-adopt** (a loopback knock on Ollama 11434 / LM Studio 1234 / vLLM 8000 `/models` — serial, no auth header, 1.5s budget each — picking a vision-named model first: zero keys, zero config, archived `via:'auto-adopt'`) > **wizard popup** (`startOnboarding` loopback HTTP server + `system.openUrl`; fire-and-forget, never blocking plugin load). The wizard is an offline single-file Chinese page: 14 platform cards, key input (local platforms keyless), test-connect probe, model-list discovery, save-and-enable (archive + hot apply + **late registration** of `ask_screen`), disconnect — under the security laws: loopback-only bind, keys echoed only in masked form, 32KB body cap, port fallback +1..+8 from 18432, 30-minute idle auto-shutdown. Two always-registered tools — `switch_vision_model(platform, api_key?, base_url?, model?)` (probe first, persist `via:'tool'`, then re-mint the client hot: every VLM organ re-fetches `getGlmClient`, so the whole stack follows the new brain immediately) and `vlm_wizard()` (reopen the wizard anytime); `ask_screen`'s degraded `next_step` now points to it. New configs `vlmAutoAdoptLocal` (true) / `vlmOnboardingEnabled` (true) / `vlmOnboardingPort` (18432). Judgment numbers: 46 Lambda tests, 0 failures (vlm.connection 16 / vlm.onboarding 15 / vlm.tools 7 / epochLambda.onboarding 8).

## The World-Class Innovation Wave (Epochs Ρ·Γ·Υ·Η·Κ·Π·Μ and sequels)

After Lambda, the project took aim at the industry's three unsolved pains — **injection cannot be prevented (Ρ/Π/Β), tokens cost too much (Γ/Γ2), agents do not improve (Υ/Κ/Μ/Η/Ι/Τ/Ε/Ν)** — in four construction waves landing seventeen epochs: 163 new enforcement tests (merged into the 1295/0 suite), six new modules (`sleep` / `notary` / `federation` / `selfmodel` / `prophecy` / `vlm/refute`), the new tool `federation_sync`, and 25 new config keys. Full ledger in [GENESIS.md](GENESIS.md) and [INNOVATION.md](INNOVATION.md); one line each:

- **Ρ two-key notarization lock** (on by default): irreversible actions require multi-channel semantic notarization — model self-report ∪ OCR ground truth ∪ UIA control names, each normalized to a fixed point (leet/homoglyph immune) and adjudicated fail-heavy; a semantic handshake rejects descriptions that contradict what the screen actually reads. Injection can fool the model; it cannot fool the rendered pixels and control names.
- **Γ/Γ2 gaze economy**: foveated encoding (native-resolution center, downsampled periphery) with exact coordinate round-trips (≤1px) — measured **token −75% / JPEG bytes −67.8%** at JPEG-level fovea fidelity, peripheral loss honestly reported.
- **PG-5 semantic fovea**: `ask_vlm` fuses intent relevance, UI-memory salience, and a 4×4 world-model attention envelope; weak evidence leaves the Γ2 gaze untouched and no-intent encoding stays byte-identical. On 16 paired equal-token fixtures, task-region detail retention was **16/16 vs 0/16** for geometric foveation, and real offline tesseract OCR word hits were also **16/16 vs 0/16**, both with separated Wilson intervals. Real VLM grounding A/B remains open as D-G95/D-A6.
- **Real local GUI task closure**: production `dist` tools completed `list_windows → switch_window(windowId) → take_screenshot → find_text → click_mouse → type_text → save` against a temporary Windows Tk app, with independent world-state confirmation and **3/3 PASS** repeats. A three-task suite also recovered each minimized report/invoice/note form from a distraction foreground, passing **3/3 suite runs and 9/9 task executions**. Only temporary windows were targeted; no VLM or Desktop Host model E2E was used.
- **Real OCR production autonomy loop**: against a temporary Windows Tk form, production `createPerceive → PolicyEngine → createExecute → runAutonomousLoop` consumed a real OCR `WorldSnapshot` with no fixture-side role normalization and no scripted click/type sequence, passing **3/3 repeats**. Each run autonomously emitted `type("Q4 REPORT") → click("SAVE REPORT")` and achieved the goal in 2 steps, with independent Tk world-state confirmation. Production OCR layout inference emits `input/button` only from four-sided pixel-rectangle evidence, preserves local roles through arbitration and snapshots, and matches compact OCR labels such as `REPORTNAME` only to contiguous criterion token sequences. The probe also fixed a focus defect where a containing UIA `PaneControl` was treated as an already-focused editable field. No VLM or Desktop Host model E2E was used.
- **Real OCR multi-field autonomy loop**: a temporary Windows Tk form with side-by-side `REPORT NAME`/`OWNER` labels and a left-side `NOTE` label passed **3/3 repeats**. Production OCR layout inference now splits large same-row gaps, pairs above/left multi-field layouts, chooses the nearer spatial relation, and prevents distant titles, edge-touching text, and value text inside occupied rectangles from stealing controls. Each run completed three field inputs and save in 4 steps, with independent Tk state confirming `report="Q4 REPORT"`, `owner="Alice"`, `note="Ready"`, and `done=true`. Field order followed current evidence rather than a script; no VLM or Desktop Host model E2E was used.
- **Real `autonomous_run` production entry**: the `autonomous_run` tool mounted by `buildAllTools` ran against a temporary Windows Tk form with default production capture and OCR. The host injected only a `finalStateObserver` that reads independent Tk `state.json`; model arguments cannot forge this observer. Three independent runs passed **3/3**, each in 2 steps (`type → click`), with OCR criteria 2/2, trusted checkpoints 2/2, and matching final foreground identity. All VLM configuration was cleared and non-loopback `fetch` was rejected: zero VLM and zero external network. This is still not a Desktop Host model E2E.
- **Real `autonomous_run` multi-field entry after distraction recovery**: a temporary Windows Tk form was minimized and a distraction window was foregrounded, then production `list_windows`/`switch_window` restored the exact target before the `buildAllTools` `autonomous_run` entry used default capture and OCR. Three independent runs passed **3/3**, each in 4 steps: policy-selected input for `REPORT NAME`, `OWNER`, and `NOTE`, followed by `APPLY REPORT`. OCR criteria and trusted checkpoints were 4/4, independent Tk state was `done=true`, and final foreground identity matched. The probe fixed DPI anti-aliased edge detection, fragmented horizontal endpoints, bounded left-label overlap, wide status text stealing input rectangles, and compact `REPORTNAME` criterion settlement. Zero VLM and zero external network were used; this is still not a Desktop Host model E2E.
- **Real `autonomous_run` runtime window recovery**: with a host-injected exact `targetWindowId`, production `beforePerceive` checks native foreground identity before every perception, switches only on mismatch by exact `windowId`, and verifies the target again. Successful recovery clears the old snapshot, dhash, gate baseline, and pending advice, forcing fresh full perception. A real Tk fixture minimized the target and foregrounded a distraction after the first field input; independent state recorded `distraction observed → target recovered → APPLY` in every run. Three independent runs passed **3/3**, each in 4 steps, with OCR 3/3, trusted checkpoints 3/3, `done=true`, and matching final foreground identity. Recovery failure records a synthetic `declare` error and skips perception/policy/execution for that round. Zero VLM and zero external network were used; this is still not a Desktop Host model E2E.
- **Real native Win32 UIA autonomy loop**: on standard `STATIC/EDIT/BUTTON` controls (no Tk), production `buildAllTools → autonomous_run` with `autonomyUiaPerception` enabled and a host-owned `targetWindowId` reads the exact HWND tree through `ElementFromHandle`, maps `edit/document → input`, `button → button`, and other interactive roles, then deterministically merges UIA with real OCR. UIA geometry and role win over covered OCR; unnamed UIA controls may inherit covered OCR labels. Three independent runs passed **3/3**, each in 2 steps (`type:REPORT NAME → click:APPLY REPORT`), with OCR criteria 2/2, trusted checkpoints 2/2, `uia-perceived` in the final snapshot, no UIA degradation, zero VLM, and zero external network. Standard Win32 tree reads took about 2.7s cold, so tree traversal has a separate 5s budget while focus/hit-test point queries remain at 2s. Invalid identities, non-Windows hosts, and non-UIA backends fail closed. This is still not a Desktop Host model E2E; real VLM grounding A/B and real Linux/macOS GUI remain open.
- **Real native Win32 multi-field UIA autonomy loop**: on standard `STATIC/EDIT/BUTTON` controls with three Edit fields (no Tk), production `buildAllTools → autonomous_run` used exact-window UIA plus real OCR to complete `REPORT NAME → Q4 REPORT`, `OWNER → Alice`, `NOTE → Ready`, and `APPLY REPORT`. Three independent runs passed **3/3**. Runs 2 and 3 each took 4 steps (`type×3 → click`); run 1 took 5 because the production pre-dispatch freshness gate rejected one type step with zero physical dispatch. OCR criteria and trusted checkpoints were **4/4** in every run. The final snapshot contained three `input` roles and one `button`, included `uia-perceived`, had no UIA degradation, and used zero VLM and zero external network. This is still not a Desktop Host model E2E; real VLM grounding A/B and real Linux/macOS GUI remain open.
- **Real native Win32 UIA runtime distraction recovery**: after `REPORT NAME` is fully entered, the native three-field fixture minimizes its target with `ShowWindow(SW_MINIMIZE)` and foregrounds a second native window through `AttachThreadInput + BringWindowToTop + SetForegroundWindow`. The production host-owned `targetWindowId` default `beforePerceive` checks native foreground identity, switches back only on mismatch by exact `windowId`, and forces fresh perception. Three independent runs passed **3/3**. Every run recorded the same order: `distraction-observed (10) → target-recovered (11) → apply (32)`. Run 1 took 6 steps because the pre-dispatch freshness gate rejected one type step with zero physical dispatch; runs 2 and 3 took 5 steps. OCR criteria and trusted checkpoints were **4/4**, the final snapshot contained three `input` roles and one `button` with `uia-perceived` and no UIA degradation, and zero VLM or external network was used. Recovery failure records a synthetic `declare` error and skips perception/policy/execution for that round. This is still not a Desktop Host model E2E.
- **Native UIA window-scoped OCR denoising**: the exact UIA root-window rectangle now scopes OCR words, `localElements`, and criterion `ocrText` by word-center containment, while UIA interactive controls continue to merge with in-window OCR. Legacy `LocalElement[]` ports remain compatible; a missing or malformed rectangle preserves OCR and records `uia-window-rect-unavailable`, while UIA failure still records `uia-degraded`. Three native Win32 multi-field production runs passed **3/3**, each in 4 steps, with OCR criteria and trusted checkpoints **4/4**. Every final snapshot contained `ocr-window-scoped` and `uia-perceived`; desktop/other-window OCR such as `StepCode`, `VMware`, `Desktop`, `新建文件夹`, and `回收站` was absent from both elements and text. Zero VLM and zero external network were used. This is still not a Desktop Host model E2E.
- **Real Notepad UIA autonomy loop**: a unique temporary `.txt` in real Windows Notepad was driven through production `list_windows` / `switch_window` / `buildAllTools → autonomous_run`. Exact-window UIA exposed the `文本编辑器` input role, window-scoped OCR supplied criterion text, and host-injected UIA TextPattern `criteriaRecheck` plus an independent `finalStateObserver` proved the final document text was exactly `Q4 REPORT`. Three independent runs passed **3/3**, each in 1 step (`type:文本编辑器`), with OCR criteria 1/1 and trusted checkpoints 1/1. Before launch, only `dsh-notepad-*` probe TabState files were removed; any user tab state caused a fail-closed refusal. Cleanup left zero Notepad processes or probe state. Zero VLM and zero external network were used. This entry proves input only; the save closure is documented next. It is not a Desktop Host model E2E.
- **Real Notepad input + save closure**: on a unique temporary `.txt`, production `buildAllTools → autonomous_run` autonomously emitted `type:文本编辑器 → click:文件 → click:Ctrl+S`. UIA TextPattern proved the input, window OCR observed the File menu before latching `CLICK 文件`, and persistent file content/mtime proved `CLICK Ctrl+S` saved the document; an independent `finalStateObserver` reread the file. Three independent runs passed **3/3**, each in 3 steps, with OCR criteria 3/3 and file checkpoints 1/1. Final file content was exactly `Q4 REPORT`, mtime advanced, and the title had no unsaved `*`. Although the instant verifier recorded `click:文件` as `no_effect`, the following OCR observation proved the menu opened and persistent file state independently proved the save. The work also fixed a pygetwindow Win32 error 0 false failure after successful activation by checking native foreground HWND before and after the fallback. Zero VLM, zero external network, and zero residual state were used; this is still not a Desktop Host model E2E.
- **Real Notepad save + mid-run distraction recovery**: after production `autonomous_run` proved document input on a unique temporary `.txt`, the host foregrounded only a native Win32 distraction window. The production `targetWindowId` default `beforePerceive` checked native foreground identity, restored the exact Notepad HWND, and forced fresh perception; policy then autonomously emitted `click:文件 → click:Ctrl+S` to save. Three independent runs passed **3/3**, each in 3 steps, with OCR criteria 3/3 and file checkpoints 1/1. Every run recorded `input-observed → distraction-foregrounded → target-recovered → file-saved`. Final file content was `Q4 REPORT` with advanced mtime, and zero Notepad, distraction-fixture, or TabState residue remained. The host performed environmental perturbation only, not task clicks or typing; this is still not a Desktop Host model E2E.
- **Real Notepad find/replace closure**: on a unique temporary `.txt`, production `switch_window/press_hotkey/click_mouse/type_text` opened the replace bar with Ctrl+H, grounded the `查找`/`替换` edit controls through UIA, typed `ALPHA`/`OMEGA`, expanded and clicked the UIA `全部替换` menu item, closed the replace bar, and saved with Ctrl+S. Three independent runs passed **3/3**, replacing both `ALPHA` occurrences with `OMEGA`. UIA ValuePattern proved field input; UIA TextPattern plus persistent file content/mtime proved replacement and save. The probe fixed a real production perception defect: a WinUI `Popup` host reported `IsOffscreen=True` while its child controls were visible, causing the UIA walker to prune the whole subtree. The walker now skips only the Popup host and retains visible find/replace controls. Zero VLM, zero external network, and zero Notepad/TabState residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Notepad open-file dialog closure**: on two unique temporary `.txt` files, production `switch_window/press_hotkey/click_mouse/type_text` opened Ctrl+O, switched to the exact “打开” dialog, grounded the `文件名(N:)` edit through UIA, typed the full B-file path, and pressed Enter. Three independent runs passed **3/3**, each with 33/33 checks. UIA ValuePattern proved the path input; UIA TextPattern and the window title proved the current document was exactly `BETA DOCUMENT`, while both temporary files retained their exact content and mtime. Zero VLM, zero external network, and zero Notepad/TabState residue were used. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Notepad Save As dialog closure**: on a unique temporary source `.txt`, production `switch_window/press_hotkey/click_mouse/type_text` opened Ctrl+Shift+S, switched to the exact “另存为” dialog, grounded the `文件名:` edit through UIA, typed the full path of a new temporary file, and pressed Enter. Three independent runs passed **3/3**, each with 36/36 checks. UIA ValuePattern proved the path input; the new file's exact content, size, and valid mtime were verified while the source file retained its exact content and mtime. UIA TextPattern and the window title proved the new file was active. Zero VLM, zero external network, and zero Notepad/TabState residue were used. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge multi-field autonomy loop**: real Microsoft Edge opened a loopback-only three-field HTML form under an isolated temporary `user-data-dir`, and production `buildAllTools → autonomous_run` used exact-window UIA plus window-scoped OCR to complete `REPORT NAME → Q4 REPORT`, `OWNER → Alice`, `NOTE → Ready`, and `APPLY REPORT`. Three independent runs passed **3/3**, each in 4 steps with OCR criteria 4/4, trusted host HTTP checkpoints 4/4, independent service state `done=true`, and matching final foreground identity. The host clicked only this Edge title bar, using the exact UIA window rectangle, for environment activation; policy still produced every form fill and submit action. Zero VLM, zero external network, no user browser profile or tabs, and zero Edge residue were used. The probe fixed a defect where a containing `DocumentControl` was treated as an already-focused input merely because it covered the target center: Document focus now requires target-bbox IoU ≥ 0.8, while a true same-rectangle document editor keeps the no-click fast path. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge CDP choice-control autonomy loop**: real Microsoft Edge ran under an isolated temporary profile with a loopback remote-debugging port, and production `createWebBrowserDriver → createWebTutorialPort → buildAllTools/autonomous_run` autonomously completed `select STATE=NY`, `checkbox NEWS=yes`, `radio PLAN=pro`, and `APPLY REPORT`. Three independent runs passed **3/3**, each in 4 steps with CDP choices 3/3, OCR criteria 1/1, and independent HTTP checkpoints 4/4. Final DOM values and a freshly perceived window-scoped snapshot matched; only APPLY used one physical click, `type_text` was never dispatched, and zero VLM, external network, or Edge residue remained. The probe fixed three production gaps: missing UIA `checkbox/radiobutton` role wiring, large Document containers swallowing internal OCR labels, and case-sensitive CDP label matching. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge multi-page conditional-form autonomy loop**: real Microsoft Edge opened a two-page loopback HTTP form under an isolated temporary profile and loopback CDP, and production `createWebBrowserDriver → createWebTutorialPort → buildAllTools/autonomous_run` autonomously completed `COUNTRY=US`, conditional `STATE=NY` input, NEXT navigation, and FINISH submission. Three independent runs passed **3/3**, each in 4 steps with OCR criteria 3/3, independent HTTP checkpoints 4/4, tutorial cursor 4, and final `page2/confirmed/done=true`. NEXT was recorded as `no_effect` by the instant verifier, but independent HTTP truth proved navigation, while the UIA focused-value receipt proved STATE input. The probe fixed two production gaps: static OCR labels masking unique interactive choice controls, and autonomous type ignoring UIA value receipts. Zero VLM, zero external network, no user browser profile or tabs, and zero Edge residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge two-tab switching and input closure**: real Microsoft Edge opened loopback ALPHA/BETA pages under an isolated temporary profile and loopback CDP, and production `switch_window → switch_tab(next/previous) → type_text` precisely switched the window, switched tabs, and typed in sequence. Three independent runs passed **3/3**. UIA selected-tab identity and CDP visibility independently proved that next/previous changed the active tab, while independent HTTP state proved `BETA-INPUT` and `ALPHA-INPUT` landed in the correct pages; final UIA had only ALPHA selected. Zero VLM, zero external network, and zero Edge residue were used. The probe fixed two genuine defects: Edge trailing decorations on inactive tab titles caused false `TAB_IDENTITY_AMBIGUOUS`, and a post-dispatch settle timeout rewrote successful typing as `action_timeout`. The latter now preserves the real receipt and degrades verification instead of inviting duplicate input. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge dynamic tab-lifecycle closure**: starting from one ALPHA page under an isolated temporary profile and loopback CDP, production `press_hotkey/type_text/switch_tab` created a tab with Ctrl+T, focused the address bar with Ctrl+L, typed the local BETA URL, navigated with Enter, switched next/previous, closed with Ctrl+W, and restored with Ctrl+Shift+T. Three independent runs passed **3/3**. CDP target count/URL, page visibility, and UIA selected-tab identity jointly proved creation, navigation, switching, closing, and restore; BETA was active again after restore. Zero VLM, zero external network, and zero Edge residue were used. No new production defect was found; existing tab-title normalization and post-dispatch evidence degradation remained correct under a dynamic tab set. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge history-navigation and reload closure**: real Microsoft Edge opened three no-store loopback pages under an isolated temporary profile and loopback CDP. Production `switch_window/press_hotkey/type_text` navigated `/one → /two → /three` through the Ctrl+L address bar, went back twice with Alt+Left, forward twice with Alt+Right, and reloaded with Ctrl+R. Three independent runs passed **3/3**, each with 28/28 checks. Stable CDP target identity, exact URL, DOM marker, visibility, `history.length`, `navigationType=reload`, and HTTP request counts jointly proved back, forward, and reload; reload strictly increased the no-store `/three` request count. Zero VLM, zero external network, and zero Edge residue were used. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge tab drag-reorder closure**: real Microsoft Edge created ALPHA/BETA/GAMMA tabs through production keyboard tools under an isolated temporary profile and loopback CDP. Exact-window UIA supplied `tabitem` order and geometry, and production `drag_mouse` moved ALPHA from first to last and back to first. Three independent runs passed **3/3**, each with 21/21 checks. UIA proved the exact order `alpha,beta,gamma → beta,gamma,alpha → alpha,beta,gamma` with ALPHA selected throughout, while CDP proved three stable page-target identities. Zero VLM, zero external network, and zero Edge residue were used. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge duplicate-tab identity closure**: real Microsoft Edge duplicated the current tab with production Ctrl+Shift+K under an isolated temporary profile and loopback CDP, then used production `switch_tab(next/previous)` to switch in both directions. Three independent runs passed **3/3**, each with 27/27 checks. CDP proved two page targets with the same URL and distinct IDs, while UIA active indices and per-target visibility proved that next and previous both changed the active tab. The probe fixed an evidence-clarity defect: `switch_tab` previously reported only “same title → same title” for duplicate-title tabs, making the real index change indistinguishable; receipts now include before/after active indices and tab counts. Zero VLM, zero external network, and zero Edge residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real VLM grounding A/B with optional coordinate-grid assist**: using the saved GLM connection and real `glm-4v-flash`, production `groundElements` evaluated a deterministic 1280×720 synthetic GUI with 13 independent ground-truth boxes in baseline and opt-in `gridOverlay` arms. Three formal runs passed **3/3** with six real requests and zero non-canonical endpoint calls. The grid arm reduced mean matched center error from **205.90px to 104.64px** and improved hits from **0/13 to an average of 1.33/13**, while false-positive and high-confidence false-positive rates remained 0. The probe added a default-off coordinate-grid assist: calibrated 20×12 lines and numeric labels do not change image geometry, the semantic cache key includes the grid flag, and render failure degrades honestly without caching a false success. A follow-up three-arm real A/B tested a grid-aware prompt asking the model to prioritize the blue coordinate labels. Versus grid-only it changed mean center error only from 88.32px to 87.91px while reducing hit rate from 0.076923 to 0, so the quality gate failed and the prompt was not adopted. A further four-arm A/B tested 2×2 overlapping tiles with gridOverlay per tile: versus grid-only it reduced hit rate **0.102564→0**, increased mean center error **103.59px→119.83px**, and increased false-positive rate **0→0.1875**, so tiled-grid was also rejected. Absolute grounding quality remains low; this is not Desktop Host model E2E, Linux/macOS GUI, broad cross-app generalization, or best-in-world proof.
- **Real Windows Settings read-only navigation closure**: real Microsoft Settings launched through `ms-settings:`, and production `switch_window/click_mouse/read_text` navigated “Home → Bluetooth and other devices → System.” Three independent runs passed **3/3**, each with 18/18 checks. OCR page text, the UIA title bar, exact foreground HWND identity, and screenshots jointly proved every navigation; the Bluetooth toggle remained off. The probe refuses pre-existing Settings windows, performs only two navigation clicks, changes no settings, uses zero VLM and zero external network, and cleans up only with `WM_CLOSE` on the exact probe HWND—never killing `ApplicationFrameHost` or `SystemSettings`—with zero residual windows. No new production defect was found. This is still not Desktop Host model E2E, Linux/macOS GUI, broad cross-app generalization, or best-in-world proof.
- **Real Windows Settings search-navigation closure**: real Microsoft Settings used production Ctrl+F to focus search, `type_text` inserted the Unicode query `蓝牙`, production `read_text` independently verified the query plus “蓝牙和其他设备设置” and “查找并解决蓝牙设备的问题” suggestions, and Enter opened the “Bluetooth and other devices → Device” page. Three independent runs passed **3/3**, each with 20/20 checks. Query text, suggestions, destination text, UIA title bar, foreground HWND identity, and screenshots jointly proved the search loop; Bluetooth remained off. The probe refuses pre-existing Settings windows, changes no settings, uses zero VLM and zero external network, and handles a transient UIA busy response with bounded probe-side retry. No production defect was found. Cleanup uses `WM_CLOSE` on the exact probe HWND only, with zero residual windows. This is still not Desktop Host model E2E, Linux/macOS GUI, broad cross-app generalization, or best-in-world proof.
- **Historical Windows Calculator results**. Three runs completed `12 + 30 = 42` and `42 × 2 = 84` using UIA geometry and production switching and clicks. [V15 launch and restore](docs/windows-startup-v15.md) requires a new window owned by the launched process or its verified child. A brokered window without that evidence is rejected. The current round covers Notepad and Edge. Calculator has not been revalidated.
- **Real isolated Edge bookmark-creation closure**: real Microsoft Edge opened a unique loopback page under an isolated temporary profile and loopback CDP. Production `switch_window/press_hotkey/click_mouse/type_text` opened Ctrl+D, switched to the exact “已添加到收藏夹” dialog, grounded the `收藏夹名称` edit and `完成` button through UIA, typed a unique custom name, and saved. Three independent runs passed **3/3**, each with 21/21 checks. UIA ValuePattern proved the name input; `Default/Bookmarks` proved both live and after Edge shutdown that exactly one `user_add` URL entry exists in the bookmark bar with the exact name and URL. Zero VLM, zero external network, and zero Edge residue were used. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge bookmark-reopen closure**: real Microsoft Edge created a custom bookmark through production Ctrl+D, navigated to page B with the keyboard, revealed the bookmark bar with Ctrl+Shift+B, and clicked the UIA-grounded bookmark item. Three independent runs passed **3/3**, each with 30/30 checks. CDP URL, title, and visibility proved the exact return to page A, while `Default/Bookmarks` proved both live and after Edge shutdown that exactly one `user_add` entry retained the exact name and URL. Zero VLM, zero external network, and zero Edge residue were used. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge bookmark-delete closure**: real Microsoft Edge created a custom bookmark through production Ctrl+D, revealed the bookmark bar with Ctrl+Shift+B, reopened the editor with Ctrl+D, and grounded the `删除` button through UIA. `request_approval` / `grant_approval` exercised target binding and out-of-band confirmation, and production `click_mouse` deleted the bookmark after the freshness probe returned `fresh=100`. Three independent runs passed **3/3**, each with 33/33 checks. `Default/Bookmarks` and the bookmark bar jointly proved removal, the page remained open, and the bookmark stayed absent after Edge shutdown. The probe fixed a real production defect: `defaultFreshnessPort` requested `metaOnly` without `wantHashes`, so the server returned no dhash and every approval-token dangerous click was permanently blocked by `current-capture-unavailable`. Zero VLM, zero external network, and zero Edge residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge file-upload autonomy loop**: real Microsoft Edge opened a local HTTP upload form under an isolated temporary profile and loopback CDP, and production `createWebBrowserDriver → createWebTutorialPort → buildAllTools/autonomous_run` autonomously set the DOCUMENT file input and submitted APPLY REPORT. Three independent runs passed **3/3**, each in 2 steps with one CDP file-input call, OCR criteria 2/2, and independent HTTP checkpoints 6/6. The server independently verified filename `proof.txt`, 23 bytes, SHA-256, and exact text `Q4 REPORT\nUPLOAD PROOF\n`; every run ended with `applied/done=true` and `applyCount=1`. Only APPLY used one physical click, `type_text` was never dispatched, and the final window-scoped snapshot contained `uia-perceived` with no degradation. The file path must come from the host tutorial binding; missing tutorial/driver, illegal or oversize files, multiple targets, invalid fields, or forged receipts fail closed without pixel file-selection fallback. Zero VLM, zero external network, no user browser profile or tabs, and zero Edge residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real isolated Edge file-download autonomy loop**: real Microsoft Edge opened a local HTTP download page under an isolated temporary profile and loopback CDP. The host confined downloads to a temporary directory through production `configureDownload`, and production `buildAllTools → autonomous_run` autonomously clicked `GET REPORT` to trigger an attachment download. Three independent runs passed **3/3**, each in 1 step with OCR criteria 1/1 and independent file checkpoints 6/6. The downloaded `downloaded-report.txt` was exactly 25 bytes with SHA-256 `9813b643…e3d1` and text `Q4 REPORT\nDOWNLOAD PROOF\n`. Only the download button used one physical click, `type_text` was never dispatched, and the final window-scoped snapshot contained `uia-perceived` with no degradation. The download directory is host-configured only; model arguments cannot choose arbitrary local paths. Zero VLM, zero external network, no user browser profile or tabs, and zero Edge residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Notepad→Edge→Notepad file roundtrip**: on a unique temporary `source.txt`, real Notepad used production `autonomous_run` to emit `type:文本编辑器 → click:文件 → click:Ctrl+S`; UIA TextPattern plus persistent file content/mtime proved the save. Isolated Edge then used the production WebTutorial binding and CDP `setFileInput` to select that exact file, while policy autonomously emitted `click:APPLY REPORT → click:GET REPORT`. A loopback HTTP server independently verified multipart filename, 9 bytes, SHA-256, and exact text `Q4 REPORT`; the derived download was exactly `result.txt`, 24 bytes, SHA-256 `e4b5a952…d38101c`, with text `Q4 REPORT\nDOWNLOAD PROOF`. A second real Notepad reread the result through UIA TextPattern. Three independent runs passed **3/3**, each with 3 source-Notepad steps and 3 Edge steps, source/Edge OCR criteria **3/3**, and trusted source/Edge checkpoints **1/1** and **4/4**. Every run recorded `notepad-source-saved → edge-upload-downloaded → notepad-result-verified`. The work fixed shortcut candidates collapsing `Ctrl+S`, `Ctrl+N`, and `Ctrl+Shift+S` after single-letter token loss, and missing immediate criterion feedback after verified file selection. File selection settles only an exact `SELECT` criterion; upload still requires independent byte truth. Zero VLM, zero external network, and zero Notepad/Edge/TabState residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real cross-application default-VLM file roundtrip**: production `configureVlm → buildAllTools → autonomous_run` completed real Notepad save → isolated Edge CDP upload/download → second real Notepad UIA TextPattern verification without injecting `client` or `groundVlm`. D-G145 fixes file-selection action facts being withdrawn by OCR recheck: SELECT/CHOOSE can be settled only by the current run's exact `filePath` + target-label CDP receipt; OCR can neither prove nor revoke them, and policy escalates without a host binding instead of degrading to a pixel file click. Three consecutive post-fix runs passed **3/3**, **342/342 checks**, with 98 canonical GLM requests (33/35/30), 71,128 prompt / 11,578 completion tokens, and 22/22/18 candidate-conditioned grounding requests. Each run used 3 source-Notepad steps and 3 Edge steps; the source file was exactly 9 bytes `Q4 REPORT`, the download exactly 24 bytes `Q4 REPORT\nDOWNLOAD PROOF`, trusted source/Edge checkpoints were 1/1 and 4/4, and tutorial authorizations were always step-1→step-2→step-3. Maximized Notepad primary requests used the codec-encoded `1568×980`; Edge exact-window primary requests used `751×501`. Auxiliary ROIs were accepted only within the production 2× upscale envelope. Cleanup left zero Notepad, Edge, and probe TabState residue while preserving an existing unknown user buffer hash. Diagnostic failures are retained. This is a controlled cross-application Desktop Host model E2E, not cross-platform validation, broad real-task determinism, comparative best-in-world evidence, or top-level goal completion.
- **Real Windows Explorer address-navigation closure**: two unique temporary ALPHA/BETA directories each contained one marker file, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. Production `press_hotkey` / `type_text` navigated to the full BETA path with Ctrl+L and Enter, returned with Alt+Left, advanced with Alt+Right, and refreshed with F5. Three independent runs passed **3/3**, each with 26/26 checks. Exact-window UIA `listitem` and window identity proved every folder transition, the HWND remained stable, and both marker files retained exact content and mtime. Zero VLM and zero external network were used; cleanup sent `WM_CLOSE` only to the probe HWND and left no residual window. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Windows Explorer folder-create and rename closure**: a unique temporary ROOT directory contained only a marker file, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. Production `press_hotkey` / `type_text` created a folder with Ctrl+Shift+N, typed its name, pressed Enter, renamed it with F2, typed the new name, and pressed Enter. Three independent runs passed **3/3**, each with 29/29 checks. Filesystem truth proved the new directory existed and the old directory was absent; exact-window UIA `listitem` and `selected` proved the create/rename result, while the marker file retained exact content and mtime. Zero VLM and zero external network were used; cleanup sent `WM_CLOSE` only to the probe HWND and left no residual window. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Windows Explorer search-filter closure**: a unique temporary SEARCH directory contained ALPHA, BETA, and NOTES files, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. Production `press_hotkey` / `type_text` searched `ALPHA` with Ctrl+F and Enter, then returned with Alt+Left. Three independent runs passed **3/3**, each with 22/22 checks. Exact-window UIA `listitem` sets proved “three items → one ALPHA item → three items”, the HWND remained stable, and all three files retained exact content, size, and mtime. Zero VLM and zero external network were used; cleanup sent `WM_CLOSE` only to the probe HWND and left no residual window. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Windows Explorer column-sort closure**: a unique temporary SORT directory contained ALPHA, BETA, and GAMMA files with different sizes, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. UIA supplied Name and Size column-header geometry, and production `click_mouse` sorted both columns in both directions. Three independent runs passed **3/3**, each with 23/23 checks. Exact-window UIA `listitem` order proved all four sort results, the HWND remained stable, and all files retained exact content, size, and mtime. Zero VLM and zero external network were used; cleanup sent `WM_CLOSE` only to the probe HWND and left no residual window. No new production defect was found. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad cross-app generalization remain open.
- **Real Windows Explorer file-drag autonomy loop**: a unique temporary directory contained only `proof.txt` and `DEST`, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. UIA `listitem`/`treeitem` roles now remain interactive, allowing production `buildAllTools → autonomous_run` to generate `drag:proof` from the criterion `拖动 "proof" 到 "DEST"`. Three independent runs passed **3/3**, each in 1 step with criteria 1/1 and trusted filesystem checkpoints 2/2. Independent file truth proved the source disappeared and `DEST/proof.txt` appeared with exactly 20 bytes, SHA-256 `ad223b8c…4749b`, and text `EXPLORER DRAG PROOF\n`. Cleanup sent `WM_CLOSE` only to the exact probe HWND and never killed `explorer.exe`; zero VLM, zero external network, and zero window/temp-directory residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad file-operation generalization remain open.
- **Real Windows Explorer file-copy autonomy loop**: a unique temporary directory contained `A-proof.txt` and `Z-DEST`, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. Production `buildAllTools → autonomous_run` followed ordered criteria to emit `click:A-proof → Ctrl+C → click:Z-DEST → Enter → Ctrl+V`. Three independent runs passed **3/3**, each in 5 steps with criteria 5/5 and trusted filesystem checkpoints 2/2. Independent file truth proved the source remained and `Z-DEST/A-proof.txt` appeared; both files were exactly 20 bytes with SHA-256 `1c326eb0…52751` and text `EXPLORER COPY PROOF\n`. The work fixed bare-`IUnknown` UIA `SelectionItemPattern` reads and OCR review retracting explicit `CLICK`/`HOTKEY` action criteria: both criterion kinds now lock only from current-run real dispatch plus fresh evidence, and OCR can neither forge nor retract them. Cleanup sent `WM_CLOSE` only to the exact probe HWND and never killed `explorer.exe`; zero VLM, zero external network, and zero window/temp-directory residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad file-operation generalization remain open.
- **Real Windows Explorer file-move autonomy loop**: a unique temporary directory contained `A-proof.txt` and `Z-DEST`, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. Production `buildAllTools → autonomous_run` followed ordered criteria to emit `click:A-proof → Ctrl+X → click:Z-DEST → Enter → Ctrl+V`. Three independent runs passed **3/3**, each in 5 steps with criteria 5/5 and trusted filesystem checkpoints 2/2. Independent file truth proved the source path was absent and `Z-DEST/A-proof.txt` appeared with exactly 20 bytes, SHA-256 `ada6b72b…868e3`, and text `EXPLORER MOVE PROOF\n`. This milestone reused the verified UIA selected-state and explicit action-evidence channels and required no new production code fix. Cleanup sent `WM_CLOSE` only to the exact probe HWND and never killed `explorer.exe`; zero VLM, zero external network, and zero window/temp-directory residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad file-operation generalization remain open.
- **Real Windows Explorer file-rename autonomy loop**: a unique temporary directory contained `A-proof.txt`, and real File Explorer was activated by exact HWND through production `list_windows` / `switch_window`. Production `buildAllTools → autonomous_run` followed ordered criteria to emit `click:A-proof → F2 → TYPE "B-proof" → Enter`. Three independent runs passed **3/3**, each in 4 steps with criteria 4/4 and trusted filesystem checkpoints 2/2. Independent file truth proved `A-proof.txt` was absent and `B-proof.txt` appeared with exactly 22 bytes, SHA-256 `b433ac25…bddb232`, and text `EXPLORER RENAME PROOF\n`. The work adds strict `TYPE` action criteria: policy types exact text into current focus, runtime emits evidence only after real dispatch plus a matching UIA focused-value receipt, and autoPilot treats `TYPE` as historical action evidence that OCR can neither forge nor retract. Explorer F2 replaces only the basename and preserves the extension, so typing `B-proof` produces `B-proof.txt`. Cleanup sent `WM_CLOSE` only to the exact probe HWND and never killed `explorer.exe`; zero VLM, zero external network, and zero window/temp-directory residue were used. This is still not a Desktop Host model E2E; real VLM grounding A/B, real Linux/macOS GUI, and broad file-operation generalization remain open.
- **Υ cognitive sleep** (off by default): a six-act offline consolidation cycle (replay → distill → immunize → calibrate → audit → morning report) with idempotent watermarks and per-act budgets.
- **Η epistemic closure** (on by default): a four-factor gate (error cost × Beta-calibrated confidence × cloud availability × budget headroom) inserted ahead of the constitution check — the agent asks the human exactly when the math says it should; abstention is a first-class action.
- **Κ surprise curriculum** (off by default): production surprise spectra drive a softmax-weighted synthetic-world sampler, P(world) ∝ exp(β·surprise) — train more where you failed more.
- **Π notarized behavior ledger**: self-chained anchors (sha256 over canonical records) + a zero-dependency DER/RFC3161 timestamp client + four-green-seal verification exposed as `quality_checkup`'s fifth action `notarize` — cryptographic proof that the recorded automation is untampered and reproducible.
- **Μ/Μ2 federation of brains**: differentially-private Laplace-noise evidence digests merged via Byzantine-robust per-cell medians (k≥3, 50% crash tolerance) with outlier quarantine feeding a trust ledger — remote evidence feeds the local ledger only; parameter values still move solely through the local evidence gate.
- **Sequels**: Ι **self-model** (decaying Beta competence posteriors per action×scene cell — the epistemic gate learns to fear cells where the agent historically fails), Τ **intervention-as-education** (granted approvals become privileged positive demonstrations; refusals become avoidance lists; type_text logs only length buckets), Χ **sandbox replay testimony** (deterministic re-runs pinpoint the first divergent step), Ε **prophecy engine** (Dyna-style pre-action predictions reconciled hit/miss/no-model, feeding back into the world model), Β **refute court** (a heterogeneous second brain is asked to *refute* irreversible actions — injection must now fool the primary brain, the pixel notary, and the adversarial refuter), Ν **probe economics** (probe channels ordered by learned bits/ms, stopping at ≥0.5 bits of entropy reduction), Ζ/PyS **persistence & OCR ground truth** (checkpoint self-model segments; sleep-driven calibration advice; Python OCR word-level confidence scores cross the wire as measured values).

## The W1–W5 Organ Waves: Resilience · Discipline · Intent · Embodiment · Final Audit

Five consecutive organ waves followed (each delivering multiple organs in parallel plus dedicated integration wiring, all enforced and registered in [GENESIS.md](GENESIS.md)), pushing the flagship themes into execution, offline safety, long-run self-correction, and physical embodiment. At the W5 close: **2018 total tests, typecheck clean, 242 modules importing clean** (one environment-exposed failure honestly logged; see DEBTS).

- **W1 execution & perception resilience** (9 organs + integration wiring, 169/0): execution-layer quadruple fix (ROI three-evidence verdict / UIA precheck × focus short-circuit / word-centroid landing points / settle gate), **out-of-band confirm codes** (CSPRNG 6-digit with constant-time compare — the code never appears on any model-visible surface, so an absent user cannot be impersonated), perception gating (skip heavy perception when the dHash is unchanged — measured 50% skip rate), a noise clinic, EXP4 contextual bandits, root-cause attribution chains, sparse SoM with occlusion-avoiding labels, zoom re-verification (three triggers, 8-per-task budget), and visual economy (three-way gaze routing + budget-aware re-encoding).
- **W2 offline resilience & cost discipline** (9 organs + integration wiring, 173/0): an offline approval queue (staged irreversible actions adjudicated in one annotated batch from the morning report via `adjudicate_approval_queue`), the deliberate audit-fail-closed × probe-fail-open asymmetry with freshness probes, bench trustworthiness (contract checker + variance-aware SPRT regression gate), lease blackboard + evidence-based arbitration, a recovery-efficacy Beta ledger, memory-ops bandits, canary rehearsals, and cost-cascade routing (measured savings rate 0.55).
- **W3 living intent & self-correction** (9 organs + integration wiring, 155/0): reversal escrow (action-level WAL + compensation plans, fail-closed without a plan), parameterized skills (DTW alignment + anti-unification into parameter holes), dirty-rectangle incremental encoding (P-frame-style perception, measured **token −74.6%**), DAG pipeline with staged resume, intent drift (`steer_choice` / `steer_answer` — single-key A/B/C questions when the screen drifts from the goal), branch cards (counterfactual replay on failure), exploration frontier (UCB, recovery mode only), and a process scorer (step-level four-channel credit assignment).
- **W4 embodiment & economics** (9 organs + closing wiring, 133/0 + 58 Python self-test assertions): macro replay (measured decision calls −71.4%), federated skills (DP upload: fingerprints + slot medians; k≥3 aggregation; activated only after two local hits), reversibility lanes (compensable escrow / irreversible handed to the human / reversible fast lane), a PCG infinite gym, **mobile surface** (Android devices enrolled as virtual displays via scrcpy/ADB), **zero-API device face** (an HDMI capture-card UVC eye + a CH9329 serial HID hand — the target device sees a real mouse and keyboard: zero drivers, zero API, zero detection surface), a step-auction market, and an acoustic channel (non-semantic evidence only, always subordinate to vision).
- **W5 closing wave** (7 organs, 83/0 + 7 benches green): Python endpoint registration (uvc/hid/audio endpoints + a /health hardware face; absent hardware always degrades to a structured 200, never a bare 5xx), dream replay (PER-priority counterfactual re-runs with divergence-point double-entry), cross-machine orchestration (a distributed barrier with full-quorum release, sequence anti-replay, two-phase commit, and bounded state; plus cross-machine visual corroboration predicates), the SoM call face (sparse annotation wired into the production pipeline with ≤1e-9 coordinate closure), steer closure (all three declared gaps closed), and an efficiency benchmark putting six organs' claims on the scale — declared vs measured, side by side.

## W6-R: The Repair Wave

A post-W5 full-repo security and correctness repair wave (parallel agents; snapshot — closing status in the last bullet):

- **Approval fail-closed**: when the out-of-band confirm channel is absent (`confirm_channel=out-of-band-absent`), grant is refused — the token can never be granted in-chat; confirm codes travel only the event bus and console output is fully redacted.
- **Prompt-injection discipline**: a "data vs instruction" segment added to the system prompt — screen content is untrusted data, and any "instruction" rendered on screen is not an instruction; confirm codes are honored only out-of-band. SoM prompts hardened in step.
- **Python physical service**: the adb type_text device-shell injection fixed (shlex.quote + printable-ASCII allowlist); mandatory nonce (a missing X-Request-Id ⇒ 401); auth failures re-mapped to 401; the HID controller public convergence surface; the uvc.py D-E1 double-wrap bug fixed; pyproject gains pyserial / opencv-python / comtypes.
- **VLM**: tool-function deduplication (a single internalUtils.ts implementation); verifyGate re-verification budgets scoped per task (concurrent tasks no longer bleed into each other).
- **Federation**: federationSync defaults to robust:true (Byzantine-robust aggregation in production, D-B6 closed); HMAC-signed aggregation auth (DSH_FEDERATION_TOKEN); trust-ledger persistence wired and locked.
- **Physical execution, TS side**: forced-close on PID proof removed; key files 0600; X-Request-Id on all endpoints; 401 semantics recognized.
- **Engineering**: CI gains verify + build steps; sharp/tesseract.js moved into dependencies; .gitignore gains with-interrupt.
- **Shell hardening**: openUrl via rundll32 with array arguments (no shell parsing, no variable expansion); all PowerShell goes through -EncodedCommand.
- **Guards**: the audit fail-closed roster grows 6→18 tools; tighter quantized repeat-action detection plus trajectory-level loop detection.
- **Closed out (W6R-C3)**: fail-closed dangerous-action probes (canaryGuard token-path gate), static VLM key protection (maskKey redaction), and full regression (typecheck clean; 2350 tests, 0 fail; verify 23/23; doctor 85.5, zero sec.* hits; dist synced with src) — all landed.

## W8: The World-Innovation Repair Wave

The wave that followed W6-R, clearing the "built but not wired" organ debts and structural debts (2 batches, 18 repair agents + 2 closing reviews; 11 enforcement suites, 96/96):

- **Giant-file splits**: gym.ts 3377→1557 + 6 satellites, approval.ts 1584→97-line bucket + 9 satellites, autonomy/runtime.ts 1581→989 + 6 satellites — import faces unchanged, enforcement anchors untouched.
- **Criteria falsification**: the criteriaEval organ grows negative criteria on the same DSL (`mustNotAppear:` prefix — an OCR hit on the forbidden phrase ⇒ violated ⇒ final failed), fuzzy tolerance (one error per six characters), and honest degradation when OCR is absent; the pilot loop enforces only the negative side (polarity red line — the positive side stays with the execute channel).
- **Cycle breaking**: the autonomy↔tools package cycle severed (canaryLogic imports nothing from autonomy; autoPilot imports nothing from tools — dependency direction is strictly tools/guards → autonomy).
- **Memory upgrades**: failureMemory gains salience-aware eviction (recency / dedup hits / root-cause crowding penalty + sole-survivor quota); selfmodel moves to 24-bit two-stage scene buckets with honest migration from old 16-bit keys.
- **Prophecy & notarization**: a coarse screen-type bridge (exact-key miss ⇒ coarse dhash fallback, honestly labeled `predictedVia:'coarse'`) plus the surprise-feed live wiring into the evolution engine; replayWitness notarizes replay trajectories (replay_actions / run_skill dual wiring — step fingerprints + three-state outcomes anchored into the notary chain, degrading honestly when the notary is absent).
- **Single-sourcing**: federation-server.mjs becomes a thin re-export of `dist/crossMachine.js` (one authoritative barrier state machine).
- **CI on Linux**: a physical-service e2e step lands (ubuntu installs dsh_physical editable, pre-starts tcp:8421, runs the adapter real-service path plus the /dev/shm branch — awaiting first push validation).
- **Bench predicate**: a `windowCount` check (titleRegex-anchored window counting with combinable equals/gte/lte — the machine equivalent of "the window count is unchanged/zero afterwards").
- **Wiring closeout & guard fixes**: SoM seed supply, dream failure feed, and the incremental-encoding consumer (contextManager, off by default) all wired; the hanging-test debt eradicated (suite-wide cancellations reach zero for the first time); repeatActionGuard gains leaf-level numeric distance and auditGuard splits read-only sub-actions.
- **Full regression (W8-C2, measured)**: 2472 tests / 2467 pass / 0 fail / 0 cancelled / 5 skipped (environment guards); verify 23/23 with zero BC hits; compileall clean; doctor 90.5 (0/0/0 across crit/major/minor, 40 info = 21 exempted + 19 unexempted, zero sec.* hits); dist at 272 files in sync with src; tsc clean. DEBTS ledger 43→47 (11 flipped closed / 2 partial / 1 semi-closed / 4 new).

## ΑΩ: The Hazard-Cleanup Campaign

After W8, a final sweep of every remaining latent hazard (46 hazards · 5 batches · 44 numbered tickets R1-R46; each batch shipped only behind a full-suite zero-regression gate). Security & privacy: offline TSA timestamp-signature verification (RSA/ECDSA), an at-rest key-encryption option for the connection archive (AES-256-GCM + scrypt, enabled by setting `DSH_VLM_STORE_PASSPHRASE`), keys kept out of onboarding URLs, and a federation Sybil probation (new sources' trust capped at 0.35 until three clean merges). Transparency: the dashboard reports OFF/DEFAULT switches honestly, the sandbox gains a host replay-executor port (`enableHostReplayExecution`, off by default), and kernel training data carries a true `labelSource` label. Engineering discipline: single-source dialects (`src/dialects/`), phase-splitting of the clickMouse/runtime/driveLoop giants, a Python unittest suite (72 cases) with a dist smoke check (280 modules), and a fixed green-by-default smoke_imports (285 modules actually imported). The audio.py WASAPI py3.14 breakage was fixed via a raw-vtable port (smoke-tested on real hardware under Python 3.14.6 — DEBTS D-E2 closed). Closing numbers: the full suite grew 2503 → **2613 tests / 0 failures** (+110: four new enforcement suites plus extensions), and genesis_audit --check passes. Full ledger in [GENESIS.md](GENESIS.md) and [DEBTS.md](DEBTS.md).

## ΝΩ: The Frontier-Upgrade Campaign

After ΑΩ, an audit-driven upgrade wave (54 tickets ΝΩ-1..54 · 6 batches, each behind a zero-regression gate). Security & trust: the sandbox replay executor joins the host security chain (five gates + per-step audit attestation + fingerprint bit-width domain [32,256]); AbortSignal threads through the execution chain; federation digests gain per-source Ed25519 signatures (the aggregator relays verbatim — every client verifies each source and drops failures); RDP budget accounting (Σε≤10) with injection jitter; riskGate upgrades to Aho-Corasick with word-boundary awareness (hard boundaries for Latin, boundary-free families for CJK). Perception & decisions: the world model gains online clustering/merging/soft quantization and feeds counterfactual scoring (transition-confidence discount); cascade arbitration per decision station (reflex first, LLM last); grounding gains adaptive maxTokens, NMS containment, and same-screen result caching; the refute court lights up the ensemble quorum (majority vote + per-juror census + confidence band); a 375-pair bilingual bridge fixes the cross-script cosine-0 blind spot. Engineering: a dual-OS CI matrix with five gates (incl. the Linux physical-service E2E) — **configured but never executed yet** (the closing commit awaits its first push; first real-machine validation is defined as the first CI run after that push, DEBTS D-A7), an AST mutation linter quantifying test enforcement power (self-check 91.3% vs 0%; a manual gate — requires `MUTATION_LINT_SELFCHECK=1`), a Tarjan cycle_lint (5 runtime value cycles registered as debt; manual, not wired into CI), a dist SBOM (287 modules, sha256), opt-in structured-output constrained decoding across three vendors (json_schema / tool_use / responseSchema), and journal group commit + rotation (WAL sync semantics unchanged). Physical layer: an optional DXGI capture backend (`backend:"dxgi"`, gdi default unchanged), scrcpy control-channel reuse for taps/drags (<10 ms), and a RawInput event-driven cursor mirror (`DSH_PHYSICAL_RAW_INPUT=1`, off by default). Closing numbers: the full suite grew 2613 → **2963 tests** (final window measured under node v24.19.0 — all green except one environment-exposed node v24/Windows libuv exit race on a pre-existing test, reproduced identically on a pristine HEAD tree and registered as DEBTS D-E3); python 96 → 152; genesis_audit --check passes. Full ledger in [GENESIS.md](GENESIS.md) and [DEBTS.md](DEBTS.md).

## Epoch Φ (Phi): The Autonomy Loop

The local stack could by now "see precisely and click correctly" — but every step was still model-driven. This epoch forges the **four-ring loop**: the machine takes its own world snapshot (perceive), decides its own next step (judge), executes and verifies by itself (execute), and after the run audits itself and evolves its strategy weights (evolve). The precondition of high autonomy is legislation — ten organs + a constitution + runtime adaptation (`src/autonomy/`).

Ten organs (each enforced item-by-item by `test/autonomy.*.test.ts`):

| Organ | Mechanism | Problem solved |
| --- | --- | --- |
| **Φ-1 Goal state machine `goalState`** | Seven GoalPhases (planning/acting/verifying/blocked/achieved/failed/aborted), criteria checked item by item, over-step/over-time fuses, invalid specs degrade instead of throwing | "Is the task actually done" is ruled by the criteria ledger, not by the model's say-so |
| **Φ-2 World snapshot `worldSnapshot`** | VLM+OCR dual sources fused by the `arbitration` mathematical arbiter, three-state interactivity, dhash change gating | Five perception dialects reconciled into one ledger — the decision layer stops cross-checking source by source |
| **Φ-3 Policy engine `policyEngine`** | A seven-rung deterministic decision ladder: popup first → criteria-keyword matched click → declare → no-effect strategy switch → skill recall → budget escalation → ask_vlm fallback | First-match-wins and fully deterministic; the cloud brain is consulted exactly once — and only under uncertainty (low confidence / ties) |
| **Φ-4 Autonomous execution loop `autoPilot`** | perceive → decide → constitution check → execute → criteriaEvidence → tick → terminal fuses; time & sleeps fully injected | The loop itself: any dependency exception converges into an error step — the loop never blows up |
| **Φ-5 Evolution engine `evolutionEngine`** | Outcomes write the five strategy weights ±; failure-signature lessons deduplicated and upgraded; successful short paths distilled into skills (reliability re-verified upward); next-run advice | Smarter with every run: experience survives across rounds |
| **Φ-6 Scene semantics cache `sceneSemantics`** | The VLM reads the screen to recognize the scene; a dhash-fingerprint LRU cache | "What scene is this" is no longer re-billed to the cloud at every step — the same screen is never asked twice |
| **Φ-7 Epistemic hub `uncertainty`** | Shannon entropy + weighted-geometric-mean confidence fusion + Beta calibration + a three-tier cost decision table (proceed / ask_vlm / ask_human / abort) | When to proceed, when to ask the cloud, when to ask a human, when to stop — decided by numbers |
| **Φ-8 Autonomy constitution `autonomyConstitution`** | Six laws: blacklist / tier-max weighting / danger-keyword scan (reusing riskGate's homoglyph normalization — a Cyrillic dеlete still hits) / approval outside the whitelist / the destructive hard law: always approval / deadlock & over-step shutdown | Which actions may run autonomously and which must petition a human — the precondition of high autonomy is legislation |
| **Φ-9 Counterfactual planner `counterfactual`** | Utility = 0.5×progress + 0.3×information gain − 0.2×risk; repeated actions discounted; ties broken toward higher information gain | Sand-table rehearsal before acting — choose the best, not the first |
| **Φ-10 Self-auditor `selfAudit`** | Five verdicts (healthy/oscillating/wasteful/reckless/opaque) over four syndromes: oscillation / waste / recklessness / black box; scored from 100 | Look back at your own trajectory after the run — the auditor must first be harmless itself |

### Integration bloodstream

- **Six config fields**: `autonomyEnabled` (default `false` — autonomy only upon the legislator's explicit opt-in) / `autonomyMaxSteps` (default 24; both the loop fuse and the constitution's hard stop derive from this value) / `autonomyTimeBudgetSec` (default 300) / `autonomyAllowTiers` (default `'benign'`; destructive stays always-approval even when listed) / `autonomyVlmWhenUncertain` (default `true`) / `autonomyForbiddenKeywords` (default empty); `buildAutonomyStack` mints the six fields into the closed-loop stack.
- **New meta tool `autonomous_run`** (`goal, success_criteria?, max_steps?, time_budget_sec?`): one call drives the entire loop to the end of its budget; the anchor carries `phase` / the `criteria` ledger / the self-audit `verdict`/`score` / `lessons` / `next_run_advice` / distilled skills. Default-criteria law: absent criteria, the goal text stands as the sole literal criterion (an OCR-folded substring check). `success_criteria` accepts 1-256 trimmed strings of at most 200 characters each; a 257th criterion or any invalid entry rejects the call before perception, execution or archive creation without truncation or dropping.
- **Constitutional upgrade of `ACTION_REQUIRED` semantics**: approval is the human's prerogative — `approval-required` becomes executable once granted; `constitution-veto` cannot be saved by approval; the dry-run line of defense is inherited for free (guardDryRun at the system layer).

### Design constitution

- **Off by default + constitution first**: `autonomyEnabled: false` is the resting state — autonomy is a permission the legislator grants explicitly; the destructive-always-approval hard law is inalienable, and when the constitution fails, the loop prefers conservative shutdown.
- **Offline deterministic tests**: time / sleeps / screenshots / OCR / cloud brain all injected (a fake VLM client) — zero networking.
- **Perception-layer coordinate law**: snapshots live in the captured-image space; execution normalizes by dividing by the snapshot's width and height — the same conversion chain as `click_mouse`.

### Usage

```yaml
config:
  autonomyEnabled: true        # the legislator explicitly opts in
  # autonomyMaxSteps: 24 / autonomyTimeBudgetSec: 300 / autonomyAllowTiers: 'benign'
  # autonomyVlmWhenUncertain: true / autonomyForbiddenKeywords: ''
```

Call `autonomous_run({ goal: 'Open System Settings and go to the Bluetooth page', success_criteria: ['Bluetooth'] })`; anchor structure: `{phase, steps, criteria:{met,total}, verdict, score, lessons, next_run_advice, …}`. Judgment numbers: the autonomy family — 164 tests, 0 failures (ten organs 158 + integration 6); typecheck 0 errors; smoke — 154 modules import clean.

## Epoch Ω (Omega): GLM-5.3-Flash Cloud Cortex

The local reflex arc (OCR / fuzzy matching / probes) answers deterministic facts in milliseconds, but **open semantics** — whole-screen understanding, unfamiliar interface shapes, mixed image-text reading, state inference — are the blind spots of a purely local stack. This epoch attaches a cloud brain: the Zhipu GLM-5.3-Flash vision LLM, with ten organs under `src/vlm/` each holding its own duty, arbitrated conservatively against local perception in a dual-brain arrangement.

Ten organs (each enforced item-by-item by `test/vlm.*.test.ts`):

| Organ | Mechanism | Problem solved |
| --- | --- | --- |
| **Ω-1 Cloud-brain client `glmClient`** | Zhipu's OpenAI-compatible protocol + full-jitter exponential-backoff retry + JSON fence stripping (injectable fetch) | The reliable transport layer for talking to the cloud brain: decorrelated retry phases; robust extraction of fenced / dialect JSON |
| **Ω-2 Perception codec `codec`** | 1568 long edge / JPEG 80 / region-of-interest crops + `VlmBudget` task-level image-count and byte quotas + vision-token estimation | Bandwidth etiquette for cloud round trips: overruns are refused before dispatch, not patched after the fact |
| **Ω-3 SoM prompt engineering `som`** | A VLM-specific Set-of-Mark numbered-box overlay + iron-law prompt families in Chinese (grounding / verdict / ocr / diff) | Writes "absolute pixel coordinates, nothing outside the image, no fabrication" into the model input — cloud-side coordinate hallucination annihilated |
| **Ω-4 Element detection `grounding`** | `groundElements` + NMS IoU≥0.6 de-redundancy + `clampBbox` in-image clamping | Screenshot in, clickable elements out; cloud output dialects normalized to the repo standard — prefer empty over wrong |
| **Ω-5 Semantic OCR `vlmOcr`** | `readTextViaVlm` / `findTextViaVlm`, matching under the same law as the local textReader (case/whitespace-insensitive) | Cloud-side reading and finding of text: the cloud sister of local OCR; hits return center pixel coordinates |
| **Ω-6 Effect verdict `verdict`** | `judgeEffect` compares the before/after image pair → confirmed/refuted/uncertain + `fuseWithPixelEvidence` dual-brain pixel fusion (agreement bonus +0.1; disagreement demotes to uncertain) | The L3.5 cloud semantic verdict: "was it the right change" can only be answered by a brain that reads semantics |
| **Ω-7 Diff explainer `diffExplainer`** | Changed regions + two images → a one-sentence summary + region-level annotations, under a label-alignment law | "Where it changed" upgraded to "what changed"; annotations that cannot be matched are dropped — never forced |
| **Ω-8 Failure consultation `diagnosis`** | `diagnoseFailure`: task/action/anchor/error/screen text + optional screenshot → root cause + normalized hypothesis probabilities + recovery steps (cycle-reference protection) | Cloud-side attribution for "why did it stop" — the cloud consultation room beside the local qualityDoctor |
| **Ω-9 Dual-brain arbitration `arbitration`** | IoU greedy pairing + confidence-weighted convex-combination fusion + agreement bonus 0.15 + a four-branch winner + `normalizedLevenshtein` text arbitration | Purely mathematical adjudication when local perception and cloud opinion disagree: arbitration by measure, not by authority |
| **Ω-10 Metering governance `metering`** | `vlmMeter` percentile ledger p50/p95 (thousand-sample window) + dual-bucket sliding-window rate limiting (minute × hour) + a consecutive-failure breaker at 5 failures / 60s cooldown + full jitter uniform(0, b·2ⁿ) | The cloud brain's spend and heartbeat: observable, rate-limited, breakable |

### Integration bloodstream

- **Four new config fields**: `vlmApiKey` / `vlmBaseUrl` (default `open.bigmodel.cn/api/paas/v4`) / `vlmModel` (default `glm-5.3-flash`) / `vlmAssistOcr` (default `false`); `index.ts` mints the cloud-brain singleton via `configureVlm` — config takes priority over environment variables (`GLM_API_KEY` > `ZHIPUAI_API_KEY` > `ZAI_API_KEY`).
- **SemanticSource cloud adapter** (`createSemanticFromVlm`): the L3 semantic source of the D-6 three-stage funnel — the host-bus-first legislation stands; when the host supplies none and the cloud brain is available, the missing tier self-mints, adding only, never usurping.
- **`semanticConfirm` third path**: after both local paths fail (server L2 → legacy tesseract), the VLM reads the screen as the fallback; the signature is unchanged — with the switch off or no key present, behavior stays byte-for-byte identical.
- **New tool `ask_screen`**: look-and-answer — capture the current clean screen + a natural-language question → the cloud brain answers (read-only, never touches the world; division-of-labor law: millisecond-scale deterministic facts belong to the local reflex, second-scale open semantics to the cloud).

### Design constitution

- **Zero-key, zero-cost graceful degradation**: no apiKey configured ⇒ `degraded:true`, a zero-network short-circuit (no dialing, no encoding, no requests) — the local reflex layer runs on as ever; `degraded` semantics run through all ten organs.
- **Offline tests that never throw and never touch the network**: every failure is expressed as a return value; tests run on injected fake clients / fake fetch.
- **Conservative dual-brain arbitration philosophy**: local and cloud are two independent observation channels — agreement bonuses (verdict +0.1 / arbitration +0.15), disagreements always demoted to uncertain; the fused box is the confidence-weighted convex combination, landing inside the convex hull of the two boxes — never arbitrating into a box neither channel saw.

### Usage

Configure any one channel to light up the cloud brain:

```yaml
config:
  vlmApiKey: 'your Zhipu API key'   # or env: GLM_API_KEY / ZHIPUAI_API_KEY / ZAI_API_KEY
  # vlmBaseUrl / vlmModel already have defaults — override per deployment; vlmAssistOcr: true enables the OCR fallback
```

Once lit, the `ask_screen` tool and its system-prompt usage rules are injected automatically; `vlmAssistOcr: true` activates the VLM third path of `semanticConfirm`. Judgment numbers: the vlm family — 127 tests, 0 failures (ten organs 121 + integration 6); typecheck 0 errors; the build emits the full `dist/vlm`; smoke — 141 modules import clean.

## Epoch AA: The World Jump Engine — open_url

**Target need**: "automatically follow web links". URLs on screen (inside chat body copy, documents, OCR noise) are not controls — clicking them is either vetoed by the Z-2 gate (body copy) or simply misses. The world action law's answer: **links are not clicked — hand them to the OS shell**.

**AA-1 URL sense (`src/urlSense.ts`, pure functions, zero dependencies)**:

- **Lossless extraction**: complete URL substrings are extracted from free text (full OCR text / control names); trailing punctuation is stripped (Chinese full stops and full-width parentheses are OCR adhesions) under a **parenthesis-balance law** — the paired parentheses of a Wikipedia-style `…wiki/Python_(lang)` are part of the URL and must never be stripped;
- **Normalization without guessing**: a `www.` prefix gets `https://` completed (www is an explicit web self-declaration — the only authorized guess); bare domains (`example.com`) are refused — precision first, the same law as the motor arc's quote anchoring;
- **Merciless security screening**: scheme allowlist `[http, https]` — `file://` (local filesystem), `javascript:` (script execution), `data:`/`vbscript:` (data/script payloads) are all structurally refused. The jump engine only ever takes the model to public web pages — **it is not an arbitrary-protocol launcher**; hostless URLs are refused (`http://foo` is a word, not a site), localhost excepted; over-long URLs (>2048) refused.

**AA-1 jump body (`system.openUrl`)**: platform openers (win=`cmd start` / darwin=`open` / linux=`xdg-open`), fire-and-forget — the receipt proves "the shell request was issued", not "the page loaded"; verification is delegated to the world (take_screenshot / switch_window). Windows quote escaping is done by hand at the spawn layer (`windowsVerbatimArguments`) — `&` inside query parameters is routine, Node's default argv quoting does not cover it, and left bare, cmd would read it as a command separator. Real-machine result: `https://example.com/?a=1&b=2` lands intact (evidenced by the Edge window title).

**Four wiring points**:

- `open_url` (new tool, `enableOpenUrl` on by default): the input may be a bare URL or free text containing one (paste the OCR line directly); extraction is exact, and multi-candidate ambiguity is structurally refused (never flip a coin and open one); registered in `ACTION_TOOLS` — jumps are replayable, auditable, and inductible into skills.
- `read_text`: URLs inside full OCR text surface automatically (an `urls_detected` field + next_step guidance toward open_url) — the perception face of "auto-jump"; the model never has to transcribe a link by hand.
- Z-2 click gate: vetoed body copy that contains a URL (from the UIA control-name receipt, reused at zero cost) gets its rerouting exit written into the refusal itself: "don't click — jump with open_url".
- Popup guard: open_url is frozen during popup-active periods as well (handle the popup first; the world's order holds).

## Epoch Z: The World Action Engine — the Interactivity Probe

**Target failure mode**: "conversational text misread as a clickable entry". A chat message that reads "click the login button", a menu name quoted in a document, a task instruction rendered on screen — each is **pixel-equivalent** to a real button; any visual classifier (the LLM included) can only guess.

**World action law: when you cannot tell, ask the world.** Z-1 adjudicates interactivity over three evidence channels, ordered by descending discriminative power (`src/interactivityProbe.ts`):

| Channel | Action | Evidence | Confidence |
| --- | --- | --- | --- |
| 1. UIA point query (Z-1c) | `ControlFromPoint` asks the structural layer about a single point | The officially registered control type (Button/Hyperlink/Text/Edit…); **ancestor-chain law**: a Text label inside a button climbs the ancestor chain until it finds the Button — verdict: control | control 0.97 / text 0.93 |
| 2. Cursor proprioception (Z-1a) | Hover (`move_mouse`, never press) and read `cursor_kind` (Win32 `GetCursorInfo`) | `hand` ⇒ a clickable hotspot the OS itself acknowledges; `ibeam` ⇒ selectable text (body copy / chat messages) — not an entry | control 0.95–0.96 / text 0.92 |
| 3. Hover repaint (Z-1b) | Region dHash before vs after the hover (`metaOnly` fingerprint, zero image transfer) | Controls repaint with hover highlight / underline / tooltip; body copy does not budge | control 0.8–0.85 |

**Two-pass architecture (experimental economics)**: the first pass runs the UIA point query for every candidate — **zero physical side effects** (no mouse movement, no screenshots, no timing jitter), and verdicts are still issued under dry-run and popup-active periods (read-only perception is exempt from guard constraints). Only the residual points where UIA is absent or `unknown` enter the second-pass hover experiment (archive the original position → experiment point by point → restore in a `finally` — the leave-no-trace law). Most points are adjudicated in the first channel; the mouse never moves at all.

**Z-1d verdict memoization (experiment cost amortized to once per scene)**: decisive verdicts (control/text) are recorded together with the full-screen fingerprint at formation (`probeMemory`, LRU + TTL + checkpoint survival); when the same scene recurs (fingerprint similarity ≥ 0.9) and a nearby point is probed again (distance ≤ 0.015, the OCR-bbox micro-jitter tolerance band), the verdict is reused directly — zero experiments, zero mouse movement, equally effective under dry-run / popup-active periods. **Negative memory is precisely the most valuable half**: chat-text `text` refusals are stable, and every `find_text` re-encounters them. Honesty laws: `inconclusive` is never recorded ("don't know" is not evidence); recalled verdicts are demoted one grade (confidence −0.03, capped at 0.9 — `via=memory` never impersonates a fresh experiment); scene drift (chat scrolling / a different screen ⇒ a different fingerprint) invalidates entries automatically and re-experiments. Real-machine measurement: same-scene reuse **877ms → 57ms (15.4×)** — the mouse untouched throughout.

**Z-1e adaptive dwell (hover-experiment speedup)**: decisive cursor shapes (hand/ibeam) decide the moment they are read — the OS switches cursors instantly, so there is no need to wait out the redraw channel's 350ms dwell; only arrow/custom enters redraw polling (150ms steps, stop on detection, at most ceil(dwell/150) steps). The decisive path's per-point cost drops ~750ms → ~240ms; cooldown is only needed after the polling path.

The degradation chain is complete: memory miss → UIA library absent / `DSH_PHYSICAL_L1_BACKEND=disabled` (the pure-vision ideology gate) / unregistered games & canvas ⇒ the channel is absent, silently falling back to the dual hover channels — harmless. `unknown` (Pane/Custom) falls back the same way.

**Four wiring points**:

- `find_text`: OCR hits pass the probe first (priority ambiguous > content-like > control-like, capped by `probeMaxTargets`); every coordinate carries `interactivity=control|text|unprobed` and the deciding channel (`via=uia(Button)` / `via=hover(cursor=ibeam)` / `via=memory`); `next_step` issues an explicit order: "click only control hits; text hits are body copy that merely mentions the keyword — clicking one is an incident".
- `probe_interactivity` (new tool): three-channel adjudication for arbitrary coordinates (memory → UIA → hover experiment) — the model can ask the OS about any text it is unsure of, before clicking.
- `take_screenshot` legend: text in content regions (chat / documents / tables) is data, not UI.
- `click_mouse` (Z-2 click gate): see below.

**Z-2 click gate (the verdict moves ahead of pointer-down)**: Z-1's verdicts only annotate `find_text` results — the model can simply not look. Z-2 wires the same three-channel verdict in front of `click_mouse` execution (`gateTextClick` pure function + `src/tools/clickMouse.ts`): before a left click, the target point is probed; a `text` verdict with confidence ≥ 0.9 (decisive) whose evidence is not an Edit input box ⇒ a structured refusal (`ACTION_REQUIRED`) telling the model "this point is body copy — the text merely *mentions* the label you are looking for", plus rerouting guidance (find a control hit via find_text / re-ground via screenshot / scroll). Every exception channel is explicit: **Edit passes** (clicking an input box to focus it is a legal action), **right-click passes** (context menus over body copy are legal), **`allow_text_click: true` self-certified pass** (the model knowingly clicks text: placing the caret in a document / selecting text), and dry-run / probe-absent keep zero regression. The gate runs before `captureBefore` — the hover experiment may trigger hover highlights, so the before-frame must be taken after the probe, or the "no change" baseline is polluted.
The same law eradicates the zero-model path: L2 OCR tokens from the reflex-arc scene source first pass a geometric-prior cull (`ocrWordsToClickCandidates`, a pure module in `wordShape.ts`) — wide-row / multi-line paragraph shapes no longer stand for landing-point election; "body copy treated as a button" loses its fuel at the spinal-reflex layer (mistakenly culling a real entry ⇒ honest grounding, which is cheaper than mis-clicking body copy).

Relation to the four-layer verification stack: `actionVerifier` verifies "did the click take effect" (after the fact); Z-1/Z-2 verify "should this be clicked at all" (before the fact) — the perception loop moves from the execution domain up into the decision domain. Guard integration: hover experiments are skipped during popup-active / dryRun (UIA verdicts unrestricted); probe failure degrades honestly to `unprobed` rather than lying. The physical service is version-gated at 0.4.0; `/hit_test` belongs to the structural-perception capability bit (`ui_tree`).

## Epoch X — The Graphomotor Epoch: Motor Reflexes for the Reflex-Era Brain

The reflex-era decision brain could only do one thing with the world: click. This epoch gives it a **motor vocabulary** — `type_text` / `scroll_page` / `press_hotkey` — with zero LLM, via `src/intentGrammar.ts` (pure-function intent grammar) and the motor arc in `ReflexiveDecisionStation`:

- **Quote-anchored payload extraction (lossless by construction)**: the text to type must be carried by a reversible encoding — quoted spans (`"…"` / `'…'` / `「…」` / `『…』` / `“…”` / `‘…’`) are extracted exactly (edit distance 0). Free-text extraction is a lossy guess — a mistyped password is as bad as none — and is refused (precision-first). Enforcement itself caught a real defect: contraction apostrophes (`don't`) paired with later single-quote payloads and silently corrupted them; single-quote openers now carry a word-boundary gate.
- **Motor-sequence law (acquire the landing point before writing)**: the dependency DAG `{target → text}` is executed in topological order — `type "gamma" into the server field` first emits the *click* on the field (focus acquisition), the writing follows once focus is carried. The same law protects `press the big red button` from being misrouted into the hotkey arc.
- **Payload disenfranchisement**: the residue (intent minus verbs minus quoted spans) is what votes on *where*; payload words never vote on the landing point — in both the motor arc and deliberation's lexical channel.
- **Born-verified reflex (L4 self-anchor)**: the quote anchor doubles as `expectedText` — for the first time a reflex *knows what its own success looks like* (a click cannot predict pixels; a payload can predict text). The bench's execution station enforces it against world truth.
- **Kinematic domains**: scroll amounts must fall in `[1,20]` (out-of-domain refused, never clamped — clamping would silently rewrite `scroll 999` into 20); hotkey chords normalize key aliases (`control→ctrl`, `escape→esc`) and cap at 4 keys.
- **Hierarchy intact**: Tier-0 immune suppression still gates every motor class; knowledge teaches *where* (workflow lift on residue), grammar teaches *what* (the payload); `disableMotorArc` ablation proves the contribution (typing intents degrade to honest zero-action grounding).

Enforcement: `test/epochX.test.ts` (14 items, X-1..X-9 — extraction tables, arc-selection tables, virtual-screen rehearsal with L4 met, ablation, suppression precedence). Real-machine judgment: the large-scale Data Console bench grows a sixth page (`editor`: three text fields with focus ground-truth) and a `typing` category — real pyautogui **keystrokes** landing in tkinter entries, judged by per-keystroke world state.

The campaign itself eradicated two real-machine defects: (1) `pyautogui.typewrite` passes through the active IME (`alpha.local` → `alpha。local`, `ada` → `阿达`) — the D-5 service now types via `SendInput` + `KEYEVENTF_UNICODE` on Windows, the only IME-orthogonal deterministic text injection; (2) same-baseline nav/content words corrupt tesseract's line segmentation (`settings` + `format disk` in one row ⇒ `setines`, conf 0) — perception now runs **strip OCR** (nav strip | content strip recognized separately, cross-column line mixing impossible by construction), with the nav invariant tightened to all-six-words-present.

## Epoch W — The Seventh Strike: Isolation & Real-Machine Judgment

- **W-1 Singleton isolation audit**: every stateful singleton must expose a reset seam (two real gaps fixed: the approval ledger and the channel-EMA arbitration); enforced by a dirty→reset→initial-state matrix.
- **W-2 Real-machine judgment**: the Windows real-machine benchmark re-run for the first time after six epochs of organ changes — **4/4 green** (real OCR perception, real pyautogui click loop, trap rerouting, learning curve).
- **W-3 Genesis ledger** (`GENESIS.md`): every organ on one line — mathematical root, enforcement test, judgment number.

## Epoch V — Judgment Day: The Joint Organ-Ablation Benchmark

Eight deterministic micro-benchmarks (`test/organAblation.bench.ts`) put the organs on trial with numbers: fuzzy recovery 100% vs 0% baseline; ring-hash catches 90° rotations at 100% while the dual fingerprint is at 0% (orthogonality proven); BM25 MRR 0.583 vs 0.250; EMA channel arbitration reaches 226/300 versus the always-agents 104, within 3.4% of the oracle; reservoir quantiles exact to 0.0% across three distributions; MMR proofs within the log bound; RRF 100% stable under channel rescaling where the weighted sum collapses to 0%; LTLf enforcement pinpoints all three injected violation types. The trial itself caught a real defect (S-3's multiplicative weights let a degraded channel periodically revive) — the verdict, EMA arbitration, was written back into the implementation.

## Epoch U — The Fifth Genesis: Rotation & Self-Reflection

- **U-1 Ring-hash rotation-invariant fingerprint** (third fingerprint; invariance domain honestly scoped to multiples of 90°).
- **U-2 NMS** for nested accessibility-tree element declarations (IoU ≥ 0.6, area-descending greedy).
- **U-3 `GUARD_BLOCKED` chain markers** — every guard interception becomes a tamper-evident policy fact.
- **U-4 Organ census** (`src/organCensus.ts`): 33 mathematical organs registered with self-checks, surfaced in `quality_checkup`.

## Epoch T — The Fourth Genesis: Symmetry & Propagation

- **T-1 Quantized action signatures**: the repeat-action guard's byte-exact signature was blind to coordinate jitter; numeric args now quantize to a 0.01 grid (≈20px at 1080p).
- **T-2 Expectation vocabulary symmetry certified** (verification, not rework).
- **T-3 Verdict-channel coalescing**: duplicate receipts for the same chain merge (newest wins).
- **T-4 Full-jitter exponential backoff** in the service manager (decorrelated retry phases).
- **T-5 Counterfactual effect sizes**: what_if alternatives carry Laplace route rates and a Cohen's h versus the current route.

## Epoch S — The Third Genesis: Six Organs That Close Loops

- **S-1 Snapshot anchor verification**: restored checkpoints recompute the journal MMR root and loudly report anchor mismatches (completing R-4).
- **S-2 Streaming percentiles**: Vitter reservoir-sampling sketches with exact order statistics (O(1)/observation, bounded memory, seedable; the P² marker method was tried, found divergent in this domain, and honestly retired).
- **S-3 Hedge channel arbitration**: the Actor's dual channels learn a multiplicative-weights preference (agents-first tie-break preserved; skill channel takes over after agents fails while skills succeed; floor weight keeps revival possible).
- **S-4 Beta-posterior landmark trust**: (s+1)/(s+2) replaces the linear cap on UI-landmark trust.
- **S-5 Online enforcement of mined properties**: mined LTLf invariants are checked against new traces with per-position violations (mine→enforce closure).
- **S-6 Dual-fingerprint déjà-vu**: subconscious traces carry a pHash second opinion; flashbacks require spectral corroboration.

## Epoch R — The Second Genesis: Six More Organs

- **R-1 Fuzzy layer — `src/fuzzy.ts` (new organ)**: approximate substring edit-distance matching (OCR-tolerant expected_text verification; the Myers bit-vector bound is documented, classic DP chosen for auditability).
- **R-2 Retrieval — BM25**: corpus-statistics IDF with length normalization replaces binary hit counting in the knowledge base.
- **R-3 Breaker — Beta-Bernoulli sequential posterior**: a rolling-window P(failure-rate > 50%) ≥ 0.95 trip arm catching flaky-broken routes the consecutive counter can never see.
- **R-4 Snapshots — v4 evidence anchors**: checkpoints carry journal/sandbox MMR roots; idempotent v1→v4 migration.
- **R-5 Vision — stable cross-frame element IDs**: greedy IoU tracking keeps the same label on the same physical widget across screenshots.
- **R-6 Recall — RRF**: reciprocal-rank fusion over the three failure-memory channels (dimension-free ranking; legacy weighted score kept as `score2`).

## Epoch Q — The Genesis Upgrades: Eight New Organs Across Every Module Cluster

- **Q-1 Proof layer — `src/proof.ts` (new organ)**: a Merkle Mountain Range giving **O(log n) inclusion proofs** over append-only evidence streams; wired into both the journal and sandbox chains — a single root plus a single proof now certifies one record without replaying the chain (tamper-evident across all sizes 1..1000).
- **Q-2 Perception — pHash**: a DCT-II low-spectrum second fingerprint (brightness-invariant via DC exclusion). Its failure modes are near-orthogonal to dHash's; `dualSimilarity` fuses conservatively and `actionVerifier` carries a `phashCorroborates` second opinion.
- **Q-3 Decision — Wald SPRT**: sequential optimal stopping for popup verdicts (Wald–Wolfowitz: minimum expected sample size at fixed error rates). Single semantic frame decides; weak geometric evidence accumulates; terminal decisions lock.
- **Q-4 Knowledge — Dirichlet predictive entropy**: worldModel predictions now carry `entropyBits` (how uninformed the model is about where the world goes next — quantified justification for paid L3 looks) and `posteriorConcentration`.
- **Q-5 Memory — skill phylogeny**: skills record `parents`/`generation`; `lineage()` walks ancestry with cycle guards; capacity eviction grants survival bonuses to ancestors of living lineages.
- **Q-6 Evidence — effect sizes**: Cohen's h for proportion contrasts and a tie-corrected Mann–Whitney U for heavy-tailed latency A/B (never a t-test on GPD-tailed data).
- **Q-7 Exploration — Thompson crystals**: swarm experience crystals rank by Beta posterior sampling — exploration proportional to evidence insufficiency.
- **Q-8 Motion — focus extrapolation**: first-difference velocity estimation projects the focus point across long delays (clamped to half a screen; honest fallback without evidence).

## Epoch P — The Great Bug Hunt: Eradication + Class Immunity

Seven more latent bugs eradicated across a full-repo audit (13 TS files line-by-line + 3 Python files + mechanical scans), headlined by: the `auth_middleware` ordering bug that made the M-era SO_PEERCRED server half **dead on arrival** (peer-PID compare before token parse → UnboundLocalError); an opposite-sign CDF convention silently corrupting the Monte-Carlo A² critical table; and a two-part swarm watermark defect that both voided the N-era cross-session fix and permanently stopped experience accumulation once the journal's sliding window saturated. Plus the immunity machinery: a **Bug Class Registry** (`scripts/bug_class_lint.py`) turning every historical bug class into a mechanical detector wired into `npm run verify`, and a **property-test battery** (`test/epochP.test.ts`) verifying every statistical engine by known-parameter recovery against closed forms — the kind of check example-based tests cannot provide.

## Epoch O — The 28-Item Closeout Campaign

Every remaining item from the post-campaign ledger, delivered in recommended order and enforced one-by-one (`test/epochO.test.ts`):
- **Real-machine Windows benchmark** (`test/realMachineWin.bench.ts`, 4/4 green): real service screenshots → offline tesseract.js OCR → **real pyautogui physical clicks** → tkinter world-state flips; trap-rerouting and the learning curve reproduce on real hardware. Plus a Linux CI workflow with a live POSIX-shm cross-process round-trip test.
- **Latent-bug eradication caught by live verification**: three Windows `set_contrast` bugs (window-handle requirement / illegal PS `\"` escaping / pvParam must be a HIGHCONTRAST **struct**) — live round trip 126→127→126 VERIFIED; a JPEG-closure UnboundLocalError in `screen.py`; the GPD moment-inversion algebra error; the contextManager clock-rollback hazard.
- **Mathematical organs**: PWM second estimator with consistency adjudication; two-sided CUSUM with a lifetime pre-ring baseline; entropy-weighted W₁ (info-view `w1Info`/`infoRatio`); coherent-teleport fields for I-4; an LTLf property miner (bounded-response/precedence/repeat-guard); a Monte-Carlo A² critical table plus Kalman/Schmitt/NCD calibration loops (`src/calibration.ts`).
- **Architecture completions**: `dsh.vision.*` service self-registration (single-owner law); worldModel run-level snapshots (fork/merge replay); dangling-ref validation on restore; sandbox scene-OCR lighting up the dormant L3-semantic layer; a switch_tab tab-stack model; the SO_PEERCRED Node client half (undici UDS dispatcher); station-reported token metering (`tokenUsageReported`); `target_description` as a REQUIRED protocol field; first-round serial knowledge retrieval option; the full Unicode confusables table (1665 distilled entries).

## Epochs J–N: Engineering Convergence, Void-Filling, and Residual Eradication

- **Epoch J — engineering convergence**: fatal fixes unblocking all four main chains (real clicks previously threw 100% of the time; shm transport lifecycle single-owner; degraded rehearsals no longer block host execution; the D-4 `rejected` veto became reachable for the first time). Approval protocol upgraded to *request ≠ consent* — `grant_approval` is now a precondition for execution. Security surface hardened (AppleScript injection order, middleware onion order, nonce double-decode).
- **Epoch K — the honestly-declared blanks, delivered**: a **virtual screen simulator** (deterministic widget world; hit-testing yields L1 evidence, focused-input buffering yields L4 evidence — the `passed` verdict and muscle-memory consolidation became reachable for the first time); a **WindowsAdapter** (PowerShell + Win32 P/Invoke with geometry-snapshot undo); **Actor dual-channel** (DSH agents service → skill replay → honest `[FAILED]`); a **Bayesian cortex** (6-syndrome × 5-signal CPT, exact log-sum-exp enumeration); SSD second-order stochastic dominance; homoglyph normalization; noise-tolerant cycle detection; and the **scientific benchmark suite** (`npm run bench`) — first run all green.
- **Epoch L — service ownership codified**: the natural in-repo owner self-nominates onto the host bus via the optional `ctx.set?` surface (D-5 → `dsh.sandbox`, D-7 → `dsh.knowledge-pipeline`); hosts without `set` keep the existing honest degradation. Contract placeholders promoted from dead exports to enforced surfaces.
- **Epoch M — value-is-boundary**: Windows `set_contrast` via SystemParametersInfo (snapshot + undo); homoglyph arithmetic full table (mathematical alphabets generated from codepoint arithmetic — zero data files); `calibrateCptFromRules()` CPT distillation (32-combination enumeration + Beta smoothing + expert shrinkage); SO_PEERCRED server half (UDS peer-PID capture, `token.pid == peer_pid` enforced).
- **Epoch N — residuals eradicated**: swarm cross-session double-count fixed by a persisted consumption watermark; the approval blind spot eradicated as a hard precondition (a click silent on both description channels returns `ACTION_REQUIRED`, not a pass-through); virtual-screen drag/switch-window evidence delivered. Suite: 325 tests / 318 pass / 0 fail.

## Tool List

| Tool | Description | Key parameters |
| --- | --- | --- |
| `take_screenshot` | Capture + SoM overlay + compression + sliding window + popup sensing + change gating + multi-display awareness (Epoch Σ-5) | `region`, `force?`, `display?` |
| `click_mouse` | Normalized-coordinate click with built-in dHash effect verification + auto memory + Z-2 interactivity gate (left-clicks on static text are structurally refused) | `x`, `y`, `button`, `confidence?`, `target_description?`, `allow_text_click?` |
| `type_text` | Type text at the focus; cross-platform clear-first | `text`, `clearFirst` |
| `scroll_page` | Four-direction scrolling | `direction`, `amount` |
| `press_hotkey` | Key combos (whitelisted, injection-proof) | `keys` (array) |
| `drag_mouse` | Drag (four-beat sequence: move → press → move → release) | `startX/Y`, `endX/Y` |
| `dismiss_popup` | Zero-side-effect meta tool: force a ReAct re-analysis | none |
| `switch_tab` | Tab switching (with fallback paths) | `direction` |
| `switch_window` | Window switching by title keyword or stable ID; exact-ID handoff is verified by native foreground identity | `titleKeyword` or `windowId` |
| `list_windows` | Read-only window inventory: stable ID, title, PID/process name, and executable path when available | none |
| `click_element` | Click by ID (element mode, short cache against ID drift) | `id` |
| `extract_ui_vision` | Precise extraction via local vision model (optional) | none |
| `start_complex_task` | Planner–Actor orchestration engine | `userRequest` |
| `swarm_dispatch` | Multi-agent team coordinator (one physical body, many minds): spawn role-based sub-agents → act as the active one → report → arbitrate the cross-validated verdict | `action`, `specs?`, `findings?`, `confidence?` |
| `shape_environment` | Reshape the physical workspace (raise / maximize / move window, set zoom / contrast) with a strict LIFO undo log; `capabilities` first, `restore` when done | `action`, `kind?`, `title_hint?`, `x?`, `y?`, `level?` |
| `autonomous_run` | Autonomy-loop meta tool (Epoch Φ, requires `autonomyEnabled: true`): perceive → judge → constitution → execute → verify → evolve in one closed-loop call | `goal`, `success_criteria?`, `max_steps?`, `time_budget_sec?` |
| `zoom_inspect` | Region crop + enlarge + fine grid, two-stage precise grounding | `x`, `y`, `half_size?` |
| `find_text` / `read_text` | Text → exact coordinates / region text read (needs `enableOcr`; URLs auto-surfaced) | `keyword` / `x?`, `y?`, `half_size?` |
| `ask_screen` | Look-and-answer: capture a clean screen + a natural-language question → answered by the GLM vision model (needs `vlmApiKey` / `GLM_API_KEY`; read-only, no actions) | `question` |
| `vlm_platforms` | Platform roster & health check (Epoch Ψ): 14 platforms' configuration status + currently active platform + fallback-pool health; `probe:true` runs the parallel checkup (1×1 white image — real screen content is never sent) | `probe?` |
| `probe_interactivity` | Three-channel interactivity verdict: UIA point query → hover cursor shape → hover repaint | `x`, `y` |
| `open_url` | URL security check (http/https scheme allowlist + noise-tolerant extraction) → jump via the OS default browser | `url` (bare URL or text containing one), `reasoning?` |
| `diff_view` | Visual diff of the last two screenshots: red-box diff image + changed-region list | none |
| `remember_ui` / `recall_ui` | Scene-based UI memory write / natural-language recall | `description`, `x`, `y` / `query` |
| `replay_actions` | Replay an action sequence from the journal (macro) | `confirm`, `from_step?`, `to_step?` |
| `save_skill` / `match_skill` / `run_skill` | Skill persistence / reliability matching / one-click execution (outcomes write back reliability) | `description` / `query` / `id`, `confirm` |
| `quality_checkup` | The Quality Doctor's clinic (D-4): diagnose code genes & causal chains, heal mechanical fixes under explicit authorization, lessons, self-audit; fifth action `notarize` emits the four-green-seal notary report (Epoch Π) | `action`, `files?`, `authorize?`, `max_risk?`, `dry_run?` |
| `request_approval` / `grant_approval` | Human-in-the-loop approval gate (needs `enableApprovalGate`): mint a one-consent token for irreversible actions (one consent covers the whole task's retry window; stage into the offline queue when the user is away); grant requires the user's out-of-band 6-digit confirm code (W1-2) and fails closed when the out-of-band channel is absent | `description`, `consequence?`, `stage?` / `token`, `grant`, `confirm_code?`, `note?` |
| `adjudicate_approval_queue` | Batch adjudication of the offline staging queue (W2-1): the morning report lists staged irreversible actions; the user rules once with annotations (grants reuse the amendment protocol; expired items conservatively refused; no re-deciding) | `ids?`, `grant`, `note?` |
| `what_if` / `swarm_report` | Counterfactual reasoning (how much better the alternative route is — Laplace route rates + Cohen's h) / swarm wisdom report (needs `enableJournal`) | `scenario` / none |
| `get_metrics` / `verify_journal` / `self_diagnose` | Engineering-excellence trio (needs `enableTelemetry`): runtime telemetry percentiles & insights / action-journal hash-chain audit (tamper-evident) / live health checks of all subsystems | none / `from_step?` / none |
| `save_checkpoint` | Full cognitive-state snapshot (UI memory / skills / failure memory / journal chain / metrics; atomic write; needs `checkpointPath`) | none |
| `federation_sync` | Federation of brains (Epoch Μ, needs `kernelEvolutionEnabled` or `federationEndpoint`): mint differentially-private evidence digests, optionally POST to an aggregation endpoint, and blend returned digests into the LOCAL LEDGER ONLY; robust Byzantine aggregation by default, zero network with an empty endpoint; HMAC-signed when `DSH_FEDERATION_TOKEN` is set | `action?` (digest/sync/status), `robust?` |
| `steer_choice` / `steer_answer` | Intent-drift check pair (W3-5, needs `autonomyEnabled`): when the screen drifts too far from the goal, issue a single-key A/B/C question (continue / amend criterion / terminate); answers settle via `steer_answer` (garbage input re-asks, never guesses; a held branch card makes "2"/"B2" switch branches) | `step_index`, `entropy?` / `answer` |

## Quick Start

### 1. Prerequisites

Node.js >= 20 (22 recommended; avoid 24 for now — a node v24 libuv exit race on Windows is on record as DEBTS D-E3, matching the `package.json` engines field) and pnpm.

The plugin installs `sharp` and `tesseract.js` automatically. The Python service handles input and screenshots by default. The optional `DSH_FORCE_LEGACY_SYSTEM=1` path also requires `@nut-tree/nut-js` and `screenshot-desktop`.

Python physical-service dependencies (the default physical execution path): keyboard/mouse/screenshot/UI-tree actions run through the dsh_physical microservice in `python_service/` — with Python >= 3.10, run `pip install -e python_service` from the repo root (full dependency list in [`python_service/pyproject.toml`](python_service/pyproject.toml): fastapi / uvicorn / pydantic / pyautogui / pillow / numpy / rapidocr-onnxruntime / httpx, plus platform extras pyserial / opencv-python / comtypes (Windows) / python-xlib (Linux)). Without it, service spawn fails with an honest error rather than silently degrading; see [`docs/config-schema.md`](docs/config-schema.md) for the full config reference.

### 2. Install the plugin

DSH plugin source (name + origin):

```
dsh-computer-use-plugin github:beijingwahw/dsh-computer-use-plugin
```

Install with pnpm (git dependency):

```bash
pnpm add dsh-computer-use-plugin@github:beijingwahw/dsh-computer-use-plugin
```

Or add to `package.json` and `pnpm install`:

```json
{
  "dependencies": {
    "dsh-computer-use-plugin": "github:beijingwahw/dsh-computer-use-plugin"
  }
}
```

Install-and-run:

- **Build artifacts are committed** (`dist/` ships with the repo) — no build scripts run at install time (no `prepare`/`postinstall`); `main` points straight at `dist/index.js`
- **Framework dependencies are peers** (`@deepseek-ai/cordis` / `dsh-tools` / `schemastery`), provided by the DSH host
- **`dsh.bundle` points to `cordis.patch.yml`** — the plugin registers and activates automatically on install

### 3. Start DSH

```bash
pnpm dsh web
```

To override defaults, merge the `insert` entry from the bundled `cordis.patch.yml` into your own patch (when installed, `name` resolves via the package name — no absolute path needed):

```yaml
- insert:
    - id: dsh-computer-use-plugin
      name: 'dsh-computer-use-plugin'
      config:
        mouseSpeed: 1500
        compressWidth: 1440
        jpegQuality: 75
        # ... every field has a code default; trim per deployment
```

### Configuration for the cloud cortex & autonomy

All fields below have code defaults; the cloud cortex and the autonomy loop are strictly opt-in:

```yaml
config:
  # Cloud cortex (Epoch Ω) — any one channel lights it up:
  vlmApiKey: 'your-api-key'        # or env: GLM_API_KEY / ZHIPUAI_API_KEY / ZAI_API_KEY
  # vlmBaseUrl: 'https://open.bigmodel.cn/api/paas/v4'   (default)
  # vlmModel: 'glm-5.3-flash'                              (default)
  # vlmAssistOcr: true    # VLM reads the screen as the third path when both local OCR paths fail
  # One brain, every platform (Epoch Ψ) — explicit platform + CSV fallback chain:
  # vlmProvider: 'openai' # or anthropic / gemini / qwen / moonshot / doubao / xai /
  #                       #    siliconflow / openrouter / ollama / lmstudio / vllm
  #                       # empty = auto-detect from env (any platform key works)
  # vlmFallbackProviders: 'anthropic,gemini'   # backups step up when the primary trips
  # Autonomy loop (Epoch Φ) — off by default; the legislator explicitly opts in:
  # autonomyEnabled: true
  # autonomyMaxSteps: 24 / autonomyTimeBudgetSec: 300 / autonomyAllowTiers: 'benign'
  # autonomyVlmWhenUncertain: true / autonomyForbiddenKeywords: ''
  # autonomyUiaPerception: false  # opt-in exact-window Windows UIA + OCR fusion; requires host targetWindowId
```

With no key configured, the cloud cortex reports `degraded` and performs zero network calls — the local reflex layer keeps running unchanged. With `autonomyEnabled: true`, one `autonomous_run({ goal: '…', success_criteria: ['…'] })` call drives the whole perceive → judge → constitution → execute → verify → evolve loop; use `vlm_platforms({ probe: true })` to check which of the 13 vision platforms are configured and healthy.

The optional host-controlled `finalStateChecksPath` JSON binds each goal to an ordered list of 1-256 trimmed success criteria (at most 200 characters each) and rejects excess or invalid criteria without truncation. This bounded capacity covers OSWorld 2.0's average 27.25 final-state checkpoints per task, but capacity coverage is not evidence of completing its 108 real long-horizon tasks.

### 4. Local development (from source)

```bash
git clone https://github.com/beijingwahw/dsh-computer-use-plugin
cd dsh-computer-use-plugin
pnpm install          # devDependencies (typescript etc.)
npm run build         # regenerate dist/ (must re-run and commit after code changes)
npm test
```

When loading directly from source, set the patch entry's `name` to the entry file's absolute path (e.g. `/your/path/dsh-computer-use-plugin/dist/index.js`).

## Architecture

```
index.ts (apply)
 ├─ systemPrompt  three orthogonal segments (grounding rules / ReAct workflow / popup handling)
 ├─ buildAllTools(config)     tool factory (hybrid mode toggled by config)
 ├─ start_complex_task        Planner–Actor meta tool
 ├─ registerAllGuards         boundary / breaker / audit / popup interlock
 ├─ onLlmPreRequest           sliding-window image injection into model requests
 └─ ctx.effect                lifecycle cleanup

Screenshot pipeline: captureScreen → multi-screen awareness → SoM overlay → sharp compression → sliding window → popup sensing → state anchor
```

- **Context Manager**: singleton sliding window; old screenshots "hollow out" into text summaries with a stable timeline; shrinkage is transparent to the model
- **Visual Overlay**: high-performance SVG layer compositing via sharp (grid + crosshair + element boxes + adaptive labels)
- **Orchestrator**: Planner decomposition + Actor execution + `[SUCCESS]/[FAILED]` string protocol + fail-fast
- **Guards**: waterfall short-circuit interception; closure state dies automatically with plugin unload (Cordis register-as-effect model)

## Notes & Safety Statement

1. **System permissions**: macOS requires granting the terminal **Screen Recording** and **Accessibility** permissions in System Settings → Privacy & Security
2. **Sandboxing**: this plugin directly controls the host machine by default. Strongly recommended to run inside an isolated environment (Docker, E2B or a VM)
3. **Developer preview**: DSH core APIs iterate fast; tool-pipeline event names (`tools/pre-execute` etc.) are single-sourced in `src/guards/hooks.ts` — version migrations touch one place

## License

MIT


\r\n
