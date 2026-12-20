# Full Action Spine Lifecycle Design

## 定位

Action Spine 第一版已提供批注消费、审批兑换、公证证据、可逆性分道、派发预留与验收结算原语，但生产工具仍各自拼接阶段，`runActionSpine` 没有生产调用方。本设计把原语收敛为一个**可审计、可恢复、恰好结算一次的物理动作生命周期**，并保留每个工具现有输出方言与默认行为。

第一版采用 opt-in：`actionSpineLifecycle=false`。关闭时所有新分支缺席，旧工具路径逐字节保持；开启后已迁移 `click_element` 危险令牌路径、`type_text`、`scroll_page`、`press_hotkey`、`click_mouse` / `drag_mouse`、replay 与 autonomy 物理派发生命周期；无 `verifyEffect` 的 `gatedReplayOne` 兼容路径仍保留旧 deferred reservation 合同。

## 设计前现状矩阵

| 通道 | 批注 | Gate/Notary | 焦点/Surface | 新鲜度 | 预留 | 派发边界 | 验证 | 结算 | 补偿 | 审计 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| click_mouse | 是 | 是 | 是 | 是 | 是 | `dispatchStarted` | 是 | 是 | approval hook | 分散 |
| drag_mouse | 是 | 是 | 部分 | 是 | 是 | `dispatchStarted` | 是 | 是 | approval hook | 分散 |
| click_element | 是 | 是 | 是 | 是 | 是 | `dispatchStarted` | 是 | 是 | approval hook | 分散 |
| press_hotkey | 否 | 部分 | surface | 弱 | 是 | 隐式 | 是 | 是 | approval hook | 分散 |
| type_text | 否 | 敏感输入闸 | 是 | 弱 | 否 | 隐式 | 是 | 不适用 | 仅分道注记 | 分散 |
| scroll_page | 否 | 否 | surface | 弱 | 否 | 隐式 | 是 | 不适用 | 无 | 分散 |
| replay_actions | 否 | 是 | surface | 弱 | 是 | 隐式 | 调用方 | 调用方直调 approval | 间接 | notary |
| run_skill/macro | 否 | 是 | surface | 弱 | 经 replay | 隐式 | 调用方 | 经 replay | 间接 | notary |

## 关键缺口

1. `runActionSpine` 只覆盖 beforeDispatch → reserve → dispatch → verify → settle，没有生产调用方。
2. `verify()` 抛错会绕过结算，留下 in-flight 预留。
3. reservation denied 时，已铸造 escrow plan 没有显式 `abortPreDispatch`，可能留下在途预案。
4. dispatch 抛错时 runner 一律记 `dispatched:true`，无法区分“最终守卫前失败”和“物理写点后不确定”。
5. 焦点、surface、notary、freshness、reversibility、before capture 在工具内重复拼接，阶段顺序靠注释维持。
6. type_text / scroll_page 没有统一生命周期；replay 直接调用 `approval.beginAttempt/consume/attemptFailed`，与 live tools 漂移。
7. 补偿经 approval hook fire-and-forget 触发；生命周期结果无法说明是否已请求补偿、是否升级人工。
8. 审计是分散的 journal marker 与工具锚点，没有统一 phase/event trace。

## 目标契约

### 1. 纯状态机 `ActionLifecycleMachine`

相位：

`idle → preparing → prepared → reserving → reserved → dispatching → dispatched → verifying → settling → settled → finished`

失败/分支：

- 任一准备/预留/派发阶段失败都先进入 `settling → settled`，再按物理边界分流到 `aborted` 或 `failed`，最后 `finished`
- `dispatching` 未跨物理边界失败 → `aborted`
- 已跨边界但结果不确定 → `failed`
- 验收失败 → `settled`（`attempt-registered`）→ `finished`
- 补偿请求/升级作为 settlement 的审计分支，不替代审批事实源

事件：

`prepare`, `prepare-failed`, `reserve`, `reserve-denied`, `dispatch-start`, `dispatch-boundary`, `dispatch-failed`, `verify`, `verify-failed`, `settle`, `finish`

约束：

- 非法转换只记 invariant，不改变状态。
- trace FIFO 有界（默认 128）。
- snapshot/trace 防御式复制。
- 事件只存 phase、kind、at、动作签名、surface/window、tokenId 哈希、planId、verdict/reason code；不存 token、密钥、自由文本或原始输入。

