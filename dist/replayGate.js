// src/replayGate.ts
// Δ 纪元（战役 0 · 断桥二）：重放闸门 —— 宏重放与手工动作**逐位同律**的单一法律源。
//
// 旧债：replay_actions / run_skill / orchestrator 技能通道的宏内部每一步
// click/type 直通 system.* —— 外层工具调用虽过守卫瀑布，但守卫看见的是一次
// 「replay_actions」而非宏内的 15 次点击：riskGate 两段式凭据闸门、审批令牌、
// boundsGuard、SHA-256 链对内部步骤全部失明。一个被篡改（或重组出危险序列）
// 的技能 JSON 可以在零闸门下执行物理输入 —— 这是当时系统最大的单点安全债。
//
// 新律（与手工路径的 clickMouse/typeText/boundsGuard 同一部法律，不多不少）：
//   ① 边界律：坐标必须在 [0,1] 且为有限数（比 boundsGuard 更严 —— NaN 字符串
//      数字在重放数据里必须被拒，不静默夹取）；
//   ② 描述律：审批闸开启时，可判危险的动词（click/drag）必须携带至少一个
//      描述通道（target_description / expected_text）—— 省略即拒（同律
//      clickMouse 的「undescribed-click」：无描述 = 闸门无法审判 = 不放行）；
//   ③ 危险律：描述通道命中 danger 词 ⇒ 该步需**已授予**的一次性审批令牌
//      （request_approval → grant_approval → 携令牌重放；验收式消费语义见
//      settleReplayApproval）；
//   ④ 凭据律：type_text 的文本命中 risk 词，或宏内先点击了敏感目标（描述命中
//      risk 词）再输入 ⇒ 拒绝 —— 凭据不该由 Agent 代劳，令牌也买不通这一条
//      （手工路径同律：typeText 的 PENDING_USER_CONSENT）；
//   ⑤ 入链律：每个被执行的内部步进入 journal 哈希链（thought 字段携带
//      replay:<origin> 溯源）；被拦截的步以 GUARD_BLOCKED 标记入链 ——
//      重放的审计面与手工动作同构，守卫裁决不可抵赖。
//
// 纯函数岛纪律：assessReplayStep / prescanReplay 纯函数（测试的确定性事实源）
// 已析出至中性单源 replayCore.ts（只依赖 riskGate，零 approval/journal 副作用）；
// 本模块是薄编排（journal + approval + 可注入执行器）+ 纯函数岛再导出。
//
// 融合注（Δ 断桥二 × lint:cycle 断桥）：tools/replayActions 静态引用 prescanReplay，
// gatedReplayOne 动态 import replayActions.replayOne 作缺省执行器 —— 纯函数岛析出
// 至 replayCore 后：replayActions → replayCore（叶子），replayGate → replayCore +
// 动态 replayActions，无 value 回路（原 replayActions ⇄ replayGate 闭环已断）。
// 下方 re-export 保持既有 import 面不变（sandbox/skillTools/测试）；五律全文见 replayCore。
import { approval } from './approval.js';
import { settleDispatchedApproval as settleReplayApproval } from './approval.ledger.js';
import { journal } from './journal.js';
import { assertActionAllowed } from './tools/actionGate.js';
import { assessReplayStep, replayTargetHintOf } from './replayCore.js';
import { runActionLifecycleDeferred } from './actionLifecycle.js';
import { compensationStateAnchor } from './compensationRecovery.js';
import { prepareReplayCompensation } from './replayCompensation.js';
import { CausalSpine, causalEffectStatus, readCausalSpineSnapshot } from './kernel/causalSpine.js';
// 纯函数岛再导出（单源在 replayCore —— 既有 import 面零变更）
export { defaultReplayGateConfig, isSensitiveDescription, assessReplayStep, prescanReplay, } from './replayCore.js';
export { settleDispatchedApproval as settleReplayApproval } from './approval.ledger.js';
// ─── 门禁判决话术（拦截即教学 —— boundsGuard 方言） ───
function blockLine(step, assessment) {
    const kind = assessment.kind ?? 'unknown';
    return `BLOCKED [replay-gate:${kind}] ${step.tool} — ${assessment.reason ?? ''}`;
}
/**
 * 闸门化单步重放（薄编排）。永不 throw —— 一切故障以 BLOCKED/FAILED 行呈现。
 * 拦截 ⇒ GUARD_BLOCKED 标记入链（守卫裁决不可抵赖）；执行 ⇒ 动作条目入链
 * （thought=replay:<origin> 溯源，effect_detected 缺席 = 诚实不冒充世界验证）。
 */
