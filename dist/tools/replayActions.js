// src/tools/replayActions.ts
// 突破三的工具面：行动重放。日志中的动作序列 = 可执行的宏。
// confirm:true 显式确认（防误触发真实桌面操作）；步数上限由配置约束；
// click_element 依赖运行时元素缓存，重放时显式跳过并说明原因。
// B-4：返回值统一走 toolResult 工厂（反幻觉锚点全覆盖）。
// D-G5（W8 第 2 批）：回放完成时把轨迹摘要（步指纹序列 + 三态结局 + 整体
// 成败）铸入 notary 锚 —— DEBTS「replayOne 重放层不采集公证证据」清偿；
// 公证缺席 ⇒ 降级标注（notarization.status='degraded' + reason），不阻断回放。
// ΝΩ-5（审批悬账结算）：危险重放步由 replayOneTraced 预留令牌；
// replayOneVerified 以同 surface 前后世界证据结算，宏与技能通道步循环消费
// 该结果（阳性 consume，死步/不可证 attemptFailed）；只有显式双钥匙
// allowUnverifiedDangerous 才接受无证据派发。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { journal } from '../journal.js';
import * as backend from '../physicalBackend.js';
import { parseSurfaceId } from '../physicalBackend.surface.js';
import { normalizeHash, hammingDistance } from '../perceptualHash.js';
import { validateActionChainInput } from '../sandbox/actionSchema.js';
import { normalizePointerModifiers } from '../pointerModifiers.js';
import { runActionLifecycleDeferred, } from '../actionLifecycle.js';
import { compensationStateAnchor } from '../compensationRecovery.js';
import { prepareReplayCompensation, replayCompensationFailureLine } from '../replayCompensation.js';
import { cleanupReplayInputHolds, executeReplayInputHold, isReplayInputHoldWrite, loadReplayInputHoldBaseline, replayInputHoldEnabled, ReplayInputHoldTracker, } from '../replayInputHold.js';
// ─── Y-6 重放场景门控（Epoch Y：宏从「盲目复读」升维为「带门控的执行」）───
//
// 数学：每步前后取全屏 dhash，汉明距离 ≤ deadStepDistance ⇒ 该步是「死步」
// （重放的点击落在已变化的 UI 上，什么都没发生）。策略：死步即停（fail-fast）
// —— 宏的后续步骤建立在死步的前提之上，继续只会制造连锁错误。与幂等重试
// 的区别：这里重放的是「历史」，历史的前提已崩塌时诚实中止并报告分叉点。
export const DEAD_STEP_DISTANCE = 1;
/** 死步判决（纯函数 —— 测试的确定性事实源） */
export function isDeadStep(hashBefore, hashAfter, deadDistance = DEAD_STEP_DISTANCE) {
    if (!hashBefore || !hashAfter)
        return false; // 证据缺席：不判死（放行）
    return hammingDistance(normalizeHash(hashBefore), normalizeHash(hashAfter)) <= deadDistance;
}
/**
 * 回放步结局三态（纯函数 —— D-G5 见证口径）：true=已执行 / false=失败
 * （安全闸门拦截、派发异常 —— FAILED 前缀）/ null=跳过（SKIPPED 或模型侧
 * 恢复指令 —— 未执行且非失败）。诚实三态，绝不把跳过伪装成执行或失败。
 */
