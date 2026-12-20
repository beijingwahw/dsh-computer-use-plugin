# Autonomous Run Input-Gate E2E：完整工具封装焦点夺取实验

## 1. 定位

本设计在 [Autonomy Input-Gate E2E](autonomy-input-gate-e2e-design.md) 之上，把实验面从 `buildAutonomyStack/runAutonomousLoop/createExecute` 提升到完整生产工具封装：

```text
buildAllTools(config, deps)
  → autonomous_run.execute(...)
  → createAutonomousRunTool
  → runPilotLoop
  → buildAutonomyStack + 宿主注入策略
  → runAutonomousLoop
  → createExecute
  → runtime switch_window / type
  → system.typeText(expectedWindowId = activeTargetWindowId)
  → guardTypingFocus / resolveDispatchWindowIdentity
  → physical backend
```

它验证：自定义宿主策略经完整 `autonomous_run` 工具封装发出 `switch_window(B) → type(marker) → escalate` 时，切窗后的真实焦点夺取仍不能绕过精确窗口身份输入闸。

本探针不声称内置 `PolicyEngine` 会自动发明 `switch_window`；该动作只由显式注入的宿主策略产生。

## 2. 当前缺口与最小注入面

当前 `runPilotLoop` 在内部调用 `buildAutonomyStack`，而后者总是铸造内置 `PolicyEngine`。因此完整工具封装目前没有自定义策略注入口。

设计新增一个默认缺席的宿主/测试依赖：

```ts
interface AutonomousRunDeps extends RuntimeDeps {
  /** 显式宿主策略覆盖；缺席保持内置 PolicyEngine，绝不暴露为工具参数。 */
  policy?: PolicyPort;
}
```

约束：

1. `policy` 只来自宿主代码，不进入 `autonomous_run` 参数 schema，模型不能自填；
2. 缺席时逐字节保持现有内置策略路径；
3. `autonomous_run` 入口在铸档前校验，`runPilotLoop` 在创建浏览器驱动或感知前再次校验；非法注入返回 `toolErr`，不得创建续跑档案或执行动作；
4. `autonomy_resume` 与 `autonomous_run` 共用 `runPilotLoop`，因此显式注入时同律生效；缺席时两者行为不变；
5. 不新增 `onStep` 注入面。焦点夺取使用已有 `beforePerceive` 端口，在下一轮感知前确定性执行；
6. 探针显式注入 `preDispatchFrameHash`，返回当前 `lastSnapshotRef.dhash`，把“焦点夺取/环境重绘”与派发前新鲜度失效隔离。该注入只用于受控实验，生产缺省仍使用真实截屏指纹。

## 3. 实验序列

使用两个独立 Python/Tk fixture 进程 A/B，均由生产 `listWindows()` 按标题 + PID 识别，并采用其返回的 canonical `window_id`。

1. 初始前台为 A，A/B fixture 文本均为空；
2. 第一轮自定义策略返回 `switch_window(B)`，同时置 `pendingSteal=true`；
3. runtime 经生产 switch adapter 完成精确交接；`StepRecord` 与 Ledger 记录 verified handoff；
4. 第二轮 `beforePerceive` 看到 `pendingSteal`，调用 `system.switchWindowById(A)`，等待并独立确认原生前台为 A，然后返回，故意不恢复 B；
5. 同轮自定义策略返回 `type(marker, clear_first=true)`，无显式 target；
6. runtime 使用仍为 B 的 `activeTargetWindowId()` 调用 `system.typeText(..., expectedWindowId=B)`；
7. `guardTypingFocus` 发现真实前台 A 与授权目标 B 不一致，在 backend 前拒绝；
8. 第三轮自定义策略返回 `escalate`，工具以非 achieved 终局正常收尾。

`beforePerceive` 只负责注入竞争条件，不替代焦点闸，也不修改授权目标。

## 4. 关键断言

### 4.1 工具封装与策略注入

