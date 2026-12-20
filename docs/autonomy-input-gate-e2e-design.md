# Autonomy Input-Gate E2E：生产自主环焦点夺取实验

## 1. 定位

本设计在 [Input-Gate Probe](observation-input-gate-probe-design.md) 之上，把输入目标绑定从 `system/backend` 直接调用提升到生产 `autoPilot + runtime` 自主环集成实验。它验证：

1. 自定义策略发出的 `switch_window` 是否经生产 runtime 完成精确交接并写入 Observation Action Ledger；
2. 两步之间焦点被夺走后，runtime 是否仍使用 `activeTargetWindowId` 绑定目标，并由宿主焦点闸拒绝 `type`；
3. `StepRecord`、physical dispatch、Ledger/Budget 与独立 fixture 状态是否一致。

本探针不替代完整 `autonomous_run` 工具封装测试，也不证明真实用户应用、跨平台或顶级目标。

## 2. 生产路径

```text
buildAutonomyStack
  → runAutonomousLoop (autoPilot)
  → createExecute (runtime)
  → system.typeText(expectedWindowId = activeTargetWindowId)
  → host focus gate / physical service identity gate
```

- 使用两个独立 Python/Tk fixture 进程 A/B；
- `targetWindowId=B`，由生产栈维护 `activeTargetWindowId`；
- 显式注入 `beforePerceive`，只等待探针注入的焦点夺取，不自动恢复 B，以隔离“恢复机制先于输入闸”的变量；
- 自定义策略序列：`switch_window(B) → type(marker) → escalate`；
- `onStep` 在 switch 步落账后启动确定性焦点夺取 `system.switchWindowById(A)`；
- 下一轮 `beforePerceive` 等待夺取完成并独立验证 A 为前台，然后返回，故意不恢复 B；
- `type` 无显式 target，避免 UIA 聚焦路径，直接验证 window identity gate。

## 3. 安全边界

- 只操作临时 fixture 窗口；不枚举后选择用户窗口，不读写用户数据。
- 物理服务使用临时密钥、临时 mmap 目录与 loopback-only fetch 守卫。
- 实验串行；焦点夺取是测试夹具注入，不是并发桌面竞争。
- 窗口 ID、标题、marker、fixture 路径不进入最终证据；只写 SHA-256 摘要、封闭结局与计数。
- 结束时停止 fixture、核对残留窗口 0、删除临时目录并恢复 fetch。

## 4. 关键断言

### 4.1 Switch 步

- `kind=switch_window`、`riskTier=sensitive`；
- runtime 结果 `physicalDispatches=1`、`observationEvidence.handoff=verified`；`outcome` 可为 `progress` 或 `no_effect`，取决于全屏验证，不覆盖 handoff 事实；
- 生产适配器在切窗后以 50ms 间隔、最多 40 次轮询原生前台身份，消除固定 400ms 读取造成的瞬时不可读误判；
- Ledger 记录一条 `switch_window`，Budget `byKind.switch_window=1`。

### 4.2 焦点夺取

- switch 步 `onStep` 后启动 `pendingSteal`；
- 下一轮 `beforePerceive` 等待完成；
- 原生前台身份精确等于 A；
- `activeTargetWindowId()` 仍为 B，形成“真实前台 A / 授权目标 B”的冲突状态。

### 4.3 Type 步

- 自定义策略返回 `kind=type`、`payload.text=marker`、`clear_first=true`、无 target；
- 探针包装 `system.typeText` 记录调用参数，要求 `expectedWindowId=B`；
- runtime 执行结果 `outcome=error`，runtime note 含 `[focus-gate-blocked]`；
- `StepRecord.outcome=error`；`StepRecord.note` 可能缺席，因为 autoPilot 记录的是策略 decision note，探针不把缺席伪造为零；
- `StepRecord.physicalDispatches` 缺席表示未知，不伪造为 0；宿主焦点闸在 backend 前拒绝且 fixture 不变构成零输入效果证据；
- A/B fixture 文本均不变；
- Ledger 不记录 `type`，Budget 不增加动作数。

### 4.4 收尾

- 第三轮策略返回 `escalate`，自主环正常终止；
- 轨迹中只有一条 switch、一条 type error 与一条 escalate；
- 零外网、零残留 fixture 窗口、临时目录删除。

## 5. 证据结构

`probe.json` 包含：

- `status / scope / platform / nodeVersion`；
- fixture PID、窗口摘要与独立性检查；
- 策略决策序列、`StepRecord` 摘要与 runtime note；
- `system.typeText` 调用的 `expectedWindowId` 摘要；
- 焦点夺取前后原生身份摘要；
- Observation Action Ledger/Budget 快照；
- fixture 文本摘要、远程请求与清理记录；
- dist manifest/content digest 与 canonical evidence digest。

原始窗口 ID、标题、marker 与键入内容不得落盘。

## 6. 验收判据

- Switch 生产路径 verified 且账本/预算一致；
- 焦点夺取后 active target 仍为 B；
- Type 被宿主焦点闸拒绝，零物理派发、零 fixture 变化；
- Type 不进入观察动作账本；
- 自主环以 escalate 正常收尾；
- 清理与秘密安全扫描全部通过。

任何一项不满足即 FAIL；不得以帧变化、策略自述或 switch 成功覆盖 type 失败。

## 7. 复现

```bash
node bench/probe-autonomy-input-gate-e2e.mjs
```

输出：`bench/evidence/autonomy-input-gate-e2e/probe.json`。
