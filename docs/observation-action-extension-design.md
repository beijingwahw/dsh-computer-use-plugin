# Observation Action Extension：zoom_inspect 与 switch_window 契约

## 1. 定位与决策

本契约把观察动作闭集从 `scroll / inspect / ask_vlm` 扩展为：

```text
scroll / inspect / ask_vlm / zoom_inspect / switch_window
```

动作名与现有工具名严格一致；`zoom`、`zoom-inspect`、`window-switch` 等别名不进入任何闭集、预算或持久化格式。扩展仍为 **opt-in、默认关闭**：不改变内置策略默认动作，不绕过宪法、审批、新鲜度、surface、lifecycle、verifier 或独立终局 oracle。

设计取舍：

1. `zoom_inspect` 是纯观察：裁剪/放大当前帧，零物理派发，不移动鼠标、不点击、不键入。
2. `switch_window` 是焦点世界动作：只接受宿主授权的精确 `windowId`，拒绝标题关键词模糊匹配；API 被调用不等于前台交接成功。
3. 两者都进入观察账本与预算，但证据域不同：ROI 裁剪指纹不能与全屏指纹直接比较。
4. 内置 `PolicyEngine` 不自动发明这两种动作；自定义/宿主策略可显式发出，生产端口由独立配置门控。
5. 旧 v1 观察快照必须可只读迁移；恢复历史证据绝不恢复窗口授权、焦点、预算、审批或完成权。

## 2. 闭集与动作载荷

### 2.1 `zoom_inspect`

```ts
interface ZoomInspectPayload {
  x: number;                 // finite, [0, 1]
  y: number;                 // finite, [0, 1]
  half_size?: number;        // finite, (0, 0.5]，缺省 0.15
  auto_descend?: boolean;    // 缺省 true
  surface?: string;          // 必须与当前绑定 surface 一致
}
```

- 非法坐标、非法 `half_size`、跨 surface 或端口缺席：`no_effect`，`physicalDispatches: 0`，不派发。
- 成功捕获 ROI：`no_effect`，`physicalDispatches: 0`；信息增益只进入观察证据，不声明任务进展。
- 捕获失败：`error`，仍保持零物理派发。
- 预期视觉效应：`no-impact`；不铸预言，不要求全屏像素变化。

### 2.2 `switch_window`

```ts
interface SwitchWindowPayload {
  windowId: string;          // 非空、<=128 字符、无控制字符的精确身份
  surface?: string;          // 本增量只允许同 surface 切窗
}
```

- 只接受精确 `windowId`；`titleKeyword` 与非精确身份一律拒绝。
- 目标必须由宿主端口授权为当前目标窗或已绑定模态窗；策略载荷不能自我授权。
- 派发前必须取得可读的原生前台身份；不可读时拒绝派发。
- API 调用后必须独立读取原生前台 `windowId` 并精确相等，才算 `verified`。
- 标题或 OCR 只能作为人工诊断，不能替代原生 ID 证明。
- 已验证且取得新鲜全屏帧：`progress`，`physicalDispatches: 1`。
- API 已调用但前台不可读或不匹配：`no_effect`，`physicalDispatches: 1`，注记使用封闭原因码。
- API 抛出：`error`；若宿主回执确认调用已发生，仍记 `physicalDispatches: 1`，不假定未交付。
- 预检拒绝、未授权、端口缺席：`no_effect`，`physicalDispatches: 0`。
- 合法载荷的预期视觉效应按风险档为 `may-change / must-change`；非法载荷为 `no-impact`。切窗必须走派发前新鲜度闸与预言/效果验证路径。

## 3. 观察证据模型

现有 `beforeDigest / afterDigest` 继续只表示**同域全屏快照指纹**。新增秘密安全的可选证据对象：

```ts
type ObservationEvidenceDomain = 'full-screen' | 'roi';
type WindowHandoff = 'verified' | 'mismatch' | 'unavailable' | null;

interface ObservationActionEvidence {
  domain: ObservationEvidenceDomain;
  observationDigest?: string | null; // ROI 或不可直接比较的观察帧指纹
  beforeWindowDigest?: string | null; // SHA-256(windowId)，绝不保存原始 ID
  afterWindowDigest?: string | null;
  handoff?: WindowHandoff;
}
```

