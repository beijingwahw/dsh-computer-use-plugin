// src/autonomy/runtime.deps.ts
// W8-B2（doctor smell.over-engineering 清偿 · D-F2 千行文件群）：自 runtime.ts
// 低风险分区提取 —— RuntimeDeps 依赖注入契约（离线测试的生命线；缺省走真实
// 管线）。逐字节搬迁（W8-B2 新增 verifyTaskId 注入位，见下）；runtime.ts 以
// 再导出保持导入面不变。
import type { GlmClient } from '../vlm/glmClient';
import type { GroundedElement } from '../vlm/grounding';
import type { WorldSnapshot } from './worldSnapshot';
import type { ExecFocusSource } from '../focusTracker';
import type { ExecWorldProbe } from '../physicalExecution/execProbe';
import type { FocusRectInfo } from '../physicalExecution/contracts';
import type { LedgerVerdict } from '../visualDiff';
import type { IncrementalDelivery } from '../imageDelivery';
import type { W1ExecTuning } from './runtime.tuning';
import type { RuntimeHotkeyDispatcher, RuntimeInputHolds, RuntimeWord } from './runtime.types';
import type { SemanticUpdatePort, TaskSemanticUpdate } from './semanticUpdates';
import type { PolicyAction } from './policyEngine';
import type { ExecOutcome } from './runtime.types';
import type { WebBrowserChoicePort } from './webBrowser';
import type { AttentionModelPort, SemanticMemoryPort } from '../vlm/semanticFovea';
import type { UiaPerceptionPayload } from './uiaPerception';
import type { EvidenceGraph } from '../evidenceGraph';
import type { EvidenceGraphStorePort } from '../evidenceGraphPersistence';
import type { PredictivePlannerPort } from './predictivePlanner';
import type { PredictiveResidualState } from './predictiveResidual';
import type { PredictiveOutcomePort } from './predictiveOutcome';
import type { AnticipatoryPolicyTreePort } from './anticipatoryPolicyTree';
import type { SpeculativeExecutionPort } from './speculativeExecution';
import type { ValidatedReplayHead } from './validatedReplay';
import type { NativeLoopPort } from './nativeLoop';
import type { VerifierEnsemblePort } from './verifierEnsemble';
import type { TaskStateLedgerPort } from './taskState';
import type { TaskStateStorePort } from './taskStatePersistence';
import type { TaskStateEvidenceProjectorPort } from './taskStateEvidence';
import type { ContinuationCarrierLedgerPort } from './continuationCarriers';
import type { ContinuationCompactionGatePort } from './continuationCompaction';
import type { ClaimSupportGatePort } from './claimSupport';
import type { WorkflowStageLedgerPort, WorkflowStagePlan } from './workflowStageGraph';
import type { CommitContractLedgerPort, CommitContractRegistryPort, CommitStateObserverPort } from './commitContracts';
import type { CommitContractEvidenceProjectorPort } from './commitContractEvidence';
import type { DecisionActionRegistryPort, DecisionStateLedgerPort, DecisionStateSourcePort } from './decisionState';
import type { EodaLedgerPort, EodaTemporalPolicy } from './eodaLedger';
import type { EodaAssessmentPort, EodaChangeSourcePort, EodaRuntime } from './eodaRuntime';
import type { ObservationActionPort } from './observationAction';
import type { ObservationBudgetPort } from './observationBudget';
import type { ObservationActionEvidenceProjectorPort } from './observationActionEvidence';
import type { ObservationActionStorePort } from './observationActionPersistence';
import type { CapabilityRouterPort } from './capabilityRouter';
import type { InterfaceRepositoryPort } from './interfaceRepository';
import type { SurfaceDirectorPort } from './surfaceDirector';
import type { VepProbePort } from './visualEvidencePersistenceRuntime';
import type { VepCalibrationProfile } from '../visualEvidencePersistence';
import type { McpExecutionPort, McpTaskEvidencePort } from './mcpExecution';
import type { CliExecutionPort, CliTaskEvidencePort } from './cliExecution';
import type { CausalSpine } from '../kernel/causalSpine';

