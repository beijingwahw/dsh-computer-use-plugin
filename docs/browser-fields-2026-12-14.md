# 浏览器表单怎样核对字段类型、焦点和业务结果

2026-12-14 · 构建 `2c4daa9746ff` · [离线演示](browser-fields-demo.html) · [指标汇总](../bench/evidence/browser-fields-2026-12-14/summary.json) · [校验记录](../bench/evidence/browser-fields-2026-12-14/validation.json)

同一个 `02/04/2028` 在两种日期顺序下相差近两个月。下拉框的“蓝厅”可能实际提交 `B`。聚焦过的文本框也可能在下一帧失去焦点。执行器现在让调用者指定每个动作的含义，并根据这个含义选择要核对的结果。

## 在本机试用

1. 打开[工坊预约演示](browser-fields-demo.html)。页面只使用内存，不发送预约。按[浏览器接入说明](browser-goal-2026-12-14.md)设置本机调试地址 `autonomyBrowserEndpoint`、页面 ID `autonomyBrowserTargetId` 和完整地址 `autonomyBrowserPageUrl`。仅使用可信的隔离页面。试用演示时不用接入业务数据库。
2. 开启 `autonomyEnabled`。多类型表单需要同时启用 `autonomyBrowserText` 和 `autonomyBrowserFields`。仅聚焦用独立开关 `autonomyBrowserFocus`。新增开关都默认关闭。可选的 `autonomyBrowserNativeInput` 只改变表单最后一次按钮操作。
3. 用 `autonomous_run` 预览下列请求。确认 `state_anchor.field_types`、`change_indices`、`required_steps` 和按钮输入模式。空表会修改 5 个字段并点击一次。选择预填时间后仅改索引 0、2、3、4。人数预填为另一数值时，整个任务在写入前停止。

```json
{
  "goal": "在「日期」中输入日期「2028年2月29日」，在「时间」中输入时间「14:40」，在「人数」中输入数字「3」，在「场地」中选择「蓝厅」值为「B」，在「团队」中输入「蓝队」，然后点击「保存」按钮，然后确认状态「已保存」",
  "browser_goal": "preview"
}
```

4. 核对页面、权限、预算后将 `browser_goal` 改为 `execute`。执行会重新绑定，预览不授予权限。写入和聚焦至少需要 `sensitive` 权限。默认策略可能返回 `ACTION_REQUIRED`。字段回执在 `state_anchor.browser_click.form`，可查 `input=dom_fields`、`field_types`、`edits`、`preserved` 和 `verified_at_button`。状态子句可省略，省略后缺少页面结果证明。
5. 切换演示到仅聚焦，使用目标 `保持焦点在「团队」文本框`，先预览再执行。查看 `state_anchor.browser_focus.focus.retention`。聚焦本身可能触发站点脚本。它不会授权随后的输入。

## 动作能表达什么

以下各项可以混用，最多 8 个有序字段。纯文本仍走[原文本路径](browser-text-2026-12-14.md)。英文示例为 `Fill date "Arrival" with "2028-02-29" and fill time "Hour" with "2:40 PM" and select "Zone" option "BlueSector" with value "zBlue" and press "Save", then verify status "Saved".`。目标语法和约束见[字段编译器](../src/autonomy/browserFields.ts)与[计划校验](../src/autonomy/browserText.ts)。

| 类型 | 输入例子 | 约束或实际值 |
| --- | --- | --- |
| date | `2028年2月29日`、`2028-02-29` | 核对公历闰年和真实天数，写入 `2028-02-29` |
| date 带斜杠 | `02/04/2028` | 宿主 `autonomyBrowserDateOrder` 默认为空，拒绝。显式 `mdy` 为 2 月 4 日，`dmy` 为 4 月 2 日 |
| time | `2:40 PM` | 24 小时制 `14:40`，精确到分钟 |
| month | `2028-05` | 4 位非零年份和 2 位月份 |
| datetime-local | `2028-05-01 15:34` | 写入 `2028-05-01T15:34`，无时区转换 |
| number | `-12.25` | 最多 12 位整数、6 位小数、共 15 位数字，拒绝指数、负零和多余前导零 |
| select | `在「场地」中选择「蓝厅」值为「B」` | 原生单选下拉框，显示名与提交值同时匹配。省略值时要求两者相同 |
| textbox | `在「团队」中输入「蓝队」` | 普通文本或多行文本，沿用内容与风险约束 |

