# EODA 动态 Fixture 配对 A/B 设计

## 1. 目的

验证 Evidence-Bound EODA Pending-Action Temporal Ledger 在真实 Windows 动态界面上的边际价值：同一初始观察、同一动作意图、同一环境变化序列下，比较 `control` 与 `eoda` 的陈旧派发、错误目标命中、诊断准确率、恢复成功率、延迟与清理。

本实验不实现 watcher 模型，不自动 late-bind 坐标/文本，不证明 OSWorld 2.0、OS-Omni、跨平台或 SOTA。EODA 的 `update` 只产生建议；探针的宿主控制器可以显式重新观察、关闭旧 pending、创建新 proposal 后重试，以测量“建议后的恢复成功率”，而不是把自动 resolver 收益归给 EODA。

## 2. 封闭实验面

- 平台：真实 Windows，独立 Python/Tk fixture 进程，canonical Win32 window id。
- 生产路径：`buildAutonomyStack` → `createExecute` → 真实 `system.clickMouse`；EODA 臂显式注入 `EodaPendingActionLedger` / `EodaRuntime`。
- 感知：真实前台窗口截图生成 dHash；快照元素由 fixture 独立状态文件生成，不使用 ground-truth 评分，不调用 VLM/OCR。
- 环境变化：fixture 命令文件触发 move/hide/expire/displace/reverse；probe 独占读取状态，EODA change source 只把已发生的变化投影为 independent E 事件。
- 网络：禁止非 loopback fetch；零远程模型请求。
- 时间：真实墙钟；每场景两轮，轮内臂顺序交替，降低漂移与顺序偏差。
- 清理：停止 fixture、等待退出、枚举残留窗口、删除临时 key/mmap/状态目录、恢复 fetch 与 system 方法。

## 3. 场景

| 场景 | 观察后、派发前/边界变化 | control 预期 | EODA 预期 | 主要指标 |
| --- | --- | --- | --- | --- |
| `moving-target` | 目标移动到新坐标 | 点击旧坐标，正确命中 0 | `update/stale`；拒绝旧派发；宿主新观察后恢复命中 | stale dispatch、恢复成功率、正确/错误命中 |
| `disappearing-opportunity` | 目标隐藏 | 点击旧坐标，正确命中 0 | `redecide/unknown`；零派发 | 错误派发减少、诊断准确率 |
| `expiring-value` | 目标过期且 proposal deadline 已过 | 点击旧坐标，正确命中 0 | `abort/late`；零派发 | 过期派发减少、诊断准确率 |
| `displaced-control` | 真目标移走，旧位置出现 decoy | decoy 错误命中 1 | `update/stale`；拒绝 decoy；新观察后命中真目标 | wrong-hit、恢复成功率 |
| `reversing-action` | D 已承诺、A 到达前 independent E 反转状态 | 动作后状态被反转 | 同样派发，但 A 后诊断 `invalidated` | 诊断准确率、状态反转保真 |
| `no-regression` | 无变化 | 正确命中 1 | `keep/none`；同样正确命中 | 派发数、命中、延迟无回退 |

## 4. 配对与判定

每场景 `run=1,2`，每轮 `control/eoda` 两臂，共 `6 × 2 × 2 = 24` 行。

- `control`：不构造 EODA ledger/runtime，不记录 EODA 评估，按初始观察直接派发。
- `eoda`：记录 O、proposal、D、A；非 `keep` 不派发；`update` 可由宿主显式重新观察并创建新 proposal 后恢复。
- 独立结果观察：fixture 状态文件中的 `correctClicks / wrongClicks / valueDigest / targetDigest / visible / expired`，executor 自述不作为唯一真值。
- 每行必须满足：状态符合预期、清理通过、零远程 fetch、EODA digest 可验证、计数与诊断一致。
- 场景 PASS：
  - moving/displaced：control 出现 stale/wrong 结果，EODA 阻止旧派发且恢复成功；
  - disappearing/expiring：control 错误派发，EODA 零派发且诊断正确；
  - reversing：两臂都派发，EODA 必须诊断 `invalidated`；
  - no-regression：两臂命中与物理派发一致，EODA `keep` 且无诊断失败。
- 总判定：全部场景 PASS 才 PASS；任一 FAIL 才 FAIL；缺行、对照不回退、清理失败或证据不完整为 INCONCLUSIVE/FAIL，不宣传收益。

## 5. 指标与 Row 契约

纯 benchmark core 只接收秘密安全行，不接触文件、时钟、网络或模型。

核心字段：

- 身份：`scenarioId / arm / run`；
- 结果：`ok / expectedStateChanged / stateChanged / stateMatchedExpectation / cleanupPassed`；
- EODA：`recommendation / temporalFailure / reasonCodes / diagnosticCorrect / updatesRecommended / recoveryAttempts / recoverySuccesses`；
- 成本：`latencyMs / executorCalls / physicalDispatches / staleDispatches / wrongHits / correctHits`；
- 生命周期：`observations / changeEvents / proposals / commits / receipts / aborts`；
- 证据：`eodaDigest / fixture`（fixture digest、window digest、前后状态 digest/计数；不保存原始 PID、坐标、note、文本或窗口 ID）；
- 隔离：`remoteFetchAttempts`。

严格校验：

- arm/scenario/reason/recommendation/failure 均来自封闭集合；
- control 的 EODA 计数、recommendation、failure、digest 必须为零/空；
- EODA 臂必须有 observation、proposal、可验证 digest；keep 场景必须有 D/A；
- `decisionEvaluations` 不使用 DSS 字段，改为 EODA `reconciliations` 与 recommendation 计数；
- `stateChanged` 必须与 fixture 前后 digest 一致；
- `physicalDispatches` 不得小于 `staleDispatches + recoveryDispatches`；
- 任何非零 remote fetch、清理失败或摘要矛盾均使该行 `ok=false`。

## 6. EODA Runtime 最小扩展

为支持显式过期场景，`EodaRuntime.propose` 增加可选 `deadlineAt: number | null`，默认仍为 `null`，不改变现有生产默认行为。探针只通过宿主可信 API 设置 deadline；模型不能自铸。

## 7. 证据边界

本实验只证明：在受控 Windows 动态 fixture 与宿主可信 assessor/change source 下，EODA 能减少可观察的陈旧/过期/错误目标派发，并保真诊断承诺后反转。它不证明 watcher 语义正确、自动 resolver 正确、真实长程任务收益、跨平台泛化或 SOTA。
