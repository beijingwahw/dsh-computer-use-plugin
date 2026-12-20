# Recovery Evidence Convergence Design

## 定位

Durable Action Lifecycle WAL 已经能记录 intent、physical boundary 与 settlement，`execution_recovery` 也能分类中断事实。但恢复事实目前停在工具/启动日志层：自主环续跑只恢复 `PilotStore` 的判据账与轨迹摘要，不查询 WAL；Evidence Graph 重启后为空，也不知道上一次物理派发是否已经越过边界。

这留下一个高杠杆正确性缺口：进程在 boundary 与 settlement 之间崩溃后，`autonomy_resume` 可能在没有“该动作可能已生效”证据的情况下重新派发。本设计把 durable recovery 事实收敛为**运行级关联、只读证据投影与自主环派发前恢复闸门**。

## 现状审计

| 面 | 已有能力 | 缺口 |
| --- | --- | --- |
| Durable lifecycle event | lifecycleId、actionKey、surface、windowId、tokenId、planId、traceDigest | 无 pilot run 关联；无法回答“这次中断属于哪个 resume token” |
| Recovery query | surface/classification 过滤、分类计数、封闭建议 | 无 runId 过滤；自主环未消费 |
| Evidence Graph | observation/element/text/action/outcome/fact/prediction/final-state | 无 recovery 种类；重启后不重建中断事实 |
| `autonomy_resume` | 恢复 GoalSpec、判据账、轨迹摘要、语义更新史 | 不查 durable WAL，可能重复边界后未结算动作 |
| `autoPilot` | 每轮先感知再决策/派发 | 无显式“恢复事实已重新感知”状态；策略/规划器看不到恢复不确定性 |
| `execution_recovery` | 默认关、只读、秘密安全 | 仍是孤立查询面，未进入自主环安全链 |

结论：下一项升级不是继续增加写路径，而是让已持久化的恢复事实**进入自主环的决策与派发前安全链**，同时保持只读、opt-in 与默认行为不变。

## 非目标

- 不自动重放、批准、结算、补偿或清除 WAL。
- 不把 `settled` 当动作成功 oracle，也不把 recovery 分类当任务完成证据。
- 不持久化或输出 raw pilot token、审批 token、typed text、URL、OCR、keys、confirm code、坐标、路径或异常全文。
- 不改变现有 `execution_recovery` 的默认输出与旧 WAL 兼容性。
- 不在 gate 关闭时查询 WAL、增加 Evidence Graph 节点或改变自主环行为。
- 不提供跨主机恢复共识或真实断电保证。

## 架构决策

### 1. 运行级秘密安全关联 `runId`

为 durable lifecycle event 增加可选 `runId`：

- 形状：`[0-9a-f]{16}`；
- 来源：`SHA-256(pilotToken).slice(0, 16)`，raw token 不落盘；
- 旧事件缺字段保持兼容；
- `DurableActionLifecycleRecovery` 保留 `runId`；
- `ActionLifecycleHooks` 与 `RuntimeDeps` 增加可选 `runId` / `lifecycleRunId`；
- 自主环在 gate 开启时由 `runPilotLoop` 从当前 token 派生并注入，物理派发经 `runActionLifecycleDeferred` 原样写入 WAL。

`execution_recovery` 增加可选 `run_id` 参数；非法值在读取 WAL 前返回 `invalid-query`。内部恢复查询同样支持 `runId` 精确过滤。

### 2. 只读 Recovery Evidence 投影

Evidence Graph 增加 `recovery` kind，来源继续使用已有 `system`。新增 `recordRecoveryEvidence(graph, recovery, context)`：

- subject：`recovery:<runId>:<surface>`；
- claim：封闭 classification；
- value：lifecycleId、classification、recommendedAction、actionKey、dangerous、planId、windowId、tokenId、traceDigest、firstAt、lastAt；
- sourceRef：`durable-wal:<lifecycleId>`；
- 只投影未闭合的 interrupted/orphan/duplicate/incomplete，不默认投影 settled；
- 任何 adapter 故障 fail-soft，不改变派发或完成裁决。

首次成功重新感知后，若 Evidence Graph 在场，添加 `recovery → observation` 的 `follows` 边，证明恢复审查发生在新鲜同 surface 帧之后。

