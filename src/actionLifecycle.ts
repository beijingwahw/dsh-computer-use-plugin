// Frontier Full Action Spine Lifecycle：显式物理边界、恰好一次结算与有界审计轨迹。
import { createHash } from 'node:crypto';
import type { RawActionShape } from './approval';
import { journal } from './journal';
import {
  reserveActionAttempt,
  settleActionAttemptDetailed,
  type ActionSettlementResult,
  type ActionSettlementVerdict,
} from './tools/actionSpine';
import {
  getCompensationTracker,
  type CompensationTrackerPort,
  type CompensationTrackingReceipt,
} from './compensationTracker';
import { waitForCompensation } from './compensationRecovery';
import {
  createDurableActionLifecycleId,
  durableActionLifecycleBindingDigest,
  durableActionLifecycleTraceDigest,
  type DurableActionLifecycleEvent,
  type DurableActionLifecyclePhase,
  type DurableActionLifecycleStage,
} from './actionLifecycleJournal';
import { CausalSpine, causalEffectStatus, readCausalSpineSnapshot } from './kernel/causalSpine';
import type { CausalSpineSnapshot, CausalSpineStatus } from './kernel/causalSpine';

export type ActionLifecyclePhase =
  | 'idle' | 'preparing' | 'prepared' | 'reserving' | 'reserved'
  | 'dispatching' | 'dispatched' | 'verifying' | 'settling' | 'settled'
  | 'finished' | 'aborted' | 'failed';

export type ActionLifecycleEventKind =
  | 'prepare' | 'prepare-failed' | 'prepared' | 'reserve' | 'reserve-denied'
  | 'reserved' | 'dispatch-start' | 'dispatch-boundary' | 'dispatch-failed'
  | 'verify' | 'verify-failed' | 'settle' | 'compensation-requested'
  | 'abort' | 'fail' | 'finish';

export interface ActionLifecycleEvent {
  seq: number;
  phase: ActionLifecyclePhase;
  kind: ActionLifecycleEventKind;
  at: number;
  actionKey?: string;
  surface?: string;
  windowId?: string;
  tokenId?: string;
  planId?: string;
  verdict?: ActionSettlementVerdict;
  reason?: string;
}

export interface ActionLifecycleSnapshot {
  phase: ActionLifecyclePhase;
  trace: ActionLifecycleEvent[];
  invariants: string[];
}

export const ACTION_LIFECYCLE_MAX_TRACE = 128;
export const ACTION_LIFECYCLE_MAX_INVARIANTS = 32;

const ALLOWED: Readonly<Record<ActionLifecyclePhase, readonly ActionLifecyclePhase[]>> = {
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

function clean(value: unknown, max = 128): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '' || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed.slice(0, max);
}

function tokenIdOf(token: string | undefined): string | undefined {
  if (!token) return undefined;
  return createHash('sha256').update(token).digest('hex').slice(0, 8);
}

function reasonCode(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed)) return trimmed;
  }
  return 'invalid-reason';
}

function cloneEvent(event: ActionLifecycleEvent): ActionLifecycleEvent {
  return { ...event };
}

/** 有界相位/事件状态机；非法转换只记 invariant，不改变旧状态。 */
export class ActionLifecycleMachine {
  private phase: ActionLifecyclePhase = 'idle';
  private trace: ActionLifecycleEvent[] = [];
  private invariants: string[] = [];
  private seq = 0;
  private readonly now: () => number;

  constructor(options: { now?: () => number; maxTrace?: number; maxInvariants?: number } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxTrace = Math.max(1, Math.min(ACTION_LIFECYCLE_MAX_TRACE, options.maxTrace ?? ACTION_LIFECYCLE_MAX_TRACE));
    this.maxInvariants = Math.max(1, Math.min(ACTION_LIFECYCLE_MAX_INVARIANTS, options.maxInvariants ?? ACTION_LIFECYCLE_MAX_INVARIANTS));
  }

  private readonly maxTrace: number;
  private readonly maxInvariants: number;

