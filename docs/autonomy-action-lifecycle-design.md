# Autonomy Action Lifecycle Integration Design

## 定位

自主环 `createExecute` 的 click/type/scroll/hotkey/drag 与宏步在设计前直接调用 `system.*`，绕过 Full Action Spine Lifecycle 的显式物理边界与 `ACTION_LIFECYCLE` 审计 marker。其安全链（宪法、actionGate、freshness、surface、focus、input holds、验证）仍在，但生命周期 trace 不覆盖自主通道。

本设计把自主物理派发接入同一 lifecycle，保持 `actionSpineLifecycle=false` 时旧路径逐字节不变。自主动作在上层宪法已裁决，执行面无审批令牌可消费，因此 lifecycle 固定 `dangerous=false`、无 token、settlement 为 `not-applicable`；它只负责显式边界、有界 trace 与可选审计，不成为成功 oracle。

## 设计前现状矩阵

| 通道 | 当前派发 | 最终守卫 | 世界判决 | lifecycle |
| --- | --- | --- | --- | --- |
| policy click | `clickAt` → `system.clickMouse[_Surface]` | `assertQueuedSemantic` + system guard | ROI/全屏/UIA + 网格重试 | 无 |
| policy type | `system.typeText` | freshness + 可选 UIA value | ROI/全屏 + UIA value | 无 |
| policy scroll | `system.scroll` | freshness | 稳态/行位移 + OCR 集合 | 无 |
| policy hotkey | `system.pressHotkey` / deps port | freshness + effective-key guard | ROI/全屏 + F2 UIA | 无 |
| policy drag | `dragAt` / deps port | freshness + system guard | ROI/全屏 | 无 |
| macro click/drag/type/scroll/hotkey | `macroDispatch` → system | actionGate + freshness + system guard | 宏级 dHash 抽查 | 无 |
| input holds / DOM drivers | 专用端口 | 各端口自有门 | 端口回执 | 首版不纳入 |

## 目标契约

### 1. 配置与依赖

- 复用 `actionSpineLifecycle` 与 `actionSpineLifecycleAudit`，不新增配置字段。
- `RuntimeDeps` 新增可选 `actionSpineLifecycle?: boolean`、`actionSpineLifecycleAudit?: boolean`。
- `buildAutonomyStack` 仅在配置为 true 且调用方未显式注入时补挂；默认关不新增 deps 键、不增加 journal 行或守卫调用。
- 显式注入优先；false 不被配置 true 覆盖。

### 2. 延迟 lifecycle session

每个真实物理派发创建一个 `runActionLifecycleDeferred` session：

- `dangerous:false`、无 token、`dryRun:false`、`verifyActions:true`。
- `actionKey` 使用封闭 code，如 `autonomy:click`、`autonomy:type`、`autonomy:scroll:down:5`、`autonomy:hotkey`、`autonomy:drag`、`macro:click_mouse`；不包含 typed text、URL、OCR、keys 或自由文本。
- `targetHint` 只带 tool 与固定 surface；windowId 取宿主可信身份。
- dispatch 必须显式 `markDispatched()`，时点为最终 guard 通过后、system 物理写调用前。
- guard 组合律：先执行原 guard，再标记边界；原 guard 抛错时不标记。默认关不组合新 guard。
- 若 dispatch 抛错，保留原始异常对象身份，`StaleDispatchError` 仍走既有 terminal/no_effect 方言。
- 若 lifecycle 开启但物理 dispatch 未跨边界，fail-closed 为 error，不伪报 `physicalDispatches`。

### 3. 世界判决后 finalize

`createExecute` 在每个 action 处理器返回后统一 finalize 本 action 的全部 pending session：

- `progress` → `worldVerified:true`、`available:true`、reason `autonomy-progress`。
- `no_effect` → `worldVerified:false`、`available:true`、reason `autonomy-no-effect`。
- `error` 或处理器异常 → `worldVerified:false`、`available:false`、reason `autonomy-error`。
- finalize 幂等且恰好一次；pre-dispatch 失败已由 runner 自动 abort，不重复结算。
- 宏链每步一个 session，链结束后按宏整体结局 finalize；链中异常由外层 catch 收敛，无永久 in-flight。

### 4. 派发通道

首版纳入：

- policy click（首发、网格重试、type 聚焦点击、F2 恢复点击）；
- policy type/scroll/hotkey/drag；
- macro 的 click/drag/type/scroll/hotkey 物理步。

首版不纳入：

- input hold/release 专用端口；
- 浏览器 DOM file/choice 驱动；
- 观察性动作（inspect/ask_vlm/declare/wait）。

