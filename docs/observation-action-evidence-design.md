# Observation Action Evidence Projection 设计

## 定位

`ObservationActionEvidenceProjector` 把 `Observation Action Ledger` 的 v1/v2 `scroll / inspect / ask_vlm / zoom_inspect / switch_window` 记录投影为 Evidence Graph 的 `action / outcome` 节点与因果边，使观察动作的成本、帧/ROI 新颖性与结局进入跨帧证据审计。ROI 与窗口证据只含 domain、digest 与封闭 handoff，详见 [Observation Action Extension](observation-action-extension-design.md)。

该投影是 opt-in、默认关闭的只读 sidecar：不执行动作、不改变策略、不替代宪法、审批、新鲜度、surface、lifecycle、verifier 或独立终局 oracle。

## 前置条件

- `autonomyObservationActionLedger=true`；
- `autonomyEvidenceGraph=true`；
- `autonomyObservationActionEvidence=true`。

任一前置缺席时不构造投影器，保持历史路径。显式注入的 projector 优先于配置构造。

## 节点契约

每条观察记录投影两个节点：

### action

- `kind: action`；
- `subject: observation-action:<session>:<surface>:<seq>`；
- `claim: <kind>:<outcome>:<evidenceGain>`；
- `source: system`；
- `value` 只含 `seq / kind / actionDigest / outcome / evidenceGain / beforeDigest / afterDigest / costMs / physicalDispatches / at`，以及可选 `observationEvidence`；
- `frameId = afterDigest`，`scope = observation-action:<seq>`。

### outcome

- `kind: outcome`；
- `subject: observation-outcome:<session>:<surface>:<seq>`；
- `claim: <outcome>:<evidenceGain>`；
- `source: perception`；
- `value` 只含 `seq / outcome / evidenceGain / costMs / physicalDispatches / at`，以及可选 `observationEvidence`；
- `frameId = afterDigest`，`scope = observation-outcome:<seq>`。

原始 target label、payload、typed text、模型原文、路径与令牌不进入图；动作身份只使用 ledger 的 `actionDigest`。

## 边契约

- `action → outcome`：`causes`，reason `observation action outcome`；
- `action → before observation`：`derived-from`，reason `observation action baseline`；
- `outcome → after observation`：`observed-in`，reason `observation action frame`；
- 当前 action → 上一条 action：`follows`，reason `observation action sequence`。

前后全屏帧观察通过 `snapshot:<session>:<surface>` 主题与 `frameId` 精确匹配；找不到时省略对应边，不伪造观察节点。ROI 指纹不与全屏 observation 节点强行连接，窗口摘要也不替代帧观察。

## 幂等与更新

- projector 维护 `seq → { actionId, outcomeId, fingerprint }` 游标。
- fingerprint 覆盖完整记录，包括可选 `observationEvidence`；相同 seq 与相同 fingerprint 且节点仍在图中时重复投影为零写入，v1 无该字段时保持旧指纹语义。
- 内容变化时创建新节点并 `supersede` 旧 action/outcome；ledger 正常记录不可变，因此该路径只用于防御与未来兼容。
- session/surface 变化时 reset 游标，避免跨任务串边。
- 所有图操作异常被吞掉，不改变自主环结局。

## 汇总面

```ts
interface ObservationActionEvidenceSummary {
  version: 1;
  secretSafe: true;
  projectedRecords: number;
  actionNodes: number;
  outcomeNodes: number;
  edges: number;
  digest: string;
}
```

汇总只含计数与 canonical digest。`PilotResult.observationActionEvidence` 与 `autonomous_run` 锚点 `observation_action_evidence` 仅在开启时出现。

## 调用时机

- `runAutonomousLoop` 开始 reset projector；
- 运行结束、Evidence Graph Audit 之前，用最终 ledger 快照投影一次；
- 投影失败不改变 result，除非显式开启且投影器正常返回摘要。

## 明确非目标

- 不把 `evidenceGain` 当作任务成功分数。
- 不自动修复、失效或替代其他证据节点。
- 不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优。
- 不替代 Observation Action Ledger、Behavior Narrative、Task State 或 Trajectory Trust Gate。

## 验收

1. 纯核测试覆盖节点/边、前后帧精确匹配、幂等、session/surface 隔离、秘密安全与摘要 digest。
2. 自主环测试覆盖默认关、前置依赖缺席、显式开启、投影异常不改变运行、工具锚点。
3. 发布测试覆盖 dist projector 与生产接线。
4. 全量 typecheck/build/test/smoke/verify/遍历/接线普查通过后更新研究与路线图。
