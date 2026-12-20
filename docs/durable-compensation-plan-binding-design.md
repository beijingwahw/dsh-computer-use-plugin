# Durable Compensation Plan Binding Metadata Design

## 定位

Replay 已能在派发前 mint exact `escrowPlanId`，但 `ReversalPlan` 只持久化 token、semantics、description 与 tool，不记录 surface 或 target digest。dispatch gate 因此只能验证“预案存在、令牌相同、未过期”，无法独立证明“该预案属于这次 surface/target”。本设计为预案增加可选、秘密安全的持久化绑定元数据，并在派发前置闸门强制校验。

默认纪律：旧 WAL、旧 token-only 调用与未提供绑定元数据的预案保持兼容；只有显式提供绑定的新调用进入严格校验。

## 审计结论

| 面 | 当前事实 | 缺口 |
| --- | --- | --- |
| Plan | `ReversalPlan` 有 token/tool/description/semantics | 无 surface、target digest |
| Mint | `mintPlan` 接收语义与描述，WAL 先行 | 调用方无法声明本次派发身份 |
| Gate | `dispatchGate` 校验 planId/token/TTL | 同 token 的 plan 可被跨 surface/target 复用 |
| Approval | `beginAttempt` 另有 target binding | 未绑定令牌没有 target digest 兜底 |
| Replay | invocation-local planId + target hint | plan 本身缺少可恢复审计的绑定 |
| WAL | v3 行哈希链、sanitizePlan、崩溃转人工 | 新字段必须净化且不得破坏旧档 |

## 目标契约

### 1. 可选绑定元数据

`ReversalPlan` 增加：

```ts
surface?: string;          // canonical host:<index> | android:<serial>
targetDigest?: string;     // 64 hex，复用 approval.target digest 管道
```

约束：

- `surface` 必须 canonical；畸形、空串、控制字符、超长一律拒绝。
- `targetDigest` 必须 `/^[0-9a-f]{64}$/`；不接受 raw target shape、description、坐标或文本。
- 两字段独立可选；旧预案缺席表示“未声明绑定”，按旧兼容语义处理。
- 不存 raw token、typed text、URL、OCR、keys、labels、targets、description 或异常全文。

### 2. Mint 输入

`mintPlan` / `reversalEscrow.mintPlan` 增加可选：

```ts
surface?: string;
targetHint?: RawActionShape;
```

- 只接受 `surface` 或 `targetHint.surface` 之一；两者同时提供必须 canonical 后相同，否则 `invalid-binding`。
- `targetDigest = computeTargetDigest(targetHint)`；无法规范化时返回 `invalid-binding`，不得静默铸造“看似绑定实则空”的预案。
- `targetHint` 只用于计算 digest，不进入 plan/WAL。
- `gateByReversibility` 增加可选 `surface` / `targetHint` 并原样透传；pointer/replay 从已校验的当前 action 传入。

### 3. Dispatch gate 强校验

`BeginAttemptOpts.escrow` 与 `DispatchEscrowCheck` 增加可选 `surface` / `targetHint`。`dispatchGate` 在 token/TTL 校验之外：

- plan 声明 `surface`：本次派发必须提供 canonical 且相同的 surface，否则 `plan-surface-mismatch`。
- plan 声明 `targetDigest`：本次派发必须提供可规范化的 targetHint 且 digest 相同，否则 `plan-target-mismatch` / `plan-target-required`。
- plan 未声明绑定：保持旧行为，不因新字段缺席拒绝。
- 校验先于 `attempts/inFlight` 一切簿记变异；拒绝不烧预算、不释放他人预留。

`escrowBlockOf()` 增加封闭 reason：`plan-surface-mismatch | plan-target-mismatch | plan-target-required`，不输出 digest 本体或原始 hint。

### 4. WAL 与恢复

- v3 WAL 行格式不变；新字段作为 plan payload 的可选成员随链哈希覆盖。
- `sanitizePlan` 对 surface/targetDigest 做严格净化；畸形绑定字段不得被静默丢弃后降级为旧无绑定预案，应拒绝该 plan 行并计入 `walSkippedLines`。
- 旧档缺字段正常装载；崩溃恢复仍转 `recovered-human-attention`，不自动补偿。
- ledger 可增加可选 `surface` / `targetDigest` 供审计，但不进入自由文本 reason。

### 5. 输出与秘密边界

- `dumpInFlight()` / `dumpLedger()` 返回防御式 plan/record，携带 canonical surface 与 digest。
- 工具输出只可新增 `reversibility_lane.surface`，不得输出 targetDigest 本体；需要透明度时只给布尔 `target_bound`。
- `ACTION_COMPENSATION` marker 不新增 raw target；如需绑定事实，只存 planId、surface 与 digest 前 8 位。
- 所有新字段不得改变默认关工具输出形状。

