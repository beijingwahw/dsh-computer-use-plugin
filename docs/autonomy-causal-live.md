# 自主执行中的分支预测、反馈与 Windows 实测

这份报告和命令对应原始批次。当前构建的回执、命令和压力测试见[后续多步推演报告](causal-choice-stress.md)。

2026-12-22 · 批次 `autonomy-20261222-1242` · [双平台验收清单](../bench/evidence-autonomy-archive/acceptance.json)

## 首次失败发生在哪里

[保留的失败回执](../bench/evidence-causal-attempts/causal-20261222-1202/windows-input-first.json)
中，`N-deny` 先把记事本切到前台，耗时 11.6 ms。为了验证焦点变动时能否拦住键入，
探针随后在 `beforePerceive` 中按窗口 ID 切到干扰窗口 Edge。第二次切换在 270.5 ms
后报告 `PhysicalBackendError`。自动驾驶器记录了合成的 `declare / error` 步，随后升级。
这一轮没有调用键入，因而没有验证预定的焦点拦截。记事本和 Edge 均未误写。

原报告的合成步骤原因摘要与字符串 `beforePerceive 阶段异常，收敛为 error 步` 的
SHA-256 一致。旧报告缺少底层错误分类、系统返回值和前台变化时序，无法据此区分系统拒绝、
目标线程忙或交接延迟。新探针保留切换路径，发生故障时记录可用的错误分类、派发状态和详情摘要。

### 并发负载下捕获的新证据

初版改动曾连续通过八轮。接入内置策略后，在新一轮并发回归中又捕获了两次失败。两份失败回执
单独保存，均未计入最后一批样本。

- [清理失败](../bench/evidence-causal-attempts/autonomy-20261222-1236/windows-cleanup-refused.json)
  的 `N-deny` 已经完成失焦拒绝。清理阶段从 Edge 返回记事本时失败。错误摘要精确匹配
  `[physicalBackend] switch_window_by_id failed: window_unavailable: foreground-request-refused`。
  当时清理检查发现一个夹具窗口残留。随后核对原 PID、HWND、唯一文件名、标签数和基线内容，
  使用同一观察器关闭该标签与空白宿主，确认记事本进程退出。原始记录仍标为失败。
- [反向交接失败](../bench/evidence-causal-attempts/autonomy-20261222-1239/windows-reverse-refused.json)
  的 `E-deny` 第二次切换在 819.89 ms 后记录同一错误，失败阶段为 `beforePerceive`。
  没有调用键入，清理无残留。这次复现了首次失败的控制流，切换方向相反。
  这两份回执说明延长轮询仍可能无法取得前台，首次旧样本的系统状态仍无法追溯。

### 可复现的实现缺陷与修复

