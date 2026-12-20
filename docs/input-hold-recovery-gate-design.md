# Input Hold Recovery Gate for Autonomy

## 动机

Durable input-hold recovery 已经能披露 `held`、`acquire-unknown`、`release-unknown`、`release-failed` 与 `expiry-unverified`，但自主环此前只把 durable Action Lifecycle recovery 接入派发前安全链。一个未闭合的 host 输入租约可能改变热键有效和弦、键入目标或鼠标按钮状态；在未核对物理 active holds 前继续自主派发，会把“历史不确定”变成新的物理动作。

本设计在既有 `autonomyRecoveryGate` 上增加 input-hold 分支：当 `autonomyRecoveryGate=true` 且 `actionSpineInputHoldLifecycle=true` 时，自主运行与续跑先读取 hold WAL，再对唯一可安全观察的 `expiry-unverified` 状态做新鲜物理核对。

## 非目标

- 不自动 release、release-all、重试获取或补偿任何 hold。
- 不修改 WAL、锁目录、owner token、服务端 active holds 或 audit。
- 不把 TTL 到期、WAL `settled` 或空截图当作物理释放证明。
- 不新增配置开关；复用 `autonomyRecoveryGate` 与 `actionSpineInputHoldLifecycle`。
- 不把 host input-hold 语义外推到 Android surface；input hold 事件本身只接受 `host:0`。
- 不把 recovery gate 当作任务成功 oracle。

## 决策表

| WAL / 物理事实 | 决策 | reason code |
| --- | --- | --- |
| query 抛错、`FAILED`、quarantine、eviction、truncation、integrity issue | fail-closed，零派发 | `input-hold-history-integrity-unknown` |
| `orphan` / `duplicate` / `incomplete` | fail-closed，零派发 | `input-hold-history-integrity-unknown` |
| `acquire-unknown` | 人工/Agent 明确核对并处理，零派发 | `input-hold-acquire-unknown` |
| `release-unknown` | 人工/Agent 明确核对并处理，零派发 | `input-hold-release-unknown` |
| `release-failed` | 人工/Agent 明确处理，零派发 | `input-hold-release-failed` |
| `held` 且未过 TTL | 要求显式 release，零派发 | `input-hold-still-held` |
| `expiry-unverified` | 进入有界物理再观察；不修改 WAL | `input-hold-expiry-unverified` |
| `released` 或无未闭合记录 | 不阻塞 | — |
| `expiry-unverified` + 新鲜同 host surface + active holds 为空 | 允许继续派发，WAL 仍保持未闭合历史 | — |
| `expiry-unverified` + active holds 非空 | 禁止派发，最多重观察 3 次 | `input-holds-still-active` |
| `expiry-unverified` + active holds 不可读 | 禁止派发，最多重观察 3 次 | `input-hold-state-unreadable` |
| `expiry-unverified` + surface 未知 | fail-closed | `input-hold-surface-unknown` |
| `expiry-unverified` + 显式 Android surface | host 租约不适用，放行 | — |

`wal-missing` 按完整性未知处理；启用 gate 的部署必须保留可读 hold WAL。首版不把“文件缺席”偷换成“从未有过 hold”。

## 架构

### 1. 纯 WAL 门禁

新增 `src/autonomy/inputHoldRecoveryGate.ts`：

- `evaluateAutonomyInputHoldRecoveryGate(...)` 只调用 `queryDurableInputHoldRecovery`，返回 `pending: InputHoldRecovery[]` 或封闭失败。
- 只把 `expiry-unverified` 交给物理再观察；其他未闭合分类直接阻断。
- 输出只含封闭 reason code 与固定文案，不返回 raw hold id、target、路径或异常全文。

### 2. 新鲜物理核对

`reviewAutonomyInputHoldRecovery(...)` 在自主环获得新鲜全量截图后调用：

- 仅 host surface 适用；显式 Android surface 直接放行，surface 未知 fail-closed。
- 要求 `snapshot.takenAt >= max(pending.lastAt)`，旧帧不能确认新物理状态。
- 调用注入的 `getInputHolds()`；任何 active hold 都存在时都不放行，避免未跟踪租约改变有效热键。
- 空 active holds 只证明“本次派发前物理状态安全”，不回写 WAL、不把 `expiry-unverified` 改成 `released`。
- 三次失败后升级 `recovery-review`，零后续派发。

### 3. 自主环接线

- `runPilotLoop` 在既有 Action Lifecycle recovery gate 之后、`buildAutonomyStack` 与 `resumeGranted` 消费之前执行 input-hold WAL gate。
- `human-review` 返回 `ACTION_REQUIRED`；integrity 返回 `FAILED`。
- `pending` 随 `initialInputHoldRecovery` 传入 `autoPilot`。
- `autoPilot` 在 pending 期间禁止 perception-gate skip，必须先获得新鲜全量感知，再核对 active holds。
- `RuntimeDeps` / `AutonomyDeps` 透传只读 `inputHolds.getInputHolds` 端口；显式注入优先，缺席时生产栈使用 system 端口。
- 默认关或未启用 input-hold lifecycle 时零新增查询、零输出变化、零额外服务调用。