  dispatch(input: {
    phase: ActionLifecyclePhase;
    kind: ActionLifecycleEventKind;
    actionKey?: unknown;
    surface?: unknown;
    windowId?: unknown;
    token?: string;
    planId?: unknown;
    verdict?: ActionSettlementVerdict;
    reason?: unknown;
  }): boolean {
    if (this.phase !== input.phase && !ALLOWED[this.phase].includes(input.phase)) {
      this.invariants.push(`illegal:${this.phase}->${input.phase}:${input.kind}`);
      if (this.invariants.length > this.maxInvariants) this.invariants.shift();
      return false;
    }
    this.phase = input.phase;
    const event: ActionLifecycleEvent = {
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
    if (this.trace.length > this.maxTrace) this.trace.shift();
    return true;
  }

  snapshot(): ActionLifecycleSnapshot {
    return { phase: this.phase, trace: this.trace.map(cloneEvent), invariants: [...this.invariants] };
  }

  reset(): void {
    this.phase = 'idle';
    this.trace = [];
    this.invariants = [];
    this.seq = 0;
  }
}

export interface ActionLifecycleVerification {
  verified: boolean | null;
  available: boolean;
  evidence?: Record<string, unknown>;
}

export interface ActionLifecycleDurabilitySummary {
  lifecycleId: string;
  intent: boolean;
  boundary: boolean;
  settlement: boolean;
  error?: string;
}

export interface ActionLifecycleHooks<T> {
  token?: string;
  dangerous: boolean;
  targetHint?: RawActionShape;
  /** Optional pre-minted escrow plan; prepare may return a replacement. */
  escrowPlanId?: string;
  actionKey?: string;
  windowId?: string;
  /** Secret-safe autonomous run correlation; raw pilot tokens must never be passed here. */
  runId?: string;
  dryRun: boolean;
  verifyActions: boolean;
  allowUnverifiedDangerous: boolean;
  audit?: boolean;
  /** Opt-in synchronous intent/boundary/settlement WAL journal. */
  durable?: boolean;
  /** Optional explicit tracker; absent falls back to the root-configured opt-in tracker. */
  compensationTracker?: CompensationTrackerPort;
  /** Optional bounded wait for compensation terminal status; 0 preserves non-blocking behavior. */
  compensationWaitMs?: number;
  /** Optional digest-only causal trace spanning observe → decide → act → verify → terminal. */
  causalSpine?: CausalSpine;
  prepare?: () => Promise<{
    targetHint?: RawActionShape;
    escrowPlanId?: string;
    escrowSemantics?: string;
  }>;
  dispatch: (boundary: { markDispatched(): void }) => Promise<T>;
  verify?: () => Promise<ActionLifecycleVerification>;
  onEvent?: (event: ActionLifecycleEvent) => void;
}

export interface ActionLifecycleOutcome<T> {
  ok: boolean;
  dispatched: boolean;
  boundaryCrossed: boolean;
  value?: T;
  verification: ActionLifecycleVerification;
  settlement: ActionSettlementVerdict;
  settlementResult: ActionSettlementResult;
  compensation?: CompensationTrackingReceipt;
  durability?: ActionLifecycleDurabilitySummary;
  phase: ActionLifecyclePhase;
  trace: ActionLifecycleEvent[];
  /** Optional secret-safe causal spine snapshot. */
  causal?: CausalSpineSnapshot;
  error?: string;
}

export interface DeferredActionLifecycleHooks<T> extends Omit<ActionLifecycleHooks<T>, 'verify'> {}

export interface ActionLifecycleFinalizeInput {
  worldVerified: boolean | null;
  available: boolean;
  reason?: string;
}

function auditLifecycle(input: {
  enabled: boolean | undefined;
  ok: boolean;
  actionKey?: string;
  phase: ActionLifecyclePhase;
  dispatched: boolean;
  boundaryCrossed: boolean;
  settlement: ActionSettlementVerdict;
  token?: string;
  planId?: string;
  surface?: string;
  windowId?: string;
  snapshot: ActionLifecycleSnapshot;
}): void {
  if (input.enabled !== true) return;
  const marker = {
    kind: 'ACTION_LIFECYCLE' as const,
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
    void journal.appendMarker(marker).catch(() => { /* 审计旁路不阻断生命周期 */ });
  } catch { /* 审计旁路不阻断生命周期 */ }
}

const auditedCompensationReceipts = new WeakSet<object>();

function trackCompensation(input: {
  tracker?: CompensationTrackerPort;
  planId?: string;
  actionKey?: string;
  token?: string;
  audit?: boolean;
}): CompensationTrackingReceipt | undefined {
  if (input.planId === undefined) return undefined;
  const tracker = input.tracker ?? getCompensationTracker();
  if (!tracker) return undefined;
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
  } catch {
    return undefined;
  }
}