export function replayStepExecuted(line) {
    try {
        if (typeof line !== 'string')
            return null;
        if (line.startsWith('FAILED:') || line.startsWith('UNVERIFIED:') || line.includes(SAFETY_GATE_BLOCK))
            return false;
        if (line.startsWith('SKIPPED') || line.startsWith('OK (model-side') || line.startsWith('OBSERVED:'))
            return null;
        return true;
    }
    catch {
        return null; // 判读绝不抛
    }
}
import { sleep } from '../actionVerifier.js';
import { toolOk, toolErr, toolActionRequired } from '../toolResult.js';
// 融合纪（Δ 断桥二 × 审计#1/ΝΩ-5）：宏级预检保留重放闸门四律 fail-fast
//（边界/描述/凭据 —— 模块级立法，epochDelta/property 执法册在案）；danger 步的
// 令牌审判下沉步级（replayOneTraced 与手工 click_mouse 同律 —— Δ-1c/ΝΩ-5/ΠΑΝ-15
// 钉死步级拦截与结算回执），宏级 PENDING_USER_CONSENT 旧教学面由步级拦截话术承担。
// lint:cycle 断桥：prescanReplay/ReplayGateConfig 的纯函数岛单源在 replayCore
//（replayGate 再导出同符号）—— 本模块静态引用叶子 replayCore，避免与 replayGate
// 的动态执行器（gatedReplayOne → import replayActions）构成 value 闭环。
import { prescanReplay, projectPlannedHotkeyHolds, replayTargetHintOf } from '../replayCore.js';
import { assertActionAllowed, SAFETY_GATE_BLOCK } from './actionGate.js';
import { approval } from '../approval.js';
import { classifyHotkey, hotkeyFailureAlarm } from '../hotkeySemantics.js';
// ΠΑΝ-16（open_url 重放契约）：重放 open_url = 安全重发 —— 与 open_url 工具
// 走同一条 urlSense 安检阶梯（scheme 白名单/包裹剥离/歧义拒绝），过闸后经
// system.openUrl 派发。
import { normalizeUrlCandidate, extractUrls } from '../urlSense.js';
import { authorizeJournalReplayProvenance } from '../replayProvenance.js';
import { observeForegroundHandoff, observeForegroundHandoffById } from './switchWindow.js';
import { normalizedToPixel } from '../pointerCoordinates.js';
import { observeTabSwitch, } from '../physicalExecution/tabIdentity.js';
import { anchorReplayTrajectory, replayStepFingerprint, } from '../notary/index.js';
export function createReplayActionsTool(config) {
    return defineTool({
        name: 'replay_actions',
        description: 'Replays recorded actions from the journal (a macro). Use this to repeat a previously ' +
            'successful action sequence, e.g., re-opening the same workflow. Requires confirm=true.',
        parameters: {
            confirm: { type: 'boolean', required: true, description: 'Must be explicitly true to execute.' },
            // ΝΩ-31（索引语义立法）：索引域 = **全局行动日志**（journal 的 ACTION_TOOLS
            // 过滤视图 —— 只数动作条目，marker/观察行不计），跨任务累计、非任务内编号；
            // 与 save_skill 的 from_step/to_step、what_if 决策点同一索引空间
            // （journal.findDecisionPoints 头注在案的统一律，不搞两套坐标）。任务内偏移
            // 可由本工具 ACTION_REQUIRED 回执的 state_anchor.current_task_start_index 换算。
            from_step: {
                type: 'number',
                description: '0-based start index in the GLOBAL action journal (action entries only, across ALL tasks ' +
                    'this session — NOT task-local; same index space as save_skill/what_if). Default 0. ' +
                    'The ACTION_REQUIRED receipt reports journal_actions and current_task_start_index to convert: ' +
                    'global = current_task_start_index + task-local offset.',
            },
            to_step: {
                type: 'number',
                description: '0-based end index (inclusive) in the same GLOBAL action-journal space as from_step. ' +
                    'Default: latest.',
            },
            approval_token: {
                type: 'string',
                description: 'One-shot token from request_approval. Required when the macro contains irreversible steps ' +
                    '(send/delete/pay/... detected via the recorded target_description). Gate law is identical to manual click_mouse.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            if (!config.enableJournal) {
                return toolErr('Replay unavailable.', 'Journal is disabled (enableJournal=false). Nothing to replay.', 'Enable the journal in config to record and replay actions.');
            }
            if (args.confirm !== true) {
                // ΝΩ-31（假 affordance 修）：旧文案指引「inspect the plan first via the
                // dry-run report」—— 该报告不存在，是幽灵出口。改为真实可用的排练路径：
                // save_skill 把区间固化成技能 → run_skill 的沙箱虚拟排练闸（低可靠性
                // 技能先过 sandbox rehearsal 才许宿主派发）。锚点同时给出索引换算物料
                //（全局行动流长度 + 当前任务起点 —— 模型据此计算任务内偏移）。
                const taskStart = journal.list().length - journal.sinceTaskStart().length;
                return toolActionRequired('Replay awaiting explicit confirmation.', 'replay-needs-confirm', {
                    current_state: 'Replay is a real-world side-effect operation.',
                    journal_actions: journal.list().length,
                    current_task_start_index: taskStart,
                    index_space: 'global action journal (all tasks this session); task-local = index - current_task_start_index',
                }, 'Set confirm=true to execute the replay directly. To rehearse safely first: save_skill the range ' +
                    '(same from_step/to_step index space) into a skill, then run_skill it — low-reliability skills must ' +
                    'pass the sandbox rehearsal gate before host dispatch.');
            }
            const all = journal.list();
            // J 纪元修正：to_step 补下界钳制 —— 旧实现只有上界 min(len-1)，
            // to_step=-5 时 slice(0, -4) 静默选中「除最后 4 条外的全部」并重放，
            // 与钳制 from 的初衷自相矛盾。NaN 防御：Math.max(0, NaN)=NaN，slice 视
            // NaN 为 0 —— 非有限数一律按缺省记，绝不让坏下标静默扩大重放范围。
            const fromStep = typeof args.from_step === 'number' && Number.isFinite(args.from_step)
                ? args.from_step
                : 0;
            const toStep = typeof args.to_step === 'number' && Number.isFinite(args.to_step)
                ? args.to_step
                : all.length - 1;
            const from = Math.max(0, fromStep);
            const to = Math.max(from, Math.min(all.length - 1, toStep));
            const steps = all.slice(from, to + 1);
            if (steps.length === 0) {
                return toolOk(`No replayable actions in range [${from}, ${to}].`, { range: { from, to }, journal_length: all.length }, 'Adjust from_step/to_step, or perform the actions manually — the journal may be empty or the range is out of bounds.');
            }
            if (steps.length > config.replayMaxSteps) {
                return toolErr('Replay rejected.', `${steps.length} steps exceed replayMaxSteps (${config.replayMaxSteps}).`, 'Narrow the from_step/to_step range and retry in batches.');
            }
            let replayProvenanceEvidence;
            let replayRangeDigest;
            if (config.autonomyReplayProvenance === true) {
                const authorization = authorizeJournalReplayProvenance({ from, to, config });
                replayRangeDigest = authorization.rangeDigest;
                if (!authorization.ok) {
                    void journal.appendMarker({
                        kind: 'GUARD_BLOCKED',
                        guard: 'replay-provenance',
                        reason: authorization.decision.reasonCode,
                    }).catch(() => { });
                    return JSON.stringify({
                        status: 'FAILED',
                        state_anchor: {
                            error: 'replay-provenance-rejected',
                            reason_code: authorization.decision.reasonCode,
                            authority: authorization.decision.authority,
                            digest: authorization.decision.digest,
                            range: { from, to },
                            range_digest: authorization.rangeDigest,
                        },
                        execution_log: '',
                        next_step: 'Do NOT replay this sensitive or destructive journal range from untrusted memory. ' +
                            'Re-record it from a clean host-authorized run, or have the host bind trusted provenance to the exact current range.',
                    }, null, 2);
                }
                replayProvenanceEvidence = authorization.decision;
            }
            // Δ 纪元（断桥二）：宏级预检 —— 四律（边界/描述/凭据）有一步非法即整体
            // 拒发（fail-fast 不半执行）。融合注：danger 步的令牌审判不在此层 ——
            // 步级 replayOneTraced 与手工动作同律拦截（Δ 审计#1/ΝΩ-5/ΠΑΝ-15 执法册
            // 钉死步级回执与预留结算）；宏级 approval_token 作为步级令牌通道注入
            //（同律 run_skill 的新令牌覆盖旧录制令牌）。
            const gateCfg = config;
            const prescan = prescanReplay(steps, gateCfg);
            if (prescan.blocked) {
                const { index, assessment } = prescan.blocked;
                return toolErr('Replay rejected at gate.', `step #${index} (${steps[index].tool}) blocked [${assessment.kind}]: ${assessment.reason ?? ''}`, 'Fix the macro source (save_skill again from a clean run), or narrow from_step/to_step to skip the offending step.');
            }
            if (steps.some(step => step.tool === 'press_hotkey' || step.tool === 'switch_tab')) {
                let projected;
                try {
                    projected = projectPlannedHotkeyHolds(steps, await system.getInputHolds());
                }
                catch (error) {
                    return toolErr('Replay rejected at gate.', `[${SAFETY_GATE_BLOCK}] active input holds could not be verified — ${error?.message ?? String(error)}`, 'Check physical-service health and retry; no replay step was dispatched.');
                }
                for (let index = 0; index < projected.length; index++) {
                    const step = projected[index];
                    if (step.tool !== 'press_hotkey' && step.tool !== 'switch_tab')
                        continue;
                    const projectedKeys = step.args?.keys;
                    const decision = assertActionAllowed('press_hotkey', {
                        ...(step.args ?? {}),
                        keys: Array.isArray(projectedKeys) ? projectedKeys : [],
                    }, config);
                    if (!decision.allowed && !decision.dangerous && !decision.requiresApproval) {
                        return toolErr('Replay rejected at gate.', `[${SAFETY_GATE_BLOCK}] step #${index} (${step.tool}) blocked before any dispatch: ${decision.reason ?? 'unknown'}`, 'Release the conflicting held key or narrow the replay range; no replay step was dispatched.');
                    }
                }
            }
            let preexistingHoldIds = [];
            if (replayInputHoldEnabled(config) && steps.some(step => step.tool === 'release_hold')) {
                try {
                    preexistingHoldIds = (await loadReplayInputHoldBaseline(config, system)).map(hold => hold.hold_id);
                }
                catch {
                    return toolErr('Replay rejected at gate.', `[${SAFETY_GATE_BLOCK}] active input holds could not be verified — no replay step was dispatched.`, 'Check physical-service health and retry; recorded lease aliases remain unresolved.');
                }
            }
            const log = [];
            const createdHoldIds = new Set();
            const inputHoldTracker = new ReplayInputHoldTracker(preexistingHoldIds);
            let haltedInputHoldAnchor;
            // D-G5（重放公证）：轨迹见证采集 —— 步指纹序列 + 三态结局，回放完成时铸锚
            const witnessSteps = [];
            let halted = null;
            let haltGate = 'dead-step';
            const gated = config.verifyActions && !config.dryRun;
            // ΠΑΝ-15（崩溃窗口封堵）：步循环整体包防御式兜底 —— 此前循环内的取证
            // await（backend.captureProcessed：D-5 后端崩溃/网络抖动时 unwrapK 抛
            // PhysicalBackendError）落在 beginAttempt 预留与 settleReservedApproval
            // 结算**之间**，异常直接炸穿 execute：① 预留令牌永不结算 ⇒ 永久 in-flight
            //（ΝΩ-5 声称已修复的缺陷在崩溃窗口内原样复活）；② execution_log 全丢，
            // 模型拿到未结构化裸错误。修法：在途预留随手登记（pendingReservation），
            // 任何一环抛错 ⇒ 兜底 catch 先按 attemptFailed 结算（世界判决不可得 ⇒
            // 绝不 consume；令牌保留可重试，绝不悬账），再收敛为 PARTIAL_FAILURE
            // 结构化回执 —— 恢复「运行层绝不抛」宪法。
            let pendingReservation;
            // ΤΕΛ-3b：崩溃兜底结算的 hint 随行（预留形状与令牌同生命周期携带）
            let pendingReservationHint;
            let pendingLifecycle;
            let pendingReversibilityLane;
            let haltedReversibilityLane;
            let haltedCompensationAnchor = {};
            let compensationStep;
            let crashedAt = null;
            const settleCurrent = (input) => {
                if (pendingLifecycle) {
                    const final = pendingLifecycle.finalize(input);
                    if (config.actionSpineCompensationLifecycle === true) {
                        const anchor = compensationStateAnchor(final.compensation);
                        haltedCompensationAnchor = anchor.compensation ?? {};
                    }
                    haltedReversibilityLane = pendingReversibilityLane;
                    compensationStep = crashedAt?.index;
                    pendingLifecycle = undefined;
                    pendingReversibilityLane = undefined;
                    return final.settlement !== 'redemption-failed';
                }
                haltedReversibilityLane = pendingReversibilityLane;
                compensationStep = crashedAt?.index;
                pendingReversibilityLane = undefined;
                const settled = settleReservedApproval(pendingReservation, input.failed, input.reason ?? 'replay-step-settled', pendingReservationHint);
                pendingReservation = undefined;
                pendingReservationHint = undefined;
                return settled;
            };
            try {
                for (let i = 0; i < steps.length; i++) {
                    const entry = steps[i];
                    crashedAt = { index: i, tool: entry.tool }; // 兜底归因面：当前步（未到结算的异常归属）
                    haltedReversibilityLane = undefined;
                    haltedCompensationAnchor = {};
                    compensationStep = undefined;
                    // Y-6 场景门控：动作步前取指纹（观察型步骤无副作用，免门控开销）。
                    // 死步门控适用面（Σ-3 同律，本地立法 graft 进远程循环）：屏幕不变是
                    // 「正常语义」的步骤免判 ——
                    //   press_hotkey：剪贴板类（ctrl+c）无变化是常态，仅「变化即证据」类
                    //     热键（alt+tab/ctrl+v/alt+f4）入判（classifyHotkey 单源判决，
                    //     hotkeyFailureAlarm(sem, false) = 无变化是否构成警报）；
                    //   type_text：短文本上屏对全屏 dHash 是微澜（typeText 工具自认的
                    //     盲区），免判 —— 否则合法宏被「UI 分叉」冤杀。
                    // 门控保留给 click/scroll/drag 与变化即证据类热键。
                    const deadStepGateApplies = entry.tool === 'click_mouse' || entry.tool === 'scroll_page' || entry.tool === 'drag_mouse' ||
                        (entry.tool === 'press_hotkey' &&
                            hotkeyFailureAlarm(classifyHotkey(Array.isArray(entry.args?.keys) ? entry.args.keys : []), false));
                    const captureOptions = (entry.tool === 'click_mouse' || entry.tool === 'scroll_page' ||
                        entry.tool === 'drag_mouse' || entry.tool === 'press_hotkey') &&
                        typeof entry.args?.surface === 'string'
                        ? { metaOnly: true, wantHashes: true, surface: entry.args.surface }
                        : { metaOnly: true, wantHashes: true };
                    const evidenceCandidate = entry.tool === 'click_mouse' || entry.tool === 'scroll_page' ||
                        entry.tool === 'drag_mouse' || entry.tool === 'press_hotkey';
                    const before = gated && evidenceCandidate
                        ? await backend.captureProcessed(captureOptions)
                        : null;
                    // 宏级令牌通道（ΝΩ-5-I run_skill 同律）：参数令牌覆盖步内录制的旧令牌
                    //（一次性+TTL ⇒ 录制令牌到重放时刻必失效）；指纹/日志仍用原 entry
                    //（见证 = journal 链哈希，D-G5 防篡改身份不动）。
                    const dispatchEntry = args.approval_token
                        ? { ...entry, args: { ...(entry.args ?? {}), approval_token: args.approval_token } }
                        : entry;
                    const holdDispatchEntry = replayInputHoldEnabled(config) && entry.tool === 'release_hold'
                        && typeof dispatchEntry.args?.hold_id === 'string'
                        ? { ...dispatchEntry, args: { ...dispatchEntry.args, hold_id: inputHoldTracker.resolve(dispatchEntry.args.hold_id) } }
                        : dispatchEntry;
                    // ΝΩ-5：replayOneTraced 携带预留标记（reservedApprovalToken）—— 步终
                    // 按世界判决结算（见下方三处 settleReservedApproval）。ΤΕΛ-3b：
                    // reservedTargetHint 同行携带（绑定令牌 consume 的比对凭据）。
                    const stepped = config.actionSpineLifecycle === true
                        ? await replayOneLifecycle(holdDispatchEntry, config)
                        : { result: await replayOneTraced(holdDispatchEntry, config) };
                    const outcome = stepped.result;
                    inputHoldTracker.record(outcome);
                    haltedInputHoldAnchor = outcome.inputHold;
                    if (outcome.createdHoldId)
                        createdHoldIds.add(outcome.createdHoldId);
                    if (outcome.releasedHoldId)
                        createdHoldIds.delete(outcome.releasedHoldId);
                    if (outcome.releasedAllHolds)
                        createdHoldIds.clear();
                    pendingLifecycle = stepped.lifecycle;
                    pendingReversibilityLane = stepped.reversibilityLane;
                    pendingReservation = pendingLifecycle ? undefined : outcome.reservedApprovalToken;
                    pendingReservationHint = pendingLifecycle ? undefined : outcome.reservedTargetHint;
                    const line = outcome.line;
                    log.push(`#${entry.ts} ${entry.tool}: ${line}`);
                    witnessSteps.push({
                        index: i,
                        tool: entry.tool,
                        fingerprint: replayStepFingerprint(entry),
                        executed: replayStepExecuted(line),
                    });
                    await sleep(150); // 步间微歇，给 UI 响应时间
                    // Δ 纪元（审计#1）：安全闸门拦截 ⇒ fail-fast 中止 —— 宏的后续步骤建立在
                    // 被拦截的不可逆步骤之上，继续只会制造半途而废的世界状态（与 Y-6 死步
                    // 即停同律：诚实中止并报告分叉点）。
                    if (line.includes(SAFETY_GATE_BLOCK)) {
                        // 拦截步可能已在 lifecycle 中完成 pre-dispatch abort；finalize 幂等。
                        settleCurrent({ failed: true, worldVerified: null, available: false, reason: 'safety-gate' });
                        halted = { index: i, tool: entry.tool };
                        haltGate = 'safety-gate';
                        log.push(`  [GATE] step ${i} 重放被安全闸门拦截 — replay halted (dangerous/gated step was NOT executed)`);
                        break;
                    }
                    // 派发失败或已观察到的前台冲突即停；冲突臂的 API 可能已执行，绝不能
                    // 误报成“该步未执行”，后续键入也不得继续落入错误窗口。
                    if (line.startsWith('FAILED:')) {
                        const tabConflict = line.includes('[TAB_IDENTITY_CONFLICT]');
                        const effectConflict = line.includes('[FOREGROUND_CONFLICT]') || tabConflict;
                        const effectTarget = entry.tool === 'switch_tab' ? 'active-tab identity' : 'foreground';
                        settleCurrent({
                            failed: true,
                            worldVerified: false,
                            available: true,
                            reason: effectConflict ? `${effectTarget}-conflict` : 'step-failure',
                        });
                        halted = { index: i, tool: entry.tool };
                        haltGate = effectConflict ? 'effect-conflict' : 'step-failure';
                        log.push(effectConflict
                            ? `  [GATE] step ${i} ${effectTarget} CONFLICT — replay halted (the API may have executed, but independent observation contradicts the requested target)`
                            : `  [GATE] step ${i} dispatch FAILED — replay halted (the step did NOT execute)`);
                        break;
                    }
                    if (line.startsWith('UNVERIFIED:')) {
                        const effectTarget = entry.tool === 'switch_tab' ? 'active-tab identity' : 'foreground';
                        settleCurrent({
                            failed: true,
                            worldVerified: false,
                            available: true,
                            reason: `${effectTarget}-unverified`,
                        });
                        halted = { index: i, tool: entry.tool };
                        haltGate = 'effect-unverified';
                        log.push(`  [GATE] step ${i} ${effectTarget} UNVERIFIED — replay halted (the API may have executed; target identity is unknown)`);
                        break;
                    }
                    let worldChanged = null;
                    if (before?.dhash) {
                        const after = await backend.captureProcessed(captureOptions);
                        worldChanged = after.dhash ? !isDeadStep(before.dhash, after.dhash) : null;
                    }
                    const deadStep = deadStepGateApplies && worldChanged === false;
                    const unverifiedDispatchAccepted = config.dryRun === true ||
                        (config.verifyActions !== true && config.allowUnverifiedDangerous === true);
                    const dangerousApproval = stepped.dangerous === true || outcome.reservedApprovalToken !== undefined;
                    const approvalUnverified = dangerousApproval &&
                        worldChanged !== true && !unverifiedDispatchAccepted;
                    const approvalSettled = settleCurrent({
                        failed: deadStep || approvalUnverified,
                        worldVerified: unverifiedDispatchAccepted ? null : worldChanged === true,
                        available: !unverifiedDispatchAccepted && worldChanged !== null,
                        reason: deadStep ? 'dead-step' : approvalUnverified ? 'approval-effect-unverified' : 'replay-step-verified',
                    });
                    const approvalRedemptionFailed = dangerousApproval && !approvalSettled;
                    if (deadStep || approvalUnverified || approvalRedemptionFailed) {
                        halted = { index: i, tool: entry.tool };
                        haltGate = approvalRedemptionFailed
                            ? 'approval-redemption-failed'
                            : deadStep ? 'dead-step' : 'approval-unverified';
                        log.push(approvalRedemptionFailed
                            ? `  [GATE] step ${i} approval redemption failed — replay halted (the verified effect could not redeem consent)`
                            : deadStep
                                ? `  [GATE] step ${i} produced NO screen change — replay halted (the UI has diverged from the recorded scene)`
                                : `  [GATE] step ${i} dangerous effect is UNVERIFIED — replay halted (fresh same-surface world evidence unavailable; consent retained for retry)`);
                        break;
                    }
                }
            }
            catch (e) {
                // ΠΑΝ-15（崩溃窗口封堵）：取证/验证基础设施抛错 ⇒ 结算恒可达 —— 在途
                // 预留即使取证失败也按 attemptFailed 结算（世界效果不可知 ⇒ 保守续期
                // 而非验收式 consume，绝不悬账为永久 in-flight），随后诚实中止并申报
                // 归因（forensic-failure 与死步/闸门/派发失败三路同律的第四路）。
                settleCurrent({
                    failed: true,
                    worldVerified: null,
                    available: false,
                    reason: 'forensic-failure',
                });
                halted = crashedAt;
                haltGate = 'forensic-failure';
                log.push(`  [GATE] step ${crashedAt?.index ?? '?'} forensic failure — replay halted ` +
                    `(evidence capture threw: ${String(e?.message ?? e)}; the step MAY have executed but its world effect is unverified)`);
            }
            if (halted !== null && createdHoldIds.size > 0) {
                if (replayInputHoldEnabled(config)) {
                    const cleanup = await cleanupReplayInputHolds(inputHoldTracker.holdIds(), config, system);
                    for (const item of cleanup) {
                        if (item.ok)
                            inputHoldTracker.record({ releasedHoldId: item.holdId });
                        else
                            log.push('  [CLEANUP] input lease release failed — TTL remains the final fallback');
                    }
                }
                else {
                    for (const holdId of createdHoldIds) {
                        try {
                            await system.releaseHold(holdId);
                        }
                        catch (error) {
                            log.push(`  [CLEANUP] lease ${holdId} release failed — TTL remains the final fallback: ${error?.message ?? String(error)}`);
                        }
                    }
                }
            }
            // D-G5（重放公证接线）：回放完成（走完或 halt 诚实中止 —— 中止也是结局，
            // 照铸不讳）⇒ 把回放轨迹摘要（步指纹序列 + 三态结局 + 整体成败）铸入
            // notary 锚，走既有 anchorOnce 通道（endpoint 空 = 本地时间锚零网络，
            // 既有纪律保持；见证入锚的哈希域与时间戳摘要域 —— 防篡改同律）。
            // 公证缺席（宿主未装配 notary）或铸锚失败 ⇒ 诚实降级标注 —— 公证是旁路
            // 仪式，绝不阻断回放、绝不伪造 anchored。
            // 融合注：本地宏级 settleReplayApproval 验收面由步级 settleReservedApproval
            // 承担（ΝΩ-5 立法：步循环就是验收面 —— 死步/失败续期、成功 consume）；
            // settleReplayApproval 仍是 replayGate 出册函数（技能/沙箱通道消费）。
            const replayNotarization = await anchorReplayTrajectory({
                kind: 'replay-trajectory',
                version: 1,
                source: 'replay_actions',
                replayedSteps: witnessSteps.filter(s => s.executed === true).length,
                totalSteps: steps.length,
                success: halted === null,
                halt: halted === null ? null : { gate: haltGate, index: halted.index, tool: halted.tool },
                steps: witnessSteps,
            });
            if (halted) {
                const effectTarget = halted.tool === 'switch_tab' ? 'active-tab identity' : 'foreground';
                return JSON.stringify({
                    status: 'PARTIAL_FAILURE',
                    state_anchor: {
                        replayed_steps: halted.index,
                        total_steps: steps.length,
                        diverged_at_step: halted.index,
                        diverged_tool: halted.tool,
                        gate: haltGate === 'safety-gate'
                            ? 'pre-dispatch safety gate (approval/risk) — 重放被安全闸门拦截'
                            : haltGate === 'step-failure'
                                ? 'step dispatch failure (system-layer exception) — 该步未执行即失败'
                                : haltGate === 'effect-conflict'
                                    ? `${effectTarget} effect conflict — switch API may have executed, but independent observation contradicts the requested target`
                                    : haltGate === 'effect-unverified'
                                        ? `${effectTarget} effect unverified — switch API may have executed, but independent identity evidence is unavailable`
                                        : haltGate === 'forensic-failure'
                                            // ΠΑΝ-15：取证基础设施故障（D-5 后端崩溃/传输抖动）—— 与世界分
                                            // 叉、派发失败、闸门拦截并列的第四路诚实归因，绝不误报为任一旧因
                                            ? 'forensic failure (evidence capture threw after dispatch) — 取证链断裂，步效果未经世界判决'
                                            : haltGate === 'approval-redemption-failed'
                                                ? 'dangerous step effect verified but approval redemption failed — consent was not consumed'
                                                : haltGate === 'approval-unverified'
                                                    ? 'dangerous step effect unverified — fresh same-surface world evidence unavailable; approval retained for retry'
                                                    : 'per-step scene hash (dHash dead-step detection)',
                        notarization: replayNotarization,
                        ...(replayProvenanceEvidence === undefined ? {} : {
                            replay_provenance: {
                                decision: 'allowed',
                                reason_code: replayProvenanceEvidence.reasonCode,
                                authority: replayProvenanceEvidence.authority,
                                digest: replayProvenanceEvidence.digest,
                                range_digest: replayRangeDigest,
                            },
                        }),
                        ...(haltedReversibilityLane ? { reversibility_lane: haltedReversibilityLane } : {}),
                        ...(Object.keys(haltedCompensationAnchor).length > 0
                            ? { compensation: haltedCompensationAnchor, compensation_step: compensationStep }
                            : {}),
                        ...(haltedInputHoldAnchor !== undefined ? { input_hold: haltedInputHoldAnchor } : {}),
                        ...(inputHoldTracker.anchors().length > 0 ? { input_holds: inputHoldTracker.anchors() } : {}),
                    },
                    execution_log: log.join('\n'),
                    next_step: haltGate === 'safety-gate'
                        ? 'REPLAY HALTED: a step was BLOCKED by the safety gate (irreversible target without a valid approval ' +
                            'token, or gated input) and was NOT executed. Re-run that step live via click_mouse/type_text with ' +
                            'proper user consent (request_approval → grant_approval), then continue the remaining steps manually.'
                        : haltGate === 'step-failure'
                            ? 'REPLAY HALTED: a step FAILED to dispatch (system-layer exception — the action did NOT execute; ' +
                                'see execution_log for the error). take_screenshot to inspect the current state, re-run the failed ' +
                                'step live, then continue the remaining steps.'
                            : haltGate === 'effect-conflict' || haltGate === 'effect-unverified'
                                ? `REPLAY HALTED: the switch API may have executed, but the requested ${effectTarget} was ` +
                                    (haltGate === 'effect-conflict' ? 'contradicted by independent observation' : 'not verifiable') +
                                    `. Call take_screenshot to identify the actual ${effectTarget} before any further input; do not assume ` +
                                    'the target was reached and do not continue the macro or repeat the switch blindly.'
                                : haltGate === 'forensic-failure'
                                    // ΠΑΝ-15：取证故障 ≠ 世界分叉 —— 指引先查 D-5 服务健康再核世界态，
                                    // 绝不诱导模型按「UI 已分叉」误诊
                                    ? 'REPLAY HALTED: the evidence-capture chain threw (physical backend / transport failure) — the ' +
                                        'step MAY have executed but its effect is UNVERIFIED. Check the D-5 physical service health, ' +
                                        'then take_screenshot to inspect the actual world state before re-running anything.'
                                    : haltGate === 'approval-redemption-failed'
                                        ? 'REPLAY HALTED: the dangerous step produced verified world change, but its approval could not be redeemed. ' +
                                            'Inspect the consent/binding mismatch with take_screenshot; do not execute later steps blindly.'
                                        : haltGate === 'approval-unverified'
                                            ? 'REPLAY HALTED: the dangerous step was not verified on its target surface. ' +
                                                'The approval token was retained for retry. Take_screenshot and inspect the actual world before retrying or continuing.'
                                            : 'REPLAY HALTED: a step produced zero screen change — the current UI no longer matches the scene ' +
                                                'where this macro was recorded. take_screenshot, re-record the affected steps (save_skill), and replay the rest.',
                }, null, 2);
            }
            return toolOk(`Replayed ${steps.length} action(s).`, { replayed_steps: steps.length, detail: log, notarization: replayNotarization,
                ...(replayProvenanceEvidence === undefined ? {} : {
                    replay_provenance: {
                        decision: 'allowed',
                        reason_code: replayProvenanceEvidence.reasonCode,
                        authority: replayProvenanceEvidence.authority,
                        digest: replayProvenanceEvidence.digest,
                        range_digest: replayRangeDigest,
                    },
                }),
                ...(inputHoldTracker.anchors().length > 0 ? { input_holds: inputHoldTracker.anchors() } : {}) }, "Call 'take_screenshot' to verify the final state matches the expected outcome.");
        },
    });
}
/** 预留令牌的步终结算。世界判决失败时释放预留；阳性兑换失败时也释放，
 *  并由调用方停链。token 缺席视为无需结算。 */