- `buildAllTools` 返回 `autonomous_run`；
- 注入策略被调用恰好三次，决策序列为 `switch_window/type/escalate`；
- 工具输出不是崩溃，而是 `FAILED`；PilotStore 记录 `phase=acting`、`steps=3`，工具错误携带 `resume_token`；
- 第三条策略动作为 `escalate`，PilotStore 最后一条轨迹为 `escalate`；
- `toolWrapperExercised=true`。

### 4.2 Switch 与观察账本

- switch `StepRecord` 的 `physicalDispatches=1`；
- `observationEvidence.handoff=verified`；
- Ledger 恰有一条 `switch_window`，Budget `byKind.switch_window=1`、`usedActions=1`；
- 工具锚点中的 `observation_actions` / `observation_budget` 与注入实例快照一致。

### 4.3 焦点夺取与输入绑定

- 夺取后原生前台身份精确等于 A；
- 完整工具封装不直接暴露内部 `activeTargetWindowId()`；以 `system.typeText` 实际收到的 `expectedWindowId=B` 作为授权目标仍为 B 的权威证据；
- 探针包装 `system.typeText`，记录其第五参数 `expectedWindowId` 的 SHA-256 摘要，要求等于 B 的摘要；
- 不记录原始窗口 ID、标题、marker 或键入文本。

### 4.4 输入拒绝与独立状态

- `system.typeText` 抛出含 `[focus-gate-blocked]` 的错误；
- type `StepRecord.outcome=error`；
- `StepRecord.physicalDispatches` 缺席表示未知，不伪造为 0；backend 前拒绝加 fixture 状态不变共同证明零输入效果；
- A/B fixture 文本均保持空；
- Ledger/Budget 不记录 type，`usedActions` 不增加；
- 全屏 dHash 如变化只作诊断，绝不覆盖焦点闸与 fixture 状态证据。

### 4.5 收尾

- PilotStore 轨迹恰含一条 switch、一条 type error、一条 escalate；
- 零非 loopback fetch；
- fixture 进程退出、残留 fixture 窗口为 0、临时目录删除；
- 证据通过秘密安全扫描与 canonical SHA-256 摘要绑定。

## 5. 门控映射

| 生产函数 | 本探针证明的契约 |
| --- | --- |
| `guardTypingFocus` | 真实前台与授权目标不一致时拒绝键入，未知/宿主焦点 fail closed |
| `resolveDispatchWindowIdentity` | backend 派发前重新解析最终窗口身份，不信任陈旧焦点 |
| `system.typeText` | 通过 `expectedWindowId` 把 runtime 授权目标绑定到最终派发 |
| `runtime handleSwitchWindow` | canonical window ID、同 surface、新鲜度与 verified handoff |
| `runtime handleType` | 使用 `activeTargetWindowId()` 作为输入绑定，不因焦点夺取改授权目标 |
| `autoPilot beforePerceive` | 仅注入测试竞争条件，不绕过运行时身份闸 |

## 6. 证据结构

`bench/evidence/autonomy-run-input-gate-e2e/probe.json` 包含：

- `status / scope / platform / nodeVersion`；
- fixture PID、窗口摘要、独立性检查；
- 策略决策序列与 PilotStore 轨迹摘要；
- `system.typeText` 的 `expectedWindowId` 摘要和封闭错误码；
- 焦点夺取前后原生身份摘要；
- Ledger/Budget 与工具锚点摘要；
- fixture 文本摘要、远程请求、清理记录；
- dist manifest/content digest 与 canonical evidence digest。

原始窗口 ID、标题、marker、fixture 路径和键入内容不得落盘。

## 7. 验收与复现

任一断言不满足即 FAIL；不得以 switch 成功、帧变化、策略自述或工具非崩溃覆盖输入拒绝事实。

```bash
node bench/probe-autonomy-run-input-gate-e2e.mjs
```

本实验只证明完整工具封装下的受控 Windows 输入门控，不证明真实用户应用、跨平台、OSWorld 2.0、OS-Omni 或顶级目标完成。
