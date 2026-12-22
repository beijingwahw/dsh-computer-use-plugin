// src/autonomy/autoPilot.ts
// W6-1 结构性保留登记（smell.over-engineering）：driveLoop 是单一近 800 行的
// Φ-4 闭环状态机（十段闸门/旁路/记账以环内闭包状态就地织成，其 JSDoc 即流程法），
// 拆分须重构闭包状态与步序语义 —— 属逻辑重构，违反「行为零变化」红线，登记保留。
// ΑΩ-R13（W6-1 债清偿）：上述保留债已拆解 —— driveLoop 循环体按 ⓪-⑩ 相位拆为
// 具名相位函数族（fuseGuard…finalEvaluation，职责与工单号见各相位头注释），
// 循环律编号与相位函数一一对应；纯结构重构，行为逐字节保持（本文件汉明表
// 同步迁往 dialects/hashing 单一事实源）。
// 纪元 Φ（Φ-4 核心闭环驱动器）：识别 → 判断 → 宪法 → 执行 → 验证 → 进化 的自主智能环主脉。
// 本文件只做"环"：世界感子（Φ-2）、策略引擎（Φ-3）、目标机（Φ-1）、宪法（Φ-8）全部经
// AutonomyDeps 注入 —— 时间（now）与睡眠（sleep）同样注入，离线测试零真钟零真睡。
// 纪元 Η（Η-1 认识论闸门接线）：policy.decide 之后、constitution.check 之前长出
// Φ-7 adviseAction 闸门（置信×代价×云脑×预算四维裁决）—— deps.epistemicGate 缺席时
// 整段闸门零执行，与接线前逐字节同路径。
// 纪元 Ι（经验置信换源）：deps.selfModel 在场且对当前动作给出非 null 建议时，
// 闸门置信从动作自报换为经验胜任度后验（(动作类×场景桶) 衰减 Beta 均值）——
// agent 在自己历史上反复失败的格子前面真正知道怕；缺席/null ⇒ 自报链逐字节不变。
// 纪元 Ε（预言引擎接线）：execute 之前 mint（快照屏型指纹 × 动作键），动作后
// 第一次感知到达即 settle（新屏型 = actualType）—— 纯审计旁路三铁律：
// deps.prophecy 缺席 ⇒ 整段零执行（逐字节旧路径）；任何旁路故障只丢预言绝不
// 炸环；PilotResult 既有字段分毫不动（至多一步 journal 注记 prophecy:hit/miss/
// no-model，不扩字段结构）。
// W1-3（C1 Act-Expectation 免看门控）：② 感知步之前的免看裁决 —— 动作下发时
// 按种类×风险档标注预期视觉效应三档（必变/可能变/无影响）；上步属「无影响 +
// 双层 benign」最窄类（或 benign wait 值守）且弹窗活跃标志不在场时，先经注入的
// 本地帧哈希端口（deps.frameHash）比对前后屏 dHash —— 屏未变 ⇒ 跳过重型感知
// （VLM/OCR），以携带轻量文本观察「已执行，屏未变」的合成快照推进循环；变化
// 超阈值 ⇒ 唤醒完整感知；wait 由 dHash 循环值守（间隔 × 上限）。安全红线：门控
// 只允许跳过「确认型」感知，五重与门缺一即照旧感知；弹窗在场禁止门控；哈希
// 端口缺席 ⇒ 门控整体降级（与接线前逐字节同路径，生产接线前零行为变化）；
// {enabled:false} 可完全关闭（测试总闸）。触发/跳过/唤醒次数经 StepRecord.note
// 与 PilotResult.summary 记账（最小侵入挂点，不扩字段结构）。
// 铁律：具名导出、绝不抛异常（任何依赖异常都收敛为 error 步，绝不炸环）。
import { TaskDeadline } from '../taskDeadline';
import type { GoalPhase, GoalSpec, GoalStateMachine } from './goalState';
import { normalizeTaskSemanticUpdate, type SemanticUpdatePort, type TaskSemanticUpdate } from './semanticUpdates';
import {
  arbitrateSemanticUpdateBatch,
  digestSemanticUpdate,
  type SemanticUpdateArbitrationSummary,
} from './semanticUpdateArbitration';
import type { PolicyAction, PolicyContext, PolicyDecision, PolicyRecoverySummary, StepOutcome } from './policyEngine';
import { isCausalChoiceAction } from './causalChoice';
import type { WorldSnapshot } from './worldSnapshot';
import type { ExecOutcome, RuntimeInputHolds } from './runtime.types';
import type { VepRuntimeEvidence } from './visualEvidencePersistenceRuntime';
import type { FinalStateObservation, FinalStateObserver, TutorialStepAuthorization, TutorialStepPort } from './runtime.deps';
import { validateFinalStateObservation } from './finalStateObserver';
import type { EvidenceGraph } from '../evidenceGraph';
import type { EvidenceGraphStorePort } from '../evidenceGraphPersistence';
import { auditEvidenceGraphSnapshot, summarizeEvidenceGraphAudit, type EvidenceGraphAuditSummary } from '../evidenceGraphAudit';
import { recordFinalStateEvidence, recordInputHoldRecoveryEvidence, recordPredictiveOutcomeEvidence, recordPredictivePlanEvidence, recordRecoveryEvidence, snapshotEvidenceSubject } from './evidenceGraphAdapters';
import type { DurableActionLifecycleRecovery } from '../actionLifecycleJournal';
import type { InputHoldRecovery } from '../inputHoldLifecycle';
import { reviewAutonomyInputHoldRecovery } from './inputHoldRecoveryGate';
import type { PredictivePlannerPort } from './predictivePlanner';
import { projectPredictiveResidual, setPredictiveResidual, type PredictiveResidualRecord, type PredictiveResidualState } from './predictiveResidual';
import { projectPredictiveOutcomeArm, derivePredictiveCalibrationFeedback, type PredictiveOutcomeArmInput, type PredictiveOutcomePort, type PredictiveOutcomeSummary } from './predictiveOutcome';
import type { AnticipatoryPolicyTreePort, AnticipatoryPolicyTreeHit, AnticipatoryPolicyTreeSnapshot } from './anticipatoryPolicyTree';
import type { SpeculativeExecutionPort, SpeculativeExecutionPreparation, SpeculativeExecutionSnapshot } from './speculativeExecution';
import { allowsSpeculativeAction, unknownSpeculativeCommit, validSpeculativeReceipt } from './speculativeExecution';
import type { ValidatedReplayHead } from './validatedReplay';
import type { NativeLoopEvent, NativeLoopPort } from './nativeLoop';
import type { VerifierEnsemblePort, VerifierReportInput } from './verifierEnsemble';
import type { TaskStateLedgerPort, TaskStateSnapshot } from './taskState';
import type { TaskStateStorePort } from './taskStatePersistence';
import type { TaskStateEvidenceProjectorPort } from './taskStateEvidence';
import type { ContinuationCarrierInput, ContinuationCarrierLedgerPort, ContinuationCarrierSnapshot } from './continuationCarriers';
import {
  auditContinuationCompaction,
  verifyContinuationCompactionSnapshot,
  type ContinuationCompactionGatePort,
  type ContinuationCompactionSnapshot,
  type ContinuationCompactionSummary,
} from './continuationCompaction';
import {
  evaluateClaimSupport,
  verifyClaimSupportSnapshot,
  type ClaimSupportGatePort,
  type ClaimSupportSnapshot,
} from './claimSupport';
import type { WorkflowStageLedgerPort, WorkflowStagePlan, WorkflowStageSnapshot } from './workflowStageGraph';
import { foldWorkflowStages, type StageContract } from './stageContract';
import { recoveryDispatch, recoveryStillBound, settleRecoveryAction } from './workflowRecoveryDispatch';
import type { CommitContractLedgerPort, CommitContractSnapshot, CommitContractSummary, CommitReceipt } from './commitContracts';
import type { CommitContractEvidenceProjectorPort, CommitContractEvidenceSummary } from './commitContractEvidence';
import type {
  DecisionActionRegistryPort,
  DecisionStateLedgerPort,
  DecisionStateSnapshot,
  DecisionStateSourcePort,
  DecisionStateSummary,
  DecisionVerdict,
} from './decisionState';
import type { EodaLedgerPort, EodaSnapshot, EodaSummary, EodaTemporalPolicy } from './eodaLedger';
import { EodaRuntime, isEodaWorldAction, type EodaAssessmentPort, type EodaChangeSourcePort } from './eodaRuntime';
import { buildBehaviorNarrative } from './behaviorNarrative';
import type { ObservationActionEvidence, ObservationActionPort, ObservationActionSnapshot } from './observationAction';
import type { ObservationBudgetPort, ObservationBudgetReason, ObservationBudgetSnapshot } from './observationBudget';
import type { ObservationActionEvidenceProjectorPort, ObservationActionEvidenceSummary } from './observationActionEvidence';
import type { ObservationActionStorePort } from './observationActionPersistence';
import { isSafeCapabilityRoute, isSafeCapabilityRouteAtSnapshot, summarizeCapabilityRoute, type CapabilityDescriptor, type CapabilityRouteSummary, type CapabilityRouterPort } from './capabilityRouter';
import { mergeInterfaceRepositoryDescriptors, type InterfaceRepositoryPort } from './interfaceRepository';
import { inputHoldVerifierReport, isInputHoldAction, isPhysicalInputHoldAction } from './inputHoldVerifier';
import type { McpExecutionOutcome, McpExecutionPort, McpExecutionTool } from './mcpExecution';
import type { CliExecutionOutcome, CliExecutionPort, CliExecutionTool } from './cliExecution';
import type { WebTutorialChoiceProposal, WebTutorialPort } from './webTutorial';
import type { WebBrowserChoicePort } from './webBrowser';
import type { GlmClient } from '../vlm/glmClient';
import type { ConstitutionContext, ConstitutionVerdict, RiskTier } from './autonomyConstitution';
import { adviseAction, type UncertaintyReport } from './uncertainty';
// W4-0（B 接线）：岔路账/岔路卡的评分上下文与载荷类型（type-only —— 类型擦除后
// autoPilot 的运行时依赖图零变化；branchLedger 单例的注入面在 buildAutonomyStack）。
// ScoringContext 由 counterfactual 直接出（branchCards 只消费不转发 —— 就近事实源）。
// W5-5（缝3）：withSteerBias 升为值导入 —— steer(k) 换支偏置铸入 ③¼ 的评分
// 上下文（branchCards → counterfactual/diagnosis 均下游，与本文件零回路）。
import { withSteerBias, type BranchCard, type BranchStepMeta } from '../branchCards';
import type { ScoringContext } from './counterfactual';
// W4-0（B 接线）：岔路账落账的评分物料 —— 与 policyEngine 并列破平同一方言
//（goalKeywords/triedActionKeys 的单一事实源，不复制分词逻辑）。
import { extractGoalKeywords } from './policyEngine';
import { actionSignature } from './counterfactual';
// W8-B4（判据证伪能力）：终局判据独立评估器官（否定判据 + fuzzy 容错 + OCR 缺席
// 诚实降级 —— 三态判决纪律；⑧′ 处消费）。autonomy 包内模块，零回路。
import {
  buildCriteriaPairs, evaluateCriteria, parseCriterion, selectionCriterion, isClickCriterion, isHotkeyCriterion,
  isTypeCriterion, isFileSelectionCriterion, isScrollCriterion, hotkeyCriteriaEvidence, typeCriteriaEvidence,
  scrollCriteriaEvidence, fileSelectionCriteriaEvidence,
} from './criteriaEval';
// ΑΩ-R13（W6-1 债清偿 · 汉明方言归一）：W1-3 免看门控的 dHash 汉明距离从本文件
// 私有表（原 gateHexHamming/GATE_NIBBLE_POPCOUNT）迁往跨器官方言单一事实源
//（nibble popcount 查表 + null 不可比语义，逐字节同律）。
import { isBrowserCriterion } from './browserGoal';
import { hammingDistanceHex } from '../dialects/hashing';
import { isCanonicalNativeWindowId } from '../physicalExecution/contracts';
// 自主环 p-周期震荡升级：复用既有 oscillationTracker 器官（周期 1..4、汉明容差、
// 3 完整周期阈值 —— 与宿主驱动路径 actionVerifier.renderVerdict 同一事实源）。
// 环内只对 progress 步喂观测：死亡世界（全 no_effect）仍归宪法卡死律管辖，本器官
// 专治「每步都报 progress 但世界 A→B→A→B 往返、判据永不达成」的循环 —— 那正是
// consecutiveNoEffect 连击被 progress 重置、detectStagnation 被交织打断的盲区。
import { oscillationTracker } from '../oscillationTracker';
// 纪元 Ε：预言端口与注记/动作键方言（路径显式指到桶文件 —— 目录导入在 Node
// strip 装载器是 ERR_UNSUPPORTED_DIR_IMPORT，纪元 Ι 同律）。
import {
  prophecyActionKey,
  prophecyJournalTag,
  type ProphecyPort,
} from '../prophecy/index';
// W3-7（R2 探索前沿策略）：探索端口类型 —— 类型擦除后零运行时耦合（账本本体
// 与独立持久化在 ./exploration，闭环只消费 advise/observe 两个面 + 总闸）。
import type { ExplorationAdvice, ExplorationPort } from './exploration';
// W4-0（B 集成接线）：第三批器官的环内消费 —— ① 活意图漂移（W3-5）：steer 端口
// 点亮时每步 maybeCheckAndAsk，出题 ⇒ steer-drift 升级提问（ask_human 拦截风格，
// 应答经 steer_answer 工具对同一会话结算）；② 岔路账（W3-6）：每步决策既定后
// record（rankTopK 与 scoreOptions 同源内核），goal failed/aborted 时 generateCard
//（lastBranchCard() 出口）。两段均为纯旁路：端口缺席 ⇒ 逐字节旧路径，PilotResult
// 既有字段分毫不动（零回归红律）。

/** 单步执行记录 —— 轨迹最小单元（审计、回放与进化的原料） */
export interface StepRecord {
  /** 步序号（从 0 起，含 error 步与 wait 沉降步） */
  stepIndex: number;
  /** 本步动作（感知/判断阶段异常时为合成 declare 动作） */
  action: PolicyAction;
  /** 世界反馈的结局分类 */
  outcome: StepOutcome;
  /** 本步感知快照的 dhash（感知失败则为 null） */
  snapshotDhash: string | null;
  /** 记录时刻（注入时钟） */
  at: number;
  /** 附注（策略注解 / 异常归因） */
  note?: string;
  /** 宪法判决的风险分层（check 盖章；缺席 = 未过宪法或判决未给出，审计回退 action.riskTier） */
  effectiveRiskTier?: RiskTier;
  /** 本步真实物理派发次数；缺席 = 未取得该回执，行为叙事不得猜测。 */
  physicalDispatches?: number;
  /** Opt-in secret-safe observation evidence; absent on historical and non-observation steps. */
  observationEvidence?: ObservationActionEvidence;
  /** Opt-in secret-safe transactional commit receipt; absent when no contract covered the action. */
  commitEvidence?: CommitReceipt;
  /** Opt-in secret-safe decision-sufficient-state verdict; absent when no world action was evaluated. */
  decisionEvidence?: DecisionVerdict;
  /** Opt-in secret-safe Afterglow/VEP evidence bound to the exact frame/action/surface digests. */
  vepEvidence?: VepRuntimeEvidence;
  /** Opt-in secret-safe MCP action receipt; never declares task success. */
  mcpEvidence?: McpExecutionOutcome;
  /** Opt-in secret-safe CLI action receipt; never declares task success. */
  cliEvidence?: CliExecutionOutcome;
}

/** 升级归因枚举补章：'epistemic-gate'（纪元 Η —— 认识论闸门 ask_human 熔断）；
 *  'oscillation'（自主环 p-周期震荡升级 —— oscillationTracker 入环，progress 交织循环）；
 *  'steer-drift'（W3-3 舵向漂移 —— 运行中目标改写）；
 *  'execution-failure'（连续 error/regress 达 3 步，停止盲重试并升级）。
 *  D-G98（遍历 P2-03）：联合补 'steer-drift' 并真正上岗位 —— PilotResult.escalateReason
 *  与闭环内局部变量均以本联合声明（旧为裸 string ⇒ 类型名存实亡，手误字面量
 *  编译期不可见）；全部生产点字面量由 test/dg98.p2Sweep 逐一对账。 */
export type PilotEscalateReason = 'constitution-veto' | 'approval-required' | 'policy-escalate' | 'epistemic-gate' | 'oscillation' | 'steer-drift' | 'execution-failure' | 'recovery-review' | 'continuation-compaction';

/**
 * 自我模型建议（纪元 Ι）：经验校准置信 —— 按（动作类 × 场景桶）衰减 Beta
 * 胜任度后验的均值，附支撑证据量与溯源标记（纯数据）。
 */
export interface SelfModelAdvice {
  /** 经验置信（Beta 后验均值，[0,1]） */
  confidence: number;
  /** 支撑证据量（衰减后有效值） */
  n: number;
  /** 溯源标记：'self-model'（经验后验，区别于模型自报） */
  source: string;
}

/**
 * 自我模型结构端口（纪元 Ι）：闭环只消费 adviseConfidence 这一面（结构性契约，
 * 与 PolicyPort/ConstitutionPort 同律）—— 真实 SelfModel 单例
 * （src/selfmodel/index.ts）天然满足，测试桩只须实现同名方法。
 * 第二参是场景指纹原文（快照 dhash；桶量化由实现方完成 —— 闭环零方言）；
 * 冷启动/证据不足时实现方返回 null（诚实无知 ⇒ 闭环回落纪元 Η 自报链）。
 */
export interface SelfModelPort {
  /** 经验置信建议：null = 无足够经验（调用方回落自报置信） */
  adviseConfidence(action: unknown, sceneFingerprint?: unknown): SelfModelAdvice | null;
}

/**
 * 认识论闸门配置（纪元 Η-1）：Φ-7 adviseAction 四维裁决的全部入参适配 + 执法红律收窄。
 *
 * · 错误代价：按 action.riskTier 映射 destructive/sensitive ⇒ high、benign ⇒ low
 *   （未知/垃圾分层按 benign ⇒ low，与宪法判决分层收口同向保守）；
 * · 有效置信：动作自报 confidence（payload.confidence 优先，其次 action.utility ——
 *   ② 级点击动作的 utility 即元素置信，是 policyEngine 的既有约定），缺席/非法 ⇒
 *   0.5 保守中值；
 * · vlmAvailable：云脑（VLM）当下是否可咨询（缺省 false —— 离线保守，绝不新增网络调用）；
 * · 预算：步数与时间双轨各折剩余百分比取紧者（无轨 ⇒ 100）。
 *
 * 执法红律（ask_human/abort 熔断的收窄面，缺省全幅 = 任何分层任何置信都熔断）：
 *   · blockOnlyTiers —— 仅表内 riskTier 可熔断（缺省 null = 全部分层）；
 *   · blockOnlyBelowConfidence —— 仅自报置信严格小于此值可熔断（缺省 +∞ = 不设限）。
 *   不满足红律的 ask_human/abort 与 ask_vlm/proceed 同途：注记放行（不新增网络调用）。
 * buildAutonomyStack 默认接线传「仅 destructive 且自报置信 < 0.3」的窄面（红律：良性/
 * 常规置信路径绝不拦截，sensitive 审批流零影响）；测试与显式接线可用全幅缺省。
 */
export interface EpistemicGateOptions {
  /** 云脑（VLM）当下是否可咨询（布尔或零参函数 —— 每次裁决时求值）；缺省 false */
  vlmAvailable?: boolean | (() => boolean);
  /** ask_human/abort 熔断的 riskTier 白名单；缺省不设白名单（全部分层可熔断） */
  blockOnlyTiers?: ReadonlyArray<RiskTier>;
  /** ask_human/abort 熔断的自报置信上限（仅 raw < 此值可熔断）；缺省不设限 */
  blockOnlyBelowConfidence?: number;
}

/**
 * W1-3 免看门控配置（C1 Act-Expectation 免看门控）：全部字段缺省即最窄默认 ——
 * 门控开启，但仅对「预期无影响 × 申报 benign × 宪法盖章 benign」的最窄类别
 * 生效（外加 benign wait 的 dHash 值守）。通过注入端口可完全关闭（测试总闸：
 * {enabled: false}）；哈希端口（deps.frameHash）缺席时门控整体降级为照旧感知
 * （与接线前逐字节同路径）。
 */
export interface PerceptionGateOptions {
  /** 总闸：false ⇒ 门控完全关闭（一切感知照旧）；缺省 true */
  enabled?: boolean;
  /** dHash 汉明容差（仅本门控使用，与 worldSnapshot 缺省 3 同律）；缺省 3 */
  hammingTolerance?: number;
  /** wait 值守轮询间隔毫秒；缺省 250 */
  pollIntervalMs?: number;
  /** wait 值守上限毫秒（到顶仍未变 ⇒ 轻量观察推进循环）；缺省 2000 */
  pollMaxMs?: number;
  /** 连续跳过上限：到顶强制一次完整感知（终局判据 OCR 的有界保鲜 —— 旧账不可无限透支）；缺省 1 */
  maxConsecutiveSkips?: number;
}

/**
 * W1-3：动作的预期视觉效应三档（C1 规格第一项）—— 纯函数、绝不抛、对垃圾
 * 输入保守归「必变」（不确定 ⇒ 必看）。从 PolicyAction 动作种类 × 风险档推导：
 *  · 'must-change'（必变）—— sensitive/destructive 的有效参数世界动作：后果
 *    必须目击验证，感知一步不可省；escalate 与未知种类同律归此；
 *  · 'may-change'（可能变）—— benign 的有效参数世界动作（有效落点 click/drag、
 *    非空文本 type、方向合法 scroll、非空键 hotkey —— 如 type 后大概率变）；
 *    wait 的语义就是预期变化，亦归此（由 dHash 值守轮询覆盖，⑥ 不经 execute）；
 *  · 'macro-impact'（宏冲击 —— ΠΑΝ-56 新档）—— recall_skill 经宏执行器落地为
 *    逐步键鼠序列，真实改世界且效应在链内逐步累积：免看门控的最窄类（no-impact
 *    + 双层 benign）对其**不再适用**（宏后必须效果探测 —— 完整感知目击宏的视觉
 *    效应，慢渲染下单探 dHash 比对赶不上宏效应落地的窗口就此关闭）； prophecy
 *    对其**开始铸造**（ΝΩ-11 旧律「recall_skill 不铸」随本档废止 —— 宏的
 *    (屏型, 动作键) 转移是世界模型的真实证据，不再缺席）；
 *  · 'no-impact'（无影响）—— 观察性动作（inspect/declare/ask_vlm 只看不改
 *    世界）与参数无效不会落地的世界动作（无效坐标点击、空文本键入、空键热键、
 *    非法方向滚动 —— 执行面直接记 no_effect 不动作）。
 */
export type ExpectedVisualEffect = 'must-change' | 'may-change' | 'macro-impact' | 'no-impact';

// ─── W4-0（B 接线）：第三批器官的环内消费端口（全部可选 —— 缺席 = 逐字节旧路径） ───

/**
 * W4-0（B）：活意图漂移端口（W3-5 createSteerSession 的环内消费面配置）。
 * 会话本体由 driveLoop 在环起铸造（须绑定当轮 goal —— buildAutonomyStack 铸栈时
 * goal 尚未出生，铸造点只能在环内）；本端口只携带开关与可选覆盖。
 * enabled !== true ⇒ 整段漂移检查零执行（缺省关闭零回归红律 —— 指纹源在场时
 * 语义距离天然偏高，不设开关会在每第 3 步误伤常规跑环）。
 */
export interface SteerWireOptions {
  /** 总闸：仅 enabled === true 时 driveLoop 铸会话并逐步出题 */
  enabled?: boolean;
  /** 漂移报警线覆盖（透传 createSteerSession；缺省 DRIFT_ALERT_THRESHOLD） */
  driftThreshold?: number;
  /** 节流窗覆盖（透传 createSteerSession；缺省 STEER_THROTTLE_STEPS） */
  throttleSteps?: number;
  /** 可选诊断信号源（透传 createSteerSession —— B 选项修正文本的自动生成素材） */
  diagnosisNote?: () => string | null;
}

/**
 * W4-0（B）：岔路账端口（W3-6 BranchLedgerBook/generateBranchCard 的环内结构窄面）。
 * 真实实现 = buildAutonomyStack 注入的单例适配（record 内部经 rankTopK 与
 * scoreOptions 同一评分内核落账）；测试桩实现同名两法即可注入。
 */
export interface BranchLedgerWirePort {
  /** 每步决策既定后落账（Top-K 候选 + 诚实预测效用 + 支点引用） */
  record(options: PolicyAction[], ctx: ScoringContext, meta?: BranchStepMeta): unknown;
  /** goal failed/aborted 终局相铸岔路卡（三候选 + 失败归因 + 支点） */
  generateCard(failure: { phase: unknown; reason?: unknown; now?: () => number }): BranchCard | null;
}

// ─── W8-B4（tools↔autonomy 破环）：steer 会话结构端口 + 晚绑定注册器 ───
// 本文件不再 import 具名的 steer 会话实现（tools 桶）—— 会话真身（漂移检查/
// 出题/应答结算/换支重放）在 tools 侧铸造，经 bindSteerSessionFactory 注册器
// 喂入本环（装配方向：tools → autonomy 单向；autonomy 对 tools 零 import）。
// 以下端口类型是**结构镜像**（structural port）：只声明闭环与工具转发面实际
// 消费的字段；真身在 tools 侧实现，bindSteerSessionFactory 的注入点即类型
// 相容性的执法点（结构不满足 ⇒ 装配期编译失败）。

/** W8-B4：steer 出题载荷的结构面（driveLoop 只读 drift/reason/amendment.to） */
export interface PilotSteerChoice {
  /** 触发本题主因：融合分 + 趋势 */
  drift: { score: number; trend: string };
  /** 一句中文出题理由 */
  reason: string;
  /** B 选项（改判据）的修正载荷 —— 升级题面回显用 */
  amendment: { to: string };
}

/** W8-B4：换支重放偏置步进面的结构面（③¼ withSteerBias 消费 + 收尾记账） */
export interface PilotSteerBiasStepper {
  /** 扣一步重放预算并返回本步偏置键（超支/已完成/故障 ⇒ null） */
  step(): { preferredActionKeys: string[] } | null;
  /** 预算执法的透明读数（审计面） */
  state(): { status: string; stepsUsed: number; budgetSteps: number };
  /** 重放成功收尾 */
  complete(): void;
}

/**
 * W8-B4：在役 steer 会话的结构面 —— driveLoop 铸造/出题/持卡消费的最小面 +
 * 工具转发与续跑脊梁（经 activeSteerSession）消费的扩展面（answer/pending/
 * drainAmendments/branchCard —— 结构兼容真身，防御式可选）。
 */
export interface PilotSteerSession {
  /** 漂移检查 + 按需出题（纯节律入口，绝不抛） */
  maybeCheckAndAsk(stepIndex: number | null, entropy?: number | null): PilotSteerChoice | null;
  /** 当前待答题目（无则 null） */
  pending(): { drift: { score: number }; answer_format: string } | null;
  /** 应答结算：单字符解析（容错）⇒ A 放行 / B 写回判据 / C 记终止阻塞；垃圾重问 */
  answer(raw: unknown): {
    status: string;
    choice?: string;
    applied?: boolean;
    hint?: string;
    amendment?: { to: string };
    restart?: { kind: string };
    /** W5-5（缝3）：换支成功时的重放指引（偏置载荷 —— 重入脊梁消费） */
    branch?: { bias: { preferredActionKeys: string[] } };
  };
  /** W5-5（缝1，可选面）：取走全部未消费的修订判据（一次性移交） */
  drainAmendments?(): Array<{ goalText: string; amendment: { criterion_index: number; from: string; to: string } }>;
  /** W5-5（缝3，可选面）：持有岔路卡（driveLoop 铸卡后注入） */
  holdBranchCard?(card: unknown): void;
  /** W5-5（缝3，可选面）：当前持有的岔路卡（无 ⇒ null） */
  branchCard?(): unknown | null;
  /** W5-5（缝3，可选面）：取走在役换支重放的偏置步进面（一次性移交） */
  takeBranchBias?(): PilotSteerBiasStepper | null;
}

/**
 * W8-B4：steer 会话工厂端口 —— driveLoop 环起铸造会话的唯一通道。
 * 参数面与真身工厂的会话依赖（goal + screenText 指纹源 + 可选覆盖）同构。
 */
export type PilotSteerSessionFactory = (deps: {
  goal: GoalStateMachine;
  screenText?: () => string | null;
  diagnosisNote?: () => string | null;
  persistAmendment?: () => boolean;
  driftThreshold?: number;
  throttleSteps?: number;
}) => PilotSteerSession;

/**
 * W8-B4：晚绑定注册器（破环装配面）—— 组合根在装载 tools 侧会话实现时喂入。
 * 未注册即点亮 steer 端口 ⇒ 会话缺席（漂移检查整段零执行 —— 与端口缺席同降级，
 * 绝不炸环绝不伪造会话）；重复注册以后注册者为准，null 可注销（测试隔离缝）。
 */
const w8SteerFactory: { factory: PilotSteerSessionFactory | null } = { factory: null };

/** W8-B4：注册/注销 steer 会话工厂（tools 侧装配点调用；线程化单注册位） */
export function bindSteerSessionFactory(factory: PilotSteerSessionFactory | null): void {
  w8SteerFactory.factory = typeof factory === 'function' ? factory : null;
}

/** W8-B4：当前注册的 steer 会话工厂只读出口（缺省 null —— 审计/测试观察面） */
export function boundSteerSessionFactory(): PilotSteerSessionFactory | null {
  return w8SteerFactory.factory;
}

/**
 * W4-0（B）：在役 steer 会话（driveLoop 铸、跨环存续至下一环替换 —— 出题升级后
 * 用户的单字符应答经 steer_choice/steer_answer 工具对**同一会话**结算，环终清账
 * 会把「升级提问」变成死信）；持有者只暴露只读出口，绝不炸。
 * ΠΑΝ-60（多 pilot 隔离）：单注册位改 per-pilot 域 —— Map keyed by pilotId
 * （deps.pilotId，缺省共享域 ''）。并发 pilot 的会话互不覆盖（后铸栈不再清掉
 * 在飞 run 的会话）；**无参读取取最近登记的域**（单 pilot / 既有工具转发面的
 * 语义与旧单注册位逐字节一致）；pilot 结束经 releasePilotW4Wire(pilotId) 清账
 * （防 Map 无界生长，容量上限外最旧域整域驱逐）。
 */
const w4ActiveSteerByPilot = new Map<string, PilotSteerSession>();
/** ΠΑΝ-60：最近岔路卡的 per-pilot 域（goal failed/aborted 时铸造；供换支重放/审计消费） */
const w4LastCardByPilot = new Map<string, BranchCard>();
/** ΠΑΝ-60：域登记的近序账（无参读取的「最近登记优先」事实源） */
const w4PilotRecency: string[] = [];
/** ΠΑΝ-60：per-pilot 域数量上限（超限驱逐最旧域 —— 有界律） */
const W4_PILOT_DOMAIN_CAP = 16;

/** ΠΑΝ-60：域键登记（近序账维护 + 容量驱逐；纯记账绝不抛） */
function w4TouchPilotDomain(pilotId: string): void {
  const i = w4PilotRecency.indexOf(pilotId);
  if (i >= 0) w4PilotRecency.splice(i, 1);
  w4PilotRecency.push(pilotId);
  while (w4PilotRecency.length > W4_PILOT_DOMAIN_CAP) {
    const evict = w4PilotRecency.shift();
    if (evict === undefined) break;
    w4ActiveSteerByPilot.delete(evict);
    w4LastCardByPilot.delete(evict);
  }
}

/** ΠΑΝ-60：解析读取键 —— 显式非空串用之；无参/空串 ⇒ 最近登记域（旧单位语义） */
function w4ResolvePilotKey(pilotId?: string): string {
  if (typeof pilotId === 'string' && pilotId !== '') return pilotId;
  return w4PilotRecency.length > 0 ? w4PilotRecency[w4PilotRecency.length - 1] : '';
}

/**
 * W4-0（B）：当前/最近一次 steer 会话（无 ⇒ null；工具转发面消费）。
 * ΠΑΝ-60：可携 pilotId 读该 pilot 域；无参读最近登记域（单 pilot 语义零回归）。
 */
export function activeSteerSession(pilotId?: string): PilotSteerSession | null {
  return w4ActiveSteerByPilot.get(w4ResolvePilotKey(pilotId)) ?? null;
}

/**
 * W4-0（B）：最近一张岔路卡的只读出口（未铸 ⇒ null）。
 * ΠΑΝ-60：同 activeSteerSession —— 可携 pilotId 定向读取。
 */
export function lastBranchCard(pilotId?: string): BranchCard | null {
  return w4LastCardByPilot.get(w4ResolvePilotKey(pilotId)) ?? null;
}

/**
 * W4-0（B）：接线持有者归零（测试隔离缝 —— 会话/卡片跨 run 存续是设计语义，
 * 生产代码不需要调用）。ΠΑΝ-60：无参 ⇒ 全域归零（旧语义）；携 pilotId ⇒ 仅清
 * 该域。
 */
export function resetW4PilotWire(pilotId?: string): void {
  if (typeof pilotId === 'string' && pilotId !== '') {
    w4ActiveSteerByPilot.delete(pilotId);
    w4LastCardByPilot.delete(pilotId);
    const i = w4PilotRecency.indexOf(pilotId);
    if (i >= 0) w4PilotRecency.splice(i, 1);
    return;
  }
  w4ActiveSteerByPilot.clear();
  w4LastCardByPilot.clear();
  w4PilotRecency.length = 0;
}

