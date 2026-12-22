// src/autonomy/runtime.ts
// W6-1 结构性保留登记（smell.over-engineering）：createExecute 巨型闭包的原注记。
// ΑΩ-R12（W6-1 保留登记的就地清偿）：createExecute 的按 kind 分支已拆为具名
// 处理器（click/type/scroll/hotkey/drag/inspect/ask_vlm/recall_skill/macro/
// declare/wait 与 default），公共前置（坐标换算/采样稳态门）与公共后置（三区
// 判决/记账/不动作族诚实账）提为共享小函数 —— 处理器为闭包内本地函数，环内
// 状态（verifiedCount/vlmBudget/探针/焦点源）仍就地织成、不经参数传递重构，
// 各 case 体原位搬迁调用序不变：行为与导出面逐字节保持。
// 纪元 Φ（真实运行时适配层）：把十器官的纯决策世界接到真实躯体 —— 截屏、指纹、
// OCR、云脑接地、system 键鼠。Φ-4 闭环只消费 perceive/execute 两个函数面，
// 本模块就是这两个函数面的铸造厂：
//   · createPerceive：截屏 → (dhash, 宽高, OCR 词, VLM 元素可选) → composeSnapshot
//   · createExecute：PolicyAction → system 键鼠/云脑问答 → 再截屏验证 → StepOutcome
// 全部依赖可注入（RuntimeDeps）—— 离线测试注入假截屏序列/假 OCR/假云脑，
// 缺省走真实管线（physicalBackend 截屏、perceptualHash 指纹、textReader 词级
// OCR、vlm/grounding 云脑接地、system 键鼠）。
// 铁律：具名导出、绝不抛异常（一切失败收敛为 error 结局或降级记 degraded）、
// system 调用方式逐字模仿 clickMouse.ts / typeText.ts（像素/归一化换算同律）。
//
// W8-B2（doctor smell.over-engineering 清偿 · D-F2 千行文件群）：低风险分区已
// 拆至兄弟文件（actionVerifier W6-2 先例 —— 纯类型/纯函数/自包含铸造厂整体
// 搬迁，本文件以再导出保持导入面不变，消费方零改动、行为零漂移）：
//   · runtime.types.ts    契约类型区（宏动作方言 / RuntimeWord / ExecOutcome 等）
//   · runtime.deps.ts     RuntimeDeps 依赖注入契约（W8-B2 新增 verifyTaskId 注入位）
//   · runtime.tuning.ts   W1-1 执行层节奏与阈值参数面（W1ExecTuning / W1_EXEC_TUNING）
//   · runtime.verdict.ts  W1-1 纯函数工具区（汉明距离/落点/网格步进/ROI 三区判决）
//   · runtime.perceive.ts 感知铸造厂（createPerceive + 缺省 OCR/云脑接地工厂）
//   · runtime.utils.ts    内部纯工具（异常归因/夹取/折叠/note 截断 —— 家族内部面）
// createExecute 拆分史：W8-B2 时按 W6-1 登记整段留守本文件（闭包状态织成）；
// ΑΩ-R12 就地清偿 —— 分支拆为闭包内具名处理器（见顶部注释），文件仍是铸造厂。
import { statSync } from 'node:fs';
import { observeDuringTask, taskExpired, taskTimeRemaining } from '../taskDeadline.js';
import { createHash } from 'node:crypto';
import { basename, isAbsolute } from 'node:path';
import { system, StaleDispatchError, TypingFocusRejected } from '../system.js';
import { getSharp } from '../_legacyDeps.js';
import { dhash } from '../perceptualHash.js';
// ΑΚΜΗ-1：判据核对先查已证事实账（终局复核经济学 —— 已付费证据不重复付费）
import { criteriaMetViaFacts, listVerifiedFacts } from '../verifiedFacts.js';
import { skillLibrary } from '../skillLibrary.js';
import { getGlmClient, isGlmConfigured } from '../vlm/glmClient.js';
import { isBrowserCriterion } from './browserGoal.js';
import { BrowserFormRefused } from './webBrowser.js';
import { boundControl, sameControlToken } from './controlEvidence.js';
import { matchesNativeHit, nativeLanding, sameNativeLanding } from './nativeLanding.js';
import { normalizeUiaPerceptionPayload } from './uiaPerception.js';
import { encodeForVlm, VlmBudget } from '../vlm/codec.js';
import { semanticFoveaRouter, worldModelAttentionEnvelope, } from '../vlm/semanticFovea.js';
import { uiMemory as uiMemorySingleton } from '../uiMemory.js';
import { getCounterfactualWorldModel } from './counterfactual.js';
import { quantizedScreenTypeOf } from './counterfactualUtil.js';
import { composeSnapshot, snapshotChanged } from './worldSnapshot.js';
import { disabledLanding, inheritDisabledGeometry } from './disabledControls.js';
import { estimateRowShift, stillTranslating } from '../motionEstimator.js';
import { kernelRegistry } from '../kernel/registry.js';
import { contextManager } from '../contextManager.js';
// W4-1（A1 技能宏重放执行接线）：宏执行器 —— 解析/排练门禁/重锚定/抽查节奏
import { executeMacro, macroTraceSummary, } from '../macroExecutor.js';
import { isCanonicalNativeWindowId } from '../physicalExecution/contracts.js';
export { W1_EXEC_TUNING } from './runtime.tuning.js';
export { w1HashDistance, pickClickPoint, gridRetryOffsets, combineRoiVerdict } from './runtime.verdict.js';
export { createPerceive } from './runtime.perceive.js';
// 家族内部面（拆分前为模块私有 —— 不进公共导出，公共面零漂移）
import { errText, clamp01, clipNote, CRITERIA_SPOT_PERIOD, DEFAULT_SCROLL_AMOUNT } from './runtime.utils.js';
// W9-1（D-G9 收口）：判据核对单一器官 —— runtime 主路径整体换用 criteriaEval
//（肯定面 fuzzy 容错 + 否定面证伪 + 语料缺席诚实降级，全走同一 DSL 同一器官）
import { evaluateCriteria, buildCriteriaPairs, fileSelectionCriteriaEvidence, hotkeyCriteriaEvidence, scrollCriteriaEvidence, requiredControlRole, selectionCriterion, nativeCriterionTarget, isClickCriterion, isTypeCriterion, typeCriteriaEvidence, } from './criteriaEval.js';
// ΠΑΝ-56（宏执行入宪）：宏步派发前的 actionGate 纯函数判定 —— F1 波（ΠΑΝ-12/14）
// 已把 ActionKind 扩员为完整物理写通道闭集，此处 import 纯判定面无环
//（actionGate → riskGate/fuzzy/approval/focusTracker/system.hotkeyPolicy，任一
// 均不回依赖 autonomy）。宏的内部逐步键鼠操作自此与直接点击同过一道闸。
import { assertActionAllowed, DEFAULT_ACTION_GATE_CONFIG } from '../tools/actionGate.js';
import { matchesRiskPatterns, DEFAULT_DANGER_PATTERNS, DEFAULT_RISK_PATTERNS } from '../riskGate.js';
import { authorizeSkillProvenance } from '../skillProvenance.js';
import { normalizePointerModifiers } from '../pointerModifiers.js';
import { recordActionEvidence, snapshotEvidenceSubject } from './evidenceGraphAdapters.js';
import { CommitContractRuntime, CommitContractRejection } from './commitContractRuntime.js';
import { verifyCommitReceipt } from './commitContracts.js';
import { DecisionStateRuntime, DecisionStateRejection, isDecisionStateWorldAction } from './decisionStateRuntime.js';
import { EodaRuntimeRejection, isEodaWorldAction } from './eodaRuntime.js';
import { VisualEvidencePersistenceRuntime, VepRuntimeRejection, } from './visualEvidencePersistenceRuntime.js';
import { normalizedToPixel } from '../pointerCoordinates.js';
import { ACTION_LIMITS } from '../sandbox/actionSchema.js';
import { finiteOrNull, w1HashDistance, pickClickPoint, gridRetryOffsets, combineRoiVerdict, judgeRoiOcr } from './runtime.verdict.js';
import { makeDefaultReadWords } from './runtime.perceive.js';
import { W1_EXEC_TUNING } from './runtime.tuning.js';
import { sameLandings } from './visualFreshness.js';
import { isMcpTaskEvidenceResult, } from './mcpExecution.js';
import { isCliTaskEvidenceResult, } from './cliExecution.js';
import { buildRuntimeActionIdentity, digestOf } from './runtimeActionIdentity.js';
import { buildActionEvidenceContract } from './actionEvidenceContract.js';
import { recoveryDispatch } from './workflowRecoveryDispatch.js';
import { captureRuntime, resolveRuntimeSurface, runtimeEvidenceSurface } from './runtime.surface.js';
import { runActionLifecycleDeferred, } from '../actionLifecycle.js';
import { verifyCausalSpineSnapshot } from '../kernel/causalSpine.js';
import { completeDurableInputHoldAcquire, completeDurableInputHoldRelease, completeDurableInputHoldReleaseAll, durableInputHoldAnchor, prepareDurableInputHoldAcquire, prepareDurableInputHoldRelease, prepareDurableInputHoldReleaseAll, } from '../inputHoldDurability.js';
class HeldHotkeyRejected extends Error {
}
function observationDigest(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.trim().toLowerCase();
    return /^[0-9a-f]{1,128}$/.test(text) ? text : null;
}
function windowDigest(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(text) ? text : null;
}
// ─── ΠΑΝ-56（宏执行入宪）：宏步 actionGate 判定的模块级纯核（执法测试面） ───
/**
 * ΠΑΝ-56：宏步工具名 → actionGate 的 ActionKind 闭集映射。
 * 宏执行器的沙箱词汇表（click_mouse/type_text/scroll_page/press_hotkey/
 * drag_mouse）恰与 F1 波扩员后的物理写通道闭集一一对应；未登记工具返回
 * undefined（宏派发面本就按 unresolved 不派发 —— 闸不重复执法）。
 */
const MACRO_STEP_KINDS = {
    click_mouse: 'click_mouse',
    type_text: 'type_text',
    scroll_page: 'scroll_page',
    press_hotkey: 'press_hotkey',
    drag_mouse: 'drag_mouse',
};
/**
 * ΠΑΝ-56：宏步落点的快照标签取证（纯函数、绝不抛）—— 归一化坐标落点在
 * 感知快照元素 bbox 内者的 label（取中心最近者）。这是 click/drag 宏步的
 * 独立证据通道：重锚定按 label 锚到元素，落点处读到的屏面标签就是「这一
 * 步将作用在什么上」的当帧实读。快照缺席/坐标缺席/无元素覆盖 ⇒ null
 * （通道诚实缺席，交 undescribed 前置执法）。
 */
export function macroStepPointLabel(stepTool, args, snapshot) {
    if (stepTool !== 'click_mouse' && stepTool !== 'drag_mouse')
        return null;
    const a = args && typeof args === 'object' ? args : {};
    const ax = stepTool === 'drag_mouse' ? a.endX : a.x;
    const ay = stepTool === 'drag_mouse' ? a.endY : a.y;
    if (typeof ax !== 'number' || !Number.isFinite(ax) || typeof ay !== 'number' || !Number.isFinite(ay))
        return null;
    const nx = Math.min(1, Math.max(0, ax));
    const ny = Math.min(1, Math.max(0, ay));
    const snap = snapshot;
    if (!snap || !(snap.width > 0) || !(snap.height > 0))
        return null;
    if (!Array.isArray(snap.elements) || snap.elements.length === 0)
        return null;
    let best = null;
    for (const el of snap.elements) {
        if (!el || typeof el.label !== 'string' || el.label.trim() === '')
            continue;
        const b = el.bbox;
        if (!b)
            continue;
        const x0 = Math.min(b.x0, b.x1) / snap.width, x1 = Math.max(b.x0, b.x1) / snap.width;
        const y0 = Math.min(b.y0, b.y1) / snap.height, y1 = Math.max(b.y0, b.y1) / snap.height;
        if (!Number.isFinite(x0) || !Number.isFinite(x1) || !Number.isFinite(y0) || !Number.isFinite(y1))
            continue;
        if (nx < x0 || nx > x1 || ny < y0 || ny > y1)
            continue; // 落点不在框内
        const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
        const dist = Math.hypot(cx - nx, cy - ny);
        if (best === null || dist < best.dist)
            best = { label: el.label, dist };
    }
    return best !== null ? best.label : null;
}
/**
 * ΠΑΝ-56：单条宏步的闸门判定（纯函数、绝不抛；执法测试的直通面）。
 *
 * 判定物料（与直接点击同级的证据面）：
 *  · click/drag 步：落点当帧快照标签作为**自述通道**（target_description ——
 *    重锚定的语义目标）与**公证通道**（evidence.ocrLabel —— 独立取证）双供；
 *    宏步 args 自带的 target_description/expected_text 原样透传（历史宏自身
 *    申报面优先，快照标签只补缺席）。任一通道经 riskGate 归一命中危险词表
 *    ⇒ 危险步（requiresApproval —— 自主环内无审批令牌可消费 ⇒ 拒绝派发，
 *    由环级宪法审批路径〔macroRiskScan 预扫描〕先行拦截）。
 *  · type 步：text 超长 / 凭据风险词（与 typeText 工具同律）。
 *  · hotkey 步：黑名单和弦（cfg 缺省不携带 —— 事实源仍是 system.pressHotkey
 *    的 P1-3 执法点）/ 粘贴×敏感焦点 / 危险上下文（args 原样透传）。
 *  · scroll 步：视口导航 ⇒ 恒放行。
 * 未登记工具 ⇒ null（不判 —— 派发面自会 unresolved）。闸门自身异常 ⇒
 * fail-closed 拒绝（宏步是最不透明的执行通道，宁可错杀一步宏绝不放过）。
 */
export function gateMacroStepFor(step, snapshot) {
    try {
        const tool = step?.tool;
        const kind = typeof tool === 'string' ? MACRO_STEP_KINDS[tool] : undefined;
        if (!kind)
            return null;
        const raw = step.args;
        const a = raw && typeof raw === 'object' ? { ...raw } : {};
        if (kind === 'click_mouse' || kind === 'drag_mouse') {
            const label = macroStepPointLabel(tool, a, snapshot);
            if (label !== null) {
                // 证据双供：快照标签既是重锚定的语义目标（自述通道补缺席），又是
                // 当帧屏读（公证通道）—— 通道来自感知快照，非宏自报。
                if (typeof a.target_description !== 'string' || a.target_description.trim() === '') {
                    a.target_description = label;
                }
                return assertActionAllowed(kind, a, undefined, { ocrLabel: label });
            }
        }
        return assertActionAllowed(kind, a);
    }
    catch {
        return { allowed: false, reason: 'unknown-action-kind', requiresApproval: false, dangerous: false };
    }
}
/**
 * Δ 纪元（敏感焦点标记）：动作目标描述的凭据语义判定（纯函数、绝不抛）——
 * 与手工 clickMouse focusRegisterStage / dragMouse sensitiveEnd 同律：目标
 * 描述命中 riskPatterns ⇒ 落点标记敏感（后续 type / 粘贴面热键被闸门拦截）。
 * 配置面与环内闸门同一缺省事实源（DEFAULT_ACTION_GATE_CONFIG ——
 * gateMacroStepFor / handleType / handleHotkey 的闸门同此配置）。
 */
function sensitiveLandingOf(description) {
    try {
        return DEFAULT_ACTION_GATE_CONFIG.enableRiskGate
            && typeof description === 'string' && description !== ''
            && matchesRiskPatterns(description, DEFAULT_ACTION_GATE_CONFIG.riskPatterns);
    }
    catch {
        return false;
    }
}
// ─── 执行铸造厂 ───
/**
 * 铸造 execute(action)：动作映射律 + 执行后验证 + 判据抽查。
 *
 * 动作映射律（system 调用方式逐字模仿 clickMouse.ts / typeText.ts）：
 *  · click → target.center 像素（快照坐标系）÷ 快照宽高 = 归一化 →
 *    `system.getScreenSize()` 后 `Math.round(nx * size.width)` 像素 →
 *    `system.clickMouse(px, py, 'left')`（与 clickMouse 工具同一换算链）；
 *    target 缺席 ⇒ 不动作记 no_effect（无处落点，绝不凭空点击）。
 *  · type → `system.typeText(text, clearFirst)`（payload.text 非串 ⇒ no_effect）。
 *  · scroll → `system.scroll(direction, amount)`（direction 白名单 up/down/left/right，
 *    缺省 down；amount 缺省 5 —— 与 scrollPage 工具同律）。
 *  · hotkey → `system.pressHotkey(keys)`（payload.keys 非字符串数组 ⇒ no_effect）。
 *  · ask_vlm → 截屏 + client.chat 问答，回答仅记 note（观察性动作，不改世界）；
 *    云脑缺席 ⇒ error（诚实归因，不伪答）。
 *  · recall_skill → skillLibrary.match 以 spec.goal 召回最佳；无匹配 ⇒ no_effect；
 *    命中 ⇒ 记 note（技能重放属上游职权，本执行面只报报到）。
 *  · inspect（ΑΩ-R12 落地）→ 聚焦检视：围绕检视点（target.center > payload.region
 *    中心）以 W1 tuning 的 roiRadiusPx（缺省 128px）为半径开 ROI 窗做词级 OCR
 *    读取，读到的词即信息增益（note 携带词摘要，clipNote 截断纪律沿用）——
 *    绝不移动鼠标绝不点击（零像素影响，效果验证预期「无像素影响」照旧）；
 *    OCR 端口（deps.readWords 注入位）缺席/读取失败 ⇒ 诚实降级 no_effect + 注记。
 *  · drag（ΑΩ-R12 落地）→ 起点target.center、终点 payload.end（同一快照像素
 *    坐标域）经 RuntimeDeps.drag 端口派发（接线层注入 system.dragMouse 适配，
 *    像素换算与 click 同律）；端口/坐标缺席 ⇒ 防御式降级 no_effect + 诚实注记。
 *  · declare / wait / 其余 → 不动作（declare 附带判据核对，见下）。
 *
 * W1-1（执行层四连改）—— 全部新能力经 RuntimeDeps.probe / .focus / .w1 注入，
 * 缺席即诚实降级，行为与接线前逐字节一致：
 *  · A2 三区判决验证：click/type 以动作点（或外推焦点）约 roiRadiusPx 半径 ROI
 *    的区域 dhash、frameDiff 变化区与预期区域的交叠、ROI 内 OCR 词三证判进展；
 *    全屏变而 ROI 三证皆无 ⇒ 判噪声（no_effect，防时钟/闪烁假阳性）；探针
 *    缺席 ⇒ 回退全屏 dhash（degraded 记 'roi'）。
 *  · A3 动作前预检：hitTest 判纯文本（非 Edit）且光标无 hand 反证 ⇒ 免截屏短路
 *    no_effect；外推焦点已在目标 ⇒ 跳过点击；探针失败/不支持 ⇒ 放行降级。
 *  · A4 不确定性感知落点：大框点词级 bbox 质心（文字重心）、小框向中心收缩
 *    20%；miss 后 3×3 去中心网格步进重试（最多 8 邻位，ROI 验证命中即停）。
 *  · A5 稳态门控节奏：动作后不固定等待 —— 连续两帧（约 steadyPollMs 间隔）
 *    全屏 dhash 汉明 ≤ steadyHamming 判稳放行；steadyTimeoutMs 强制放行记
 *    degraded；滚动场景用 motionEstimator 判内容是否仍平移。
 *
 * 执行后验证（世界动作与 ask_vlm/recall_skill 命中后）：三区判决（探针在场）
 * 或全屏 snapshotChanged（降级）⇒ progress / no_effect；异常 ⇒ error。
 * before 帧取 lastSnapshotRef（感知快照）；槽缺席时现场补拍（独立使用亦正确）。
 *
 * 判据抽查（成本克制）：OCR 全文（readWords 拼接）对 spec.successCriteria 走
 * criteriaEval.evaluateCriteria 单一器官（W9-1 · D-G9 收口）—— 肯定判据
 * 精确 ∪ fuzzy（⌈m/6⌉ 容错、<3 字符短模式只走精确）命中 ⇒ met；否定判据
 * （mustNotAppear:/不得出现： 前缀）命中禁词 ⇒ violated、在场未命中 ⇒ met；
 * 语料缺席 ⇒ 诚实降级零证据。仅 declare 步（用感知快照的 textDigest，零额外
 * 截屏）与每 3 个已验证步（用验证帧的 OCR）抽查；摘要截断时否定未命中不置位；
 * 肯定判据未命中不产生 violated（宁缺毋错 ——「没找到」不是「被证伪」）。
 */
