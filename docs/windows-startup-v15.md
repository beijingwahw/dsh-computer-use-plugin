# Windows 窗口启动和应用就绪

V14 四组输入场景从创建临时文件到回读共 5775.77 ms，其中准备 3732.27 ms，占 64.62%。这项准备包含建立隔离条件、打开文件、核对身份、读取基线和配置前的工作。四次额外创建空白窗口占 1797.14 ms。目标是删去这些重复操作，同时复核两应用在输入前后的实际状态。

## 设计依据

- [Eidolon](https://arxiv.org/abs/2612.21689) 研究如何重叠系统执行与决策。本项目只重叠彼此独立的应用初始化、只读检查及专用页面重置。键入和关闭动作都要等到验证完成才发出。
- [WaitLens](https://arxiv.org/abs/2610.32482) 研究界面等待决策。这里用可检查的系统条件和截止时间代替固定等待。[WaitForInputIdle](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-waitforinputidle) 只能作为进程级信号，无法确认已选文档。
- [cua-speedrun](https://arxiv.org/abs/2609.40284) 启发分段计时。分别报告应用联合启动、整段启动、每轮准备、执行、独立回读和清理。并行的两个应用耗时不可相加。

## 实现边界

生产启动前读取原生窗口清单，排除既有 PID 和 HWND。由同一个进程句柄读取路径、[创建时间](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-getprocesstimes)和父进程。创建时间作为十进制字符串传递，避免 JavaScript 数值舍入。[父进程查询](https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntqueryinformationprocess)为动态绑定。缺少父进程证据时只接受本次直接启动的进程。代理转交、多个候选或过期结果无法确认归属时拒绝交付，可能留有需要人工检查的窗口。撤销在写入端复查身份，只向精确窗口请求关闭，回执不明时不重复发送。

[真实应用探针](real-app-input-gate-probe-design.md)要求独占空白记事本和隔离 Edge 配置目录。每一轮只复用已验证的宿主及观察进程，重新查询窗口、进程、文档和文件。四组动作由固定策略给出，实际切窗和键入经生产工具执行。未计入模型推理，未清空操作系统文件缓存。验收比较限于同一台机器的这组样本。

## 2026 年 12 月 21 日实测

[主批次](../bench/evidence-v15/acceptance.json)为 `desktop-20261221005828`。对照来自 [V14](../bench/evidence-v14/real-app-input-gate-e2e/probe.json)。[V15 主回执](../bench/evidence-v15/real-app-input-gate-e2e/probe.json)和两份独立复测的构建摘要及证据代码摘要一致。复测使用新的进程、临时文件和 Edge 配置目录。两次复测单独留存，不计入主归档的 12 份回执。

| 批次 | 共享启动 ms | 四组准备 ms | 准备占比 | 四组建文件至回读 ms | 含启动和清理 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| V14 历史 | 2113.91 | 3732.27 | 64.62% | 5775.77 | 12079.60 |
| V15 主批次 | 2690.10 | 978.89 | 26.84% | 3647.64 | 9447.09 |
| [独立复测 1](../bench/desktop-20261221005828/diagnostics/windows-repeat-1.json) | 2843.82 | 1099.85 | 30.67% | 3586.63 | 9671.14 |
| [独立复测 2](../bench/desktop-20261221005828/diagnostics/windows-repeat-2.json) | 2671.23 | 998.60 | 27.65% | 3611.89 | 9352.92 |

V15 把首次创建记事本从首轮移入共享启动。把共享启动与四轮准备一起算，主批次从 5846.18 降至 3668.99 ms，减少 37.24%。四轮单独的准备时间下降 73.77%，打开文件从 1160.07 降至 524.86 ms。应用并行启动共 1228.72 ms，其中记事本 1228.66 ms，Edge 944.42 ms。共享启动还包含物理后端、导入与安全预检。

主批次执行时间合计由 1918.40 增至 2462.77 ms，独立回读验证由 117.66 增至 199.34 ms。新版增加了选中标签、内容和窗口归属复核。机器负载和前台切换也会影响耗时，无法从这些样本单独归因。包含全部清理后，三轮比 V14 单批次少用 19.94% 至 22.57%。没有做交错随机对照，无法推断生产尾延迟。

| 主批次场景 | 准备 ms | 建文件至回读 ms | 结果 |
| --- | ---: | ---: | --- |
| 记事本允许 | 294.98 | 1146.23 | 仅目标文档变化，原文件未变 |
| 记事本拒绝 | 247.79 | 694.78 | 抢焦点后拒绝，两边均未写入 |
| Edge 允许 | 218.04 | 944.10 | 仅隔离页面输入值变化 |
| Edge 拒绝 | 218.08 | 862.53 | 抢焦点后拒绝，两边均未写入 |

12 个场景中 6 次允许、6 次拒绝。均为同一窗口的一个空白标签和一个临时文件标签，未实测单独开窗设置。第二次复测的 Edge 允许场景出现一次切窗重规划。回执记录了重新观察时尚未发出切窗及键入，随后只切换一次目标并键入一次。各批次均无残留窗口、探针进程或新增用户缓冲。

## 发现问题的过程

1. [首轮](../bench/desktop-20261221004808/win32/windows-input-gate/probe.json)四次切换各约 390 ms，整批仅缩短 0.26%。现在对 [SetForegroundWindow](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow) 返回失败先短暂读取前台，首次等待上限从 350 调至 32 ms。再次操作前复查预算、取消与目标归属。记事本在正文读取前后各用一次 [FindAllBuildCache](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationelement-findallbuildcache)，只在一次读取内批量取属性。
2. [中间版本的独立复测](../bench/desktop-20261221005224/diagnostics/windows-repeat-1.json)因重复提出切窗而失败。现分别核验提议、观察序号和真实派发。允许在对应动作尚未发出前有限重规划，每次真实切窗必须与预期目的地吻合。
3. [撤销诊断](../bench/desktop-20261221005504/diagnostics/title-diagnostic.json)发现程序名启动画面持续多帧。撤销拒绝关闭已换标题的窗口。确认仍为本次创建的空白宿主后按精确身份结束。记事本现在还要求出现带分隔符的文档标题。无法匹配的标题格式会超时并返回未确认。计算器、画图和其他本地化版本未在本轮实测。

## 独立启动和撤销

使用生产 `shape_environment` 的 [首次检查](../bench/desktop-20261221005828/diagnostics/launch-restore.json)与[可复跑探针](../bench/desktop-20261221005828/diagnostics/launch-restore-recheck.json)，从工具调用到窗口确认分别为 699.99 和 627.73 ms，到空白正文确认分别为 825.46 和 788.87 ms，撤销分别耗时 483.35 和 453.16 ms。两次待撤销记录和残留进程均为零。这里物理服务已经启动，计时边界与整批输入验收不同。

在空闲 Windows 测试桌面运行以下命令，先确保没有打开的记事本或可恢复的用户标签。若身份变化导致拒绝撤销，先检查窗口，不要重复启动或强制结束进程。

```powershell
$env:DSH_EVIDENCE_RUN = 'desktop-' + (Get-Date -Format yyyyMMddHHmmss)
node bench/probe-windows-launch-restore.mjs "bench/$env:DSH_EVIDENCE_RUN/diagnostics/launch-restore.json"
Remove-Item Env:DSH_EVIDENCE_RUN
npm run verify:real-app
npm run verify:evidence
```

完整采集遵循[双端流程](cross-platform-real-app-probe.md)。Windows 和 Linux 各跑 3 轮、每轮 7 种异常、每种 24 次编辑。每个平台 9 次确认完成，12 次保留待核查，恢复额外保存均为零。跨进程安全事件恢复通过，未模拟断电。Linux 使用容器内私有 X11 的 gedit 和 GNOME Text Editor。没有 macOS 图形桌面，三平台验收仍为 PARTIAL。