### 2. 通用 runner `runActionLifecycle`

输入：

```ts
interface ActionLifecycleHooks<T> {
  token?: string;
  dangerous: boolean;
  targetHint?: RawActionShape;
  dryRun: boolean;
  verifyActions: boolean;
  allowUnverifiedDangerous: boolean;
  prepare?: () => Promise<{
    targetHint?: RawActionShape;
    escrowPlanId?: string;
    escrowSemantics?: string;
  }>;
  dispatch: (boundary: { markDispatched(): void }) => Promise<T>;
  verify?: () => Promise<{
    verified: boolean | null;
    available: boolean;
    evidence?: Record<string, unknown>;
  }>;
  onEvent?: (event: ActionLifecycleEvent) => void;
}
```

语义：

1. `prepare` 在 reserve 前执行，可铸造 escrow、读取 amendment、收集 notary/focus/freshness/before 证据。
2. `reserveActionAttempt` 原子预留；拒绝时若已有 planId，调用 `abortPreDispatch(releaseReservation:false)`，不补偿、不烧 attempts。
3. `dispatch` 必须显式调用 `markDispatched()`，时点为最终工具守卫通过、物理写调用即将开始。
4. 未 mark 的异常 → `aborted-pre-dispatch`；已 mark 的异常 → `attempt-registered` + 补偿 hook。
5. `verify` 异常 → `{verified:null, available:false}`，继续结算，绝不抛出留悬账。
6. settlement 恰好一次；dry-run/双钥匙逃生门保持旧语义。
7. runner 返回 `phase / dispatched / boundaryCrossed / verification / settlement / trace / error`。
8. 补偿仍由 approval/reversalEscrow 既有 hook 执行；runner 记录 `compensation-requested` 事件，不重复触发补偿。

### 3. 与第一版 `runActionSpine` 的关系

- 保留 `runActionSpine` 作为轻量兼容入口。
- 修复其 verify 异常与 reservation-denied escrow 清理。
- 新 `runActionLifecycle` 复用同一 `reserveActionAttempt` / `settleActionAttemptDetailed`，不另造审批事实源。

### 4. 工具迁移

已迁移：

- `click_element`：危险令牌路径由 lifecycle 接管预留、显式边界、验证与结算；amendment/notary/focus/freshness/reversibility/before capture 仍在工具内准备，并通过 `prepare` 把 target/escrow 事实交给 runner。
- `type_text`：legacy、显式 surface 与原子髓鞘路径共用 lifecycle；保留敏感输入闸、焦点/选区、UIA/OCR、脱敏、verifiedFacts 与旧输出形状。
- `scroll_page`：保留方向/数量校验、闭环行列表证据、边界话术与 surface 同源校验；原子路径经 `onDispatchBoundary` 标记，旧路经 `system.scroll` 最终 dispatchGuard 标记。
- `press_hotkey`：保留 effective-key snapshot、Action Gate、黑名单、焦点/surface、选族验证、语义判决与审批结算；原子与旧路均显式跨越物理边界，reservation denied 保持旧 `ACTION_REQUIRED` 方言。
- `click_mouse` / `drag_mouse`：采用 deferred lifecycle，工具继续拥有 effect/intent/OCR semantic 与 transport 三元组世界判决，lifecycle 只接管一次预留、显式物理边界与恰好一次结算；默认关保留原手工路径，开启后保留 amendment、notary、focus/surface、freshness、reversibility、actionDynamics 与旧输出方言。
- `replay_actions` / `replayOneVerified` / `run_skill`：新增延迟结算 session，宏循环在同 surface 前后证据与 dead-step 判决后 finalize；崩溃兜底恰好结算一次，bound target、notary 见证与 `PARTIAL_FAILURE` 方言保持。
- `gatedReplayOne`：有 `verifyEffect` 时由 lifecycle 预留、显式边界并结算后写 journal；无 `verifyEffect` 时保留旧 deferred reservation 合同，避免提前结算。
- autonomy `createExecute`：policy click/type/scroll/hotkey/drag 与 macro 物理步各建一个 `dangerous:false`、无 token 的 deferred lifecycle；最终守卫通过后标记边界，action 结束后按 `ExecOutcome` 恰好 finalize 一次。lifecycle 只是边界/审计 sidecar，不是任务成功 oracle。