规则：

- `zoom_inspect` 使用 `domain: 'roi'`；`observationDigest` 为裁剪帧指纹。没有新鲜全屏后帧时 `afterDigest` 必须保持 `null`，不得把 ROI 指纹冒充全屏变化。
- `switch_window` 使用 `domain: 'full-screen'`；前后窗口身份只存 SHA-256 摘要，`handoff` 只存封闭枚举。
- 旧三类动作不写该对象，历史记录逐字段保持兼容。
- 所有 digest 均限长且只允许秘密安全字符；原始窗口 ID、标题、ROI 文字、payload、路径、模型文本与令牌不得进入账本、预算快照或 Evidence Graph。

## 4. 增益、成本与物理派发

### 4.1 证据增益

`evidenceGain` 保持现有四个封闭值，但比较域由动作证据明确决定：

- `full-screen`：沿用 `beforeDigest / afterDigest` 与全屏帧集合；`new-frame` 为首次出现，`changed-frame` 为已出现但不同于前帧，`unchanged` 为同帧，`unknown` 为任一指纹缺失。
- `roi`：使用独立的 ROI 观察基线与有界 `observationDigest` 集合；`new-frame` 为该 ROI 指纹首次出现，`changed-frame` 为已出现但不同于前一 ROI，`unchanged` 为同一 ROI，`unknown` 为指纹缺失。ROI 指纹永不写入全屏 `frames` 集合。
- `switch_window` 额外记录前后窗口摘要与 `handoff`，但窗口摘要不替代全屏帧比较，也不单独构成任务成功。

### 4.2 预算增益

- `scroll / switch_window` 沿用“`progress` 且全屏 `new-frame / changed-frame`”才算增益。
- `zoom_inspect` 是零物理派发观察：只要 `domain: 'roi'`、ROI 指纹存在且本次运行首次出现，就构成**观察预算增益**，即使 `outcome: 'no_effect'`；重复 ROI、缺失指纹、`regress / error` 均无增益。
- `inspect / ask_vlm` 保持现有语义，不因本扩展改变。
- 未知帧、缺失证据、未验证切窗一律保守按无增益处理。

### 4.3 成本与派发

- `costMs` 继续是相邻步骤墙钟代理，不是 token 或精确动作耗时。
- `zoom_inspect` 回执必须显式给出 `physicalDispatches: 0`；禁止把截图/裁剪次数算作物理派发。
- `switch_window` 的 `physicalDispatches` 只来自宿主回执：未调用为 `0`，调用已发生为 `1`，回执缺失为 `null`。API 成功但前台不可读仍可记 `1`，因为焦点可能已改变。
- 任何端口都不得用“捕获成功”“API 返回成功”或“matched title”伪造物理派发与前台交接。

## 5. 运行时注入端口

自主环器官不得直接 import `system` 或模型工具；由宿主适配器注入：

```ts
interface RuntimeZoomInspectPort {
  inspect(input: {
    x: number; y: number; halfSize: number; autoDescend: boolean; surface?: string;
  }): Promise<{
    ok: boolean;
    observationDigest?: string | null;
    frameId?: number | null;
    surface?: string | null;
    windowIdDigest?: string | null;
    errorCode?: 'invalid-arguments' | 'capture-failed' | 'surface-mismatch' | 'unavailable';
  }>;
}

interface RuntimeSwitchWindowPort {
  switchById(input: { windowId: string; surface?: string }): Promise<{
    dispatched: boolean;
    handoff: 'verified' | 'mismatch' | 'unavailable';
    beforeWindowDigest?: string | null;
    afterWindowDigest?: string | null;
    surface?: string | null;
    errorCode?: 'unauthorized' | 'target-changed' | 'preflight-unavailable' |
      'dispatch-failed' | 'handoff-unavailable' | 'surface-mismatch';
  }>;
}
```

生产适配器复用现有 `captureScreenWithOverlay`、`switchWindowById`、`getForegroundWindowIdentity` 与坐标映射逻辑；不得复用模型工具的标题模糊匹配路径。端口必须自行做目标授权与目标身份复检，runtime 只做载荷形状、surface 与风险档防御式校验。

