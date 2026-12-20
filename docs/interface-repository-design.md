# Interface Repository 设计

## 定位

Interface Repository 是 Agent S4 / Evolving Agent Interfaces 的第一阶段落地：把“接口设计”从散落的代码常量变成**版本化、不可变、可审计、可回滚**的软件资产。第一版只做受控注册与读取，不自动 mutation/crossover，不声称自进化已发生。

研究依据：Agent S4 表明固定 task agent/harness 下，接口仓库本身可以经合成轨迹、mutation/crossover 与留出验证显著改善 OSWorld V2；但训练证据与验证证据必须隔离，接口必须可版本化并保留回滚。本仓已有 Hybrid Capability Router、Grounding Spine、Action Spine 与独立验证器，下一步先建立权威接口目录，再考虑自动进化。

## 核心模型

```ts
interface InterfaceDefinition {
  id: string;                 // 稳定接口 id
  version: number;            // 从 1 开始单调递增
  kind: CapabilityKind;       // gui/web-dom/file/office/semantic/skill/vlm/terminal/mcp/api
  supportedKinds: string[];   // 可承接动作族
  cost: number;               // [0,1] 相对交互成本
  reliability: number;        // [0,1] 结构验证强度
  sideEffect: boolean;
  verifiable: boolean;
  reason: string;             // 秘密安全理由
  provenance: string[];       // 来源标签，不含秘密
  digest: string;             // canonical JSON SHA-256
}
```

仓库按 `id` 保存不可变版本链，并维护 `activeVersion`。所有读写返回防御性副本；调用方无法修改已注册版本。

## API

- `register(definition): InterfaceDefinition`：校验后注册新版本；同 id 同版本重复且内容相同幂等，内容不同拒绝；版本必须恰好为当前最新 + 1。
- `activate(id, version)：InterfaceDefinition`：激活已有版本，不删除历史。
- `rollback(id, version)：InterfaceDefinition`：`activate` 的语义别名，用于显式回滚审计。
- `resolve(id)：InterfaceDefinition | null`：返回当前激活版本。
- `history(id)：InterfaceDefinition[]`：按版本升序返回完整历史。
- `list()：InterfaceDefinition[]`：按 id code-point 排序返回激活版本。
- `snapshot()：InterfaceRepositorySnapshot`：包含 revision、接口数、版本数与防御性列表。

## 与 Hybrid Capability Router 的合并

- 新配置 `autonomyInterfaceRepository` 缺省 `false`；
- `buildAutonomyStack` 开启时铸造仓库，显式注入优先；
- `autoPilot.capabilityDescriptors()` 仍由真实运行时端口决定 `available`，仓库只覆盖 `supportedKinds/cost/reliability/sideEffect/verifiable/reason/provenance`；
- 仓库不能把不可用端口变成可用，不能发明 terminal/MCP/API/Office 执行面；
- 仓库缺项保留现有硬编码描述；仓库异常 fail-soft，不改变路由；
- 路由公开摘要继续不暴露 raw action、payload 值或秘密。

## 硬边界

- 最多 128 个接口、每接口最多 32 个版本、仓库最多 4,096 个版本；
- id 1–128 字符，reason 0–512 字符，provenance 最多 16 项；
- 所有数值有限且位于 [0,1]；
- canonical JSON 排序键，SHA-256 digest 确定性；
- 版本链不可变，激活/回滚只改变指针；
- 畸形注册返回 `null` 并记录秘密安全 error，不抛异常；
- 默认关闭，关闭时 capability router 行为逐字节不变。

## 安全与证据边界

- 仓库不保存 typed text、文件路径、审批令牌、截图或原始秘密；
- 接口定义是声明式元数据，不是执行授权；真实动作仍过宪法、审批、新鲜度、surface、lifecycle 与终局验证；
- 第一版只证明版本治理、回滚与路由合并，不证明接口进化收益；
- 后续 [Held-Out Interface Evolution Proposal 设计](interface-evolution-design.md) 增加确定性、训练/验证隔离的 mutation/crossover **提案**；候选不会自动注册或激活，安全字段不可变，真实配对 A/B 前不宣称进化收益。