## 失败与边界

| 情况 | 行为 |
| --- | --- |
| hold WAL 缺失/损坏/截断/驱逐 | fail-closed，不派发 |
| `held` 未到 TTL | 要求显式 release |
| TTL 已过但 WAL 无终局 | 必须新鲜观察 active holds 为空 |
| active holds 非空 | 禁止派发，3 次后人工复核 |
| active holds 读取失败 | 禁止派发，3 次后人工复核 |
| 旧帧或错 surface | 继续有界再感知 |
| Android 显式 surface | host hold 不适用 |
| Evidence Graph / planner 故障 | 不影响主 gate |
| 服务端重启导致旧 lease 消失 | 只有新鲜空 active holds 可放行，WAL 仍不伪造 released |

## 可证伪验收

- 默认关时自主环零 hold WAL 查询、零 active-hold 读取、输出形状不变。
- `autonomyRecoveryGate=true` + `actionSpineInputHoldLifecycle=true` 时，`held` 在物理派发前返回 `ACTION_REQUIRED`。
- integrity unknown、orphan、duplicate、incomplete、acquire/release unknown、release-failed 全部零派发。
- `expiry-unverified` 在新鲜同 host surface 且 active holds 为空时放行，但 WAL 字节不变。
- active holds 非空或不可读时最多重观察 3 次，随后 `recovery-review`。
- 显式 Android surface 不因 host hold WAL 阻断；未知 surface fail-closed。
- `runPilotLoop` 在 `buildAutonomyStack` 与 `resumeGranted` 前完成 gate。
- 真实子进程 SIGKILL 后，gate 不夺 stale lock、不改 WAL/owner/active-holds/audit 字节。
- 完整 Node/Python、typecheck、build、smoke、traversal、wiring、cycle、discard、genesis、diff 全绿。

## 暂缓项

- Evidence Graph 的 input-hold recovery 投影与 planner 降权可在主安全链稳定后追加。
- 自动释放崩溃后的 hold 仍需独立安全策略。
- 真实 Linux/macOS/Android GUI hold E2E 仍需对应设备与 runner。

## 实施结果与验证（2026-12-04）

首版已落地，默认关保持旧路径：

- `src/autonomy/inputHoldRecoveryGate.ts`：纯 WAL gate 与新鲜物理核对分离；held/acquire-unknown/release-unknown/release-failed 转人工，integrity unknown fail-closed，仅 expiry-unverified 进入物理再观察。
- `runPilotLoop` 在既有 Action Lifecycle recovery gate 之后、`buildAutonomyStack` 与 `resumeGranted` 消费之前执行 input-hold gate；`human-review` 返回 `ACTION_REQUIRED`，integrity 返回 `FAILED`。
- `autoPilot` 在 pending 期间禁止 perception-gate skip，必须先获得新鲜全量感知，再读取 active holds；空租约放行但不改写 WAL，非空/不可读/旧帧/未知 surface 有界重试，3 次后 `recovery-review`。
- `buildAutonomyStack` 仅在两个 recovery 开关同开时注入 `inputHolds` 观察端口，显式注入优先；显式 Android surface 不读取 host active holds。
- 真实子进程 SIGKILL 后，WAL gate 将 held 租约转人工；过期查询只返回待核对记录，新鲜空 active holds 可放行，查询与核对前后 WAL、stale lock/owner、active-holds 与 audit 夹具字节不变。

聚焦执法：

- 纯 gate：**9/9**。
- autonomy/runPilotLoop 集成：**8/8**。
- 真实子进程 crash/restart gate：**1/1**。
- 扩展 input-hold/recovery 回归：**38/38**。
- 完整 Node：**6845 tests / 6836 pass / 0 fail / 9 skipped**（120618.5795ms）。
- 完整 Python：**1295 tests OK（2 skipped）**。
- typecheck：PASS。
- build：**407 files / 7276 KiB**，contentDigest **`ec6fdc2c4da0`**。
- 源码 smoke：**405 modules**；dist smoke：**406 modules + 407 hashes**，全部一致。
- 遍历 **1192/1192**；wiring **768/768**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

边界：本版只证明进程崩溃后的租约恢复门禁与派发前物理核对，不自动释放、不回写未闭合历史、不模拟真实断电；没有真实 Linux/macOS/Android GUI runner 或设备，因此不宣称跨平台真实 hold E2E、广泛任务成功率提升或同业最优。
