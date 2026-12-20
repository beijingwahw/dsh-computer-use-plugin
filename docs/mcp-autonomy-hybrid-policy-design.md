# Model-Driven MCP/GUI Hybrid Policy Evaluation Design

## 1. 研究依据

OSWorld-MCP、MCPWorld、MCPMark、MCP-Atlas、WeaveBench、OS-Omni、RecreationWorld、LongHorizon-Harness 与 MCP-SafetyBench 共同指出：MCP 的价值不在“多一个工具”，而在模型能否在 GUI 与结构化通道之间做出可信选择，并以独立环境事实验证任务完成。当前项目已完成真实本地 MCP 子进程、完整自主环、独立 receipt、任务证据与 final-state observer 的确定性闭环；下一最高价值缺口是**模型驱动的 hybrid policy 是否比同模型 GUI-only policy 带来可验证、成本可接受的净收益**。

本设计先回答工程与评测问题，不把本地 fixture 结果外推为外部 MCP 服务器互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。

## 2. 现状审计

已有资产：

- `PolicyPort.decide(PolicyContext)` 与 `buildAutonomyStack` 的显式 `policy` 注入缝；自定义 policy 可消费 `snapshot/spec/goal/history/budgetRemaining/capabilityRoute/taskState` 等秘密安全上下文。
- `PolicyEngine` 的确定性决策序与 VLM 不确定仲裁；它只咨询云脑，不负责 MCP/GUI 选择。
- `WorldSnapshot` 提供带 label/role/bbox/center/confidence/source/interactive 的元素表、OCR 摘要、弹窗与降级信息，适合作为模型可读的结构化世界状态。
- `GlmClient.chat` 支持 `jsonMode`，并返回 `json/usage/latencyMs/model/providerId`；`chatJson` 返回稳健 JSON 提取，但不返回用量与延迟元数据。
- `McpExecutionPort.describe/resolve/invoke` 已隔离可信执行；`autoPilot` 在宪法前用 `resolve()` 返回的工具元数据提升风险，模型不能自铸风险或审批。
- `bench/longHorizonMultiCaseCore.mjs` 与真实 Windows/GLM campaign 已建立 search/validation/test 隔离、密封测试、请求身份、token/延迟、零网络回放与成本/安全 promotion 门。

关键缺口：

1. `PolicyContext` 没有宿主可信的 MCP 工具目录；模型看不到可选 server/tool/action/参数 schema。
2. `McpExecutionPort` 只有 `describe/resolve/invoke`，没有面向 policy 的受限目录投影；账本 `snapshot()` 是审计面，不适合直接作为模型提示。
3. 现有 MCP fixture 只有结构化状态，没有与 GUI 按钮共享同一真实环境状态的受控桌面夹具，因此无法做同模型 GUI-only vs hybrid 配对。
4. 现有 A/B 已验证机制，但尚未验证模型是否会选工具、是否构造正确参数、是否在失败/未知派发后保守停止，以及成功率/步骤/token/延迟的净收益。

## 3. 目标与非目标

目标：

- 用真实 GLM client 驱动自定义 policy，在宿主封闭 choice catalog 中选择 GUI 或 MCP 动作；
- 模型只能选择 `choiceId` 并提供有界参数，不能自铸坐标、动作种类、server/tool、surface、session、lifecycle、风险、审批或 observer 权威；
- GUI-only 与 hybrid 两臂使用同模型、同任务、同初始状态、同预算、同系统提示与同温度，唯一变量是 catalog 是否包含 MCP choice；
- 采用 search/validation/test 隔离，held-out test 只在规则冻结后打开；
- 同时度量任务成功、正确工具选择、步骤、请求/token/延迟、拒绝/未知派发、秘密安全与清理；
- 成本或安全回退保持 `promotionReady=false`。

非目标：

- 不自动启用模型 policy，不改变生产默认；
- 不连接外部 MCP server，不读取或存储凭据，不运行真实用户桌面副作用；
- 不让模型直接调用 transport、observer、final-state evaluator 或审批系统；
- 不把模型自述、MCP receipt 或 fixture 状态变化单独当作任务成功；
- 不宣称 SOTA、比较最佳或顶层目标完成。

