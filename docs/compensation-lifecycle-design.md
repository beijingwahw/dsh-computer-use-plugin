# Verifiable Action Spine Compensation Lifecycle Design

## 定位

`reversalEscrow` 已具备预案铸造、WAL、恰好一次 claim、逐步补偿、screen-hash/predicate 验证、失败升级与崩溃恢复；但 Action Lifecycle 只能记录 `compensation-requested`，无法知道补偿是否实际发生、是否验证通过、是否升级人工。更严重的是，`approval.consume` / `attemptFailed` 的托管钩子只携 token，不携 planId；同一令牌重铸新预案后，旧 settlement 可能关闭或补偿新预案。

本设计补齐两层：

1. **精确 plan 绑定**：verified / failed / aborted settlement 都显式携带本次 action 的 `escrowPlanId`，缺省保持旧行为。
2. **可观察补偿生命周期**：以 opt-in sidecar 观察既有 `reversalEscrow` 执行，不重复触发补偿、不阻塞审批主流程；提供有界 phase/event trace、终局状态与脱敏审计。

最高目标仍是“世界上最好的 computer use”；本设计只收口动作补偿的正确性与可审计性，不宣称广泛任务成功率提升。

## 现状与证据

| 面 | 当前事实 | 缺口 |
| --- | --- | --- |
| 执行 | `runCompensation` 按预案步骤执行，失败即止并升级 | 无统一 phase/event trace |
| 恰好一次 | `claimPlan` 原子摘出在途预案，第二结算找不到 plan | 已有，需保留 |
| 验证 | `screen-hash` / `predicate` / `none`，区分 failed 与 no-channel | 结果只在 escrow ledger |
| 终局 | `compensated-verified` / `compensated-unverified` / `compensation-failed` / `degraded-record-only` / `recovered-human-attention` | Action Lifecycle 不可见 |
| 绑定 | `approval.attemptFailed(token, reason)` 与 `consume(token, hint)` 不携 planId | 同 token 重铸时可能误关/误补新预案 |
| 等待 | 只有全局 `reversalEscrow.idle()` | 无 per-plan 状态/等待面 |
| 审计 | ledger 存 raw token、description、reason、escalation 自由文本 | 新生命周期审计必须单独脱敏 |
| 崩溃 | WAL 在途残留转 `recovered-human-attention`，不自动补偿 | 已有，需保留 |

关键代码：

- `src/reversalEscrow.ts`：`claimPlan`、`settleByToken`、`runCompensation`、`verifyCompensation`、`closePlan`、`dumpLedger`。
- `src/approval.bypass.ts`：`fireEscrowSettlement(token, verdict, reason?, planId?)` 已支持 planId。
- `src/approval.ledger.ts`：`consume` / `attemptFailed` 未把 planId 透传给 hook。
- `src/tools/actionSpine.ts`：`settleActionAttemptDetailed` 持有 `escrowPlanId`，但 verified/failed 路径未传给 approval。
- `src/actionLifecycle.ts`：只在 `attempt-registered + escrowPlanId` 时记 `compensation-requested`，随后 finish。

## 目标契约

### 1. 精确 plan 绑定

为以下接口增加可选 `planId`，缺省 `undefined` 时逐字节保持旧行为：

- `approval.consume(token, targetHint?, planId?)`
- `approval.attemptFailed(token, reason?, planId?)`
- `redeemApprovalWithHint(token, hint?, planId?)`
- `settleActionAttemptDetailed` 在 verified、dry-run/逃生门、failed 三条路径透传 `input.escrowPlanId`。

`fireEscrowSettlement` 已支持 planId；`settleByToken` 在 expectedPlanId 不匹配时 no-op。这样旧 action 的迟到 settlement 不会关闭或补偿同 token 的新预案。

### 2. 中立补偿状态机

新增 `src/compensationLifecycle.ts`，纯逻辑、无 tools/autonomy 依赖：

