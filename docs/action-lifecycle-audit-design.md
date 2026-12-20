# Action Lifecycle Audit Persistence Design

## 定位

Action Lifecycle 已有有界相位/事件 trace、显式物理边界与恰好一次结算，但 trace 只活在调用方内存中，生产 `onEvent` 无接线，工具返回后无法从防篡改 journal 复核一次动作是否预留、跨边界、验证或结算。另一方面，异常路径把原始 `error.message` 写入 trace reason；一旦持久化，可能泄漏 typed text、URL、OCR snippet、token 或其他自由文本。

本设计把 lifecycle trace 收敛为**可选、有界、脱敏、恰好一条**的 journal marker，并把 trace reason 收紧为 reason code。`actionSpineLifecycleAudit=false` 缺省关闭；开启后不改变审批、派发、验证、结算或工具输出，只增加审计存证。

## 现状与缺口

| 面 | 现状 | 缺口 |
| --- | --- | --- |
| trace | `ActionLifecycleMachine` 内存 FIFO，默认 128 条 | 无生产持久化，调用方普遍丢弃 |
| 事件回调 | `onEvent?: (event) => void` | 生产零接线 |
| reason | `clean(message, 64)` 接受自由文本 | 持久化会泄漏异常原文 |
| journal | `appendMarker` 哈希链 + `MARKER` 隔离 | 无 lifecycle marker 类型 |
| 评分/PROV | marker 白名单副本 | 新 marker 必须同步，否则被误算动作 |
| 默认行为 | `actionSpineLifecycle=false` | 新审计必须继续零行为 |

## 目标契约

### 1. 显式审计开关

- 新增 `actionSpineLifecycleAudit: boolean = false`。
- 只有 `actionSpineLifecycle=true && actionSpineLifecycleAudit=true` 才写 marker。
- 默认关不得增加 journal 行、磁盘 I/O、工具输出键或审批调用。
- replay/replayGate 配置面同步携带该开关；旧配置缺席等价 false。

### 2. reason code 收紧

- `ActionLifecycleEvent.reason` 只接受 `[a-z0-9][a-z0-9._-]{0,63}`。
- prepare/dispatch 异常不再把 `error.message` 写入 trace；分别使用固定 `prepare-failed` / `dispatch-failed`。
- 调用方 finalize reason 统一为 kebab-case code；非法 reason 在入 trace 与 settlement 前降级为 `invalid-reason`，原始错误只保留在 outcome.error/工具既有错误面。
- token 继续只以 SHA-256 前 8 位入 trace/marker。

### 3. 单条 `ACTION_LIFECYCLE` marker

每个成功进入 lifecycle 的实例在 `finish` 时恰好写一条：

```ts
{
  kind: 'ACTION_LIFECYCLE';
  ok: boolean;
  actionKey?: string;
  phase: string;
  dispatched: boolean;
  boundaryCrossed: boolean;
  settlement: string;
  tokenId?: string;
  planId?: string;
  surface?: string;
  windowId?: string;
  trace: ActionLifecycleAuditTraceEvent[];
  invariants: string[];
}
```

约束：

- trace 直接来自 machine 的防御式快照，最多 128 条；invariants 最多 32 条。
- marker 只含 phase/kind/at/签名/标识/reason code/verdict，不含原始 args、typed text、URL、OCR、token 或自由文本。
- deferred lifecycle 在 finalize 前不写；finalize 幂等，重复调用不重复写。
- journal 写入 fail-open：append 抛错/拒绝不得改变动作结果或结算。
- marker 走 `appendMarker`，status 恒为 `MARKER`，永不进入 `ACTION_TOOLS`、技能归纳或过程评分动作步。

### 4. 白名单同步

- `journal.ts MARKER_TOOLS` 加入 `ACTION_LIFECYCLE`。
- `processScore.ts` marker 副本同步，保持同源锁。
- `prov.ts` marker 集合同步完整白名单，PROV 不把 lifecycle 审计当工具动作。
- doctor marker 状态检查同步新成员。

## 验收标准

- 默认关：现有 lifecycle/tool/replay 套件零新增 journal 行、零输出键变化。
- 自动 runner：成功、prepare 失败、reserve denied、边界前/后失败、verify 异常各恰好一条 marker。
- deferred runner：finalize 前零 marker，finalize 后一条，重复 finalize 仍一条。
- marker 经哈希链 `verify()` 完整，`journal.list(true)` 动作视图不含它，processScore 记 marker 而非 action，PROV 无对应 activity。
- 原始 token 与含秘密的异常文本不出现在 marker JSON；trace reason 为固定 code。
- journal 写失败不改变 lifecycle `ok/settlement/phase`，不产生未处理拒绝。
- 至少一个 live tool 与一个 replay 路径证明配置接线真实生效。
- 完整 Node/Python、typecheck、build、smoke、traversal、wiring、cycle、discard、genesis、diff 闸通过。

## 实施证据

- `actionSpineLifecycleAudit=false` 缺省关闭；`runActionLifecycle` 与 `runActionLifecycleDeferred` 只在 hooks.audit=true 时于 finish 写一条 marker。
- live `click_mouse` / `drag_mouse` 的 fallback/atomic/surface 路径与 replay lifecycle 均有真实接线执法；deferred finalize 前零 marker、重复 finalize 仍一条。
- 自动 runner 的成功、prepare 失败、reserve denied、边界前/后失败、verify 异常，以及 deferred 幂等 finalize、reason 脱敏、journal 写失败 fail-open 均有聚焦执法。
- marker 经 journal 哈希链 `verify()` 完整，`journal.list(true)` 动作视图不含它；processScore 记 marker 而非 action，PROV 无对应 activity。
- 原始 token 与含秘密异常文本不出现在 marker JSON；trace reason 为 `prepare-failed` / `dispatch-failed` / `verification-error` / `invalid-reason` 等 code。
- 最终执法：生命周期/审计/指针/replay/评分/PROV 聚焦 **314/314**；完整 Node **6630 tests / 6621 pass / 0 fail / 9 skipped**（110655.3502ms）；完整 Python **1295 tests OK（2 skipped）**；typecheck exit 0；build **391 files**、7053 KiB、contentDigest **`99358e9bd992`**；源码 smoke **390 modules**，dist smoke **390 modules + 391 hashes** 全部一致；配置文档 **207 字段 / 217 行**；遍历 **1153/1153**、wiring **756/756**、cycle **0 value-only cycles**、discard 通过、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版只补执行审计与脱敏缺口，不改变生命周期审批/结算语义，不宣称真实任务成功率提升或同业最优。

## 不做的事

- 不把 lifecycle marker 当作动作成功 oracle；世界判决仍归工具/步循环。
- 不持久化原始 args、截图、OCR、typed text、URL、token 或异常全文。
- 不改变 `actionSpineLifecycle` 的审批/结算语义。
- 不宣称本设计完成“世界上最好的 computer use”；它只补上可复核的执行审计缺口。