这些通道保留原安全与输出语义，后续按真实审计需求逐项接入。

## 安全与兼容约束

- 不绕过宪法、actionGate、freshness、surface director、focus/UIA、input holds、黑名单或既有验证。
- 默认关不得增加 system guard 调用、journal 行、deps 键、截图或输出字段。
- lifecycle 不持有审批令牌，不调用 approval reserve/consume/attemptFailed。
- marker 仍受 `actionSpineLifecycleAudit` 控制；仅开 lifecycle 不开 audit 时零 journal 行。
- 原 `StaleDispatchError` 身份必须保留，否则 freshness 终态与宏停止语义会回归。
- 不把 lifecycle marker 当作任务成功证据；`ExecOutcome` 与验证链仍是事实源。

## 验收标准

- 默认关：现有 autonomy/runtime/macro/surface 套件零新增 marker、零输出键变化、零额外 guard。
- 开启后 policy click/type/scroll/hotkey/drag 各恰好一条 marker，boundaryCrossed=true，settlement=not-applicable。
- pre-dispatch freshness/guard 拒绝：零物理派发，marker 为 aborted，`physicalDispatches` 不虚增。
- post-dispatch no_effect/error：marker reason 分别为 `autonomy-no-effect` / `autonomy-error`，恰好一次 finalize。
- macro 每个物理步一条 marker；宏中止/异常时全部 pending session 收敛。
- surface 固定时 marker surface 与真实派发一致；token/typed text/URL/OCR/keys 不落 marker。
- `buildAutonomyStack` 配置接线与显式注入优先有行为测试。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、discard、genesis、diff 闸通过。

## 不做的事

- 不把审批结算引入自主执行面；宪法审批仍在 execute 之前。
- 不把前置安全链强行搬进 lifecycle runner。
- 不首版纳入 input holds 与 DOM 驱动。
- 不宣称本设计完成“世界上最好的 computer use”；它只补齐自主物理派发的生命周期审计缺口。

## 实现状态（2026-12-04）

- `RuntimeDeps` 新增 `actionSpineLifecycle` / `actionSpineLifecycleAudit`；`buildAutonomyStack` 仅在配置为 true 且调用方未显式注入时补挂，显式 false 优先。
- `createExecute` 对 policy click（首发、网格重试、type 聚焦、F2 恢复）、type/scroll/hotkey/drag 与 macro click/drag/type/scroll/hotkey 使用 `runActionLifecycleDeferred`。每个真实物理步一个 session，`dangerous:false`、无 token、settlement 为 `not-applicable`。
- 边界标记发生在原最终守卫通过后、system 物理写调用前；guard 抛错不标记。lifecycle 开启但未跨边界时 fail-closed 为 error，不虚增 `physicalDispatches`。
- action 结束后按真实 `ExecOutcome` 统一 finalize：`progress` / `no_effect` / `error` 分别映射 `autonomy-progress` / `autonomy-no-effect` / `autonomy-error`；finalize 幂等，宏链每步一条 marker。
- 默认关保持旧路径；policy scroll 的队列内语义守卫在默认关与开启时都保留，开启时只是在原 guard 成功后追加边界标记。
- 通用 lifecycle 核心中立化到 `src/actionLifecycle.ts`，`src/tools/actionLifecycle.ts` 仅保留兼容再导出；autonomy 不再反向 import tools，W8 架构③未放宽。
- 首版不纳入 input holds、DOM file/choice 驱动与观察性动作；lifecycle 仍不是任务成功 oracle。

## 验证证据（2026-12-04）

- 聚焦：`autonomy.actionLifecycle + w8.arch + actionLifecycle + w1exec` **160/160 pass**；其中新增 scroll 默认关语义守卫与 lifecycle 开启时“先 guard、后 boundary”回归。
- 完整 Node：**6644 tests / 6635 pass / 0 fail / 9 skipped**（114084.8482ms）。
- 完整 Python：**1295 tests OK（2 skipped）**。
- `npm run typecheck`：PASS。
- `npm run build`：PASS，**393 files / 7059 KiB**，contentDigest **`9aeeb50b598d`**。
- 源码 smoke：**392 modules clean**；dist smoke：**392 modules + 393 hashes verified**。
- 遍历：**1155/1155**；wiring：**756/756**；cycle：**0 value-only cycles**；discard：**30/30 fields**；genesis：**虚报/实跑异常 0 条**。
- 本版证明自主物理派发的边界、延迟结算与审计接线；不证明真实跨平台 GUI E2E、广泛任务成功率提升或“世界上最好的 computer use”。
