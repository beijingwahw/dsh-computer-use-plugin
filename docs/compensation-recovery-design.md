# Compensation-Aware Tool/Host Recovery Design

## 定位

Compensation Lifecycle 已能观察 `reversalEscrow` 的 claim、step、verify 与终局，但当前 tracking receipt 的 `snapshot` 是创建时快照；工具又丢弃 `lifecycle.compensation`，调用方无法区分“补偿仍在执行”“补偿已验证”“补偿不可证”“需要人工”。这会让危险 no-effect 后的重试依赖猜测。

审计同时确认：autonomy 的直接物理 session 固定 `dangerous:false`、无审批令牌、无 escrow plan，因此 `autoPilot` 没有补偿状态可查。把恢复策略接进 autonomy 会是虚构依赖；正确边界是**危险工具/Action Lifecycle 调用方与宿主恢复层**。

本设计补齐动态状态、纯恢复策略、可选有界等待与脱敏输出锚点；不执行补偿、不替代 escrow ledger/WAL、不把补偿当作任务成功。

## 现状与缺口

| 面 | 当前事实 | 缺口 |
| --- | --- | --- |
| Receipt | `track()` 返回创建时 `snapshot` 与 `done` | 后续终局不可同步读取 |
| 工具 | `runActionLifecycle` / deferred finalize 可返回 `compensation` | click/type/scroll/hotkey/pointer/replay 未消费 |
| 恢复 | 调用方看到 no-effect/FAILED | 无法判断补偿 in-flight/verified/unverified/degraded/human-attention |
| 等待 | tracker 有 per-plan `wait(planId, timeoutMs)` | 工具未选择性地有界等待 |
| 输出 | 工具有既有 `state_anchor` | 无紧凑、脱敏的补偿恢复锚点 |
| autonomy | 直接 session 无 escrow plan | 不存在可查询补偿，不应伪造接线 |

## 目标契约

### 1. 动态 receipt 状态

`CompensationTrackingReceipt.snapshot` 改为 getter，每次读取返回 tracker 当前防御式快照；`done` 仍在终局解析一次。重复 `track` 返回同一 receipt，不重复 request/event。

### 2. 纯恢复策略

新增中立纯函数：

```ts
type CompensationRecoveryDisposition =
  | 'wait' | 'retry-allowed' | 'blocked' | 'human-required' | 'unknown';

interface CompensationRecovery {
  planId: string;
  status: CompensationLifecyclePhase;
  disposition: CompensationRecoveryDisposition;
  reasonCode: string;
  acknowledgedAt: number | null;
}

function compensationRecoveryOf(
  snapshot: CompensationLifecycleSnapshot | null,
): CompensationRecovery | null;
```

映射律：

| 状态 | disposition | reason code | 调用方义务 |
| --- | --- | --- | --- |
| `requested/claimed/executing/verifying` | `wait` | `compensation-in-flight` | 禁止盲目重试，先等待/重新观察 |
| `verified` | `retry-allowed` | `compensation-verified` | 世界已回预案态，可重新感知后再决定 |
| `unverified` | `blocked` | `compensation-unverified` | 不得假装恢复，需独立观察或人工 |
| `degraded` | `blocked` | `compensation-degraded` | 未执行补偿，禁止盲重试 |
| `failed/human-attention` | `human-required` | `compensation-human-attention` | 停止自动重试并升级 |
| `finished` | 按保留 outcome 映射 | 同上 | 不因 finish 丢失事实 |
| null/未知 | `unknown` | `compensation-status-unavailable` | fail-closed，不得当作 verified |

`retry-allowed` 只表示“补偿已验证”，不表示原动作成功或任务完成。

### 3. 可选有界等待

新增配置 `actionSpineCompensationWaitMs: number = 0`，域 `0..5000`：

- `0`：保持当前非阻塞语义，工具立即返回 in-flight 状态。
- `>0`：自动 runner 在登记补偿后最多等待该毫秒；超时返回当前快照，不无限挂起。
- deferred runner 的 `finalize` 保持同步；调用方可显式调用 `waitForCompensation(receipt, timeoutMs)`，不在 finalize 内隐式等待。
- 等待使用 per-plan `done` 或硬上限 race，定时器 `unref`，失败 fail-open。

### 4. 脱敏输出锚点

工具只有在 `actionSpineCompensationLifecycle=true` 且实际存在 receipt 时，才在既有 `state_anchor` 增加：

```json
{
  "compensation": {
    "plan_id": "ESC-...",
    "status": "verifying",
    "disposition": "wait",
    "reason_code": "compensation-in-flight"
  }
}
```

可选 `acknowledged_at` 仅存时间戳。禁止 raw token、typed text、URL、OCR、keys、step label/target、description、reason 自由文本与异常全文。

默认关或 receipt 缺席时，工具输出逐字节保持旧形状。

