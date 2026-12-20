# Pointer Action Lifecycle Migration Design

## 定位

`click_mouse` 与 `drag_mouse` 已具备完整安全链：批注、危险闸门、双钥公证、能力域、可逆性分道、反驳法院、记忆预验、交互性闸门、双尺度基线、接地新鲜度、派发预留、原子/旧路派发、效果验证与验收式结算。当前缺口是这些阶段仍由工具内 `attemptReserved` / `dispatchStarted` / `catch` / `finally` 手工拼接，生命周期 trace 不覆盖指针通道。

本设计把指针派发纳入 Full Action Spine Lifecycle，保持 `actionSpineLifecycle=false` 时旧路径逐字节不变；开启后只替换预留、物理边界与结算编排，不移动或削弱既有前置安全链。

## 实施状态

**已实现并完成全量执法（2026-12-04）。** `click_mouse` 与 `drag_mouse` 在 `actionSpineLifecycle=true` 时使用 `runActionLifecycleDeferred`，由工具保留世界判决、lifecycle 接管一次预留、显式物理边界与恰好一次延迟结算。默认关仍走原手工路径。实现与证据见文末「实施证据」。

## 实施前现状矩阵

| 通道 | 前置安全链 | 预留 | 物理边界 | 世界判决 | 结算 | 崩溃兜底 |
| --- | --- | --- | --- | --- | --- | --- |
| `click_mouse` | 批注 → gate → notary → capability → reversibility → refute → memory → interactivity → baseline → freshness → verify bypass | 手工 `reserveActionAttempt` | `dispatchStarted` + atomic/dispatchGuard | 像素 effect + intent + OCR semantic | 手工 `settleActionAttemptDetailed` | `catch` + `finally` |
| `drag_mouse` | 批注 → gate → notary → reversibility → freshness → verify bypass | 手工 `reserveActionAttempt` | `dispatchStarted` + atomic/dispatchGuard | 像素 effect + transport 三元组 | 手工 `settleActionAttemptDetailed` | `catch` + `finally` |

## 关键缺口

1. 指针工具的预留、边界与结算依赖局部布尔量，异常路径容易重复结算或漏结算。
2. 原子路径的物理写点在 `actWithEvidence` 内，旧路物理写点在 `system.clickMouse` / `system.dragMouse` 内，边界标记分散。
3. `catch` 与 `finally` 各自直接调用 approval 账本，生命周期 trace 无法证明一次动作恰好结算一次。
4. verify 异常、语义背叛、transport mismatch 等失败原因没有统一进入 lifecycle reason。
5. 真实安全链很长，任何把前置阶段整体搬进 runner 的重构都会放大默认关回归风险。

## 目标契约

### 1. 延迟结算 session

指针工具采用 `runActionLifecycleDeferred`：

- 既有前置安全链仍在工具内执行，lifecycle `prepare` 只承接 canonical `targetHint` 与 escrow plan 事实。
- lifecycle 在旧手工预留位置原子预留一次；executor 以 `approvalReserved` 语义禁止任何内层二次预留。
- dispatch 必须显式 `markDispatched()`：
  - 原子路径经 `actWithEvidence.onDispatchBoundary` 标记；
  - 旧路径在最终 `dispatchGuard` 返回后标记；
  - dry-run 保持旧语义，在 system no-op 返回后标记为模拟派发。
- dispatch 后工具继续拥有世界判决：click 的 effect/intent/OCR semantic，drag 的 effect/transport 三元组。
- 验收阶段调用 `finalize({ worldVerified, available, reason })`，恰好结算一次并记录 `settling → settled → finished`。
- 未到 finalize 的异常由外层 `catch`/`finally` 收敛：已跨边界按不可用证据登记失败，未跨边界 abort，不触发补偿。

### 2. click_mouse

- 默认关：现有手工预留、dispatch、acceptance、catch/finally 全部保留。
- 开启后：
  - 跳过手工预留，由 lifecycle 接管；
  - 原子与旧路只派发一次；
  - effect、intent betrayal、OCR semantic mismatch 继续共同决定 `worldVerified`；
  - acceptance 仍读取同一 `settlementResult`，保留 verified / retry-allowed / budget-exhausted / unverified-dispatch-consumed 方言；
  - redemption failure 仍返回既有 FAILED 文案；
  - UI memory、verifiedFacts、actionDynamics、limbic、notary/freshness/reversibility 锚点顺序保持。

### 3. drag_mouse