## 可证伪测试矩阵

| 用例 | 必须断言 |
| --- | --- |
| 旧 mint 无绑定 | plan 无新字段；旧 beginAttempt 行为不变 |
| surface mint | plan.surface canonical；WAL 往返保留 |
| targetHint mint | plan.targetDigest 与 `computeTargetDigest` 一致；raw hint 不在 plan/WAL |
| surface 冲突 | mint 返回 `invalid-binding`，零 plan |
| 畸形 surface/digest | mint 拒绝；恢复时坏行弃置且好行不连坐 |
| gate 同 surface/target | 放行，attempts 恰 +1 |
| gate 跨 surface | `plan-surface-mismatch`，零 attempts/inFlight |
| gate 缺 targetHint | `plan-target-required`，零副作用 |
| gate target digest 不匹配 | `plan-target-mismatch`，零副作用 |
| 旧 plan 无绑定 | 新 gate 不强制 surface/target，兼容旧调用 |
| 同 token 重铸 | 新 plan 新绑定；旧 settlement 仍不能触碰新 plan |
| 崩溃恢复 | 绑定字段保留在 human-attention 审计，不自动补偿 |
| 秘密安全 | plan/WAL/marker 不含 raw token、typed text、URL、OCR、keys、labels、targets、description、异常全文 |

## 验收标准

- 新绑定字段可选、canonical、秘密安全且可 WAL 往返。
- dispatch gate 对声明绑定的 plan 强校验，拒绝先于簿记变异。
- 旧 WAL、旧 token-only、无绑定 plan 保持兼容。
- pointer/replay 新调用从当前已验证 action 传入绑定，不接受外部 planId。
- 完整 Node/Python、typecheck、build、smoke、遍历、wiring、cycle、discard、genesis、diff 闸通过。

## 实施顺序

1. 新增纯绑定规范化/摘要辅助函数与核心测试。
2. 扩展 ReversalPlan/mintPlan/sanitizePlan/WAL 往返。
3. 扩展 approval bypass/ledger/dispatch gate reason 与透明化面。
4. 接入 gateByReversibility、pointer 与 replay 的当前 action 绑定。
5. 全量验证并更新补偿/replay 设计与路线图。

## 不做的事

- 不把 binding metadata 当作任务成功 oracle。
- 不修改既有补偿策略、WAL 链算法或崩溃恢复方向。
- 不存储 raw target shape 或任何秘密文本。
- 不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。

## 实现与验证证据（2026-12-04）

- 新增纯核 `src/reversalPlanBinding.ts`：只接受 canonical `host:<index>` / `android:<serial>`，拒绝空白、前导零、控制字符、超长与不安全索引；`targetDigest` 复用 `computeTargetDigest`，raw target hint 只瞬时参与摘要。
- `ReversalPlan` 与 `EscrowLedgerRecord` 增加可选 `surface` / `targetDigest`；mint、v3 WAL、ledger、崩溃恢复账均保留绑定。WAL 净化对畸形声明字段整行拒绝并计入 `walSkippedLines`，旧档缺字段保持兼容。
- dispatch gate 在 token/TTL 校验后、`attempts/inFlight` 变异前强制校验绑定，新增 `plan-surface-mismatch`、`plan-target-required`、`plan-target-mismatch`；拒绝不烧预算、不释放他人预留、不输出 digest 或 raw hint。
- `gateByReversibility`、`click_mouse`、`drag_mouse`、`click_element` 与 replay 均从当前已验证动作传入 binding；replay 仍只接受 invocation-local mint，不接受输入 planId。工具输出仅新增 `reversibility_lane.surface` 与可选 `target_bound`。
- 新增 `test/reversalPlanBinding.test.ts` **12/12**；扩展 durable-binding/approval/escrow/pointer/replay 回归 **200/200**，最终 ledger 权威目标加固后复跑相关套件 **97/97**。
- 完整 Node **6719 tests / 6710 pass / 0 fail / 9 skipped**（113689.4582ms）；完整 Python **1295 tests OK（2 skipped）**。
- typecheck PASS；build **398 files / 7107 KiB**、contentDigest **`2d5c1018133b`**；源码 smoke **396 modules**，dist smoke **397 modules + 398 hashes** 一致。
- 遍历 **1167/1167**、wiring **762/762**、cycle **0 value-only cycles**、discard **30/30**、genesis **虚报/实跑异常 0 条**、`git diff --check` 通过。
- 本版只补可恢复、可审计的预案身份绑定与派发前强校验，不宣称真实跨平台 GUI E2E、广泛任务成功率提升或同业最优。
