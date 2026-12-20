# Execution Recovery Query Surface Design

## 定位

Durable Action Lifecycle Journal 已经能写 intent、boundary、settlement，并可从 WAL 分类中断生命周期；strict WAL 又补上文件 fsync、单写者租约、启动接管与轮转救砖。但恢复事实目前只以启动日志总数出现：`verify_journal` 只看内存主链，`self_diagnose` 不看 durable WAL，模型没有专用工具回答“哪些动作中断、是否跨过物理边界、应在哪个 surface 复核、是否必须转人工”。

本设计增加一个**默认关闭、只读、秘密安全的执行恢复查询面**。它不重放动作、不批准、不结算、不补偿，只把已有 WAL 事实变成有界、可过滤、可执行的恢复建议。

## 现状审计

| 面 | 已有能力 | 缺口 |
| --- | --- | --- |
| WAL 读取 | 当前代与 `.1`/`.2` 逐行校验、坏行隔离 | 返回原始行，调用方必须自行归并 |
| 恢复 reducer | intent-only / interrupted / settled / orphan / duplicate / incomplete 分类 | 不含时间、reason、window、token 前缀或 trace digest |
| 启动接线 | 打印 lifecycle 总数、quarantined、incomplete | 无结构化持久报告，无分类计数 |
| `verify_journal` | 内存主链完整性与最近动作 | 不覆盖 WAL，可能主链空而 WAL 有中断事实 |
| `self_diagnose` | 截图、记忆、journal、telemetry 等体检 | 无 durable capability 与中断生命周期检查 |
| 工具注册 | telemetry 门控观察工具 | 无专用 recovery 工具，模型无法主动查询 |
| 白名单 | 只读工具与 bench 闭集镜像 | 新工具必须同步二分类与 allowlist |

结论：下一项高杠杆升级不是继续增加写路径，而是让已持久化的执行事实**可发现、可查询、可安全交给人工/Agent 下一步处理**。

## 非目标

- 不自动重放、批准、结算、补偿或清除 WAL。
- 不把 recovery 分类当动作成功 oracle；`settled` 只表示生命周期记录闭合。
- 不持久化或输出 raw args、typed text、URL、OCR、密钥、token、confirm code、异常全文。
- 不改变现有 lifecycle、approval、escrow、journal 写入语义。
- 不在 durable 关闭时读取 WAL、增加工具或改变 `verify_journal` / `self_diagnose` 输出。

## 架构决策

### 1. 纯查询组合层

在 `src/actionLifecycleRecovery.ts` 增加 `queryDurableActionLifecycleRecovery(walPath?, options)`：

1. 调用现有 `readDurableActionLifecycleWal`；
2. 调用纯 reducer；
3. 增加 secret-safe 摘要字段；
4. 按时间倒序、lifecycle id 稳定排序；
5. 应用 surface/classification/include-settled 过滤；
6. 限制返回条数与 integrity issue 数；
7. 返回 capability、分类计数、截断/驱逐计数与建议。

查询永不调用 `armDurableWal`、锁获取、truncate、rename、append、approval、escrow、compensation 或 backend。测试用 throwing spies 证明零副作用。

### 2. 扩展恢复摘要，但不扩大秘密面

`DurableActionLifecycleRecovery` 增加可选字段：

```ts
firstAt: number;
lastAt: number;
reasonCode?: string;
windowId?: string;
tokenId?: string;       // 现有 8 位 hex 前缀
traceDigest?: string;   // 现有 64 位 hex
```

这些字段只从已校验事件复制。`actionKey`、`planId`、`surface` 继续沿用既有封闭方言。任何未知字段、自由文本或超长值都不进入查询结果。

### 3. 恢复建议是封闭枚举

| classification | recommendedAction |
| --- | --- |
| `aborted-or-not-dispatched` | `verify-not-dispatched` |
| `interrupted-post-boundary` + dangerous | `human-review-required` |
| `interrupted-post-boundary` + non-dangerous | `re-perceive-same-surface` |
| `settled` | `none` |
| `orphan-settlement` / `orphan-event` | `integrity-review-required` |
| `duplicate-terminal` | `integrity-review-required` |
| `incomplete-history` | `integrity-review-required` |

