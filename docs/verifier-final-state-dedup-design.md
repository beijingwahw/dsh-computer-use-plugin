# Verifier Ensemble Bounded Final-State Projection Deduplication

## 动机

`VerifierEnsembleMachine` 已把已验证的 leaf checkpoint 投影为 `final-state` 报告，但去重只记住紧邻前一次签名。实测 `A → B → A` 会再次投影 `A`，产生三条报告而非两条；重复报告会占用既有 256 条 FIFO，并可能挤掉更早的真实过程证据。

当前签名只使用 checkpoint 状态、kind、index 与 evidence 长度，不保存 evidence 原文。本设计保留这一秘密安全边界，把去重升级为有界 FIFO 签名集合。

## 红测证据

新增 `non-consecutive repeated final-state observations are not reprojected` 回归后，聚焦套件结果：

- `tests 14 / pass 13 / fail 1`
- 失败断言：`actual 3 !== expected 2`
- 观察序列：`fileExists pass → inputHoldsEmpty pass → fileExists pass`

旧实现只记住最后一个签名，因此第三次 `fileExists` 被当作新观察。

## 提议语义

- 签名继续只包含：观察状态、顶层 evidence 长度、checkpoint 的 `index/kind/status/evidence length`、partialScore。
- 不保存 evidence 原文、路径、raw hold id、target、URL、OCR 或异常文本。
- 机器维护最多内部常量 `VERIFIER_ENSEMBLE_MAX_FINAL_STATE_SIGNATURES = 256` 个签名的 FIFO；命中任一未驱逐签名时跳过投影。该常量不新增公共导出，避免仅测试使用的生产导出成为未接线孤儿。
- 新签名入队；超过上限时驱逐最旧签名。被驱逐的旧观察再次出现时按新观察处理。
- `finalize()` 的 `stats.finalizations` 仍按调用次数递增；去重只影响 report 投影。
- `reset()` 同时清空签名集合和报告。
- 既有 256 条报告 FIFO、distinct-kind quorum、trusted-failure veto、malformed fail-closed 与 Final-State Observer 权威不变。

## 可证伪验收

- `A → B → A` 只产生两条报告，sourceRef 顺序为 `fileExists`、`inputHoldsEmpty`。
- 连续重复观察仍只投影一次。
- 等长但不同 evidence 的同形观察仍视为同一投影签名，因为投影报告只保留 evidence 长度。
- 签名数量有硬上限；超限后最旧签名被驱逐，重新出现可再次投影。
- 签名 FIFO 的驱逐不改变报告 FIFO 的独立计数与语义。
- 原始 evidence 不进入签名集合、snapshot reports 或 process verdicts。
- reset 后全部去重状态清空。

## 实现与验证

- `A → B → A` 红测在旧实现为 **13 passed / 1 failed**（`3 !== 2`）；实现后聚焦 verifier/autonomy 套件 **32/32**，typecheck 通过。
- 新增等长 evidence 语义去重、签名保留/驱逐与报告 FIFO 独立性回归；`reset()` 继续清空报告、观察与签名状态。
- 完整顺序 Node **6881 tests / 6872 pass / 0 fail / 9 skipped**（474862.0611ms）；完整 Python **1295 tests OK（2 skipped）**（30.425s）。
- build **409 files / 7290 KiB**，contentDigest **`36a8d334752f`**；源码 smoke **407 modules**，dist smoke **408 modules + 409 hashes** 全部一致。
- traversal **1198/1198**、wiring **768/768**、cycle **0 value-only cycles**（15 个 type-only SCC）、discard **30/30**、genesis **虚报/实跑异常 0 条**；文档收口后 `git diff --check` 通过（仅既有 CRLF→LF 警告）。

## 非目标与边界

- 不把 evidence 内容哈希写入持久化或审计面；本版只使用语义长度签名。
- 不承诺跨进程、跨 reset 或无限历史的去重。
- 不改变 `snapshot.finalObservation` 仍保留完整既有观察的合同。
- 不新增配置开关；仅在既有 Verifier Ensemble 路径调用 `finalize()` 时生效。
- 不证明真实跨平台 GUI E2E、广泛任务成功率提升或同业最优，最高目标仍未达成。