`ExecOutcome` 与 `StepRecord` 增加可选 `observationEvidence`；`recordStep` 原样传给账本和预算。该对象只含 digest、封闭枚举与 domain，不改变既有轨迹字段的必要性。

## 6. 安全与失败语义

- `zoom_inspect` 固定 `riskTier: 'benign'`，零输入派发；跨 surface、非法参数、端口缺席均拒绝。
- `switch_window` 是焦点改变动作，必须至少为 `sensitive`；`benign` 载荷在派发前拒绝。
- 只允许同 session、同 lifecycle、同 surface 的精确 ID 切窗；跨 surface 留作后续显式契约。
- 宿主授权集合只包含当前目标窗与显式绑定模态窗；标题关键词、进程名、模糊匹配、热键轮换均不可作为替代。
- 派发前原生身份不可读、目标已变化或授权失效：不调用切换 API。
- 派发后以 50ms 间隔、最多 40 次轮询原生前台 ID；精确匹配才记 `verified`，不匹配或仍不可读则 fail closed。轮询只读取身份，不重试切窗、不轮换窗口、不声明成功；下一步只能重新感知当前前台。
- 账本、预算、Evidence Graph、持久化 sidecar 故障不得改变动作、终局相或完成裁决；预算 `check` 故障仍保守拒绝观察动作。

## 7. 版本与兼容性

### 7.1 Observation Action Ledger

新快照为 `version: 2`：

- `byKind` 固定包含五个键；
- 记录增加可选 `observationEvidence`；
- 增加 `observationBaseline: string | null` 与有界 `observations: string[]`，只存 ROI 指纹；
- 全屏 `baseline / frames` 语义不变；
- canonical digest 继续覆盖除 `digest` 外的完整快照。

`importSnapshot` 必须同时接受 v1 与 v2：

- v1 必须通过原 v1 digest 校验，再把缺失的新 kind 计数补零、ROI 基线置空、观察集合置空；
- v2 必须通过 v2 严格形状与 digest 校验；
- 任何畸形、未知 kind、非法 domain、非法 handoff、非 digest 字符串或计数不一致均整体拒绝，不部分水合；
- 新运行只写 v2，v1 仅作为只读迁移输入。

### 7.2 Observation Action Budget

预算快照升级为 `version: 2`，`byKind` 固定包含五个键。预算不持久化；`PolicyContext.observationBudget` 的读取层同时接受 v1/v2，v1 缺失新键按零处理，其他字段校验不放松。内置策略只读摘要，不调用 `check()`，因此不改变 `denied` 计数语义。

### 7.3 Evidence Graph 投影

投影器接受 v1/v2 快照与记录：

- 新 kind 进入现有 `action / outcome` 节点结构；
- 可选 `observationEvidence` 原样投影为秘密安全字段；
- ROI 指纹不与全屏 observation 节点强行连接；找不到同域 observation 时省略边，不伪造节点；
- `seq + 完整记录指纹` 幂等，v1 记录指纹保持不变。

### 7.4 持久化

- 新 envelope 写 `version: 2`；loader 同时接受 v1/v2 envelope。
- 先校验 envelope 与原始快照 digest，再调用账本迁移；不得先改形状再校验旧 digest。
- `{ sessionId, surface }` 绑定不变。
- 恢复内容仅限观察历史、ROI 新颖性基线与证据摘要；绝不恢复窗口授权、前台焦点、物理租约、预算、审批或完成权。
- 续跑后任何输入/切窗前必须重新授权并重新观察前台。

## 8. 横切语义对齐