/**
 * ΠΑΝ-60（多 pilot 隔离）：pilot 结束的显式清账面 —— 接线层（或测试）在某
 * pilot 生命周期结束时调用，释放其 steer 会话/岔路卡域（不清共享域 ''）。与
 * resetW4PilotWire(pilotId) 同执法点；独立命名供接线层语义化调用。
 */
export function releasePilotW4Wire(pilotId: string): void {
  if (typeof pilotId !== 'string' || pilotId === '') return;
  resetW4PilotWire(pilotId);
}

/** 闭环一次性运行的总汇报 */
export interface PilotResult {
  causalRun?: import('./causalRun').CausalRunReport;
  /** 终局相（取自目标机 evaluate；步保险丝熔断时强制 'aborted'） */
  phase: GoalPhase;
  /** 实际入轨迹的步数（含 error 步与 wait 步） */
  steps: number;
  /** 运行时长毫秒（注入时钟差值，下限 0） */
  durationMs: number;
  /** First boundary at which the shared task budget was exhausted. */
  deadlineStage?: string;
  /** 全程轨迹 */
  trajectory: StepRecord[];
  /** 一句中文总结：终局相 + 步数 + 达成判据数（必要时含宪法理由） */
  summary: string;
  /** 是否以"升级移交"收场（宪法否决 / 需审批 / 策略主动升级） */
  escalated: boolean;
  /** 升级归因：'constitution-veto' | 'approval-required' | 'policy-escalate' | 'epistemic-gate' | 'oscillation' | 'steer-drift' | 'execution-failure' */
  escalateReason?: PilotEscalateReason;
  /** Opt-in long-horizon task-state snapshot; absent preserves the historical result shape. */
  taskState?: TaskStateSnapshot;
  /** Latest opt-in capability route summary; absent preserves the historical result shape. */
  capabilityRoute?: CapabilityRouteSummary;
  /** Opt-in secret-safe Evidence Graph timeline/causal audit summary. */
  evidenceGraphAudit?: EvidenceGraphAuditSummary;
  /** Opt-in evidence-bound continuation-carrier snapshot; absent preserves historical result shape. */
  continuationCarriers?: ContinuationCarrierSnapshot;
  /** Opt-in continuation-compaction integrity snapshot; absent preserves historical result shape. */
  continuationCompaction?: ContinuationCompactionSnapshot;
  /** Opt-in claim-level evidence support snapshot; absent preserves historical result shape. */
  claimSupport?: ClaimSupportSnapshot;
  /** Opt-in evidence-bound workflow stage snapshot; absent preserves historical result shape. */
  workflowStages?: WorkflowStageSnapshot;
  stageContract?: StageContract;
  /** Opt-in secret-safe transactional commit-contract snapshot; absent preserves historical result shape. */
  commitContracts?: CommitContractSnapshot;
  /** Opt-in secret-safe transactional commit Evidence Graph projection summary. */
  commitContractEvidence?: CommitContractEvidenceSummary;
  /** Opt-in secret-safe decision-sufficient-state snapshot; absent preserves historical result shape. */
  decisionState?: DecisionStateSnapshot;
  /** Opt-in secret-safe EODA pending-action temporal snapshot; absent preserves historical result shape. */
  eoda?: EodaSnapshot;
  /** Opt-in secret-safe semantic-update batch arbitration summary; absent preserves historical result shape. */
  semanticUpdateArbitration?: SemanticUpdateArbitrationSummary;
  /** Opt-in secret-safe forecast reconciliation/calibration summary. */
  predictiveOutcome?: PredictiveOutcomeSummary;
  /** Opt-in single-use, identity-bound continuation compiled from a predictive plan. */
  anticipatoryPolicyTree?: AnticipatoryPolicyTreeSnapshot;
  /** Opt-in host-owned copy-on-write action execution snapshot. */
  speculativeExecution?: SpeculativeExecutionSnapshot;
  /** A publication may have reached the application. No automatic resume. */
  speculativeCommit?: 'unknown';
  /** A DOM form write lacks a reliable receipt. No automatic resume. */
  browserFormCommit?: 'unknown';
  /** A recovery input may have reached the application. No automatic resume. */
  workflowRecoveryCommit?: 'unknown';
  /** Opt-in secret-safe observation-action causality/cost snapshot. */
  observationActions?: ObservationActionSnapshot;
  /** Opt-in secret-safe observation-action resource budget snapshot. */
  observationBudget?: ObservationBudgetSnapshot;
  /** Opt-in secret-safe observation-action Evidence Graph projection summary. */
  observationActionEvidence?: ObservationActionEvidenceSummary;
}

/**
 * 策略引擎结构端口 —— 闭环只消费 decide 这一面（结构性契约）：
 * 真实 PolicyEngine 实例天然满足（鸭子型），离线测试桩只须实现同名方法即可注入。
 */
export interface PolicyPort {
  /** 消费上下文，产出下一步动作（契约详见 PolicyEngine.decide 的 JSDoc） */
  decide(ctx: PolicyContext): Promise<PolicyDecision>;
}

function normalizeTutorialChoiceProposal(value: unknown): WebTutorialChoiceProposal | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.label !== 'string' || raw.label.trim() === '' || raw.label !== raw.label.trim() || raw.label.length > 512) return null;
  const hasValue = Object.hasOwn(raw, 'value');
  const hasFilePath = Object.hasOwn(raw, 'filePath');
  if (hasValue === hasFilePath) return null;
  if (hasValue && (typeof raw.value !== 'string' || raw.value.length > 500)) return null;
  if (hasFilePath && (typeof raw.filePath !== 'string' || raw.filePath.length === 0 || raw.filePath.length > 4_096 || /[\u0000-\u001f\u007f]/.test(raw.filePath))) return null;
  if (Object.hasOwn(raw, 'checked') && (typeof raw.checked !== 'boolean' || !hasValue)) return null;
  if (raw.target === null || typeof raw.target !== 'object' || Array.isArray(raw.target)) return null;
  const target = raw.target as Record<string, unknown>;
  if (target.bbox === null || typeof target.bbox !== 'object' || Array.isArray(target.bbox) ||
      target.center === null || typeof target.center !== 'object' || Array.isArray(target.center)) return null;
  const bbox = target.bbox as Record<string, unknown>;
  const center = target.center as Record<string, unknown>;
  if (![bbox.x0, bbox.y0, bbox.x1, bbox.y1, center.x, center.y].every(number =>
    typeof number === 'number' && Number.isFinite(number))) return null;
  return {
    label: raw.label,
    target: {
      bbox: { x0: bbox.x0 as number, y0: bbox.y0 as number, x1: bbox.x1 as number, y1: bbox.y1 as number },
      center: { x: center.x as number, y: center.y as number },
    },
    ...(hasValue ? { value: raw.value as string } : { filePath: raw.filePath as string }),
    ...(Object.hasOwn(raw, 'checked') ? { checked: raw.checked as boolean } : {}),
  };
}

/**
 * 宪法结构端口 —— 闭环只消费 check 这一面（结构性契约）：
 * 真实 AutonomyConstitution 实例天然满足，测试用判决书桩只须实现同名方法。
 */
export interface ConstitutionPort {
  /** 对待执行动作 + 现场账目出具判决书（契约详见 AutonomyConstitution.check 的 JSDoc） */
  check(action: PolicyAction, ctx: ConstitutionContext): ConstitutionVerdict;
}

/** 闭环全部外部依赖（测试全离线注入的生命线） */
export interface AutonomyDeps {
  /** Run-level counterfactual monitor. It has no execution or approval capabilities. */
  causalRun?: import('./causalRun').AutonomousCausalRun;
  /** 世界感知：截屏并结构化为 WorldSnapshot（异常 ⇒ error 步收敛） */
  perceive(): Promise<WorldSnapshot>;
  /** 策略引擎：消费上下文，产出下一步动作（结构性端口 PolicyPort） */
  policy: PolicyPort;
  /** 世界执行：落动作并回报结局与判据证据（异常 ⇒ error 步收敛） */
  execute(action: PolicyAction): Promise<ExecOutcome>;
  /** Run-local evidence from the bound browser session, never from policy output. */
  browserGoal?: Pick<ReturnType<typeof import('./browserGoal').createBrowserGoal>, 'proves' | 'matches' | 'verifiedChoiceCount'> & { verifiedSequenceCount?(index: unknown): number };
  nativeText?: Pick<NonNullable<Awaited<ReturnType<typeof import('./nativeText').createNativeText>>>, 'proves' | 'review'>;
  nativeReadback?: Pick<NonNullable<ReturnType<typeof import('./nativeReadback').createNativeReadback>>, 'consume' | 'inspections'>;
  /** 本轮执行器自有输入租约的收尾释放；不触碰并发或人工创建的租约。 */
  releaseInputHolds?: (reason: string) => Promise<void>;
  /** 只读物理输入租约观察端口；仅在 input-hold recovery gate 待确认时使用。 */
  inputHolds?: RuntimeInputHolds;
  /** 目标状态机（Φ-1）：判据台账 + 相位裁决 */
  goal: GoalStateMachine;
  /** 宪法（Φ-8，结构性端口 ConstitutionPort）：缺省 = 内置全放行铸造器（一律 benign 盖章） */
  constitution?: ConstitutionPort;
  /** 认识论闸门（纪元 Η-1，Φ-7 adviseAction）：decide 之后、宪法之前的置信×代价裁决；
   *  缺席 = 整段闸门零执行（与纪元 Η 前逐字节同路径） */
  epistemicGate?: EpistemicGateOptions;
  /** 自我模型（纪元 Ι，经验胜任度后验）：在场且对当前动作给出非 null 建议时，
   *  认识论闸门的置信源从动作自报换为经验校准置信（步注记 source:'self-model'）；
   *  缺席/返回 null ⇒ 纪元 Η 自报链逐字节不变（零回归红律）。结构性端口
   *  SelfModelPort —— 单例或最小桩皆可注入。 */
  selfModel?: SelfModelPort;
  /** 预言引擎（纪元 Ε，纯审计旁路）：在场 ⇒ execute 前按（屏型指纹 × 动作键）
   *  铸预言、动作后第一次感知到达时结算（hit/miss/no-model 三态入账，错题本
   *  自动生成）；缺席 ⇒ 整段旁路零执行（逐字节旧路径）。结构性端口
   *  ProphecyPort —— 真实 ProphecyEngine 单例或最小桩皆可注入。预言绝不阻断
   *  动作、绝不改写 PilotResult 既有字段（至多一步 journal 注记）。 */
  prophecy?: ProphecyPort;
  /** W1-3 免看门控本地帧哈希端口（轻量截屏 + dHash，重型感知的廉价替身）：
   *  返回十六进制指纹串；null/抛异常 ⇒ 不可判 ⇒ 门控按「照旧感知」降级收敛。
   *  端口缺席 ⇒ 门控整体降级（与接线前逐字节同路径 —— 生产接线前零行为变化，
   *  接上线即生效，无需改本文件）。 */
  frameHash?: () => Promise<string | null>;
  /** 派发前新鲜度端口：物理动作执行前重取轻量帧指纹，与决策快照精确同指纹才放行。
   *  null/抛异常/指纹不可比 ⇒ 证据不可判，旧决策不得派发；连续失效有界收敛为 error 步。
   *  端口缺席 ⇒ 保持旧路径（gym/离线调用面）；buildAutonomyStack 默认注入生产同源截屏。 */
  preDispatchFrameHash?: () => Promise<string | null>;
  /** 派发前取证上限；缺省 2000ms，超时按不可判处理。 */
  preDispatchTimeoutMs?: number;
  /** W1-3 免看门控配置：缺省 = 开启但仅「无影响 + 双层 benign」最窄类（外加
   *  benign wait 值守）；{enabled:false} ⇒ 完全关闭（测试总闸）。细则见
   *  PerceptionGateOptions。 */
  perceptionGate?: PerceptionGateOptions;
  /** W3-7（R2 探索前沿策略端口）：恢复态下（所有已知路失败的升级分支）消费
   *  UCB 探索建议 —— 区域未探测不确定度 + 新颖度 + UCB 探索项 − riskGate 代价 −
   *  failureMemory 负先验降权，模态按交替律轮换。缺席或 {enabled:false} ⇒
   *  整段零执行（与接线前逐字节同路径 —— 开关默认 off，现有测试零回归）；
   *  开启条件由集成/内核键控（ExplorationLedger 侧另有 exploration.enabledGate
   *  内核双闸）。账本持久化独立落盘（不碰 checkpoint.ts）。 */
  exploration?: ExplorationPort;
  /** W4-0（B）：活意图漂移端口（W3-5 H2 的环内消费面）：enabled === true 时
   *  driveLoop 环起铸 createSteerSession（绑定当轮 goal + 屏幕指纹源），每步以
   *  stepIndex + 最近校准熵 maybeCheckAndAsk 出题 —— 出题 ⇒ steer-drift 升级提问
   *  （沿认识论闸门 ask_human 的升级拦截风格：被拦动作不入轨迹不执行）。
   *  缺席 / enabled !== true ⇒ 整段零执行（逐字节旧路径 —— 零回归红律）。 */
  steer?: SteerWireOptions;
  /** W4-0（B）：岔路账端口（W3-6 H3 的环内簿记面）：每步决策既定后 record
   *  （rankTopK 与 scoreOptions 同一评分内核）、goal failed/aborted 终局相
   *  generateCard（卡片经 lastBranchCard() 出口供换支重放消费）。纯旁路簿记 ——
   *  PilotResult 既有字段分毫不动；缺席 ⇒ 两段零执行。 */
  branchLedger?: BranchLedgerWirePort;
  /** W5-5（缝2）：岔路账支点锚端口 —— 每步落账时的 checkpoint 步账位置供应面
   *  （journalLength = journal 条数、chainTip = 行动日志链尖；autonomousRun 侧
   *  注入真实 journal 读数，测试用桩）。在场时随 ③¼ 落账铸进 BranchStepRecord
   *  的 anchor（铸卡的锚由此真实可校验 —— applyBranchChoice 的 verifyAnchor 对
   *  journalLength+chainTip 强校验）；缺席 / 故障 / 垃圾返回 ⇒ 锚键缺席
   *  （meta 与 W4-0 接线时逐字节同路 —— 零回归红律）。 */
  branchAnchor?: () => { journalLength: number; chainTip: string } | null;
  /** W5-5（缝3）：steer(k) 换支偏置端口 —— runPilotLoop 从在役 steer 会话取走
   *  的换支重放步进面（W8-B4 破环后为结构端口 PilotSteerBiasStepper —— 真身
   *  由会话铸造侧实现，结构兼容）：在场时 ③¼ 岔路账评分上下文经 withSteerBias
   *  铸入 preferredActionKeys（改选偏置只改选择不改预测），每步决策既定即 step()
   *  扣重放预算（超支 ⇒ null 无偏置原路继续 —— 诚实终止）。缺席 ⇒ 逐字节
   *  旧路径（零回归红律）。 */
  steerBias?: PilotSteerBiasStepper;
  /**
   * ΠΑΝ-56（宏执行入宪）：宏步词面预扫描端口 —— 决策侧（④ 宪法裁决相位）对
   * recall_skill / macro 动作解析宏链、拼出全部步骤的词面扫描串。在场且非空 ⇒
   * 宪法以「动作 + payload.macroStepScan（词面串）」判决：律③ 文本扫描律照旧
   * 全功率扫该串 —— 危险词命中 ⇒ destructive ⇒ 硬法恒审批（与直接点击的
   * label 扫描同律同档，宏序列不再以 benign 身份绕宪）。端口缺席 / 返回空 ⇒
   * 判决与接线前逐字节一致（gym 实验室不经 buildAutonomyStack ⇒ 确定性不变）。
   * 端口自身异常 ⇒ 吞掉按缺席处理（旁路义务：预扫描绝不炸环）。
   */
  macroRiskScan?: (
    action: PolicyAction,
    ctx: { goalText: string },
  ) => string | null;
  /**
   * 终局同帧复核：success_criteria 是任务完成时会原样出现在屏幕上的终局条件，不是
   * 历史里程碑。正反判据共享一次当帧全量 OCR；肯定条件只在新鲜帧证真时保留
   * met，缺席/不可读时撤回为 unverified（不伪造 violated）。端口缺席时肯定面
   * 仍走 execute 通道，保留 gym/离线注入的既有契约。
   */
  criteriaRecheck?: () => Promise<string | null>;
  /**
   * ΠΑΝ-61（否定判据·瞬态逃逸）：⑧′ 同帧复核端口的兼容别名，语义与
   * criteriaRecheck 一致。在场 ⇒ 每次复核强采当帧全量 OCR 语料（未截断的词面
   * 全文），不再透支环顶 textDigest。返回 null / 抛异常 ⇒ 诚实缺席、两极性均零
   * 证据，绝不回退动作前旧帧。只有端口整体缺席且本步无视觉影响时，兼容路径才
   * 可沿用旧 digest。生产栈缺省接线函数型端口，因此生产重采失败永不 fallback。
   */
  negativeRecheck?: () => Promise<string | null>;
  /**
   * ΠΑΝ-60（多 pilot 隔离）：本 run 的 pilot 域键（非空字符串；缺席 ⇒ 共享缺省
   * 域 ''）。模块级持有者（在役 steer 会话 / 岔路卡 / 世界模型接线 / 探索账本）
   * 按 pilotId 分域持有：并发 pilot 互不覆盖；缺席时全部回落共享域 —— 单 pilot
   * 语义与接线前逐字节一致（零回归红律）。
   */
  pilotId?: string;
  /** steer 会话/岔路卡的独立主权域；缺席时沿用 pilotId，避免改变语义更新路由。 */
  steerPilotId?: string;
  /** 外部任务语义更新入口；缺席即零更新。 */
  semanticUpdates?: SemanticUpdatePort;
  /** Frontier 语义更新批仲裁；缺省关，开启后整批预检冲突并 fail-closed。 */
  semanticUpdateArbitration?: boolean;
  /** 更新落账观察面；返回 false 表示持久化失败，闭环停止派发。 */
  onSemanticUpdate?: (update: TaskSemanticUpdate) => boolean | void;
  /** steer B 应答写回后的即时判据落账；false/抛错表示修订不得宣告成功。 */
  persistSteerAmendment?: () => boolean;
  /** 每轮感知前的宿主恢复端口；成功时强制新鲜感知，失败合成 declare error。缺席保持旧路径。 */
  beforePerceive?: () => Promise<void>;
  /** 宿主/评测方注入的跨组件终局观察；缺席保持旧 OCR 终局契约。 */
  finalStateObserver?: FinalStateObserver;
  /** 可选跨帧证据图；仅写入观察节点，不改变闭环裁决。 */
  evidenceGraph?: EvidenceGraph;
  /** 可选 Evidence Graph 原子快照 store；只保存观察证据，不恢复授权。 */
  evidenceGraphStore?: EvidenceGraphStorePort;
  /** 可选运行结束 Evidence Graph 时间线/因果审计；只读且不改变裁决。 */
  evidenceGraphAudit?: boolean;
  /** 证据图表面身份供给；缺席回落主屏，故障按主屏降级且不改变闭环裁决。 */
  evidenceSurface?: () => string | null;
  /** Recovery gate 使用的可信 canonical surface；缺席时由栈默认 host:0。 */
  recoverySurface?: () => string | null;
  /** 可选预测规划 sidecar；仅重排策略多候选，故障回退原动作。 */
  predictivePlanner?: PredictivePlannerPort;
  /** 可选 anticipatory policy tree；显式注入优先。 */
  anticipatoryPolicyTree?: AnticipatoryPolicyTreePort;
  /** 可选宿主托管的 copy-on-write 影子执行；缺席保持普通执行。 */
  speculativeExecution?: SpeculativeExecutionPort;
  /** Optional write-ahead reservation owned by the tool wrapper under its run lease. */
  reserveSpeculativePublication?: () => boolean;
  /** 可选 digest-only live head，供影子分支在轻微帧漂移后执行验证重放。 */
  validatedReplayHead?: () => ValidatedReplayHead | null;
  /** 可选预测残差槽；仅把模型支持的预测转为下一趟主动观察优先级。 */
  predictiveResidualState?: PredictiveResidualState;
  /** 可选预测结果账本；仅对账真实派发与下一帧，不改变动作或完成裁决。 */
  predictiveOutcome?: PredictiveOutcomePort;
  /** 可选预测校准反馈；仅调节 Planner 世界模型权重，不改变候选集或安全门。 */
  predictiveCalibrationFeedback?: boolean;
  /** 可选原生 typed loop sidecar；只记录相位/预算/不变量，故障不改变闭环。 */
  nativeLoop?: NativeLoopPort;
  /** 可选验证器 ensemble；开启后可信过程失败是否决终局通过的安全门。 */
  verifierEnsemble?: VerifierEnsemblePort;
  /** 可选长程任务状态账本；只记录约束/判据/动作/终局，不替代目标机或独立终局观察。 */
  taskState?: TaskStateLedgerPort;
  /** 可选 Task State 原子快照 store；只保存观察历史，不恢复授权或完成权。 */
  taskStateStore?: TaskStateStorePort;
  /** 可选 Task State → Evidence Graph 因果投影；只写观察图，不改变裁决。 */
  taskStateEvidence?: TaskStateEvidenceProjectorPort;
  /** 可选证据绑定续载体账本；只维护紧凑进展上下文，不执行动作或改变裁决。 */
  continuationCarriers?: ContinuationCarrierLedgerPort;
  /** 可选确定性续载体压缩完整性闸门；critical 失败在 policy/物理派发前 fail-closed。 */
  continuationCompaction?: ContinuationCompactionGatePort;
  /** 可选确定性 claim 级证据支持闸门；critical 失败在发布 achieved 前 veto。 */
  claimSupportGate?: ClaimSupportGatePort;
  /** 可选宿主显式工作流阶段计划；仅 workflowStages 在场时消费。 */
  workflowStagePlan?: WorkflowStagePlan;
  /** 可选证据绑定工作流阶段账本；只维护阶段依赖与进展，不执行动作或改变裁决。 */
  workflowStages?: WorkflowStageLedgerPort;
  /** 可选事务提交契约账本；只维护秘密安全回执与摘要，不替代安全门或完成 oracle。 */
  commitContracts?: CommitContractLedgerPort;
  /** 可选事务提交契约 Evidence Graph 投影；只写观察节点，不改变动作或完成裁决。 */
  commitContractEvidence?: CommitContractEvidenceProjectorPort;
  /** 可选宿主决策状态源；只为 DSS Ledger 提供 Task Intent/Execution Environment 状态。 */
  decisionStateSource?: DecisionStateSourcePort;
  /** 可选宿主动作 profile 注册器；模型不能自铸 effect/scope。 */
  decisionActionRegistry?: DecisionActionRegistryPort;
  /** 可选决策充分状态账本；只做确定性执行前评估，不替代安全门或完成 oracle。 */
  decisionState?: DecisionStateLedgerPort;
  /** DSS 源状态与动作 identity 共用的宿主可信 session 身份。 */
  decisionStateSessionId?: string;
  /** 可选证据绑定 EODA pending-action 账本；只记录/诊断时序，不替代安全门。 */
  eodaLedger?: EodaLedgerPort;
  /** EODA 启用时必需的宿主可信语义评估器。 */
  eodaAssessor?: EodaAssessmentPort;
  /** 可选宿主可信环境变化源；只提供 E 事件，不执行动作。 */
  eodaChangeSource?: EodaChangeSourcePort;
  /** 可选 EODA 时序策略覆盖。 */
  eodaPolicy?: Partial<EodaTemporalPolicy>;
  /** EODA 事件与 Evidence Graph 共用的宿主可信 session 身份。 */
  eodaSessionId?: string;
  /** 可选共享 EODA runtime adapter；显式注入优先。 */
  eodaRuntime?: EodaRuntime;
  /** 可选观察动作因果/成本账本；只记录观察，不改变动作或裁决。 */
  observationActions?: ObservationActionPort;
  /** 可选观察动作资源预算；只在启用时限制观察动作并升级。 */
  observationBudget?: ObservationBudgetPort;
  /** 可选观察动作 Evidence Graph 投影；只写观察图，不改变裁决。 */
  observationActionEvidence?: ObservationActionEvidenceProjectorPort;
  /** 可选观察动作原子快照 store；只恢复观察历史，不恢复授权或完成权。 */
  observationActionStore?: ObservationActionStorePort;
  /** 可选混合能力路由器；只做确定性选择与安全改写，不执行动作或绕过安全门。 */
  capabilityRouter?: CapabilityRouterPort;
  /** 可选版本化接口仓库；只覆盖能力元数据，不改变端口可用性或安全门。 */
  interfaceRepository?: InterfaceRepositoryPort;
  /** 可选宿主可信 MCP 执行端口；缺席保持 MCP 不可用且零调用。 */
  mcpExecution?: McpExecutionPort;
  /** 可选宿主可信 CLI 执行端口；缺席保持 terminal 不可用且零调用。 */
  cliExecution?: CliExecutionPort;
  /** 能力路由使用的可信浏览器选择驱动在场标记。 */
  webBrowserChoice?: WebBrowserChoicePort;
  /** 能力路由使用的视觉客户端在场标记。 */
  client?: GlmClient;
  /** 跨组件终局观察上限；缺省 5000ms。 */
  finalStateObserverTimeoutMs?: number;
  /** 仅消费通过语义修订新鲜度复核的终局观察；回调异常被吞掉。 */
  onFinalStateObservation?: (observation: FinalStateObservation | undefined) => void;
  /** 宿主教程步骤授权与结算；缺席保持旧派发契约。 */
  tutorialSteps?: TutorialStepPort;
  /** 教程授权与结算上限；缺省 5000ms。 */
  tutorialGateTimeoutMs?: number;
  /** 每步入轨迹后的观察者回调（回调自身异常被吞掉，绝不炸环） */
  onStep?: (step: StepRecord) => void;
  /** 注入睡眠（wait 动作沉降用；缺省真睡 setTimeout） */
  sleep?: (ms: number) => Promise<void>;
  /** 注入时钟（缺省 Date.now） */
  now?: () => number;
}

/** 执行器回报的本地别名（避免重复内联结构） */
type ExecResult = Awaited<ReturnType<AutonomyDeps['execute']>>;
type StepEvidence = Pick<ExecOutcome,
  'observationEvidence' | 'commitEvidence' | 'decisionEvidence' | 'vepEvidence' | 'mcpEvidence' | 'cliEvidence'>;

/**
 * ΑΩ-R13（W6-1 债拆）：相位族控制流方言 —— 'break' 终局熔断收场 / 'continue'
 * 本步作废推进下一轮 / 'proceed' 相位通过继续推进（无载荷相位的返回值）。
 */
type PhaseSignal = 'break' | 'continue' | 'proceed';

/**
 * ΑΩ-R13（W6-1 债拆）：带载荷相位的结果方言 —— proceed 携带载荷（相位间数据
 * 显式传递，不经闭包暗道），break/continue 同 PhaseSignal。
 */
type PhaseOutcome<T> = { flow: 'proceed'; value: T } | { flow: 'break' } | { flow: 'continue' };

/** 终局相集合 —— goal.evaluate() 落入即熔断循环 */
const TERMINAL_PHASES: ReadonlySet<GoalPhase> = new Set<GoalPhase>([
  'achieved', 'failed', 'aborted', 'blocked',
]);

/** 步数上限末级回退（opts.maxSteps → spec.maxSteps → 此值） */
const DEFAULT_MAX_STEPS = 24;

/** wait 动作默认沉降毫秒（opts.settleMs 可覆盖） */
const DEFAULT_SETTLE_MS = 300;

/**
 * 内置极简宪法（deps.constitution 缺省时的全放行铸造器）：
 * 一律放行、零审批；风险档透传校验 —— 合法值原样盖章，缺席或非法一律按 benign。
 * 闭环不因宪法缺席而卡死，宪法上线之日即无缝接管。
 */
const PERMISSIVE_CONSTITUTION: ConstitutionPort = {
  check(action) {
    const tier = action.riskTier;
    return {
      allowed: true,
      riskTier: tier === 'sensitive' || tier === 'destructive' ? tier : 'benign',
      requiresApproval: false,
      reason: '未注入宪法：内置全放行铸造器（benign 盖章）',
    };
  },
};

/** 异常归因为安全字符串（绝不二次抛出） */
function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  try {
    const text = String(err);
    return text === '' ? '未知异常' : text;
  } catch {
    return '未知异常';
  }
}

/** 宪法判决分层的合法性收口：Stub/垃圾判决给出的非三值一律视为缺席（不盖章） */
function validRiskTier(v: unknown): RiskTier | undefined {
  return v === 'benign' || v === 'sensitive' || v === 'destructive' ? v : undefined;
}

/**
 * 动作自报置信（纪元 Η-1 口径，纯函数）：payload.confidence（有限数，夹 [0,1]）优先，
 * 其次 action.utility（policyEngine ② 级点击动作的 utility 即元素置信 —— 既有约定），
 * 双双缺席/非法 ⇒ 0.5 保守中值（不自夸也不自贬）。
 */
function epistemicConfidenceOf(action: PolicyAction): number {
  const payload =
    action && typeof action.payload === 'object' ? (action.payload as Record<string, unknown>) : null;
  const pc = payload ? payload.confidence : undefined;
  if (typeof pc === 'number' && Number.isFinite(pc)) return Math.min(1, Math.max(0, pc));
  const u = action ? action.utility : undefined;
  if (typeof u === 'number' && Number.isFinite(u)) return Math.min(1, Math.max(0, u));
  return 0.5;
}

/** 错误代价档映射（纪元 Η-1）：destructive/sensitive ⇒ high，其余（含垃圾分层）⇒ low */
function epistemicCostOfError(tier: unknown): 'low' | 'high' {
  return tier === 'destructive' || tier === 'sensitive' ? 'high' : 'low';
}

/** 预算余量百分比轨道（纯函数）：used/total 折剩余百分比；非法轨 ⇒ null（不计入） */
function budgetTrackPct(used: number, total: number): number | null {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null;
  return 100 * (1 - used / total);
}

// ─── W1-3 免看门控：常量与纯工具（零副作用、零异常） ───

/** 免看门控缺省汉明容差（与 worldSnapshot.snapshotChanged 缺省 3 同律） */
const GATE_DEFAULT_TOLERANCE = 3;
/** wait 值守缺省轮询间隔毫秒 */
const GATE_DEFAULT_POLL_INTERVAL_MS = 250;
/** wait 值守缺省上限毫秒 */
const GATE_DEFAULT_POLL_MAX_MS = 2_000;
/** 连续跳过缺省上限（到顶强制一次完整感知 —— 终局判据 OCR 的有界保鲜） */
const GATE_DEFAULT_MAX_CONSECUTIVE_SKIPS = 1;
/** 值守探测次数硬顶（时钟故障/零间隔配置下的最后防线，值守绝不失控轮询） */
const GATE_WATCH_PROBE_HARD_CAP = 128;
/** 门控跳过时合成快照的降级记号（旧元素/文本非当刻取证，诚实记账） */
const GATE_SNAPSHOT_DEGRADED_MARKER = 'perception-gate-skipped';
/** 派发前连续不可判/已变化上限：到顶写 error 步，避免零步无限重规划 */
const PRE_DISPATCH_MAX_INVALIDATIONS = 3;
const EXECUTION_FAILURE_RUN_LIMIT = 3;
/** 门控跳过注入的轻量文本观察（规格原文；走 sceneLabel 通道 —— 该字段无判据匹配消费者，绝不污染 textDigest） */
const GATE_OBSERVATION_TEXT = '免看门控：已执行，屏未变';

// ΑΩ-R13（W6-1 债清偿）：原私有 GATE_NIBBLE_POPCOUNT 表与 gateHexHamming 已迁往
// ../dialects/hashing（hammingDistanceHex —— nibble popcount 查表 + null 不可比
// 语义，逐字节同律），本文件不再持本地副本。