建议只描述下一步认知动作，不授权自动重试。`interrupted-post-boundary` 即使非危险，也必须先重新感知同 surface；危险动作一律转人工。

### 4. 专用只读工具 `execution_recovery`

新增 `createExecutionRecoveryTool(config)`，仅在 `actionSpineLifecycleDurable=true` 时挂载，不依赖 telemetry 开关。参数：

- `limit`: 1..50，默认 10；
- `surface`: 可选 canonical `host:<i>` / `android:<serial>`；
- `classification`: 可选封闭枚举；
- `include_settled`: 默认 false；
- `include_integrity_issues`: 默认 true。

输出：

```json
{
  "status": "SUCCESS | DEGRADED | FAILED",
  "state_anchor": {
    "durable": true,
    "capability": { "level": "file-fsync", "singleWriter": true, "lock": "acquired" },
    "counts": { "settled": 3, "interrupted_post_boundary": 1, "orphan": 0 },
    "quarantined": 0,
    "evicted": 0,
    "truncated": false
  },
  "recoveries": [],
  "integrity_issues": [],
  "next_step": "Re-perceive the recorded surface before any retry; dangerous interrupted actions require human review."
}
```

规则：

- WAL 缺失/不可读：`FAILED`，不伪造空历史。
- 无中断但 capability 不完整：`DEGRADED`。
- 有 orphan/duplicate/incomplete：`DEGRADED`。
- 纯 settled 且能力完整：`SUCCESS`。
- 输出排除文件路径、owner token、key、raw error message；错误只映射为封闭 code。

### 5. 自省与既有工具集成

- `self_diagnose` 仅在 durable 开启时增加 `durable-action-lifecycle` 检查：
  - 能力完整且无中断：GREEN；
  - interrupted/能力降级：AMBER；
  - WAL 不可读或完整性错误：RED。
- `verify_journal` 默认输出不变；durable 开启时增加 `durable_wal` 摘要与 `execution_recovery` 提示，避免把“内存链完整”误报为“执行历史完整”。
- 启动日志改用同一查询组合层，输出分类计数而非只有总数。
- 工具注册进 `KNOWN_READ_ONLY_TOOL_NAMES` 与 `PLUGIN_TOOL_ALLOWLIST`，并进入 `CONFIG_GATED_TOOLS` 的 durable 门，保证缺席可披露。

## 失败与边界

| 情况 | 行为 |
| --- | --- |
| durable 关闭 | 工具不挂载；self_diagnose/verify_journal 零新增字段 |
| journal 内存模式 | 工具不挂载；启动 strict arm 已诚实失败 |
| WAL 缺失 | FAILED + `wal-missing`，不返回“无中断” |
| 坏行 | 隔离并计 quarantined；好行继续；DEGRADED |
| 跨代缺 prefix | incomplete-history；DEGRADED；不声称完整 |
| reducer 驱逐 | 返回 evicted/truncated；DEGRADED |
| 非法 surface/classification | 结构化 FAILED，不读取 WAL |
| 查询异常 | 结构化 FAILED + 封闭 code，绝不抛 |

## 可证伪验收标准

### 查询纯核

- 构造 settled、intent-only、interrupted dangerous/non-dangerous、orphan、duplicate、incomplete 七类夹具，分类与 recommendedAction 全部匹配上表。
- 过滤 surface/classification/include-settled 后结果精确；非法参数零 WAL 读取。
- limit 1..50 硬夹取；超过上限返回 truncated；reducer 驱逐如实返回 evicted。
- firstAt/lastAt/reason/window/tokenId/traceDigest 只来自已校验事件，未知字段与自由文本拒绝。
- throwing backend/approval/escrow/compensation/lock/truncate spies 证明查询零副作用。

### 工具与接线