- phase：`idle | requested | claimed | executing | verifying | verified | unverified | failed | degraded | human-attention | finished`。
- event：`request`、`claim`、`step-start`、`step-ok`、`step-failed`、`verify-start`、`verify-pass`、`verify-unavailable`、`verify-fail`、`degrade`、`escalate`、`acknowledge`、`finish`。
- 非法转换只记 bounded invariant，不改变旧状态；trace FIFO、单调 seq、防御式快照。
- `request(planId)` 幂等；重复请求返回同一 snapshot，不重复事件。
- terminal 转换幂等；`human-attention` 可接受 `acknowledge`，ack 后仍保留人类介入事实。

### 3. Tracker 端口

```ts
interface CompensationTrackerPort {
  track(input: {
    planId: string;
    actionKey?: string;
    tokenId?: string;
    reasonCode?: string;
  }): CompensationTrackingReceipt;
  snapshot(planId: string): CompensationLifecycleSnapshot | null;
  wait(planId: string, timeoutMs: number): Promise<CompensationLifecycleSnapshot | null>;
}
```

- `track` 只登记观察，不执行补偿；执行仍由 approval hook / `reversalEscrow` 唯一拥有。
- `snapshot` 返回防御式副本；无记录返回 null。
- `wait` 有硬上限，超时返回当前 snapshot，不无限挂起。
- tracker 容量有界，FIFO 驱逐最旧终局记录；在途记录不得被静默驱逐，溢出时 fail-closed 拒绝新 track。

### 4. reversalEscrow 观察面

`reversalEscrow.arm` 增加可选 `compensationObserver`；缺省 null，零行为。观察事件从既有路径发射：

- `settleByToken` claim 成功后发 `claim`；
- `runCompensation` 每步前后发 `step-start` / `step-ok` / `step-failed`；
- 验证前后发 `verify-start` / `verify-pass` / `verify-unavailable` / `verify-fail`；
- `closePlan` 按 outcome 映射终局：
  - `compensated-verified` → `verified`
  - `compensated-unverified` → `unverified`
  - `compensation-failed` → `failed` + `human-attention`
  - `degraded-record-only` → `degraded`
  - `recovered-human-attention` → `human-attention`
- observer 抛错只记 invariant，绝不改变补偿结果或炸审批主流程。

tracker 是 sidecar，不替代 escrow ledger/WAL；ledger 仍是补偿事实源。

### 5. Action Lifecycle 集成

`ActionLifecycleHooks` 增加可选 `compensationTracker`。当 settlement 为 `attempt-registered` 且存在 `escrowPlanId` 时：

1. 保持既有 `compensation-requested` 事件；
2. 调用 `tracker.track(...)` 恰好一次；
3. 不直接调用 executor，不重复触发 approval hook；
4. 返回 `compensation?: CompensationTrackingReceipt`，调用方可异步查询/等待。

首版**非阻塞**：Action Lifecycle 仍按既有语义 finish，不等待补偿完成，避免工具延迟回归。补偿终局由独立 tracker/marker 表达。

### 6. 脱敏审计

复用 `actionSpineLifecycleAudit`，新增 `ACTION_COMPENSATION` marker；每个补偿实例终局恰好一条，重复终局不重复写。

marker 只携带：

- `planId`、可选 `actionKey`、`tokenId` SHA-256 前缀；
- 封闭 phase/status、trigger code、reason code；
- 已执行步数、step method 闭集、验证状态；
- 是否需要人工介入、是否已 acknowledge；
- 有界 trace/invariants。

禁止 raw token、typed text、URL、OCR、剪贴板句柄、热键序列、step label/target、description、reason 自由文本与异常全文。observer 故障 fail-open。

### 7. 配置与默认 parity

- 新增 `actionSpineCompensationLifecycle: boolean = false`。
- 根 `apply()` 仅在 true 时构造 tracker 并注册 observer；默认关无 observer、无 marker、无等待、无新输出键。
- `actionSpineLifecycleAudit=true` 但补偿 lifecycle 关时，不写 `ACTION_COMPENSATION`。
- autonomy session 为 `dangerous:false`，无 escrow plan，不参与补偿 lifecycle。

## 安全与兼容约束

- 不绕过 approval、reversibility lane、focus/surface、黑名单、WAL 或既有验证。
- 不把 `compensated-unverified` 或 `degraded-record-only` 当成成功。
- 不把 `compensation-failed` 静默降级为可重试成功；人类介入必须持续可见。
- 崩溃恢复仍拒绝自动补偿，转 human-attention。
- tracker/observer 故障不得改变 action outcome、审批结算或工具输出。
- 精确 plan 绑定只在新调用方显式携 planId 时改变路由；旧调用保持 token-only 兼容。