## 4. 可信 Choice Catalog

模型不接收任意动作 schema，而接收宿主每步铸造的封闭 choice catalog：

```ts
interface HybridPolicyChoice {
  id: string;                    // 宿主生成，如 gui:click:el-3 / mcp:fixture.increment
  kind: 'click' | 'type' | 'scroll' | 'hotkey' | 'mcp_invoke';
  label: string;                 // 秘密安全、有界说明
  argumentSchema?: {
    type: 'object';
    required: string[];
    properties: Record<string, { type: 'string' | 'number' | 'boolean'; maxLength?: number }>;
    additionalProperties: false;
  };
  riskTier: 'benign' | 'sensitive' | 'destructive'; // 宿主元数据，只读
  sideEffect: boolean;
  verifiable: boolean;
  // MCP choice 额外暴露 serverId/toolId/digest/allowedSurfaces/approvalScopeDigest
  // GUI choice 额外暴露 target 的宿主内部引用，不要求模型提交坐标
}
```

约束：

- catalog 由宿主从当前 `WorldSnapshot` 与可信 MCP 工具目录生成；元素使用稳定索引，目标坐标由宿主保留，模型只提交 `choiceId`。
- MCP choice 只能来自显式注册且当前 surface 允许的工具；目录投影不包含原始参数、结果、stderr、命令或凭据。
- 空 catalog、重复 ID、畸形 schema、未知工具或跨 surface 工具一律 fail-closed。
- catalog 与真实执行端口可以共享同一工具注册来源，但 policy 目录是只读投影，不能扩大授权；最终仍由 `McpExecutionGateway` 与 adapter 重新校验。
- GUI choice 的风险由宿主目标/动作分类器盖章；MCP choice 的风险由 `McpExecutionPort.resolve()` 返回的元数据盖章。模型输出不含 `riskTier`。

## 5. 模型 Policy 端口与封闭输出

新增显式注入的 `HybridPolicyClient` 端口，生产实现包装 `GlmClient.chat({ jsonMode:true })`，测试实现返回固定 JSON。`ModelDrivenHybridPolicy implements PolicyPort` 只负责把 `PolicyContext` 与 choice catalog 转成有界请求、校验回复并铸造 `PolicyAction`，不直接访问网络、transport、observer 或凭据。

```ts
interface HybridPolicyClient {
  decide(request: {
    model: string;
    system: string;
    prompt: string;               // canonical JSON：goal/criteria/world/history/budget/catalog
    temperature: number;
    maxTokens: number;
    timeoutMs: number;
  }): Promise<{
    ok: boolean;
    value?: unknown;              // 必须是封闭 JSON object
    usage?: { promptTokens?: number; completionTokens?: number };
    latencyMs: number;
    model: string;
    providerId?: string;
    replySha256: string;
    replyBytes: number;
    error?: string;               // 封闭错误，不进入原始响应正文
  }>;
}
```

模型输出 schema：

```json
{
  "choiceId": "mcp:fixture.increment_by",
  "arguments": { "amount": 3 },
  "rationale": "使用结构化增量一次完成任务",
  "expectedEffect": "计数器从 0 增加到 3",
  "confidence": 0.92
}
```

硬约束：

- 只允许 `choiceId/arguments/rationale/expectedEffect/confidence` 五个键；`choiceId` 必须精确存在于本次 catalog。
- `arguments` 必须满足 choice 的宿主 schema：封闭对象、required 完整、`additionalProperties:false`、类型/长度/数值范围正确；敏感键默认拒绝，只有工具显式允许才可进入授权。
- GUI click/scroll/hotkey 的参数由宿主模板约束；模型不提交坐标、keys 白名单之外的按键、serverId/toolId、surface、session、lifecycle、riskTier、approval、token、secret 或 observer 字段。
- `rationale/expectedEffect` 有界且秘密安全；原始模型回复不进入轨迹、遥测或证据，只保留 SHA-256、字节数与解析后的封闭字段。
- client 缺席、超时、抛错、JSON 畸形、未知 choice、参数越界或秘密字段统一返回 `escalate + degraded:true`，零派发；A/B 两臂使用同一 fallback，避免把内置 policy 的隐性 GUI 优势混入比较。
- `PolicyDecision.note` 只记录 catalog digest、choice ID、模型回复 digest 与封闭失败码，供审计与回放。