/** W1-3：数值卫兵 —— 非有限数取 fallback，否则夹 [min,max]（门控配置的脏值收敛） */
function gateNumIn(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** W1-3：合法滚动方向集（与 runtime.createExecute 的 scroll 方向白名单同律；方向缺席按 down 仍会滚动） */
const GATE_SCROLL_DIRECTIONS: ReadonlySet<string> = new Set(['up', 'down', 'left', 'right']);

/**
 * W3-7：escalate 动作的理由提取（payload.reason 的防御字符串化；缺席/垃圾 ⇒ '?'）。
 * 消费面是探索账本的恢复态判据（'no-deterministic-action' = 所有已知路失败）。
 */
function extractEscalateReason(action: PolicyAction): string {
  const p =
    action && typeof action.payload === 'object' ? (action.payload as Record<string, unknown>) : null;
  const r = p ? p.reason : undefined;
  return typeof r === 'string' && r !== '' ? r : '?';
}

/**
 * ΝΩ-11（岔路账接候选）：decision.candidates 的防御读取 —— ΝΩ-10 工单在
 * PolicyDecision 上铸 candidates 字段（Top-K 候选），本侧按「字段在场则用、
 * 缺席回 [action]」编码（两工单独立合流，谁先在场谁生效）：合法非空
 * PolicyAction 数组 ⇒ 过滤出 kind 在场的动作原样入账（岔路卡多支候选，
 * 不再退化为单支）；缺席/垃圾/全脏 ⇒ [action]（与旧路径逐字节同律——
 * 零回归红律）。纯函数、绝不抛。
 */
function w4DecisionCandidates(decision: PolicyDecision, action: PolicyAction): PolicyAction[] {
  try {
    const c = (decision && typeof decision === 'object'
      ? (decision as { candidates?: unknown }).candidates
      : undefined);
    if (!Array.isArray(c) || c.length === 0) return [action];
    const valid = c.filter(
      (a): a is PolicyAction =>
        a !== null && typeof a === 'object' &&
        typeof (a as { kind?: unknown }).kind === 'string' && (a as { kind?: unknown }).kind !== '',
    );
    return valid.length > 0 ? valid : [action];
  } catch {
    return [action]; // 防御读取绝不抛（岔路账是旁路簿记）
  }
}

// ─── ΠΑΝ-119（F2-6 移交 · C1-4 中-2）：弹窗确认点击的落点 bounds 校验 ───
//
// 病灶：policyEngine ① 级弹窗优先律在全屏元素里挑 POPUP_CONFIRM_RE 命中者
// （「是/确定/ok/allow…」）—— 判据只看 label 词面，不看落点；主界面上任何
// 确认类按钮（对话气泡的「确定」、工具栏的「OK」）都会以「弹窗确认」身份
// 被点掉。ΠΑΝ-57 接通生产 popups 后该路径在生产可达，误点面从 gym 训练分布
// 变成真实风险（F2-6 报告遗留与移交项）。
//
// 修法（本文件单点）：弹窗确认动作（payload.popup 在场 = ① 级方言标记）在
// 派发前校验落点在弹窗栖息地（popupDetector 几何/语义双通道共同的中央 40%
// 带假设 —— centerRegionNorm(0.4) 的本文件镜像，单源立法在 popupDetector）。
// 落点在带外 / 落点不可解析（center 与 bbox 双缺席）/ 陷阱属性 ⇒ 该点击
// 不可信，降级为 Esc 热键先行关闭（policyEngine ① 级无确认元素臂的同一回退
// 方言）—— 弹窗照常被处置，但绝不派发弹窗外点击。纯函数、绝不抛（故障面
// fail-closed：校验面读不出落点 = 落点不可信 = 不点）。

/** ΠΑΝ-119：弹窗栖息地（归一化域）—— popupDetector centerRegionNorm(0.4) 的
 *  镜像（源常量非导出且彼件非本工单领地；镜像关系由执法测试锁死：改任一侧
 *  而不同步 ⇒ 测试红）。inset = (1 − 0.4)/2 = 0.3。 */
export const POPUP_HABITAT_NORM = Object.freeze({ x0: 0.3, y0: 0.3, x1: 0.7, y1: 0.7 });

/** ΠΑΝ-119：弹窗确认 bounds 闸的回退 Esc 动作（policyEngine ① 级回退臂同方言） */
function pan119EscFallback(popupName: string, reason: string): PolicyAction {
  return {
    kind: 'hotkey',
    payload: { keys: ['esc'] },
    rationale: `弹窗「${popupName}」的确认类点击被拒（${reason}，ΠΑΝ-119 bounds 校验）——回退按 Esc 关闭，绝不派发弹窗外点击`,
    expectedEffect: '弹窗关闭，下一帧快照 popups 为空',
    utility: 0.9,
    riskTier: 'benign',
  };
}

/**
 * ΠΑΝ-119：弹窗确认点击的 bounds 闸（纯函数、绝不抛、fail-closed）。
 * 输入 = policy 决策的 (decision, action)；输出 note === null ⇒ 原动作透传
 * （非弹窗方言 / 落点在栖息地内）；note !== null ⇒ action 已替换为 Esc 回退
 * （落点在带外 / 落点不可解析 / 校验面故障），note 为决策注记（随本步入账）。
 */
export function pan119PopupConfirmBoundsGate(
  action: PolicyAction,
): { action: PolicyAction; note: string | null } {
  try {
    const a = (action ?? {}) as Partial<PolicyAction>;
    if (a.kind !== 'click') return { action, note: null };
    const payload = a.payload && typeof a.payload === 'object' ? (a.payload as Record<string, unknown>) : null;
    const popupName = payload ? payload.popup : undefined;
    if (typeof popupName !== 'string' || popupName === '') return { action, note: null }; // 非弹窗方言：零行为
    const label = typeof (a.target as { label?: unknown } | undefined)?.label === 'string'
      ? (a.target as { label: string }).label
      : '(未名确认钮)';
    // 落点解析：target.center 优先，bbox 中点回退（center/bbox 双缺席 = 不可解析）
    const t = a.target as
      | { center?: { x?: unknown; y?: unknown }; bbox?: { x0?: unknown; y0?: unknown; x1?: unknown; y1?: unknown } }
      | undefined;
    let px: number | undefined;
    let py: number | undefined;
    const c = t?.center;
    if (c && typeof c === 'object' && typeof c.x === 'number' && Number.isFinite(c.x) &&
        typeof c.y === 'number' && Number.isFinite(c.y)) {
      px = c.x; py = c.y;
    } else {
      const b = t?.bbox;
      if (b && typeof b === 'object' && typeof b.x0 === 'number' && Number.isFinite(b.x0) &&
          typeof b.y0 === 'number' && Number.isFinite(b.y0) &&
          typeof b.x1 === 'number' && Number.isFinite(b.x1) &&
          typeof b.y1 === 'number' && Number.isFinite(b.y1)) {
        px = (b.x0 + b.x1) / 2; py = (b.y0 + b.y1) / 2;
      }
    }
    if (px === undefined || py === undefined) {
      return {
        action: pan119EscFallback(popupName, `确认钮「${label}」落点不可解析`),
        note: `ΠΑΝ-119 弹窗确认「${label}」落点不可解析 ⇒ 回退 Esc（fail-closed）`,
      };
    }
    const inHabitat = px >= POPUP_HABITAT_NORM.x0 && px <= POPUP_HABITAT_NORM.x1 &&
      py >= POPUP_HABITAT_NORM.y0 && py <= POPUP_HABITAT_NORM.y1;
    if (inHabitat) return { action, note: null }; // 弹窗内确认钮：照常派发
    return {
      action: pan119EscFallback(popupName, `确认钮「${label}」落点 (${px.toFixed(3)}, ${py.toFixed(3)}) 在弹窗栖息地之外`),
      note: `ΠΑΝ-119 弹窗确认「${label}」落点在弹窗矩形外 ⇒ 回退 Esc，防误点弹窗外`,
    };
  } catch {
    // 校验面故障（陷阱属性等）⇒ fail-closed：落点不可信 = 不点（Esc 回退，
    // 与落点不可解析同律 —— 绝不让一个读不出来的目标成为派发依据）
    return {
      action: pan119EscFallback('(popup)', '校验面故障'),
      note: 'ΠΑΝ-119 弹窗确认 bounds 校验故障 ⇒ 回退 Esc（fail-closed）',
    };
  }
}

/**
 * W1-3：动作的预期视觉效应标注（C1 规格第一项，纯函数、绝不抛）。
 * 从动作种类 × 风险档推导（详见 ExpectedVisualEffect 的 JSDoc）：高风险世界
 * 动作 ⇒ 必变（后果必须目击）；良性有效世界动作 ⇒ 可能变（如 type 后大概率变）；
 * 观察性动作与参数无效不会落地的动作（如无效坐标点击）⇒ 无影响；未知种类 ⇒
 * 必变（保守红律：不确定 ⇒ 必看）。
 * ΠΑΝ-56：recall_skill 自 W4-1 起经宏执行器落地为真实键鼠序列 ⇒ 新档
 * 'macro-impact'（免看门控不可跳过、prophecy 开始铸造 —— 详见类型 JSDoc）。
 */
export function classifyExpectedVisualEffect(action: PolicyAction): ExpectedVisualEffect {
  const a = (action ?? {}) as Partial<PolicyAction>;
  const payload =
    a.payload && typeof a.payload === 'object' ? (a.payload as Record<string, unknown>) : null;
  const center = (a.target as { center?: { x?: unknown; y?: unknown } } | undefined)?.center;
  const hasFiniteCenter =
    center !== null && center !== undefined && typeof center === 'object' &&
    typeof center.x === 'number' && Number.isFinite(center.x) &&
    typeof center.y === 'number' && Number.isFinite(center.y);
  const heavy = a.riskTier === 'sensitive' || a.riskTier === 'destructive';
  switch (a.kind) {
    case 'hover':
    case 'focus': return 'may-change';
    case 'click':
    case 'drag':
      // 有效落点 ⇒ 世界动作（风险档分档）；无效坐标 ⇒ 执行面不动作 ⇒ 无影响
      return hasFiniteCenter ? (heavy ? 'must-change' : 'may-change') : 'no-impact';
    case 'type': {
      const text = payload ? payload.text : undefined;
      return typeof text === 'string' && text.length > 0
        ? (heavy ? 'must-change' : 'may-change')
        : 'no-impact';
    }
    case 'scroll': {
      // 方向缺席/非字符串 ⇒ runtime 按 down 滚动（仍是世界动作）；字符串非法 ⇒ 不动作
      const dir = payload ? payload.direction : undefined;
      const valid = typeof dir !== 'string' || GATE_SCROLL_DIRECTIONS.has(dir);
      return valid ? (heavy ? 'must-change' : 'may-change') : 'no-impact';
    }
    case 'hotkey': {
      const keys = payload ? payload.keys : undefined;
      const valid =
        Array.isArray(keys) && keys.some(k => typeof k === 'string' && k.trim() !== '');
      return valid ? (heavy ? 'must-change' : 'may-change') : 'no-impact';
    }
    case 'inspect':
    case 'declare':
    case 'ask_vlm':
    case 'zoom_inspect':
    case 'hold_key':
    case 'hold_mouse':
    case 'release_hold':
    case 'release_all_holds':
    case 'input_holds':
    case 'input_hold_audit':
      return 'no-impact'; // 观察性或输入租约状态动作：不要求像素变化
    case 'switch_window': {
      const windowId = payload ? payload.windowId : undefined;
      const valid = isCanonicalNativeWindowId(windowId) &&
        (payload === null || !Object.hasOwn(payload, 'titleKeyword'));
      return valid ? (heavy ? 'must-change' : 'may-change') : 'no-impact';
    }
    case 'recall_skill':
      // ΠΑΝ-56：宏冲击档 —— 召回即经宏执行器落地为逐步键鼠（不再「只报到达」）。
      // 免看门控的 eligibility 只认 'no-impact'（见 recordStep）⇒ 宏后必完整
      // 感知（效果探测）；prophecyMint 只跳过 'no-impact' ⇒ 宏的转移开始入账。
      return 'macro-impact';
    case 'wait':
      return 'may-change'; // 等待的语义就是预期变化 —— dHash 值守轮询覆盖（⑥ 不经 execute）
    default:
      return 'must-change'; // escalate / 未知种类：不确定 ⇒ 必看
  }
}

/**
 * W1-3：门控跳过时的轻量合成快照（纯函数、绝不抛）—— 以最近完整感知快照为
 * 底本透传旧账（屏未变 ⇒ 旧元素/文本账仍真），takenAt 刷新为当刻；degraded
 * 诚实追加 'perception-gate-skipped'（本次元素/文本非当刻取证）；轻量文本观察
 * 走 sceneLabel 通道（该字段无判据匹配消费者 —— textDigest 分毫不动，终局判据
 * OCR 红线不破）。
 */
function synthesizeGateSnapshot(
  base: WorldSnapshot,
  takenAt: number,
  observation: string,
): WorldSnapshot {
  const b = (base ?? {}) as Partial<WorldSnapshot>;
  const degraded = Array.isArray(b.degraded) ? [...b.degraded] : [];
  if (!degraded.includes(GATE_SNAPSHOT_DEGRADED_MARKER)) degraded.push(GATE_SNAPSHOT_DEGRADED_MARKER);
  const prevScene = typeof b.sceneLabel === 'string' ? b.sceneLabel : '';
  return {
    takenAt,
    width: typeof b.width === 'number' && Number.isFinite(b.width) ? b.width : 0,
    height: typeof b.height === 'number' && Number.isFinite(b.height) ? b.height : 0,
    dhash: b.dhash ?? null,
    elements: Array.isArray(b.elements) ? b.elements : [],
    textDigest: typeof b.textDigest === 'string' ? b.textDigest : '',
    popups: Array.isArray(b.popups) ? b.popups : [],
    focusedRegion: b.focusedRegion ?? null,
    sceneLabel: prevScene === '' ? observation : `${prevScene}｜${observation}`,
    degraded,
  };
}

/** 感知/判断等前置阶段异常时合成的占位动作（不入世界，仅入轨迹） */
function syntheticDeclareAction(stage: string): PolicyAction {
  return {
    kind: 'declare',
    rationale: `${stage} 阶段异常，收敛为 error 步`,
    expectedEffect: '不改变世界，仅把异常写进轨迹供审计',
    utility: 0,
    riskTier: 'benign',
  };
}

/**
 * 闭环主脉（内部实现；对外入口是 runAutonomousLoop 的防弹壳）。
 *
 * 循环律（与测试逐一对应）：
 *  ⓪ goal.begin() 开环（begin 异常 ⇒ 记 error 步，环照常进入感知）；
 *  ① 步保险丝：steps ≥ (opts.maxSteps ?? spec.maxSteps ?? 24) ⇒ 强制 aborted 收场；
 *  ①′ 环顶终局相位预判：每轮 perceive 前先 evaluate —— 目标机已终局（预置 blocker
 *     ⇒ blocked、判据已全 met ⇒ achieved 等）即熔断收场，零感知零判断零执行
 *     （纪元 Δ 修律：旧律首次相位判定在 execute 之后，blocked-at-begin 仍执行一个
 *     真动作）；
 *  ①″ W1-3 免看门控（C1 Act-Expectation 免看门控）：② 感知前的免看裁决 ——
 *     上步动作属「预期无影响 × 申报 benign × 宪法盖章 benign」最窄类（或 benign
 *     wait 值守）且弹窗活跃标志不在场时，先经注入的本地帧哈希端口比对前后屏
 *     dHash：未变 ⇒ 跳过重型感知（VLM/OCR），以携带轻量文本观察「已执行，屏
 *     未变」的合成快照推进循环；变化超阈值 ⇒ 唤醒完整感知；wait 步由 dHash
 *     循环值守（间隔 × 上限）。安全红线：门控只允许跳过「确认型」感知，五重
 *     与门缺一即照旧感知（详见 ② 处注释）；端口缺席 ⇒ 整体降级（逐字节旧路径）；
 *  ② perceive() 感知 —— 异常 ⇒ 合成 declare 动作记 error 步并推进目标机评估；
 *     感知成功 ⇒ 先结算上一动作的预言（新屏型指纹即 actualType —— D-7 预测编码
 *     回路的 pendingTransition 同律：下一轮到达场景结算上一动作的转移；取不到
 *     真实指纹 ⇒ 引擎内挂起 60s 后诚实作废，绝不伪造 actualType；结算注记回写
 *     预言归属步的 journal —— 纪元 Ε 纯审计旁路，绝不炸环绝不改判据）；
 *  ③ 组装 PolicyContext（history 逐步步累积；budgetRemaining 由 spec 与已耗步/毫秒推算）
 *     → policy.decide —— 异常或缺 action ⇒ error 步收敛；
 *  ③″ W3-7 探索拦截（R2 探索前沿策略）：decide 给出 escalate（所有已知路失败
 *     的恢复分支）且 deps.exploration 端口点亮（enabled === true）时，问一次
 *     探索账本（区域×模态×策略 UCB 择路）—— 有建议 ⇒ 用探索动作替换本步
 *     （照旧走 ③′ 闸门与 ④ 宪法全流程），无建议/常态/故障 ⇒ escalate 原路径
 *     逐字节不变；世界动作落账时经端口 observe 回报探索账（Beta 计数）；端口
 *     缺席 ⇒ 两段零执行（逐字节旧路径 —— 开关默认 off）；
 *  ③′ 认识论闸门（纪元 Η-1，仅 deps.epistemicGate 在场时执行）：adviseAction 四维
 *     裁决（代价档按 riskTier 映射 / 置信取动作自报 / 云脑在否 / 预算余量换算）——
 *     ask_human 且过红律 ⇒ escalated 终局（escalateReason='epistemic-gate'）；abort
 *     且过红律 ⇒ aborted 终局；ask_vlm/proceed（及红律收窄降级者）⇒ 步注记放行；
 *     纪元 Ι：deps.selfModel 给出非 null 建议时置信源换为经验校准置信
 *     （注记/理由带 source:'self-model'），缺席/null ⇒ 自报链逐字节旧路径；
 *  ④ constitution.check(action, { goalText, consecutiveNoEffect, stepsTaken }) ——
 *     allowed=false ⇒ escalated 终局（escalateReason='constitution-veto'，终局相取
 *     goal.evaluate()，summary 写明宪法理由，被否决动作不入轨迹不执行）；
 *     requiresApproval ⇒ escalated 终局（escalateReason='approval-required'）；
 *  ⑤ 动作 kind='escalate' ⇒ 记 no_effect 升级步后 escalated 终局（不执行）；
 *  ⑥ 动作 kind='wait' ⇒ sleep(opts.settleMs ?? 300) 沉降后记 no_effect 步继续（不执行）；
 *  ⑥′ 预言铸造（纪元 Ε，仅 deps.prophecy 在场时执行）：execute 之前按（当前屏型
 *     指纹 × 动作键）铸预言 —— 盲屏（无 dhash）不铸；ΝΩ-11：预期零视觉影响的
 *     动作（W1-3 classifyExpectedVisualEffect 判 no-impact——inspect/declare/
 *     ask_vlm/recall_skill 及参数无效不落地者）不铸（自环转移污染 predict 首名）；
 *     预言归属即将入账的这一步；
 *  ⑦ execute(action) —— 异常或缺 outcome ⇒ error 步收敛；正常则 StepRecord 入轨迹
 *     （effectiveRiskTier = 宪法判决分层盖章，垃圾判决值视为缺席）；
 *  ⑧ criteriaEvidence 逐条 goal.recordCriterion（回填异常吞掉）；
 *  ⑧′ W8-B4 判据同帧复核：正反判据共享一次当帧全量 OCR —— 肯定命中保留 met、
 *     缺席撤回旧 met；否定命中（精确∪fuzzy）⇒ violated（failed 终局）、全文在场
 *     未命中 ⇒ met、OCR 缺席 ⇒ 零证据（诚实降级，否定判据不自动为真）；
 *  ⑨ goal.tick() → goal.evaluate()：achieved/failed/aborted/blocked 任一终局相即熔断；
 *  ⑨′ p-周期震荡升级（oscillationTracker 入环）：仅对 progress 步的感知帧指纹喂观测
 *     （per-run 键 'autonomy:<pilotId>'，环起/环终复位，minPeriod=2 只检多态往返）——
 *     命中 p≥2 周期（A→B→A→B 等 3 完整周期）⇒ escalated 终局（escalateReason='oscillation'），
 *     专治宪法卡死律（consecutiveNoEffect 被 progress 重置）与 detectStagnation（被交织
 *     打断）的双盲区；死亡世界全 no_effect 步与单态 p=1 停滞均不入环/不抢判（仍归 ④
 *     卡死律，B6 逐字节不变）；挂在 ⑨ 之后 ⇒ 达成步先成功收场不误升级；观测故障吞掉绝不炸环；
 *  ⑩ 每步入轨迹即触发 onStep（回调异常吞掉）。
 * 任何依赖异常都不炸环；所有时间取注入时钟。
 * ΑΩ-R13（W6-1 债清偿）：循环律 ⓪-⑩ 已拆为环前具名相位函数族（fuseGuard /
 * preVerdict / perceptionGate / perceiveAndSettle / steerDriftCheck / policyDecide /
 * explorationIntercept / branchLedgerStep / epistemicGate / constitutionVerdict /
 * escalateAndWait / prophecyMint / executeStep / criteriaRecord /
 * criteriaReview / finalEvaluation / oscillationGuard），while 循环只剩相位编排；
 * 闭包状态保留在 driveLoop 内，相位间数据经参数/载荷显式传递 —— 纯结构重构，行为逐字节不变。
 */
async function driveLoop(
  deps: AutonomyDeps,
  opts?: {
    maxSteps?: number;
    settleMs?: number;
    initialTrajectory?: readonly StepRecord[];
    initialRecovery?: readonly DurableActionLifecycleRecovery[];
    initialInputHoldRecovery?: readonly InputHoldRecovery[];
    initialSemanticUpdates?: readonly TaskSemanticUpdate[];
    initialSemanticSeenIds?: readonly string[];
    initialTaskState?: TaskStateSnapshot;
    initialObservationActions?: ObservationActionSnapshot;
  },
): Promise<PilotResult> {
  const now = deps.now ?? ((): number => Date.now());
  const sleep = deps.sleep ?? (async (ms: number): Promise<void> => {
    await new Promise<void>(resolve => { setTimeout(resolve, ms); });
  });
  const constitution: ConstitutionPort = deps.constitution ?? PERMISSIVE_CONSTITUTION;
  const started = performance.now();
  const startAt = now();
  setPredictiveResidual(deps.predictiveResidualState, null);
  // ΠΑΝ-60：本 run 的 pilot 域键（deps.pilotId 非空串 ⇒ 定向域；缺席 ⇒ 共享域 ''
  // —— 单 pilot 语义与接线前逐字节一致）
  const pan60PilotKey =
    typeof deps.pilotId === 'string' && deps.pilotId.trim() !== '' ? deps.pilotId : '';
  const steerPilotKey =
    typeof deps.steerPilotId === 'string' && deps.steerPilotId.trim() !== ''
      ? deps.steerPilotId
      : pan60PilotKey;

  // 自主环震荡观测键：命名空间 'autonomy:' 与宿主驱动路径（actionVerifier 用缺省 ''
  // 键）隔离，互不串扰；同 pilotId 同键（与 ΠΑΝ-60 域模型一致）。环起复位 ⇒ 上一 run
  // 的尾帧绝不混入本 run（B5 同向导连跑两次各自独立计数）；环终再复位释放 LRU 槽。
  const oscillationKey = `autonomy:${pan60PilotKey}`;
  try { oscillationTracker.reset(oscillationKey); } catch { /* 复位故障吞掉 —— 观测是旁路，绝不炸环 */ }

  const initialTrajectory = opts?.initialTrajectory;
  const trajectory: StepRecord[] = Array.isArray(initialTrajectory)
    ? [...initialTrajectory]
    : [];
  const initialRecovery = opts?.initialRecovery;
  const recoveryHistory: DurableActionLifecycleRecovery[] = Array.isArray(initialRecovery)
    ? initialRecovery.filter(item => item && item.classification === 'interrupted-post-boundary' && item.dangerous === false)
    : [];
  let pendingRecovery = [...recoveryHistory];
  let recoveryPerceptionAttempts = 0;
  const initialInputHoldRecovery = opts?.initialInputHoldRecovery;
  let pendingInputHoldRecovery: InputHoldRecovery[] = Array.isArray(initialInputHoldRecovery)
    ? initialInputHoldRecovery.filter(item => item && item.classification === 'expiry-unverified')
    : [];
  let inputHoldRecoveryPerceptionAttempts = 0;
  const recoveryContext: PolicyRecoverySummary[] = recoveryHistory.map((item): PolicyRecoverySummary => ({
    lifecycleId: item.lifecycleId,
    runId: item.runId ?? '',
    classification: 'interrupted-post-boundary',
    recommendedAction: 're-perceive-same-surface',
    ...(typeof item.actionKey === 'string' ? { actionKey: item.actionKey } : {}),
    dangerous: false,
    ...(typeof item.surface === 'string' ? { surface: item.surface } : {}),
    firstAt: item.firstAt,
    lastAt: item.lastAt,
  })).filter(item => /^[0-9a-f]{16}$/.test(item.runId));
  let stepIndexBase = 0;
  for (const step of trajectory) {
    if (typeof step?.stepIndex === 'number' && Number.isFinite(step.stepIndex)) {
      stepIndexBase = Math.max(stepIndexBase, Math.floor(step.stepIndex) + 1);
    }
  }
  const criteriaStatus = new Map<number, 'met' | 'violated'>();
  // 显式 CLICK/HOTKEY/TYPE/SCROLL/SELECT/CHOOSE 是历史动作事实：只能由本轮真实派发与对应回执证明，OCR 既不能证真也不能撤回。
  // MCP task evidence 同属独立环境证据，由 verified 回执后的宿主观察端口产生。
  const hotkeyCriteriaMet = new Set<number>();
  const clickCriteriaMet = new Set<number>();
  const typeCriteriaMet = new Set<number>();
  const scrollCriteriaMet = new Set<number>();
  const fileSelectionCriteriaMet = new Set<number>();
  // MCP task evidence is independent environment evidence, not OCR. Preserve it
  // through visual recheck; the final-state observer remains the completion authority.
  const mcpCriteriaEvidence = new Map<number, 'met' | 'violated'>();
  const cliCriteriaEvidence = new Map<number, 'met' | 'violated'>();
  const pendingClickCriteria = new Set<number>();
  let stepsTaken = 0;

  // 目标规格防御式读取：读不到按空目标继续（空判据 ⇒ 目标机永不因判据终局，靠保险丝收）
  let spec: GoalSpec = { goal: '', successCriteria: [] };
  try { spec = deps.goal.spec; } catch { /* 防御：spec 读取失败绝不炸环 */ }
  let criteriaTotal = Array.isArray(spec.successCriteria) ? spec.successCriteria.length : 0;
  let w8CriteriaPairs = buildCriteriaPairs(spec.successCriteria);
  const semanticRevision = (): string | null => {
    try {
      const revision = (deps.goal as GoalStateMachine & { specRevision?: unknown }).specRevision;
      if (typeof revision === 'number' && Number.isFinite(revision)) return `revision:${revision}`;
      return JSON.stringify(deps.goal.spec);
    } catch {
      return null;
    }
  };
  const semanticRevisionChangedSince = (revision: string | null): boolean => {
    if (revision === null) return false;
    const current = semanticRevision();
    return current !== null && current !== revision;
  };
  const taskStateSurface = (): string | null => {
    try { return deps.evidenceSurface?.() ?? null; } catch { return null; }
  };
  const taskStateSessionId = (): string =>
    typeof deps.steerPilotId === 'string' && deps.steerPilotId.trim() !== ''
      ? deps.steerPilotId
      : (deps.pilotId ?? '_anon');
  const taskStateSync = (): void => {
    try {
      deps.taskState?.sync({
        spec,
        progress: deps.goal.progress,
        specRevision: semanticRevision(),
        sessionId: taskStateSessionId(),
        surface: taskStateSurface(),
        at: now(),
      });
    } catch { /* task state is an observation sidecar */ }
    taskStateEvidenceSync();
  };
  const taskStateSnapshot = (): TaskStateSnapshot | undefined => {
    try { return deps.taskState?.snapshot(); } catch { return undefined; }
  };
  const taskStateEvidenceSync = (): void => {
    try {
      if (!deps.taskState || !deps.taskStateEvidence) return;
      deps.taskStateEvidence.project(deps.taskState.snapshot(), { at: now() });
    } catch { /* task-state evidence is an observation sidecar */ }
  };
  const taskStatePending = () => {
    try { return deps.taskState?.pending(); } catch { return undefined; }
  };
  let continuationCompactionFault = false;
  let latestContinuationCompaction: ContinuationCompactionSnapshot | undefined;
  const continuationCompactionSummary = (): ContinuationCompactionSummary | undefined =>
    latestContinuationCompaction?.summary;
  const continuationCarrierSync = (
    extra: Partial<ContinuationCarrierInput> = {},
  ): ContinuationCarrierSnapshot | undefined => {
    try {
      if (!deps.continuationCarriers || !deps.taskState || !deps.evidenceGraph) {
        if (deps.continuationCompaction) continuationCompactionFault = true;
        return undefined;
      }
      if (deps.continuationCompaction === undefined) {
        return deps.continuationCarriers.fold({
          taskState: deps.taskState.snapshot(),
          evidenceGraph: deps.evidenceGraph.snapshot(),
          asOf: now(),
          ...extra,
        }) ?? undefined;
      }
      const before = deps.continuationCarriers.snapshot();
      const taskState = deps.taskState.snapshot();
      const evidenceGraph = deps.evidenceGraph.snapshot();
      const asOf = now();
      const after = deps.continuationCarriers.fold({ taskState, evidenceGraph, asOf, ...extra });
      if (after === null) {
        continuationCompactionFault = true;
        return undefined;
      }
      const audit = deps.continuationCompaction.audit({ before, after, taskState, evidenceGraph, asOf });
      if (!verifyContinuationCompactionSnapshot(audit)) {
        continuationCompactionFault = true;
        latestContinuationCompaction = auditContinuationCompaction({});
        return undefined;
      }
      latestContinuationCompaction = audit;
      return after;
    } catch {
      if (deps.continuationCompaction) {
        continuationCompactionFault = true;
        latestContinuationCompaction = auditContinuationCompaction({});
      }
      return undefined;
    }
  };
  const workflowStageSync = () => {
    try {
      if (!deps.workflowStages || !deps.workflowStagePlan || !deps.taskState || !deps.evidenceGraph) return undefined;
      return foldWorkflowStages(deps.workflowStages, {
        plan: deps.workflowStagePlan,
        taskState: deps.taskState.snapshot(),
        evidenceGraph: deps.evidenceGraph.snapshot(),
        asOf: now(),
      }, deps.evidenceSurface?.() ?? null);
    } catch { return undefined; }
  };
  const observationBudgetSnapshot = (): ObservationBudgetSnapshot | undefined => {
    try { return deps.observationBudget?.snapshot(); } catch { return undefined; }
  };
  const commitContractSummary = (): CommitContractSummary | undefined => {
    try { return deps.commitContracts?.summary() ?? undefined; } catch { return undefined; }
  };
  const decisionStateSessionId = (): string =>
    deps.decisionStateSessionId ?? taskStateSessionId();
  const eodaSessionId = (): string =>
    deps.eodaSessionId ?? taskStateSessionId();
  const eodaSummary = (): EodaSummary | undefined => {
    try { return deps.eodaRuntime?.summary() ?? undefined; } catch { return undefined; }
  };
  let eodaFault = false;
  const recordEodaObservation = async (snapshot: WorldSnapshot): Promise<void> => {
    if (deps.eodaRuntime === undefined) return;
    try {
      const event = deps.eodaRuntime.recordObservation(snapshot);
      if (event === null) { eodaFault = true; return; }
      await deps.eodaRuntime.recordChanges([event.eventId]);
      eodaFault = false;
    } catch { eodaFault = true; }
  };
  const proposeEoda = (action: PolicyAction): boolean => {
    if (deps.eodaRuntime === undefined || !isEodaWorldAction(action)) return true;
    if (eodaFault) return false;
    try { return deps.eodaRuntime.propose(action) !== null; } catch { eodaFault = true; return false; }
  };
  const reconcileEoda = async (action: PolicyAction): Promise<{ ok: boolean; note?: string }> => {
    if (deps.eodaRuntime === undefined || !isEodaWorldAction(action)) return { ok: true };
    if (eodaFault) return { ok: false, note: 'eoda:temporal-source-fault' };
    try {
      const recommendation = await deps.eodaRuntime.reconcile();
      if (recommendation === null) return { ok: false, note: 'eoda:assessment-unavailable' };
      if (recommendation.recommendation !== 'keep') {
        return { ok: false, note: `eoda:${recommendation.recommendation}:${recommendation.reasonCodes.join(',')}` };
      }
      return { ok: true };
    } catch { return { ok: false, note: 'eoda:assessment-fault' }; }
  };
  let lastDecisionState: DecisionStateSnapshot | undefined;
  const decisionStateSync = async (): Promise<DecisionStateSnapshot | undefined> => {
    try {
      if (!deps.decisionState || !deps.decisionStateSource || !deps.evidenceGraph) return undefined;
      const at = now();
      const state = await deadline.observe('decision-state', () => deps.decisionStateSource!.snapshot({
        sessionId: decisionStateSessionId(),
        surface: taskStateSurface(),
        now: at,
      }));
      const evidenceGraph = deps.evidenceGraph.snapshot();
      const snapshot = deps.decisionState.fold({ state, evidenceGraph, asOf: at }) ?? undefined;
      if (snapshot !== undefined) lastDecisionState = snapshot;
      return snapshot;
    } catch { return undefined; }
  };
  let lastCapabilityRoute: CapabilityRouteSummary | undefined;
  let pendingPredictiveResidual: PredictiveResidualRecord | null = null;
  let pendingPredictiveAction: PolicyAction | null = null;
  let pendingPredictiveOutcome: PredictiveOutcomeArmInput | null = null;
  let pendingPredictiveOutcomeAction: PolicyAction | null = null;
  let pendingAnticipatoryPlan: import('./predictivePlanner').PredictivePlannerResult | null = null;
  let pendingAnticipatoryAction: PolicyAction | null = null;
  let speculativePreparation: SpeculativeExecutionPreparation | null = null;
  let unknownPublication = false;
  let unknownFormWrite = false;
  let unknownWorkflowRecovery = false;
  const boundChoice = deps.webBrowserChoice;
  const inspectChoice = boundChoice?.checkChoiceSettlement;
  let verifiedChoice = false;
  let verifiedChoiceRevision: string | null = null;
  let anticipatoryHit: AnticipatoryPolicyTreeHit | null = null;
  const clearAnticipatoryPlan = (invalidate = false): void => {
    if (invalidate) {
      try { deps.anticipatoryPolicyTree?.invalidate('continuation-invalidated'); } catch { /* bounded sidecar */ }
    }
    pendingAnticipatoryPlan = null;
    pendingAnticipatoryAction = null;
  };
  const clearSpeculativeExecution = (discard = true): void => {
    if (speculativePreparation === null) return;
    speculativePreparation = null;
    if (discard) {
      try { deps.speculativeExecution?.discard('autonomy-invalidated'); } catch { /* bounded sidecar */ }
    }
  };
  const armAnticipatoryPlan = (
    plan: import('./predictivePlanner').PredictivePlannerResult | null,
    action: PolicyAction,
    snapshot: WorldSnapshot,
    outcome: StepOutcome,
  ): void => {
    if (!deps.anticipatoryPolicyTree || plan === null || outcome !== 'progress') {
      clearAnticipatoryPlan();
      return;
    }
    try {
      const history = trajectory.map(rec => ({ action: rec.action, outcome: rec.outcome }));
      const armed = deps.anticipatoryPolicyTree.arm({
        plan,
        snapshot,
        spec,
        executedAction: action,
        history,
        now: now(),
      });
      if (!armed) deps.anticipatoryPolicyTree.invalidate('continuation-arm-rejected');
    } catch {
      try { deps.anticipatoryPolicyTree.invalidate('continuation-arm-error'); } catch { /* bounded sidecar */ }
    } finally {
      clearAnticipatoryPlan();
    }
  };
  const predictiveOutcomeFor = (action: PolicyAction): PredictiveOutcomeArmInput | null =>
    pendingPredictiveOutcomeAction === action ? pendingPredictiveOutcome : null;
  const enrichMcpRisk = (action: PolicyAction): PolicyAction => {
    if (action.kind !== 'mcp_invoke' || deps.mcpExecution === undefined) return action;
    const payload = action.payload;
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return action;
    const serverId = payload.serverId;
    const toolId = payload.toolId;
    if (typeof serverId !== 'string' || typeof toolId !== 'string') return action;
    let tool: McpExecutionTool | null;
    try {
      tool = deps.mcpExecution.resolve({ serverId, toolId });
    } catch {
      return action;
    }
    if (tool === null) return action;
    const rank: Record<RiskTier, number> = { benign: 0, sensitive: 1, destructive: 2 };
    const declared: RiskTier = action.riskTier === 'sensitive' || action.riskTier === 'destructive'
      ? action.riskTier
      : action.riskTier === 'benign' ? 'benign' : 'destructive';
    let effective = declared;
    if (rank[tool.riskTier] > rank[effective]) effective = tool.riskTier;
    if (tool.sideEffect && rank[effective] < rank.sensitive) effective = 'sensitive';
    return effective === declared ? action : { ...action, riskTier: effective };
  };
  const enrichCliRisk = (action: PolicyAction): PolicyAction => {
    if (action.kind !== 'cli_invoke' || deps.cliExecution === undefined) return action;
    const payload = action.payload;
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return action;
    const toolId = payload.toolId;
    if (typeof toolId !== 'string') return action;
    let tool: CliExecutionTool | null;
    try {
      tool = deps.cliExecution.resolve({ toolId });
    } catch {
      return action;
    }
    if (tool === null) return action;
    const rank: Record<RiskTier, number> = { benign: 0, sensitive: 1, destructive: 2 };
    const declared: RiskTier = action.riskTier === 'sensitive' || action.riskTier === 'destructive'
      ? action.riskTier
      : action.riskTier === 'benign' ? 'benign' : 'destructive';
    let effective = declared;
    if (rank[tool.riskTier] > rank[effective]) effective = tool.riskTier;
    if (tool.sideEffect && rank[effective] < rank.sensitive) effective = 'sensitive';
    return effective === declared ? action : { ...action, riskTier: effective };
  };
  const capabilityDescriptors = (): CapabilityDescriptor[] => {
    let cliDescription: ReturnType<CliExecutionPort['describe']> = {
      available: false,
      supportedKinds: [],
      toolCount: 0,
      reason: 'no trusted CLI execution port is configured',
    };
    if (deps.cliExecution !== undefined) {
      try { cliDescription = deps.cliExecution.describe(); } catch { /* unavailable */ }
    }
    let mcpDescription: ReturnType<McpExecutionPort['describe']> = {
      available: false,
      supportedKinds: [],
      toolCount: 0,
      reason: 'no trusted MCP execution port is configured',
    };
    if (deps.mcpExecution !== undefined) {
      try { mcpDescription = deps.mcpExecution.describe(); } catch { /* unavailable */ }
    }
    const descriptors: CapabilityDescriptor[] = [
      {
        kind: 'gui', available: true, supportedKinds: ['click', 'type', 'scroll', 'hotkey', 'drag'],
        cost: 0.7, reliability: 0.55, sideEffect: true, verifiable: true,
        reason: 'physical GUI runtime is available',
      },
      {
        kind: 'web-dom', available: deps.webBrowserChoice !== undefined,
        supportedKinds: ['click'], cost: 0.2, reliability: 0.95, sideEffect: true, verifiable: true,
        reason: deps.webBrowserChoice !== undefined ? 'trusted browser choice driver is present' : 'browser choice driver is absent',
      },
      {
        kind: 'file', available: deps.tutorialSteps !== undefined,
        supportedKinds: ['click', 'escalate'], cost: 0.35, reliability: 0.9, sideEffect: true, verifiable: true,
        reason: deps.tutorialSteps !== undefined ? 'host tutorial file binding is present' : 'host tutorial file binding is absent',
      },
      {
        kind: 'skill', available: true, supportedKinds: ['recall_skill'],
        cost: 0.4, reliability: 0.8, sideEffect: true, verifiable: true,
        reason: 'skill macro runtime is available',
      },
      {
        kind: 'vlm', available: deps.client !== undefined, supportedKinds: ['ask_vlm'],
        cost: 0.55, reliability: 0.65, sideEffect: false, verifiable: false,
        reason: deps.client !== undefined ? 'vision client is present' : 'vision client is absent',
      },
      {
        kind: 'office', available: false, supportedKinds: [],
        cost: 0.3, reliability: 0.85, sideEffect: true, verifiable: true,
        reason: 'office parsing and final-state checks are not yet an execution port',
      },
      {
        kind: 'semantic', available: deps.semanticUpdates !== undefined, supportedKinds: [],
        cost: 0.25, reliability: 0.9, sideEffect: false, verifiable: true,
        reason: deps.semanticUpdates !== undefined ? 'semantic update inbox is present' : 'semantic update inbox is absent',
      },
      {
        kind: 'terminal', available: cliDescription.available, supportedKinds: [...cliDescription.supportedKinds],
        cost: 0.15, reliability: 0.9, sideEffect: true, verifiable: true,
        reason: cliDescription.reason,
      },
      {
        kind: 'mcp', available: mcpDescription.available, supportedKinds: [...mcpDescription.supportedKinds],
        cost: 0.2, reliability: 0.9, sideEffect: true, verifiable: true,
        reason: mcpDescription.reason,
      },
      {
        kind: 'api', available: false, supportedKinds: [],
        cost: 0.2, reliability: 0.9, sideEffect: true, verifiable: true,
        reason: 'no trusted API execution port is configured',
      },
    ];
    if (!deps.interfaceRepository) return descriptors;
    try {
      return mergeInterfaceRepositoryDescriptors(descriptors, deps.interfaceRepository.list());
    } catch {
      return descriptors;
    }
  };
  const refreshSpec = (): void => {
    const previousCriteria = spec.successCriteria;
    try { spec = deps.goal.spec; } catch { /* 读取失败保留最后有效规格 */ }
    criteriaTotal = Array.isArray(spec.successCriteria) ? spec.successCriteria.length : 0;
    w8CriteriaPairs = buildCriteriaPairs(spec.successCriteria);
    const retainedActionEvidence = new Set<number>();
    try {
      deps.goal.progress.criteriaStatus.forEach((entry, index) => {
        if (entry.status === 'met' && previousCriteria[index] === spec.successCriteria[index]) {
          retainedActionEvidence.add(index);
        }
      });
    } catch { /* 进度读取故障时保守清空动作证据 */ }
    const retainUnchanged = (evidence: Set<number>): void => {
      for (const index of [...evidence]) {
        if (!retainedActionEvidence.has(index)) evidence.delete(index);
      }
    };
    retainUnchanged(hotkeyCriteriaMet);
    retainUnchanged(clickCriteriaMet);
    retainUnchanged(typeCriteriaMet);
    retainUnchanged(scrollCriteriaMet);
    retainUnchanged(fileSelectionCriteriaMet);
    for (const index of [...mcpCriteriaEvidence.keys()]) {
      if (!retainedActionEvidence.has(index)) mcpCriteriaEvidence.delete(index);
    }
    for (const index of [...cliCriteriaEvidence.keys()]) {
      if (!retainedActionEvidence.has(index)) cliCriteriaEvidence.delete(index);
    }
    criteriaStatus.clear();
    pendingClickCriteria.clear();
    try {
      deps.goal.progress.criteriaStatus.forEach((entry, index) => {
        if (entry.status === 'met' || entry.status === 'violated') criteriaStatus.set(index, entry.status);
      });
    } catch { /* 进度读取故障不改变目标机裁决 */ }
    taskStateSync();
  };
  let observedRevision = semanticRevision();
  // maxSteps 同律防御（与 goalState 构造器「非法 ⇒ 降级 24」一致）：stub 依赖给出
  // NaN/0/非数会把 stepCap 变 NaN（保险丝永不熔断 ⇒ 挂死）或 0（秒中止）
  const specMaxSteps = typeof spec.maxSteps === 'number' && Number.isFinite(spec.maxSteps) && spec.maxSteps >= 1
    ? spec.maxSteps
    : undefined;
  const stepCap = opts?.maxSteps ?? specMaxSteps ?? DEFAULT_MAX_STEPS;
  const timeBudgetMs = typeof spec.timeBudgetSec === 'number' ? spec.timeBudgetSec * 1000 : null;
  // A single budget follows the task through observations, policy and input
  // queues. Logical time can shorten this deadline, never extend it.
  const deadline = new TaskDeadline(timeBudgetMs ?? 300_000, () => Math.max(0, now() - startAt), started);
  const nativeEmit = (event: NativeLoopEvent): void => {
    try { deps.nativeLoop?.dispatch(event); } catch { /* typed loop is an observation sidecar */ }
  };
  const nativeBeginCycle = (): void => {
    try {
      const phase = deps.nativeLoop?.snapshot().phase;
      if (phase !== undefined && phase !== 'idle' && phase !== 'observing' && phase !== 'finished') {
        nativeEmit({ type: 'remember', at: now() });
      }
    } catch { /* typed loop state failures never block the autonomous loop */ }
  };
  if (deps.nativeLoop) {
    try { deps.nativeLoop.reset(); } catch { /* reset is best-effort */ }
    nativeEmit({
      type: 'begin',
      at: startAt,
      maxSteps: stepCap,
      maxMs: timeBudgetMs ?? Number.MAX_SAFE_INTEGER,
    });
  }
  if (deps.verifierEnsemble) {
    try { deps.verifierEnsemble.reset(); } catch { /* reset is best-effort; finalize remains fail-closed */ }
  }
  if (deps.predictiveOutcome) {
    try { deps.predictiveOutcome.reset(); } catch { /* calibration is an observation sidecar */ }
  }
  if (deps.continuationCarriers) {
    try { deps.continuationCarriers.reset(); } catch { /* continuation context is an observation sidecar */ }
  }
  continuationCompactionFault = false;
  latestContinuationCompaction = undefined;
  if (deps.continuationCompaction) {
    try { deps.continuationCompaction.reset(); } catch { /* compaction integrity is an enforcement sidecar */ }
  }
  if (deps.claimSupportGate) {
    try { deps.claimSupportGate.reset(); } catch { /* claim support is an enforcement sidecar */ }
  }
  if (deps.workflowStages) {
    try { deps.workflowStages.reset(); } catch { /* workflow stages are an observation/planning sidecar */ }
  }
  if (deps.commitContracts) {
    try { deps.commitContracts.reset(); } catch { /* commit contracts are an enforcement sidecar */ }
  }
  if (deps.commitContractEvidence) {
    try { deps.commitContractEvidence.reset(); } catch { /* commit evidence projection is an observation sidecar */ }
  }
  if (deps.decisionState) {
    try { deps.decisionState.reset(); } catch { /* decision state is an enforcement sidecar */ }
  }
  if (deps.eodaRuntime) {
    eodaFault = false;
    try { deps.eodaRuntime.reset(); } catch { /* EODA temporal state is an enforcement sidecar */ }
  }
  if (deps.taskState) {
    try {
      try { deps.taskStateEvidence?.reset(); } catch { /* projector reset is best-effort */ }
      deps.taskState.reset();
      deps.taskState.begin({
        spec,
        sessionId: taskStateSessionId(),
        surface: taskStateSurface(),
        at: startAt,
      });
      taskStateSync();
      if (opts?.initialTaskState !== undefined) {
        const restored = deps.taskState.importSnapshot(opts.initialTaskState, {
          expected: {
            sessionId: taskStateSessionId(),
            surface: taskStateSurface(),
            goal: spec.goal,
            successCriteria: spec.successCriteria,
          },
          resumeAt: startAt,
        });
        if (restored.ok) taskStateSync();
      }
    } catch { /* task state is an observation sidecar */ }
  }
  if (deps.observationActions) {
    try { deps.observationActions.reset(); } catch { /* observation ledger is an observation sidecar */ }
    if (opts?.initialObservationActions !== undefined) {
      try { deps.observationActions.importSnapshot(opts.initialObservationActions); } catch { /* observation restore is a sidecar */ }
    }
  }
  if (deps.observationBudget) {
    try { deps.observationBudget.reset(); } catch { /* observation budget is a resource sidecar */ }
  }
  if (deps.observationActionEvidence) {
    try { deps.observationActionEvidence.reset(); } catch { /* observation evidence projection is a sidecar */ }
  }
  const verifierRecord = (report: VerifierReportInput): void => {
    try { deps.verifierEnsemble?.record(report); } catch { /* verification sidecar never blocks execution */ }
  };
  const verifierSurface = (): string | null => {
    try { return deps.evidenceSurface?.() ?? null; } catch { return null; }
  };

  // 纪元 Η（Η-1）认识论闸门解析：deps.epistemicGate 缺席 ⇒ gate === undefined，
  // 主循环内闸门段整体零执行（与纪元 Η 接线前逐字节同路径）
  const gate: EpistemicGateOptions | undefined =
    deps.epistemicGate && typeof deps.epistemicGate === 'object' ? deps.epistemicGate : undefined;
  // 纪元 Ε（预言引擎）解析：deps.prophecy 缺席或双面（mint/settle）不齐 ⇒
  // prophecy === undefined，主循环内铸造/结算两段整体零执行（逐字节旧路径）
  const prophecyRaw = deps.prophecy;
  const prophecy: ProphecyPort | undefined =
    prophecyRaw && typeof prophecyRaw === 'object' &&
    typeof prophecyRaw.mint === 'function' && typeof prophecyRaw.settle === 'function'
      ? prophecyRaw
      : undefined;
  const gateVlmAvailable = (): boolean => {
    if (!gate) return false;
    const v = gate.vlmAvailable;
    if (typeof v === 'function') {
      try { return v() === true; } catch { return false; }
    }
    return v === true;
  };
  /** 红律白名单：blockOnlyTiers 合法三值集合；缺席/空 ⇒ null（全部分层可熔断） */
  const gateBlockTiers: ReadonlySet<RiskTier> | null =
    gate && Array.isArray(gate.blockOnlyTiers) && gate.blockOnlyTiers.length > 0
      ? new Set(gate.blockOnlyTiers.filter(t => t === 'benign' || t === 'sensitive' || t === 'destructive'))
      : null;
  /** 红律置信上限：自报置信仅严格小于此值才可熔断；缺省 +∞（不设限） */
  const gateBlockBelow =
    gate && typeof gate.blockOnlyBelowConfidence === 'number' && Number.isFinite(gate.blockOnlyBelowConfidence)
      ? gate.blockOnlyBelowConfidence
      : Number.POSITIVE_INFINITY;
  /** 闸门预算换算：步数/时间双轨各折剩余百分比取紧者（无轨 ⇒ 100，夹 [0,100]） */
  const gateBudgetPct = (): number => {
    const stepPct = budgetTrackPct(stepsTaken, stepCap);
    const timePct = timeBudgetMs === null ? null : budgetTrackPct(now() - startAt, timeBudgetMs);
    let pct = 100;
    if (stepPct !== null && stepPct < pct) pct = stepPct;
    if (timePct !== null && timePct < pct) pct = timePct;
    return Math.min(100, Math.max(0, pct));
  };

  // W1-3（C1 免看门控）解析：deps.perceptionGate 缺席 ⇒ 全缺省（门控开、仅最窄
  // 类）；{enabled:false} ⇒ 完全关闭（测试总闸）。哈希端口 deps.frameHash 缺席或
  // 非函数 ⇒ frameHashFn === null，② 处门控整体降级为照旧感知（与接线前逐字节
  // 同路径 —— 生产接线前零行为变化，接上线即生效）。全部配置脏值就地收敛。
  const w1GateConfRaw = deps.perceptionGate;
  const w1GateConf =
    w1GateConfRaw && typeof w1GateConfRaw === 'object' ? w1GateConfRaw : null;
  const w1GateEnabled = w1GateConf === null ? true : w1GateConf.enabled !== false;
  const w1GateFrameHash = typeof deps.frameHash === 'function' ? deps.frameHash : null;
  const preDispatchFrameHash =
    typeof deps.preDispatchFrameHash === 'function' ? deps.preDispatchFrameHash : null;
  const executorHasFreshnessBoundary =
    (deps.execute as typeof deps.execute & { dispatchFreshnessBoundary?: boolean })
      .dispatchFreshnessBoundary === true;
  const preDispatchTimeoutMs = typeof deps.preDispatchTimeoutMs === 'number' &&
    Number.isFinite(deps.preDispatchTimeoutMs) && deps.preDispatchTimeoutMs > 0
    ? deps.preDispatchTimeoutMs : 2_000;
  const w1GateTolerance = gateNumIn(
    w1GateConf?.hammingTolerance, 0, 64, GATE_DEFAULT_TOLERANCE);
  const w1GatePollIntervalMs = gateNumIn(
    w1GateConf?.pollIntervalMs, 0, 60_000, GATE_DEFAULT_POLL_INTERVAL_MS);
  const w1GatePollMaxMs = gateNumIn(
    w1GateConf?.pollMaxMs, 0, 600_000, GATE_DEFAULT_POLL_MAX_MS);
  const w1GateMaxConsecutiveSkips = Math.round(gateNumIn(
    w1GateConf?.maxConsecutiveSkips, 0, 1_000, GATE_DEFAULT_MAX_CONSECUTIVE_SKIPS));
  // 值守探测次数上限：上限毫秒 ÷ 间隔 + 1，再夹硬顶 —— 时钟故障/零间隔配置下
  // 值守也绝不失控轮询（有界性不依赖注入时钟的善意）
  const w1GateWatchMaxProbes = Math.min(
    GATE_WATCH_PROBE_HARD_CAP,
    Math.max(1, Math.floor(w1GatePollMaxMs / Math.max(1, w1GatePollIntervalMs)) + 1),
  );

  // W3-7（R2 探索前沿策略）解析：deps.exploration 缺席 / enabled !== true ⇒
  // 端口未点亮（exploration === undefined），③″ 拦截段与观察回报段整体零执行
  //（与接线前逐字节同路径 —— 开关默认 off）。advise/observe 面的运行时防御：
  // 非函数 ⇒ 对应面禁用（结构端口契约的兜底，绝不因桩残缺而炸环）。
  const w3ExploreRaw = deps.exploration;
  const w3Explore =
    w3ExploreRaw && typeof w3ExploreRaw === 'object' && w3ExploreRaw.enabled === true
      ? w3ExploreRaw
      : undefined;
  const w3ExploreAdvise =
    w3Explore !== undefined && typeof w3Explore.advise === 'function' ? w3Explore.advise.bind(w3Explore) : null;
  const w3ExploreObserve =
    w3Explore !== undefined && typeof w3Explore.observe === 'function' ? w3Explore.observe.bind(w3Explore) : null;

  // W4-0（B 接线）解析：steer 端口缺席 / enabled !== true ⇒ w4Steer === null
  //（环内漂移检查整段零执行 —— 逐字节旧路径，零回归红律）；branchLedger 端口
  // 只认结构合法的 record 面（桩残缺 ⇒ 簿记面禁用，绝不炸环）。
  const w4SteerRaw = deps.steer;
  const w4Steer =
    w4SteerRaw && typeof w4SteerRaw === 'object' && w4SteerRaw.enabled === true ? w4SteerRaw : null;
  const w4BranchRaw = deps.branchLedger;
  const w4Branch =
    w4BranchRaw && typeof w4BranchRaw === 'object' && typeof w4BranchRaw.record === 'function'
      ? w4BranchRaw
      : null;
  // W4-0（B）：最近一次认识论闸门的校准熵（steer 会话的即时检查通道 —— 熵超阈
  // 可插队出题；闸门缺席 ⇒ null 只走周期通道）
  let w4LastEntropy: number | null = null;

  // W5-5（缝2/缝3）解析：岔路账支点锚端口与换支偏置端口 —— 结构不合法 ⇒
  // null（对应段零执行，逐字节旧路径）；一切脏值/故障在消费点防御收敛。
  const w5AnchorRaw = deps.branchAnchor;
  const w5AnchorFn = typeof w5AnchorRaw === 'function' ? w5AnchorRaw : null;
  const w5BiasRaw = deps.steerBias;
  const w5Bias =
    w5BiasRaw !== null && typeof w5BiasRaw === 'object' && typeof w5BiasRaw.step === 'function'
      ? w5BiasRaw
      : null;
  /** W5-5（缝2）：支点锚的防御读取（端口缺席/故障/垃圾 ⇒ 空对象 = 锚键缺席） */
  const w5AnchorMeta = (): { journalLength?: number; chainTip?: string } => {
    if (w5AnchorFn === null) return {};
    try {
      const a = w5AnchorFn();
      if (a === null || a === undefined || typeof a !== 'object') return {};
      const r = a as { journalLength?: unknown; chainTip?: unknown };
      const out: { journalLength?: number; chainTip?: string } = {};
      if (typeof r.journalLength === 'number' && Number.isFinite(r.journalLength)) {
        out.journalLength = Math.max(0, Math.floor(r.journalLength));
      }
      if (typeof r.chainTip === 'string' && r.chainTip !== '') out.chainTip = r.chainTip;
      return out;
    } catch {
      return {}; // 端口故障 ⇒ 锚缺席（诚实降级，绝不炸环）
    }
  };

  let lastPhase: GoalPhase = 'planning';
  let lastReason = '';
  let escalated = false;
  let escalateReason: PilotEscalateReason | undefined;
  let summaryCore = '';
  let finalStateObservation: FinalStateObservation | undefined;
  let lastDhash: string | null = null;
  let pendingVlmAdvice: string | null = null;
  let pendingVlmAdviceRevision: string | null = null;
  // 纪元 Ε（预言）状态：armed = 已铸预言待归属（recordStep 落账时捕获）；
  // stepIndex = 预言归属步（结算注记的回写锚点）；success = 归属步执行结局
  // （'progress' ⇒ true —— settle 回灌 observe 的成败口径）。
  let prophecyArmed = false;
  let prophecyStepIndex: number | null = null;
  let prophecyStepSuccess = false;
  // ΤΕΛ-5 D-G21①：铸造号（mint 返回的 prophecyId —— 严格配对的身份源）。mint
  // 捕获、settle 消费：号透传引擎侧 ΠΑΝ-54 严格配对面（号缺席/null = 未铸 ⇒
  // 引擎走 LIFO 兼容面 —— 与旧方言逐字节等价）。
  let prophecyArmedId: number | null = null;
  // W1-3（C1 免看门控）状态：基线快照（最近一次完整感知 —— 弹窗标志与旧元素/
  // 文本的出处）、上步门控语境（null = 世界状态未知或非最窄类 ⇒ 必看）、四本
  // 记账（触发/跳过/唤醒/连续跳过）与待搭车的步注记。
  let lastFullSnapshot: WorldSnapshot | null = null;
  let lastGateEligibility: 'no-impact' | 'wait' | null = null;
  let gateProbes = 0;
  let gateSkips = 0;
  let gateWakes = 0;
  let gateConsecutiveSkips = 0;
  let pendingGateNote: string | null = null;
  let preDispatchInvalidations = 0;
  let pendingFreshnessNote: string | null = null;
  // W3-7（R2 探索前沿策略）记账：本 run 探索建议替代升级步的次数（>0 才追加
  // 总汇报 —— 未触发 ⇒ summary 逐字节不变，零回归红律）
  let w3ExploreSubs = 0;
  // ΠΑΝ-59：构造降级 blocker 清账的一次性闸与总汇报注记（清账发生 ⇒ summary
  // 追加放行留痕；未发生 ⇒ summary 逐字节不变）
  let pan59Cleared = false;
  let pan59Note = '';

  /**
   * W1-3：单次哈希探测（三态）：true = 屏未变（距离 ≤ 容差）、false = 屏已变、
   * null = 不可判（端口缺席/抛异常/垃圾返回/指纹不可比）—— null 一律按「照旧
   * 感知」保守收敛，绝不炸环。
   */
  const gateProbeHash = async (): Promise<boolean | null> => {
    if (w1GateFrameHash === null) return null;
    try {
      const fresh = await deadline.observe('frame', w1GateFrameHash);
      if (typeof fresh !== 'string' || fresh === '') return null;
      const baseline = lastDhash;
      if (typeof baseline !== 'string' || baseline === '') return null;
      const distance = hammingDistanceHex(baseline, fresh); // ΑΩ-R13：方言迁移（原 gateHexHamming）
      if (distance === null) return null;
      return distance <= w1GateTolerance;
    } catch {
      return null; // 端口故障吞掉 —— 门控降级，绝不炸环
    }
  };

  /** 步落账：入轨迹 + 计步 + 通知观察者（观察者异常吞掉）；宪法判决分层可选盖章 */
  const recordStep = (
    action: PolicyAction,
    outcome: StepOutcome,
    snapshotDhash: string | null,
    note?: string,
    effectiveRiskTier?: RiskTier,
    physicalDispatches?: number,
    { observationEvidence, commitEvidence, decisionEvidence, vepEvidence, mcpEvidence, cliEvidence }: StepEvidence = {},
  ): void => {
    // W1-3：免看门控注记搭车 —— 门控裁决发生的那一轮，其首个落账步 journal 留痕
    //（跳过/唤醒都记；无裁决 ⇒ 既有 note 逐字节不变 —— 零回归红律）
    let effNote = note;
    if (pendingGateNote !== null) {
      effNote = effNote !== undefined ? `${effNote}；${pendingGateNote}` : pendingGateNote;
      pendingGateNote = null;
    }
    if (pendingFreshnessNote !== null) {
      effNote = effNote !== undefined ? `${effNote}；${pendingFreshnessNote}` : pendingFreshnessNote;
      pendingFreshnessNote = null;
    }
    const rec: StepRecord = { stepIndex: stepIndexBase + stepsTaken, action, outcome, snapshotDhash, at: now() };
    if (effNote !== undefined) rec.note = effNote;
    if (effectiveRiskTier !== undefined) rec.effectiveRiskTier = effectiveRiskTier;
    if (typeof physicalDispatches === 'number' && Number.isFinite(physicalDispatches)) {
      rec.physicalDispatches = Math.max(0, Math.floor(physicalDispatches));
    }
    if (observationEvidence !== undefined) rec.observationEvidence = { ...observationEvidence };
    if (commitEvidence !== undefined) rec.commitEvidence = structuredClone(commitEvidence);
    if (decisionEvidence !== undefined) rec.decisionEvidence = structuredClone(decisionEvidence);
    if (vepEvidence !== undefined) rec.vepEvidence = structuredClone(vepEvidence);
    if (mcpEvidence !== undefined) rec.mcpEvidence = structuredClone(mcpEvidence);
    if (cliEvidence !== undefined) rec.cliEvidence = structuredClone(cliEvidence);
    trajectory.push(rec);
    try {
      deps.taskState?.recordStep({
        action: rec.action,
        outcome: rec.outcome,
        at: rec.at,
        ...(rec.physicalDispatches !== undefined ? { physicalDispatches: rec.physicalDispatches } : {}),
      });
    } catch { /* task state is an observation sidecar */ }
    taskStateEvidenceSync();
    try {
      deps.observationActions?.record({
        action: rec.action,
        outcome: rec.outcome,
        snapshotDhash: rec.snapshotDhash,
        at: rec.at,
        ...(rec.physicalDispatches !== undefined ? { physicalDispatches: rec.physicalDispatches } : {}),
        ...(rec.observationEvidence !== undefined ? { observationEvidence: rec.observationEvidence } : {}),
      });
    } catch { /* observation ledger is an observation sidecar */ }
    try {
      deps.observationBudget?.record({
        action: rec.action,
        outcome: rec.outcome,
        snapshotDhash: rec.snapshotDhash,
        at: rec.at,
        ...(rec.physicalDispatches !== undefined ? { physicalDispatches: rec.physicalDispatches } : {}),
        ...(rec.observationEvidence !== undefined ? { observationEvidence: rec.observationEvidence } : {}),
      });
    } catch { /* observation budget is a resource sidecar */ }
    // W1-3 免看门控语境记账（单点挂载 —— 一切落账路径共用，纯推导零副作用）：
    // error 步 ⇒ 世界状态未知 ⇒ 下轮必看；wait 步 ⇒ 值守模式（等待的语义就是
    // 预期变化，仅 benign 可入 —— 敏感等待照旧感知）；其余已执行步 ⇒ 唯
    // 「分类无影响 × 申报 benign × 宪法盖章 benign（缺席章按申报）」三元与才入
    // 最窄门控类（may/must-change、sensitive/destructive、被盖章升级者一律必看）。
    lastGateEligibility =
      outcome === 'error'
        ? null
        : action && action.kind === 'wait'
          ? (action.riskTier === 'benign' ? 'wait' : null)
          : action &&
              classifyExpectedVisualEffect(action) === 'no-impact' &&
              action.riskTier === 'benign' &&
              (effectiveRiskTier === undefined || effectiveRiskTier === 'benign')
            ? 'no-impact'
            : null;
    // 纪元 Ε：armed 的预言归属本步（mint 在 execute 前、recordStep 在 execute 后 ——
    // 之间的 recordStep 只会是本动作的结局步，捕获即对号）
    if (prophecyArmed) {
      prophecyArmed = false;
      prophecyStepIndex = rec.stepIndex;
      prophecyStepSuccess = outcome === 'progress';
    }
    // W3-7 探索账回报：世界动作步入账即回报探索账本（每格尝试与成败的 Beta
    // 计数；账本对全动作流记账 —— 策略自选动作同样计入已探索集，不只记探索
    // 建议自己）。视口取最近完整感知快照（量化网格的消费面）。账本故障吞掉
    // —— 绝不炸环。
    if (w3ExploreObserve !== null) {
      try {
        w3ExploreObserve(
          rec.action,
          rec.outcome,
          lastFullSnapshot !== null && typeof lastFullSnapshot.width === 'number'
            ? { width: lastFullSnapshot.width, height: lastFullSnapshot.height }
            : undefined,
        );
      } catch { /* 账本故障吞掉 —— 探索是恢复增益不是依赖 */ }
    }
    stepsTaken++;
    if (deps.onStep) {
      try { deps.onStep(rec); } catch { /* 观察者异常吞掉 —— 闭环不为旁路观察者停摆 */ }
    }
  };

  const finalStateReview = async (allowRevisionRetry = true): Promise<boolean> => {
    if (typeof deps.finalStateObserver !== 'function') return evaluateGoal();
    if (!evaluateGoal()) return false;
    if (lastPhase !== 'achieved') return true;
    finalStateObservation = undefined;
    const revision = semanticRevision();
    let status = 'error';
    let evidence = 'final-state observer threw';
    let observation: FinalStateObservation | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutMs = typeof deps.finalStateObserverTimeoutMs === 'number' &&
        Number.isFinite(deps.finalStateObserverTimeoutMs) &&
        deps.finalStateObserverTimeoutMs > 0 && deps.finalStateObserverTimeoutMs <= 2_147_483_647
        ? deps.finalStateObserverTimeoutMs
        : 5_000;
      observation = await deadline.observe('final-state', () => Promise.race([
        deps.finalStateObserver!({
          goal: spec.goal,
          successCriteria: [...spec.successCriteria],
          specRevision: revision,
          observedAt: now(),
          ...(deps.evidenceSurface ? { surface: deps.evidenceSurface() ?? null } : {}),
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('final-state observer timed out')), timeoutMs);
        }),
      ]));
      if (observation && typeof observation === 'object' &&
          (observation.status === 'pass' || observation.status === 'fail' ||
           observation.status === 'unavailable' || observation.status === 'error')) {
        status = observation.status;
        evidence = typeof observation.evidence === 'string' ? observation.evidence : status;
        const validated = validateFinalStateObservation(observation);
        if (validated === undefined) {
          observation = undefined;
          status = 'error';
          evidence = 'malformed final-state observation';
        } else {
          observation = validated;
        }
      } else {
        observation = undefined;
        status = 'error';
        evidence = 'malformed final-state observation';
      }
    } catch (err) {
      observation = undefined;
      status = 'error';
      evidence = errText(err);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    if (semanticRevisionChangedSince(revision)) {
      try { deps.onFinalStateObservation?.(undefined); } catch { /* 旁路观察故障不改变终局裁决 */ }
      refreshSpec();
      observedRevision = semanticRevision();
      if (allowRevisionRetry) return finalStateReview(false);
      // 重观察期间再次修订时，旧观察不能授权任何新 met。
      for (let index = 0; index < criteriaTotal; index++) {
        try { deps.goal.invalidateCriterion(index); } catch { /* 保守撤回本地状态 */ }
        criteriaStatus.delete(index);
      }
      return false;
    }
    if (deps.verifierEnsemble && observation) {
      try {
        observation = deps.verifierEnsemble.finalize(observation, verifierSurface());
        status = observation.status;
        evidence = typeof observation.evidence === 'string' ? observation.evidence : status;
      } catch {
        observation = { status: 'error', evidence: 'verifier ensemble failed' };
        status = 'error';
        evidence = 'verifier ensemble failed';
      }
    }
    finalStateObservation = observation;
    if (deps.evidenceGraph && observation) {
      try {
        let surface: string | null = null;
        try { surface = deps.evidenceSurface?.() ?? null; } catch { /* 表面身份故障按主屏降级 */ }
        recordFinalStateEvidence(deps.evidenceGraph, observation, {
          sessionId: deps.pilotId ?? '_anon',
          surface,
          at: now(),
          specRevision: revision,
          criteria: spec.successCriteria,
        });
      } catch { /* evidence graph is an observation sidecar; never change final-state verdicts */ }
    }
    if (observation) {
      try { deps.taskState?.recordFinalState(observation); } catch { /* task state is an observation sidecar */ }
      taskStateSync();
      taskStateEvidenceSync();
    }
    try { deps.onFinalStateObservation?.(observation); } catch { /* 旁路观察故障不改变终局裁决 */ }
    if (status === 'pass') return evaluateGoal();
    for (let index = 0; index < criteriaTotal; index++) {
      try { deps.goal.invalidateCriterion(index); } catch { /* 阻塞仍优先于伪达成 */ }
    }
    criteriaStatus.clear();
    hotkeyCriteriaMet.clear();
    clickCriteriaMet.clear();
    typeCriteriaMet.clear();
    scrollCriteriaMet.clear();
    fileSelectionCriteriaMet.clear();
    mcpCriteriaEvidence.clear();
    cliCriteriaEvidence.clear();
    pendingClickCriteria.clear();
    try { deps.goal.addBlocker(`跨组件终局观察未通过（${status}）：${evidence.slice(0, 300)}`); } catch { /* 保守阻塞 */ }
    summaryCore = `跨组件终局观察未通过（${status}）：${evidence.slice(0, 300)}，OCR 判据已撤回`;
    return evaluateGoal();
  };

  /** 相位刷新：返回是否落入终局相（evaluate 异常 ⇒ 按非终局继续，靠保险丝兜底） */
  const evaluateGoal = (): boolean => {
    try {
      const ev = deps.goal.evaluate();
      lastPhase = ev.phase;
      lastReason = ev.reason;
      return TERMINAL_PHASES.has(ev.phase);
    } catch {
      return false;
    }
  };

  /** 推进目标机（tick 异常吞掉）并刷新相位 */
  const advanceGoal = (): boolean => {
    try { deps.goal.tick(); } catch { /* tick 异常吞掉 */ }
    return evaluateGoal();
  };

  // ⓪ 开环：目标机就位（异常 ⇒ error 步入账，环照常进入感知）
  try { deps.goal.begin(); } catch (err) {
    recordStep(syntheticDeclareAction('begin'), 'error', null, `begin: ${errText(err)}`);
  }
  // 显式动作判据是本次事实：续跑档案中的旧 met 不能替代本轮真实派发回执。
  for (const pair of w8CriteriaPairs) {
    if (!isBrowserCriterion(pair.text) && !selectionCriterion(pair.text) && !isClickCriterion(pair.text) && !isHotkeyCriterion(pair.text) && !isTypeCriterion(pair.text) &&
        !isFileSelectionCriterion(pair.text)) continue;
    try { deps.goal.invalidateCriterion(pair.index); } catch { /* 撤回异常吞掉 */ }
    criteriaStatus.delete(pair.index);
  }

  // W4-0（B 接线）：活意图漂移会话铸造 —— 仅 steer 端口点亮时（goal 在环内才出生，
  // 铸造点只能在 driveLoop）。指纹源 = 最近完整感知快照的 textDigest + sceneLabel
  // 拼接（会话实现侧的既定方言）；会话铸造防御式（goal 垃圾 ⇒ 永不出题的空转
  // 会话）。会话登记进模块持有者（跨环存续到下一环替换 —— 出题升级后用户的
  // 单字符应答经 steer_answer 对同一会话结算，环终清账会把升级提问变成死信）。
  // W8-B4（破环）：会话工厂经晚绑定注册器喂入（tools 侧装配时注册）；未注册 ⇒
  // 会话缺席（漂移检查整段零执行 —— 与端口缺席同降级，绝不炸环绝不伪造会话）。
  let w4SteerSession: PilotSteerSession | null = null;
  if (w8SteerFactory.factory !== null) {
    try {
      const conf: Partial<SteerWireOptions> = w4Steer ?? {};
      w4SteerSession = w8SteerFactory.factory({
        goal: deps.goal,
        screenText: (): string | null => {
          const s = lastFullSnapshot;
          if (s === null || typeof s !== 'object') return null;
          const t = typeof s.textDigest === 'string' ? s.textDigest : '';
          const l = typeof s.sceneLabel === 'string' ? s.sceneLabel : '';
          const joined = `${t} ${l}`.trim();
          return joined !== '' ? joined : null;
        },
        ...(typeof conf.diagnosisNote === 'function' ? { diagnosisNote: conf.diagnosisNote } : {}),
        ...(typeof deps.persistSteerAmendment === 'function'
          ? { persistAmendment: deps.persistSteerAmendment }
          : {}),
        ...(typeof conf.driftThreshold === 'number' && Number.isFinite(conf.driftThreshold)
          ? { driftThreshold: conf.driftThreshold }
          : {}),
        ...(typeof conf.throttleSteps === 'number' && Number.isFinite(conf.throttleSteps)
          ? { throttleSteps: conf.throttleSteps }
          : {}),
      });
    } catch {
      w4SteerSession = null; // 铸造故障吞掉 —— 漂移检查是旁路，绝不炸环
    }
    if (w4SteerSession !== null) {
      // ΠΑΝ-60：per-pilot 域登记（并发 pilot 互不覆盖；共享域 '' 即旧单注册位）
      w4ActiveSteerByPilot.set(steerPilotKey, w4SteerSession);
      w4TouchPilotDomain(steerPilotKey);
    }
  }

  const semanticUpdateHistory: TaskSemanticUpdate[] = [];
  const seenSemanticUpdateIds = new Set<string>();
  const seenSemanticUpdateDigests = new Map<string, string>();
  let latestSemanticUpdateArbitration: SemanticUpdateArbitrationSummary | undefined;
  for (const value of opts?.initialSemanticSeenIds ?? []) {
    if (typeof value !== 'string') continue;
    const id = value.trim();
    if (id === '' || id.length > 128 || seenSemanticUpdateIds.size >= 4_096) continue;
    seenSemanticUpdateIds.add(id);
  }
  for (const raw of opts?.initialSemanticUpdates ?? []) {
    const update = normalizeTaskSemanticUpdate(raw);
    if (update === null || semanticUpdateHistory.some(existing => existing.id === update.id)) continue;
    seenSemanticUpdateIds.add(update.id);
    seenSemanticUpdateDigests.set(update.id, digestSemanticUpdate(update));
    semanticUpdateHistory.push(update);
    if (semanticUpdateHistory.length > 16) semanticUpdateHistory.shift();
  }
  const consumeSemanticUpdates = async (): Promise<'proceed' | 'continue' | 'break'> => {
    const stopForChannelFailure = (): 'break' => {
      lastPhase = 'blocked';
      deps.goal.addBlocker('外部语义更新通道不可判，已停止派发');
      summaryCore = '外部语义更新通道不可判，停止派发';
      return 'break';
    };
    const stopForAcknowledgementFailure = (update: TaskSemanticUpdate): 'break' => {
      lastPhase = 'blocked';
      deps.goal.addBlocker(`外部语义更新 ${update.source}:${update.id} 去重确认失败`);
      summaryCore = `外部语义更新 ${update.source}:${update.id} 去重确认失败，停止派发`;
      return 'break';
    };
    const source = deps.semanticUpdates;
    const acknowledge = async (update: TaskSemanticUpdate): Promise<'break' | null> => {
      try {
        await source?.acknowledge?.(update, deps.pilotId);
        return null;
      } catch {
        return stopForAcknowledgementFailure(update);
      }
    };
    let drained: unknown[];
    try {
      drained = source && typeof source.drain === 'function'
        ? source.replayableDrain === true
          ? await deadline.observe('semantic-pull', () => source.drain(deps.pilotId))
          : await source.drain(deps.pilotId)
        : [];
    } catch {
      return stopForChannelFailure();
    }
    if (!Array.isArray(drained)) return stopForChannelFailure();
    if (drained.length === 0) return 'proceed';
    if (deps.semanticUpdateArbitration === true) {
      const plan = arbitrateSemanticUpdateBatch({
        goal: spec.goal,
        successCriteria: spec.successCriteria,
        updates: drained,
        seenIds: seenSemanticUpdateIds,
        seenUpdates: semanticUpdateHistory,
        seenDigests: seenSemanticUpdateDigests,
      });
      latestSemanticUpdateArbitration = plan.summary;
      if (!plan.ok) {
        const detail = plan.summary.reasonCodes.join(',') || 'invalid-batch';
        lastPhase = 'blocked';
        deps.goal.addBlocker(`外部语义更新批仲裁失败：${detail}，已停止派发`);
        summaryCore = `外部语义更新批仲裁失败：${detail}，停止派发`;
        return 'break';
      }
      let arbitratedApplied = false;
      for (const update of plan.apply) {
        if (deps.goal.applyCriteriaUpdate(update.amendments ?? [], update.invalidate ?? []) !== true) {
          lastPhase = 'blocked';
          deps.goal.addBlocker('外部语义更新批仲裁后应用失败，已停止派发');
          summaryCore = '外部语义更新批仲裁后应用失败，停止派发';
          return 'break';
        }
        try { deps.taskState?.applySemanticUpdate(update); } catch { /* task state is an observation sidecar */ }
        taskStateEvidenceSync();
        semanticUpdateHistory.push(update);
        if (semanticUpdateHistory.length > 16) semanticUpdateHistory.shift();
        pendingVlmAdvice = null;
        pendingVlmAdviceRevision = null;
        try {
          if (deps.onSemanticUpdate?.(update) === false) {
            lastPhase = 'blocked';
            deps.goal.addBlocker(`外部语义更新 ${update.source}:${update.id} 持久化失败`);
            summaryCore = `外部语义更新 ${update.source}:${update.id} 持久化失败，停止派发`;
            return 'break';
          }
        } catch {
          lastPhase = 'blocked';
          deps.goal.addBlocker(`外部语义更新 ${update.source}:${update.id} 落账异常`);
          summaryCore = `外部语义更新 ${update.source}:${update.id} 落账异常，停止派发`;
          return 'break';
        }
        seenSemanticUpdateIds.add(update.id);
        seenSemanticUpdateDigests.set(update.id, digestSemanticUpdate(update));
        refreshSpec();
        observedRevision = semanticRevision();
        const stopped = await acknowledge(update);
        if (stopped !== null) return stopped;
        arbitratedApplied = true;
      }
      for (const update of plan.acknowledge) {
        const stopped = await acknowledge(update);
        if (stopped !== null) return stopped;
        seenSemanticUpdateIds.add(update.id);
        seenSemanticUpdateDigests.set(update.id, digestSemanticUpdate(update));
      }
      return arbitratedApplied ? 'continue' : 'proceed';
    }
    let applied = false;
    for (const raw of drained) {
      const update = normalizeTaskSemanticUpdate(raw);
      if (update === null || seenSemanticUpdateIds.has(update.id)) continue;
      seenSemanticUpdateIds.add(update.id);
      if (update.goal !== spec.goal) continue;
      if (deps.goal.applyCriteriaUpdate(update.amendments ?? [], update.invalidate ?? []) !== true) {
        const stopped = await acknowledge(update);
        if (stopped !== null) return stopped;
        continue;
      }
      try { deps.taskState?.applySemanticUpdate(update); } catch { /* task state is an observation sidecar */ }
      taskStateEvidenceSync();
      semanticUpdateHistory.push(update);
      if (semanticUpdateHistory.length > 16) semanticUpdateHistory.shift();
      pendingVlmAdvice = null;
      pendingVlmAdviceRevision = null;
      try {
        if (deps.onSemanticUpdate?.(update) === false) {
          lastPhase = 'blocked';
          deps.goal.addBlocker(`外部语义更新 ${update.source}:${update.id} 持久化失败`);
          summaryCore = `外部语义更新 ${update.source}:${update.id} 持久化失败，停止派发`;
          return 'break';
        }
      } catch {
        lastPhase = 'blocked';
        deps.goal.addBlocker(`外部语义更新 ${update.source}:${update.id} 落账异常`);
        summaryCore = `外部语义更新 ${update.source}:${update.id} 落账异常，停止派发`;
        return 'break';
      }
      refreshSpec();
      observedRevision = semanticRevision();
      const stopped = await acknowledge(update);
      if (stopped !== null) return stopped;
      applied = true;
    }
    return applied ? 'continue' : 'proceed';
  };

  // ─── ΑΩ-R13（W6-1 债清偿）：环体相位函数族 —— 循环律 ⓪-⑩ 各段拆出的具名局部
  // 函数（定义序即执行序）；闭包状态保留在 driveLoop 内就地读写，相位间数据经
  // 参数与 PhaseOutcome 载荷显式传递，返回值只表控制流（true/'break' ⇒ 终局熔断、
  // 'continue' ⇒ 本步作废推进下一轮）。行为与拆解前逐字节一致。 ───

  /**
   * ΑΩ-R13 相位 ①：步数保险丝 —— stepsTaken 到顶即强制 aborted 收场（优先于
   * 一切依赖调用，防依赖失控拖死环）。true ⇒ 熔断收场。
   */
  const fuseGuard = (): boolean => {
    if (stepsTaken >= stepCap) {
      lastPhase = 'aborted';
      summaryCore = `步数保险丝熔断（上限 ${stepCap} 步）`;
      return true;
    }
    return false;
  };

  /**
   * ΑΩ-R13 相位 ①′：环顶终局相位预判（纪元 Δ 修律）—— 每轮 perceive 前先问
   * 目标机，已终局（预置 blocker ⇒ blocked、判据已全 met ⇒ achieved 等）即熔断
   * 收场，零感知零判断零执行。true ⇒ 熔断收场。
   * ΠΑΝ-59（clearBlockers 接线）：零步 blocked 且阻塞全为**构造期降级 blocker**
   * （goal 截断/空判据降级/非法预算等 —— goalState 构造降级律的产物）⇒ 相位
   * 转换处清账重评估：clearConstructionBlockers() 放行后以降级规格继续跑（降级
   * 值本身合法可用 —— 「非法输入值得一次显式驻足」已完成，驻足不该变成 0 步
   * 死循环；autonomy_resume 以同 spec 重铸的断点续跑就此不再上膛自毙）。仅此
   * 窄类放行：运行期 addBlocker 的阻塞**不**清（人工/外因阻塞仍须显式
   * clearBlockers）；目标机无该结构面（旧桩/自定义实现）⇒ 行为与接线前逐字节
   * 一致。每 run 至多清一次（清后如再 blocked ⇒ 照旧熔断）。
   */
  const preVerdict = async (): Promise<boolean> => {
    if (!await finalStateReview()) return false;
    if (lastPhase !== 'blocked' || stepsTaken > 0 || pan59Cleared) return true;
    const g = deps.goal as GoalStateMachine & { clearConstructionBlockers?: () => string[] };
    if (typeof g.clearConstructionBlockers !== 'function') return true;
    let removed: string[] = [];
    try {
      const r = g.clearConstructionBlockers();
      if (Array.isArray(r)) removed = r.filter((x): x is string => typeof x === 'string');
    } catch {
      removed = [];
    }
    if (removed.length === 0) return true; // 全为运行期阻塞 ⇒ 照旧 blocked 熔断
    pan59Cleared = true;
    pan59Note = `ΠΑΝ-59 构造降级阻塞 ${removed.length} 项已清账放行（${removed.join('；')}）`;
    return evaluateGoal(); // 重评估：清账后仍终局（如另被 addBlocker）⇒ 熔断
  };

  /**
   * ΑΩ-R13 相位 ①″：W1-3（C1 Act-Expectation 免看门控）—— ② 感知步之前的免看
   * 裁决：最窄类（无影响 + 双层 benign / benign wait 值守）屏未变 ⇒ 返回合成轻量
   * 快照跳过重型感知；null ⇒ 照旧感知。
   */
  const perceptionGate = async (): Promise<WorldSnapshot | null> => {
    // 门控安全红线（五重与门，缺一即照旧感知 —— 门控决策必须保守，不确定时一律照旧感知）：
    // ① 总闸：perceptionGate.enabled === false ⇒ 完全关闭（测试用）；
    // ② 端口：deps.frameHash 缺席/非函数 ⇒ 门控整体降级（与接线前逐字节同路径）；
    // ③ 基线：首轮完整感知未发生或基线无 dhash 指纹 ⇒ 无可比对 ⇒ 照旧感知；
    // ④ 弹窗：最近完整感知快照 popups 非空（弹窗活跃标志在场）⇒ 禁止门控
    //    —— 弹窗检测输入绝不可跳（宪法的危险词扫描、策略①级弹窗优先都以
    //    完整感知为输入，跳过即致盲）；
    // ⑤ 语境：上步非「无影响 + 双层 benign」最窄类亦非 benign wait（error 步
    //    世界状态未知 ⇒ null），或连续跳过已达上限（终局判据 OCR 的有界保鲜
    //    —— 旧屏账不可无限透支）⇒ 照旧感知。
    // 通过 ⇒ 「无影响」类单探比对、「wait」类循环值守（间隔 × 上限，探测次数
    // 双重有界）比对 dHash 汉明距离；未变 ⇒ 合成轻量快照推进循环 —— 透传旧
    // 元素/文本（屏未变 ⇒ 账仍真）、degraded 诚实记 'perception-gate-skipped'、
    // sceneLabel 注入轻量文本观察「已执行，屏未变」（该字段无判据匹配消费者，
    // 绝不污染 textDigest —— 终局判据 OCR 红线）；变化 ⇒ 唤醒完整感知；任何
    // 端口故障（抛异常/垃圾返回/指纹不可比）一律按「不可判 ⇒ 照旧感知」收敛。
    // 预言结算只发生在真实感知路径（跳过 = 无新屏型证据，预言挂起等下一帧
    // —— 纯旁路语义不变）。
    let snapshot: WorldSnapshot | null = null;
    if (
      w1GateEnabled &&
      w1GateFrameHash !== null &&
      lastFullSnapshot !== null &&
      typeof lastDhash === 'string' && lastDhash !== '' &&
      Array.isArray(lastFullSnapshot.popups) && lastFullSnapshot.popups.length === 0 &&
      lastGateEligibility !== null &&
      gateConsecutiveSkips < w1GateMaxConsecutiveSkips
    ) {
      gateProbes++; // 触发记账：门控裁决程序每运行一次记一笔
      if (lastGateEligibility === 'wait') {
        // 等待/轮询值守（C1 规格第四项）：本地 dHash 循环值守，带间隔与上限 ——
        // 变化超阈值才唤醒完整感知；到顶仍未变 ⇒ 轻量观察推进循环。
        const watchStart = now();
        let woke = false;
        let indecisive = false;
        let probes = 0;
        while (probes < w1GateWatchMaxProbes) {
          const unchanged = await gateProbeHash();
          probes++;
          if (unchanged === null) { indecisive = true; break; }
          if (unchanged === false) { woke = true; break; }
          if (probes >= w1GateWatchMaxProbes) break;
          if (now() - watchStart >= w1GatePollMaxMs) break;
          try { await deadline.observe('frame-wait', () => sleep(Math.min(deadline.remaining(), w1GatePollIntervalMs))); } catch { break; /* 睡眠异常 ⇒ 提前收哨 */ }
        }
        const waitedMs = Math.max(0, now() - watchStart);
        if (woke) {
          gateWakes++;
          pendingGateNote = `免看门控：值守 ${waitedMs}ms 发现屏幕变化，唤醒完整感知（唤醒 ${gateWakes}）`;
        } else if (!indecisive) {
          snapshot = synthesizeGateSnapshot(lastFullSnapshot, now(), `免看门控：已等待 ${waitedMs}ms 屏未变`);
          gateSkips++;
          gateConsecutiveSkips++;
          pendingGateNote =
            `免看门控：已等待 ${waitedMs}ms 屏未变，跳过重型感知（门控跳过 ${gateSkips}/${gateProbes}）`;
        }
      } else {
        // 「无影响 + 低风险」最窄类：单探比对 —— 屏未变才跳，其余一律照旧感知
        const unchanged = await gateProbeHash();
        if (unchanged === true) {
          snapshot = synthesizeGateSnapshot(lastFullSnapshot, now(), GATE_OBSERVATION_TEXT);
          gateSkips++;
          gateConsecutiveSkips++;
          pendingGateNote =
            `免看门控：已执行，屏未变，跳过重型感知（门控跳过 ${gateSkips}/${gateProbes}）`;
        }
      }
    }
    return snapshot;
  };

  /**
   * D-G182 相位 ①‴：每轮感知前恢复宿主指定窗口。成功时旧视觉基线全部失效，
   * 强制下一相位完整感知；失败按前置阶段异常合成 declare error 步，并有界收敛。
   * 端口缺席 ⇒ 零调用、零状态变化，保持旧路径。
   */
  const reviewRecoveryPerception = (snapshot: WorldSnapshot): PhaseSignal => {
    if (pendingRecovery.length === 0) return 'proceed';
    let surface: string | null = null;
    try { surface = deps.recoverySurface?.() ?? deps.evidenceSurface?.() ?? null; } catch { surface = null; }
    const acknowledged = surface !== null
      && pendingRecovery.every(item => item.surface === surface)
      && pendingRecovery.every(item => Number.isSafeInteger(snapshot.takenAt) && snapshot.takenAt >= item.lastAt);
    if (acknowledged) {
      if (deps.evidenceGraph) {
        try {
          const sessionId = deps.pilotId ?? '_anon';
          const observation = deps.evidenceGraph.latest(snapshotEvidenceSubject(sessionId, surface), {
            sessionId, surface, kind: 'observation',
          });
          for (const item of pendingRecovery) {
            recordRecoveryEvidence(deps.evidenceGraph, item, {
              sessionId,
              surface,
              ...(observation ? { observationNodeId: observation.id } : {}),
            });
          }
        } catch { /* recovery evidence is an observation sidecar */ }
      }
      pendingRecovery = [];
      return 'proceed';
    }
    recoveryPerceptionAttempts++;
    if (recoveryPerceptionAttempts >= 3) {
      escalated = true;
      escalateReason = 'recovery-review';
      lastPhase = 'blocked';
      summaryCore = '恢复审查未能在 3 次内获得新鲜同 surface 感知，停止派发并移交人工';
      try { deps.goal.addBlocker(summaryCore); } catch { /* 保守阻塞 */ }
      return 'break';
    }
    return 'continue';
  };

  const reviewInputHoldRecoveryPerception = async (snapshot: WorldSnapshot): Promise<PhaseSignal> => {
    if (pendingInputHoldRecovery.length === 0) return 'proceed';
    let surface: string | null = null;
    try { surface = deps.recoverySurface?.() ?? deps.evidenceSurface?.() ?? null; } catch { surface = null; }
    const decision = await reviewAutonomyInputHoldRecovery({
      pending: pendingInputHoldRecovery,
      getInputHolds: deps.inputHolds?.getInputHolds ?? (async () => { throw new Error('input-hold observation unavailable'); }),
      surface,
      snapshotTakenAt: snapshot.takenAt,
    });
    if (decision.ok) {
      if (deps.evidenceGraph) {
        try {
          const sessionId = deps.pilotId ?? '_anon';
          const observation = deps.evidenceGraph.latest(snapshotEvidenceSubject(sessionId, surface), {
            sessionId,
            surface,
            kind: 'observation',
            now: snapshot.takenAt,
          });
          if (observation) {
            for (const item of pendingInputHoldRecovery) {
              recordInputHoldRecoveryEvidence(deps.evidenceGraph, item, {
                sessionId,
                surface,
                observationNodeId: observation.id,
              });
            }
          }
        } catch { /* input-hold recovery evidence is an observation sidecar */ }
      }
      pendingInputHoldRecovery = [];
      return 'proceed';
    }
    inputHoldRecoveryPerceptionAttempts++;
    if (inputHoldRecoveryPerceptionAttempts >= 3) {
      escalated = true;
      escalateReason = 'recovery-review';
      lastPhase = 'blocked';
      summaryCore = '输入租约恢复审查未能在 3 次内确认物理释放，停止派发并移交人工';
      try { deps.goal.addBlocker(summaryCore); } catch { /* 保守阻塞 */ }
      return 'break';
    }
    return 'continue';
  };

  const ensurePerceptionTarget = async (): Promise<PhaseSignal> => {
    if (typeof deps.beforePerceive !== 'function') return 'proceed';
    try {
      await deadline.observe('before-perceive', () => deps.beforePerceive!());
    } catch (err) {
      pendingVlmAdvice = null;
      pendingVlmAdviceRevision = null;
      lastFullSnapshot = null;
      lastDhash = null;
      lastGateEligibility = null;
      gateConsecutiveSkips = 0;
      deps.causalRun?.interrupt('before-perceive');
      recordStep(syntheticDeclareAction('beforePerceive'), 'error', null, `beforePerceive: ${errText(err)}`);
      if (advanceGoal() || fuseGuard()) return 'break';
      return 'continue';
    }
    pendingVlmAdvice = null;
    pendingVlmAdviceRevision = null;
    lastFullSnapshot = null;
    lastDhash = null;
    lastGateEligibility = null;
    gateConsecutiveSkips = 0;
    return 'proceed';
  };

  /**
   * ΑΩ-R13 相位 ②：重型感知 + 纪元 Ε 预言结算 —— deps.perceive 感知世界（异常 ⇒
   * error 步收敛不炸环）；感知到达即结算上一动作的预言并刷新门控基线快照。
   * 成功 ⇒ proceed（快照经载荷带出）；失败 ⇒ advanceGoal 定 break/continue。
   */
  const perceiveAndSettle = async (): Promise<PhaseOutcome<WorldSnapshot>> => {
    try {
      const snapshot = await deadline.observe('perceive', () => deps.perceive());
      // 纪元 Ε（预言结算）：动作后的第一次感知即「对账时刻」—— 新屏型指纹就是
      // actualType（D-7 pendingTransition 同律）。取不到真实指纹 ⇒ 引擎内挂起
      // （60s 后诚实作废，绝不伪造 actualType）；结算注记回写预言归属步的
      // journal（一行，不扩字段结构）。旁路任何故障吞掉 —— 绝不炸环。
      if (prophecy !== undefined) {
        try {
          const nextType =
            snapshot && typeof snapshot.dhash === 'string' && snapshot.dhash !== ''
              ? snapshot.dhash
              : null;
          const armedId = prophecyArmedId === null ? undefined : prophecyArmedId;
          const settled = prophecy.settle(nextType, prophecyStepIndex === null ? undefined : prophecyStepSuccess, armedId);
          // ΤΕΛ-5 D-G21①：真见证到达即消费铸造号 —— 结算成功或 no-match 都算
          // 一次完整对账，留号重试只会在后续感知重复累计 noMatch 噪声；见证
          // 缺席（nextType null —— 引擎挂起待证）保留号供下一感知重试同号结算。
          if (nextType !== null) prophecyArmedId = null;
          if (settled !== null) {
            const rec = trajectory.length > 0 ? trajectory[trajectory.length - 1] : null;
            if (rec !== null && rec.stepIndex === prophecyStepIndex) {
              const tag = prophecyJournalTag(settled);
              rec.note = rec.note !== undefined ? `${rec.note}；${tag}` : tag;
            }
            prophecyStepIndex = null; // 结算即清（一次性 —— 错号注记只丢不补）
          }
        } catch { /* 预言结算故障吞掉 —— 旁路绝不炸环 */ }
      }
      lastDhash = snapshot && typeof snapshot.dhash === 'string' ? snapshot.dhash : null;
      lastFullSnapshot = snapshot && typeof snapshot === 'object' ? snapshot : null;
      if (deps.predictiveOutcome) {
        try {
          const sessionId = deps.pilotId ?? '_anon';
          const surface = deps.evidenceSurface?.() ?? null;
          let observationNodeId: string | null = null;
          if (deps.evidenceGraph) {
            const observation = deps.evidenceGraph.latest(snapshotEvidenceSubject(sessionId, surface), {
              sessionId,
              surface,
              kind: 'observation',
              now: snapshot.takenAt,
            });
            if (observation && observation.frameId === snapshot.dhash) observationNodeId = observation.id;
          }
          const outcome = deps.predictiveOutcome.settle({
            actualDhash: snapshot.dhash,
            observationNodeId,
            at: snapshot.takenAt,
          });
          if (outcome !== null && deps.evidenceGraph) {
            recordPredictiveOutcomeEvidence(deps.evidenceGraph, outcome, { sessionId, surface, at: snapshot.takenAt });
          }
        } catch { /* forecast reconciliation is an observation sidecar */ }
      }
      taskStateEvidenceSync();
      await recordEodaObservation(snapshot);
      gateConsecutiveSkips = 0; // 完整感知发生 ⇒ 连续跳过保鲜账清零
      return { flow: 'proceed', value: snapshot };
    } catch (err) {
      pendingVlmAdvice = null;
      pendingVlmAdviceRevision = null;
      deps.causalRun?.interrupt('perceive');
      recordStep(syntheticDeclareAction('perceive'), 'error', null, `perceive: ${errText(err)}`);
      return advanceGoal() ? { flow: 'break' } : { flow: 'continue' };
    }
  };

  /**
   * ΑΩ-R13 相位 ③-pre：W4-0（B 接线）活意图漂移检查 —— 每步（stepIndex 周期
   * 通道 + 最近校准熵即时通道）经 steer 会话 maybeCheckAndAsk：出题 ⇒ steer-drift
   * 升级提问终局（沿 ask_human 拦截风格，被拦动作不入轨迹不执行不 tick）；
   * 未超阈/节流中/会话故障 ⇒ false 原路径继续。
   */
  const steerDriftCheck = (): boolean => {
    if (w4Steer === null || w4SteerSession === null) return false;
    let w4Question: PilotSteerChoice | null = null;
    try {
      w4Question = w4SteerSession.maybeCheckAndAsk(stepIndexBase + stepsTaken, w4LastEntropy);
    } catch {
      w4Question = null; // 会话故障吞掉 —— 漂移检查是旁路，绝不炸环
    }
    if (w4Question === null) return false;
    escalated = true;
    escalateReason = 'steer-drift';
    evaluateGoal();
    summaryCore =
      `活意图漂移出题（drift ${w4Question.drift.score}，趋势 ${w4Question.drift.trend}）：` +
      `${w4Question.reason}。请向用户转述三选一（A 继续 / B 改判据：${w4Question.amendment.to} / ` +
      `C 终止）并等待单字符应答，经 steer_answer 结算`;
    return true;
  };

  const proposeTutorialChoice = async (snapshot: WorldSnapshot): Promise<PolicyDecision | null> => {
    const port = deps.tutorialSteps as (TutorialStepPort & Partial<Pick<WebTutorialPort, 'proposeChoice'>>) | undefined;
    let propose: WebTutorialPort['proposeChoice'];
    try {
      propose = port?.proposeChoice;
      if (typeof propose !== 'function') return null;
    } catch {
      return null;
    }
    const timeoutMs = typeof deps.tutorialGateTimeoutMs === 'number' &&
      Number.isFinite(deps.tutorialGateTimeoutMs) && deps.tutorialGateTimeoutMs > 0 && deps.tutorialGateTimeoutMs <= 2_147_483_647
      ? deps.tutorialGateTimeoutMs : 5_000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const raw = await deadline.observe('tutorial-proposal', () => Promise.race([
        propose!.call(port, snapshot),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('tutorial choice proposal timed out')), timeoutMs);
        }),
      ]));
      const choice = normalizeTutorialChoiceProposal(raw);
      if (choice === null) return null;
      const fileUpload = choice.filePath !== undefined;
      return {
        action: {
          kind: 'click',
          target: { ...choice.target, label: choice.label },
          payload: fileUpload
            ? { filePath: choice.filePath }
            : { value: choice.value as string, ...(choice.checked === undefined ? {} : { checked: choice.checked }) },
          rationale: fileUpload
            ? `按 Web 教程精确上传文件字段 ${choice.label}`
            : `按 Web 教程精确设置选择字段 ${choice.label}`,
          expectedEffect: fileUpload ? '浏览器 DOM 文件已复核' : '浏览器 DOM 选择值已复核',
          utility: 0.9,
          riskTier: 'benign',
        },
        uncertain: false,
        degraded: false,
        note: fileUpload ? 'Web 教程当前文件字段提议' : 'Web 教程当前选择字段提议',
      };
    } catch {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  /**
   * ΑΩ-R13 相位 ③：策略决策 —— 组装 PolicyContext（history 逐步累积、预算由
   * spec 与已耗步/毫秒推算）→ policy.decide；异常或缺 action ⇒ error 步收敛。
   */
  const policyDecide = async (
    snapshot: WorldSnapshot,
  ): Promise<PhaseOutcome<{ decision: PolicyDecision; action: PolicyAction }>> => {
    let decision: PolicyDecision;
    try {
      const history = trajectory.map(rec => ({ action: rec.action, outcome: rec.outcome }));
      const adviceRevision = semanticRevision();
      const vlmAdvice = pendingVlmAdvice !== null
        && pendingVlmAdviceRevision !== null
        && pendingVlmAdviceRevision === adviceRevision
        ? pendingVlmAdvice
        : null;
      pendingVlmAdvice = null;
      pendingVlmAdviceRevision = null;
      const pendingTaskState = taskStatePending();
      const pendingContinuation = continuationCarrierSync();
      if (deps.continuationCompaction !== undefined &&
          (continuationCompactionFault || latestContinuationCompaction?.verdict === 'fail')) {
        const detail = latestContinuationCompaction?.diagnostics.map(row => row.code).slice(0, 8).join(',')
          || 'audit-unavailable';
        recordStep(syntheticDeclareAction('continuation-compaction'), 'error', lastDhash,
          `continuation-compaction:${detail}`, undefined, 0);
        escalated = true;
        escalateReason = 'continuation-compaction';
        evaluateGoal();
        summaryCore = `续载体压缩完整性闸门失败：${detail}`;
        return { flow: 'break' };
      }
      const pendingContinuationCompaction = continuationCompactionSummary();
      const pendingObservationBudget = observationBudgetSnapshot();
      const pendingCommitContracts = commitContractSummary();
      const pendingDecisionState = await decisionStateSync();
      const pendingWorkflowStages = workflowStageSync();
      const pendingEoda = eodaSummary();
      const priorAction = history.at(-1)?.action;
      const causalFeedback = priorAction ? deps.causalRun?.feedback(priorAction) : undefined;
      const ctx: PolicyContext = {
        ...(causalFeedback ? { causalFeedback } : {}),
        snapshot,
        spec,
        goal: deps.goal.progress,
        history,
        ...(vlmAdvice !== null ? { vlmAdvice } : {}),
        ...(semanticUpdateHistory.length > 0 ? { semanticUpdates: [...semanticUpdateHistory] } : {}),
        ...(latestSemanticUpdateArbitration !== undefined ? { semanticUpdateArbitration: latestSemanticUpdateArbitration } : {}),
        ...(recoveryContext.length > 0 ? { recovery: recoveryContext.map(item => ({ ...item })) } : {}),
        ...(pendingTaskState !== undefined ? { taskState: pendingTaskState } : {}),
        ...(pendingContinuation !== undefined ? { continuation: pendingContinuation.executionContext } : {}),
        ...(pendingContinuationCompaction !== undefined ? { continuationCompaction: pendingContinuationCompaction } : {}),
        ...(pendingWorkflowStages && {
          workflowStages: pendingWorkflowStages.workflowStages.summary,
          stageContract: pendingWorkflowStages.stageContract,
        }),
        ...(pendingCommitContracts !== undefined ? { commitContracts: pendingCommitContracts } : {}),
        ...(pendingDecisionState !== undefined ? { decisionState: pendingDecisionState.summary } : {}),
        ...(pendingEoda !== undefined ? { eoda: pendingEoda } : {}),
        ...(lastCapabilityRoute !== undefined ? { capabilityRoute: lastCapabilityRoute } : {}),
        ...(pendingObservationBudget !== undefined ? { observationBudget: pendingObservationBudget } : {}),
        budgetRemaining: {
          steps: Math.max(0, stepCap - stepsTaken),
          ms: timeBudgetMs === null ? Number.POSITIVE_INFINITY : timeBudgetMs - (now() - startAt),
        },
        // ΠΑΝ-60：pilot 域键透传（破平带评分上下文据此按域回落世界模型接线）
        ...(pan60PilotKey !== '' ? { pilotId: pan60PilotKey } : {}),
      };
      const recoveryPending = history.length > 0 && !!recoveryDispatch(history[history.length - 1]!.action);
      const tutorialChoice = recoveryPending ? null : await proposeTutorialChoice(snapshot);
      let anticipatoryDecision: PolicyDecision | null = null;
      if (!recoveryPending && tutorialChoice === null && deps.anticipatoryPolicyTree !== undefined) {
        try {
          anticipatoryHit = deps.anticipatoryPolicyTree.consume({
            snapshot,
            spec,
            history,
            now: now(),
          });
          if (anticipatoryHit !== null) {
            anticipatoryDecision = {
              action: anticipatoryHit.action,
              uncertain: false,
              degraded: false,
              note: `Anticipatory Policy Tree hit: age ${anticipatoryHit.ageMs}ms`,
            };
          }
        } catch {
          anticipatoryHit = null;
        }
      }
      decision = tutorialChoice ?? anticipatoryDecision ?? await deadline.observe('policy', () => deps.policy.decide(ctx));
      // A specialized host planner retains its own candidate contract. The
      // ordinary loop plans against this frame, upstream of all dispatch gates.
      if (deps.causalRun && !deps.predictivePlanner && !recoveryPending && !tutorialChoice && !anticipatoryDecision &&
          !deps.tutorialSteps && !deps.browserGoal && !deps.webBrowserChoice && !deps.nativeText &&
          isCausalChoiceAction(decision?.action)) {
        decision = deps.causalRun.choose(ctx, decision, deps.evidenceSurface?.() ?? null, adviceRevision);
      }
    } catch (err) {
      deps.causalRun?.interrupt('policy');
      recordStep(syntheticDeclareAction('policy'), 'error', lastDhash, `policy: ${errText(err)}`);
      return advanceGoal() ? { flow: 'break' } : { flow: 'continue' };
    }
    let action: PolicyAction | null = decision && decision.action ? decision.action : null;
    if (!action) {
      recordStep(syntheticDeclareAction('policy'), 'error', lastDhash, 'policy: decide 返回缺少 action 的决定');
      return advanceGoal() ? { flow: 'break' } : { flow: 'continue' };
    }
    if (deps.predictivePlanner) {
      pendingPredictiveResidual = null;
      pendingPredictiveAction = null;
      pendingPredictiveOutcome = null;
      pendingPredictiveOutcomeAction = null;
      try {
        const listed = Array.isArray(decision.candidates) ? decision.candidates : [];
        const plannerCandidates: PolicyAction[] = [action];
        const seen = new Set<string>([actionSignature(action)]);
        for (const candidate of listed) {
          if (!candidate || typeof candidate.kind !== 'string') continue;
          const signature = actionSignature(candidate);
          if (signature === '' || seen.has(signature)) continue;
          seen.add(signature);
          plannerCandidates.push(candidate);
        }
        if (plannerCandidates.length > 1) {
          const surface = deps.evidenceSurface?.() ?? null;
          const sessionId = deps.pilotId ?? '_anon';
          let calibration: ReturnType<typeof derivePredictiveCalibrationFeedback> | undefined;
          if (deps.predictiveCalibrationFeedback === true && deps.predictiveOutcome) {
            try { calibration = derivePredictiveCalibrationFeedback(deps.predictiveOutcome.summary()); }
            catch { /* calibration feedback is fail-soft and neutral */ }
          }
          const plan = deps.predictivePlanner.plan({
            snapshot,
            spec,
            candidates: plannerCandidates,
            history: trajectory.map(rec => ({ action: rec.action, outcome: rec.outcome })),
            budgetRemaining: {
              steps: Math.max(0, stepCap - stepsTaken),
              ms: timeBudgetMs === null ? Number.POSITIVE_INFINITY : timeBudgetMs - (now() - startAt),
            },
            sessionId,
            surface,
            ...(deps.evidenceGraph ? { evidenceGraph: deps.evidenceGraph } : {}),
            ...(calibration ? { calibration } : {}),
            now,
          });
          if (plan && seen.has(plan.chosenSignature)) {
            const tag = `Predictive Planner: ${String(plan.reason || 'beam search').slice(0, 200)} (depth ${plan.budget.depth}, nodes ${plan.budget.nodes}, model-reads ${plan.budget.modelReads})`;
            decision = {
              ...decision,
              action: plan.chosen,
              candidates: [plan.chosen, ...plannerCandidates.filter(candidate => candidate !== plan.chosen)],
              note: decision.note ? `${decision.note}；${tag}` : tag,
            };
            action = plan.chosen;
            if (deps.anticipatoryPolicyTree !== undefined && plan.path.length >= 2) {
              pendingAnticipatoryPlan = plan;
              pendingAnticipatoryAction = action;
            }
            if (deps.predictiveResidualState) {
              const residual = projectPredictiveResidual(plan, snapshot);
              if (residual !== null) {
                pendingPredictiveResidual = residual;
                pendingPredictiveAction = plan.chosen;
              }
            }
            if (deps.evidenceGraph) {
              try {
                const before = deps.evidenceGraph.latest(snapshotEvidenceSubject(sessionId, surface), {
                  sessionId,
                  surface,
                  kind: 'observation',
                });
                const predictionNode = recordPredictivePlanEvidence(deps.evidenceGraph, plan, {
                  sessionId,
                  surface,
                  at: now(),
                  ...(before ? { beforeNodeId: before.id } : {}),
                });
                if (deps.predictiveOutcome) {
                  const outcomeArm = projectPredictiveOutcomeArm(plan, snapshot, {
                    sessionId,
                    surface,
                    predictionNodeId: predictionNode?.id ?? null,
                    at: now(),
                  });
                  if (outcomeArm !== null) {
                    pendingPredictiveOutcome = outcomeArm;
                    pendingPredictiveOutcomeAction = plan.chosen;
                  }
                }
              } catch { /* prediction evidence is a sidecar; never change the plan */ }
            } else if (deps.predictiveOutcome) {
              const outcomeArm = projectPredictiveOutcomeArm(plan, snapshot, {
                sessionId,
                surface,
                at: now(),
              });
              if (outcomeArm !== null) {
                pendingPredictiveOutcome = outcomeArm;
                pendingPredictiveOutcomeAction = plan.chosen;
              }
            }
          }
        }
      } catch { /* predictive planning is opt-in; any failure preserves the policy action */ }
    }
    if (deps.capabilityRouter && !recoveryDispatch(action) && !isWorkflowStop(action)) {
      try {
        const criterion = typeof action.payload?.criterion === 'string'
          ? action.payload.criterion
          : deps.goal.progress.criteriaStatus.find(item => item.status !== 'met')?.criterion ?? null;
        const capabilities = capabilityDescriptors();
        const route = deps.capabilityRouter.route({
          action,
          snapshot,
          spec,
          criterion,
          capabilities,
        });
        const safe = snapshot === null
          ? isSafeCapabilityRoute(action, route, capabilities, criterion)
          : isSafeCapabilityRouteAtSnapshot(action, route, snapshot, capabilities, criterion);
        if (safe) {
          const safeRoute = summarizeCapabilityRoute(route);
          lastCapabilityRoute = safeRoute;
          if (route.rewritten === true) {
            action = route.action;
            decision = {
              ...decision,
              action,
              note: decision.note ? `${decision.note}；Capability Router: ${safeRoute.reasonCode}` : `Capability Router: ${safeRoute.reasonCode}`,
            };
          }
        }
      } catch { /* capability routing is opt-in; any failure preserves the policy action */ }
    }
    return { flow: 'proceed', value: { decision, action } };
  };

  /**
   * ΑΩ-R13 相位 ③″：W3-7（R2 探索前沿策略）探索拦截 —— decide 给出 escalate
   * （所有已知路失败的恢复分支）且端口点亮时，问一次探索账本：有建议 ⇒ 用探索
   * 动作替换本步（照旧走 ③′ 闸门与 ④ 宪法全流程，不越权）；无建议/常态/端口
   * 故障 ⇒ escalate 原路径逐字节不变（建议注记随 decision.note 入本步 journal）。
   */
  const isWorkflowStop = (action: PolicyAction) => action.kind === 'escalate' &&
    typeof action.payload?.reason === 'string' && action.payload.reason.startsWith('workflow-recovery-');
  const explorationIntercept = (
    decision: PolicyDecision,
    action: PolicyAction,
    snapshot: WorldSnapshot | null,
  ): { decision: PolicyDecision; action: PolicyAction } => {
    if (action.kind === 'escalate' && !isWorkflowStop(action) &&
        action.payload?.reason !== 'causal-review-exhausted' && w3ExploreAdvise !== null) {
      let advice: ExplorationAdvice | null = null;
      try {
        advice = w3ExploreAdvise({
          goal: spec.goal,
          snapshot,
          history: trajectory.map(r => ({ action: r.action, outcome: r.outcome })),
          escalateReason: extractEscalateReason(action),
        });
      } catch {
        advice = null; // 端口故障吞掉 —— 绝不炸环
      }
      if (advice !== null && advice.action && typeof advice.action.kind === 'string') {
        const tag = typeof advice.note === 'string' && advice.note !== '' ? advice.note : 'W3-7 探索建议';
        decision = {
          ...decision,
          action: advice.action,
          note: decision.note !== undefined ? `${decision.note}；${tag}` : tag,
        };
        action = advice.action;
        w3ExploreSubs++;
      }
    }
    return { decision, action };
  };

  /**
   * ΑΩ-R13 相位 ③¼：W4-0（B 接线）岔路账落账（W5-5 缝2/缝3）—— 决策既定
   * （探索替换后、闸门/宪法裁决前）即按 W3-6 评分内核记 Top-K 候选账：支点锚
   * （journalLength + chainTip）随账落锚、换支偏置经 withSteerBias 铸入评分
   * 上下文（改选偏置只改选择不改预测）。ΝΩ-11：落账候选改取
   * decision.candidates（ΝΩ-10 在场则多支入账，岔路卡不再退化为单支；缺席 ⇒
   * [action] 旧路径）。纯旁路簿记，故障吞掉绝不炸环。
   */
  const branchLedgerStep = (
    decision: PolicyDecision,
    action: PolicyAction,
    snapshot: WorldSnapshot | null,
  ): void => {
    if (w4Branch === null) return;
    try {
      let w5RecordCtx: ScoringContext = {
        goalKeywords: extractGoalKeywords(spec),
        snapshot: (snapshot ?? { takenAt: 0, width: 0, height: 0, dhash: null, elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [] }) as WorldSnapshot,
        triedActionKeys: trajectory.map(r => actionSignature(r.action)),
        // ΠΑΝ-60：评分上下文携带 pilot 域键（世界模型回落按域取接线）
        ...(pan60PilotKey !== '' ? { pilotId: pan60PilotKey } : {}),
      };
      if (w5Bias !== null) {
        try {
          const b = w5Bias.step();
          if (b !== null && typeof b === 'object' && Array.isArray(b.preferredActionKeys)) {
            const keys = b.preferredActionKeys.filter(
              (k): k is string => typeof k === 'string' && k !== '',
            );
            if (keys.length > 0) w5RecordCtx = withSteerBias(w5RecordCtx, keys);
          }
        } catch {
          /* 偏置步进故障吞掉 —— 原路无偏置（绝不炸环） */
        }
      }
      // ΝΩ-11：候选面 = decision.candidates ?? [action]（防御读取 —— 字段在场
      // 则用、缺席回单支旧路径；探索替换不改候选账——账记的是决策时的备选面）
      w4Branch.record(w4DecisionCandidates(decision, action), w5RecordCtx, { stepIndex: stepIndexBase + stepsTaken, ...w5AnchorMeta() });
    } catch { /* 岔路账是旁路簿记 —— 故障绝不炸环 */ }
  };

  /**
   * ΑΩ-R13 相位 ③′：纪元 Η-1 认识论闸门（纪元 Ι 经验置信换源）—— Φ-7
   * adviseAction 四维裁决（错误代价 × 校准置信 × 云脑在否 × 预算余量）：ask_human
   * 且过红律 ⇒ epistemic-gate 升级终局；abort 且过红律 ⇒ aborted 收手终局；
   * ask_vlm/proceed（及红律收窄降级者）⇒ 步注记放行；gate 缺席 ⇒ 原决策透传
   * （整段零执行）。本相位永不 continue。
   */
  const epistemicGate = (
    decision: PolicyDecision,
    action: PolicyAction,
  ): { flow: 'proceed'; value: PolicyDecision } | { flow: 'break' } => {
    if (gate === undefined) return { flow: 'proceed', value: decision };
    let report: UncertaintyReport | null = null;
    let rawConfidence = 0.5;
    /** 纪元 Ι：经验置信的支撑证据量（null = 本步走自报链，注记零变化） */
    let selfModelN: number | null = null;
    try {
      rawConfidence = epistemicConfidenceOf(action);
      if (deps.selfModel && typeof deps.selfModel.adviseConfidence === 'function') {
        let advice: SelfModelAdvice | null = null;
        try {
          advice = deps.selfModel.adviseConfidence(action, lastDhash === null ? undefined : lastDhash);
        } catch {
          advice = null; // 模型故障吞掉 —— 绝不炸环，回落纪元 Η 自报链
        }
        if (
          advice !== null && advice !== undefined &&
          typeof advice.confidence === 'number' && Number.isFinite(advice.confidence)
        ) {
          rawConfidence = Math.min(1, Math.max(0, advice.confidence));
          selfModelN =
            typeof advice.n === 'number' && Number.isFinite(advice.n) ? advice.n : null;
        }
      }
      report = adviseAction({
        confidence: rawConfidence,
        costOfError: epistemicCostOfError(action.riskTier),
        vlmAvailable: gateVlmAvailable(),
        budgetRemainingPct: gateBudgetPct(),
      });
    } catch {
      report = null; // 纯函数理论上不抛 —— 闸门自身异常也不炸环（按无裁决放行）
    }
    // W4-0（B）：校准熵随步刷新（steer 会话的即时检查通道 —— 下一步的
    // maybeCheckAndAsk 消费；闸门缺席/报告缺席 ⇒ null 只走周期通道）
    w4LastEntropy =
      report !== null && typeof report.entropy === 'number' && Number.isFinite(report.entropy)
        ? report.entropy
        : null;
    if (report === null) return { flow: 'proceed', value: decision };
    const blocking = report.advise === 'ask_human' || report.advise === 'abort';
    const redLineOk =
      (gateBlockTiers === null || gateBlockTiers.has(action.riskTier)) &&
      rawConfidence < gateBlockBelow;
    // 纪元 Ι 溯源后缀：仅经验置信换源时附加（自报链逐字节旧格式 —— 零回归红律）
    const smSuffix = selfModelN !== null
      ? `，source:'self-model'（经验置信 n=${Math.round(selfModelN * 1000) / 1000}）`
      : '';
    if (blocking && redLineOk) {
      if (report.advise === 'ask_human') {
        // 认识论升级终局：镜像宪法否决式收场（被拦动作不入轨迹不执行不 tick）
        escalated = true;
        escalateReason = 'epistemic-gate';
        evaluateGoal();
        summaryCore = `认识论闸门升级（${report.reasons.join('；')}${smSuffix}）`;
        return { flow: 'break' };
      }
      // 认识论收手终局：镜像步保险丝式 aborted 收场（不升级 —— 收手不是移交）
      lastPhase = 'aborted';
      summaryCore = `认识论闸门收手（${report.reasons.join('；')}${smSuffix}）`;
      return { flow: 'break' };
    }
    // ask_vlm / proceed / 红律收窄降级 ⇒ 注记放行：该步 journal（note）留痕
    const effText = Number.isFinite(report.confidence) ? report.confidence.toFixed(3) : '?';
    const tag = `认识论闸门 ${report.advise}（有效置信 ${effText}${smSuffix}${blocking ? '，红律收窄放行' : ''}）`;
    return {
      flow: 'proceed',
      value: { ...decision, note: decision.note !== undefined ? `${decision.note}；${tag}` : tag },
    };
  };

  /**
   * ΑΩ-R13 相位 ④：宪法裁决 —— consecutiveNoEffect 现场账目 + constitution.check：
   * 异常/空裁决 ⇒ error 步收敛；allowed=false ⇒ constitution-veto 否决终局；
   * requiresApproval ⇒ approval-required 审批终局（被拦动作不入轨迹不执行不 tick）。
   * ΠΑΝ-56（宏执行入宪）：动作属 recall_skill / macro 且 deps.macroRiskScan 端口
   * 在场 ⇒ 先解析宏链拼步骤词面串，以「申报 tier 不变 + payload 增补
   * macroStepScan 词面串」的**判决专用副本**喂宪法 —— 律③文本扫描律照旧全功率
   * 扫该串：危险步词面命中 ⇒ destructive ⇒ 硬法恒审批（与直接点击 label 扫描
   * 同级同律的审批路径）；扫描缺席/端口故障 ⇒ 原动作判决逐字节不变（副本不
   * 落轨迹不进执行 —— StepRecord 与 execute 消费的仍是原动作）。
   * ΠΑΝ-61（探索证据申报）：payload.exploration.unknown === true 的探索步 ⇒
   * ConstitutionContext.unknownTarget 注记（宪法 backgroundRisk 审计留痕）。
   */
  const constitutionVerdict = (action: PolicyAction): PhaseOutcome<ConstitutionVerdict> => {
    let consecutiveNoEffect = 0;
    for (let i = trajectory.length - 1; i >= 0 && trajectory[i].outcome === 'no_effect'; i--) {
      consecutiveNoEffect++;
    }
    // ΠΑΝ-56：宏步词面预扫描（判决专用副本 —— 原动作分毫不动）。'macro' 是
    // runtime 方言的联合扩展字（PolicyAction 闭集外）—— 字符串面比较收口。
    let checkAction: PolicyAction = action;
    if (
      ((action.kind as string) === 'recall_skill' || (action.kind as string) === 'macro') &&
      typeof deps.macroRiskScan === 'function'
    ) {
      try {
        const scanText = deps.macroRiskScan(action, { goalText: spec.goal });
        if (typeof scanText === 'string' && scanText.trim() !== '') {
          const basePayload =
            action.payload && typeof action.payload === 'object'
              ? (action.payload as Record<string, unknown>)
              : {};
          checkAction = { ...action, payload: { ...basePayload, macroStepScan: scanText } };
        }
      } catch {
        checkAction = action; // 预扫描故障 ⇒ 按缺席（旁路义务，绝不炸环）
      }
    }
    // ΠΑΝ-61：探索步的未知性标注 → 宪法 backgroundRisk 审计面
    let unknownTarget = false;
    try {
      const ep = (action?.payload as { exploration?: { unknown?: unknown } } | undefined)?.exploration;
      unknownTarget = ep !== null && typeof ep === 'object' && ep.unknown === true;
    } catch {
      unknownTarget = false;
    }
    let verdict: ConstitutionVerdict;
    try {
      verdict = constitution.check(checkAction, {
        goalText: spec.goal,
        consecutiveNoEffect,
        stepsTaken,
        ...(unknownTarget ? { unknownTarget: true } : {}),
      });
    } catch (err) {
      recordStep(action, 'error', lastDhash, `constitution: ${errText(err)}`);
      return advanceGoal() ? { flow: 'break' } : { flow: 'continue' };
    }
    if (!verdict) {
      recordStep(action, 'error', lastDhash, 'constitution: check 返回空裁决');
      return advanceGoal() ? { flow: 'break' } : { flow: 'continue' };
    }
    if (verdict.allowed === false) {
      // 否决终局：终局相取目标机；被否决动作不算一步世界推进（不 tick 不入轨迹）
      escalated = true;
      escalateReason = 'constitution-veto';
      evaluateGoal();
      summaryCore = `宪法否决：${verdict.reason}`;
      return { flow: 'break' };
    }
    if (verdict.requiresApproval === true) {
      // 审批终局：动作放行但必须人工确认 ⇒ 升级移交
      escalated = true;
      escalateReason = 'approval-required';
      evaluateGoal();
      summaryCore = `动作需人工审批：${verdict.reason}`;
      return { flow: 'break' };
    }
    return { flow: 'proceed', value: verdict };
  };

  /**
   * ΑΩ-R13 相位 ⑤⑥：策略升级拦截与 wait 沉降 —— escalate ⇒ 记 no_effect 升级步
   * 后 policy-escalate 终局（不执行）；wait ⇒ 注入式沉降后记 no_effect 步继续
   * （不执行）；其余动作 ⇒ 'proceed' 交执行相位。
   */
  const escalateAndWait = async (
    action: PolicyAction,
    decision: PolicyDecision,
  ): Promise<PhaseSignal> => {
    // ⑤ 策略主动升级 ⇒ 记 no_effect 升级步后终局（不执行）
    if (action.kind === 'escalate') {
      recordStep(action, 'no_effect', lastDhash, decision.note);
      escalated = true;
      escalateReason = 'policy-escalate';
      evaluateGoal();
      summaryCore = `策略主动升级：${action.rationale}`;
      return 'break';
    }

    // ⑥ wait 动作 ⇒ 注入式沉降后继续（不执行，记 no_effect 步）
    if (action.kind === 'wait') {
      try { await deadline.observe('settle', () => sleep(Math.min(deadline.remaining(), opts?.settleMs ?? DEFAULT_SETTLE_MS))); } catch { /* 睡眠异常吞掉 */ }
      recordStep(action, 'no_effect', lastDhash, decision.note);
      return advanceGoal() ? 'break' : 'continue';
    }
    return 'proceed';
  };

  /**
   * ΑΩ-R13 相位 ⑥′：纪元 Ε 预言铸造（纯审计旁路）—— 动作落世界之前按（当前
   * 屏型指纹 × 动作键）铸一次预言；盲屏（无 dhash）不铸，铸造任何故障只丢
   * 预言绝不炸环。
   * ΝΩ-11（no-impact 闸）：零视觉影响动作（inspect/declare/ask_vlm/recall_skill
   * 与参数无效不会落地的世界动作 —— W1-3 classifyExpectedVisualEffect 同律三档
   * 标注）不铸：其结算见证恒为自环，observe 回灌会把 (屏型,动作)→同屏型 的
   * 平凡转移灌进世界模型、挤占真实转移的证据位（predict 首名被「什么都不发
   * 生」污染）。must/may-change（有影响）照铸——预言考试只考会动世界的手。
   */
  const prophecyMint = (action: PolicyAction, snapshot: WorldSnapshot | null): void => {
    if (prophecy === undefined) return;
    if (typeof lastDhash !== 'string' || lastDhash === '') return;
    if (classifyExpectedVisualEffect(action) === 'no-impact') return;
    try {
      // ΤΕΛ-5 D-G21①：捕获铸造号透传 settle —— 宿主接线后多挂起错配面消失
      //（引擎侧 ΠΑΝ-54 严格配对：号不在挂起集 ⇒ no-match 诚实降级，绝不张冠
      // 李戴）。mint 返回 null（未铸：盲屏/铸造故障）⇒ 号缺席，LIFO 兼容面不变。
      const minted = prophecy.mint(lastDhash, prophecyActionKey(action, snapshot?.width, snapshot?.height));
      prophecyArmedId =
        typeof minted === 'number' && Number.isInteger(minted) && minted > 0 ? minted : null;
      prophecyArmed = true;
    } catch { /* 铸造故障吞掉 —— 预言是旁路，绝不炸环 */ }
  };

  /**
   * ΑΩ-R13 相位 ⑦：执行 —— deps.execute 落动作并回报结局与判据证据（异常或缺
   * outcome ⇒ error 步收敛，不炸环）；成功 ⇒ 执行回报经载荷带出。
   */
  const executeStep = async (
    action: PolicyAction,
    shadow: SpeculativeExecutionPort | undefined,
  ): Promise<{ result: ExecResult; failed: boolean; publicationBusy?: true }> => {
    // The shared ledger may have changed during authorization or the last
    // fallback freshness check. Do not yield between this read and execute.
    const publication = shadow?.publicationState;
    if (publication === 'unknown') return { result: unknownSpeculativeCommit(), failed: true };
    if (publication === 'busy') return {
      result: { outcome: 'error', physicalDispatches: 0, note: 'publication-busy' },
      failed: true, publicationBusy: true,
    };
    let exec: ExecResult | null = null;
    try {
      exec = await deadline.dispatch(() => deps.execute(action));
    } catch (err) {
      return { result: { outcome: 'error', note: `execute: ${errText(err)}` }, failed: true };
    }
    if (!exec || !exec.outcome) {
      return { result: { outcome: 'error', note: 'execute: 返回值缺少 outcome' }, failed: true };
    }
    return { result: exec, failed: exec.browserFormCommit === 'unknown' };
  };

  const tutorialFailure = (detail: string): { flow: 'break' } => {
    lastPhase = 'blocked';
    deps.goal.addBlocker(`教程动作闸不可判：${detail.slice(0, 300)}`);
    summaryCore = `教程动作闸不可判：${detail.slice(0, 300)}，停止派发`;
    return { flow: 'break' };
  };

  const normalizeTutorialAuthorization = (value: unknown): TutorialStepAuthorization | null => {
    if (value === null || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    if (raw.status !== 'allow' && raw.status !== 'block') return null;
    if (typeof raw.stepId !== 'string' || raw.stepId.trim() === '' || raw.stepId.trim() !== raw.stepId || raw.stepId.length > 128) return null;
    if (typeof raw.source !== 'string' || raw.source.trim() === '' || raw.source.trim() !== raw.source || raw.source.length > 128) return null;
    if (typeof raw.instruction !== 'string' || raw.instruction.trim() === '' || raw.instruction.trim() !== raw.instruction || raw.instruction.length > 500) return null;
    return { status: raw.status, stepId: raw.stepId, source: raw.source, instruction: raw.instruction };
  };

  const authorizeTutorialStep = async (
    action: PolicyAction,
    revision: string | null,
  ): Promise<
    | { flow: 'proceed'; authorization: null; port: null }
    | { flow: 'proceed'; authorization: TutorialStepAuthorization; port: TutorialStepPort }
    | { flow: 'break' }
    | { flow: 'continue' }
  > => {
    const port = deps.tutorialSteps;
    if (port === undefined) return { flow: 'proceed', authorization: null, port: null };
    let authorize: TutorialStepPort['authorize'] | undefined;
    try {
      authorize = port?.authorize;
      if (port === null || typeof port !== 'object' || typeof authorize !== 'function' ||
          typeof port.acknowledge !== 'function') {
        return tutorialFailure('宿主端口缺少 authorize 或 acknowledge');
      }
    } catch (err) {
      return tutorialFailure(`宿主端口不可读：${errText(err)}`);
    }
    const timeoutMs = typeof deps.tutorialGateTimeoutMs === 'number' &&
      Number.isFinite(deps.tutorialGateTimeoutMs) && deps.tutorialGateTimeoutMs > 0 && deps.tutorialGateTimeoutMs <= 2_147_483_647
      ? deps.tutorialGateTimeoutMs
      : 5_000;
    let authorization: TutorialStepAuthorization | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const controller = new AbortController();
    try {
      const value = await Promise.race([
        authorize.call(port, {
          goal: spec.goal,
          successCriteria: [...spec.successCriteria],
          specRevision: revision,
          action,
          requestedAt: now(),
          signal: controller.signal,
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error('tutorial authorization timed out'));
          }, Math.min(timeoutMs, deadline.remaining()));
        }),
      ]);
      authorization = normalizeTutorialAuthorization(value);
      if (authorization === null) return tutorialFailure('授权返回畸形');
    } catch (err) {
      return tutorialFailure(errText(err));
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    const currentRevision = semanticRevision();
    if (revision !== null && currentRevision !== null && revision !== currentRevision) {
      if (authorization.status === 'allow' &&
          !await acknowledgeTutorialStep(port, authorization, { outcome: 'no_effect', note: '授权期间语义已修订，动作未派发' })) {
        return { flow: 'break' };
      }
      return { flow: 'continue' };
    }
    if (authorization.status === 'block') {
      return tutorialFailure(`${authorization.source}:${authorization.stepId} 拒绝：${authorization.instruction}`);
    }
    return { flow: 'proceed', authorization, port };
  };

  const acknowledgeTutorialStep = async (
    port: TutorialStepPort,
    authorization: TutorialStepAuthorization,
    result: ExecOutcome,
  ): Promise<boolean> => {
    const timeoutMs = typeof deps.tutorialGateTimeoutMs === 'number' &&
      Number.isFinite(deps.tutorialGateTimeoutMs) && deps.tutorialGateTimeoutMs > 0 && deps.tutorialGateTimeoutMs <= 2_147_483_647
      ? deps.tutorialGateTimeoutMs
      : 5_000;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const accepted = await Promise.race([
        port.acknowledge(authorization, result, deps.pilotId),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('tutorial acknowledgement timed out')), timeoutMs);
        }),
      ]);
      if (accepted !== undefined && accepted !== true) {
        tutorialFailure(`${authorization.source}:${authorization.stepId} 结算拒绝`);
        return false;
      }
      return true;
    } catch (err) {
      tutorialFailure(`${authorization.source}:${authorization.stepId} 结算异常：${errText(err)}`);
      return false;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  const rejectStaleDispatch = (
    action: PolicyAction,
    snapshot: WorldSnapshot,
    note = '派发前画面已变化或不可判，旧决策作废',
  ): void => {
    preDispatchInvalidations++;
    pendingFreshnessNote = note;
    if (preDispatchInvalidations >= PRE_DISPATCH_MAX_INVALIDATIONS) {
      recordStep(
        action,
        'error',
        snapshot.dhash,
        `派发前新鲜度连续 ${preDispatchInvalidations} 次不可判，停止盲发`,
      );
      preDispatchInvalidations = 0;
      pendingFreshnessNote = null;
    }
  };

  const dispatchFreshnessPassed = async (
    action: PolicyAction,
    snapshot: WorldSnapshot,
    revision: string | null,
    publication = false,
  ): Promise<boolean> => {
    if (deadline.expired('freshness')) return false;
    if (!publication && (executorHasFreshnessBoundary ||
        classifyExpectedVisualEffect(action) === 'no-impact')) return true;
    if (!preDispatchFrameHash) return !publication;
    let freshHash: string | null = null;
    let freshnessTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      freshHash = await deadline.observe('freshness', () => Promise.race([
        preDispatchFrameHash(),
        new Promise<string | null>(resolve => {
          freshnessTimer = setTimeout(() => resolve(null), preDispatchTimeoutMs);
        }),
      ]));
    } catch {
      freshHash = null;
    } finally {
      if (freshnessTimer !== null) clearTimeout(freshnessTimer);
    }
    if (deadline.expired('freshness')) return false;
    const postFrameRevision = semanticRevision();
    if (publication && (revision === null || postFrameRevision === null)) return false;
    if (revision !== null && postFrameRevision !== null && revision !== postFrameRevision) {
      refreshSpec();
      observedRevision = postFrameRevision;
      return false;
    }
    const distance = typeof snapshot.dhash === 'string' && typeof freshHash === 'string'
      ? hammingDistanceHex(snapshot.dhash, freshHash)
      : null;
    if (distance !== 0) {
      if (!publication) rejectStaleDispatch(action, snapshot);
      return false;
    }
    // Reset the counter only on a real dispatch, not on an intermediate
    // matching frame before a subsequent veto.
    return true;
  };

  /**
   * ΑΩ-R13 相位 ⑧：判据回填 —— 步入轨迹（宪法判决分层盖章 effectiveRiskTier）
   * + execute 回报的 criteriaEvidence 逐条 goal.recordCriterion（回填异常吞掉）。
   * ⑩ 观察者通知在 recordStep 内单点挂载。
   */
  const criteriaRecord = (
    action: PolicyAction,
    exec: ExecResult,
    decision: PolicyDecision,
    verdict: ConstitutionVerdict,
    recordEvidence: boolean,
  ): boolean => {
    const evidenceRevision = semanticRevision();
    recordStep(action, exec.outcome, lastDhash, decision.note, validRiskTier(verdict.riskTier), exec.physicalDispatches, exec);
    if (!recordEvidence || semanticRevisionChangedSince(evidenceRevision)) return false;
    pendingClickCriteria.clear();
    if (action.kind === 'click' && exec.outcome !== 'error' &&
        typeof exec.physicalDispatches === 'number' && exec.physicalDispatches > 0) {
      const criterion = action.payload?.criterion;
      const pair = w8CriteriaPairs.find(candidate => isClickCriterion(candidate.text) && candidate.text === criterion);
      if (pair) pendingClickCriteria.add(pair.index);
    }
    if (action.kind === 'ask_vlm' && exec.outcome !== 'error' &&
        typeof exec.advice === 'string' && exec.advice.trim() !== '') {
      pendingVlmAdvice = exec.advice.trim().slice(0, 1000);
      pendingVlmAdviceRevision = semanticRevision();
    }
    // Only a dedicated native readback can satisfy an explicit state goal.
    // Generic progress, OCR, and click focus never count as checkbox evidence.
    const box = exec.selectionEvidence;
    if (box && exec.outcome === 'progress' && action.payload?.grounding === 'native-control' &&
        action.payload?.criterion === box.criterion &&
        ((box.changed === true && action.kind === 'click' && exec.physicalDispatches === 1) ||
         (box.changed === false && action.kind === 'inspect' && exec.physicalDispatches === 0))) {
      const desired = selectionCriterion(box.criterion);
      const pair = w8CriteriaPairs.find(p => p.text === box.criterion &&
        criteriaStatus.get(p.index) !== 'met' && criteriaStatus.get(p.index) !== 'violated');
      if (pair && desired?.name && desired.role === action.payload?.nativeRole &&
          desired.name === action.target?.label && desired.checked === box.checked) {
        const peers = deps.nativeReadback?.consume(box, pair.index) ?? [];
        const validPeers = peers.every((peer, offset) => {
          const member = w8CriteriaPairs.find(p => p.index === pair.index + offset + 1);
          const expected = member && selectionCriterion(member.text);
          return desired.role === 'checkbox' && member?.index === peer.index &&
            member.text === peer.criterion && expected?.role === 'checkbox' && !!expected.name &&
            expected.checked === peer.checked && criteriaStatus.get(peer.index) !== 'met' &&
            criteriaStatus.get(peer.index) !== 'violated';
        });
        if (!validPeers) return false;
        for (const { index } of [pair, ...peers]) {
          deps.goal.recordCriterion(index, 'met');
          criteriaStatus.set(index, 'met');
          clickCriteriaMet.add(index);
        }
      }
    }
    // A DOM event is not a system mouse dispatch. Only the live, single-use
    // browser session can attest it. OCR or a replayed action is insufficient.
    if (deps.browserGoal && (action.kind === 'click' || action.kind==='focus' ||
        action.kind==='scroll' && action.payload?.criterion==='SCROLL WEB REGION' ||
        action.kind==='drag' && (action.payload?.criterion==='PLACE WEB OBJECTS'||action.payload?.criterion==='REORDER WEB LIST'||action.payload?.criterion==='HIGHLIGHT WEB TEXT') ||
        action.kind==='inspect' && action.payload?.criterion==='REVIEW WEB FORM') && action.payload?.grounding === 'browser-control' &&
        exec.outcome === 'progress' && exec.physicalDispatches === 0 && deps.browserGoal.matches(deps.goal.spec)) {
      const pair = w8CriteriaPairs.find(p => p.text === action.payload?.criterion);
      if (pair && deps.browserGoal.proves(pair.text) && criteriaStatus.get(pair.index) !== 'violated') {
        deps.goal.recordCriterion(pair.index, 'met');
        criteriaStatus.set(pair.index, 'met');
        clickCriteriaMet.add(pair.index);
      }
    }
    if (Array.isArray(exec.criteriaEvidence)) {
      const rawKeys = action.kind === 'hotkey' ? action.payload?.keys : undefined;
      const keys = Array.isArray(rawKeys) && rawKeys.every(key => typeof key === 'string')
        ? rawKeys as string[]
        : [];
      const exactHotkeyMet = new Set(
        hotkeyCriteriaEvidence(w8CriteriaPairs, keys).map(evidence => evidence.index),
      );
      const selectedHotkeyCriterion = action.kind === 'hotkey' && typeof action.payload?.criterion === 'string'
        ? action.payload.criterion
        : null;
      const selectedHotkeyIndex = selectedHotkeyCriterion === null
        ? null
        : w8CriteriaPairs.find(pair =>
          isHotkeyCriterion(pair.text) && pair.text === selectedHotkeyCriterion &&
          criteriaStatus.get(pair.index) !== 'met' && criteriaStatus.get(pair.index) !== 'violated',
        )?.index ?? null;
      let hotkeyRecorded = false;
      const exactTypeMet = new Set(
        action.kind === 'type' && typeof action.payload?.text === 'string'
          ? typeCriteriaEvidence(w8CriteriaPairs, action.payload.text).map(evidence => evidence.index)
          : [],
      );
      const exactScrollMet = new Set(
        action.kind === 'scroll' && typeof action.payload?.direction === 'string' &&
        typeof action.payload?.amount === 'number'
          ? scrollCriteriaEvidence(w8CriteriaPairs, action.payload.direction, action.payload.amount)
            .map(evidence => evidence.index)
          : [],
      );
      const selectedScrollCriterion = action.kind === 'scroll' && typeof action.payload?.criterion === 'string'
        ? action.payload.criterion
        : null;
      const selectedScrollIndex = selectedScrollCriterion === null
        ? null
        : w8CriteriaPairs.find(pair =>
          isScrollCriterion(pair.text) && pair.text === selectedScrollCriterion &&
          criteriaStatus.get(pair.index) !== 'met' && criteriaStatus.get(pair.index) !== 'violated',
        )?.index ?? null;
      const selectedClickCriterion = action.kind === 'click' && typeof action.payload?.criterion === 'string'
        ? action.payload.criterion
        : null;
      const selectedClickIndex = selectedClickCriterion === null
        ? null
        : w8CriteriaPairs.find(pair =>
          isClickCriterion(pair.text) && pair.text === selectedClickCriterion &&
          criteriaStatus.get(pair.index) !== 'met' && criteriaStatus.get(pair.index) !== 'violated',
        )?.index ?? null;
      const filePath = action.kind === 'click' ? action.payload?.filePath : undefined;
      const fileLabel = action.kind === 'click' ? action.target?.label : undefined;
      const fileName = typeof filePath === 'string'
        ? filePath.slice(Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\')) + 1)
        : '';
      const exactFileSelectionMet = new Set(
        exec.outcome === 'progress' && fileName !== '' && typeof fileLabel === 'string'
          ? fileSelectionCriteriaEvidence(w8CriteriaPairs, { label: fileLabel, fileName })
            .map(evidence => evidence.index)
          : [],
      );
      for (const evidence of exec.criteriaEvidence) {
        if (evidence === null || typeof evidence !== 'object') continue;
        if (typeof evidence.index !== 'number') continue;
        if (evidence.status !== 'met' && evidence.status !== 'violated') continue;
        const pair = w8CriteriaPairs.find(candidate => candidate.index === evidence.index);
        if (deps.nativeText && (!pair || evidence.status !== 'met' || exec.outcome !== 'progress' ||
            !deps.nativeText.proves(pair.index, pair.text))) continue;
        if (pair && (isBrowserCriterion(pair.text) || selectionCriterion(pair.text))) continue;
        if (pair && isHotkeyCriterion(pair.text)) {
          if (evidence.status !== 'met' || exec.outcome !== 'progress' || !exactHotkeyMet.has(evidence.index)) continue;
          if (selectedHotkeyCriterion !== null && evidence.index !== selectedHotkeyIndex) continue;
          if (selectedHotkeyCriterion === null && hotkeyRecorded) continue;
          hotkeyRecorded = true;
          hotkeyCriteriaMet.add(evidence.index);
        }
        if (pair && isTypeCriterion(pair.text)) {
          if (evidence.status !== 'met' || exec.outcome !== 'progress' ||
              typeof exec.physicalDispatches !== 'number' || exec.physicalDispatches <= 0 ||
              !exactTypeMet.has(evidence.index)) continue;
          typeCriteriaMet.add(evidence.index);
        }
        if (pair && isScrollCriterion(pair.text)) {
          if (evidence.status !== 'met' || exec.outcome !== 'progress' ||
              typeof exec.physicalDispatches !== 'number' || exec.physicalDispatches <= 0 ||
              !exactScrollMet.has(evidence.index) || selectedScrollIndex === null ||
              evidence.index !== selectedScrollIndex) continue;
          scrollCriteriaMet.add(evidence.index);
        }
        if (pair && isClickCriterion(pair.text)) {
          if (evidence.status !== 'met' || exec.outcome !== 'progress' ||
              typeof exec.physicalDispatches !== 'number' || exec.physicalDispatches <= 0 ||
              selectedClickIndex === null || evidence.index !== selectedClickIndex) continue;
          clickCriteriaMet.add(evidence.index);
        }
        if (pair && isFileSelectionCriterion(pair.text) && !exactFileSelectionMet.has(evidence.index)) continue;
        if (exactFileSelectionMet.has(evidence.index)) {
          if (evidence.status !== 'met' || exec.outcome !== 'progress') continue;
          fileSelectionCriteriaMet.add(evidence.index);
        }
        if (action.kind === 'mcp_invoke' && exec.mcpEvidence?.status === 'verified'
            && exec.outcome === 'progress' && typeof exec.physicalDispatches === 'number'
            && exec.physicalDispatches > 0) {
          mcpCriteriaEvidence.set(evidence.index, evidence.status);
        }
        if (action.kind === 'cli_invoke' && exec.cliEvidence?.status === 'verified'
            && exec.outcome === 'progress' && typeof exec.physicalDispatches === 'number'
            && exec.physicalDispatches > 0) {
          cliCriteriaEvidence.set(evidence.index, evidence.status);
        }
        try { deps.goal.recordCriterion(evidence.index, evidence.status); } catch { /* 回填异常吞掉 */ }
        criteriaStatus.set(evidence.index, evidence.status);
      }
    }
    return true;
  };

  /**
   * ΑΩ-R13 相位 ⑧′：终局同帧复核 —— 正反判据共享一次当帧全量 OCR。
   * ΠΑΝ-61 的新鲜全文先于摘要截断被扫描；端口存在但故障/null 时两极性均无证据。
   * 只有无复核端口的无视觉影响兼容动作才可回落旧 digest，肯定面绝不借旧帧放行。
   * 新鲜帧中肯定条件缺席时撤回旧 met 为 unverified（终局条件不是里程碑，但
   * 「没找到」仍不伪造 violated）。端口缺席时肯定面仍归 execute 通道，保留
   * gym/离线注入的既有契约。
   */
  const criteriaReview = async (
    reviewRevision: string | null,
    allowSnapshotFallback = false,
  ): Promise<boolean> => {
    if (w8CriteriaPairs.length === 0) return true;
    if (semanticRevisionChangedSince(reviewRevision)) return false;
    // Field success depends exclusively on private UIA comparisons. A rendered
    // string (including the criterion itself) cannot confirm or revoke a value.
    if (deps.nativeText) {
      try { await deadline.observe('native-review', () => deps.nativeText!.review()); }
      catch (error) { if (deadline.expiredAt) return false; throw error; }
      if (semanticRevisionChangedSince(reviewRevision)) return false;
      for (const pair of w8CriteriaPairs) {
        if (!deps.nativeText.proves(pair.index, pair.text) && deps.goal.invalidateCriterion(pair.index)) {
          criteriaStatus.delete(pair.index);
        }
      }
      return true;
    }
    const recheckAll = typeof deps.criteriaRecheck === 'function';
    const recheck = deps.criteriaRecheck ?? deps.negativeRecheck;
    let corpus: string | null = null;
    let fresh = false;
    if (typeof recheck === 'function') {
      try {
        const current = await deadline.observe('criteria', recheck);
        if (typeof current === 'string' && current !== '') {
          corpus = current;
          fresh = true;
        }
      } catch {
        corpus = null;
      }
    }
    if (corpus === null && allowSnapshotFallback && typeof recheck !== 'function') {
      corpus =
        lastFullSnapshot !== null && typeof lastFullSnapshot === 'object' &&
        typeof lastFullSnapshot.textDigest === 'string'
          ? lastFullSnapshot.textDigest
          : null;
    }
    const corpusIncomplete = !fresh &&
      lastFullSnapshot !== null &&
      Array.isArray(lastFullSnapshot.degraded) &&
      lastFullSnapshot.degraded.includes('digest-truncated');
    if (semanticRevisionChangedSince(reviewRevision)) return false;
    const visualCriteriaPairs = w8CriteriaPairs.filter(pair =>
      !isBrowserCriterion(pair.text) &&
      !isHotkeyCriterion(pair.text) && !isTypeCriterion(pair.text) && !isScrollCriterion(pair.text) &&
      !isFileSelectionCriterion(pair.text) && !mcpCriteriaEvidence.has(pair.index) && !cliCriteriaEvidence.has(pair.index));
    const evaluation = evaluateCriteria(visualCriteriaPairs, corpus, { corpusIncomplete });
    const freshMet = new Set(fresh
      ? evaluation.evidence.filter(e => e.status === 'met').map(e => e.index)
      : []);
    for (const pair of w8CriteriaPairs) {
      if (mcpCriteriaEvidence.has(pair.index) || cliCriteriaEvidence.has(pair.index)) continue;
      if (isHotkeyCriterion(pair.text)) {
        if (!hotkeyCriteriaMet.has(pair.index)) {
          try {
            if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
          } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
        }
        continue;
      }
      if (isTypeCriterion(pair.text)) {
        if (!typeCriteriaMet.has(pair.index)) {
          try {
            if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
          } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
        }
        continue;
      }
      // Browser-region evidence is session-bound, never a system wheel count.
      if (isScrollCriterion(pair.text) && !isBrowserCriterion(pair.text)) {
        if (!scrollCriteriaMet.has(pair.index)) {
          try {
            if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
          } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
        }
        continue;
      }
      if (isFileSelectionCriterion(pair.text)) {
        if (!fileSelectionCriteriaMet.has(pair.index)) {
          try {
            if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
          } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
        }
        continue;
      }
      if (isBrowserCriterion(pair.text)) {
        if (!clickCriteriaMet.has(pair.index) || !deps.browserGoal?.proves(pair.text)) {
          try { if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index); } catch { /* already terminal */ }
        }
        continue;
      }
      if (isClickCriterion(pair.text) || selectionCriterion(pair.text)) {
        if (clickCriteriaMet.has(pair.index)) continue;
        if (pendingClickCriteria.has(pair.index) && freshMet.has(pair.index)) {
          clickCriteriaMet.add(pair.index);
          try { deps.goal.recordCriterion(pair.index, 'met'); } catch { /* 回填异常吞掉 */ }
          criteriaStatus.set(pair.index, 'met');
        } else {
          try {
            if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
          } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
        }
        continue;
      }
      const polarity = parseCriterion(pair.text).polarity;
      if (polarity === 'must-not-appear') {
        if (evaluation.degraded) {
          try {
            if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
          } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
        }
      } else if (recheckAll && !freshMet.has(pair.index)) {
        try {
          if (deps.goal.invalidateCriterion(pair.index)) criteriaStatus.delete(pair.index);
        } catch { /* 证据撤回异常吞掉，不改变硬 violated */ }
      }
    }
    for (const evidence of evaluation.evidence) {
      if (evidence.polarity === 'must-appear' && !(recheckAll && fresh)) continue;
      const pair = w8CriteriaPairs.find(candidate => candidate.index === evidence.index);
      if (pair && selectionCriterion(pair.text)) continue;
      if (pair && (isClickCriterion(pair.text) || isTypeCriterion(pair.text) || isScrollCriterion(pair.text) || isFileSelectionCriterion(pair.text))) continue;
      try { deps.goal.recordCriterion(evidence.index, evidence.status); } catch { /* 回填异常吞掉 */ }
      criteriaStatus.set(evidence.index, evidence.status);
    }
    return true;
  };

  /**
   * ΑΩ-R13 相位 ⑨：终局熔断 —— goal.tick 后终局评估（achieved/failed/aborted/
   * blocked 任一终局相即熔断收场）。true ⇒ 熔断收场。
   */
  const finalEvaluation = async (): Promise<boolean> => {
    try { deps.goal.tick(); } catch { /* tick 异常吞掉 */ }
    return finalStateReview();
  };

  const executionFailureGuard = (): boolean => {
    let run = 0;
    for (let i = trajectory.length - 1; i >= 0; i--) {
      const outcome = trajectory[i].outcome;
      if (outcome !== 'error' && outcome !== 'regress') break;
      run++;
    }
    if (run < EXECUTION_FAILURE_RUN_LIMIT) return false;
    escalated = true;
    escalateReason = 'execution-failure';
    evaluateGoal();
    summaryCore = `连续 ${run} 步执行失败（error/regress），停止盲目重试并升级人工`;
    return true;
  };

  /**
   * 相位 ⑨′：p-周期震荡升级 —— 复用 oscillationTracker 器官检出「progress 交织循环」。
   * 只对刚入轨迹的 progress 步喂其感知帧指纹（snapshotDhash），且 minPeriod=2 只检
   * 多态往返（A→B→A→B，p≥2）：死亡世界的全 no_effect 步不入环、单态停滞（p=1，屏
   * 恒定）也不抢判 —— 两者仍归宪法卡死律 consecutiveNoEffect≥3 管辖（B6 逐字节不变）；
   * productive 向导的互异短轨迹凑不满 3 完整周期（零误报）。命中 p≥2 周期 ⇒ 升级人工
   * （escalateReason='oscillation'），远早于步保险丝烧满预算。挂在 ⑨ finalEvaluation
   * 之后：本步若刚达成目标已先成功收场，绝不对达成步误升级。纯旁路 —— 观测/复位故障
   * 吞掉，绝不炸环。true ⇒ 熔断收场。
   */
  let verifiedBrowserSteps = 0;
  const oscillationGuard = (): boolean => {
    const last = trajectory[trajectory.length - 1];
    if (!last || last.outcome !== 'progress') return false;
    // A checkbox can change too few pixels to distinguish two states by
    // dHash. Separate visual histories only across strictly increasing,
    // independently read back prefixes of a form or distinct, bound buttons. The snapshot
    // on this step predates the edit, so it belongs to the old history.
    const web = deps.browserGoal;
    const { kind, payload } = last.action;
    if (web && last.physicalDispatches === 0 && (kind === 'click' || kind === 'type' || kind === 'scroll' || kind==='drag' || kind==='hotkey') &&
        payload?.grounding === 'browser-control' && web.matches(deps.goal.spec)) {
      const count = web.verifiedChoiceCount(payload.browserStep) || web.verifiedSequenceCount?.(payload.browserStep) || 0;
      if (count > verifiedBrowserSteps) {
        verifiedBrowserSteps = count;
        try { oscillationTracker.reset(oscillationKey); } catch { /* diagnostic only */ }
        return false;
      }
    }
    const hash = last.snapshotDhash;
    if (typeof hash !== 'string' || hash === '') return false;
    let warning: string | null = null;
    try { warning = oscillationTracker.observe(hash, oscillationKey, 2); } catch { return false; }
    if (warning === null) return false;
    escalated = true;
    escalateReason = 'oscillation';
    evaluateGoal();
    summaryCore = `振荡循环检测：${warning}`;
    return true;
  };

  // ΑΩ-R13（W6-1 债清偿）：环体相位编排 —— ⓪ 开环/相位函数族铸造在前，本循环
  // 只按 ⓪-⑩ 顺序调度相位并处置控制流；各相位职责与工单号见其头注释。
  if (typeof deps.criteriaRecheck === 'function' && deps.goal.evaluate().phase === 'achieved') {
    if (!await criteriaReview(semanticRevision())) refreshSpec();
  }
  while (!deadline.expired('cycle')) {
    if (deps.eodaRuntime !== undefined && deps.eodaRuntime.hasPending()) {
      try { deps.eodaRuntime.close(now()); } catch { /* stale pending action is closed conservatively */ }
    }
    nativeBeginCycle();
    nativeEmit({
      type: 'tick',
      at: now(),
      step: stepsTaken,
      remainingSteps: Math.max(0, stepCap - stepsTaken),
      remainingMs: timeBudgetMs === null ? Number.MAX_SAFE_INTEGER : Math.max(0, timeBudgetMs - (now() - startAt)),
    });
    const loopRevision = semanticRevision();
    if (loopRevision !== null && observedRevision !== null && loopRevision !== observedRevision) {
      refreshSpec();
      observedRevision = loopRevision;
    }

    const updateFlow = await consumeSemanticUpdates();
    if (updateFlow === 'break') break;
    if (updateFlow === 'continue') continue;

    // ① 步数保险丝：到顶强制 aborted（优先于一切依赖调用，防依赖失控拖死环）
    if (fuseGuard()) break;

    // ①′ 环顶终局相位预判：每轮 perceive 前先问目标机
    if (await preVerdict() || deadline.expired('preflight')) break;

    // D-G182：宿主目标窗口恢复必须先于免看门控/重型感知，避免旧帧复用。
    const targetFlow = await ensurePerceptionTarget();
    if (targetFlow === 'break' || deadline.expired('before-perceive')) break;
    if (targetFlow === 'continue') continue;

    // ①″ W1-3 免看门控先行，随后（未跳过时）② 重型感知 + 预言结算
    // Recovery gate 未确认前禁止门控跳过：必须先获得新鲜同 surface 全量感知。
    let snapshot: WorldSnapshot | null = deps.causalRun?.needsObservation || pendingRecovery.length > 0 || pendingInputHoldRecovery.length > 0 ||
        (trajectory.length > 0 && recoveryDispatch(trajectory[trajectory.length - 1]!.action))
      ? null
      : await perceptionGate();
    if (deadline.expired('frame')) break;
    if (snapshot === null) {
      const perceived = await perceiveAndSettle();
      if (perceived.flow === 'break') break;
      if (perceived.flow === 'continue') continue;
      snapshot = perceived.value;
    }
    nativeEmit({ type: 'observation', at: snapshot.takenAt, dhash: snapshot.dhash });

    const recoveryFlow = reviewRecoveryPerception(snapshot);
    if (recoveryFlow === 'break') break;
    if (recoveryFlow === 'continue') continue;
    const inputHoldRecoveryFlow = await reviewInputHoldRecoveryPerception(snapshot);
    if (inputHoldRecoveryFlow === 'break') break;
    if (inputHoldRecoveryFlow === 'continue') continue;

    // ③-pre W4-0 活意图漂移检查：出题 ⇒ steer-drift 升级提问终局
    if (steerDriftCheck()) break;

    // ③ 判断：组装上下文（history 累积 / 预算推算）→ policy.decide
    const preDecisionUpdate = await consumeSemanticUpdates();
    if (preDecisionUpdate === 'break') break;
    if (preDecisionUpdate === 'continue') continue;
    const preDecisionRevision = semanticRevision();
    if (preDecisionRevision !== null && observedRevision !== null && preDecisionRevision !== observedRevision) {
      refreshSpec();
      observedRevision = preDecisionRevision;
    }
    const decisionRevision = semanticRevision();
    const decided = await policyDecide(snapshot);
    if (decided.flow === 'break' || deadline.expired('policy')) break;
    if (decided.flow === 'continue') continue;
    const postDecisionUpdate = await consumeSemanticUpdates();
    if (postDecisionUpdate === 'break') break;
    if (postDecisionUpdate === 'continue') continue;
    const postDecisionRevision = semanticRevision();
    if (decisionRevision !== null && postDecisionRevision !== null && postDecisionRevision !== decisionRevision) {
      refreshSpec();
      observedRevision = postDecisionRevision;
      continue;
    }
    let decision = decided.value.decision;
    let action = decided.value.action;

    // ③″ W3-7 探索拦截：escalate 且端口点亮 ⇒ 探索建议可替换本步
    const intercepted = explorationIntercept(decision, action, snapshot);
    decision = intercepted.decision;
    action = intercepted.action;

    // ③″′ ΠΑΝ-119（F2-6 移交 · C1-4 中-2）：弹窗确认点击的落点 bounds 闸 ——
    // 确认类点击（payload.popup 在场 = policyEngine ① 级弹窗方言）落点必须在
    // 弹窗栖息地内才派发；带外/不可解析 ⇒ 替换为 Esc 回退（同 ① 级无确认元素
    // 臂方言）+ 决策注记入账。非弹窗动作零行为（零回归律）。
    const pan119 = pan119PopupConfirmBoundsGate(action);
    if (pan119.note !== null) {
      action = pan119.action;
      decision = { ...decision, note: decision.note !== undefined ? `${decision.note}；${pan119.note}` : pan119.note };
    }
    if (deps.observationBudget && (action.kind === 'scroll' || action.kind === 'inspect' || action.kind === 'ask_vlm' || action.kind === 'zoom_inspect' || action.kind === 'switch_window')) {
      let allowed = false;
      let reason: ObservationBudgetReason = 'budget-error';
      try {
        const budget = deps.observationBudget.check(action, now());
        allowed = budget.allowed;
        reason = budget.reason;
      } catch { /* budget check fails closed for observation actions */ }
      if (!allowed) {
        const tag = `Observation Budget: ${reason}`;
        action = {
          kind: 'escalate',
          payload: { reason: 'observation-budget', budgetReason: reason },
          rationale: `观察动作预算耗尽：${reason}`,
          expectedEffect: '控制权移交上游重新规划或人工介入',
          utility: 0.1,
          riskTier: 'benign',
        };
        decision = {
          ...decision,
          action,
          note: decision.note !== undefined ? `${decision.note}；${tag}` : tag,
        };
      }
    }
    const mcpEnriched = enrichMcpRisk(action);
    if (mcpEnriched !== action) {
      action = mcpEnriched;
      decision = { ...decision, action };
    }
    const cliEnriched = enrichCliRisk(action);
    if (cliEnriched !== action) {
      action = cliEnriched;
      decision = { ...decision, action };
    }
    // A policy can reuse its action while authorization or freshness awaits.
    // Keep the label, coordinates and all top-level form parameters stable,
    // including the absence of a filePath on a plain click.
    if (action.kind === 'click' && !recoveryDispatch(action) && (deps.tutorialSteps || deps.webBrowserChoice)) {
      const { target, payload } = action;
      action = Object.freeze({
        ...action,
        ...(target && { target: Object.freeze({
          ...target, label: target.label,
          bbox: Object.freeze({ ...target.bbox }), center: Object.freeze({ ...target.center }),
        }) }),
        ...(payload && typeof payload === 'object' && !Array.isArray(payload) && {
          payload: Object.freeze(Object.fromEntries(Object.getOwnPropertyNames(payload).map(key => [key, payload[key]]))),
        }),
      });
      decision = { ...decision, action };
    }
    nativeEmit({
      type: 'decision',
      at: now(),
      action,
      ...(Array.isArray(decision.candidates) ? { candidates: decision.candidates } : {}),
      uncertain: decision.uncertain === true,
      degraded: decision.degraded === true,
    });

    // ③¼ W4-0/W5-5 岔路账落账（评分上下文铸偏置 + 支点锚；ΝΩ-11 候选面接 decision）
    branchLedgerStep(decision, action, snapshot);

    if (!proposeEoda(action)) {
      recordStep(action, 'error', lastDhash, 'eoda:proposal-unavailable', undefined, 0);
      if (advanceGoal() || fuseGuard()) break;
      continue;
    }

    // ③′ 纪元 Η-1/Ι 认识论闸门：四维裁决（置信×代价×云脑×预算）
    const gated = epistemicGate(decision, action);
    if (gated.flow === 'break') break;
    decision = gated.value;

    // ④ 宪法裁决（异常/空裁决 ⇒ error 步收敛）
    const checked = constitutionVerdict(action);
    if (checked.flow === 'break') break;
    if (checked.flow === 'continue') continue;
    if (deps.nativeReadback) {
      let peerFlow: 'break' | 'continue' | undefined;
      for (const peer of deps.nativeReadback.inspections(action)) {
        const review = constitutionVerdict(peer);
        if (review.flow !== 'proceed') { peerFlow = review.flow; break; }
      }
      if (peerFlow === 'break') break;
      if (peerFlow === 'continue') continue;
    }
    const verdict = checked.value;
    nativeEmit({
      type: 'gate',
      at: now(),
      allowed: verdict.allowed === true,
      riskTier: verdict.riskTier,
      reason: verdict.reason,
    });

    // ⑤⑥ escalate 升级终局 / wait 沉降继续（均不执行）
    const settledFlow = await escalateAndWait(action, decision);
    if (settledFlow === 'break') break;
    if (settledFlow === 'continue') continue;

    const dispatchUpdate = await consumeSemanticUpdates();
    if (dispatchUpdate === 'break') break;
    if (dispatchUpdate === 'continue') continue;
    const dispatchRevision = semanticRevision();
    if (decisionRevision !== null && dispatchRevision !== null && dispatchRevision !== decisionRevision) {
      refreshSpec();
      observedRevision = dispatchRevision;
      continue;
    }

    // D-G180：无内层新鲜度守卫的执行器才在此独立取证；生产 createExecute 已在每个
    // 真实物理边界执法并回报 dispatchFreshness，避免同一动作重复截屏。
    if (!await dispatchFreshnessPassed(action, snapshot, dispatchRevision)) {
      clearSpeculativeExecution(true);
      continue;
    }

    // Start isolated shadow work while the remaining host gates settle. The
    // live action still waits for the ordinary authorization and lifecycle
    // path, and any revision or veto discards this branch.
    const shadow = deps.speculativeExecution?.liveCommitBoundary === true ? deps.speculativeExecution : undefined;
    if (shadow?.publicationState === 'unknown' || shadow?.publicationState === 'busy') {
      unknownPublication = shadow.publicationState === 'unknown';
      lastPhase = 'blocked';
      summaryCore = unknownPublication ? '上次提交结果未知，需先核对应用状态' : '另一项提交尚未结束，停止并发派发';
      deps.goal.addBlocker(summaryCore);
      break;
    }
    if (shadow && !recoveryDispatch(action) && !deps.browserGoal && !deps.webBrowserChoice &&
        verdict.riskTier === 'benign' && preDispatchFrameHash && speculativePreparation === null) {
      try {
        if (allowsSpeculativeAction(action))
          speculativePreparation = shadow.prepare({ action, snapshot, spec, now: now() });
      } catch {
        speculativePreparation = null;
      }
    }

    const tutorialGate = await authorizeTutorialStep(action, dispatchRevision);
    if (tutorialGate.flow === 'break') { clearSpeculativeExecution(true); break; }
    if (tutorialGate.flow === 'continue') { clearSpeculativeExecution(true); continue; }
    if (tutorialGate.authorization !== null &&
        !await dispatchFreshnessPassed(action, snapshot, dispatchRevision)) {
      if (!await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization, {
        outcome: 'no_effect', note: '授权后画面已变化或不可判，动作未派发',
      })) { clearSpeculativeExecution(true); break; }
      clearSpeculativeExecution(true);
      continue;
    }

    const eodaGate = await reconcileEoda(action);
    if (!eodaGate.ok) {
      clearSpeculativeExecution(true);
      try { deps.eodaRuntime?.close(now()); } catch { /* pending EODA action is closed conservatively */ }
      if (tutorialGate.authorization !== null &&
          !await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization, {
            outcome: 'no_effect', note: eodaGate.note ?? 'EODA 阻止派发，动作未执行',
          })) break;
      recordStep(action, 'error', lastDhash, eodaGate.note, undefined, 0);
      if (advanceGoal() || fuseGuard()) break;
      continue;
    }
    const executorHasEodaBoundary = (deps.execute as typeof deps.execute & { eodaBoundary?: boolean }).eodaBoundary === true;
    if (deps.eodaRuntime !== undefined && isEodaWorldAction(action) &&
        (!executorHasEodaBoundary || speculativePreparation !== null)) {
      let committed = false;
      try { committed = await deps.eodaRuntime.ensureCommitted(action); } catch { committed = false; }
      if (!committed) {
        clearSpeculativeExecution(true);
        try { deps.eodaRuntime.close(now()); } catch { /* pending EODA action is closed conservatively */ }
        if (tutorialGate.authorization !== null &&
            !await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization, {
              outcome: 'no_effect', note: 'EODA 承诺失败，动作未执行',
            })) break;
        recordStep(action, 'error', lastDhash, 'eoda:commit-unavailable', undefined, 0);
        if (advanceGoal() || fuseGuard()) break;
        continue;
      }
    }

    // ⑥′ 纪元 Ε 预言铸造（execute 之前，盲屏不铸）
    if (pendingPredictiveAction === action && pendingPredictiveResidual !== null) {
      setPredictiveResidual(deps.predictiveResidualState, pendingPredictiveResidual);
    } else {
      setPredictiveResidual(deps.predictiveResidualState, null);
    }
    pendingPredictiveResidual = null;
    pendingPredictiveAction = null;
    const predictiveOutcomeCandidate = predictiveOutcomeFor(action);
    pendingPredictiveOutcome = null;
    pendingPredictiveOutcomeAction = null;
    if (deadline.expired('authorization')) {
      clearSpeculativeExecution(true);
      try { deps.eodaRuntime?.close(now()); } catch { /* expire the pending action */ }
      if (tutorialGate.authorization) await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization,
        { outcome: 'no_effect', physicalDispatches: 0, note: '任务时限已到，未派发' });
      break;
    }
    if (recoveryDispatch(action) && !recoveryStillBound(action, deps.evidenceGraph, workflowStageSync())) {
      lastPhase = 'blocked';
      summaryCore = '恢复动作派发前，阶段证据或目标窗口已变化';
      deps.goal.addBlocker(summaryCore);
      try { deps.eodaRuntime?.close(now()); } catch { /* no dispatch */ }
      if (tutorialGate.authorization) await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization,
        { outcome: 'no_effect', physicalDispatches: 0, note: summaryCore });
      recordStep(action, 'error', lastDhash, 'workflow-recovery-binding-changed', validRiskTier(verdict.riskTier), 0);
      break;
    }
    prophecyMint(action, snapshot);
    const reconcileCausal = deps.causalRun?.prepare(action, lastDhash);
    nativeEmit({ type: 'dispatch', at: now(), action });

    // ⑦ 执行（异常/缺 outcome ⇒ error 步收敛）；失败尝试也先结算宿主教程动作。
    let execution: Awaited<ReturnType<typeof executeStep>>;
    if (shadow && speculativePreparation !== null) {
      let reserved = true;
      try {
        if (deps.reserveSpeculativePublication) reserved = deps.reserveSpeculativePublication() === true;
      } catch { reserved = false; }
      if (!reserved) {
        clearSpeculativeExecution(true);
        clearAnticipatoryPlan(true);
        lastPhase = 'blocked';
        summaryCore = '提交前无法记录操作，未执行动作';
        deps.goal.addBlocker(summaryCore);
        const rejected: ExecOutcome = { outcome: 'error', physicalDispatches: 0, note: 'reservation-unavailable' };
        reconcileCausal?.(rejected);
        try { deps.eodaRuntime?.settle(rejected, 0); } catch { /* no live effect */ }
        nativeEmit({ type: 'outcome', at: now(), outcome: 'error', physicalDispatches: 0 });
        if (tutorialGate.authorization) await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization, rejected);
        recordStep(action, 'error', lastDhash, rejected.note, validRiskTier(verdict.riskTier), 0);
        break;
      }
      // The ordinary executor's internal checks do not run when a branch
      // replaces it. Check after readiness, then read the application revision.
      const boundFrame = snapshot;
      const beforePublish = () => dispatchFreshnessPassed(action, boundFrame, dispatchRevision, true);
      const stale = (): ExecOutcome => ({
        outcome: 'no_effect', physicalDispatches: 0, dispatchFreshness: 'stale', note: 'publication-stale',
      });
      let speculativeResult: ExecOutcome | null = null;
      try {
        if ((shadow.latePublicationCheck !== true && !await beforePublish()) || deadline.expired('publish')) {
          clearSpeculativeExecution(true);
          speculativeResult = stale();
        } else {
          const preparation = speculativePreparation;
          speculativeResult = await deadline.dispatch(() => shadow.commit({
            preparation, action, snapshot: boundFrame, spec, now: now(),
            beforePublish, readReplayHead: deps.validatedReplayHead,
          }));
          if (speculativeResult !== null && !validSpeculativeReceipt(speculativeResult)) {
            speculativeResult = unknownSpeculativeCommit();
          }
        }
      } catch {
        speculativeResult = unknownSpeculativeCommit();
      }
      speculativePreparation = null;
      if (speculativeResult === null && !await beforePublish()) speculativeResult = stale();
      execution = speculativeResult === null
        ? await executeStep(action, shadow)
        : { result: speculativeResult, failed: speculativeResult.speculativeCommit === 'unknown' };
    } else {
      execution = await executeStep(action, shadow);
    }
    if (deps.speculativeExecution !== undefined && speculativePreparation !== null) {
      clearSpeculativeExecution(true);
    }
    const executed = execution.result;
    reconcileCausal?.(executed);
    const recoveryUnconfirmed = !!recoveryDispatch(action) && !settleRecoveryAction(action, executed, now());
    if (recoveryUnconfirmed && (executed.physicalDispatches !== 0 || executed.commitEvidence?.boundaryCrossed ||
        executed.outcome === 'progress')) unknownWorkflowRecovery = true;
    // Capture terminal state before giving any host callback the receipt.
    const speculativeUnknown = executed.speculativeCommit === 'unknown';
    const formUnknown = executed.browserFormCommit === 'unknown';
    if (inspectChoice && action.kind === 'click' && Object.hasOwn(action.payload ?? {}, 'value') &&
        executed.outcome === 'progress' && executed.browserChoiceConfirmed === true) {
      verifiedChoice = true;
      verifiedChoiceRevision = dispatchRevision;
    }
    if (deps.eodaRuntime !== undefined) {
      try { deps.eodaRuntime.settle(executed, executed.physicalDispatches ?? null); } catch { /* final EODA snapshot retains honest unknown state */ }
    }
    if (!execution.failed && !executed.dispatchFreshness && deps.predictiveOutcome && predictiveOutcomeCandidate !== null) {
      try {
        const outcome = deps.predictiveOutcome.arm({
          actionSignature: predictiveOutcomeCandidate.actionSignature,
          sourceType: predictiveOutcomeCandidate.sourceType,
          expectedType: predictiveOutcomeCandidate.expectedType,
          probability: predictiveOutcomeCandidate.probability,
          modelEvidence: predictiveOutcomeCandidate.modelEvidence,
          conflicts: predictiveOutcomeCandidate.conflicts,
          predictionNodeId: predictiveOutcomeCandidate.predictionNodeId,
          sessionId: predictiveOutcomeCandidate.sessionId,
          surface: predictiveOutcomeCandidate.surface,
          physicalDispatches: executed.physicalDispatches ?? 0,
          at: now(),
        });
        if (outcome !== null && deps.evidenceGraph) {
          recordPredictiveOutcomeEvidence(deps.evidenceGraph, outcome, {
            sessionId: deps.pilotId ?? '_anon',
            surface: deps.evidenceSurface?.() ?? null,
            at: now(),
          });
        }
      } catch { /* forecast reconciliation is an observation sidecar */ }
    }
    nativeEmit({
      type: 'outcome',
      at: now(),
      outcome: executed.outcome,
      ...(typeof executed.physicalDispatches === 'number' ? { physicalDispatches: executed.physicalDispatches } : {}),
    });
    const inputHoldPhysicalAction = isPhysicalInputHoldAction(action.kind);
    const physicalAction = !isInputHoldAction(action.kind) && ((executed.physicalDispatches ?? 0) > 0 ||
      ['click', 'type', 'scroll', 'hotkey', 'drag', 'macro', 'recall_skill', 'switch_window', 'mcp_invoke', 'cli_invoke'].includes(String(action.kind)));
    if (physicalAction) {
      verifierRecord({
        kind: 'system',
        scope: 'process',
        status: executed.outcome === 'progress' ? 'pass' : executed.outcome === 'error' ? 'error' : 'fail',
        trusted: true,
        independent: true,
        sourceRef: `autonomy:execute:${stepsTaken}`,
        at: now(),
        surface: verifierSurface(),
        summary: `outcome=${executed.outcome}`,
      });
      if (executed.verification) {
        const verification = executed.verification;
        const observed = [verification.roiChanged, verification.expectedHit, verification.roiOcrChanged, verification.fullscreenChanged]
          .some(value => value === true);
        const knownFalse = [verification.roiChanged, verification.expectedHit, verification.roiOcrChanged, verification.fullscreenChanged]
          .some(value => value === false);
        verifierRecord({
          kind: 'pixel',
          scope: 'process',
          status: verification.degraded.length > 0 || (!observed && !knownFalse)
            ? 'unavailable'
            : observed
              ? 'pass'
              : verification.noise ? 'unavailable' : 'fail',
          trusted: true,
          independent: true,
          sourceRef: `autonomy:pixel:${stepsTaken}`,
          at: now(),
          surface: verifierSurface(),
          summary: `degraded=${verification.degraded.join('+')}`,
        });
      }
    }
    if (inputHoldPhysicalAction) {
      const report = inputHoldVerifierReport(action, executed, {
        step: stepsTaken,
        at: now(),
        surface: verifierSurface(),
      });
      if (report !== null) verifierRecord(report);
    }
    const uncertain = speculativeUnknown || formUnknown;
    const acknowledged = tutorialGate.authorization === null ||
      await acknowledgeTutorialStep(tutorialGate.port, tutorialGate.authorization, executed);
    if (uncertain || execution.publicationBusy) {
      clearAnticipatoryPlan(true);
      unknownPublication = speculativeUnknown;
      unknownFormWrite = formUnknown;
      lastPhase = 'blocked';
      summaryCore = (uncertain ? '提交结果未知，动作可能已生效，停止重试并等待应用状态核对'
        : '另一项提交尚未结束，本次动作未派发') +
        (acknowledged ? '' : '，教程结算也未确认');
      deps.goal.addBlocker(summaryCore);
      recordStep(action, 'error', lastDhash, unknownFormWrite ? 'browser-form-commit-unknown'
        : uncertain ? 'speculative-commit-unknown' : 'publication-busy',
        validRiskTier(verdict.riskTier), uncertain ? undefined : 0);
      break;
    }
    if (recoveryUnconfirmed) {
      lastPhase = 'blocked';
      summaryCore = '恢复动作缺少可核验的执行结果，停止重试并等待应用状态核对';
      deps.goal.addBlocker(summaryCore);
      recordStep(action, 'error', lastDhash, 'workflow-recovery-outcome-unconfirmed',
        validRiskTier(verdict.riskTier), executed.physicalDispatches,
        { observationEvidence: executed.observationEvidence, commitEvidence: executed.commitEvidence });
      break;
    }
    if (!acknowledged && tutorialGate.authorization !== null) {
      recordStep(
        action,
        executed.outcome,
        lastDhash,
        `教程 ${tutorialGate.authorization.source}:${tutorialGate.authorization.stepId} 结算失败，动作已执行但停止后续派发`,
        validRiskTier(verdict.riskTier),
        executed.physicalDispatches,
        executed,
      );
      break;
    }
    if (execution.failed) {
      clearAnticipatoryPlan(true);
      clearSpeculativeExecution(true);
      recordStep(action, 'error', lastDhash, executed.note, validRiskTier(verdict.riskTier),
        executed.physicalDispatches, executed);
      if (executionFailureGuard()) break;
      if (advanceGoal()) break;
      continue;
    }
    // A dispatched effect and its acknowledgement must settle, even when
    // their wait consumed the entire budget. Keep its trace and do not retry.
    if (deadline.expired('execution')) {
      recordStep(action, executed.outcome, lastDhash, executed.note, validRiskTier(verdict.riskTier),
        executed.physicalDispatches, executed);
      break;
    }
    const executionUpdate = await consumeSemanticUpdates();
    if (executionUpdate === 'break') {
      clearAnticipatoryPlan(true);
      clearSpeculativeExecution(true);
      // The physical action already happened. Preserve that truth in the
      // trajectory even though the post-dispatch semantic update stopped the
      // run; criteria evidence from the old revision must not be replayed.
      recordStep(
        action,
        executed.outcome,
        lastDhash,
        `${decision.note ?? ''}；${summaryCore}`.trim(),
        validRiskTier(verdict.riskTier),
        executed.physicalDispatches,
        executed,
      );
      break;
    }
    if (executionUpdate === 'continue') {
      clearAnticipatoryPlan(true);
      clearSpeculativeExecution(true);
      const updateNote = semanticUpdateHistory[semanticUpdateHistory.length - 1];
      recordStep(
        action,
        executed.outcome,
        lastDhash,
        updateNote ? `${decision.note ?? ''}；语义更新 ${updateNote.source}:${updateNote.id}，旧证据作废`.trim() : decision.note,
        validRiskTier(verdict.riskTier),
        executed.physicalDispatches,
        executed,
      );
      continue;
    }
    if (executed.dispatchFreshness === 'stale') {
      clearAnticipatoryPlan(true);
      clearSpeculativeExecution(true);
      rejectStaleDispatch(action, snapshot, executed.note);
      continue;
    }
    preDispatchInvalidations = 0;

    // ⑧ 验证：步入轨迹（分层盖章）+ 判据证据逐条回填目标机
    const evidenceCurrent = criteriaRecord(
      action,
      executed,
      decision,
      verdict,
      !semanticRevisionChangedSince(dispatchRevision),
    );
    const continuationPlan = pendingAnticipatoryAction === action ? pendingAnticipatoryPlan : null;
    if (evidenceCurrent && continuationPlan !== null) {
      armAnticipatoryPlan(continuationPlan, action, snapshot, executed.outcome);
    } else {
      clearAnticipatoryPlan(true);
    }
    for (const evidence of executed.criteriaEvidence ?? []) {
      verifierRecord({
        kind: 'ocr',
        scope: 'criterion',
        criterionIndex: evidence.index,
        status: evidence.status === 'met' ? 'pass' : 'fail',
        trusted: true,
        independent: false,
        sourceRef: `autonomy:criteria:${evidence.index}`,
        at: now(),
        surface: verifierSurface(),
        summary: `status=${evidence.status}`,
      });
    }
    nativeEmit({
      type: 'verification',
      at: now(),
      ...(Array.isArray(executed.criteriaEvidence) ? { criteriaEvidence: executed.criteriaEvidence } : {}),
    });
    const postCriteriaRevision = semanticRevision();
    if (!evidenceCurrent || (dispatchRevision !== null && postCriteriaRevision !== null
      && postCriteriaRevision !== dispatchRevision)) {
      clearSpeculativeExecution(true);
      refreshSpec();
      observedRevision = postCriteriaRevision;
      continue;
    }

    // ⑧′ W8-B4 正反判据同帧复核（ΠΑΝ-61：当帧强制重采 + 全文未截断语料）
    if (!await criteriaReview(postCriteriaRevision, lastGateEligibility === 'no-impact')) {
      try { deps.anticipatoryPolicyTree?.invalidate('post-action-review-failed'); } catch { /* bounded sidecar */ }
      clearSpeculativeExecution(true);
      refreshSpec();
      observedRevision = semanticRevision();
      continue;
    }
    taskStateSync();

    // ⑨ 进化位：tick 后终局评估（终局相即熔断）
    if (deadline.expired('criteria') || await finalEvaluation()) break;
    if (executionFailureGuard()) break;

    // ⑨′ p-周期震荡升级：progress 交织循环（宪法卡死律盲区）⇒ 提前升级人工
    if (oscillationGuard()) break;
  }

  // OCR and an already-satisfied page cannot stand in for this run's write.
  // Never promote a failed run. A lost terminal lookup also blocks replay.
  if (inspectChoice && (lastPhase as GoalPhase) === 'achieved') {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = false;
    const revision = semanticRevision();
    if (verifiedChoice && revision !== null && verifiedChoiceRevision === revision &&
        deps.webBrowserChoice === boundChoice && boundChoice?.checkChoiceSettlement === inspectChoice) {
      try {
        const end = performance.now() + 1_500;
        const expired = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 1_500); });
        const proof = await deadline.observe('application-review', () => Promise.race([inspectChoice.call(boundChoice), expired]));
        current = proof?.status === 'confirmed' && performance.now() < end && semanticRevision() === revision &&
          deps.webBrowserChoice === boundChoice && boundChoice?.checkChoiceSettlement === inspectChoice;
      } catch { /* No current proof. */ }
      finally { clearTimeout(timer); }
    }
    if (!current) {
      unknownFormWrite = verifiedChoice;
      lastPhase = 'blocked';
      summaryCore = '应用操作缺少本轮写入和当前业务记录的双重确认';
      deps.goal.addBlocker(summaryCore);
    }
  }
  if (deadline.expired('completion')) {
    clearSpeculativeExecution(true);
    clearAnticipatoryPlan(true);
    if (verifiedChoice) unknownFormWrite = true;
    if (!unknownPublication && !unknownFormWrite && (lastPhase as GoalPhase) !== 'blocked') {
      lastPhase = 'aborted';
      summaryCore = `任务时间预算已耗尽（${deadline.expiredAt}），停止派发`;
    } else if (unknownFormWrite) {
      lastPhase = 'blocked';
      summaryCore = '时间预算已耗尽，应用操作需只读核对';
    }
  }
  if (!summaryCore) summaryCore = lastReason ? `目标机判定：${lastReason}` : '循环收敛退出';

  // W4-0（B 接线）：失败终局相铸岔路卡（W3-6）—— goal 落入 failed/aborted 且
  // 岔路账端口在场时，取失败前最近的可岔步铸三候选卡（归因报告缺席 ⇒ unknown
  // 诚实兜底），卡片经 lastBranchCard() 出口供换支重放（applyBranchChoice）与
  // 审计消费。纯旁路 —— PilotResult 既有字段分毫不动；故障吞掉绝不炸环。
  //（finalPhase 的宽化拷贝：lastPhase 经闭包赋值，TS 控制流不知道 —— as 还原
  //  GoalPhase 全域让 failed 比较合法。）
  const w4FinalPhase = lastPhase as GoalPhase;
  if (w4Branch !== null && typeof w4Branch.generateCard === 'function' &&
      (w4FinalPhase === 'failed' || w4FinalPhase === 'aborted')) {
    try {
      // 铸卡 null（无可岔步）⇒ 清域不留旧卡（无卡不伪造 —— 诚实降级）
      const minted = w4Branch.generateCard({ phase: w4FinalPhase, reason: lastReason, now });
      if (minted !== null) w4LastCardByPilot.set(steerPilotKey, minted);
      else w4LastCardByPilot.delete(steerPilotKey);
      w4TouchPilotDomain(steerPilotKey);
    } catch {
      w4LastCardByPilot.delete(steerPilotKey); // 铸卡故障吞掉 —— 无卡不伪造（诚实降级）
    }
    // W5-5（缝3）：铸卡同步注入在役 steer 会话（steer_answer 岔路模式的持有面 ——
    // 无持有面则 W4-0 的卡只能经 lastBranchCard() 出口审计，用户单键换支的通道
    // 断头）。会话在场且持有面可用才注入；注入是旁路（换支是增益不是依赖），
    // 故障吞掉绝不炸环。steer 未点亮 ⇒ 无会话 ⇒ 卡仍在册（审计面不受影响）。
    const w4MintedCard = w4LastCardByPilot.get(steerPilotKey) ?? null;
    if (w4MintedCard !== null && w4SteerSession !== null &&
        typeof w4SteerSession.holdBranchCard === 'function') {
      try {
        w4SteerSession.holdBranchCard(w4MintedCard);
      } catch {
        /* 持有面故障吞掉 —— 卡仍在 lastBranchCard() 出口在册 */
      }
    }
  }

  let metCount = 0;
  for (const status of criteriaStatus.values()) {
    if (status === 'met') metCount++;
  }

  const finalTaskState = taskStateSnapshot();
  taskStateEvidenceSync();
  const finalDecisionState = (await decisionStateSync()) ?? lastDecisionState;
  let finalEoda: EodaSnapshot | undefined;
  if (deps.eodaRuntime !== undefined) {
    try {
      deps.eodaRuntime.close(now());
      finalEoda = deps.eodaRuntime.fold(now()) ?? deps.eodaRuntime.snapshot();
    } catch {
      try { finalEoda = deps.eodaRuntime.snapshot(); } catch { /* EODA snapshot is an opt-in audit sidecar */ }
    }
  }
  let finalObservationActions: ObservationActionSnapshot | undefined;
  if (deps.observationActions) {
    try { finalObservationActions = deps.observationActions.snapshot(); } catch { /* observation ledger is an observation sidecar */ }
  }
  const finalObservationBudget = observationBudgetSnapshot();
  let finalCommitContracts: CommitContractSnapshot | undefined;
  if (deps.commitContracts) {
    try { finalCommitContracts = deps.commitContracts.snapshot() ?? undefined; } catch { /* commit contracts are an enforcement sidecar */ }
  }
  let finalCommitContractEvidence: CommitContractEvidenceSummary | undefined;
  if (deps.commitContractEvidence && finalCommitContracts !== undefined) {
    try {
      deps.commitContractEvidence.project(finalCommitContracts, {
        sessionId: deps.pilotId ?? '_anon',
        surface: deps.evidenceSurface?.() ?? null,
        at: now(),
      });
      finalCommitContractEvidence = deps.commitContractEvidence.summary();
    } catch { /* commit evidence projection is an observation sidecar */ }
  }
  let finalObservationActionEvidence: ObservationActionEvidenceSummary | undefined;
  if (deps.observationActionEvidence && deps.observationActions) {
    try {
      const ledger = deps.observationActions.snapshot();
      deps.observationActionEvidence.project(ledger, {
        sessionId: deps.pilotId ?? '_anon',
        surface: deps.evidenceSurface?.() ?? null,
        at: now(),
      });
      finalObservationActionEvidence = deps.observationActionEvidence.summary();
    } catch { /* observation evidence projection is a sidecar */ }
  }
  let finalPredictiveOutcome: PredictiveOutcomeSummary | undefined;
  if (deps.predictiveOutcome) {
    try {
      const unfinished = deps.predictiveOutcome.finish(now());
      if (unfinished !== null && deps.evidenceGraph) {
        recordPredictiveOutcomeEvidence(deps.evidenceGraph, unfinished, {
          sessionId: deps.pilotId ?? '_anon',
          surface: deps.evidenceSurface?.() ?? null,
          at: now(),
        });
      }
      finalPredictiveOutcome = deps.predictiveOutcome.summary();
    } catch { /* forecast reconciliation is an observation sidecar */ }
  }
  let finalAnticipatoryPolicyTree: AnticipatoryPolicyTreeSnapshot | undefined;
  if (deps.anticipatoryPolicyTree) {
    try { finalAnticipatoryPolicyTree = deps.anticipatoryPolicyTree.snapshot(); } catch { /* anticipatory planning is an observation sidecar */ }
  }
  if (speculativePreparation !== null) clearSpeculativeExecution(true);
  let finalSpeculativeExecution: SpeculativeExecutionSnapshot | undefined;
  if (deps.speculativeExecution) {
    try { finalSpeculativeExecution = deps.speculativeExecution.snapshot(); } catch { /* speculative execution is an opt-in sidecar */ }
  }
  let finalEvidenceGraphAudit: EvidenceGraphAuditSummary | undefined;
  if (deps.evidenceGraphAudit === true && deps.evidenceGraph) {
    try {
      const audit = auditEvidenceGraphSnapshot(deps.evidenceGraph.snapshot(), { asOf: now() });
      if (audit !== null) finalEvidenceGraphAudit = summarizeEvidenceGraphAudit(audit);
    } catch { /* evidence graph audit is a read-only observation sidecar */ }
  }
  let finalClaimSupport: ClaimSupportSnapshot | undefined;
  if (deps.claimSupportGate !== undefined) {
    try {
      if (deps.taskState === undefined || deps.evidenceGraph === undefined || deps.taskStateEvidence === undefined) {
        finalClaimSupport = evaluateClaimSupport({});
      } else {
        const evaluated = deps.claimSupportGate.evaluate({
          taskState: deps.taskState.snapshot(),
          evidenceGraph: deps.evidenceGraph.snapshot(),
          spec,
          asOf: now(),
        });
        finalClaimSupport = verifyClaimSupportSnapshot(evaluated) ? evaluated : evaluateClaimSupport({});
      }
    } catch {
      finalClaimSupport = evaluateClaimSupport({});
    }
    if (finalClaimSupport.verdict === 'fail' && (lastPhase as GoalPhase) === 'achieved') {
      const detail = finalClaimSupport.diagnostics.map(row => row.code).slice(0, 8).join(',') || 'invalid-input';
      lastPhase = 'failed';
      summaryCore = `claim 级证据支持闸门失败：${detail}`;
    }
  }
  const causalRun = deps.causalRun?.report();
  const result: PilotResult = {
    ...(causalRun ? { causalRun } : {}),
    phase: lastPhase,
    steps: stepsTaken,
    durationMs: Math.max(0, now() - startAt, deadline.expiredAt ? Math.floor(performance.now() - started) : 0),
    ...(deadline.expiredAt ? { deadlineStage: deadline.expiredAt } : {}),
    trajectory,
    summary: `终局 ${lastPhase}：${summaryCore}，共执行 ${stepsTaken} 步，达成判据 ${metCount}/${criteriaTotal}。`,
    escalated,
    ...(finalTaskState !== undefined ? { taskState: finalTaskState } : {}),
    ...(finalObservationActions !== undefined ? { observationActions: finalObservationActions } : {}),
    ...(finalObservationBudget !== undefined ? { observationBudget: finalObservationBudget } : {}),
    ...(finalCommitContracts !== undefined ? { commitContracts: finalCommitContracts } : {}),
    ...(finalCommitContractEvidence !== undefined ? { commitContractEvidence: finalCommitContractEvidence } : {}),
    ...(finalDecisionState !== undefined ? { decisionState: finalDecisionState } : {}),
    ...(finalEoda !== undefined ? { eoda: finalEoda } : {}),
    ...(latestSemanticUpdateArbitration !== undefined ? { semanticUpdateArbitration: latestSemanticUpdateArbitration } : {}),
    ...(finalClaimSupport !== undefined ? { claimSupport: finalClaimSupport } : {}),
    ...(finalObservationActionEvidence !== undefined ? { observationActionEvidence: finalObservationActionEvidence } : {}),
    ...(finalPredictiveOutcome !== undefined ? { predictiveOutcome: finalPredictiveOutcome } : {}),
    ...(finalAnticipatoryPolicyTree !== undefined ? { anticipatoryPolicyTree: finalAnticipatoryPolicyTree } : {}),
    ...(finalSpeculativeExecution !== undefined ? { speculativeExecution: finalSpeculativeExecution } : {}),
    ...(unknownPublication ? { speculativeCommit: 'unknown' as const } : {}),
    ...(unknownFormWrite ? { browserFormCommit: 'unknown' as const } : {}),
    ...(unknownWorkflowRecovery ? { workflowRecoveryCommit: 'unknown' as const } : {}),
    ...(finalEvidenceGraphAudit !== undefined ? { evidenceGraphAudit: finalEvidenceGraphAudit } : {}),
    ...(lastCapabilityRoute !== undefined ? { capabilityRoute: lastCapabilityRoute } : {}),
  };
  const nativePhase = lastPhase as GoalPhase;
  const nativeStatus = nativePhase === 'achieved' || nativePhase === 'failed' ||
    nativePhase === 'aborted' || nativePhase === 'blocked'
    ? nativePhase
    : 'failed';
  nativeEmit({ type: 'finish', at: now(), status: nativeStatus, reason: summaryCore });
  if (escalated) result.escalateReason = escalateReason;
  // W1-3 记账出口：门控触发过（触发/跳过/唤醒三本账）即追加总汇报；未触发 ⇒
  // summary 逐字节不变 —— 零回归红律（端口缺席的生产路径恒零触发）
  if (gateProbes > 0) {
    result.summary += `免看门控：触发 ${gateProbes} 次，跳过 ${gateSkips} 次，唤醒 ${gateWakes} 次。`;
  }
  // W3-7 记账出口：探索拦截发生过才追加总汇报；未触发 ⇒ summary 逐字节不变
  // —— 零回归红律（端口缺席/关闭的生产路径恒零触发）
  if (w3ExploreSubs > 0) {
    result.summary += `W3-7 探索拦截：替代升级 ${w3ExploreSubs} 次。`;
  }
  // ΠΑΝ-59 记账出口：构造降级阻塞清账发生过才追加总汇报（放行留痕）
  if (pan59Cleared && pan59Note !== '') {
    result.summary += pan59Note + '。';
  }
  if (deps.continuationCarriers && deps.taskState && deps.evidenceGraph) {
    try {
      const narrative = buildBehaviorNarrative(result, {
        ...(finalStateObservation !== undefined ? { finalState: finalStateObservation } : {}),
        goal: spec.goal,
      });
      const snapshot = continuationCarrierSync({
        ...(finalEvidenceGraphAudit !== undefined ? { evidenceAudit: finalEvidenceGraphAudit } : {}),
        ...(narrative !== null ? { behaviorNarrative: narrative } : {}),
      });
      if (snapshot !== undefined) result.continuationCarriers = snapshot;
      if (latestContinuationCompaction !== undefined) result.continuationCompaction = latestContinuationCompaction;
    } catch { /* continuation carriers are an observation/planning sidecar */ }
  }
  if (deps.workflowStages && deps.workflowStagePlan && deps.taskState && deps.evidenceGraph) {
    try {
      const narrative = buildBehaviorNarrative(result, {
        ...(finalStateObservation !== undefined ? { finalState: finalStateObservation } : {}),
        goal: spec.goal,
      });
      const bound = foldWorkflowStages(deps.workflowStages, {
        plan: deps.workflowStagePlan,
        taskState: deps.taskState.snapshot(),
        evidenceGraph: deps.evidenceGraph.snapshot(),
        ...(finalEvidenceGraphAudit !== undefined ? { evidenceAudit: finalEvidenceGraphAudit } : {}),
        ...(narrative !== null ? { behaviorNarrative: narrative } : {}),
        asOf: now(),
      }, deps.evidenceSurface?.() ?? null);
      if (bound) Object.assign(result, bound);
    } catch { /* workflow stages are an observation/planning sidecar */ }
  }
  // 环终复位震荡观测环（释放 per-run LRU 槽 —— 与环起复位同律，故障吞掉绝不炸环）
  try { oscillationTracker.reset(oscillationKey); } catch { /* 旁路复位故障吞掉 */ }
  return result;
}