## 验收标准

- 纯状态机：非法转换、FIFO、防御快照、幂等 request/terminal、human-attention ack 全绿。
- 精确绑定：同 token 重铸后，旧 plan 的 verified/failed/aborted 不得关闭或补偿新 plan。
- 恰好一次：重复 settlement、重复 observer、重复终局均不重复执行补偿或写 marker。
- 结果映射：verified / unverified / failed / degraded / recovered-human-attention 五类终局逐一执法。
- no-channel 与 verification-failed 严格区分；前者 unverified，后者 failed + human-attention。
- Action Lifecycle 只请求观察，不直接执行补偿；tracker 故障 fail-open。
- 默认关：现有 approval/escrow/lifecycle/tools 套件零新增 marker、零 observer、零等待、零输出键变化。
- 审计脱敏：raw token、keys、labels、targets、description、异常全文不落 marker。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、discard、genesis、diff 闸通过。

## 实施顺序

1. 纯 `CompensationLifecycleMachine` + 核心执法册。
2. approval/actionSpine 精确 planId 透传 + 同 token 重铸回归。
3. reversalEscrow observer/status adapter + 五类终局执法。
4. Action Lifecycle tracker 接线 + `ACTION_COMPENSATION` marker/白名单同步。
5. 根配置接线、默认关 parity、全量验证与文档。

## 不做的事

- 不重写 `reversalEscrow` 的补偿策略、WAL 或验证算法。
- 不把补偿 sidecar 当作任务成功 oracle。
- 不在首版让 Action Lifecycle 同步等待补偿完成。
- 不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。

## 实现状态（2026-12-04）

- `approval.consume` / `attemptFailed` 增加可选 `planId`，`redeemApprovalWithHint` 与 `settleActionAttemptDetailed` 全路径透传；旧 token-only 调用保持兼容。
- 新增 `src/compensationLifecycle.ts` 与 `src/compensationTracker.ts`：有界状态机、幂等 request/terminal、per-plan snapshot/done/wait、终局 FIFO 驱逐、根配置注入。
- `reversalEscrow.arm` 增加可选 `compensationObserver`，从 claim、step、verify、close、interrupt、TTL 与 crash-recovery 路径发射封闭事件；observer 故障 fail-open。
- Action Lifecycle 在 `attempt-registered + escrowPlanId` 时恰好登记一次 tracker，不等待补偿完成；`actionSpineLifecycleAudit=true` 且补偿 lifecycle 开启时，终局恰好写一条 `ACTION_COMPENSATION` marker。
- marker 只存封闭 phase/outcome/verification、步数/method、trigger/reason code、tokenId 哈希前缀与有界 trace；journal、processScore、PROV、doctor 白名单同步，marker 不入动作视图/评分/PROV activity。
- 新增 `actionSpineCompensationLifecycle=false`；根 `apply()` 构造 tracker/observer，卸载随 `escrow.reset` 清零。默认关无 observer、无 marker、无等待、无新输出键。
- 聚焦执法：补偿核心/tracker/集成 **59/59**；扩展 approval/escrow/replay/lifecycle 回归 **226/226**；typecheck PASS；遍历 **1161/1161**、wiring **760/760**；配置文档 **208 字段 / 218 行**。

## 验证证据（2026-12-04）

- 完整 Node：**6671 tests / 6662 pass / 0 fail / 9 skipped**（116840.4891ms）。
- 完整 Python：**1295 tests OK（2 skipped）**。
- `npm run typecheck`：PASS。
- `npm run build`：PASS，**395 files / 7084 KiB**，contentDigest **`4f809ec32436`**。
- 源码 smoke：**393 modules clean**；dist smoke：**394 modules + 395 hashes verified**。
- 遍历 **1161/1161**、wiring **760/760**、cycle **0 value-only cycles**、discard **30/30 fields**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版证明补偿的精确 plan 绑定、可观察终局与脱敏审计；不证明真实跨平台 GUI E2E、广泛任务成功率提升或“世界上最好的 computer use”。
