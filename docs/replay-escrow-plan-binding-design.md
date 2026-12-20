# Replay Escrow Plan Binding Design

## 定位

本设计解决 replay 通道“有危险审批令牌、有 Action Lifecycle，但没有可信补偿预案来源”的结构性缺口。目标是让 `replayOneLifecycle`、`replayOneVerified` 与 `gatedReplayOne` 在 opt-in 模式下，于物理派发前铸造并绑定 exact `escrowPlanId`，使预留、边界、结算、补偿观察与输出锚点共享同一事实源。

默认纪律：`enableReversibilityLanes=false` 时完全不铸造、不查询 tracker、不新增输出键、不改变 journal 与派发行为。

## 审计结论

| 通道 | 当前 lifecycle | plan 来源 | 结算所有者 | 结论 |
| --- | --- | --- | --- | --- |
| `replayOneLifecycle` | deferred | 无 | macro / `replayOneVerified` | 可统一补 plan |
| `replayOneVerified` | 委托 `replayOneLifecycle` | 无 | 同 surface 前后证据 | 随统一入口受益 |
| `gatedReplayOne` | 仅 dangerous + `verifyEffect` | 无 | 闸门自身 | 可补 plan；无 `verifyEffect` 保持旧合同 |
| `replay_actions` macro | 每步 deferred | 无 | 宏循环 | 逐步 plan，禁止跨步复用 |
| `run_skill` | `replayOneVerified` | 无 | 技能步循环 | 随统一入口受益 |
| sandbox / actor-skill | `gatedReplayOne` | 无 | sandbox / gate | 显式透传结果 |

replay 步数据来自 journal、技能 JSON 或沙箱计划，属于不可信输入。**不得从 replay args、journal、技能文件或模型输出接受 `escrowPlanId`**。唯一可信来源是当前进程在派发前调用 `reversalEscrow.mintPlan`。

## 目标契约

### 1. 单一铸造入口

新增中立编排助手（建议 `src/replayCompensation.ts`），封装：

- 当前 step 的 canonical description；
- 当前审批令牌；
- `gateByReversibility` 分道与 mint；
- exact `planId` / semantics / lane anchor；
- blocked 结果转换。

助手只接受 `tool/args/token/targetHint/config`，不接受外部 planId。非危险、无令牌、dry-run、lifecycle 关闭、`gatedReplayOne` 无 `verifyEffect` 时一律不铸造。

### 2. Canonical 描述单源

从 `replayTargetHintOf` 抽出纯函数 `replayDescriptionOf(tool,args)`，供 target hint 与 plan mint 共用：

- click：`target_description`，缺席回退 `expected_text`；
- drag：`target_description`；
- hotkey：`context_description` → `target_description` → `expected_text`；
- 其他工具：`target_description`。

这样审批绑定、plan.description 与后续输出不会各算一套。

### 3. Exact plan 绑定

每次 mint 返回的 `planId` 只存在于本次 invocation 的局部变量，并依次传给：

1. `runActionLifecycleDeferred.escrowPlanId` / `prepare().escrowPlanId`；
2. `approval.beginAttempt` 的 `escrow.planId`；
3. `approval.consume` / `attemptFailed` / `abortPreDispatch` 的 exact planId。

绑定律：

- **step**：plan.tool 与 description 必须对应当前已校验 step；
- **token**：plan.approvalToken 必须等于当前令牌，escrow hook 再校验；
- **target**：`replayTargetHintOf` 继续作为 approval validate/beginAttempt/consume 的绑定形状；
- **surface**：target hint 与 capability scope 保留 surface 约束，世界判决继续要求同 surface 前后证据；
- **invocation**：planId 绝不复用、绝不跨 step/run 持久化。

当前 `ReversalPlan` 不存 surface/target digest；首版不扩展 WAL schema，依靠 invocation-local exact planId + approval target binding + same-surface evidence 三层约束。跨进程审计与 gate 独立校验已单独立项：[Durable Compensation Plan Binding Metadata 设计](durable-compensation-plan-binding-design.md)。

### 4. 时序

```text
validate step + token + target + capability
  → gateByReversibility / mintPlan
  → runActionLifecycleDeferred reserve(exact planId)
  → final dispatch guard
  → physical boundary
  → world verification
  → settle(exact planId)
```