/**
 * 自主闭环入口（识别→判断→宪法→执行→验证→进化的主脉，循环律详见 driveLoop 注释）。
 * 防弹承诺：本函数对任何依赖异常都绝不向外抛 —— 漏网异常也收敛为 failed 的 PilotResult。
 * @param deps 全部外部依赖（感知/策略/执行/目标机/宪法/观察者/睡眠/时钟）
 * @param opts.maxSteps 本轮续跑步数上限（覆盖 spec.maxSteps，末级回退 24）
 * @param opts.settleMs wait 动作沉降毫秒（缺省 300）
 * @param opts.initialTrajectory 断点前轨迹；只参与历史/审计，不消耗本轮步数与时间预算
 * @param opts.initialSemanticUpdates 已消费更新史；只恢复策略解释与去重，不重放修订/确认
 * @param opts.initialSemanticSeenIds 独立持久去重账；最多恢复 4096 个 ID，不重放修订/确认
 * @returns PilotResult —— phase/steps/durationMs/trajectory/summary/escalated(+/escalateReason)
 */
export async function runAutonomousLoop(
  deps: AutonomyDeps,
  opts?: {
    maxSteps?: number;
    settleMs?: number;
    initialTrajectory?: readonly StepRecord[];
    initialRecovery?: readonly DurableActionLifecycleRecovery[];
    initialInputHoldRecovery?: readonly InputHoldRecovery[];
    initialSemanticUpdates?: readonly TaskSemanticUpdate[];
    initialSemanticSeenIds?: readonly string[];
    initialTaskState?: TaskStateSnapshot;
    initialObservationActions?: ObservationActionSnapshot;
  },
): Promise<PilotResult> {
  try {
    return await driveLoop(deps, opts);
  } catch (err) {
    // 最后防线：任何漏网异常收敛为 failed 结果 —— 本模块对外绝不抛
    return {
      phase: 'failed',
      steps: 0,
      durationMs: 0,
      trajectory: [],
      summary: `终局 failed：闭环遭遇未预期异常（${errText(err)}），共执行 0 步，达成判据 0/0。`,
      escalated: false,
    };
  } finally {
    setPredictiveResidual(deps.predictiveResidualState, null);
    try { deps.evidenceGraphStore?.save(); } catch { /* persistence is an observation sidecar */ }
    try { deps.taskStateStore?.save(); } catch { /* task-state persistence is an observation sidecar */ }
    try {
      const surface = deps.evidenceSurface?.() ?? null;
      deps.observationActionStore?.save({ sessionId: deps.pilotId ?? '_anon', surface });
    } catch { /* observation-action persistence is an observation sidecar */ }
    try {
      await deps.releaseInputHolds?.('autonomy-run-end');
    } catch {
      // TTL 是最终兜底；清理失败不得改写本轮结局。
    }
  }
}