export interface FinalStateObservationRequest {
  goal: string;
  successCriteria: readonly string[];
  specRevision: string | null;
  observedAt: number;
  /** Runtime Surface Director 固定表面；旧 observer 可忽略。 */
  surface?: string | null;
}

export type FinalStateObservationStatus = 'pass' | 'fail' | 'unavailable' | 'error';

export interface FinalStateCheckpoint {
  index: number;
  kind: string;
  status: Exclude<FinalStateObservationStatus, 'unavailable'>;
  evidence: string;
}

export interface FinalStatePartialScore {
  passed: number;
  total: number;
  score: number;
}

export interface FinalStateObservation {
  status: FinalStateObservationStatus;
  evidence?: string;
  checkpoints?: FinalStateCheckpoint[];
  partialScore?: FinalStatePartialScore;
}

export type FinalStateObserver = (
  request: FinalStateObservationRequest,
) => Promise<FinalStateObservation>;

export interface TutorialAuthorizationRequest {
  goal: string;
  successCriteria: readonly string[];
  specRevision: string | null;
  action: PolicyAction;
  requestedAt: number;
  /** 授权等待超时后通知端口废弃迟到提交。 */
  signal?: AbortSignal;
}

export interface TutorialStepAuthorization {
  status: 'allow' | 'block';
  stepId: string;
  source: string;
  instruction: string;
}

export interface TutorialStepPort {
  authorize(request: TutorialAuthorizationRequest): TutorialStepAuthorization | Promise<TutorialStepAuthorization>;
  acknowledge(
    authorization: TutorialStepAuthorization,
    result: ExecOutcome,
    pilotId?: string,
  ): boolean | void | Promise<boolean | void>;
}

/**
 * 运行时全部外部依赖（离线测试的生命线；缺省走真实管线）。
 * lastSnapshotRef 是感知/执行共享的「最新快照槽」：perceive 每次写入，
 * execute 读取作为变化判决的 before 帧 —— buildAutonomyStack 会就地补挂。
 */
export type UiaElementsPort = (
  size: { width: number; height: number },
) => Promise<UiaPerceptionPayload>;

export interface RuntimeZoomInspectPort {
  inspect(input: {
    x: number;
    y: number;
    halfSize: number;
    autoDescend: boolean;
    surface?: string;
  }): Promise<{
    ok: boolean;
    observationDigest?: string | null;
    frameId?: number | null;
    surface?: string | null;
    windowIdDigest?: string | null;
    errorCode?: 'invalid-arguments' | 'capture-failed' | 'surface-mismatch' | 'unavailable';
  }>;
}