- mint 失败、manual-only、无策略、WAL 失败：零物理派发，按既有 `ACTION_REQUIRED` / `FAILED` 方言返回。
- reservation denied：lifecycle 用 exact planId 调 `abortPreDispatch`，不补偿、不烧 attempts。
- 边界前失败：exact plan abort，无补偿。
- 边界后失败/不确定：exact plan `attemptFailed`，触发既有补偿 saga。
- verified：exact plan `consume`，预案关闭为 verified。
- 同 token 重试：重新 mint 新 plan；旧 settlement 不得关闭或补偿新 plan。

### 5. 配置面

`ReplayGateConfig` / `ReplayVerificationConfig` 增加可选字段，缺省值保持旧行为：

- `enableReversibilityLanes?: boolean = false`
- `actionSpineCompensationLifecycle?: boolean = false`
- `actionSpineCompensationWaitMs?: number = 0`

pointer 使用 deferred finalize，replay 首版同样不隐式等待；锚点读取 finalize 当时 snapshot。等待若未来需要，必须由调用方显式执行且证明不改变结算时序。

### 6. 输出传播

plan 存在与补偿 receipt 存在是两件事：

- `reversibility_lane` 表示本步实际分道与 planId；
- `compensation` 只在 `attempt-registered + exact planId` 且 tracker 返回真实 receipt 时出现；
- verified consume 没有补偿 receipt，不得伪造 `compensation`；
- pre-dispatch abort 没有补偿 receipt，只保留 lane/plan 审计事实。

传播路径：

- `ReplayLifecycleStepResult` 可选携带 `reversibilityLane`、`escrowPlanId`、`escrowSemantics`；
- `ReplayStepResult` 可选携带机器可读 `compensation`，不得拼进 `line`；
- `GatedReplayResult` 可选携带 `reversibilityLane` / `compensation`；
- `replay_actions` / `run_skill` 只在 halted step 的聚合 `state_anchor` 暴露该步补偿状态，并可附 `compensation_step`；
- sandbox / actor-skill 显式透传，不得从字符串解析。

所有输出继续使用 `compensationStateAnchor`，只含 `plan_id/status/disposition/reason_code` 与可选 `acknowledged_at`。

## 兼容边界

- `enableReversibilityLanes=false`：不 mint、不传 planId、不查询 tracker、不新增输出键，旧路径逐字节保持。
- `actionSpineLifecycle=false`：即使 lanes 开也不 mint；旧 replay 没有 lifecycle 结算所有者，铸造会留下孤儿预案。
- `gatedReplayOne` 无 `verifyEffect`：保持旧 deferred reservation 合同，不 mint。
- dry-run：不 mint，不产生补偿义务。
- 非危险步：不 mint。
- replay 输入中的任何 `escrowPlanId` / `plan_id` 字段必须忽略或拒绝，绝不能成为事实源。
- 不改变审批令牌 target binding、capability scope、同 surface 证据、journal 状态与既有 `line` 方言。

## 可证伪测试矩阵

| 用例 | 必须断言 |
| --- | --- |
| 默认关 | 零 mint、零 plan、零 tracker 查询、输出逐字节不变 |
| lanes 开但 lifecycle 关 | 零 mint，避免无结算所有者孤儿 |
| 危险步 lanes + lifecycle 开 | mint 恰一次；plan.tool/description/token 对应当前 step；reserve 携 exact planId |
| verified effect | consume 携 exact planId；预案关闭 verified；无补偿锚点；token 焚毁 |
| no-effect / unknown | attemptFailed 携 exact planId；补偿恰一次；token 保留；锚点为真实 snapshot |
| reservation denied | exact plan abort-pre-dispatch；零补偿；attempts 不增加；零物理派发 |
| 边界前异常 | exact plan abort；零补偿；零物理派发 |
| 边界后异常 | exact plan 补偿；不重复 finalize；不重复补偿 |
| 同 token 重试 | 新 planId；旧 settlement 不关闭/补偿新 plan |
| surface 不匹配 | 不产生 verified settlement；不借用其他 surface 证据 |
| target 不匹配 | 在 mint 前或 reserve 前拒绝；不留孤儿 plan |
| macro 多步 | 每个危险步独立 plan；halt 后不执行后续步；不跨步复用 plan |
| run_skill | 与 macro 同律；聚合只暴露 halted step 补偿 |
| gatedReplayOne 无 verifyEffect | 不 mint；旧 deferred reservation 合同不变 |
| 非危险 / dry-run | 不 mint、不查询 tracker |
| 输入伪造 planId | 被忽略/拒绝；实际 plan 只来自当前 mint |
| 秘密安全 | token、typed text、URL、OCR、keys、labels、targets、description、异常全文不进入补偿锚点 |