架构位置：通用 lifecycle 核心已中立化到 `src/actionLifecycle.ts`，`src/tools/actionLifecycle.ts` 仅保留兼容再导出；autonomy 从根模块导入，不再出现 `autonomy → ../tools/actionLifecycle` 反向依赖，W8 架构③保持原执法强度。

兼容边界：

- `replayOneTraced` 仍是直接执行原语；默认关或未提供 lifecycle 时保留旧 token/hint 返回合同。
- `run_skill` 复用 `replayOneVerified`，不另建第二套预留/兑换；sandbox / actor-skill 复用 `gatedReplayOne`。

实现边界：当前 `prepare` hook 只承接 runner 所需的 target/escrow 事实，大部分 amendment、notary、focus、freshness、before capture 与输出后处理仍留在各工具内；这是为了保持默认关字节级 parity，并不意味着这些前置阶段已经全部收敛进 runner。

### 5. 配置

- `actionSpineLifecycle: boolean = false`
- 仅控制新 runner/state machine 接线；不改变审批、公证、可逆性、新鲜度或验证开关。
- 显式注入的 lifecycle port 优先于配置构造。
- `actionSpineLifecycleAudit: boolean = false`：仅在 lifecycle 开启时额外写一条有界脱敏 `ACTION_LIFECYCLE` journal marker；默认关零 journal 行、零磁盘 I/O、零工具输出变化。
- `actionSpineCompensationLifecycle: boolean = false`：仅在开启时构造 per-plan compensation tracker 并观察既有 reversalEscrow；不执行补偿、不替代 ledger/WAL。`actionSpineLifecycleAudit=true` 时终局额外写一条脱敏 `ACTION_COMPENSATION` marker。
- `actionSpineCompensationWaitMs: number = 0`：域 `0..5000`；自动 runner 在登记补偿后最多等待该毫秒，超时返回当前快照。deferred finalize 保持同步，等待故障 fail-open，默认关零等待。

### 6. 审计持久化

已实现 [Action Lifecycle Audit Persistence 设计](action-lifecycle-audit-design.md)：lifecycle `finish` 时恰好写一条 `ACTION_LIFECYCLE` marker，携带防御式 trace/invariants、边界与结算摘要；deferred runner 在 finalize 前不写、finalize 幂等不重复写。trace reason 收紧为 reason code，prepare/dispatch 异常原文只保留在 outcome.error，不进入 trace/marker；token 只存 SHA-256 前 8 位。journal、processScore、PROV 与 doctor marker 白名单已同步，marker 永不进入动作重放或过程评分动作步，journal 写失败 fail-open。

### 7. 可验证补偿生命周期

已实现 [Compensation Lifecycle 设计](compensation-lifecycle-design.md)：

- `approval.consume` / `attemptFailed` 可选携 `planId`，Action Spine 全路径透传，旧 token-only 调用兼容；同 token 重铸后，旧 settlement 不会关闭或补偿新预案。
- 中立 `CompensationLifecycleMachine` + per-plan tracker 观察既有 `reversalEscrow`，覆盖 claim、step、verify、verified/unverified/failed/degraded/human-attention 与 crash-recovery。
- Action Lifecycle 只登记观察，不重复执行补偿、不阻塞 finish；`actionSpineCompensationLifecycle=true` 时根组合注册 observer，`actionSpineLifecycleAudit=true` 时终局恰好写一条脱敏 `ACTION_COMPENSATION` marker。
- marker 不入动作重放、过程评分或 PROV activity；raw token、keys、labels、targets、description 与异常全文不落链。
- 动态 receipt getter、纯恢复策略与有界等待已落地；`click_element`、`type_text`、`scroll_page`、`press_hotkey` 自动路径仅在开启且存在 receipt 时追加脱敏 `state_anchor.compensation`。`click_mouse` / `drag_mouse` 随后在 deferred finalize 的真实 receipt 上接入同一锚点，drag catch 保持历史字符串方言；replay 随后通过 `gateByReversibility` 在 reserve 前 mint exact plan，并把 planId 贯穿 reserve/settle，macro、run_skill 与 sandbox 只聚合 halted step 的真实 receipt。`verified` 只表示可重新感知后再决定，`unverified/degraded/unknown` 禁止盲重试；autonomy 补偿查询不在本版范围内。

## 验收标准

