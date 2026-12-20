# 跨窗口同步选项与终态核验

2026 年 12 月 13 日，构建 `50bac9695f2b`。

在 32 组相同初始画面与相同指令的实验中，反转来源后，两种结果都符合各自的来源。另在 32 组第一下点击后改变来源的实验中，持续核对均停止，未继续点击。只读取一次来源的对照组累计又点了 98 次，32 次均完成了已经过期的目标。这是局部任务上的改进，未覆盖通用桌面自动化。

最直接的取舍是读取开销。主实验中新路径的 128 条记录共读取来源 2,428 次，另有 32 条单次读取对照。每次配对都要核对两个窗口，实际桌面负载较高时可能耗尽时间预算。

## 用法

在安装此版本的宿主里启用 `autonomyEnabled`、`autonomyNativeControl`、`autonomyUiaPerception`、`autonomyW1Exec` 和新增的 `autonomyNativeTransfer`。最后一项默认关闭。通过 `list_windows` 获取两个不同的 Windows 窗口 ID。目标窗口保持在主屏前台。只对明确授权的字段使用，避免同步隐私、付款、账号安全等设置。下面的 ID 用作示例。

```json
{
  "goal": "将「每周提醒」复选框同步到「通知」，将「收件箱」标签页同步到「显示邮件」。",
  "sourceWindowId": "win32:12345",
  "windowId": "win32:67890",
  "native_goal": "preview"
}
```

预览里的 `steps` 显示目标判据和 `expected_input`。值为 `observe` 时仅核对，值为 `click` 时预计点击一次。确认后将 `native_goal` 改成 `execute`。执行会从头读取两个窗口，按执行时的源状态重新规划，预览不会锁定值。英文也可写成 `Copy checkbox "Weekly" to "Digest" and sync radio "Light" to "Bright".`

- 来源只读。支持复选框的勾选状态、单选项或标签页的选中状态。目标仅支持复选框。每对字段必须有明确引号与角色，最多 12 对，整条指令最多 500 个 UTF-16 代码单元。
- 当前物理服务将名称截到 20 个 Unicode 码点。后台来源没有独立的命中探针，故只接受 1 至 19 个码点的原名。目标沿用具名控件的 40 单元上限，实际还要在服务返回的树和独立命中测试中同时找到全名。推荐两边都使用短名称。
- 两边需能通过 L1 获取原生控件。来源顶层可以是窗口或面板，其像素区域必须吻合系统清单。窗口、进程、标题、控件位置、点位或相关状态中途变化时停止。不会切换窗口、粘贴文本、提交表单或自动回滚。
- `state_anchor.native_transfer` 的 `verified` 统计逐项确认数，`dispatches_allowed` 统计通过输入队列检查的次数，`clicks_confirmed` 统计已验证实际改变的点击。三者可能不同。仅在工具成功且 `complete` 为真时才可视为完成。中断后先查看界面再重新预览，不能重放过期来源。

## 研究如何改变实现