export async function gatedReplayOne(step, config, opts = {}) {
    const origin = opts.origin ?? 'macro';
    const causalSpine = opts.causalSpine instanceof CausalSpine ? opts.causalSpine : undefined;
    const recordCausal = (write) => {
        try {
            write();
        }
        catch { /* causal telemetry is a fail-open sidecar */ }
    };
    let causalStarted = false;
    const beginCausal = () => {
        if (!causalSpine || causalStarted)
            return;
        causalStarted = true;
        recordCausal(() => causalSpine.observe('started', { tool: step.tool, origin }, 'replay-observe'));
        recordCausal(() => causalSpine.decide('started', { tool: step.tool }, 'replay-decide'));
    };
    const markBlocked = async (assessment) => {
        beginCausal();
        if (causalSpine) {
            recordCausal(() => causalSpine.decide('rejected', { tool: step.tool, kind: assessment.kind }, 'replay-blocked'));
            recordCausal(() => causalSpine.terminal('failed', { tool: step.tool, kind: assessment.kind }, 'replay-blocked-terminal'));
        }
        const line = blockLine(step, assessment);
        try {
            await journal.appendMarker({
                kind: 'GUARD_BLOCKED', guard: 'replay-gate',
                reason: `${step.tool}: ${assessment.kind ?? 'unknown'} — ${assessment.reason ?? ''}`.slice(0, 300),
            });
        }
        catch { /* 标记失败不改变拦截判决 —— 审计缺席在回执里如实可见 */ }
        const causal = readCausalSpineSnapshot(causalSpine);
        return {
            line, executed: false, ok: false, danger: assessment.danger, journalRef: null,
            ...(causal ? { causal } : {}),
        };
    };
    beginCausal();
    const assessment = assessReplayStep(step, config);
    if (!assessment.ok)
        return markBlocked(assessment);
    const sa = (step.args ?? {});
    const dangerous = assessment.danger ||
        (step.tool === 'press_hotkey' && assertActionAllowed('press_hotkey', sa, config).dangerous);
    let reservedApprovalToken;
    let reservedTargetHint;
    let lifecycle;
    let reversibilityLane;
    let escrowPlanId;
    let escrowSemantics;
    let compensationAnchor = {};
    const lifecycleEnabled = config.actionSpineLifecycle === true && dangerous && opts.verifyEffect !== undefined;
    if (dangerous) {
        const token = opts.approvalToken;
        const targetHint = replayTargetHintOf(step.tool, sa);
        const capOk = token
            ? approval.validateCapability(token, {
                tool: step.tool,
                x: step.tool === 'drag_mouse'
                    ? (typeof sa.endX === 'number' ? sa.endX : undefined)
                    : (typeof sa.x === 'number' ? sa.x : undefined),
                y: step.tool === 'drag_mouse'
                    ? (typeof sa.endY === 'number' ? sa.endY : undefined)
                    : (typeof sa.y === 'number' ? sa.y : undefined),
                surface: typeof sa.surface === 'string' ? sa.surface : undefined,
            })
            : { ok: false, reason: 'no token' };
        if (!token || !approval.validate(token, targetHint) || !capOk.ok) {
            return markBlocked({
                ok: false, kind: 'danger-token', danger: true, credential: false,
                reason: `该步命中不可逆操作词且令牌不覆盖（无/未授/过期/目标绑定或能力域不符：${capOk.reason ?? 'token-not-granted'}）—— request_approval → 用户 grant → 携 approval_token 重放（同律手工 click_mouse）。`,
            });
        }
        if (lifecycleEnabled) {
            reservedApprovalToken = token;
            reservedTargetHint = targetHint;
        }
        else {
            if (!approval.beginAttempt(token, { target: targetHint })) {
                return markBlocked({
                    ok: false, kind: 'danger-token', danger: true, credential: false,
                    reason: '审批令牌已有在途尝试或重试预算耗尽 —— 拒绝在物理派发之前。',
                });
            }
            reservedApprovalToken = token;
            reservedTargetHint = targetHint;
        }
    }
    if (lifecycleEnabled) {
        const compensation = await prepareReplayCompensation({
            tool: step.tool,
            args: sa,
            token: reservedApprovalToken,
            dangerous,
            lifecycleEnabled,
            dryRun: config.dryRun === true,
            config,
        });
        if (!compensation.ok) {
            return markBlocked({
                ok: false, kind: 'danger-token', danger: true, credential: false,
                reason: `replay compensation ${compensation.reason ?? 'unavailable'}`,
            });
        }
        reversibilityLane = compensation.reversibilityLane;
        escrowPlanId = compensation.escrowPlanId;
        escrowSemantics = compensation.escrowSemantics;
    }
    const exec = opts.exec ?? (async (s, boundary) => {
        const m = await import('./tools/replayActions.js');
        if (reservedApprovalToken === undefined)
            return m.replayOneVerified(s, config);
        const args = { ...s.args, approval_token: reservedApprovalToken };
        const result = await m.replayOneTraced({ ...s, args }, config, {
            approvalReserved: true,
            onDispatchBoundary: () => boundary?.markDispatched(),
        });
        return result;
    });
    let receipt;
    if (lifecycleEnabled) {
        lifecycle = await runActionLifecycleDeferred({
            token: reservedApprovalToken,
            dangerous: true,
            targetHint: reservedTargetHint,
            escrowPlanId,
            prepare: async () => ({ escrowPlanId, escrowSemantics }),
            actionKey: `replay:${step.tool}`,
            dryRun: config.dryRun === true,
            verifyActions: config.verifyActions === true,
            allowUnverifiedDangerous: config.allowUnverifiedDangerous === true,
            audit: config.actionSpineLifecycleAudit === true,
            durable: config.actionSpineLifecycleDurable === true,
            causalSpine,
            dispatch: async (boundary) => exec(step, boundary),
        });
        if (!lifecycle.ok) {
            if (lifecycle.error === 'attempt-in-flight-or-budget-exhausted') {
                return markBlocked({
                    ok: false, kind: 'danger-token', danger: true, credential: false,
                    reason: '审批令牌已有在途尝试或重试预算耗尽 —— 拒绝在物理派发之前。',
                });
            }
            receipt = `FAILED: ${lifecycle.error ?? 'replay lifecycle failed'}`;
        }
        else {
            receipt = lifecycle.value;
        }
    }
    else {
        try {
            receipt = await exec(step);
        }
        catch (e) {
            receipt = `FAILED: ${e?.message ?? 'executor fault'}`;
        }
    }
    let line = typeof receipt === 'string' ? receipt : receipt.line;
    let ok = !line.startsWith('FAILED') && !line.startsWith('UNVERIFIED') &&
        !line.startsWith('BLOCKED') && !line.startsWith('SKIPPED');
    let effectVerified;
    const finalizeLifecycle = (input) => {
        const final = lifecycle.finalize(input);
        if (config.actionSpineCompensationLifecycle === true) {
            compensationAnchor = compensationStateAnchor(final.compensation);
        }
        return final;
    };
    if (lifecycle) {
        if (!lifecycle.boundaryCrossed) {
            finalizeLifecycle({ worldVerified: null, available: false, reason: 'replay-step-not-dispatched' });
            if (ok) {
                ok = false;
                line = `FAILED: ${line} — replay dispatch boundary was not crossed`;
            }
        }
        else if (opts.verifyEffect) {
            try {
                effectVerified = await opts.verifyEffect();
            }
            catch {
                effectVerified = null;
            }
            const final = finalizeLifecycle({
                worldVerified: ok && effectVerified === true,
                available: effectVerified !== null,
                reason: effectVerified === true
                    ? 'replay-step-verified'
                    : effectVerified === false ? 'no-verified-effect' : 'effect-unverified',
            });
            if (final.settlement === 'redemption-failed') {
                ok = false;
                line = effectVerified === true
                    ? `FAILED: ${line} — approval redemption failed after verified world change`
                    : `FAILED: ${line} — approval settlement failed after dispatch`;
            }
            else if (effectVerified !== true && ok
                && !(config.verifyActions === false && config.allowUnverifiedDangerous === true)) {
                ok = false;
                line = effectVerified === false
                    ? `FAILED: ${line} — dispatched but no verified world change; approval retained for retry`
                    : `FAILED: ${line} — dangerous effect unverified; approval retained for retry`;
            }
        }
    }
    else if (opts.verifyEffect) {
        try {
            effectVerified = await opts.verifyEffect();
        }
        catch {
            effectVerified = null;
        }
        if (reservedApprovalToken !== undefined) {
            const settlement = settleReplayApproval(reservedApprovalToken, { dangerDispatched: true, worldVerified: ok && effectVerified === true }, reservedTargetHint);
            if (settlement === 'redemption-failed') {
                ok = false;
                line = effectVerified === true
                    ? `FAILED: ${line} — approval redemption failed after verified world change`
                    : `FAILED: ${line} — approval settlement failed after dispatch`;
            }
            else if (effectVerified !== true && ok
                && !(config.verifyActions === false && config.allowUnverifiedDangerous === true)) {
                ok = false;
                line = effectVerified === false
                    ? `FAILED: ${line} — dispatched but no verified world change; approval retained for retry`
                    : `FAILED: ${line} — dangerous effect unverified; approval retained for retry`;
            }
        }
    }
    if (causalSpine && !lifecycleEnabled) {
        recordCausal(() => causalSpine.act(ok ? 'accepted' : 'rejected', { tool: step.tool, executed: true }, ok ? 'replay-dispatch' : 'replay-dispatch-failed'));
        recordCausal(() => causalSpine.verify(effectVerified === true ? 'completed' : effectVerified === false ? 'failed' : 'unknown', { tool: step.tool, effectVerified }, effectVerified === true ? 'replay-effect-verified'
            : effectVerified === false ? 'replay-effect-missing' : 'replay-effect-unverified'));
        const status = causalEffectStatus(ok, config.dryRun ? null : effectVerified);
        recordCausal(() => causalSpine.terminal(status, { tool: step.tool, ok }, `replay-${status}`));
    }
    let journalRef = null;
    try {
        await journal.append({
            ts: Date.now(), tool: step.tool, args: step.args ?? {},
            status: ok ? 'SUCCESS' : 'FAILED',
            thought: `replay:${origin}`,
            observe: journal.lastObservation(),
        });
        journalRef = journal.list().at(-1)?.hash ?? null;
    }
    catch {
        journalRef = null; /* 入链失败不阻断重放 —— 审计缺席如实呈现于回执 */
    }
    const causal = readCausalSpineSnapshot(causalSpine);
    return {
        line, executed: true, ok, danger: dangerous, journalRef,
        ...(effectVerified !== undefined ? { effectVerified } : {}),
        ...(typeof receipt !== 'string' && receipt.createdHoldId !== undefined
            ? { createdHoldId: receipt.createdHoldId } : {}),
        ...(typeof receipt !== 'string' && receipt.releasedHoldId !== undefined
            ? { releasedHoldId: receipt.releasedHoldId } : {}),
        ...(typeof receipt !== 'string' && receipt.releasedAllHolds !== undefined
            ? { releasedAllHolds: receipt.releasedAllHolds } : {}),
        ...(typeof receipt !== 'string' && receipt.inputHold !== undefined
            ? { inputHold: receipt.inputHold } : {}),
        ...(reservedApprovalToken !== undefined && opts.verifyEffect === undefined
            ? { reservedApprovalToken } : {}),
        ...(reservedTargetHint !== undefined && opts.verifyEffect === undefined
            ? { reservedTargetHint } : {}),
        ...(reversibilityLane ? { reversibilityLane } : {}),
        ...compensationAnchor,
        ...(causal ? { causal } : {}),
    };
}