[HTML 日期控件](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/input/date)的本地化显示和底层值可以不同。这里不读取系统地区来猜用户意图。没有标签时只允许唯一的无名字段，例如 `Enter 2028-02-29 as the date and hit submit.`。命名字段需要唯一的可核验标签，不能用下拉选项序号代替值。暂不支持多选、自绘组合框、跨框架表单、混合密码字段、支付信息、不可达字段或普通表单的隐式提交。

## 怎样决定下一步

**先编译。** 目标给出有序三元组（字段、类型、规范值），下拉框再绑定显示名。页面只能提供候选、状态和约束。执行器先在脱离页面的同类型控件上试验目标值及 `min`、`max`、`step`，拒绝未完成的原生输入、错误类型、同名或同值的候选项。已有值相同就跳过，已有不同值则在第一步前拒绝。即使所有值已满足，也会保留调用者明确要求的最后一次按钮动作。

**逐步核对。** 设初始控件值为向量 V₀，计划第 i 步写字段 k。Vᵢ 仅在 k 处用指定值替换 Vᵢ₋₁，未请求的字段也参与比较。[页面执行器](../src/autonomy/browserTextWorld.ts)绑定原节点、标签、所属表单和选项身份，聚焦后再次核对，发出可取消的 `beforeinput`。通过检查才调用该节点类型的原生值设置器，随后核对向量并触发 `input` 和 `change`，每次事件后复查。三种编辑事件都是合成事件。依赖真实键盘、输入法、专用组件协议的页面可能无法响应。

**布局检查。** Chromium 为日期分段填值时，控件可能变矮。只在原生设置器返回后、发送下一事件前允许日期类或时间控件缩短至多 6 个 CSS 像素。控件左边、顶边、宽度和视口须不变。下方整行可上移同等距离，同排邻居可按基线上移不超过缩短量，原等高的并排元素可等量缩短。重新检查可达点、节点和字段身份。此规则只检查可观察到的几何变化，无法识别所有刚好产生相同位移的 CSS 规则。后续事件处理器改位仍会中止。

**聚焦是独立动作。** [聚焦执行器](../src/autonomy/browserFocus.ts)要求起始焦点在文档正文。按名称寻找唯一普通文本框，或在没有标签、提示和标题的同组文本框中按序号选择。序号限 1 至 16，要求同一表单归属、默认 Tab 顺序、从左至右且几何顺序与 DOM 顺序一致的单行或单列。检查浏览器产生的一次目标聚焦事件、控件身份和值，拒绝转移到其他控件、额外聚焦、输入、点击或提交。

- `保持焦点在「团队」文本框`、`Focus the "Team" textbox.` 要求复查时仍为活动控件，返回 `held`。
- `将焦点移到第2个输入框`、`Focus into the 2nd input textbox.` 允许触发后失焦回正文，此时返回 `released`，不能据此继续打字。复查窗口至少 100 毫秒，不保证未来仍有焦点。
- `unconfirmed` 表示没有得到相应证明。[完成判定](../src/autonomy/autoPilot.ts)排除通用 OCR 和历史回执对这些浏览器条件的直接认定。

**业务结果独立判断。** 页面状态、按钮事件、下游记录是不同证据。沿用[版本 2 状态计划](browser-text-2026-12-14.md)，每个请求字段和最后的按钮各有一个槽，预填跳过的字段应对应空变化。只有独立状态检查也通过时才报告 `downstream_verified`。拒绝或超时可能发生在值改变、自动保存甚至提交之后。先复核实际记录，执行器不会自动回滚或重试。

## 研究依据与可检验的选择

