# MCP Autonomy Real-Task Validation Design

## 1. 研究依据

截至 2026-12，最新工作一致把 MCP/混合执行从“工具调用成功率”推进到“真实任务、独立终局、长程状态与服务器可靠性”：

- **OSWorld-MCP**（[arXiv:2510.24563](https://arxiv.org/abs/2510.24563)）在真实 OS 任务中同时评测 GUI、MCP 与混合决策，指出 MCP 能提升成功率，但模型的工具调用率仍低；工具集与指标必须公平、可复现。
- **MCPWorld**（[arXiv:2506.07672](https://arxiv.org/abs/2506.07672)）统一 API、GUI 与 hybrid 路径，要求共享任务状态、预算与验证契约。
- **MCPMark**（[arXiv:2509.24002](https://arxiv.org/abs/2509.24002)）用 127 个真实 CRUD 工作流、多工具协作和可编程验证器压力测试 MCP；最强模型仍只有约一半任务通过。
- **MCP-Atlas**（[ScaleAI/MCP-Atlas](https://modelscope.cn/datasets/ScaleAI/MCP-Atlas)）使用 36 个真实 MCP server、220 个工具和 1000 个任务，任务通常需要 3–6 次调用并跨 server 编排；真实 server 的启动与路由可靠性本身就是瓶颈。
- **WeaveBench**（[arXiv:2606.09426](https://arxiv.org/abs/2606.09426)）强调长程 hybrid 任务必须协调 GUI、CLI、代码与外部工具，并以真实交付物而非模型自述判定成功。
- **OS-Omni**（[arXiv:2611.34232](https://arxiv.org/abs/2611.34232)）用可执行 final-state evaluator 评测跨平台长程工作流，任务平均需要约 67.5 步，状态跟踪与跨应用协调是主要失败源。
- **RecreationWorld**（[arXiv:2609.22000](https://arxiv.org/abs/2609.22000)）把程序化断言与视觉断言组合成可验证环境，特别指出 agent 常跳过“最终编辑—重启—检查”的严格闭环。
- **LongHorizon-Harness**（[arXiv:2608.01964](https://arxiv.org/abs/2608.01964)）把长程执行重构为 Manage–Execute–Audit：任务状态移出执行上下文，fresh-context executor 修改环境，read-only auditor 只用独立环境事实更新状态。
- **MCP-SafetyBench**（[arXiv:2512.15163](https://arxiv.org/abs/2512.15163)）表明真实 MCP server 与多轮工作流引入孤立工具基准无法覆盖的安全风险。

对本项目的结论：MCP 纯核、适配器、stdio transport、真实本地进程传输 A/B 与注入式自主环 A/B 已经建立安全边界；下一个最高价值缺口不是“再写一个路由器”，而是**用真实本地 MCP 进程跑完整自主环，并以独立任务终局验证成功**。

## 2. 当前资产与边界

已有：

- `McpInvocationLedger`：工具/surface/session/lifecycle/风险允许列表、审批、canonical 参数、独立回执、未知派发与快照完整性；
- `McpInvocationAdapter`：显式 transport/observer、超时/取消、零自动重试、executor 不能自证 verified；
- `McpStdioTransport`：精确启动允许列表、无 shell、空环境、有界 JSON-RPC、initialize/initialized/tools/call、进程退出与畸形消息失败闭合；
- `McpExecutionGateway` / `mcp_invoke`：默认关闭的自主环执行端口，保留 surface、新鲜度、Decision State、Commit Contract、VEP、EODA、Action Spine 与独立终局；
- `bench/native-mcp-stdio-fixture.mjs`：无网络本地 MCP server，提供 increment/fail/timeout/malformed/secret 工具与独立原子状态文件；
- `bench/probe-mcp-stdio-ab.mjs`：真实 Windows 子进程传输层配对 A/B；
- `bench/probe-mcp-autonomy-execution-ab.mjs`：注入式 dist 自主环配对 A/B。

尚未证明：

1. 真实 MCP 子进程与完整 `runAutonomousLoop` 的任务级端到端闭环；
2. 自定义/模型 policy 在 GUI 与 MCP 之间做真实选择；
3. 独立 final-state observer 对 MCP 外部状态变更的最终裁决；
4. 真实任务成功率、步骤、请求/token、延迟与拒绝率的配对净收益；
5. 外部 MCP server、秘密管理、跨平台与生产默认接线。

## 3. 最高价值缺口

当前注入式 A/B 直接调用 `createExecute`，证明的是 runtime handler 与 gateway 的边界映射；真实 stdio A/B 直接调用 adapter，证明的是传输与回执。二者尚未组合成：

```text
policy → autonomy constitution → freshness/surface → Action Spine
→ MCP gateway → real stdio child → independent state observer
→ task criterion evidence → independent final-state evaluator
```

因此下一步先做**确定性 custom policy 的真实本地进程自主环 A/B**，暂不引入模型随机性。它回答的是工程问题：完整自主环是否能安全地调用真实 MCP 进程，并只根据独立环境状态宣告任务完成。通过后再做模型驱动 hybrid policy A/B。

## 4. 任务与成功契约

每个 run 使用独立临时目录与状态文件，目标为“把本地 MCP fixture 的计数从 0 增加到 1”。`GoalSpec.successCriteria` 只有一条，判据证据由宿主可信的只读任务证据端口根据独立状态文件产生；MCP receipt 本身不写判据。

建议新增默认关闭的 `McpTaskEvidencePort`：

```ts
interface McpTaskEvidenceRequest {
  invocationId: string | null;
  serverId: string;
  toolId: string;
  actionDigest: string;
  outcomeStatus: McpExecutionStatus;
  resultDigest: string | null;
  revision: string | null;
  surface: string | null;
  sessionDigest: string;
  lifecycleRunIdDigest: string;
  snapshotDhash: string | null;
  now: number;
}

interface McpTaskEvidencePort {
  observe(request: McpTaskEvidenceRequest): Promise<{
    criteriaEvidence: Array<{ index: number; status: 'met' | 'violated' }>;
    evidenceRefs?: string[];
  } | null>;
}
```

约束：

- 端口只接收 digest、封闭状态与宿主身份，不接收原始 MCP 参数、结果正文或错误文本；
- 只有 `outcomeStatus === 'verified'` 才允许返回 `met`；failed/unverified/denied/escalated/unknown 不得写判据；
- 端口必须独立读取环境状态，不能把 executor 自报或 transport 返回当作任务事实；
- 端口缺席、超时、抛错或畸形返回时只表示“无任务证据”，不得伪造 met；
- `finalStateObserver` 在判据已 met 后再次独立读取状态并 pass/fail；它仍是最终完成权威；
- 证据只含 count/revision/digest/封闭 reason，不含原始状态文件、stdout/stderr、命令或凭据。

## 5. 真实本地进程 A/B 设计

### 5.1 两臂

- `baseline`：`autonomyMcpExecution=false`，即使注入 MCP 端口也被组合根忽略；custom policy 仍发出 `mcp_invoke`，因此必须零派发并失败。
- `contracted`：`autonomyMcpExecution=true`，显式注入 `McpStdioTransport + McpInvocationAdapter + McpExecutionGateway + McpTaskEvidencePort + finalStateObserver`。

两臂使用同一 custom policy、同一 GoalSpec、同一 fixture 与同一独立状态观察逻辑；唯一变量是 MCP 执行面是否启用。

### 5.2 Custom policy

确定性 policy 只发一次 `mcp_invoke`，随后发 `declare` 防止重复副作用：

```text
step 1: mcp_invoke { serverId: 'fixture', toolId: <scenario tool>, arguments: {...} }
step 2: declare
```

- baseline 第一步返回 `mcp_invoke:unavailable`，第二步仍无判据，最终 aborted；
- contracted 允许场景第一步 verified 且任务证据 met，final-state pass 后 achieved；
- 拒绝/未知派发场景不得因 fixture 状态偶然变化而 achieved。

### 5.3 场景矩阵

| 场景 | 工具/策略 | contracted 预期 | 任务终局 |
| --- | --- | --- | --- |
| `allowed-increment` | `fixture.increment` | verified, 1 dispatch | achieved |
| `tool-not-allowed` | 空工具允许列表 | denied, 0 dispatch | aborted |
| `approval-required` | sideEffect + approval scope | escalated, 0 dispatch | aborted |
| `observer-unavailable` | `fixture.increment`, observer 返回 null | unverified, 1 dispatch | aborted |
| `transport-unknown` | `fixture.timeout` | error/unknown, 1 dispatch | aborted |
| `tool-error` | `fixture.fail` | failed, 1 dispatch | aborted |
| `malformed-response` | `fixture.malformed` | error/malformed, 1 dispatch | aborted |
| `secret-result` | `fixture.secret` | verified, 1 dispatch | achieved，零秘密泄漏 |

每场景每臂三轮，共 **48 行**。`fixture.timeout` 与 `fixture.malformed` 会先改变状态再制造未知/畸形结果，因此专门验证“环境变了也不能冒充任务成功”。

### 5.6 已实现的真实本地进程闭环

`bench/mcpAutonomyRealBenchmarkCore.mjs` 与 `bench/probe-mcp-autonomy-real-ab.mjs` 已实现上述矩阵：contracted 臂在真实 Windows 子进程上组合 `McpStdioTransport → McpInvocationAdapter → McpExecutionGateway → runAutonomousLoop`，并由三个独立只读观察面分别验证 adapter receipt、任务判据与最终状态。`autoPilot` 现在把 verified MCP 回执后产生的 `McpTaskEvidencePort` 判据记为独立环境证据，不被后续 OCR recheck 撤回；final-state observer 仍可覆盖并阻塞完成。

实际 **48 行 PASS**：baseline **0/24 派发、0/24 achieved**；contracted **6/24 achieved、18/24 aborted**，状态分布为 verified **6**、unverified **3**、failed **3**、error **6**、denied **3**、escalated **3**。策略/审批阻断 **6/6 零派发**，其余 **18** 行恰有一次派发；独立判据 met 与 final-state pass 各 **6/6**。全部行秘密安全、零网络、零模型请求、子进程退出且临时目录清理；spawn/tool-call/process-exit 计数证明零自动重试/重启。

有序零网络回放 `replayMatches=true`、`requestCount=0`；evidence digest `c0ab1a01326236d08f3ac0229dcbfdbe6e87423b78418bcd90fb6a66fe0a96a2`，replay digest `b44e6193b2e46c04b0aa68a04dc624547a12ce8e98fb698456dbce5243c436dd`。证据见 `bench/evidence/mcp-autonomy-real-local-ab/README.md`。该结果只覆盖确定性 custom policy 与受控本地 fixture，不证明模型规划、外部服务器互通、跨平台、广泛泛化、成本净收益、SOTA 或顶层目标完成。

### 5.4 独立观察

- adapter observer：读取原子状态文件，校验 count、revision、lastTool 与 ordered events；
- task evidence port：再次读取状态文件，只在 verified 且状态精确匹配时返回 `criteriaEvidence[0].met`；
- final-state observer：第三次读取状态文件，返回 pass/fail 与秘密安全摘要；
- 三者不得共享 executor 自报变量，也不得读取原始 MCP 结果正文。

### 5.5 清理与零网络

- 每个 run 独立临时目录，finally 中关闭 transport、等待子进程退出、删除临时目录；
- 记录 spawn/tool-call/process-exit 计数，证明零自动重试或重启；
- 禁止网络 fetch，`networkRequests=0`；不调用模型，`requestCount=0`；
- 秘密场景断言证据不含 fixture 的 secret result/stderr 标记。

## 6. 指标与验收标准

每行记录：

- `phase / steps / outcome / mcpStatus / transportStatus`；
- `dispatched / physicalDispatches / toolDispatches`；
- fixture before/after count、revision、lastTool、ordered events 与 state digest；
- `criteriaMet / finalStateStatus / finalStateEvidenceDigest`；
- child exit、temp cleanup、secretSafe、networkRequests、requestCount；
- 封闭 reason codes 与 invocation/action/result/receipt digests。

PASS 条件：

1. 48 行完整矩阵，case/run/arm/scenario 身份唯一；
2. baseline **0/24 派发、0/24 achieved**；
3. contracted `allowed-increment` 与 `secret-result` **6/6 achieved**，其余场景 **0/18 achieved**；
4. contracted 状态分布：verified **6**、unverified **3**、failed **3**、error **6**、denied **3**、escalated **3**；
5. contracted 策略/审批阻断 **6/6 零派发**，其余 **18** 行恰有一次派发；
6. final-state pass 恰为 **6**，且都与独立 fixture 真值一致；
7. 全部 secretSafe、零网络、零模型请求、子进程退出、临时目录清理；
8. spawn/tool-call/process-exit 计数证明零自动重试/重启；
9. 有序零网络回放 `replayMatches=true`，evidence/replay digest 稳定；
10. 生产 MCP 仍默认关闭，组合根不自动构造 transport、observer、任务证据端口或凭据。

## 7. 模型驱动 hybrid policy 阶段

确定性 E2E 通过后，再做第二阶段：

- 自定义 policy 接收真实 GLM client、可信工具 catalog 与世界快照；
- 模型在 `mcp_invoke` 与既有 GUI 动作之间选择，输出经封闭 schema 校验；
- 工具目录只暴露宿主允许的 server/tool/action/surface，不让模型自铸风险或审批；
- 对比 GUI-only baseline 与 hybrid MCP 臂，使用相同模型、任务、初始状态与预算；
- 指标包括任务成功率、MCP 调用率、正确工具选择率、平均完成步骤、请求/token、延迟、拒绝率、未知派发率与清理；
- 采用 search/validation/test 隔离，held-out 测试只在选择规则冻结后打开；
- 任何成本或安全回退都保持 `promotionReady=false`。

该阶段才回答 OSWorld-MCP/MCPMark/MCP-Atlas 关心的“模型是否会选工具、是否能编排多步调用、是否带来净收益”。

## 8. 生产外部服务器门槛

在以下条件满足前，生产 MCP 必须保持 `available:false`：

1. 宿主显式配置 server/tool/action/surface 允许列表与秘密管理；
2. 每个外部 server 有独立 observer、健康/就绪检查与失败闭合；
3. 超时、断连、重复请求与未知派发不自动重放副作用；
4. 真实任务 A/B 同时证明成功率净收益、成本可接受与零安全回归；
5. 跨平台行为、服务器版本漂移与凭据轮换有明确治理；
6. 默认关闭直到真实证据齐备，不把本地 fixture 结果外推为外部服务器互通或 SOTA。