function auditCompensation(input: {
  enabled: boolean | undefined;
  receipt: CompensationTrackingReceipt | undefined;
  actionKey?: string;
  token?: string;
  planId?: string;
}): void {
  if (input.enabled !== true || input.receipt === undefined || auditedCompensationReceipts.has(input.receipt)) return;
  auditedCompensationReceipts.add(input.receipt);
  void input.receipt.done.then(snapshot => {
    const actionKey = typeof input.actionKey === 'string' && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(input.actionKey.trim())
      ? input.actionKey.trim()
      : undefined;
    const trigger = [...snapshot.trace].reverse().find(event => event.trigger !== undefined)?.trigger;
    const marker = {
      kind: 'ACTION_COMPENSATION' as const,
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
      void journal.appendMarker(marker).catch(() => { /* 审计旁路不阻断补偿 */ });
    } catch { /* 审计旁路不阻断补偿 */ }
  }).catch(() => { /* tracker 故障 fail-open */ });
}

export interface ActionLifecycleFinalization {
  settlement: ActionSettlementVerdict;
  settlementResult: ActionSettlementResult;
  compensation?: CompensationTrackingReceipt;
  durability?: ActionLifecycleDurabilitySummary;
  phase: ActionLifecyclePhase;
  trace: ActionLifecycleEvent[];
  /** Optional secret-safe causal spine snapshot. */
  causal?: CausalSpineSnapshot;
}

export interface DeferredActionLifecycleOutcome<T> {
  ok: boolean;
  dispatched: boolean;
  boundaryCrossed: boolean;
  value?: T;
  durability?: ActionLifecycleDurabilitySummary;
  phase: ActionLifecyclePhase;
  trace: ActionLifecycleEvent[];
  /** Optional secret-safe causal spine snapshot. */
  causal?: CausalSpineSnapshot;
  error?: string;
  finalize: (input: ActionLifecycleFinalizeInput) => ActionLifecycleFinalization;
}

function causalStageForPhase(phase: ActionLifecyclePhase): 'observe' | 'decide' | 'act' | 'verify' | 'terminal' {
  if (phase === 'preparing' || phase === 'prepared') return 'decide';
  if (phase === 'reserving' || phase === 'reserved' || phase === 'dispatching' || phase === 'dispatched') return 'act';
  if (phase === 'verifying' || phase === 'settling' || phase === 'settled') return 'verify';
  if (phase === 'aborted' || phase === 'failed' || phase === 'finished') return 'terminal';
  return 'observe';
}

function causalStatusForEvent(event: ActionLifecycleEvent, effect: boolean | null): Exclude<CausalSpineStatus, 'pending'> {
  if (event.phase === 'aborted') return 'aborted';
  if (event.phase === 'failed') return 'failed';
  if (event.phase === 'finished') {
    if (event.verdict === 'redemption-failed') return 'failed';
    if (event.verdict === 'attempt-registered') return 'escalated';
    return causalEffectStatus(true, effect);
  }
  if (event.phase === 'settled') {
    if (event.verdict === 'consumed') return 'completed';
    if (event.verdict === 'redemption-failed') return 'failed';
    if (event.verdict === 'attempt-registered') return 'escalated';
    return 'unknown';
  }
  if (event.kind.endsWith('failed') || event.kind === 'reserve-denied') return 'rejected';
  if (event.kind === 'prepared' || event.kind === 'reserved' || event.kind === 'dispatch-boundary') return 'accepted';
  return 'started';
}

function projectLifecycle(spine: CausalSpine | undefined) {
  let active = spine instanceof CausalSpine;
  let terminal = false;
  return {
    record(event: ActionLifecycleEvent, effect: boolean | null): void {
      // A bookkeeping finish after an abort or failure carries no new world evidence.
      if (!active || !spine || terminal) return;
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
      } catch { active = false; }
    },
    receipt(): { causal?: CausalSpineSnapshot } {
      if (!active || !spine) return {};
      const causal = readCausalSpineSnapshot(spine);
      return causal ? { causal } : {};
    },
  };
}

