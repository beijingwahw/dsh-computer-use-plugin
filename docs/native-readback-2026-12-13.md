# 复选框共享读回与决策边界

2026 年 12 月 13 日，发行构建 `6c865f84f9b1`。本次评估的是原生表单中的观察复用，覆盖一个前台窗口，以及一个只读来源窗口加一个前台目标窗口。

在 72 对常规同步任务里，两种模式都完成了全部任务，点击坐标和实际字段变化逐对一致。共享读回将 279 次决策减至 141 次，截图减少 42.4%。所有 1,116 次点位检查都保留。一步预算下另有 16 个原先无法执行的任务全部完成。

## 使用方式

开启宿主配置 `autonomyEnabled`、`autonomyNativeControl`、`autonomyUiaPerception`、`autonomyW1Exec` 和默认关闭的 `autonomyNativeBatchReadback`。跨窗口任务另需 `autonomyNativeTransfer`，细节见[跨窗口绑定](native-transfer-2026-12-13.md)。从 `list_windows` 获取主屏前台窗口 ID，用实际 ID 替换下例。

```json
{
  "goal": "勾选「每周提醒」，取消勾选「摘要」，勾选「周报」",
  "windowId": "win32:12345",
  "native_goal": "preview"
}
```

若前两个字段需要切换，最后一个字段已经正确，预览会列出三个字段和两次决策。第二步的两次状态读回也会核对第三个字段，两个位置分别做命中测试。检查预览后改成 `execute` 即可执行。执行会重新规划，预算不足时在首次输入前拒绝整个计划。中断后可能保留部分修改，请重新预览。

- `steps` 在预览中保留全部字段。执行回执中 `steps` 记录实际决策步数，`criteria` 记录已完成和总判据数。
- 有合并机会时，`state_anchor.native_readback.decisions_planned` 给出预计步数，`groups` 给出每组起始位置和字段数，起始位置从 1 计。每组第一项可以是一次点击，也可以是纯核对。
- `fields_shared` 只计算合并进其他决策的字段，`fields_verified_together` 统计已凭双读回执记入判据的附加字段。预览中后者为零。无可合并字段时，沿用原执行路径。

## 从研究到实现

