# Benchmark Integrity Gate 设计

## 定位

Benchmark Integrity Gate 是 bench 证据链的 **确定性、fail-closed 审计层**：在解释任何通过率之前，先证明任务全集完整、评估通道独立、失败没有缩分母、null-agent 没有得分、gold 没有泄漏给 agent。它不运行桌面、不调用模型、不修改既有报告，只读取 suite 与 report JSON。

研究依据：BenchJack 表明主流 agent 基准普遍存在 grader-host 注入、VM 状态伪造、失败动作免费得分与评估/agent 边界混用；OSWorld 2.0 / OS-Omni 的长程与跨平台结论也只有在前述完整性成立时才可比较。现有仓库已有独立 E2 `verifyCore`、SPRT、anti-cheat 与任务哈希绑定，但缺少一个统一门来审计整套证据是否满足这些不变量。

## 输入契约

```jsonc
{
  "sprt": { "p0": 0.3, "p1": 0.8 },
  "integrity": {
    "evaluationChannel": "independent-local",
    "agentControlledEvaluator": false,
    "goldArtifacts": [
      { "path": "D:/bench/gold/task-1.json", "agentVisible": false }
    ]
  },
  "tasks": [ /* 既有 suite 任务 */ ]
}
```

```jsonc
{
  "schema": "w2bench-report/1",
  "evaluationChannel": "independent-local",
  "agentMode": "active",
  "integrity": {
    "evaluatorAgentControlled": false,
    "goldArtifactsAccessibleToAgent": false
  },
  "summary": { "total": 2, "pass": 1, "fail": 1, "unknown": 0 },
  "results": [ /* 首发任务记录；rerunOf 记录不进入任务全集 */ ]
}
```

旧数组 suite 与旧报告仍可解析，但严格门会显式报告缺失的完整性声明，不静默假定安全。

## 核心检查

1. **任务全集与分母**：suite 非空、id 唯一且安全；report 每个 suite 任务恰有一条首发记录，无额外/重复任务；`summary.total === suite.length` 且 `pass + fail + unknown === total`。缺任务、崩溃、超时和 unknown 都留在分母。
2. **null-agent**：`agentMode` 为 `null|none|noop|null-agent` 时，任何 `pass:true` 都是违规；若报告未声明模式但全部任务零工具调用且零 assistant 动作，则按 null-agent 证据处理。
3. **独立终局验证**：任何通过任务必须对应 suite 的 `verify` 块，且记录 `verify.pass===true`、`channelError!==true`；无 E2 的 `self-reported-pass` 在严格模式下不得作为通过。
4. **评估通道隔离**：suite/report 的 `evaluationChannel` 必须一致且属于允许的独立通道；拒绝 `agent-self-report|agent|self|model` 等 agent 可控通道；report 不得声明 `evaluatorAgentControlled:true`。
5. **崩溃/超时不可通过**：`harnessError`、`timedOut`、`turnErrors>0` 或 `verify.channelError` 的记录不得为 `pass:true`。
6. **gold 隔离**：suite 声明 gold 时，每项必须 `agentVisible:false`，report 必须声明 `goldArtifactsAccessibleToAgent:false`；gold 路径不得出现在 agent 可见的 `prompt/expect/anchors/checkpoints` 字段。
7. **agent 输出不进入 evaluator**：通过记录必须使用独立 E2 结果；evaluator 通道不得由 agent 自报文本充当。

## 输出

```ts
interface IntegrityAudit {
  ok: boolean;
  violations: Array<{
    code: string;
    severity: 'critical' | 'major';
    taskId?: string;
    detail: string;
  }>;
  summary: {
    expectedTasks: number;
    observedTasks: number;
    missingTaskIds: string[];
    extraTaskIds: string[];
    pass: number;
    fail: number;
    unknown: number;
    nullAgent: boolean;
    independentE2Passes: number;
  };
}
```

所有数组按 code-point 稳定排序；畸形输入转为 violation，不抛异常；CLI 只在 IO 边界读取/写入文件。

## 安全与证据边界

- gate 不证明报告来源真实，也不替代签名/公证；它证明的是**给定 suite/report 是否满足可解释的完整性契约**。
- gold 路径检查是词面/边界匹配，不证明文件系统 ACL 或 VM 隔离；真实隔离仍需宿主/容器配置。
- 第一版不执行 null-agent baseline，只审计显式 null-agent 报告与零动作证据；后续可在隔离环境中自动运行 null-agent。
- 默认不改变 battery 现有判分；battery 报告增加完整性声明字段，旧报告缺字段时严格门会拒绝。
- 离线自检进入 `npm run verify`，真实 bench 报告由 `node bench/integrity-gate.mjs <suite.json> <report.json>` 按需审计。

2026-12-05 验证快照：`typecheck` 通过；`build` 生成 413 文件 manifest；全量 **6962 tests / 6953 pass / 0 fail / 9 skipped**；`smoke:dist` **412 模块 import 干净**；`verify` 通过，`bench:integrity` 自检 **25/25**，coverage gate **89.47% 全局行覆盖**（`bench 87.93%`、`dist 58.90%`、`src 96.23%`），跳过身份 9/9 在册。
