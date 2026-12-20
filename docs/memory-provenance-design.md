# Memory Provenance & Sensitive-Action Gate

## 1. 研究动机

持久记忆把一次性提示注入变成跨会话控制面。2026 年的两类工作给出同一方向：

- **MemLineage**（arXiv `2605.14421`）把记忆视为保管链：每条记忆带来源证明与派生 DAG，`External` 祖先沿派生边传播；敏感动作门禁拒绝当前依据含外部祖先的派发，同时保留无害召回。
- **TMA-NM / Non-Malleable, Origin-Bound Authority**（arXiv `2606.24322`）进一步把“记忆内容被改写后是否仍能借用原来源权限”定义为不可延展性问题，强调来源标签必须绑定 authority，而不是只做内容过滤或可信度排序。

本项目不实现论文的完整密码学日志或形式化证明。本阶段采用其**保守、可验证的机制内核**：确定性来源登记、派生 DAG、最坏祖先传播、内容摘要绑定、敏感动作 fail-closed 门禁。

## 2. 威胁模型

### 2.1 纳入

- 模型从不可信屏幕、网页、文档或工具输出中读取内容，并写入持久 UI 记忆。
- 记忆被后续会话召回，成为点击敏感或破坏性目标的“理由”。
- 派生记忆引用污染记忆，试图通过摘要、复述或新 ID 洗白来源。
- 记忆内容在登记后被修改，但沿用旧来源绑定。
- 旧档、缺失字段、畸形字段或断链被当作可信记忆。

### 2.2 不纳入

- 宿主进程、操作系统或内存已被攻陷。
- 来源登记 oracle 本身被伪造。
- 所有语义提示注入的通用防护。
- 跨平台行为、真实模型规划质量或 SOTA 证明。

## 3. 确定性语义

### 3.1 来源与 authority

来源闭集：`user | system | tool | agent | external | unknown`。

- `user`、`system`：宿主可信来源。
- `tool`、`agent`：默认 `unknown`，因为其内容可能来自外部世界。
- `external`：显式外部来源。
- `unknown`：来源缺失或无法证明。

节点 authority 取自身与全部祖先的最坏值：`trusted < unknown < external`。因此可信节点只要引用 `External` 祖先，仍是 `External`；新 ID、复述或重新序列化不能洗白。

### 3.2 记忆绑定

UI landmark 可携带秘密安全绑定：

```text
{ nodeId, nodeDigest, contentDigest }
```

`contentDigest` 覆盖描述、附注、坐标、surface、场景/区域指纹等语义内容，不覆盖成功计数与时间戳。任何语义更新或 tip 写入都会清除旧绑定；宿主必须为新内容重新登记来源。

### 3.3 敏感动作门禁

当 `from_memory_id` 被用于点击时：

- `benign` 召回始终可用，保持记忆效用。
- `sensitive` / `destructive` 动作要求引用记忆具备 `trusted` authority。
- 缺失记忆、缺失绑定、断链、摘要不符、`unknown` 或 `external` authority 均拒绝。
- 拒绝发生在物理派发前，不消耗审批令牌，不产生点击。
- 门禁不替代审批、公证、新鲜度、surface、Action Spine、补偿或独立终局 oracle。

## 4. 本项目集成边界

最小集成面选择 `uiMemory → recall_ui → click_mouse(from_memory_id)`：

1. `uiMemory` 保存可选 provenance 绑定，并在语义内容变化时失效。
2. 纯核心 `MemoryProvenanceLedger` 负责登记、派生、authority 传播与授权判定。
3. `click_mouse` 在危险/敏感判定后、任何物理副作用前消费门禁。
4. 模型调用 `remember_ui` 产生的记忆默认没有可信绑定；这不影响 benign 召回，但不能再单独支撑敏感点击。
5. 宿主可通过纯 API 登记可信来源并为精确内容摘要绑定 landmark。

默认配置 `autonomyMemoryProvenance=false`。关闭时既有行为与输出逐字节保持。

## 5. 证据边界

本阶段证据是确定性机制隔离与工具级配对验证，不宣称：

- 通用提示注入免疫；
- 真实 VLM 规划质量提升；
- 跨平台或广泛真实任务确定性；
- 成本净收益；
- 比较级“世界最佳”或顶层目标完成。

## 6. 验证与证据

六场景工具级三轮配对 A/B 已通过：legacy 与 contracted 各 18/18 达到预期；contracted 在外部、派生外部、未知敏感与摘要漂移场景共 12/18 零物理派发，在 benign 与可信破坏性记忆场景 6/18 正常派发。零网络回放 `requestCount=0`、`replayMatches=true`，digest `8a6688c8ae80a336492af77baf6ad091a4109b4f505cf564f3a5e94be804c74b`。证据见 [记忆溯源 A/B](../bench/evidence/memory-provenance-ab/README.md)。

发布验证：聚焦 33/33；全量 7643 tests / 7634 pass / 0 fail / 9 skipped；typecheck、build、verify、dist smoke、GENESIS、traversal、wiring 与 diff check 均通过。全局行覆盖 89.45%，src 96.39%；build 455 files，content digest `d27a6997a608`。

## 7. 参考

- MemLineage: <https://www.alphaxiv.org/zh/abs/2605.14421>
- TMA-NM 摘要: <https://www.howardism.dev/articles/non-malleable-memory-authority>
- Agent 记忆投毒攻防综述: <https://daoyuly.cn/2026/2026-06-30-agent-harness-memory-poisoning-defense/>