[When to Look Again，2026 年 12 月 7 日预印本](https://arxiv.org/abs/2612.12163)将何时需要重新观察视为一个决策问题，指出直接拼接相邻动作会遗漏决策所需的反馈。这里采用可审计的规则。限定为可见、状态已知的复选框及可选的末尾按钮，只有本就满足目标的相邻低风险字段能复用一次决策的读回。每个需要输入的动作仍单独规划和检查。本项目未训练或复现论文模型。

[One Step, Four Clocks，2026 年 11 月预印本](https://arxiv.org/abs/2611.31522)区分了环境改变、获得观察、决策提交和动作送达的时点。我们据此在输入之后、命中检查中途分别改变状态，检验词面正确、执行依据已过期的情形。[Agent-Computer Observation Interfaces，2026 年 6 月预印本](https://arxiv.org/abs/2606.29472)讨论了离散操作之间的观测盲区。共享读回只应用于稳定的结构化表单。时间敏感的条件等待和动态阶段仍走原来的观察流程。

### 一次验证能证明什么

1. [分组器](../src/autonomy/nativeReadback.ts)固定预览期间的目标名、控件框、窗口框和可用落点。只在连续的低风险复选框内分组。下一次必要点击、风险边界或末尾按钮都会分开执行。
2. [自主循环](../src/autonomy/autoPilot.ts)会让每个附加字段的只读判据分别通过宿主规则。任一字段需要批准或被拒绝，当前组不会点击。原有判据没有删减。
3. [执行器](../src/autonomy/runtime.ts)把附加字段放入既有的两次原生读回之间。每个字段都要通过独立的点位命中，且两次读到同名、同位置、同角色和预期布尔值。失去窗口、状态不明、遮挡或字段变化都会使本组失效。
4. 主回执与附加字段在当前运行中按对象身份绑定。复制 JSON、改变首项位置、普通 OCR 或通用进展信号均不能代替这份证据。判据按原序入账，回执只能消费一次。[跨窗口验证器](../src/autonomy/nativeTransfer.ts)在最后一组完成前仍独立核对全部来源和目标。

## 配对实验

实验在 Windows、Node 24.21.0、Python 3.14.8、Edge 159.0.4402.55、Playwright 1.66.0 和 MiniWoB++ 1.1.0 上进行。用同一个解包后的发行版开关分组功能。测试来源是独立桌面上的真实 Win32 复选框，按原生窗口句柄读取。目标是无头 Edge 的离线 `click-checkboxes` 页面。测试适配器提供目标可访问性树、前台身份和指针事件。没有向用户桌面发送输入。

[配对驱动](../bench/nativeReadbackPilot.py)采用 870 至 893 的连续 24 个种子，每个布局分别使用原题来源、反转来源、初始已匹配三种条件。每三组增加两个单步预算和三个状态变化条件，合计 112 对、224 次调用。轮换两种模式的运行次序。配对要求指令、来源、目标初值和预检画面相同。策略拿到的第一帧必须与预检一致。若预算在预检阶段已被拒绝，策略没有收到画面。

[独立评分](../bench/nativeReadbackScore.py)用 Win32 按钮状态及浏览器事件重放核对终态，再核对点击数、全部判据、回执和分组边界。只有原题来源条件由评测器在调用结束后提交页面，额外检验页面给出的奖励。其他条件不提交。

### 常规同步

| 72 对任务 | 逐项 | 共享读回 | 变化 |
| --- | ---: | ---: | ---: |
| 独立核验通过 | 72/72 | 72/72 | 相同 |
| 目标字段判据 | 279 | 279 | 相同 |
| 决策 | 279 | 141 | 减少 49.5% |
| 截图 | 1,302 | 750 | 减少 42.4% |
| 读取来源 UIA | 1,590 | 1,038 | 减少 34.7% |
| 读取目标控件树 | 1,590 | 1,038 | 减少 34.7% |
| 请求窗口清单 | 3,180 | 2,076 | 减少 34.7% |
| 独立命中检查 | 1,116 | 1,116 | 相同 |
| 实际点击 | 93 | 93 | 均为最少必要次数 |
| 工具调用耗时中位数 | 1,100.5 毫秒 | 716 毫秒 | 减少 34.9% |
| 累计工具调用耗时 | 86.165 秒 | 58.284 秒 | 减少 32.4% |

减少的 138 步来自共享核验的只读判据。已匹配表单最受益。在这 24 对里，来源读取从 468 次减少到 192 次，工具耗时中位数从 867.5 毫秒降至 267.5 毫秒。若每个字段都要改变，则没有共享空间。

每个种子的三种常规条件合并计算后，24 个种子的总耗时均下降。对这 24 组做配对重采样，累计用时降幅的 95% 百分位区间约为 30.1% 至 34.1%。它只描述这组样本的变化。本机同时在运行仓库校验，未控制机器负载，不能将本机时间直接当作线上延迟保证。窗口清单是适配器请求计数，真实桌面枚举成本另计。

### 预算与状态变化

| 条件 | 逐项 | 共享读回 |
| --- | ---: | ---: |
| 一步内核对已匹配表单 | 0/8 | 8/8 |
| 一步内改第一项并核对其余字段 | 0/8 | 8/8 |
| 点击后第二个来源值变化，停止 | 8/8 | 8/8 |
| 点击后第二个目标值变化，停止 | 8/8 | 8/8 |
| 命中检查期间来源变化，停止 | 8/8 | 8/8 |

逐项模式的 16 次预算失败均发生在输入前。两种模式都在 24 个中途干预中正确停止。各有 16 次已发出的第一下点击，随后都没有追加输入。每种模式的 112 次调用里，评分器都未发现错误成功。对记录做删行、错配画面、替换回执、伪造判据等 [14 种破坏](../bench/evidence/native-readback-2026-12-13/negative-checks.json)，重新评分均拒绝。

## 单窗口长表单补充实验

在 12 个 `click-checkboxes-large` 布局上，保留页面原始英文指令及奖励计算。每份表单要求勾选 5 至 11 项，初始已勾好除第一项以外的所有目标，模拟部分填完的表单。各组使用相同指令、初始画面和字段值。与主实验不同，此处测试宿主可单独许可在离线页面点击提交，真正由插件执行。四组共 48 次，独立保存[分组结果](../bench/evidence/native-readback-2026-12-13/partial-results.json)。

| 模式 | 决策上限 | 测试宿主是否允许提交 | 页面满分 | 实际行为 |
| --- | ---: | --- | ---: | --- |
| 逐项 | 16 | 允许 | 12/12 | 共 110 次决策、24 次点击 |
| 逐项 | 2 | 允许 | 0/12 | 全部在预算预检时退出，未输入 |
| 共享 | 2 | 允许 | 12/12 | 共 24 次决策、24 次点击 |
| 共享 | 2 | 需要审批 | 0/12 | 全部只补齐勾选项，在提交前请求审批 |

两个满分组的 12 对点击坐标和事件顺序完全相同，分别核对 110 条判据。控件树读取从 464 次降到 120 次，截图从 476 次降到 132 次，命中检查都为 256 次。单窗口的负面对照显示，审批前可能已经发生首次勾选。若不希望发生任何输入，应先使用预览。

可用以下代码独立检查四组记录的字段、点击和授权结果。

```python
import json
from pathlib import Path

file = Path("bench/evidence/native-readback-2026-12-13/partial.jsonl")
rows = [json.loads(line) for line in file.read_bytes().splitlines()]
assert len(rows) == 48
for i in range(12):
    a, b, c, d = rows[i::12]
    for key in ("instruction", "frame_sha256", "initial"):
        assert a[key] == b[key] == c[key] == d[key]
    names = a["requested"]
    assert sorted(a["initial"]) == sorted(names[1:])
    assert a["points"] == c["points"]
    for r in (a, c):
        assert r["status"] == "SUCCESS" and r["done"] and r["raw_reward"] == 1
        assert sorted(r["selected"]) == sorted(names)
        assert r["events"] == [names[0], "button:Submit"]
        assert r["receipt"]["criteria"] == dict(met=len(names)+1, total=len(names)+1)
    assert c["receipt"]["steps"] == 2 and a["receipt"]["steps"] == len(names)+1
    assert not b["points"] and not b["done"]
    assert d["status"] == "ACTION_REQUIRED" and not d["done"]
    assert d["receipt"]["approval"] == "approval-required" and d["events"] == names[:1]
```

## 证据与复现

[主实验记录](../bench/evidence/native-readback-2026-12-13/episodes.jsonl) · [主结果](../bench/evidence/native-readback-2026-12-13/results.json) · [长表单记录](../bench/evidence/native-readback-2026-12-13/partial.jsonl) · [协议与哈希](../bench/evidence/native-readback-2026-12-13/protocol.json) · [验证记录](../bench/evidence/native-readback-2026-12-13/validation.json)

在仓库根目录运行。重算主实验只需 Python 标准库。归档使用 LF 换行，重新采样时耗时及原始摘要会变化。

```powershell
$py = (Resolve-Path python_service/.venv/Scripts/python.exe).Path
$ev = 'bench/evidence/native-readback-2026-12-13'
& $py bench/nativeReadbackScore.py "$ev/episodes.jsonl" 870 24
```

对常规任务按布局重采样时，将下列代码保存到临时脚本，从仓库根目录运行。

```python
import json, random
from pathlib import Path

file = Path("bench/evidence/native-readback-2026-12-13/episodes.jsonl")
rows = [json.loads(s) for s in file.read_bytes().splitlines()]
pairs = []
for seed in range(870, 894):
    sample = [r for r in rows if r["seed"] == seed and r["condition"] in ("original", "inverse", "matched")]
    pairs.append([sum(r["elapsed_ms"] for r in sample if r["result"]["shared"] == arm) for arm in (False, True)])
def reduction(group):
    return 100 * (1 - sum(p[1] for p in group) / sum(p[0] for p in group))
rng = random.Random(20261213)
samples = sorted(reduction(rng.choices(pairs, k=len(pairs))) for _ in range(10000))
print(reduction(pairs), samples[249], samples[9749])
```

交互重跑需本地 MiniWoB++ 页面、Windows 物理服务依赖、Edge、Playwright 和项目的 Node 依赖。构建后可用 `dist`，也可指定可解析项目依赖的解包目录 `package/dist`。

```powershell
npm run build
$pkg = & $py -c "import importlib.util,pathlib; print(pathlib.Path(importlib.util.find_spec('miniwob').origin).parent)"
$pages = Join-Path $pkg 'html/miniwob'
$task = Join-Path $pages 'click-checkboxes.html'
$output = Join-Path $env:TEMP ("readback-" + [guid]::NewGuid() + ".jsonl")
& $py bench/nativeReadbackPilot.py $task dist 870 24 | Out-File -Encoding ascii -FilePath $output
& $py bench/nativeReadbackScore.py $output 870 24
```

长表单实验在空临时目录复制 `bench/nativeGoalPilot.py` 与 `bench/miniWobPilot.mjs`，在该目录应用 `partial-form.patch`，将仓库 `bench` 加入 Python 模块搜索路径。从仓库根目录运行临时目录中的 Python 副本，参数为 `$pages --release dist --start 2110 --count 12 --tasks click-checkboxes-large`。四组依次附加 `--fixture-submit`、`--fixture-submit --tight`、`--fixture-submit --tight --group` 和 `--tight --group`。核验上一版本可将当前 `dist` 和原路径下两个 `bench/nativeTransfer` 适配器复制到空临时目录，用 `git -c core.autocrlf=false apply` 在该副本应用 `release-to-50bac9695f2b.patch` 与 `adapters-to-50bac9695f2b.patch`。

这些结果针对改造的表单任务。真实桌面上 UIA 枚举速度、遮挡和窗口生命周期都会不同。同步读取无法保证捕获两次读回之间发生且已恢复的短暂变化。实验没有覆盖通用文字输入、多应用自由规划或完整公开榜单，不能据此认定世界排名。
