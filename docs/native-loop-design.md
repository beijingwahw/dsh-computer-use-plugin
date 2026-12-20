# Frontier Native Typed Loop

## 定位

Native Typed Loop 是把自主环的「感知 → 规划 → 安全门 → 动作 → 验证 → 记忆 → 再感知」升级为显式类型状态机的第一版。它不是第二套执行器：现有 `autoPilot` 仍是行为与安全权威，typed loop 作为可注入的控制/证据脊梁，记录合法相位、载荷、预算与不变量，并为主机提供确定性快照与有界事件轨迹。

首版采用 **typed mirror + invariant enforcement**：所有相位事件必须按契约流转，非法转换只记录 invariant，不阻断既有闭环；后续版本再逐步把预算、相位与证据引用的事实源迁移进 typed loop。

## 研究依据

- UI-TARS-2 与 OpenCUA 强调原生、统一、可扩展的 agent loop；关键是统一状态、动作、证据与预算，而不是增加工具数量。
- Agent S2 的主动分层规划要求观察变化时重规划；typed loop 将每次真实观察后的 replan 边界显式化。
- Predictive Processing / Dyna 式循环要求预测、行动、观察、更新分离；typed loop 不把 prediction 当 fact，也不让观察面改写完成裁决。

参考：

- UI-TARS-2: <https://arxiv.org/abs/2509.02544>
- OpenCUA: <https://arxiv.org/abs/2508.09123>
- Agent S2: <https://arxiv.org/abs/2504.00906>

## 非目标

- 不替换 `runAutonomousLoop` 的相位函数、宪法、审批、动作闸、派发新鲜度或终局验证。
- 不新增物理动作、VLM/OCR/UIA 调用或网络 IO。
- 不改变 `PilotResult`、`StepRecord`、`WorldSnapshot`、`ExecOutcome` 的默认形状。
- 首版不做跨进程持久化、分布式 loop 或像素级状态恢复。

## 类型契约

```ts
type NativeLoopPhase =
  | 'idle' | 'observing' | 'planning' | 'gating'
  | 'acting' | 'verifying' | 'remembering' | 'finished';

type NativeLoopStatus = 'running' | 'achieved' | 'failed' | 'aborted' | 'blocked';

interface NativeLoopBudget {
  maxSteps: number;
  maxMs: number;
  stepsUsed: number;
  startedAt: number;
  elapsedMs: number;
  remainingSteps: number;
  remainingMs: number;
}

interface NativeLoopState {
  phase: NativeLoopPhase;
  status: NativeLoopStatus;
  cycle: number;
  step: number;
  budget: NativeLoopBudget;
  observation: { dhash: string | null; at: number } | null;
  decision: {
    actionSignature: string;
    candidateSignatures: string[];
    uncertain: boolean;
    degraded: boolean;
  } | null;
  gate: { allowed: boolean; riskTier: string; reason: string } | null;
  action: { signature: string; riskTier: string; at: number } | null;
  outcome: { outcome: string; physicalDispatches: number | null; at: number } | null;
  verification: { criteriaEvidence: unknown[]; finalStateStatus: string | null; at: number } | null;
  invariants: string[];
  revision: number;
}
```

事件联合：

```ts
type NativeLoopEvent =
  | { type: 'begin'; at: number; maxSteps: number; maxMs: number }
  | { type: 'tick'; at: number; step: number; remainingSteps: number; remainingMs: number }
  | { type: 'observation'; at: number; dhash: string | null }
  | { type: 'decision'; at: number; action: PolicyAction; candidates?: PolicyAction[]; uncertain: boolean; degraded: boolean }
  | { type: 'gate'; at: number; allowed: boolean; riskTier: string; reason: string }
  | { type: 'dispatch'; at: number; action: PolicyAction }
  | { type: 'outcome'; at: number; outcome: StepOutcome; physicalDispatches?: number }
  | { type: 'verification'; at: number; criteriaEvidence?: unknown[]; finalStateStatus?: string | null }
  | { type: 'remember'; at: number }
  | { type: 'finish'; at: number; status: Exclude<NativeLoopStatus, 'running'>; reason?: string };
```

## 状态转换律

1. `idle --begin--> observing`
2. `observing --observation--> planning`
3. `planning --decision--> gating`
4. `gating --gate--> acting`（`allowed=false` 时保留 gating，等待 finish）
5. `acting --dispatch--> acting`（记录真实动作意图）
6. `acting --outcome--> verifying`
7. `verifying --verification--> remembering`
8. `remembering --remember--> observing`（下一 cycle）；`verifying / acting / gating / planning --remember--> observing` 表示提前结束的本轮，清空载荷并进入下一 cycle。
9. 任意运行相位 --finish--> finished
10. 非法转换追加 invariant，保持旧状态不变；绝不抛异常。

`tick` 是正交预算事件，只更新 step/elapsed/remaining，不改变 phase。

## 核心不变量

- **Default parity**：`autonomyNativeLoop=false` 时零事件、零状态写入，既有闭环逐字节旧路径。
- **Fail-soft**：端口抛错、坏事件、时钟故障只记录 invariant，不改变感知、动作、审批或完成裁决。
- **Bounded**：事件轨迹默认最多 256 条，FIFO 驱逐并计数；状态字符串与数组有界。
- **Deterministic**：相同事件序列产生相同状态与轨迹；ID 单调递增。
- **Defensive**：`snapshot()` 与 `trace()` 返回深拷贝，外部篡改不透内部。
- **No secret retention**：只存动作签名、dhash、结局、预算与 invariant，不存键入原文、令牌或凭据。
- **Observation only**：typed loop 不是完成 oracle；最终相位仍由 `GoalStateMachine` 与独立终局观察决定。

## 接入策略

1. 新增纯核 `src/autonomy/nativeLoop.ts`：reducer、machine、有界 trace、防御性快照。
2. `RuntimeDeps.nativeLoop?: NativeLoopPort` 与 `AutonomyDeps.nativeLoop?: NativeLoopPort` 为注入位；显式注入优先。
3. `buildAutonomyStack` 仅在 `autonomyNativeLoop=true` 时铸 `NativeLoopMachine` 并回传 deps。
4. `autoPilot` 在既有宏相位边界发射事件：begin/tick、observation、decision、gate、dispatch、outcome、verification、remember、finish。
5. 相位函数与局部变量仍是行为权威；typed loop 只做镜像、预算核对与不变量记录。
6. 宿主可在 run 结束后读取 `deps.nativeLoop.snapshot()` 与 `trace()`；`PilotResult` 默认形状不变。

## 验收

- 核心测试：合法生命周期、非法转换 invariant、预算更新、FIFO trace、防御性复制、重置、坏输入 fail-soft。
- 集成测试：默认关 parity、opt-in 铸栈、显式注入优先、真实 autoPilot 事件顺序、终局 snapshot、端口故障不阻断闭环。
- 全量门禁：typecheck、build、source/dist smoke、traversal、wiring、cycle、genesis、完整 Node 套件与 `git diff --check`。
