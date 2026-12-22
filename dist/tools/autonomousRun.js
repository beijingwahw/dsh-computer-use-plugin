// src/tools/autonomousRun.ts
// W6-2 结构性保留（doctor smell.over-engineering 登记）：autonomous_run 单工具面 —— 参数 schema/发射/遥测记录/结果铸造同链路内聚，拆分收益低于工具面碎片化代价。
// 纪元 Φ（自主智能环工具面）：autonomous_run 元工具 —— 让「自主识别 → 自主判断
// → 自主执行」成为一次调用的产品能力。铸 GoalSpec → buildAutonomyStack 组装
// 十器官栈 → runAutonomousLoop 跑环 → auditTrajectory 自审 → EvolutionEngine
// 进化（模块级单例，跑一次聪明一次）→ toolResult 工厂锚点汇报。
// 宪法升级（审批/否决）⇒ ACTION_REQUIRED 请人类裁决；未达成 ⇒ FAILED；
// 绝不抛异常；deps 注入口（RuntimeDeps）供全离线测试。
//
// 纪元 Ξ（Ξ-B 生产自监督对账）：runPilotLoop 的 execute 包装器长出观察式旁路 ——
// 快路径内核判决（verifyAfter 即时 dhash）用「慢而准」的 settle-verify 真值对账，
// 证据落 kernel/registry 的 evidenceLedger：① 免费证据恒开（判据匹配点击的
// outcome ⇒ policy.matchConfident 记账，零额外成本）；② 慢真值对账门控
// （config.kernelEvolutionEnabled === true 时对 click/type 旁路跑 waitForStableHash
// + reportEffect 得真值，与 instant 对账 ⇒ world.hammingTolerance 记账）。
// 旁路绝不影响主流程：异常全吞、关闸零等待（默认路径与现状逐字节等同）。
//
// 纪元 Σ（Σ-3 断点续跑）接线：每次运行经 PilotStore 铸档（begin 铸 token →
// onStep 链式叠加步级落账 → 终局 finish 定档）；终局非 achieved ⇒ 锚点附
// resume_token，autonomy_resume(token) 可凭档复活铸态续跑（判据回放，不重核
// 已 met 判据）。缺省（autonomyTracePath 空）为纯内存档 —— 行为不变，仅失去
// 跨进程续跑。跑环主体抽成 runPilotLoop 供 autonomy_resume 复用（同一套栈组装
// /进化/锚点契约）。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { isPointEndpoint } from '../vlm/pointGrounding.js';
import { isNativeCriterion, iconCriterionTarget } from '../autonomy/criteriaEval.js';
import { boundTransfer } from '../autonomy/browserTarget.js';
import { foldWorkflowStages } from '../autonomy/stageContract.js';
import { recoveryDispatch } from '../autonomy/workflowRecoveryDispatch.js';
import { bindBrowserState, checkBrowserSettlement } from '../autonomy/browserState.js';
import { browserTextMarker } from '../autonomy/browserText.js';
import { menuSteps } from '../autonomy/browserMenu.js';
import { maxMonthTurns } from '../autonomy/browserCalendar.js';
import { maxPages } from '../autonomy/browserPages.js';
import { placementBinding } from '../autonomy/browserPlacementDriver.js';
import { suggestionBinding } from '../autonomy/browserSuggestionDriver.js';
import { numericBinding } from '../autonomy/browserNumericDriver.js';
import { generationLimit } from '../autonomy/browserNumeric.js';
import { treeBinding } from '../autonomy/browserTreeDriver.js';
import { scrollBinding } from '../autonomy/browserScrollDriver.js';
import { reorderBinding } from '../autonomy/browserReorderDriver.js';
import { browserCriteriaRecheck, createBrowserGoal, isBrowserCriterion, parseBrowserGoal } from '../autonomy/browserGoal.js';
import { sameControlToken } from '../autonomy/controlEvidence.js';
import { matchesNativeHit } from '../autonomy/nativeLanding.js';
import { getUiTree } from '../physicalBackend.js';
import { createNativeTransfer, transferBindings } from '../autonomy/nativeTransfer.js';
import { createNativeText, matchesEditHit } from '../autonomy/nativeText.js';
import { isTextGoal, textGoalMarker } from '../autonomy/nativeTextSyntax.js';
import { createNativeReadback } from '../autonomy/nativeReadback.js';
import { planNativeGoal } from '../autonomy/nativeGoal.js';
import { createTransitionGate, planTransitions, transitionStages } from '../autonomy/nativeTransitions.js';
import { normalizeUiaPerceptionPayload } from '../autonomy/uiaPerception.js';
import { captureRuntime } from '../autonomy/runtime.surface.js';
import { AutonomousCausalRun } from '../autonomy/causalRun.js';
import { CausalSpine } from '../kernel/causalSpine.js';
import { UnresolvedBrowserContact } from '../autonomy/browserContactDeadline.js';
import { toolOk, toolErr, toolActionRequired } from '../toolResult.js';
import { buildAutonomyStack, scopedUiaReader, createLazyExecProbe, createExecute, createWebBrowserDriver, runAutonomousLoop, auditTrajectory, EvolutionEngine, GoalStateMachine, PilotStore, activeSteerSession, buildBehaviorNarrative, evaluateTrajectoryTrust, verifyContinuationCompactionSnapshot, } from '../autonomy/index.js';
import { waitForStableHash, reportEffect } from '../actionVerifier.js';
import { evidenceLedger, kernelRegistry } from '../kernel/registry.js';
import { resetVerifyGateBudget } from '../vlm/grounding.js';
// W3-4（takeGranted 续跑接线）：只读消费 approvalQueue（takeGranted/pendingSummary）
// 与 journal 步账；对账纯函数从 orchestrator 复用（单一事实源，不复制逻辑）。
import { approvalQueue } from '../approval.js';
import { journal } from '../journal.js';
import { reconcileResumeWindow } from '../orchestrator.js';
import { resolveFinalStateObserver, validateFinalStateObservation } from '../autonomy/finalStateObserver.js';
import { evaluateAutonomyRecoveryGate, } from '../autonomy/recoveryGate.js';
import { evaluateAutonomyInputHoldRecoveryGate, } from '../autonomy/inputHoldRecoveryGate.js';
/** 目标与判据的字符预算（Token 纪律：goal 是状态锚点，不是需求文档） */
const GOAL_MAX_CHARS = 500;
const CRITERION_MAX_CHARS = 200;
const CRITERIA_MAX_COUNT = 256;
/** 模块级进化引擎单例：跨轮持续进化（同进程内跑一次聪明一次） */
const evolution = new EvolutionEngine();
/**
 * ΤΕΛ-10（D-G31 三单例归零缝）：EXP4 进化单例的卸载归零面 —— 组合根
 * UNLOAD_CHECKLIST 'autonomousRun.evolution.reset' 键的消费物料（T1-6 移交
 * 方案 (b)：单例模块私有，唯一暴露面就是本函数）。EvolutionEngine.reset
 * 即其类立法的「清账重置：history 归零、权重/教训/蒸馏回到出厂（单例跨场
 * 复用时的换场闸）」—— 会话边界（热重载）执法：上一会话的运行史不跨会话
 * 混账。纯内存清账零持久化面；绝不抛（reset 本体无抛路径）。
 */
export function resetAutonomousRunEvolution() {
    evolution.reset();
}
/** 宿主策略注入只接受结构端口；非法注入必须在感知与物理动作前 fail closed。 */
function validatePolicyInjection(toolName, policy) {
    if (policy === undefined)
        return null;
    if (policy === null || typeof policy !== 'object' || typeof policy.decide !== 'function') {
        return toolErr(`${toolName} policy injection failed.`, 'Injected policy must expose a decide(ctx) function.', 'Fix the host-injected policy or omit it to use the built-in PolicyEngine; no action was executed.');
    }
    return null;
}
// ─── 纪元 Ξ（Ξ-B）：生产自监督对账的常量与纯工具 ───
/** settle 轮询间隔（ms）—— 与 settleAndVerify 的自适应等待同律（150ms 轮询） */
const SETTLE_POLL_MS = 150;
/** settle 预算缺省（ms）—— config.actionSettleMs 缺席/非法时的回退（与 config 缺省同值） */
const DEFAULT_SETTLE_MS = 400;
/** noop 相似度阈缺省 —— config.noopSimilarityThreshold 缺席/非法时的回退（与 config 缺省同值） */
const DEFAULT_NOOP_THRESHOLD = 0.97;
/** world.hammingTolerance 未注册时的容差回声（与 worldSnapshot.DEFAULT_HAMMING_TOLERANCE 同值） */
const DEFAULT_WORLD_TOLERANCE = 3;
/**
 * Ξ-B 门控读取（容忍式）：config.kernelEvolutionEnabled === true 才开慢真值对账。
 * 该字段由基建侧并行在加 —— 此处以结构化窄读消费：字段缺席/非 true/读取异常
 * 一律 falsy 关闸（缺省路径与现状逐字节等同：零额外等待、零额外截屏）。
 */
function kernelEvolutionEnabled(config) {
    try {
        return config
            ?.kernelEvolutionEnabled === true;
    }
    catch {
        return false;
    }
}
/**
 * Ξ-B 缺省慢真值神谕（真实现）：waitForStableHash(150, settleMs×4) 等稳定帧 →
 * reportEffect(beforeHash, stableHash, noopThreshold) 出真值判决。
 * reportEffect 的 effect_detected === null（指纹退化：absent/zero/length）⇒ 返回
 * null（诚实缺席 —— 退化指纹的比对是边界假信号，绝不拿来对账定罪）。
 */
function makeSettleOracle(settleMs, noopThreshold) {
    return async (beforeHash) => {
        const stable = await waitForStableHash(SETTLE_POLL_MS, settleMs * 4);
        const report = reportEffect(beforeHash, stable.hash, noopThreshold);
        if (report.effect_detected !== true && report.effect_detected !== false)
            return null;
        return { detected: report.effect_detected, distance: report.distance };
    };
}
/** 锚点里的执行附注上限（每步一句，累计截 8 条 —— 记事本不是转录本） */
const NOTES_MAX = 8;
// ─── 纪元 Σ（Σ-3）：断点续跑记账的模块级仓 ───
/** 缺省档案库：纯内存（autonomyTracePath 空 ⇒ 行为不变，token 生命周期 = 进程） */
const memoryPilotStore = new PilotStore();
/** 落盘档案库缓存：路径 → PilotStore（同路径同实例 —— 构造即重放 JSONL 铸态） */
const tracePathStores = new Map();
/**
 * 按配置取档案库（autonomous_run 与 autonomy_resume 的同一血脉）：
 * · autonomyTracePath 空/缺席 ⇒ 模块级内存档（缺省行为不变）；
 * · 非空 ⇒ 该路径的懒铸单例（首取构造即重放既有 JSONL —— 跨进程续跑由此起死回生）。
 * execute 内每次调用都经此函数读 config —— configure 换路径零额外接线。
 */
export function pilotStoreFor(config) {
    const p = config && typeof config.autonomyTracePath === 'string' ? config.autonomyTracePath.trim() : '';
    if (p === '')
        return memoryPilotStore;
    let store = tracePathStores.get(p);
    if (!store) {
        store = new PilotStore(p);
        tracePathStores.set(p, store);
    }
    return store;
}
/**
 * 跑环主体 + 自审 + 进化 + 锚点汇报（autonomous_run 与 autonomy_resume 共用脊梁）：
 * 组装链与原实现同源（buildAutonomyStack → createExecute → runAutonomousLoop →
 * auditTrajectory → EvolutionEngine.ingest），Σ-3 增两处：
 *  · onStep 链式叠加（既有 stack.onStep 在场则先记账后转调，绝不顶掉）——
 *    每步 store.recordStep（轨迹摘要 + goal.progress.criteriaStatus 深拷贝）；
 *  · 终局 store.finish（含终局判据账全量 —— 续跑回放的权威源）。
 * 仅可安全续跑的非达成终局附 resume_token。
 *
 * 纪元 Ξ（Ξ-B）：execute 包装器叠加生产自监督对账旁路（详见包装器处 JSDoc）——
 * 免费证据恒开 + 门控慢真值对账；观察式旁路绝不影响 outcome / 轨迹 / 锚点契约。
 */