| 论文 | 本项目采用的设计与验证办法 |
| --- | --- |
| [Web Agents Should Use Typed Actions](https://arxiv.org/abs/2602.17245)，ICML 2026 立场论文和 [CI4A](https://arxiv.org/abs/2601.14790) | 显式声明类型和字段契约。故意互换日期框与文本框、替换同名选项或改变提交值，检查是否停止。当前实现针对原生 HTML，没有接入组件库专用接口。 |
| [Web Agents Should Adopt the Compile-and-Execute Paradigm](https://arxiv.org/abs/2605.14290) | 在浏览器观测前固定动作种类、参数与顺序。页面可以缩减可执行集合，不能添加新目标。对调字段位置、预填部分值、改变约束后核对实际动作序列。 |
| [ClickWise](https://arxiv.org/abs/2612.11116)，2026 年 12 月预印本 | 区分目标存在和实际可操作。要求遮挡、角色、标签、可见性、命中区域与绑定均满足。记录不同布局的真实框坐标，检查误拒绝和误接受。 |
| [WebRelay](https://arxiv.org/abs/2612.02298)，2026 年 12 月预印本 | 保存过程证据。对比只看页面与逐步查 SQLite 及导出文件两条路径，记录最终值正确但过程中出现错误的流程。 |
| [受控环境干预研究](https://arxiv.org/abs/2609.35814)与 [WebArena-Pro](https://arxiv.org/abs/2611.17955)，后者入选 NeurIPS 2026 E&D | 保持任务或种子固定，改变页面行为和宿主约束，用独立状态验证结果。区分新开页面和同页配对，保留失败的原始记录。 |

这些论文提供设计动机。工程实现、阈值和下面的实验均属于本项目，没有复现论文所报分数。这组数据不能证明通用能力排名或理论首创。

## 可复核结果

在 Windows、Edge 159.0.4402.55 无界面模式运行解包后的插件。测试端调用生产 `autonomous_run`，阻止系统输入和外部模型调用。旧包为 `76cb210a30da`。公开任务使用未修改的本地 MiniWoB++ 1.1.0 HTML，目标取自环境。评测器独立读取环境的结束标记和原始奖励，只有任务结束并且奖励为 1 才算满分。宿主明确采用月/日/年，允许新动作，涉及按钮时启用浏览器鼠标事件。这里测量的是新增执行能力，不能据此推断视觉模型理解任意网页的能力。

| 评测与原始记录 | 不同指令 | 旧包满分 | 新包满分 | 初始截图完全相同的子集，旧包 → 新包 |
| --- | ---: | ---: | ---: | ---: |
| [9 类边界任务](../bench/evidence/browser-fields-2026-12-14/boundary.jsonl)，每类 16 个种子 | 114 | 48/144 | 96/144 | 48/134 → 93/134 |
| [4 类目标任务](../bench/evidence/browser-fields-2026-12-14/heldout.jsonl)，每类另取 64 个种子 | 131 | 0/256 | 256/256 | 0/244 → 244/244 |
| [同页先旧后新](../bench/evidence/browser-fields-2026-12-14/paired.jsonl)，每类 80 个种子 | 162 | 0/320 | 320/320 | 0/303 → 303/303 |

**样本重合。** 边界组用种子 47000–47015，第二组用 48100–48163。第三组复用这两个范围，三个分母不能相加。第二组最初用于留出评测，开发期间已查看结果，最终报告按回归集处理。4 类目标任务是 `enter-date`、`enter-time`、`focus-text` 和 `focus-text-2`。第二组中前两者各有 63、64 条不同指令，两种聚焦各只有 1、3 条。重复次数不等于任务多样性。

**对照条件。** 前两组分开加载页面，按任务、种子和指令摘要配对。边界组有 3 次日期任务和 7 次组合表单的任务区域截图摘要不同，第二组有 12 次日期任务不同。同页实验只在旧包拒绝、没有监测到事件或任务结束、控件节点、值、矩形、禁用状态、指令、活动元素 ID 和滚动量保持一致时启动新包。其中 17 次日期截图改变。只取完全一致的截图仍可看到表中改进。固定运行顺序及未监测的内部状态仍可能影响结果。

**仍未完成的任务。** 9 类中，3 个纯文本任务分别保持 16/16，日期、时间和按序聚焦各新增 16 个满分。`form-sequence-2` 涉及单选与序号文本混用，`multi-orderings` 使用表格语义和非标准控件，`text-transform` 需要读取变形文字。这三类仍为 0/16，合计 48 次拒绝，均未观察到受监测事件。聚焦任务启用事件语义，实际观察到到达又释放，不能把分数解读成保留光标。

### 能否发现错误提交

[持久化对照](../bench/evidence/browser-fields-2026-12-14/storage.jsonl)把 14 种场景各运行两遍，指令与初始画面逐对一致。服务端接收实际 HTTP 请求，记录请求内容和下一次请求前的 SQLite 与导出文件，并独立回读最终状态。插件仅通过宿主的只读证据通道观察状态，无权直接读取测试端的请求审计日志。

| 结果 | 只看页面 | 逐步检查业务状态 |
| --- | ---: | ---: |
| 满足完整测试条件的流程 | 3/14 | 3/14 |
| 插件返回成功 | 13 | 3 |
| 成功但缺少完整业务证据 | 10 | 0 |
| 其中最终数据库和导出仍正确 | 9 | 0 |
| 已发出保存请求 | 14 | 5 |
| 总请求数，含自动保存 | 69 | 44 |

正常、延迟、部分预填三条流程全部通过。错误样例包括日期偏移、下午时间写成凌晨、舍入、提交显示名、记录延迟或只更新一个存储、计划与初始状态不一致。逐步检查仍有两次在保存请求后才发现异常，分别是最终结果未写入、页面确认缺失。只看页面的成功仅表示达到了页面目标。表中的差异来自采用更严格的业务完成条件，不能推广为其他应用的误报率。

### 独立干预与失败记录

- [日期和布局](../bench/evidence/browser-fields-2026-12-14/calendar.jsonl)共 54 例。10 个斜杠日期分别在 3 种宿主策略下使用 Python 日历独立求值，10 次有效提交，10 次顺序未指定和 10 次无效日期均零事件。另用 5 个字号与 4 个布局，20 次均正确提交。4 次在原生写值引发 CSS 位移或变宽之后停止，值已变化，没有发出 `input` 或点击。
- [七类字段](../bench/evidence/browser-fields-2026-12-14/forms.jsonl)共 40 例，包括 8 个正常执行、1 个预览、30 个失败和 1 个待授权。13 个未完成用例发生过输入，其中 1 个已点击但缺少状态确认。[聚焦](../bench/evidence/browser-fields-2026-12-14/focus.jsonl)共 26 例，包括 6 个正常执行、1 个预览、18 个失败和 1 个待授权。已有焦点、伪造聚焦、焦点被抢、身份变化和短暂失焦等都按预期处理。其中 1 例由测试页聚焦处理器主动派发了 `input`，执行器识别异常并中止，没有点击。另有[普通文本回归](../bench/evidence/browser-fields-2026-12-14/plain.jsonl) 47 例与[演示回放](../bench/evidence/browser-fields-2026-12-14/demo.json) 5 例。
- 早期构建 `3a67008eee92` 的[同页原始成绩](../bench/evidence/browser-fields-2026-12-14/preliminary/summary.json)为 318/320。种子 48103、48105 在操作前中止，未观察到事件。[单独复查](../bench/evidence/browser-fields-2026-12-14/preliminary/diagnosis.json)各 10 次全部通过，原因未确定。两种日期截图仅 12 个像素不同，不能据此归因。另有两次日期测试分别在[原构建](../bench/evidence/browser-fields-2026-12-14/preliminary/calendar-failure.json)和[中间构建](../bench/evidence/browser-fields-2026-12-14/intermediate/calendar-failure.json)触发布局误拒绝，因此补入基线位移和柔性布局检查。各次成绩分别保留。
- [字段顺序实验首轮](../bench/evidence/browser-fields-2026-12-14/permutation.jsonl)固定 16 个新目标，各自比较原布局、随机布局、随机布局加预填、已有值冲突。指令顺序独立打乱。首轮 63/64 符合预期，47 次提交向量正确，16 次冲突均零事件。种子 61730 的乱序样例验证了 5 项后停止，未点击。首轮没有记录中止后的完整值向量。增加独立回读后，[同种子 10 轮](../bench/evidence/browser-fields-2026-12-14/repeat.jsonl)共 40 例均符合预期，[完整复跑](../bench/evidence/browser-fields-2026-12-14/permutation-new.jsonl)中 48 次提交值与顺序正确、16 次冲突零事件。48 次成功任务的执行时间中位数为 2.15 秒，第 95 百分位为 2.91 秒，不含浏览器启动和页面加载。首轮与复跑分开计分。
- 独立的鼠标回归在并行评测时[第一例中止](../bench/evidence/browser-fields-2026-12-14/mouse-first-failure.json)，动作回执显示未发送，未保存独立事件列表。没有其他浏览器评测并行时，[再跑 25 例](../bench/evidence/browser-fields-2026-12-14/mouse.jsonl)均符合预期。无法仅凭复跑通过断定原因，以上两次中止仍需关注。

发布构建通过类型检查、145 项浏览器相关测试和 `npm run verify`。8,406 项中通过 8,396 项，跳过 9 项。`O-#10` 按仓库计时规则在覆盖率插桩下豁免，在无插桩单测中通过。源码行覆盖率为 96.55%。全量验证之后仅新增独立的字段顺序基准、登记信息和评测材料。该基准已在同一发布包上单独运行，仓库遍历检查也已复核。

## 如何复核

需要 Node、已安装依赖的本项目、Python 的 Playwright、Edge、本机 MiniWoB++ 1.1.0 HTML 和上个构建的解包目录。测试使用临时配置文件、无界面浏览器和回环服务。命令应在仓库根目录运行，输出文件必须尚不存在。把 `MINIWOB_HTML` 指向含 `enter-date.html` 的目录。评测入口为 [browserFields.py](../bench/browserFields.py)和[字段顺序实验](../bench/browserFieldOrder.py)，宿主为 [browserGoal.mjs](../bench/browserGoal.mjs)。

```powershell
npm run build
npm run typecheck
npm run smoke:dist
$dist = "tmp/verified-2c4daa9746ff/package/dist"
$old = "tmp/verified-76cb210a30da/package/dist"
$root = $env:MINIWOB_HTML
python bench/browserFields.py --dist $dist --root $root --boundary --out boundary.jsonl
python bench/browserFields.py --dist $dist --root $root --heldout --out heldout.jsonl
python bench/browserFields.py --dist $old --root $root --heldout --out baseline.jsonl
python bench/browserFields.py --dist $dist --previous $old --root $root --paired --out paired.jsonl
python bench/browserFields.py --dist $dist --calendar --out calendar.jsonl
python bench/browserFields.py --dist $dist --forms --out forms.jsonl
python bench/browserFields.py --dist $dist --focus --out focus.jsonl
python bench/browserFields.py --dist $dist --persistence --out storage.jsonl
python bench/browserFieldOrder.py --dist $dist --out permutation-new.jsonl
python bench/browserFieldOrder.py --dist $dist --seed 61730 --repeat 10 --out repeat.jsonl
python bench/browserText.py --dist $dist --controls --out plain.jsonl
python bench/browserMouse.py --dist $dist --controls --out mouse.jsonl
$env:DSH_TEST_CONCURRENCY = "6"
npm run verify
```

若只使用源码构建，可将 `$dist` 设为 `dist`，以清单中的内容摘要核对是否为同一构建。若缺旧包，可在当前发布包的独立解包副本 `package` 目录中用 `git -c core.autocrlf=false apply --whitespace=nowarn` 应用[回溯补丁](../bench/evidence/browser-fields-2026-12-14/release-to-76cb210a30da.patch)。已用此方法逐字节比对旧包的 542 个文件。配对测试使用同一个当前评测宿主。复核旧版本原始边界基线时可在独立仓库副本使用[原宿主补丁](../bench/evidence/browser-fields-2026-12-14/old-host.patch)和[原边界记录](../bench/evidence/browser-text-2026-12-14/boundary.jsonl)。勿将回溯补丁应用于工作目录。

测试只检查指定标记未出现在工具回执和选定日志。指令摘要与样例值摘要不具有保密性，不要把用户数据用作测试样例。
