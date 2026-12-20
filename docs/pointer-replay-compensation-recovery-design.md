# Pointer/Replay Compensation Recovery Anchor Design

## 定位

本设计审计 `click_mouse` / `drag_mouse` 的 deferred Action Lifecycle，以及 `replay_actions` / `replayOneVerified` / `gatedReplayOne` 的输出与补偿事实源。目标是在不改变物理派发、审批结算或默认输出的前提下，决定哪些通道可以安全暴露 `state_anchor.compensation`，哪些必须先补可信 escrow plan 来源。

结论分两层：

1. **pointer 已具备真实补偿 receipt**：`gateByReversibility` 可铸造 escrow plan，deferred finalize 可返回 `compensation`，可以接入脱敏输出锚点。
2. **replay 已补齐可信 escrow plan 来源**：`replayOneLifecycle` 与 `gatedReplayOne` 在 reserve 前经 `gateByReversibility` mint exact plan，planId 贯穿 reserve/settle；只有真实 receipt 才输出补偿锚点，replay 输入不能提供 planId。

## 审计矩阵

| 通道 | 真实 plan 来源 | finalize 返回 receipt | 当前输出面 | 本轮结论 |
| --- | --- | --- | --- | --- |
| `click_mouse` | `gateByReversibility` → `laneGate.escrowPlanId` | 是 | 成功 JSON `state_anchor`；失败 `toolErr.state_anchor`；catch `toolErr` | 可接入 |
| `drag_mouse` | `gateByReversibility` → `laneGate.escrowPlanId` | 是 | 成功 `toolOk.state_anchor`；兑换失败 `toolErr`；catch 旧 `[Error]:` 字符串 | 结构化面可接入；catch 保持旧方言 |
| `replayOneLifecycle` / `replay_actions` | 无 | 否 | 步结果 `line`；宏聚合 `state_anchor` | 不伪造，先补 plan 绑定设计 |
| `replayOneVerified` / `run_skill` | 无 | 否 | 步结果 `line`；技能聚合 `state_anchor` | 不伪造，先补 plan 绑定设计 |
| `gatedReplayOne` / sandbox / actor-skill | 无 | 否 | `GatedReplayResult` 与调用方聚合 | 不伪造，先补 plan 绑定设计 |
| autonomy 直接执行 | 无 | 否 | `ExecOutcome` | 明确不查询补偿 |

## Pointer 接入合同

### 1. 单一事实源

- 继续使用 `laneGate.escrowPlanId` 作为 pointer 的唯一 plan 来源。
- `finalizeLifecycle()` 已保证幂等并返回 `ActionLifecycleFinalization`；锚点只读取该返回值中的 `compensation`，不得再次 finalize、再次触发补偿或重新查询 tracker。
- 只有 `actionSpineCompensationLifecycle === true` 且 receipt 存在时，才调用 `compensationStateAnchor(receipt)`；默认关不增加键。

### 2. 输出位置

| 路径 | 位置 | 默认关 |
| --- | --- | --- |
| click 成功 | 既有 `state_anchor` 末尾追加 `...compensationAnchor` | `{}`，字节形状不变 |
| click 兑换失败 | `toolErr` 第四参 anchor | `{}`，字节形状不变 |
| click catch | `toolErr` 第四参 anchor | `{}`，字节形状不变 |
| drag 成功 | `toolOk` 的 anchor 末尾追加 | `{}`，字节形状不变 |
| drag 兑换失败 | `toolErr` 第四参 anchor | `{}`，字节形状不变 |
| drag catch | 保持 `[Error]: Drag operation failed. ...` | 不注入 JSON，不破坏旧解析 |

`drag` catch 的补偿事实仍由 `ACTION_COMPENSATION` marker 与 tracker 提供；首版不为它改变历史字符串方言。

### 3. 等待语义

pointer 使用 deferred runner，`finalize` 保持同步。本轮锚点读取 finalize 当时的实时 snapshot，不隐式等待；`actionSpineCompensationWaitMs` 仍只用于自动 runner。若未来需要 pointer 有界等待，必须单独把输出路径异步化并证明不改变派发次数与结算时序。

