# Default-Off MCP Autonomy Execution Port Design & Validation

## 1. 现状与缺口

MCP 已有能力词、Interface Repository 元数据、授权/回执纯核、注入式适配器、stdio transport 与真实 Windows 本地进程配对证据，但生产自主环仍明确报告：

```text
kind: mcp
available: false
reason: no trusted MCP execution port is configured
```

审计确认四个断点：

1. `PolicyAction` / `AutonomyActionKind` 没有 `mcp_invoke` 动作字；
2. `RuntimeDeps` 没有宿主可信 MCP 执行端口，`createExecute` 没有对应处理器；
3. `autoPilot` 的 capability descriptor 永远把 MCP 标为不可用，且宪法裁决前没有可信工具风险元数据 enrichment；
4. 配置没有默认关闭的 MCP 自主环执行开关，组合根也没有任何生产接线。

因此不能仅把 `available` 改成 `true`。那会让模型自选 server/tool/参数直接绕过宪法、审批、新鲜度、surface、lifecycle、Action Spine、补偿与独立终局。

## 2. 目标与非目标

目标：

- 新增默认关闭、宿主显式注入的 MCP 自主环执行端口；
- 让自定义 policy 能发出 `mcp_invoke`，内置 policy 不自动发明 MCP 动作；
- 在执行前用可信工具元数据提升风险档，确保宪法看到真实风险；
- 把 MCP 派发接入同一 freshness、surface、lifecycle、Action Spine 与终局验证链；
- 保留 `McpInvocationAdapter` 的允许列表、审批、独立 observer、未知派发与零重试语义；
- 输出秘密安全回执摘要，不声明任务成功。

非目标：

- 不内置外部 MCP 服务器、网络 transport、服务器发现或凭据存储；
- 不自动启用 `autonomyMcpExecution`；
- 不让模型通过 payload 自铸审批令牌、工具风险、server identity 或 observer 回执；
- 不把 MCP `verified` 回执升级为任务完成；独立终局 oracle 仍是唯一完成权威；
- 不在本轮证明外部服务器互通、跨平台、真实任务净收益或 SOTA。

## 3. 公共契约

### 3.1 工具元数据

```ts
interface McpExecutionTool {
  id: string;
  serverId: string;
  digest: string;
  supportedActionKinds: readonly string[];
  riskTier: 'benign' | 'sensitive' | 'destructive';
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: readonly string[];
  approvalScopeDigest: string | null;
}
```

元数据来自宿主可信 registry / `McpInvocationAdapter` 账本，不来自模型 payload。`resolve(serverId, toolId)` 必须精确匹配，未知工具返回 `null`。

### 3.2 执行请求

```ts
interface McpExecutionRequest {
  serverId: string;
  toolId: string;
  arguments: Record<string, unknown>;
  surface: string | null;
  sessionDigest: string;
  lifecycleRunIdDigest: string;
  evidenceRefs: string[];
  requestedAt: number;
  expiresAt: number;
  approval?: McpApprovalAttestation;
  onDispatch?: () => void;
}
```

- `surface` 必须非空；缺席时 fail-closed。
- `sessionDigest` 与 `lifecycleRunIdDigest` 由 runtime 从宿主可信 `pilotId` / `lifecycleRunId` 派生，模型不能提供。
- `approval` 只允许可信宿主 resolver 注入；runtime 不读取模型 payload 中的审批字段。
- `onDispatch` 是 Action Spine 边界回调，只在适配器成功 `markDispatched` 且即将调用 transport 时触发。

### 3.3 执行结果

```ts
interface McpExecutionOutcome {
  invocationId: string | null;
  status: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  reasonCodes: string[];
  dispatched: boolean;
  transportStatus: 'not-called' | 'returned' | 'failed' | 'unknown' | 'timeout' | 'error' | 'malformed';
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  receiptDigest: string | null;
  authority: 'action-receipt-only';
  successDeclared: false;
}
```

