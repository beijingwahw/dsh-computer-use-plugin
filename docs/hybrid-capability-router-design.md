# Hybrid Capability Router 设计

## 定位

Hybrid Capability Router 是自主环的 **opt-in 能力选择与安全改写层**。它不执行物理动作，不替代宪法、审批、新鲜度、surface 或终局验证；只回答两个问题：

1. 当前意图更适合走 GUI、CDP/DOM、文件/Office、语义 inbox、技能、VLM 等哪种能力？
2. 是否能把一个高风险的像素点击安全改写为已有的结构化能力动作？

设计依据：UltraCUA、CoAct-1、RecreationWorld 与 MCPWorld 一致表明，混合动作空间在保持 GUI 泛化的同时降低长链误差与交互成本；Agent S4 进一步说明接口与使用知识应可版本化。当前仓库已具备 CDP choice/file、Office/PDF/Shotcut 解析、语义 inbox、技能宏、VLM 与独立终局观察，但缺一个统一、可审计的选择层。

## 能力模型

```ts
type CapabilityKind =
  | 'gui' | 'web-dom' | 'file' | 'office'
  | 'semantic' | 'skill' | 'vlm' | 'terminal' | 'mcp' | 'api';
```

每个能力描述包含：

- `available`：端口是否真实在场；
- `supportedKinds`：可承接的动作族；
- `cost`：相对交互成本；
- `reliability`：结构验证强度；
- `sideEffect`：是否产生持久/外部副作用；
- `verifiable`：是否有独立回执；
- `reason`：可用/不可用的秘密安全理由。

路由内部结果保留 `selected / action / rewritten / reason / score / candidates / checks`，不得只返回一个字符串。进入 `PolicyContext`、`PilotResult` 与 `autonomous_run` 锚点前投影为 `CapabilityRouteSummary`：只保留能力、reason code、分数、动作 kind/risk/target 几何与 label 长度、payload 键名/布尔标志、候选分数和 check id/status；原始 action、payload 值、typed text、filePath、审批令牌与自由文本理由永不公开。

## 第一版确定性规则

### R1. 已有结构化载荷保持原路

若动作已携带 `value` / `checked` / `filePath`：

- `web-dom` 可用 ⇒ 选择 `web-dom`，动作不改写；
- `web-dom` 不可用 ⇒ 保持原动作，由 runtime 既有 fail-closed 路径拒绝，绝不回退像素点击。

### R2. Web 选择控件的安全改写

当同时满足：

- 原动作为 `click`；
- 目标角色唯一匹配 `select` / `checkbox` / `radio`；
- `payload.criterion` 含保守可解析的目标值；
- `webBrowserChoice` 端口在场；

则改写为现有 runtime 已支持的 choice 动作：

- select ⇒ `payload.value`；
- checkbox ⇒ `payload.value + payload.checked`；
- radio ⇒ 非空 `payload.value + checked:true`。

支持的判据方言第一版仅限：

- `select FIELD=VALUE`
- `checkbox FIELD=yes|no|true|false|on|off`
- `radio FIELD=VALUE`
- `选择 FIELD=VALUE` / `选择 FIELD 为 VALUE`
- `勾选 FIELD` / `取消勾选 FIELD`

字段名必须与目标标签归一后精确匹配；多义、空值、超长、角色冲突或解析失败一律不改写。

### R3. 文件选择不允许像素回退

若首个未达成判据是文件选择，或 click 目标对应文件选择判据，但动作没有宿主授权的精确 `filePath`：

- 路由到 `file` 能力；
- 改写为 `escalate`，理由为需要宿主教程绑定精确文件路径；
- 绝不猜测本地路径，绝不退化为像素点击。

### R4. 其余意图默认 GUI

没有更安全、可验证的结构化路径时保持原动作。路由只做审计，不为了“混合”而混合。

## 路由绑定契约

结构化改写不是一个可脱离上下文复用的建议。每条改写路由携带三项秘密安全摘要。`snapshotBinding` 绑定目标几何、角色、快照时间和感知摘要，`capabilityBinding` 绑定经过清洗的能力可用性、支持动作、成本、可靠性及可验证性，`criterionBinding` 绑定归一化后的任务判据。生产执行前用同一快照、能力声明和当前判据重新计算三项摘要。任一项不匹配时拒绝改写并保留原动作或升级路径。旧的无快照调用仍保留结构校验兼容性，生产自主环使用快照强化校验。

这把路由从一次性建议提升为带来源约束的执行候选。它不能证明页面副作用已经发生，最终结果仍需既有回执、独立读回和终局门确认。
## 自主环接入

- 新配置 `autonomyCapabilityRouter`，缺省 `false`；
- `buildAutonomyStack` 在开启时铸造无状态路由器；
- `policyDecide` 后、`predictivePlanner` 后、宪法裁决前调用；
- 可用能力由 `RuntimeDeps` 派生：`webBrowserChoice`、`tutorialSteps`、`semanticUpdates`、VLM client 与显式注入且 `autonomyMcpExecution=true` 的 `mcpExecution`；Office、terminal、API 仍只登记为不可用，不虚构执行端口；
- 改写后的动作仍走同一宪法、审批、新鲜度、surface、lifecycle 与验证链；
- `PolicyContext.capabilityRoute` 与 `PilotResult.capabilityRoute` 仅在开启时出现秘密安全摘要；
- 路由器抛错、返回畸形、候选冲突、风险降级、目标篡改或同 kind 非法载荷改写 ⇒ 原动作不变，闭环不阻断；
- 候选按分数降序、能力名 code-point 升序排列，跨 host locale 保持确定性。

## 安全与证据边界

- 路由不读取 typed text、审批令牌或原始秘密；公开摘要只暴露键名与布尔标志，不暴露 payload 值；
- 所有候选与拒绝理由有界、确定性、可回放；
- 结构化动作必须由 runtime 的独立回执结算，路由本身不是成功 oracle；
- 第一版只改写 Web choice 与文件选择升级，不新增终端/API 执行面；[MCP Invocation Core & Adapter](mcp-invocation-design.md) 与 [MCP Autonomy Execution](mcp-autonomy-execution-design.md) 已提供默认关闭的授权/回执纯核、注入式宿主适配器、stdio transport、自主环 `mcp_invoke` 端口和注入式 dist A/B，但不内置外部网络传输、不自动启用 MCP；
- 默认关闭，真实 A/B 前不改变生产默认行为。

## 验证与证据边界

聚焦执法册为 `test/capabilityRouter.test.ts` 与 `test/autonomy.capabilityRouter.test.ts`，覆盖默认关、构造/注入、安全改写、文件升级、畸形/恶意路由 fail-soft、公开摘要脱敏、policy 上下文与宪法门顺序。当前证据仍是离线确定性测试；尚未在 OSWorld 2.0、OS-Omni 或真实跨平台任务上测量路由收益，因此不宣称 SOTA，也不默认开启。

2026-12-05 验证快照：`typecheck` 通过；`build` 生成 412 文件 manifest；全量 **6938 tests / 6929 pass / 0 fail / 9 skipped**；`smoke:dist` **411 模块 import 干净**；`verify` 通过，coverage gate **89.41% 全局行覆盖**（`dist 58.34%`、`src 96.21%`），跳过身份 9/9 在册。