### 4. 状态与秘密边界

- `wait` 表示补偿仍在途，禁止盲重试。
- `retry-allowed` 只表示补偿已验证，必须重新感知后再决定。
- `unverified` / `degraded` / `unknown` 不得当作成功。
- `human-required` 停止自动重试。
- 锚点只含 `plan_id/status/disposition/reason_code` 与可选 `acknowledged_at`；raw token、typed text、URL、OCR、keys、labels、targets、description、异常全文永不进入输出。

## Replay 边界与未来合同

### 当前为何不能接入

`replayOneLifecycle` 与 `gatedReplayOne` 直接构造 deferred lifecycle，没有调用 `gateByReversibility`，也没有 `prepare().escrowPlanId`。危险审批令牌只说明“允许派发”，不等于“已有可执行的补偿预案”。在这种情况下输出 `compensation` 会虚构恢复事实。

可信补法已单独立项并实现：[Replay Escrow Plan Binding 设计](replay-escrow-plan-binding-design.md)。replay 现在在派发前通过 `gateByReversibility` 自行 mint exact plan，并把 planId 贯穿 reserve/settle；绝不接受 replay 输入携带的 planId。

### 已实现的前置条件

replay 输出锚点已在以下条件同时满足时实现：

1. replay 步在派发前从可信路径取得 exact `escrowPlanId` 与 semantics；
2. plan 与当前 step、surface、target hint 绑定，不能借用其他步或历史 plan；
3. reservation denied / pre-dispatch abort 不产生补偿锚点；
4. post-boundary 失败只登记真实 receipt，不重复执行补偿；
5. 默认关保持现有 `line`、宏/技能聚合输出与 journal 行为。

锚点放在机器可读字段，不拼进 `line`：

- `ReplayStepResult` 可选携带 `compensation`；
- `GatedReplayResult` 可选携带 `compensation`；
- `replay_actions` / `run_skill` 只在 halted step 的聚合 `state_anchor` 暴露该步补偿状态，并可附 `compensation_step`；
- sandbox / actor-skill 消费方显式透传，不得从字符串解析。

当前执法方向是 **无 plan → 无 tracker 调用 → 无 compensation 字段 → 输出逐字节不变**；有可信 plan 时只暴露真实 receipt。

## 可证伪测试矩阵

### Pointer

| 用例 | 刺激 | 必须断言 |
| --- | --- | --- |
| click 默认关 | reversibility lane 开、lifecycle 开、compensation lifecycle 关、降级 effect | 无 `state_anchor.compensation`；旧输出形状不变；恰一次派发 |
| click 开启 | 同上但 compensation lifecycle 开、tracker/escrow observer 已装、补偿终局 verified | `plan_id` 等于 `reversibility_lane.escrow_plan`；锚点反映 finalize 当时真实 in-flight snapshot（`disposition=wait`），tracker 随后可观察 verified；token/描述/异常秘密不出现 |
| drag 默认关 | 同 click 的 drag 版本 | 无补偿键；旧输出形状不变；恰一次派发 |
| drag 开启 | 同 click 的 drag 版本 | 补偿锚点与真实 plan 对齐；transport/effect 判决不变 |
| click 边界前失败 | final guard 拒绝或 dispatch 前异常 | 零物理派发；无补偿锚点；attempts 不增加 |
| drag 边界前失败 | 同 click | 同 click |
| click 边界后不确定 | dispatch 已跨边界、验证不可用 | 只 finalize 一次；锚点反映真实 in-flight/terminal snapshot；不重复补偿 |
| drag catch 方言 | dispatch 后抛错 | 仍为 `[Error]: Drag operation failed. ...`；不插入 JSON；marker/tracker 仍如实记录 |
| 重复 finalize | 工具 catch/finally 与 acceptance 同时到达 | settlement 与 compensation receipt 幂等；无第二个 marker |

### Replay 无 plan 执法

