# Evidence-Bound MCP Invocation Core, Adapter, stdio Transport & Real-Process Validation Design

## 1. 缺口审计

本项目已经把 `mcp` 纳入 `CapabilityKind`，并允许 Interface Repository 保存版本化 MCP 元数据，但 Hybrid Capability Router 只是确定性选择与安全改写层：

- `autoPilot` 当前把 MCP 描述为 `available: false`，理由是 `no trusted MCP execution port is configured`；
- `capabilityRouter` 不打开网络连接、不调用工具、不持有服务器凭据；
- `interfaceRepository` 只治理元数据，不能把不可用端口变成可用；
- `RuntimeDeps` 没有可信 MCP 执行适配器。

因此当前缺口不是“再写一个路由器”，而是缺少一个介于路由决策与真实工具派发之间的 **授权、绑定、回执结算纯核**。在可信传输适配器存在之前，任何 MCP 元数据都不能直接触发执行。

## 2. 研究依据

- **OSWorld-MCP: Benchmarking MCP Tool Invocation In Computer-Use Agents**（[arXiv:2510.24563](https://arxiv.org/abs/2510.24563)）把 MCP 工具调用质量视为 computer-use agent 的独立能力维度；工具选择、参数构造、调用结果与失败处理不能由像素点击成功率替代。
- **MCPWorld**（[arXiv:2506.07672](https://arxiv.org/abs/2506.07672)）支持 API-only、GUI-only 与 hybrid 路径共存，但混合执行必须共享任务状态、预算与验证契约。
- **Hybrid Computer Use**（[arXiv:2610.41432](https://arxiv.org/abs/2610.41432)）强调程序化通道与 GUI 通道切换时要绑定同一状态修订和 surface，不能把结构化工具调用当成无状态旁路。
- **Shell or Screen?**（[arXiv:2612.04217](https://arxiv.org/abs/2612.04217)）说明混合路由必须消费计算机现场事实，静态规则不足以替代状态观察。
- **Visual Authority Drift**（[arXiv:2611.38080](https://arxiv.org/abs/2611.38080)）与 **Reliable Agentic Data Systems**（[arXiv:2611.36738](https://arxiv.org/abs/2611.36738)）要求授权范围独立于动作效果，并记录结果有效条件、证据血缘与时间。

本仓据此先实现纯核，不虚构网络执行或真实 MCP 服务器收益。

## 3. 非目标

第一版明确不做：

- 纯核与宿主适配器不打开 TCP/HTTP/stdio 连接，不实现 MCP SDK 或服务器发现；
- stdio transport 只通过显式注入的 spawn 端口启动精确允许列表中的本地进程，不使用 shell、不继承环境、不读取凭据；
- 不读取环境变量、文件、屏幕或模型；时间由宿主注入；
- 不运行工具实现代码、不持有服务器凭据，transport 与 observer 的安全由宿主负责；
- 不改变 `autonomyCapabilityRouter` 的生产默认或 MCP `available: false` 描述；
- 不声明任务成功，不替代宪法、审批、新鲜度、surface、Action Spine、补偿、verifier 或独立终局 oracle；
- 不证明 OSWorld-MCP、OSWorld 2.0、OS-Omni、跨平台或 SOTA 收益。

## 4. 公共 API

`src/autonomy/mcpInvocation.ts` 导出 `McpInvocationLedger` 与 `verifyMcpInvocationSnapshot`，并经 `src/autonomy/index.ts` 与包根 `src/index.ts` 公开。

```ts
const ledger = new McpInvocationLedger(); // 默认 disabled
ledger.registerTool(tool);
const decision = ledger.authorize(request);
if (decision.status === 'allow') {
  const boundary = ledger.markDispatched({
    invocationId: decision.invocationId,
    at,
    action: request.action,
    lifecycleRunIdDigest: request.lifecycleRunIdDigest,
  });
  if (boundary.ok) {
    const receipt = ledger.settle({
      invocationId: decision.invocationId,
      action: request.action,
      lifecycleRunIdDigest: request.lifecycleRunIdDigest,
      source: 'independent-observer',
      status: 'verified',
      resultDigest,
      resultBytes,
      revision,
      observedAt,
      evidenceRefs,
      now,
    });
  }
}
```

纯核只返回授权、边界与回执事实；真实适配器必须在 `markDispatched` 之后调用工具，并把独立观察结果交给 `settle`。

### 4.1 注入式宿主适配器

`src/autonomy/mcpInvocationAdapter.ts` 导出 `McpInvocationAdapter`，组合上述账本与两个显式端口：

```ts
const adapter = new McpInvocationAdapter({
  policy,                 // 缺省 disabled
  transport,              // McpTransportPort，由宿主实现
  observer,               // McpIndependentObserverPort，由宿主实现
  now: () => hostNow,
  timeoutMs: 5_000,
  observerTimeoutMs: 1_000,
});
adapter.registerTool(tool);
const outcome = await adapter.invoke(request);
```

适配器契约：

- 只有 policy 允许、transport 与 independent observer 同时在場时才跨派发边界；
- transport 请求绑定 invocation ID、server ID、tool ID、原始参数、超时与 `AbortSignal`；
- transport 只返回 digest、字节数、revision、观察时间、证据引用与封闭状态，不返回原始结果正文；
- transport 抛错、超时或返回畸形结果时保留已派发事实，绝不自动重试；
- observer 再次接收 invocation/action/lifecycle 与 transport 摘要，并返回独立回执；
- observer 缺席、超时、抛错、畸形或绑定错配时，账本以 executor self-report 结算为 `unverified`；
- outcome 始终包含 `authority: 'action-receipt-only'` 与 `successDeclared: false`，不声明任务成功。

适配器本身不打开网络、不发现服务器、不读取凭据，也不改变生产默认或 MCP `available: false`。

### 4.2 默认关闭的 stdio transport

`src/autonomy/mcpStdioTransport.ts` 导出 `McpStdioTransport`，实现 `McpTransportPort`，把注入式适配器接到本地 MCP stdio 协议：

```ts
const transport = new McpStdioTransport({
  enabled: true,                 // 缺省 false
  serverId: 'fixture',
  launch: { command: '/absolute/path/to/server', args: ['--stdio'] },
  allowedLaunches: [
    { command: '/absolute/path/to/server', args: ['--stdio'] },
  ],
  spawn,                         // 显式注入 child_process spawn 端口
  now: () => hostNow,
  timeoutMs: 5_000,
  initializeTimeoutMs: 5_000,
  maxMessageBytes: 1_048_576,
});
```

传输层契约：

- 启动命令与参数必须逐项精确匹配宿主允许列表，拒绝 shell 解释器与畸形/稀疏参数；
- `shell:false`、`windowsHide:true`、`stdio:['pipe','pipe','pipe']` 与空环境固定，避免隐式 shell 或凭据继承；
- 使用有界换行 JSON-RPC 分帧，支持跨 chunk、CRLF 与多条消息；非法 UTF-8、畸形 envelope、未知响应 ID、服务端请求与超长消息全部 fail-closed；
- 首次调用完成 `initialize → notifications/initialized → tools/call`，后续调用复用同一进程；
- 并发调用不排队、不重试；transport 抛错、超时、进程退出或畸形结果保留未知派发事实并终止进程，绝不自动重启；
- 工具错误保持进程可复用，但不会把错误正文写入遥测；
- `AbortSignal.addEventListener` 抛错时恢复 `idle/ready`，后续合法调用可继续，不永久卡在 `starting`；
- 结果只返回 canonical digest、字节数、revision、观察时间与封闭状态；stderr 只计字节数；
- 快照只包含启动配置 digest、协议版本、服务器摘要、状态、上限与计数，不包含命令、参数、stdout/stderr 正文或工具结果。

stdio transport 已通过真实 Windows 本地子进程夹具验证协议与失败语义，但该夹具不是外部 MCP 服务器，因此仍不证明真实服务器互通、跨平台行为或任务收益。

## 5. 默认关闭与允许列表

策略显式包含：

- `enabled`：缺省 `false`；
- `allowedToolIds`：工具闭集；
- `allowedSurfaces`：允许的 surface；
- `allowedSessionDigests`：允许的会话摘要；
- `allowedLifecycleRunIdDigests`：允许的生命周期摘要；
- `allowedRiskTiers`：`benign / sensitive / destructive` 风险闭集；
- `requireApprovalForSideEffects`：副作用工具是否必须审批；
- `maxArgumentBytes` / `maxResponseBytes` / `maxInvocations` / `maxReceiptAgeMs`：硬上限；
- `requireIndependentReceipt`：默认 `true`。

任何空允许列表都表示“不放行”，不是通配符。工具还必须声明支持的 action kind、surface、风险、副作用、可验证性、审批作用域与参数上限。副作用工具不可验证时拒绝注册。

## 6. 审批绑定

当工具产生副作用且策略要求审批，或工具声明了 `approvalScopeDigest` 时，请求必须携带审批证明：

- `tokenDigest` 只用于证明审批令牌存在，不保存令牌本体；
- `scopeDigest` 必须与工具声明的作用域精确一致；
- `expiresAt` 必须在宿主注入的 `now` 之后；
- 缺失审批返回 `escalate / approval-required`，不产生 invocation；
- 作用域错配或过期返回 deny，零派发。

审批证明不替代真实审批系统；宿主必须从可信审批端口取得该证明。

## 7. 参数与秘密安全

参数必须是 plain JSON object，并满足：

- canonical JSON 单源序列化；
- 最多 64 个递归项、16 层深度；
- 单个字符串最多 4096 字符；
- 拒绝 `undefined`、函数、Symbol、BigInt、非有限数、循环、稀疏数组与控制字符；
- 参数字节数同时受策略与工具上限约束；
- `password / token / secret / api_key / authorization / cookie / credential / private_key` 等敏感键默认拒绝，只有工具显式声明 `allowSensitiveArguments` 才可进入授权；
- 账本只保存参数 digest、键数、字节数与敏感标志，不保存参数值。

快照与遥测只包含 digest、计数、封闭 reason code 和有界元数据，不包含原始参数、结果正文、审批令牌或模型文本。

## 8. 生命周期与失败语义

状态机：

```text
authorized --markDispatched--> dispatched --settle--> verified | failed | unverified
authorized --abort---------> aborted
authorized --expiry--------> expired
```

- `authorize` 对同一 tool/action/argument/lifecycle 身份生成确定性 invocation ID；重复请求返回 `invocation-replay`；
- `markDispatched` 必须再次绑定 action 与 lifecycle，错配或过期零派发；
- 容量满时返回 `capacity-exceeded`，不静默驱逐活跃调用；
- `abort` 只允许派发前；
- `settle` 只接受已派发调用；
- executor 自报 `verified` 在默认策略下变为 `unverified / receipt-not-independent`；
- 回执过期、未来时间、结果超限、action/lifecycle 错配均 fail-closed；
- 无效回执返回 `null`，保持调用未结算，不伪造成功。

## 9. 独立回执

真实 MCP 工具可能产生外部副作用，因此“调用返回 200”不等于“效果已验证”。回执必须包含：

- 精确 invocation ID；
- action 与 lifecycle 绑定；
- `source: independent-observer`；
- `status: verified | failed | unverified`；
- result digest、字节数、状态 revision；
-观察时间与证据引用。

只有可验证工具、独立来源、新鲜且未超限的回执才能得到 `verified`。

## 10. 快照完整性

`verifyMcpInvocationSnapshot` 重新计算 policy、tool、receipt 与 snapshot 的 canonical SHA-256，并检查：

- 封闭 schema 与枚举；
- 工具、invocation、receipt 唯一性；
- invocation 与工具 digest 绑定；
- 状态、派发计数、结算时间与回执一致性；
- 参数/结果上限；
- summary 计数与真实行一致，`lastReasonCode` 与最后一条 diagnostic 一致；
- `auditDigest` 绑定 summary、diagnostics 与 stats，并复核 authorization、boundary、settlement、abort 计数；
- 畸形或秘密形态 tool ID 不进入拒绝路径 diagnostic；
- 重签外层 digest 或仅补重签 `auditDigest` 不能掩盖可推导的内部状态篡改。

校验器只证明快照自洽，不是真实性签名，不证明服务器真实执行、观察者可信或任务完成。

## 11. 验证

聚焦执法册 `test/mcpInvocation.test.ts` 覆盖默认关闭、注册/路由允许列表、审批、canonical/有界/敏感参数、绑定 dispatch、独立回执、失败语义、abort/replay/capacity 与快照篡改；`test/mcpInvocationAdapter.test.ts` 覆盖默认关闭、依赖缺席、server/tool/action/lifecycle 绑定、transport/observer 返回/失败/未知/超时/畸形/错配、零重试与秘密安全；`test/mcpStdioTransport.test.ts` 覆盖启动允许列表、initialize/initialized/tools/call 分帧、并发拒绝、工具错误复用、畸形 JSON-RPC/UTF-8/消息上界、超时/退出/AbortSignal、零重试重启与秘密安全。`test/distCoreCoverage.test.ts` 覆盖发布 dist 的纯核、适配器与 stdio 关键路径。

当前 MCP 真实任务闭环聚焦 **29/29**、`typecheck` 通过；全量 Node **7832 tests / 7823 pass / 0 fail / 9 skipped**；完整 `npm run verify` 退出 0（覆盖跑批 **7832 / 7822 / 9 skipped**，计时金丝雀按插桩效应豁免；共同文件行覆盖 **91.92%**、当前全局 **82.23%**、src **96.38%**，traversal **1510/1510**、接线 **806/806**、integrity **25/25**、mutation **100%**）；build **464 files**、content digest `e9119eef7ab1`；dist **463** 个模块导入清洁（1 skipped）、manifest SHA-256 一致。完整记录见 `GENESIS.md`。

### 11.1 真实 Windows 本地 MCP stdio 配对验证

`bench/native-mcp-stdio-fixture.mjs` 是无网络、无凭据的本地 MCP JSON-RPC 子进程，提供 `increment / fail / timeout / malformed / secret` 五种工具，并以原子状态文件记录独立计数、修订与事件。`bench/probe-mcp-stdio-ab.mjs` 在真实 Windows 子进程上比较两臂：

- `legacy`：直接调用 `McpStdioTransport`，不经过策略或独立回执；
- `contracted`：`McpInvocationAdapter` + 精确策略/工具允许列表 + 独立状态文件 observer。

十场景覆盖允许调用、工具不允许、审批缺失、surface/session/lifecycle 错配、工具错误、超时、畸形响应与秘密结果。每场景每臂三轮，共 **60 行**：

- legacy **30/30**、contracted **30/30** 达到预期；
- contracted 在五个策略/审批/绑定场景共 **15/15 零派发**；
- **6/6** 独立 observer 回执为 `verified`，**3/3** 工具错误为 `failed`，**6/6** 超时/畸形响应保持 `unknown + unverified`；
- 60 个 invocation 身份唯一，spawn/tool-call/process-exit 计数证明零自动重试或重启；
- 秘密结果与 stderr 标记均未进入证据，全部子进程退出、临时目录删除与 `networkRequests=0` 通过。

零网络有序回放与 offline 校验均 **PASS**：`requestCount=0`、`replayMatches=true`。evidence digest 为 `b2bbb91901e6b99df3d7a4a295f2bc8da3690dbe8e1f6b811f9e1275bc11f1da`，replay digest 为 `db5868951db218a230591eabbd8b1a3d0822307cb4304ac2453ef31770dac916`。证据见 `bench/evidence/mcp-stdio-paired-ab/README.md`。

该结果只证明真实 Windows 本地进程上的 MCP stdio 协议、策略边界、独立回执与失败闭合；不证明外部 MCP 服务器互通、模型规划、任务成功、跨平台、广泛泛化、成本净收益、比较最佳、SOTA 或顶层目标完成。生产 MCP 仍报告 `available: false`，默认与动作路径不变。

### 11.2 真实本地 MCP 子进程与完整自主环任务闭环

在 `McpTaskEvidencePort` 接线后，`bench/probe-mcp-autonomy-real-ab.mjs` 进一步把真实 `McpStdioTransport` 子进程、`McpInvocationAdapter`、`McpExecutionGateway` 与完整 `runAutonomousLoop` 组合起来。baseline 关闭 MCP；contracted 显式注入 adapter observer、任务证据端口与 final-state observer。确定性 policy 只发一次 `mcp_invoke`，随后 `declare`，两臂共享 GoalSpec、fixture 与独立观察逻辑。

八场景每臂三轮共 **48 行 PASS**：baseline **0/24 派发、0/24 achieved**；contracted **6/24 achieved、18/24 aborted**，状态分布 verified **6**、unverified **3**、failed **3**、error **6**、denied **3**、escalated **3**。策略/审批阻断 **6/6 零派发**，其余 **18** 行恰有一次派发；独立任务判据 met 与 final-state pass 各 **6/6**。超时与畸形响应虽然先改变 fixture 状态，仍保持 aborted，证明环境变化不能替代 verified receipt、任务证据与最终裁决。

`autoPilot` 将 verified MCP 回执后的任务证据记为独立环境证据，不被 OCR recheck 撤回；final-state observer 失败仍会清除判据并阻塞。全部行秘密安全、`networkRequests=0`、`requestCount=0`，子进程退出、临时目录清理与零重试/重启计数通过。有序回放 `replayMatches=true`；evidence digest `c0ab1a01326236d08f3ac0229dcbfdbe6e87423b78418bcd90fb6a66fe0a96a2`，replay digest `b44e6193b2e46c04b0aa68a04dc624547a12ce8e98fb698456dbce5243c436dd`。证据见 `bench/evidence/mcp-autonomy-real-local-ab/README.md`。

该结果是确定性 custom policy 在受控本地 fixture 上的真实进程任务闭环，不证明模型规划、外部 MCP 服务器互通、Desktop Host 端到端、跨平台、广泛泛化、成本净收益、比较最佳、SOTA 或顶层目标完成。生产 MCP 仍默认关闭，组合根不自动构造 transport、observer、任务证据端口或凭据。

## 12. 真实服务器互通与生产接线门槛

在增加真实 MCP 执行端口前，至少需要：

1. 宿主显式配置服务器与工具允许列表，凭据只存在于适配器秘密存储；
2. 传输层绑定 server identity、surface、session、lifecycle 与超时/取消；
3. 工具派发与独立观察端口分离，executor 不能自报 verified；
4. 对超时、连接中断、重复请求与未知派发保持诚实，不自动重放副作用；
5. 真实 Windows A/B 同时度量任务成功、请求/token/延迟、拒绝率、清理与零秘密泄漏；
6. 默认关闭直到配对证据证明净收益且无安全回归。

在这些条件满足前，MCP 仍只有元数据路由、授权/回执纯核、注入式宿主适配器、stdio 传输适配器与真实本地进程夹具证据，没有外部 MCP 服务器互通、秘密管理或生产默认接线。
