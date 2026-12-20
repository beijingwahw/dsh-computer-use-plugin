// src/autonomy/index.ts
// 纪元 Φ（自主智能环桶文件）：十器官 + 运行时适配层公共导出的统一再分发，
// 以及宿主接线入口 buildAutonomyStack —— 把 Config 六字段铸成闭环除 goal 外的全部器官。
//
// 器官清单（各自测试全绿，本文件只做转发与铸造，不新增认知）：
//   goalState（Φ-1 目标机）/ worldSnapshot（Φ-2 世界快照）/ policyEngine（Φ-3 策略）/
//   autoPilot（Φ-4 闭环）/ evolutionEngine（Φ-5 进化）/ sceneSemantics（Φ-6 场景）/
//   uncertainty（Φ-7 认识论）/ autonomyConstitution（Φ-8 宪法）/
//   counterfactual（Φ-9 反事实）/ selfAudit（Φ-10 审计）/ runtime（真实躯体适配）。
//
// 依赖方向铁律（与 vlm/index.ts 同源）：config.ts 绝不 import autonomy；
// 本文件对 Config 只做 import type 引用 —— 类型擦除后无运行时回路。
import { createHash } from 'node:crypto';
import { taskExpired, TaskDeadline } from '../taskDeadline.js';
import { AutonomyConstitution } from './autonomyConstitution.js';
import { PolicyEngine } from './policyEngine.js';
import { createPerceive, createExecute, W1_EXEC_TUNING } from './runtime.js';
import { isGlmConfigured } from '../vlm/glmClient.js';
// 纪元 Ι（自我模型）：经验胜任度后验单例 —— 路径显式指到桶文件（目录导入在
// Node strip 装载器是 ERR_UNSUPPORTED_DIR_IMPORT，Λ-4 同律）。
import { selfModel } from '../selfmodel/index.js';
// 纪元 Ε（预言引擎）：动作前铸预言、动作后对账的审计旁路（同律显式指到桶文件）。
import { ProphecyEngine, prophecyWorldModel } from '../prophecy/index.js';
// W2-0（B 接线）：执行层四连改 / 免看门控的生产物料 —— 探针桥、焦点源、
// 本地帧哈希（capture→dhash）、physicalBackend 存活哨兵。
import { createExecWorldProbe } from '../physicalExecution/execProbe.js';
import { createExecFocusSource, focusTracker } from '../focusTracker.js';
import * as backend from '../physicalBackend.js';
import { createFramePorts } from './visualFreshness.js';
import { createIconPolicy } from './iconPolicy.js';
import { isPointEndpoint } from '../vlm/pointGrounding.js';
// ΑΩ-R12（drag 执行面接线）：根层 system.dragMouse 的适配物料 —— 接线层允许
// import system（autonomy 器官本体不碰，经 RuntimeDeps.drag 注入破环）。
import { system, StaleDispatchError } from '../system.js';
import { isCanonicalNativeWindowId } from '../physicalExecution/contracts.js';
import { nextPyramidRegion, pyramidShouldStop } from '../zoomPyramid.js';
import { errText } from './runtime.utils.js';
// W4-0（B/C 接线）：第三批器官的栈内注入物料 —— 岔路账单例 + 岔路卡铸造
//（W3-6，纯内存簿记）与探索前沿账本（W3-7，独立持久化）。均为下游纯模块，
// 类型/值导入零回路（branchCards → counterfactual/diagnosis，exploration →
// elementTracker/failureMemory/riskGate 只读）。
import { branchLedger as branchLedgerSingleton, generateBranchCard } from '../branchCards.js';
import { ExplorationLedger } from './exploration.js';
// ΠΑΝ-56（宏执行入宪）：宏步词面预扫描的缺省供方物料 —— 宏解析纯编排 +
// 技能库（runtime.ts 已同路 import，零新回路）。
import { skillLibrary } from '../skillLibrary.js';
import { resolveMacroChain } from '../macroExecutor.js';
// ΠΑΝ-58/ΠΑΝ-61：缺省词级 OCR 工厂（服务端优先路径）与 RuntimeWord 词面。
import { makeDefaultReadWords } from './runtime.perceive.js';
import { fieldLayoutFromTree, fieldWindowRect, uiaElementsFromTree, uiaWindowRectFromTree } from './uiaPerception.js';
// ΝΩ-46（model-based 反事实接线）：Φ-9 评分内核的世界模型只读面注入面 ——
// counterfactual 的模块默认持有者（结构端口 WorldModelReadPort 见其注释）。
import { wireCounterfactualWorldModel } from './counterfactual.js';
// W8-C1（惊异喂养生接线 · D-G2 清偿）：进化引擎（惊异消费面）—— 栈内 prophecy
// 失手记录的喂养目标。EvolutionEngine 自 './evolutionEngine' 再分发（本桶已
// export *，此处值引入供模块级单例铸造）。
import { EvolutionEngine } from './evolutionEngine.js';
// W5-0（A 接线 · W3-3/W4-1 增量账本）：总闸读取面 —— visualDiff.incremental
// 内核键（index.ts 铸入，缺省 0=关）。只读消费零回路（runtime 已同路 import）。
import { incrementalEncodingEnabled } from '../visualDiff.js';
import { createSemanticUpdateInbox } from './semanticInbox.js';
import { createSemanticHttpInbox } from './semanticHttpInbox.js';
import { createSemanticImapInbox } from './semanticImapInbox.js';
import { EvidenceGraph } from '../evidenceGraph.js';
import { EvidenceGraphStore } from '../evidenceGraphPersistence.js';
import { NativeLoopMachine } from './nativeLoop.js';
import { VerifierEnsembleMachine } from './verifierEnsemble.js';
import { TaskStateLedger } from './taskState.js';
import { TaskStateStore } from './taskStatePersistence.js';
import { TaskStateEvidenceProjector } from './taskStateEvidence.js';
import { ContinuationCarrierLedger } from './continuationCarriers.js';
import { ContinuationCompactionGate } from './continuationCompaction.js';
import { ClaimSupportGate } from './claimSupport.js';
import { WorkflowStageLedger, validateWorkflowStagePlan } from './workflowStageGraph.js';
import { createWorkflowStageRecoveryPolicy } from './workflowStageRecoveryPolicy.js';
import { CommitContractLedger } from './commitContracts.js';
import { CommitContractEvidenceProjector } from './commitContractEvidence.js';
import { DecisionStateLedger } from './decisionState.js';
import { EodaPendingActionLedger } from './eodaLedger.js';
import { EodaRuntime } from './eodaRuntime.js';
import { CapabilityRouterMachine } from './capabilityRouter.js';
import { InterfaceRepository } from './interfaceRepository.js';
import { resolveFinalStateObserver } from './finalStateObserver.js';
import { RuntimeSurfaceDirector } from './surfaceDirector.js';
import { captureRuntime, runtimeEvidenceSurface } from './runtime.surface.js';
import { planPredictively, } from './predictivePlanner.js';
import { PredictiveOutcomeLedger } from './predictiveOutcome.js';
import { AnticipatoryPolicyTree } from './anticipatoryPolicyTree.js';
import { ObservationActionLedger } from './observationAction.js';
import { ObservationActionBudget } from './observationBudget.js';
import { ObservationActionEvidenceProjector } from './observationActionEvidence.js';
import { ObservationActionStore } from './observationActionPersistence.js';
export * from './goalState.js';
export * from './worldSnapshot.js';
export * from './policyEngine.js';
export * from './autoPilot.js';
export * from './evolutionEngine.js';
export * from './sceneSemantics.js';
export * from './uncertainty.js';
export * from './autonomyConstitution.js';
export * from './counterfactual.js';
export * from './selfAudit.js';
export * from './taskState.js';
export * from './taskStatePersistence.js';
export * from './taskStateEvidence.js';
export * from './continuationCarriers.js';
export * from './continuationCompaction.js';
export * from './claimSupport.js';
export * from './workflowStageGraph.js';
export { projectStageContract, verifyStageContract } from './stageContract.js';
export * from './workflowStageRecoveryPolicy.js';
export * from './commitContracts.js';
export * from './commitContractRuntime.js';
export * from './commitContractEvidence.js';
export * from './actionEvidenceContract.js';
export * from './decisionState.js';
export * from './decisionStateRuntime.js';
export * from './eodaLedger.js';
export * from './eodaRuntime.js';
export * from './visualEvidencePersistenceRuntime.js';
export * from '../visualEvidencePersistence.js';
export * from './semanticUpdateArbitration.js';
export * from '../memoryProvenance.js';
export * from '../skillProvenance.js';
export * from './behaviorNarrative.js';
export * from './behaviorNarrativeJudge.js';
export * from './counterfactualJudge.js';
export * from './capabilityRouter.js';
export * from './mcpInvocation.js';
export * from './mcpInvocationAdapter.js';
export * from './mcpStdioTransport.js';
export * from './mcpExecution.js';
export * from './cliInvocation.js';
export * from './cliInvocationAdapter.js';
export * from './cliStdioTransport.js';
export * from './cliExecution.js';
export * from './hybridPolicy.js';
export * from './hybridPolicyGlmClient.js';
export * from './interfaceRepository.js';
export * from './interfaceEvolution.js';
export * from './harnessEvolution.js';
export * from '../evidenceGraphAudit.js';
export * from './trajectoryTrust.js';
export * from './failureCurriculum.js';
export * from './behaviorBestOfN.js';
export * from './evidenceGraphRepair.js';
export * from './predictiveOutcome.js';
export * from './anticipatoryPolicyTree.js';
export * from './speculativeExecution.js';
export * from './validatedReplay.js';
export * from './observationAction.js';
export * from './observationBudget.js';
export * from './observationActionEvidence.js';
export * from './observationActionPersistence.js';
export * from './runtime.js';
export * from './surfaceDirector.js';
export { checkBrowserChoiceSettlement } from './browserChoiceSettlement.js';
export { BrowserFormRefused, createBrowserFormReader, createBrowserChoiceSession, createWebBrowserDriver } from './webBrowser.js';
// 纪元 Σ（Σ-2）：自主训练营 —— 确定性合成任务 + 虚拟世界闭环 + 进化引擎
export * from './gym.js';
// 纪元 Σ（Σ-3）：断点续跑记账 —— token → PilotRunRecord 档案库（autonomy_resume 的血脉）
export * from './pilotStore.js';
/** 合法风险分层表（CSV 解析白名单） */
const VALID_TIERS = new Set(['benign', 'sensitive', 'destructive']);
/** CSV → 去空白去重的词表（空串 ⇒ []） */
function csvWords(csv) {
    if (typeof csv !== 'string' || csv.trim() === '')
        return [];
    return [...new Set(csv.split(',').map(w => w.trim().toLowerCase()).filter(w => w.length > 0))];
}
// ─── W2-0（B 接线）：W1 执行层/门控的生产铸造物料 ───
/**
 * W2-0（B）：config.autonomyW1* → runtime 的 W1ExecTuning 覆盖（只收非负有限数，
 * 脏值一律不进覆盖表 —— runtime 侧同律拒收，双闸同向保守）。
 * 映射键与 W1_EXEC_TUNING 逐一同名去前缀。
 */