### 5. 工具接入顺序

首版先接入自动 runner 通道：`click_element`、`type_text`、`scroll_page`、`press_hotkey`。pointer 已具备真实 escrow plan 与 deferred receipt，按 [Pointer/Replay Compensation Recovery Anchor 设计](pointer-replay-compensation-recovery-design.md) 接入结构化输出；replay 随后按 [Replay Escrow Plan Binding 设计](replay-escrow-plan-binding-design.md) 在 reserve 前 mint exact plan，并把真实 receipt 接入宏、技能与沙箱聚合，不能把审批令牌或 replay 输入携带的 planId 冒充补偿预案。

## 安全与兼容约束

- 不绕过 approval、reversibility lane、focus/surface、黑名单、WAL 或既有验证。
- 不把 `unverified` / `degraded` / `unknown` 当成功或可安全重试。
- 不把 `verified` 补偿当任务成功；必须重新感知并重新规划。
- 补偿等待不得改变审批结算、工具成功/失败语义或物理派发次数。
- observer/tracker/等待故障 fail-open，绝不阻断工具返回。
- 默认关零新增输出键、零等待、零 journal 行、零额外截屏。

## 验收标准

- receipt 同步读取能观察 request → in-flight → terminal，且重复 track 幂等。
- 纯策略覆盖 verified/unverified/degraded/failed/human-attention/in-flight/null。
- 有界等待在终局时提前返回，超时返回当前快照，进程不被定时器挂住。
- 工具开启后输出紧凑 `state_anchor.compensation`；默认关输出逐字节不变。
- raw token、keys、labels、targets、description、异常全文不进入输出锚点。
- 不接入 autoPilot：直接 autonomy session 无 escrow plan，测试证明零虚构查询。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、discard、genesis、diff 闸通过。

## 实施顺序

1. 动态 receipt getter + 纯恢复策略 + 核心执法。
2. 有界等待 helper + 配置域与文档。
3. 自动 runner 工具输出锚点接入 + 默认关 parity。
4. pointer 结构化输出锚点已接入；replay exact escrow plan 绑定与真实 receipt 聚合已落地，全量验证与证据已更新。

## 实现与验证证据（2026-12-04）

- `CompensationTrackingReceipt.snapshot` 已改为实时防御式 getter；`compensationRecoveryOf` 覆盖 in-flight、verified、unverified、degraded、failed/human-attention、finished outcome 与未知记录，未知状态 fail-closed。
- `waitForCompensation` 使用 per-plan `done` 与硬上限 race，定时器 `unref`；`actionSpineCompensationWaitMs` 域为 `0..5000`、缺省 `0`，默认关零等待。
- `compensationStateAnchor` 只输出 `plan_id/status/disposition/reason_code` 与可选 `acknowledged_at`，不携带 raw token、typed text、URL、OCR、keys、labels、targets、description 或异常全文。
- `click_element`、`type_text`、`scroll_page`、`press_hotkey` 的自动 lifecycle 路径已接入等待配置与可选输出锚点；`click_element` 行为测试覆盖开启/关闭形状与 verified recovery，四工具接线金丝雀覆盖 helper 与等待配置透传。无 receipt 的非危险 session 不伪造补偿锚点。
- `click_mouse` / `drag_mouse` 已在 deferred finalize 的真实 receipt 上接入结构化输出锚点；click 成功/兑换失败/catch 与 drag 成功/兑换失败均可披露补偿状态，drag catch 保持历史字符串方言。pointer 不隐式等待，锚点反映 finalize 当时 snapshot。replay 随后在 reserve 前 mint exact plan，并把真实 receipt 传播到 macro、run_skill 与 sandbox；默认关、lifecycle 关、无 `verifyEffect` 与 target mismatch 均零 mint。autonomy 直接执行面仍明确不查询补偿。
- 聚焦恢复/锚点回归 **100/100**，pointer/replay/生命周期回归 **98/98**，replay escrow binding **87/87**；完整 Node **6707 tests / 6698 pass / 0 fail / 9 skipped**（112330.4821ms）；完整 Python **1295 tests OK（2 skipped）**。
- typecheck PASS；build **397 files / 7098 KiB**、contentDigest **`399088bed04a`**；源码 smoke **395 modules**，dist smoke **396 modules + 397 hashes** 一致。
- 配置文档 **209 字段 / 219 行**；遍历 **1165/1165**、wiring **762/762**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版只补危险工具/宿主的补偿恢复可见性与有界等待，不执行补偿、不替代 ledger/WAL、不把 `retry-allowed` 当任务成功，也不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。

## 不做的事

- 不在首版把补偿策略接进无 escrow plan 的 autonomy 直接执行面。
- 不重写补偿执行器、WAL 或验证算法。
- 不把补偿状态当作任务完成 oracle。
- 不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。
