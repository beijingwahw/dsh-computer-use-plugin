# Input-Hold Verifier Evidence for Autonomy

## 动机

Durable input-hold 生命周期已经会把物理获取/释放的不确定性写成 `acquire-unknown`、`release-unknown`、`release-failed` 或 `release-all-unknown`，但自主环的 Verifier Ensemble 只覆盖点击、键入、滚动、热键、拖拽与宏。`hold_key` / `hold_mouse` / `release_hold` / `release_all_holds` 不在过程报告集合内；即使 `physicalDispatches > 0`，现有映射也只把 `outcome: error` 记为 `status: error`，而 ensemble 不会让 `error` 否决终局 pass。

因此，一个独立 Final-State Observer 的 pass 可能在一个输入租约状态仍未知时授权完成。这与 input-hold recovery gate 的 fail-closed 原则不一致。

## 非目标

- 不自动获取、释放、重试或补偿输入租约。
- 不改变 `ExecOutcome`、工具返回形状、WAL 或恢复查询。
- 不把 `input_holds` / `input_hold_audit` 两个观察性动作当作物理过程证据。
- 不记录 raw hold id、key/mouse target、异常全文、URL、OCR 或路径。
- 不新增配置开关；只在既有 `autonomyVerifierEnsemble=true` 时增加报告。

## 证据映射

新增纯函数 `inputHoldVerifierReport(action, outcome, context)`，只接受四个物理租约动作：

| action | 可确认成功 | 失败/不确定 |
| --- | --- | --- |
| `hold_key` / `hold_mouse` | `outcome: progress` 且 anchor `state: held`；旧路径无 anchor 的 progress 视为已确认租约 | 任意非 progress；或 progress 但 anchor 状态不是 `held`；`acquire-unknown` 必为 fail |
| `release_hold` | `outcome: progress` 且 anchor `state: released`；旧路径无 anchor 的 progress 视为已确认释放 | 任意非 progress；或 progress 但 anchor 状态不是 `released`；`release-unknown` / `release-failed` 必为 fail |
| `release_all_holds` | `outcome: progress` 且 anchor `state: released`；旧路径无 anchor 的 progress 视为已确认批量释放 | 任意非 progress；或 progress 但 anchor 状态不是 `released`；`release-all-unknown` 必为 fail |
| `input_holds` / `input_hold_audit` | 不产生报告 | 不产生报告 |

规则：

1. 四个物理动作统一产生一条 `kind: system`、`scope: process`、`trusted: true`、`independent: true` 的报告。
2. 成功映射为 `pass`；任何失败、未知、畸形或状态不一致映射为 `fail`，确保 ensemble 的 trusted-failure veto 生效。
3. `sourceRef` 使用封闭的 `autonomy:input-hold:<step>`，不包含动作参数。
4. `summary` 只包含封闭 `state` 与合法 `reason_code`；缺失状态记为 `unknown`，非法 reason 记为 `invalid-reason`。
5. anchor 缺失不一律判失败：旧路径的 progress 没有 durable anchor，仍必须保持兼容。但非 progress 或无 anchor 的 error 均为 fail，因为物理租约状态无法确认。
6. 报告写入保持 fail-soft；ensemble 故障仍不得改变执行路径。

## 接线

- `autoPilot` 在现有 `verifierRecord` 附近调用纯函数，并将四个物理动作从通用 pixel 过程报告中排除，避免把无像素变化的租约动作误记为 pixel unavailable。
- 通用 `physicalAction` 列表继续负责点击、键入、滚动、热键、拖拽与宏。
- 默认 `autonomyVerifierEnsemble=false` 时零新增报告、零输出变化。

## 可证伪验收

- 旧代码下，`acquire-unknown` 且 `physicalDispatches` 缺席时，独立 final-state pass 仍能达成；新测试必须先在旧代码失败。
- 旧代码下，`release-unknown` / `release-failed` / `release-all-unknown` 同样不能否决 final-state pass。
- 新实现下，上述四类不确定性必须使 `runAutonomousLoop` 进入 blocked，ensemble final observation 为 fail，证据含 `verifier ensemble conflict`。
- `held` / `released` 成功回执仍允许独立 final-state pass。
- `input_holds` / `input_hold_audit` 不产生 verifier report。
- 报告快照不含 raw hold id、target 或异常文本。
- 默认关时既有行为与输出形状不变。

## 边界

本版只修复自主环内的证据覆盖与终局否决，不证明真实 Linux/macOS/Android GUI hold E2E，也不改变恢复 gate 对历史 WAL 的处理。成功回执只证明本次租约动作被服务确认，不证明任务目标本身已完成。

## 实施结果与验证（2026-12-04）

首版已落地，默认关保持旧路径：

- 新增 `src/autonomy/inputHoldVerifier.ts`：四个物理租约动作统一产生秘密安全的 `kind: system` 过程报告；旧路径无 anchor 的 progress 保持兼容，durable `held` / `released` 精确匹配才 pass，非 progress、未知、失败、畸形 anchor 与状态不一致全部映射为 trusted fail。
- `autoPilot` 对所有 input-hold 动作排除通用 system/pixel 报告，再仅为四个物理动作写入专用报告；`input_holds` / `input_hold_audit` 即使被注入异常 `physicalDispatches` 也不产生过程报告。
- 报告只保留封闭 state、合法 reason code、步骤 sourceRef 与 surface；raw hold id、target、异常文本与其他 anchor 字段不进入 ensemble 快照。
- 新增纯核与自主环集成执法，先在新代码前复现 **9 个预期失败**，修复后全部通过。

最终执法：

- 纯核与自主环集成聚焦：**24/24**。
- 扩展 input-hold/recovery/verifier 回归：**59/59**。
- 完整 Node：**6864 tests / 6855 pass / 0 fail / 9 skipped**（119172.022ms）。
- 完整 Python：**1295 tests OK（2 skipped）**。
- typecheck：PASS。
- build：**408 files / 7279 KiB**，contentDigest **`4bf01e7871c5`**。
- 源码 smoke：**406 modules**；dist smoke：**407 modules + 408 hashes**，全部一致。
- 遍历 **1194/1194**；wiring **768/768**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

本版只证明自主环在输入租约不确定时不会被独立终局 pass 放行，不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。