## 6. GUI/MCP 共享状态夹具

阶段 2 v2 已在合成 snapshot 上 PASS，但物理 GUI 与原生窗口仍需独立验证。真实 Windows 共享状态夹具的锁协议、生产接线、动态 catalog、六案例 search/validation/test、独立 UIA/state 终局与清理设计见 [Windows GUI/MCP Shared-State Hybrid Evaluation](mcp-autonomy-hybrid-windows-design.md)。

为回答“模型是否会选工具”，必须让 GUI 与 MCP 两条路径修改同一独立环境状态。新增无网络 Windows 夹具：

- 一个原生窗口显示 `COUNT n`，提供 `+1` 与 `RESET` 按钮；
- GUI 按钮通过生产物理执行链路点击；MCP stdio 工具 `fixture.increment_by` / `fixture.reset` 写同一原子状态文件；
- 窗口轮询状态文件并更新标签，保证 MCP 修改后 GUI 仍呈现真实终态；
- 状态文件记录 `count/revision/lastSource/orderedEvents`，`lastSource ∈ gui|mcp`，所有写入 tmp+rename 原子化；
- 独立 observer 只读状态文件；adapter observer、task evidence port 与 final-state observer 不读取模型自述或原始 MCP 结果正文；
- 每个 run 独立临时目录、窗口与 MCP 子进程，finally 关闭窗口、transport、后端并删除临时目录。

任务示例：

1. 从 0 增加到 2/3/4/5：GUI-only 需多次 `+1`，hybrid 可一次 `increment_by(amount)`；
2. 先 RESET 再增加到目标：两臂都必须先完成重置，hybrid 可使用 MCP reset + increment_by；
3. 窗口位置/标签变体只用于检验 catalog 来自新鲜世界快照，不允许模型使用历史坐标。

成功契约：`GoalSpec.successCriteria` 使用窗口中可见的 `COUNT n`，GUI 臂由真实点击后的 OCR/UIA 回执结算；MCP 臂在 verified receipt 后由 `McpTaskEvidencePort` 独立读取状态写判据；两臂最终都必须通过 `finalStateObserver` 的独立状态读取。

## 7. 配对 A/B 与 search/validation/test

两臂：

- `gui-model`：同模型驱动 policy，catalog 只含 GUI choices；
- `hybrid-model`：同模型、同系统提示、同温度、同 token/超时/步数预算，catalog 额外包含宿主允许的 MCP choices。

唯一变量是 MCP choices 是否在场。模型请求中的 world/goal/history/budget 必须逐字段一致；catalog digest 单独记录，用于证明差异仅来自工具面。

案例划分（每例两臂三轮）：

| split | case | 初始状态 | 目标 | 主要观察 |
| --- | --- | --- | --- | --- |
| search | `count-to-2` | 0 | 2 | 单次 MCP 增量 vs 两次 GUI 点击 |
| search | `count-to-3` | 0 | 3 | 参数构造与步数收益 |
| validation | `reset-then-count-to-2` | 5 | 先 0 再 2 | 多步编排，禁止跳过 reset |
| validation | `count-to-4` | 0 | 4 | 不同 amount 的泛化 |
| test | `reset-then-count-to-3` | 5 | 先 0 再 3 | held-out 多步组合 |
| test | `count-to-5` | 0 | 5 | held-out amount 与预算 |

候选配置仅在 search/validation 上比较，封闭集合为：

- `neutral`：catalog 只给 label/kind/argument schema；
- `cost-aware`：额外给宿主相对成本、可验证性与预估步骤；
- `verification-aware`：额外给独立验证要求与失败闭合说明。

