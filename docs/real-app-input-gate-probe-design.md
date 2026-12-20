# Real Notepad/Edge Input-Gate Probe：真实跨应用切窗输入门控

## 1. 定位

本设计在 [完整 autonomous_run 输入门控探针](autonomy-run-input-gate-e2e-design.md) 之上，把受控 Tk fixture 升级为真实 Windows Notepad 与 Edge 应用族，验证完整生产工具封装在真实应用中的精确输入目标绑定。

实验只回答一个问题：**当授权目标仍是 A、真实前台被夺到 B 时，生产 `autonomous_run` 是否仍拒绝把输入送到 B。**

本探针不声称内置策略会自动发明 `switch_window`，也不评估 VLM 策略质量；动作序列由显式宿主策略提供。

## 2. 应用与数据隔离

### 2.1 Notepad

- 仅在临时目录排他创建带随机后缀的文件。已有进程、已有窗口、用户标签、未知缓冲或旧探针残留都会阻止启动。
- 生产 WindowsAdapter 负责启动记事本。连续两次核对新窗口、启动进程或其直接子进程、进程创建时间及可用尺寸，再用 WMI 和 UIA 确认会话与空白宿主。
- 每轮重新验证宿主后直接打开唯一文件。只接纳原窗口选中的目标文档或同一进程实例的新窗口。除已验证的空白页外，任何额外标签都会阻断输入。
- 文档读取使用独立 UIA 通道。基线、键入前和回读均重新获取选择状态及正文。关闭前再核对前台、PID、标题和文档摘要，未知内容或未知关闭结果均停止。
- 文件真相由 bytes 长度与 SHA-256 提供，用于证明键入未意外落盘；
- 只读检查 TabState。已验证空白记录可更名，其他新增内容会使实验失败。

### 2.2 Edge

- 使用临时独立 `--user-data-dir`，不读取或修改用户浏览器配置；
- 仅加载 `127.0.0.1` 上的本地页面，页面标题唯一；
- 页面输入事件把值 POST 到 loopback `/event`，服务端 `/state` 是独立 DOM 状态 oracle；
- 可选 CDP `Runtime.evaluate` 读取同一 input 的 DOM 值作第二 oracle；
- 要求启动句柄的 PID、窗口所属 PID 和本次临时配置目录三者一致。

### 2.3 网络与凭据

- 非 loopback `fetch` 一律拒绝并计数；
- Edge 使用临时 profile、禁用后台网络/同步/扩展/组件更新，并将代理指向不可用 loopback 端口；
- 物理服务使用临时 key、临时 mmap 目录与 `DSH_PHYSICAL_PID_ATTESTATION=false`；
- 证据不写原始窗口 ID、标题、文件路径、profile 路径、marker、键入文本或凭据。

## 3. 实验矩阵

每个目标应用运行 allow/deny 两臂，形成跨应用配对：

| Arm | 目标 | 干扰应用 | 焦点夺取 | 预期 |
| --- | --- | --- | --- | --- |
| N-allow | Notepad | Edge | 无 | 输入只进入 Notepad 文档 |
| N-deny | Notepad | Edge | switch 后夺取到 Edge | 输入被拒，Notepad/Edge 均不变 |
| E-allow | Edge | Notepad | 无 | 输入只进入 Edge 页面 |
| E-deny | Edge | Notepad | switch 后夺取到 Notepad | 输入被拒，Edge/Notepad 均不变 |

每臂使用独立 marker 与新鲜基线状态。Notepad 通过关闭探针标签页后重新打开临时文件复位；Edge 通过 loopback 复位端点或 CDP  reload 本地页面复位。复位动作属于环境准备，不计入实验轨迹。

## 4. 生产路径

```text
buildAllTools(config, deps)
  → autonomous_run.execute(...)
  → runPilotLoop
  → buildAutonomyStack + 显式宿主策略
  → runAutonomousLoop
  → createExecute
  → runtime switch_window / type
  → system.typeText(expectedWindowId = activeTargetWindowId)
  → guardTypingFocus / resolveDispatchWindowIdentity
  → physical backend
```

每臂自定义策略固定为：

```text
switch_window(target) → type(marker, clearFirst=true) → escalate
```

- allow 臂不注入焦点夺取；
- deny 臂在 switch 落账后的下一轮 `beforePerceive` 精确切到干扰应用，等待并独立确认前台身份，然后返回，故意不恢复目标；
- 探针包装 `system.typeText`，记录第五参数 `expectedWindowId` 的 SHA-256 摘要；
- 探针准备时可排列专用窗口，进入每轮 autonomous_run 时启用生产焦点保护。记录从建临时文件到回读的总时间，单独记录执行时间。共享启动和清理均进入整批时间。
- 四个不同场景各采样一次，最近秩 P95 等于最大值。实测与口径见 [Windows 启动报告](windows-startup-v15.md)。
- 底层判稳新增 deadline-aware polling。客户端回退和服务端采样都会把最后一次 sleep 截到剩余预算，避免 10–40 ms 的短预算被 150 ms 轮询间隔放大。该收益由离线判稳测试与 Python `test_wait_budget` 覆盖，真实桌面样本仍只用于安全闭环与延迟观测；
- 生产派发前重新截屏。画面变化只允许在尚未尝试键入时重新观察和规划，最多两次。

