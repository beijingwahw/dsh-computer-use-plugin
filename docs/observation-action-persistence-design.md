# Observation Action Persistence 设计

## 定位

`ObservationActionStore` 为 Observation Action Ledger 提供 v2、canonical SHA-256、tmp+fsync+rename 原子快照，loader 兼容 v1/v2，并只在显式 `autonomy_resume` 且 token/surface 绑定一致时恢复观察历史。

持久化只恢复观察记录、全屏帧与 ROI 新颖性集合、对应基线及证据摘要；不恢复授权、审批、物理租约、预算、窗口焦点、动作执行权或完成权。默认关闭，保存故障不改变自主环结局。扩展契约见 [Observation Action Extension](observation-action-extension-design.md)。

## 配置

| 字段 | 缺省 | 含义 |
| --- | ---: | --- |
| `autonomyObservationActionPersistence` | `false` | 总闸；关闭时零文件 I/O、零输出变化 |
| `autonomyObservationActionPath` | `""` | 快照路径；空 = 不持久化 |

只有总闸开启、路径非空且 Observation Action Ledger 在场时构造 store。显式注入的 store 优先。

## 快照信封

```ts
interface ObservationActionSnapshotEnvelope {
  version: 2;
  savedAt: number;
  binding: { sessionId: string; surface: string | null };
  observationActions: ObservationActionSnapshot;
  digest: string;
}
```

- `digest` 对 canonical `observationActions` 计算；
- ledger 快照自身也保留 canonical digest，import 时二次校验；
- 新档写 v2；loader 接受 v1/v2 信封，先校验信封与原始快照 digest，再调用 ledger 的 v1→v2 只读迁移；坏档、未知版本、digest 不匹配、结构非法均整档拒绝，不半水合。

## Ledger 快照增强

为忠实续跑，`ObservationActionSnapshot` 增加：

```ts
baseline: { at: number | null; dhash: string | null };
frames: string[];
observationBaseline: string | null;
observations: string[];
```

- `baseline` 是最近一步的时间与帧指纹，包括非观察步；
- `frames` 是有界全屏帧新颖性集合，按首次出现顺序排列；
- `observationBaseline / observations` 是独立的 ROI 基线与有界集合，绝不与全屏 frames 混用；
- 记录级 `observationEvidence` 只含 domain、digest 与封闭 handoff；
- 所有字段只含时间、帧/ROI 指纹、封闭枚举与计数，不含截图、标签、payload、窗口 ID 或令牌；
- snapshot digest 覆盖全部字段。

## 恢复契约

`ObservationActionLedger.importSnapshot(snapshot)`：

- 校验 version、secretSafe、digest、记录闭集、seq 严格递增、累计计数与保留记录一致；
- 校验 `total === retained + evicted`、byKind/byEvidenceGain 合计、成本与物理派发累计下界；
- 校验全屏 baseline/frames 与 ROI observationBaseline/observations 的容量、唯一性、domain 与封闭 handoff；v1 缺 ROI 字段时仅在原 digest 验证后补空；
- 成功后防御性恢复记录、帧集合、基线、累计统计与下一 seq；
- 失败返回 `invalid-snapshot`，当前账本不变。

store `load(expected)` 额外校验信封 `binding.sessionId/surface`；不匹配返回 `identity-mismatch`，不调用 import。

## 自主环接线

- `buildAutonomyStack` 在 ledger + persistence 配置齐全时构造 store；
- `runAutonomousLoop` 开始 reset ledger；若显式传入 `initialObservationActions`，reset 后 import；
- 运行结束 finally 调用 `observationActionStore.save({ sessionId, surface })`；
- `autonomous_run` 不加载旧档，只在结束时保存；
- `autonomy_resume` 在跑环前 load(expected token/surface)，成功则把 ledger 快照作为 `initialObservationActions` 传入；
- save/load/import 异常均被吞掉，不改变动作、轨迹字段、终局相或完成裁决。

## 明确非目标

- 不恢复 Observation Action Budget；续跑视为新资源窗口。
- 不恢复 Evidence Graph 投影权限或自动重放历史动作。
- 不把观察历史当作任务成功证据。
- 不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。

## 验收

1. 纯核测试覆盖 snapshot baseline/frames、import 校验、digest、容量与防御性恢复。
2. store 测试覆盖原子写、坏档、digest、token/surface 绑定与权限收紧。
3. 续跑测试覆盖默认关、显式恢复、身份不匹配、保存故障不改变运行。
4. 发布测试覆盖 dist ledger/store 与生产接线。
5. 全量 typecheck/build/test/smoke/verify/遍历/接线普查通过后更新研究与路线图。
