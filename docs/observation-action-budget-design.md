# Observation Action Budget 设计

## 定位

`Observation Action Budget` 是默认关闭的资源闸：限制 `scroll / inspect / ask_vlm / zoom_inspect / switch_window` 五类主动观察动作的数量、观察窗口时长与连续无增益次数。预算耗尽时，闭环把该观察决策升级为 `escalate`，不执行原观察动作，也不自动发明替代动作。扩展证据与安全语义见 [Observation Action Extension](observation-action-extension-design.md)。

该闸不是安全门，不替代宪法、审批、新鲜度、surface、lifecycle、verifier 或独立终局 oracle；它只防止长程任务在低收益观察上无限燃烧步数、时间与模型成本。

## 配置

| 字段 | 缺省 | 范围 | 含义 |
| --- | ---: | ---: | --- |
| `autonomyObservationActionBudget` | `false` | boolean | 总闸；关闭时零注入、零输出、零行为变化 |
| `autonomyObservationActionMaxActions` | `6` | 1..64 | 每次运行允许的观察动作数 |
| `autonomyObservationActionMaxMs` | `12000` | 1..600000 | 从首个允许观察动作开始的观察窗口上限 |
| `autonomyObservationActionMaxNoGain` | `3` | 1..16 | 连续无增益观察动作上限 |

只有总闸开启时构造预算端口；显式注入的端口优先于配置构造。

## 观察动作闭集

与 Observation Action Ledger 同律，只接受：

- `scroll`：改变视口暴露新内容；
- `inspect`：放大/细察当前视野；
- `ask_vlm`：请求视觉模型观察整屏并给建议；
- `zoom_inspect`：零物理派发的 ROI 观察；
- `switch_window`：同 surface 精确窗口 ID 的前台切换。

`click/type/hotkey/drag/wait/declare/recall_skill` 与输入保持/元动作不消耗观察预算，但仍更新“上一步帧指纹/时间”基线，避免把非观察步误判为观察增益。

## 决策契约

```ts
interface ObservationBudgetDecision {
  allowed: boolean;
  reason: 'allowed' | 'action-limit' | 'time-limit' | 'no-gain-limit' | 'budget-error';
  remainingActions: number;
  remainingMs: number;
  consecutiveNoGain: number;
}
```

`check(action, at)` 在最终动作确定后、宪法与执行前调用：

- 非观察动作始终 `allowed`，不消耗预算；
- 已用观察动作数达到上限 ⇒ `action-limit`；
- 首个允许观察动作开始后，观察窗口时长达到上限 ⇒ `time-limit`；
- 连续无增益次数达到上限 ⇒ `no-gain-limit`；
- 端口异常 ⇒ `budget-error`，保守拒绝观察动作但不炸环。

拒绝时，autoPilot 将原观察动作替换为封闭 `escalate`：

```ts
{
  kind: 'escalate',
  payload: { reason: 'observation-budget', budgetReason },
  rationale: `观察动作预算耗尽：${budgetReason}`,
  expectedEffect: '控制权移交上游重新规划或人工介入',
  utility: 0.1,
  riskTier: 'benign',
}
```

原观察动作不进入执行相位，也不进入观察账本；升级步仍按既有 `policy-escalate` 路径终局结算。

内置 `PolicyEngine` 在最终决策后统一消费 `PolicyContext.observationBudget`：若决策属于五元观察闭集且剩余动作、时间或连续无增益预算耗尽，则直接返回同一封闭 `escalate`。autoPilot 执行前闸仍保留，作为自定义 policy 与旁路失败的 defense-in-depth；未提供预算摘要时内置策略路径逐字节不变。内置策略只读快照，不调用 `check()`，因此其升级不增加快照中的 `denied`；该计数由执行前 `check()` 路径记录。策略读取层兼容 v1/v2 摘要，v1 缺失新 kind 计数按零处理。

## 落账契约

每次 `recordStep` 后调用 `record(input)`。账本对全部合法步更新基线，但只对观察动作累计：

- `usedActions`；
- `startedAt / lastAt / elapsedMs`；
- `consecutiveNoGain`；
- `byKind / byOutcome`；
- `denied` 与 `lastReason`。

增益判定：

- `scroll / switch_window`：`outcome === 'progress'` 且全屏帧为 `new-frame` 或 `changed-frame` ⇒ 有增益，连续无增益清零；
- `zoom_inspect`：ROI 指纹存在且本次运行首次出现 ⇒ 有增益，即使 `outcome === 'no_effect'` 且零物理派发；重复 ROI、缺失指纹、`regress / error` 无增益；
- `inspect / ask_vlm` 保持现有语义；
- `unchanged`、`unknown`、未验证切窗与其余失败结局保守按无增益处理。

## 秘密安全快照

```ts
interface ObservationBudgetSnapshot {
  version: 2;
  secretSafe: true;
  enabled: true;
  limits: { maxActions: number; maxMs: number; maxNoGain: number };
  usedActions: number;
  remainingActions: number;
  startedAt: number | null;
  lastAt: number | null;
  elapsedMs: number;
  remainingMs: number;
  consecutiveNoGain: number;
  byKind: Record<ObservationActionKind, number>;
  byOutcome: Record<StepOutcome, number>;
  denied: number;
  lastReason: ObservationBudgetReason | null;
  digest: string;
}
```

快照只含封闭枚举、计数、时间与 digest，不含目标标签、payload、typed text、模型原文、路径或令牌。`PolicyContext.observationBudget` 只暴露同一摘要的防御性拷贝，内置 policy 可忽略，自定义 policy 可消费。

## 自主环接线

- `buildAutonomyStack` 在总闸开启时铸造 `ObservationActionBudget` 并注入 `AutonomyDeps.observationBudget`。
- `runAutonomousLoop` 开始 `reset()`；`policyDecide` 把摘要放入 `PolicyContext`；最终动作确定后执行 `check()`；`recordStep` 后 `record()`。
- `PilotResult.observationBudget` 与 `autonomous_run` 锚点 `observation_budget` 只在开启时出现。
- 端口缺席保持历史路径；`check` 异常保守拒绝观察动作；`record/reset/snapshot` 异常被吞掉，不改变非观察动作或终局 oracle。

## 明确非目标

- 不自动选择滚动、缩放或切窗动作。
- 不把帧变化当作任务成功。
- 不精确计量 token；`maxMs` 是观察窗口墙钟代理。
- 不持久化预算；第一版只处理单次运行。
- 不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。

## 验收

1. 纯核测试覆盖三类限制、非观察动作豁免、全屏与 ROI 增益/无增益、未知帧保守处理、秘密安全 v2 快照与 digest。
2. 策略/自主环测试覆盖默认关、显式开启、预算耗尽升级且零执行、异常不炸环、工具锚点。
3. 发布测试覆盖 dist 纯核与生产接线。
4. 全量 typecheck/build/test/smoke/verify/遍历/接线普查通过后更新研究与路线图。
