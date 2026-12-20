# Verifier Ensemble Final-State Checkpoint Projection

## 动机

`VerifierEnsembleMachine.finalize()` 已校验 Final-State Observation 的 checkpoint 顺序、状态与部分分，但只把完整观察存入 `finalObservation`，没有把 checkpoint 投影成 verifier report。结果是 ensemble 快照看不到 file、system、input-hold 等独立终局证据，`processVerdicts()` 也没有 `final-state` 桶。

本设计把已验证的 leaf checkpoint 以封闭、秘密安全的方式投影进 ensemble，不改变终局观察的权威地位或现有 pass/fail 语义。

## 非目标

- 不替换 Final-State Observer，不把模型自述当验证证据。
- 不把 checkpoint evidence 原文、路径、raw hold id、target、URL、OCR 或异常文本写入投影后的 verifier report；既有 `finalObservation` 仍按原合同保留并返回完整终局观察。
- 不新增配置开关；仅在既有 `autonomyVerifierEnsemble=true` 且调用 `finalize()` 时生效。
- 不把组合子 `allOf` / `anyOf` / `not` 冒充独立传感器。
- 不改变默认关闭时的行为或输出形状。

## 投影规则

仅投影可识别 leaf checkpoint：

| checkpoint kind | verifier kind |
| --- | --- |
| `fileExists` / `fileAbsent` / `dirExists` / `dirAbsent` / `fileContains` / `officeTextContains` | `file` |
| `envVar` / `processRunning` / `processAbsent` / `windowExists` / `windowAbsent` / `windowCount` / `registryKey` / `registryValue` / `inputHoldsEmpty` | `system` |
| `allOf` / `anyOf` / `not` | 不投影 |
| 未知 kind | 不投影 |

每条投影报告：

- `scope='final-state'`，`criterionIndex=null`；checkpoint index 不是 successCriteria index。
- `status` 原样映射 `pass/fail/error`。
- `trusted=true`、`independent=true`；quorum 仍按 distinct kind 计数。
- `sourceRef='final-state:<index>:<kind>'`，kind 截断到 128 字符。
- `summary` 不保留原文；如需审计长度，只存 `summaryLength`。
- `at` 使用 ensemble 注入时钟。

## 仲裁顺序

1. 先调用 `validateFinalStateObservation`；非法观察仍直接 error。
2. 对合法观察投影 leaf checkpoint reports。
3. 再按既有规则处理非 pass 观察或 trusted process conflict。
4. 同一观察重复 finalize 不重复投影；不同观察正常追加并受既有 256 条 FIFO 上限约束。
5. `reset()` 清空投影去重状态。

## 可证伪验收

- 旧代码下 finalize 后 snapshot 无 `final-state` report；新测试先在旧代码失败。
- `fileExists` → `file`，`inputHoldsEmpty` → `system`，状态与 scope 正确。
- checkpoint evidence 原文不进入 `snapshot.reports` 或 `processVerdicts`；`snapshot.finalObservation` 仍按既有合同保留完整观察，因此本承诺只针对投影报告面。
- 组合子与未知 kind 不产生伪独立报告。
- fail/error 观察同样保留真实 checkpoint 报告。
- 重复 finalize 不重复投影，reset 后恢复。
- 既有终局 pass/fail/error 与 trusted-failure veto 语义不变。

## 实现与验证

- 旧实现回归先以 **9 passed / 1 failed** 红灯证明缺少 `final-state` 报告。
- 实现后 `verifierEnsemble.test.ts` 与 `autonomy.verifierEnsemble.test.ts` 聚焦 **29/29**，typecheck 通过。
- 完整顺序 Node 套件 **6878 tests / 6869 pass / 0 fail / 9 skipped**（451455.4962ms）；完整 Python **1295 tests OK（2 skipped）**（29.810s）。
- build **409 files / 7289 KiB**，contentDigest **`8c557c5e0694`**；源码 smoke **407 modules**，dist smoke **408 modules + 409 hashes** 全部一致。
- traversal **1198/1198**、wiring **768/768**、cycle **0 value-only cycles**（15 个 type-only SCC）、discard **30/30**、genesis **虚报/实跑异常 0 条**；文档收口后 `git diff --check` 通过（仅既有 CRLF→LF 警告）。

## 已知边界

- 秘密安全承诺限于新增投影的 `reports` / `processVerdicts`；`finalObservation` 是既有权威终局观察，仍保留原始 checkpoint evidence。调用方若需要完整秘密隔离，必须在读取观察后另行脱敏，不能把本投影层当作全快照脱敏器。
- 去重使用最多 256 个语义签名的 FIFO，签名仍只包含状态、kind、index 与 evidence 长度，不保存原文或内容摘要。`A → B → A` 在旧签名未被驱逐时不再重复投影；超过 256 个不同签名后，最旧签名被驱逐，旧观察再次出现可按新观察处理。等长但不同 evidence 的同形观察仍视为同一投影签名。报告 FIFO 与仲裁语义不变，详见 [Bounded Final-State Projection Deduplication](verifier-final-state-dedup-design.md)。

## 边界

本版只补 ensemble 内部证据覆盖与诊断，不改变 Final-State Observer 权威、不持久化报告、不证明真实跨平台 GUI E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。
