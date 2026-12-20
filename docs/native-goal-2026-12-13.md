# 从中英文原话到可复查的控件操作

2026 年 12 月 13 日。现在可以把一条完整指令直接交给 `autonomous_run`。例如，“勾选「每周提醒」，取消勾选「摘要」，然后点击「下一步」按钮”。工具会先核对所有具名控件，再按顺序核实状态。它只支持一个窗口内当前可见的操作，无法从任意描述推断完整工作流。

## 先预览，再决定是否执行

宿主开启 `autonomyEnabled`、`autonomyNativeControl`、`autonomyUiaPerception` 和 `autonomyW1Exec`。`autonomyNativeControl` 默认关闭。用 `list_windows` 查找主显示器当前非模态前台窗口的 `window_id`，替换示例编号。这里不需要视觉模型或外部接口。

```json
{
  "goal": "勾选「每周提醒」，取消勾选「摘要」，然后点击「下一步」按钮",
  "windowId": "win32:12345",
  "native_goal": "preview"
}
```

预览只读取窗口、控件树和命中信息。返回的 `state_anchor.executed` 为 `false`。有序步骤列出控件类型、生成的判据、预计动作 `observe` 或 `click` 及按名称估计的点击风险。风险分级不能代替宿主审批。预览不创建执行记录，不返回未请求的控件名单或屏幕坐标。

需要执行时用同一指令把 `native_goal` 改成 `execute`。执行会再次规划，预览不授权、不锁定旧坐标。窗口变化或新出现的控件可能改变结果。新入口与 `success_criteria` 互斥，宿主已指定目标窗口或自定义策略时不能从参数重新绑定。省略 `native_goal` 保留原调用方式。执行时每个目标至少占一步，包括已正确的选项。计划超出步数预算时不会执行前缀。

| 指令示例 | 执行含义 |
| --- | --- |
| `Click button First, then click button Second.` | 限定为两个具名按钮，保持顺序 |
| `切换到「详情」标签页` | 只接受标签页类型 |
| `Check "Weekly" and uncheck "Digest" then click "Next".` | 只调整明确指定的项，允许其他项保持原状 |
| `选择「邮件」和「短信」，然后点击「保存」。` | 精确选择可见复选项，若其他项已有勾选则停止 |
| `选择「蓝色」，然后点击「下一步」。` | 唯一同名单选按钮已选中时只核实，未选中时只点一次 |

带空格、标点或动词的名称应使用双引号、中文引号或「」包围。名称必须完整匹配且不超过 40 个字符。语法支持不超过 2048 个字符的单行指令和最多 32 个解析项，还受宿主预算限制。重复名称、缺失目标、混合或未知状态、多个候选和无法完整解析的命令都会中止。需要精细控制时也可以沿用显式判据 `RADIO ON: "蓝色"`、`单选按钮 选中：「蓝色」` 和[复选框目标](checkbox-state-2026-12-13.md)。单选没有通用的取消操作，系统不会尝试再次点击已选项来取消。

## 研究依据与实现边界