- 默认配置不含 `execution_recovery`；durable 开启即挂载，telemetry 关闭也仍挂载。
- 工具输出通过 JSON schema 断言；raw typed text、URL、OCR、token、confirm code、路径与异常全文均不出现。
- `self_diagnose` durable 关闭时无新 check；开启后 GREEN/AMBER/RED 三态正确。
- `verify_journal` durable 关闭逐字节旧输出；开启时增加 WAL 摘要且不改变原 chain 字段。
- `CONFIG_GATED_TOOLS`、`KNOWN_READ_ONLY_TOOL_NAMES`、`PLUGIN_TOOL_ALLOWLIST` 三处同步，装配断言与缺席披露测试通过。

### 恢复与安全

- 真实子进程写 intent/boundary 后 SIGKILL，重启查询返回 interrupted，surface 正确，建议为 re-perceive/human-review。
- 危险中断永不建议自动 retry；非危险中断也只建议先 re-perceive。
- 查询不改变 WAL 字节、锁目录、approval 状态、escrow ledger 或 compensation tracker。
- 完整 Node/Python、typecheck、build、smoke、traversal、wiring、cycle、discard、genesis、diff 全绿。

## 实施顺序

1. 扩展纯恢复摘要与查询组合层，先做七类夹具与零副作用测试。
2. 新增 `execution_recovery` 工具与三处白名单/门控同步。
3. 接入 self_diagnose、verify_journal 与启动分类日志。
4. 增加真实子进程恢复查询测试与秘密安全执法。
5. 更新 design/roadmap/config docs/registry/debt，执行完整验证。

## 暂缓项

- 自动恢复审批、自动补偿、自动重放需要独立安全设计，本查询面只提供建议。
- 跨主机恢复查询需要复制与共识协议，超出本机 WAL 范围。
- 真实 Linux/macOS/Android GUI 恢复 E2E 仍需对应设备与 runner。

## 实施证据（2026-12-04）

本设计已落地，所有新增行为保持 opt-in/default-off：

- `src/actionLifecycleRecovery.ts` 提供只读查询组合层，恢复摘要新增 `recommendedAction`、`reasonCode`、`windowId`、`tokenId`、`traceDigest`、`firstAt`、`lastAt`；非法过滤参数在读取 WAL 前返回 `invalid-query`。
- `src/tools/observabilityTools.ts` 新增 `execution_recovery`，仅在 `actionSpineLifecycleDurable=true` 时挂载，独立于 telemetry；`verify_journal` 与 `self_diagnose` 只在 durable 开启时增加 WAL 摘要/检查，默认输出逐字节保持旧形状。
- 工具注册、只读分类、`CONFIG_GATED_TOOLS`、宿主工具策略与 bench 闭集镜像已同步；查询不调用 append、lock、truncate、rename、approval、escrow、settlement、compensation 或 backend。
- 真实子进程写 intent/boundary 后 `SIGKILL`，重启查询返回 `interrupted-post-boundary` 与 `human-review-required`；查询前后 WAL 字节、stale lock 目录与 owner 文件字节完全不变。
- 聚焦执法：恢复查询/工具/真实子进程/R29 方言 **25/25**；工具与配置集成 **41/41**；typecheck PASS。
- 完整 Node **6763 tests / 6754 pass / 0 fail / 9 skipped**（114935.2047ms）；完整 Python **1295 tests OK（2 skipped）**。
- build **401 files / 7172 KiB**、contentDigest **`c0a6ec32a3e1`**；源码 smoke **399 modules**；dist smoke **400 modules + 401 hashes** 全部一致。
- 遍历 **1176/1176**；wiring **766/766**；cycle **0 value-only cycles**（15 个 type-only SCC）；discard **30/30**；genesis **虚报/实跑异常 0 条**；`git diff --check` 通过。

边界保持不变：`settled` 不是动作成功 oracle；危险中断只建议人工复核，非危险中断也只建议先重新感知同 surface；Windows 目录 fsync 仍诚实报告 `file-fsync`，不宣称真实断电或跨平台 GUI E2E。
