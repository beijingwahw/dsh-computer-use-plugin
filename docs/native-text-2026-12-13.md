# Windows 文本表单的定位、输入与验收

2026 年 12 月 13 日 · 发行构建 `a086a7a25010`

给 `autonomous_run` 一个明确的填写请求和当前前台窗口 ID，插件可以在 Windows 主屏上找到输入框，填写空白项，核对已有值，并在用户明确要求且宿主允许时点击一次末尾按钮。每次写入前后都会复核其他字段。它适用于当前可见、布局稳定、能通过 UI Automation 读取值的普通编辑框。

## 如何使用

宿主开启 `autonomyEnabled`、`autonomyNativeControl`、`autonomyUiaPerception`、`autonomyW1Exec` 以及本次新增、默认关闭的 `autonomyNativeText`。物理服务需要同时支持 `guarded_edit`、`expected_window_identity` 和 `uia_value_verification`，且启用 L1。请配套使用同一发行包中的 Node 插件及 Python 服务。旧服务不支持新协议时会拒绝新路径。

从 `list_windows` 取得主屏当前前台窗口的 ID，替换示例中的 `win32:12345`。本路径不会自行切换窗口。不要同时传入 `success_criteria` 或 `sourceWindowId`。

```json
{
  "goal": "在「城市」中输入「杭州」，在「团队」中填写「北方工程部」",
  "windowId": "win32:12345",
  "native_goal": "preview"
}
```

查看 `steps` 中的字段名及预计操作。若城市为空、团队已经正确，预览会分别给出 `type` 和 `observe`。如需执行，将 `preview` 改为 `execute`。每次执行从当前屏幕重新规划。若中断，先检查已写入的字段，再重新预览。没有自动回滚，也不发放可重放旧按键的恢复令牌。

| 指令示例 | 行为 |
| --- | --- |
| `Fill "City" with "Oslo" and fill "Team" with "North"` | 按确切名称逐项填写或核对 |
| `Type "ab12" in uppercase into "Region"` | 按明确要求转换为大写，预期值为 AB12 |
| `Enter "June" into the text field` | 仅允许窗口可见范围中唯一且无名称的输入框 |
| `在「城市」中输入「杭州」，然后点击「下一步」` | 对末尾按钮单独检查敏感操作权限，点击前重新核对所有字段 |
| `Enter "June" into the text field and press Submit.` | 明确请求提交。缺少敏感操作授权时，首次输入前就请求人工处理 |

**适用边界**

- 最多 8 个字段，每个字段最多 19 个名称字符，避免把截断的 UIA 名称当成完整名称。名称需要精确匹配。重复、重叠、禁用、窗口外或几何不稳定时停止。
- 每个值最多 128 个 JavaScript 字符单元，支持常用文字、数字、空格以及受限标点。禁止空值、首尾空白、多行、控制字符、凭据类输入以及模糊或未解析的剩余指令。大小写转换使用 JavaScript 的默认 Unicode 规则，不推断地区。该路径不用于填写秘密、终端命令、支付或登录信息。
- 密码、只读、不可见、父窗口无法确认、缺少可读写 ValuePattern 的控件不允许写入。若任一字段已有不同值，首次输入前停止。运行中出现冲突时保留之前的操作。
- 末尾最多一个按钮，必须明确指定。默认不点击。该步骤至少为敏感级，破坏性按钮不进入此计划。请保留实际宿主的审批策略。离线评测里的敏感授权只作用于测试页面。
- `state_anchor.native_text` 中的 `fields` 为字段总数，`verified` 为已获得证据的字段数，`writes` 统计收到正向输入回执并判定进展的写入数，`reads` 统计成功的整表检查。拒绝、超时或丢失回执时，计数不能代替检查真实表单。检查 `complete` 和工具总状态，有末尾按钮时还会给出 `activation_verified`。按钮回执证明一次已通过检查的点击和界面响应，无法证明远端交易完成。