function w1TuningFromConfig(config) {
    const c = config;
    if (!c || typeof c !== 'object')
        return {};
    const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
    const out = {};
    for (const key of Object.keys(W1_EXEC_TUNING)) {
        const v = c[`autonomyW1${cap(key)}`];
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0)
            out[key] = v;
    }
    return out;
}
/**
 * W2-0（B）：懒点亮执行层世界探针 —— 唯有物理执行服务**已经存活**
 * （physicalBackend.healthSnapshot() 非 null —— 真实感知管线 captureCleanPng 已把
 * 服务拉起）时才把适配器铸成探针；缺席 ⇒ 一切方法诚实降级 null。
 * 安全纪律：**绝不主动拉起服务**（不调 ensureBackend 的 spawn 路径 —— 命中本哨兵
 * 后的 ensureBackend 是已就绪快速通道）；离线测试（假 capture、无后端）零污染。
 * 探针故障绝不阻塞主路径（ExecWorldProbe 的 null 降级方言）。
 */
export function createLazyExecProbe() {
    let live = null;
    const resolve = async () => {
        if (live)
            return live;
        try {
            // W2-0：存活哨兵 —— 服务未起（生产首拍感知前/离线测试）即诚实缺席
            if (backend.healthSnapshot() === null)
                return null;
            const adapter = await backend.ensureBackend(); // 哨兵已过 ⇒ state.adapter 就位 ⇒ 零 spawn 快速通道
            live = createExecWorldProbe(adapter);
            return live;
        }
        catch {
            return null; // 探针是增益不是依赖 —— 任何故障收敛为缺席
        }
    };
    return {
        hitTestPoint: async (px, py) => (await resolve())?.hitTestPoint?.(px, py) ?? null,
        cursorKind: async () => (await resolve())?.cursorKind?.() ?? null,
        sampleFrame: async (opts) => (await resolve())?.sampleFrame?.(opts) ?? null,
        frameDiff: async (a, b) => (await resolve())?.frameDiff?.(a, b) ?? null,
        frameRowMeans: async (f, g) => (await resolve())?.frameRowMeans?.(f, g) ?? null,
    };
}
/**
 * W2-0（B）：跑环起点的焦点账清零 —— 每轮 autonomous_run 是任务边界，上一轮/
 * 工具层的落点登记不构成「我已点过这里」的证据（W-1 单例隔离律同源：跨任务
 * 状态在任务边界归零）。不清 ⇒ 上一 run 的落点会短路下一 run 对同一目标的首发
 * 点击（闭环语义污染）；清 ⇒ 焦点短路的证据源恒为本轮自己的派发。
 */
function resetFocusForRun() {
    try {
        focusTracker.clear();
    }
    catch { /* 隔离律是旁路义务：清账失败绝不炸铸栈 */ }
}
// ─── W4-0（C 接线）：探索前沿账本（W3-7 R2）的栈内铸造 ───
/**
 * W4-0（C）：进程级共享探索账本（一进程一账 —— 每次铸栈都归零 run 级状态：
 * 建议预算/交替律）。goal 绑定 ''（铸栈时 goal 尚未出生 —— advise 的 ctx.goal
 * 优先于账本 goal，恢复态问路的目标语境由闭环逐次供给；持久化档的 goal 亦恒
 * ''，跨会话恢复自洽）。
 * ΑΩ-R23（去重复全档读盘）：恢复改为「每持久化路径每进程恰一次」—— 缓存键
 * 含 persistPath；首铸（或换路重铸）显式 beginSession('restore') 读盘一次
 * （该 API 的本义即会话起点的恢复），后续同路径铸栈 attach 共享实例，只走
 * beginSession('reset') 归零 run 级状态（纯内存零 IO —— beginSession('restore'）
 * 不再被逐栈滥用为读档器）。路径变化 ⇒ 键失效重铸重读；进程退出即弃（卸载钩
 * 子 ΤΕΛ-10（D-G31）起在案：组合根 UNLOAD_CHECKLIST 'explorationLedger.release'
 * 经 releaseAllExplorationLedgers 释放全部 pilot 域，共享域与进程同尽，persist
 * 节流落盘语义不变）。首铸恢复失败只缓存负面结果（空账实例照常共享），防御恢复语义不变：
 * 绝不抛、垃圾格弃置、后续铸栈不重读坏档。
 * ΠΑΝ-60（多 pilot 隔离）：单例改 per-pilot 域 —— Map keyed by
 * `${pilotId}\u0000${persistPath}`。并发 pilot 各持独立账本（后铸栈的
 * beginSession('reset') 不再清掉在飞 run 的建议预算与交替律状态）；pilotId
 * 缺席 ⇒ 共享域（键 '\0<persistPath>'）—— 单 pilot 语义与旧单例逐字节一致
 * （零回归红律）。域数量有界（超限驱逐最旧域）；pilot 结束经
 * releaseExplorationLedger(pilotId) 显式清账。
 */
const w4ExplorationByPilot = new Map();
/** ΠΑΝ-60：域登记近序账（容量驱逐序） */
const w4ExplorationRecency = [];
/** ΠΑΝ-60：探索账本域数量上限（有界律） */
const W4_EXPLORATION_PILOT_CAP = 8;
/**
 * W4-0（C）/ ΑΩ-R23 / ΠΑΝ-60：取（或铸）该 pilot 域的探索账本并归零 run 级
 * 状态；绝不抛（内部自带契约）。同域缓存命中 ⇒ attach 共享实例零读盘；
 * 缺席/换路 ⇒ 首铸恰一次显式恢复（全档同步读盘至多一次）。
 */
function w4ExplorationFor(persistPath, pilotId) {
    const p = typeof persistPath === 'string' && persistPath !== '' ? persistPath : '';
    const pk = typeof pilotId === 'string' && pilotId !== '' ? pilotId : '';
    const key = `${pk}\u0000${p}`;
    let ledger = w4ExplorationByPilot.get(key);
    if (ledger === undefined) {
        ledger = new ExplorationLedger('', {
            enabled: true,
            ...(p !== '' ? { persistPath: p } : {}),
        });
        // ΑΩ-R23：首铸/换路重铸恰一次显式恢复 —— 后续同域铸栈不再触盘
        ledger.beginSession(p !== '' ? 'restore' : 'reset');
        w4ExplorationByPilot.set(key, ledger);
        const i = w4ExplorationRecency.indexOf(key);
        if (i >= 0)
            w4ExplorationRecency.splice(i, 1);
        w4ExplorationRecency.push(key);
        while (w4ExplorationRecency.length > W4_EXPLORATION_PILOT_CAP) {
            const evict = w4ExplorationRecency.shift();
            if (evict === undefined)
                break;
            w4ExplorationByPilot.delete(evict);
        }
    }
    else {
        // ΑΩ-R23：同域复铸 ⇒ attach 共享实例，仅归零 run 级态（纯内存零 IO）
        ledger.beginSession('reset');
    }
    return ledger;
}
/**
 * ΠΑΝ-60：pilot 结束清账 —— 释放该 pilot 名下全部探索账本域（共享域 '' 不清）。
 * 接线层（或测试）在 pilot 生命周期结束时调用；与 releasePilotW4Wire /
 * releaseCounterfactualWorldModel 同执法点族。
 */
export function releaseExplorationLedger(pilotId) {
    if (typeof pilotId !== 'string' || pilotId === '')
        return;
    const prefix = `${pilotId}\u0000`;
    for (const key of [...w4ExplorationByPilot.keys()]) {
        if (key.startsWith(prefix)) {
            w4ExplorationByPilot.delete(key);
            const i = w4ExplorationRecency.indexOf(key);
            if (i >= 0)
                w4ExplorationRecency.splice(i, 1);
        }
    }
}
/**
 * ΤΕΛ-10（D-G31 三单例归零缝）：探索账本的卸载链全域释放面 —— 组合根
 * UNLOAD_CHECKLIST 'explorationLedger.release' 键的消费物料。会话终界
 * （热重载）释放全部 **pilot 域**账本；共享域（pilotId ''）不清——ΠΑΝ-60
 * 语义：一进程一账的共享档寿命与进程同尽，其 run 级状态（建议预算/交替律）
 * 由下次铸栈的 beginSession('reset') 自行归零（纯内存零 IO，ΑΩ-R23 同律）。
 * pilotId 不外泄组合根（铸栈时内部解析）⇒ 按域键前缀整清（键形
 * `${pilotId}\u0000${path}`，共享域键以 \u0000 起头）。纯内存清账（persist
 * 节流语义不变 —— 与 releaseExplorationLedger 同律：释放即弃，至多丢未及
 * 节流落盘的尾部观察，属 ΠΑΝ-60 释放语义的既定诚实边界）。绝不抛。
 * 返回释放的域数（测试观察面）。
 */
export function releaseAllExplorationLedgers() {
    let released = 0;
    for (const key of [...w4ExplorationByPilot.keys()]) {
        if (key.startsWith('\u0000'))
            continue; // 共享域（pilotId ''）不清
        w4ExplorationByPilot.delete(key);
        const i = w4ExplorationRecency.indexOf(key);
        if (i >= 0)
            w4ExplorationRecency.splice(i, 1);
        released += 1;
    }
    return released;
}
// ─── W8-C1（惊异喂养生接线 · D-G2 清偿）：栈内 prophecy → EvolutionEngine ───
/**
 * W8-C1：惊异消费单例 —— 进程级共享的进化引擎（模块级单例，与
 * tools/autonomousRun.ts 的 evolution 单例同律：跨栈跨 run 存活，喂养的失手
 * 教训持续累积）。buildAutonomyStack 铸 ProphecyEngine 时以 surpriseFeed 构造
 * 选项接通（prophecy/index.ts 备好的构造期通道）：栈内预言结算失手即自动喂
 *（surpriseRunRecord 只喂失手 —— hit/no-model 不掺水；水位线零重喂）。
 * 纯旁路：EvolutionEngine.ingest 内部绝不抛（w8.prophecy G2-3 已证真引擎直收），
 * 喂养故障由 prophecy 侧吞掉（该条计丢不计喂），绝不炸环。
 * 导出面：宿主/测试的观察位（history/heuristics 读数差分 —— 生接线冒烟的执法缝）。
 */
const surpriseEvolution = new EvolutionEngine();
export { surpriseEvolution };
// ─── ΝΩ-46（model-based 反事实）：Φ-9 评分内核的世界模型只读面接线 ───
/**
 * ΝΩ-46：prophecyWorldModel.predict 的 Result 方言 → WorldModelReadPort 的
 * {top} 方言适配（纯读适配，绝不抛）：无证据 / 坏形状 / 模型抛错 ⇒ {top:null}
 * （诚实无知，绝不把「没见过」伪装成任何置信）。世界模型用 prophecy 同源单例
 * prophecyWorldModel（prophecy/index.ts 铸造、进程内跨 run 存活——读的正是
 * prophecy 结算回灌 observe 学到的 (量化屏型 × 动作键) 真实转移分布，同表同格）。
 * 概率读数缺席按中性 0.5（与 prophecy 惊异定价的回退同律——不自夸也不自贬）。
 */
function counterfactualPredictFace(fromType, actionKey) {
    try {
        const r = prophecyWorldModel.predict(fromType, actionKey);
        if (!r || r.ok !== true)
            return { top: null };
        const pred = r.value;
        const distribution = pred && Array.isArray(pred.nextTypes)
            ? pred.nextTypes
                .filter(item => item && typeof item.typeId === 'string' && item.typeId !== '' && typeof item.prob === 'number' && Number.isFinite(item.prob))
                .map(item => ({ typeId: item.typeId, prob: Math.min(1, Math.max(0, item.prob)) }))
            : [];
        const first = distribution[0];
        if (!first)
            return { top: null };
        return {
            top: first,
            distribution,
            ...(typeof pred?.evidence === 'number' && Number.isFinite(pred.evidence) ? { evidence: pred.evidence } : {}),
            ...(typeof pred?.entropyBits === 'number' && Number.isFinite(pred.entropyBits) ? { entropyBits: pred.entropyBits } : {}),
            ...(typeof pred?.successProb === 'number' && Number.isFinite(pred.successProb) ? { successProb: pred.successProb } : {}),
        };
    }
    catch {
        return { top: null }; // 读模型故障 = 无知识（诚实吞掉，绝不炸评分）
    }
}
/**
 * ΝΩ-46：世界模型只读面（单例适配——与 prophecyWorldModel 同源）。
 */