// ─── R3-3（GAP-2 VlmBudget 可调）：任务级视觉预算的内核键解析面 ───
//
// 病灶（R2-8 §6 GAP-2）：createExecute 恒 `new VlmBudget()` 无参构造 ⇒ 每任务
// 200 图/512MB 写死不可调。修法：构造期读内核键 codec.maxImagesPerTask /
// codec.maxBytesPerTask（productionSpecs 入册，缺省 = codec.ts 的
// DEFAULT_MAX_IMAGES=200 / DEFAULT_MAX_BYTES=512MB 字面量锚 —— 未注册/未 set
// 时 getOrDefault 回声同值，行为逐字节不变；与 constitution.maxSteps /
// world.hammingTolerance 的「消费方读键 + 字面量兜底」方言同律）。set 后
// **新任务**生效（createExecute 每任务铸新闸，reset 语义不变）。绝不抛。
// 导出面 = 生产消费（createExecute）+ 执法测试（预算生效的离线断言）。
export function resolveVlmBudget() {
    return new VlmBudget({
        maxImagesPerTask: kernelRegistry.getOrDefault('codec.maxImagesPerTask', 200),
        maxBytesPerTask: kernelRegistry.getOrDefault('codec.maxBytesPerTask', 512 * 1024 * 1024),
    });
}
// Share the interlock across executors that use the very same form port.
// Unknown ports stay closed even if their late promises eventually resolve.
const unresolvedForms = new WeakSet();
export function createExecute(deps) {
    const plannedChoice = typeof deps.webBrowserChoice?.checkChoiceSettlement === 'function'
        ? deps.webBrowserChoice : undefined;
    let activeSurface = null;
    let commitRuntime = null;
    let commitAction = null;
    let decisionRuntime = null;
    let decisionAction = null;
    let eodaAction = null;
    let eodaDispatchAttempted = false;
    let eodaBoundaryMarked = false;
    let vepAction = null;
    let vepRuntime = null;
    let vepEvidence = null;
    const decisionSessionId = deps.decisionStateSessionId ?? deps.pilotId ?? '_anon';
    const commitSessionDigest = createHash('sha256')
        .update(deps.lifecycleRunId ?? deps.pilotId ?? '_anon', 'utf8')
        .digest('hex');
    const ensureActionSurface = async (requestedSurface) => {
        if (!deps.surfaceDirector)
            return null;
        if (activeSurface !== null &&
            (requestedSurface === undefined ||
                (typeof requestedSurface === 'string' && requestedSurface.trim() === activeSurface))) {
            return activeSurface;
        }
        const surface = await observeDuringTask('surface', () => resolveRuntimeSurface(deps, { requestedSurface }));
        activeSurface = surface;
        return surface;
    };
    let pendingRuntimeLifecycles = [];
    let causalLifecycleProjected = false;
    const recordCausal = (write) => {
        try {
            write();
        }
        catch { /* causal telemetry is a fail-open sidecar */ }
    };
    const lifecycleWindowId = (surface) => {
        if (surface?.startsWith('android:'))
            return undefined;
        try {
            return deps.activeTargetWindowId?.() ?? deps.targetWindowId;
        }
        catch {
            return undefined;
        }
    };
    const requireDispatchTime = () => {
        if (taskExpired())
            throw new StaleDispatchError('任务时间预算已耗尽，取消未发送的输入');
        if (typeof deps.physicalDispatchFence === 'function') {
            let result;
            try {
                result = deps.physicalDispatchFence();
            }
            catch {
                const reason = '物理派发 fencing 检查失败，取消未发送的输入';
                freshnessRejected = true;
                lastFreshnessFailure = reason;
                throw new StaleDispatchError(reason);
            }
            if (result === false || typeof result === 'string' && result !== '') {
                const reason = typeof result === 'string' ? result : '物理派发 fencing 已失效，取消未发送的输入';
                freshnessRejected = true;
                lastFreshnessFailure = reason;
                throw new StaleDispatchError(reason);
            }
        }
    };
    const commitScope = () => {
        try {
            const directed = deps.surfaceDirector?.current() ?? null;
            const surface = deps.evidenceSurface?.() ?? null;
            const windowId = (activeSurface ?? directed ?? surface)?.startsWith('android:')
                ? undefined : deps.activeTargetWindowId?.() ?? deps.targetWindowId;
            return { directed, surface, windowId, frameHash: deps.lastSnapshotRef?.current?.dhash ?? null };
        }
        catch {
            return null;
        }
    };
    let expectedScope = null;
    const rejectQueuedInput = (reason) => {
        freshnessRejected = true;
        lastFreshnessFailure = reason;
        throw new StaleDispatchError(reason);
    };
    const checkDispatchBoundary = (boundary) => {
        requireDispatchTime();
        const recovery = commitAction && recoveryDispatch(commitAction);
        if (recovery && !recovery.checkEvidence?.(deps.now?.() ?? Date.now())) {
            rejectQueuedInput('排队期间恢复依据已变化或过期');
        }
        if (commitRuntime?.covered) {
            const current = commitScope();
            if (!expectedScope || !current || expectedScope.surface !== current.surface ||
                expectedScope.directed !== current.directed || expectedScope.windowId !== current.windowId ||
                expectedScope.frameHash !== current.frameHash) {
                rejectQueuedInput('派发队列中的目标窗口、操作表面或决策画面已变化或不可判');
            }
        }
        commitRuntime?.assertDispatchFresh();
        boundary?.markDispatched();
    };
    const guardWithLifecycleBoundary = (guard, boundary) => {
        if (!boundary && !commitRuntime && taskTimeRemaining() === Infinity &&
            typeof deps.physicalDispatchFence !== 'function')
            return guard;
        return async () => {
            requireDispatchTime();
            if (commitRuntime?.covered)
                await checkQueuedFrame();
            const result = await guard?.();
            checkDispatchBoundary(boundary);
            if (commitRuntime?.covered) {
                if (!boundary)
                    commitRuntime.markDispatched();
                return result ?? expectedScope?.windowId;
            }
            return result;
        };
    };
    const prepareCommitForDispatch = async (surface) => {
        const recovery = commitAction && recoveryDispatch(commitAction);
        if (recovery && (!deps.commitContracts || !deps.evidenceGraph || !recovery.checkEvidence)) {
            throw new CommitContractRejection('invalid-contract');
        }
        if (deps.commitContracts === undefined)
            return;
        if (commitRuntime === null || commitAction === null)
            throw new CommitContractRejection('invalid-contract');
        await commitRuntime.prepare(commitAction, surface ?? runtimeEvidenceSurface(deps));
        if (recovery && !commitRuntime.covered)
            throw new CommitContractRejection('contract-not-found');
    };
    const prepareDecisionForDispatch = async (surface) => {
        if (deps.decisionState === undefined)
            return;
        if (decisionRuntime === null || decisionAction === null)
            throw new Error('decision-state:runtime-unavailable');
        await decisionRuntime.prepare(decisionAction, surface ?? runtimeEvidenceSurface(deps));
    };
    const prepareEodaForDispatch = async (surface) => {
        if (eodaAction === null || !isEodaWorldAction(eodaAction))
            return;
        if (deps.eodaRuntime === undefined) {
            if (deps.eodaLedger !== undefined || deps.eodaAssessor !== undefined)
                throw new EodaRuntimeRejection();
            return;
        }
        const committed = await deps.eodaRuntime.ensureCommitted(eodaAction, surface ?? runtimeEvidenceSurface(deps));
        if (!committed)
            throw new EodaRuntimeRejection();
    };
    const prepareVepForDispatch = async (surface) => {
        if (vepRuntime === null || vepAction === null)
            return;
        const evidence = await vepRuntime.prepare(vepAction, surface);
        if (evidence !== null)
            vepEvidence = evidence;
    };
    const dispatchWithLifecycle = async (input) => {
        requireDispatchTime();
        const commitSurface = input.surface ?? activeSurface ?? runtimeEvidenceSurface(deps);
        await prepareDecisionForDispatch(commitSurface);
        await prepareCommitForDispatch(commitSurface);
        await prepareVepForDispatch(commitSurface);
        if (deps.actionSpineLifecycle !== true) {
            await prepareEodaForDispatch(commitSurface);
            requireDispatchTime();
            commitRuntime?.markDispatchAttempted();
            decisionRuntime?.markDispatchAttempted();
            eodaDispatchAttempted = true;
            return input.dispatch();
        }
        let dispatchError;
        const lifecycle = await runActionLifecycleDeferred({
            dangerous: false,
            targetHint: {
                tool: input.tool,
                ...(input.surface ? { surface: input.surface } : {}),
            },
            actionKey: input.actionKey,
            windowId: lifecycleWindowId(input.surface),
            runId: deps.lifecycleRunId,
            dryRun: false,
            verifyActions: true,
            allowUnverifiedDangerous: false,
            audit: deps.actionSpineLifecycleAudit === true,
            durable: deps.actionSpineLifecycleDurable === true,
            causalSpine: deps.causalSpine,
            dispatch: async (boundary) => {
                await prepareEodaForDispatch(commitSurface);
                requireDispatchTime();
                commitRuntime?.markDispatchAttempted();
                decisionRuntime?.markDispatchAttempted();
                eodaDispatchAttempted = true;
                const commitBoundary = boundary === undefined ? undefined : {
                    markDispatched: () => {
                        boundary.markDispatched();
                        commitRuntime?.markDispatched();
                        decisionRuntime?.markDispatched();
                        eodaBoundaryMarked = true;
                    },
                };
                try {
                    return await input.dispatch(commitBoundary);
                }
                catch (error) {
                    dispatchError = error;
                    throw error;
                }
            },
        });
        causalLifecycleProjected = true;
        if (!lifecycle.ok) {
            if (!lifecycle.boundaryCrossed)
                decisionRuntime?.markNotDispatched();
            if (dispatchError !== undefined)
                throw dispatchError;
            throw new Error(lifecycle.error ?? 'autonomy action lifecycle failed');
        }
        if (!lifecycle.boundaryCrossed) {
            decisionRuntime?.markNotDispatched();
            const allowedNoBoundary = input.allowNoBoundary?.(lifecycle.value) === true;
            lifecycle.finalize({
                worldVerified: null,
                available: false,
                reason: input.requireBoundary === false || allowedNoBoundary
                    ? 'autonomy-preflight-no-dispatch'
                    : 'autonomy-boundary-missing',
            });
            if (input.requireBoundary !== false && !allowedNoBoundary) {
                throw new Error('autonomy physical dispatch did not cross the lifecycle boundary');
            }
            return lifecycle.value;
        }
        pendingRuntimeLifecycles.push({ lifecycle, actionKey: input.actionKey });
        return lifecycle.value;
    };
    const finalizePendingRuntimeLifecycles = (outcome) => {
        const pending = pendingRuntimeLifecycles;
        pendingRuntimeLifecycles = [];
        const reason = outcome.outcome === 'progress'
            ? 'autonomy-progress'
            : outcome.outcome === 'no_effect' ? 'autonomy-no-effect' : 'autonomy-error';
        for (const item of pending) {
            try {
                item.lifecycle.finalize({
                    worldVerified: outcome.outcome === 'progress',
                    available: outcome.outcome !== 'error',
                    reason,
                });
            }
            catch { /* lifecycle finalization is an audit sidecar; never block execution */ }
        }
        if (!deps.causalSpine)
            return outcome;
        try {
            const causalEvidence = deps.causalSpine.snapshot();
            return verifyCausalSpineSnapshot(causalEvidence).ok
                ? { ...outcome, causalEvidence }
                : outcome;
        }
        catch {
            return outcome;
        }
    };
    const captureCurrent = async () => {
        const surface = activeSurface ?? await ensureActionSurface();
        return observeDuringTask('capture', () => captureRuntime(deps, surface));
    };
    const actionSize = async () => {
        const surface = await ensureActionSurface();
        return observeDuringTask('display', () => surface === null ? system.getScreenSize(true) : system.getSurfaceSize(surface));
    };
    const hostStructureSurface = () => activeSurface === null || activeSurface === 'host:0';
    const clickAt = async (pt, button = 'left', clickCount = 1, modifiers, size, dispatchGuard, lifecycleActionKey = 'autonomy:click', expectedControlToken) => {
        const surface = await ensureActionSurface();
        const guard = dispatchGuard ?? assertQueuedSemantic;
        await dispatchWithLifecycle({
            actionKey: lifecycleActionKey,
            tool: 'click_mouse',
            surface,
            dispatch: async (boundary) => {
                const guarded = guardWithLifecycleBoundary(() => {
                    if (size)
                        checkQueuedLanding(pt.nx, pt.ny, size);
                    return guard();
                }, boundary);
                if (surface !== null) {
                    await system.clickMouseSurface(pt.nx, pt.ny, button, surface, clickCount, modifiers, guarded, ...(expectedControlToken === undefined ? [] : [expectedControlToken]));
                    return;
                }
                await system.clickMouse(pt.px, pt.py, button, clickCount, modifiers, size, guarded, ...(expectedControlToken === undefined ? [] : [expectedControlToken]));
            },
        });
    };
    const dragAt = async (startNorm, endNorm, startPixel, endPixel, size, modifiers, fallback, lifecycleActionKey = 'autonomy:drag') => {
        const surface = await ensureActionSurface();
        await dispatchWithLifecycle({
            actionKey: lifecycleActionKey,
            tool: 'drag_mouse',
            surface,
            dispatch: async (boundary) => {
                const guarded = guardWithLifecycleBoundary(() => {
                    checkQueuedLanding(startNorm.x, startNorm.y, size);
                    assertQueuedSemantic();
                }, boundary);
                if (surface === null) {
                    await fallback(guarded);
                    return;
                }
                const port = deps.dragSurface;
                if (!port)
                    throw new Error('surface-local drag port is unavailable');
                const result = await port(startNorm, endNorm, surface, modifiers, guarded);
                if (!result || result.ok !== true) {
                    throw new Error(`surface drag failed: ${result && typeof result.error === 'string' ? result.error : 'unknown'}`);
                }
            },
        });
    };
    const measureImage = deps.imageSize ??
        (async (buf) => {
            const sharp = await getSharp();
            const meta = await sharp(buf).metadata();
            return { width: meta.width ?? 0, height: meta.height ?? 0 };
        });
    const imageSize = (buf) => observeDuringTask('image-size', () => measureImage(buf));
    const fingerprint = deps.dhashOf ??
        (async (buf) => {
            try {
                return await dhash(buf);
            }
            catch {
                return null;
            }
        });
    // ΠΑΝ-58：语言 + 服务端优先开关随 deps 接线（缺席 ⇒ legacy 直读，零回归）
    const dhashOf = (buf) => observeDuringTask('fingerprint', () => fingerprint(buf));
    const ocr = deps.readWords ?? makeDefaultReadWords(deps.ocrLang, { serverFirst: deps.ocrServerFirst === true });
    const readWords = (buf) => observeDuringTask('ocr', () => ocr(buf));
    const now = deps.now ?? (() => Date.now());
    const pause = deps.sleep ?? ((ms) => new Promise(resolve => { setTimeout(resolve, ms); }));
    const sleep = (ms) => observeDuringTask('settle', () => pause(Math.min(ms, taskTimeRemaining())));
    const readSpec = typeof deps.spec === 'function' ? deps.spec : () => deps.spec;
    const readSpecResult = () => {
        try {
            return readSpec() ?? null;
        }
        catch {
            return null;
        }
    };
    const spec = readSpecResult() ?? { goal: '', successCriteria: [] };
    const semanticSignature = () => {
        const current = readSpecResult();
        if (current === null)
            return null;
        try {
            return JSON.stringify(current) ?? null;
        }
        catch {
            return null;
        }
    };
    const plannedSignature = plannedChoice ? semanticSignature() : null;
    const plannedInspector = plannedChoice?.checkChoiceSettlement;
    const plannedWriter = plannedChoice?.setChoice;
    let completedChoice = false;
    // W1-1：节奏/阈值 —— 缺省常量 + 注入覆盖（只收非负有限数，脏值一律拒收）
    const T = { ...W1_EXEC_TUNING };
    if (deps.w1 && typeof deps.w1 === 'object') {
        for (const key of Object.keys(W1_EXEC_TUNING)) {
            const v = deps.w1[key];
            if (typeof v === 'number' && Number.isFinite(v) && v >= 0)
                T[key] = v;
        }
    }
    // W1-1（A2/A3/A5）：世界探针 —— 缺席 ⇒ 四项新能力全部降级，主路径绝不被探针阻塞
    const probe = deps.probe ?? null;
    const probeCanSample = !!(probe && typeof probe.sampleFrame === 'function');
    // W1-1（A3）：焦点源 —— 缺省禁用（哨兵远点、零全局副作用；生产接线 createExecFocusSource）
    const focusSrc = deps.focus ?? {
        predicted: () => ({ x: -9, y: -9, extrapolated: false }),
        set: () => { },
    };
    // ΝΩ-13（三修 · type 前焦点回填）：最近一次 click 派发落点（归一化）—— 焦点源
    // 禁用态（deps.focus 缺席 ⇒ 哨兵远点）下 type 的 ROI 回填证据源（「键入几乎
    // 总是落在最近一次点击处」—— focusTracker 的现实语义在执行层闭包内的本地
    // 镜像，仅记录真实派发过的点击，预检否决/焦点短路不落账）。
    let lastClickLanding = null;
    // 焦点短路只免重复派发同一目标；同坐标换标签（例如 NEXT NAME → NEXT AMOUNT）
    // 必须继续点击，不能把「焦点还在落点」误当成「目标已经激活」。前次点击若已
    // 推进世界或宿主观察已变化，重复激活可能是合法意图（例如 +1 连点），绝不能据此短路。
    let lastClickIdentity = null;
    let lastClickSpecSignature = null;
    let lastClickOutcome = null;
    let lastClickObservationDigest = null;
    const clickObservationDigest = () => {
        const snapshot = deps.lastSnapshotRef?.current;
        return digestOf({
            surface: activeSurface ?? runtimeEvidenceSurface(deps),
            snapshotDhash: snapshot?.dhash ?? null,
            snapshotTextDigest: snapshot?.textDigest ?? '',
            snapshotElements: Array.isArray(snapshot?.elements) ? snapshot.elements.map(element => ({
                label: element.label,
                role: element.role,
                bbox: element.bbox,
                source: element.source,
            })) : [],
        });
    };
    // 判据对（原文 + 原始下标）：下标锚定 spec.successCriteria 原位（recordCriterion
    // 按原数组回填）—— 过滤掉非法判据不得平移后续判据的证据下标。
    // W9-1（D-G9 收口）：判据对铸造也走单一器官（buildCriteriaPairs —— 原内联
    // 铸造的逐字节同律搬迁：非数组 ⇒ 空账；非法条目剔除但下标不平移）
    let criteria = buildCriteriaPairs(spec.successCriteria);
    let criteriaSignature = JSON.stringify(criteria.map(pair => pair.text));
    const freshEvidenceCriteria = new Set(Array.isArray(deps.freshEvidenceCriteria)
        ? deps.freshEvidenceCriteria.filter((text) => typeof text === 'string' && text !== '')
        : []);
    /** 已验证步计数（每 3 步抽查判据的节拍器） */
    let verifiedCount = 0;
    // W2-0（D 接线）：任务级视觉预算（W1-9 C4）—— createExecute 每次铸造（runPilotLoop
    // 每 run 一 execute = 任务级生命周期）。只消费 requote 的**建议性**分档（original
    // 档不显式传参 ⇒ 缺省路径编码参数逐字节不变），绝不接 check/commit 的强制闸语义。
    // R3-3（GAP-2）：构造改经 resolveVlmBudget 读内核键（缺省 = codec 字面量锚，
    // 零行为变化；set 后新任务生效）。
    const vlmBudget = resolveVlmBudget();
    /**
     * W9-1（D-G9 收口 · 判据证伪·极性分工红线）：判据核对整体换用
     * criteriaEval.evaluateCriteria —— 折叠子串匹配方言就此退役，判据解析
     * （mustNotAppear:/不得出现： 否定前缀）、肯定面 fuzzy 容错（fuzzy.ts
     * ⌈m/6⌉ 六字符容一错；<3 字符短模式只走精确匹配的 actionGate 同律护栏）、
     * 否定面证伪（命中禁词 ⇒ violated）、OCR 语料缺席诚实降级（零证据、
     * 否定判据绝不因「看不见」自动为真），四语义全走单一器官 —— 绝不两套
     * 方言并存（runtime 是判据核对的唯一权威器官）。
     * 行为变更面（D-G9 立法意图，显式论证）：肯定判据在 OCR 距 ≤ ⌈m/6⌉ 时也判
     * met（精确子串命中是 fuzzy 命中的真子集 —— 既有精确命中用例零回归；短模式
     * 护栏保持精确，既有严格例不弱化）；否定判据经 execute 通道也能产出 violated
     * （与 autoPilot ⑧′ 否定面复核同器官同律 —— 环内消费不改，口径差见其注释）。
     */
    const checkCriteria = (ocrText, worldFingerprint, corpusIncomplete = false) => {
        if (typeof deps.spec === 'function') {
            try {
                const latest = readSpec();
                const nextCriteria = buildCriteriaPairs(latest.successCriteria);
                const nextSignature = JSON.stringify(nextCriteria.map(pair => pair.text));
                if (nextSignature !== criteriaSignature) {
                    criteria = nextCriteria;
                    criteriaSignature = nextSignature;
                    for (const pair of nextCriteria)
                        freshEvidenceCriteria.add(pair.text);
                }
            }
            catch { /* 规格读取故障保留最后有效判据 */ }
        }
        const visualCriteria = criteria.filter(pair => !isTypeCriterion(pair.text));
        const out = evaluateCriteria(visualCriteria, ocrText, { corpusIncomplete });
        // degraded ⇒ 器官已返零证据；ExecOutcome 契约只载 index+status（polarity
        // 随行字段是器官审计面，此处投影剥离 —— 消费方 autoPilot ⑧ 按状态回填）
        const results = out.evidence.map(({ index, status }) => ({ index, status }));
        // ── ΑΚΜΗ-1（终局复核经济学 · R33 在案①）：OCR 未证真的肯定判据先查已证
        // 事实账（criteriaMetViaFacts 单一器官 —— 判据文本折叠互含 × 同屏律 ×
        // TTL）⇒ 直接 met，不再重复付费验证。否定判据不查账（证伪面永远要新鲜
        // 语料，「过去没有」证明不了「现在没有」）。零回归律：账空（缺省）/指纹
        // 漂移/文本不匹配 ⇒ 判定与旧版逐字节一致。
        try {
            const alreadyMet = new Set(results.map(r => r.index));
            for (const extra of criteriaMetViaFacts(visualCriteria, worldFingerprint ?? null, undefined, {
                freshEvidenceCriteria,
            })) {
                if (!alreadyMet.has(extra.index)) {
                    results.push(extra);
                    alreadyMet.add(extra.index);
                }
            }
        }
        catch { /* 查账是旁路义务：故障 ⇒ 判定与旧版一致，绝不炸判据核对 */ }
        return results;
    };
    // ─── W1-1 内部工具（全部零异常；探针失败 ⇒ null 降级，绝不阻塞主路径） ───
    /** 探针帧采样（meta-only + 可选区域指纹/keepFrame）；失败 ⇒ null */
    const safeSample = async (opts) => {
        if (!probe || typeof probe.sampleFrame !== 'function')
            return null;
        try {
            return await observeDuringTask('sample-frame', () => probe.sampleFrame({
                ...opts,
                ...(activeSurface !== null ? { surface: activeSurface } : {}),
            }));
        }
        catch {
            return null;
        }
    };
    const preDispatchFrameHash = typeof deps.preDispatchFrameHash === 'function'
        ? deps.preDispatchFrameHash : null;
    const preDispatchTimeoutMs = typeof deps.preDispatchTimeoutMs === 'number' &&
        Number.isFinite(deps.preDispatchTimeoutMs) && deps.preDispatchTimeoutMs > 0
        ? deps.preDispatchTimeoutMs : 2000;
    const visual = preDispatchFrameHash?.visual;
    let observedFrame = visual?.reference.current;
    let dispatchBaseline;
    let queuedFrame = null;
    let actionSpecSignature = null;
    let lastFreshnessFailure = null;
    let freshnessRejected = false;
    let physicalDispatches = 0;
    const ownedHoldIds = new Set();
    const inputHolds = deps.inputHolds ?? {
        holdKey: (key, ttlMs) => system.holdKey(key, ttlMs),
        holdMouse: (button, ttlMs) => system.holdMouse(button, ttlMs),
        releaseHold: holdId => system.releaseHold(holdId),
        releaseAllHolds: reason => system.releaseAllHolds(reason),
        getInputHolds: () => system.getInputHolds(),
        getInputHoldAudit: () => system.getInputHoldAudit(),
    };
    const sampleFreshness = async (includeGrid = true) => {
        if (preDispatchFrameHash === null)
            return null;
        let timer = null;
        try {
            return await observeDuringTask('freshness', () => Promise.race([
                includeGrid && visual
                    ? visual.sample(dispatchBaseline?.frame ?? observedFrame ?? null)
                    : preDispatchFrameHash().then(hash => hash === null ? null : { hash }),
                new Promise(resolve => { timer = setTimeout(() => resolve(null), preDispatchTimeoutMs); }),
            ]));
        }
        catch {
            return null;
        }
        finally {
            if (timer !== null)
                clearTimeout(timer);
        }
    };
    const dispatchFreshnessFailure = async (expectedSize, landings = [], onFrameChange) => {
        requireDispatchTime();
        lastFreshnessFailure = null;
        const currentSignature = semanticSignature();
        if (actionSpecSignature === null || currentSignature === null || currentSignature !== actionSpecSignature) {
            freshnessRejected = true;
            lastFreshnessFailure = '目标语义已修订或不可判，旧决策作废';
            return lastFreshnessFailure;
        }
        if (preDispatchFrameHash === null && expectedSize === undefined)
            return null;
        const expected = dispatchBaseline === undefined
            ? deps.lastSnapshotRef?.current?.dhash ?? null : dispatchBaseline?.hash ?? null;
        const baseline = dispatchBaseline?.frame ?? observedFrame;
        const checkLanding = !!baseline && landings.length > 0;
        const actual = await sampleFreshness(checkLanding);
        requireDispatchTime();
        const postSampleSignature = semanticSignature();
        if (actionSpecSignature === null || postSampleSignature === null || postSampleSignature !== actionSpecSignature) {
            freshnessRejected = true;
            lastFreshnessFailure = '目标语义已修订或不可判，旧决策作废';
            return lastFreshnessFailure;
        }
        if (expectedSize !== undefined) {
            let currentSize = null;
            try {
                currentSize = await observeDuringTask('display', () => activeSurface === null
                    ? system.getScreenSize(true) : system.getSurfaceSize(activeSurface));
            }
            catch { /* 不可判 */ }
            requireDispatchTime();
            const postSizeSignature = semanticSignature();
            if (actionSpecSignature === null || postSizeSignature === null || postSizeSignature !== actionSpecSignature) {
                freshnessRejected = true;
                lastFreshnessFailure = '目标语义已修订或不可判，旧决策作废';
                return lastFreshnessFailure;
            }
            if (!currentSize || !Number.isFinite(currentSize.width) || !Number.isFinite(currentSize.height)
                || currentSize.width <= 0 || currentSize.height <= 0
                || currentSize.width !== expectedSize.width || currentSize.height !== expectedSize.height
                || (expectedSize.displayKey !== undefined && currentSize.displayKey !== expectedSize.displayKey)) {
                freshnessRejected = true;
                lastFreshnessFailure = '派发前屏幕分辨率或坐标域已变化或不可判，旧决策作废';
                return lastFreshnessFailure;
            }
        }
        const distance = preDispatchFrameHash === null ? 0 : w1HashDistance(expected, actual?.hash);
        if (distance !== 0) {
            freshnessRejected = true;
            // Only an observed change may lead to a new policy decision. Missing
            // or incomparable evidence, unlike a changed frame, stays terminal.
            if (distance !== null && physicalDispatches === 0)
                onFrameChange?.();
            lastFreshnessFailure = '派发前画面已变化或不可判，旧决策作废';
            return lastFreshnessFailure;
        }
        if (visual?.reference.current !== observedFrame ||
            (checkLanding && (!actual?.frame || !sameLandings(baseline, actual.frame, landings)))) {
            freshnessRejected = true;
            lastFreshnessFailure = '派发前目标区域已变化或不可判，旧决策作废';
            return lastFreshnessFailure;
        }
        if (commitRuntime && preDispatchFrameHash)
            queuedFrame = { hash: expected, landings };
        return null;
    };
    // The initial frame check precedes potentially slow host gates. Recheck
    // that same frame inside the serialized input queue, before the final guard.
    const checkQueuedFrame = async () => {
        commitRuntime?.assertDispatchFresh();
        if (!preDispatchFrameHash)
            return;
        const pinned = queuedFrame;
        const baseline = dispatchBaseline?.frame ?? observedFrame;
        const checkLanding = !!baseline && !!pinned?.landings.length;
        const fresh = await sampleFreshness(checkLanding);
        if (!pinned || visual?.reference.current !== observedFrame || w1HashDistance(pinned.hash, fresh?.hash) !== 0 ||
            (checkLanding && (!fresh?.frame || !sameLandings(baseline, fresh.frame, pinned.landings)))) {
            rejectQueuedInput('派发队列中的画面或目标区域已变化或不可判');
        }
    };
    const assertQueuedSemantic = () => {
        requireDispatchTime();
        const currentSignature = semanticSignature();
        if (actionSpecSignature === null || currentSignature === null || currentSignature !== actionSpecSignature) {
            freshnessRejected = true;
            lastFreshnessFailure = '目标语义已修订或不可判，旧决策作废';
            throw new StaleDispatchError(lastFreshnessFailure);
        }
    };
    /** 探针行亮度序列；失败 ⇒ null */
    const safeRows = async (frameId) => {
        if (!probe || typeof probe.frameRowMeans !== 'function')
            return null;
        try {
            const rows = await observeDuringTask('frame-rows', () => probe.frameRowMeans(frameId, T.rowMeansGrid));
            return Array.isArray(rows) ? rows : null;
        }
        catch {
            return null;
        }
    };
    /** 探针帧差分（消毒后的区域清单）；失败 ⇒ null */
    const safeFrameDiff = async (frameA, frameB) => {
        if (!probe || typeof probe.frameDiff !== 'function')
            return null;
        try {
            const regions = await observeDuringTask('frame-diff', () => probe.frameDiff(frameA, frameB));
            if (!Array.isArray(regions))
                return null;
            const clean = [];
            for (const r of regions) {
                const x = finiteOrNull(r?.x), y = finiteOrNull(r?.y);
                const w = finiteOrNull(r?.width), h = finiteOrNull(r?.height);
                if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0)
                    continue;
                clean.push({ x, y, width: w, height: h });
            }
            return clean;
        }
        catch {
            return null;
        }
    };
    /** 全屏判变容差：与 snapshotChanged 同源读内核注册表（world.hammingTolerance） */
    const fullscreenTolerance = () => kernelRegistry.getOrDefault('world.hammingTolerance', 3);
    /** ROI 半径归一（按捕获图短边；维度未知 ⇒ 0.15 兜底，钳半屏防溢出） */
    const roiRadiusNorm = (w, h) => {
        const m = Math.min(w, h);
        return m > 0 ? Math.min(0.5, T.roiRadiusPx / m) : 0.15;
    };
    /** 当前世界维度（显式入参 > 感知快照 > 未知 0） */
    const worldDims = () => {
        const rs = deps.lastSnapshotRef?.current;
        const w = typeof deps.width === 'number' && deps.width > 0 ? deps.width :
            typeof rs?.width === 'number' && rs.width > 0 ? rs.width : 0;
        const h = typeof deps.height === 'number' && deps.height > 0 ? deps.height :
            typeof rs?.height === 'number' && rs.height > 0 ? rs.height : 0;
        return { w, h };
    };
    /**
     * W1-1（A5）：稳态门控 —— 动作后不固定等待，连续两帧（间隔 steadyPollMs）
     * 全屏 dhash 汉明 ≤ steadyHamming 即稳态放行；steadyTimeoutMs 强制放行记
     * degraded('steady-timeout')。滚动场景另用 motionEstimator 判内容是否仍
     * 平移（哈希稳但内容仍动 ⇒ 继续等）。采样失败 ⇒ 立即放行记 'steady-sample'
     * （探针故障绝不阻塞主路径）。轮询硬上限防注入时钟静止时的死循环。
     */
    const settleGate = async (opts) => {
        if (!probeCanSample)
            return { steady: true, lastSample: null, degraded: [], polls: 0 };
        const sampleOnce = () => safeSample({ keepFrame: true, ...(opts.roi ? { wantRegionHash: opts.roi } : {}) });
        const maxPolls = Math.max(1, Math.ceil(T.steadyTimeoutMs / Math.max(1, T.steadyPollMs)) + 1);
        const t0 = now();
        let prev = await sampleOnce();
        if (!prev)
            return { steady: true, lastSample: null, degraded: ['steady-sample'], polls: 0 };
        for (let polls = 1; polls <= maxPolls; polls++) {
            if (now() - t0 >= T.steadyTimeoutMs) {
                return { steady: false, lastSample: prev, degraded: ['steady-timeout'], polls: polls - 1 };
            }
            await sleep(T.steadyPollMs);
            const curr = await sampleOnce();
            if (!curr)
                return { steady: true, lastSample: prev, degraded: ['steady-sample'], polls };
            const d = w1HashDistance(prev.dhash, curr.dhash);
            const hashSteady = d === null ? true : d <= T.steadyHamming; // 指纹缺席不阻塞（宽松放行）
            let translating = false;
            if (opts.scroll && probe && typeof probe.frameRowMeans === 'function' &&
                prev.frameId != null && curr.frameId != null && prev.frameId !== curr.frameId) {
                const [ra, rb] = await Promise.all([safeRows(prev.frameId), safeRows(curr.frameId)]);
                if (ra !== null && rb !== null) {
                    translating = stillTranslating(estimateRowShift(ra, rb, T.rowShiftSearchRange));
                }
            }
            if (hashSteady && !translating)
                return { steady: true, lastSample: curr, degraded: [], polls };
            prev = curr;
        }
        return { steady: false, lastSample: prev, degraded: ['steady-timeout'], polls: maxPolls };
    };
    /**
     * W1-1（A3）：动作前预检 —— hitTest 判纯文本（非 Edit）且光标无 hand 反证 ⇒
     * 免截屏短路 no_effect；探针缺席/失败/unavailable/unknown ⇒ 放行（证据不足
     * 绝不否决）。Edit 控件虽分类 text 但可点击聚焦，不放行会断 type 流。
     */
    const disabledAt = (nx, ny, size) => hostStructureSurface() && disabledLanding(deps.lastSnapshotRef?.current, nx, ny, size);
    const disabledNote = '预检否决：落点位于本帧已禁用的 UIA 控件内';
    const checkQueuedLanding = (nx, ny, size) => {
        if (disabledAt(nx, ny, size)) {
            freshnessRejected = true;
            lastFreshnessFailure = disabledNote;
            throw new StaleDispatchError(disabledNote);
        }
    };
    const precheckClick = async (nx, ny) => {
        if (!hostStructureSurface() || !probe || typeof probe.hitTestPoint !== 'function')
            return { blocked: false, note: '', hit: null };
        let ht = null;
        try {
            ht = await observeDuringTask('hit-test', () => probe.hitTestPoint(nx, ny));
        }
        catch {
            ht = null;
        }
        if (!ht || ht.available !== true)
            return { blocked: false, note: '', hit: ht };
        // A visible button (or its text child) can still be disabled. A hand
        // cursor or a confident model prediction cannot override a live negative.
        if (ht.enabled === false) {
            return { blocked: true, note: '预检否决：UIA 命中控件已禁用，未点击', hit: ht };
        }
        if (ht.classification === 'text') {
            const ct = typeof ht.controlType === 'string' ? ht.controlType : '';
            if (/edit/i.test(ct))
                return { blocked: false, note: '', hit: ht };
            // A3③ 光标形态交叉印证：hand 反证 ⇒ 物理证据优先，放行（世界说可点）
            let ck = null;
            if (typeof probe.cursorKind === 'function') {
                try {
                    ck = await observeDuringTask('cursor', () => probe.cursorKind());
                }
                catch {
                    ck = null;
                }
            }
            if (ck === 'hand')
                return { blocked: false, note: '', hit: ht };
            return {
                blocked: true,
                note: `预检否决：hitTest 判纯文本（${ct || 'Text'}${ck ? `、光标 ${ck}` : ''}）—— 目标不可交互，免截屏短路 no_effect`,
                hit: ht,
            };
        }
        return { blocked: false, note: '', hit: ht };
    };
    /**
     * W1-1（A2）：三区判决验证 —— ROI 区域指纹 / frameDiff 预期区域交叠 / ROI 内
     * OCR 词，三证任一命中 ⇒ progress；全屏变而 ROI 不动 ⇒ 噪声（不算进展）。
     * 探针证据链缺席 ⇒ 诚实降级回全屏 dhash（截屏 + snapshotChanged，行为与
     * 接线前逐字节一致，degraded 记 'roi'）。判据抽查（每 3 步）搭便车复用
     * 验证帧 OCR；区域指纹缺席时 OCR 词判据补位（A2③）。
     * ΝΩ-13（二修 · 重试期抽查去重）：spotOverride 显式覆盖抽查到期判决 ——
     * verifiedCount 不随重试递增，同一步逻辑的重试若各自按节拍器重算 spotDue，
     * 首发到期时最多 8 次重试每次都重新截屏+OCR 抽查；click 网格重试传 false
     * （抽查在首发消费一次即止），缺省（undefined）保持按节拍器推导。
     */
    const verifyOnce = async (input, spotOverride) => {
        const spotDue = typeof spotOverride === 'boolean'
            ? spotOverride
            : verifiedCount % CRITERIA_SPOT_PERIOD === 0;
        const refSnap = deps.lastSnapshotRef?.current ?? null;
        // 全屏判决：探针样本指纹优先（meta-only，零截屏）；缺席/残缺 ⇒ 旧管线回退
        let fullscreenChanged = null;
        const sampleDist = input.beforeSample && input.afterSample
            ? w1HashDistance(input.beforeSample.dhash, input.afterSample.dhash)
            : null;
        if (sampleDist !== null)
            fullscreenChanged = sampleDist > fullscreenTolerance();
        const probeCtx = !!(input.beforeSample || input.afterSample);
        // A2①：ROI 区域指纹（动作点邻域 dhash）
        let roiChanged = null;
        if (input.beforeSample && input.afterSample) {
            const d = w1HashDistance(input.beforeSample.regionDhash, input.afterSample.regionDhash);
            if (d !== null)
                roiChanged = d > T.roiHammingTolerance;
        }
        // 是否需要全帧截屏：判据抽查到期 / 探针缺席（旧管线）/ 全屏指纹残缺 /
        // 区域指纹缺席时的 OCR 补位（A2③）
        const ocrFallback = probeCtx && input.roi !== null && roiChanged === null;
        const needCapture = fullscreenChanged === null || spotDue || ocrFallback;
        let afterBuf = null;
        let afterDims = { width: 0, height: 0 };
        let afterWords = null;
        let afterDhash;
        let ocrText = '';
        if (needCapture) {
            afterBuf = await captureCurrent();
            [afterDims, afterWords, afterDhash] = await Promise.all([
                imageSize(afterBuf),
                spotDue || ocrFallback ? readWords(afterBuf).catch(() => []) : null,
                fullscreenChanged === null ? dhashOf(afterBuf).catch(() => null) : undefined,
            ]);
            if (afterWords) {
                ocrText = afterWords.map(w => (typeof w.label === 'string' ? w.label : '')).filter(Boolean).join(' ');
            }
        }
        // 旧管线回退：截屏 + composeSnapshot + snapshotChanged（与接线前同律）
        if (fullscreenChanged === null) {
            if (afterBuf === null)
                throw new Error('Verification frame missing');
            afterDhash ??= null;
            if (ocrText === '') {
                // 发现①诚实化：未跑 OCR 或 OCR 无词 ⇒ 后帧零元素是「感知缺席」而非
                // 「世界空白」，snapshotChanged 的元素数突变律（2→0）在此是伪信号 ——
                // 死世界点击/滚动会恒判假 progress，重置宪法卡死律的 no_effect 连击。
                // 无 OCR 证据时全屏判变只认 dhash 像素距离（与探针路径同律）；首击
                // prev=null 时距离不可判，仍保守判变，保留 W9-1 首击补位标定。
                const dist = w1HashDistance(refSnap?.dhash ?? null, afterDhash);
                fullscreenChanged = dist === null ? true : dist > fullscreenTolerance();
            }
            else {
                const after = composeSnapshot({
                    image: afterBuf, width: afterDims.width, height: afterDims.height,
                    dhash: afterDhash, ocrText, now: now(),
                });
                fullscreenChanged = snapshotChanged(refSnap, after);
            }
        }
        // A2②：frameDiff 变化区与预期区域（归一化目标框）交叠
        let expectedHit = null;
        if (probe && typeof probe.frameDiff === 'function' && input.expectedBox &&
            input.beforeSample && input.afterSample &&
            input.beforeSample.frameId != null && input.afterSample.frameId != null &&
            input.beforeSample.frameId !== input.afterSample.frameId) {
            const regions = await safeFrameDiff(input.beforeSample.frameId, input.afterSample.frameId);
            if (regions !== null) {
                const dims = input.afterSample.width > 0 && input.afterSample.height > 0
                    ? input.afterSample
                    : input.beforeSample.width > 0 && input.beforeSample.height > 0
                        ? input.beforeSample
                        : null;
                if (dims && dims.width > 0 && dims.height > 0) {
                    const box = input.expectedBox;
                    expectedHit = regions.some(r => r.x / dims.width < box.x1 && box.x0 < (r.x + r.width) / dims.width &&
                        r.y / dims.height < box.y1 && box.y0 < (r.y + r.height) / dims.height);
                }
            }
        }
        // A2③：ROI 内 OCR 词级标签集（判据抽查便车 / 区域指纹缺席补位）
        let roiOcrChanged = null;
        if (ocrFallback && afterWords !== null && input.roi) {
            roiOcrChanged = judgeRoiOcr(refSnap, afterWords, input.roi, afterDims);
        }
        const roiCapability = roiChanged !== null || expectedHit !== null || roiOcrChanged !== null;
        const verdict = combineRoiVerdict({
            roiChanged, expectedHit, roiOcrChanged, fullscreenChanged, roiCapability,
        });
        const degradedAll = [...verdict.degraded, ...input.steadyDegraded];
        const suffixes = [];
        if (verdict.noise)
            suffixes.push('ROI 未动而全屏变化 ⇒ 判噪声（时钟/闪烁类假阳性，不算进展）');
        if (degradedAll.length > 0)
            suffixes.push(`W1降级:${degradedAll.join('/')}`);
        const result = { outcome: verdict.outcome };
        const noteBody = typeof input.note === 'string' && input.note !== '' ? input.note : '';
        if (noteBody !== '' || suffixes.length > 0) {
            result.note = clipNote([noteBody, ...suffixes].filter(s => s !== '').join('；'));
        }
        let evidenceDhash = null;
        if (spotDue) {
            if (afterDhash !== undefined)
                evidenceDhash = afterDhash;
            else if (afterBuf !== null && listVerifiedFacts().length > 0)
                evidenceDhash = await dhashOf(afterBuf).catch(() => null);
            else if (afterBuf === null)
                evidenceDhash = input.afterSample?.dhash ?? null;
        }
        const evidence = spotDue ? checkCriteria(ocrText, evidenceDhash) : [];
        if (evidence.length > 0)
            result.criteriaEvidence = evidence;
        result.verification = {
            roiChanged, expectedHit, roiOcrChanged, fullscreenChanged,
            noise: verdict.noise, steady: input.steady, steadyPolls: input.steadyPolls,
            retries: input.retries, degraded: degradedAll,
        };
        return result;
    };
    /** 计数 + 验证（带 W1 证据上下文） */
    const verifyAfterCtx = (ctx) => {
        verifiedCount++;
        return verifyOnce(ctx);
    };
    /** 计数 + 验证（旧签名 —— ask_vlm/recall_skill 等无 ROI 语境的观察性验证） */
    const verifyAfter = (note) => {
        verifiedCount++;
        return verifyOnce({
            note, roi: null, expectedBox: null, beforeSample: null, afterSample: null,
            steady: null, steadyDegraded: [], steadyPolls: 0, retries: 0,
        });
    };
    // ─── ΑΩ-R12：动作处理器的公共前置/后置（各调用序与拆分前逐字节一致） ───
    /** 公共后置（不动作族）：零世界动作的诚实账 —— 全证据缺席（null = 不猜） */
    const bareVerification = () => ({
        roiChanged: null, expectedHit: null, roiOcrChanged: null, fullscreenChanged: null,
        noise: false, steady: null, steadyPolls: 0, retries: 0, degraded: [],
    });
    /** 公共后置（不动作族）：no_effect + 一句注记 + 全缺席验证明细 */
    const noWorldAction = (note) => ({
        outcome: 'no_effect',
        note,
        ...(freshnessRejected && physicalDispatches === 0 ? { dispatchFreshness: 'stale' } : {}),
        verification: bareVerification(),
    });
    const observeFocusedElement = async () => {
        if (!hostStructureSurface() || !deps.focusedElementRect)
            return null;
        try {
            return await observeDuringTask('focus', () => deps.focusedElementRect());
        }
        catch {
            return null;
        }
    };
    const isEditableControlType = (value) => typeof value === 'string' && /edit|document|input|search/i.test(value);
    const isEditableFocus = (focus) => focus?.available === true && isEditableControlType(focus.control_type);
    /** 只接受屏面上唯一、几何健全的重命名按钮；缺席或歧义时绝不盲点恢复。 */
    const uniqueRenameButton = () => {
        const snap = deps.lastSnapshotRef?.current ?? null;
        if (!snap || !Array.isArray(snap.elements) || snap.width <= 0 || snap.height <= 0)
            return null;
        const matches = snap.elements.filter(element => {
            if (!element || typeof element.role !== 'string' || element.role.toLowerCase() !== 'button')
                return false;
            if (typeof element.label !== 'string')
                return false;
            const label = element.label.replace(/[\u200B-\u200D\uFEFF]/g, '').trim().toLowerCase();
            return label.includes('rename') || label.includes('重命名');
        });
        if (matches.length !== 1 || matches[0].interactive === false)
            return null;
        const box = matches[0].bbox;
        if (!box || ![box.x0, box.y0, box.x1, box.y1].every(value => typeof value === 'number' && Number.isFinite(value)) ||
            box.x1 <= box.x0 || box.y1 <= box.y0)
            return null;
        return { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
    };
    /**
     * F2 后以独立 UIA 焦点复核编辑态；未进入时只点击唯一重命名按钮一次，
     * 点击后再次复核。任何缺席、歧义或失败都如实返回，绝不凭像素变化冒充重命名。
     */
    const settleF2Rename = async () => {
        const initial = await observeFocusedElement();
        if (isEditableFocus(initial))
            return { confirmed: true, note: '' };
        const button = uniqueRenameButton();
        if (button === null) {
            return { confirmed: false, note: 'F2 后未进入编辑态，且重命名按钮缺席或歧义，未执行恢复点击' };
        }
        const dims = coordDims(deps.lastSnapshotRef?.current ?? null, { width: 0, height: 0 });
        if (dims.w <= 0 || dims.h <= 0) {
            return { confirmed: false, note: 'F2 后未进入编辑态，重命名按钮坐标系不可证，未执行恢复点击' };
        }
        const size = await actionSize();
        const nx = clamp01(button.x / dims.w);
        const ny = clamp01(button.y / dims.h);
        if (disabledAt(nx, ny, size))
            return { confirmed: false, note: disabledNote };
        const pixel = normalizedToPixel(nx, ny, size);
        const freshnessFailure = await dispatchFreshnessFailure(size, [{ nx, ny }]);
        if (freshnessFailure !== null) {
            return { confirmed: false, note: `F2 恢复点击前新鲜度失效：${freshnessFailure}` };
        }
        const pre = await precheckClick(nx, ny);
        if (pre.blocked) {
            return { confirmed: false, note: `F2 恢复点击预检否决：${pre.note}` };
        }
        try {
            await clickAt({ nx, ny, px: pixel.x, py: pixel.y }, 'left', 1, undefined, size, assertQueuedSemantic, 'autonomy:f2-rename-click');
            physicalDispatches++;
            dispatchBaseline = await sampleFreshness();
            lastClickIdentity = null;
            lastClickSpecSignature = null;
            lastClickObservationDigest = null;
        }
        catch (error) {
            return {
                confirmed: false,
                note: `F2 恢复点击失败：${error instanceof StaleDispatchError ? error.message : errText(error)}`,
            };
        }
        let confirmed = await observeFocusedElement();
        for (let retry = 0; retry < 2 && !isEditableFocus(confirmed); retry++) {
            await sleep(T.steadyPollMs);
            confirmed = await observeFocusedElement();
        }
        return isEditableFocus(confirmed)
            ? { confirmed: true, note: 'F2 未进入编辑态，已点击唯一重命名按钮并复核编辑态' }
            : { confirmed: false, note: 'F2 后点击唯一重命名按钮，但仍未进入编辑态' };
    };
    /**
     * 公共管线（世界动作 type/scroll/hotkey/drag 共用）：before 采样（探针在场
     * 携 ROI 区域指纹）→ 派发 → 稳态门（A5）→ 三区判决 + 记账（A2，verifiedCount
     * 只在派发成功后递增 —— dispatch 抛错 ⇒ 原样上抛交外层 error 收口，计数
     * 不虚增，与拆分前各 case 的调用序逐字节一致）。
     */
    const dispatchVerified = (note, roi, opts) => {
        return (async () => {
            const beforeSample = await safeSample({ keepFrame: true, ...(roi ? { wantRegionHash: roi } : {}) });
            const freshnessFailure = await dispatchFreshnessFailure(opts.screenSize, opts.landings);
            if (freshnessFailure !== null)
                return noWorldAction(freshnessFailure);
            await opts.preDispatch?.();
            const receipt = opts.lifecycle
                ? await dispatchWithLifecycle({
                    ...opts.lifecycle,
                    surface: activeSurface,
                    dispatch: boundary => opts.dispatch(boundary),
                })
                : await opts.dispatch();
            physicalDispatches++;
            await opts.postDispatch?.();
            const gate = probeCanSample ? await settleGate({ roi, scroll: opts.scroll }) : null;
            const result = await verifyAfterCtx({
                note, roi, expectedBox: null,
                beforeSample, afterSample: gate ? gate.lastSample : null,
                steady: gate ? gate.steady : null, steadyDegraded: gate ? gate.degraded : [],
                steadyPolls: gate ? gate.polls : 0, retries: 0,
            });
            if (result.outcome === 'no_effect' && (await opts.semanticSuccess?.(receipt)) === true) {
                result.outcome = 'progress';
                result.note = clipNote([result.note, opts.semanticNote ?? '语义证据命中'].filter(value => typeof value === 'string' && value !== '').join('；'));
            }
            return result;
        })();
    };
    /**
     * 公共前置（坐标换算链前端）：快照像素 → 归一化（÷ 快照宽高，clamp01 卫兵）
     * → 屏幕像素（统一 normalizedToPixel 钳位律，与 Python 物理层同域）。
     */
    const toScreenPoint = (sx, sy, w, h, size) => {
        const nx = clamp01(sx / w);
        const ny = clamp01(sy / h);
        const pixel = normalizedToPixel(nx, ny, size);
        return { nx, ny, px: pixel.x, py: pixel.y };
    };
    /**
     * 公共前置（坐标系维度优先链）：显式入参 > 感知快照宽高（元素坐标的原生
     * 坐标系）> 调用方兜底（click/drag 为屏幕尺寸 —— 视捕获图与屏幕同幅；
     * inspect 为捕获图自身维度）。
     */
    const coordDims = (refSnap, fallback) => ({
        w: typeof deps.width === 'number' && deps.width > 0
            ? deps.width
            : typeof refSnap?.width === 'number' && refSnap.width > 0 ? refSnap.width : fallback.width,
        h: typeof deps.height === 'number' && deps.height > 0
            ? deps.height
            : typeof refSnap?.height === 'number' && refSnap.height > 0 ? refSnap.height : fallback.height,
    });
    // ── W4-1（A1 技能宏重放执行接线）：宏执行的运行时宿主面 ──
    /** W4-1：感知快照元素 → 归一化锚点（重锚定 + 排练场景的共同证据源） */
    const macroAnchors = () => {
        const snap = deps.lastSnapshotRef?.current ?? null;
        if (!snap || !Array.isArray(snap.elements) || snap.width <= 0 || snap.height <= 0)
            return [];
        return snap.elements
            .filter(el => el && typeof el.label === 'string' && el.label.trim() !== '')
            .map(el => {
            const b = el.bbox;
            return {
                label: el.label,
                bbox: {
                    x0: Math.min(b.x0, b.x1) / snap.width,
                    y0: Math.min(b.y0, b.y1) / snap.height,
                    x1: Math.max(b.x0, b.x1) / snap.width,
                    y1: Math.max(b.y0, b.y1) / snap.height,
                },
            };
        });
    };
    // ── ΠΑΝ-56（宏执行入宪）：宏步的 actionGate 逐步判定（纯核在模块级，见下） ──
    /** ΠΑΝ-56：本条宏链被安全闸拦截的步数（runMacro 每次铸造时归零 —— note 留痕） */
    let macroGateBlocked = 0;
    /**
     * W4-1：宏单步派发（system 键鼠 —— click/type case 的映射律宏方言）。
     * 坐标已由宏执行器重锚定为归一化值，此处只做 归一化 → 屏幕像素 的换算
     *（统一 normalizedToPixel 钳位律，与 clickMouse 工具同一换算链）。
     * 沙箱词汇表外的宿主工具（switch_tab 等）⇒ 诚实 unresolved（不派发）。
     * ΠΑΝ-56：派发前逐步过 actionGate 纯函数判定（gateMacroStepFor）—— 危险步
     * （审批域）/黑名单和弦/undescribed 落点 ⇒ 拒绝派发（与直接点击同级
     * fail-closed），轨迹记 dispatch-failed；闸门判定不改变既有的派发换算律。
     */
    const macroDispatch = async (step) => {
        const gateVerdict = gateMacroStepFor(step, deps.lastSnapshotRef?.current ?? null);
        if (gateVerdict !== null && gateVerdict.allowed !== true) {
            macroGateBlocked++;
            const why = gateVerdict.reason ?? 'unknown';
            const approval = gateVerdict.requiresApproval === true;
            return {
                ok: false,
                note: clipNote(`ΠΑΝ-56 宏步安全闸拦截（${why}）：${step.tool} 步不派发` +
                    (approval ? ' —— 危险步属审批域，须经宪法审批路径人工放行' : '')),
            };
        }
        const a = step.args ?? {};
        switch (step.tool) {
            case 'click_mouse': {
                if (typeof a.x !== 'number' || !Number.isFinite(a.x) || typeof a.y !== 'number' || !Number.isFinite(a.y)) {
                    return { ok: false, note: 'click 步坐标缺席 —— 不派发' };
                }
                const button = a.button === undefined ? 'left' : a.button;
                if (button !== 'left' && button !== 'right' && button !== 'middle') {
                    return { ok: false, note: 'click 步 button 非法 —— 不派发' };
                }
                const clickCount = a.click_count === undefined ? 1 : a.click_count;
                if (clickCount !== 1 && clickCount !== 2) {
                    return { ok: false, note: 'click 步 click_count 必须为整数 1 或 2 —— 不派发' };
                }
                const normalizedModifiers = normalizePointerModifiers(a.modifiers);
                if (!normalizedModifiers.ok) {
                    return { ok: false, note: `click 步 modifiers 非法（${normalizedModifiers.reason}）—— 不派发` };
                }
                const modifiers = normalizedModifiers.modifiers?.length ? normalizedModifiers.modifiers : undefined;
                const size = await actionSize();
                const pixel = normalizedToPixel(a.x, a.y, size);
                if (disabledAt(a.x, a.y, size))
                    return { ok: false, note: disabledNote, terminal: true };
                const pre = await precheckClick(a.x, a.y);
                if (pre.blocked)
                    return { ok: false, note: pre.note, terminal: true };
                const freshnessFailure = await dispatchFreshnessFailure(size, [{ nx: a.x, ny: a.y }]);
                if (freshnessFailure !== null)
                    return { ok: false, note: freshnessFailure, terminal: true };
                try {
                    await clickAt({ nx: a.x, ny: a.y, px: pixel.x, py: pixel.y }, button, clickCount, modifiers, size, assertQueuedSemantic, 'macro:click_mouse');
                }
                catch (err) {
                    if (err instanceof StaleDispatchError) {
                        return { ok: false, note: err.message, terminal: true };
                    }
                    throw err;
                }
                physicalDispatches++;
                dispatchBaseline = await sampleFreshness();
                // Δ 纪元（敏感焦点标记）：宏步点击落点同律标记（args.target_description
                // 自述通道 —— 与手工 clickMouse focusRegisterStage 同一字段同一词表）
                focusSrc.set(Math.min(1, Math.max(0, a.x)), Math.min(1, Math.max(0, a.y)), sensitiveLandingOf(a.target_description));
                lastClickIdentity = null;
                lastClickSpecSignature = null;
                lastClickObservationDigest = null;
                return { ok: true, note: `点击像素 (${pixel.x}, ${pixel.y})` };
            }
            case 'drag_mouse': {
                const coords = [a.startX, a.startY, a.endX, a.endY];
                if (!coords.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1)) {
                    return { ok: false, note: 'drag 步四坐标缺席/脏值/越界 —— 不派发' };
                }
                const size = await actionSize();
                if (disabledAt(a.startX, a.startY, size))
                    return { ok: false, note: disabledNote, terminal: true };
                const start = normalizedToPixel(a.startX, a.startY, size);
                const end = normalizedToPixel(a.endX, a.endY, size);
                const freshnessFailure = await dispatchFreshnessFailure(size, [
                    { nx: a.startX, ny: a.startY }, { nx: a.endX, ny: a.endY },
                ]);
                if (freshnessFailure !== null)
                    return { ok: false, note: freshnessFailure, terminal: true };
                try {
                    await dragAt({ x: a.startX, y: a.startY }, { x: a.endX, y: a.endY }, start, end, size, a.modifiers, guard => system.dragMouse(start, end, a.modifiers, size, guard), 'macro:drag_mouse');
                }
                catch (err) {
                    if (err instanceof StaleDispatchError) {
                        return { ok: false, note: err.message, terminal: true };
                    }
                    throw err;
                }
                physicalDispatches++;
                dispatchBaseline = await sampleFreshness();
                focusSrc.set(a.endX, a.endY, sensitiveLandingOf(a.target_description));
                lastClickIdentity = null;
                lastClickSpecSignature = null;
                lastClickObservationDigest = null;
                return { ok: true, note: `拖拽像素 (${start.x}, ${start.y}) → (${end.x}, ${end.y})` };
            }
            case 'type_text': {
                if (typeof a.text !== 'string' || a.text.length === 0) {
                    return { ok: false, note: 'type 步 text 缺席 —— 不派发' };
                }
                if (a.clearFirst !== undefined && typeof a.clearFirst !== 'boolean') {
                    return { ok: false, note: 'type 步 clearFirst 非法 —— 不派发' };
                }
                const clearFirst = a.clearFirst === true;
                const freshnessFailure = await dispatchFreshnessFailure();
                if (freshnessFailure !== null)
                    return { ok: false, note: freshnessFailure, terminal: true };
                try {
                    const surface = await ensureActionSurface(a.surface);
                    await dispatchWithLifecycle({
                        actionKey: 'macro:type_text',
                        tool: 'type_text',
                        surface,
                        dispatch: boundary => system.typeText(a.text, clearFirst, surface ?? undefined, guardWithLifecycleBoundary(assertQueuedSemantic, boundary)),
                    });
                }
                catch (err) {
                    if (err instanceof StaleDispatchError) {
                        return { ok: false, note: err.message, terminal: true };
                    }
                    throw err;
                }
                physicalDispatches++;
                dispatchBaseline = await sampleFreshness();
                return { ok: true, note: `键入 ${a.text.length} 字符` };
            }
            case 'scroll_page': {
                const dirMap = {
                    up: 'up', down: 'down', left: 'left', right: 'right',
                };
                const requestedDirection = a.direction === undefined ? 'down' : a.direction;
                if (typeof requestedDirection !== 'string'
                    || !Object.prototype.hasOwnProperty.call(dirMap, requestedDirection)) {
                    return { ok: false, note: 'scroll 步方向非法 —— 不派发' };
                }
                const dir = dirMap[requestedDirection];
                const amount = a.amount === undefined ? DEFAULT_SCROLL_AMOUNT : a.amount;
                if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0
                    || amount > ACTION_LIMITS.maxScrollAmount) {
                    return { ok: false, note: 'scroll 步 amount 非法/超上限 —— 不派发' };
                }
                const freshnessFailure = await dispatchFreshnessFailure();
                if (freshnessFailure !== null)
                    return { ok: false, note: freshnessFailure, terminal: true };
                try {
                    const surface = await ensureActionSurface(a.surface);
                    await dispatchWithLifecycle({
                        actionKey: `macro:scroll_page:${dir}:${amount}`,
                        tool: 'scroll_page',
                        surface,
                        dispatch: boundary => system.scroll(dir, amount, surface ?? undefined, guardWithLifecycleBoundary(assertQueuedSemantic, boundary)),
                    });
                }
                catch (err) {
                    if (err instanceof StaleDispatchError) {
                        return { ok: false, note: err.message, terminal: true };
                    }
                    throw err;
                }
                physicalDispatches++;
                dispatchBaseline = await sampleFreshness();
                return { ok: true, note: `滚动 ${dir} ${amount} 行` };
            }
            case 'press_hotkey': {
                if (!Array.isArray(a.keys) || a.keys.length === 0) {
                    return { ok: false, note: 'hotkey 步 keys 缺席 —— 不派发' };
                }
                if (a.keys.length > ACTION_LIMITS.maxHotkeyKeys) {
                    return { ok: false, note: 'hotkey 步 keys 超上限 —— 不派发' };
                }
                if (a.keys.some((k) => typeof k !== 'string' || k.trim().length === 0)) {
                    return { ok: false, note: 'hotkey 步 keys 含非法项 —— 不派发' };
                }
                const keys = a.keys;
                const freshnessFailure = await dispatchFreshnessFailure();
                if (freshnessFailure !== null)
                    return { ok: false, note: freshnessFailure, terminal: true };
                try {
                    const surface = await ensureActionSurface(a.surface);
                    await dispatchWithLifecycle({
                        actionKey: 'macro:press_hotkey',
                        tool: 'press_hotkey',
                        surface,
                        dispatch: boundary => system.pressHotkey(keys, surface ?? undefined, guardWithLifecycleBoundary(assertQueuedSemantic, boundary)),
                    });
                }
                catch (err) {
                    if (err instanceof StaleDispatchError) {
                        return { ok: false, note: err.message, terminal: true };
                    }
                    throw err;
                }
                physicalDispatches++;
                dispatchBaseline = await sampleFreshness();
                return { ok: true, note: `按键 ${keys.join('+')}` };
            }
            default:
                return { ok: false, note: `工具「${step.tool}」在宏派发面无系统映射（unresolved）` };
        }
    };
    /**
     * W4-1：dhash 抽查（链内节奏 —— 每 2 步一次，跳过逐步 VLM 决策）。
     * 证据优先级：探针 meta-only 采样（零截屏）> 验证截屏 + dhashOf（降级）；
     * 两种证据都缺席 ⇒ null（诚实缺席，不反证）。判「变」容差与全屏判决同源
     *（world.hammingTolerance）—— 复用 W1-1 verifyAfter 的判决口径。
     */
    const macroSpotCheck = (baselineDhash) => {
        return async () => {
            if (baselineDhash === null)
                return null;
            try {
                const sample = await safeSample();
                if (sample && typeof sample.dhash === 'string' && sample.dhash !== '') {
                    const d = w1HashDistance(baselineDhash, sample.dhash);
                    return d === null ? null : d > fullscreenTolerance();
                }
                const buf = await captureCurrent();
                const h = await dhashOf(buf).catch(() => null);
                if (h === null)
                    return null;
                const d = w1HashDistance(baselineDhash, h);
                return d === null ? null : d > fullscreenTolerance();
            }
            catch {
                return null; // 抽查端口炸裂 ⇒ 证据缺席
            }
        };
    };
    /**
     * W4-1：宏执行入口（macro case 与 recall_skill 升级的共同脊梁）。
     * 排练门禁同律（可靠度 <0.5 / 模板产物必排练）；执行后 recordOutcome 回写
     * 技能账本（越用越准的闭环兑现）。防御式：宏执行器绝不抛，此处再兜一层。
     */
    const runMacro = async (input) => {
        macroGateBlocked = 0; // ΠΑΝ-56：逐链归零（本链被闸拦截步数的 note 留痕基线）
        let skillProvenanceEvidence;
        try {
            const anchors = macroAnchors();
            const baselineDhash = deps.lastSnapshotRef?.current?.dhash ?? null;
            const trace = await executeMacro(input, {
                dispatch: macroDispatch,
                preExecute: deps.skillProvenance === true
                    ? resolved => {
                        const template = resolved.source.kind === 'template'
                            ? skillLibrary.getTemplate(resolved.source.id)
                            : undefined;
                        const skill = resolved.source.kind !== 'template'
                            ? skillLibrary.get(resolved.source.id)
                            : undefined;
                        const patterns = deps.skillProvenancePatterns;
                        const decision = authorizeSkillProvenance({
                            ...(template === undefined ? {} : { template }),
                            ...(skill === undefined ? {} : { skill }),
                            steps: resolved.steps,
                            config: {
                                dangerPatterns: patterns?.dangerPatterns ?? DEFAULT_DANGER_PATTERNS,
                                riskPatterns: patterns?.riskPatterns ?? DEFAULT_RISK_PATTERNS,
                            },
                        });
                        skillProvenanceEvidence = decision;
                        return decision.allowed
                            ? { ok: true }
                            : { ok: false, reasonCode: decision.reasonCode, note: `skill-provenance:${decision.reasonCode}` };
                    }
                    : undefined,
                isFatalDispatchError: error => error instanceof DecisionStateRejection || error instanceof CommitContractRejection || error instanceof EodaRuntimeRejection,
                spotCheck: macroSpotCheck(baselineDhash),
                anchors: () => anchors,
                now,
                ...(deps.macro?.budget
                    ? {
                        budget: {
                            ...(typeof deps.macro.budget.maxSteps === 'number' ? { maxSteps: deps.macro.budget.maxSteps } : {}),
                            ...(typeof deps.macro.budget.timeoutMs === 'number' ? { timeoutMs: deps.macro.budget.timeoutMs } : {}),
                        },
                    }
                    : {}),
            });
            // 可靠度回写闭环：字面量技能 ⇒ recordOutcome；模板绑定产物 ⇒
            // recordTemplateOutcome（各自账本 —— 越用越准的宏方言兑现）
            if (trace.source.kind === 'skill' || trace.source.kind === 'fallback-skill') {
                if (trace.source.id >= 0) {
                    try {
                        skillLibrary.recordOutcome(trace.source.id, trace.ok);
                    }
                    catch { /* 账本旁路 */ }
                }
            }
            else if (trace.source.kind === 'template' && trace.source.id >= 0) {
                try {
                    skillLibrary.recordTemplateOutcome(trace.source.id, trace.ok);
                }
                catch { /* 账本旁路 */ }
            }
            const outcome = {
                outcome: trace.ok ? 'progress' : trace.aborted === 'memory-provenance' ? 'error' : 'no_effect',
                ...(skillProvenanceEvidence === undefined ? {} : { skillProvenance: skillProvenanceEvidence }),
                ...(trace.degraded.includes('dispatch-stale') && physicalDispatches === 0
                    ? { dispatchFreshness: 'stale' }
                    : {}),
                // ΠΑΝ-56：安全闸拦截步数入 note —— 逐链留痕（环级宪法审批路径在
                // autoPilot ④ 相位经 macroRiskScan 预扫描先行拦截；此处是执行层末道闸）
                note: clipNote(`宏执行：${macroTraceSummary(trace)}` +
                    (macroGateBlocked > 0 ? `；ΠΑΝ-56 安全闸拦截 ${macroGateBlocked} 步未派发` : '')),
                verification: {
                    roiChanged: null, expectedHit: null, roiOcrChanged: null, fullscreenChanged: null,
                    noise: false, steady: null, steadyPolls: 0, retries: 0,
                    degraded: trace.degraded.length > 0 ? [`macro:${trace.degraded.join('/')}`] : [],
                },
            };
            return { outcome, trace };
        }
        catch (err) {
            if (err instanceof DecisionStateRejection || err instanceof CommitContractRejection || err instanceof EodaRuntimeRejection)
                throw err;
            return {
                outcome: { outcome: 'error', note: clipNote(`macro: ${errText(err)}`) },
                trace: null,
            };
        }
    };
    // ─── ΑΩ-R12：按 kind 具名处理器（原 switch case 体原位搬迁 + inspect/drag 落地） ───
    // Consecutive checkbox goals describe one form. Revalidate the earlier
    // values before the next native input, including the first following button.
    const priorChecksHold = (tree, criterion) => {
        const criteria = readSpecResult()?.successCriteria;
        if (!tree || !criteria || typeof criterion !== 'string')
            return false;
        const index = criteria.indexOf(criterion);
        if (index < 0)
            return false;
        for (let i = index - 1; i >= 0; i--) {
            const prior = selectionCriterion(criteria[i]);
            if (!prior)
                break;
            const matches = tree.elements.filter(e => e.label === prior.name);
            if (!prior.name || matches.length !== 1 || matches[0].source !== 'uia' ||
                matches[0].role !== prior.role || matches[0].checked !== prior.checked ||
                tree.disabledControls?.some(e => e.label === prior.name))
                return false;
        }
        return true;
    };
    const verifyNativeSelection = async (a, windowId, changed) => {
        const payload = a.payload, criterion = payload?.criterion, expected = selectionCriterion(criterion);
        const target = a.target, point = target?.center;
        const unavailable = () => ({
            outcome: 'no_effect', note: changed ? '已点击一次，选项状态未确认，停止重试' : '无法验证选项当前状态，未点击',
        });
        if (!expected?.name || typeof criterion !== 'string' || expected.name !== target?.label ||
            payload?.grounding !== 'native-control' || payload.nativeRole !== expected.role ||
            !target.bbox || !point || !windowId || !hostStructureSurface() || !deps.uiaElements ||
            !readSpecResult()?.successCriteria.includes(criterion))
            return unavailable();
        const snap = deps.lastSnapshotRef?.current;
        if (!snap)
            return unavailable();
        const { width, height } = snap;
        const size = await actionSize();
        if (size.width !== width || size.height !== height)
            return unavailable();
        const current = () => windowId === lifecycleWindowId(activeSurface) && semanticSignature() === actionSpecSignature &&
            actionSpecSignature !== null && snap === deps.lastSnapshotRef?.current;
        const proof = boundControl(snap);
        if ((payload.controlBound === true) !== !!proof ||
            (proof && (proof.windowId !== windowId || proof.criterion !== criterion || !proof.current())))
            return unavailable();
        const batch = deps.nativeReadback?.begin(criterion);
        const read = async () => {
            const tree = normalizeUiaPerceptionPayload(await observeDuringTask('uia', async () => deps.uiaElements?.({ width, height })));
            const fresh = nativeLanding(tree, expected.name, width, height);
            if (!current() || !priorChecksHold(tree, criterion) ||
                (proof && fresh?.control.controlToken !== proof.token) ||
                !sameNativeLanding(fresh, payload.nativeWindow, target.bbox, expected.role, point, payload.radius))
                return undefined;
            if (batch && fresh?.control.checked === expected.checked && !batch.observe(tree))
                return undefined;
            return fresh?.control.checked;
        };
        if (!current())
            return unavailable();
        // A provider can publish the previous value for one poll.
        let state = await read();
        if (changed && state === !expected.checked) {
            await sleep(T.steadyPollMs);
            state = await read();
        }
        if (state !== expected.checked)
            return unavailable();
        const probe = await precheckClick(point.x / width, point.y / height);
        if (probe.blocked || !matchesNativeHit(probe.hit, expected.role, expected.name) ||
            (proof && probe.hit?.controlToken !== proof.token) || !current())
            return unavailable();
        if (batch && !await batch.probe(async (nx, ny, name) => {
            if (!current())
                return false;
            const peer = await precheckClick(nx, ny);
            return current() && !peer.blocked && matchesNativeHit(peer.hit, 'checkbox', name);
        }))
            return unavailable();
        // A new checked value can precede the painted state. Keep the two
        // confirmations a settle interval apart after a physical change, without
        // relaxing point, frame or foreground checks for the next action.
        if (changed)
            await sleep(T.steadyPollMs);
        // This capture re-enters the foreground binding even on the read-only path.
        await captureRuntime(deps, activeSurface);
        if (!current() || (await read()) !== expected.checked)
            return unavailable();
        const selectionEvidence = { criterion, checked: expected.checked, changed };
        if (batch && !batch.seal(selectionEvidence))
            return unavailable();
        return {
            outcome: 'progress', physicalDispatches: changed ? 1 : 0, selectionEvidence,
            note: changed ? '已操作一次并两次读回选项目标状态' : '选项已处于目标状态，两次读回确认，未点击',
        };
    };
    // An unconfirmed write can finish after its caller times out. Keep it
    // terminal even if the policy later proposes a different form action.
    const unknownForm = () => ({
        outcome: 'error', browserFormCommit: 'unknown', note: '浏览器表单写入可能已生效，需核对应用状态',
    });
    const dispatchForm = async (driver, invoke, verify) => {
        if (unresolvedForms.has(driver))
            return unknownForm();
        const configured = deps.webBrowserChoiceTimeoutMs;
        const configuredMs = typeof configured === 'number' && Number.isFinite(configured) &&
            configured > 0 && configured <= 2147483647 ? configured : 2000;
        let attempted = false;
        try {
            return await dispatchWithLifecycle({
                actionKey: 'autonomy:browser-form', tool: 'browser_form', surface: activeSurface,
                allowNoBoundary: result => !attempted && result.outcome !== 'progress',
                dispatch: async (boundary) => {
                    if (deps.reserveBrowserFormPublication && deps.reserveBrowserFormPublication() !== true) {
                        return { outcome: 'error', physicalDispatches: 0, note: '浏览器表单写入预留失败，未派发' };
                    }
                    const stale = await dispatchFreshnessFailure();
                    if (stale !== null)
                        return noWorldAction(stale);
                    if (unresolvedForms.has(driver))
                        return unknownForm();
                    const controller = new AbortController();
                    let timer;
                    requireDispatchTime();
                    const timeoutMs = Math.min(configuredMs, taskTimeRemaining());
                    const deadline = performance.now() + timeoutMs;
                    try {
                        const expired = new Promise((_, reject) => {
                            timer = setTimeout(() => {
                                controller.abort();
                                reject(new Error('Browser form deadline expired'));
                            }, timeoutMs);
                        });
                        checkDispatchBoundary(boundary);
                        if (!boundary) {
                            commitRuntime?.markDispatched();
                            decisionRuntime?.markDispatched();
                            eodaBoundaryMarked = true;
                        }
                        attempted = true;
                        unresolvedForms.add(driver);
                        let result;
                        try {
                            result = await Promise.race([invoke(controller.signal), expired]);
                        }
                        catch (error) {
                            if (error instanceof BrowserFormRefused && !controller.signal.aborted) {
                                attempted = false;
                                unresolvedForms.delete(driver);
                                return noWorldAction('浏览器表单在写入前拒绝，未派发');
                            }
                            throw error;
                        }
                        if (controller.signal.aborted || performance.now() >= deadline)
                            return unknownForm();
                        const verified = verify(result);
                        if (!verified)
                            return unknownForm();
                        unresolvedForms.delete(driver);
                        return verified;
                    }
                    finally {
                        if (timer !== undefined)
                            clearTimeout(timer);
                    }
                },
            });
        }
        catch (error) {
            if (!attempted)
                throw error;
            unresolvedForms.add(driver);
            return unknownForm();
        }
    };
    /** Dispatch once for native controls. Other clicks retain their existing retry policy. */
    const handleClick = async (a) => {
        const payload = a.payload;
        const web = deps.browserGoal;
        if (plannedChoice && (completedChoice || web || deps.webBrowserChoice !== plannedChoice || a.kind !== 'click' || a.riskTier !== 'benign' ||
            !payload || typeof payload !== 'object' || Array.isArray(payload) || !Object.hasOwn(payload, 'value') ||
            Object.hasOwn(payload, 'filePath') || payload.grounding !== undefined))
            return noWorldAction('已绑定的应用操作只允许精确选择');
        if (web || payload?.grounding === 'browser-control' || isBrowserCriterion(payload?.criterion)) {
            const valid = () => web && a.payload === payload && a.kind === web.actionKind && (!web.textForm && !web.focusing ||
                payload?.text === undefined && payload?.evidence === web.actionEvidence) &&
                web.matches(readSpecResult()) && web.validBoundAction(a) && payload?.criterion === web.criterion &&
                payload.grounding === 'browser-control' && payload.browserStep === web.step &&
                payload.browserObservation === web.observation &&
                a.target?.label === web.label && a.riskTier === web.tier &&
                !deps.surfaceDirector && !deps.targetWindowId;
            if (!web || !valid())
                return noWorldAction('网页目标缺少当前会话的授权或身份，未点击');
            const authorizedKey = () => {
                if (!web.rangePlan)
                    return a.kind !== 'hotkey';
                if (!payload || !web.validRangePayload(payload))
                    return false;
                const config = typeof deps.hotkeyBlacklistCsv === 'string' ? { hotkeyBlacklist: deps.hotkeyBlacklistCsv } : undefined;
                return web.rangePlan.changes.slice(web.step).every(({ key }) => !key ||
                    (key === 'ArrowUp' || key === 'ArrowDown') && [key, key.slice(5)].every(k => assertActionAllowed('press_hotkey', { keys: [k] }, config).allowed));
            };
            if (!authorizedKey())
                return noWorldAction('网页方向键操作未获授权');
            const stale = await dispatchFreshnessFailure(undefined, [], () => {
                if (valid())
                    web.discardUnsentOffer(payload?.browserStep);
            });
            if (stale !== null)
                return noWorldAction(stale);
            if (a.kind === 'inspect') {
                if (!web.reviewing || web.actionEvidence !== 'review')
                    return noWorldAction('未绑定只读表单核对');
                const checked = await web.activate(() => {
                    assertQueuedSemantic();
                    if (!valid())
                        throw new StaleDispatchError('表单核对目标已变更');
                });
                if (checked !== 'observed')
                    return noWorldAction('表单最终状态无法确认');
                verifiedCount++;
                return { outcome: 'progress', physicalDispatches: 0, verification: bareVerification(), note: '已核对整张表单，未点击提交按钮' };
            }
            const status = await dispatchWithLifecycle({
                actionKey: a.kind === 'hover' ? 'autonomy:browser-hover' : a.kind === 'hotkey' ? 'autonomy:browser-adjust' : a.kind === 'drag' ? 'autonomy:browser-drag' : a.kind === 'scroll' ? 'autonomy:browser-scroll' : a.kind === 'focus' ? 'autonomy:browser-focus' : a.kind === 'type' ? 'autonomy:browser-type' : 'autonomy:browser-click',
                tool: a.kind === 'hover' ? 'browser_hover' : a.kind === 'hotkey' ? 'browser_adjust' : a.kind === 'drag' ? 'browser_drag' : a.kind === 'scroll' ? 'browser_scroll' : a.kind === 'focus' ? 'browser_focus' : a.kind === 'type' ? 'browser_type' : 'browser_click',
                allowNoBoundary: value => value === 'refused',
                dispatch: boundary => web.activate(() => {
                    assertQueuedSemantic();
                    if (!valid())
                        throw new StaleDispatchError('网页目标已变更');
                    checkDispatchBoundary(boundary);
                }, () => { assertQueuedSemantic(); return !!valid() && authorizedKey(); }),
            });
            if (a.kind === 'hotkey' && status !== 'advanced')
                return { outcome: 'error', note: '网页数值调整未通过复核，不重复派发' };
            if (status === 'refused')
                return noWorldAction('网页节点、命中区域或处理器已变化，未派发');
            if (a.kind === 'drag' && status !== 'advanced' && !(status === 'observed' && (web.proves('PLACE WEB OBJECTS') || web.proves('REORDER WEB LIST') || web.proves('HIGHLIGHT WEB TEXT'))))
                return { outcome: 'error', note: '浏览器拖动或几何复核失败，禁止重复派发' };
            if (a.kind === 'scroll' && status !== 'advanced' && !(status === 'observed' && web.proves('SCROLL WEB REGION')))
                return { outcome: 'error', note: '滚动后页面状态未通过复核，停止操作' };
            if (a.kind === 'hover' && status !== 'advanced')
                return { outcome: 'error', note: '菜单悬停或下一层目标未通过复核，不重新派发' };
            if (a.kind === 'focus' && status !== 'observed')
                return { outcome: 'error', note: '未核实目标焦点，不重新派发' };
            if (a.kind === 'type' && status !== 'advanced')
                return { outcome: 'error', note: '网页文本输入或整表复核未通过，不重新填写' };
            if (status === 'incomplete')
                return { outcome: 'error', note: '网页已收到点击，后续状态或下一目标未通过复核' };
            if (status !== 'observed' && status !== 'advanced')
                return { outcome: 'error', note: '无法确认网页点击是否到达，不重新派发' };
            verifiedCount++;
            return { outcome: 'progress', physicalDispatches: 0, verification: bareVerification(),
                note: web.report().suggestion ? (a.kind === 'type' ? '已复核新出现的候选项，等待独立授权' :
                    web.report().suggestion?.submit_click_verified ? '已复核选项回填并观察到提交点击，后续业务结果未验证' :
                        '已核对候选项点击、列表收起和输入框回填') : web.report().numeric ? (status === 'advanced' ? '数值或反馈已复核，等待下一步独立授权' : '已核对数值练习的终止条件') : web.report().tree ? (status === 'advanced' ? '已核对展开的树分支和下一目标' : '已观察到树节点的可信点击') : web.report().region_scroll ? (a.kind === 'scroll' ? '已核对指定区域的滚动位置' : '已核对滚动终点及提交点击') : web.report().menu ? (status === 'advanced' ? '已核对菜单展开及下一项' : web.report().mouse?.trusted_mouseup ? '已观察菜单项的可信鼠标释放事件' : '已观察菜单项的可信点击') : web.report().highlight ? (status === 'advanced' ? '已回读选区，等待单独授权' : '已核对选区操作结果') : web.report().placement ? (status === 'advanced' ? '已复核拖动后的完整布局' : '已验证放置结果') : web.report().reorder ? (status === 'advanced' ? '已核对完整排列，等待下一次授权' : '已核对排列操作结果') : status === 'advanced' && web.report().calendar ? '日历状态已核对，等待下一次授权' : web.rangePlan && status === 'advanced' ? '已核对网页整组数值，等待下一次授权' : web.spatial && status === 'advanced' ? (web.actionEvidence === 'diagram' ? '已核对首次落点，等待单独授权校正' : '已核对图形与绘制结果，等待独立提交') : a.kind === 'scroll' ? '已滚动并核对当前位置和可见字段' : a.kind === 'focus' ? '已核对文本框聚焦事件和焦点状态' : a.kind === 'type' ? '已填写目标字段并复核整张表' : status === 'advanced' ? (web.report().sequence ? '网页已收到本次点击并确认下一按钮，将重新决策' : web.report().form?.edits.length ? '已复核整组选项，将重新决策' : '已确认目标面板展开或选中，将重新决策') :
                    web.report().status_verified ? '点击后已连续两次读到预期页面状态' : '已在指定网页节点观察到点击事件，后续业务结果未验证' };
        }
        const isFile = payload !== undefined && payload !== null && typeof payload === 'object' &&
            !Array.isArray(payload) && Object.hasOwn(payload, 'filePath');
        if (isFile) {
            const label = a.target?.label;
            if (typeof label !== 'string' || label.trim() === '' || label.length > 512) {
                return { outcome: 'no_effect', note: '浏览器文件上传目标标签缺席或非法，不派发' };
            }
            if (typeof payload.filePath !== 'string' || payload.filePath.length === 0 || payload.filePath.length > 4096 ||
                payload.filePath.includes('\u0000') || !isAbsolute(payload.filePath) ||
                Object.hasOwn(payload, 'value') || Object.hasOwn(payload, 'checked')) {
                return { outcome: 'no_effect', note: '浏览器文件上传载荷非法，不派发' };
            }
            if (deps.tutorialSteps === undefined) {
                return noWorldAction('浏览器文件上传缺少宿主教程授权端口，拒派（模型不得自选本地文件）');
            }
            const driver = deps.webBrowserChoice;
            if (driver === undefined || typeof driver.setFileInput !== 'function') {
                return { outcome: 'no_effect', note: '浏览器 DOM 文件驱动缺席，拒绝文件像素回退' };
            }
            let fileStat;
            try {
                fileStat = statSync(payload.filePath);
            }
            catch {
                return { outcome: 'no_effect', note: '浏览器上传文件不存在或不可读取' };
            }
            if (!fileStat.isFile() || fileStat.size > 10 * 1024 * 1024) {
                return { outcome: 'no_effect', note: '浏览器上传文件不是普通文件或超过大小上限' };
            }
            const filePath = payload.filePath;
            const expectedSize = fileStat.size;
            return dispatchForm(driver, signal => driver.setFileInput({ label, filePath }, signal), result => {
                if (!result || typeof result !== 'object' || typeof result.name !== 'string' ||
                    !result.name || result.name.length > 512 || result.type !== 'file' ||
                    result.fileName !== basename(filePath) || result.size !== expectedSize ||
                    result.validityValid !== true || result.ariaInvalid !== false)
                    return null;
                const latestSpec = readSpecResult();
                const selectionEvidence = fileSelectionCriteriaEvidence(latestSpec === null ? criteria : buildCriteriaPairs(latestSpec.successCriteria), { label, fileName: result.fileName });
                verifiedCount++;
                return {
                    outcome: 'progress',
                    note: `浏览器 DOM 文件已复核：${label} = ${result.fileName} (${result.size} bytes)`,
                    ...(selectionEvidence.length > 0 ? { criteriaEvidence: selectionEvidence } : {}),
                };
            });
        }
        const isChoice = payload !== undefined && payload !== null && typeof payload === 'object' &&
            !Array.isArray(payload) && (Object.hasOwn(payload, 'value') || Object.hasOwn(payload, 'checked'));
        if (isChoice) {
            const label = a.target?.label;
            if (typeof label !== 'string' || label.trim() === '' || label.length > 512) {
                return { outcome: 'no_effect', note: '浏览器 choice 目标标签缺席或非法，不派发' };
            }
            const hasValue = Object.hasOwn(payload, 'value');
            const hasChecked = Object.hasOwn(payload, 'checked');
            if (!hasValue || typeof payload.value !== 'string' || payload.value.length > 500 ||
                (hasChecked && typeof payload.checked !== 'boolean')) {
                return { outcome: 'no_effect', note: '浏览器 choice 载荷非法，不派发' };
            }
            const driver = deps.webBrowserChoice;
            if (plannedChoice && driver !== plannedChoice)
                return noWorldAction('已绑定的应用端口已变化');
            if (driver === undefined || typeof driver.setChoice !== 'function') {
                return { outcome: 'no_effect', note: '浏览器 DOM 选择驱动缺席，拒绝 choice 像素回退' };
            }
            const value = payload.value;
            const checked = hasChecked ? payload.checked : undefined;
            const choice = { label, value, ...(hasChecked ? { checked } : {}) };
            const current = () => !taskExpired() && plannedSignature !== null && plannedSignature === semanticSignature() &&
                plannedSignature === actionSpecSignature && deps.webBrowserChoice === driver &&
                driver.setChoice === plannedWriter && driver.checkChoiceSettlement === plannedInspector;
            if (plannedChoice && !current())
                return noWorldAction('应用操作绑定已经变化');
            return dispatchForm(driver, signal => plannedChoice
                ? plannedWriter.call(driver, choice, signal, current) : driver.setChoice(choice, signal), result => {
                if (plannedChoice && !current())
                    return null;
                if (!result || typeof result !== 'object' || typeof result.name !== 'string' ||
                    !result.name || result.name.length > 512 || result.validityValid !== true || result.ariaInvalid !== false)
                    return null;
                if (result.type === 'select') {
                    if (hasChecked || Object.hasOwn(result, 'checked') || result.value !== value)
                        return null;
                }
                else if (result.type === 'checkbox' || result.type === 'radio') {
                    if (!hasChecked || result.checked !== checked || value.length === 0 ||
                        (result.type === 'radio' && result.checked !== true) ||
                        result.value !== (result.checked ? value : ''))
                        return null;
                }
                else
                    return null;
                if (plannedChoice)
                    completedChoice = true;
                verifiedCount++;
                return {
                    outcome: 'progress',
                    ...(plannedChoice ? { browserChoiceConfirmed: true } : {}),
                    note: plannedChoice ? '浏览器控件和独立业务记录已复核' : `浏览器 DOM 选择已复核：${label} = ${result.value === '' ? '（空）' : result.value}`,
                };
            });
        }
        const target = a.target;
        const cx = target?.center?.x;
        const cy = target?.center?.y;
        if (typeof cx !== 'number' || !Number.isFinite(cx) || typeof cy !== 'number' || !Number.isFinite(cy)) {
            return { outcome: 'no_effect', note: '点击目标缺席中心坐标，不动作（绝不凭空点击）' };
        }
        const size = await actionSize();
        // Δ 纪元（敏感焦点标记）：凭据语义目标（密码框等）的落点登记带敏感标记 ——
        // 纯自主会话的焦点通道自此点亮（此前恒 false，judgeTypeFace/judgeHotkeyFace
        // 的敏感焦点律在 policy 面结构性死亡）。标记是观察性旁路，不拦点击本身。
        const sensitiveLanding = sensitiveLandingOf(a.target?.label);
        // 快照像素 → 归一化：坐标系优先级 = 显式入参 > 感知快照宽高（元素坐标
        // 的原生坐标系）> 屏幕尺寸（快照缺席时的兜底 —— 视捕获图与屏幕同幅）
        const refSnap = deps.lastSnapshotRef?.current ?? null;
        const { w, h } = coordDims(refSnap, size);
        // W1-1（A4）：不确定性感知落点 —— 大框取词级质心（文字重心），
        // 小框向几何中心收缩 20%；缺省几何中心（无框/无内嵌词时零行为差）
        const snapElements = refSnap && Array.isArray(refSnap.elements) ? refSnap.elements : [];
        const native = payload?.grounding === 'native-control';
        const desired = selectionCriterion(payload?.criterion);
        const requiredRole = requiredControlRole(payload?.criterion);
        if ((requiredRole && (!native || payload?.nativeRole !== requiredRole)) ||
            (desired && (!native || !desired.name || payload?.nativeRole !== desired.role))) {
            return noWorldAction('控件判据缺少指定类型的原生证据');
        }
        const icon = native || payload?.grounding === 'two-views-uia';
        if (native && (!deps.uiaElements || !a.target?.bbox || !payload?.nativeWindow ||
            !a.target.label || (desired?.name ?? nativeCriterionTarget(payload.criterion)) !== a.target.label ||
            w !== size.width || h !== size.height))
            return noWorldAction('具名控件绑定或坐标系无效，未点击');
        // A word centroid is a refinement, never authority to redirect a disabled
        // target. Preserve a clear original centre if the refinement is blocked.
        const original = { x: cx, y: cy, via: 'center', words: 0 };
        let pick = icon ? original : pickClickPoint(target, snapElements, T);
        const toScreen = (sx, sy) => toScreenPoint(sx, sy, w, h, size);
        let firstPt = toScreen(pick.x, pick.y);
        if (disabledAt(clamp01(cx / w), clamp01(cy / h), size))
            return noWorldAction(disabledNote);
        if ((pick.x !== cx || pick.y !== cy) && disabledAt(firstPt.nx, firstPt.ny, size)) {
            const box = a.target?.bbox;
            if (pick.via !== 'word-centroid' || !box || !(cx >= box.x0 && cx < box.x1 && cy >= box.y0 && cy < box.y1 &&
                cx >= 0 && cx < w && cy >= 0 && cy < h))
                return noWorldAction(disabledNote);
            pick = original;
            firstPt = toScreen(cx, cy);
        }
        let dispatchedPoint = firstPt;
        const foldLabel = (value) => typeof value === 'string'
            ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
            : '';
        const hitIdentityChanged = (before, after) => before.classification !== after.classification
            || before.controlType !== after.controlType
            || foldLabel(before.name) !== foldLabel(after.name);
        // W1-1（A3①③）：hitTest 预检 + 光标交叉印证 —— 判死 ⇒ 免截屏短路。
        // 预检先于焦点短路：当前控件已不可交互时，不得用旧焦点证据豁免点击。
        const pre = await precheckClick(firstPt.nx, firstPt.ny);
        if (pre.blocked) {
            return noWorldAction(pre.note);
        }
        const iconWindow = icon ? lifecycleWindowId(activeSurface) : undefined;
        const proof = icon ? boundControl(refSnap) : undefined;
        const proofCurrent = () => !proof || (proof.criterion === payload?.criterion && proof.windowId === iconWindow &&
            proof.x === cx && proof.y === cy && proof.current() && proof === boundControl(deps.lastSnapshotRef?.current));
        if (icon && ((payload?.controlBound === true) !== !!proof || !proofCurrent() ||
            (payload?.buttonRegion && (!proof || w !== size.width || h !== size.height ||
                firstPt.px !== cx || firstPt.py !== cy)) ||
            (payload?.nativeRole === 'link' && (requiredRole !== 'link' || !proof || a.riskTier === 'benign')))) {
            return noWorldAction('控件实例证据缺失或已过期，未点击');
        }
        const matchesIcon = (hit) => sameControlToken(proof?.token, hit?.controlToken) &&
            (native || payload?.nativeRole === 'button' || payload?.nativeRole === 'tab') &&
            (payload?.nativeRole !== 'radio' || desired?.role === 'radio') &&
            matchesNativeHit(hit, payload?.nativeRole, a.target?.label);
        if (icon && (!iconWindow || !matchesIcon(pre.hit))) {
            return noWorldAction(native ? '具名控件预检未确认身份和可用状态，未点击' : '图标预检未确认同名、可用的原生控件，未点击');
        }
        let dispatchedHit = pre.hit ?? null;
        // W1-1（A3②）：焦点短路 —— 同一目标前次派发已确认无效果、宿主观察未变、
        // 语义未变、当前 UIA 身份不反证且外推焦点仍在落点 ⇒ 跳过重复点击。前次若已
        // 推进世界，或观察已变化（例如 ROI 外计数文本更新），重复激活可能是合法意图，
        // 必须重新派发。UIA 缺席时只使用本地证据。
        const focusPt = focusSrc.predicted();
        const focusDist = Math.hypot(focusPt.x - firstPt.nx, focusPt.y - firstPt.ny);
        const targetIdentity = foldLabel(a.target?.label);
        const observedIdentity = pre.hit?.available === true ? foldLabel(pre.hit.name) : '';
        const observedIdentityOk = observedIdentity === '' || observedIdentity === targetIdentity;
        if (targetIdentity !== '' && lastClickIdentity === targetIdentity
            && lastClickSpecSignature === actionSpecSignature && lastClickOutcome === 'no_effect'
            && lastClickObservationDigest === clickObservationDigest() && observedIdentityOk
            && focusPt.x >= 0 && focusPt.y >= 0 && Number.isFinite(focusDist) && focusDist <= T.focusShortcutRadius) {
            // W2-0（D 补线）：短路免截屏，但判据核对零成本不豁免 —— 与 declare 同律
            //（W9-1：用感知快照 textDigest 走 evaluateCriteria 单一器官，零额外截屏
            // 零 OCR）。旧路径的
            // 判据证据搭验证帧 OCR 便车（每 3 步抽查）；短路步无验证帧，若不补此
            // 免费通道，「目标字面早已在屏」的达成会被短路推迟到保险丝之后。
            const shortcutEvidence = checkCriteria(deps.lastSnapshotRef?.current?.textDigest ?? '', deps.lastSnapshotRef?.current?.dhash ?? null, deps.lastSnapshotRef?.current?.degraded?.includes('digest-truncated') === true);
            return {
                outcome: 'no_effect',
                note: `焦点短路：外推焦点（${focusPt.x.toFixed(3)}, ${focusPt.y.toFixed(3)}${focusPt.extrapolated ? '，外推' : ''}）已在目标 ${T.focusShortcutRadius} 内 —— 跳过点击`,
                ...(shortcutEvidence.length > 0 ? { criteriaEvidence: shortcutEvidence } : {}),
                verification: bareVerification(),
            };
        }
        const roiR = roiRadiusNorm(w, h);
        // 预期区域（归一化目标框）—— frameDiff 交叠判决（A2②）与网格重试（A4）的对照面
        const expectedBox = (() => {
            const bx0 = finiteOrNull(target?.bbox?.x0);
            const by0 = finiteOrNull(target?.bbox?.y0);
            const bx1 = finiteOrNull(target?.bbox?.x1);
            const by1 = finiteOrNull(target?.bbox?.y1);
            if (bx0 === null || by0 === null || bx1 === null || by1 === null || w <= 0 || h <= 0)
                return null;
            return {
                x0: Math.min(bx0, bx1) / w, y0: Math.min(by0, by1) / h,
                x1: Math.max(bx0, bx1) / w, y1: Math.max(by0, by1) / h,
            };
        })();
        const clickNote = (pt) => {
            const via = pick.via === 'word-centroid' ? `（词级质心 ${pick.words} 词）` :
                pick.via === 'shrunk' ? '（小框收缩落点）' : '';
            return `点击像素 (${pt.px}, ${pt.py})（归一化 ${pt.nx.toFixed(3)}, ${pt.ny.toFixed(3)}）${via}`;
        };
        // W2-0（D 接线）：点击命中 ⇒ 任务锚点登记（W1-9 P1）—— 目标 bbox + 视口
        //（快照宽高）交 contextManager 缓存，下次编码经 suggestFoveaCenter 组装
        // 三路候选交 gazeRouter，产出的注视中心直供 encodeForVlm.foveaCenter。
        // 旁路铁律：recordTaskAnchor 防御规整、绝不抛；登记失败绝不影响执行面。
        const recordAnchorOnHit = () => {
            try {
                const b = target?.bbox;
                if (!b || typeof b !== 'object')
                    return; // 无框目标无处锚定 —— 诚实跳过
                contextManager.recordTaskAnchor({
                    bbox: {
                        x0: Number(b.x0), y0: Number(b.y0), x1: Number(b.x1), y1: Number(b.y1),
                    },
                    ...(w > 0 && h > 0 ? { viewport: { width: w, height: h } } : {}),
                    route: 'grounding',
                });
            }
            catch { /* 锚点是增益不是依赖 */ }
        };
        /**
         * ROI 未变而全屏变化通常是噪声；但若点击前精确命中目标控件，点击后
         * 同一落点的 UIA 控件身份/可见性确实变化，则是独立的结构读回证据。
         * 探针不可用、命中不精确或身份未变时绝不升级结果。
         */
        const confirmStructuralTransition = async (current, hit, point) => {
            const targetLabel = foldLabel(a.target?.label);
            if (current.outcome !== 'no_effect' || physicalDispatches <= 0 || targetLabel === '' || !hit ||
                hit.available !== true || hit.classification !== 'control' ||
                foldLabel(hit.name) !== targetLabel || !hostStructureSurface() ||
                !probe || typeof probe.hitTestPoint !== 'function')
                return current;
            let after = null;
            try {
                after = await observeDuringTask('hit-test', () => probe.hitTestPoint(point.nx, point.ny));
            }
            catch { /* 结构读回不可证 */ }
            if (!after || after.available !== true || !hitIdentityChanged(hit, after))
                return current;
            current.outcome = 'progress';
            if (current.verification)
                current.verification.noise = false;
            current.note = clipNote(`${typeof current.note === 'string' && current.note !== '' ? current.note : clickNote(point)}；UIA 目标控件身份变化，结构读回确认推进`);
            return current;
        };
        /** 一次完整点击：before 采样 → 派发 → 落点登记 → 稳态门（A5） */
        const dispatchClick = async (pt, roi) => {
            if (deps.nativeTransitions)
                await deps.nativeTransitions.prepare(payload?.criterion);
            const beforeSample = await safeSample({ keepFrame: true, wantRegionHash: roi });
            const freshnessFailure = await dispatchFreshnessFailure(size, [pt]);
            if (freshnessFailure !== null)
                return null;
            lastClickObservationDigest = clickObservationDigest();
            const guardIcon = async () => {
                assertQueuedSemantic();
                const tree = native || proof
                    ? normalizeUiaPerceptionPayload(await observeDuringTask('uia', async () => deps.uiaElements?.({ width: w, height: h }))) : null;
                if (proof && (!proofCurrent() || !tree || !proof.accepts(tree))) {
                    throw new StaleDispatchError('派发前的控件实例或可点击区域已变化');
                }
                if (native) {
                    const fresh = nativeLanding(tree, a.target?.label ?? '', w, h, requiredRole);
                    deps.nativeTransitions?.allow(payload?.criterion, tree);
                    if (!priorChecksHold(tree, payload?.criterion) ||
                        (desired && fresh?.control.checked !== !desired.checked) ||
                        !sameNativeLanding(fresh, payload?.nativeWindow, a.target?.bbox, payload?.nativeRole, { x: pt.px, y: pt.py }, payload?.radius)) {
                        throw new StaleDispatchError('具名控件在派发队列中发生变化');
                    }
                    assertQueuedSemantic();
                }
                const current = await precheckClick(pt.nx, pt.ny);
                if (current.blocked || !matchesIcon(current.hit) || !proofCurrent() || lifecycleWindowId(activeSurface) !== iconWindow) {
                    throw new StaleDispatchError(native ? '具名控件命中信息已变化' : '图标目标在派发队列中发生变化');
                }
                assertQueuedSemantic();
                if (deps.nativeTransfer) {
                    await deps.nativeTransfer.issue(payload?.criterion);
                    assertQueuedSemantic();
                }
                if (deps.nativeText) {
                    await deps.nativeText.issue(payload?.criterion);
                    assertQueuedSemantic();
                }
                deps.nativeTransitions?.issue(payload?.criterion);
                return iconWindow;
            };
            await clickAt(pt, 'left', 1, undefined, size, icon ? guardIcon : assertQueuedSemantic, 'autonomy:click', proof?.token);
            physicalDispatches++;
            deps.nativeTransitions?.acknowledge(payload?.criterion);
            dispatchedPoint = pt;
            focusSrc.set(pt.nx, pt.ny, sensitiveLanding); // W1-1（A3）：落点登记 —— 下次焦点短路的证据源
            lastClickIdentity = targetIdentity === '' ? null : targetIdentity;
            lastClickSpecSignature = actionSpecSignature;
            lastClickOutcome = null;
            lastClickLanding = { x: pt.nx, y: pt.ny }; // ΝΩ-13（三修）：焦点源禁用态的 type 回填证据
            const gate = await settleGate({ roi, scroll: false });
            return {
                note: clickNote(pt), roi, expectedBox,
                beforeSample, afterSample: gate.lastSample,
                // steady=null 表示「未走门」（探针缺席）；走过门才是 boolean
                steady: probeCanSample ? gate.steady : null,
                steadyDegraded: gate.degraded, steadyPolls: gate.polls,
                retries: 0,
            };
        };
        // 首发落点（计数律与旧律一致：派发抛错 ⇒ 外层 error，计数不虚增）
        const firstInput = await dispatchClick(firstPt, { x: firstPt.nx, y: firstPt.ny, r: roiR });
        if (firstInput === null) {
            return noWorldAction(lastFreshnessFailure ?? '派发前画面已变化或不可判，旧决策作废');
        }
        verifiedCount++;
        let result = await verifyOnce(firstInput);
        if (desired) {
            // A focus change or a click receipt cannot prove a requested binary state.
            if (result.outcome === 'error')
                return result;
            return await verifyNativeSelection(a, iconWindow, true);
        }
        result = await confirmStructuralTransition(result, dispatchedHit, dispatchedPoint);
        // Probe samples have no tiles. A retry still needs the original target
        // pixels, in addition to the latest post-action dHash.
        dispatchBaseline = firstInput.afterSample?.dhash ? { hash: firstInput.afterSample.dhash } : null;
        if (result.outcome === 'progress')
            recordAnchorOnHit(); // W2-0（D）：命中即锚定
        // W1-1（A4）：miss（no_effect/噪声且 ROI 未命中）⇒ 3×3 去中心网格步进
        // 重试，每次用 A2 的 ROI 验证，命中即停。仅探针在场且首发 miss 是
        // ROI 可判决的（未降级）才启用 —— 判决缺席时盲扫网格只是浪费截屏；
        // 重试途中采样故障 ⇒ 立即收兵（未派发的点击绝不派发）。
        const miss = result.outcome !== 'progress' && result.outcome !== 'error';
        const missJudged = miss && (!result.verification || !result.verification.degraded.includes('roi'));
        if (!icon && missJudged && probeCanSample && T.clickRetryMax > 0 && expectedBox) {
            const bx0 = expectedBox.x0 * w, bx1 = expectedBox.x1 * w;
            const by0 = expectedBox.y0 * h, by1 = expectedBox.y1 * h;
            const step = Math.min(T.gridStepMaxPx, Math.max(T.gridStepMinPx, Math.min(bx1 - bx0, by1 - by0) * T.gridStepRatio));
            const tried = new Set([`${firstPt.px},${firstPt.py}`]);
            let attempted = 0;
            for (const off of gridRetryOffsets()) {
                if (attempted >= T.clickRetryMax)
                    break;
                const sx = Math.min(bx1, Math.max(bx0, pick.x + off.dx * step));
                const sy = Math.min(by1, Math.max(by0, pick.y + off.dy * step));
                const pt = toScreen(sx, sy);
                const key = `${pt.px},${pt.py}`;
                if (tried.has(key))
                    continue; // 步长过小坍缩到已试点 —— 跳过
                tried.add(key);
                if (disabledAt(pt.nx, pt.ny, size))
                    continue;
                const pre2 = await precheckClick(pt.nx, pt.ny);
                if (pre2.blocked)
                    continue; // 邻位判死 ⇒ 换下一邻位（不终止序列）
                // 采样先行：判决证据缺席 ⇒ 不派发（盲扫无据）
                const beforeSample = await safeSample({ keepFrame: true, wantRegionHash: { x: pt.nx, y: pt.ny, r: roiR } });
                if (beforeSample === null)
                    break;
                const freshnessFailure = await dispatchFreshnessFailure(size, [pt]);
                if (freshnessFailure !== null) {
                    const base = typeof result.note === 'string' && result.note !== '' ? result.note : '';
                    result.note = clipNote(`${base}；${freshnessFailure}，停止网格重试`);
                    break;
                }
                attempted++;
                lastClickObservationDigest = clickObservationDigest();
                await clickAt(pt, 'left', 1, undefined, size, assertQueuedSemantic, 'autonomy:click-retry');
                physicalDispatches++;
                dispatchedPoint = pt;
                dispatchedHit = pre2.hit ?? null;
                focusSrc.set(pt.nx, pt.ny, sensitiveLanding);
                lastClickIdentity = targetIdentity === '' ? null : targetIdentity;
                lastClickSpecSignature = actionSpecSignature;
                lastClickOutcome = null;
                lastClickLanding = { x: pt.nx, y: pt.ny }; // ΝΩ-13（三修）：网格邻位也是真实点击落点
                const gate = await settleGate({ roi: { x: pt.nx, y: pt.ny, r: roiR }, scroll: false });
                const input = {
                    note: clickNote(pt), roi: { x: pt.nx, y: pt.ny, r: roiR }, expectedBox,
                    beforeSample, afterSample: gate.lastSample,
                    steady: gate.steady, steadyDegraded: gate.degraded, steadyPolls: gate.polls,
                    retries: attempted,
                };
                // ΝΩ-13（二修）：重试不再重复判据抽查 —— spotDue 已在首发消费（若到期）
                const r2 = await confirmStructuralTransition(await verifyOnce(input, false), pre2.hit ?? null, pt);
                if (r2.outcome === 'progress') {
                    lastClickOutcome = 'progress';
                    recordAnchorOnHit(); // W2-0（D）：网格重试命中同样锚定
                    const base = typeof r2.note === 'string' && r2.note !== '' ? r2.note : '';
                    r2.note = clipNote(`${base}；第 ${attempted} 次网格重试命中（像素 ${pt.px}, ${pt.py}）`);
                    return r2;
                }
                result = r2;
                dispatchBaseline = input.afterSample?.dhash ? { hash: input.afterSample.dhash } : null;
            }
            const base = typeof result.note === 'string' && result.note !== '' ? result.note : '';
            result.note = clipNote(`${base}；网格重试 ${attempted}/${T.clickRetryMax} 邻位未命中`);
        }
        const clickCriterion = payload?.criterion;
        if (typeof clickCriterion === 'string' && physicalDispatches > 0 && result.outcome !== 'error' &&
            expectedBox !== null) {
            const latestSpec = readSpecResult();
            const pairs = latestSpec === null ? criteria : buildCriteriaPairs(latestSpec.successCriteria);
            const pair = pairs.find(candidate => isClickCriterion(candidate.text) && candidate.text === clickCriterion);
            if (pair) {
                const targetLabel = foldLabel(a.target?.label);
                const hitMatchesTarget = targetLabel !== '' && dispatchedHit?.available === true &&
                    dispatchedHit.classification === 'control' && foldLabel(dispatchedHit.name) === targetLabel;
                let focusMatched = false;
                if (typeof deps.focusedElementRect === 'function') {
                    const focusMatchesTarget = (focus) => {
                        const rect = focus?.available === true ? focus.rect : undefined;
                        if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
                            rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
                            rect.x + rect.width > 1 || rect.y + rect.height > 1)
                            return false;
                        const intersectionWidth = Math.max(0, Math.min(rect.x + rect.width, expectedBox.x1) - Math.max(rect.x, expectedBox.x0));
                        const intersectionHeight = Math.max(0, Math.min(rect.y + rect.height, expectedBox.y1) - Math.max(rect.y, expectedBox.y0));
                        const intersection = intersectionWidth * intersectionHeight;
                        const union = rect.width * rect.height + (expectedBox.x1 - expectedBox.x0) *
                            (expectedBox.y1 - expectedBox.y0) - intersection;
                        return union > 0 && intersection / union >= 0.8;
                    };
                    let focus = await observeFocusedElement();
                    for (let retry = 0; retry < 2 && !focusMatchesTarget(focus); retry++) {
                        await sleep(T.steadyPollMs);
                        focus = await observeFocusedElement();
                    }
                    focusMatched = focusMatchesTarget(focus);
                }
                if (focusMatched || hitMatchesTarget) {
                    const merged = [...(result.criteriaEvidence ?? [])];
                    if (!merged.some(evidence => evidence.index === pair.index && evidence.status === 'met')) {
                        merged.push({ index: pair.index, status: 'met' });
                    }
                    result.criteriaEvidence = merged;
                    result.outcome = 'progress';
                    const evidenceNote = focusMatched ? 'UIA 焦点矩形命中目标' : 'UIA hitTest 控件名精确命中目标';
                    result.note = clipNote(`${typeof result.note === 'string' && result.note !== '' ? result.note : clickNote(firstPt)}；${evidenceNote}，CLICK 判据结算`);
                    recordAnchorOnHit();
                }
            }
        }
        lastClickOutcome = result.outcome === 'progress' || result.outcome === 'no_effect' ? result.outcome : null;
        return result;
    };
    /**
     * ΑΩ-R12：type 处理器 —— 公共管线（before 采样 → 键入 → 稳态门 → 三区判决）
     * ΝΩ-13（三修 · type 前焦点回填）：外推焦点是哨兵远点（焦点源禁用/无新鲜
     * 焦点）且 hitTest 端口在场 ⇒ 用已知落点（最近 click 派发落点 > 动作自带
     * target.center 坐标，均归一化）经 hitTest 结构层证实后回填键入作用点再判
     * ROI —— 弹 Toast 类局部反馈不再因 roi=null 漏进全屏判决；hitTest 端口
     * 缺席/证实失败 ⇒ 诚实降级保持全屏判决（旧行为）。回填点只供本次判决消费，
     * 不写回焦点源（「我点过这里」的登记语义不被观察性回填伪造）。
     */
    const handleType = async (a, payload) => {
        const field = deps.nativeText?.input();
        const text = field?.text ?? payload.text;
        if (typeof text !== 'string' || text.length === 0) {
            return { outcome: 'no_effect', note: 'type 动作 payload.text 缺席，不动作' };
        }
        // Δ 纪元（凭据律补全 · 宪法→riskGate 委托接线）：policy type 动作与宏步
        //（gateMacroStepFor ΠΑΝ-56）/ 手工 typeText 同过一道凭据闸。宪法分权制衡律
        //（autonomyConstitution.ts）把凭据代输拦截显式委托 riskGate 独立管辖，但 policy
        // 执行面此前直通 system.typeText 零拦截（system 层无凭据兜底）—— 兄弟不对称
        // 封堵。judgeTypeFace 同律：凭据风险词 / 敏感焦点 / 超长 ⇒ 不派发（凭据不由
        // Agent 代劳，审批令牌也买不通）。type 判定核无危险律 —— 危险词语义归宪法
        // 管辖（requiresApproval 升级在 execute 之前），故此闸不重复宪法立法，benign
        // 短文本逐字节放行。
        const fieldGuard = (focused) => async () => {
            assertQueuedSemantic();
            const id = await deps.nativeText.guard(focused);
            assertQueuedSemantic();
            return id;
        };
        if (field && (!a.target || payload.clearFirst !== false || payload.grounding !== 'native-edit' ||
            !hostStructureSurface() || !system.uiaValueVerificationAvailable())) {
            return noWorldAction('无法证实受保护输入能力');
        }
        const typeGate = assertActionAllowed('type_text', { text });
        if (!typeGate.allowed) {
            return noWorldAction(`凭据/超长输入安全闸拦截（${typeGate.reason}）：type 动作不派发 —— 凭据类输入不由 Agent 代劳` +
                '（与手工 typeText / 宏步 ΠΑΝ-56 同律），须人工亲自输入。');
        }
        let fp = focusSrc.predicted();
        let focusNote = '';
        let guardTarget;
        // 显式 target 必须先聚焦并证实可编辑，不能把文本送进旧焦点框。
        if (a.target) {
            const target = a.target;
            const tcx = finiteOrNull(target.center?.x);
            const tcy = finiteOrNull(target.center?.y);
            if (tcx === null || tcy === null) {
                return noWorldAction('type 目标缺席中心坐标，不动作（绝不写入未知焦点框）');
            }
            const size = await actionSize();
            const dims = coordDims(deps.lastSnapshotRef?.current ?? null, size);
            if (dims.w <= 0 || dims.h <= 0)
                return noWorldAction('type 目标坐标系不可证，不写入未知焦点框');
            const nx = clamp01(tcx / dims.w);
            const ny = clamp01(tcy / dims.h);
            if (disabledAt(nx, ny, size))
                return noWorldAction(disabledNote);
            guardTarget = () => {
                checkQueuedLanding(nx, ny, size);
                return field ? fieldGuard(true)() : assertQueuedSemantic();
            };
            const pixel = normalizedToPixel(nx, ny, size);
            const targetRect = (() => {
                const b = target.bbox;
                if (!b || ![b.x0, b.y0, b.x1, b.y1].every(value => typeof value === 'number' && Number.isFinite(value)))
                    return null;
                const x0 = clamp01(b.x0 / dims.w);
                const y0 = clamp01(b.y0 / dims.h);
                const x1 = clamp01(b.x1 / dims.w);
                const y1 = clamp01(b.y1 / dims.h);
                return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
            })();
            const observeFocus = async () => {
                if (!hostStructureSurface() || !deps.focusedElementRect)
                    return null;
                try {
                    return await observeDuringTask('focus', () => deps.focusedElementRect());
                }
                catch {
                    return null;
                }
            };
            const focusContainsTarget = (focus) => {
                const r = focus?.available === true ? focus.rect : undefined;
                if (!r || ![r.x, r.y, r.width, r.height].every(Number.isFinite) ||
                    r.x < 0 || r.y < 0 || r.x > 1 || r.y > 1 || r.width <= 0 || r.height <= 0)
                    return false;
                return nx >= r.x && nx <= Math.min(1, r.x + r.width) &&
                    ny >= r.y && ny <= Math.min(1, r.y + r.height);
            };
            const focusMatchesTarget = (focus) => {
                if (!focusContainsTarget(focus))
                    return false;
                const controlType = focus?.control_type;
                if (field && !/^edit(?:control)?$/i.test(controlType ?? ''))
                    return false;
                if (!field && (typeof controlType !== 'string' || !/document/i.test(controlType)))
                    return true;
                const r = focus?.available === true ? focus.rect : undefined;
                if (!r || targetRect === null)
                    return false;
                const overlapWidth = Math.max(0, Math.min(r.x + r.width, targetRect.x + targetRect.width) - Math.max(r.x, targetRect.x));
                const overlapHeight = Math.max(0, Math.min(r.y + r.height, targetRect.y + targetRect.height) - Math.max(r.y, targetRect.y));
                const intersection = overlapWidth * overlapHeight;
                const union = r.width * r.height + targetRect.width * targetRect.height - intersection;
                return union > 0 && intersection / union >= 0.8;
            };
            const editableControlType = (value) => typeof value === 'string' && /edit|document|input|search/i.test(value);
            if (!deps.focusedElementRect) {
                return noWorldAction('type 目标独立焦点观察缺席，拒写（预测登记不得自证聚焦）');
            }
            const initialFocus = await observeFocus();
            const focused = focusMatchesTarget(initialFocus) && editableControlType(initialFocus?.control_type);
            if (!focused) {
                const pre = await precheckClick(nx, ny);
                if (pre.blocked)
                    return noWorldAction(`type 目标聚焦预检否决：${pre.note}`);
                const freshnessFailure = await dispatchFreshnessFailure(size, [{ nx, ny }]);
                if (freshnessFailure !== null)
                    return noWorldAction(freshnessFailure);
                await clickAt({ nx, ny, px: pixel.x, py: pixel.y }, 'left', 1, undefined, size, field ? fieldGuard(false) : assertQueuedSemantic, 'autonomy:type-focus-click');
                physicalDispatches++;
                dispatchBaseline = await sampleFreshness();
                focusSrc.set(nx, ny, sensitiveLandingOf(target.label));
                lastClickIdentity = null;
                lastClickSpecSignature = null;
                lastClickObservationDigest = null;
                lastClickLanding = { x: nx, y: ny };
            }
            let confirmed = await observeFocus();
            for (let retry = 0; retry < 2 && !focusMatchesTarget(confirmed); retry++) {
                await sleep(T.steadyPollMs);
                confirmed = await observeFocus();
            }
            if (!focusMatchesTarget(confirmed)) {
                return noWorldAction('type 目标聚焦未获独立 UIA 焦点矩形证实，拒写（防止落入其他输入框）');
            }
            let hit = null;
            if (hostStructureSurface()) {
                try {
                    hit = (await observeDuringTask('hit-test', async () => probe?.hitTestPoint?.(nx, ny))) ?? null;
                }
                catch { /* 不可证 */ }
            }
            if (hit?.available === true && hit.enabled === false) {
                return noWorldAction('type 目标已禁用，未清空或键入文本');
            }
            const editableType = editableControlType(confirmed?.control_type) ||
                (hit?.available === true && editableControlType(hit.controlType));
            let cursor = null;
            if (!editableType && hostStructureSurface()) {
                try {
                    cursor = await observeDuringTask('cursor', async () => probe?.cursorKind?.()) ?? null;
                }
                catch { /* 不可证 */ }
            }
            if (!editableType && cursor?.toLowerCase() !== 'ibeam') {
                return noWorldAction('type 目标输入框可编辑性未获结构探针/光标证实，拒写（防止落入其他控件）');
            }
            const focusedGate = assertActionAllowed('type_text', { text });
            if (!focusedGate.allowed) {
                return noWorldAction(`目标聚焦后凭据闸拦截（${focusedGate.reason}）：type 动作不派发`);
            }
            fp = { x: nx, y: ny, extrapolated: false };
            focusNote = `；已${focused ? '确认' : '聚焦并确认'}目标输入框「${typeof target.label === 'string' ? target.label : ''}」`;
        }
        // 无显式目标的历史动作仍消费当前焦点；回填只服务 ROI 判决，不伪造聚焦。
        if (!a.target && fp.x < 0) {
            // ΝΩ-13：候选落点 —— 最近 click 派发落点优先，缺席时退动作自带坐标
            //（target.center 快照像素域 → 归一化；坐标域未知 ⇒ 无候选，诚实跳过）
            let cand = null;
            if (lastClickLanding) {
                cand = { x: clamp01(lastClickLanding.x), y: clamp01(lastClickLanding.y) };
            }
            else {
                const tcx = finiteOrNull(a.target?.center?.x);
                const tcy = finiteOrNull(a.target?.center?.y);
                const rs = deps.lastSnapshotRef?.current ?? null;
                const { w, h } = coordDims(rs, { width: 0, height: 0 });
                if (tcx !== null && tcy !== null && w > 0 && h > 0)
                    cand = { x: clamp01(tcx / w), y: clamp01(tcy / h) };
            }
            if (cand && hostStructureSurface() && probe && typeof probe.hitTestPoint === 'function') {
                let ht = null;
                try {
                    const { x, y } = cand;
                    ht = await observeDuringTask('hit-test', () => probe.hitTestPoint(x, y));
                }
                catch {
                    ht = null;
                }
                // 证实闸：结构层查询真实可用且落点可归到 UI 元素（'unavailable' = 查询
                // 落空 ⇒ 键入作用点存疑，诚实降级全屏）
                if (ht && ht.available === true && ht.classification !== 'unavailable') {
                    fp = { x: cand.x, y: cand.y, extrapolated: false };
                    focusNote = `；ROI 焦点经 hitTest 回填 (${cand.x.toFixed(3)}, ${cand.y.toFixed(3)})`;
                }
            }
        }
        const dims = worldDims();
        const roi = fp.x >= 0 && fp.y >= 0
            ? { x: clamp01(fp.x), y: clamp01(fp.y), r: roiRadiusNorm(dims.w, dims.h) }
            : null;
        const clearFirst = payload.clearFirst === true ||
            (a.target !== undefined && payload.clearFirst !== false);
        let verifyValue = false;
        try {
            verifyValue = hostStructureSurface() && typeof system.uiaValueVerificationAvailable === 'function' && system.uiaValueVerificationAvailable();
        }
        catch { /* 能力不可判 */ }
        const uiaValueMatched = (receipt) => {
            if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
                return false;
            const match = receipt.value_match;
            if (!match || typeof match !== 'object' || Array.isArray(match))
                return false;
            const row = match;
            return row.available === true && row.matched === true;
        };
        const latestSpec = readSpecResult();
        const typeEvidence = typeCriteriaEvidence(latestSpec === null ? criteria : buildCriteriaPairs(latestSpec.successCriteria), text);
        // 显式 TYPE 判据不凭预测焦点自证可写：独立观察在场时必须先证实当前焦点可编辑。
        if (!a.target && typeEvidence.length > 0 && deps.focusedElementRect) {
            const focus = await observeFocusedElement();
            if (!isEditableFocus(focus)) {
                return noWorldAction('显式 TYPE 判据要求当前焦点为可编辑控件；列表项、未知或不可读焦点拒写');
            }
        }
        let typedReceipt;
        const result = await dispatchVerified(`键入 ${text.length} 字符${focusNote}`, roi, {
            scroll: false,
            landings: a.target && roi ? [{ nx: roi.x, ny: roi.y }] : [],
            lifecycle: { actionKey: 'autonomy:type', tool: 'type_text' },
            dispatch: async (boundary) => {
                const surface = await ensureActionSurface(payload.surface);
                const guard = guardTarget || boundary || commitRuntime
                    ? guardWithLifecycleBoundary(guardTarget ?? assertQueuedSemantic, boundary) : undefined;
                if (field && (!verifyValue || !hostStructureSurface()))
                    throw new Error('Field verification unavailable');
                const editArgs = field?.anchor ? [field.token, field.anchor] : field ? [field.token] : [];
                typedReceipt = await system.typeText(text, clearFirst, surface ?? undefined, guard, surface === null || surface.startsWith('host:')
                    ? (deps.activeTargetWindowId?.() ?? deps.targetWindowId)
                    : undefined, verifyValue, ...editArgs);
                if (field)
                    deps.nativeText.acknowledge(uiaValueMatched(typedReceipt) &&
                        typedReceipt?.typed_chars === [...text].length);
                return typedReceipt;
            },
            semanticSuccess: uiaValueMatched,
            semanticNote: 'UIA 焦点值复核命中',
        });
        if (physicalDispatches > 0 && uiaValueMatched(typedReceipt) && typeEvidence.length > 0) {
            const merged = [...(result.criteriaEvidence ?? [])];
            const seen = new Set(merged.map(item => `${item.index}:${item.status}`));
            for (const evidence of typeEvidence) {
                const key = `${evidence.index}:${evidence.status}`;
                if (seen.has(key))
                    continue;
                seen.add(key);
                merged.push(evidence);
            }
            result.criteriaEvidence = merged;
        }
        return result;
    };
    /** ΑΩ-R12：scroll 处理器 —— 公共管线（方向白名单 + 缺省行数与 scrollPage 工具同律） */
    const handleScroll = async (payload) => {
        const raw = typeof payload.direction === 'string' ? payload.direction : 'down';
        const dirMap = {
            up: 'up', down: 'down', left: 'left', right: 'right',
        };
        const dir = dirMap[raw];
        if (!dir)
            return { outcome: 'no_effect', note: `scroll 方向非法（${raw}），不动作` };
        const amount = typeof payload.amount === 'number' && Number.isFinite(payload.amount) && payload.amount >= 1
            ? payload.amount
            : DEFAULT_SCROLL_AMOUNT;
        const normalizeScrollOcrText = (value) => typeof value === 'string' ? value.toLowerCase().replace(/\s+/g, ' ').trim() : '';
        const beforeLabels = new Set(normalizeScrollOcrText(deps.lastSnapshotRef?.current?.textDigest)
            .split(/\s+/)
            .filter(label => label.length >= 2));
        // W1-1（A5）：滚动稳态 = 哈希稳 且 内容不再平移（motionEstimator 行位移判决）
        const result = await dispatchVerified(`滚动 ${dir} ${amount} 行`, null, {
            scroll: true,
            lifecycle: { actionKey: `autonomy:scroll:${dir}:${amount}`, tool: 'scroll_page' },
            dispatch: async (boundary) => {
                const surface = await ensureActionSurface(payload.surface);
                const guard = guardWithLifecycleBoundary(assertQueuedSemantic, boundary);
                await system.scroll(dir, amount, surface ?? undefined, guard);
            },
            semanticSuccess: async () => {
                if (beforeLabels.size === 0)
                    return false;
                try {
                    const after = await captureCurrent();
                    const words = await readWords(after);
                    const afterLabels = new Set(words.map(word => normalizeScrollOcrText(word?.label))
                        .flatMap(label => label.split(/\s+/))
                        .filter(label => label.length >= 2));
                    let added = 0;
                    let removed = 0;
                    for (const label of afterLabels)
                        if (!beforeLabels.has(label))
                            added++;
                    for (const label of beforeLabels)
                        if (!afterLabels.has(label))
                            removed++;
                    return added > 0 && removed > 0;
                }
                catch {
                    return false;
                }
            },
            semanticNote: '滚动后 OCR 内容集合真实增减',
        });
        const criterion = payload.criterion;
        if (result.outcome === 'progress' && physicalDispatches > 0 && typeof criterion === 'string') {
            const evidence = scrollCriteriaEvidence(buildCriteriaPairs(spec.successCriteria), dir, amount)
                .filter(item => spec.successCriteria[item.index] === criterion);
            if (evidence.length > 0) {
                const merged = [...(result.criteriaEvidence ?? [])];
                const seen = new Set(merged.map(item => `${item.index}:${item.status}`));
                for (const item of evidence) {
                    const key = `${item.index}:${item.status}`;
                    if (seen.has(key))
                        continue;
                    seen.add(key);
                    merged.push(item);
                }
                result.criteriaEvidence = merged;
            }
        }
        return result;
    };
    const holdError = (message, inputHold) => ({
        outcome: 'error', note: message, verification: bareVerification(),
        ...(inputHold !== undefined ? { inputHold } : {}),
    });
    const holdTtl = (payload) => {
        const value = payload.ttl_ms ?? 30000;
        return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 120000
            ? value : null;
    };
    const durableInputHolds = deps.actionSpineInputHoldLifecycle === true;
    const durableInputHoldConfigInvalid = durableInputHolds
        && (deps.actionSpineLifecycle !== true || deps.actionSpineLifecycleDurable !== true);
    const inputHoldAnchor = (input) => durableInputHoldAnchor(input).input_hold;
    const inputHoldNow = () => deps.now?.() ?? Date.now();
    const releaseDurableHold = async (identifier, reason) => {
        const prepared = await prepareDurableInputHoldRelease(identifier, () => inputHolds.getInputHolds(), inputHoldNow());
        if (!prepared.ok) {
            return { ok: false, state: 'release-unknown', physicalReleased: false, error: prepared.error };
        }
        let result;
        try {
            result = await inputHolds.releaseHold(prepared.holdId);
        }
        catch {
            return {
                ok: false, state: 'release-unknown', physicalReleased: false,
                binding: prepared.binding, holdId: prepared.holdId, error: 'release-unknown',
            };
        }
        const completed = completeDurableInputHoldRelease(prepared.binding, prepared.holdId, result.released, result.reason ?? reason, inputHoldNow());
        if (!completed.ok || !result.released) {
            return {
                ok: false,
                state: completed.error === 'release-failed' ? 'release-failed' : 'release-unknown',
                physicalReleased: result.released,
                binding: prepared.binding,
                holdId: prepared.holdId,
                error: completed.error ?? 'release-failed',
            };
        }
        ownedHoldIds.delete(prepared.holdId);
        return { ok: true, state: 'released', physicalReleased: true, binding: prepared.binding, holdId: prepared.holdId };
    };
    const handleInputHold = async (kind, payload) => {
        if (kind === 'hold_key') {
            const key = payload.key;
            const ttl = holdTtl(payload);
            if (typeof key !== 'string' || key.trim() === '' || key.length > 64 || ttl === null) {
                return holdError('hold_key 需要非空 key（最多 64 字符）与整数 ttl_ms（1..120000）');
            }
            await prepareDecisionForDispatch(activeSurface);
            await prepareCommitForDispatch(activeSurface);
            requireDispatchTime();
            if (!durableInputHolds) {
                await prepareEodaForDispatch(activeSurface);
                requireDispatchTime();
                commitRuntime?.markDispatchAttempted();
                decisionRuntime?.markDispatchAttempted();
                eodaDispatchAttempted = true;
                const result = await inputHolds.holdKey(key, ttl);
                if (!result.held || typeof result.hold_id !== 'string' || result.hold_id === '') {
                    return holdError(`hold_key 未获得输入租约：${JSON.stringify(result)}`);
                }
                ownedHoldIds.add(result.hold_id);
                physicalDispatches++;
                commitRuntime?.markDispatched();
                decisionRuntime?.markDispatched();
                eodaBoundaryMarked = true;
                return { outcome: 'progress', note: `保持按键 ${key}：${result.hold_id}`, verification: bareVerification() };
            }
            if (durableInputHoldConfigInvalid)
                return holdError('durable input holds 需要 actionSpineLifecycle 与 actionSpineLifecycleDurable 同时开启');
            const prepared = prepareDurableInputHoldAcquire('key', key, ttl, inputHoldNow());
            if (!prepared.ok) {
                return holdError('hold_key durable intent 写入失败；未尝试物理获取', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind: 'key', state: 'idle',
                    disposition: 'none', reasonCode: 'durable-intent-failed',
                }));
            }
            let result;
            await prepareEodaForDispatch(activeSurface);
            requireDispatchTime();
            commitRuntime?.markDispatchAttempted();
            decisionRuntime?.markDispatchAttempted();
            eodaDispatchAttempted = true;
            try {
                result = await inputHolds.holdKey(key, ttl);
            }
            catch {
                return holdError('hold_key 物理获取状态未知；禁止盲目重试', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind: 'key', state: 'acquire-unknown',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'acquire-unknown',
                }));
            }
            if (!result.held || typeof result.hold_id !== 'string' || result.hold_id === '') {
                return holdError('hold_key 未确认获得输入租约；禁止盲目重试', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind: 'key', state: 'acquire-unknown',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'acquire-unknown',
                }));
            }
            ownedHoldIds.add(result.hold_id);
            physicalDispatches++;
            commitRuntime?.markDispatched();
            decisionRuntime?.markDispatched();
            eodaBoundaryMarked = true;
            const completed = completeDurableInputHoldAcquire(prepared.binding, result.hold_id, inputHoldNow());
            if (!completed.ok) {
                return holdError('hold_key 已物理获取但 durable acquired 回执缺失；不要重复获取', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: completed.holdRef, kind: 'key', state: 'acquire-unknown',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'durable-acquired-failed',
                }));
            }
            return {
                outcome: 'progress', note: `保持按键租约 ${completed.holdRef}`, verification: bareVerification(),
                inputHold: inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: completed.holdRef, kind: 'key', state: 'held',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'release-required',
                }),
            };
        }
        if (kind === 'hold_mouse') {
            const button = payload.button ?? 'left';
            const ttl = holdTtl(payload);
            if ((button !== 'left' && button !== 'right' && button !== 'middle') || ttl === null) {
                return holdError('hold_mouse 需要 left/right/middle 与整数 ttl_ms（1..120000）');
            }
            await prepareDecisionForDispatch(activeSurface);
            await prepareCommitForDispatch(activeSurface);
            requireDispatchTime();
            if (!durableInputHolds) {
                await prepareEodaForDispatch(activeSurface);
                requireDispatchTime();
                commitRuntime?.markDispatchAttempted();
                decisionRuntime?.markDispatchAttempted();
                eodaDispatchAttempted = true;
                const result = await inputHolds.holdMouse(button, ttl);
                if (!result.held || typeof result.hold_id !== 'string' || result.hold_id === '') {
                    return holdError(`hold_mouse 未获得输入租约：${JSON.stringify(result)}`);
                }
                ownedHoldIds.add(result.hold_id);
                physicalDispatches++;
                commitRuntime?.markDispatched();
                decisionRuntime?.markDispatched();
                eodaBoundaryMarked = true;
                return { outcome: 'progress', note: `保持鼠标 ${button}：${result.hold_id}`, verification: bareVerification() };
            }
            if (durableInputHoldConfigInvalid)
                return holdError('durable input holds 需要 actionSpineLifecycle 与 actionSpineLifecycleDurable 同时开启');
            const prepared = prepareDurableInputHoldAcquire('mouse', button, ttl, inputHoldNow());
            if (!prepared.ok) {
                return holdError('hold_mouse durable intent 写入失败；未尝试物理获取', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind: 'mouse', state: 'idle',
                    disposition: 'none', reasonCode: 'durable-intent-failed',
                }));
            }
            let result;
            await prepareEodaForDispatch(activeSurface);
            requireDispatchTime();
            commitRuntime?.markDispatchAttempted();
            decisionRuntime?.markDispatchAttempted();
            eodaDispatchAttempted = true;
            try {
                result = await inputHolds.holdMouse(button, ttl);
            }
            catch {
                return holdError('hold_mouse 物理获取状态未知；禁止盲目重试', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind: 'mouse', state: 'acquire-unknown',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'acquire-unknown',
                }));
            }
            if (!result.held || typeof result.hold_id !== 'string' || result.hold_id === '') {
                return holdError('hold_mouse 未确认获得输入租约；禁止盲目重试', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, kind: 'mouse', state: 'acquire-unknown',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'acquire-unknown',
                }));
            }
            ownedHoldIds.add(result.hold_id);
            physicalDispatches++;
            commitRuntime?.markDispatched();
            decisionRuntime?.markDispatched();
            eodaBoundaryMarked = true;
            const completed = completeDurableInputHoldAcquire(prepared.binding, result.hold_id, inputHoldNow());
            if (!completed.ok) {
                return holdError('hold_mouse 已物理获取但 durable acquired 回执缺失；不要重复获取', inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: completed.holdRef, kind: 'mouse', state: 'acquire-unknown',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'inspect-input-holds', reasonCode: 'durable-acquired-failed',
                }));
            }
            return {
                outcome: 'progress', note: `保持鼠标租约 ${completed.holdRef}`, verification: bareVerification(),
                inputHold: inputHoldAnchor({
                    holdLifecycleId: prepared.binding.holdLifecycleId, holdRef: completed.holdRef, kind: 'mouse', state: 'held',
                    ttlMs: ttl, expiresAt: prepared.binding.expiresAt, disposition: 'release-required',
                }),
            };
        }
        if (kind === 'release_hold') {
            const holdId = payload.hold_id;
            if (typeof holdId !== 'string' || holdId.trim() === '' || holdId.length > 128) {
                return holdError('release_hold 需要非空 hold_id（最多 128 字符）');
            }
            await prepareDecisionForDispatch(activeSurface);
            await prepareCommitForDispatch(activeSurface);
            if (!durableInputHolds) {
                await prepareEodaForDispatch(activeSurface);
                commitRuntime?.markDispatchAttempted();
                decisionRuntime?.markDispatchAttempted();
                eodaDispatchAttempted = true;
                const result = await inputHolds.releaseHold(holdId);
                if (!result.released)
                    return holdError(`release_hold 未释放：${JSON.stringify(result)}`);
                ownedHoldIds.delete(holdId);
                physicalDispatches++;
                commitRuntime?.markDispatched();
                decisionRuntime?.markDispatched();
                eodaBoundaryMarked = true;
                return { outcome: 'progress', note: `释放输入租约：${holdId}`, verification: bareVerification() };
            }
            if (durableInputHoldConfigInvalid)
                return holdError('durable input holds 需要 actionSpineLifecycle 与 actionSpineLifecycleDurable 同时开启');
            await prepareEodaForDispatch(activeSurface);
            commitRuntime?.markDispatchAttempted();
            decisionRuntime?.markDispatchAttempted();
            eodaDispatchAttempted = true;
            const released = await releaseDurableHold(holdId, 'explicit');
            if (released.physicalReleased) {
                physicalDispatches++;
                commitRuntime?.markDispatched();
                decisionRuntime?.markDispatched();
                eodaBoundaryMarked = true;
            }
            if (!released.ok) {
                return holdError(`release_hold 未确认释放：${released.error ?? 'release-unknown'}`, released.binding !== undefined
                    ? inputHoldAnchor({
                        holdLifecycleId: released.binding.holdLifecycleId, holdRef: released.binding.holdRef, kind: released.binding.kind,
                        state: released.state, disposition: released.state === 'release-failed' ? 'human-review-required' : 'inspect-input-holds',
                        reasonCode: released.state,
                    })
                    : undefined);
            }
            return {
                outcome: 'progress', note: `释放输入租约 ${released.binding?.holdRef ?? 'unknown'}`, verification: bareVerification(),
                inputHold: inputHoldAnchor({
                    holdLifecycleId: released.binding?.holdLifecycleId, holdRef: released.binding?.holdRef, kind: released.binding?.kind,
                    state: 'released', disposition: 'none', reasonCode: 'released',
                }),
            };
        }
        if (kind === 'release_all_holds') {
            const reason = payload.reason ?? 'explicit';
            if (typeof reason !== 'string' || reason.trim() === '' || reason.length > 64) {
                return holdError('release_all_holds 的 reason 需要非空字符串（最多 64 字符）');
            }
            await prepareDecisionForDispatch(activeSurface);
            await prepareCommitForDispatch(activeSurface);
            if (!durableInputHolds) {
                await prepareEodaForDispatch(activeSurface);
                commitRuntime?.markDispatchAttempted();
                decisionRuntime?.markDispatchAttempted();
                eodaDispatchAttempted = true;
                const result = await inputHolds.releaseAllHolds(reason);
                ownedHoldIds.clear();
                physicalDispatches++;
                commitRuntime?.markDispatched();
                decisionRuntime?.markDispatched();
                eodaBoundaryMarked = true;
                return {
                    outcome: 'progress',
                    note: `释放全部输入租约 ${result.released} 个：${result.hold_ids.join(', ') || '无'}`,
                    verification: bareVerification(),
                };
            }
            if (durableInputHoldConfigInvalid)
                return holdError('durable input holds 需要 actionSpineLifecycle 与 actionSpineLifecycleDurable 同时开启');
            const prepared = prepareDurableInputHoldReleaseAll(reason, inputHoldNow());
            if (!prepared.ok)
                return holdError('release_all_holds durable intent 写入失败；未尝试物理释放');
            let result;
            await prepareEodaForDispatch(activeSurface);
            commitRuntime?.markDispatchAttempted();
            decisionRuntime?.markDispatchAttempted();
            eodaDispatchAttempted = true;
            try {
                result = await inputHolds.releaseAllHolds(reason);
            }
            catch {
                return holdError('release_all_holds 物理释放状态未知；不要假定已全部释放', inputHoldAnchor({
                    holdLifecycleId: prepared.holdLifecycleId, state: 'release-all-unknown',
                    disposition: 'inspect-input-holds', reasonCode: 'release-all-unknown',
                }));
            }
            physicalDispatches++;
            commitRuntime?.markDispatched();
            decisionRuntime?.markDispatched();
            eodaBoundaryMarked = true;
            const completed = completeDurableInputHoldReleaseAll(prepared.holdLifecycleId, result.released, prepared.reasonCode, inputHoldNow());
            if (!completed.ok) {
                return holdError('release_all_holds 已返回但 durable terminal 回执缺失；不要假定已闭合', inputHoldAnchor({
                    holdLifecycleId: prepared.holdLifecycleId, state: 'release-all-unknown',
                    disposition: 'inspect-input-holds', reasonCode: 'release-all-unknown',
                }));
            }
            ownedHoldIds.clear();
            return {
                outcome: 'progress', note: `释放全部输入租约 ${result.released} 个`, verification: bareVerification(),
                inputHold: inputHoldAnchor({
                    holdLifecycleId: prepared.holdLifecycleId, state: 'released', disposition: 'none', reasonCode: prepared.reasonCode,
                }),
            };
        }
        if (kind === 'input_holds') {
            return noWorldAction(`输入保持状态：${JSON.stringify(await observeDuringTask('held-inputs', () => inputHolds.getInputHolds()))}`);
        }
        return noWorldAction(`输入保持审计：${JSON.stringify(await observeDuringTask('hold-audit', () => inputHolds.getInputHoldAudit()))}`);
    };
    /** ΑΩ-R12：hotkey 处理器 —— 公共管线（keys 过滤后非空才派发） */
    const handleHotkey = async (payload) => {
        const keys = Array.isArray(payload.keys)
            ? payload.keys.filter((k) => typeof k === 'string' && k.trim() !== '')
            : [];
        if (keys.length === 0) {
            return { outcome: 'no_effect', note: 'hotkey 动作 payload.keys 缺席，不动作' };
        }
        // Δ 纪元（凭据孪生律补全）：policy hotkey 与宏步（gateMacroStepFor）/ 手工
        // pressHotkey / 重放（replayOneTraced ΠΑΝ-12/13）同过一道闸门 —— 此前直通
        // system.pressHotkey 零拦截：敏感焦点上 ctrl+v 把剪贴板粘进凭据框（② 键盘
        // 孪生闸）、危险上下文 enter 激活确认（③）在 policy 面复活。黑名单 ① 事实源
        // 仍是 system.pressHotkey P1-3（缺省 cfg 不携带 hotkeyBlacklist，与宏步同律）。
        // 危险上下文通常先被环级宪法文本扫描拦截 —— 本闸是同一事实源的兜底。
        const gateConfig = typeof deps.hotkeyBlacklistCsv === 'string'
            ? { hotkeyBlacklist: deps.hotkeyBlacklistCsv }
            : undefined;
        const rejectHotkey = (candidateKeys, reason) => {
            const decision = assertActionAllowed('press_hotkey', {
                keys: [...candidateKeys],
                context_description: payload.context_description,
            }, gateConfig);
            if (!decision.allowed) {
                throw new HeldHotkeyRejected(`热键安全闸拦截（${reason ?? decision.reason}）：hotkey 动作不派发 —— 凭据粘贴/危险上下文热键不由 Agent 代劳` +
                    '（与手工 pressHotkey / 宏步 / 重放 ΠΑΝ-12/13 同律），须人工亲自操作。');
            }
        };
        rejectHotkey(keys);
        if (deps.inputHolds) {
            let effectiveKeys;
            try {
                const holds = await observeDuringTask('held-inputs', () => deps.inputHolds.getInputHolds());
                effectiveKeys = [...new Set([...keys, ...holds.filter(hold => hold.kind === 'key').map(hold => hold.target)])];
            }
            catch (err) {
                return noWorldAction(`输入保持状态不可读，热键按 fail-closed 拒绝派发：${errText(err)}`);
            }
            rejectHotkey(effectiveKeys);
        }
        const dispatchGuard = async (effectiveKeys) => {
            rejectHotkey(effectiveKeys);
        };
        const latestSpec = readSpecResult();
        const hotkeyEvidence = hotkeyCriteriaEvidence(latestSpec === null ? criteria : buildCriteriaPairs(latestSpec.successCriteria), keys);
        const isF2 = keys.length === 1 && keys[0]?.toLowerCase() === 'f2';
        const f2SettleAllowed = isF2 && hostStructureSurface();
        const f2FocusVerification = f2SettleAllowed && typeof deps.focusedElementRect === 'function';
        let f2Confirmed = false;
        let f2Note = '';
        const result = await dispatchVerified(`按键 ${keys.join('+')}`, null, {
            scroll: false,
            lifecycle: { actionKey: 'autonomy:hotkey', tool: 'press_hotkey' },
            ...(f2SettleAllowed ? {
                preDispatch: async () => { await observeFocusedElement(); },
                postDispatch: async () => {
                    const settled = await settleF2Rename();
                    f2Confirmed = settled.confirmed;
                    f2Note = settled.note;
                },
            } : {}),
            semanticSuccess: () => f2FocusVerification ? f2Confirmed : hotkeyEvidence.length > 0,
            semanticNote: f2FocusVerification ? 'UIA 焦点已进入编辑态' : '快捷键判据精确命中',
            dispatch: async (boundary) => {
                const surface = await ensureActionSurface(payload.surface);
                const guarded = boundary || commitRuntime
                    ? async (effectiveKeys) => {
                        if (commitRuntime?.covered)
                            await checkQueuedFrame();
                        await dispatchGuard(effectiveKeys);
                        assertQueuedSemantic();
                        checkDispatchBoundary(boundary);
                        if (!boundary)
                            commitRuntime?.markDispatched();
                    }
                    : dispatchGuard;
                if (deps.pressHotkey)
                    await deps.pressHotkey(keys, guarded, surface ?? undefined);
                else
                    await system.pressHotkey(keys, surface ?? undefined, guarded);
            },
        });
        if (f2FocusVerification && !f2Confirmed) {
            result.outcome = 'no_effect';
            result.note = clipNote([result.note, f2Note || 'F2 后未进入编辑态'].filter(value => typeof value === 'string' && value !== '').join('；'));
        }
        else if (f2Note !== '') {
            result.note = clipNote([result.note, f2Note].filter(value => typeof value === 'string' && value !== '').join('；'));
        }
        if (result.outcome === 'progress' && physicalDispatches > 0 && hotkeyEvidence.length > 0) {
            const merged = [...(result.criteriaEvidence ?? [])];
            const seen = new Set(merged.map(item => `${item.index}:${item.status}`));
            for (const evidence of hotkeyEvidence) {
                const key = `${evidence.index}:${evidence.status}`;
                if (seen.has(key))
                    continue;
                seen.add(key);
                merged.push(evidence);
            }
            result.criteriaEvidence = merged;
        }
        return result;
    };
    /**
     * ΑΩ-R12：drag 处理器 —— 拖拽动作落地（词汇表在册、执行面此前 default 空转）。
     * 起点 = target.center、终点 = payload.end {x,y}（与 target.center 同一快照像素
     * 坐标域），换算链与 click 同律（归一化 → 屏幕像素）；派发经 RuntimeDeps.drag
     * 注入端口（autonomy 器官本体不碰 system.dragMouse —— 经 deps 注入破环，接线
     * 层 buildAutonomyStack 注入适配）。端口缺席/坐标缺席 ⇒ 防御式降级 no_effect +
     * 诚实注记（绝不凭空移动鼠标）；端口报失败 ⇒ error（诚实归因，与 click 派发
     * 异常同律）。派发成功 ⇒ 公共验证管线（稳态门 + 三区判决），ROI 锚定终点
     *（被抓取物运动的目的地），落点登记于终点（下次焦点短路的证据源）。
     */
    const handleDrag = async (a, payload) => {
        const dragPort = deps.drag;
        if (!deps.surfaceDirector && typeof dragPort !== 'function') {
            return noWorldAction('drag：拖拽端口未注入（deps.drag 缺席），不动作');
        }
        const target = a.target;
        const scx = finiteOrNull(target?.center?.x);
        const scy = finiteOrNull(target?.center?.y);
        if (scx === null || scy === null) {
            return noWorldAction('drag：拖拽起点缺席（target.center），不动作');
        }
        const end = payload.end;
        const ecx = finiteOrNull(end?.x);
        const ecy = finiteOrNull(end?.y);
        if (ecx === null || ecy === null) {
            return noWorldAction('drag：拖拽终点缺席（payload.end），不动作');
        }
        const size = await actionSize();
        const refSnap = deps.lastSnapshotRef?.current ?? null;
        const { w, h } = coordDims(refSnap, size);
        const start = toScreenPoint(scx, scy, w, h, size);
        if (disabledAt(start.nx, start.ny, size))
            return noWorldAction(disabledNote);
        const finish = toScreenPoint(ecx, ecy, w, h, size);
        // Δ 纪元（敏感焦点标记）：拖拽终点同律标记（手工 dragMouse sensitiveEnd ——
        // 拖进密码框 ⇒ 后续 type/粘贴面热键被闸门拦截）。policy 动作单一 label 通道
        //（target.label），无独立目的地描述 —— 按在场自述判定，不臆造通道。
        const sensitiveEnd = sensitiveLandingOf(a.target?.label);
        return dispatchVerified(`拖拽像素 (${start.px}, ${start.py}) → (${finish.px}, ${finish.py})`, {
            x: finish.nx, y: finish.ny, r: roiRadiusNorm(w, h),
        }, {
            scroll: false,
            screenSize: size,
            landings: [start, finish],
            dispatch: async () => {
                await dragAt({ x: start.nx, y: start.ny }, { x: finish.nx, y: finish.ny }, { x: start.px, y: start.py }, { x: finish.px, y: finish.py }, size, undefined, async (guard) => {
                    if (!dragPort)
                        throw new Error('drag port is unavailable');
                    const res = await dragPort(start.px, start.py, finish.px, finish.py, size, guard);
                    if (!res || res.ok !== true) {
                        throw new Error(`drag 端口失败：${res && typeof res.error === 'string' && res.error !== '' ? res.error : '未知'}`);
                    }
                });
                focusSrc.set(finish.nx, finish.ny, sensitiveEnd); // 落点登记 —— 拖拽收梢于终点
                lastClickIdentity = null;
                lastClickSpecSignature = null;
                lastClickObservationDigest = null;
            },
        });
    };
    /**
     * ΝΩ-13（一修 · inspect 产物回流感知）：ROI 新词转为本地元素增量，保留旧快照的
     * 已裁决证据后送入 lastSnapshotRef，使下一步 policy.decide 可见。
     *
     * 证据律：旧 fusion/local 元素已结算，原样冻结；仅旧 vlm 单源与新 OCR 增量进入
     * composeSnapshot 仲裁。如此新 OCR 可与 VLM 单源融合一次，而不会把旧 fusion 再
     * 当作独立 VLM 证词，重复叠加 agreementBonus、漂移 bbox/center 或丢失双源来源。
     * 重铸按旧元素位置替换 vlm 单源结果，未匹配本地增量殿后；宽高/弹窗/焦点/场景/
     * 指纹/notes 原样透传，takenAt 刷新，degraded 追加 'inspect-merged'。去重在捕获图
     * 像素域按 ROI 半径比较，避免短边归一放大横向容差；同折叠标签且中心邻近的词
     * 已在当前感知代际账上 ⇒ 零增量零重铸。融合若保留 VLM 标签而隐藏 OCR 旁证，
     * 快照代际账仍记住该旁证位置；成功重铸时随快照传递，完整感知换代后不跨代压制。
     * 槽缺席/维度未知/任何异常 ⇒ 保持旧快照。
     */
    // 融合可能保留 VLM 标签而隐藏 OCR 旁证，故按当前感知代际记住已消费位置。
    // 弱引用以快照对象为键：无指纹仍幂等，完整感知换代后旧账自然失效。
    const inspectSeen = new WeakMap();
    const mergeInspectGain = (roiWords, captureDims) => {
        const slot = deps.lastSnapshotRef;
        const snap = slot?.current ?? null;
        if (!slot || !snap || roiWords.length === 0)
            return 0;
        if (!(snap.width > 0) || !(snap.height > 0))
            return 0;
        if (!(captureDims.width > 0) || !(captureDims.height > 0))
            return 0;
        try {
            // 标签折叠比较律（大小写 + 连续空白折叠单空格 + 去首尾空白）—— 与家族
            // 工具模块同律的本地实现：W9-1④a 源级契约钉死本文件不得引入折叠工具
            // 标识符（判据核对单一器官红线不因回流增量破例），故此处就地同律折叠。
            const foldLabel = (s) => typeof s === 'string' ? s.toLowerCase().replace(/\s+/g, ' ').trim() : '';
            const oldElems = (Array.isArray(snap.elements) ? snap.elements : [])
                .filter(el => el && typeof el === 'object');
            const seenFor = inspectSeen.get(snap) ?? new Map();
            // 去重几何与真实 ROI 同域：旧快照中心换算回捕获图像素后按半径比较。
            const toCaptureX = (x) => x / snap.width * captureDims.width;
            const toCaptureY = (y) => y / snap.height * captureDims.height;
            // 检视词（捕获图像素域）→ 快照像素域（perceive 的 makeDefaultReadWords 同律换算）
            const toSnapX = (v) => Math.round(clamp01(v / captureDims.width) * snap.width);
            const toSnapY = (v) => Math.round(clamp01(v / captureDims.height) * snap.height);
            const increments = [];
            const acceptedSeen = [];
            for (const wd of roiWords) {
                const folded = foldLabel(wd.label);
                if (folded === '')
                    continue;
                const cx = (wd.bbox.x0 + wd.bbox.x1) / 2;
                const cy = (wd.bbox.y0 + wd.bbox.y1) / 2;
                const near = (x, y) => Math.hypot(x - cx, y - cy) <= T.roiRadiusPx;
                const already = oldElems.some(el => {
                    if (!el || foldLabel(el.label) !== folded)
                        return false;
                    const ex = finiteOrNull(el.center?.x), ey = finiteOrNull(el.center?.y);
                    if (ex === null || ey === null)
                        return false;
                    return near(toCaptureX(ex), toCaptureY(ey));
                }) || (seenFor.get(folded) ?? []).some(p => near(p.x, p.y))
                    || acceptedSeen.some(p => p.key === folded && near(p.x, p.y));
                if (already)
                    continue;
                increments.push({
                    label: wd.label,
                    bbox: {
                        x0: toSnapX(wd.bbox.x0), y0: toSnapY(wd.bbox.y0),
                        x1: toSnapX(wd.bbox.x1), y1: toSnapY(wd.bbox.y1),
                    },
                    confidence: clamp01(wd.confidence),
                });
                acceptedSeen.push({ key: folded, x: cx, y: cy });
            }
            if (increments.length === 0)
                return 0;
            // 已裁决的 fusion/local 证据不再回流仲裁；只有尚未合议的 VLM 单源可消费
            // 新 OCR。否则旧 fusion 会作为新 VLM 证词被二次加权，置信复利且中心漂移。
            const vlmRound = oldElems
                .filter(el => el && el.source === 'vlm')
                .map(el => ({
                id: '', label: el.label, role: el.role, bbox: el.bbox,
                center: el.center, confidence: el.confidence, source: 'vlm',
            }));
            const digestBase = typeof snap.textDigest === 'string' ? snap.textDigest : '';
            const round = composeSnapshot({
                width: snap.width,
                height: snap.height,
                dhash: snap.dhash,
                ...(vlmRound.length > 0 ? { vlmElements: vlmRound } : {}),
                localElements: increments,
                // 最新检视词优先，避免旧摘要满额时把本轮信息截到 2000 字之外。
                ocrText: [...increments.map(i => i.label), digestBase].filter(s => s !== '').join(' '),
                popupNotes: Array.isArray(snap.popups) ? snap.popups : [],
                focusRegion: snap.focusedRegion ?? null,
                sceneLabel: typeof snap.sceneLabel === 'string' ? snap.sceneLabel : '',
                notes: Array.isArray(snap.notes) ? snap.notes : [],
                now: now(),
            });
            let roundIndex = 0;
            const elements = oldElems.map(el => el && el.source === 'vlm'
                ? round.elements[roundIndex++] ?? el
                : el);
            elements.push(...round.elements.slice(roundIndex));
            const carriedDegraded = (Array.isArray(snap.degraded) ? snap.degraded : [])
                .filter(d => d !== 'elements' && d !== 'ocr');
            const merged = {
                ...round,
                elements,
                degraded: [...new Set([...carriedDegraded, ...round.degraded, 'inspect-merged'])],
            };
            inheritDisabledGeometry(snap, merged);
            slot.current = merged;
            inspectSeen.set(merged, seenFor);
            for (const point of acceptedSeen) {
                const seen = seenFor.get(point.key) ?? [];
                seen.push({ x: point.x, y: point.y });
                seenFor.set(point.key, seen);
            }
            return increments.length;
        }
        catch {
            return 0; // 防御式：重铸任何意外 ⇒ 保持旧快照
        }
    };
    /**
     * ΑΩ-R12：inspect 处理器 —— 聚焦检视（策略引擎僵局切换 ④ 会发出；此前落入
     * default 分支空转 no_effect，反事实的 0.7 信息增益先验在生产路径虚高）。
     * 真「检视」而非伪放大：围绕检视点（target.center > payload.region 中心）以
     * W1 tuning 的 roiRadiusPx（缺省 128px）为半径开 ROI 窗做词级 OCR 读取，读到
     * 的词即信息增益（note 携带词摘要，clipNote 截断纪律沿用）。绝不移动鼠标
     * 绝不点击（零像素影响 —— 效果验证预期「无像素影响」照旧：观察性动作，结局
     * no_effect 如实记账）。OCR 端口（deps.readWords 注入位）缺席或读取失败 ⇒
     * 诚实降级 no_effect + 注记（绝不伪读）；检视点/坐标域缺席 ⇒ 同律不动作。
     * ΝΩ-13（一修）：读到的 ROI 新词另合成 LocalElement 增量重铸进感知快照槽
     *（mergeInspectGain —— 下一步 policy.decide 可见，0.7 信息增益先验兑现）。
     */
    const handleInspect = async (a, payload) => {
        const readWordsPort = deps.readWords;
        if (typeof readWordsPort !== 'function') {
            return noWorldAction('inspect：词级 OCR 端口未注入（deps.readWords 缺席），聚焦检视诚实降级，不伪读');
        }
        // 检视点解析：target.center 优先；缺席 ⇒ payload.region（策略引擎僵局切换
        // 的方言：快照 focusedRegion 或全屏兜底）的几何中心
        const target = a.target;
        const tcx = finiteOrNull(target?.center?.x);
        const tcy = finiteOrNull(target?.center?.y);
        const region = payload.region;
        let px = null;
        let py = null;
        if (tcx !== null && tcy !== null) {
            px = tcx;
            py = tcy;
        }
        else {
            const rx0 = finiteOrNull(region?.x0), ry0 = finiteOrNull(region?.y0);
            const rx1 = finiteOrNull(region?.x1), ry1 = finiteOrNull(region?.y1);
            if (rx0 !== null && ry0 !== null && rx1 !== null && ry1 !== null) {
                px = (rx0 + rx1) / 2;
                py = (ry0 + ry1) / 2;
            }
        }
        if (px === null || py === null) {
            return noWorldAction('inspect：检视点缺席（target.center 与 payload.region 均未给出），不动作');
        }
        const buf = await captureCurrent();
        const dims = await imageSize(buf);
        if (dims.width <= 0 || dims.height <= 0) {
            return noWorldAction('inspect：捕获图维度未知，聚焦检视降级，不动作');
        }
        // 检视点（快照坐标域）→ 捕获图像素域：与 click 同律的维度优先链（显式
        // 入参 > 感知快照 > 捕获图自身），再按捕获宽高换算开 ROI 窗
        const refSnap = deps.lastSnapshotRef?.current ?? null;
        const { w, h } = coordDims(refSnap, dims);
        if (w <= 0 || h <= 0) {
            return noWorldAction('inspect：快照坐标域未知，聚焦检视降级，不动作');
        }
        const r = T.roiRadiusPx; // W1 tuning 的 ROI 半径常量（与 A2 验证同一参数面）
        const cwx = clamp01(px / w) * dims.width;
        const cwy = clamp01(py / h) * dims.height;
        const win = {
            x0: Math.max(0, cwx - r), y0: Math.max(0, cwy - r),
            x1: Math.min(dims.width, cwx + r), y1: Math.min(dims.height, cwy + r),
        };
        const words = await observeDuringTask('inspect-ocr', () => readWordsPort(buf)).catch(() => null);
        if (words === null) {
            return noWorldAction('inspect：词级 OCR 读取失败，聚焦检视诚实降级，不伪读');
        }
        const inRoi = [];
        // ΝΩ-13（一修）：完整词记录（增量回流的原料 —— label/bbox/confidence）
        const roiWords = [];
        for (const wd of Array.isArray(words) ? words : []) {
            if (!wd || typeof wd.label !== 'string' || wd.label.trim() === '')
                continue;
            const wx0 = finiteOrNull(wd.bbox?.x0), wy0 = finiteOrNull(wd.bbox?.y0);
            const wx1 = finiteOrNull(wd.bbox?.x1), wy1 = finiteOrNull(wd.bbox?.y1);
            if (wx0 === null || wy0 === null || wx1 === null || wy1 === null)
                continue;
            const mx = (wx0 + wx1) / 2, my = (wy0 + wy1) / 2;
            if (mx >= win.x0 && mx <= win.x1 && my >= win.y0 && my <= win.y1) {
                inRoi.push(wd.label);
                roiWords.push({
                    label: wd.label,
                    bbox: { x0: wx0, y0: wy0, x1: wx1, y1: wy1 },
                    confidence: clamp01(finiteOrNull(wd.confidence) ?? 0),
                });
            }
        }
        // ΝΩ-13（一修）：检视产物回流 —— ROI 新词重铸进感知快照槽（decide 可见；
        // 合成失败 ⇒ mergeInspectGain 内部防御式保持旧快照，检视结局不受影响）
        const mergedCount = mergeInspectGain(roiWords, dims);
        const summary = inRoi.join(' ');
        return {
            outcome: 'no_effect',
            note: clipNote(`聚焦检视：ROI(${Math.round(win.x0)},${Math.round(win.y0)})-(${Math.round(win.x1)},${Math.round(win.y1)}) 读到 ${inRoi.length} 词${summary !== '' ? `：${summary}` : ''}${mergedCount > 0 ? `；增量回流 ${mergedCount} 词入快照（inspect-merged）` : ''}`),
            verification: bareVerification(),
        };
    };
    /** Frontier zero-dispatch ROI observation; evidence stays in the ROI domain. */
    const handleZoomInspect = async (a, payload) => {
        const rejected = (note, outcome = 'no_effect') => ({
            ...noWorldAction(note),
            outcome,
            physicalDispatches: 0,
        });
        if (a.riskTier !== 'benign')
            return rejected('zoom_inspect:risk-tier-rejected');
        const x = finiteOrNull(payload.x);
        const y = finiteOrNull(payload.y);
        const halfSize = payload.half_size === undefined ? 0.15 : finiteOrNull(payload.half_size);
        if (x === null || y === null || x < 0 || x > 1 || y < 0 || y > 1 ||
            halfSize === null || halfSize <= 0 || halfSize > 0.5 ||
            (payload.auto_descend !== undefined && typeof payload.auto_descend !== 'boolean')) {
            return rejected('zoom_inspect:invalid-arguments');
        }
        const requestedSurface = payload.surface;
        if (requestedSurface !== undefined &&
            (typeof requestedSurface !== 'string' || requestedSurface.trim() === '' ||
                requestedSurface.length > 256 || /[\u0000-\u001f\u007f]/.test(requestedSurface))) {
            return rejected('zoom_inspect:invalid-arguments');
        }
        if (requestedSurface !== undefined &&
            (activeSurface === null || requestedSurface !== activeSurface)) {
            return rejected('zoom_inspect:surface-mismatch');
        }
        const port = deps.zoomInspect;
        if (port === undefined)
            return rejected('zoom_inspect:unavailable');
        let result;
        try {
            result = await port.inspect({
                x,
                y,
                halfSize,
                autoDescend: payload.auto_descend === undefined ? true : payload.auto_descend === true,
                ...(activeSurface !== null ? { surface: activeSurface } : {}),
            });
        }
        catch {
            return rejected('zoom_inspect:capture-failed', 'error');
        }
        const digest = observationDigest(result?.observationDigest);
        const foregroundDigest = windowDigest(result?.windowIdDigest);
        const evidence = {
            domain: 'roi',
            ...(digest !== null ? { observationDigest: digest } : {}),
            ...(foregroundDigest !== null ? { afterWindowDigest: foregroundDigest } : {}),
        };
        if (result?.surface !== undefined && result.surface !== null && activeSurface !== null && result.surface !== activeSurface) {
            return { ...rejected('zoom_inspect:surface-mismatch'), observationEvidence: evidence };
        }
        if (!result || result.ok !== true) {
            const code = result?.errorCode ?? 'unavailable';
            return {
                ...rejected(`zoom_inspect:${code}`, code === 'capture-failed' ? 'error' : 'no_effect'),
                observationEvidence: evidence,
            };
        }
        return { ...rejected('zoom_inspect:observed'), observationEvidence: evidence };
    };
    /** Frontier exact-id foreground switch with independent handoff evidence. */
    const handleSwitchWindow = async (a, payload) => {
        const rejected = (note, outcome = 'no_effect', dispatches = 0) => ({
            ...noWorldAction(note),
            outcome,
            physicalDispatches: dispatches,
        });
        if (a.riskTier === 'benign')
            return rejected('switch_window:risk-tier-rejected');
        const windowId = typeof payload.windowId === 'string' ? payload.windowId.trim() : '';
        if (!isCanonicalNativeWindowId(windowId) || Object.hasOwn(payload, 'titleKeyword')) {
            return rejected('switch_window:invalid-arguments');
        }
        const requestedSurface = payload.surface;
        if (requestedSurface !== undefined &&
            (typeof requestedSurface !== 'string' || requestedSurface.trim() === '' ||
                requestedSurface.length > 256 || /[\u0000-\u001f\u007f]/.test(requestedSurface))) {
            return rejected('switch_window:invalid-arguments');
        }
        if (requestedSurface !== undefined &&
            (activeSurface === null || requestedSurface !== activeSurface)) {
            return rejected('switch_window:surface-mismatch');
        }
        const port = deps.switchWindow;
        if (port === undefined)
            return rejected('switch_window:unavailable');
        const freshnessFailure = await dispatchFreshnessFailure();
        if (freshnessFailure !== null)
            return rejected('switch_window:stale-dispatch');
        let result;
        try {
            result = await dispatchWithLifecycle({
                actionKey: 'autonomy:switch-window',
                tool: 'switch_window',
                surface: activeSurface,
                requireBoundary: false,
                dispatch: async (boundary) => {
                    const switched = await port.switchById({
                        windowId,
                        ...(activeSurface !== null ? { surface: activeSurface } : {}),
                    });
                    if (switched.dispatched === true)
                        boundary?.markDispatched();
                    return switched;
                },
            });
        }
        catch (err) {
            if (err instanceof CommitContractRejection || err instanceof DecisionStateRejection || err instanceof EodaRuntimeRejection)
                throw err;
            return { outcome: 'error', note: 'switch_window:dispatch-failed', verification: bareVerification() };
        }
        const beforeWindowDigest = windowDigest(result?.beforeWindowDigest);
        const afterWindowDigest = windowDigest(result?.afterWindowDigest);
        const handoff = result?.handoff === 'verified' || result?.handoff === 'mismatch' || result?.handoff === 'unavailable'
            ? result.handoff
            : 'unavailable';
        const evidence = {
            domain: 'full-screen',
            ...(beforeWindowDigest !== null ? { beforeWindowDigest } : {}),
            ...(afterWindowDigest !== null ? { afterWindowDigest } : {}),
            handoff,
        };
        if (result?.surface !== undefined && result.surface !== null && activeSurface !== null && result.surface !== activeSurface) {
            return {
                ...rejected('switch_window:surface-mismatch', 'no_effect', result.dispatched === true ? 1 : 0),
                observationEvidence: evidence,
            };
        }
        if (result?.dispatched !== true) {
            return {
                ...rejected(`switch_window:${result?.errorCode ?? 'preflight-unavailable'}`, 'no_effect', 0),
                observationEvidence: evidence,
            };
        }
        physicalDispatches = 1;
        if (handoff !== 'verified') {
            return {
                ...rejected(`switch_window:${handoff === 'mismatch' ? 'handoff-mismatch' : 'handoff-unavailable'}`, 'no_effect', 1),
                observationEvidence: evidence,
            };
        }
        let verified;
        try {
            verified = await verifyAfter('switch_window:verified');
        }
        catch {
            return {
                outcome: 'error',
                note: 'switch_window:verification-failed',
                physicalDispatches: 1,
                observationEvidence: evidence,
                verification: bareVerification(),
            };
        }
        const outcome = verified.outcome === 'error' || verified.outcome === 'regress'
            ? verified.outcome
            : verified.verification?.fullscreenChanged === true ? 'progress' : 'no_effect';
        return { ...verified, outcome, physicalDispatches: 1, observationEvidence: evidence };
    };
    const observeMcpTaskEvidence = async (request) => {
        const port = deps.mcpTaskEvidence;
        if (port === undefined)
            return null;
        const configured = deps.mcpTaskEvidenceTimeoutMs;
        const timeoutMs = typeof configured === 'number' && Number.isFinite(configured)
            && configured > 0 && configured <= 2147483647
            ? Math.floor(configured)
            : 1000;
        let timer;
        try {
            const observed = await observeDuringTask('mcp-evidence', () => Promise.race([
                port.observe(request),
                new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
            ]));
            return isMcpTaskEvidenceResult(observed) ? observed : null;
        }
        catch {
            return null;
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    };
    const observeCliTaskEvidence = async (request) => {
        const port = deps.cliTaskEvidence;
        if (port === undefined)
            return null;
        const configured = deps.cliTaskEvidenceTimeoutMs;
        const timeoutMs = typeof configured === 'number' && Number.isFinite(configured)
            && configured > 0 && configured <= 2147483647
            ? Math.floor(configured)
            : 1000;
        let timer;
        try {
            const observed = await observeDuringTask('cli-evidence', () => Promise.race([
                port.observe(request),
                new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); }),
            ]));
            return isCliTaskEvidenceResult(observed) ? observed : null;
        }
        catch {
            return null;
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    };
    /** Default-off hosted MCP invocation with independent receipt evidence. */
    const handleMcpInvoke = async (a, payload) => {
        const rejected = (note, outcome = 'no_effect', dispatches = 0, evidence) => ({
            ...noWorldAction(note),
            outcome,
            physicalDispatches: dispatches,
            ...(evidence === undefined ? {} : { mcpEvidence: evidence }),
        });
        const allowedKeys = new Set(['serverId', 'toolId', 'arguments', 'surface']);
        if (Object.keys(payload).some(key => !allowedKeys.has(key))) {
            return rejected('mcp_invoke:invalid-arguments');
        }
        const serverId = payload.serverId;
        const toolId = payload.toolId;
        if (typeof serverId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(serverId)
            || typeof toolId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(toolId)) {
            return rejected('mcp_invoke:invalid-arguments');
        }
        const rawArguments = payload.arguments;
        if (rawArguments !== undefined) {
            if (rawArguments === null || typeof rawArguments !== 'object' || Array.isArray(rawArguments)) {
                return rejected('mcp_invoke:invalid-arguments');
            }
            const prototype = Object.getPrototypeOf(rawArguments);
            if (prototype !== Object.prototype && prototype !== null) {
                return rejected('mcp_invoke:invalid-arguments');
            }
        }
        const requestedSurface = payload.surface;
        if (requestedSurface !== undefined &&
            (typeof requestedSurface !== 'string' || requestedSurface.trim() === ''
                || requestedSurface.length > 256 || /[\u0000-\u001f\u007f]/.test(requestedSurface))) {
            return rejected('mcp_invoke:invalid-arguments');
        }
        const port = deps.mcpExecution;
        if (port === undefined)
            return rejected('mcp_invoke:unavailable');
        let tool;
        try {
            tool = port.resolve({ serverId, toolId });
        }
        catch {
            return rejected('mcp_invoke:tool-resolution-failed', 'error');
        }
        if (tool === null)
            return rejected('mcp_invoke:tool-not-found');
        const surface = activeSurface ?? runtimeEvidenceSurface(deps);
        if (surface === null || surface === '')
            return rejected('mcp_invoke:surface-unavailable');
        if (requestedSurface !== undefined && requestedSurface !== surface) {
            return rejected('mcp_invoke:surface-mismatch');
        }
        const freshnessFailure = await dispatchFreshnessFailure();
        if (freshnessFailure !== null)
            return rejected('mcp_invoke:stale-dispatch');
        const requestedAt = now();
        const sessionDigest = createHash('sha256')
            .update(deps.pilotId ?? '_anon', 'utf8')
            .digest('hex');
        const lifecycleRunIdDigest = createHash('sha256')
            .update(deps.lifecycleRunId ?? deps.pilotId ?? '_anon', 'utf8')
            .digest('hex');
        const snapshot = deps.lastSnapshotRef?.current;
        const observationDigest = digestOf({
            surface,
            snapshotDhash: snapshot?.dhash ?? null,
            snapshotTextDigest: snapshot?.textDigest ?? '',
            snapshotElements: Array.isArray(snapshot?.elements) ? snapshot.elements.map(element => ({
                label: element.label,
                role: element.role,
                bbox: element.bbox,
                source: element.source,
            })) : [],
            sessionDigest,
            lifecycleRunIdDigest,
        });
        let result;
        try {
            result = await dispatchWithLifecycle({
                actionKey: 'autonomy:mcp-invoke',
                tool: 'mcp',
                surface,
                requireBoundary: true,
                allowNoBoundary: value => value?.dispatched === false,
                dispatch: boundary => port.invoke({
                    serverId,
                    toolId,
                    arguments: rawArguments === undefined ? {} : rawArguments,
                    surface,
                    sessionDigest,
                    lifecycleRunIdDigest,
                    observationDigest,
                    evidenceRefs: [],
                    requestedAt,
                    expiresAt: requestedAt + Math.min(60000, Math.floor(taskTimeRemaining())),
                }, {
                    onDispatch: () => checkDispatchBoundary(boundary),
                }),
            });
        }
        catch (err) {
            if (err instanceof CommitContractRejection || err instanceof DecisionStateRejection
                || err instanceof EodaRuntimeRejection || err instanceof VepRuntimeRejection)
                throw err;
            return rejected('mcp_invoke:dispatch-failed', 'error');
        }
        if (result === null || typeof result !== 'object' || typeof result.status !== 'string'
            || typeof result.dispatched !== 'boolean' || result.authority !== 'action-receipt-only'
            || result.successDeclared !== false) {
            return rejected('mcp_invoke:malformed-outcome', 'error');
        }
        if (result.status === 'verified' && !result.dispatched) {
            return rejected('mcp_invoke:malformed-outcome', 'error', 0, result);
        }
        physicalDispatches = result.dispatched ? 1 : 0;
        let taskEvidence = null;
        if (result.status === 'verified') {
            const identity = buildRuntimeActionIdentity(a, surface, sessionDigest);
            taskEvidence = await observeMcpTaskEvidence({
                invocationId: result.invocationId,
                serverId,
                toolId,
                actionDigest: digestOf(identity),
                outcomeStatus: result.status,
                resultDigest: result.resultDigest,
                revision: result.revision,
                surface,
                sessionDigest,
                lifecycleRunIdDigest,
                snapshotDhash: deps.lastSnapshotRef?.current?.dhash ?? null,
                now: now(),
            });
            if (taskEvidence !== null && taskEvidence.criteriaEvidence.some(item => item.index >= spec.successCriteria.length)) {
                taskEvidence = null;
            }
        }
        const evidence = {
            physicalDispatches,
            mcpEvidence: result,
            verification: bareVerification(),
            ...(taskEvidence !== null && taskEvidence.criteriaEvidence.length > 0
                ? { criteriaEvidence: taskEvidence.criteriaEvidence }
                : {}),
        };
        switch (result.status) {
            case 'verified':
                return { ...evidence, outcome: 'progress', note: 'mcp_invoke:verified' };
            case 'failed':
                return { ...evidence, outcome: 'error', note: 'mcp_invoke:failed' };
            case 'unverified':
                return { ...evidence, outcome: 'no_effect', note: 'mcp_invoke:unverified' };
            case 'denied':
            case 'escalated':
                return { ...evidence, outcome: 'no_effect', note: `mcp_invoke:${result.status}` };
            default:
                return { ...evidence, outcome: 'error', note: 'mcp_invoke:error' };
        }
    };
    /** Default-off hosted CLI invocation with independent receipt evidence. */
    const handleCliInvoke = async (a, payload) => {
        const rejected = (note, outcome = 'no_effect', dispatches = 0, evidence) => ({
            ...noWorldAction(note),
            outcome,
            physicalDispatches: dispatches,
            ...(evidence === undefined ? {} : { cliEvidence: evidence }),
        });
        const allowedKeys = new Set(['toolId', 'arguments', 'surface']);
        if (Object.keys(payload).some(key => !allowedKeys.has(key))) {
            return rejected('cli_invoke:invalid-arguments');
        }
        const toolId = payload.toolId;
        if (typeof toolId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(toolId)) {
            return rejected('cli_invoke:invalid-arguments');
        }
        const rawArguments = payload.arguments;
        if (rawArguments !== undefined) {
            if (rawArguments === null || typeof rawArguments !== 'object' || Array.isArray(rawArguments)) {
                return rejected('cli_invoke:invalid-arguments');
            }
            const prototype = Object.getPrototypeOf(rawArguments);
            if (prototype !== Object.prototype && prototype !== null) {
                return rejected('cli_invoke:invalid-arguments');
            }
        }
        const requestedSurface = payload.surface;
        if (requestedSurface !== undefined &&
            (typeof requestedSurface !== 'string' || requestedSurface.trim() === ''
                || requestedSurface.length > 256 || /[\u0000-\u001f\u007f]/.test(requestedSurface))) {
            return rejected('cli_invoke:invalid-arguments');
        }
        const port = deps.cliExecution;
        if (port === undefined)
            return rejected('cli_invoke:unavailable');
        let tool;
        try {
            tool = port.resolve({ toolId });
        }
        catch {
            return rejected('cli_invoke:tool-resolution-failed', 'error');
        }
        if (tool === null)
            return rejected('cli_invoke:tool-not-found');
        const surface = activeSurface ?? runtimeEvidenceSurface(deps);
        if (surface === null || surface === '')
            return rejected('cli_invoke:surface-unavailable');
        if (requestedSurface !== undefined && requestedSurface !== surface) {
            return rejected('cli_invoke:surface-mismatch');
        }
        const freshnessFailure = await dispatchFreshnessFailure();
        if (freshnessFailure !== null)
            return rejected('cli_invoke:stale-dispatch');
        const requestedAt = now();
        const sessionDigest = createHash('sha256')
            .update(deps.pilotId ?? '_anon', 'utf8')
            .digest('hex');
        const lifecycleRunIdDigest = createHash('sha256')
            .update(deps.lifecycleRunId ?? deps.pilotId ?? '_anon', 'utf8')
            .digest('hex');
        const snapshot = deps.lastSnapshotRef?.current;
        const observationDigest = digestOf({
            surface,
            snapshotDhash: snapshot?.dhash ?? null,
            snapshotTextDigest: snapshot?.textDigest ?? '',
            snapshotElements: Array.isArray(snapshot?.elements) ? snapshot.elements.map(element => ({
                label: element.label,
                role: element.role,
                bbox: element.bbox,
                source: element.source,
            })) : [],
            sessionDigest,
            lifecycleRunIdDigest,
        });
        let result;
        try {
            result = await dispatchWithLifecycle({
                actionKey: 'autonomy:cli-invoke',
                tool: 'cli',
                surface,
                requireBoundary: true,
                allowNoBoundary: value => value?.dispatched === false,
                dispatch: boundary => port.invoke({
                    toolId,
                    arguments: rawArguments === undefined ? {} : rawArguments,
                    surface,
                    sessionDigest,
                    lifecycleRunIdDigest,
                    observationDigest,
                    evidenceRefs: [],
                    requestedAt,
                    expiresAt: requestedAt + Math.min(60000, Math.floor(taskTimeRemaining())),
                }, {
                    onDispatch: () => checkDispatchBoundary(boundary),
                }),
            });
        }
        catch (err) {
            if (err instanceof CommitContractRejection || err instanceof DecisionStateRejection
                || err instanceof EodaRuntimeRejection || err instanceof VepRuntimeRejection)
                throw err;
            return rejected('cli_invoke:dispatch-failed', 'error');
        }
        if (result === null || typeof result !== 'object' || typeof result.status !== 'string'
            || typeof result.dispatched !== 'boolean' || result.authority !== 'action-receipt-only'
            || result.successDeclared !== false) {
            return rejected('cli_invoke:malformed-outcome', 'error');
        }
        if (result.status === 'verified' && !result.dispatched) {
            return rejected('cli_invoke:malformed-outcome', 'error', 0, result);
        }
        physicalDispatches = result.dispatched ? 1 : 0;
        let taskEvidence = null;
        if (result.status === 'verified') {
            const identity = buildRuntimeActionIdentity(a, surface, sessionDigest);
            taskEvidence = await observeCliTaskEvidence({
                invocationId: result.invocationId,
                toolId,
                actionDigest: digestOf(identity),
                outcomeStatus: result.status,
                resultDigest: result.resultDigest,
                revision: result.revision,
                surface,
                sessionDigest,
                lifecycleRunIdDigest,
                snapshotDhash: deps.lastSnapshotRef?.current?.dhash ?? null,
                now: now(),
            });
            if (taskEvidence !== null && taskEvidence.criteriaEvidence.some(item => item.index >= spec.successCriteria.length)) {
                taskEvidence = null;
            }
        }
        const evidence = {
            physicalDispatches,
            cliEvidence: result,
            verification: bareVerification(),
            ...(taskEvidence !== null && taskEvidence.criteriaEvidence.length > 0
                ? { criteriaEvidence: taskEvidence.criteriaEvidence }
                : {}),
        };
        switch (result.status) {
            case 'verified':
                return { ...evidence, outcome: 'progress', note: 'cli_invoke:verified' };
            case 'failed':
                return { ...evidence, outcome: 'error', note: 'cli_invoke:failed' };
            case 'unverified':
                return { ...evidence, outcome: 'no_effect', note: 'cli_invoke:unverified' };
            case 'denied':
            case 'escalated':
                return { ...evidence, outcome: 'no_effect', note: `cli_invoke:${result.status}` };
            default:
                return { ...evidence, outcome: 'error', note: 'cli_invoke:error' };
        }
    };
    /** ΑΩ-R12：ask_vlm 处理器 —— 观察性动作（截屏 + 云脑问答，回答仅记 note） */
    const handleAskVlm = async (payload) => {
        const client = deps.client ?? (isGlmConfigured() ? getGlmClient() : null);
        if (!client) {
            return { outcome: 'error', note: 'ask_vlm：云脑未配置（缺 API Key 且未注入 client）' };
        }
        const explicitQuestion = typeof payload.question === 'string' && payload.question.trim() !== ''
            ? payload.question
            : null;
        const question = explicitQuestion ?? `目标「${spec.goal}」的下一步建议是什么？`;
        const intent = explicitQuestion ?? spec.goal;
        const buf = await captureCurrent();
        // W2-0（D 接线）+ PG-5：任务驱动注视 + 预算弹性（W1-9 P1/C4）——
        //  · 基准判决仍走 suggestFoveaCenter（锚点+diff+cursor）；仅当中央凹开启、
        //    intent 非空且 UI 记忆与世界模型 4×4 包络同时有证据时，语义候选才可
        //    改写注视心。无 intent/无证据原样返回基准，旧 Γ2 路径逐字节不变。
        //  · requote 按剩余步数产出建议编码档；original 档不显式覆盖 codec 缺省，
        //    economy/deep 才消费 quality/maxDimension（只降不升）。
        const baseGaze = contextManager.suggestFoveaCenter();
        let gaze = baseGaze;
        if (typeof intent === 'string' && intent.trim() !== '' &&
            kernelRegistry.getOrDefault('codec.foveated', 0) > 0.5) {
            const snapshot = deps.lastSnapshotRef?.current ?? null;
            const memory = deps.uiMemory === undefined ? uiMemorySingleton : deps.uiMemory;
            let landmarks = [];
            if (memory) {
                try {
                    landmarks = memory.recall(intent, 8, snapshot?.dhash ?? undefined);
                }
                catch { /* 旁路故障 ⇒ 无证据 */ }
            }
            const model = deps.worldModel === undefined
                ? getCounterfactualWorldModel(deps.pilotId)
                : deps.worldModel;
            const envelope = worldModelAttentionEnvelope(model, snapshot?.dhash ? quantizedScreenTypeOf(snapshot.dhash) : '');
            gaze = semanticFoveaRouter({ intent, landmarks, envelope, base: baseGaze });
        }
        const maxStepsOf = typeof spec.maxSteps === 'number' && Number.isFinite(spec.maxSteps) && spec.maxSteps >= 1
            ? spec.maxSteps
            : 24;
        const requote = vlmBudget.requote(Math.max(1, maxStepsOf - verifiedCount));
        const enc = await encodeForVlm(buf, {
            foveaCenter: gaze.center,
            ...(requote.tier !== 'original'
                ? { quality: requote.quality, maxDimension: requote.maxDimension }
                : {}),
        });
        if (enc.ok && enc.value)
            vlmBudget.commit(enc.value); // 建议性记账（不接强制闸）
        if (!enc.ok || !enc.value) {
            return { outcome: 'error', note: `ask_vlm 截屏编码失败：${enc.error ?? '未知'}` };
        }
        const res = await client.chat({
            images: [{ base64: enc.value.base64, mime: enc.value.mime }],
            prompt: question,
            temperature: 0.2,
            maxTokens: 512,
        });
        if (!res.ok) {
            return { outcome: 'error', note: `ask_vlm 云脑失败：${res.error ?? '未知'}` };
        }
        const advice = res.text.trim();
        const verified = await verifyAfter(`云脑答：${advice}`);
        return advice !== '' ? { ...verified, advice } : verified;
    };
    /** ΑΩ-R12：recall_skill 处理器 —— 召回即经宏执行器落地（W4-1 A1） */
    const handleRecallSkill = async (payload) => {
        const matches = (() => {
            try {
                return skillLibrary.match(typeof spec.goal === 'string' ? spec.goal : '', undefined, 1)
                    .map(m => ({ id: m.id, name: m.name }));
            }
            catch {
                return [];
            }
        })();
        if (matches.length === 0) {
            return { outcome: 'no_effect', note: 'recall_skill：技能库无匹配（无匹配 ⇒ 不动作）' };
        }
        // W4-1（A1）：从「只报到达」升级为「可执行」—— 召回即经宏执行器落地
        //（重锚定非盲重放 + 排练门禁同律 + dhash 抽查节奏）；执行后
        // recordOutcome 回写（runMacro 内），note 携宏执行轨迹摘要。
        const skillId = typeof payload.skillId === 'number' && Number.isFinite(payload.skillId)
            ? payload.skillId : matches[0].id;
        verifiedCount++;
        const { outcome } = await runMacro({ skillId });
        return outcome;
    };
    /** ΑΩ-R12：macro 处理器 —— 参数化宏动作（W4-1 A1 技能宏重放执行） */
    const handleMacro = async (payload) => {
        // payload：{skillId?|templateId?, args:{target?, text?}}（参数化宏动作）
        const skillId = typeof payload.skillId === 'number' && Number.isFinite(payload.skillId)
            ? payload.skillId : undefined;
        const templateId = typeof payload.templateId === 'number' && Number.isFinite(payload.templateId)
            ? payload.templateId : undefined;
        const argsRaw = payload.args && typeof payload.args === 'object'
            ? payload.args : {};
        const target = typeof argsRaw.target === 'string' && argsRaw.target !== '' ? argsRaw.target : undefined;
        const text = typeof argsRaw.text === 'string' && argsRaw.text !== '' ? argsRaw.text : undefined;
        if (skillId === undefined && templateId === undefined) {
            return {
                outcome: 'no_effect',
                note: 'macro：payload 缺席宏定位（skillId/templateId 均未给出），不动作',
            };
        }
        verifiedCount++;
        const { outcome } = await runMacro({
            ...(skillId !== undefined ? { skillId } : {}),
            ...(templateId !== undefined ? { templateId } : {}),
            args: { ...(target !== undefined ? { target } : {}), ...(text !== undefined ? { text } : {}) },
        });
        return outcome;
    };
    /** ΑΩ-R12：declare 处理器 —— 不动作族，附带判据核对（感知快照 textDigest，零额外截屏） */
    const handleDeclare = async () => {
        const snapshot = deps.lastSnapshotRef?.current;
        const digest = snapshot?.textDigest ?? '';
        const evidence = checkCriteria(digest, snapshot?.dhash ?? null, snapshot?.degraded?.includes('digest-truncated') === true);
        const result = { outcome: 'no_effect' };
        if (evidence.length > 0)
            result.criteriaEvidence = evidence;
        else
            result.note = 'declare：感知文本未命中判据字面（宁缺毋错，不置位）';
        return result;
    };
    /** ΑΩ-R12：wait 处理器 —— 静止一拍（与拆分前逐字节一致的裸结局） */
    const handleWait = async () => {
        return { outcome: 'no_effect' };
    };
    /** ΑΩ-R12：default 处理器 —— escalate（闭环已拦截）/ 未知种类：不动世界 */
    const handleUnknownKind = async (a) => {
        return { outcome: 'no_effect', note: `动作种类「${String(a.kind)}」在本执行面无世界动作` };
    };
    // ─── ΑΩ-R12：派发面 —— switch 收敛为具名处理器路由（调用序与拆分前一致） ───
    const executeAction = async (action) => {
        observedFrame = visual?.reference.current;
        dispatchBaseline = undefined;
        freshnessRejected = false;
        physicalDispatches = 0;
        lastFreshnessFailure = null;
        eodaAction = action;
        eodaDispatchAttempted = false;
        eodaBoundaryMarked = false;
        vepAction = action;
        vepEvidence = null;
        vepRuntime = deps.vepGate === true
            ? new VisualEvidencePersistenceRuntime({
                ...(deps.vepProbe !== undefined ? { probe: deps.vepProbe } : {}),
                ...(deps.vepCalibration !== undefined ? { calibration: deps.vepCalibration } : {}),
                capture: captureCurrent,
            })
            : null;
        commitAction = action;
        commitRuntime = deps.commitContracts === undefined ? null : new CommitContractRuntime({
            ledger: deps.commitContracts,
            ...(deps.commitContractRegistry !== undefined ? { registry: deps.commitContractRegistry } : {}),
            ...(deps.commitStateObserver !== undefined ? { observer: deps.commitStateObserver } : {}),
            sessionDigest: commitSessionDigest,
            now: () => deps.now?.() ?? Date.now(),
            snapshotDhash: () => deps.lastSnapshotRef?.current?.dhash ?? null,
        });
        decisionAction = action;
        decisionRuntime = deps.decisionState === undefined || !isDecisionStateWorldAction(action) ? null : new DecisionStateRuntime({
            ledger: deps.decisionState,
            ...(deps.decisionStateSource !== undefined ? { source: deps.decisionStateSource } : {}),
            ...(deps.decisionActionRegistry !== undefined ? { registry: deps.decisionActionRegistry } : {}),
            ...(deps.evidenceGraph !== undefined ? { evidenceGraph: deps.evidenceGraph } : {}),
            sessionId: decisionSessionId,
            now: () => deps.now?.() ?? Date.now(),
            snapshotDhash: () => deps.lastSnapshotRef?.current?.dhash ?? null,
        });
        actionSpecSignature = semanticSignature();
        const a = (action ?? {});
        if (a.kind !== 'click') {
            lastClickIdentity = null;
            lastClickSpecSignature = null;
            lastClickObservationDigest = null;
            lastClickOutcome = null;
        }
        const payload = a.payload && typeof a.payload === 'object' ? a.payload : {};
        try {
            activeSurface = null;
            if (plannedChoice && !['click', 'wait', 'escalate', 'declare'].includes(String(a.kind)))
                return noWorldAction('已绑定的应用操作禁止其他输入');
            if (deps.browserGoal && !(a.kind === 'hover' && deps.browserGoal.actionKind === 'hover') && !(a.kind === 'hotkey' && deps.browserGoal.actionKind === 'hotkey') && !(a.kind === 'drag' && deps.browserGoal.actionKind === 'drag') && !(a.kind === 'scroll' && deps.browserGoal.actionKind === 'scroll') && !(a.kind === 'inspect' && deps.browserGoal.reviewing) && !['click', 'type', 'focus', 'escalate', 'declare', 'wait'].includes(String(a.kind))) {
                return noWorldAction('已绑定的网页操作不允许其他输入');
            }
            if (deps.surfaceDirector && ['click', 'type', 'scroll', 'hotkey', 'drag', 'macro', 'recall_skill', 'mcp_invoke', 'cli_invoke', 'inspect', 'ask_vlm', 'zoom_inspect', 'switch_window'].includes(String(a.kind))) {
                await ensureActionSurface(payload.surface);
            }
            expectedScope = commitRuntime ? commitScope() : null;
            queuedFrame = null;
            // 直接 createExecute 没有决策快照；仅在快照整体缺席时于动作入口建立基线，
            // 仍覆盖后续尺寸/焦点/采样窗口。快照在场但指纹不可判时仍一律拒发。
            if (preDispatchFrameHash !== null && deps.lastSnapshotRef?.current == null &&
                ['click', 'type', 'scroll', 'hotkey', 'drag', 'macro', 'recall_skill', 'mcp_invoke', 'cli_invoke', 'switch_window'].includes(String(a.kind))) {
                dispatchBaseline = await sampleFreshness();
            }
            if (vepRuntime !== null)
                await prepareVepForDispatch(activeSurface ?? runtimeEvidenceSurface(deps));
            // W4-1：宏扩展字入 switch 域（macro 不在 policyEngine 闭集 —— 类型层经
            // 联合扩展合法消费）；ΑΩ-R12 后各 case 只路由到具名处理器。铁律：一律
            // return await —— try 块内裸 return promise 的拒绝不进 catch（return vs
            // return await 语义差），处理器异常必须收敛为 error 结局（运行层绝不抛）。
            switch (a.kind) {
                // ── 世界动作：system 键鼠（换算链逐字模仿 clickMouse.ts） ──
                case 'hover': return deps.browserGoal?.actionKind === 'hover' ? await handleClick(a) : noWorldAction('悬停要求独立的菜单会话');
                case 'focus': return deps.browserGoal?.focusing ? await handleClick(a) : noWorldAction('聚焦要求独立的网页会话');
                case 'click': {
                    const result = await handleClick(a);
                    return physicalDispatches > 0 ? { ...result, physicalDispatches } : result;
                }
                case 'type': {
                    if (deps.browserGoal || payload.grounding === 'browser-control' || isBrowserCriterion(payload.criterion)) {
                        return await handleClick(a);
                    }
                    const result = await handleType(a, payload);
                    return physicalDispatches > 0 ? { ...result, physicalDispatches } : result;
                }
                case 'scroll': {
                    if (deps.browserGoal || payload.grounding === 'browser-control' || isBrowserCriterion(payload.criterion)) {
                        return await handleClick(a);
                    }
                    const result = await handleScroll(payload);
                    return physicalDispatches > 0 ? { ...result, physicalDispatches } : result;
                }
                case 'hotkey': {
                    if (deps.browserGoal || payload.grounding === 'browser-control' || isBrowserCriterion(payload.criterion)) {
                        return await handleClick(a);
                    }
                    const result = await handleHotkey(payload);
                    return physicalDispatches > 0 ? { ...result, physicalDispatches } : result;
                }
                case 'drag': {
                    if (deps.browserGoal || payload.grounding === 'browser-control' || isBrowserCriterion(payload.criterion)) {
                        return await handleClick(a);
                    }
                    return await handleDrag(a, payload);
                }
                case 'hold_key':
                case 'hold_mouse':
                case 'release_hold':
                case 'release_all_holds':
                case 'input_holds':
                case 'input_hold_audit':
                    return await handleInputHold(a.kind, payload);
                // ── 观察性动作：不改世界，结果仅记 note ──
                case 'inspect':
                    if (deps.browserGoal || payload.grounding === 'browser-control' || isBrowserCriterion(payload.criterion)) {
                        if (!deps.browserGoal?.reviewing)
                            return noWorldAction('网页表单核对缺少会话');
                        return await handleClick(a);
                    }
                    if (selectionCriterion(payload.criterion))
                        return await verifyNativeSelection(a, lifecycleWindowId(activeSurface), false);
                    return await handleInspect(a, payload);
                case 'ask_vlm': return await observeDuringTask('ask-vlm', () => handleAskVlm(payload));
                case 'zoom_inspect': return await observeDuringTask('zoom', () => handleZoomInspect(a, payload));
                case 'switch_window': return await handleSwitchWindow(a, payload);
                case 'recall_skill': return await handleRecallSkill(payload);
                case 'mcp_invoke': return await handleMcpInvoke(action, payload);
                case 'cli_invoke': return await handleCliInvoke(action, payload);
                // ── W4-1（A1）：技能宏重放执行 —— 参数化宏动作 ──
                case 'macro': {
                    const result = await handleMacro(payload);
                    return physicalDispatches > 0 ? { ...result, physicalDispatches } : result;
                }
                // ── 不动作族：declare 附带判据核对（用感知快照 textDigest，零额外截屏） ──
                case 'declare': return await handleDeclare();
                case 'wait': return await handleWait();
                default: return await handleUnknownKind(a);
            }
        }
        catch (err) {
            if (err instanceof DecisionStateRejection) {
                return {
                    outcome: 'error',
                    note: clipNote(err.message),
                    physicalDispatches: 0,
                    decisionEvidence: err.verdict,
                };
            }
            if (err instanceof CommitContractRejection) {
                return {
                    outcome: 'error',
                    note: clipNote(err.message),
                    physicalDispatches: 0,
                    ...(err.receipt !== undefined ? { commitEvidence: err.receipt } : {}),
                };
            }
            if (err instanceof EodaRuntimeRejection) {
                return { outcome: 'error', note: clipNote(err.message), physicalDispatches: 0 };
            }
            if (err instanceof VepRuntimeRejection) {
                return { outcome: 'error', note: clipNote(err.message), physicalDispatches: 0, vepEvidence: err.evidence };
            }
            if (err instanceof TypingFocusRejected && action.kind === 'type') {
                // A preceding focus click, if any, remains a physical dispatch.
                return { outcome: 'error', physicalDispatches, note: clipNote(err.message) };
            }
            if (err instanceof StaleDispatchError || err instanceof HeldHotkeyRejected)
                return noWorldAction(err.message);
            return { outcome: 'error', note: clipNote(`execute: ${errText(err)}`) };
        }
    };
    const executeInner = async (action) => {
        pendingRuntimeLifecycles = [];
        causalLifecycleProjected = false;
        if (deps.causalSpine) {
            recordCausal(() => deps.causalSpine.reset());
            recordCausal(() => deps.causalSpine.observe('started', { kind: action.kind }, 'runtime-observe'));
            recordCausal(() => deps.causalSpine.decide('started', { kind: action.kind }, 'runtime-decide'));
        }
        let result;
        try {
            result = await executeAction(action);
        }
        catch (err) {
            result = err instanceof DecisionStateRejection
                ? {
                    outcome: 'error',
                    note: clipNote(err.message),
                    physicalDispatches: 0,
                    decisionEvidence: err.verdict,
                }
                : err instanceof CommitContractRejection
                    ? {
                        outcome: 'error',
                        note: clipNote(err.message),
                        physicalDispatches: 0,
                        ...(err.receipt !== undefined ? { commitEvidence: err.receipt } : {}),
                    }
                    : err instanceof EodaRuntimeRejection
                        ? { outcome: 'error', note: clipNote(err.message), physicalDispatches: 0 }
                        : err instanceof VepRuntimeRejection
                            ? { outcome: 'error', note: clipNote(err.message), physicalDispatches: 0, vepEvidence: err.evidence }
                            : err instanceof StaleDispatchError || err instanceof HeldHotkeyRejected
                                ? noWorldAction(err.message)
                                : { outcome: 'error', note: clipNote(`execute: ${errText(err)}`) };
        }
        if (vepEvidence !== null && result.vepEvidence === undefined)
            result = { ...result, vepEvidence };
        if (commitRuntime !== null) {
            try {
                result = await commitRuntime.settle(result, physicalDispatches);
            }
            catch {
                result = { ...result, outcome: 'error', note: clipNote(`${result.note ?? ''}；commit-contract:settle-failed`) };
            }
        }
        if (decisionRuntime !== null) {
            try {
                result = await decisionRuntime.settle(result, physicalDispatches);
            }
            catch {
                result = { ...result, outcome: 'error', note: clipNote(`${result.note ?? ''}；decision-state:settle-failed`) };
            }
        }
        if (deps.eodaRuntime !== null && deps.eodaRuntime !== undefined) {
            const dispatched = eodaBoundaryMarked
                ? (physicalDispatches > 0 ? physicalDispatches : null)
                : eodaDispatchAttempted && result.outcome === 'error' ? null : physicalDispatches;
            try {
                deps.eodaRuntime.settle(result, dispatched);
            }
            catch { /* EODA receipt failures remain visible in the final snapshot */ }
        }
        if (deps.causalSpine && !causalLifecycleProjected) {
            const dispatches = result.physicalDispatches;
            recordCausal(() => deps.causalSpine.act(dispatches === undefined ? 'unknown' : dispatches > 0 ? 'completed' : 'rejected', { dispatches, outcome: result.outcome }, dispatches === undefined ? 'runtime-dispatch-unknown' : dispatches > 0 ? 'runtime-dispatch' : 'runtime-no-dispatch'));
            recordCausal(() => deps.causalSpine.verify(result.outcome === 'progress' ? 'completed' : result.outcome === 'error' ? 'failed' : 'unknown', { outcome: result.outcome }, 'runtime-verify'));
            if (result.outcome === 'error')
                recordCausal(() => deps.causalSpine.recover('unknown', { outcome: result.outcome }, 'runtime-recover'));
            recordCausal(() => deps.causalSpine.terminal(result.outcome === 'error' ? 'failed' : result.outcome === 'progress' ? 'completed' : 'unknown', { outcome: result.outcome }, 'runtime-terminal'));
        }
        result = finalizePendingRuntimeLifecycles(result);
        commitRuntime = null;
        commitAction = null;
        decisionRuntime = null;
        decisionAction = null;
        eodaAction = null;
        eodaDispatchAttempted = false;
        eodaBoundaryMarked = false;
        vepAction = null;
        vepRuntime = null;
        vepEvidence = null;
        return result;
    };
    const execute = async (action) => {
        const graph = deps.evidenceGraph;
        const beforeSnapshot = deps.lastSnapshotRef?.current ?? null;
        const sessionId = deps.pilotId ?? '_anon';
        let surface = null;
        let beforeNodeId;
        if (graph) {
            try {
                surface = runtimeEvidenceSurface(deps);
                if (beforeSnapshot) {
                    const observed = graph.latest(snapshotEvidenceSubject(sessionId, surface), {
                        sessionId,
                        surface,
                        kind: 'observation',
                    });
                    if (observed && observed.at === beforeSnapshot.takenAt && observed.frameId === beforeSnapshot.dhash) {
                        beforeNodeId = observed.id;
                    }
                }
            }
            catch { /* evidence graph is an observation sidecar; never block execution */ }
        }
        let result = await executeInner(action);
        if (graph) {
            try {
                // lastSnapshotRef is the policy input, never a post-dispatch observation.
                const recovery = recoveryDispatch(action);
                const commit = deps.commitContracts && result.commitEvidence;
                const allowed = verifyCommitReceipt(commit) && commit.status === 'verified' && commit.boundaryCrossed &&
                    surface === runtimeEvidenceSurface(deps);
                result = {
                    ...result,
                    actionEvidenceContract: buildActionEvidenceContract(action, result, {
                        sessionId,
                        stageId: recovery?.stageId,
                        sessionDigest: commitSessionDigest,
                        surface,
                        permission: allowed ? 'allowed' : 'unknown',
                        ...(!commit && {
                            beforeEvidenceId: beforeSnapshot?.dhash ?? undefined,
                            beforeAt: beforeSnapshot?.takenAt,
                        }),
                        at: deps.now?.() ?? Date.now(),
                    }),
                };
                if (recovery)
                    recovery.proof = result.actionEvidenceContract?.digest;
            }
            catch { /* action contract is an observational sidecar */ }
        }
        if (graph) {
            try {
                recordActionEvidence(graph, action, result, {
                    sessionId,
                    surface,
                    beforeNodeId,
                    at: deps.now?.() ?? Date.now(),
                });
            }
            catch { /* evidence graph is an observation sidecar; never block execution */ }
        }
        return result;
    };
    execute.dispatchFreshnessBoundary = preDispatchFrameHash !== null;
    execute.eodaBoundary = deps.eodaRuntime !== undefined;
    execute.releaseInputHolds = async (reason) => {
        if (durableInputHolds) {
            if (durableInputHoldConfigInvalid)
                return;
            for (const holdId of [...ownedHoldIds]) {
                try {
                    await releaseDurableHold(holdId, reason);
                }
                catch {
                    // 未释放的自有 lease 保留给后续收尾重试；TTL 负责最终兜底。
                }
            }
            return;
        }
        for (const holdId of [...ownedHoldIds]) {
            try {
                const released = await inputHolds.releaseHold(holdId);
                if (released.released)
                    ownedHoldIds.delete(holdId);
            }
            catch {
                // 未释放的自有 lease 保留给后续收尾重试；TTL 负责最终兜底。
            }
        }
    };
    return execute;
}