export async function runPilotLoop(opts) {
    // Public resume already holds this lease while restoring the goal. A fresh
    // publishing run must exclude that reader before it can write its intent.
    // Driver discovery runs first so an invalid endpoint never opens a lease.
    return runBoundPilot(opts);
}
async function runWithPublicationLease(opts) {
    if (opts.toolName === 'autonomous_run' && (opts.deps.webBrowserChoice ||
        opts.config?.autonomyWorkflowStageRecovery === true && opts.deps.workflowStagePlan !== undefined ||
        opts.config?.autonomySpeculativeExecution === true && opts.deps.speculativeExecution?.liveCommitBoundary === true)) {
        const claim = opts.store.acquireResume(opts.token);
        if (!claim.ok)
            return toolErr('Publication unavailable.', 'The run could not acquire exclusive ownership.', 'Inspect the existing run before issuing further input.');
        try {
            if (!opts.store.refreshRecord(opts.token))
                return toolErr('Publication unavailable.', 'The run record could not be verified.', 'Inspect the application and the run log.');
            const current = opts.store.load(opts.token);
            if (!current || current.corruption || current.pendingPublication || current.speculativeCommit ||
                current.browserFormCommit || current.workflowRecoveryCommit || current.applicationChoice ||
                current.status !== 'running' || current.steps !== 0) {
                return toolErr('Publication unavailable.', 'The run is no longer a fresh reservation.', 'Verify the original operation before any new input.');
            }
            return await runPilotLoopInner({ ...opts, resumeLease: claim.lease });
        }
        finally {
            claim.lease.release();
        }
    }
    return runPilotLoopInner(opts);
}
export function workflowRecoveryRefusal(record) {
    return record?.workflowRecoveryCommit === 'unknown' || record?.pendingPublicationKind === 'workflow-recovery'
        ? toolErr('Resume refused.', 'A workflow recovery action has no confirmed receipt.', 'Check the original operation in the application. Do not replay the recovery action.', { workflow_recovery_commit: 'unknown' }) : null;
}
async function runBoundPilot(opts) {
    const policyError = validatePolicyInjection(opts.toolName, opts.deps.policy);
    if (policyError !== null)
        return policyError;
    if (opts.toolName === 'autonomy_resume' && opts.store.persistent && !opts.store.refreshRecord(opts.token)) {
        return toolErr('Resume refused.', 'Unable to verify the current publication record.', 'Inspect the run log before issuing further input.');
    }
    const resumeRecord = opts.toolName === 'autonomy_resume' ? opts.store.load(opts.token) : null;
    const recoveryRefusal = workflowRecoveryRefusal(resumeRecord);
    if (recoveryRefusal)
        return recoveryRefusal;
    if (resumeRecord?.browserFormCommit === 'unknown' || resumeRecord?.pendingPublicationKind === 'browser-form') {
        return toolErr('Resume refused.', 'A prior browser form change has no confirmed receipt.', 'Check the form and application state before any further input. Do not replay the change.', { browser_form_commit: 'unknown' });
    }
    if (resumeRecord?.applicationChoice)
        return toolErr('Resume refused.', 'An application choice is bound to its original session.', 'Use the host read-only operation lookup.');
    if (resumeRecord?.speculativeCommit === 'unknown' || resumeRecord?.pendingPublication) {
        return toolErr('Resume refused.', 'A prior live commit has no confirmed receipt.', 'Check the original operation in the application before any further input. Do not replay it.', { speculative_commit: 'unknown' });
    }
    if (opts.toolName === 'autonomy_resume' && (opts.spec.goal === textGoalMarker || opts.spec.goal === browserTextMarker ||
        opts.spec.successCriteria.some(c => /^FIELD STATE #\d+$/.test(c)))) {
        return toolErr('Field session expired.', 'Field values and identities are never replayed.', 'Review the form and preview a new run.');
    }
    if (opts.toolName === 'autonomy_resume' && transferBindings(opts.spec.goal) &&
        opts.spec.successCriteria.every(isNativeCriterion)) {
        return toolErr('Transfer evidence expired.', 'A source window and its state cannot be replayed.', 'Review the current state of both windows and preview a new run.');
    }
    if (opts.toolName === 'autonomy_resume' && transitionStages(opts.spec.goal) &&
        opts.spec.successCriteria.every(isNativeCriterion)) {
        return toolErr('Transition evidence expired.', 'Time and visibility evidence cannot be replayed.', 'Check the current screen. Start a new run for the remaining actions only.');
    }
    if (opts.toolName === 'autonomy_resume' && opts.spec.successCriteria.some(isBrowserCriterion)) {
        return toolErr('Browser evidence expired.', 'A page and its node cannot be replayed.', 'Inspect the current page before starting a fresh browser_goal.');
    }
    if (opts.toolName === 'autonomy_resume' && !opts.deps.policy && !opts.deps.targetWindowId &&
        opts.goalMachine.spec.successCriteria.some(c => iconCriterionTarget(c) !== null || isNativeCriterion(c))) {
        return toolErr('Resume requires window identity.', 'A foreground-only window binding cannot be restored.', 'Review completed steps and start a new run for the remaining criteria with a fresh windowId.');
    }
    if (opts.deps.webBrowserDriver?.choiceSettlement !== undefined && opts.deps.webBrowserChoice !== undefined)
        return toolErr('Conflicting choice drivers.', 'The application binding cannot be overridden.', 'Provide only the host-pinned browser driver.');
    if (opts.deps.webBrowserDriver === undefined || opts.deps.webBrowserChoice !== undefined) {
        return runWithPublicationLease(opts);
    }
    let driver;
    try {
        driver = await createWebBrowserDriver(opts.deps.webBrowserDriver);
    }
    catch (error) {
        return toolErr(`${opts.toolName} browser choice driver unavailable.`, `Explicit loopback CDP driver failed: ${error instanceof Error ? error.message : String(error)}`, 'No browser was started and no pixel-click fallback was used. Verify the explicit CDP endpoint and page target.');
    }
    try {
        // A concurrently started run must never inherit a temporary driver.
        const driverTimeout = opts.deps.webBrowserDriver.timeoutMs;
        const timeout = driver.checkChoiceSettlement && typeof driverTimeout === 'number' && driverTimeout > 0 &&
            driverTimeout <= 30000 && opts.deps.webBrowserChoiceTimeoutMs === undefined
            ? { webBrowserChoiceTimeoutMs: driverTimeout + 50 } : {};
        return await runWithPublicationLease({ ...opts, deps: { ...opts.deps, webBrowserChoice: driver, ...timeout } });
    }
    finally {
        try {
            await driver.close();
        }
        catch { /* best-effort cleanup */ }
    }
}
// Identity distinguishes the built-in empty reader from host OCR adapters.
const noBrowserWords = async () => [];
async function runPilotLoopInner(opts) {
    const { toolName, config, deps, spec, goalMachine, store, token } = opts;
    const resumeLease = opts.resumeLease;
    const plannedChoice = typeof deps.webBrowserChoice?.checkChoiceSettlement === 'function'
        ? deps.webBrowserChoice : undefined;
    const choiceRevision = goalMachine.specRevision;
    if (plannedChoice && (deps.browserGoal || deps.nativeText || deps.nativeReadback || deps.nativeTransfer ||
        deps.nativeTransitions || deps.surfaceDirector || deps.targetWindowId || config.dryRun || toolName !== 'autonomous_run'))
        return toolErr('Incompatible application choice session.', 'The binding requires a fresh, exclusive execution.', 'Inspect the original operation using the host read-only lookup.');
    if ((config.autonomyCommitContracts === true || deps.commitContracts !== undefined) &&
        (deps.commitContractRegistry === undefined || deps.commitStateObserver === undefined)) {
        return toolErr(`${toolName} commit contract configuration failed.`, 'Transactional commit contracts require host-injected commitContractRegistry and commitStateObserver ports.', 'Inject both host-trusted ports or disable commit contracts; no perception or physical action was executed.');
    }
    if ((config.autonomyDecisionState === true || deps.decisionState !== undefined) &&
        (deps.decisionStateSource === undefined || deps.decisionActionRegistry === undefined ||
            (deps.evidenceGraph === undefined && config.autonomyEvidenceGraph !== true))) {
        return toolErr(`${toolName} decision state configuration failed.`, 'Decision-sufficient state requires host-injected decisionStateSource and decisionActionRegistry ports plus an Evidence Graph.', 'Inject both host-trusted ports and enable or inject an Evidence Graph; no perception or physical action was executed.');
    }
    if ((config.autonomyContinuationCompaction === true || deps.continuationCompaction !== undefined) &&
        ((deps.continuationCarriers === undefined && config.autonomyContinuationCarriers !== true) ||
            (deps.taskState === undefined && config.autonomyTaskStateLedger !== true) ||
            (deps.evidenceGraph === undefined && config.autonomyEvidenceGraph !== true))) {
        return toolErr(`${toolName} continuation compaction configuration failed.`, 'Continuation compaction integrity requires Continuation Carriers, Task State Ledger, and an Evidence Graph.', 'Enable or inject all three dependencies; no perception or physical action was executed.');
    }
    if ((config.autonomyClaimSupportGate === true || deps.claimSupportGate !== undefined) &&
        ((deps.taskState === undefined && config.autonomyTaskStateLedger !== true) ||
            (deps.evidenceGraph === undefined && config.autonomyEvidenceGraph !== true) ||
            (deps.taskStateEvidence === undefined && config.autonomyTaskStateEvidence !== true))) {
        return toolErr(`${toolName} claim support configuration failed.`, 'Claim support integrity requires Task State Ledger, Evidence Graph, and Task State Evidence Projector.', 'Enable or inject all three dependencies; no perception or physical action was executed.');
    }
    if ((config.autonomyEodaLedger === true || deps.eodaLedger !== undefined || deps.eodaRuntime !== undefined) &&
        deps.eodaRuntime === undefined) {
        const eodaSurface = (() => {
            try {
                const explicit = deps.evidenceSurface?.();
                if (explicit !== undefined && explicit !== null)
                    return explicit;
            }
            catch { /* an unreadable explicit surface is not a binding */ }
            try {
                const directed = deps.surfaceDirector?.current();
                if (directed !== undefined && directed !== null)
                    return directed;
            }
            catch { /* an unreadable director is not a binding */ }
            const configured = typeof config.autonomySurface === 'string' ? config.autonomySurface.trim() : '';
            if (configured !== '' && (config.autonomySurfaceDirector === true || deps.surfaceDirector !== undefined))
                return configured;
            if (config.autonomySurfaceDirector === true || deps.surfaceDirector !== undefined)
                return null;
            try {
                const windowBound = deps.activeTargetWindowId?.() ?? deps.targetWindowId;
                if (windowBound !== undefined && windowBound !== null)
                    return windowBound;
            }
            catch { /* an unreadable window binding is not a binding */ }
            return null;
        })();
        const surfaceMissing = (config.autonomySurfaceDirector === true || deps.surfaceDirector !== undefined) && eodaSurface === null;
        if (deps.eodaAssessor === undefined || (deps.evidenceGraph === undefined && config.autonomyEvidenceGraph !== true) || surfaceMissing) {
            return toolErr(`${toolName} EODA ledger configuration failed.`, 'Evidence-bound EODA requires a host-injected eodaAssessor, an Evidence Graph, and a stable surface binding when Surface Director is enabled.', 'Inject the host-trusted assessor, enable or inject an Evidence Graph, and provide evidenceSurface, targetWindowId, or autonomySurface; no perception or physical action was executed.');
        }
    }
    if (config.autonomyTrajectoryTrustGate === true) {
        const missing = [
            ...(config.autonomyTaskStateLedger === true ? [] : ['autonomyTaskStateLedger']),
            ...(config.autonomyEvidenceGraph === true ? [] : ['autonomyEvidenceGraph']),
            ...(config.autonomyEvidenceGraphAudit === true ? [] : ['autonomyEvidenceGraphAudit']),
            ...(typeof deps.finalStateObserver === 'function' ? [] : ['finalStateObserver']),
        ];
        if (missing.length > 0) {
            return toolErr(`${toolName} trajectory trust gate configuration failed.`, `Missing required trust-gate dependencies: ${missing.join(', ')}.`, 'Enable Task State Ledger, Evidence Graph, Evidence Graph Audit, and an independent final-state observer; no action was executed.');
        }
    }
    const freshEvidenceCriteria = new Set([
        ...(Array.isArray(deps.freshEvidenceCriteria) ? deps.freshEvidenceCriteria : []),
        ...(opts.freshEvidenceCriteria ?? []),
    ]);
    let initialRecovery = [];
    let initialInputHoldRecovery = [];
    if (config.autonomyRecoveryGate === true) {
        if (config.actionSpineLifecycleDurable !== true) {
            return toolErr(`${toolName} recovery gate configuration failed.`, 'autonomyRecoveryGate requires actionSpineLifecycleDurable.', 'Enable durable Action Lifecycle journaling or disable the recovery gate; no action was executed.');
        }
        const recovery = evaluateAutonomyRecoveryGate({
            token,
            toolName,
            startedAt: opts.startedAt,
            query: deps.recoveryQuery,
        });
        if (!recovery.ok) {
            if (recovery.kind === 'dangerous') {
                return toolActionRequired(`${toolName} requires human recovery review.`, recovery.reasonCode, { recovery: { reason_code: recovery.reasonCode } }, 'Inspect the recorded surface with execution_recovery and obtain human review before any retry.');
            }
            return toolErr(`${toolName} recovery gate failed.`, recovery.message, 'Inspect durable recovery history with execution_recovery and resolve the reported integrity or correlation issue before retrying.');
        }
        deps.lifecycleRunId = recovery.runId;
        initialRecovery = recovery.recoveries;
        if (config.actionSpineInputHoldLifecycle === true) {
            if (config.actionSpineLifecycle !== true) {
                return toolErr(`${toolName} input-hold recovery configuration failed.`, 'actionSpineInputHoldLifecycle requires actionSpineLifecycle.', 'Enable Action Lifecycle or disable durable input holds; no action was executed.');
            }
            const holdRecovery = evaluateAutonomyInputHoldRecoveryGate({ query: deps.inputHoldRecoveryQuery });
            if (!holdRecovery.ok) {
                if (holdRecovery.kind === 'human-review') {
                    return toolActionRequired(`${toolName} input-hold recovery requires review.`, holdRecovery.reasonCode, { recovery: { reason_code: holdRecovery.reasonCode } }, 'Inspect input_holds/input_hold_audit and resolve the reported lease explicitly before retrying.');
                }
                return toolErr(`${toolName} input-hold recovery gate failed.`, holdRecovery.message, 'Inspect durable input-hold history with execution_recovery and resolve the integrity issue before retrying.');
            }
            initialInputHoldRecovery = holdRecovery.pending;
        }
    }
    // Under the lease, after configuration checks and before any callbacks
    // that can affect the UI. A one-shot choice must stay non-resumable.
    let publicationNonce;
    const reservation = {};
    if (plannedChoice) {
        reservation.kind = 'application-choice';
        publicationNonce = store.reservePublication(token, 'application-choice') ?? undefined;
        if (!publicationNonce)
            return toolErr('Application reservation failed.', 'No input issued.', 'Inspect the original operation using the host read-only lookup.');
    }
    // W3-0（W2-0 集成接线 · B 面补全）：每次跑环 = 独立任务边界 —— Zoom 复核
    // 预算清零。W1-8 已知取舍的补全：此前预算只挂用户回合边界与卸载清零，单一
    // 回合内多次 autonomous_run 会共享同一份 8 次复核预算（先到的 run 吃光额度，
    // 后到的 run 复核闸全数 budget-exhausted）。挂点在本脊梁（runPilotLoop）⇒
    // autonomy_resume 同律受益（续跑亦视为新任务）。旁路义务：异常吞。
    // W6R-B2（预算作用域化）：清零带任务作用域键 —— 键 = 本轮档案 token
    //（'AUTO-'+8hex，跑环出生时铸成、全局唯一；resume 续用原 token ⇒ 续跑先清
    // 同键账本再累计，恰为「续跑亦新任务」）。作用域化后并发跑环互不侵占：
    // 甲跑环的边界清零只动甲的账本，不再抹掉乙在飞跑环的复核额度。消费面同键：
    // groundElements opts.verifyTaskId 传 `pilot:<token>` 即与本边界闭环。
    try {
        resetVerifyGateBudget(`pilot:${token}`);
    }
    catch { /* 预算复位是旁路义务 */ }
    // W8-C1（pilot 键消费面终态接线 · 收口件）：跑环主权键注入 —— deps.verifyTaskId
    // 就地铸 `pilot:<token>`，环内 perceive 的缺省云脑接地面（makeDefaultGroundVlm
    // 经 createPerceive 透传，见 runtime.perceive.ts）自此把复核预算记到本任务键
    // 账本：与上方边界 resetVerifyGateBudget(`pilot:${token}`) use/reset 同键闭环
    //（起点清的账本 = 环内消费的账本 —— 缺此注入则环内消费落共用缺省账本，任务
    // 清零形同虚设）。跑环主权：本键恒由脊梁铸造（外部若注入他键会让 reset/use
    // 分家 —— 清 A 账本、消费 B 账本，预算反而永不清零；测试注入同形键
    // `pilot:<token>`（w3wire W3-B②② 先例）与本注入等价无冲突）。防御式：就地
    // 赋值不涉外部 IO，绝不抛；只辖制缺省接地面，注入 groundVlm 的调用方自带
    // 预算主权（runtime.deps.ts 同律，本键不越权）。
    deps.verifyTaskId = `pilot:${token}`;
    deps.decisionStateSessionId = token;
    deps.eodaSessionId = token;
    deps.persistSteerAmendment = () => store.recordCriteria(token, goalMachine.progress.criteriaStatus, typeof deps.now === 'function' ? deps.now() : undefined);
    // 组装闭环栈：perceive/policy/constitution 由 buildAutonomyStack 铸造
    //（deps.lastSnapshotRef 就地补挂 —— 同一 deps 对象随后铸 execute，感知/执行共享 before 帧）
    const stack = buildAutonomyStack(config, deps);
    // These modes require receipts and identity checks inside rawExecute.
    // A generic branch runner cannot stand in for those application protocols.
    if (deps.browserGoal || deps.webBrowserChoice || deps.nativeText || deps.nativeTransfer || deps.nativeReadback ||
        deps.nativeTransitions || deps.actionSpineLifecycle || deps.vepGate || stack.commitContracts || stack.decisionState) {
        delete stack.speculativeExecution;
        delete stack.validatedReplayHead;
    }
    if (deps.browserGoal && deps.policy === deps.browserGoal && deps.readWords === noBrowserWords &&
        !deps.criteriaRecheck && !deps.negativeRecheck && stack.criteriaRecheck) {
        stack.criteriaRecheck = browserCriteriaRecheck(deps.browserGoal, () => goalMachine.spec, stack.criteriaRecheck);
    }
    const executionNotes = [];
    let initialTaskState;
    if (opts.toolName === 'autonomy_resume' && config.autonomyTaskStatePersistence === true && stack.taskStateStore) {
        try {
            const loaded = stack.taskStateStore.load();
            if (loaded.ok && loaded.loaded)
                initialTaskState = stack.taskState?.snapshot();
        }
        catch { /* task-state persistence is an observation sidecar */ }
    }
    let initialObservationActions;
    if (opts.toolName === 'autonomy_resume' && config.autonomyObservationActionPersistence === true
        && stack.observationActionStore && stack.observationActions) {
        try {
            const loaded = stack.observationActionStore.load({
                sessionId: token,
                surface: stack.evidenceSurface?.() ?? null,
            });
            if (loaded.ok && loaded.loaded)
                initialObservationActions = stack.observationActions.snapshot();
        }
        catch { /* observation-action persistence is an observation sidecar */ }
    }
    // ── W3-4（takeGranted 续跑接线）：重入消费 —— W2-1 H4 遗留的执行侧闭环 ──
    //
    // 双通道法则（防御式绝不抛，全部旁路义务）：
    //   · 执行通道在场（deps.resumeGranted）⇒ takeGranted 消费一条已批条目：
    //     先以 entry.stepCursor 对账 journal 步账（orchestrator 的同一纯函数 ——
    //     reconcileResumeWindow：无 cursor/无账/cursor 越界 ⇒ 保守全量重规划，
    //     其余 ⇒ 只重演 cursor 之后的步骤），对账结果随条目交执行通道；
    //   · 执行通道缺席 ⇒ 只读 pendingSummary 审计提示（grantedAwaitingResume
    //     计数 > 0 才注记）—— 不消费：跑环无法担保已批动作形状被精确派发，
    //     消费而不执行 = 白烧用户同意（保守方向：条目留队等 orchestrator 消费）。
    try {
        if (!plannedChoice && typeof deps.resumeGranted === 'function') {
            const granted = approvalQueue.takeGranted();
            if (granted) {
                let ledger = 0;
                try {
                    ledger = journal.list(false).length;
                }
                catch {
                    ledger = 0;
                }
                const rec = reconcileResumeWindow(granted.entry?.stepCursor, ledger);
                let note = '';
                try {
                    note = await deps.resumeGranted({
                        entry: granted.entry,
                        executionToken: granted.executionToken,
                        reconciliation: rec,
                    });
                }
                catch (e) {
                    note = `resume executor fault: ${e instanceof Error ? e.message : String(e)}`;
                }
                const mode = rec.mode === 'replay-window'
                    ? `replay-window(cursor=${rec.cursor}, window=${rec.windowSize})`
                    : `full-replan(${rec.reason})`;
                executionNotes.push(`[Resume] 已批队列条目 ${granted.entry?.id ?? 'unknown'} 续跑消费（对账：${mode}；令牌已铸造）：` +
                    `${typeof note === 'string' ? note.slice(0, 300) : ''}`.slice(0, 500));
            }
        }
        else {
            const summary = approvalQueue.pendingSummary();
            if (summary.grantedAwaitingResume > 0) {
                executionNotes.push(`[Resume] ${summary.grantedAwaitingResume} 条已批队列条目待续跑 —— 经 start_complex_task（orchestrator 续跑消费）执行，` +
                    `或为 autonomous_run 注入 AutonomousRunDeps.resumeGranted 执行通道。`.slice(0, 500));
            }
        }
    }
    catch {
        /* 续跑是旁路：任何故障零注记零影响（绝不炸环） */
    }
    // ── W5-5（缝1）：steer B 应答回灌 —— 在役 steer 会话的修订判据重放进本轮目标机 ──
    //
    // 闭环语义：上一环 steer-drift 升级出题、用户应答 B（amendCriterion 已写回旧
    // 目标机）后，模型按 steer_answer 返回的重启指引（restart 字段：修订后锚点
    // 摘要 + resume 语义）重入本脊梁 —— 此处把会话账里未消费的修订判据（经会话
    // 状态传递，见 SteerAmendmentHandoff）replay 进**本轮**目标机。同 goal 匹配
    // 防御：跨目标的陈旧修订绝不回灌。旁路义务：无在役会话 / 会话无账 / 一切
    // 故障 ⇒ 零回灌零注记（与接线前逐字节一致 —— 三缝 opt-in 红律）。
    try {
        const w5Session = plannedChoice ? null : activeSteerSession(token);
        if (w5Session !== null && typeof w5Session.drainAmendments === 'function') {
            const handoffs = w5Session.drainAmendments() ?? [];
            let w5Applied = 0;
            for (const h of handoffs) {
                const am = h !== null && typeof h === 'object' ? h.amendment : undefined;
                if (am === null || am === undefined || typeof am !== 'object')
                    continue;
                if (typeof am.criterion_index !== 'number' || typeof am.to !== 'string')
                    continue;
                if (typeof h.goalText !== 'string' || h.goalText !== spec.goal) {
                    continue; // 跨 goal 防御：陈旧修订只属于出题时的那个目标
                }
                // 同 goal 重入合法，但旧修订只能作用于它出题时的同一条判据。
                if (typeof am.from !== 'string' ||
                    goalMachine.spec.successCriteria[am.criterion_index] !== am.from) {
                    continue;
                }
                try {
                    if (goalMachine.amendCriterion(am.criterion_index, am.to) === true) {
                        const persisted = store.recordCriteria(token, goalMachine.progress.criteriaStatus, typeof deps.now === 'function' ? deps.now() : undefined);
                        if (!persisted) {
                            return toolErr(`${toolName} failed.`, `Steer amendment persistence failed: ${store.lastError ?? 'criteria ledger was rejected'}.`, 'No action was executed. Check the autonomy trace storage, then start a fresh run or ' +
                                'restate the amended success criterion explicitly.');
                        }
                        w5Applied++;
                        const revisedText = goalMachine.spec.successCriteria[am.criterion_index];
                        if (typeof revisedText === 'string')
                            freshEvidenceCriteria.add(revisedText);
                    }
                }
                catch {
                    return toolErr(`${toolName} failed.`, `Steer amendment persistence failed: ${store.lastError ?? 'criteria ledger update threw'}.`, 'No action was executed. Check the autonomy trace storage, then start a fresh run or ' +
                        'restate the amended success criterion explicitly.');
                }
            }
            if (handoffs.length > 0) {
                executionNotes.push((`[Steer] B 应答回灌：修订判据 ${w5Applied}/${handoffs.length} 条已重放进本轮目标机` +
                    '（修正即新主张，状态重置未核；同 goal 匹配后回灌）').slice(0, 500));
            }
        }
    }
    catch {
        /* 回灌是旁路：任何故障零影响（绝不炸环） */
    }
    // Host-provided bindings and resumed runs do not pass through bindControlWindow.
    // Read the live criteria only after applying any pending steering amendments.
    if (!deps.policy && goalMachine.spec.successCriteria.some(isNativeCriterion)) {
        deps.localIconPerception = true;
    }
    // steer B 修订必须先于执行器判据固化；旧 spec 的同下标证据不得授权新主张。
    // MCP 是默认关闭的宿主注入面：配置关时即使调用方传入端口，执行器也不得消费。
    const executionDeps = config.autonomyMcpExecution === true && config.autonomyCliExecution === true
        ? deps
        : {
            ...deps,
            ...(config.autonomyMcpExecution === true ? {} : { mcpExecution: undefined, mcpTaskEvidence: undefined }),
            ...(config.autonomyCliExecution === true ? {} : { cliExecution: undefined, cliTaskEvidence: undefined }),
        };
    if (resumeLease) {
        executionDeps.physicalDispatchFence = () => resumeLease.isHeld() || '恢复租约已失效，取消未发送的输入';
    }
    let persistenceError = null;
    const reserve = (kind) => {
        if (persistenceError !== null)
            return false;
        if (publicationNonce) {
            if (reservation.kind === kind || reservation.kind === 'application-choice' && kind === 'browser-form')
                return true;
            persistenceError = 'An incompatible publication is already reserved';
            return false;
        }
        reservation.kind = kind;
        publicationNonce = store.reservePublication(token, kind) ?? undefined;
        if (publicationNonce)
            return true;
        persistenceError = 'Could not persist the publication reservation';
        return false;
    };
    // Each invocation owns a run ledger. The detailed runtime trace resets per action.
    // Fresh autonomous runs own the bounded multi-step selector. Resume keeps
    // the historical step contract while retaining the causal execution ledger.
    const causalRun = new AutonomousCausalRun(token, toolName === 'autonomous_run');
    const rawExecute = createExecute({
        ...executionDeps,
        causalSpine: executionDeps.causalSpine ?? new CausalSpine({ runId: token }),
        reserveBrowserFormPublication: () => reserve('browser-form'),
        spec: () => {
            if (plannedChoice && goalMachine.specRevision !== choiceRevision)
                throw new Error('Application intent changed');
            return goalMachine.spec;
        },
        freshEvidenceCriteria: [...freshEvidenceCriteria],
    });
    // ── 纪元 Ξ（Ξ-B）：生产自监督对账 —— 快路径判决 vs 慢而准 settle-verify 真值 ──
    //
    // 观察式旁路铁律（本段全部代码一字不违）：
    //   · 绝不影响主流程：对账结果只进证据账本，绝不改写 outcome / note / 轨迹 /
    //     锚点；一切异常（含恶意注入桩抛错）整体吞掉；
    //   · 免费证据恒开（零额外等待、零额外截屏 —— 纯内存记账）；
    //   · 慢真值对账门控（config.kernelEvolutionEnabled === true）：关闸时零额外
    //     等待、零额外截屏、连微任务都不添 —— 默认路径与现状逐字节等同。
    const evidenceSink = deps.kernelEvidence ?? {
        record: (o) => {
            evidenceLedger.record(o);
        },
    };
    const recordEvidence = (o) => {
        try {
            evidenceSink.record(o);
        }
        catch {
            /* 恶意桩抛错也绝不拖垮跑环 —— 旁观者纪律 */
        }
    };
    const nowMs = () => {
        try {
            return typeof deps.now === 'function' ? deps.now() : Date.now();
        }
        catch {
            return Date.now();
        }
    };
    const evolutionOn = kernelEvolutionEnabled(config);
    const settleMs = typeof config?.actionSettleMs === 'number' && Number.isFinite(config.actionSettleMs) && config.actionSettleMs > 0
        ? config.actionSettleMs
        : DEFAULT_SETTLE_MS;
    const noopThreshold = typeof config?.noopSimilarityThreshold === 'number' && Number.isFinite(config.noopSimilarityThreshold)
        ? config.noopSimilarityThreshold
        : DEFAULT_NOOP_THRESHOLD;
    const settleOracle = deps.settleOracle ?? makeSettleOracle(settleMs, noopThreshold);
    /**
     * 免费证据（恒开）：判据匹配点击（click 且 payload.matchScore 有限 —— 决策最佳
     * 得分在场，即 policy.matchConfident 内核所闸的那一族决策；弹窗确认点击不带
     * 得分，不入此账）且决策所依据的 before 快照未记降级（感知降级下的点击不作为
     * 置信匹配证据）⇒ 按 outcome 记账：progress ⇒ success:true，其余（no_effect /
     * error / regress）⇒ success:false；margin = 决策最佳得分。
     * 注：闭环契约只把 PolicyAction 递到 execute 面（decision.degraded 不随行），
     * 故「非 degraded」以可观察代理落地：matchScore 在场 + before 快照 degraded 为空。
     * ΠΑΝ-52（去删失 · 双向证据）：本函数**不得**按当前阈值过滤样本 —— 未过
     * 置信门但仍被执行的判据点击（云脑仲裁改选 / 无云脑确定性回退两径都落
     * matchScore）是「降阈」决策的唯一实证来源，其 (margin=真实得分, success)
     * 必须与过门样本同册入账（执法测试锁定：低于阈值的 margin 行在场）。阈学习
     * 自此在当前值两侧都有数据 —— 单向棘轮（只升不降）的证据结构缺陷消除。
     */
    const recordFreeEvidence = (action, outcome, beforeDegraded) => {
        const a = (action ?? {});
        if (a.kind !== 'click')
            return;
        const payload = a.payload && typeof a.payload === 'object' ? a.payload : {};
        const score = payload.matchScore;
        if (typeof score !== 'number' || !Number.isFinite(score))
            return;
        if (beforeDegraded !== null && beforeDegraded.length > 0)
            return;
        recordEvidence({
            key: 'policy.matchConfident',
            success: outcome.outcome === 'progress',
            margin: score,
            ts: nowMs(),
        });
    };
    /**
     * 慢真值对账（门控）：对 click/type 类动作，outcome 判定后旁路跑 settle 神谕
     * （缺省 waitForStableHash(150, settleMs×4) + reportEffect(before, stable, 阈)）
     * 得真值 detected；instant = outcome==='progress'；agree = instant === truth ⇒
     * 记 world.hammingTolerance：success=agree。
     * ΠΑΝ-52（margin 去内生）：margin 改记**外部可观测的原始 dhash 距离**
     * （truth.distance —— 参数扰动方向上的外部观测量：「新容差下仍判稳定的样本
     * 裕量分布」即距离分布，候选容差 t 把 distance ≤ t 判稳定）。旧口径
     * margin = distance − 当前内核容差 是对合映射 x → q − x：margin 分布随当前值
     * x 平移、校准器学得的阈 t* ≈ q − x、落回新值 x' = t* ⇒ 迭代导数 −1，参数
     * 代际振荡（C1-9 H4 —— Beta 后验压噪声振荡，压不住这种结构性翻转）。改记
     * 原始距离后 margin 分布与 x 无关 ⇒ 学得阈直接是外部判别分位 q，单调收敛。
     * before 串复用 deps.lastSnapshotRef 既有机制（感知写 / 本包装器动作前读）。
     * 神谕返回 null（指纹退化）⇒ 诚实跳过（宁缺毋错）。
     */
    const reconcileSlowTruth = async (action, outcome, beforeHash) => {
        const a = (action ?? {});
        if (a.kind !== 'click' && a.kind !== 'type')
            return;
        if (typeof beforeHash !== 'string' || beforeHash === '')
            return;
        const truth = await settleOracle(beforeHash);
        if (!truth || typeof truth.detected !== 'boolean' || !Number.isFinite(truth.distance))
            return;
        const instant = outcome.outcome === 'progress';
        const tolerance = kernelRegistry.getOrDefault('world.hammingTolerance', DEFAULT_WORLD_TOLERANCE);
        recordEvidence({
            key: 'world.hammingTolerance',
            success: instant === truth.detected,
            // ΠΑΝ-52：margin = 原始 dhash 距离（外部观测量 —— 见 reconcileSlowTruth
            // 注释的对合振荡论证）。tolerance 变量仅作即时判决对照，不入 margin。
            margin: truth.distance,
            ts: nowMs(),
        });
        void tolerance; //（保留读点 —— 判决口径的取证面；margin 域已与其解耦）
    };
    /** 对账旁路总入口：同步段（免费证据）恒开；门控关 ⇒ 返回 null（调用方零 await） */
    const selfSupervise = (action, outcome, beforeDegraded, beforeHash) => {
        try {
            recordFreeEvidence(action, outcome, beforeDegraded);
            if (!evolutionOn)
                return null; // 关闸 ⇒ 零额外等待（性能铁律）
            return reconcileSlowTruth(action, outcome, beforeHash).catch(() => undefined);
        }
        catch {
            return null; // 旁路异常全吞 —— 绝不影响主流程
        }
    };
    const execute = Object.assign(async (action) => {
        if (persistenceError !== null) {
            return { outcome: 'error', note: `Pilot persistence failed: ${persistenceError}` };
        }
        // An external cleanup must never turn an active resume into an unfenced
        // physical dispatch. Lose the lease and stop before rawExecute.
        if (resumeLease && !resumeLease.isHeld()) {
            persistenceError = 'Resume lease was lost before dispatch';
            return { outcome: 'error', physicalDispatches: 0, note: 'Resume lease lost; no physical dispatch attempted.' };
        }
        // Ξ-B before 串：动作前从共享快照槽只读取证（verifyAfter 不回写槽 ⇒ 执行归来
        // 槽内仍是 before 帧；前置读取纯为语义明确，零副作用）
        const beforeSnap = (() => {
            try {
                return deps.lastSnapshotRef?.current ?? null;
            }
            catch {
                return null;
            }
        })();
        const beforeDegraded = beforeSnap && Array.isArray(beforeSnap.degraded) ? beforeSnap.degraded : null;
        const rawBeforeHash = beforeSnap?.dhash;
        const beforeHash = typeof rawBeforeHash === 'string' && rawBeforeHash !== '' ? rawBeforeHash : null;
        if (deps.nativeText && !deps.nativeText.matches(goalMachine.spec)) {
            return { outcome: 'error', note: 'Field plan changed.' };
        }
        if (deps.nativeReadback && (goalMachine.spec.goal !== spec.goal ||
            !deps.nativeReadback.matches(goalMachine.spec.successCriteria, action))) {
            return { outcome: 'error', note: 'Native readback no longer matches the bound plan.' };
        }
        if (deps.nativeTransfer && (goalMachine.spec.goal !== spec.goal ||
            !deps.nativeTransfer.matches(goalMachine.spec.goal, goalMachine.spec.successCriteria, action))) {
            return { outcome: 'error', note: 'Transfer action no longer matches the bound fields.' };
        }
        if (deps.nativeTransitions && (!deps.nativeTransitions.matches(goalMachine.spec.successCriteria) ||
            goalMachine.spec.goal !== spec.goal || action.kind !== 'click' ||
            action.payload?.grounding !== 'native-control' || action.riskTier !== 'benign')) {
            return { outcome: 'error', note: 'Native transition no longer matches the original plan.' };
        }
        if (recoveryDispatch(action) && !reserve('workflow-recovery')) {
            return { outcome: 'error', physicalDispatches: 0, note: 'Workflow recovery reservation failed before dispatch.' };
        }
        const outcome = deps.nativeText ? await deps.nativeText.execute(action, rawExecute) : await rawExecute(action);
        if (outcome.browserFormCommit === 'unknown')
            return outcome;
        if (deps.nativeTransfer && !await deps.nativeTransfer.verify(outcome, deps.nativeReadback?.peers(outcome.selectionEvidence))) {
            return { outcome: 'error', physicalDispatches: outcome.physicalDispatches, note: 'Transfer state could not be verified.' };
        }
        if (deps.nativeTransitions && outcome.physicalDispatches === 1 && outcome.outcome === 'progress') {
            try {
                await deps.nativeTransitions.verifyResult();
            }
            catch {
                return { outcome: 'error', physicalDispatches: 1, note: 'Requested result was not verified after dispatch.' };
            }
        }
        // 新鲜度失效且零物理效果不是一次失败点击，不得污染匹配证据或触发慢真值截屏。
        if (outcome?.dispatchFreshness === 'stale')
            return outcome;
        if (outcome && typeof outcome.note === 'string' && outcome.note !== '') {
            executionNotes.push(outcome.note);
        }
        // Ξ-B 自监督对账（观察式旁路 —— outcome 原样归还，对账只落证据账本）
        const pending = selfSupervise(action, outcome, beforeDegraded, beforeHash);
        if (pending)
            await pending;
        return outcome;
    }, {
        dispatchFreshnessBoundary: rawExecute
            .dispatchFreshnessBoundary === true,
        eodaBoundary: rawExecute
            .eodaBoundary === true,
    });
    // Σ-3 步级记账：叠加在既有 onStep 链之上（先落账再转调，旁观者异常吞掉）
    const prevOnStep = stack.onStep;
    const onStep = (step) => {
        const accepted = store.recordStep(token, step, goalMachine.progress.criteriaStatus.map(c => ({ criterion: c.criterion, status: c.status })));
        if (!accepted)
            persistenceError = store.lastError ?? 'pilot step event was not persisted';
        if (prevOnStep) {
            try {
                prevOnStep(step);
            }
            catch {
                /* 叠加链上的旁观者异常吞掉 —— 记账不为旁路观察者停摆 */
            }
        }
    };
    // ── W5-5（缝3）：steer(k) 换支偏置消费 —— 在役会话的换支重放移交闭环脊梁 ──
    //
    // 用户经 steer_answer 应答支号（"2"/"B2"）后，会话武装了换支重放
    // （applyBranchChoice 的 bias 载荷 + BranchReplayController 预算执法面）；
    // 此处一次性取走（takeBranchBias），注入 runAutonomousLoop 的 steerBias 端口 ——
    // ③¼ 岔路账评分上下文经 withSteerBias 铸入 preferredActionKeys（改选偏置只改
    // 选择不改预测），每步决策既定即扣重放预算，超支诚实终止（偏置摘除原路继续）。
    // 旁路义务：无在役会话 / 无在役重放 / 一切故障 ⇒ 零注入零注记（逐字节旧路径）。
    let w5Replay = null;
    try {
        const w5Session = plannedChoice ? null : activeSteerSession(token);
        if (w5Session !== null && typeof w5Session.takeBranchBias === 'function') {
            const stepper = w5Session.takeBranchBias();
            if (stepper !== null && typeof stepper.step === 'function')
                w5Replay = stepper;
        }
    }
    catch {
        /* 换支是增益不是依赖 —— 故障零影响（绝不炸环） */
    }
    let semanticUpdateRejected = false;
    let finalState;
    const result = await runAutonomousLoop({
        ...stack,
        causalRun,
        reserveSpeculativePublication: () => reserve('speculative'),
        ...(deps.browserGoal ? { browserGoal: deps.browserGoal, policy: deps.browserGoal,
            constitution: deps.browserGoal.constitution(stack.constitution) } : {}),
        ...(deps.nativeText ? { nativeText: deps.nativeText, policy: deps.nativeText,
            constitution: deps.nativeText.constitution(stack.constitution) } : {}),
        onFinalStateObservation(observation) {
            finalState = observation === undefined ? undefined : validateFinalStateObservation(observation);
        },
        steerPilotId: token,
        execute,
        ...(deps.nativeReadback ? { nativeReadback: deps.nativeReadback } : {}),
        releaseInputHolds: rawExecute.releaseInputHolds,
        goal: goalMachine,
        onStep,
        onSemanticUpdate(update) {
            if (typeof stack.semanticUpdates?.acknowledge === 'function' && !store.persistent) {
                persistenceError = 'semantic inbox acknowledgement requires a persistent criteria ledger';
                semanticUpdateRejected = true;
                return false;
            }
            try {
                if (deps.onSemanticUpdate?.(update) === false) {
                    persistenceError = 'external semantic update criteria persistence was rejected';
                    semanticUpdateRejected = true;
                    return false;
                }
            }
            catch (err) {
                persistenceError = `external semantic update criteria persistence failed: ${err instanceof Error ? err.message : String(err)}`;
                semanticUpdateRejected = true;
                return false;
            }
            const persisted = store.recordCriteria(token, goalMachine.progress.criteriaStatus, nowMs(), update);
            if (!persisted) {
                persistenceError = store.lastError ?? 'semantic update criteria ledger was rejected';
                semanticUpdateRejected = true;
                return false;
            }
            executionNotes.push((`[Semantic] ${update.source}:${update.id} 已消费并持久化：${update.text}`).slice(0, 500));
            return true;
        },
        // W5-5（缝2）：岔路账端口的显式注入透传（buildAutonomyStack 的「显式注入
        // 优先」契约闭合 —— 缺席时 stack 内的单例适配照旧，缺省路径零变化）。
        ...(deps.branchLedger ? { branchLedger: deps.branchLedger } : {}),
        // W5-5（缝2）：岔路账支点锚 journal 面 —— 铸卡锚来自真实步账（journal 条数 +
        // 链尖），applyBranchChoice 的 verifyAnchor 由此可对卡锚强校验（锚真实可校验）。
        // journal 故障 ⇒ null（锚缺席诚实降级 —— autoPilot 侧消费点防御收敛）。
        branchAnchor: () => {
            try {
                return { journalLength: journal.list(false).length, chainTip: journal.tip };
            }
            catch {
                return null;
            }
        },
        // W5-5（缝3）：换支重放偏置步进面（在役重放在场才落键 —— 缺席 ⇒ 逐字节旧路径）
        ...(w5Replay !== null ? { steerBias: w5Replay } : {}),
    }, {
        initialTrajectory: opts.initialTrajectory,
        initialRecovery,
        initialInputHoldRecovery,
        initialSemanticUpdates: opts.initialSemanticUpdates,
        initialSemanticSeenIds: opts.initialSemanticSeenIds,
        initialTaskState,
        initialObservationActions,
    });
    let trajectoryTrust;
    let trajectoryTrustVetoed = false;
    if (config.autonomyTrajectoryTrustGate === true) {
        const trustNarrative = buildBehaviorNarrative(result, { finalState, goal: spec.goal });
        trajectoryTrust = evaluateTrajectoryTrust({
            result,
            spec,
            finalState,
            behaviorNarrative: trustNarrative,
        });
        if (trajectoryTrust.finalPhase !== result.phase) {
            const codes = trajectoryTrust.violations.filter(item => item.severity === 'critical').map(item => item.code);
            result.phase = trajectoryTrust.finalPhase;
            result.summary = `Trajectory trust gate failed: ${codes.join(',') || 'cross-source inconsistency'}; ${result.summary}`;
            trajectoryTrustVetoed = true;
        }
    }
    // W5-5（缝3）收尾记账：achieved ⇒ 重放收尾 complete；预算读数进执行注记
    //（exhausted 是终局事实 —— 超支后 complete 不改判，如实申报）。
    if (w5Replay !== null) {
        try {
            const achieved = result.phase === 'achieved';
            if (achieved)
                w5Replay.complete();
            const st = w5Replay.state();
            executionNotes.push((`[Steer] 换支重放：${st.status}（预算 ${st.stepsUsed}/${st.budgetSteps} 步已用` +
                `${achieved ? '，已随达成收尾' : ''}）`).slice(0, 500));
        }
        catch {
            /* 记账是旁路：故障绝不炸环 */
        }
    }
    const partial = finalState?.partialScore;
    const finalStateSummary = partial !== undefined
        ? `${result.summary} Final-state checkpoints: ${partial.passed}/${partial.total} passed, partial score ${partial.score}.`
        : result.summary;
    // Σ-3 终局定档：phase/summary/status + 终局判据账全量（回放的权威源）
    // 被拒修订仍在内存目标机中，终局快照只能保存最后已接受账。
    const recoveryUnknown = result.workflowRecoveryCommit === 'unknown' ||
        (reservation.kind === 'workflow-recovery' && !!publicationNonce && result.phase === 'failed' && result.trajectory.length === 0);
    const finishAccepted = store.finish(token, result.phase, finalStateSummary, typeof deps.now === 'function' ? deps.now() : undefined, semanticUpdateRejected ? undefined : goalMachine.progress.criteriaStatus, result.speculativeCommit, recoveryUnknown ? undefined : publicationNonce, result.browserFormCommit, recoveryUnknown ? { workflowRecoveryCommit: 'unknown' } : undefined);
    const unknownCommit = recoveryUnknown ? { workflow_recovery_commit: 'unknown' }
        : result.browserFormCommit === 'unknown' ? { browser_form_commit: 'unknown' }
            : result.speculativeCommit === 'unknown' ? { speculative_commit: 'unknown' } : undefined;
    if (!finishAccepted || persistenceError !== null) {
        if (plannedChoice || unknownCommit) {
            return toolErr(`${toolName} persistence failed.`, plannedChoice ? 'The application session could not be saved reliably.' :
                'The live effect is unknown and the pilot record could not be saved reliably.', 'Do not replay this action. Independently check the original operation in the application.', { ...unknownCommit, phase: result.phase, steps: result.steps });
        }
        return toolErr(`${toolName} persistence failed.`, `${persistenceError ?? store.lastError ?? 'pilot finish event was not persisted'}; ` +
            `observed phase '${result.phase}' after ${result.steps} step(s). ` +
            'No resume_token is issued because the pilot record is not durable.', 'Check autonomyTracePath and re-ground with take_screenshot before retrying. ' +
            'Actions already executed are not rolled back.');
    }
    // A one-shot application intent cannot be learned as a reusable action.
    const causalAnchor = result.causalRun ? { causal_run: result.causalRun } : {};
    if (plannedChoice) {
        const anchor = { phase: result.phase, steps: result.steps, duration_ms: result.durationMs, ...unknownCommit, ...causalAnchor };
        if (result.phase === 'achieved' && !unknownCommit)
            return toolOk('Confirmed the requested choice and its application record.', { ...anchor, browser_choice_commit: 'confirmed' }, 'No further input is needed.');
        const advice = 'Use the host read-only operation lookup. Do not replay this choice.';
        return result.escalated && result.escalateReason && !unknownCommit
            ? toolActionRequired('Application choice requires review.', result.escalateReason, anchor, advice)
            : toolErr('Application choice not verified.', finalStateSummary, advice, anchor);
    }
    // 自审 + 进化：轨迹回看 → RunRecord 入库（模块级单例）→ 即时进化读数
    const audit = auditTrajectory(result.trajectory);
    const progress = goalMachine.progress;
    const criteriaMet = progress.criteriaStatus.filter(c => c.status === 'met').length;
    const criteriaTotal = progress.criteriaStatus.length;
    const finishedRecord = store.load(token);
    const cumulativeDurationMs = finishedRecord === null
        ? result.durationMs
        : Math.max(0, finishedRecord.updatedAt - finishedRecord.startedAt);
    evolution.ingest({
        runId: token,
        goal: spec.goal,
        success: result.phase === 'achieved',
        steps: result.trajectory.length,
        durationMs: cumulativeDurationMs,
        strategies: result.trajectory.map(rec => rec.action?.kind ?? 'unknown'),
        ...(result.phase !== 'achieved'
            ? { failureRootCause: result.escalateReason ?? result.phase }
            : {}),
        criteriaMet,
        ...(criteriaTotal > 0 ? { criteriaTotal } : {}),
    });
    const evolveReport = evolution.report();
    // Stop before producing any continuation, browser handoff or restart advice.
    if (unknownCommit) {
        return toolErr(`${toolName} stopped with an unconfirmed live commit.`, finalStateSummary, 'Do not replay this action. Independently check the original operation in the application.', {
            ...unknownCommit, phase: result.phase, steps: result.steps, duration_ms: result.durationMs,
            ...(result.speculativeExecution ? { speculative_execution: result.speculativeExecution } : {}),
            ...(result.eoda ? { eoda_ledger: result.eoda } : {}),
        });
    }
    // 锚点：终局相 + 步账 + 判据账 + 审计裁决 + 进化读数（四件套齐整）；
    // Σ-3：终局非 achieved ⇒ 附 resume_token（凭档续跑的令牌）
    const behaviorNarrative = config.autonomyBehaviorNarrative === true
        ? buildBehaviorNarrative(result, { finalState, goal: spec.goal })
        : null;
    if (stack.continuationCarriers && stack.taskState && stack.evidenceGraph) {
        try {
            const continuationNarrative = behaviorNarrative ?? buildBehaviorNarrative(result, { finalState, goal: spec.goal });
            const before = stack.continuationCarriers.snapshot();
            const taskState = stack.taskState.snapshot();
            const evidenceGraph = stack.evidenceGraph.snapshot();
            const asOf = typeof deps.now === 'function' ? deps.now() : undefined;
            const continuation = stack.continuationCarriers.fold({
                taskState,
                evidenceGraph,
                ...(result.evidenceGraphAudit !== undefined ? { evidenceAudit: result.evidenceGraphAudit } : {}),
                ...(continuationNarrative !== null ? { behaviorNarrative: continuationNarrative } : {}),
                asOf,
            });
            if (continuation !== null) {
                result.continuationCarriers = continuation;
                if (stack.continuationCompaction !== undefined) {
                    const compaction = stack.continuationCompaction.audit({ before, after: continuation, taskState, evidenceGraph, asOf });
                    if (verifyContinuationCompactionSnapshot(compaction))
                        result.continuationCompaction = compaction;
                }
            }
        }
        catch { /* continuation carriers are an observation/planning sidecar */ }
    }
    if (stack.workflowStages && stack.workflowStagePlan && stack.taskState && stack.evidenceGraph) {
        delete result.workflowStages;
        delete result.stageContract;
        try {
            const workflowNarrative = behaviorNarrative ?? buildBehaviorNarrative(result, { finalState, goal: spec.goal });
            const bound = foldWorkflowStages(stack.workflowStages, {
                plan: stack.workflowStagePlan,
                taskState: stack.taskState.snapshot(),
                evidenceGraph: stack.evidenceGraph.snapshot(),
                ...(result.evidenceGraphAudit !== undefined ? { evidenceAudit: result.evidenceGraphAudit } : {}),
                ...(workflowNarrative !== null ? { behaviorNarrative: workflowNarrative } : {}),
                asOf: deps.now?.() ?? Date.now(),
            }, stack.evidenceSurface?.() ?? null);
            if (bound)
                Object.assign(result, bound);
        }
        catch { /* workflow stages are an observation/planning sidecar */ }
    }
    if (deps.nativeText && result.phase === 'achieved')
        await deps.nativeText.review();
    const textReport = deps.nativeText?.report();
    const readbackReport = deps.nativeReadback?.report();
    const transferReport = deps.nativeTransfer?.report();
    const transitionReport = deps.nativeTransitions?.report();
    const anchor = {
        ...causalAnchor,
        ...(textReport ? { native_text: textReport } : {}),
        ...(readbackReport ? { native_readback: readbackReport } : {}),
        ...(transferReport ? { native_transfer: transferReport } : {}),
        ...(transitionReport ? { native_transitions: transitionReport } : {}),
        phase: result.phase,
        steps: result.steps,
        duration_ms: result.durationMs,
        criteria: { met: criteriaMet, total: criteriaTotal },
        verdict: audit.verdict,
        score: audit.score,
        findings: audit.findings,
        advice: audit.advice,
        summary: finalStateSummary,
        ...(finalState !== undefined ? { final_state: finalState } : {}),
        ...(behaviorNarrative !== null ? { behavior_narrative: behaviorNarrative } : {}),
        ...(result.taskState !== undefined ? { task_state: result.taskState } : {}),
        ...(result.continuationCarriers !== undefined ? { continuation_carriers: result.continuationCarriers } : {}),
        ...(result.continuationCompaction !== undefined ? { continuation_compaction: result.continuationCompaction } : {}),
        ...(result.claimSupport !== undefined ? { claim_support: result.claimSupport } : {}),
        ...(result.workflowStages !== undefined ? { workflow_stages: result.workflowStages } : {}),
        ...(result.stageContract !== undefined ? { stage_contract: result.stageContract } : {}),
        ...(result.commitContracts !== undefined ? { commit_contracts: result.commitContracts } : {}),
        ...(result.commitContractEvidence !== undefined ? { commit_contract_evidence: result.commitContractEvidence } : {}),
        ...(result.decisionState !== undefined ? { decision_state: result.decisionState } : {}),
        ...(result.eoda !== undefined ? { eoda_ledger: result.eoda } : {}),
        ...(result.semanticUpdateArbitration !== undefined ? { semantic_update_arbitration: result.semanticUpdateArbitration } : {}),
        ...(result.observationActions !== undefined ? { observation_actions: result.observationActions } : {}),
        ...(result.observationBudget !== undefined ? { observation_budget: result.observationBudget } : {}),
        ...(result.observationActionEvidence !== undefined ? { observation_action_evidence: result.observationActionEvidence } : {}),
        ...(result.predictiveOutcome !== undefined ? { predictive_outcome: result.predictiveOutcome } : {}),
        ...(result.evidenceGraphAudit !== undefined ? { evidence_graph_audit: result.evidenceGraphAudit } : {}),
        ...(trajectoryTrust !== undefined ? { trajectory_trust: trajectoryTrust } : {}),
        ...(result.capabilityRoute !== undefined ? { capability_route: result.capabilityRoute } : {}),
        escalated: result.escalated,
        lessons: evolveReport.lessons,
        next_run_advice: evolveReport.nextRunAdvice,
        weight_adjustments: evolveReport.weightAdjustments,
        ...(result.escalateReason !== undefined ? { escalate_reason: result.escalateReason } : {}),
        ...(result.phase !== 'achieved' && !trajectoryTrustVetoed && !deps.browserGoal?.textForm && !deps.browserGoal?.focusing && !textReport && !readbackReport && !transferReport && !transitionReport ? { resume_token: token } : {}),
        ...(evolveReport.distilledSkill !== undefined
            ? { distilled_skill: evolveReport.distilledSkill }
            : {}),
        ...(executionNotes.length > 0
            ? { execution_notes: executionNotes.slice(0, NOTES_MAX) }
            : {}),
    };
    if (deps.browserGoal) {
        const receipt = deps.browserGoal.report(result.phase === 'achieved' && finalState?.status === 'pass');
        if (receipt.focus) {
            const a = { ...anchor, browser_focus: receipt };
            if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
                return toolActionRequired('Browser focus requires review.', result.escalateReason, a, 'Check the current page and host permissions.');
            }
            if (receipt.event !== 'observed' || result.phase !== 'achieved' || !deps.browserGoal.proves(deps.browserGoal.criterion) ||
                receipt.state_transition && !receipt.downstream_verified) {
                return toolErr('Browser focus not confirmed.', 'The event or a required condition was not verified.', 'Inspect the page. Focus may have triggered other effects.', a);
            }
            return toolOk(receipt.focus.retention === 'held' ? 'Verified focus on the requested textbox.' :
                'Observed focus on the requested textbox, then a return to the document.', a, 'No text or click was sent. Recheck focus before any later input.');
        }
        if (deps.browserGoal.reviewing) {
            const a = { ...anchor, browser_form: receipt };
            if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto'))
                return toolActionRequired('Browser draft requires review.', result.escalateReason, a, 'Check the current draft and host permissions.');
            if (receipt.event !== 'observed' || !receipt.form?.reviewed || result.phase !== 'achieved' ||
                !deps.browserGoal.proves(deps.browserGoal.criterion) || receipt.state_transition && !receipt.downstream_verified)
                return toolErr('Browser draft not verified.', receipt.viewport_scan?.entries.some(e => e.event !== 'not_sent') && !receipt.form?.edits.some(e => e.event !== 'not_sent')
                    ? 'The page may have scrolled. No field write was dispatched.' : 'Earlier edits may have taken effect.', 'Inspect the current form before retrying. No submit action was requested.', a);
            return toolOk('Verified the requested draft without a submit action.', a, 'Individual edits can trigger page handlers and autosaves.');
        }
        anchor.browser_click = receipt;
        const feedback = receipt.form?.feedback ?? receipt.pending_feedback;
        if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
            return toolActionRequired('Browser click requires review.', result.escalateReason, anchor, feedback?.next === 'recover_commit' ? 'Check recover_commit with the original goal before any new input.' :
                feedback?.next === 'inspect' ? 'Inspect the edit receipts and the current page before authorizing further input.' :
                    'Review the current page and the host approval settings. A saved click cannot be resumed.');
        }
        if (receipt.state_transition && !receipt.downstream_verified) {
            const transition = receipt.state_transition;
            const pending = transition.status === 'pending' && finalState?.status === 'fail';
            const interrupted = transition.status === 'unavailable' && finalState?.status === 'error' &&
                (transition.observation_stop === 'read_timeout' || transition.observation_stop === 'stability_window');
            if (receipt.event === 'observed' && (pending || interrupted) && transition.settlement_observation &&
                receipt.state_transition.operation_bound && result.phase === 'blocked' && !result.escalated &&
                !trajectoryTrustVetoed && !semanticUpdateRejected &&
                deps.browserGoal.proves(deps.browserGoal.criterion)) {
                const reference = opts.settlementReference?.(false);
                if (reference)
                    return toolErr(pending ? 'Submission pending.' : 'Submission verification incomplete.', 'The browser action was observed. Stable settlement has not been verified.', 'Use browser_goal reconcile with the same goal and settlement_ref. Do not repeat the submission.', { ...anchor, settlement_ref: reference, ...(receipt.form ? { browser_click: { ...receipt,
                                form: { ...receipt.form, feedback: { ...receipt.form.feedback, next: 'reconcile' } } } } : {}) });
            }
            return toolErr('Browser outcome not confirmed.', receipt.state_transition.status === 'matched'
                ? 'The state change was observed, but another required check did not pass.'
                : 'The independent state, browser event or page status did not meet the bound requirements.', (feedback ? feedback.next === 'recover_commit' : transition.dispatch_guard) ?
                'Use recover_commit with the original goal. Do not repeat the submission.' :
                'Check both receipts before taking further action. Do not repeat the click automatically.', anchor);
        }
        if (receipt.event !== 'observed' || !deps.browserGoal.proves(deps.browserGoal.criterion) || result.phase !== 'achieved') {
            return toolErr('Browser click did not complete verification.', receipt.mouse?.mouseup_without_ack ? 'A trusted release reached the target but the browser did not acknowledge it. Do not retry.' :
                receipt.mouse?.click_without_ack ? 'A trusted target click was observed despite a missing release acknowledgement. The page may have acted on it.' :
                    receipt.mouse?.cleanup_click ? 'An unexpected click was observed during cleanup. Inspect the page before any further action.' :
                        receipt.gesture_submit?.effect === 'cancel_observed' ?
                            'The browser cancelled the final touch. Earlier gesture effects may remain. Check the page before any new action.' :
                            receipt.gesture_submit?.terminal_command === 'cancel' ?
                                'A cancellation was attempted but not observed. Check for an active contact and any prior effects.' :
                                receipt.suggestion ? 'Suggestion selection or submission was not confirmed. Check the field and application before any further input.' :
                                    receipt.numeric ? 'The numeric condition or response could not be confirmed. Check the last input and submission before starting over.' :
                                        receipt.tree ? 'Could not verify the requested tree item. Some branches may have opened. Inspect the visible tree before another attempt.' :
                                            receipt.region_scroll ? 'Regional scrolling or submission could not be verified. Check the original area before any further input.' :
                                                receipt.menu ? 'The menu path or final selection could not be verified. Earlier pointer events may have taken effect.' :
                                                    receipt.panel ? 'The panel transition or in-panel button could not be verified. The page may have changed.' :
                                                        receipt.dialog ? 'The dialog button or requested dismissal could not be verified. A press may have taken effect.' :
                                                            receipt.highlight ? 'The selected range or click could not be confirmed. Do not replay the gesture.' :
                                                                receipt.placement?.recovery.effect === 'visible_unacknowledged' ?
                                                                    'The last drop is visible but its release was not acknowledged. No further input was sent. Review the layout before a new request.' :
                                                                    receipt.placement ? 'The layout or final click could not be verified. Review the page and prior submission before continuing.' :
                                                                        receipt.reorder ? 'The pointer stream, item order or submit event could not be confirmed. Changes may persist.' :
                                                                            receipt.calendar ? 'Calendar navigation, date readback or submission could not be confirmed. Earlier clicks may have taken effect.' :
                                                                                receipt.range ? 'A control, its readback or submission could not be verified. Intermediate changes may remain.' :
                                                                                    receipt.mouse?.cancel_observed ? 'The browser cancelled the contact. Earlier inputs and cancellation handlers may have changed the page.' :
                                                                                        receipt.visual_choices ? 'Selection stopped. Check the board and step receipts before further action.' :
                                                                                            receipt.card_choice ? 'Card selection stopped. Check the per-step receipt before taking further action.' :
                                                                                                receipt.number_order ? 'The number sequence stopped. Prior clicks can persist. Check the per-step receipt.' :
                                                                                                    receipt.spatial?.refinement?.attempted ? 'Check both marker receipts. A correction may persist. Check the submit event separately.' :
                                                                                                        receipt.spatial?.gesture?.relation?.within === false ? 'The rendered geometry exceeded the requested tolerance. No submit click was sent. A drawing may remain.' :
                                                                                                            receipt.spatial ? 'The diagram gesture or submit action could not be verified. A partial drawing may remain.' :
                                                                                                                receipt.pagination ? 'The search, page change or target could not be verified. Earlier actions may have taken effect.' :
                                                                                                                    receipt.panel_stop === 'insufficient_steps' ? 'The panel opened. The remaining budget cannot cover all choices and the button.' :
                                                                                                                        receipt.panel_stop === 'target_not_seen' ? 'No complete matching target was seen in the observed panel scope.' :
                                                                                                                            receipt.sequence ? 'The button sequence stopped. Earlier clicks may have taken effect. Check the per-step receipts.' :
                                                                                                                                feedback?.interrupted ? 'The browser could not verify the edit sequence. Inspect the interrupted check and the confirmed and uncertain slots.' :
                                                                                                                                    receipt.form?.input ? 'Field changes may remain. Inspect every field and the final button receipt.' :
                                                                                                                                        receipt.form ? 'Earlier choices may have changed. Verify the current form and the final button receipt.' :
                                                                                                                                            receipt.navigation?.length ? 'The page may have switched panels. Check the navigation and target receipts.' :
                                                                                                                                                receipt.event === 'not_sent' ? 'No click was issued.' : 'The page may have handled the click.', 'Inspect the current page and outcome. Do not automatically repeat the click.', anchor);
        }
        if (receipt.spatial && !trajectoryTrustVetoed && (!finalState || finalState.status === 'pass'))
            deps.browserGoal.acceptPointCalibration();
        if (receipt.highlight)
            return toolOk(receipt.highlight.submit ?
                'Verified the selected text and observed the requested button click.' : 'Verified the requested text selection.', anchor, receipt.downstream_verified ? 'The bound host projection matched.' : 'Only the selection and requested browser events were checked.');
        if (receipt.placement)
            return toolOk(receipt.placement.submit === 'none' ?
                'Verified the requested object placement.' : 'Verified the final layout and observed the requested button click.', anchor, receipt.downstream_verified ? 'The bound host projection matched.' : 'This verifies visible geometry and browser events only.');
        if (receipt.reorder)
            return toolOk(receipt.reorder.submit === 'none' ?
                'Verified the requested item order after the drop.' : 'Verified the full item order and observed the submit click.', anchor, receipt.downstream_verified ? 'The bound host projection matched.' : 'Only the observed page and input events were verified.');
        if (receipt.commit_verified) {
            const reference = opts.settlementReference?.(true);
            if (reference)
                anchor.settlement_ref = reference;
            return toolOk('Confirmed the bound operation committed the requested fields.', anchor, 'The trusted host reported commitment for the reserved operation and record revision.');
        }
        if (receipt.downstream_verified && receipt.state_transition?.saved_fields)
            return toolOk('Verified every requested field in the host record and confirmed its revision change.', anchor, 'Evidence covers the bound record, observed snapshots and the requested browser events.');
        if (receipt.downstream_verified)
            return toolOk('Observed the click and verified the exact host state change.', anchor, 'The verification covers the host projection and the observed time window.');
        if (receipt.panel)
            return toolOk(receipt.panel.requested === 2 ?
                'Verified the panel change and observed the requested button click inside the panel.' :
                'Verified the requested panel change.', anchor, 'Only the page transition and requested input events were checked.');
        if (receipt.dialog)
            return toolOk(receipt.dialog.closed ?
                'Verified the requested click and dialog dismissal.' : 'Verified the requested button click in the dialog.', anchor, 'The browser receipt alone cannot establish a downstream change.');
        if (receipt.suggestion)
            return toolOk(receipt.suggestion.submit_click_verified ?
                'Verified the selected suggestion in the field and observed the submit click.' :
                'Verified the selected suggestion in the original field. No submission was requested.', anchor, 'Only the input and visible selection were verified. Check downstream effects separately.');
        if (receipt.numeric)
            return toolOk(receipt.numeric.kind === 'search' ?
                'Confirmed the correct response in the original feedback region.' :
                'Verified the generated value against the requested condition and observed the submit click.', anchor, 'This confirms the local exercise only. Check downstream effects separately.');
        if (receipt.tree)
            return toolOk('Observed a trusted click on the requested tree item.', anchor, 'This confirms the browser input. Check any downstream application change separately.');
        if (receipt.region_scroll)
            return toolOk(receipt.region_scroll.submit ?
                'Verified the scroll position and observed the requested submit click.' :
                'Verified the requested position inside the scroll region.', anchor, 'This verifies browser position and input only.');
        if (receipt.menu)
            return toolOk(receipt.mouse?.trusted_mouseup ?
                'Verified the menu path and observed a trusted release on the named item.' :
                'Verified the named menu path and observed the final item click.', anchor, 'A menu selection does not prove any downstream application change.');
        if (receipt.calendar)
            return toolOk('Verified the selected date and observed the requested submit click.', anchor, 'Only the calendar and browser events were verified. Check any downstream change separately.');
        if (receipt.range)
            return toolOk('Verified the complete control values and observed the submit click.', anchor, 'Only the page values and input events were verified. Check any downstream change separately.');
        if (receipt.visual_choices)
            return toolOk('Verified the visible selection and observed the requested button click.', anchor, 'Earlier selections may persist. Verify downstream results separately.');
        if (receipt.card_choice)
            return toolOk('Verified the unique selected card and observed the requested button click.', anchor, 'Only the visible faces and trusted clicks were checked. Verify downstream effects separately.');
        if (receipt.number_order)
            return toolOk('Verified a trusted click at each ordered number position.', anchor, 'Earlier digits may be hidden. Downstream page success requires a separate check.');
        if (receipt.figure)
            return toolOk('Observed a trusted click on the verified visual selection.', anchor, 'This confirms the browser event. Verify any downstream result separately.');
        if (receipt.spatial?.refinement?.verified)
            return toolOk(receipt.spatial.final_relation?.within === true ? 'Verified the corrected drawing tolerance and observed the requested button click.' :
                'Verified a smaller rendered error after one corrected placement and observed the requested button click.', anchor, 'Compare spatial.gesture.relation with spatial.final_relation. A downstream result requires its own evidence.');
        if (receipt.spatial)
            return toolOk(receipt.spatial.gesture?.relation?.within === true ?
                'Verified the requested drawing tolerance and observed the requested button click.' :
                'Verified a browser gesture, the rendered result and the requested button click.', anchor, receipt.spatial.gesture?.relation ?
                'See gesture.relation for the measured error. A click does not establish full credit or a backend change.' :
                'This verifies the drawing and browser events. It does not confirm a backend change.');
        if (receipt.pagination)
            return toolOk('Verified page progression and observed the requested target click.', anchor, 'A page click alone does not confirm any later business result.');
        if (receipt.sequence)
            return toolOk(receipt.status_verified
                ? 'Observed the ordered button clicks and a new matching page status.' : 'Observed the ordered button clicks.', anchor, 'Page events do not establish an independent backend outcome.');
        if (receipt.status_verified)
            return toolOk('Observed the requested click and a new matching visible page status.', anchor, 'The page status does not establish an independent backend outcome.');
        if (receipt.form?.input)
            return toolOk('Verified the requested fields immediately before the button click.', anchor, 'The page received the click. No independent business result was requested.');
        if (receipt.form)
            return toolOk('Verified the requested selections immediately before the observed button click.', anchor, 'The button click does not confirm a downstream result.');
        return toolOk(receipt.input_mode === 'native' ? 'Verified a browser mouse click on the bound button.' :
            'Observed one DOM click on the bound element.', anchor, 'This verifies the click event only. Check downstream results separately.');
    }
    if (textReport && (!textReport.complete || result.phase !== 'achieved')) {
        const advice = 'Check for partial input before starting a new preview. Never replay the last keystrokes.';
        if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
            return toolActionRequired('Field input requires review.', result.escalateReason, anchor, advice);
        }
        return toolErr('Field input did not complete.', textReport.stopped ?? 'No verified completion.', advice, anchor);
    }
    if (readbackReport && (readbackReport.stopped || result.phase !== 'achieved' ||
        readbackReport.fields_verified_together !== readbackReport.fields_shared)) {
        const advice = 'Review the current form before previewing the remaining steps. Prior inputs may have taken effect.';
        if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
            return toolActionRequired('Native readback requires review.', result.escalateReason, anchor, advice);
        }
        return toolErr('Native readback did not complete.', readbackReport.stopped ?? transferReport?.stopped ??
            'No verified completion.', advice, anchor);
    }
    if (transferReport && (!transferReport.complete || result.phase !== 'achieved')) {
        const advice = 'Changes may be partial. Review both windows and preview again. Never replay previous clicks.';
        if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
            return toolActionRequired('Native transfer requires review.', result.escalateReason, anchor, advice);
        }
        return toolErr('Native transfer did not complete.', transferReport.stopped ?? 'No verified completion.', advice, anchor);
    }
    if (transitionReport && (!transitionReport.complete || result.phase !== 'achieved')) {
        const advice = 'Review receipts and current UI before starting a new run. Do not replay prior clicks.';
        if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
            return toolActionRequired('Native transition requires review.', result.escalateReason, anchor, advice);
        }
        return toolErr('Native transition did not complete.', transitionReport.stopped ?? 'No verified completion.', advice, anchor);
    }
    if (result.escalated && (result.escalateReason === 'approval-required' || result.escalateReason === 'constitution-veto')) {
        return toolActionRequired(`${toolName} escalated to human adjudication.`, result.escalateReason, anchor, 'The autonomy constitution demands a human decision: review the summary and escalate_reason. ' +
            'For approval-required, confirm the risky action with the user, then re-invoke autonomous_run ' +
            '(or execute the single step yourself with click_mouse + request_approval). ' +
            'For constitution-veto, redesign the approach — the vetoed action is not unlockable by approval. ' +
            `After the human call, autonomy_resume('${token}') continues THIS run from the saved criteria state.`);
    }
    if (result.phase === 'achieved') {
        return toolOk(`${toolName}: goal achieved in ${result.steps} step(s), audit ${audit.verdict} (${audit.score}/100).`, anchor, `Goal reported achieved with ${criteriaMet}/${criteriaTotal} criteria met by ${goalMachine.spec.successCriteria.every(isNativeCriterion)
            ? 'native control evidence'
            : typeof deps.finalStateObserver === 'function'
                ? 'OCR plus independent final-state observation'
                : 'OCR evidence — verify with take_screenshot'}. ` +
            (evolveReport.nextRunAdvice.length > 0
                ? `Next-run advice: ${evolveReport.nextRunAdvice[0]}`
                : 'No further advice.'));
    }
    if (trajectoryTrustVetoed) {
        return toolErr(`${toolName} trajectory trust gate failed.`, finalStateSummary, 'Cross-source trajectory consistency failed. Review trajectory_trust and re-ground with take_screenshot before retrying. ' +
            'No resume token is issued for a trust-vetoed achievement; actions already executed are not rolled back.', { ...causalAnchor, ...(finalState !== undefined ? { final_state: finalState } : {}),
            ...(behaviorNarrative !== null ? { behavior_narrative: behaviorNarrative } : {}),
            ...(result.taskState !== undefined ? { task_state: result.taskState } : {}),
            ...(result.continuationCarriers !== undefined ? { continuation_carriers: result.continuationCarriers } : {}),
            ...(result.continuationCompaction !== undefined ? { continuation_compaction: result.continuationCompaction } : {}),
            ...(result.claimSupport !== undefined ? { claim_support: result.claimSupport } : {}),
            ...(result.workflowStages !== undefined ? { workflow_stages: result.workflowStages } : {}),
            ...(result.stageContract !== undefined ? { stage_contract: result.stageContract } : {}),
            ...(result.commitContracts !== undefined ? { commit_contracts: result.commitContracts } : {}),
            ...(result.commitContractEvidence !== undefined ? { commit_contract_evidence: result.commitContractEvidence } : {}),
            ...(result.decisionState !== undefined ? { decision_state: result.decisionState } : {}),
            ...(result.eoda !== undefined ? { eoda_ledger: result.eoda } : {}),
            ...(result.semanticUpdateArbitration !== undefined ? { semantic_update_arbitration: result.semanticUpdateArbitration } : {}),
            ...(result.observationActions !== undefined ? { observation_actions: result.observationActions } : {}),
            ...(result.observationBudget !== undefined ? { observation_budget: result.observationBudget } : {}),
            ...(result.observationActionEvidence !== undefined ? { observation_action_evidence: result.observationActionEvidence } : {}),
            ...(result.predictiveOutcome !== undefined ? { predictive_outcome: result.predictiveOutcome } : {}),
            ...(result.evidenceGraphAudit !== undefined ? { evidence_graph_audit: result.evidenceGraphAudit } : {}),
            ...(trajectoryTrust !== undefined ? { trajectory_trust: trajectoryTrust } : {}),
            ...(result.capabilityRoute !== undefined ? { capability_route: result.capabilityRoute } : {}) });
    }
    return toolErr(`${toolName} ended in phase '${result.phase}' (not achieved).`, `${finalStateSummary}（resume_token: ${token}）`, 'Read lessons and next_run_advice in the anchor, re-ground with take_screenshot, then either ' +
        're-invoke autonomous_run with sharper success_criteria or drive the remaining steps yourself. ' +
        `You can also resume THIS exact run later with autonomy_resume('${token}') — saved criteria are replayed and re-verified against final evidence; prior met status is not carried forward without fresh evidence. ` +
        (evolveReport.nextRunAdvice.length > 0 ? `Advice: ${evolveReport.nextRunAdvice.join(' ')}` : ''), { resume_token: token, ...causalAnchor, ...(finalState !== undefined ? { final_state: finalState } : {}),
        ...(behaviorNarrative !== null ? { behavior_narrative: behaviorNarrative } : {}),
        ...(result.taskState !== undefined ? { task_state: result.taskState } : {}),
        ...(result.continuationCarriers !== undefined ? { continuation_carriers: result.continuationCarriers } : {}),
        ...(result.continuationCompaction !== undefined ? { continuation_compaction: result.continuationCompaction } : {}),
        ...(result.claimSupport !== undefined ? { claim_support: result.claimSupport } : {}),
        ...(result.workflowStages !== undefined ? { workflow_stages: result.workflowStages } : {}),
        ...(result.stageContract !== undefined ? { stage_contract: result.stageContract } : {}),
        ...(result.commitContracts !== undefined ? { commit_contracts: result.commitContracts } : {}),
        ...(result.commitContractEvidence !== undefined ? { commit_contract_evidence: result.commitContractEvidence } : {}),
        ...(result.decisionState !== undefined ? { decision_state: result.decisionState } : {}),
        ...(result.eoda !== undefined ? { eoda_ledger: result.eoda } : {}),
        ...(result.semanticUpdateArbitration !== undefined ? { semantic_update_arbitration: result.semanticUpdateArbitration } : {}),
        ...(result.observationActions !== undefined ? { observation_actions: result.observationActions } : {}),
        ...(result.observationBudget !== undefined ? { observation_budget: result.observationBudget } : {}),
        ...(result.observationActionEvidence !== undefined ? { observation_action_evidence: result.observationActionEvidence } : {}),
        ...(result.predictiveOutcome !== undefined ? { predictive_outcome: result.predictiveOutcome } : {}),
        ...(result.evidenceGraphAudit !== undefined ? { evidence_graph_audit: result.evidenceGraphAudit } : {}),
        ...(trajectoryTrust !== undefined ? { trajectory_trust: trajectoryTrust } : {}),
        ...(result.capabilityRoute !== undefined ? { capability_route: result.capabilityRoute } : {}) });
}
// Tool input can only narrow the host-confirmed foreground. It can never
// select a background window, request a switch, or override an injected target.
async function bindControlWindow(id, needsIcon, needsNative, config, source) {
    if (typeof id !== 'string' || !id.trim() || id.trim() !== id ||
        config.autonomyUiaPerception !== true || (needsIcon && !isPointEndpoint(config.localVisionApi)) ||
        (needsNative && (config.autonomyNativeControl !== true || config.autonomyW1Exec !== true)) ||
        config.autonomyW1Exec === false || source.targetWindowId !== undefined ||
        source.activeTargetWindowId !== undefined || source.policy !== undefined)
        return null;
    const confirm = async () => {
        const current = await system.getForegroundWindowIdentity();
        if (!current || current.windowId !== id || current.isModal ||
            (current.surface !== undefined && current.surface !== 'host:0')) {
            throw new Error('Control target is not the active window on the primary host display.');
        }
    };
    try {
        await confirm();
    }
    catch {
        return null;
    }
    return {
        ...source, targetWindowId: id, localIconPerception: true,
        beforePerceive: async () => { await source.beforePerceive?.(); await confirm(); },
        capture: async (surface) => {
            if (surface !== undefined && surface !== 'host:0')
                throw new Error('Control target surface changed.');
            await confirm();
            const frame = await captureRuntime(source, surface ?? null);
            await confirm();
            return frame;
        },
    };
}
const activeBrowserCommands = new Set();
export function createAutonomousRunTool(config, deps = {}, systemDeps = {}) {
    const resolvedSystemDeps = {
        ...systemDeps,
        getInputHolds: systemDeps.getInputHolds ?? deps.inputHolds?.getInputHolds ?? (() => system.getInputHolds()),
    };
    const runtimeDeps = {
        ...deps,
        finalStateObserver: resolveFinalStateObserver(config, deps.finalStateObserver, resolvedSystemDeps),
    };
    return defineTool({
        name: 'autonomous_run',
        description: 'Runs the AUTONOMOUS LOOP for a goal: perceive (screenshot + OCR + optional VLM grounding) -> ' +
            'judge (policy engine picks the next action) -> constitution (risk gate) -> execute (real mouse/keyboard) ' +
            '-> verify (dhash change detection) -> evolve (lessons + distilled skills). ' +
            'One call drives the whole loop up to the step/time budget, then reports phase, audit verdict and lessons. ' +
            'success_criteria default strategy: the goal text itself becomes ONE literal criterion verified by ' +
            'case/whitespace-insensitive substring matching against full-screen OCR text — so pass criteria that ' +
            'literally appear on screen when done (e.g. "任务完成"). ' +
            'The constitution may escalate to ACTION_REQUIRED (approval / veto) — a human makes the final call. ' +
            'Only resumable runs include a resume_token. A submission may provide a read-only settlement_ref. ' +
            'For resumable runs autonomy_resume(token) replays saved ' +
            'criteria and continues this exact run.',
        parameters: {
            goal: {
                type: 'string',
                required: true,
                description: `Natural-language goal (at most ${GOAL_MAX_CHARS} characters after trimming), e.g. "打开系统设置并进入蓝牙页".`,
            },
            settlement_ref: {
                type: 'string',
                description: 'Read-only reference from a pending, interrupted or confirmed submission. Use only with browser_goal reconcile and the unchanged original goal.',
            },
            browser_goal: {
                type: 'string',
                enum: ['preview', 'execute', 'reconcile', 'recover_commit', 'await_commit', 'replace_commit'],
                description: 'Use reconcile with settlement_ref to recheck a pending, interrupted or confirmed submission. No browser action is replayed. ' +
                    'After a crash without a reference, recover_commit can check the original host-reserved operation with the unchanged goal. Requires a durable dispatch witness. It only checks application state. ' +
                    'Use await_commit to wait briefly for the same reserved operation to arrive or settle. It has the same read-only scope as recover_commit and never resubmits. ' +
                    'Use replace_commit only for a newly authorized execution with a host-linked successor after permanent retirement. It can edit fields and submit. ' +
                    'On a host-pinned Chromium page, click one quoted target, e.g. 点击「继续」按钮. ' +
                    'With dialog permission, use Close the dialog titled "Preview". or 在「预览」对话框中点击「取消」按钮。 ' +
                    'With ordered buttons enabled, use 点击「继续」按钮，等到「完成」按钮出现后点击它 or Click button "Start", wait 2 seconds, then click button "Finish". ' +
                    'Optionally append , then verify status "Saved" for a new visible status. With host exploration enabled, ' +
                    'use In the tab "Account", click button "Help" or 切换标签页，找到并点击「帮助」链接. ' +
                    'With multi-select enabled use Select "Team" options "Red" + "Blue" and press "Apply". For independent confirmation append , then verify saved fields or ，然后核对已保存字段 to a literal form goal. Requires a host v4 state plan. Use , then verify committed fields or ，然后核对提交凭据 for a host-reserved operation. ' +
                    'With text and transfer enabled, use Calculate the expression and enter the result into "Total" and press "Apply", or Calculate the sum of column "Hours" and enter it into "Total" and press "Apply". With typed fields use Select "Spring" from the list and press Submit. ' +
                    'With visual selection permission, use Click on the grid coordinate (-2,1). or 点击网格坐标（-2，1）。 or Click on the red triangle. or 数出图中红色圆形的数量，点击对应的数字按钮。 Bare count questions need answer permission to execute. ' +
                    'With highlight and sequence permissions use Highlight the second paragraph. or Highlight "text" and click Submit. or 选中第2段。 For style use Highlight the underlined text. or 选中红色的「示例」。 ' +
                    'With reorder and sequence permissions use Drag Ada to the top. or 将「甲」拖到第3位。 or Sort the numbers in ascending order and click Apply. ' +
                    'On a trusted autocomplete field, use Enter an item that starts with "Ca" and ends with "da", without submitting. or 选择一个以「北」开头的候选项，然后点击提交。 A host exercise may require implicit submission. ' +
                    'With numeric feedback enabled on a trusted exercise, use Generate an even number, then press Submit. or 猜出0到9之间的整数，每次点击提交，根据反馈继续猜直到正确。 ' +
                    'With tree, exploration and sequence permissions, use Find and click in the tree "Notes" or 点击树路径「资料」>「笔记」。 An unknown path may require opening other branches. ' +
                    'With menu, exploration and sequence permissions use Select from menu "View" > "Zoom In" or 从菜单选择「视图」>「放大」. ' +
                    'For a collapsed SVG wheel use Open the radial menu, then select "View" or 展开环形菜单，选择「视图」. ' +
                    'With calendar, exploration and sequence permissions use Choose 2028-02-29 from the calendar and click Apply. or 选择日期「2028年2月29日」，点击「应用」。 ' +
                    'With range and sequence permissions use Set the slider to 7 and click Apply. or 将滑块依次调到[3,5]，点击「提交」。 ' +
                    'On a trusted covered board with card choice, figures, exploration and sequence enabled use Find and pick the card with the greatest number, then press submit. or 找出数字最小的卡片，然后点击「核对」。 ' +
                    'With number order, figures and sequence permissions on a trusted SVG board use Click the numbers in ascending order. or 按降序点击数字。 Initial digits must be visible. After masking, positions must remain fixed. ' +
                    'When the host selects touch for the final button after a gesture, preview shows submit_pointer. The earlier mouse gesture can persist even after cancellation. No automatic replay. ' +
                    'On an isolated placement board with placement, spatial and sequence enabled, use Drag all triangles into the black box, then click Submit. or 将所有三角形拖入左框，其余拖入右框，然后点击提交。 Omit the click for placement only unless the host enables implicit exercise submission. ' +
                    'With spatial and sequence permissions on an isolated SVG drawing page, use Drag the circle right by 32 pixels then press Submit. or 以蓝点为顶点补出直角，误差不超过0.5度，点击「核对」。 For points and angles, optionally specify within 0.5 px or within 0.5 degrees before the submit clause. Point refinement allows one separate corrective placement on trusted replacement-only boards. ' +
                    'With exploration and sequences enabled use Across all pages, click "Open" in the row with the highest "Views" or Find "Lin" in the directory and click "Details". With text editing also enabled use Search for "Spring" and click result 4. ' +
                    'With host text editing enabled use Fill "City" with "Oslo" and press "Save" or 在「城市」中输入「杭州」，然后点击「保存」按钮. ' +
                    'With forms enabled use Select radio "Day" and fill "City" with "Oslo", then review or 选择单选项「上午」，在「城市」中输入「杭州」，然后点击「保存」按钮. ' +
                    'With exploration and sequences enabled use Scroll region "Notes" to the bottom. or 将文本框「备注」滚动到顶部。 With forms enabled, append an explicit submit request for a sibling button on a trusted exercise page. ' +
                    'For offscreen fields use Scroll and draft from {"City":"Oslo"} with browser exploration enabled. For partial drafts on a pinned HTML form use Draft from {"firstName":"Lin","City":"Oslo"}. Use label keys, "Group > Field" for legends, or "@first_name" for the exact name (fallback id) with a supporting label. A leading or trailing * word explicitly allows extra words if there is one unique assignment. No submission. ' +
                    'With forms enabled use By row, fill "City" with "Oslo" and fill "Team" with "Blue", then review for adjacent field captions. ' +
                    'A review stops after checking the draft. Explicit search mappings require a trusted host template. ' +
                    'With host transfer enabled use Copy table "City" to "Destination" and press "Save" or 按标签将表格中的值填入表单，然后点击「保存」按钮. ' +
                    'With focus enabled use Focus the "City" textbox or 聚焦第2个输入框. ' +
                    'With typed fields enabled use Fill date "Start" with "2028-02-29" and press "Save". ' +
                    'Use only non-sensitive plain text. Existing values must be empty or already match. ' +
                    'With host choices enabled use Check "Digest", select radio "Weekly", then click button "Save". ' +
                    'With both host options, name the exact tab or section before the choices. ' +
                    'Each edit is rechecked. Partial edits may remain. The host can require browser mouse events and per-step business checks. ' +
                    'Search may switch up to eight in-page panels. Omit success_criteria, native_goal and windowId. Preview is read-only.',
            },
            native_goal: {
                type: 'string',
                enum: ['preview', 'execute'],
                description: 'Opt in to a local English/Chinese plan for visible buttons, tabs, checkboxes and radio options. ' +
                    'A single explicit Click link "Help" requires Windows control identity and at least sensitive approval. ' +
                    'Use preview for read-only inspection. Execute replans and enforces approvals. Requires windowId, ' +
                    'autonomyNativeControl, UIA and execution probes. Omit success_criteria. Example: Check "Weekly" then click "Next". ' +
                    'With autonomyNativeText use Fill "City" with "Oslo" and fill "Team" with "North". Only empty or matching Edit fields. Optional explicit final "and press Submit" requires sensitive approval. ' +
                    'For unnamed fields, preview may suggest label positions. Explicitly specify Fill the field right of "City" with "Oslo" or below a label to execute. ' +
                    'With autonomyNativeBatchReadback, adjacent already-correct checkboxes can share a verification step. Preview lists the groups. ' +
                    'With autonomyNativeWordChoices, explicit English vocabulary exercises such as Select synonyms of quick ' +
                    'use the offline dictionary for checkboxes only. Preview returns the lexical evidence. ' +
                    'With autonomyNativeTransitions, use Click button Open, then click button Details when it appears. ' +
                    'A pending step may fail after earlier clicks. A timed step can use wait 2 seconds, then click button Next. ' +
                    'Append , then verify button Done appears for an explicit read-only result check.',
            },
            success_criteria: {
                type: 'array',
                items: { type: 'string' },
                description: `Verifiable success criteria: 1-${CRITERIA_MAX_COUNT} non-empty strings, each at most ${CRITERION_MAX_CHARS} characters after trimming. ` +
                    'Best practice: phrases that will LITERALLY appear on screen ' +
                    '(OCR substring match, case/whitespace-insensitive), e.g. ["蓝牙", "已连接"]. ' +
                    'CHECKBOX ON: "exact name" or CHECKBOX OFF: "exact name" or RADIO ON: "exact name" verifies a native selection state, clicking only if needed. Requires the same host opt-in as CLICK CONTROL. ' +
                    'CLICK CONTROL: "exact name" requires a unique UIA button, tab or checkbox in a bound window and host opt-in to autonomyNativeControl. ' +
                    'CLICK CONTROL LINK: "exact name" also requires Windows control identity and at least sensitive approval. ' +
                    'For a named UIA button or tab, CLICK ICON: <description> requires a target window, UIA perception and a local UI-Venus endpoint. ' +
                    'Default: [goal] as a single literal criterion.',
            },
            sourceWindowId: {
                type: 'string',
                description: 'Read-only second Windows window_id from list_windows. Requires autonomyNativeTransfer, native_goal and a separate foreground windowId. ' +
                    'Use Copy checkbox "Weekly" to "Digest" and copy tab "Notes" to "Show notes". Also supports radio. ' +
                    'Source names must be shorter than 20 characters. Destinations must be checkboxes. No submit or window switching. Review partial changes if interrupted.',
            },
            windowId: {
                type: 'string',
                description: 'For native_goal, CLICK ICON, CLICK CONTROL, CHECKBOX or RADIO. Pass the exact current foreground window_id from list_windows. Never switches windows.',
            },
            max_steps: {
                type: 'number',
                description: `Step cap for this run (default ${24}; constitution hard-stops at autonomyMaxSteps anyway).`,
            },
            time_budget_sec: {
                type: 'number',
                description: 'Wall-clock budget in seconds (default autonomyTimeBudgetSec = 300).',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            let page;
            let browserState;
            let browserBinding;
            let prepared;
            try {
                // 门卫：开关关 ⇒ 诚实拒绝（buildAllTools 挂载门之外的纵深防御）
                if (!config.autonomyEnabled) {
                    return toolErr('autonomous_run unavailable.', 'Autonomy is disabled (set autonomyEnabled: true in config to mount this tool).', 'Enable autonomyEnabled in cordis.yml, or drive the loop yourself with take_screenshot + click_mouse.');
                }
                if (args.settlement_ref !== undefined && args.browser_goal !== 'reconcile')
                    return toolErr('Invalid settlement request.', 'A settlement reference is read-only.', 'Use browser_goal reconcile. Do not repeat the submission.');
                const policyError = validatePolicyInjection('autonomous_run', runtimeDeps.policy);
                if (policyError !== null)
                    return policyError;
                const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
                if (!goal) {
                    return toolErr('autonomous_run validation failed.', 'Empty goal argument.', 'State the goal concretely, e.g. "打开系统设置并进入蓝牙页", plus success_criteria that will appear on screen.');
                }
                if (goal.length > GOAL_MAX_CHARS) {
                    return toolErr('autonomous_run validation failed.', `goal exceeds the ${GOAL_MAX_CHARS}-character limit; it was not truncated.`, 'Shorten the goal without dropping requirements, or split the work into explicit runs.');
                }
                if (args.success_criteria !== undefined && !Array.isArray(args.success_criteria)) {
                    return toolErr('autonomous_run validation failed.', 'success_criteria must be an array of non-empty strings when provided.', 'Provide every required criterion explicitly, or omit success_criteria to use the goal as one literal criterion.');
                }
                const rawCriteria = Array.isArray(args.success_criteria) ? args.success_criteria : [];
                if (rawCriteria.length > CRITERIA_MAX_COUNT) {
                    return toolErr('autonomous_run validation failed.', `success_criteria exceeds the ${CRITERIA_MAX_COUNT}-item limit; no criteria were dropped.`, 'Consolidate related criteria without losing requirements, or split the work into explicit runs.');
                }
                if (rawCriteria.some(c => typeof c !== 'string' || c.trim() === '')) {
                    return toolErr('autonomous_run validation failed.', 'success_criteria must contain only non-empty strings; no invalid entries were dropped.', 'Correct or remove empty/non-string entries explicitly before starting the run.');
                }
                const userCriteria = rawCriteria.map(c => c.trim());
                if (userCriteria.some(c => c.length > CRITERION_MAX_CHARS)) {
                    return toolErr('autonomous_run validation failed.', `Each success criterion exceeds the ${CRITERION_MAX_CHARS}-character limit; none were truncated.`, 'Shorten each criterion without dropping its verifiable requirement, or split the work into explicit runs.');
                }
                // 判据缺省律：goal 原文作唯一字面判据（OCR 折叠子串匹配核对 —— 见工具描述）
                let successCriteria = userCriteria.length > 0 ? userCriteria : [goal];
                const maxSteps = typeof args.max_steps === 'number' && Number.isFinite(args.max_steps) && args.max_steps >= 1
                    ? Math.floor(args.max_steps)
                    : config.autonomyMaxSteps;
                const timeBudgetSec = typeof args.time_budget_sec === 'number' && Number.isFinite(args.time_budget_sec) && args.time_budget_sec >= 1
                    ? args.time_budget_sec
                    : config.autonomyTimeBudgetSec;
                let runDeps = runtimeDeps;
                const sourceId = args.sourceWindowId;
                const bindings = sourceId !== undefined && config.autonomyNativeTransfer === true ? transferBindings(goal) : null;
                if (sourceId !== undefined && (typeof sourceId !== 'string' || !bindings || args.native_goal === undefined)) {
                    return toolErr('Invalid native transfer.', 'Requires host opt-in, native_goal, and explicit field pairs only.', 'Use Copy checkbox "Weekly" to "Digest" or 将「每周」复选框同步到「摘要」。');
                }
                if (args.browser_goal !== undefined) {
                    const replacing = args.browser_goal === 'replace_commit';
                    const mode = replacing ? 'execute' : args.browser_goal;
                    const template = config.autonomyBrowserSearchTemplate;
                    const implicitSubmit = config.autonomyBrowserReorderSubmit === true;
                    const placementSubmit = config.autonomyBrowserPlacementSubmit === true;
                    const suggestionSubmit = config.autonomyBrowserSuggestionSubmit === true;
                    const gestureSubmitTouch = config.autonomyBrowserGestureSubmitTouch === true;
                    const submitPreview = gestureSubmitTouch ? { submit_pointer: 'touch' } : {};
                    const requested = parseBrowserGoal(goal, config.autonomyBrowserDateOrder, template, implicitSubmit, placementSubmit, suggestionSubmit);
                    if (requested?.placement && (config.autonomyBrowserPlacement !== true || config.autonomyBrowserSpatial !== true ||
                        config.autonomyBrowserSequence !== true))
                        return toolErr('Browser placement disabled.', 'Placement, spatial and sequence permissions are required.', 'Use only on a trusted isolated board.');
                    if (requested?.suggestion && (config.autonomyBrowserSuggestions !== true ||
                        config.autonomyBrowserExplore !== true || config.autonomyBrowserSequence !== true ||
                        config.autonomyBrowserText !== true || config.autonomyBrowserChoices !== true ||
                        config.autonomyBrowserForms !== true || config.autonomyBrowserFields !== true))
                        return toolErr('Autocomplete disabled.', 'Suggestions, exploration, sequences, choices, forms, text and typed fields are required.', 'Use only a trusted isolated autocomplete field with non-sensitive data.');
                    if (requested?.numeric && (config.autonomyBrowserNumericFeedback !== true ||
                        config.autonomyBrowserExplore !== true || config.autonomyBrowserSequence !== true ||
                        config.autonomyBrowserForms !== true || requested.numeric.kind === 'search' &&
                        (config.autonomyBrowserText !== true || config.autonomyBrowserFields !== true)))
                        return toolErr('Numeric feedback disabled.', 'Requires a host-approved isolated numeric exercise, forms, exploration and sequences. Editing also requires text and typed fields.', 'Do not use feedback loops on consequential forms or authentication pages.');
                    if (requested?.tree && (config.autonomyBrowserTrees !== true || config.autonomyBrowserExplore !== true ||
                        config.autonomyBrowserSequence !== true))
                        return toolErr('Tree navigation disabled.', 'Requires tree, exploration and sequence permissions.', 'Enable only on a trusted, pinned tree with safe branch disclosure.');
                    if (requested?.regionScroll && (config.autonomyBrowserExplore !== true || config.autonomyBrowserSequence !== true ||
                        requested.regionScroll.submit && config.autonomyBrowserForms !== true))
                        return toolErr('Regional scrolling disabled.', 'Enable exploration and sequences. Submission also requires forms.', 'Review the permissions on the pinned page.');
                    if (requested?.menu && (config.autonomyBrowserMenus !== true || config.autonomyBrowserExplore !== true ||
                        config.autonomyBrowserSequence !== true))
                        return toolErr('Browser menu disabled.', 'Menu, exploration and sequence permissions are required.', 'Use only on a pinned trusted page.');
                    if (requested?.panel && (config.autonomyBrowserPanelActions !== true || config.autonomyBrowserExplore !== true ||
                        requested.panel.button && config.autonomyBrowserSequence !== true))
                        return toolErr('Panel activation disabled.', 'Requires panel actions, exploration and, for an additional button, sequences.', 'Review host settings before switching or expanding a panel.');
                    if (requested?.dialog && config.autonomyBrowserDialogs !== true)
                        return toolErr('Dialog actions disabled.', 'This operation requires autonomyBrowserDialogs.', 'Use preview on a trusted, host-pinned document.');
                    if (requested?.highlight && (config.autonomyBrowserHighlight !== true || config.autonomyBrowserSequence !== true))
                        return toolErr('Text selection disabled.', 'Highlight and sequence permissions are required.', 'Preview on a trusted isolated document.');
                    if (requested?.reorder && (config.autonomyBrowserReorder !== true || config.autonomyBrowserSequence !== true))
                        return toolErr('Browser reordering disabled.', 'Reorder and sequence permissions are required.', 'Preview on a trusted sortable list or grid.');
                    const review = requested?.formPlan?.finish === 'review';
                    if (requested?.calendar && (config.autonomyBrowserCalendar !== true || config.autonomyBrowserSequence !== true ||
                        config.autonomyBrowserExplore !== true))
                        return toolErr('Browser calendar disabled.', 'Calendar, exploration and sequence permissions are required.', 'Preview only on a pinned trusted calendar page.');
                    if (requested?.range && (config.autonomyBrowserRanges !== true || config.autonomyBrowserSequence !== true ||
                        requested.range.checkbox && config.autonomyBrowserChoices !== true))
                        return toolErr('Browser adjustment disabled.', 'Adjustments require range and sequence permissions. A checkbox also requires choices.', 'Preview only on a trusted, isolated control panel.');
                    if (requested?.figure?.op === 'mark' && (config.autonomyBrowserVisualChoices !== true ||
                        config.autonomyBrowserChoices !== true || config.autonomyBrowserSequence !== true))
                        return toolErr('Visual choices disabled.', 'Visual choices, choices and sequence permissions are required.', 'Enable only for an isolated trusted board and an explicitly requested button.');
                    if (requested?.figure?.op === 'cards' && (config.autonomyBrowserCardChoice !== true ||
                        config.autonomyBrowserExplore !== true || config.autonomyBrowserSequence !== true))
                        return toolErr('Card choice disabled.', 'Card choice, exploration and sequence permissions are required.', 'Only enable on a trusted isolated board with stable values and an explicitly requested button.');
                    if (requested?.figure?.op === 'order' && (config.autonomyBrowserNumberOrder !== true || config.autonomyBrowserSequence !== true))
                        return toolErr('Ordered clicks disabled.', 'Number order and sequence permissions are required.', 'Only enable on a pinned, trusted board with stable numeric positions.');
                    if (requested?.figure && (config.autonomyBrowserFigures !== true ||
                        mode === 'execute' && requested.figure.op === 'count' && requested.figure.question && config.autonomyBrowserFigureAnswers !== true))
                        return toolErr('Visual clicks disabled.', 'A bare count question needs separate answer permission.', 'Use a trusted isolated page and preview the visual choice first.');
                    if (requested?.spatial && (config.autonomyBrowserSpatial !== true || config.autonomyBrowserSequence !== true))
                        return toolErr('Browser gestures disabled.', 'Spatial and sequence permissions are required.', 'Use only on a trusted isolated drawing page.');
                    if (requested?.sole && config.autonomyBrowserExplore !== true)
                        return toolErr('Single button lookup disabled.', 'Exploration is required.', 'Specify the button name or review host settings.');
                    if (requested?.pages && (config.autonomyBrowserExplore !== true || config.autonomyBrowserSequence !== true ||
                        'term' in requested.pages && config.autonomyBrowserText !== true))
                        return toolErr('Paged actions disabled.', 'Page exploration and sequences are required. Search also requires text editing.', 'Review the host settings.');
                    if (requested?.formPlan && config.autonomyBrowserForms !== true)
                        return toolErr('Browser forms disabled.', 'The host has not enabled autonomyBrowserForms.', 'Review the host settings.');
                    if (requested?.focus && config.autonomyBrowserFocus !== true)
                        return toolErr('Browser focus disabled.', 'The host has not enabled autonomyBrowserFocus.', 'Review the host settings.');
                    if (requested?.transfer?.source === 'derived' && requested.transfer.program.from === 'shapes' &&
                        config.autonomyBrowserVisualCount !== true)
                        return toolErr('Browser visual counting disabled.', 'The host has not enabled autonomyBrowserVisualCount.', 'Use only on a trusted page with non-sensitive data.');
                    if (requested?.transfer && config.autonomyBrowserTransfer !== true)
                        return toolErr('Browser transfer disabled.', 'The host has not enabled autonomyBrowserTransfer.', 'Use only non-sensitive values on a trusted page.');
                    const typed = requested?.text?.fields.some(f => f.kind && f.kind !== 'textbox');
                    const multi = requested?.text?.fields.flatMap(f => f.kind === 'multiselect' ? [f.values.length] : []);
                    if (multi?.length && config.autonomyBrowserMultiSelect !== true)
                        return toolErr('Browser multi-select disabled.', 'The host has not enabled autonomyBrowserMultiSelect.', 'Use exact sets only on a trusted page.');
                    if (typed && config.autonomyBrowserFields !== true)
                        return toolErr('Typed browser fields disabled.', 'The host has not enabled autonomyBrowserFields.', 'Use typed fields only on a trusted page.');
                    const options = runtimeDeps.webBrowserDriver ? { ...runtimeDeps.webBrowserDriver } : {
                        endpoint: config.autonomyBrowserEndpoint, targetId: config.autonomyBrowserTargetId,
                        expectedPageUrl: config.autonomyBrowserPageUrl,
                    };
                    if ((requested?.text || requested?.transfer || requested?.formPlan) && config.autonomyBrowserText !== true)
                        return toolErr('Browser text editing disabled.', 'The host has not enabled autonomyBrowserText.', 'Preview only after the host has enabled text editing.');
                    if (requested?.sequence && config.autonomyBrowserSequence !== true)
                        return toolErr('Browser sequence disabled.', 'The host has not enabled autonomyBrowserSequence.', 'Review the host settings before ordering button clicks.');
                    if ((requested?.choices || requested?.formPlan?.fields.some(f => f.kind !== 'textbox')) && config.autonomyBrowserChoices !== true)
                        return toolErr('Browser choices disabled.', 'The host has not enabled autonomyBrowserChoices.', 'Review the host settings before selecting options.');
                    if (requested?.formPlan?.scroll && config.autonomyBrowserExplore !== true)
                        return toolErr('Page scrolling disabled.', 'This draft requires autonomyBrowserExplore.', 'Review the host settings before moving the page.');
                    if (requested?.route && config.autonomyBrowserExplore !== true)
                        return toolErr('Panel search disabled.', 'This goal may change the active panel. The host has not enabled autonomyBrowserExplore.', 'Use a single visible target or review host settings.');
                    if ((mode !== 'execute' && mode !== 'preview' && mode !== 'reconcile' && mode !== 'recover_commit' && mode !== 'await_commit') || !requested || !options.endpoint ||
                        !options.targetId || !options.expectedPageUrl || args.windowId !== undefined ||
                        args.native_goal !== undefined || args.success_criteria !== undefined || sourceId !== undefined ||
                        runtimeDeps.targetWindowId || runtimeDeps.activeTargetWindowId || runtimeDeps.surfaceDirector ||
                        runtimeDeps.webBrowserChoice || runtimeDeps.policy || options.choiceSettlement || (mode === 'execute' && config.dryRun)) {
                        return toolErr('Browser binding unavailable.', 'Requires a host-pinned page, an explicit browser goal, and no competing policy or window.', 'Use browser_goal preview. Execution is unavailable in dry-run mode.');
                    }
                    const deadline = performance.now() + 1000 * Math.min(timeBudgetSec, config.autonomyTimeBudgetSec);
                    const journal = runtimeDeps.browserStateSource?.settlement;
                    const dispatchGuard = journal?.dispatchDb !== undefined || journal?.witness?.dispatch !== undefined;
                    const wait = mode === 'await_commit';
                    const recover = mode === 'recover_commit' || wait;
                    if (recover || mode === 'reconcile') {
                        const stop = () => toolErr('Cannot verify this submission.', 'Missing or changed host binding, expired reference or conflicting verification requirements.', 'Check the original operation with the application. Do not repeat the submission.');
                        if (requested.verifySaved !== 'commit' || !requested.text ||
                            (recover ? args.settlement_ref !== undefined || !dispatchGuard
                                : typeof args.settlement_ref !== 'string') ||
                            runtimeDeps.finalStateObserver || !runtimeDeps.browserStateSource?.settlement ||
                            Object.keys(args).some(k => !['goal', 'browser_goal', 'settlement_ref', 'time_budget_sec'].includes(k) && args[k] !== undefined))
                            return stop();
                        try {
                            const target = JSON.stringify([new URL(options.endpoint).origin, options.targetId]);
                            const result = await checkBrowserSettlement(config.autonomyBrowserStatePath, runtimeDeps.browserStateSource, goal, options.expectedPageUrl, deadline, target, requested.text.fields, args.settlement_ref, recover, wait);
                            const anchor = { browser_settlement: result };
                            if (recover && result.status === 'confirmed')
                                return toolOk('Verified the reserved application commit after interruption.', anchor, 'Application state only. Browser input was not verified or repeated.');
                            if (result.status === 'confirmed')
                                return toolOk('Confirmed the original submission in the application journal.', anchor, 'Read-only verification of the original operation and current record. No new input was sent.');
                            return toolErr('Submission not confirmed.', 'Read-only settlement check returned ' + result.status + '.', recover && (result.status === 'unobserved' || result.status === 'pending') ?
                                'Check recover_commit later. The operation could still arrive. Do not submit again.' :
                                result.status === 'pending' ? 'Check the same reference later. Do not submit again.' :
                                    'Check the original operation with the application. Do not repeat the submission.', anchor);
                        }
                        catch {
                            return stop();
                        }
                    }
                    const linked = journal?.predecessor !== undefined;
                    if ((replacing || linked) && (!dispatchGuard || !linked || !requested.text || requested.verifySaved !== 'commit' ||
                        !replacing && mode !== 'preview' || runtimeDeps.finalStateObserver ||
                        Object.keys(args).some(k => !['goal', 'browser_goal', 'time_budget_sec', 'max_steps'].includes(k) &&
                            args[k] !== undefined)))
                        return toolErr('Replacement unavailable.', 'Requires a newly authorized committed-field task and a host-provided retirement record. No input was sent.', 'Verify the previous operation and use preview before replace_commit.');
                    if (dispatchGuard &&
                        (requested.verifySaved !== 'commit' || runtimeDeps.finalStateObserver))
                        return toolErr('Dispatch guard requires a committed-field goal and no additional observer.', 'This host has enabled durable submission claims. No browser input was sent.', 'Keep the original goal and host verification requirements.');
                    try {
                        if (mode === 'execute') {
                            const key = JSON.stringify([new URL(options.endpoint).origin, options.targetId]);
                            if (activeBrowserCommands.has(key))
                                return toolErr('Browser action in progress.', 'This page already has an active browser goal.', 'Check the outcome before making another request.');
                            activeBrowserCommands.add(key);
                            browserBinding = key;
                        }
                        if (!requested.regionScroll && !requested.transfer && !requested.placement && !requested.reorder)
                            browserState = await bindBrowserState(config.autonomyBrowserStatePath, runtimeDeps.browserStateSource, goal, options.expectedPageUrl, deadline, (mode === 'execute' || linked) &&
                                (config.autonomyBrowserStatePath || runtimeDeps.browserStateSource)
                                ? JSON.stringify([new URL(options.endpoint).origin, options.targetId]) : undefined, requested.panel ? (requested.panel.button ? 2 : 1) :
                                requested.highlight ? (requested.label === 'Text selection' ? 1 : 2) :
                                    requested.calendar ? { textFields: 1, review: false } :
                                        requested.range ? { textFields: requested.range.targets.length + (requested.range.checkbox ? 1 : 0), review: false } :
                                            requested.formPlan ? { textFields: requested.formPlan.fields.length, review } :
                                                requested.text ? { textFields: requested.text.fields.length, fields: requested.text.fields, verifySaved: requested.verifySaved, replacing: linked } :
                                                    requested.suggestion ? (requested.suggestion.submit ? 3 : 2) :
                                                        requested.numeric?.kind === 'sample' ? 'numeric-sample' : requested.spatial ? 2 : requested.sequence?.length);
                    }
                    catch {
                        return toolErr('Browser state precondition not satisfied.', requested.verifySaved === 'commit' ? 'A matching version 4 host plan and reserved operation are required. No input was sent.' :
                            requested.verifySaved ? 'A matching version 4 host plan and current record are required. No input was sent.' :
                                'The trusted state binding or initial values could not be confirmed. No input was sent.', dispatchGuard ?
                            'Check recover_commit with the original goal. Do not repeat the submission.' :
                            'Review the host configuration and the current record before starting a new run.');
                    }
                    try {
                        const pointRefinement = !!requested.spatial && ['center', 'midpoint', 'bisector', 'perpendicular'].includes(requested.spatial.op) &&
                            config.autonomyBrowserPointRefinement === true && !browserState;
                        page = await createWebBrowserDriver({ ...options, pointRefinement, gestureSubmitTouch,
                            pointSearch: pointRefinement && config.autonomyBrowserPointSearch === true,
                            suggestionTouch: !!requested.suggestion && config.autonomyBrowserSuggestionTouch === true,
                            numericTouch: !!requested.numeric && config.autonomyBrowserNumericTouch === true,
                            choiceTouch: requested.figure?.op === 'mark' && config.autonomyBrowserChoiceTouch === true,
                            pointCalibration: !!requested.spatial && config.autonomyBrowserPointCalibration === true });
                        const checkPoint = (!!requested.placement || !!requested.suggestion || !!requested.numeric || !!requested.tree || !!requested.regionScroll || !!requested.menu || !!requested.panel || !!requested.dialog || !!requested.highlight || !!requested.reorder || !!requested.calendar || !!requested.range || !!requested.figure || !!requested.spatial || !!requested.sole || !!requested.formPlan || !!requested.transfer || !!requested.text || config.autonomyBrowserReachCheck === true || config.autonomyBrowserNativeInput === true) && requested.role === 'button' &&
                            !requested.route && !requested.choices;
                        prepared = await page.prepareClick(requested.focus || requested.pages ? { ...requested, reachCheck: true } : checkPoint ? { ...requested, reachCheck: true,
                            ...(requested.sequence && !review && config.autonomyBrowserNativeInput === true &&
                                config.autonomyBrowserSequence === true ? {
                                ...(config.autonomyBrowserLayeredButtons === true ? { layered: true } : {}),
                                ...(config.autonomyBrowserSequenceReflow === true ? { reflow: true } : {}),
                            } : {}),
                            ...((requested.placement || requested.suggestion || requested.numeric || requested.tree || requested.regionScroll || requested.menu || requested.panel || requested.dialog || requested.highlight || requested.reorder || requested.calendar || requested.range || requested.figure || requested.spatial || config.autonomyBrowserNativeInput === true) && !review ? { nativeInput: true } : {}) } : requested);
                    }
                    catch (error) {
                        if (error instanceof UnresolvedBrowserContact) {
                            return toolErr('Browser input withheld.', error.active ? 'Another contact is in progress on this page.' : 'The previous contact has no verified end.', error.active ? 'Wait for the active contact to finish and inspect its result.' :
                                'Inspect the last effect and use a new browser target before sending further input.', { contact: error.active ? 'busy' : 'unresolved', automatic_retry: false });
                        }
                        return toolErr('Browser target unavailable.', 'Could not verify a unique visible control and the exact active page. No input was sent.', 'Check the pinned page, label, type and overlays.');
                    }
                    const form = prepared.proof.form;
                    if (requested.transfer) {
                        if (!form)
                            return toolErr('No verified source binding.', 'The requested fields were unavailable.', 'Check the labels.');
                        try {
                            const binding = boundTransfer(prepared, requested);
                            if (!binding)
                                throw new Error('Missing browser sources');
                            const transfer = binding.text.fields.map((f, i) => ({ key: binding.keys[i], field: f.label,
                                value: f.expected, write: form.writes.includes(i), ...(requested.transfer?.source === 'derived' ?
                                    { calculation: { program: requested.transfer.program, operands: binding.operands } } : {}) }));
                            browserState = await bindBrowserState(config.autonomyBrowserStatePath, runtimeDeps.browserStateSource, goal, options.expectedPageUrl, deadline, mode === 'execute' ? browserBinding : undefined, { textFields: form.types.length, transfer });
                        }
                        catch {
                            return toolErr('Browser state precondition not satisfied.', 'No input was sent.', 'Review the source and record.');
                        }
                    }
                    const stepLimit = Math.min(maxSteps, config.autonomyMaxSteps);
                    const sequence = requested.sequence;
                    const waitMs = sequence?.reduce((sum, item) => sum + item.delay, 0) ?? 0;
                    if (sequence && mode === 'execute' && (!Number.isFinite(stepLimit) || stepLimit < sequence.length ||
                        performance.now() + waitMs >= deadline))
                        return toolErr('Insufficient browser sequence budget.', 'The requested clicks or delays cannot fit. No input was sent.', 'Check the step and time budgets.');
                    if (requested.regionScroll) {
                        try {
                            const bound = scrollBinding(prepared, requested.regionScroll, requested.label);
                            if (!bound || !Number.isFinite(deadline) || performance.now() >= deadline)
                                throw Error('Expired scroll plan');
                            const { steps, offsets, submit } = bound.plan;
                            const region_scroll = { kind: requested.regionScroll.kind, edge: requested.regionScroll.edge,
                                named: !!requested.regionScroll.name, steps, submit, offsets };
                            const preview = { preview: mode === 'preview', executed: false, required_steps: steps, region_scroll };
                            if (!steps) {
                                if (mode === 'execute' && (config.autonomyBrowserStatePath || runtimeDeps.browserStateSource || runtimeDeps.finalStateObserver))
                                    return toolActionRequired('Already at the requested position. No input was sent.', 'No external transition was verified.', preview, 'Check the application state.');
                                return toolOk('Already at the requested position. No input was sent.', preview, 'No scrolling is pending.');
                            }
                            if (mode === 'execute' && (!Number.isFinite(stepLimit) || stepLimit < steps))
                                return toolErr('Insufficient scroll budget.', 'No input was sent.', 'Check required steps in preview.');
                            browserState = await bindBrowserState(config.autonomyBrowserStatePath, runtimeDeps.browserStateSource, goal, options.expectedPageUrl, deadline, mode === 'execute' ? browserBinding : undefined, steps);
                            if (mode === 'preview')
                                return toolOk('Regional scroll preview. No input was sent.', {
                                    ...preview, risk: 'sensitive', input_mode: 'native', ...(browserState ? { state_transition: browserState.report() } : {})
                                }, 'Each wheel input can trigger page events. Submission requires a separate check at the requested position.');
                        }
                        catch {
                            return toolErr('Scroll precondition unavailable.', 'Could not verify the plan or starting state.', 'Review the host state and required steps.');
                        }
                    }
                    if (requested.reorder) {
                        try {
                            const bound = reorderBinding(prepared, requested.reorder, requested.label);
                            if (!bound)
                                throw Error('Order expired');
                            browserState = await bindBrowserState(config.autonomyBrowserStatePath, runtimeDeps.browserStateSource, goal, options.expectedPageUrl, deadline, mode === 'execute' ? browserBinding : undefined, bound.plan.steps);
                        }
                        catch {
                            return toolErr('Browser state precondition not satisfied.', 'The initial state or reorder plan could not be confirmed.', 'Check the host plan against the preview, including any submit step.');
                        }
                    }
                    if (requested.placement) {
                        try {
                            const bound = placementBinding(prepared, requested.placement, requested.label);
                            if (!bound)
                                throw Error('Placement expired');
                            if (!bound.plan.steps) {
                                if (!Number.isFinite(deadline) || performance.now() >= deadline)
                                    throw Error('Expired layout');
                                const observed = { preview: mode === 'preview', executed: false, required_steps: 0,
                                    placement: { pieces: bound.plan.pieces, bins: bound.plan.bins, retained: bound.plan.retained,
                                        moves: [], submit: 'none', button: null, layout: 'already_satisfied' } };
                                if (mode === 'preview')
                                    return toolOk('Layout already satisfied. No input was sent.', observed, 'Review prior submission separately.');
                                if (requested.placement.submit !== 'none' || config.autonomyBrowserStatePath ||
                                    runtimeDeps.browserStateSource || runtimeDeps.finalStateObserver)
                                    return toolActionRequired('Layout already satisfied. No input was sent.', 'Prior submission or external state is unknown.', observed, 'Check the application record before any further action. Do not repeat submission automatically.');
                                return toolOk('Verified the existing layout. No input was sent.', observed, 'No placement is pending.');
                            }
                            browserState = await bindBrowserState(config.autonomyBrowserStatePath, runtimeDeps.browserStateSource, goal, options.expectedPageUrl, deadline, mode === 'execute' ? browserBinding : undefined, bound.plan.steps);
                        }
                        catch {
                            return toolErr('Browser state precondition not satisfied.', 'Cannot confirm the placement plan or initial state.', 'Compare the host plan with the required steps in the preview.');
                        }
                    }
                    const session = createBrowserGoal(goal, requested, prepared, deadline, browserState, mode === 'preview' ? Infinity : stepLimit, template, config.autonomyBrowserDateOrder, implicitSubmit, placementSubmit, suggestionSubmit);
                    if (!Number.isFinite(deadline) || performance.now() >= deadline) {
                        return toolErr('Browser observation expired.', 'No input was sent.', 'Review the task time budget.');
                    }
                    if (requested.placement) {
                        const plan = session.placementPlan;
                        if (!plan || !session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Placement unavailable.', 'The binding or budget is invalid. No input was sent.', 'Check the board and the step budget.');
                        if (mode === 'preview')
                            return toolOk('Placement preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, input_mode: 'native', required_steps: plan.steps,
                                ...(plan.submit ? submitPreview : {}),
                                placement: { pieces: plan.pieces, bins: plan.bins, retained: plan.retained, moves: plan.moves, submit: requested.placement.submit,
                                    button: plan.submit ? requested.label : null }, ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Indices start at zero. Each drop can persist even if a later check fails.');
                    }
                    if (requested.suggestion) {
                        const live = suggestionBinding(prepared, requested.suggestion, requested.label);
                        if (!live || !session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Suggestion unavailable.', 'No input was sent.', 'Check the field and step budget.');
                        if (mode === 'preview')
                            return toolOk('Autocomplete preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, required_steps: live.minimum,
                                suggestion: { submit: requested.suggestion.submit, selection_known: false, ...(live.touch ? { pointer_type: 'touch' } : {}) },
                                ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Options appear only after entering the prefix. Each action needs a separate check.');
                    }
                    if (requested.numeric) {
                        const live = numericBinding(prepared, requested.numeric, requested.label);
                        if (!live || !session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Numeric step unavailable.', 'No input was sent.', 'Check the initial display, exercise and worst-case step budget.');
                        if (mode === 'preview')
                            return toolOk('Numeric feedback preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier,
                                numeric: { kind: requested.numeric.kind, minimum_steps: live.minimum, ...(live.touch ? { pointer_type: 'touch' } : {}),
                                    maximum_steps: requested.numeric.kind === 'search' ? live.minimum : generationLimit + 1 },
                                ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Each trial is separately authorized. Effects of earlier attempts can persist.');
                    }
                    if (requested.tree) {
                        const live = treeBinding(prepared, requested.tree, requested.label);
                        if (!live || !session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Tree item unavailable.', 'The tree or remaining input budget is invalid. No input was sent.', 'Check the visible tree, names and step limit.');
                        if (mode === 'preview')
                            return toolOk('Tree navigation preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, input_mode: 'native',
                                tree: { mode: requested.tree.mode, first: live.stage, depth: live.depth, visible: live.visible,
                                    minimum_steps: live.minimum, limit: live.limit }, ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Only visible rows were examined. Branches may be expanded before the target is found.');
                    }
                    if (requested.menu) {
                        if (!session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Menu unavailable.', 'The menu path or step budget is invalid. No input was sent.', 'Check the visible menu, exact names and required steps.');
                        if (mode === 'preview')
                            return toolOk('Menu preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, input_mode: 'native', point: prepared.proof.point,
                                menu: { steps: menuSteps(requested.menu), opens: !!requested.menu.opener, hovers: requested.menu.items.length - 1 }
                            }, 'Only the first visible control is bound. Later items require independent checks after expansion.');
                    }
                    if (requested.panel) {
                        if (!session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Panel action unavailable.', 'The binding or step budget is invalid. No input was sent.', 'Check the panel and requested number of steps.');
                        if (mode === 'preview')
                            return toolOk('Panel action preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, input_mode: 'native', point: prepared.proof.point,
                                panel: { kind: requested.panel.kind, named: !!requested.panel.name, required_steps: requested.panel.button ? 2 : 1 }
                            }, 'The requested button, if any, is checked only inside the newly active panel.');
                    }
                    if (requested.dialog && (!session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit)))
                        return toolErr('Dialog operation unavailable.', 'The current binding or step budget is invalid.', 'Review the dialog and host budget.');
                    if (requested.highlight) {
                        if (!session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Text selection unavailable.', 'The binding or budget is invalid. No input was sent.', 'Review the displayed paragraphs and step budget.');
                        const submit = requested.label !== 'Text selection';
                        if (mode === 'preview')
                            return toolOk('Selection preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, input_mode: 'native', ...(submit ? submitPreview : {}), highlight: {
                                    kind: requested.highlight.kind, required_steps: submit ? 2 : 1, submit: submit ? requested.label : null
                                },
                                ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Selection is verified before any separately requested click.');
                    }
                    if (requested.reorder) {
                        const plan = session.reorderPlan;
                        if (!plan || !session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Reordering unavailable.', 'The binding or budget is invalid. No input was sent.', 'Check item order, labels and the step budget.');
                        if (mode === 'preview')
                            return toolOk('List preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, input_mode: 'native', ...(plan.submit ? submitPreview : {}), reorder: {
                                    columns: plan.width, required_steps: plan.steps, submit: plan.submit ? requested.label : null,
                                    implicit: requested.reorder.kind === 'sort' && requested.reorder.submit === 'implicit',
                                    positions: plan.moves.map(m => ({ from: m.from + 1, to: m.to + 1 }))
                                },
                                ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Positions start at one. Each drop may persist even if a later check fails.');
                    }
                    if (requested.calendar) {
                        if (!session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit) || browserState && !browserState.selectTextEdits([0]))
                            return toolErr('Calendar action unavailable.', 'Calendar binding, state plan or budget is invalid.', 'Review the page, the date convention and the available steps.');
                        if (mode === 'preview')
                            return toolOk('Calendar preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, calendar: { minimum_steps: 3, month_limit: maxMonthTurns,
                                    first: 'open', date_order: requested.calendar.order }, input_mode: 'native',
                                ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'The first visible month determines the remaining steps. An opened calendar or changed value may persist.');
                    }
                    if (requested.range) {
                        const plan = session.rangePlan;
                        if (!plan || !session.canOffer() || mode === 'execute' && !Number.isFinite(stepLimit))
                            return toolErr('Browser adjustment unavailable.', 'The controls or step budget could not be confirmed. No input was sent.', 'Preview the complete adjustment and review the step budget.');
                        const changes = plan.changes.map(m => m.key ? m.slot : requested.range.targets.length);
                        if (browserState && !browserState.selectTextEdits(changes))
                            return toolErr('Control state plan mismatch.', 'No input was sent.', 'Check the plan slots for unchanged controls.');
                        if (mode === 'preview')
                            return toolOk('Control preview. No input was sent.', {
                                preview: true, executed: false, risk: session.tier, range: { kind: requested.range.kind, presses: plan.presses,
                                    controls: requested.range.targets.length, changes: plan.changes }, required_steps: plan.changes.length + 1,
                                ...(browserState ? { state_transition: browserState.report() } : {})
                            }, 'Each adjustment focuses a control and sends the indicated key presses. Intermediate changes can persist.');
                    }
                    if (requested.figure?.op === 'mark' && !session.canOffer())
                        return toolErr('Visual choices unavailable.', 'The binding or step budget does not cover the entire selection and final button.', 'Review the entire set before authorizing any step.');
                    if (requested.figure?.op === 'cards' && !session.canOffer())
                        return toolErr('Card choice unavailable.', 'The binding or budget does not cover all reveals, a revisit and the button.', 'Allow two steps beyond the number of cards.');
                    if (requested.figure?.op === 'order' && !session.canOffer())
                        return toolErr('Ordered clicks unavailable.', 'The binding or step budget does not cover all digits.', 'Review the number of digits and allowed steps.');
                    if (requested.figure && mode === 'preview' && session.canOffer())
                        return toolOk('Visual selection preview. No input was sent.', { preview: true, executed: false, risk: session.tier, figure: session.figurePlan, point: prepared.proof.point,
                            ...(prepared.mouse?.pointer_type === 'touch' ? { pointer_type: 'touch' } : {}),
                            input_mode: 'native', required_steps: session.figurePlan?.mark ? session.figurePlan.mark.count + 1 : session.figurePlan?.cards ? session.figurePlan.cards.count + 2 : session.figurePlan?.order?.count ?? 1, ...(browserState ? { state_transition: browserState.report() } : {}) }, requested.figure.op === 'mark' ? 'Each selection and the final button require separate authorization. Earlier selections may persist.' :
                            requested.figure.op === 'cards' ? 'Each reveal and the final button require separate authorization. A tie stops before submission.' :
                                requested.figure.op === 'order' ? 'Each click is authorized separately. Later steps may use remembered positions after masking.' :
                                    'Execution rechecks the live scene. Bare questions require separate answer permission.');
                    if (requested.spatial) {
                        const required = session.spatialPlan?.refinement ? 3 : 2;
                        if (mode === 'execute' && (!Number.isFinite(stepLimit) || stepLimit < required))
                            return toolErr('Insufficient drawing budget.', required === 3 ? 'Allow one placement, one optional correction and the final click.' : 'Two steps are required.', 'Review the step limit.');
                        if (mode === 'preview' && session.canOffer())
                            return toolOk('Diagram preview. No input was sent.', { preview: true, executed: false, risk: session.tier, operation: requested.spatial.op, button: requested.label,
                                required_steps: required, input_mode: 'native', ...submitPreview, point: prepared.proof.point, gesture: session.spatialPlan }, session.spatialPlan?.refinement?.policy === 'minimax' ?
                                'Replacement-only board. One correction within three pixels may trade marker angle for lower worst marker and line error.' :
                                required === 3 ? 'The board must replace the previous marker. One corrective placement can be authorized before the final click.' :
                                    'Execution rebinds the drawing. A gesture can change the page even when submission is not confirmed.');
                    }
                    if (!session.canOffer())
                        return toolErr('Panel action unavailable.', 'The planned navigation is not eligible for automatic exploration.', 'Inspect the selected page.');
                    if (requested.pages) {
                        const info = prepared.pageStep;
                        if (!info || mode === 'execute' && (!Number.isFinite(stepLimit) || info.remaining > stepLimit))
                            return toolErr('Insufficient page budget.', 'The known remaining steps exceed the limit.', 'Review the step limit.');
                        if (mode === 'preview')
                            return toolOk('Page exploration preview. No input was sent.', { preview: true, executed: false, risk: session.tier, pagination: { mode: requested.pages.mode,
                                    minimum_steps: info.remaining, page_limit: maxPages, first: info.stage },
                                ...(browserState ? { state_transition: browserState.report() } : {}) }, 'The exact step count depends on live results. Searches and page changes can trigger handlers.');
                    }
                    const editing = requested.text || requested.transfer || requested.formPlan;
                    const edits = session.editPlan;
                    if ((editing || requested.choices) && form && !edits)
                        return toolErr('No action plan.', 'The browser did not supply a complete edit sequence.', 'Review the form.');
                    if (requested.verifySaved && (!browserState || !session.canOffer()))
                        return toolErr('Saved field verification unavailable.', 'No verified field plan. No input was sent.', 'Check the host binding and available step budget.');
                    if (editing && browserState && (!edits || !browserState.selectTextEdits(edits.changes))) {
                        return toolErr('Field state plan mismatch.', 'A preserved field cannot authorize a business state change.', 'Check the existing fields against their plan slots. No input was sent.');
                    }
                    if (editing && (!edits || mode === 'execute' &&
                        (!Number.isFinite(stepLimit) || stepLimit < edits.required))) {
                        return toolErr('Insufficient browser form budget.', 'Not all planned actions and the final step fit. No input was sent.', 'Preview the edits and review the step budget.');
                    }
                    if (requested.formPlan && form && edits && mode === 'preview')
                        return toolOk('Browser form preview. No input was sent.', { preview: true, executed: false, finish: requested.formPlan.finish, field_count: form.types.length,
                            field_types: form.types, change_indices: edits.changes, required_steps: edits.required, edit_plan: edits.steps,
                            ...(prepared.views ? { viewport_scan: { scrolls: prepared.views.plan.scrolls, preflight: prepared.views.plan.preflight,
                                    paint_deferred: prepared.views.plan.preflight > 0 } } : {}),
                            text_input: 'dom_form', button_input: review ? 'none' : prepared.inputMode, search_template: !!requested.formPlan.tableTitle,
                            custom_button: !!(prepared.terminal?.custom || prepared.proof.custom),
                            ...(prepared.record ? { record_binding: { wildcards: prepared.record.wildcards, reformatted: prepared.record.reformatted,
                                    scoped: prepared.record.scoped, adjacent: prepared.record.adjacent, identifiers: prepared.record.identifiers } } : {}),
                            ...(prepared.layout ? { row_binding: { side: prepared.layout.side, aliases: prepared.layout.aliasCount,
                                    titled: prepared.layout.titled, ...(review ? {} : { button: prepared.layout.button }) } } : {}),
                            ...(review ? {} : { label: prepared.layout?.button ?? requested.label, expectedStatus: requested.expectedStatus }),
                            ...(browserState ? { state_transition: browserState.report() } : {}) }, prepared.views ? 'Preview never scrolls. Execution checks each required view before editing. Scrolling can trigger page events and edits may autosave.' :
                            review ? 'The last step only checks the form. Earlier edits may autosave.' : 'The final step activates the named button. Earlier edits may autosave.');
                    if (editing && form && edits && mode === 'preview')
                        return toolOk('Browser form preview. No input was sent.', { preview: true, executed: false, role: requested.role, label: requested.label, risk: session.tier,
                            ...(requested.transfer ? { source: requested.transfer.source, field_count: form.types.length, ...(requested.transfer.source === 'derived' ? { operation: requested.transfer.program.op, source_kind: requested.transfer.program.from } : {}) } :
                                { fields: requested.text.fields.map(f => f.label) }), change_indices: edits.changes, required_steps: edits.required, edit_plan: edits.steps,
                            ...(multi?.length ? { selection_counts: multi } : {}),
                            text_input: requested.transfer ? 'dom_transfer' : typed ? 'dom_fields' : 'dom_text', ...(typed ? { field_types: form.types } : {}), button_input: prepared.inputMode, expectedStatus: requested.expectedStatus,
                            ...(browserState ? { state_transition: browserState.report() } : {}) }, requested.verifySaved === 'commit' ? 'Execution requires the reserved operation to commit the exact record. No input was sent.' :
                            requested.verifySaved ? 'Execution requires the saved record to match every field and the bound revision. No input was sent.' :
                                multi?.length ? 'Each empty list is edited once. All selected options must match. Earlier edits may trigger page scripts.' :
                                    requested.text?.fields[0]?.standalone ? 'The explicit selection may change the implicit first option. Selection events may trigger page scripts.' :
                                        'Only empty fields can be written. Text edits trigger script events. Each edit and the button require approval.');
                    if (requested.choices && mode === 'execute' &&
                        (!Number.isFinite(stepLimit) || (edits?.required ?? 2) > stepLimit)) {
                        return toolErr('Insufficient browser action budget.', 'The selection and final button cannot fit. No input was sent.', 'Preview the required clicks and review the step budget.');
                    }
                    if (requested.focus && mode === 'preview')
                        return toolOk('Browser focus preview. No input was sent.', { preview: true, executed: false, role: requested.role, label: requested.label, focus: requested.focus,
                            risk: session.tier, point: prepared.proof.point, required_steps: 1,
                            ...(browserState ? { state_transition: browserState.report() } : {}) }, 'Focus may trigger page handlers. Event mode permits a return to the document.');
                    if (mode === 'preview')
                        return toolOk('Browser click preview. No input was sent.', { preview: true, executed: false, ...requested, evidence: prepared.proof.kind, risk: session.tier,
                            ...(prepared.proof.point ? { point: prepared.proof.point } : {}),
                            ...(prepared.inputMode === 'native' ? { input_mode: 'native' } : {}),
                            ...(sequence ? { required_clicks: sequence.length, requested_wait_ms: waitMs,
                                ...(prepared.inputMode === 'native' && config.autonomyBrowserSequenceReflow === true ? { sequence_reflow: true } : {}),
                                pending_indices: sequence.flatMap((s, i) => s.reveal ? [i] : []) } : {}),
                            ...(browserState ? { state_transition: browserState.report() } : {}),
                            ...(edits ? { change_indices: edits.changes, required_clicks: edits.required, edit_plan: edits.steps } :
                                requested.choices ? { form_pending: true, minimum_clicks: 2 } : {}),
                            ...(requested.route ? { target_visible: !prepared.proof.navigation,
                                ...(prepared.proof.navigation ? { panel_count: prepared.proof.navigation.count } : {}) } : {}) }, prepared.inputMode === 'native' ? 'Browser mouse input can activate handlers on press. Each button needs approval. Earlier input may persist.' :
                            sequence ? 'Each button requires its own approval. Pending buttons must appear after their predecessor. Earlier input may persist.' :
                                form ? 'Only differing choices will be clicked before the button. Partial changes may remain on failure.' :
                                    requested.choices ? 'The panel is closed. Its selections and remaining budget are checked only after opening it.' :
                                        requested.route ? 'Execution may change panels before the target can be verified. Each step is rechecked.' :
                                            'Execution rechecks the page and element. A click event does not confirm downstream results.');
                    successCriteria = [session.criterion];
                    // Only the trusted observer sees the original instruction. Pilot
                    // persistence and public records use a non-replayable marker.
                    const previous = runtimeDeps.finalStateObserver;
                    const prior = (editing || requested.suggestion || requested.numeric || requested.tree || requested.regionScroll || requested.pages || requested.highlight || requested.placement || requested.reorder || requested.calendar || requested.range) && previous ?
                        request => previous({ ...request, goal }) : previous;
                    runDeps = {
                        ...runtimeDeps, webBrowserDriver: undefined, browserGoal: session, policy: session,
                        ...(browserState ? { browserStateSource: undefined,
                            finalStateObserver: browserState.observer(prior, request => session.matches(request) && session.proves(session.criterion)),
                        } : { finalStateObserver: prior }),
                        capture: prepared.capture, readWords: noBrowserWords, groundVlm: async () => [],
                        localIconPerception: true, uiaElements: null, probe: {}, focusedElementRect: async () => null,
                    };
                }
                else if (args.native_goal !== undefined) {
                    const mode = args.native_goal;
                    if ((mode !== 'preview' && mode !== 'execute') || args.success_criteria !== undefined) {
                        return toolErr('Invalid native goal request.', 'Use preview or execute with a goal and windowId. Omit success_criteria.', 'Use explicit criteria separately if the task needs another verifier.');
                    }
                    const bound = await bindControlWindow(args.windowId, false, true, config, runtimeDeps);
                    if (!bound || bound.uiaElements === null) {
                        return toolErr('Window binding unavailable.', 'Native planning requires host opt-in, UIA, execution probes and an exact foreground window.', 'Check list_windows and the host configuration. No input was sent.');
                    }
                    const wantsText = config.autonomyNativeText === true && isTextGoal(goal);
                    const read = bound.uiaElements ?? scopedUiaReader(() => bound.targetWindowId, bound.sleep, true, wantsText);
                    const screen = await system.getScreenSize(true);
                    const probe = bound.probe ?? createLazyExecProbe();
                    const budgetMs = 1000 * Math.min(timeBudgetSec, config.autonomyTimeBudgetSec);
                    const text = wantsText && await createNativeText(goal, {
                        ...screen, windowId: bound.targetWindowId, budgetMs, layout: mode,
                        confirm: async () => { await bound.beforePerceive?.(); },
                        read: async () => normalizeUiaPerceptionPayload(await read(screen)),
                        hit: async (x, y) => probe.hitTestPoint?.(x, y),
                        inspect: (id, fields) => system.inspectFields(id, fields),
                    });
                    if (wantsText && !text)
                        return toolErr('No stable text plan.', 'Requires exact visible empty or matching Windows Edit fields and guarded_edit support.', 'Quote each field and literal. For unnamed fields specify right of or below a label. No input was sent.');
                    const transfer = bindings && createNativeTransfer(bindings, sourceId, args.windowId, {
                        ...screen, budgetMs,
                        confirm: async () => { await bound.beforePerceive?.(); },
                        inventory: () => system.listWindows(),
                        source: bound.sourceUia ?? getUiTree,
                        destination: async () => normalizeUiaPerceptionPayload(await read(screen)),
                        hit: async (p) => matchesNativeHit(await probe.hitTestPoint?.(p.nx, p.ny), p.role, p.label),
                    });
                    if (bindings && !transfer)
                        return toolErr('Invalid window pair.', 'Use two distinct Windows IDs.', 'Check list_windows and keep the destination in the foreground.');
                    const inspect = async () => {
                        await bound.beforePerceive?.();
                        const tree = transfer ? await transfer.read() : normalizeUiaPerceptionPayload(await read(screen));
                        await bound.beforePerceive?.();
                        const transition = !text && !transfer && config.autonomyNativeTransitions === true && tree
                            ? planTransitions(goal, tree, screen.width, screen.height) : null;
                        const plan = text ? text.plan : transfer ? transfer.plan() : transition ?? (tree && planNativeGoal(goal, tree, screen.width, screen.height, config.autonomyNativeWordChoices === true));
                        return tree && plan ? { tree, plan, transition } : null;
                    };
                    const first = await inspect();
                    const second = first && await inspect();
                    if (!first || !second || !first.plan.accepts(second.tree) ||
                        JSON.stringify(first.plan.points) !== JSON.stringify(second.plan.points) ||
                        JSON.stringify(first.plan.steps) !== JSON.stringify(second.plan.steps)) {
                        if (transfer)
                            return toolErr('No stable window transfer.', transfer.report().stopped ?? 'Preflight incomplete.', 'Check both window IDs, visible names and roles. No input was sent.');
                        return toolErr('No stable native plan.', 'The complete instruction must resolve to unique, visible controls with known selection states on both reads.', 'No input was sent. Check spelling and quote exact names. Split tasks that span different screens.');
                    }
                    const { plan, transition } = second;
                    if (transition && (!Number.isFinite(budgetMs) ||
                        transition.stages.reduce((sum, s) => sum + s.delayMs + 500, 0) > budgetMs)) {
                        return toolErr('Native transition exceeds the time budget.', 'No input was sent.', 'Allow time for the requested waits and live verification of every step.');
                    }
                    const readback = config.autonomyNativeBatchReadback === true && !text && !transition
                        ? createNativeReadback(plan, second.tree, screen.width, screen.height) : null;
                    if ((readback?.decisions ?? plan.steps.length) > Math.min(maxSteps, config.autonomyMaxSteps)) {
                        return toolErr('Native plan exceeds the step budget.', 'No input was sent.', 'Review the complete task and the configured step limit.');
                    }
                    // A later target can be present in UIA yet occluded. Detect static
                    // blockers before leaving a partially edited form. The executor
                    // still obtains a fresh point and probes it for every dispatch.
                    for (const [i, point] of plan.points.entries()) {
                        const stepNumber = transition ? 1 + transition.stages.findIndex(s => s.label === point.label) : i + 1;
                        let valid = false;
                        try {
                            await bound.beforePerceive?.();
                            const hit = await probe.hitTestPoint?.(point.nx, point.ny);
                            await bound.beforePerceive?.();
                            valid = text && point.role === 'edit' ? matchesEditHit(hit, point.label) : matchesNativeHit(hit, point.role, point.label);
                            if (valid && !text && !transfer && !transition) {
                                const token = 'controlToken' in point ? point.controlToken : undefined;
                                valid = sameControlToken(token, hit?.controlToken, config.autonomyRequireControlIdentity === true);
                            }
                        }
                        catch { /* unreadable hit or lost window */ }
                        if (!valid)
                            return toolErr('Native plan point check failed.', `Step ${stepNumber} is not confirmed reachable in the bound window. No input was sent.`, 'Check for overlays, disabled controls or a window change before replanning.');
                    }
                    if (mode === 'preview') {
                        if (transfer && !await transfer.read())
                            return toolErr('Transfer preview expired.', transfer.report().stopped ?? 'Bindings changed.', 'Check both windows and preview again. No input was sent.');
                        if (readback && !transfer) {
                            const last = await inspect();
                            if (!last || !readback.accepts(last.tree) ||
                                JSON.stringify(plan.steps) !== JSON.stringify(last.plan.steps) ||
                                JSON.stringify(plan.points) !== JSON.stringify(last.plan.points)) {
                                return toolErr('Native preview expired.', 'The observed form changed during point checks.', 'No input was sent. Review the fields before previewing again.');
                            }
                        }
                        return toolOk('Native plan preview. No input was sent.', { preview: true, executed: false, steps: plan.steps,
                            ...(text ? { native_text: text.report(), may_stop_after_partial_input: true } : {}),
                            ...(readback ? { native_readback: readback.report() } : {}),
                            ...(transfer ? { native_transfer: transfer.report(), may_stop_after_partial_input: true } : {}),
                            ...(transition ? { may_stop_after_partial_input: true,
                                ...(transition.postcondition ? { postcondition: transition.postcondition } : {}) } : {}) }, text && text.plan.steps.some(step => step.inferred)
                            ? 'Inspect the proposed positions. Execute requires an explicit right of or below instruction for each inferred field.'
                            : 'Review each step. Execute replans from the current window and applies all host approval rules.');
                    }
                    successCriteria = plan.steps.map(step => step.criterion);
                    // Keep an independent copy. A plan amendment must never authorize a
                    // substituted target by mutating the array used for the comparison.
                    const compiledCriteria = [...successCriteria];
                    const gate = transition && createTransitionGate(transition, budgetMs, {
                        now: () => performance.now(),
                        sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
                        confirm: async () => { await bound.beforePerceive?.(); },
                        read: async () => normalizeUiaPerceptionPayload(await read(screen)),
                        hit: async (x, y, stage) => matchesNativeHit(await probe.hitTestPoint?.(x, y), stage.role, stage.label),
                    });
                    runDeps = {
                        ...bound, probe,
                        matchesNativePlan: (original, criteria, current) => original === goal && criteria.length === compiledCriteria.length && compiledCriteria.includes(current)
                            && criteria.every((c, i) => c === compiledCriteria[i]) && (!gate || gate.matches(criteria)),
                        ...(text ? { nativeText: text } : {}),
                        ...(readback ? { nativeReadback: readback } : {}),
                        ...(transfer ? { nativeTransfer: transfer } : {}),
                        ...(gate ? { nativeTransitions: gate, beforePerceive: async () => {
                                await bound.beforePerceive?.();
                                await gate.observe();
                                await bound.beforePerceive?.();
                            } } : {}),
                        nativeWatchPoints: !gate && !transfer && config.autonomyNativeReobserve === true ? plan.points : undefined,
                        uiaElements: async (size) => {
                            if (size.width !== screen.width || size.height !== screen.height)
                                return null;
                            const live = transfer ? await transfer.read() : normalizeUiaPerceptionPayload(await read(size));
                            if (readback && !readback.accepts(live))
                                return null;
                            return live && (gate ? gate.current(live) : plan.accepts(live)) ? live : null;
                        },
                    };
                }
                else {
                    if (successCriteria.some(isBrowserCriterion))
                        return toolErr('Browser session required.', 'A saved browser criterion cannot authorize a click.', 'Use browser_goal with one quoted target.');
                    const needsIcon = successCriteria.some(c => iconCriterionTarget(c) !== null);
                    const needsNative = successCriteria.some(isNativeCriterion);
                    const scoped = needsIcon || needsNative;
                    if (args.windowId !== undefined || (scoped && !deps.targetWindowId && !deps.policy)) {
                        const bound = scoped && await bindControlWindow(args.windowId, needsIcon, needsNative, config, {
                            ...deps, finalStateObserver: runtimeDeps.finalStateObserver,
                        });
                        if (!bound)
                            return toolErr('Window binding unavailable.', needsNative ? 'CHECKBOX and CLICK CONTROL require host opt-in, UIA, execution probes and a matching foreground window. Mixed ICON runs also need local vision.'
                                : 'CLICK ICON requires UIA, the execution probe, local vision and a matching foreground window.', 'Check list_windows and pass the current primary host windowId. A host-provided binding cannot be overridden.');
                        runDeps = bound;
                    }
                }
                const spec = { goal: runDeps.nativeText ? textGoalMarker : runDeps.browserGoal?.sessionGoal ?? goal, successCriteria, maxSteps, timeBudgetSec };
                // Σ-3 铸档：token 出生即入账（tracePath 空 ⇒ 内存档，行为不变）
                const store = pilotStoreFor(config);
                const token = store.begin(spec, typeof deps.now === 'function' ? deps.now() : undefined);
                if (!token) {
                    return toolErr('autonomous_run failed.', `Pilot record creation failed: ${store.lastError ?? 'storage rejected the initial event'}.`, 'No action was executed. Check autonomyTracePath and its writable parent directory, then retry.');
                }
                const goalMachine = new GoalStateMachine(spec, deps.now);
                return await runPilotLoop({ toolName: 'autonomous_run', config, deps: runDeps, spec, goalMachine, store, token,
                    settlementReference: runtimeDeps.finalStateObserver ? undefined : browserState?.settlementReference });
            }
            catch (error) {
                return toolErr('autonomous_run failed.', error?.message ?? 'unknown error', 'The autonomy loop crashed unexpectedly — check the capture/OCR/execution pipeline with take_screenshot, then retry.');
            }
            finally {
                if (browserBinding)
                    activeBrowserCommands.delete(browserBinding);
                browserState?.close();
                try {
                    await prepared?.release();
                }
                catch { /* closed transport */ }
                try {
                    await page?.close();
                }
                catch { /* best effort */ }
            }
        },
    });
}
