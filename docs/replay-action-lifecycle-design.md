# Replay Action Lifecycle Migration Design

## 定位

`replay_actions`、`replayGate` 与 `run_skill` 已共享批注、审批预留和世界证据结算，但预留/兑换仍由多个调用方手工拼接。本设计把重放步纳入 Full Action Spine Lifecycle，同时保留“步循环拥有世界判决”的事实源：宏死步、surface 证据、前台/tab 冲突与审批兑换必须由同一轮真实观察决定。

第一版已实现并保持 opt-in：`actionSpineLifecycle=false` 时所有旧路径逐字节保持；开启后只替换生命周期编排，不改变 replay 的输入校验、journal/notary 见证、`PARTIAL_FAILURE` 方言或技能可靠度记账。

## 现状矩阵

| 路径 | 预留 | 派发边界 | 世界判决 | 结算 | 崩溃兜底 |
| --- | --- | --- | --- | --- | --- |
| `replayOneTraced` | 直接 `approval.beginAttempt`，把 token/hint 返回调用方 | 隐式 | 调用方 | 调用方直接 `consume/attemptFailed` | 调用方 `pendingReservation` |
| `replayOneVerified` | 经 `replayOneTraced` | 隐式 | 同 surface 前后 dHash | 手工 `settleReservedApproval` | 无独立 session |
| `replay_actions` 宏循环 | 经 `replayOneTraced` | 隐式 | 宏级前后 dHash + dead-step | 手工 `settleReservedApproval` | `pendingReservation` + 外层 catch |
| `gatedReplayOne` | 直接 `approval.beginAttempt` | 隐式 | 可选 `verifyEffect` | 手工 `settleReplayApproval` | executor catch，但无统一 finalize |
| `run_skill` | 经 `replayOneVerified` | 隐式 | 同 surface 前后 dHash | 手工 | 步循环 catch |
| sandbox / actor-skill | 经 `gatedReplayOne` | 隐式 | sandbox 前后 dHash / 调用方 | 手工 | 各自步循环 |

## 关键缺口

1. `replayOneTraced` 用普通字符串回执表达“未派发失败”，生命周期 runner 无法区分最终守卫前失败与物理写点后的不确定异常。
2. 预留 token/hint 以散字段在调用方传递，崩溃清理依赖 `pendingReservation` 约定，没有恰好一次的 finalize 句柄。
3. `gatedReplayOne` 在没有 `verifyEffect` 时必须把预留交还调用方；自动 settlement 会提前焚毁或误记 attempt。
4. 宏循环、技能循环和 sandbox 各自直接调用 approval 账本，生命周期 trace 不覆盖重放通道。
5. `replayOneTraced` 的直接调用方面缺少显式物理边界，source-level 与行为级执法都难证明“失败回执 ≠ 已派发”。

## 目标契约

### 1. 延迟结算生命周期 session

在现有 `runActionLifecycle` 旁增加 `runActionLifecycleDeferred`：

- dispatch 后不自动 settlement；物理步骤必须显式 `markDispatched()`。
- 返回 `finalize({ worldVerified, available, reason })` 句柄；句柄恰好结算一次并发出 `settling → settled → finished`。
- dispatch 边界前失败自动 `aborted-pre-dispatch` 并结束；边界后异常自动按不确定派发登记失败并结束。
- 非物理/跳过步骤不进入 lifecycle，避免把 `SKIPPED` 误记为已派发。
- 现有 `runActionLifecycle` 自动结算语义不变，live 工具零回归。

### 2. replay 显式边界

`replayOneTraced` 增加可选 `onDispatchBoundary`：

- click/drag/type/scroll/hotkey/move/open_url/switch/window/tab/hold 等物理写点在最终校验后、system 调用前恰好调用一次。
- `press_hotkey` 在最终 effective-key guard 返回后调用；`switch_tab` 在快捷键派发前调用。
- `SKIPPED`、`OBSERVED`、纯模型恢复指令与校验失败不调用。
- 默认关时 callback 缺席，旧调用形状与输出不变。

### 3. 重放 lifecycle helper

新增统一 helper，接收已判定的 token/dangerous/targetHint、executor 与 verify：

- lifecycle 预留只发生一次；executor 调 `replayOneTraced(..., { approvalReserved:true, onDispatchBoundary })`，禁止内层二次预留。
- executor 返回 `FAILED/UNVERIFIED/BLOCKED/SKIPPED` 且未跨边界时，按 pre-dispatch abort 收敛，不烧 attempts。
- verify 由调用方提供同 surface 世界证据；helper 不发明死步或前台判决。
- 返回旧 `ReplayStepResult.line` 与生命周期结果，默认关不调用 helper。

### 4. 通道迁移

- `replayOneVerified`：lifecycle 自动结算，before/after 同 surface dHash 作为 verify。
- `replay_actions` 宏循环：每步延迟结算；after-capture/dead-step 判决后 finalize；外层 catch 对未 finalize 的 session 以不可用证据结算，保留 `forensic-failure` 归因。
- `gatedReplayOne`：有 `verifyEffect` 时 lifecycle 自动结算后再写 journal；无 `verifyEffect` 时保留旧 deferred reservation 合同，避免提前结算。
- `run_skill`：复用 `replayOneVerified`，不另建第二套预留/兑换。
- sandbox / actor-skill：复用 `gatedReplayOne`，其 `verifyEffect` 合同不变。

## 安全与兼容约束

- 不绕过 Action Gate、bound target、capability scope、effective-key snapshot、blacklist、focus/surface 或 input holds。
- `verifyActions=false` 仍必须显式 `allowUnverifiedDangerous=true` 才可消费同意。
- bound token 的 reserve 与 consume 必须使用同一 canonical `replayTargetHintOf` 形状。
- redemption failure 必须释放 in-flight、保留重试语义，并停止宏/技能链。
- lifecycle trace 不记录 typed text、URL、OCR snippet、token 或自由文本；token 只存哈希前缀。
- 默认关不得增加截图、health、journal 字段或审批调用。

## 验收标准

- 默认关：现有 replay/replayGate/run_skill/sandbox 测试逐字节通过。
- 开启后物理步 trace：一次 reserve、一次 dispatch-boundary、一次 settle/finish。
- pre-dispatch `FAILED` → `aborted-pre-dispatch`，attempts=0。
- post-boundary exception → `attempt-registered`，attempts=1，可重试。
- verified change → `consumed`；no-change/unknown → `attempt-registered`，token 保留。
- redemption failure → `FAILED`/`PARTIAL_FAILURE`，不写 SUCCESS journal/witness。
- after-capture 抛错时 session 恰好 finalize 一次，无永久 in-flight。
- 外层已预留时 executor 不二次预留；并发同令牌第二次在物理派发前被拒。
- 宏 dead-step、surface 证据、前台/tab 冲突、notary 见证与旧输出键序不回归。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、genesis、diff 闸通过。

## 不做的事

- 不把 lifecycle sidecar 变成 replay 成功 oracle；世界判决仍归步循环。
- 不自动迁移所有 replay 调用方；无 `verifyEffect` 的 gate 路径保留旧 deferred 合同。
- 不宣称本设计完成“世界上最好的 computer use”；它只收口重放执行生命周期的可验证缺口。