- 默认关：现有手工预留、dispatch、acceptance、catch/finally 全部保留。
- 开启后：
  - lifecycle 接管预留与显式边界；
  - 原子双区域证据与旧路 transport 三元组继续决定 `worldVerified`；
  - `transport-mismatch` 与 `no-effect` 继续映射为 retry/budget-exhausted；
  - 终点敏感焦点登记、actionDynamics、limbic、notary/reversibility 锚点保持；
  - redemption failure 仍返回既有 FAILED 文案。

### 4. reason 透传

指针验收阶段直接调用 deferred `finalize({ worldVerified, available, reason })`，把 `semantic-mismatch` / `intent-betrayed` / `no-effect` / `transport-mismatch` 写入 lifecycle settlement reason；不修改自动 runner 的 verification 合同，也不改变 approval 事实源。

## 安全与兼容约束

- 不绕过 amendment、Action Gate、notary、capability、reversibility、refute court、memory precheck、interactivity、freshness、focus/surface 或 input holds。
- bound token 的 reserve 与 consume 必须使用同一 canonical target hint。
- `verifyActions=false` 仍必须显式 `allowUnverifiedDangerous=true` 才可消费同意。
- 生命周期 sidecar 不成为点击/拖拽成功 oracle；世界判决仍归工具验证链。
- trace 不存坐标描述原文、OCR snippet、token 或密钥；token 只存哈希前缀。
- 默认关不得增加截图、health、journal 字段或审批调用。

## 验收标准

- 默认关：现有 click_mouse / drag_mouse / approval / escrow / focus / freshness 套件逐字节通过。
- 开启后原子、旧路与显式 surface 点击均只预留一次、跨边界一次、finalize 一次。
- pre-dispatch 失败 → `aborted-pre-dispatch`，attempts=0，escrow 无补偿。
- post-boundary 异常 → `attempt-registered`，attempts=1，可重试。
- verified click / transported drag → `consumed`。
- no-effect、intent betrayal、semantic mismatch、transport mismatch → `attempt-registered`，token 保留。
- redemption failure → 既有 FAILED 输出，不写成功锚点。
- verify 异常不泄漏预留，不重复结算。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、genesis、diff 闸通过。

## 实施证据

- `click_mouse` 与 `drag_mouse` 的 lifecycle 分支均使用 `runActionLifecycleDeferred`；原子路径由 `actWithEvidence.onDispatchBoundary` 标记，旧路由最终 `dispatchGuard` 标记，dry-run 在 system no-op 返回后标记模拟边界。
- click 验收继续以 `effect.detected && !intentBetrayed && !semanticMismatch` 计算 `worldVerified`，并把 `semantic-mismatch` / `intent-betrayed` / `no-effect` 传给 finalize；drag 继续以像素 effect 与 transport 三元组计算，并透传 `transport-mismatch` / `no-effect`。
- `catch` 与 `finally` 只经幂等 `finalizeLifecycle` 收敛；已跨边界异常按不可用证据登记失败，未跨边界异常 abort，不重复结算或误烧 attempts。reservation denied 保持旧 `ACTION_REQUIRED` 方言，redemption failure 仍返回失败而不写成功锚点。
- 新增指针生命周期执法覆盖 fallback/atomic/surface 点击、fallback/atomic 拖拽、有效审批、最终守卫拒绝、边界后不确定、兑换失败与 verify 异常；扩展回归覆盖 escrow、capability、focus、notary/freshness、surface、myelin 与既有输出方言。
- 最终执法：指针与相关安全套件聚焦 **286/286**；完整 Node **6619 tests / 6610 pass / 0 fail / 9 skipped**（111599.9146ms）；完整 Python **1295 tests OK（2 skipped）**；typecheck exit 0；build **391 files**、7049 KiB、contentDigest **`4d5addcf62a4`**；源码 smoke **390 modules**，dist smoke **390 modules + 391 hashes** 全部一致；遍历 **1153/1153**、wiring **756/756**、cycle **0 value-only cycles**、discard 通过、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版只收口指针的预留、边界与结算编排；大部分前置证据收集仍留在工具内，不宣称真实任务成功率提升、跨平台 GUI E2E 或同业最优。

## 不做的事

- 不把前置安全链强行搬进 runner；第一版只收口预留、边界与结算。
- 不自动迁移 replay/skill/macro；它们已通过 replay lifecycle 接入。
- 不宣称本设计完成“世界上最好的 computer use”；它只收口指针执行生命周期的可验证缺口。
