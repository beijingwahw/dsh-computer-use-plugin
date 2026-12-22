// Frontier Full Action Spine Lifecycle：显式物理边界、恰好一次结算与有界审计轨迹。
import { createHash } from 'node:crypto';
import { journal } from './journal.js';
import { reserveActionAttempt, settleActionAttemptDetailed, } from './tools/actionSpine.js';
import { getCompensationTracker, } from './compensationTracker.js';
import { waitForCompensation } from './compensationRecovery.js';
import { createDurableActionLifecycleId, durableActionLifecycleBindingDigest, durableActionLifecycleTraceDigest, } from './actionLifecycleJournal.js';
import { CausalSpine, causalEffectStatus, readCausalSpineSnapshot } from './kernel/causalSpine.js';
export const ACTION_LIFECYCLE_MAX_TRACE = 128;
export const ACTION_LIFECYCLE_MAX_INVARIANTS = 32;
const ALLOWED = {
    idle: ['preparing'],
    preparing: ['prepared', 'settling', 'aborted'],
    prepared: ['reserving', 'settling', 'aborted'],
    reserving: ['reserved', 'settling', 'aborted'],
    reserved: ['dispatching', 'settling', 'aborted'],
    dispatching: ['dispatched', 'settling', 'aborted', 'failed'],
    dispatched: ['verifying', 'settling', 'failed'],
    verifying: ['settling', 'failed'],
    settling: ['settled', 'failed'],
    settled: ['finished', 'aborted', 'failed'],
    finished: [],
    aborted: ['finished'],
    failed: ['finished'],
};
function clean(value, max = 128) {
    if (typeof value !== 'string')
        return undefined;
    const trimmed = value.trim();
    if (trimmed === '' || /[\u0000-\u001f\u007f]/.test(trimmed))
        return undefined;
    return trimmed.slice(0, max);
}
function tokenIdOf(token) {
    if (!token)
        return undefined;
    return createHash('sha256').update(token).digest('hex').slice(0, 8);
}
function reasonCode(value) {
    if (value === undefined)
        return undefined;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed))
            return trimmed;
    }
    return 'invalid-reason';
}
function cloneEvent(event) {
    return { ...event };
}
/** 有界相位/事件状态机；非法转换只记 invariant，不改变旧状态。 */
export class ActionLifecycleMachine {
    phase = 'idle';
    trace = [];
    invariants = [];
    seq = 0;
    now;
    constructor(options = {}) {
        this.now = options.now ?? (() => Date.now());
        this.maxTrace = Math.max(1, Math.min(ACTION_LIFECYCLE_MAX_TRACE, options.maxTrace ?? ACTION_LIFECYCLE_MAX_TRACE));
        this.maxInvariants = Math.max(1, Math.min(ACTION_LIFECYCLE_MAX_INVARIANTS, options.maxInvariants ?? ACTION_LIFECYCLE_MAX_INVARIANTS));
    }
    maxTrace;
    maxInvariants;
    dispatch(input) {
        if (this.phase !== input.phase && !ALLOWED[this.phase].includes(input.phase)) {
            this.invariants.push(`illegal:${this.phase}->${input.phase}:${input.kind}`);
            if (this.invariants.length > this.maxInvariants)
                this.invariants.shift();
            return false;
        }
        this.phase = input.phase;
        const event = {
            seq: ++this.seq,
            phase: input.phase,
            kind: input.kind,
            at: this.now(),
            ...(clean(input.actionKey) ? { actionKey: clean(input.actionKey) } : {}),
            ...(clean(input.surface, 256) ? { surface: clean(input.surface, 256) } : {}),
            ...(clean(input.windowId, 64) ? { windowId: clean(input.windowId, 64) } : {}),
            ...(tokenIdOf(input.token) ? { tokenId: tokenIdOf(input.token) } : {}),
            ...(clean(input.planId, 64) ? { planId: clean(input.planId, 64) } : {}),
            ...(input.verdict !== undefined ? { verdict: input.verdict } : {}),
            ...(reasonCode(input.reason) !== undefined ? { reason: reasonCode(input.reason) } : {}),
        };
        this.trace.push(event);
        if (this.trace.length > this.maxTrace)
            this.trace.shift();
        return true;
    }
    snapshot() {
        return { phase: this.phase, trace: this.trace.map(cloneEvent), invariants: [...this.invariants] };
    }
    reset() {
        this.phase = 'idle';
        this.trace = [];
        this.invariants = [];
        this.seq = 0;
    }
}
function auditLifecycle(input) {
    if (input.enabled !== true)
        return;
    const marker = {
        kind: 'ACTION_LIFECYCLE',
        ok: input.ok,
        ...(clean(input.actionKey) ? { actionKey: clean(input.actionKey) } : {}),
        phase: input.phase,
        dispatched: input.dispatched,
        boundaryCrossed: input.boundaryCrossed,
        settlement: input.settlement,
        ...(tokenIdOf(input.token) ? { tokenId: tokenIdOf(input.token) } : {}),
        ...(clean(input.planId, 64) ? { planId: clean(input.planId, 64) } : {}),
        ...(clean(input.surface, 256) ? { surface: clean(input.surface, 256) } : {}),
        ...(clean(input.windowId, 64) ? { windowId: clean(input.windowId, 64) } : {}),
        trace: input.snapshot.trace,
        invariants: input.snapshot.invariants,
    };
    try {
        void journal.appendMarker(marker).catch(() => { });
    }
    catch { /* 审计旁路不阻断生命周期 */ }
}
const auditedCompensationReceipts = new WeakSet();
function trackCompensation(input) {
    if (input.planId === undefined)
        return undefined;
    const tracker = input.tracker ?? getCompensationTracker();
    if (!tracker)
        return undefined;
    try {
        const receipt = tracker.track({
            planId: input.planId,
            actionKey: input.actionKey,
            tokenId: tokenIdOf(input.token),
            reasonCode: 'approval-hook',
        });
        auditCompensation({
            enabled: input.audit,
            receipt,
            actionKey: input.actionKey,
            token: input.token,
            planId: input.planId,
        });
        return receipt;
    }
    catch {
        return undefined;
    }
}
function auditCompensation(input) {
    if (input.enabled !== true || input.receipt === undefined || auditedCompensationReceipts.has(input.receipt))
        return;
    auditedCompensationReceipts.add(input.receipt);
    void input.receipt.done.then(snapshot => {
        const actionKey = typeof input.actionKey === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(input.actionKey.trim())
            ? input.actionKey.trim()
            : undefined;
        const trigger = [...snapshot.trace].reverse().find(event => event.trigger !== undefined)?.trigger;
        const marker = {
            kind: 'ACTION_COMPENSATION',
            ok: snapshot.outcome === 'verified',
            ...(actionKey ? { actionKey } : {}),
            phase: snapshot.phase,
            outcome: snapshot.outcome,
            verification: snapshot.verification,
            humanAttention: snapshot.humanAttention,
            acknowledgedAt: snapshot.acknowledgedAt,
            executedSteps: snapshot.executedSteps,
            lastStepMethod: snapshot.lastStepMethod,
            ...(trigger ? { trigger } : {}),
            ...(tokenIdOf(input.token) ? { tokenId: tokenIdOf(input.token) } : {}),
            ...(clean(input.planId, 64) ? { planId: clean(input.planId, 64) } : {}),
            trace: snapshot.trace,
            invariants: snapshot.invariants,
        };
        try {
            void journal.appendMarker(marker).catch(() => { });
        }
        catch { /* 审计旁路不阻断补偿 */ }
    }).catch(() => { });
}
function causalStageForPhase(phase) {
    if (phase === 'preparing' || phase === 'prepared')
        return 'decide';
    if (phase === 'reserving' || phase === 'reserved' || phase === 'dispatching' || phase === 'dispatched')
        return 'act';
    if (phase === 'verifying' || phase === 'settling' || phase === 'settled')
        return 'verify';
    if (phase === 'aborted' || phase === 'failed' || phase === 'finished')
        return 'terminal';
    return 'observe';
}
function causalStatusForEvent(event, effect) {
    if (event.phase === 'aborted')
        return 'aborted';
    if (event.phase === 'failed')
        return 'failed';
    if (event.phase === 'finished') {
        if (event.verdict === 'redemption-failed')
            return 'failed';
        if (event.verdict === 'attempt-registered')
            return 'escalated';
        return causalEffectStatus(true, effect);
    }
    if (event.phase === 'settled') {
        if (event.verdict === 'consumed')
            return 'completed';
        if (event.verdict === 'redemption-failed')
            return 'failed';
        if (event.verdict === 'attempt-registered')
            return 'escalated';
        return 'unknown';
    }
    if (event.kind.endsWith('failed') || event.kind === 'reserve-denied')
        return 'rejected';
    if (event.kind === 'prepared' || event.kind === 'reserved' || event.kind === 'dispatch-boundary')
        return 'accepted';
    return 'started';
}
function projectLifecycle(spine) {
    let active = spine instanceof CausalSpine;
    let terminal = false;
    return {
        record(event, effect) {
            // A bookkeeping finish after an abort or failure carries no new world evidence.
            if (!active || !spine || terminal)
                return;
            try {
                const stage = causalStageForPhase(event.phase);
                active = spine.record({
                    stage,
                    status: causalStatusForEvent(event, effect),
                    evidence: {
                        phase: event.phase, kind: event.kind, verdict: event.verdict,
                        actionKey: event.actionKey, surface: event.surface, windowId: event.windowId, planId: event.planId,
                    },
                    ...(event.reason !== undefined ? { reasonCode: event.reason } : {}),
                    at: event.at,
                }).accepted;
                terminal = stage === 'terminal';
            }
            catch {
                active = false;
            }
        },
        receipt() {
            if (!active || !spine)
                return {};
            const causal = readCausalSpineSnapshot(spine);
            return causal ? { causal } : {};
        },
    };
}
function createDurableLifecycleWriter(input) {
    if (input.enabled !== true)
        return undefined;
    const summary = {
        lifecycleId: createDurableActionLifecycleId(), intent: false, boundary: false, settlement: false,
    };
    // Bind authority/run identity once.  Every stage reuses the same digest so a
    // crash-recovered row cannot silently switch owner, token, or window.
    const actionKey = clean(input.actionKey, 128);
    const tokenId = tokenIdOf(input.token);
    const windowId = clean(input.windowId, 64);
    const binding = Object.freeze({
        lifecycleId: summary.lifecycleId, dangerous: input.dangerous, dryRun: input.dryRun,
        ...(actionKey !== undefined ? { actionKey } : {}),
        ...(tokenId !== undefined ? { tokenId } : {}),
        ...(input.runId !== undefined ? { runId: input.runId } : {}),
        ...(windowId !== undefined ? { windowId } : {}),
    });
    const bindingDigest = durableActionLifecycleBindingDigest(binding);
    const write = (stage, phase, reason) => {
        if (input.runId !== undefined && !/^[0-9a-f]{16}$/.test(input.runId)) {
            summary.error = 'invalid-run-id';
            return false;
        }
        const surface = clean(input.targetHint?.()?.surface, 256);
        const planId = clean(input.planId?.(), 64);
        const settlement = input.settlement?.();
        const event = {
            v: 1, ...binding, stage, at: Date.now(), phase,
            ...(planId !== undefined ? { planId } : {}),
            ...(surface !== undefined ? { surface } : {}),
            ...(input.snapshot !== undefined ? { traceDigest: durableActionLifecycleTraceDigest(input.snapshot().trace) } : {}),
            bindingDigest,
            ...(reason !== undefined ? { reasonCode: reasonCode(reason) ?? 'invalid-reason' } : {}),
        };
        if (stage === 'boundary') {
            event.dispatched = true;
            event.boundaryCrossed = true;
        }
        else if (stage === 'settlement') {
            if (settlement === undefined || input.dispatched === undefined || input.boundaryCrossed === undefined) {
                summary.error = 'invalid-settlement-state';
                return false;
            }
            event.settlement = settlement;
            event.dispatched = input.dispatched();
            event.boundaryCrossed = input.boundaryCrossed();
        }
        let result;
        try {
            result = journal.appendDurableActionLifecycle(event);
        }
        catch {
            result = { ok: false, error: 'durable-wal-write-failed' };
        }
        if (!result.ok) {
            summary.error = result.error === 'durability-unavailable' ? 'durability-unavailable' : 'durable-wal-write-failed';
            return false;
        }
        if (result.skipped !== undefined) {
            summary.error = 'journal-disabled';
            return false;
        }
        summary[stage] = true;
        return true;
    };
    return { summary, write };
}
/** 全生命周期 runner；审批/托管事实源仍由 actionSpine 与 approval hook 承担。 */
export async function runActionLifecycle(hooks) {
    const projection = projectLifecycle(hooks.causalSpine);
    const machine = new ActionLifecycleMachine();
    let targetHint = hooks.targetHint;
    let escrowPlanId = hooks.escrowPlanId;
    let escrowSemantics;
    let reservationHeld = false;
    let dispatched = false;
    let boundaryCrossed = false;
    let settled = false;
    let settlement = 'not-applicable';
    let settlementResult = { verdict: 'not-applicable' };
    let verification = { verified: null, available: false };
    let compensation;
    const durable = createDurableLifecycleWriter({
        enabled: hooks.durable,
        dangerous: hooks.dangerous,
        dryRun: hooks.dryRun,
        token: hooks.token,
        actionKey: hooks.actionKey,
        windowId: hooks.windowId,
        runId: hooks.runId,
        targetHint: () => targetHint,
        planId: () => escrowPlanId,
        snapshot: () => machine.snapshot(),
        dispatched: () => dispatched,
        boundaryCrossed: () => boundaryCrossed,
        settlement: () => settlement,
    });
    const emit = (input) => {
        const accepted = machine.dispatch(input);
        if (!accepted)
            return;
        const event = machine.snapshot().trace.at(-1);
        projection.record(event, !hooks.dryRun && verification.available ? verification.verified : null);
        try {
            hooks.onEvent?.(event);
        }
        catch { /* 审计旁路不阻断生命周期 */ }
    };
    const settle = (input) => {
        if (settled)
            return settlement;
        settled = true;
        const reason = reasonCode(input.reason);
        settlementResult = settleActionAttemptDetailed({
            token: hooks.token,
            dangerous: hooks.dangerous,
            targetHint,
            escrowPlanId,
            reservationHeld,
            dispatched: input.dispatched,
            worldVerified: input.worldVerified,
            verificationAvailable: input.available,
            dryRun: hooks.dryRun,
            verifyActions: hooks.verifyActions,
            allowUnverifiedDangerous: hooks.allowUnverifiedDangerous,
            ...(reason !== undefined ? { failureReason: reason } : {}),
        });
        settlement = settlementResult.verdict;
        return settlement;
    };
    const settleWithTrace = (input) => {
        const verdict = settle(input);
        const reason = reasonCode(input.reason);
        emit({
            phase: 'settling', kind: 'settle', actionKey: hooks.actionKey,
            token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface,
            windowId: hooks.windowId,
        });
        emit({
            phase: 'settled', kind: 'settle', verdict, reason,
            actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId,
            surface: targetHint?.surface, windowId: hooks.windowId,
        });
        durable?.write('settlement', 'settled', reason);
        return verdict;
    };
    const finish = (ok, error, value) => {
        emit({ phase: 'finished', kind: 'finish', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, verdict: settlement });
        auditLifecycle({
            enabled: hooks.audit,
            ok,
            actionKey: hooks.actionKey,
            phase: machine.snapshot().phase,
            dispatched,
            boundaryCrossed,
            settlement,
            token: hooks.token,
            planId: escrowPlanId,
            surface: targetHint?.surface,
            windowId: hooks.windowId,
            snapshot: machine.snapshot(),
        });
        return {
            ok, dispatched, boundaryCrossed, verification, settlement, settlementResult,
            ...(compensation ? { compensation } : {}),
            ...(durable ? { durability: { ...durable.summary } } : {}),
            phase: machine.snapshot().phase, trace: machine.snapshot().trace,
            ...projection.receipt(),
            ...(value !== undefined ? { value } : {}),
            ...(error !== undefined ? { error } : {}),
        };
    };
    const emitCompensationIfNeeded = async () => {
        if (settlement === 'attempt-registered' && escrowPlanId !== undefined) {
            emit({
                phase: 'settled', kind: 'compensation-requested', token: hooks.token,
                planId: escrowPlanId, reason: 'approval-hook', actionKey: hooks.actionKey,
            });
            compensation = trackCompensation({
                tracker: hooks.compensationTracker,
                planId: escrowPlanId,
                actionKey: hooks.actionKey,
                token: hooks.token,
                audit: hooks.audit,
            });
            if (compensation && typeof hooks.compensationWaitMs === 'number' && hooks.compensationWaitMs > 0) {
                try {
                    await waitForCompensation(compensation, hooks.compensationWaitMs);
                }
                catch { /* wait fail-open */ }
            }
        }
    };
    emit({ phase: 'preparing', kind: 'prepare', actionKey: hooks.actionKey, token: hooks.token, surface: targetHint?.surface, windowId: hooks.windowId });
    if (durable !== undefined && !durable.write('intent', 'preparing')) {
        emit({ phase: 'preparing', kind: 'prepare-failed', reason: 'durability-unavailable', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        emit({ phase: 'aborted', kind: 'abort', reason: 'durability-unavailable', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        return finish(false, durable.summary.error ?? 'durability-unavailable');
    }
    try {
        const prepared = await hooks.prepare?.();
        if (prepared?.targetHint !== undefined)
            targetHint = prepared.targetHint;
        if (prepared?.escrowPlanId !== undefined)
            escrowPlanId = prepared.escrowPlanId;
        if (prepared?.escrowSemantics !== undefined)
            escrowSemantics = prepared.escrowSemantics;
        emit({ phase: 'prepared', kind: 'prepared', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
    }
    catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        emit({ phase: 'preparing', kind: 'prepare-failed', reason: 'prepare-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        settleWithTrace({ dispatched: false, worldVerified: null, available: false, reason: 'prepare-failed' });
        emit({ phase: 'aborted', kind: 'abort', reason: 'prepare-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        return finish(false, errorText);
    }
    emit({ phase: 'reserving', kind: 'reserve', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    const reservation = reserveActionAttempt({
        token: hooks.token,
        dangerous: hooks.dangerous,
        targetHint,
        escrowPlanId,
        escrowSemantics,
    });
    if (!reservation.reserved) {
        settleWithTrace({ dispatched: false, worldVerified: null, available: false, reason: reservation.reason ?? 'reservation-denied' });
        emit({ phase: 'aborted', kind: 'reserve-denied', reason: reservation.reason, actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        return finish(false, reservation.reason);
    }
    reservationHeld = true;
    emit({ phase: 'reserved', kind: 'reserved', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    emit({ phase: 'dispatching', kind: 'dispatch-start', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
    const markDispatched = () => {
        if (boundaryCrossed)
            return;
        if (durable !== undefined && !durable.write('boundary', 'dispatched')) {
            throw new Error(durable.summary.error ?? 'durability-unavailable');
        }
        boundaryCrossed = true;
        dispatched = true;
        emit({ phase: 'dispatched', kind: 'dispatch-boundary', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
    };
    let value;
    try {
        value = await hooks.dispatch({ markDispatched });
        if (!boundaryCrossed)
            markDispatched();
    }
    catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        if (boundaryCrossed) {
            settleWithTrace({ dispatched: true, worldVerified: false, available: true, reason: 'dispatch-failed' });
            await emitCompensationIfNeeded();
            emit({ phase: 'failed', kind: 'dispatch-failed', reason: 'dispatch-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        }
        else {
            settleWithTrace({ dispatched: false, worldVerified: null, available: false, reason: 'dispatch-failed' });
            emit({ phase: 'aborted', kind: 'dispatch-failed', reason: 'dispatch-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        }
        return finish(false, errorText);
    }
    emit({ phase: 'verifying', kind: 'verify', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    try {
        verification = hooks.verify ? await hooks.verify() : { verified: null, available: false };
    }
    catch {
        verification = { verified: null, available: false };
        emit({ phase: 'verifying', kind: 'verify-failed', reason: 'verification-error', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    }
    settleWithTrace({
        dispatched: true,
        worldVerified: hooks.dryRun ? null : verification.verified,
        available: !hooks.dryRun && verification.available,
        reason: verification.verified === false ? 'no-verified-effect' : undefined,
    });
    await emitCompensationIfNeeded();
    return finish(true, undefined, value);
}
/**
 * 延迟结算生命周期：dispatch 后保留预留，由拥有世界判决的调用方显式 finalize。
 * 适用于 replay/skill 等“步循环才知道死步或同 surface 证据”的通道。
 */
export async function runActionLifecycleDeferred(hooks) {
    const projection = projectLifecycle(hooks.causalSpine);
    let effect = null;
    const machine = new ActionLifecycleMachine();
    let targetHint = hooks.targetHint;
    let escrowPlanId = hooks.escrowPlanId;
    let escrowSemantics;
    let reservationHeld = false;
    let boundaryCrossed = false;
    let settlement = 'not-applicable';
    let settlementResult = { verdict: 'not-applicable' };
    let finalization;
    let compensation;
    const durable = createDurableLifecycleWriter({
        enabled: hooks.durable,
        dangerous: hooks.dangerous,
        dryRun: hooks.dryRun,
        token: hooks.token,
        actionKey: hooks.actionKey,
        windowId: hooks.windowId,
        runId: hooks.runId,
        targetHint: () => targetHint,
        planId: () => escrowPlanId,
        snapshot: () => machine.snapshot(),
        dispatched: () => boundaryCrossed,
        boundaryCrossed: () => boundaryCrossed,
        settlement: () => settlement,
    });
    const emit = (input) => {
        const accepted = machine.dispatch(input);
        if (!accepted)
            return;
        const event = machine.snapshot().trace.at(-1);
        projection.record(event, effect);
        try {
            hooks.onEvent?.(event);
        }
        catch { /* 审计旁路不阻断生命周期 */ }
    };
    const settleWithTrace = (input) => {
        const reason = reasonCode(input.reason);
        settlementResult = settleActionAttemptDetailed({
            token: hooks.token,
            dangerous: hooks.dangerous,
            targetHint,
            escrowPlanId,
            reservationHeld,
            dispatched: input.dispatched,
            worldVerified: input.worldVerified,
            verificationAvailable: input.available,
            dryRun: hooks.dryRun,
            verifyActions: hooks.verifyActions,
            allowUnverifiedDangerous: hooks.allowUnverifiedDangerous,
            ...(reason !== undefined ? { failureReason: reason } : {}),
        });
        settlement = settlementResult.verdict;
        emit({
            phase: 'settling', kind: 'settle', actionKey: hooks.actionKey,
            token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface,
            windowId: hooks.windowId,
        });
        emit({
            phase: 'settled', kind: 'settle', verdict: settlement, reason,
            actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId,
            surface: targetHint?.surface, windowId: hooks.windowId,
        });
        durable?.write('settlement', 'settled', reason);
        if (settlement === 'attempt-registered' && escrowPlanId !== undefined) {
            emit({
                phase: 'settled', kind: 'compensation-requested', token: hooks.token,
                planId: escrowPlanId, reason: 'approval-hook', actionKey: hooks.actionKey,
            });
            compensation = trackCompensation({
                tracker: hooks.compensationTracker,
                planId: escrowPlanId,
                actionKey: hooks.actionKey,
                token: hooks.token,
                audit: hooks.audit,
            });
        }
    };
    const complete = (input, terminal) => {
        if (finalization)
            return finalization;
        const dispatched = boundaryCrossed;
        effect = dispatched && !hooks.dryRun && input.available ? input.worldVerified : null;
        const reason = reasonCode(input.reason);
        const terminalReason = reasonCode(terminal?.reason);
        settleWithTrace({
            dispatched,
            worldVerified: dispatched && !hooks.dryRun ? input.worldVerified : null,
            available: dispatched && !hooks.dryRun && input.available,
            reason: reason ?? (!dispatched ? 'pre-dispatch-aborted' : undefined),
        });
        if (terminal) {
            emit({
                phase: terminal.phase, kind: terminal.kind, reason: terminalReason,
                actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId,
            });
        }
        else if (!dispatched) {
            emit({
                phase: 'aborted', kind: 'abort', reason: reason ?? 'pre-dispatch-aborted',
                actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId,
            });
        }
        emit({ phase: 'finished', kind: 'finish', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, verdict: settlement });
        auditLifecycle({
            enabled: hooks.audit,
            ok: terminal === undefined && settlement !== 'redemption-failed',
            actionKey: hooks.actionKey,
            phase: machine.snapshot().phase,
            dispatched,
            boundaryCrossed,
            settlement,
            token: hooks.token,
            planId: escrowPlanId,
            surface: targetHint?.surface,
            windowId: hooks.windowId,
            snapshot: machine.snapshot(),
        });
        finalization = {
            settlement,
            settlementResult,
            ...(compensation ? { compensation } : {}),
            ...(durable ? { durability: { ...durable.summary } } : {}),
            phase: machine.snapshot().phase,
            trace: machine.snapshot().trace,
            ...projection.receipt(),
        };
        return finalization;
    };
    const finalize = (input) => complete(input, boundaryCrossed ? undefined : { phase: 'aborted', kind: 'abort', reason: input.reason });
    const outcome = (ok, error, value) => ({
        ok,
        dispatched: boundaryCrossed,
        boundaryCrossed,
        ...(value !== undefined ? { value } : {}),
        ...(durable ? { durability: { ...durable.summary } } : {}),
        phase: machine.snapshot().phase,
        trace: machine.snapshot().trace,
        ...projection.receipt(),
        ...(error !== undefined ? { error } : {}),
        finalize,
    });
    emit({ phase: 'preparing', kind: 'prepare', actionKey: hooks.actionKey, token: hooks.token, surface: targetHint?.surface, windowId: hooks.windowId });
    if (durable !== undefined && !durable.write('intent', 'preparing')) {
        const error = durable.summary.error ?? 'durability-unavailable';
        emit({ phase: 'preparing', kind: 'prepare-failed', reason: 'durability-unavailable', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        emit({ phase: 'aborted', kind: 'abort', reason: 'durability-unavailable', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        emit({ phase: 'finished', kind: 'finish', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, verdict: settlement });
        auditLifecycle({
            enabled: hooks.audit, ok: false, actionKey: hooks.actionKey, phase: machine.snapshot().phase,
            dispatched: false, boundaryCrossed: false, settlement, token: hooks.token, planId: escrowPlanId,
            surface: targetHint?.surface, windowId: hooks.windowId, snapshot: machine.snapshot(),
        });
        finalization = {
            settlement, settlementResult, durability: { ...durable.summary },
            phase: machine.snapshot().phase, trace: machine.snapshot().trace,
            ...projection.receipt(),
        };
        return outcome(false, error);
    }
    try {
        const prepared = await hooks.prepare?.();
        if (prepared?.targetHint !== undefined)
            targetHint = prepared.targetHint;
        if (prepared?.escrowPlanId !== undefined)
            escrowPlanId = prepared.escrowPlanId;
        if (prepared?.escrowSemantics !== undefined)
            escrowSemantics = prepared.escrowSemantics;
        emit({ phase: 'prepared', kind: 'prepared', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
    }
    catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        emit({ phase: 'preparing', kind: 'prepare-failed', reason: 'prepare-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
        complete({ worldVerified: null, available: false, reason: 'prepare-failed' }, { phase: 'aborted', kind: 'abort', reason: 'prepare-failed' });
        return outcome(false, errorText);
    }
    emit({ phase: 'reserving', kind: 'reserve', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    const reservation = reserveActionAttempt({
        token: hooks.token,
        dangerous: hooks.dangerous,
        targetHint,
        escrowPlanId,
        escrowSemantics,
    });
    if (!reservation.reserved) {
        complete({ worldVerified: null, available: false, reason: reservation.reason ?? 'reservation-denied' }, { phase: 'aborted', kind: 'abort', reason: reservation.reason });
        return outcome(false, reservation.reason);
    }
    reservationHeld = true;
    emit({ phase: 'reserved', kind: 'reserved', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    emit({ phase: 'dispatching', kind: 'dispatch-start', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
    const markDispatched = () => {
        if (boundaryCrossed)
            return;
        if (durable !== undefined && !durable.write('boundary', 'dispatched')) {
            throw new Error(durable.summary.error ?? 'durability-unavailable');
        }
        boundaryCrossed = true;
        emit({ phase: 'dispatched', kind: 'dispatch-boundary', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
    };
    let value;
    try {
        value = await hooks.dispatch({ markDispatched });
    }
    catch (error) {
        const errorText = error instanceof Error ? error.message : String(error);
        complete({ worldVerified: false, available: true, reason: 'dispatch-failed' }, boundaryCrossed
            ? { phase: 'failed', kind: 'dispatch-failed', reason: 'dispatch-failed' }
            : { phase: 'aborted', kind: 'dispatch-failed', reason: 'dispatch-failed' });
        return outcome(false, errorText);
    }
    return outcome(true, undefined, value);
}