结果只含 digest、计数、封闭理由与状态，不含原始参数、结果正文、stderr、命令或凭据。

### 3.4 端口

```ts
interface McpExecutionPort {
  describe(): {
    available: boolean;
    supportedKinds: readonly string[];
    toolCount: number;
    reason: string;
  };
  resolve(input: { serverId: string; toolId: string }): McpExecutionTool | null;
  invoke(
    request: McpExecutionRequest,
    hooks?: { onDispatch?: () => void },
  ): Promise<McpExecutionOutcome>;
  snapshot?(): unknown;
}
```

`McpExecutionGateway` 是默认实现：包装 `McpInvocationAdapter`，用账本作为 registry，构造 `mcp.invoke` action identity，并把 `onDispatch` 桥接到适配器。宿主也可注入等价实现，但必须遵守同一契约。

## 4. 动作方言

`PolicyAction.kind` 增加：

```ts
'mcp_invoke'
```

payload：

```ts
{
  serverId: string;
  toolId: string;
  arguments?: Record<string, unknown>;
  surface?: string;
}
```

约束：

- 内置 `PolicyEngine` 不生成该动作；只有自定义 policy / 宿主策略可显式发出；
- `arguments` 缺省为空对象，交给 MCP 纯核做 canonical、有界与敏感键检查；
- payload 不得包含 `approval`、`sessionDigest`、`lifecycleRunIdDigest`、`onDispatch` 或 observer 回执；
- `surface` 若提供必须与当前活动 surface 精确一致；
- 未知字段拒绝，避免把秘密或执行权藏进未审计载荷。

## 5. 风险 enrichment 与宪法

宪法裁决前，`autoPilot` 对 `mcp_invoke` 调用可信端口：

```ts
const tool = deps.mcpExecution?.resolve({ serverId, toolId });
```

然后生成判决/轨迹共用的动作副本：

```text
effectiveRisk = max(
  policyAction.riskTier,
  tool.riskTier,
  tool.sideEffect ? 'sensitive' : 'benign'
)
```

理由：

- 模型不能把破坏性 MCP 工具申报为 benign；
- 副作用工具至少按 sensitive 处理，默认宪法会要求人工审批；
- 未知工具不提升为可信；runtime 在派发前以 `tool-not-found` 零派发拒绝；
- 端口缺席时 capability descriptor 保持 `available:false`，动作仍会在 runtime fail-closed。

enrichment 后的动作同时进入 `decision.action`、轨迹、宪法与 execute，避免“判决看高风险、执行记低风险”的分裂。

## 6. Runtime 派发

`createExecute` 新增 `handleMcpInvoke`：

1. 校验 `serverId` / `toolId` / `arguments` / `surface` 形状；
2. 确认 `deps.mcpExecution` 在场，否则 `mcp_invoke:unavailable`；
3. 通过 `ensureActionSurface(payload.surface)` 固定 surface；
4. 调用 `dispatchFreshnessFailure()`；陈旧或不可判则零派发拒绝；
5. 从宿主身份派生 session/lifecycle digest；
6. 通过 `dispatchWithLifecycle({ actionKey: 'autonomy:mcp-invoke', tool: 'mcp', requireBoundary: true })` 调用端口；
7. 端口在真正 transport 派发前调用 `boundary.markDispatched()`；
8. 根据回执映射：
   - `verified` → `progress`
   - `failed` → `error`
   - `unverified` → `no_effect`
   - `denied` / `escalated` → `no_effect`
   - transport unknown/timeout/malformed → `error`
9. `physicalDispatches = outcome.dispatched ? 1 : 0`；
10. 输出 `mcpEvidence` 秘密安全摘要，绝不写 `successDeclared=true`。

`dispatchWithLifecycle` 的现有 defense-in-depth 顺序保持不变：Decision State → Commit Contract → VEP → EODA → Action Spine boundary。MCP 不绕过其中任何一层。