const counterfactualWorldModelPort = { predict: counterfactualPredictFace };
// ─── ΠΑΝ-56 / ΠΑΝ-61：环级安全与判据复核端口的缺省供方 ───
/**
 * ΠΑΝ-56（宏执行入宪）：宏步词面预扫描的缺省供方 —— 解析 recall_skill / macro
 * 动作指向的宏链（skillId/templateId 直取；无定位的 recall_skill 与
 * runtime.handleRecallSkill 同律按 goal 召回最佳），把全部步骤的「工具 + 参数
 * 词面」拼成扫描串。闭环 ④ 宪法裁决相位以判决专用副本携带该串过律③文本扫描
 * —— 危险词命中 ⇒ destructive ⇒ 硬法恒审批（宏序列不再以 benign 身份绕宪，
 * 与直接点击的 label 扫描同律同档）。解析失败 / 空链 / 任何异常 ⇒ null（按
 * 缺席处理，判决回旧路径 —— 绝不炸环；执行层 macroDispatch 的逐步闸仍是末道闸）。
 */
function defaultMacroRiskScan(action, ctx) {
    try {
        const payload = action && typeof action.payload === 'object'
            ? action.payload
            : null;
        const skillId = payload && typeof payload.skillId === 'number' && Number.isFinite(payload.skillId)
            ? payload.skillId
            : undefined;
        const templateId = payload && typeof payload.templateId === 'number' && Number.isFinite(payload.templateId)
            ? payload.templateId
            : undefined;
        let input = null;
        if (skillId !== undefined || templateId !== undefined) {
            const argsRaw = payload && payload.args && typeof payload.args === 'object'
                ? payload.args
                : {};
            input = {
                ...(skillId !== undefined ? { skillId } : {}),
                ...(templateId !== undefined ? { templateId } : {}),
                args: {
                    ...(typeof argsRaw.target === 'string' && argsRaw.target !== '' ? { target: argsRaw.target } : {}),
                    ...(typeof argsRaw.text === 'string' && argsRaw.text !== '' ? { text: argsRaw.text } : {}),
                },
            };
        }
        else if (action.kind === 'recall_skill') {
            const m = skillLibrary.match(typeof ctx.goalText === 'string' ? ctx.goalText : '', undefined, 1);
            if (!Array.isArray(m) || m.length === 0)
                return null;
            input = { skillId: m[0].id };
        }
        if (input === null)
            return null;
        const resolved = resolveMacroChain(input);
        if (!resolved || resolved.ok !== true || !Array.isArray(resolved.steps) || resolved.steps.length === 0) {
            return null;
        }
        const parts = [];
        for (const s of resolved.steps) {
            if (!s || typeof s.tool !== 'string')
                continue;
            let argsText = '';
            try {
                argsText = JSON.stringify(s.args ?? {});
            }
            catch {
                argsText = '';
            }
            parts.push(argsText !== '' ? `${s.tool} ${argsText}` : s.tool);
        }
        const scanText = parts.join(' ');
        return scanText.trim() !== '' ? scanText : null;
    }
    catch {
        return null; // 预扫描是安全旁路 —— 故障按缺席（绝不炸环）
    }
}
/**
 * 终局同帧复核：⑧′ 当帧重采的缺省供方 —— 截屏 + 词级 OCR ⇒
 * 未截断的词面全文（截断前先扫禁词的执行面）。OCR 读不出（空语料）⇒ null
 * （诚实缺席 —— evaluateCriteria 对缺席语料整体降级零证据，否定判据不自动
 * 为真）；截屏/OCR 任何异常 ⇒ null。函数型端口在场即禁止 autoPilot 回退旧
 * digest，动作前快照不能充当动作后终局证据。语言与服务端优先
 * 随 resolved（ΠΑΝ-58 接线）同源 —— 重采语料与感知语料同一方言。
 */
function makeDefaultCriteriaRecheck(resolved) {
    const readWords = resolved.readWords ?? makeDefaultReadWords(resolved.ocrLang, { serverFirst: resolved.ocrServerFirst === true });
    return async () => {
        try {
            const buf = await captureRuntime(resolved, resolved.surfaceDirector?.current() ?? undefined);
            const words = await readWords(buf).catch(() => []);
            const text = words
                .map(w => (w && typeof w.label === 'string' ? w.label : ''))
                .filter(s => s !== '')
                .join(' ');
            return text !== '' ? text : null;
        }
        catch {
            return null; // 重采故障 ⇒ 诚实缺席，函数型端口禁止旧 digest fallback
        }
    };
}
// Planning and execution must use the same scoped L1 projection and failure rules.
export function scopedUiaReader(windowId, sleep, native, includeLayout = false) {
    return async ({ width, height }) => {
        const uiaSleep = sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
        let id = '';
        let tree = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                id = windowId();
                tree = await backend.getUiTree({
                    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: id,
                });
                if (!tree.fault)
                    break;
            }
            catch {
                tree = null;
            }
            if (attempt < 2)
                await uiaSleep(50);
        }
        if (tree === null || tree.fault || !Array.isArray(tree.elements))
            return null;
        // Never relabel an OCR or model fallback as native evidence.
        if (native && tree.elements.some(e => e?.source !== 'L1-tree'))
            return null;
        // A disabled control is a geometric veto, even for ordinary OCR-assisted
        // runs. Only native mode needs disabled names, tokens or selection state.
        const disabledControls = native
            ? uiaElementsFromTree(tree.elements, width, height, true)
            : uiaElementsFromTree(tree.elements.filter(e => e?.source === 'L1-tree' && e.state === 'disabled'), width, height, true).map(({ bbox }) => ({ bbox, label: '', confidence: 0, source: 'uia' }));
        return {
            ...(native && includeLayout ? { fieldLayout: fieldLayoutFromTree(tree.elements, width, height) } : {}),
            elements: uiaElementsFromTree(tree.elements, width, height),
            ...(native || disabledControls.length ? { disabledControls } : {}),
            windowRect: native && includeLayout
                ? await fieldWindowRect(tree, width, height, id, backend.listWindows)
                : uiaWindowRectFromTree(tree.elements, width, height),
        };
    };
}
/**
 * 宿主血脉接线：以插件 Config 铸造自主闭环栈（perceive / policy / constitution）。
 *
 * 规则映射律：
 *  · autonomyAllowTiers CSV → RiskTier[]（取值 benign/sensitive/destructive，
 *    非法词剔除；全非法 ⇒ 回落 ['benign'] 最保守立法；destructive 即使列入
 *    也被宪法硬法恒审批 —— 不可逆没有自主授权通道）；
 *  · autonomyForbiddenKeywords CSV → 宪法扫描词表（与 riskGate 默认不可逆
 *    词表取并集后扫描 —— 宪法 check 内建该并集，此处只喂追加词）；
 *  · autonomyMaxSteps → 宪法步数硬顶 maxTotalSteps（环的步保险丝与宪法
 *    停机线同源同值 —— 预算只有一处真相）；
 *  · autonomyVlmWhenUncertain → PolicyEngine 的不确定即咨询开关；
 *  · enableEpistemicGate（纪元 Η）→ 认识论闸门（Φ-7 adviseAction × riskTier 代价映射）
 *    开关：缺省 true 且执法面红律收窄（仅 destructive × 自报置信 <0.3 可熔断），
 *    false ⇒ epistemicGate 字段缺席，闭环逐字节旧路径；
 *  · enableSelfModel（纪元 Ι）→ 自我模型（经验胜任度后验单例）铸进栈：认识论
 *    闸门的置信源换为（动作类×场景桶）衰减 Beta 均值（冷启动格子返回 null ⇒
 *    自动回落纪元 Η 自报链）；selfModelMinEvidence/selfModelHalfLifeH 同步灌入
 *    单例；false ⇒ selfModel 字段缺席，闸门走自报置信路径；
 *  · enableProphecy（纪元 Ε）→ 预言引擎（纯审计旁路）铸进栈：动作前铸预言、
 *    动作后对账三态入账（错题本自动生成）；false ⇒ prophecy 字段缺席，闭环
 *    逐字节旧路径。
 *  · W2-0（W1 集成接线）→ autonomyW1Exec 缺省 true ⇒ 就地补挂 probe（懒点亮
 *    执行层世界探针 —— 物理服务已存活才生效）+ focus（origin 标签焦点源）+
 *    w1（autonomyW1* 组字段 → W1ExecTuning 覆盖）；autonomyW1FrameGate 缺省
 *    true ⇒ 就地补挂 frameHash（capture→dhash 本地轻实现）+ perceptionGate
 *    配置随栈入环（免看门控 C1）。任一开关 false 或调用方已显式注入 ⇒ 对应
 *    注入位缺席，行为与接线前逐字节一致。
 *
 * 快照槽与补挂回传（ΑΩ-R44 定谳）：deps 的缺席注入位（lastSnapshotRef/
 * incrementalObserver/drag/probe/focus/w1）先补挂进入口的浅拷贝副本（栈内
 * 消费面只读副本，函数体对原对象零散写），出口恰把「本次补挂的缺席位」回写
 * 进原 deps —— 生产血脉（tools/autonomousRun.ts 铸栈后紧接
 * createExecute({...deps, spec}) 消费回传：感知/执行共享 before 帧 + 执行层
 * 四端口随行）与接线测试（w2wire 直调 deps.drag、w5wire/w7fullon 读
 * deps.incrementalObserver 的感知写回）依赖该回传，删除即生产回归。调用方
 * 已注入字段零覆盖（只填缺席位）。now/sleep 透传（注入时钟贯穿全环）。
 * GoalStateMachine 由调用方铸造（每轮目标各异，栈不越权代铸）。
 */