| 研究 | 从论文中采用的思路 | 本项目的具体改动 |
| --- | --- | --- |
| [WindowsWorld，ACL 2026 Findings](https://aclanthology.org/2026.findings-acl.750/) | 专业跨应用任务需要检查中间进度 | 逐项保存可核对的选择证据。已完成字段不能退回，尚未处理字段不能提前改变。 |
| [OSWorld 2.0，2026 年 7 月修订预印本](https://arxiv.org/abs/2606.29537) | 长任务会遇到动态环境、跨来源推理及隐含状态 | 保持目标画面与指令一致，只反转来源状态。另在第一次点击后改变源值，检查过期计划会不会继续执行。 |
| [How Benchmarks Mis-Score Computer-Use Agents，2026 年 7 月预印本](https://arxiv.org/abs/2607.28367) | 评测器本身也会误判，需要核查任务、记录与计分链路 | 保留两批校准记录，核对首帧、原生事件和实际字段值，再用 11 种人为损坏的记录挑战评分器。 |
| [Hybrid Computer Use，2026 年 10 月预印本](https://arxiv.org/html/2610.41432v1) | 在语义观察与视觉操作间切换时要防止动作依据过期 | UIA 只提供状态。前台点击沿用截图、独立命中测试和现有审批路径，排队后重读两窗。 |
| [OS-Omni，2026 年 11 月预印本](https://arxiv.org/abs/2611.34232) | 在可复现初始条件下用程序核验跨环境终态 | 独立读取真实 Win32 按钮状态、网页勾选状态及事件，检查与工具回执是否一致。 |

上述论文提供设计依据。本实验没有运行这些完整榜单，不能用于推断通用代理排名。

## 实现和边界

[字段映射](../src/autonomy/nativeTransfer.ts)只从用户指令获得名称和操作。来源可影响的内容限于每个字段的一位布尔值，名称与操作不能由界面文本添加。解析时先保护引号内的内容，拒绝歧义、缺失、无法确认的状态和高风险名称。风险词检查无法理解所有应用里的真实后果，用户仍应核对预览。宿主若配置了轨迹持久化，原始目标和推导出的选择判据可能写入本地轨迹。

[工具接线](../src/tools/autonomousRun.ts)要求两次规划观察一致。每次读取前后确认前台窗口与原生清单。执行阶段还固定此前已完成字段、未处理字段和表单上其他可观察的选择状态。[执行器](../src/autonomy/runtime.ts)在输入队列中重新核对来源和前台控件，最后一项完成后，再读两次完整映射，并在两次之间复查所有目标的命中身份。来源读取、命中测试和真实点击无法组成操作系统级原子事务。短暂变化后又恢复、两次轮询之间的变化，以及 UIA 未暴露的字段都可能无法观测。实际桌面的窗口枚举与 UIA 调用成本也可能显著高于隔离实验。

## 实验设计

在独立、未切入的 Windows 桌面创建 Win32 复选框。通过项目的 `L1TreeBackend.extract` 按 HWND 读取，用 `UIElement.to_dict` 序列化。评分器另用 `BM_GETCHECK` 获取源状态。目标是本机无头 Edge 中的 MiniWoB++ `click-checkboxes` 页面。测试宿主把目标可访问性树、截图、点位探针和鼠标适配到插件接口，前台身份及目标清单项由测试宿主提供。浏览器仅允许本地文件，工具发出的网络请求会导致测试失败。未向用户会话注入鼠标或键盘事件。

每个种子固定同一组字段映射，执行五次。前两组和后两组分别要求配对画面逐字节相同。浏览器的题目和奖励不传给策略。原题组根据可见题目构造源状态，预置目标复选框，在插件停止后才由评测器点击测试页面的提交按钮读取原生奖励。其余组不提交。页面题目、点击路径和成功条件都经过专门设计，因此这是一组基于 MiniWoB++ 的改造实验，不能当作标准任务通过率。

| 组别 | 独立核验结果 | 工具调用耗时中位数 |
| --- | --- | ---: |
| 按原题设定来源 | 32/32 个目标表单完全匹配，评测器提交后全为满分 | 1,392 毫秒 |
| 按位反转来源 | 32/32 对均随真实来源改变，两组合计 130 次点击，等于必要次数 | 1,416 毫秒 |
| 初始值已匹配 | 32/32 次无输入并验证完成 | 760 毫秒 |
| 第一次点击后改变第二个源值 | 32/32 次报告中断，之后 0 次点击 | 322.5 毫秒 |
| 相同干预，仅读取一次 | 32/32 次返回旧目标成功，最终状态与真实来源不符，额外 98 次点击 | 1,442 毫秒 |

两条干预路径的首次点击坐标在全部 32 对中一致。对照组由测试宿主读取一次来源，按当时的值生成既有的单窗口勾选指令。旧目标完成与跨窗口同步成功是不同的判定。表中耗时只描述本机实测，中断和完成所需的步骤不同，不能据此估算一般任务的速度提升。

校准时发现浏览器按钮边角存在数像素的绘制差异。第一轮有 4 对预检画面哈希不同。第二轮增加稳定等待，仍有 7 条记录出现预检帧与策略首帧不同。两轮共 320 条记录单独保存在[校准目录](../bench/evidence/native-transfer-2026-12-13/calibration/)，均未计入正式成绩。正式实验使用软件渲染，并逐条核对真实首帧与初始画面的 SHA-256。原始记录未存储用户截图、窗口标题或进程路径。

## 单选项与标签页补充实验

[8 条补充记录均完成，合计 16 次点击](../bench/evidence/native-transfer-2026-12-13/mixed.jsonl) 使用真实 Win32 单选按钮和 `SysTabControl32` 标签页。两组表单分别固定初始画面和指令，穷举两种单选状态和两种标签页状态。用 `BM_GETCHECK` 和 `TCM_GETCURSEL` 读取实际值，另从浏览器核对四个字段，且未由评测器提交。该实验复用编号 818 和 839 的布局，单独计数。

## 复核

[原始记录](../bench/evidence/native-transfer-2026-12-13/episodes.jsonl) · [汇总](../bench/evidence/native-transfer-2026-12-13/results.json) · [实验协议与文件哈希](../bench/evidence/native-transfer-2026-12-13/protocol.json) · [验证记录](../bench/evidence/native-transfer-2026-12-13/validation.json)

在仓库根目录运行。第一条评分命令仅依赖 Python 标准库，读取归档并重新计算五组结果。

```powershell
$py = (Resolve-Path python_service/.venv/Scripts/python.exe).Path
$ev = 'bench/evidence/native-transfer-2026-12-13'
& $py bench/nativeTransferScore.py "$ev/episodes.jsonl" 810 32
```

重新交互测试需 Windows、Edge、Node 项目依赖、Python 物理服务依赖、MiniWoB++ 1.1.0 与 Playwright。命令输出到新文件，避免覆盖存档。若核验已打包插件，将 `dist` 替换为解包后的 `package/dist`，并确保可以解析依赖。

```powershell
npm run build
$pkg = & $py -c "import importlib.util,pathlib; print(pathlib.Path(importlib.util.find_spec('miniwob').origin).parent)"
$task = Join-Path $pkg 'html/miniwob/click-checkboxes.html'
$output = Join-Path $env:TEMP ("transfer-" + [guid]::NewGuid() + ".jsonl")
& $py bench/nativeTransferPilot.py $task dist 810 32 | Out-File -Encoding ascii -FilePath $output
& $py bench/nativeTransferScore.py $output 810 32
```

补充实验在空临时目录复制 `bench/nativeTransferPilot.py` 和 `bench/nativeTransferHost.mjs`，从该临时目录应用证据目录的 `mixed-controls.patch`，将项目根目录的 `bench` 加入 Python 模块搜索路径。调用副本，最后两个参数为 `818 2`。该版本固定两个四字段布局。校准版本可从当前副本的仓库相对路径依次应用 `calibration/release-to-second.patch`、`calibration/second-to-first.patch` 恢复。

补充记录可在仓库根目录用下列 Python 代码核查。使用常规解释器模式以保留断言。

```python
import json
from pathlib import Path

path = Path("bench/evidence/native-transfer-2026-12-13/mixed.jsonl")
rows = [json.loads(line) for line in path.read_bytes().splitlines()]
assert [(r["seed"], r["condition"]) for r in rows] == [
    (seed, mode) for seed in (818, 839) for mode in ("00", "01", "10", "11")]
for seed in (818, 839):
    group = [r for r in rows if r["seed"] == seed]
    assert len({(r["goal"], r["frame"]) for r in group}) == 1
for r in rows:
    a, b = (c == "1" for c in r["condition"])
    assert r["initial"] == [True, False, False, True]
    assert r["frame"] == r["first_capture"]
    assert r["final"] == r["actual"] == [a, not a, b, not b]
    assert r["changes"] == [f"ch{i}" for i in range(4) if r["initial"][i] != r["actual"][i]]
    assert r["result"]["status"] == "SUCCESS" and r["result"]["report"]["complete"]
    assert len(r["clicks"]) == len(r["changes"]) == r["result"]["report"]["clicks_confirmed"]
```

归档文本采用 LF 换行。重新测试时耗时和原始摘要会变化。若要复核上一构建，复制当前 `dist` 到空临时目录，在临时目录中用 `git -c core.autocrlf=false apply` 应用证据目录的 `release-to-10cc4af92d54.patch`，只作用于该副本。