| 用例 | 必须断言 |
| --- | --- |
| `replayOneLifecycle` 危险步无 escrow plan | 不调用 tracker；结果无 `compensation`；`line` 与旧路径一致 |
| `gatedReplayOne` 危险步无 escrow plan | 不调用 tracker；`GatedReplayResult` 无 `compensation`；journal 状态与审批结算不变 |
| `replay_actions` / `run_skill` 无 plan | 聚合 `state_anchor` 无补偿键；不因配置开启而虚构恢复事实 |
| 非危险 replay 步 | 无 plan、无 receipt、无锚点；不查询 tracker |
| 未来 plan 接线缺失 | 源级金丝雀要求 replay lifecycle 必须显式声明 plan 来源后才允许新增输出锚点 |

## 验收标准

- pointer 只在 compensation lifecycle 开启且真实 receipt 存在时输出锚点。
- pointer 默认关与无 receipt 时输出逐字节保持旧形状。
- pointer 派发、审批预留、世界判决与 settlement 次数不变。
- replay 在无 escrow plan 来源时保持零锚点、零 tracker 查询；可信 plan 绑定落地后只暴露真实 receipt。
- 所有锚点保持秘密安全与 disposition 语义。
- 不改变 `drag` catch 的历史字符串方言。
- 不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优；replay 补偿恢复能力以 exact plan 绑定与真实 receipt 为限。

## 实施顺序

1. 先实现 pointer 结构化输出锚点与默认关 parity 测试。
2. 增加 replay 无 plan 的负向执法，防止虚构补偿状态。
3. 全量验证后更新补偿恢复主设计与路线图。
4. replay 真实 escrow plan 绑定作为后续独立设计，不混入本轮。

## 实现与验证证据（2026-12-04）

- `click_mouse` / `drag_mouse` 已在 deferred `finalizeLifecycle()` 内读取真实 `compensation` receipt，并仅在 `actionSpineCompensationLifecycle=true` 时生成脱敏锚点；没有 receipt 时保持 `{}`。
- click 成功、兑换失败与 catch 的结构化 `toolErr` 均携带可选锚点；drag 成功与兑换失败携带可选锚点，drag catch 仍保持 `[Error]: Drag operation failed. ...` 历史字符串方言。
- pointer 不隐式等待补偿：锚点读取 finalize 当时的实时 snapshot，测试接受 `requested/claimed/executing/verifying` 的真实 in-flight 状态，并另行断言 tracker 终局可到 `verified`。
- replay 无 plan 负向执法已落地：`gatedReplayOne` 与 `replayOneVerified` 在注入会抛错的 tracker 时仍保持零 tracker 调用、零 `compensation` 字段；源级金丝雀禁止 replay 读取输入 planId。
- replay exact plan 绑定随后落地：`replayOneLifecycle` / `replayOneVerified` / `gatedReplayOne` 在 reserve 前经 `gateByReversibility` mint invocation-local plan，planId 贯穿 reserve/settle；macro、run_skill 与 sandbox 只聚合 halted step 的真实 receipt。默认关、lifecycle 关、无 `verifyEffect` 与 target mismatch 均零 mint。
- durable binding 随后补齐：pointer 与 replay 从当前已验证 action 传入 `targetHint`，plan/WAL/ledger 保存 canonical `surface` 与 `targetDigest`；dispatch gate 在簿记变异前拒绝跨 surface、缺 target 与摘要不匹配。工具输出只增加 `reversibility_lane.surface` / `target_bound`，digest 不进入回执。
- 聚焦 pointer/replay/生命周期回归 **98/98**，replay escrow binding **87/87**，durable binding 扩展后相关复跑 **97/97**；完整 Node **6719 tests / 6710 pass / 0 fail / 9 skipped**（113689.4582ms）；完整 Python **1295 tests OK（2 skipped）**。
- typecheck PASS；build **398 files / 7107 KiB**、contentDigest **`2d5c1018133b`**；源码 smoke **396 modules**，dist smoke **397 modules + 398 hashes** 一致。
- 遍历 **1167/1167**、wiring **762/762**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版只补 pointer 与 replay 的真实补偿恢复可见性和可恢复身份绑定，不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。

