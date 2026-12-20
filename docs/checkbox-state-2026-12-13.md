# 复选框按目标状态执行

2026 年 12 月 13 日。需要选择某个选项时，用 `CHECKBOX ON`。需要清除选项时，用 `CHECKBOX OFF`。若状态已正确，操作记录为只读观察，物理点击数为零。需要切换时只点击一次，并直接核实结果。

## 调用方法

使用[具名控件的宿主设置](native-control-2026-12-13.md#如何使用)，包括 `autonomyEnabled`、`autonomyUiaPerception`、`autonomyW1Exec` 和默认关闭的 `autonomyNativeControl`。这项能力无需视觉端点。运行时窗口编号应来自当前主显示器前台窗口的 `list_windows` 结果。已有宿主绑定时不用传 `windowId`。

```json
{
  "goal": "勾选提醒，取消勾选每周摘要",
  "windowId": "win32:12345",
  "success_criteria": [
    "CHECKBOX ON: \"提醒\"",
    "CHECKBOX OFF: \"每周摘要\""
  ]
}
```

中文判据可写成 `复选框 勾选：「提醒」` 和 `复选框 取消勾选：「每周摘要」`。需要提交时另行添加 `CLICK CONTROL: "提交"`，遵循现有审批策略。若有多个选项，把它们连续写在同一表单的判据中。任何未列出的选项都不会主动更改。`CLICK CONTROL` 仍表示点击一次，已勾选的项会被反向切换。

## 从点击回执到状态证据

[Interactive Reward Agent，2026 年 7 月预印本](https://arxiv.org/abs/2607.25904)提出从操作后的环境中主动收集证据。[AutoWebWorld，ICML 2026](https://proceedings.mlr.press/v306/wu26ar.html)利用可验证的状态转移构造网页任务。结合 [ClickWise，2026 年 12 月预印本](https://arxiv.org/abs/2612.11116)对控件可用性的讨论，本轮把目标是否已达成、能否安全切换、操作是否生效拆成三项检查。这里没有训练新模型。论文没有提供本项目的分数。

1. [Windows 控件树](../python_service/dsh_physical/ui_tree.py)在 comtypes 和 uiautomation 两种后端中读取 TogglePattern。只有明确的整数 0 和 1 分别成为 `unchecked` 和 `checked`。不可用的控件保持 `disabled`。混合、异常或未知值只保留 `enabled`，没有二值状态。[类型转换](../src/autonomy/uiaPerception.ts)只接受 L1 原生复选框的明确状态。选中焦点、标签和 OCR 文字都不能推断勾选状态。
2. [策略](../src/autonomy/iconPolicy.ts)要求名称精确且唯一、角色匹配、有效落点不与其他控件重叠。两次观察之间状态变化时停止。原值已满足目标时只读。只有原值明确相反，才会按控件标签评估点击风险。
3. [执行器](../src/autonomy/runtime.ts)排队后再读状态。若需点击，核对原值、窗口、角色、名称、几何和点探针后只派发一次。两条路径都要两次读回目标值，中间核实实时命中和窗口绑定。如果提供者仍在发布旧值，最多额外等待一次。未确认即停，不会通过重试来回切换。
4. [自动执行环](../src/autonomy/autoPilot.ts)要求独立的复选框读回凭证，绑定名称、目标值、当前判据和实际派发次数。屏幕上显示判据本身、点击焦点变化、旧任务的完成记录都不能满足这个判据。同一表单连续的状态目标在下一次原生输入前会再次核对，包含紧随其后的提交按钮。跨页面或跨应用长期保持状态仍需额外业务验收。

具名控件原有的长度和窗口限制继续生效。中文或英文的状态指令都需要一个带引号的控件名。给有混合状态的父节点指定目标时，本实现会要求人工核对，避免一次切换波及整组子选项。

## 实际 Windows 读取

[Win32 验证程序](../bench/windowsCheckboxProbe.py)创建本进程专属的非激活测试窗口，通过窗口句柄分别访问两个 UIA 后端。四个 CheckBox 使用 Win32 控件消息设定并核对初始值，测试结束关闭窗口。程序不移动鼠标、不向其他窗口发送键盘输入。实际看到的结果保存在 [windows.json](../bench/evidence/checkbox-state-2026-12-13/windows.json)。

| Win32 控件 | comtypes | uiautomation 修复后 | 执行语义 |
|---|---|---|---|
| Off | unchecked | unchecked | 明确未勾选 |
| On | checked | checked | 明确已勾选 |
| Mixed | enabled | enabled | 可用，二值未知，停止 |
| Disabled | disabled | disabled | 不允许点击 |

首次检查时，备用后端没有返回窗口或复选框。安装的 uiautomation 库使用 `width()` 和 `height()` 方法，原适配器把方法对象当成数值传给了矩形检查。修复后两种表示都可以读取，测试覆盖方法与数值字段。真实 Windows 验证仅覆盖状态读取，完整点击与提交使用下述隔离浏览器。

## 配对实验

使用 MiniWoB++ 1.1.0 的 `click-checkboxes-large`，种子 380–399。每个任务都要求选择指定的 5 至 12 项并点击 Submit。预选组在任务开始后、代理看到页面前，将序号与种子之和为偶数的复选框置为已选。这个干预与答案无关。空白组不更改初始状态。两组都使用原页面评分函数。这里的预选任务是受控变体，不能与官方基准分数直接比较。

[宿主](../bench/miniWobPilot.mjs)只从公开指令取出要求的名称。对照组为每个要求的名称生成一次点击。状态组从可访问树枚举控件名，对要求的名称生成 ON，其余生成 OFF。判据转换不依据当前勾选值选择动作，是否点击由实际发行版 `autonomous_run` 判定。因此实验比较两套完整操作策略，不能把差异仅归因于执行器中的某一个判断。浏览器只开放本机页面，使用 Edge 无障碍树与实时命中查询。程序没有访问真实账号或在线表单。

| 初始状态与策略 | 任务数 | 满分并提交 | 勾选或取消 | 提交 | 最终错误选项 |
|---|---:|---:|---:|---:|---:|
| 交替预选，逐项点击 | 20 | 0 | 178 | 20 | 111 |
| 交替预选，状态判据 | 20 | 20 | 107 | 20 | 0 |
| 原始空白，状态判据 | 20 | 20 | 178 | 20 | 0 |
| 交替预选，默认权限 | 6 | 0 | 38 | 0 | 0 |

20 张预选表单共有 219 项，87 项需勾选，20 项需取消，112 项原本正确。状态路径总计 127 次点击，较直接点击的 198 次减少 71 次，约 35.9%。每张表单切换次数均达到初始集合与目标集合的对称差大小。工具对照组 20 次均正确报告完成了指定点击，但都未达到要求的最终集合。这种差别说明点击成功不能单独作为表单验收标准。

只有测试宿主在隔离表单内临时允许敏感提交。默认权限 6 题的操作前缀与对应完整任务相同，全都精确勾选并停在提交之前，返回 `ACTION_REQUIRED`。该组不计入整题成功数。

首次运行有 2 对初始图片哈希不同，种子为 388、396。[保留首轮记录](../bench/evidence/checkbox-state-2026-12-13/initial/)供排查。正式复跑对所有条件加入连续两帧一致的检查，间隔 150 毫秒，最多重查 6 次。四组完整重跑，未替换单题。全部 20 个预选输入对与 6 个审批对照的初始图像及指令哈希均一致。屏幕像素不同的空白组只配对核对指令和控件总数。试运行的 420、421 未进入上述统计。

[逐组结果](../bench/evidence/checkbox-state-2026-12-13/results.json) · [构建与数据哈希](../bench/evidence/checkbox-state-2026-12-13/protocol.json) · [配对计分器](../bench/checkboxStateScore.py) · [预选逐题记录](../bench/evidence/checkbox-state-2026-12-13/mixed.jsonl)

## 重现方法

从仓库根目录复算已归档结果只需 Python 标准库。运行原生读取测试需要 Windows 和项目的 comtypes、uiautomation 依赖，会短暂显示一个不抢焦点的测试窗口。

```powershell
$py = (Resolve-Path python_service/.venv/Scripts/python.exe).Path
$ev = 'bench/evidence/checkbox-state-2026-12-13'
& $py bench/checkboxStateScore.py $ev
& $py -m unittest discover -s python_service/tests -p test_checkbox_state_score.py
& $py -m unittest discover -s python_service/tests -p test_ui_tree.py -k checkbox
& $py bench/windowsCheckboxProbe.py
node --test --import ./test/register.mjs test/autonomy.iconPolicy.test.ts test/autonomy.nativeLanding.test.ts test/autonomy.uiaPerception.test.ts test/w8.arch.test.ts
```

浏览器复跑需要本机 Edge。按[前一轮的浏览器环境说明](native-control-2026-12-13.md#重新运行浏览器任务)准备 Playwright 1.66.0、MiniWoB++ 1.1.0 和变量 `$py`、`$pages`、`$run`。输出目录应为空。仅对离线复选框任务使用 `--fixture-submit`，它只修改测试宿主的权限。

```powershell
npm run build
npm run smoke:dist
$base = @('bench/miniWobPilot.py', $pages, '--native', '--ax', '--checkboxes', '--start', '380')
& $py @base --trials 20 --fixture-submit --preset > "$run/baseline.jsonl"
& $py @base --trials 20 --fixture-submit --preset --state-goals > "$run/mixed.jsonl"
& $py @base --trials 20 --fixture-submit --state-goals > "$run/clean.jsonl"
& $py @base --trials 6 --preset --state-goals > "$run/hold.jsonl"
& $py bench/checkboxStateScore.py $run
```

正式预选点击对照使用 `6b7803f9da38`，状态路径三组使用 `7650b549acdf`。两个构建之间只把一条联合的 OCR 排除条件拆成连续的两条，保持原动作判据的独立检查。构建差异可从[对应补丁](../bench/evidence/checkbox-state-2026-12-13/release-to-6b7803f9da38.patch)复核。为复现更早的按钮实验，还提供了[回到上一版构建的补丁](../bench/evidence/checkbox-state-2026-12-13/release-to-7f567d35b4a7.patch)。仅在独立副本上按[具名控件指南](native-control-2026-12-13.md#重新运行浏览器任务)的还原方法使用。将其 `$ev` 改为本页的证据目录，`$revision` 指定为所需的 12 位前缀。两个补丁均已实际应用并核对 476 个模块的 SHA-256。

## 复测时的输入隔离

在旧的 Windows 修饰键测试中，模拟 pyautogui 没有覆盖独立的 Unicode 注入通道。本次已在[测试装置](../python_service/tests/test_input_holds.py)中单独模拟该通道，并断言 Linux 路径不调用它，Windows 路径只调用一次。以下脚本还可在外层拦截本进程通过 `ctypes.windll.user32` 发出的四类调用并在触发时让套件失败。它只约束这个 Python 进程中的指定入口，不能隔离任意第三方进程或其他系统接口。

```python
from contextlib import ExitStack
from unittest.mock import patch
import ctypes,sys,unittest
leaks=[]
def prevent(name):
    def blocked(*args, **kwargs):
        leaks.append(name)
        raise AssertionError("Unexpected Windows input: "+name)
    return blocked
with ExitStack() as stack:
    for name in ("SendInput", "keybd_event", "mouse_event", "SetCursorPos"):
        stack.enter_context(patch.object(ctypes.windll.user32, name, prevent(name)))
    suite = unittest.defaultTestLoader.discover('python_service/tests', pattern='test_*.py')
    result = unittest.TextTestRunner().run(suite)
    print('Blocked calls', leaks,flush=True)
    sys.exit(0 if result.wasSuccessful() and not leaks else 1)
```
