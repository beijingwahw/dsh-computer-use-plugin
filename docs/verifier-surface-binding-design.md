# Verifier Ensemble Surface-Bound Arbitration

## 动机

`VerifierReport` 已保存 `surface`，但 `processVerdicts()` 只按 `scope + criterionIndex` 聚合，`finalize()` 也不接收 surface。结果是不同物理表面的报告可以共同满足 distinct-kind quorum，或让 `host:1` 的 trusted fail 否决 `host:0` 的独立终局 pass。Runtime Surface Director 已固定运行表面，因此 verifier 仲裁必须尊重同一表面边界。

新增红测证明当前缺口：

- 核心套件 **16 passed / 3 failed**：跨表面 pass 错误合成 quorum、跨表面 fail 错误否决终局、同一观察在两个表面只投影一次。
- 自主环集成 **16 passed / 1 failed**：`autoPilot` 调用 `finalize(observation)` 时没有传入当前 `evidenceSurface`，注入端口收到 `undefined` 而非 `host:0`。

## 提议语义

- `processVerdicts(surface?)`：
  - `undefined` / `null` 保持旧行为，聚合全部表面。
  - 非空字符串只聚合 `report.surface === normalizedSurface` 的报告；其他表面与 null 表面均不参与该绑定视图。
- `finalize(observation, surface?)`：
  - `undefined` / `null` 保持旧行为，终局投影 surface 为 null，冲突检查聚合全部表面。
  - 非空字符串时，leaf checkpoint 投影携带同一 surface，冲突检查只消费该表面的 process/criterion/final-state 报告。
- final-state 去重签名加入 surface；同一观察在不同表面分别投影，同一表面重复观察仍幂等。
- `autoPilot` 在终局仲裁时传入 `verifierSurface()`，与过程报告和 Final-State Observer 请求使用同一证据表面来源。
- surface 沿用报告净化的 trim / 256 字符上限；空字符串按 null 处理。
- 不新增配置开关；仅在既有 Verifier Ensemble 路径生效，默认关闭时零行为变化。

## 安全与兼容边界

- 绑定表面只信任精确同表面报告；跨表面或未知表面证据不能提升 quorum，也不能否决另一表面的终局观察。
- 未绑定调用继续保留历史全表面聚合，避免破坏既有注入端口与测试合同。
- `snapshot().processVerdicts` 继续是未绑定诊断视图；表面绑定只影响显式 `processVerdicts(surface)` 与 `finalize(observation, surface)`。
- 不改变 trusted/model 分流、distinct-kind quorum、trusted-failure veto、256 条报告 FIFO、malformed fail-closed 或 Final-State Observer 权威。
- 不持久化 surface 绑定，不证明真实多显示器 GUI E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。

## 可证伪验收

- `host:0` 的 pixel pass 与 `host:1` 的 uia pass 不能在任一绑定视图中满足 quorum；未绑定视图仍保持旧 pass。
- `host:1` 的 trusted fail 不否决 `host:0` 终局 pass，但会否决 `host:1` 终局 pass。
- 同一 final-state 观察在 `host:0` 与 `host:1` 各投影一次，报告 surface 正确且去重互不污染。
- `autoPilot` 将当前 `evidenceSurface` 传入注入的 ensemble `finalize`。
- 默认关闭、未绑定调用、报告 FIFO、重置与秘密安全测试保持通过。