export function buildAutonomyStack(config, deps = {}) {
    // ΑΩ-R44（入参纯化 · 定谳保留最小变异面）：入口对 deps 做恰一层的防御式浅拷贝
    //（resolved）—— 后续全部补挂只落在副本，栈内一切消费面（createPerceive 与
    // client/now/sleep/capture/branchLedger 读取）一律走副本，函数体内对调用方
    // 原对象零散写。浅拷贝边界的理由：本函数补挂的字段全部是顶层键，一层即足以
    // 隔离全部变异；深拷贝则会破坏单例/槽位共享语义 —— lastSnapshotRef 与
    // incrementalObserver 是感知/执行（及调用方读数面）共享的同一只槽，
    // probe/focus 是跨栈存活的端口引用，capture/now 等嵌套依赖同理必须保持
    // 引用相等（零拷贝语义）。
    const resolved = { ...deps };
    if (config?.autonomyMcpExecution !== true) {
        delete resolved.mcpExecution;
        delete resolved.mcpTaskEvidence;
    }
    if (config?.autonomySpeculativeExecution !== true) {
        delete resolved.speculativeExecution;
        delete resolved.validatedReplayHead;
    }
    if (config?.autonomyCliExecution !== true) {
        delete resolved.cliExecution;
        delete resolved.cliTaskEvidence;
    }
    // ΑΩ-R44：补挂记账 —— 只登记「本次确实补上场的缺席位」，出口一次回写（见
    // 下方回写块）；调用方已注入的字段从不进清单 ⇒ 回写零覆盖。
    const attachedKeys = new Set();
    if (resolved.actionSpineLifecycle === undefined && config?.actionSpineLifecycle === true) {
        resolved.actionSpineLifecycle = true;
        attachedKeys.add('actionSpineLifecycle');
    }
    if (resolved.actionSpineLifecycleAudit === undefined && config?.actionSpineLifecycleAudit === true) {
        resolved.actionSpineLifecycleAudit = true;
        attachedKeys.add('actionSpineLifecycleAudit');
    }
    if (resolved.actionSpineLifecycleDurable === undefined && config?.actionSpineLifecycleDurable === true) {
        resolved.actionSpineLifecycleDurable = true;
        attachedKeys.add('actionSpineLifecycleDurable');
    }
    if (resolved.actionSpineInputHoldLifecycle === undefined && config?.actionSpineInputHoldLifecycle === true) {
        resolved.actionSpineInputHoldLifecycle = true;
        attachedKeys.add('actionSpineInputHoldLifecycle');
    }
    if (resolved.vepGate === undefined && config?.autonomyVepGate === true) {
        resolved.vepGate = true;
        attachedKeys.add('vepGate');
    }
    if (resolved.semanticUpdateArbitration === undefined && config?.autonomySemanticUpdateArbitration === true) {
        resolved.semanticUpdateArbitration = true;
        attachedKeys.add('semanticUpdateArbitration');
    }
    if (resolved.skillProvenance === undefined && config?.autonomySkillProvenance === true) {
        resolved.skillProvenance = true;
        attachedKeys.add('skillProvenance');
    }
    if (resolved.skillProvenance === true && resolved.skillProvenancePatterns === undefined) {
        resolved.skillProvenancePatterns = {
            dangerPatterns: config?.dangerPatterns ?? '',
            riskPatterns: config?.riskPatterns ?? '',
        };
        attachedKeys.add('skillProvenancePatterns');
    }
    const fill = (key, value) => {
        if (resolved[key])
            return; // 只填缺席位 —— 调用方显式注入优先（零覆盖铁律）
        resolved[key] = value;
        attachedKeys.add(key);
    };
    if (config?.autonomyRecoveryGate === true && resolved.recoverySurface === undefined) {
        fill('recoverySurface', () => {
            try {
                return resolved.surfaceDirector?.current() ?? 'host:0';
            }
            catch {
                return 'host:0';
            }
        });
    }
    // 快照槽补挂（同一只槽感知/执行共享 —— 见 JSDoc）
    fill('lastSnapshotRef', { current: null });
    if (config?.autonomySurfaceDirector === true && resolved.surfaceDirector === undefined) {
        fill('surfaceDirector', new RuntimeSurfaceDirector({
            profileSource: backend.ensureRuntimeProfile,
            configuredSurface: typeof config?.autonomySurface === 'string' ? config.autonomySurface.trim() : '',
        }));
    }
    if (config?.autonomyEvidenceGraph === true && resolved.evidenceGraph === undefined) {
        fill('evidenceGraph', new EvidenceGraph({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (resolved.evidenceGraphAudit === undefined && config?.autonomyEvidenceGraphAudit === true) {
        resolved.evidenceGraphAudit = true;
        attachedKeys.add('evidenceGraphAudit');
    }
    if (config?.autonomyEvidenceGraphPersistence === true && resolved.evidenceGraphStore === undefined
        && resolved.evidenceGraph !== undefined && typeof config.autonomyEvidenceGraphPath === 'string'
        && config.autonomyEvidenceGraphPath.trim() !== '') {
        const store = new EvidenceGraphStore(resolved.evidenceGraph, config.autonomyEvidenceGraphPath, {
            ...(resolved.now ? { now: resolved.now } : {}),
        });
        fill('evidenceGraphStore', store);
        try {
            store.load();
        }
        catch { /* invalid snapshots leave the bounded graph empty */ }
    }
    if (config?.autonomyPredictivePlanner === true && resolved.predictivePlanner === undefined) {
        const defaultWorldModel = config?.enableProphecy !== false ? counterfactualWorldModelPort : null;
        fill('predictivePlanner', {
            plan: request => planPredictively({
                ...request,
                worldModel: request.worldModel !== undefined ? request.worldModel : defaultWorldModel,
                evidenceGraph: request.evidenceGraph !== undefined ? request.evidenceGraph : resolved.evidenceGraph,
                sessionId: request.sessionId ?? resolved.pilotId,
                surface: request.surface !== undefined
                    ? request.surface
                    : (resolved.activeTargetWindowId?.() ?? resolved.targetWindowId ?? null),
                options: {
                    maxDepth: config.autonomyPredictiveMaxDepth,
                    beamWidth: config.autonomyPredictiveBeamWidth,
                    ...request.options,
                },
            }),
        });
    }
    if (config?.autonomyAnticipatoryPolicyTree === true && resolved.anticipatoryPolicyTree === undefined
        && resolved.predictivePlanner !== undefined) {
        fill('anticipatoryPolicyTree', new AnticipatoryPolicyTree());
    }
    if (config?.autonomyPredictiveResidualRoi === true && resolved.predictiveResidualState === undefined) {
        fill('predictiveResidualState', { current: null });
    }
    if (config?.autonomyPredictiveOutcome === true && resolved.predictiveOutcome === undefined
        && resolved.predictivePlanner !== undefined) {
        fill('predictiveOutcome', new PredictiveOutcomeLedger({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyPredictiveCalibrationFeedback === true
        && resolved.predictiveCalibrationFeedback === undefined
        && resolved.predictivePlanner !== undefined && resolved.predictiveOutcome !== undefined) {
        resolved.predictiveCalibrationFeedback = true;
        attachedKeys.add('predictiveCalibrationFeedback');
    }
    if (config?.autonomyNativeLoop === true && resolved.nativeLoop === undefined) {
        fill('nativeLoop', new NativeLoopMachine());
    }
    if (config?.autonomyVerifierEnsemble === true && resolved.verifierEnsemble === undefined) {
        fill('verifierEnsemble', new VerifierEnsembleMachine({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyTaskStateLedger === true && resolved.taskState === undefined) {
        fill('taskState', new TaskStateLedger({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyObservationActionLedger === true && resolved.observationActions === undefined) {
        fill('observationActions', new ObservationActionLedger());
    }
    if (config?.autonomyObservationActionPersistence === true && resolved.observationActionStore === undefined
        && resolved.observationActions !== undefined && typeof config.autonomyObservationActionPath === 'string'
        && config.autonomyObservationActionPath.trim() !== '') {
        fill('observationActionStore', new ObservationActionStore(resolved.observationActions, config.autonomyObservationActionPath, {
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyObservationActionEvidence === true && resolved.observationActionEvidence === undefined
        && resolved.observationActions !== undefined && resolved.evidenceGraph !== undefined) {
        fill('observationActionEvidence', new ObservationActionEvidenceProjector(resolved.evidenceGraph, {
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyObservationActionBudget === true && resolved.observationBudget === undefined) {
        fill('observationBudget', new ObservationActionBudget({
            maxActions: config.autonomyObservationActionMaxActions,
            maxMs: config.autonomyObservationActionMaxMs,
            maxNoGain: config.autonomyObservationActionMaxNoGain,
        }));
    }
    if (typeof config?.vlmCandidateAliases === 'string' && config.vlmCandidateAliases.trim() !== ''
        && resolved.vlmCandidateAliases === undefined) {
        fill('vlmCandidateAliases', config.vlmCandidateAliases);
    }
    if (config?.autonomyTaskStatePersistence === true && resolved.taskStateStore === undefined
        && resolved.taskState !== undefined && typeof config.autonomyTaskStatePath === 'string'
        && config.autonomyTaskStatePath.trim() !== '') {
        const store = new TaskStateStore(resolved.taskState, config.autonomyTaskStatePath, {
            ...(resolved.now ? { now: resolved.now } : {}),
        });
        fill('taskStateStore', store);
        try {
            store.load();
        }
        catch { /* invalid snapshots leave the bounded ledger empty */ }
    }
    if (config?.autonomyTaskStateEvidence === true && resolved.taskStateEvidence === undefined
        && resolved.taskState !== undefined && resolved.evidenceGraph !== undefined) {
        fill('taskStateEvidence', new TaskStateEvidenceProjector(resolved.evidenceGraph, {
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyContinuationCarriers === true && resolved.continuationCarriers === undefined
        && resolved.taskState !== undefined && resolved.evidenceGraph !== undefined) {
        fill('continuationCarriers', new ContinuationCarrierLedger({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyContinuationCompaction === true && resolved.continuationCompaction === undefined
        && resolved.continuationCarriers !== undefined && resolved.taskState !== undefined
        && resolved.evidenceGraph !== undefined) {
        fill('continuationCompaction', new ContinuationCompactionGate());
    }
    if (config?.autonomyClaimSupportGate === true && resolved.claimSupportGate === undefined
        && resolved.taskState !== undefined && resolved.evidenceGraph !== undefined
        && resolved.taskStateEvidence !== undefined) {
        fill('claimSupportGate', new ClaimSupportGate());
    }
    if (config?.autonomyWorkflowStages === true && resolved.workflowStages === undefined
        && resolved.workflowStagePlan !== undefined && validateWorkflowStagePlan(resolved.workflowStagePlan)
        && resolved.taskState !== undefined && resolved.evidenceGraph !== undefined) {
        fill('workflowStages', new WorkflowStageLedger({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyCommitContracts === true && resolved.commitContracts === undefined
        && resolved.commitContractRegistry !== undefined && resolved.commitStateObserver !== undefined) {
        fill('commitContracts', new CommitContractLedger({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyCommitContractEvidence === true && resolved.commitContractEvidence === undefined
        && resolved.commitContracts !== undefined && resolved.evidenceGraph !== undefined) {
        fill('commitContractEvidence', new CommitContractEvidenceProjector(resolved.evidenceGraph, {
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    if (config?.autonomyDecisionState === true && resolved.decisionState === undefined
        && resolved.decisionStateSource !== undefined && resolved.decisionActionRegistry !== undefined
        && resolved.evidenceGraph !== undefined) {
        fill('decisionState', new DecisionStateLedger({
            ...(resolved.now ? { now: resolved.now } : {}),
        }));
    }
    const eodaSurface = (() => {
        try {
            const explicit = resolved.evidenceSurface?.();
            if (explicit !== undefined && explicit !== null)
                return explicit;
        }
        catch { /* fall through to the deterministic surface binding */ }
        try {
            const directed = resolved.surfaceDirector?.current();
            if (directed !== undefined && directed !== null)
                return directed;
        }
        catch { /* fall through to the deterministic surface binding */ }
        const configured = typeof config?.autonomySurface === 'string' ? config.autonomySurface.trim() : '';
        if (configured !== '' && resolved.surfaceDirector !== undefined)
            return configured;
        if (resolved.surfaceDirector !== undefined)
            return null;
        try {
            const windowBound = resolved.activeTargetWindowId?.() ?? resolved.targetWindowId;
            if (windowBound !== undefined && windowBound !== null)
                return windowBound;
        }
        catch { /* an unreadable window binding stays null */ }
        return null;
    })();
    const eodaSurfaceUnresolved = resolved.surfaceDirector !== undefined && eodaSurface === null;
    if (!eodaSurfaceUnresolved && config?.autonomyEodaLedger === true && resolved.eodaLedger === undefined
        && resolved.eodaAssessor !== undefined && resolved.evidenceGraph !== undefined) {
        fill('eodaLedger', new EodaPendingActionLedger({
            sessionId: resolved.eodaSessionId ?? resolved.pilotId ?? '_anon',
            surface: eodaSurface,
            ...(resolved.now ? { now: resolved.now } : {}),
            ...(resolved.eodaPolicy !== undefined ? { policy: resolved.eodaPolicy } : {}),
        }));
    }
    if (!eodaSurfaceUnresolved && resolved.eodaLedger !== undefined && resolved.eodaAssessor !== undefined
        && resolved.evidenceGraph !== undefined && resolved.eodaRuntime === undefined) {
        fill('eodaRuntime', new EodaRuntime({
            ledger: resolved.eodaLedger,
            assessor: resolved.eodaAssessor,
            evidenceGraph: resolved.evidenceGraph,
            sessionId: resolved.eodaSessionId ?? resolved.pilotId ?? '_anon',
            surface: eodaSurface,
            now: resolved.now ?? (() => Date.now()),
            ...(resolved.eodaChangeSource !== undefined ? { changeSource: resolved.eodaChangeSource } : {}),
        }));
    }
    if (config?.autonomyCapabilityRouter === true && resolved.capabilityRouter === undefined) {
        fill('capabilityRouter', new CapabilityRouterMachine());
    }
    if (config?.autonomyInterfaceRepository === true && resolved.interfaceRepository === undefined) {
        fill('interfaceRepository', new InterfaceRepository());
    }
    if (config?.autonomyVerifierEnsemble === true && resolved.finalStateObserver === undefined) {
        fill('finalStateObserver', resolveFinalStateObserver(config, undefined, {
            getInputHolds: resolved.inputHolds?.getInputHolds ?? (() => system.getInputHolds()),
        }) ?? (async () => ({ status: 'error', evidence: 'independent final-state observer required by verifier ensemble' })));
    }
    const semanticInboxDir = typeof config?.autonomySemanticInboxDir === 'string'
        ? config.autonomySemanticInboxDir.trim()
        : '';
    const semanticInboxSources = csvWords(config?.autonomySemanticInboxSources);
    const semanticHttpUrl = typeof config?.autonomySemanticHttpUrl === 'string'
        ? config.autonomySemanticHttpUrl.trim()
        : '';
    const semanticHttpSources = csvWords(config?.autonomySemanticHttpSources);
    const semanticHttpReceiptDir = typeof config?.autonomySemanticHttpReceiptDir === 'string'
        ? config.autonomySemanticHttpReceiptDir.trim()
        : '';
    const semanticImapHost = typeof config?.autonomySemanticImapHost === 'string'
        ? config.autonomySemanticImapHost.trim()
        : '';
    const semanticImapSources = csvWords(config?.autonomySemanticImapSources);
    const semanticImapSenders = csvWords(config?.autonomySemanticImapSenders);
    const semanticImapReceiptDir = typeof config?.autonomySemanticImapReceiptDir === 'string'
        ? config.autonomySemanticImapReceiptDir.trim()
        : '';
    const spoolConfigured = semanticInboxDir !== '' || semanticInboxSources.length > 0;
    const httpConfigured = semanticHttpUrl !== '' || semanticHttpSources.length > 0 || semanticHttpReceiptDir !== '';
    const imapConfigured = semanticImapHost !== '' || semanticImapSources.length > 0 ||
        semanticImapSenders.length > 0 || semanticImapReceiptDir !== '';
    if (!resolved.semanticUpdates) {
        if ([spoolConfigured, httpConfigured, imapConfigured].filter(Boolean).length > 1) {
            throw new Error('semantic update spool, HTTPS and IMAP sources cannot both be configured simultaneously');
        }
        if (imapConfigured) {
            if (semanticImapHost === '' || semanticImapSources.length === 0 || semanticImapReceiptDir === '') {
                throw new Error('semantic IMAP host, allowed sources and receipt directory are required');
            }
            fill('semanticUpdates', createSemanticImapInbox({
                host: semanticImapHost,
                ...(typeof config?.autonomySemanticImapPort === 'number'
                    ? { port: config.autonomySemanticImapPort }
                    : {}),
                mailbox: typeof config?.autonomySemanticImapMailbox === 'string'
                    ? config.autonomySemanticImapMailbox
                    : 'INBOX',
                userEnv: typeof config?.autonomySemanticImapUserEnv === 'string' && config.autonomySemanticImapUserEnv.trim() !== ''
                    ? config.autonomySemanticImapUserEnv.trim()
                    : 'DSH_SEMANTIC_IMAP_USER',
                passEnv: typeof config?.autonomySemanticImapPassEnv === 'string' && config.autonomySemanticImapPassEnv.trim() !== ''
                    ? config.autonomySemanticImapPassEnv.trim()
                    : 'DSH_SEMANTIC_IMAP_PASS',
                keyEnv: typeof config?.autonomySemanticImapKeyEnv === 'string' && config.autonomySemanticImapKeyEnv.trim() !== ''
                    ? config.autonomySemanticImapKeyEnv.trim()
                    : 'DSH_SEMANTIC_INBOX_KEY',
                allowedSources: semanticImapSources,
                ...(semanticImapSenders.length > 0 ? { allowedSenders: semanticImapSenders } : {}),
                receiptDirectory: semanticImapReceiptDir,
                ...(typeof config?.autonomySemanticImapTimeoutMs === 'number'
                    ? { timeoutMs: config.autonomySemanticImapTimeoutMs }
                    : {}),
                ...(typeof config?.autonomySemanticImapMaxMessages === 'number'
                    ? { maxMessages: config.autonomySemanticImapMaxMessages }
                    : {}),
                ...(typeof config?.autonomySemanticImapMaxMessageBytes === 'number'
                    ? { maxMessageBytes: config.autonomySemanticImapMaxMessageBytes }
                    : {}),
                ...(resolved.now ? { now: resolved.now } : {}),
            }));
        }
        else if (httpConfigured) {
            if (semanticHttpUrl === '' || semanticHttpSources.length === 0 || semanticHttpReceiptDir === '') {
                throw new Error('semantic HTTPS url, allowed sources and receipt directory are required');
            }
            fill('semanticUpdates', createSemanticHttpInbox({
                url: semanticHttpUrl,
                keyEnv: typeof config?.autonomySemanticHttpKeyEnv === 'string' && config.autonomySemanticHttpKeyEnv.trim() !== ''
                    ? config.autonomySemanticHttpKeyEnv.trim()
                    : 'DSH_SEMANTIC_INBOX_KEY',
                allowedSources: semanticHttpSources,
                receiptDirectory: semanticHttpReceiptDir,
                ...(typeof config?.autonomySemanticHttpTimeoutMs === 'number'
                    ? { timeoutMs: config.autonomySemanticHttpTimeoutMs }
                    : {}),
                ...(resolved.now ? { now: resolved.now } : {}),
            }));
        }
        else if (spoolConfigured) {
            fill('semanticUpdates', createSemanticUpdateInbox({
                directory: semanticInboxDir,
                keyEnv: typeof config?.autonomySemanticInboxKeyEnv === 'string' && config.autonomySemanticInboxKeyEnv.trim() !== ''
                    ? config.autonomySemanticInboxKeyEnv.trim()
                    : 'DSH_SEMANTIC_INBOX_KEY',
                allowedSources: semanticInboxSources,
                ...(resolved.now ? { now: resolved.now } : {}),
            }));
        }
    }
    if (resolved.semanticUpdateArbitration === true && resolved.semanticUpdates === undefined) {
        throw new Error('semantic update arbitration requires a semantic update port');
    }
    // W5-0（A 接线 · W3-3/W4-1 增量账本消费链）：总闸 incrementalEncodingEnabled()
    // （kernelRegistry 键 visualDiff.incremental，index.ts 铸入、缺省 0=关）为真 ⇒
    // 补挂增量观察槽进副本（ΑΩ-R44 后出口回写原 deps）—— createPerceive 每帧把
    // ScreenStateLedger 判决与 deliverIncremental 投递产物写入此槽（runtime.ts 的
    // 注入缝；该文件禁改，缝在此接）。调用方（宿主编码层/工具面）经
    // deps.incrementalObserver.current 读「这一帧该作为关键帧/补丁/滚动条带投递
    // 给模型」的事实源。总闸关 ⇒ 槽缺席，perceive 零写入（感知行为与接线前逐字节
    // 一致——零回归红律）；只填缺席位，测试显式注入的观察槽优先。
    if (incrementalEncodingEnabled()) {
        fill('incrementalObserver', { current: null });
    }
    // ΑΩ-R12（drag 执行面接线）：拖拽端口 —— 根层 system.dragMouse 的四拍时序
    //（移→按→移→放）适配为 RuntimeDeps.drag 的像素四元组方言；任何失败收敛
    // {ok:false, error}（绝不抛 —— 运行层铁律由端口收口，execute 侧收敛 error
    // 结局）。只填缺席位 —— 测试显式注入的假件优先；不注入且无端口的离线调用
    // 保持 execute 的防御式降级路径（no_effect + 诚实注记）。
    fill('drag', async (startX, startY, endX, endY, expectedSize, dispatchGuard) => {
        try {
            await system.dragMouse({ x: startX, y: startY }, { x: endX, y: endY }, undefined, expectedSize, dispatchGuard);
            return { ok: true };
        }
        catch (err) {
            if (err instanceof StaleDispatchError)
                throw err;
            return { ok: false, error: errText(err) };
        }
    });
    if (resolved.surfaceDirector) {
        fill('dragSurface', async (start, end, surface, modifiers, dispatchGuard) => {
            try {
                await system.dragMouseSurface(start, end, surface, modifiers, dispatchGuard);
                return { ok: true };
            }
            catch (err) {
                if (err instanceof StaleDispatchError)
                    throw err;
                return { ok: false, error: errText(err) };
            }
        });
    }
    if (typeof config?.hotkeyBlacklist === 'string') {
        fill('hotkeyBlacklistCsv', config.hotkeyBlacklist);
    }
    // ΠΑΝ-58（OCR 接线）：config.ocrLang → RuntimeDeps.ocrLang —— 词级 OCR 语言
    // 自此进自主环血脉（缺省 'eng' 与旧硬编码同值 ⇒ 缺省行为零变化；用户改
    // chi_sim+eng 即生效 —— 中文判据链恢复的前提）。config 缺该键（旧调用方/
    // 测试桩）⇒ 不补挂（变异面不添 undefined 键）。config.enableOcr（OCR 总开
    // 关，缺省关）⇒ ocrServerFirst（缺省词级 OCR 优先走服务端 L2 readTextAny，
    // 缺席回退 legacy —— 既有 config 门控，缺省旧路径）。
    if (typeof config?.ocrLang === 'string' && config.ocrLang.trim() !== '') {
        fill('ocrLang', config.ocrLang);
    }
    if (config?.enableOcr === true) {
        fill('ocrServerFirst', true);
        // ΠΑΝ-57（生产 popup 供方）：OCR 总开 ⇒ 弹窗语义词表随栈入感知（感知链的
        // 弹窗通道点亮 —— 几何 + 词证双模经施密特迟滞产 popupNotes，策略①弹窗
        // 优先律与免看门控红线在生产可达）；缺省关 ⇒ 通道缺席，感知行为与接线前
        // 逐字节一致（零回归红律）。
        if (typeof config?.popupKeywords === 'string' && config.popupKeywords.trim() !== '') {
            fill('popupKeywords', config.popupKeywords);
        }
    }
    // W2-0（B）：W1 执行层四连改接线 —— 补挂进副本（ΑΩ-R44 后出口随 attachedKeys
    // 回写原 deps；调用方随后以同一 deps 铸 createExecute({...deps, spec})，
    // probe/focus/w1 三注入位即随行生效；与 lastSnapshotRef 同一补挂回传模式）。
    // 只填缺席位 —— 测试显式注入的假件优先。
    // activation：config.autonomyW1Exec 缺省 true（Schema 默认语义）；探针懒点亮
    //（物理服务已存活才生效，绝不主动 spawn），焦点源带 origin 标签（工具层无标签
    // 记录绝不触发执行层短路 —— focusTracker 三重资格闸同律）。
    if (config?.autonomyW1Exec !== false) {
        resetFocusForRun(); // W2-0（B）：任务边界焦点清账（跨 run 短路污染的隔离律）
        fill('probe', createLazyExecProbe());
        fill('focus', createExecFocusSource());
        fill('focusedElementRect', async () => system.getFocusedElementRect());
        const tuning = w1TuningFromConfig(config);
        if (Object.keys(tuning).length > 0)
            fill('w1', tuning);
    }
    // D-G182/D-G156/D-G158/D-G160：宿主给定精确目标窗口时，每轮感知前用原生身份复核前台；仅 mismatch
    // 才按 windowId 精确切换并再次核验。目标窗及其 owner 链上的 UIA 模态对话框保持活动身份；
    // 无关前台优先恢复当前模态，模态失效或主窗恢复后清空旧模态链，避免陈旧 HWND 身份复活。
    // 显式 beforePerceive 优先，缺席保持旧路径。
    const targetWindowId = typeof resolved.targetWindowId === 'string' ? resolved.targetWindowId.trim() : '';
    let activeWindowId = targetWindowId;
    const authorizedModalWindowIds = new Set();
    if (targetWindowId !== '') {
        authorizedModalWindowIds.add(targetWindowId);
        fill('activeTargetWindowId', () => activeWindowId);
    }
    if (resolved.surfaceDirector && targetWindowId !== '' && resolved.surfaceHint === undefined) {
        fill('surfaceHint', async () => (await system.getForegroundWindowIdentity())?.surface ?? null);
    }
    const currentTargetWindowId = () => (typeof resolved.activeTargetWindowId === 'function' ? resolved.activeTargetWindowId() : undefined) ?? targetWindowId;
    if (config?.autonomyUiaPerception === true && targetWindowId !== '' && resolved.uiaElements === undefined) {
        resolved.uiaElements = scopedUiaReader(currentTargetWindowId, resolved.sleep, config.autonomyNativeControl === true || config.autonomyIconActionabilityCheck === true || config.autonomyIconPixelCheck === true ||
            config.autonomyRequireControlIdentity === true);
        attachedKeys.add('uiaElements');
    }
    if (targetWindowId !== '' && typeof resolved.beforePerceive !== 'function') {
        fill('beforePerceive', async () => {
            const checkTime = () => {
                if (taskExpired())
                    throw new Error('Window recovery deadline exceeded');
            };
            const current = await system.getForegroundWindowIdentity();
            checkTime();
            if (current?.windowId === targetWindowId) {
                activeWindowId = targetWindowId;
                authorizedModalWindowIds.clear();
                authorizedModalWindowIds.add(targetWindowId);
                return;
            }
            if (current?.windowId && current.windowId !== current.ownerWindowId &&
                current.ownerWindowId !== undefined && authorizedModalWindowIds.has(current.ownerWindowId) &&
                current.isModal === true) {
                authorizedModalWindowIds.add(current.windowId);
                activeWindowId = current.windowId;
                return;
            }
            const recoveryWindowId = activeWindowId !== '' && activeWindowId !== targetWindowId
                ? activeWindowId
                : targetWindowId;
            try {
                await system.switchWindowById(recoveryWindowId);
                checkTime();
                const after = await system.getForegroundWindowIdentity();
                checkTime();
                if (after?.windowId !== recoveryWindowId ||
                    (recoveryWindowId !== targetWindowId &&
                        (after.isModal !== true || after.ownerWindowId === undefined ||
                            !authorizedModalWindowIds.has(after.ownerWindowId)))) {
                    throw new Error(`window ${recoveryWindowId} is not foreground after exact switch`);
                }
                activeWindowId = recoveryWindowId;
                return;
            }
            catch (error) {
                if (recoveryWindowId === targetWindowId)
                    throw error;
            }
            checkTime();
            await system.switchWindowById(targetWindowId);
            checkTime();
            const after = await system.getForegroundWindowIdentity();
            checkTime();
            if (after?.windowId !== targetWindowId) {
                throw new Error(`target window ${targetWindowId} is not foreground after exact switch`);
            }
            activeWindowId = targetWindowId;
            authorizedModalWindowIds.clear();
            authorizedModalWindowIds.add(targetWindowId);
        });
    }
    if (config?.autonomyObservationZoomInspect === true && resolved.zoomInspect === undefined) {
        fill('zoomInspect', {
            inspect: async (input) => {
                try {
                    if (!Number.isFinite(input.x) || !Number.isFinite(input.y) ||
                        input.x < 0 || input.x > 1 || input.y < 0 || input.y > 1 ||
                        !Number.isFinite(input.halfSize) || input.halfSize <= 0 || input.halfSize > 0.5) {
                        return { ok: false, errorCode: 'invalid-arguments' };
                    }
                    const foreground = input.surface?.startsWith('host:') === true
                        ? await system.getForegroundWindowIdentity()
                        : null;
                    if (input.surface !== undefined && foreground?.surface !== undefined && foreground.surface !== input.surface) {
                        return { ok: false, errorCode: 'surface-mismatch' };
                    }
                    let region = {
                        x: Math.max(0, input.x - input.halfSize),
                        y: Math.max(0, input.y - input.halfSize),
                        width: Math.min(1, input.x + input.halfSize) - Math.max(0, input.x - input.halfSize),
                        height: Math.min(1, input.y + input.halfSize) - Math.max(0, input.y - input.halfSize),
                    };
                    if (input.autoDescend) {
                        let previousEntropy = 0;
                        for (let depth = 0;; depth++) {
                            const probe = await backend.captureProcessed({
                                metaOnly: true,
                                wantSalience: true,
                                region,
                                ...(input.surface !== undefined ? { surface: input.surface } : {}),
                            });
                            const entropy = probe.salience?.stats?.max ?? 0;
                            if (pyramidShouldStop(previousEntropy, entropy, depth))
                                break;
                            const next = probe.salience ? nextPyramidRegion(region, probe.salience, { x: input.x, y: input.y }) : null;
                            if (!next || (next.region.width >= region.width * 0.95 && next.region.height >= region.height * 0.95))
                                break;
                            region = next.region;
                            previousEntropy = entropy;
                        }
                    }
                    const size = input.surface !== undefined
                        ? await system.getSurfaceSize(input.surface)
                        : await system.getScreenSize();
                    const extent = Math.max(size.width * region.width, size.height * region.height);
                    const upscale = Math.min(8, Math.max(1, config.compressWidth / Math.max(1, extent)));
                    const gridDivisions = config.gridDivisions * 2;
                    const capture = await system.captureScreenWithOverlay({
                        format: 'jpeg',
                        quality: Math.max(config.jpegQuality, 92),
                        region,
                        upscale,
                        gridDivisions,
                        gridLabels: gridDivisions > 1,
                        maxWidth: config.compressWidth,
                        wantHashes: true,
                        keepFrame: true,
                        keepEvidence: true,
                        ...(input.surface !== undefined ? { surface: input.surface } : {}),
                    });
                    if (!capture.buffer)
                        return { ok: false, errorCode: 'capture-failed' };
                    const windowIdDigest = foreground?.windowId
                        ? createHash('sha256').update(foreground.windowId, 'utf8').digest('hex')
                        : null;
                    return {
                        ok: true,
                        observationDigest: capture.dhash,
                        frameId: capture.frameId,
                        surface: capture.surface ?? input.surface ?? null,
                        windowIdDigest,
                    };
                }
                catch {
                    return { ok: false, errorCode: 'capture-failed' };
                }
            },
        });
    }
    if (config?.autonomyObservationWindowSwitch === true && resolved.switchWindow === undefined) {
        fill('switchWindow', {
            switchById: async (input) => {
                const digestOfWindow = (windowId) => typeof windowId === 'string' && windowId !== ''
                    ? createHash('sha256').update(windowId, 'utf8').digest('hex')
                    : null;
                if (!isCanonicalNativeWindowId(input.windowId) || !authorizedModalWindowIds.has(input.windowId)) {
                    return { dispatched: false, handoff: 'unavailable', errorCode: 'unauthorized' };
                }
                let before = null;
                try {
                    before = await new TaskDeadline(2000).observe('window-preflight', () => system.getForegroundWindowIdentity());
                }
                catch {
                    before = null;
                }
                if (typeof before?.windowId !== 'string' || before.windowId === '') {
                    return { dispatched: false, handoff: 'unavailable', errorCode: 'preflight-unavailable' };
                }
                if (input.surface !== undefined && before.surface !== undefined && before.surface !== input.surface) {
                    return { dispatched: false, handoff: 'unavailable', errorCode: 'surface-mismatch' };
                }
                const expectedSurface = input.surface ?? before.surface;
                const valid = () => authorizedModalWindowIds.has(input.windowId) && !taskExpired('window-switch');
                if (!valid())
                    return { dispatched: false, handoff: 'unavailable', errorCode: 'preflight-unavailable' };
                const beforeWindowDigest = digestOfWindow(before.windowId);
                const sleep = resolved.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
                let dispatchError = null;
                let switched = false;
                // Window activation is idempotent. A transient desktop API failure may
                // occur while the target is being created, so allow one bounded retry
                // before declaring the handoff unavailable. No text or click is replayed.
                for (let attempt = 0; attempt < 2; attempt++) {
                    if (!valid())
                        break;
                    try {
                        await system.switchWindowById(input.windowId);
                        switched = true;
                        break;
                    }
                    catch (error) {
                        dispatchError = error;
                        if (attempt === 0 && valid())
                            await sleep(25);
                    }
                }
                if (!switched) {
                    return {
                        dispatched: true,
                        handoff: 'unavailable',
                        beforeWindowDigest,
                        errorCode: 'dispatch-failed',
                        retryAttempted: dispatchError !== null,
                    };
                }
                let after = null;
                const handoffDeadline = new TaskDeadline(2000);
                for (let attempt = 0; attempt < 40 && valid() && !handoffDeadline.expired(); attempt++) {
                    if (attempt > 0) {
                        await sleep(Math.min(4 * 2 ** (attempt - 1), 50, handoffDeadline.remaining()));
                        if (!valid() || handoffDeadline.expired())
                            break;
                    }
                    try {
                        after = await handoffDeadline.observe('foreground-confirmation', () => system.getForegroundWindowIdentity());
                    }
                    catch {
                        after = null;
                    }
                    if (after?.windowId === input.windowId)
                        break;
                }
                const afterWindowDigest = digestOfWindow(after?.windowId);
                const handoff = after?.windowId === input.windowId && valid() && !handoffDeadline.expired() &&
                    (expectedSurface === undefined || after.surface === expectedSurface)
                    ? 'verified'
                    : typeof after?.windowId === 'string' && after.windowId !== '' ? 'mismatch' : 'unavailable';
                if (handoff === 'verified') {
                    activeWindowId = input.windowId;
                    if (input.windowId === targetWindowId) {
                        authorizedModalWindowIds.clear();
                        authorizedModalWindowIds.add(targetWindowId);
                    }
                }
                return {
                    dispatched: true,
                    handoff,
                    beforeWindowDigest,
                    afterWindowDigest,
                    surface: after?.surface ?? input.surface ?? null,
                    ...(handoff === 'verified' ? {} : { errorCode: 'handoff-unavailable' }),
                };
            },
        });
    }
    const frames = createFramePorts(resolved);
    const explicitPreDispatchFrameHash = resolved.preDispatchFrameHash;
    const preDispatchFrameHash = typeof explicitPreDispatchFrameHash === 'function'
        ? explicitPreDispatchFrameHash
        : frames.preDispatchFrameHash;
    fill('preDispatchFrameHash', preDispatchFrameHash);
    const explicitPreDispatchTimeoutMs = resolved.preDispatchTimeoutMs;
    if (typeof explicitPreDispatchTimeoutMs === 'number') {
        fill('preDispatchTimeoutMs', explicitPreDispatchTimeoutMs);
    }
    // ΑΩ-R44（最小变异面 · 出口一次回写）：恰把本次补挂的缺席位写回调用方原对象。
    // 定谳依据（调用方审计 —— 回写不可删除，删除即生产回归）：
    //  · 生产血脉 tools/autonomousRun.ts 的 runPilotLoop 以「本函数返回后紧接
    //    createExecute({ ...deps, spec })」消费补挂回传（感知/执行共享 before 帧
    //    + probe/focus/focusedElementRect/w1/drag 随行入执行面）；
    //  · 接线测试直读补挂后的原 deps（w2wire 直调 deps.drag、w5wire/w7fullon 读
    //    deps.incrementalObserver 的感知写回、autonomy.integration 读
    //    deps.lastSnapshotRef 的感知写回）。
    // 变异面由 attachedKeys 记账钉死：至多 lastSnapshotRef/incrementalObserver/
    // drag/probe/focus/focusedElementRect/w1/preDispatchFrameHash/preDispatchTimeoutMs/
    // actionSpineLifecycle/actionSpineLifecycleAudit/actionSpineLifecycleDurable 十二键，
    // 且均为零覆盖的缺席位补挂 —— 除此清单外原对象分毫不动。
    for (const key of attachedKeys) {
        // 同形 Record 断言：key 与值同源于 resolved（联合索引直赋会被 TS 拒收）
        deps[key] = resolved[key];
    }
    // W2-0（B）：免看门控（C1）接线 —— 本地帧哈希端口同时回传执行面，
    // 使入口闸之后的尺寸/焦点/采样窗口仍在真实物理派发前复核。
    // 五重与门（总闸/端口/基线/弹窗/语境）保证只有最窄的「无影响 + 双层 benign」
    // 类（外加 benign wait 值守）可跳过确认型感知；端口失败 ⇒ 照旧感知（零回归）。
    // activation：config.autonomyW1FrameGate 缺省 true；false ⇒ 端口缺席，
    // autoPilot 门控整体降级（与接线前逐字节同路径）。
    const w1FrameHash = config?.autonomyW1FrameGate !== false ? frames.frameHash : undefined;
    const tierCsv = typeof config?.autonomyAllowTiers === 'string' ? config.autonomyAllowTiers : '';
    const allowTiers = tierCsv
        .split(',')
        .map(w => w.trim().toLowerCase())
        .filter((w) => VALID_TIERS.has(w));
    const forbiddenKeywords = csvWords(config?.autonomyForbiddenKeywords);
    const maxSteps = typeof config?.autonomyMaxSteps === 'number' && Number.isFinite(config.autonomyMaxSteps) && config.autonomyMaxSteps >= 1
        ? Math.floor(config.autonomyMaxSteps)
        : undefined;
    // ΝΩ-46（model-based 反事实接线）：世界模型只读面注入 Φ-9 评分内核（模块默认
    // 持有者——决策面调用点 breakTieBand/岔路账不携带 worldModel 字段，经此兜底
    // 吃到模型）。立法边界：prophecy 铁律「绝不影响动作选择」禁的是**回写与动作
    // 选择耦合的审计回路**（mint→settle→observe 回灌的学习闭环不得反向牵动当步
    // 裁决）；此处是**决策面独立读模型**——评分按（量化屏型 × 4×4 动作格）向
    // prophecyWorldModel 单例 predict 一次（只读，绝不 mint/observe/settle），
    // prophecy 的账本与挂起预言分毫不因本接线而动。开关同门 enableProphecy：
    // false ⇒ 不注入且清除旧接线（最新铸栈胜出——闭环逐字节旧路径，零回归红律）；
    // 实验室 gym 不经本函数铸栈 ⇒ 永不注入（确定性不变）。
    wireCounterfactualWorldModel(config?.enableProphecy !== false ? counterfactualWorldModelPort : null, 
    // ΠΑΝ-60：本栈的 pilot 域键（off 栈只清自己域 —— 不再误伤并发 pilot 的接线）
    typeof resolved.pilotId === 'string' && resolved.pilotId !== '' ? resolved.pilotId : undefined);
    const injected = resolved;
    const criteriaRecheckPort = injected.criteriaRecheck ?? injected.negativeRecheck ??
        makeDefaultCriteriaRecheck(resolved);
    const recoveryInputHolds = config?.autonomyRecoveryGate === true && config?.actionSpineInputHoldLifecycle === true
        ? resolved.inputHolds ?? {
            holdKey: (key, ttlMs) => system.holdKey(key, ttlMs),
            holdMouse: (button, ttlMs) => system.holdMouse(button, ttlMs),
            releaseHold: (holdId) => system.releaseHold(holdId),
            releaseAllHolds: (reason) => system.releaseAllHolds(reason),
            getInputHolds: () => system.getInputHolds(),
            getInputHoldAudit: () => system.getInputHoldAudit(),
        }
        : undefined;
    const injectedPolicy = resolved.policy;
    const allowNative = config?.autonomyNativeControl === true && config.autonomyW1Exec === true;
    const allowIcon = isPointEndpoint(config?.localVisionApi);
    const icons = !injectedPolicy && config?.autonomyUiaPerception === true && targetWindowId !== '' &&
        resolved.uiaElements && (allowIcon || allowNative)
        ? createIconPolicy(resolved, frames.reference, config.localVisionApi, config.visionApiTimeoutMs, {
            allowContextCheck: config.autonomyIconContextCheck === true,
            allowFocusCheck: config.autonomyIconFocusCheck === true,
            actionabilityCheck: config.autonomyIconActionabilityCheck === true,
            pixelCheck: config.autonomyIconPixelCheck === true,
            requireIdentity: config.autonomyRequireControlIdentity === true,
            regionMode: config.autonomyIconRegionCheck !== true ? 'off' : allowNative ? 'enabled' : 'unavailable',
        })
        : undefined;
    const basePolicy = injectedPolicy ?? new PolicyEngine({
        ...(icons && allowIcon ? { resolveIcon: icons.resolveIcon } : {}),
        ...(icons && allowNative ? { resolveNative: icons.resolveNative, matchesNativePlan: resolved.matchesNativePlan } : {}),
        ...(resolved.client ? { client: resolved.client } : {}),
        useVlmWhenUncertain: config?.autonomyVlmWhenUncertain !== false,
    });
    const policy = config?.autonomyWorkflowStageRecovery === true
        && resolved.workflowStages !== undefined
        && resolved.workflowStagePlan !== undefined
        && validateWorkflowStagePlan(resolved.workflowStagePlan)
        ? createWorkflowStageRecoveryPolicy(basePolicy, resolved.workflowStagePlan)
        : basePolicy;
    return {
        // ΑΩ-R44：栈内消费面一律走入口浅拷贝副本 resolved（补挂/透传同源）
        perceive: createPerceive(resolved, frames.reference, icons?.observe),
        policy,
        constitution: new AutonomyConstitution({
            allowAutonomousTiers: allowTiers.length > 0 ? allowTiers : ['benign'],
            ...(forbiddenKeywords.length > 0 ? { forbiddenKeywords } : {}),
            ...(maxSteps !== undefined ? { maxTotalSteps: maxSteps } : {}),
        }),
        // 纪元 Η（Η-1 认识论闸门生产接线）：config.enableEpistemicGate 缺省 true（Schema
        // 默认语义），但执法面按红律收窄 —— 仅 destructive 动作且自报置信 < 0.3 才允许
        // ask_human/abort 熔断（「高危 × 低校准置信」窄条件）；sensitive 常规置信路径
        // （如宪法审批流）与良性路径绝不拦截，至多收一条 proceed/ask_vlm 步注记。
        // enableEpistemicGate === false ⇒ 整字段缺席，闭环走纪元 Η 前逐字节旧路径。
        ...(config?.enableEpistemicGate !== false
            ? {
                epistemicGate: {
                    vlmAvailable: () => {
                        try {
                            if (resolved.client)
                                return resolved.client.configured !== false;
                            return isGlmConfigured();
                        }
                        catch {
                            return false;
                        }
                    },
                    blockOnlyTiers: ['destructive'],
                    blockOnlyBelowConfidence: 0.3,
                },
            }
            : {}),
        // 纪元 Ι（自我模型生产接线）：config.enableSelfModel 缺省 true（Schema 默认
        // 语义）⇒ 把经验胜任度后验单例铸进栈（认识论闸门的置信源换为实测校准置信；
        // 单例对冷启动格子返回 null ⇒ 闸门自动回落纪元 Η 自报链，零行为差）。
        // 同时把 minEvidence/halfLifeH 两键灌进单例（configure 部分覆盖语义，非法值
        // 由 SelfModel 内部逐键回退缺省）；enableSelfModel === false ⇒ 字段缺席，
        // 闸门走自报置信路径。configure/reset 的完整接线（含 enableSelfModel
        // 总开关）由主控 src/index.ts 负责 —— 本处只保证栈内消费面就绪。
        ...(config?.enableSelfModel !== false
            ? {
                selfModel: (() => {
                    selfModel.configure({
                        minEvidence: config?.selfModelMinEvidence,
                        halfLifeH: config?.selfModelHalfLifeH,
                    });
                    return selfModel;
                })(),
            }
            : {}),
        // 纪元 Ε（预言引擎生产接线）：config.enableProphecy 缺省 true（Schema 默认
        // 语义）⇒ 铸审计引擎进栈：动作前按（屏型指纹 × 动作键）向世界模型铸预言、
        // 动作后第一次感知到达时结算（hit/miss/no-model 三态入账，错题本自动生成）。
        // 纯旁路三铁律：绝不阻断动作、绝不改写 PilotResult 既有字段（至多一步
        // journal 注记）、任何故障只丢预言绝不炸环。世界模型用 prophecy 单例
        //（进程内跨 run 存活 —— 结算回灌 observe 让模型逐步走出无知，Dyna 式）；
        // 时钟透传注入钟（挂起作废律与账本 ts 同源）。enableProphecy === false ⇒
        // 字段缺席，闭环逐字节旧路径。
        // W8-C1（惊异喂养生接线 · D-G2 清偿）：surpriseFeed 构造期通道接通 —— 结算
        // 失手即自动喂惊异消费单例 surpriseEvolution（surpriseRunRecord 只喂失手、
        // 水位线零重喂；w8.prophecy G2-3 已证真引擎结构直收）。纯旁路：喂养面由
        // prophecy 侧防御吞错，绝不影响铸栈与闭环。
        ...(config?.enableProphecy !== false
            ? {
                prophecy: new ProphecyEngine({
                    worldModel: prophecyWorldModel,
                    ...(resolved.now ? { now: resolved.now } : {}),
                    surpriseFeed: surpriseEvolution,
                }),
            }
            : {}),
        ...(resolved.now ? { now: resolved.now } : {}),
        ...(resolved.sleep ? { sleep: resolved.sleep } : {}),
        ...(resolved.onStep ? { onStep: resolved.onStep } : {}),
        ...(resolved.beforePerceive ? { beforePerceive: resolved.beforePerceive } : {}),
        // W2-0（B）：免看门控的闭环消费面 —— frameHash 端口与门控配置随栈入环
        //（runAutonomousLoop 消费 AutonomyDeps.frameHash/perceptionGate）；配置脏值
        // 由 autoPilot 的 gateNumIn 就地收敛（此处只透传，不重复收口）。
        ...(w1FrameHash ? { frameHash: w1FrameHash } : {}),
        // D-G180：物理派发前新鲜度闸独立于免看门控优化；缺省同源截屏，显式端口优先。
        preDispatchFrameHash,
        ...(typeof explicitPreDispatchTimeoutMs === 'number'
            ? { preDispatchTimeoutMs: explicitPreDispatchTimeoutMs }
            : {}),
        ...(config?.autonomyW1FrameGate !== false
            ? {
                perceptionGate: {
                    hammingTolerance: config?.autonomyW1GateHammingTolerance,
                    pollIntervalMs: config?.autonomyW1GatePollIntervalMs,
                    pollMaxMs: config?.autonomyW1GatePollMaxMs,
                    maxConsecutiveSkips: config?.autonomyW1GateMaxConsecutiveSkips,
                },
            }
            : {}),
        // W4-0（C 接线）：探索前沿（W3-7 R2）—— enableExploration（缺省 false）为真
        // ⇒ 铸共享 ExplorationLedger 注入 deps.exploration（③″ 恢复态升级分支的 UCB
        // 择路 + 步落账回报）；false ⇒ 端口缺席，升级路径逐字节旧路（零回归红律）。
        // run 级状态（建议预算/交替律）随每次铸栈归零；persistPath 在场 ⇒ 跨会话恢复。
        ...(config?.enableExploration === true
            ? { exploration: w4ExplorationFor(config?.explorationPersistPath, resolved.pilotId) }
            : {}),
        // ΠΑΝ-56（宏执行入宪）：宏步词面预扫描端口 —— ④ 宪法裁决相位对
        // recall_skill/macro 解析宏链拼词面串过律③（危险步 ⇒ destructive ⇒
        // 硬法恒审批，与直接点击同级）。安全修复：缺省接线直接生效（调用方显式
        // 注入优先 —— 只填缺席位律）。
        ...(!resolved.macroRiskScan
            ? { macroRiskScan: defaultMacroRiskScan }
            : {}),
        // 终局同帧复核：正反判据共享同一当帧全文；显式 criteriaRecheck 优先，
        // 旧 negativeRecheck 注入自动升级为统一端口，生产缺省直接强采 OCR。
        criteriaRecheck: criteriaRecheckPort,
        negativeRecheck: criteriaRecheckPort,
        // ΠΑΝ-60（多 pilot 隔离）：pilot 域键随栈入环（steer 会话/岔路卡/世界模型
        // 接线回落/评分上下文按域分持；缺席 ⇒ 共享域，单 pilot 语义零回归）
        ...(typeof resolved.pilotId === 'string' && resolved.pilotId !== ''
            ? { pilotId: resolved.pilotId }
            : {}),
        ...(resolved.semanticUpdates ? { semanticUpdates: resolved.semanticUpdates } : {}),
        ...(resolved.semanticUpdateArbitration === true ? { semanticUpdateArbitration: true } : {}),
        ...(resolved.onSemanticUpdate ? { onSemanticUpdate: resolved.onSemanticUpdate } : {}),
        ...(resolved.persistSteerAmendment ? { persistSteerAmendment: resolved.persistSteerAmendment } : {}),
        ...(resolved.finalStateObserver ? { finalStateObserver: resolved.finalStateObserver } : {}),
        ...(resolved.recoverySurface ? { recoverySurface: resolved.recoverySurface } : {}),
        ...(recoveryInputHolds ? { inputHolds: recoveryInputHolds } : {}),
        ...(resolved.evidenceGraph || resolved.surfaceDirector || resolved.taskStateStore || resolved.observationActionStore
            ? {
                ...(resolved.evidenceGraph ? { evidenceGraph: resolved.evidenceGraph } : {}),
                evidenceSurface: resolved.evidenceSurface
                    ?? (() => runtimeEvidenceSurface(resolved)),
            }
            : {}),
        ...(resolved.evidenceGraphStore ? { evidenceGraphStore: resolved.evidenceGraphStore } : {}),
        ...(resolved.evidenceGraphAudit ? { evidenceGraphAudit: true } : {}),
        ...(resolved.predictivePlanner ? { predictivePlanner: resolved.predictivePlanner } : {}),
        ...(resolved.predictiveResidualState ? { predictiveResidualState: resolved.predictiveResidualState } : {}),
        ...(resolved.predictiveOutcome ? { predictiveOutcome: resolved.predictiveOutcome } : {}),
        ...(resolved.anticipatoryPolicyTree ? { anticipatoryPolicyTree: resolved.anticipatoryPolicyTree } : {}),
        ...(resolved.speculativeExecution ? { speculativeExecution: resolved.speculativeExecution } : {}),
        ...(resolved.validatedReplayHead ? { validatedReplayHead: resolved.validatedReplayHead } : {}),
        ...(resolved.predictiveCalibrationFeedback ? { predictiveCalibrationFeedback: true } : {}),
        ...(resolved.nativeLoop ? { nativeLoop: resolved.nativeLoop } : {}),
        ...(resolved.verifierEnsemble ? { verifierEnsemble: resolved.verifierEnsemble } : {}),
        ...(resolved.taskState ? { taskState: resolved.taskState } : {}),
        ...(resolved.taskStateStore ? { taskStateStore: resolved.taskStateStore } : {}),
        ...(resolved.taskStateEvidence ? { taskStateEvidence: resolved.taskStateEvidence } : {}),
        ...(resolved.continuationCarriers ? { continuationCarriers: resolved.continuationCarriers } : {}),
        ...(resolved.continuationCompaction ? { continuationCompaction: resolved.continuationCompaction } : {}),
        ...(resolved.claimSupportGate ? { claimSupportGate: resolved.claimSupportGate } : {}),
        ...(resolved.workflowStages
            ? {
                workflowStages: resolved.workflowStages,
                ...(resolved.workflowStagePlan !== undefined ? { workflowStagePlan: resolved.workflowStagePlan } : {}),
            }
            : {}),
        ...(resolved.commitContracts
            ? {
                commitContracts: resolved.commitContracts,
                ...(resolved.commitContractRegistry !== undefined ? { commitContractRegistry: resolved.commitContractRegistry } : {}),
                ...(resolved.commitStateObserver !== undefined ? { commitStateObserver: resolved.commitStateObserver } : {}),
            }
            : {}),
        ...(resolved.commitContractEvidence ? { commitContractEvidence: resolved.commitContractEvidence } : {}),
        ...(resolved.decisionState
            ? {
                decisionState: resolved.decisionState,
                ...(resolved.decisionStateSource !== undefined ? { decisionStateSource: resolved.decisionStateSource } : {}),
                ...(resolved.decisionActionRegistry !== undefined ? { decisionActionRegistry: resolved.decisionActionRegistry } : {}),
                ...(resolved.decisionStateSessionId !== undefined ? { decisionStateSessionId: resolved.decisionStateSessionId } : {}),
            }
            : {}),
        ...(resolved.eodaRuntime
            ? {
                eodaRuntime: resolved.eodaRuntime,
                ...(resolved.eodaLedger !== undefined ? { eodaLedger: resolved.eodaLedger } : {}),
                ...(resolved.eodaAssessor !== undefined ? { eodaAssessor: resolved.eodaAssessor } : {}),
                ...(resolved.eodaChangeSource !== undefined ? { eodaChangeSource: resolved.eodaChangeSource } : {}),
                ...(resolved.eodaPolicy !== undefined ? { eodaPolicy: resolved.eodaPolicy } : {}),
                ...(resolved.eodaSessionId !== undefined ? { eodaSessionId: resolved.eodaSessionId } : {}),
            }
            : {}),
        ...(resolved.observationActions ? { observationActions: resolved.observationActions } : {}),
        ...(resolved.observationBudget ? { observationBudget: resolved.observationBudget } : {}),
        ...(resolved.observationActionEvidence ? { observationActionEvidence: resolved.observationActionEvidence } : {}),
        ...(resolved.observationActionStore ? { observationActionStore: resolved.observationActionStore } : {}),
        ...(resolved.capabilityRouter ? { capabilityRouter: resolved.capabilityRouter } : {}),
        ...(resolved.interfaceRepository ? { interfaceRepository: resolved.interfaceRepository } : {}),
        ...(resolved.mcpExecution ? { mcpExecution: resolved.mcpExecution } : {}),
        ...(resolved.cliExecution ? { cliExecution: resolved.cliExecution } : {}),
        ...(resolved.webBrowserChoice !== undefined ? { webBrowserChoice: resolved.webBrowserChoice } : {}),
        ...(resolved.client !== undefined ? { client: resolved.client } : {}),
        ...(typeof resolved.finalStateObserverTimeoutMs === 'number'
            ? { finalStateObserverTimeoutMs: resolved.finalStateObserverTimeoutMs }
            : {}),
        ...(resolved.tutorialSteps !== undefined ? { tutorialSteps: resolved.tutorialSteps } : {}),
        ...(typeof resolved.tutorialGateTimeoutMs === 'number'
            ? { tutorialGateTimeoutMs: resolved.tutorialGateTimeoutMs }
            : {}),
        // W4-0（B 接线）：活意图漂移（W3-5 H2）—— autonomySteerEnabled（缺省 false）
        // 为真 ⇒ steer 端口点亮（driveLoop 环内铸会话逐步出题，出题 ⇒ steer-drift
        // 升级提问）；false ⇒ 端口缺席，环内零执行（逐字节旧路径）。
        ...(config?.autonomySteerEnabled === true ? { steer: { enabled: true } } : {}),
        // W4-0（B 接线）：岔路账（W3-6 H3）—— 单例适配注入（调用方显式注入优先，
        // 只填缺席位）。纯旁路簿记：每步决策后 record（rankTopK 与 scoreOptions 同源
        // 内核）、goal failed/aborted 时 generateCard；PilotResult 既有字段分毫不动，
        // 缺省注入即安全（无 config 门 —— 簿记面零行为差）。deps 是 RuntimeDeps ——
        // branchLedger 是 AutonomyDeps 的字段（闭环消费面），此处按其部分面收窄读取
        //（ΑΩ-R44：读副本 resolved —— 与栈内其余消费面同源）。
        ...(resolved.branchLedger
            ? {}
            : {
                branchLedger: {
                    record: (options, ctx, meta) => branchLedgerSingleton.record(options, ctx, meta),
                    generateCard: (failure) => generateBranchCard(branchLedgerSingleton, failure),
                },
            }),
    };
}
export { createExecute, createPerceive };
export { parsePdfTutorial, parsePdfTutorialForm, parsePdfTutorialOcr, PdfTutorialOcrError } from './pdfTutorial.js';
export { compileShotcutProject, ShotcutProjectError } from './shotcutProject.js';
export { analyzeVideoTutorial, compareVideoTutorial, extractVideoTutorialFrames, VideoTutorialError } from './videoTutorial.js';
export { parseVideoTutorialOcr, trackVideoTutorialText, VideoTutorialOcrError } from './videoTutorialOcr.js';
export { createWebTutorialPort, loadWebTutorial, parseWebTutorialHtml } from './webTutorial.js';
export { extractPptxWorkedExampleTemplate, instantiatePptxWorkedExample, appendPptxWorkedExampleSlide, PptxWorkedExampleTemplateError, PptxWorkedExampleInstantiationError } from './workedExampleTemplate.js';
export { extractOdpWorkedExampleTemplate, instantiateOdpWorkedExample, appendOdpWorkedExampleSlide, OdpWorkedExampleTemplateError, OdpWorkedExampleInstantiationError } from './odpWorkedExample.js';