## 7. 能力路由与配置

新增配置：

```ts
autonomyMcpExecution: boolean // default false
```

组合根规则：

- `false`：忽略注入的 MCP 端口，capability descriptor 保持不可用，runtime 零 MCP 调用；
- `true` 且端口缺席：descriptor 仍不可用，动作 fail-closed；
- `true` 且端口在场：descriptor 为 `available:true`、`supportedKinds:['mcp_invoke']`，toolCount 来自可信端口；
- 不自动构造 transport、adapter、observer 或凭据 resolver。

`autoPilot.capabilityDescriptors()` 只在 `deps.mcpExecution` 存在时读取 `describe()`；异常按不可用处理。Interface Repository 仍只能覆盖元数据，不能把不可用端口变成可用。

## 8. 审批边界

MCP adapter 的审批证明与自主环宪法审批是两层独立门：

- 自主环宪法根据 enrichment 后的风险档决定是否升级人工；
- adapter 根据工具 `approvalScopeDigest` / 策略决定是否要求 `McpApprovalAttestation`；
- 第一版 runtime 不从模型 payload 接收审批；宿主可通过可信 resolver 在端口实现中注入证明；
- 任一层缺失、过期或错配都零派发。

这避免“宪法批了但 adapter 未批”或“adapter 有令牌但宪法不知情”的单一授权旁路。

## 9. 失败与未知派发

- transport 抛错、超时、畸形结果、进程退出：保留 `dispatched=true`，不自动重试；
- observer 缺席/超时/错配：`unverified`，不得 verified；
- denied/escalated：`dispatched=false`，不调用 transport；
- Action Spine boundary 未触发：lifecycle runner 拒绝结算，runtime 记 error；
- 任何异常只进入封闭 reason code / digest，不进入原始错误正文；
- MCP 回执只证明动作边界与独立观察结果，不证明任务完成。

## 10. 秘密安全

- payload 原始参数只在授权与 transport 边界短暂存在；
- outcome、`mcpEvidence`、snapshot 只含 digest、字节数、revision、计数与封闭理由；
- 审批令牌只存 digest；
- server/tool ID 只进入白名单与摘要，不进入原始结果；
- stderr、stdout、结果正文、异常文本不进入遥测。

## 11. 验证计划

### 纯核/适配器

- `onDispatch` 只在 `markDispatched` 后、transport 前恰好触发一次；
- deny/escalate/缺端口/边界失败时零触发；
- transport throw/timeout/malformed 时边界已触发且不重试；
- gateway 精确绑定 server/tool/action/surface/session/lifecycle；
- 未知工具、跨 server、空 surface、错 session/lifecycle 全部零派发。

### Runtime / autoPilot

- 默认配置关：MCP descriptor 不可用、端口零调用；
- 配置开但端口缺席：fail-closed；
- 自定义 policy 发出 `mcp_invoke`：可信工具风险 enrichment 后进入宪法；
- benign/sensitive/destructive 工具与 sideEffect 工具的风险取重正确；
- freshness、surface、Action Spine boundary、Decision State/Commit/VEP/EODA 顺序保持；
- verified/failed/unverified/denied/unknown 的 ExecOutcome 与 physicalDispatches 映射正确；
- `mcpEvidence` 不含原始参数、结果、stderr 或审批令牌。

### Dist / 发布

- dist 覆盖默认关、gateway 绑定与 runtime handler 关键路径；
- 全量 test/verify、build、dist smoke、Genesis、traversal/wiring census；
- 真实 MCP stdio A/B 仍作为 transport 层证据，不冒充自主环真实任务收益。

## 12. 发布边界

第一版只新增默认关闭的宿主注入执行面。生产 MCP 仍保持 `available:false`，直到外部服务器互通、秘密管理、独立观察、未知派发语义与真实任务配对证据全部齐备。该设计不宣称 SOTA、跨平台、广泛泛化、成本净收益或顶层目标完成。