| 研究 | 本项目采用的做法 | 范围 |
| --- | --- | --- |
| [Agent+P，AACL 2026 长文](https://aclanthology.org/2026.aacl-long.26/)用界面转换图辅助规划 | 将指令编译为有序、带控件类型和目标状态的判据，每一步都能单独核查 | 限于当前可见窗口，尚未建立跨页面图 |
| [AutoWebWorld，ICML 2026](https://proceedings.mlr.press/v306/wu26ar.html)用有限状态机生成可验证的交互环境 | 把工具回执与页面终局、原始奖励分开计分 | 使用已有 MiniWoB++ 页面，只在离线测试中评估 |
| [Vigil，12 月 5 日预印本](https://arxiv.org/abs/2612.08860)研究移动端动作执行前的符号验证 | 将标签、控件类型、集合成员和目标选项转成运行时可检查的条件 | 规则来自受限语法和可见控件，未训练新模型 |
| [When to Look Again，12 月 7 日预印本](https://arxiv.org/abs/2612.12163)研究一轮观察可以规划多少操作 | 预先解析整条命令，同时保留每次实际操作的现场复查 | 这里没有训练观察边界模型，也没有复用旧帧授权输入 |
| [ClickWise，12 月预印本](https://arxiv.org/abs/2612.11116)研究可见但被挡住或已禁用的控件 | 执行前逐项检查落点是否命中同名、同类型、可用的控件。派发时再查一次 | 预检可以查出静态遮挡，无法阻止之后突然出现的遮挡 |

[规划器](../src/autonomy/nativeGoal.ts)只从用户指令提取动作。UIA 名称仅用作精确匹配的证据。它先屏蔽引号中的内容，完整解析命令，再在同一前台窗口连续两次读取原生树。两份计划必须在角色、目标状态、预计输入、候选落点及表单成员上达成一致。遇到不可达的后续目标会在第一个操作之前停止。

[工具入口](../src/tools/autonomousRun.ts)用一次性窗口绑定把计划接回原审批和执行路径。[执行器](../src/autonomy/runtime.ts)在输入前检查画面和命中身份，切换选项后再读取两次选择状态。实际切换后的两次读回间至少隔一个稳定性轮询周期，默认 150 毫秒。已经满足的选项不引入这次等待。连续的选项操作会在后续点击前复核先前目标。窗口内的同类选项未必属于同一个业务表单，因此精确集合模式会保守地拒绝一部分多表单页面。

操作不具备事务回滚能力。运行中画面变化或审批中断时，前面已完成的操作可能保留。不能恢复临时前台窗口绑定时，应重新读取界面，按剩余目标发起新请求。点击证据不能单独证明后端已保存数据。

## 评测设计

每版的主组使用九种 MiniWoB++ 任务，每种 20 个 test 种子，从 500 到 519。另有 20 道审批对照和 30 道长表单。最后一次改动参考过长表单结果，因此再冻结插件构建，单独运行此前未用于开发的 880 到 889，每种 10 道。三版合计 690 次配对实验，另有 90 次冻结版实验。每次运行都是一次独立的页面实例，重复的模板和相同的任务文字限制了结果的代表性。

- [浏览器脚本](../bench/nativeGoalPilot.py)将 `core.getUtterance()` 原话传给[隔离宿主](../bench/miniWobPilot.mjs)。原话分支直接调用发布包，宿主不解析题意，不构造 `success_criteria`，不传任务名、目标索引、答案或奖励。
- 本地 Edge 无头浏览器禁止外部网络请求。主机把 AX 名称、角色、控件边界与选中状态转为原生读取接口，用发布包的坐标投影处理边界。点击落在浏览器页面，用户桌面没有接收这些点击。无 OCR 文本或视觉模型输入。AX 与 Windows UIA 的真实行为可能不同。
- 所有主组、补充组和冻结组均由隔离测试宿主允许敏感级别的提交，正式插件沿用宿主权限。审批对照使用同样的四种表单、每种前 5 个种子，宿主只允许低风险动作。只要表单完成，审批对照的轨迹就应恰好少最后一次提交。
- [计分器](../bench/nativeGoalScore.py)只在页面结束且原始奖励恰好为 1 时计为满分。部分分、拒绝和请求审批均不算完成。它分别统计工具成功回执、与环境不符的成功回执及未完成时已发生的点击。主组与补充组按任务、种子、原话、浏览器版本和初始截图 SHA-256 严格配对。
- Windows 实机检查使用[不激活的自建窗口](../bench/windowsCheckboxProbe.py)。两个 UIA 后端均正确读出两种单选状态及复选的勾选、未勾选、混合、禁用状态，详见[实测输出](../bench/evidence/native-goal-2026-12-13/windows-selection.json)。这项检查只验证原生读取，端到端鼠标操作在隔离浏览器中测试。

三个版本共用同一套新指令编译器。`before` 已有执行时的命中检查。`preflight` 在第一步前增加全部目标命中检查。`after` 同时在实际切换后的两次读回之间增加等待。这些数字评估两项保护措施及其代价，不能推算相对旧版无规划器的整体提升。测试与回归任务并行运行，耗时只用于观察成本。

## 结果与局限

**冻结版在 90 个新实例中取得 77 个满分，成功率 85.6%。** 13 个未完成实例均未发送点击。按九类任务各取 10 题，同义词任务也计入分母。这个数仅代表当前样本、宿主权限与无障碍树适配器。它无法证明全量 MiniWoB++、OSWorld 或开放桌面环境的排名。

| 任务 | 主组最终版 | 冻结版新样本 |
| --- | ---: | ---: |
| click-button | 18/20 | 8/10 |
| click-button-sequence | 20/20 | 10/10 |
| click-test-2 | 20/20 | 10/10 |
| click-test-transfer | 20/20 | 10/10 |
| click-checkboxes | 20/20 | 9/10 |
| click-checkboxes-transfer | 20/20 | 10/10 |
| click-checkboxes-large | 18/20 | 10/10 |
| click-option | 20/20 | 10/10 |
| click-checkboxes-soft | 0/20 | 0/10 |
| **总计** | **156/180** | **77/90** |

三轮共用的输入允许对比两次修改的结果。下表中的未完成点击数，是环境没有给满分的题目在终止前累计发生的实际点击。审批对照单列。

| 构建 | 主组满分 | 主组未完成点击数 | 主组中位耗时 | 补充长表单满分 | 补充组未完成点击数 | 补充组中位耗时 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 初版 `647a2229696a` | 157/180 | 7 | 684 ms | 29/30 | 5 | 2643.5 ms |
| 增加全计划命中预检 `76e30ed4b583` | 156/180 | 1 | 747 ms | 29/30 | 5 | 3047 ms |
| 增加间隔确认 `c15c1dcda4dd` | 156/180 | 4 | 862 ms | 28/30 | 13 | 4172 ms |

**最终版在两组可配对的 210 题中比初版少完成 2 题。** 未完成任务的总点击数由 12 增至 17。主组和补充组各运行一次，结果受画面时序影响。保留间隔确认的依据是执行时检查状态回滚的能力，针对性测试模拟了控件短暂变更又恢复的情况。上述结果没有显示该等待能够提高完成率或普遍减少部分操作。

- **静态遮挡**　主组长表单 502 的第 8 个目标出现在 AX 树中，点位上方实际覆盖了问题文字。初版操作了前 7 项才停止，后两版在任何输入前停止。审批对照复现了相同变化。
- **动态停止**　中间版的 517 在一次点击后停止，诊断复现过目标附近的画面变化，也复现过成功。最终版完成了 517，但 505 在四次点击后停止。补充组 711、724 分别留下八次和五次点击。仅凭归档回执无法断定三题有相同原因。不能以诊断时成功的单次重跑替换首次记录。
- **指令歧义**　冻结组 881、887 各有两个同名按钮。882 中的 `IT` 可能被理解为代词，解析器拒绝了这条未加引号的命令。在[单独的解析诊断](../bench/evidence/native-goal-2026-12-13/diagnostic.json)中，`Select "IT" and click Submit.` 可以解析，正式任务按原指令计为未完成。
- **语义泛化**　主组与冻结组共 30 条同义词任务均未完成。当前解析器不从语义相似度推断需要点击的控件。公开测试使用英文，中文示例由自动化测试覆盖。
- **回执与审批**　780 次记录中，工具报告成功而环境未满分的次数为 0。最终版的 20 次低风险权限对照中，19 次停在提交前并返回 `ACTION_REQUIRED`，其操作序列与完整轨迹去掉最后一次提交完全相同。剩下的 1 次因遮挡提前拒绝。这 20 次都没有提交。

## 工程验证

[验证摘要](../bench/evidence/native-goal-2026-12-13/validation.json)记录了本轮构建和全量回归。Node 测试 8089 项通过、9 项跳过，Python 测试 1327 项通过、2 项跳过。305 项定向回归已包含在全量测试中。构建、类型检查、发布清单、变异测试和覆盖率门槛均通过。Python 全套测试加装系统输入拦截，未触发拦截。

## 复算和复跑

[逐题数据与版本补丁](../bench/evidence/native-goal-2026-12-13/)包含三版的九批配对记录、冻结版的独立样本、[协议与哈希](../bench/evidence/native-goal-2026-12-13/protocol.json)、[分数](../bench/evidence/native-goal-2026-12-13/results.json)和 Windows 读取结果。下面的第一组命令只用 Python 标准库读取已归档记录。

```powershell
$py = (Resolve-Path python_service/.venv/Scripts/python.exe).Path
$ev = 'bench/evidence/native-goal-2026-12-13'
& $py bench/nativeGoalScore.py $ev
& $py -m unittest discover -s python_service/tests -p test_native_goal_score.py
node --test --import ./test/register.mjs test/autonomy.nativeGoal.test.ts test/autonomy.iconPolicy.test.ts test/autonomy.uiaPerception.test.ts
```

复跑浏览器需要本地 MiniWoB++ 1.1.0 的原始 HTML、Playwright 1.66.0、Edge 及已安装依赖的本项目。构建后从已安装的 Python 包定位网页目录。PowerShell 中使用 ASCII 重定向，因为脚本输出转义后的 ASCII JSON 行。请把结果放在新目录，保留原记录。

```powershell
npm run build
npm run smoke:dist
$pkg = & $py -c "import importlib.util, pathlib; print(pathlib.Path(importlib.util.find_spec('miniwob').origin).parent)"
$pages = Join-Path $pkg 'html/miniwob'
$run = Join-Path $env:TEMP ("native-goal-" + [guid]::NewGuid().ToString())
New-Item -ItemType Directory -Path $run | Out-Null
& $py bench/nativeGoalPilot.py $pages --start 500 --count 20 --fixture-submit |
  Out-File -Encoding ascii "$run/after.jsonl"
& $py bench/nativeGoalPilot.py $pages --start 500 --count 5 --tasks click-checkboxes click-checkboxes-transfer click-checkboxes-large click-option |
  Out-File -Encoding ascii "$run/after-hold.jsonl"
& $py bench/nativeGoalPilot.py $pages --start 700 --count 30 --fixture-submit --tasks click-checkboxes-large |
  Out-File -Encoding ascii "$run/after-general.jsonl"
& $py bench/nativeGoalPilot.py $pages --start 880 --count 10 --fixture-submit |
  Out-File -Encoding ascii "$run/frozen.jsonl"
```

要复跑之前两版，在包含项目依赖的两个独立副本中分别确认当前 `dist/.manifest.json` 的 `contentDigest` 与协议的 `after` 相同，然后在各自根目录运行下列对应命令之一。补丁直接作用于发布产物，之后不要重新构建。按前三条浏览器命令运行并换用对应文件名前缀。每次重跑都会有新的计时和文件哈希，计分器校验的是归档数据，重跑时应另建协议记录新哈希。

```powershell
git -c core.autocrlf=false apply --whitespace=nowarn "$ev/release-to-647a2229696a.patch"
# 另一个副本
git -c core.autocrlf=false apply --whitespace=nowarn "$ev/release-to-76e30ed4b583.patch"
```

若重现[上轮复选框实验](checkbox-state-2026-12-13.md)，在另一个当前版本副本中应用 `release-to-7650b549acdf.patch` 及 `providers-to-7650b549acdf.patch`，分别恢复旧发布包和当时的浏览器适配器、Windows 读回代码。各补丁均已在临时副本验证。Windows 独立控件检查可用 `& $py bench/windowsCheckboxProbe.py` 复跑，它短暂创建一个不激活的窗口。运行它需安装 comtypes 和 uiautomation。