## 验收标准

- replay 危险物理步在 opt-in 下拥有 exact、invocation-local 的 escrow plan。
- plan 在 reserve 前铸造，在 settlement 全路径携 exact planId。
- pre-dispatch 失败零补偿，post-boundary 失败恰一次补偿。
- 默认关、lifecycle 关、无 `verifyEffect`、dry-run、非危险步均零 mint。
- replay 不可信输入不能提供 planId。
- 输出锚点只来自真实 receipt，verified/pre-dispatch 不伪造补偿状态。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、discard、genesis、diff 闸通过。

## 实施顺序

1. 抽 canonical description 单源，窄化 `gateByReversibility` 配置类型。
2. 新增 replay compensation 铸造助手，接入 `replayOneLifecycle` 与 `gatedReplayOne`。
3. exact planId 贯穿 reserve/settle，补失败路径与重试测试。
4. 传播 lane/compensation 机器可读字段到宏、技能与沙箱聚合。
5. 全量验证并更新 [Pointer/Replay Compensation Recovery Anchor 设计](pointer-replay-compensation-recovery-design.md) 与路线图。

## 实现与验证证据（2026-12-04）

- 新增 `src/replayCompensation.ts`，唯一可信来源是当前 invocation 经 `gateByReversibility` 铸造的 exact plan；helper 不接受外部 planId，并在非危险、无令牌、dry-run、lifecycle 关闭或 lanes 关闭时零 mint。
- `replayDescriptionOf` 已成为 approval target hint 与 plan description 的 canonical 单源；`gateByReversibility` 配置面窄化为 `enableReversibilityLanes`，主 Config 与 replay 配置切片共用。
- `replayOneLifecycle` / `replayOneVerified` / `gatedReplayOne` 在 reserve 前 mint，并把 exact `planId`/semantics 贯穿 `beginAttempt`、`consume`、`attemptFailed` 与 `abortPreDispatch`；同 token 重试生成新 plan，旧 settlement 不触碰新预案。
- `ReplayStepResult`、`ReplayLifecycleStepResult`、`GatedReplayResult` 与 sandbox `HostReplayStepResult` 已携带可选 `reversibilityLane` / `compensation`；macro、run_skill 与 sandbox 只聚合 halted step 的真实 receipt，不把补偿状态拼进 `line`。
- 默认关、lifecycle 关、无 `verifyEffect`、target mismatch 均零 mint；verified 路径无补偿锚点，no-effect/边界后不确定路径产生真实 in-flight 锚点，reservation denied/pre-boundary 失败 exact plan abort 且零补偿。
- 聚焦 replay/compensation/lifecycle 回归 **87/87**；durable binding 扩展后相关 pointer/replay/lifecycle 复跑 **97/97**；完整 Node **6719 tests / 6710 pass / 0 fail / 9 skipped**（113689.4582ms）；完整 Python **1295 tests OK（2 skipped）**。
- typecheck PASS；build **398 files / 7107 KiB**、contentDigest **`2d5c1018133b`**；源码 smoke **396 modules**，dist smoke **397 modules + 398 hashes** 一致。
- 遍历 **1167/1167**、wiring **762/762**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- replay 当前 step 的 `targetHint` 已传入 mint，plan 持久化 canonical `surface` / `targetDigest` 并由 dispatch gate 强校验；输出只披露 `surface` 与 `target_bound`，不输出 digest。默认关、lifecycle 关、无 `verifyEffect`、dry-run、非危险步与 target mismatch 仍零 mint；不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。

