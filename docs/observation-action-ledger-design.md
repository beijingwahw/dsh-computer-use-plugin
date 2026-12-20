# Observation Action Ledger 设计

## 定位

统一记录 `scroll`、`inspect`、`ask_vlm`、`zoom_inspect`、`switch_window` 五类主动观察动作的因果、成本与证据增益。该账本是 opt-in、默认关闭的只读 sidecar：不发起观察动作、不改变策略候选、不绕过宪法/审批/新鲜度/surface/lifecycle/verifier，也不替代独立终局 oracle。zoom/切窗的完整安全与证据契约见 [Observation Action Extension](observation-action-extension-design.md)。

前沿依据：OSWorld 2.0 与 OS-Omni 把失败集中到长程状态、动态更新与终局验证；Agent S3 的 Behavior Narrative 证明压缩动作后的可观察变化有助于轨迹审计；LASER 与 Agent S2 支持把观察视为有成本的信息获取，而不是免费操作。

## 观察动作闭集

| kind | 含义 | 物理派发语义 |
| --- | --- | --- |
| `scroll` | 改变视口以暴露新内容 | 真实滚动次数由执行回执提供；缺席时记 `null` |
| `inspect` | 放大/细察当前视野 | 通常零物理派发；不把像素变化当作任务成功 |
| `ask_vlm` | 请求视觉模型观察整屏并给建议 | 通常零物理派发；建议只供下一轮策略消费 |
| `zoom_inspect` | 裁剪/放大当前帧的 ROI 观察 | 固定零物理派发；ROI 指纹不进入全屏帧集合 |
| `switch_window` | 同 surface 精确窗口 ID 的前台切换 | 未调用为 0，调用已发生为 1，回执缺失为 null；必须独立核验前台交接 |

`wait`、`declare`、`recall_skill`、输入保持与元动作不进入本账本；`click/type/hotkey/drag` 等世界动作也不进入。闭集只接受上述精确字面量，不使用字符串模糊匹配。

## 记录契约

每次自主环落账调用 `record(input)`：

```ts
interface ObservationActionInput {
  action: Pick<PolicyAction, 'kind' | 'target' | 'payload'>;
  outcome: StepOutcome;
  snapshotDhash: string | null;
  at: number;
  physicalDispatches?: number | null;
  observationEvidence?: ObservationActionEvidence;
}
```

账本对每个合法步更新“上一步时间/帧指纹”，但只保留观察动作：

- `seq`：账本内单调序列，不从步骤索引猜测。
- `kind`：封闭观察动作字面量。
- `actionDigest`：旧三类动作继续对 `kind + targetLabel` 的规范化 JSON 做 SHA-256；`zoom_inspect` 额外绑定规范化 ROI 参数，`switch_window` 额外绑定窗口 ID 的 SHA-256 摘要。不保存原始 target、payload、窗口 ID、typed text、note 或令牌。
- `outcome`：`progress | no_effect | regress | error`。
- `beforeDigest / afterDigest`：上一步与本步 snapshot dhash；缺失保持 `null`，不伪造变化。
- `evidenceGain`：
  - `full-screen`：`unknown` 为前后帧任一缺失，`unchanged` 为同帧，`changed-frame` 为已出现但不同于前帧，`new-frame` 为本次运行首次出现；
  - `roi`：使用独立 ROI baseline 与 observations 集合，语义相同但永不与全屏 frames 混用；ROI 指纹首次出现即 `new-frame`，缺失为 `unknown`；
  - `switch_window` 的窗口摘要与 handoff 只作为额外审计证据，不替代全屏帧比较。
- `costMs`：与上一步的时间差，下限 0；首步为 0。它是观察周期成本代理，不是网络 token 或精确动作耗时。
- `physicalDispatches`：真实回执整数；缺席为 `null`，零与未知严格区分。
- `at`：注入时钟值。

## 有界性与确定性

- 默认最多保留 256 条观察记录；超出后 FIFO 驱逐最旧记录，并累计 `evicted`。
- 全屏帧与 ROI 观察集合分别最多 512 个 digest，按首次出现顺序驱逐；不保存截图或图像。
- 所有计数在驱逐后仍保留，`total / retained / evicted` 可对账。
- 快照为防御性拷贝；调用方修改快照不影响账本。
- canonical digest 覆盖版本、总数、保留/驱逐数、全部保留记录与汇总计数；同输入序列必得同 digest。
- v2 快照包含 `version: 2`、全屏 `baseline / frames`、ROI `observationBaseline / observations` 与可选记录级 `observationEvidence`；只含时间、digest、domain 与封闭 handoff。v1 快照先校验原 digest，再迁移缺失 kind 计数与空 ROI 集合。
- 任何畸形输入被拒绝或忽略，绝不抛异常炸自主环。

## 汇总面

```ts
interface ObservationActionSummary {
  total: number;
  retained: number;
  evicted: number;
  byKind: Record<ObservationActionKind, number>;
  byEvidenceGain: Record<ObservationEvidenceGain, number>;
  totalCostMs: number;
  totalPhysicalDispatches: number;
  unknownPhysicalDispatches: number;
}
```

汇总只含计数、封闭枚举与 digest，不含标签、载荷、路径、typed text、审批令牌或模型原文。

## 自主环接线

- 新配置 `autonomyObservationActionLedger: boolean`，默认 `false`。
- `buildAutonomyStack` 仅在显式开启时铸造 `ObservationActionLedger` 并注入 `AutonomyDeps.observationActions`。
- `runPilotLoop` 开始时 `reset()`；每次 `recordStep` 后调用 `record()`；结束时把防御性快照放入 `PilotResult.observationActions`。
- 端口缺席、record/reset/snapshot 故障均被吞掉，不改变动作、轨迹字段、终局相或完成裁决。
- 账本不自动持久化；第一版只证明运行内因果与成本可审计。

## 明确非目标

- 不把 `evidenceGain` 当作任务成功分数。
- 不根据账本自动选择或执行滚动/缩放/切窗。
- 不声称 token 成本已被精确计量；`costMs` 只是观察周期代理。
- 不替代 Behavior Narrative、Task State、Evidence Graph、Verifier Ensemble 或 Final-State Observer。
- 不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。

## 验收

1. 纯核测试覆盖闭集、帧新颖性、成本、物理派发未知、FIFO 驱逐、防御性快照与 canonical digest。
2. 自主环测试覆盖默认关零输出、显式开启、只记录观察动作、异常不改变终局。
3. 发布测试覆盖 dist 纯核与生产接线路径。
4. 全量 typecheck/build/test/smoke/verify/遍历/接线普查通过后更新研究与路线图。