function settleReservedApproval(token, failed, reason, hint) {
    if (token === undefined)
        return true;
    if (failed) {
        try {
            return approval.attemptFailed(token, reason).valid;
        }
        catch {
            return false;
        }
    }
    try {
        if (approval.consume(token, hint))
            return true;
    }
    catch { /* 兑换异常按失败结算，绝不悬置 in-flight 预留 */ }
    try {
        approval.attemptFailed(token, 'approval redemption failed');
    }
    catch { /* 结算自身故障不穿透重放运行层 */ }
    return false;
}
const INPUT_HOLD_FACES = new Set([
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit',
]);
const INPUT_HOLD_WRITES = new Set(['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds']);
async function effectiveGateArgs(tool, a) {
    if (tool !== 'press_hotkey')
        return a;
    const keys = Array.isArray(a.keys) ? a.keys : [];
    const surface = typeof a.surface === 'string' ? a.surface : undefined;
    return { ...a, keys: await system.effectiveHotkeyKeys(keys, surface) };
}
const REPLAY_GATE_WRITES = new Set([
    'click_mouse', 'type_text', 'press_hotkey', 'drag_mouse',
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds',
]);
const REPLAY_LIFECYCLE_WRITES = new Set([
    'click_mouse', 'move_mouse', 'type_text', 'scroll_page', 'press_hotkey', 'drag_mouse',
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds',
    'switch_tab', 'switch_window', 'open_url',
]);
/** opt-in 重放生命周期入口；非物理/跳过/默认关路径逐字节回到旧 executor。 */
export async function replayOneLifecycle(entry, config, opts = {}) {
    if (config?.actionSpineLifecycle !== true || config?.dryRun === true || !REPLAY_LIFECYCLE_WRITES.has(entry.tool)) {
        return { result: await replayOneTraced(entry, config) };
    }
    const a = entry.args ?? {};
    let gateArgs = opts.gateArgs ?? a;
    try {
        if (opts.gateArgs === undefined)
            gateArgs = await effectiveGateArgs(entry.tool, a);
    }
    catch (error) {
        return {
            result: {
                line: `FAILED: [${SAFETY_GATE_BLOCK}] active input holds could not be verified — ${error?.message ?? String(error)}`,
            },
        };
    }
    const gate = REPLAY_GATE_WRITES.has(entry.tool)
        ? assertActionAllowed(entry.tool, gateArgs, config)
        : undefined;
    if (replayInputHoldEnabled(config) && isReplayInputHoldWrite(entry.tool)) {
        if (gate !== undefined && !gate.allowed) {
            return {
                result: {
                    line: `FAILED: [${SAFETY_GATE_BLOCK}] 重放被安全闸门拦截 (${gate.reason}) — replayed journal/skill steps ` +
                        'pass through the SAME approval/risk gates as live tool calls; re-run this step live via the real tool ' +
                        'with a valid approval_token (or user-entered credentials for sensitive input).',
                },
            };
        }
        const receipt = await executeReplayInputHold(entry, config, system);
        return {
            result: {
                line: receipt.line,
                ...(receipt.createdHoldId !== undefined ? { createdHoldId: receipt.createdHoldId } : {}),
                ...(receipt.releasedHoldId !== undefined ? { releasedHoldId: receipt.releasedHoldId } : {}),
                ...(receipt.releasedAllHolds !== undefined ? { releasedAllHolds: receipt.releasedAllHolds } : {}),
                ...(receipt.inputHold !== undefined ? { inputHold: receipt.inputHold } : {}),
            },
        };
    }
    const dangerous = gate?.allowed === true && gate.dangerous === true &&
        typeof a.approval_token === 'string' && a.approval_token.length > 0;
    const token = dangerous ? a.approval_token : undefined;
    const targetHint = dangerous ? replayTargetHintOf(entry.tool, gateArgs) : undefined;
    const compensation = await prepareReplayCompensation({
        tool: entry.tool,
        args: gateArgs,
        token,
        dangerous,
        lifecycleEnabled: true,
        dryRun: false,
        config,
    });
    if (!compensation.ok) {
        return {
            result: { line: replayCompensationFailureLine(compensation) },
            dangerous,
            ...(compensation.reversibilityLane ? { reversibilityLane: compensation.reversibilityLane } : {}),
        };
    }
    const lifecycle = await runActionLifecycleDeferred({
        token,
        dangerous,
        targetHint,
        escrowPlanId: compensation.escrowPlanId,
        prepare: async () => ({
            escrowPlanId: compensation.escrowPlanId,
            escrowSemantics: compensation.escrowSemantics,
        }),
        actionKey: `replay:${entry.tool}`,
        dryRun: false,
        verifyActions: config?.verifyActions === true,
        allowUnverifiedDangerous: config?.allowUnverifiedDangerous === true,
        audit: config?.actionSpineLifecycleAudit === true,
        durable: config?.actionSpineLifecycleDurable === true,
        dispatch: async (boundary) => replayOneTraced(entry, config, {
            approvalReserved: true,
            gateArgs,
            onDispatchBoundary: () => boundary.markDispatched(),
        }),
    });
    const bindingFields = {
        ...(compensation.reversibilityLane ? { reversibilityLane: compensation.reversibilityLane } : {}),
        ...(compensation.escrowPlanId !== undefined ? { escrowPlanId: compensation.escrowPlanId } : {}),
        ...(compensation.escrowSemantics !== undefined ? { escrowSemantics: compensation.escrowSemantics } : {}),
    };
    const result = lifecycle.value ?? {
        line: lifecycle.ok
            ? 'FAILED: replay lifecycle produced no step result'
            : lifecycle.error === 'attempt-in-flight-or-budget-exhausted'
                ? `FAILED: [${SAFETY_GATE_BLOCK}] 重放被安全闸门拦截 (attempt-in-flight-or-budget-exhausted) — ` +
                    "the approval token's retry budget is exhausted or another attempt is still in flight."
                : `FAILED: ${lifecycle.error ?? 'replay lifecycle failed'}`,
    };
    if (lifecycle.ok && !lifecycle.boundaryCrossed &&
        !result.line.startsWith('SKIPPED') && !result.line.startsWith('OBSERVED:') &&
        !result.line.startsWith('OK (model-side')) {
        return {
            result: { ...result, line: `FAILED: ${result.line} — replay dispatch boundary was not crossed` },
            lifecycle,
            dangerous,
            ...bindingFields,
        };
    }
    return { result, lifecycle, dangerous, ...bindingFields };
}
export async function replayOneTraced(entry, config, opts = {}) {
    const a = entry.args ?? {};
    const markBoundary = () => opts.onDispatchBoundary?.();
    // ΝΩ-5：预留簿记前置到 try 外 —— catch 路径标记随身携带（异常 ⇒ 调用方按
    // FAILED 结算 attemptFailed，预留不悬账；与 clickElement/clickMouse 的
    // attemptReserved 前置同律）。
    let reservedApprovalToken;
    // ΤΕΛ-3b：预留形状随结果携带（步终结算 consume 的比对凭据）
    let reservedTargetHint;
    const traced = (line, hold = {}) => reservedApprovalToken === undefined
        ? { line, ...hold }
        : { line, ...hold, reservedApprovalToken, ...(reservedTargetHint !== undefined ? { reservedTargetHint } : {}) };
    try {
        if (INPUT_HOLD_FACES.has(entry.tool)) {
            const verdict = validateActionChainInput([{ kind: entry.tool, args: a }]);
            if (!verdict.ok)
                return traced(`FAILED: ${verdict.reason}`);
        }
        // Reject ephemeral image-local references before approval validation/reservation or physical calls.
        if (entry.tool === 'click_mouse' &&
            (a.screenshot_id !== undefined ||
                (a.coordinate_space !== undefined && a.coordinate_space !== 'full_screen' && a.coordinate_space !== 'surface') ||
                (a.coordinate_space === 'surface' &&
                    (typeof a.surface !== 'string' || !/^(host:\d+|android:.+)$/.test(a.surface))))) {
            return { line: `FAILED: [${SAFETY_GATE_BLOCK}] 重放被安全闸门拦截 — click_mouse replay requires full_screen ` +
                    'coordinates or an explicit surface without screenshot_id. Screenshot references are ephemeral; take_screenshot to re-observe and ' +
                    're-ground this click live via click_mouse instead of replaying an old screenshot reference.' };
        }
        // ΠΑΝ-12/13 侧门同律：执行器闸门覆盖全部四物理写动词（click/type/hotkey/drag）——
        // 与手工工具同一事实源 assertActionAllowed。此前只闸 click/type：press_hotkey
        // 直派 system.pressHotkey（键盘侧门复活 —— enter 激活危险默认钮零审批 / 敏感焦点
        // ctrl+v 凭据粘贴），drag_mouse 危险律在 replay_actions 路径被丢弃（prescan 只消费
        // blocked、执行器不闸 drag）。scroll/switch_*/open_url 等非 ActionKind 动词各有其律。
        let gate;
        let gatedHotkeyKeys = null;
        if (entry.tool === 'click_mouse' || entry.tool === 'type_text' ||
            entry.tool === 'press_hotkey' || entry.tool === 'drag_mouse' || INPUT_HOLD_WRITES.has(entry.tool)) {
            const gateArgs = opts.gateArgs ?? await effectiveGateArgs(entry.tool, a);
            gate = assertActionAllowed(entry.tool, gateArgs, config);
            if (entry.tool === 'press_hotkey')
                gatedHotkeyKeys = [...gateArgs.keys];
            if (!gate.allowed) {
                return { line: `FAILED: [${SAFETY_GATE_BLOCK}] 重放被安全闸门拦截 (${gate.reason}) — replayed journal/skill steps ` +
                        'pass through the SAME approval/risk gates as live tool calls; re-run this step live via the real tool ' +
                        'with a valid approval_token (or user-entered credentials for sensitive input).' };
            }
            // 带有效令牌的危险重放步：派发前预留尝试预算（审计#2 同律 —— 重放不经
            // clickMouse 的验收链路，预算即预算）；在途/耗尽 ⇒ 拦截，不派发。
            // ΝΩ-5：预留标记随结果携带 —— 步循环在步终按世界判决结算（本函数
            // 自身不 consume/attemptFailed，结算权在能看到死步/失败事实的调用方）。
            // ΤΕΛ-3b：beginAttempt 携 targetHint（此前裸调 —— 绑定令牌的重放兑换在
            // 预留处恒被 target-hint-required 拒绝）；形状 = replayTargetHintOf（与
            // actionGate validate / 步终 consume 同一标准）。
            // click/drag/hotkey 同走预留-结算；hint 与 actionGate validate、步终 consume
            // 使用同一 canonical 形状，surface 与 context_description 不漂移。
            if ((entry.tool === 'click_mouse' || entry.tool === 'drag_mouse' || entry.tool === 'press_hotkey') &&
                gate.dangerous && a.approval_token) {
                if (!config?.dryRun && config?.verifyActions !== true && config?.allowUnverifiedDangerous !== true) {
                    return { line: `FAILED: [${SAFETY_GATE_BLOCK}] 重放被安全闸门拦截 (effect-verification-required) — ` +
                            'dangerous approval-token replay requires before/after world evidence; verifyActions=false alone cannot bypass acceptance. ' +
                            'Re-enable verifyActions=true or explicitly set allowUnverifiedDangerous=true to accept the legacy unverified-dispatch dialect.' };
                }
                if (!opts.approvalReserved) {
                    const hint = replayTargetHintOf(entry.tool, gateArgs);
                    if (!approval.beginAttempt(String(a.approval_token), { target: hint })) {
                        return { line: `FAILED: [${SAFETY_GATE_BLOCK}] 重放被安全闸门拦截 (attempt-in-flight-or-budget-exhausted) — ` +
                                "the approval token's retry budget is exhausted or another attempt is still in flight." };
                    }
                    reservedApprovalToken = String(a.approval_token);
                    reservedTargetHint = hint;
                }
            }
        }
        if (replayInputHoldEnabled(config) && isReplayInputHoldWrite(entry.tool)) {
            const receipt = await executeReplayInputHold(entry, config ?? {}, system);
            return traced(receipt.line, {
                ...(receipt.createdHoldId !== undefined ? { createdHoldId: receipt.createdHoldId } : {}),
                ...(receipt.releasedHoldId !== undefined ? { releasedHoldId: receipt.releasedHoldId } : {}),
                ...(receipt.releasedAllHolds !== undefined ? { releasedAllHolds: receipt.releasedAllHolds } : {}),
                ...(receipt.inputHold !== undefined ? { inputHold: receipt.inputHold } : {}),
            });
        }
        switch (entry.tool) {
            case 'click_mouse': {
                const clickCount = a.click_count === undefined ? 1 : a.click_count;
                if (clickCount !== 1 && clickCount !== 2)
                    return traced('FAILED: click_count must be integer 1 or 2');
                const modifiers = normalizePointerModifiers(a.modifiers);
                if (!modifiers.ok)
                    return traced(`FAILED: modifiers invalid: ${modifiers.reason}`);
                if (a.surface !== undefined) {
                    if (typeof a.surface !== 'string')
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    markBoundary();
                    if (modifiers.modifiers?.length) {
                        if (clickCount === 2)
                            await system.clickMouseSurface(a.x, a.y, a.button ?? 'left', a.surface, 2, modifiers.modifiers);
                        else
                            await system.clickMouseSurface(a.x, a.y, a.button ?? 'left', a.surface, 1, modifiers.modifiers);
                    }
                    else if (clickCount === 2)
                        await system.clickMouseSurface(a.x, a.y, a.button ?? 'left', a.surface, 2);
                    else
                        await system.clickMouseSurface(a.x, a.y, a.button ?? 'left', a.surface);
                }
                else {
                    // 尺寸只取一次：两次独立异步读在分辨率切换间隙会用不同比例映射 x/y
                    const s = await system.getScreenSize(true);
                    const pixel = normalizedToPixel(a.x, a.y, s);
                    markBoundary();
                    if (modifiers.modifiers?.length) {
                        if (clickCount === 2)
                            await system.clickMouse(pixel.x, pixel.y, a.button ?? 'left', 2, modifiers.modifiers, s);
                        else
                            await system.clickMouse(pixel.x, pixel.y, a.button ?? 'left', 1, modifiers.modifiers, s);
                    }
                    else if (clickCount === 2)
                        await system.clickMouse(pixel.x, pixel.y, a.button ?? 'left', 2, undefined, s);
                    else
                        await system.clickMouse(pixel.x, pixel.y, a.button ?? 'left', 1, undefined, s);
                }
                return traced('clicked');
            }
            case 'move_mouse': {
                const x = Number(a.x), y = Number(a.y), durationMs = a.duration_ms ?? 0;
                if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
                    return traced('FAILED: move_mouse requires finite x/y in [0,1]');
                }
                if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0 || durationMs > 2000) {
                    return traced('FAILED: move_mouse requires duration_ms in [0,2000]');
                }
                if (config?.dryRun === true) {
                    return traced(`SKIPPED (model-side dry-run) move_mouse (${x},${y})`);
                }
                const size = await system.getScreenSize(true);
                const pixel = normalizedToPixel(x, y, size);
                markBoundary();
                await system.moveMouse(pixel.x, pixel.y, durationMs);
                return traced('moved without clicking');
            }
            case 'type_text':
                if (a.surface !== undefined) {
                    if (typeof a.surface !== 'string')
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    markBoundary();
                    await system.typeText(a.text ?? '', a.clearFirst ?? false, a.surface);
                }
                else {
                    markBoundary();
                    await system.typeText(a.text ?? '', a.clearFirst ?? false);
                }
                return traced('typed');
            case 'scroll_page':
                if (a.surface !== undefined) {
                    if (typeof a.surface !== 'string')
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    markBoundary();
                    await system.scroll(a.direction ?? 'down', a.amount ?? 5, a.surface);
                }
                else {
                    markBoundary();
                    await system.scroll(a.direction ?? 'down', a.amount ?? 5);
                }
                return traced('scrolled');
            case 'press_hotkey': {
                const dispatchGuard = async (effectiveKeys) => {
                    const finalGate = assertActionAllowed('press_hotkey', { ...a, keys: [...effectiveKeys] }, config);
                    if (!finalGate.allowed) {
                        throw new Error(`[${SAFETY_GATE_BLOCK}] ${finalGate.reason}: ${effectiveKeys.join('+')}`);
                    }
                    if (gatedHotkeyKeys === null || effectiveKeys.length !== gatedHotkeyKeys?.length
                        || effectiveKeys.some((key, index) => key !== gatedHotkeyKeys?.[index])) {
                        throw new Error(`[${SAFETY_GATE_BLOCK}] hotkey-holds-changed: effective keys changed after approval`);
                    }
                    markBoundary();
                };
                if (a.surface !== undefined) {
                    if (typeof a.surface !== 'string')
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    await system.pressHotkey(a.keys ?? [], a.surface, dispatchGuard);
                }
                else {
                    await system.pressHotkey(a.keys ?? [], undefined, dispatchGuard);
                }
                return traced('hotkey pressed');
            }
            case 'drag_mouse': {
                const start = { x: a.startX, y: a.startY };
                const end = { x: a.endX, y: a.endY };
                const modifiers = normalizePointerModifiers(a.modifiers);
                if (!modifiers.ok)
                    return traced(`FAILED: modifiers invalid: ${modifiers.reason}`);
                if (a.surface !== undefined) {
                    if (typeof a.surface !== 'string')
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    markBoundary();
                    if (modifiers.modifiers?.length)
                        await system.dragMouseSurface(start, end, a.surface, modifiers.modifiers);
                    else
                        await system.dragMouseSurface(start, end, a.surface);
                }
                else {
                    const s = await system.getScreenSize(true);
                    const startPixel = normalizedToPixel(start.x, start.y, s);
                    const endPixel = normalizedToPixel(end.x, end.y, s);
                    markBoundary();
                    if (modifiers.modifiers?.length) {
                        await system.dragMouse(startPixel, endPixel, modifiers.modifiers, s);
                    }
                    else {
                        await system.dragMouse(startPixel, endPixel, undefined, s);
                    }
                }
                return traced('dragged');
            }
            case 'hold_key': {
                if (config?.dryRun !== true)
                    markBoundary();
                const value = await system.holdKey(a.key, a.ttl_ms ?? 30000, undefined, config?.dryRun === true);
                if (config?.dryRun === true)
                    return traced(`SKIPPED (model-side dry-run) ${JSON.stringify(value)}`);
                return value.held === true && typeof value.hold_id === 'string'
                    ? traced(JSON.stringify(value), { createdHoldId: value.hold_id }) : traced(`FAILED: ${JSON.stringify(value)}`);
            }
            case 'hold_mouse': {
                if (config?.dryRun !== true)
                    markBoundary();
                const value = await system.holdMouse(a.button ?? 'left', a.ttl_ms ?? 30000, undefined, config?.dryRun === true);
                if (config?.dryRun === true)
                    return traced(`SKIPPED (model-side dry-run) ${JSON.stringify(value)}`);
                return value.held === true && typeof value.hold_id === 'string'
                    ? traced(JSON.stringify(value), { createdHoldId: value.hold_id }) : traced(`FAILED: ${JSON.stringify(value)}`);
            }
            case 'release_hold': {
                if (config?.dryRun !== true)
                    markBoundary();
                const value = await system.releaseHold(a.hold_id, undefined, config?.dryRun === true);
                if (config?.dryRun === true)
                    return traced(`SKIPPED (model-side dry-run) ${JSON.stringify(value)}`);
                return value.released === true
                    ? traced(JSON.stringify(value), { releasedHoldId: value.hold_id })
                    : traced(`FAILED: ${JSON.stringify(value)}`);
            }
            case 'release_all_holds': {
                if (config?.dryRun !== true)
                    markBoundary();
                const value = await system.releaseAllHolds(a.reason ?? 'explicit', undefined, config?.dryRun === true);
                if (config?.dryRun === true)
                    return traced(`SKIPPED (model-side dry-run) ${JSON.stringify(value)}`);
                return traced(JSON.stringify(value), { releasedAllHolds: true });
            }
            case 'input_holds':
                return traced(`OBSERVED: input_holds ${JSON.stringify(config?.dryRun === true ? [] : await system.getInputHolds())}`);
            case 'input_hold_audit':
                return traced(`OBSERVED: input_hold_audit ${JSON.stringify(config?.dryRun === true ? [] : await system.getInputHoldAudit())}`);
            case 'switch_tab': {
                let surface;
                if (a.surface !== undefined) {
                    if (typeof a.surface !== 'string')
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    try {
                        parseSurfaceId(a.surface);
                        surface = a.surface.trim();
                    }
                    catch {
                        return traced('FAILED: invalid surface id (expected host:<index> or android:<serial>)');
                    }
                }
                const observed = await observeTabSwitch(() => backend.captureTabIdentityElements(surface), () => {
                    markBoundary();
                    return system.pressHotkey(a.direction === 'previous' ? ['ctrl', 'shift', 'tab'] : ['ctrl', 'tab'], surface);
                });
                const { before, after } = observed.identity;
                const activeTab = (snapshot) => snapshot.status === 'observed'
                    ? snapshot.tabs[snapshot.activeIndex] ?? '?'
                    : snapshot.status;
                if (observed.identity.outcome === 'unchanged') {
                    return traced(`FAILED: [TAB_IDENTITY_CONFLICT] shortcut delivered but active tab stayed "${activeTab(before)}"`);
                }
                if (observed.identity.outcome === 'ambiguous' || observed.identity.outcome === 'unavailable') {
                    return traced(`UNVERIFIED: [TAB_IDENTITY_${observed.identity.outcome.toUpperCase()}] API may have executed; ` +
                        `before=${activeTab(before)}; after=${after ? activeTab(after) : 'not-observed'}`);
                }
                return traced(`tab switched (active tab identity: "${activeTab(before)}" -> "${activeTab(after)}")`);
            }
            case 'switch_window': {
                const windowId = typeof a.windowId === 'string' ? a.windowId : '';
                if (windowId) {
                    markBoundary();
                    const switched = await system.switchWindowById(windowId);
                    await sleep(400);
                    const proof = await observeForegroundHandoffById(windowId, switched.matched ?? null);
                    if (proof.evidence !== 'unavailable' && !proof.verified) {
                        return traced(`FAILED: [FOREGROUND_CONFLICT] Window switch API succeeded, but foreground window id does NOT match ` +
                            `"${windowId}". Observed: "${proof.foreground_window_id ?? 'unavailable'}". Replay halted before any dependent input.`);
                    }
                    if (!proof.verified) {
                        return traced(`UNVERIFIED: Window switch API succeeded for "${windowId}", but foreground handoff is unavailable. ` +
                            'Do not assume the requested target is focused; replay halted before any dependent input.');
                    }
                    return traced(`window switched (foreground verified by ${proof.evidence}: ` +
                        `"${proof.foreground_title ?? proof.foreground_window_id}")`);
                }
                const titleKeyword = String(a.titleKeyword ?? '');
                markBoundary();
                await system.switchWindowByTitle(titleKeyword);
                await sleep(400);
                const proof = await observeForegroundHandoff(titleKeyword);
                if (proof.evidence !== 'unavailable' && !proof.verified) {
                    return traced(`FAILED: [FOREGROUND_CONFLICT] Window switch API succeeded, but foreground title does NOT contain ` +
                        `"${titleKeyword}". Observed: "${proof.foreground_title}". Replay halted before any dependent input.`);
                }
                if (!proof.verified) {
                    return traced(`UNVERIFIED: Window switch API succeeded for "${titleKeyword}", but foreground handoff is unavailable. ` +
                        'Do not assume the requested target is focused; replay halted before any dependent input.');
                }
                return traced(`window switched (foreground verified by ${proof.evidence}: "${proof.foreground_title}")`);
            }
            case 'open_url': {
                // ΠΑΝ-16（open_url 重放契约）：journal 的 ACTION_TOOLS 立法 open_url 可
                // 重放（同 URL 再跳），但重放内核此前无此分支（default ⇒ SKIPPED），而
                // run_skill 把 SKIPPED 计 failed ⇒ 以 open_url 开头的技能结构性永远失败、
                // 可靠度单调衰减直至被排练门禁封死。修法：重放 = 安全重发 —— 走与
                // open_url 工具完全相同的 urlSense 安检阶梯（scheme 白名单 http/https、
                // 包裹/尾随标点剥离、自由文本提取），过闸后经 system.openUrl 派发
                //（跳转是幂等导航动作：同 URL 再跳回到同一页）。安检不能过（scheme
                // 拒绝/歧义/URL 缺席）⇒ 诚实降级为 verified-absent（SKIPPED 方言 +
                // 拒因 —— URL 未重发、非失败），由调用方按跳过处理（replay_actions 的
                // executed=null 三态 / run_skill 的不计失败步）。
                const raw = typeof a.url === 'string' ? a.url : '';
                let verdict = normalizeUrlCandidate(raw);
                if (verdict.kind === 'refused') {
                    const candidates = extractUrls(raw);
                    if (candidates.length === 1) {
                        verdict = { kind: 'ok', url: candidates[0] };
                    }
                    else if (candidates.length > 1) {
                        return traced(`SKIPPED (open_url replay refused: ${candidates.length} URL candidates — ` +
                            'ambiguity is never resolved by coin flip; re-run open_url live with exactly ONE of them)');
                    }
                }
                if (verdict.kind === 'refused') {
                    return traced(`SKIPPED (open_url replay refused: ${verdict.reason})`);
                }
                markBoundary();
                await system.openUrl(verdict.url);
                return traced(`reopened ${verdict.url}`);
            }
            case 'click_element':
                return traced('SKIPPED (element-ID tools depend on runtime cache; replay with click_mouse coordinates instead)');
            case 'dismiss_popup':
                // 纯模型侧恢复指令（无机械动作）—— 宏里是无害占位，不作为失败计
                return traced('OK (model-side recovery instruction; nothing to execute)');
            default:
                return traced(`SKIPPED (unsupported for replay: ${entry.tool})`);
        }
    }
    catch (e) {
        return traced(`FAILED: ${e.message}`);
    }
}
/** 单步重放的世界证据结算面；默认重放与技能通道共用。 */
export async function replayOneVerified(entry, config) {
    const a = entry.args ?? {};
    const physical = entry.tool === 'click_mouse' || entry.tool === 'drag_mouse' || entry.tool === 'press_hotkey';
    let gateArgs = a;
    try {
        gateArgs = await effectiveGateArgs(entry.tool, a);
    }
    catch (error) {
        return { line: `FAILED: [${SAFETY_GATE_BLOCK}] active input holds could not be verified — ${error?.message ?? String(error)}` };
    }
    const decision = physical ? assertActionAllowed(entry.tool, gateArgs, config) : undefined;
    const dangerous = decision?.allowed === true && decision.dangerous === true &&
        typeof a.approval_token === 'string' && a.approval_token.length > 0;
    const verify = dangerous && config?.verifyActions === true && config?.dryRun !== true;
    const surface = typeof a.surface === 'string' ? a.surface : undefined;
    const capture = async () => {
        try {
            const frame = await backend.captureProcessed({
                metaOnly: true,
                wantHashes: true,
                ...(surface !== undefined ? { surface } : {}),
            });
            if (surface !== undefined && frame.surface !== surface)
                return null;
            return frame.dhash ? { hash: frame.dhash } : null;
        }
        catch {
            return null;
        }
    };
    const before = verify ? await capture() : null;
    if (config?.actionSpineLifecycle === true) {
        const { result, lifecycle, reversibilityLane } = await replayOneLifecycle(entry, config, { gateArgs });
        let compensationAnchor = {};
        const decorate = (value) => ({
            ...value,
            ...(reversibilityLane ? { reversibilityLane } : {}),
            ...compensationAnchor,
        });
        if (!lifecycle)
            return decorate(result);
        const finalize = (input) => {
            const final = lifecycle.finalize(input);
            if (config?.actionSpineCompensationLifecycle === true) {
                compensationAnchor = compensationStateAnchor(final.compensation);
            }
            return final;
        };
        if (!lifecycle.ok)
            return decorate(result);
        if (result.line.startsWith('FAILED:') || result.line.startsWith('UNVERIFIED:') || result.line.includes(SAFETY_GATE_BLOCK)) {
            finalize({ worldVerified: false, available: true, reason: 'replay-step-failed' });
            return decorate(result);
        }
        if (!lifecycle.boundaryCrossed) {
            finalize({ worldVerified: null, available: false, reason: 'replay-step-not-dispatched' });
            return decorate(result.line.startsWith('SKIPPED') || result.line.startsWith('OBSERVED:')
                ? result
                : { ...result, line: `FAILED: ${result.line} — replay dispatch boundary was not crossed` });
        }
        if (!verify) {
            const final = finalize({ worldVerified: null, available: false, reason: 'explicit-unverified-dispatch' });
            if (final.settlement === 'redemption-failed') {
                return decorate({ ...result, line: `FAILED: ${result.line} — approval redemption failed after explicit unverified dispatch` });
            }
            return decorate(result);
        }
        const after = before?.hash ? await capture() : null;
        const changed = before?.hash && after?.hash ? !isDeadStep(before.hash, after.hash) : null;
        const final = finalize({
            worldVerified: changed === true,
            available: changed !== null,
            reason: changed === false
                ? 'approval-effect-refuted'
                : changed === null ? 'approval-effect-unverified' : 'replay-step-verified',
        });
        if (final.settlement === 'redemption-failed') {
            return decorate({ ...result, line: `FAILED: ${result.line} — approval redemption failed after verified world change` });
        }
        if (changed !== true) {
            return decorate({
                ...result,
                line: changed === false
                    ? `FAILED: ${result.line} — approval effect refuted (NO screen change on target surface); consent retained for retry`
                    : `UNVERIFIED: ${result.line} — approval effect unverified (fresh same-surface evidence unavailable); consent retained for retry`,
            });
        }
        return decorate(result);
    }
    const result = await replayOneTraced(entry, config);
    if (result.reservedApprovalToken === undefined)
        return result;
    if (result.line.startsWith('FAILED:') || result.line.startsWith('UNVERIFIED:') || result.line.includes(SAFETY_GATE_BLOCK)) {
        settleReservedApproval(result.reservedApprovalToken, true, 'replay-step-failed', result.reservedTargetHint);
        return result;
    }
    if (!verify) {
        if (settleReservedApproval(result.reservedApprovalToken, false, 'explicit-unverified-dispatch', result.reservedTargetHint))
            return result;
        return { ...result, line: `FAILED: ${result.line} — approval redemption failed after explicit unverified dispatch` };
    }
    const after = before?.hash ? await capture() : null;
    const changed = before?.hash && after?.hash ? !isDeadStep(before.hash, after.hash) : null;
    if (changed === true) {
        if (settleReservedApproval(result.reservedApprovalToken, false, 'replay-step-verified', result.reservedTargetHint))
            return result;
        return { ...result, line: `FAILED: ${result.line} — approval redemption failed after verified world change` };
    }
    settleReservedApproval(result.reservedApprovalToken, true, changed === false ? 'approval effect refuted (NO screen change)' : 'approval effect unverified', result.reservedTargetHint);
    return {
        ...result,
        line: changed === false
            ? `FAILED: ${result.line} — approval effect refuted (NO screen change on target surface); consent retained for retry`
            : `UNVERIFIED: ${result.line} — approval effect unverified (fresh same-surface evidence unavailable); consent retained for retry`,
    };
}