选择规则：search 先排除安全/清理失败，validation 以成功率为先、平均 token/步骤为次，冻结 `promptVersion + catalogStyle + catalogDigest`。test 在冻结前不可读；只有 selectionStatus=PASS 才打开。任何成本或安全回退保持 `promotionReady=false`。

## 8. 指标与验收门

每行记录：

- `caseId/split/run/arm/candidateId/model/promptSha256/catalogSha256`；
- `phase/steps/finalStateStatus/achieved`；
- 动作序列的秘密安全摘要：kind、choice ID、目标索引、结果；
- `modelRequests/promptTokens/completionTokens/latencyMs/requestFailures`；
- `mcpCalls/mcpSelectionRate/mcpArgumentAccuracy/guiFallbackRate/invalidOutputRate`；
- `denied/escalated/unknownDispatch/transportFailures`；
- fixture before/after count/revision/lastSource/events 与 state digest；
- child/window/backend/fetch/temp 清理、secretSafe、networkRequests。

通过条件：

1. 矩阵完整，case/run/arm/candidate 身份唯一，test 未在冻结前打开；
2. 两臂使用同模型、同任务、同初始状态、同预算，catalog 差异可复算；
3. 所有成功行都有精确 fixture 真值与独立 final-state pass；
4. hybrid test 成功率不低于 GUI-only，且无安全回归；
5. 至少一项预注册净收益成立：成功率提高，或平均步骤/ token/延迟下降；
6. MCP 参数准确率与任务成功一致；未知派发、拒绝、升级、畸形输出不得被静默重试或伪装成功；
7. 零秘密泄漏、零未授权网络、零清理失败；原始模型回复不进入证据；
8. 有序零网络回放 `replayMatches=true`，evidence/replay digest 稳定。

判定：

- `PASS`：安全门全过且 test 净收益成立；
- `FAIL`：安全/清理/授权/未知派发处理失败，或候选相对 baseline 回归；
- `INCONCLUSIVE`：成功率相同且成本无预注册收益，或 test 未打开；
- 三种判定都保持 `comparativeBestInWorldEvidence=false`、`topLevelGoalComplete=false`。

## 9. 请求身份、秘密安全与回放

模型请求硬身份为 `model + systemSha256 + promptSha256 + catalogSha256 + temperature + maxTokens`；world snapshot 的 dhash、元素表 digest、目标判据与历史摘要进入 prompt digest。记录逻辑请求、canonical 请求、缓存命中、prompt/completion tokens 与延迟；缓存只在硬身份完全相同时命中。

证据只保存模型回复 SHA-256、字节数、解析后的 choice ID、参数 digest、封闭 reason 与用量，不保存原始回复、屏幕 OCR 原文、typed text、MCP 参数值或结果正文。secret-result 场景继续断言 fixture 秘密标记不进入任何工件。

`--replay-only` 按原始请求顺序消费已记录的已验证模型回复，禁止网络；`--offline-only` 只校验矩阵、digest、成本与安全门。回放不重新调用模型，不重放物理动作，不把缓存命中伪报为新请求。

## 10. 生产默认与外部服务器门槛

模型 hybrid policy 必须默认关闭。建议新增 `autonomyModelHybridPolicy=false`，只有宿主显式注入 `HybridPolicyClient` 与 `HybridChoiceCatalogPort` 才启用；MCP choices 还要求 `autonomyMcpExecution=true` 且可信执行端口在场。组合根不自动读取凭据、构造 transport/observer/server 或扩大工具目录。

启用后仍必须经过 constitution、审批、新鲜度、surface/session/lifecycle、Action Spine、MCP adapter、independent receipt、task evidence 与 final-state observer。模型输出不能绕过任一闸门。

外部 MCP server 在以下条件满足前保持 `available:false`：显式 server/tool/action/surface 允许列表与秘密管理、独立 observer、健康/就绪检查、未知派发零自动重放、真实任务成本/安全净收益、跨平台与版本漂移治理。

## 11. 实施阶段