## 13. 已实现接线

- `src/autonomy/mcpExecution.ts` 新增 `McpExecutionGateway` / `McpExecutionPort`，包装显式注入的 `McpInvocationAdapter`，精确解析 server/tool 元数据并构造 `mcp.invoke` action identity；
- `McpInvocationAdapter.invoke(request, hooks)` 新增 `onDispatch`：只在账本 `markDispatched` 成功且 transport 调用前触发一次；hook 抛错时零 transport 调用并以 `unverified` 结算，错误正文不进入证据；
- `PolicyAction.kind` 新增 `mcp_invoke`，`RuntimeDeps.mcpExecution` 与 `ExecOutcome.mcpEvidence` 已接线；
- `createExecute` 新增严格 payload 校验、可信工具解析、surface 固定、新鲜度检查、宿主 session/lifecycle digest、Action Spine boundary 与诚实状态映射；
- `dispatchWithLifecycle` 新增 `allowNoBoundary`，仅允许端口明确返回 `dispatched=false` 的预检拒绝无边界结算；真实派发仍必须跨边界；
- `autoPilot` 在宪法前用可信工具元数据提升风险，副本同时进入 decision、轨迹、宪法与 execute；capability descriptor 只在配置与可信端口同时存在时可用；
- `autonomyMcpExecution` 默认 `false`；组合根关闭时忽略注入端口，`runPilotLoop` 的执行器副本也不消费该端口；
- Decision State、Commit Contract、VEP、EODA、Trajectory Trust、Failure Curriculum、Continuation Carriers 与 resume 动作词表已收编 `mcp_invoke`。

## 14. 注入式配对验证

`bench/mcpAutonomyExecutionBenchmarkCore.mjs` 与 `bench/probe-mcp-autonomy-execution-ab.mjs` 使用 dist `createExecute`、`McpExecutionGateway`、`McpInvocationAdapter` 与假 transport/observer，运行 **8 场景 × 2 臂 × 3 run = 48 行**：

- baseline 无 MCP 端口，**0/24 派发**，全部 `mcp_invoke:unavailable`；
- contracted 允许调用 **3/3 verified**，observer 缺席 **3/3 unverified**，transport unknown **3/3 error 且保留派发**；
- 工具不允许、审批缺失、surface/session/lifecycle 错配合计 **15/15 零派发**；
- contracted 共 **9** 次派发；全部行 `secretSafe=true`、`networkRequests=0`、`requestCount=0`；
- offline 评估 **PASS**，`promotionReady=true`，`authority=injected-runtime-evidence-only`；
- evidence digest `a10c01270862770f56d2665409cbb7a1a0bdf98d0073bbc924714b54b6cb09ee`，replay digest `b9bdadffcec5545f3ea45c6cef01c126cffc1e20288132373ef074f467d6b085`；
- 有序零网络回放 `replayMatches=true`、`requestCount=0`。

证据见 [MCP Autonomy Execution Injected A/B](../bench/evidence/mcp-autonomy-execution-injected-ab/README.md)。

## 15. 额外审计修复

- MCP 账本拒绝路径只记录符合 `ID_RE` 的 tool ID，畸形或秘密形态 ID 不进入 diagnostics/snapshot；
- 快照新增 `auditDigest` 绑定 summary/diagnostics/stats，并重算 last reason、boundary、settlement 与 abort 计数；测试覆盖仅重签外层 digest 与深重签 audit digest 的篡改；
- stdio transport 在 `AbortSignal.addEventListener` 抛错时恢复 `idle/ready`，后续合法调用可继续，不再永久卡在 `starting`。

上述结果仍是注入式运行时证据，不证明外部 MCP 服务器互通、模型规划、真实任务成功、跨平台、广泛泛化、成本净收益、比较最佳、SOTA 或顶层目标完成。