| 组件 | 必须发生的改变 |
| --- | --- |
| `policyEngine.ts` | `AutonomyActionKind` 增加 `zoom_inspect / switch_window`；内置策略不自动发出；预算后处理覆盖两者 |
| `runtime.types.ts` | `ExecOutcome` 增加可选 `observationEvidence`；动作联合经 `PolicyAction` 自然包含新 kind |
| `runtime.deps.ts` | 增加 `zoomInspect` 与 `switchWindow` 注入端口；缺席时 `no_effect` |
| `runtime.ts` | 增加两个具名 handler 与 dispatch case；surface 列表包含两者；新鲜度基线只包含 `switch_window` |
| `autoPilot.ts` | 执行前预算闸覆盖两者；`recordStep` 透传观察证据；`classifyExpectedVisualEffect` 明确新语义 |
| `behaviorNarrative.ts` | 仅对 `progress` 应用 `physicalDispatches <= 0` 检查；`zoom_inspect: no_effect + 0` 必须是 `no-change`，不能误报 `dispatch-unverified` |
| `trajectoryTrust.ts` | `PHYSICAL_KINDS` 增加 `switch_window`，不增加 `zoom_inspect` |
| `failureCurriculum.ts` | 物理动作族增加 `switch_window`；ROI 观察失败不冒充物理派发失败 |
| 预言/预测结算 | `zoom_inspect` 为 `no-impact` 且零派发，不铸预言、结算为 `not-dispatched`；合法 `switch_window` 走 `may/must-change` 与真实派发结算 |
| Evidence Graph / persistence | 接受 v1/v2，投影新证据，保持幂等与 fail-closed 水合 |
| 工具锚点 | `autonomous_run` 的 `observation_actions / observation_budget / observation_action_evidence` 结构不变，仅快照版本与计数扩展 |

## 9. 配置与生产接线

新增配置：

| 字段 | 缺省 | 含义 |
| --- | ---: | --- |
| `autonomyObservationZoomInspect` | `false` | 注入自主环 ROI 观察端口 |
| `autonomyObservationWindowSwitch` | `false` | 注入自主环精确 ID 切窗端口 |

- 两个总闸独立；关闭时零端口、零输出、零行为变化。
- 既有 `autonomyObservationActionLedger` 与 `autonomyObservationActionBudget` 默认值不变。
- `buildAutonomyStack` 只在对应总闸开启时铸造端口；显式 `AutonomyDeps` 注入优先于配置。
- 切窗端口开启但缺精确目标绑定、缺原生身份探针或跨 surface 时，fail closed 为 `no_effect`。
- 内置策略默认动作分布必须逐字节不变；新 kind 只供显式自定义/宿主策略使用。
- `docs/config-schema.md`、README、研究/路线图与 traversal/wiring 普查随实现更新。

## 10. 验收与证据边界

### 10.1 必测项

1. 纯核：五元闭集、非法别名拒绝、ROI/全屏证据域隔离、ROI 新颖性、窗口摘要、物理派发 `0/1/null`、秘密安全快照与 digest。
2. 预算：两类动作都消耗数量/时间；新 ROI 重置连续无增益；重复/缺失 ROI 不重置；耗尽升级且零执行。
3. 策略：内置策略默认分布不变；预算后处理覆盖两类；v1/v2 摘要兼容；畸形摘要回退。
4. 运行时：端口缺席、非法参数、跨 surface、未授权、派发前身份不可读、派发后 mismatch/unavailable、API 抛错的完整结局与派发计数。
5. 自主环：默认关零输出；显式开启；预算拒绝零执行；sidecar 异常不改变终局。
6. 横切：`zoom_inspect` 不进入物理族、不铸预言；`switch_window` 进入物理族、必须新鲜度验证与真实派发；Behavior Narrative 不误报零派发观察。
7. 持久化：v1→v2 迁移、v2 往返、digest 篡改、identity mismatch、畸形证据整体拒绝、恢复不授予权限。
8. Evidence Graph：v1/v2 投影、新 kind、可选证据、幂等、缺失同域 observation 时省略边。
9. 发布：dist 纯核/运行时/接线覆盖、typecheck/build/full test/smoke/verify/traversal/wiring 全通过。

### 10.2 真实证据计划

在可控 Windows 应用族上做最小配对实验：

- 同一精确窗口 ID 的 `switch_window`：记录派发前身份、派发后原生身份、全屏指纹与后续输入是否被焦点闸正确放行/拒绝。
- 同一全屏帧上的重复 `zoom_inspect`：首个 ROI 指纹应计 `new-frame`，重复 ROI 应计 `unchanged`，且物理派发始终为零。
- 分别记录默认关与显式开的动作分布、请求数、账本/预算摘要和零网络回放结果。
- 若宿主不具备稳定原生窗口 ID 或无法安全切换前台，只记录离线/注入端口证据，并明确真实窗口交接未验证。

本扩展不证明 OSWorld 2.0、OS-Omni、跨平台或业界最优；它只证明观察动作闭环、焦点交接证据与资源预算的项目内正确性。
