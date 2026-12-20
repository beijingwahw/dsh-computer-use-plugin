# Autonomy Resume Input-Hold History Fidelity

## 动机

`PilotStore` 已把轨迹动作 `kind` 作为可序列化身份保存，但 `autonomy_resume` 的 `restoreTrajectory` 使用封闭 `ACTION_KINDS` 白名单恢复动作。该白名单缺少 `hold_key`、`hold_mouse`、`release_hold`、`release_all_holds`、`input_holds` 与 `input_hold_audit`，导致这些真实物理租约/观察动作在续跑策略历史中被静默改写成 `declare`。

红测证明：续跑岔路账收到的六个历史签名从 `hold_key:` / `hold_mouse:` / `release_hold:` / `release_all_holds:` / `input_holds:` / `input_hold_audit:` 全部退化为 `declare:`。这会污染重复动作检测、僵局判断、策略解释与审计，而不改变持久化档案本身。

## 非目标

- 不恢复动作 payload、坐标、raw hold id、key/mouse target 或其他秘密；档案仍只保留动作身份摘要。
- 不重放历史动作，不自动获取或释放租约。
- 不改变 `PilotStore` schema 或旧档案兼容性。
- 不把恢复出的历史动作当作本轮物理派发证据。

## 修复规则

1. `ACTION_KINDS` 补齐六个 input-hold 动作，与 `PolicyAction['kind']` 的现有闭集一致。
2. 未知 kind 仍保守回落为 `declare`，防止未来不可信动作类型被擅自授权。
3. 恢复动作继续只含 `kind`、可选 label、rationale、expectedEffect、utility、riskTier 与审计元数据；payload 恒缺席。
4. 新增集成红测： seeding 六个 input-hold 轨迹步后续跑，岔路账必须看到原 kind 签名，且任何物理键鼠/租约端口调用都使测试失败。

## 验收

- 旧代码下新测试失败，六个签名均为 `declare:`。
- 新代码下测试通过，签名逐项保留原 kind。
- 既有 resume 历史、审计元数据、连续步号与 payload 秘密隔离回归保持绿。
- 默认路径与旧档案行为不变。

## Macro 运行时扩展动作的同类缺口

`macro` 是 `RuntimePolicyAction` 的合法运行时扩展，`PilotStore` 同样会保存其 `kind`，但 `autonomy_resume` 的 `ACTION_KINDS` 未收录它。扩展红测在六类 input-hold 历史之后追加一步 `macro`，旧实现恢复为 `declare:`，而前六步保持正确。修复规则与 input-hold 相同：只恢复动作身份，不恢复 payload、不重放宏、不改变旧档案 schema。

## 边界

本版只修复续跑历史身份保真，不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。

## 实施结果与验证（2026-12-04）

首版已落地：

- `src/tools/autonomyResume.ts` 的 `ACTION_KINDS` 补齐 `hold_key`、`hold_mouse`、`release_hold`、`release_all_holds`、`input_holds`、`input_hold_audit` 与运行时扩展 `macro`。
- 未知 kind 仍保守回落为 `declare`；恢复动作继续不携带 payload、坐标、raw hold id 或 key/mouse target。
- 新增 `test/autonomy.resumeInputHold.test.ts`： seeding 六个 input-hold 轨迹步与一步 macro 后续跑，岔路账必须看到原 kind 签名；测试同时把物理键鼠与租约端口替换为抛错桩，证明续跑不会重放历史动作或宏。

最终执法：

- 新回归与既有 resume 套件：**49/49**。
- 完整 Node：**6865 tests / 6856 pass / 0 fail / 9 skipped**（121670.0594ms）。
- 完整 Python：**1295 tests OK（2 skipped）**。
- typecheck：PASS。
- build：**408 files / 7279 KiB**，contentDigest **`93ebc376ed6e`**。
- 源码 smoke：**406 modules**；dist smoke：**407 modules + 408 hashes**，全部一致。
- 遍历 **1195/1195**；wiring **768/768**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

本版只证明续跑策略历史不再把输入租约动作与 runtime macro 静默改写成 `declare`，不证明真实跨平台 GUI hold E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。