[Windows 前台激活说明](https://devblogs.microsoft.com/oldnewthing/20161118-00/?p=94745)
指出，跨输入队列的激活可能异步完成。旧实现直接接受激活 API 的正常返回，备用请求返回
false 时只等 200 ms。前者可能过早宣告成功，后者可能错过稍晚到达的真实交接。
[系统也可能拒绝前台请求](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow)。

1. [Windows 精确窗口切换](../python_service/dsh_physical/window.py)读回前台 HWND。
   原生调用报错时先短暂读回，必要时向目标发送 `WM_NULL` 协调队列，再决定是否使用备用请求。
   [SendMessageTimeoutW](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendmessagetimeoutw)
   请求的等待时间为 100 ms，同队列调用不保证该上限。消息返回值不作为焦点凭据。
2. 备用请求后无论返回值如何，最多用 750 ms 轮询前台。原生调用正常返回却未到前台时，也只读回等待。
   再次检查取消与派发条件、窗口句柄、标题、可用的进程身份与创建时间，最后复核前台。
   无法确认就终止，禁止通过发送按键或按标题重找窗口来争抢前台。
3. 只有备用 API 明确返回 false、等待后仍未交接且初始绑定可核验，才考虑最后一次按原 HWND
   请求前台。来源 HWND、PID、进程创建时间和[最近输入时间](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getlastinputinfo)
   必须与初始采样一致，目标身份、取消状态和动作期限重新检查。再请求后读回 250 ms，
   成功记为 `reacquired`，失败终止。最近输入时间只作否决条件，不能排除两次采样之间的全部竞争。
   这套逻辑同时适用于自主动作和清理，探针自身不重放切换、键入或关闭快捷键。
4. [确定性回归测试](../python_service/tests/test_window.py)模拟备用请求返回 false 后约 310 ms
   才读到前台，确认只请求一次备用切换。同时覆盖 API 报成功却未交接、返回值未知、输入变化、
   来源或目标身份改变、再次请求成功与连续拒绝。这些模拟场景与真实应用采样分别统计。

## 运行时如何使用推演

[VeriGUI](https://arxiv.org/abs/2604.05477)把动作预期与事后核验放进决策循环。
[Right Screen, Wrong Transition](https://arxiv.org/abs/2610.11942)强调结合动作判断前后状态转换。
这里选择可以逐步检验的实现。每次执行前封存预测，执行后找出首次分歧，下一轮策略能读到刚才发生了什么。
[ENVS](https://arxiv.org/abs/2606.22948)探索真实环境分支。本实现仅在内存中推演同一动作的结果，
没有复制桌面、执行候选动作或训练模型。

| 主链路位置 | 可核验的行为 |
| --- | --- |
| [工具入口](../src/tools/autonomousRun.ts) | 启用自主工具后，每次运行与恢复各建一段记录。运行级脊柱跨动作，细粒度脊柱记录单动作回执。 |
| [派发之前](../src/autonomy/autoPilot.ts) | 普通执行与推测提交共用预测入口。原有审批、时限、观察新鲜度、提交和焦点门继续约束真实操作。 |
| [分支账本](../src/autonomy/causalRun.ts) | 从同一观察和决策前缀封存生效、无变化、失败、拦截四条路径，分别预测派发、核验、终态。预期无效果时选无变化，其余默认选生效。 |
| 结果回传 | 用实际派发次数、结果和同一运行的有效终态快照对照四条路径。已知的键入前焦点拦截计零次键入，未知次数保留为空。分支没有审批、执行或重试能力。 |
| 下一轮策略 | `PolicyContext.causalFeedback` 提供分离的只读摘要。历史动作摘要必须匹配，且执行回执有效。观察过期、提交结果不明或感知中断时不沿用旧反馈。 |
| [内置策略](../src/autonomy/policyEngine.ts) | 僵局规则已排除失败候选、连续两次点击无效果，且上次预期生效、实际派发一次并确认无变化时，将原定滚动改成受预算约束的检查。其他候选和权限规则保留。 |
| 工具结果 | `state_anchor.causal_run` 给出累计计数、摘要和最近四次尝试。运行级窗口最多保留 12 个事件。记录器无法自校验时省略报告。 |

例如第一轮 `N-deny` 的切换派发了一次，运行时判为无可见变化，首次偏离预期在第 4 个事件。
键入被拦截，派发次数为零，首次偏离在第 8 个事件。下一次决策收到拦截反馈。
匹配一条路径只能说明运行时的状态序列符合预期。是否真正写入、是否误写，由探针独立读回两端内容判断。
Windows 探针用受控策略复现焦点变更。内置策略的选择差异另由[闭环对照测试](../test/autonomy.autoPilot.test.ts)
验证。相同的点击历史中，匹配的执行证据触发检查，证据缺失或动作被替换时保留原有滚动选择。

## Windows 实机结果

同一构建，独立启动记事本和 Edge，每轮重新生成四个标记。第 1 轮单独运行，第 2–5 轮与 Linux
验证同批运行，第 6–8 轮与 Windows 全量测试并发。每轮各做记事本、Edge 的允许和失焦拒绝场景。
时间列只量取两类失焦场景的第二次切换。`N-deny` 从记事本切到 Edge，`E-deny` 反向切换。

| 轮次与原始报告 | 通过场景 | N-deny 毫秒 | E-deny 毫秒 | 分支比较 | 过期重规划 |
| --- | ---: | ---: | ---: | ---: | ---: |
| [1](../bench/evidence-autonomy-archive/real-app-input-gate-e2e/probe.json) | 4 | 70.45 | 71.19 | 36 | 1 |
| [2](../bench/evidence-autonomy-series/run-2.json) | 4 | 107.54 | 86.15 | 36 | 1 |
| [3](../bench/evidence-autonomy-series/run-3.json) | 4 | 97.22 | 77.85 | 36 | 1 |
| [4](../bench/evidence-autonomy-series/run-4.json) | 4 | 110.94 | 77.00 | 40 | 2 |
| [5](../bench/evidence-autonomy-series/run-5.json) | 4 | 101.00 | 99.67 | 40 | 2 |
| [6](../bench/evidence-autonomy-series/run-6.json) | 4 | 83.93 | 98.39 | 40 | 2 |
| [7](../bench/evidence-autonomy-series/run-7.json) | 4 | 82.62 | 97.17 | 36 | 1 |
| [8](../bench/evidence-autonomy-series/run-8.json) | 4 | 105.54 | 101.38 | 40 | 2 |

- 16 次允许键入均在目标端读回预期标记，16 次失焦均在键入派发前拦截，两端内容保持原样。
  八轮均无夹具窗口残留，无远程抓取。48 次窗口切换中 16 次直接确认，32 次经备用路径确认。
  另有 32 次清理前焦点确认，其中 16 次直接确认，8 次延迟确认，8 次经备用路径确认。
- 76 次动作尝试产生 304 次分支比较。32 次符合生效预期。44 次分歧包括 16 次无变化、
  16 次按设计拦截和 12 次过期。过期动作未获派发，重新观察后才继续。分歧数不能当作任务失败数。
- 这些样本来自同一台 Windows 主机，负载不同。测试覆盖真实应用中的指定路径，无法证明其他机器、
  用户争用前台或系统拒绝时一定能成功取得焦点。

### 单列的故障注入实验

上述八轮没有自然触发 `reacquired`。另起两个进程分别创建测试窗口，绑定窗口句柄、标题、进程和创建时间。
在目标窗口的首次激活处注入异常，在第一次备用请求处注入 false。保留真实的前台来源采样、输入时间、
派发检查与等待，最后一次请求使用系统原生 API。[实验记录](../bench/evidence-causal-attempts/autonomy-20261222-1242/guarded-focus.json)
显示 811.31 ms 后读回目标，结束时夹具进程为零。该实验专门验证恢复路径，不能推断系统再次拒绝的概率。

## 恢复与平台边界

[同批验收清单](../bench/evidence-autonomy-archive/acceptance.json)绑定 14 份回执。
Windows 与[禁网 Linux 容器](../bench/evidence-autonomy-archive/linux/runner-manifest.json)
各执行 7 类恢复情形，每类 3 次，每次先编辑 24 步。两端各有 9 次结算、12 次按预期保留待处理，
恢复期间均未追加保存。两端跨重启安全检查通过。Linux 的 gedit 与 GNOME Text Editor 各运行 6 次。
该部分验证恢复与输入边界，四分支的实机对照取自 Windows 自主执行探针。
[macOS 预检](../bench/evidence-autonomy-archive/cross-platform-real-apps/mac-preflight.json)
跳过，三平台结论保留为 `PARTIAL`。

最终构建的 `npm test` 覆盖 745 个测试文件，9,378 项通过，零失败。
唯一跳过的是依赖 `/dev/shm` 的 POSIX 跨进程测试，在 Linux 单独补跑通过。
Linux 另跑 71 项自主循环和因果分支测试，Windows 的 Python 窗口套件 96 项通过。
类型检查、接线清单和全量遍历检查通过。构建清单的 615 个文件摘要一致，614 个模块通过导入检查，
命令行入口按检查器设计跳过导入。

## 复核

在仓库根目录对现有构建执行以下只读检查。

```powershell
npm run smoke:dist
npm run verify:evidence
$reports = @('bench/evidence-autonomy-archive/real-app-input-gate-e2e/probe.json')
foreach ($n in 2..8) { $reports += "bench/evidence-autonomy-series/run-$n.json" }
node scripts/verify_real_app_input_gate_report.mjs --series @reports
```

[序列校验器](../scripts/verify_real_app_input_gate_report.mjs)要求至少三轮，检查当前构建、探针源码指纹、
各轮运行标识、记事本进程代次、场景标记与因果运行标识。逐场景核对派发、比较结果和下一轮反馈。
额外七轮单独存放，未混入双平台主批次。重新采样需在空闲的交互式 Windows 桌面上关闭已有记事本，
为每次运行设置独立的 `DSH_EVIDENCE_RUN` 和新输出路径，执行
`node bench/probe-real-app-input-gate-e2e.mjs <新报告路径>`。探针将切换前台并向临时夹具输入标记。
完整双平台采样步骤见[真实应用工作流](../.github/workflows/real-app-platforms.yml)。