### 3. 自主环 Recovery Gate

新增 `autonomyRecoveryGate=false`。只有 `actionSpineLifecycleDurable=true` 时才可有效开启；gate 开而 durable 关时，`autonomous_run` / `autonomy_resume` 在感知与派发前结构化失败。

gate 在 `runPilotLoop` 内、`buildAutonomyStack` 与 `resumeGranted` 消费之前执行：

1. 派生当前 `runId`；
2. 查询该 run 的未闭合 recovery；
3. `FAILED`、quarantined、evicted、truncated 或 integrity issue：fail-closed，要求先修复/人工复核；
4. `interrupted-post-boundary + dangerous`：`ACTION_REQUIRED`，零物理派发；
5. `interrupted-post-boundary + non-dangerous`：进入“待重新感知”状态，不自动重试；
6. orphan/duplicate/incomplete：fail-closed；
7. 仅 settled/aborted：按原路径继续。

续跑额外检查 `record.startedAt` 之后是否存在**无 runId 的未闭合中断**。旧版本事件无法自动归属；只要存在且报告未截断，就保守转人工，避免把“查不到本 run”误报为“安全”。

### 4. 新鲜同 surface 再感知闸门

非危险中断进入自主环后：

- 在首次新鲜感知前禁用免看门控跳过；
- 感知成功且 `snapshot.takenAt >= recovery.lastAt`、当前 surface 与 recovery.surface 一致后，标记 acknowledged；
- surface 不匹配或帧过旧：不派发，继续有界重感知；
- 最多 3 次，仍不满足则 escalated/human-review；
- 策略上下文增加秘密安全的 `recovery` 摘要，自定义 policy 可消费；内置 policy 忽略未知字段，默认行为不变；
- Predictive Planner 可把 active recovery 作为同 surface 不确定性信号，对同动作族候选降权；规划器仍只重排策略候选，不发明动作。

### 5. 默认关与兼容

- `autonomyRecoveryGate=false`：零 WAL 查询、零新 event 字段、零 Evidence Graph 节点、零自主环输出变化。
- 旧 WAL 无 `runId`：读取与 `execution_recovery` 保持兼容；gate 对旧续跑采取保守未归属检查。
- 旧 `PilotRunRecord` 不改 schema；`runId` 每次从 token 派生，续跑同 token 自然同源。
- gate 不依赖 Evidence Graph；图在场时额外投影，缺席时安全闸仍工作。

## 失败与边界

| 情况 | 行为 |
| --- | --- |
| gate 关闭 | 零查询、零新字段、旧路径逐字节不变 |
| gate 开、durable 关 | 感知/派发前结构化失败 |
| WAL 缺失/不可读 | fail-closed，不伪造无中断 |
| dangerous interrupted | `ACTION_REQUIRED`，零派发 |
| non-dangerous interrupted | 新鲜同 surface 再感知前零派发 |
| 旧事件无 runId | 续跑按 startedAt 做未归属中断检查，无法证明安全时转人工 |
| orphan/duplicate/incomplete | fail-closed |
| 报告截断/驱逐 | fail-closed，不把有界报告当完整史 |
| Evidence Graph 故障 | 只丢失投影，不绕过 gate |
| 重新感知 3 次仍不匹配 | escalated，不自动重试 |

## 可证伪验收标准

### 关联与查询

- `runId` 只接受 16 位小写 hex；畸形值零 WAL 读取；旧事件无字段仍可读。
- WAL/ledger/recovery 往返保留 `runId`，raw pilot token 不出现在事件、查询输出或 Evidence Graph。
- `execution_recovery run_id` 精确过滤；非法参数返回 `invalid-query`。
- 同 token 的 autonomous_run/resume 派生相同 runId；不同 token 不串。

### Gate

- gate 关闭时注入会抛错的 query spy，证明零调用、零输出变化。
- gate 开而 durable 关：零感知、零派发。
- dangerous interrupted：返回 `ACTION_REQUIRED`，physical dispatches = 0，approval/escrow/compensation 零调用。
- non-dangerous interrupted：旧帧、错 surface、`takenAt < lastAt` 均零派发；新鲜同 surface 帧后才允许继续。
- 3 次重感知失败后 escalated，且不自动重放。
- WAL 损坏、截断、驱逐、orphan、duplicate、incomplete 全部 fail-closed。
- 旧无 runId 中断在续跑窗口内存在时转人工；报告截断时不放行。