## 研究如何影响设计

[FormGym，EACL 2026](https://aclanthology.org/2026.eacl-long.175/) 在文档表单任务中将字段定位列为主要误差来源。这个版本分开处理要写的值与写入位置。指令解析器只接受调用方提供的文字，当前 UIA 树用于验证名称、身份和可达性。没有复现 FieldFinder，也没有在 FormGym 上报告分数。

[GUI-360°，EMNLP 2026](https://aclanthology.org/2026.emnlp-main.684/) 同时保留成功轨迹和失败步骤。我们在配对评测之外单列失败注入，记录输入事件、审批和最终状态，避免把安全停止与完成任务混在一起。[Fara-1.5，2026 年 6 月预印本](https://arxiv.org/abs/2606.20785) 将环境、策略和验证器分别实现。本项目沿用这一实验思路，用外部评测器检查页面原生奖励，并通过改写记录验证评分器能否发现错误。

[When to Look Again，2026 年 12 月预印本](https://arxiv.org/abs/2612.12163) 研究了何时可以连续操作，以及何时需要重新观察。这里采用可审计的规则。一次填写决策可以包含聚焦和键入，聚焦后仍需重新确认焦点。提交决策独立执行。复核时使用能直接比较控件值的结构证据，避免把同样的文字出现在另一个位置当作成功。

## 执行链与证据

1. [语法](../src/autonomy/nativeTextSyntax.ts)与[会话](../src/autonomy/nativeText.ts)将请求绑定到可见位置。连续两次预检整表，控件树和点位探针分别检验每个目标。任一后续字段不可达或存在冲突时，整个计划在预检时拒绝。
2. [工具入口](../src/tools/autonomousRun.ts)沿用宿主的预算和审批。原指令及当前值在审批期间可供风险检查，持久目标和动作只使用会话标记与字段编号。输入值仍经工具参数及本地服务请求传递，外部调用方的日志和屏幕截图可能包含相应文字。
3. [执行器](../src/autonomy/runtime.ts)先确认已有焦点，必要时点击一次。焦点测量必须为 Edit 且与目标矩形的交并比至少为 0.8。输入队列再次检查窗口和字段状态。写入时禁止清空、剪贴板中转和自动重输。
4. [服务端](../python_service/dsh_physical/native_fields.py)对窗口、进程、运行时控件 ID、矩形、标签和目标值生成带进程随机密钥的临时标识。读回只返回标识、焦点和空白、匹配或其他三种比较状态。[输入锁内](../python_service/dsh_physical/input.py)再次检查当前焦点和空白状态，随后执行真实键入前复核前台窗口。不同应用可以异步改变焦点，操作系统没有把所有 UIA 查询和键盘注入合成一个原子动作。
5. [验收器](../src/autonomy/autoPilot.ts)只采纳当前会话的证据。写入须收到同一控件的 UIA 正向回执，并通过两次整表精确比较。后面字段的输入若清空先前字段，任务会失败。末尾按钮可能导致页面消失，因此在最后一次点击的队列内再次检查整张表，点击后只接受单次派发且有界面反馈的结果。

## 发行包实测

测试使用本地 [MiniWoB++ 环境](https://miniwob.farama.org/environments/list/)，无头 Edge 与浏览器可访问性树。三个公开任务均使用 **完整原指令** 和页面原生奖励，插件自行点击明确请求的 Submit。评测器不代点。只在这一组离线夹具中允许该敏感操作。页面元素真实渲染，输入来自 Playwright 的页面鼠标与文本接口，前台身份、Windows 探针和物理服务由适配器模拟。结果仅适用于下列任务与环境。

| 任务 | 关闭功能 | 开启功能 | 开启时耗时中位数 | 第 95 百分位 |
| --- | ---: | ---: | ---: | ---: |
| `enter-text` 原文 | 0/60 | 60/60 | 769 ms | 974 ms |
| `enter-text-dynamic` 随机字母数字 | 0/60 | 60/60 | 850 ms | 962 ms |
| `enter-text-2` 大小写转换 | 0/60 | 60/60 | 886 ms | 1,108 ms |
| 双语表单，两个空白项 | 0/8 | 8/8 | 826 ms | 1,096 ms |
| 双语表单，一个已填项 | 0/8 | 8/8 | 525 ms | 637 ms |
| 双语表单，两个已填项 | 0/8 | 8/8 | 276 ms | 310 ms |

共 204 对。每对使用相同发行包、指令、初始画面和授权规则，只改变 `autonomyNativeText`，轮换开关顺序。关闭时，这条原生目标入口不支持该语法，全部在输入前拒绝。已有正确值的表单也要求插件出具核对回执才计成功。该对照衡量新增任务覆盖，不代表其他模型或项目内所有通道的基线。三个公开任务分别有 34、60、43 种不同的完整指令，重复种子结果未作为独立语言样本解读。耗时包含本机进程间通信、页面截图、决策与验证，排除建页和外部评分。测试期间有其他回归测试并行运行。

另有 80 条停止用例，每项 8 次。审批不足、初始冲突、只读和重名都在输入前拒绝。焦点偏移和控件替换允许一次聚焦点击，键入次数为零。回执丢失后不重复键入，提交前值被修改时没有点击提交，第二次填写引起第一项回退时没有误报成功。8 次预览没有输入。评分器另外拒绝 17 份人工篡改的记录。

[独立 Windows 测试](../bench/nativeTextWindows.py)使用未切换为前台的私有桌面。真实 Win32 编辑框、UIA 名称、控件层级、ValuePattern 与运行时 ID 参与验证。额外的端到端接口测试将发行包适配器的请求送入进程内 FastAPI，按私有线程的实际焦点和命中位置选择控件。健康信息、全局前台、屏幕尺寸和注入方法均由夹具提供。四次写入请求中只有一次通过，错误文字、在途失焦和重复写入都被拦截。私有窗口使用 WM_SETTEXT 改值，没有向用户桌面发送按键。真实 SendInput、输入法、跨应用长程任务和外部系统提交结果仍需单独验证。

## 复现

[协议与摘要](../bench/evidence/native-text-2026-12-13/protocol.json) · [逐条记录](../bench/evidence/native-text-2026-12-13/episodes.jsonl) · [独立评分](../bench/evidence/native-text-2026-12-13/results.json) · [错误注入](../bench/evidence/native-text-2026-12-13/negative-checks.json) · [Windows 记录](../bench/evidence/native-text-2026-12-13/windows.json) · [工程检查](../bench/evidence/native-text-2026-12-13/validation.json)

仅复核已保存的结果时，使用 Python 标准库即可。

```powershell
python bench/nativeTextScore.py bench/evidence/native-text-2026-12-13/episodes.jsonl
```

重跑浏览器时，准备含本地 HTML 的 miniwob 1.1.0、Playwright、Edge 和项目依赖。`$html` 指向 miniwob 的 `html/miniwob` 目录，`$release` 指向在项目下解开的 npm 包的 `package` 目录。Windows 复核另需 Python 服务环境及 UIA 依赖。请在 PowerShell 7 中运行。

```powershell
python bench/nativeTextPilot.py $html "$release/dist" --start 6100 --count 60 --forms 8 > episodes.jsonl
python bench/nativeTextScore.py episodes.jsonl
$env:PYTHONPATH = "$release/python_service;$env:PYTHONPATH"
python bench/nativeTextWindows.py $release
```

需要核对旧版时，在独立临时目录解开此版包，再在该副本的 `package` 目录下执行 `git -c core.autocrlf=false apply --whitespace=nowarn <补丁绝对路径>`。[反向补丁](../bench/evidence/native-text-2026-12-13/release-to-6c865f84f9b1.patch)已通过旧包 520 个文件的逐字节比较。