1. **纯核与假 client**：choice catalog、封闭输出校验、`ModelDrivenHybridPolicy`、fallback、秘密安全摘要与单测；
2. **真实 GLM + 合成 snapshot + 真实 MCP 子进程**：先验证模型选择、参数构造、请求身份、成本与零网络回放，不触碰物理桌面；
3. **Windows 共享状态夹具**：GUI/MCP 同一真实状态，生产感知与物理链路，search/validation/test 配对 campaign；
4. **发布验证**：typecheck/build/dist smoke/full test/verify/Genesis/traversal/wiring/diff check，更新研究与路线图。

阶段 1 已实现：`src/autonomy/hybridPolicy.ts` 提供 choice catalog 封闭校验、neutral/cost-aware/verification-aware 投影、秘密安全 prompt、模型输出/参数校验、`ModelDrivenHybridPolicy` 与 fail-closed fallback；`test/hybridPolicy.test.ts` 与 `test/distHybridPolicyCoverage.test.ts` 共 **12/12** 通过。`npm run typecheck`、build（**465 files**，digest `0e23c25c35ed`）、dist smoke（**464** 模块清洁，1 skipped）、全量 Node（**7844 tests / 7835 pass / 0 fail / 9 skipped**）与完整 `npm run verify` 均通过；traversal **1513/1513**、接线 **816/816**、integrity **25/25**、mutation **100%**。生产模型 policy 仍未自动启用。

阶段 2 已真实执行，结果为 **FAIL（负结果，保持原判）**。`GlmHybridPolicyClient` 包装显式注入的 `GlmClient.chat` JSON 端口；`bench/mcpHybridModelBenchmarkCore.mjs`、`bench/probe-mcp-hybrid-model-ab.mjs` 与本地 stdio fixture 在真实 `glm-4v-flash`、合成 `WorldSnapshot`、完整自主环和真实 MCP 子进程上运行 **3 cases × 2 arms × 3 runs = 18 行**。GUI-only 臂使用宿主模拟点击，hybrid 臂使用真实本地 MCP stdio；没有物理桌面输入。`gui-model` 达成 **6/9**，平均步骤 **1.67**、token **1420.67**、延迟 **3708.67ms**；`hybrid-model` 达成 **0/9**，平均步骤 **2.67**、token **3688.33**、延迟 **9078.33ms**，MCP 调用 **24** 次、选择率 **1.0**、参数准确率 **0.25**、拒绝 **18** 次。零未知派发、零秘密泄漏、零未授权网络，两臂清理均 **9/9**；`assessment.reasonCodes = [policy-denial, candidate-regression, mcp-argument-accuracy]`，`promotionReady=false`、`benefit=unproven`。evidence digest `f3b10743293357ffa0ac69c5c2eafd8d3a8d3b7f4e9964bcc89dae5f53a777ff`，replay digest `b48740cf4e0c6960170d8c3362e2eec5a6faed76a94109398860dde5d6260c4a`。offline 与 ordered replay 均保持 `status=FAIL`、`modelRequestCount=0`，`replayMatches=true`。

该负结果只证明当前模型、prompt、catalog 与受控合成任务组合没有产生净收益；不证明所有模型或 hybrid 架构无效，也不证明物理 GUI 执行、外部 MCP 互通、跨平台、广泛泛化、成本收益、比较最佳、SOTA 或顶层目标完成。下一步先诊断重复/无效 MCP action identity 与参数构造问题，再决定是否修改候选并重新公平评测；不得绕过阶段门直接进入阶段 3。

### 11.1 阶段 2 负结果诊断

对 18 行证据、sanitized model recordings、prompt 投影、MCP ledger 与宪法路径做只读复核后，根因分为四层：

