# Frontier Evidence Graph

## 目的

把当前分散在 `WorldSnapshot`、`GroundingSpine`、`ActionVerifier`、`verifiedFacts`、`uiMemory`、`journal` 与 `FinalStateObserver` 中的证据，升级为一张跨帧、可查询、可失效、可解释因果关系的类型化图。

本设计不改变现有默认行为：图首先是纯内存、有界、确定性的观察面；只有显式注入或开启配置时才写入。

## 证据模型

### 节点

- `observation`：一次感知帧，记录指纹、文本、降级与场景。
- `element`：帧内元素，记录标签、角色、几何、置信与来源。
- `text`：OCR/弹窗文本证据。
- `action`：一次动作意图，只存脱敏摘要，不存键入原文、令牌或凭据。
- `outcome`：动作执行结果与验证明细。
- `fact`：已证判据、地标或场景事实。
- `prediction`：执行前预测，供后续 surprise 对账。
- `final-state`：宿主可信终局观察。

每个节点携带：

- 稳定 `id`、`kind`、`subject`、`claim`；
- `value`（有界净化后的 JSON）；
- `confidence: number | null`；
- `source`、`sourceRef`；
- `sessionId`、`surface`、`frameId`；
- `at`、`expiresAt`、`status`、`scope`。

状态：`active | stale | invalidated | superseded | conflicted`。

### 边

- `supports / contradicts`：证据支持或反驳同一主张；
- `refines`：局部专家精炼 VLM/OCR 证据；
- `derived-from / used`：派生与使用关系；
- `causes / follows`：动作到结果、动作到后续观察；
- `invalidates / supersedes / same-as / observed-in`：失效、替代、同证与帧内归属。

冲突不静默覆盖：同 `subject + scope` 出现不同 `claim` 时保留旧节点、标记 `conflicted`，并建立 `contradicts` 边；解决必须显式记录。

## 核心不变量

1. **Default parity**：图关闭时，感知、动作、判据与工具返回形状逐字节不变。
2. **Fail-soft**：写入、查询、容量驱逐和适配器故障不得拖垮主链。
3. **Bounded**：节点、边、值深度、字符串长度、数组长度均有硬上限；超限按 FIFO 驱逐并计数。
4. **Deterministic**：ID 按图内发号器递增；相同输入序列产生相同图。
5. **Provenance mandatory**：无来源、无时刻、无会话/表面身份的证据不得被提升为事实。
6. **No secret retention**：动作适配器只记录种类、目标标签、坐标、修饰键、键名、文本长度与判据索引，不记录键入内容、审批令牌或确认码。
7. **Invalidation explicit**：新帧替代旧帧、新证据替代旧主张均写边；不静默删除历史。
8. **Conflict visible**：矛盾证据双方保留，查询可返回未解决冲突；任何真实失败都阻止完成声明。

## 适配器

### Snapshot

`recordSnapshotEvidence(graph, snapshot, ctx)`：

- 创建 `observation` 节点，并用 `supersedes` 连接同一会话/表面的上一帧；
- 为元素、文本、弹窗、场景创建节点，以 `observed-in` 归属该帧；
- 同标签元素再现时替代旧节点；标签缺席不自动证明旧元素无效，避免把传感器遗漏当反证。

### Action

`recordActionEvidence(graph, action, outcome, ctx)`：

- 创建脱敏 `action` 与 `outcome` 节点；
- `action → outcome` 使用 `causes`；
- 动作引用 before observation 使用 `used`；
- 后续 observation 与最近动作建立 `follows`，只表达时间因果，不冒充物理因果。

### Fact / Final State

- `recordFactEvidence` 提供宿主驱动的 `verifiedFacts → fact` 投影，保留判据、指纹、surface 与证据引用；首版不自动镜像全局事实账，避免跨栈全局 sink 生命周期与敏感判据留存风险。
- `FinalStateObserver` 投影为 `final-state` 节点；每个 checkpoint 对相应判据事实建立 `supports` 或 `contradicts`。
- 终局写入使用与感知/执行相同的活动 `surface` 身份；surface 供给故障按主屏降级，绝不改变终局裁决。

## 接入策略

1. 新增纯核 `src/evidenceGraph.ts` 与适配器 `src/autonomy/evidenceGraphAdapters.ts`。
2. `RuntimeDeps.evidenceGraph?: EvidenceGraph` 为唯一注入位。
3. `createPerceive` 在快照最终合成后写入；`createExecute` 在动作返回后写入；`autoPilot` 在终局观察验证后写入。
4. 配置 `autonomyEvidenceGraph=false` 缺省关闭；`buildAutonomyStack` 仅在开启时铸图并注入。
5. 旧 `WorldSnapshot`、`ExecOutcome`、`PilotResult` 形状不变；图通过宿主注入端口读取。

## 验收

- 纯核测试：节点/边、冲突、失效、替代、因果链、TTL、容量、脏输入、脱敏、确定性。
- 适配器测试：快照跨帧、动作因果、判据事实、终局冲突。
- 集成测试：开关关时感知/执行结果与关闭前一致；开启时图可查询且主链不受写入故障影响。
- 全量门禁：typecheck、build、source/dist smoke、traversal、wiring、cycle、genesis、完整 Node 套件。

## 首版落地边界

- `autonomyEvidenceGraph=false` 缺省关闭；开启后仅增加观察节点，`WorldSnapshot`、`ExecOutcome`、`PilotResult` 与完成裁决不变。
- 普通新帧使用 frame-scoped observation，旧帧显式 `supersedes`，不把正常画面变化误报为 `contradicts`。
- 图为纯内存有界 sidecar，不含持久化、分布式同步、自动事实镜像或独立完成 oracle；这些属于后续深化项。