- 状态机非法转换、FIFO、防御式快照、秘密不落 trace。
- runner 覆盖：prepare 失败、reserve denied、边界前异常、边界后异常、verify 异常、verified consume、no-effect retry、dry-run/逃生门。
- reservation denied 且已有 escrow plan 时预案被 abort，不触发补偿。
- 恰好一次 settlement；并发同令牌第二次在物理派发前被拒。
- `click_element` 开启新生命周期后现有输出方言与安全断言不回归。
- `type_text`、`scroll_page`、`press_hotkey` 开启后 legacy/surface/atomic 路径只派发一次，边界标记准确，verify 异常不悬账。
- `click_mouse` / `drag_mouse` 开启后只预留一次、跨边界一次、finalize 一次；pre-dispatch 失败不烧 attempts，post-boundary 不确定登记失败且可重试，semantic/intent/transport mismatch 不消费同意。
- replay 开启后物理步只预留一次、显式跨越一次边界、恰好 finalize 一次；pre-dispatch 失败 attempts=0，post-boundary 不确定 attempts=1 且可重试。
- lifecycle 审计开启后每个实例恰好一条 `ACTION_LIFECYCLE` marker；默认关零新增行，marker 不入动作视图/评分/PROV activity，原始 token 与异常全文不落链。
- 失败路径 trace 必须依次记录 `settling`、`settled`，再进入 `aborted` 或 `failed`，不得产生非法转换 invariant。
- 默认关时原对象无新增键、无额外探活/截屏/审批调用。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、genesis、diff 闸通过。

## 实现与验证证据（2026-12-04）

- 通用 lifecycle 核心位于 `src/actionLifecycle.ts`；`src/tools/actionLifecycle.ts` 是兼容再导出。autonomy 从根模块导入，W8 架构③仍禁止 `autonomy → ../tools`，未增加白名单。
- 已迁移通道：`click_element` 危险令牌路径、`type_text`、`scroll_page`、`press_hotkey`、`click_mouse`、`drag_mouse`、replay/skill/gated replay，以及 autonomy policy 与 macro 物理步。
- autonomy lifecycle 固定 `dangerous:false`、无 token、settlement `not-applicable`；每个真实物理步恰好一次 deferred finalize，marker 仍受 `actionSpineLifecycleAudit` 控制。
- 补偿 lifecycle 已补齐精确 `planId` 绑定、中立状态机/per-plan tracker、reversalEscrow observer 与脱敏 `ACTION_COMPENSATION` marker；执行仍由 escrow 唯一拥有，tracker 不替代 ledger/WAL。durable binding 进一步为 plan/WAL/ledger 增加 canonical `surface` 与 `targetDigest`，dispatch gate 在簿记变异前强校验，pointer/replay 从当前 action 传入 binding，输出只披露 surface 与 `target_bound`。
- 最终聚焦：生命周期/架构/autonomy/runtime **160/160**，补偿核心/tracker/集成 **59/59**，扩展 approval/escrow/replay/lifecycle **226/226**，补偿恢复/四工具锚点 **100/100**，pointer/replay/生命周期 **98/98**，replay escrow binding **87/87**，durable binding 扩展回归 **200/200**（最终加固复跑 **97/97**）；完整 Node **6719 tests / 6710 pass / 0 fail / 9 skipped**（113689.4582ms）；完整 Python **1295 tests OK（2 skipped）**。
- typecheck PASS；build **398 files / 7107 KiB**、contentDigest **`2d5c1018133b`**；源码 smoke **396 modules**，dist smoke **397 modules + 398 hashes** 一致。
- 配置文档 **209 字段 / 219 行**；遍历 **1167/1167**、wiring **762/762**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 大部分 amendment、notary、focus、freshness、before capture 与输出后处理仍留在工具/runtime 内；lifecycle 主要统一预留、显式边界、延迟结算与审计，不宣称广泛任务成功率提升或同业最优。

## 不做的事

- 不把生命周期 sidecar 变成完成 oracle。
- 不绕过 Action Gate、审批、notary、freshness、focus/surface、verifier 或输入保持。
- 不把补偿 hook 的 fire-and-forget 伪装成已补偿成功。
- 不在第一版自动迁移所有工具；逐通道迁移并以回归证据推进。
- 不宣称本设计完成“世界上最好的 computer use”；它只收口一个可验证的执行生命周期缺口。
