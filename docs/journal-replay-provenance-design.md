# Journal Replay Provenance & Sensitive Replay Gate

## 1. 审计结论

`replay_actions` 是继 `run_skill` 与自主环 `macro` 之后的第三条可执行记忆路径。它直接重放 journal 的动作区间，现有保护包括：

- journal SHA-256 哈希链与 MMR 包含证明；
- replay gate 的边界、描述、凭据与危险语义预检；
- 步级审批、Action Spine、补偿、输入租约与独立效果观察。

但这些机制回答的是“日志是否被改写”和“动作是否危险”，没有回答“这段历史动作最初依据什么来源、是否被外部内容污染”。因此需要默认关闭的 range provenance 闸。

## 2. 精确范围身份

`replay_actions` 的索引域是 `journal.list()` 的 action-only 视图。范围身份绑定：

- `from` / `to` 闭区间；
- 每条动作的链哈希、时间、工具、参数、状态、思考与请求键；
- canonical SHA-256 范围摘要。

摘要只进入证据与绑定，不输出原始参数、typed text、URL 或令牌。journal 追加、驱逐、恢复或任何语义字段变化都会改变范围摘要。

## 3. 宿主绑定

新增纯核 `replayProvenance.ts`：

- `journalRangeDigest(from, to)` 计算当前动作区间摘要；
- `bindJournalRangeProvenance(from, to, binding)` 只在绑定内容摘要精确匹配时登记；
- `authorizeJournalReplayProvenance(...)` 复用 `MemoryProvenanceLedger` 与技能风险扫描；
- 范围绑定表有界、会话级、可归零；重启后缺失绑定 fail-closed，不伪造历史 authority。

模型不能通过 `replay_actions` 参数自铸 provenance；只有宿主 API 能为精确范围登记来源。

## 4. 执法点

`replay_actions` 在 `confirm=true`、区间与步数检查后、replay prescan 和任何物理派发前：

- `benign` 区间保持可用；
- `sensitive` / `destructive` 区间要求绑定具备 `trusted` authority；
- 缺失绑定、未知来源、外部祖先、节点摘要或范围摘要漂移均拒绝；
- 拒绝时零物理派发、零审批预留，输出封闭 reason code、范围摘要与 authority digest。

该闸不替代 journal 完整性、replay gate、审批、Action Spine、补偿、输入租约或独立终局。

## 5. 证据计划

- 纯核：范围摘要稳定性、索引边界、精确绑定、journal 变化失效、authority 传播。
- 生产 `replay_actions`：默认关零行为变化；外部/派生外部/未知/摘要漂移区间零派发；可信破坏性与 benign 区间保留执行。
- 发布 dist 探针在显式禁用 V8 coverage 的子进程运行，避免把全栈 dist 依赖带入父覆盖分母。
- A/B：生产 dist 工具 + mock 物理派发，六场景三轮；零网络、零真实屏幕，明确 `realScreen=false`、`modelPlanning=false`。

## 6. 验证与证据

六场景生产 `replay_actions` 工具级三轮配对 A/B 已通过：legacy 与 contracted 各 18/18 达到预期；contracted 在外部、派生外部、未知敏感与范围漂移场景共 12/18 零物理派发，在 benign 与可信破坏性区间场景 6/18 正常派发。零网络回放 `requestCount=0`、`replayMatches=true`，digest `f2b5b1c73d14dbe0f2ed7b9115a4527426134c88d3a07700d38c4bc25ffb0ab2`。证据见 [journal 溯源 A/B](../bench/evidence/replay-provenance-ab/README.md)。

聚焦测试覆盖范围摘要/索引/精确绑定/漂移、生产 `replay_actions` 默认关与 fail-closed、可信/良性区间保留、发布 dist 子进程与基准/回放。

发布验证：聚焦 27/27；全量 7675 tests / 7666 pass / 0 fail / 9 skipped；typecheck、build、verify、dist smoke、GENESIS、traversal、wiring 与 diff check 均通过。全局行覆盖 89.43%，src 96.39%；build 457 files，content digest `4b7dda4fef3a`。

## 7. 非目标

本阶段不把 journal 哈希链冒充来源证明，不实现完整 RFC-6962/Ed25519 日志，不覆盖 `run_skill`（已由技能 provenance 覆盖），不宣称通用提示注入免疫、真实模型规划、跨平台或 SOTA。
