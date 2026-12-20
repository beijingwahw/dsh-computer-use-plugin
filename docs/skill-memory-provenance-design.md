# Skill Memory Provenance & Sensitive Macro Gate

## 1. 审计结论

现有技能库已经具备状态签名、可靠度、沙箱排练、replay gate、审批与动作生命周期，但**来源 authority 与可执行内容摘要尚未绑定**：

- `skillLibrary.load()` 验证整档签名，但签名只证明“文件未被未授权改写”，不证明技能内容最初来自可信宿主还是外部页面/文档/工具输出。
- `induce()`、`recombine()`、`distillTemplates()` 可产生新技能或派生模板；这些产物不会自动继承可信 authority。
- `run_skill` 与自主环 `runtime` 的 `macro` 是两条独立执行路径；只保护其中一条会留下侧门。
- `replay_actions` 直接重放 journal，是第三条路径；本阶段先覆盖技能库与宏执行，不把 journal 隐式升级为可信记忆。
- 现有 `prescanReplay` 能判断危险/凭据语义，但不知道“这段宏为什么可以被执行”。

## 2. 最小集成面

采用默认关闭的 `autonomySkillProvenance`，复用 `MemoryProvenanceLedger`：

1. `Skill` 与 `SkillTemplate` 增加可选 `provenance` 绑定。
2. 内容摘要覆盖描述、步骤、selector、入口/离场指纹、母体与版本等语义字段；可靠度计数、时间戳与洞绑定统计不进入摘要。
3. `induce`、`recombine`、模板合并等语义变更清除旧绑定；宿主可为新内容重新登记可信或派生节点。
4. `run_skill` 在 `confirm=true`、步数检查后、沙箱排练与任何物理派发前执法。
5. 自主环 `macro` 在 `executeMacro` 解析后、排练与派发前通过同一 pre-execute callback 执法。
6. `replay_actions` 本阶段不变，避免把缺少 provenance 的历史日志静默视为可信。

## 3. 风险分级

对解析后的步骤做确定性扫描：

- 点击/拖拽/热键的描述或预期文本命中危险词且未被否定辖域豁免 ⇒ `destructive`。
- 点击描述或 `type_text` 内容命中凭据风险词 ⇒ `sensitive`。
- 其余 ⇒ `benign`。

整段技能取最高风险档。`benign` 技能保持可用；`sensitive/destructive` 技能要求来源绑定具备 `trusted` authority。缺失、未知、外部祖先、节点摘要或内容摘要漂移均 fail-closed。

## 4. 不变的安全边界

技能 provenance 闸不替代也不绕过：

- 技能库整档签名；
- 沙箱排练门；
- replay gate 的边界、描述、凭据与危险执法；
- 审批令牌、能力域与验收式消费；
- Action Spine、补偿、输入租约与表面身份；
- 独立终局观察。

它只回答一个问题：**这段可执行记忆当前是否具备支撑敏感动作的来源 authority。**

## 5. 证据计划

- 纯核：内容摘要稳定性、绑定失效、authority 传播、风险分级、缺失/畸形/漂移 fail-closed。
- 生产 `run_skill`：默认关零行为变化；外部/派生外部/未知/摘要漂移技能零物理派发；可信破坏性技能与 benign 技能保留执行。
- 自主环 `macro`：同一 pre-execute 执法点，零物理派发。
- A/B：生产 dist 工具 + mock 物理派发，六场景三轮；零网络、零真实屏幕，明确 `realScreen=false`、`modelPlanning=false`。
- 后续再扩展真实 Windows 攻击夹具、journal provenance 与跨平台证据。

## 6. 验证与证据

六场景生产 `run_skill` 工具级三轮配对 A/B 已通过：legacy 与 contracted 各 18/18 达到预期；contracted 在外部、派生外部、未知敏感与摘要漂移场景共 12/18 零物理派发，在 benign 与可信破坏性技能场景 6/18 正常派发。零网络回放 `requestCount=0`、`replayMatches=true`，digest `f8835f9bb1903a7b70109315b37412f736bd9dc44667456fe7d9aebb385a1d1a`。证据见 [技能溯源 A/B](../bench/evidence/skill-provenance-ab/README.md)。

聚焦测试覆盖纯核摘要/风险/authority、技能库绑定失效与加载净化、`run_skill` 默认关与 fail-closed、自主环 `macro` pre-execute、发布 dist 与基准/回放。

发布验证：聚焦 31/31；全量 7661 tests / 7652 pass / 0 fail / 9 skipped；typecheck、build、verify、dist smoke、GENESIS、traversal、wiring 与 diff check 均通过。全局行覆盖 89.41%，src 96.39%；build 456 files，content digest `ebd8c6f81563`。

## 7. 非目标

本阶段不实现完整 RFC-6962 日志、Ed25519 签名、形式化不可延展证明、通用提示注入免疫、真实模型规划质量、跨平台或 SOTA 声明。