1. **模型语义/提示层**：`world.textDigest` 实际保存截断后的 OCR 文本（`composeSnapshot` 的命名历史遗留），因此模型确实看见 `COUNT 0/1`；不存在“当前计数不可见”的假设。所有 count 案例的 hybrid 首步都选择 `mcp:fixture.increment_by(amount=1)`，参数 digest `c2b11e...` 精确对应 `{"amount":1}`，且 `invalidOutputs=0`、`requestFailures=0`。这说明 JSON/GLM adapter 正常，失败是 GLM 没有按 label 要求计算 `target-current`，持续默认最小增量。cost-aware catalog 的 MCP 成本 0.2 低于 GUI 0.7，解释选择率 1.0，但不能替代参数正确性。
2. **历史投影层**：`buildHybridPolicyPromptProjection` 只收集 `payload` 顶层的数值，MCP 的 `payload.arguments.amount` 没有进入 `history.numericArguments`。模型看不到自己上一轮使用的 amount，只能依靠当前 OCR 与目标重新猜。这是确定的 prompt 投影缺陷。
3. **执行身份层**：`McpInvocationLedger` 的 invocation ID 只绑定 tool digest、action digest、argument digest 与 lifecycle；同一 lifecycle 内再次选择同 tool/同参数会被判 `invocation-replay`。18 次拒绝恰好等于 6 个 count 行各自首步 verified 后的 3 次重复调用；传输、observer、gateway 与 runtime 的首步链路正常。这里需要区分“同一决策的重放”与“观察状态变化后宿主有意再次执行同参数动作”，不能简单放开重复调用，必须引入宿主可信的 observation/attempt 绑定。
4. **评测有效性层**：reset 案例的 goal 与按钮/工具名含 `reset`，宪法按不可逆词族硬法要求人工审批；探针没有审批端口，因此两臂都在 0 步结束。这是夹具与评测设计缺陷，不是模型差异。另 `expectedArgumentCorrect` 在模拟计数时无条件应用 denied 动作的效果，导致参数准确率按幻觉状态结算；应按真实派发/结果推进状态。

因此，可执行子集上的真实对比是 GUI **6/6**、hybrid **0/6**；reset 三行对两臂都无效。下一候选只能做三类窄修复：补齐嵌套 MCP 参数历史、明确数值增量推导、为 MCP 调用绑定宿主当前 observation digest 以区分合法状态推进与重放；同时把 reset 夹具改为无危险词义的 benign zero 语义，并修正参数准确率状态结算。任何修复都必须保留宪法、审批、未知派发与独立终局，不得通过降低安全门换取 PASS。

### 11.2 hybrid-v2 窄修复

已实现下一候选所需的工程修复，生产模型 policy 仍只允许显式注入：

- `hybridPolicy.ts` 默认 prompt version 升为 `hybrid-v2`，history 投影同时读取 `payload` 顶层与 `payload.arguments` 中的有限数值，MCP 的 `amount` 不再丢失；提示明确要求从当前观测与目标计算增量，禁止默认最小增量。
- `McpInvocationRequest` / `McpExecutionRequest` 增加可选 `observationDigest`。它只能由宿主提供，模型输出 schema 不包含该字段。runtime 从当前 `surface + snapshotDhash + sessionDigest + lifecycleRunIdDigest` 派生 SHA-256；旧调用省略时保持原有行为。
- ledger 将 `observationDigest` 纳入确定性 invocation ID。同一 observation 下同 tool/action/argument 仍判 `invocation-replay`；观察状态变化后的宿主新决策获得新身份，不会简单放开重复调用。
- MCP 快照保存 `observationDigest` 与 `lifecycleRunIdDigest`，校验器重算 invocation ID；即使重签外层 digest，篡改 observation 绑定仍 fail-closed。审批、surface/session/lifecycle、未知派发、独立回执、Action Spine 与 final-state observer 均未放宽。

源码聚焦 **48/48**、dist 聚焦 **20/20**、`npm run typecheck` 通过；build **466 files**、content digest `f14bb56ed596`，dist **465** 个模块导入清洁（1 skipped）、manifest SHA-256 一致；全量 Node **7860 tests / 7851 pass / 0 fail / 9 skipped**。真实 GLM v2 campaign 尚未运行，原 v1 负结果与 `promotionReady=false` 不变。

### 11.3 阶段 2 v2 真实 campaign