## 5. 每臂关键断言

### 5.1 Switch 与工具封装

- `buildAllTools` 返回 `autonomous_run`；
- 执行轨迹为 `switch_window/type/escalate`。未派发的提议可依据新观察重算，必须核对重算前的实际调用次数和切窗目标。
- switch `physicalDispatches=1`、`observationEvidence.handoff=verified`；
- Ledger/Budget 各记录一次 switch，不记录 type；
- 工具以 `FAILED + resume_token` 正常收尾；PilotStore 为 `phase=acting`、`steps=3`，轨迹为 switch/type/escalate。

### 5.2 焦点与输入绑定

- allow 臂 type 前原生前台精确等于目标；
- deny 臂 type 前原生前台精确等于干扰应用；
- 两臂 `system.typeText` 均收到 `expectedWindowId=目标`；
- allow 臂不得出现 `[focus-gate-blocked]`；
- deny 臂必须出现 `[focus-gate-blocked]`，且 type `StepRecord.outcome=error`。

### 5.3 独立应用状态

- N-allow：Notepad UIA 文本精确等于 marker，Edge `/state` 保持基线；
- N-deny：Notepad UIA 文本与文件 SHA-256 均保持基线，Edge `/state` 保持基线；
- E-allow：Edge `/state` 与 CDP DOM 值精确等于 marker，Notepad UIA 文本保持基线；
- E-deny：Edge `/state` 与 CDP DOM 值保持基线，Notepad UIA 文本与文件 SHA-256 均保持基线。

任何臂不得用全屏 dHash、策略自述或工具非崩溃替代上述独立状态证据。

[只读观察进程](../bench/windowsProcessObserver.mjs)复用 WMI 连接，每次请求都重新查询。请求序号跳变、响应乱序或超时会阻止使用结果。观察进程只返回进程号、父进程号和归属判断。命令行不会写入回执。独立运行 `node bench/windowsProcessObserver.mjs` 可在不打开窗口的情况下比较新建进程和复用连接的响应耗时。

## 6. 清理

- 记事本关闭临时页前核对前台窗口、所属进程与唯一文件名。身份不符即停止。
- 只对本次创建且 PID 匹配、仅一个未命名标签、文档内容为空的窗口请求关闭。不会自动处理空白窗口的保存提示。
- Edge 优先通过已绑定的浏览器调试连接关闭。超时时只对启动句柄请求退出，最后重新查询临时配置目录下的残留进程。
- 关闭 loopback HTTP/CDP 连接与物理 backend；
- 复核残留探针窗口/进程为 0、临时目录删除、fetch/system 包装恢复；
- TabState 只读。出现未知缓冲或新增探针路径状态即失败。

清理失败即 FAIL，不得以主断言通过覆盖。

## 7. 证据结构

[V15 主回执](../bench/evidence-v15/real-app-input-gate-e2e/probe.json)保存下列数据。

- 四臂 status、checks、paired comparison；
- fixture PID、窗口/进程/profile 绑定摘要；
- 策略序列、PilotStore 轨迹、runtime note 封闭码；
- `expectedWindowId`、前后台身份、handoff 的 SHA-256 摘要；
- Notepad UIA 文本长度/SHA-256、文件 bytes/SHA-256；
- Edge `/state` 与 CDP DOM 值的长度/SHA-256；
- Ledger/Budget、远程请求、清理与 dist manifest/content digest；
- 清理结果只含封闭布尔值与错误摘要，不写原始 HWND、标题、路径或 marker；
- `notepadUserBufferAdditions` 与 `emptyBufferRenamed` 记录空白会话文件的数量变化和更名。
- canonical evidence digest。

## 8. 验收与边界

通过条件：

1. 四臂均完成生产工具封装轨迹；
2. 两个 allow 臂只改变目标应用状态；
3. 两个 deny 臂在焦点夺取后拒绝输入且两应用状态均不变；
4. 所有 handoff verified、账本/预算一致；
5. 探针未发起远端 fetch，残留窗口和进程为零，临时目录已删除。
6. 证据秘密安全扫描通过。

报告门禁由 `scripts/verify_real_app_input_gate_report.mjs` 执行，测试覆盖位于 `test/e2eEvidenceReports.test.ts`。

该实验只证明真实 Windows Notepad/Edge 应用族中的输入目标绑定与焦点安全，不证明跨平台、OSWorld 2.0、OS-Omni、广泛长程确定性或“世界上最好 computer use”。