### Evidence 与 Planner

- recovery 节点只含封闭字段，raw token、typed text、URL、OCR、路径与异常全文均不出现。
- 新鲜感知后存在 `recovery → observation follows` 边；未感知前不存在该边。
- Predictive Planner 对同动作族恢复候选降权，但候选集合仍来自 policy，绝不新增动作。
- Evidence Graph 故障不改变 gate 结论。

### 集成与安全

- 真实子进程写带 runId 的 intent/boundary 后 SIGKILL；重启查询按 runId 找到中断，gate 在派发前拦截。
- `autonomous_run`、`autonomy_resume`、live autonomy dispatch 全通道接线 canary 通过。
- 完整 Node/Python、typecheck、build、smoke、traversal、wiring、cycle、discard、genesis、diff 全绿。

## 实施顺序

1. 扩展 durable event/recovery/query 的 `runId` 与测试。
2. 增加 Recovery Evidence adapter 与 Evidence Graph `recovery` kind。
3. 实现 `autonomyRecoveryGate`、runPilotLoop 前置闸门与旧事件未归属检查。
4. 在 autoPilot 增加新鲜同 surface 再感知状态机、policy recovery 上下文与 planner 信号。
5. 增加真实子进程 crash/resume 集成测试与全量治理验证。

## 暂缓项

- 自动恢复审批、自动补偿、自动重放仍需独立安全设计。
- 跨主机 recovery 复制与共识超出本机 WAL 范围。
- 真实 Linux/macOS/Android GUI recovery E2E 仍需对应设备与 runner。

## 实施证据（2026-12-04）

本设计已落地，所有新增行为保持 opt-in/default-off：

- `runId` 以 `SHA-256(pilotToken).slice(0, 16)` 派生，只接受 16 位小写 hex；durable event、recovery 摘要与 `execution_recovery run_id` 全链保留，raw token 不落盘。
- Evidence Graph 新增 `recovery` kind 与 `recordRecoveryEvidence`，只投影封闭的中断/孤立/重复/不完整事实；新鲜同 surface 观察后添加 `recovery → observation follows`，图故障 fail-soft。
- 新增 `autonomyRecoveryGate=false`；gate 开启要求 durable lifecycle，危险中断返回 `ACTION_REQUIRED`，完整性未知、截断、驱逐、orphan/duplicate/incomplete 与旧未归属中断全部 fail-closed。
- 非危险中断在首次新鲜同 surface 感知前禁止免看门控跳过与派发；旧帧、错 surface 或 `takenAt < lastAt` 继续有界重感知，3 次失败升级 `recovery-review`。
- `PolicyContext.recovery` 只携带秘密安全摘要；Predictive Planner 对 active recovery 的同动作族候选降权，候选仍完全来自 policy，不发明动作。
- 真实子进程写带 `runId` 的 intent/boundary 后 SIGKILL；重启查询按 runId 找到中断，gate 在感知/派发前拦截，且不夺取 stale lock、不改 WAL/owner 字节。

最终执法：recovery gate/Evidence/Planner 聚焦 **71/71**，真实子进程与恢复投影聚焦 **36/36**；完整 Node **6774 tests / 6765 pass / 0 fail / 9 skipped**（119292.7996ms）；完整 Python **1295 tests OK（2 skipped）**；typecheck PASS；build **402 files / 7187 KiB**、contentDigest **`8072bb10a03d`**；源码 smoke **400 modules**；dist smoke **401 modules + 402 hashes** 全部一致；配置文档 **214 字段 / 224 行**；遍历 **1178/1178**；wiring **766/766**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

边界保持不变：gate 不自动重放、审批、结算或补偿；`settled` 不是动作成功 oracle；Windows 目录 fsync 仍诚实报告 `file-fsync`，不宣称真实断电、跨平台 GUI E2E、广泛任务成功率提升或同业最优。