export interface RuntimeSwitchWindowPort {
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

export interface RuntimeDeps {
  /**
   * Optional synchronous fencing check immediately before physical dispatch.
   * `false` or a non-empty string rejects the queued input. Absent preserves
   * the historical executor path.
   */
  physicalDispatchFence?: () => boolean | string | void;
  /** Optional cross-frame evidence graph. Absent preserves the historical runtime path. */
  evidenceGraph?: EvidenceGraph;
  /** Opt-in read-only Evidence Graph timeline/causal audit at run end. */
  evidenceGraphAudit?: boolean;
  /** Optional atomic Evidence Graph snapshot store; explicit injection wins. */
  evidenceGraphStore?: EvidenceGraphStorePort;
  /** Optional evidence surface identity supply used by the autonomy stack and final-state sidecar. */
  evidenceSurface?: () => string | null;
  /** Optional predictive planner sidecar; explicit injection wins over config construction. */
  predictivePlanner?: PredictivePlannerPort;
  /** Optional one-shot model-backed prediction handoff consumed by active ROI perception. */
  predictiveResidualState?: PredictiveResidualState;
  /** Optional forecast reconciliation/calibration ledger; explicit injection wins. */
  predictiveOutcome?: PredictiveOutcomePort;
  /** Optional single-use anticipatory continuation compiled from predictive planning. */
  anticipatoryPolicyTree?: AnticipatoryPolicyTreePort;
  /** Optional host-owned copy-on-write shadow execution port. */
  speculativeExecution?: SpeculativeExecutionPort;
  /** Optional digest-only live head for validated replay after branch drift. */
  validatedReplayHead?: () => ValidatedReplayHead | null;
  /** Opt-in conservative feedback from observed forecast calibration to the planner. */
  predictiveCalibrationFeedback?: boolean;
  /** Optional native typed-loop sidecar; explicit injection wins over config construction. */
  nativeLoop?: NativeLoopPort;
  /** Optional verifier ensemble sidecar; explicit injection wins over config construction. */
  verifierEnsemble?: VerifierEnsemblePort;
  /** Optional long-horizon task-state ledger; explicit injection wins over config construction. */
  taskState?: TaskStateLedgerPort;
  /** Optional atomic Task State snapshot store; explicit injection wins. */
  taskStateStore?: TaskStateStorePort;
  /** Optional causal Task State → Evidence Graph projector; explicit injection wins. */
  taskStateEvidence?: TaskStateEvidenceProjectorPort;
  /** Optional evidence-bound continuation-carrier ledger; explicit injection wins. */
  continuationCarriers?: ContinuationCarrierLedgerPort;
  /** Optional deterministic continuation-compaction integrity gate; explicit injection wins. */
  continuationCompaction?: ContinuationCompactionGatePort;
  /** Optional deterministic claim-level evidence support gate; explicit injection wins. */
  claimSupportGate?: ClaimSupportGatePort;
  /** Optional host-provided explicit workflow stage plan; consumed only by workflowStages. */
  workflowStagePlan?: WorkflowStagePlan;
  /** Optional evidence-bound workflow stage ledger; explicit injection wins. */
  workflowStages?: WorkflowStageLedgerPort;
  /** Optional host registry for immutable transactional commit contracts. */
  commitContractRegistry?: CommitContractRegistryPort;
  /** Optional independent precondition/read-back state observer for commit contracts. */
  commitStateObserver?: CommitStateObserverPort;
  /** Optional transactional commit contract ledger; explicit injection wins. */
  commitContracts?: CommitContractLedgerPort;
  /** Optional transactional commit Evidence Graph projector; explicit injection wins. */
  commitContractEvidence?: CommitContractEvidenceProjectorPort;
  /** Optional host source for evidence-bound decision-sufficient state. */
  decisionStateSource?: DecisionStateSourcePort;
  /** Optional host registry for secret-safe candidate action profiles. */
  decisionActionRegistry?: DecisionActionRegistryPort;
  /** Optional decision-sufficient state ledger; explicit injection wins. */
  decisionState?: DecisionStateLedgerPort;
  /** Host-trusted session identity used to bind DSS source state and action identity. */
  decisionStateSessionId?: string;
  /** Optional evidence-bound EODA pending-action ledger; explicit injection wins. */
  eodaLedger?: EodaLedgerPort;
  /** Required host-trusted semantic assessor when EODA is enabled. */
  eodaAssessor?: EodaAssessmentPort;
  /** Optional host-trusted environment-change source for EODA E events. */
  eodaChangeSource?: EodaChangeSourcePort;
  /** Optional EODA temporal policy overrides; invalid values fail ledger construction. */
  eodaPolicy?: Partial<EodaTemporalPolicy>;
  /** Host-trusted session identity used to bind EODA events and Evidence Graph refs. */
  eodaSessionId?: string;
  /** Optional shared EODA runtime adapter; explicit injection wins. */
  eodaRuntime?: EodaRuntime;
  /** Optional observation-action causality/cost ledger; explicit injection wins. */
  observationActions?: ObservationActionPort;
  /** Optional observation-action resource budget; explicit injection wins. */
  observationBudget?: ObservationBudgetPort;
  /** Optional explicit candidate alias JSON consumed by candidate-scoped grounding. */
  vlmCandidateAliases?: string;
  /** Optional observation-action Evidence Graph projector; explicit injection wins. */
  observationActionEvidence?: ObservationActionEvidenceProjectorPort;
  /** Optional atomic observation-action snapshot store; explicit injection wins. */
  observationActionStore?: ObservationActionStorePort;
  /** Optional hybrid capability router; explicit injection wins over config construction. */
  capabilityRouter?: CapabilityRouterPort;
  /** Optional versioned interface repository; explicit injection wins over config construction. */
  interfaceRepository?: InterfaceRepositoryPort;
  /** Opt-in Afterglow/VEP gate for destructive autonomy dispatch; absent preserves historical behavior. */
  vepGate?: boolean;
  /** Host-trusted model adapter that returns attention-suppressed action-decision distributions. */
  vepProbe?: VepProbePort;
  /** Host-calibrated clean VEP profile bound to one agent and deployment environment. */
  vepCalibration?: VepCalibrationProfile;
  /** Optional host-trusted MCP execution port; absent or config-disabled preserves historical behavior. */
  mcpExecution?: McpExecutionPort;
  /** Optional independent read-only MCP task evidence observer; it cannot execute tools or declare success. */
  mcpTaskEvidence?: McpTaskEvidencePort;
  /** MCP task evidence observation timeout in milliseconds; default 1000ms. */
  mcpTaskEvidenceTimeoutMs?: number;
  /** Optional host-trusted CLI execution port; absent or config-disabled preserves historical behavior. */
  cliExecution?: CliExecutionPort;
  /** Optional independent read-only CLI task evidence observer; it cannot execute tools or declare success. */
  cliTaskEvidence?: CliTaskEvidencePort;
  /** CLI task evidence observation timeout in milliseconds; default 1000ms. */
  cliTaskEvidenceTimeoutMs?: number;
  /** Opt-in unified Action Lifecycle for autonomy physical dispatch; absent preserves the historical path. */
  actionSpineLifecycle?: boolean;
  /** Opt-in bounded ACTION_LIFECYCLE journal marker for autonomy lifecycles. */
  actionSpineLifecycleAudit?: boolean;
  /** Opt-in synchronous durable lifecycle WAL for autonomy physical dispatch. */
  actionSpineLifecycleDurable?: boolean;
  /** Opt-in durable lease lifecycle for autonomy input holds; requires lifecycle + durable. */
  actionSpineInputHoldLifecycle?: boolean;
  /** Secret-safe 16-hex correlation for the current autonomous run; never a raw pilot token. */
  lifecycleRunId?: string;
  /** Optional digest-only Observe → Decide → Act → Verify → Recover causal spine. */
  causalSpine?: CausalSpine;
  /** Trusted canonical surface used by the opt-in recovery re-perception gate. */
  recoverySurface?: () => string | null;
  /** Optional deterministic surface director; absent preserves the historical host-only path. */
  surfaceDirector?: SurfaceDirectorPort;
  /** Trusted current-window surface hint; awaited only when a director is present. */
  surfaceHint?: () => string | null | Promise<string | null>;
  /** 干净截屏供给（缺省 backend.captureCleanPng 全屏 PNG；director 在场时接收固定 surface） */
  capture?: (surface?: string) => Promise<Buffer>;
  onCleanCapture?: (sample: import('../physicalBackend').CleanCaptureTiming) => void;
  /** 图像尺寸探测（缺省 sharp metadata） */
  imageSize?: (buf: Buffer) => Promise<{ width: number; height: number }>;
  /** 感知指纹（缺省 perceptualHash.dhash 64 位串；失败 ⇒ null ⇒ 快照记降级） */
  dhashOf?: (buf: Buffer) => Promise<string | null>;
  /** 词级 OCR（缺省 textReader.readText：归一化 bbox → 像素换算，confidence/100） */
  readWords?: (buf: Buffer) => Promise<RuntimeWord[]>;
  /** UIA 感知端口：像素尺寸 → 交互元素与可选根窗口矩形；旧数组返回仍兼容，null/抛错诚实降级，显式 null 禁用默认接线。 */
  uiaElements?: UiaElementsPort | null;
  /** Foreground-bound local icon runs suppress ambient scene and cloud element queries. */
  localIconPerception?: boolean;
  /** Only the window-bound raw goal preflight installs these observation points. */
  nativeText?: NonNullable<Awaited<ReturnType<typeof import('./nativeText').createNativeText>>>;
  nativeReadback?: ReturnType<typeof import('./nativeReadback').createNativeReadback>;
  nativeTransfer?: ReturnType<typeof import('./nativeTransfer').createNativeTransfer>;
  /** Installed only after window-bound native preflight. */
  matchesNativePlan?: (goal: string, criteria: readonly string[], current: string) => boolean;
  nativeTransitions?: ReturnType<typeof import('./nativeTransitions').createTransitionGate>;
  nativeWatchPoints?: ReadonlyArray<{ label: string; role: string; nx: number; ny: number }>;
  /** 终局同帧全文复核；缺席由生产栈补默认截屏 OCR，离线可显式注入。 */
  criteriaRecheck?: () => Promise<string | null>;
  /** 旧否定复核注入口；保留为统一终局复核端口的兼容别名。 */
  negativeRecheck?: () => Promise<string | null>;
  /** 云脑元素接地（缺省：注入 client 或 isGlmConfigured() 时 groundElements，否则 []）。
   * 第三参数仅由缺省路径传入同帧 UIA 候选标签；显式注入的 groundVlm 仍只接收 buf。 */
  groundVlm?: (buf: Buffer, question?: string, candidateLabels?: string[]) => Promise<GroundedElement[]>;
  /** 词级 OCR 语言（缺省 'eng'；透传 textReader.readText） */
  ocrLang?: string;
  /**
   * ΠΑΝ-58（OCR 接线）：服务端 L2 优先开关 —— true ⇒ 缺省词级 OCR 先走
   * readTextAny 的服务端路径（服务端自截读屏，缺席回退 legacy tesseract）；
   * false/缺席 ⇒ legacy 直读传入 buf（与接线前逐字节一致 —— 零回归红律）。
   * 由 buildAutonomyStack 以 config.enableOcr 铸入（OCR 总开关即本开关的
   * 既有 config 门控，缺省关）。
   */
  ocrServerFirst?: boolean;
  /**
   * ΠΑΝ-57（生产 popup 供方）：弹窗注记供给端口 —— 截屏帧 + 全帧 OCR 语料 ⇒
   * 弹窗注记清单（null = 证据缺席不产注记）。缺席 ⇒ buildAutonomyStack 铸入的
   * 缺省供方（popupDetector 几何通道 + OCR 词证通道 + 施密特迟滞滤波）；
   * 显式注入（含 popupKeywords 缺席时）按注入面供给（离线测试生命线）。
   */
  popupNotes?: (buf: Buffer, ocrText: string) => Promise<string[] | null>;
  /**
   * ΠΑΝ-57：弹窗语义词表 CSV（config.popupKeywords 同源；缺省供方的语义通道
   * 判据）。非空 ⇒ 感知链的弹窗通道点亮（buildAutonomyStack 以 config.enableOcr
   * 门控铸入 —— 缺省关，感知行为与接线前逐字节一致）；空/缺席 ⇒ 缺省供方整体
   * 不点亮（几何通道随供方一并关 —— 见 runtime.perceive 的接线律）。
   */
  popupKeywords?: string;
  /**
   * ΠΑΝ-60（多 pilot 隔离）：本栈所属的 pilot 域键（非空串 ⇒ 探索账本等进程级
   * 共享单例按域分持；缺席 ⇒ 共享域 —— 单 pilot 语义与接线前逐字节一致）。
   * buildAutonomyStack 透传调用方注入；AutonomyDeps.pilotId 同键（闭环侧）。
   */
  pilotId?: string;
  /** 云脑 client（ask_vlm 问答与 grounding 的注入位；测试假件由此进） */
  client?: GlmClient;
  /** PG-5：UI 地标只读面；缺席用生产单例，显式 null 禁用语义注视旁路。 */
  uiMemory?: SemanticMemoryPort | null;
  /** PG-5：世界模型只读面；缺席回落 counterfactual 已接线读面，显式 null 禁用。 */
  worldModel?: AttentionModelPort | null;
  /**
   * W8-B2（verifyGate 预算消费面终态接线）：grounding 复核预算的任务作用域键 ——
   * 缺省云脑接地面（makeDefaultGroundVlm）调 groundElements 时透传为
   * opts.verifyTaskId。跑环任务传 `pilot:<token>`（与 tools/autonomousRun.ts
   * runPilotLoop 起点的 resetVerifyGateBudget(`pilot:<token>`) 同键闭环 ——
   * use/reset 同一账本：任务内 8 次复核封顶防雪崩、并发任务互不侵占）。
   * 缺席/空串 ⇒ 不传键 ⇒ 共用 grounding 模块缺省账本（历史行为，逐字节一致）。
   * 只辖制缺省接地面；注入 groundVlm 的调用方自带预算主权（本键不越权）。
   */
  verifyTaskId?: string;
  /** 外部任务语义更新拉取端口；缺席即零更新，业务落账后可由自主环调用 acknowledge 持久去重。 */
  semanticUpdates?: SemanticUpdatePort;
  /** 语义更新判据落账观察面；false 表示持久化失败并停止派发。 */
  onSemanticUpdate?: (update: TaskSemanticUpdate) => boolean | void;
  /** Frontier 语义更新批仲裁；缺省关，开启后整批预检冲突并 fail-closed。 */
  semanticUpdateArbitration?: boolean;
  /** steer B 应答写回后的即时判据落账；false/抛错表示修订不得宣告成功。 */
  persistSteerAmendment?: () => boolean;
  /** 宿主/评测方可信注入的跨组件终局观察；模型参数与工具回执不得提供此端口。 */
  finalStateObserver?: FinalStateObserver;
  /** 跨组件终局观察上限；缺省 5000ms，超时按不可用处理。 */
  finalStateObserverTimeoutMs?: number;
  /** 宿主提供的教程步骤授权与结算；模型参数和工具回执不得提供此端口。 */
  tutorialSteps?: TutorialStepPort;
  /** 教程授权与结算上限；缺省 5000ms，超时封锁派发。 */
  tutorialGateTimeoutMs?: number;
  /** 宿主可信注入的浏览器选择驱动；缺席时 choice click 拒绝派发，绝不回退像素点击。 */
  webBrowserChoice?: WebBrowserChoicePort;
  /** Write-ahead reservation before an ordinary browser form port can mutate the page. */
  reserveBrowserFormPublication?: () => boolean;
  browserGoal?: ReturnType<typeof import('./browserGoal').createBrowserGoal>;
  /** 浏览器表单驱动上限。默认 2000 ms，超时后效果未知，阻断重试。 */
  webBrowserChoiceTimeoutMs?: number;
  /** 修订过的判据文本：不得复用包含匹配的旧已证事实，必须由本轮 OCR 新鲜证明。 */
  freshEvidenceCriteria?: readonly string[];
  /** 宿主可信注入的精确目标窗口身份；非空时每轮感知前确保该窗口或其已绑定模态对话框在前台。 */
  targetWindowId?: string;
  /** 当前实际感知/派发窗口身份；默认恢复逻辑在主窗与已绑定模态对话框间更新。 */
  activeTargetWindowId?: () => string | undefined;
  /** 每轮感知前的宿主恢复端口；缺席保持旧路径，显式注入优先于 targetWindowId 默认恢复。 */
  beforePerceive?: () => Promise<void>;
  /** Opt-in zero-dispatch ROI observation port; absent preserves historical runtime behavior. */
  zoomInspect?: RuntimeZoomInspectPort;
  /** Opt-in exact-id foreground switch port; absent preserves historical runtime behavior. */
  switchWindow?: RuntimeSwitchWindowPort;
  /** 注入时钟（缺省 Date.now） */
  now?: () => number;
  /** 注入睡眠（缺省 setTimeout 真睡；测试零等待） */
  sleep?: (ms: number) => Promise<void>;
  /** 感知/执行共享的最新快照槽（perceive 写 / execute 读；缺席则执行验证自取 before 帧） */
  lastSnapshotRef?: { current: WorldSnapshot | null };
  /** 真实物理派发前的同源帧指纹；变化/不可判即拒绝该次派发。缺席保持旧执行路径。 */
  preDispatchFrameHash?: import('./visualFreshness').FrameHashPort;
  /** 派发前指纹取证上限；缺省 2000ms，超时按不可判处理。 */
  preDispatchTimeoutMs?: number;
  /**
   * W1-1（A2/A3/A5）：执行层世界探针 —— ROI 指纹/帧差分/UIA 预检/光标形态/行亮度
   * 的注入位。缺席 ⇒ 四项新能力全部诚实降级，行为与接线前逐字节一致。
   * 生产接线：`probe: createExecWorldProbe(adapter)`（集成阶段统一接）。
   */
  probe?: ExecWorldProbe;
  /**
   * W1-1（A3）：焦点源（外推焦点 + 点击落点登记）。缺省禁用（哨兵远点、零全局
   * 副作用）；生产接线用 focusTracker 的 `createExecFocusSource()`。
   */
  focus?: ExecFocusSource;
  /** 独立 UIA 焦点观察；显式 target 键入缺此证据必须拒写，预测登记不得自证。 */
  focusedElementRect?: () => Promise<FocusRectInfo | null>;
  /** W1-1：执行层节奏/阈值覆盖（测试与调参；不接 config —— 集成阶段统一接） */
  w1?: Partial<W1ExecTuning>;
  /**
   * ΑΩ-R12（drag 执行面落地）：拖拽派发端口 —— 像素四元组（起点/终点，屏幕
   * 像素坐标 —— 与 system.clickMouse 的 px/py 同域）。接线层（index.ts 的
   * buildAutonomyStack）把根层 system.dragMouse 的四拍时序适配注入；autonomy
   * 器官本体不 import system —— 经 deps 注入破环。缺席 ⇒ drag 动作防御式
   * 降级 no_effect + 诚实注记（绝不凭空移动鼠标）。失败收敛 {ok:false, error}
   *（绝不抛 —— 运行层铁律由端口收口）。
   */
  drag?: (startX: number, startY: number, endX: number, endY: number, expectedSize?: { width: number; height: number; displayKey?: string }, dispatchGuard?: () => void) => Promise<{ ok: boolean; error?: string }>;
  /** Surface-local normalized drag port used only when the director fixed an explicit surface. */
  dragSurface?: (
    start: { x: number; y: number },
    end: { x: number; y: number },
    surface: string,
    modifiers?: readonly import('../pointerModifiers').PointerModifier[],
    dispatchGuard?: () => void,
  ) => Promise<{ ok: boolean; error?: string }>;
  /** 跨动作输入保持端口；缺席由运行时回退到 system 物理后端。 */
  inputHolds?: RuntimeInputHolds;
  /** 热键派发端口；回调在物理派发前接收含活动保持键的有效和弦。 */
  pressHotkey?: RuntimeHotkeyDispatcher;
  /** 配置热键黑名单；缺省仍由 system 最终执法。 */
  hotkeyBlacklistCsv?: string;
  /**
   * W4-1（A1）：宏执行注入面 —— 排练门禁场景与宏链预算的覆盖位。
   * 缺席 ⇒ 场景取感知快照元素（lastSnapshotRef）、预算取 MACRO_DEFAULT_BUDGET。
   */
  macro?: {
    /** 排练场景供给（缺省 anchors —— 快照元素归一化铸造） */
    scene?: () => ReadonlyArray<{ label: string; bbox: { x0: number; y0: number; x1: number; y1: number } }> | undefined;
    /** 宏链预算覆盖（maxSteps/timeoutMs —— 与 macroExecutor.MacroExecutionBudget 同构） */
    budget?: { maxSteps?: number; timeoutMs?: number };
  };
  /** Opt-in executable skill-memory provenance gate for macro actions. */
  skillProvenance?: boolean;
  /** Host-configured risk/danger vocabularies used by the skill provenance gate. */
  skillProvenancePatterns?: { dangerPatterns: string; riskPatterns: string };
  /**
   * W4-1（顺带接线）：增量账本观察面 —— perceive 每帧把账本判决与投递结果
   * 写入此槽（总闸 incrementalEncodingEnabled 缺省关 ⇒ 本面零写入，零回归）。
   * 生产消费方：宿主编码层经此取 LedgerVerdict/IncrementalDelivery 决定
   * 「这一帧该作为关键帧/补丁/滚动条带投递给模型」。
   */
  incrementalObserver?: { current: { verdict: LedgerVerdict; delivery: IncrementalDelivery | null } | null };
}