function createDurableLifecycleWriter(input: {
  enabled: boolean | undefined;
  dangerous: boolean;
  dryRun: boolean;
  token?: string;
  actionKey?: string;
  windowId?: string;
  runId?: string;
  targetHint?: () => RawActionShape | undefined;
  planId?: () => string | undefined;
  snapshot?: () => ActionLifecycleSnapshot;
  dispatched?: () => boolean;
  boundaryCrossed?: () => boolean;
  settlement?: () => ActionSettlementVerdict;
}): { summary: ActionLifecycleDurabilitySummary; write: (stage: DurableActionLifecycleStage, phase: DurableActionLifecyclePhase, reason?: string) => boolean } | undefined {
  if (input.enabled !== true) return undefined;
  const summary: ActionLifecycleDurabilitySummary = {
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
  const write = (stage: DurableActionLifecycleStage, phase: DurableActionLifecyclePhase, reason?: string): boolean => {
    if (input.runId !== undefined && !/^[0-9a-f]{16}$/.test(input.runId)) {
      summary.error = 'invalid-run-id';
      return false;
    }
    const surface = clean(input.targetHint?.()?.surface, 256);
    const planId = clean(input.planId?.(), 64);
    const settlement = input.settlement?.();
    const event: DurableActionLifecycleEvent = {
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
    } else if (stage === 'settlement') {
      if (settlement === undefined || input.dispatched === undefined || input.boundaryCrossed === undefined) {
        summary.error = 'invalid-settlement-state';
        return false;
      }
      event.settlement = settlement;
      event.dispatched = input.dispatched();
      event.boundaryCrossed = input.boundaryCrossed();
    }
    let result: ReturnType<typeof journal.appendDurableActionLifecycle>;
    try {
      result = journal.appendDurableActionLifecycle(event);
    } catch {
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
export async function runActionLifecycle<T>(hooks: ActionLifecycleHooks<T>): Promise<ActionLifecycleOutcome<T>> {
  const projection = projectLifecycle(hooks.causalSpine);
  const machine = new ActionLifecycleMachine();
  let targetHint = hooks.targetHint;
  let escrowPlanId: string | undefined = hooks.escrowPlanId;
  let escrowSemantics: string | undefined;
  let reservationHeld = false;
  let dispatched = false;
  let boundaryCrossed = false;
  let settled = false;
  let settlement: ActionSettlementVerdict = 'not-applicable';
  let settlementResult: ActionSettlementResult = { verdict: 'not-applicable' };
  let verification: ActionLifecycleVerification = { verified: null, available: false };
  let compensation: CompensationTrackingReceipt | undefined;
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
  const emit = (input: Parameters<ActionLifecycleMachine['dispatch']>[0]): void => {
    const accepted = machine.dispatch(input);
    if (!accepted) return;
    const event = machine.snapshot().trace.at(-1)!;
    projection.record(event, !hooks.dryRun && verification.available ? verification.verified : null);
    try { hooks.onEvent?.(event); } catch { /* 审计旁路不阻断生命周期 */ }
  };
  const settle = (input: {
    dispatched: boolean;
    worldVerified: boolean | null;
    available: boolean;
    reason?: string;
  }): ActionSettlementVerdict => {
    if (settled) return settlement;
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
  const settleWithTrace = (input: {
    dispatched: boolean;
    worldVerified: boolean | null;
    available: boolean;
    reason?: string;
  }): ActionSettlementVerdict => {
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
  const finish = <T>(ok: boolean, error?: string, value?: T): ActionLifecycleOutcome<T> => {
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
  const emitCompensationIfNeeded = async (): Promise<void> => {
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
        try { await waitForCompensation(compensation, hooks.compensationWaitMs); } catch { /* wait fail-open */ }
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
    if (prepared?.targetHint !== undefined) targetHint = prepared.targetHint;
    if (prepared?.escrowPlanId !== undefined) escrowPlanId = prepared.escrowPlanId;
    if (prepared?.escrowSemantics !== undefined) escrowSemantics = prepared.escrowSemantics;
    emit({ phase: 'prepared', kind: 'prepared', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
  } catch (error) {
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
  const markDispatched = (): void => {
    if (boundaryCrossed) return;
    if (durable !== undefined && !durable.write('boundary', 'dispatched')) {
      throw new Error(durable.summary.error ?? 'durability-unavailable');
    }
    boundaryCrossed = true;
    dispatched = true;
    emit({ phase: 'dispatched', kind: 'dispatch-boundary', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
  };
  let value: T | undefined;
  try {
    value = await hooks.dispatch({ markDispatched });
    if (!boundaryCrossed) markDispatched();
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    if (boundaryCrossed) {
      settleWithTrace({ dispatched: true, worldVerified: false, available: true, reason: 'dispatch-failed' });
      await emitCompensationIfNeeded();
      emit({ phase: 'failed', kind: 'dispatch-failed', reason: 'dispatch-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    } else {
      settleWithTrace({ dispatched: false, worldVerified: null, available: false, reason: 'dispatch-failed' });
      emit({ phase: 'aborted', kind: 'dispatch-failed', reason: 'dispatch-failed', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
    }
    return finish(false, errorText);
  }

  emit({ phase: 'verifying', kind: 'verify', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId });
  try {
    verification = hooks.verify ? await hooks.verify() : { verified: null, available: false };
  } catch {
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
export async function runActionLifecycleDeferred<T>(
  hooks: DeferredActionLifecycleHooks<T>,
): Promise<DeferredActionLifecycleOutcome<T>> {
  const projection = projectLifecycle(hooks.causalSpine);
  let effect: boolean | null = null;
  const machine = new ActionLifecycleMachine();
  let targetHint = hooks.targetHint;
  let escrowPlanId: string | undefined = hooks.escrowPlanId;
  let escrowSemantics: string | undefined;
  let reservationHeld = false;
  let boundaryCrossed = false;
  let settlement: ActionSettlementVerdict = 'not-applicable';
  let settlementResult: ActionSettlementResult = { verdict: 'not-applicable' };
  let finalization: ActionLifecycleFinalization | undefined;
  let compensation: CompensationTrackingReceipt | undefined;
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
  const emit = (input: Parameters<ActionLifecycleMachine['dispatch']>[0]): void => {
    const accepted = machine.dispatch(input);
    if (!accepted) return;
    const event = machine.snapshot().trace.at(-1)!;
    projection.record(event, effect);
    try { hooks.onEvent?.(event); } catch { /* 审计旁路不阻断生命周期 */ }
  };
  const settleWithTrace = (input: {
    dispatched: boolean;
    worldVerified: boolean | null;
    available: boolean;
    reason?: string;
  }): void => {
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
  const complete = (
    input: { worldVerified: boolean | null; available: boolean; reason?: string },
    terminal?: { phase: 'aborted' | 'failed'; kind: 'abort' | 'dispatch-failed'; reason?: string },
  ): ActionLifecycleFinalization => {
    if (finalization) return finalization;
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
    } else if (!dispatched) {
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
  const finalize = (input: ActionLifecycleFinalizeInput): ActionLifecycleFinalization =>
    complete(input, boundaryCrossed ? undefined : { phase: 'aborted', kind: 'abort', reason: input.reason });
  const outcome = (ok: boolean, error?: string, value?: T): DeferredActionLifecycleOutcome<T> => ({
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
    if (prepared?.targetHint !== undefined) targetHint = prepared.targetHint;
    if (prepared?.escrowPlanId !== undefined) escrowPlanId = prepared.escrowPlanId;
    if (prepared?.escrowSemantics !== undefined) escrowSemantics = prepared.escrowSemantics;
    emit({ phase: 'prepared', kind: 'prepared', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
  } catch (error) {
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
  const markDispatched = (): void => {
    if (boundaryCrossed) return;
    if (durable !== undefined && !durable.write('boundary', 'dispatched')) {
      throw new Error(durable.summary.error ?? 'durability-unavailable');
    }
    boundaryCrossed = true;
    emit({ phase: 'dispatched', kind: 'dispatch-boundary', actionKey: hooks.actionKey, token: hooks.token, planId: escrowPlanId, surface: targetHint?.surface, windowId: hooks.windowId });
  };
  let value: T | undefined;
  try {
    value = await hooks.dispatch({ markDispatched });
  } catch (error) {
    const errorText = error instanceof Error ? error.message : String(error);
    complete(
      { worldVerified: false, available: true, reason: 'dispatch-failed' },
      boundaryCrossed
        ? { phase: 'failed', kind: 'dispatch-failed', reason: 'dispatch-failed' }
        : { phase: 'aborted', kind: 'dispatch-failed', reason: 'dispatch-failed' },
    );
    return outcome(false, errorText);
  }
  return outcome(true, undefined, value);
}