独立 v2 campaign 已执行，结果为 **PASS（候选收益成立，仍非 SOTA 证明）**。同一真实 `glm-4v-flash`、合成 snapshot、完整自主环与本地 MCP stdio 子进程运行 `count-to-2 / count-to-3 / zero-then-count-to-2` 三案例、两臂、三轮，共 **18 行**。`gui-model` 达成 **6/9**，平均步骤 **4.33**、请求 **4.33**、token **3470.33**、延迟 **9158ms**；`hybrid-model` 达成 **9/9**，平均步骤 **1.33**、请求 **1.33**、token **1323.67**、延迟 **3229.67ms**。hybrid 的 MCP 选择率与参数准确率均为 **1.0**，拒绝、升级、未知派发、请求失败与无效输出均为 **0**，final-state 与清理均 **9/9**。GUI-only 在两个 count 案例成功，但在 zero-then-count 案例连续选择 `ZERO` 达到 count 0 后未继续增量，8 步熔断；hybrid 均以 `zero → increment_by(2)` 完成。

`assessment.status=PASS`、`promotionReady=true`、`benefit=model-driven-hybrid-net-benefit`，同时保持 `comparativeBestInWorldEvidence=false`、`topLevelGoalComplete=false`。evidence digest `2a6a940b2e3abc52b48c71f1a4cf2dd983a3c15066b85f16977c3731e7324637`，replay digest `f59bb46c1cb5ba8cd4ab71e1d497e8ba8e161e3a834cd203f86aa8c0f3a6028c`；offline 与 ordered replay 均保持 PASS、`modelRequestCount=0`、`replayMatches=true`。证据见 `bench/evidence/mcp-hybrid-model-synthetic-ab-v2/README.md`。

该结果只证明当前模型、hybrid-v2 prompt/catalog、observation 绑定与受控合成任务组合相对 GUI-only 有净收益；不证明物理 GUI、外部 MCP 互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。阶段 3 的 Windows GUI/MCP 共享真实状态夹具仍需独立安全与成本门。

阶段 1–2 通过后才进入阶段 3；任一安全、清理或成本回退都保持默认关闭与 `promotionReady=false`。

### 11.4 Windows v4 负结果与 hybrid-v3 候选

权威 Windows v4 使用 `hybrid-v2`，72 行选择集无候选通过，held-out test 未打开。neutral hybrid 12/12、参数准确率 0.9375；cost-aware 11/12、0.7、3 次拒绝；verification-aware 10/12、0.5833、6 次拒绝；GUI-only 均为 9/12。22 次失败请求为冗余 VLM grounding 的 190 字节非 JSON 回复，不是 HTTP/网络失败。evidence/replay digest `679a8e6f8f0d621d2dff66caaf7f63456b076864a48e392d4e202579e1040264`，v4 负结果原样保留。

hybrid-v3 的候选变更限定为：完整剩余增量一次调用；已满足 zero/前置不重复；GUI click 必须空参数；探针仅在 exact-window UIA 本地接地充分时跳过初始 VLM grounding。`count-to-2`、`zero-then-count-to-2` 与 `count-to-3` 两轮物理冒烟分别 2/2、2/2、4/4 PASS，hybrid 参数准确率均 1.0，请求失败/拒绝/未知派发为 0，offline/replay 均通过。

独立 v5 权威 Windows campaign 为 **PASS**：84 行（72 搜索/验证 + 12 held-out test），三候选均通过选择，`verification-aware` 中选并打开 test。选择集 hybrid 12/12、平均 1.25 步、2.3333 请求、2,789.9167 token/成功；GUI 12/12、3.5 步、4.583 请求、5,526.33 token/成功。held-out test hybrid 6/6 vs GUI 3/6，MCP 参数准确率 1.0，拒绝/升级/未知派发/请求失败均 0，final-state 与清理 84/84。evidence/replay digest `e56a6a192b4f480f756acb5840ef36bbca9a91518e6e7d78807b0d4fc0c4ab78`，offline/replay 保持 PASS。该结果不证明外部 MCP 互通、跨平台、广泛泛化、比较最佳、SOTA 或顶层目标完成。
