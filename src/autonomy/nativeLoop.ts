// Frontier Native Typed Loop: explicit phase/state/evidence/budget contract.
// The machine is an observation and invariant sidecar; it never replaces the
// autonomous loop's safety gates or completion oracle.
import { finiteOr as finite } from '../dialects/numbers';
import type { PolicyAction, StepOutcome } from './policyEngine';
import { actionSignature } from './counterfactual';

export type NativeLoopPhase =
  | 'idle' | 'observing' | 'planning' | 'gating'
  | 'acting' | 'verifying' | 'remembering' | 'finished';

export type NativeLoopStatus = 'running' | 'achieved' | 'failed' | 'aborted' | 'blocked';

export interface NativeLoopBudget {
  maxSteps: number;
  maxMs: number;
  stepsUsed: number;
  startedAt: number;
  elapsedMs: number;
  remainingSteps: number;
  remainingMs: number;
}

export interface NativeLoopCriteriaEvidence {
  index: number;
  status: string;
}

export interface NativeLoopState {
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
  outcome: { outcome: StepOutcome; physicalDispatches: number | null; at: number } | null;
  verification: {
    criteriaEvidence: NativeLoopCriteriaEvidence[];
    finalStateStatus: string | null;
    at: number;
  } | null;
  invariants: string[];
  revision: number;
}

export type NativeLoopEvent =
  | { type: 'begin'; at: number; maxSteps: number; maxMs: number }
  | { type: 'tick'; at: number; step: number; remainingSteps: number; remainingMs: number }
  | { type: 'observation'; at: number; dhash: string | null }
  | {
      type: 'decision';
      at: number;
      action: PolicyAction;
      candidates?: readonly PolicyAction[];
      uncertain: boolean;
      degraded: boolean;
    }
  | { type: 'gate'; at: number; allowed: boolean; riskTier: string; reason: string }
  | { type: 'dispatch'; at: number; action: PolicyAction }
  | { type: 'outcome'; at: number; outcome: StepOutcome; physicalDispatches?: number }
  | {
      type: 'verification';
      at: number;
      criteriaEvidence?: readonly NativeLoopCriteriaEvidence[];
      finalStateStatus?: string | null;
    }
  | { type: 'remember'; at: number }
  | { type: 'finish'; at: number; status: Exclude<NativeLoopStatus, 'running'>; reason?: string };

export interface NativeLoopTraceEntry {
  seq: number;
  type: NativeLoopEvent['type'] | 'unknown';
  at: number;
  phaseBefore: NativeLoopPhase;
  phaseAfter: NativeLoopPhase;
  accepted: boolean;
  detail: string;
}

export interface NativeLoopStats {
  traceEntries: number;
  evictedTraceEntries: number;
  invariants: number;
  revision: number;
}

export interface NativeLoopPort {
  dispatch(event: NativeLoopEvent): void;
  snapshot(): NativeLoopState;
  trace(): NativeLoopTraceEntry[];
  reset(): void;
}

export const NATIVE_LOOP_MAX_TRACE = 256;
export const NATIVE_LOOP_MAX_INVARIANTS = 32;

const PHASES = new Set<NativeLoopPhase>([
  'idle', 'observing', 'planning', 'gating', 'acting', 'verifying', 'remembering', 'finished',
]);
const TERMINAL_STATUSES = new Set<Exclude<NativeLoopStatus, 'running'>>([
  'achieved', 'failed', 'aborted', 'blocked',
]);
const OUTCOMES = new Set<StepOutcome>(['progress', 'no_effect', 'regress', 'error']);

function clip(value: unknown, max = 256): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function nonNegative(value: unknown, fallback = 0): number {
  return Math.max(0, finite(value, fallback));
}

function unboundedMs(value: unknown): number {
  const n = finite(value, Number.MAX_SAFE_INTEGER);
  return n === Number.POSITIVE_INFINITY ? Number.MAX_SAFE_INTEGER : Math.max(0, n);
}

function validAction(value: unknown): value is PolicyAction {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const action = value as Partial<PolicyAction>;
  const kind = (action as { kind?: unknown }).kind;
  return typeof kind === 'string' && kind.length > 0 &&
    (action.riskTier === 'benign' || action.riskTier === 'sensitive' || action.riskTier === 'destructive');
}

function cloneState(state: NativeLoopState): NativeLoopState {
  return {
    ...state,
    budget: { ...state.budget },
    observation: state.observation ? { ...state.observation } : null,
    decision: state.decision
      ? { ...state.decision, candidateSignatures: [...state.decision.candidateSignatures] }
      : null,
    gate: state.gate ? { ...state.gate } : null,
    action: state.action ? { ...state.action } : null,
    outcome: state.outcome ? { ...state.outcome } : null,
    verification: state.verification
      ? { ...state.verification, criteriaEvidence: state.verification.criteriaEvidence.map(item => ({ ...item })) }
      : null,
    invariants: [...state.invariants],
  };
}

export function createNativeLoopState(): NativeLoopState {
  return {
    phase: 'idle',
    status: 'running',
    cycle: 0,
    step: 0,
    budget: {
      maxSteps: 0,
      maxMs: Number.MAX_SAFE_INTEGER,
      stepsUsed: 0,
      startedAt: 0,
      elapsedMs: 0,
      remainingSteps: 0,
      remainingMs: Number.MAX_SAFE_INTEGER,
    },
    observation: null,
    decision: null,
    gate: null,
    action: null,
    outcome: null,
    verification: null,
    invariants: [],
    revision: 0,
  };
}

function addInvariant(state: NativeLoopState, message: string): void {
  state.invariants.push(clip(message, 512));
  while (state.invariants.length > NATIVE_LOOP_MAX_INVARIANTS) state.invariants.shift();
}

function invalid(state: NativeLoopState, eventType: string, reason: string): NativeLoopState {
  addInvariant(state, `${eventType}: ${reason}`);
  state.revision += 1;
  return state;
}

export interface NativeLoopReduction {
  state: NativeLoopState;
  accepted: boolean;
  reason?: string;
}

function sanitizeCriteriaEvidence(value: unknown): NativeLoopCriteriaEvidence[] {
  if (!Array.isArray(value)) return [];
  const out: NativeLoopCriteriaEvidence[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const index = (item as { index?: unknown }).index;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || seen.has(index)) continue;
    seen.add(index);
    out.push({ index, status: clip((item as { status?: unknown }).status, 64) || 'unknown' });
    if (out.length >= 64) break;
  }
  return out;
}

/** Pure, deterministic reducer. Invalid transitions preserve state and add an invariant. */
export function reduceNativeLoop(current: NativeLoopState, event: NativeLoopEvent): NativeLoopReduction {
  const state = cloneState(current);
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    return { state: invalid(state, 'unknown', 'event must be an object'), accepted: false, reason: 'malformed event' };
  }
  const type = (event as { type?: unknown }).type;
  if (typeof type !== 'string') {
    return { state: invalid(state, 'unknown', 'event type is missing'), accepted: false, reason: 'missing event type' };
  }
  const at = nonNegative((event as { at?: unknown }).at, state.budget.startedAt);
  const reject = (reason: string): NativeLoopReduction => ({
    state: invalid(state, type, reason),
    accepted: false,
    reason,
  });

  switch (type) {
    case 'begin': {
      if (state.phase !== 'idle') return reject(`cannot begin from ${state.phase}`);
      const maxSteps = nonNegative((event as { maxSteps?: unknown }).maxSteps);
      if (maxSteps < 1) return reject('maxSteps must be at least 1');
      state.phase = 'observing';
      state.status = 'running';
      state.cycle = 0;
      state.step = 0;
      state.budget = {
        maxSteps: Math.floor(maxSteps),
        maxMs: unboundedMs((event as { maxMs?: unknown }).maxMs),
        stepsUsed: 0,
        startedAt: at,
        elapsedMs: 0,
        remainingSteps: Math.floor(maxSteps),
        remainingMs: unboundedMs((event as { maxMs?: unknown }).maxMs),
      };
      state.observation = null;
      state.decision = null;
      state.gate = null;
      state.action = null;
      state.outcome = null;
      state.verification = null;
      state.invariants = [];
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'tick': {
      if (state.phase === 'idle' || state.phase === 'finished') return reject(`cannot tick from ${state.phase}`);
      state.step = nonNegative((event as { step?: unknown }).step, state.step);
      state.budget.stepsUsed = state.step;
      state.budget.elapsedMs = Math.max(0, at - state.budget.startedAt);
      state.budget.remainingSteps = nonNegative((event as { remainingSteps?: unknown }).remainingSteps, 0);
      state.budget.remainingMs = unboundedMs((event as { remainingMs?: unknown }).remainingMs);
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'observation': {
      if (state.phase !== 'observing') return reject(`cannot observe from ${state.phase}`);
      const dhash = clip((event as { dhash?: unknown }).dhash, 128);
      state.observation = { dhash: dhash !== '' ? dhash : null, at };
      state.phase = 'planning';
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'decision': {
      if (state.phase !== 'planning') return reject(`cannot decide from ${state.phase}`);
      const action = (event as { action?: unknown }).action;
      if (!validAction(action)) return reject('decision action is invalid');
      const signature = actionSignature(action);
      if (signature === '') return reject('decision action signature is empty');
      const rawCandidates = (event as { candidates?: unknown }).candidates;
      const candidateSignatures: string[] = [signature];
      const seen = new Set<string>([signature]);
      if (Array.isArray(rawCandidates)) {
        for (const candidate of rawCandidates) {
          if (!validAction(candidate)) continue;
          const candidateSignature = actionSignature(candidate);
          if (candidateSignature === '' || seen.has(candidateSignature)) continue;
          seen.add(candidateSignature);
          candidateSignatures.push(candidateSignature);
          if (candidateSignatures.length >= 16) break;
        }
      }
      state.decision = {
        actionSignature: signature,
        candidateSignatures,
        uncertain: (event as { uncertain?: unknown }).uncertain === true,
        degraded: (event as { degraded?: unknown }).degraded === true,
      };
      state.phase = 'gating';
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'gate': {
      if (state.phase !== 'gating') return reject(`cannot gate from ${state.phase}`);
      const allowed = (event as { allowed?: unknown }).allowed === true;
      state.gate = {
        allowed,
        riskTier: clip((event as { riskTier?: unknown }).riskTier, 32) || 'unknown',
        reason: clip((event as { reason?: unknown }).reason, 256),
      };
      if (allowed) state.phase = 'acting';
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'dispatch': {
      if (state.phase !== 'acting') return reject(`cannot dispatch from ${state.phase}`);
      if (state.gate?.allowed !== true) return reject('dispatch requires an allowed gate');
      const action = (event as { action?: unknown }).action;
      if (!validAction(action)) return reject('dispatch action is invalid');
      state.action = {
        signature: actionSignature(action),
        riskTier: action.riskTier,
        at,
      };
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'outcome': {
      if (state.phase !== 'acting') return reject(`cannot record outcome from ${state.phase}`);
      if (state.action === null) return reject('outcome requires a dispatched action');
      const outcome = (event as { outcome?: unknown }).outcome;
      if (typeof outcome !== 'string' || !OUTCOMES.has(outcome as StepOutcome)) return reject('outcome is invalid');
      const physical = (event as { physicalDispatches?: unknown }).physicalDispatches;
      state.outcome = {
        outcome: outcome as StepOutcome,
        physicalDispatches: typeof physical === 'number' && Number.isFinite(physical) ? Math.max(0, physical) : null,
        at,
      };
      state.phase = 'verifying';
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'verification': {
      if (state.phase !== 'verifying') return reject(`cannot verify from ${state.phase}`);
      state.verification = {
        criteriaEvidence: sanitizeCriteriaEvidence((event as { criteriaEvidence?: unknown }).criteriaEvidence),
        finalStateStatus: clip((event as { finalStateStatus?: unknown }).finalStateStatus, 32) || null,
        at,
      };
      state.phase = 'remembering';
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'remember': {
      if (state.phase !== 'remembering' && state.phase !== 'verifying' &&
          state.phase !== 'acting' && state.phase !== 'gating' && state.phase !== 'planning') {
        return reject(`cannot remember from ${state.phase}`);
      }
      state.cycle += 1;
      state.observation = null;
      state.decision = null;
      state.gate = null;
      state.action = null;
      state.outcome = null;
      state.verification = null;
      state.phase = 'observing';
      state.revision += 1;
      return { state, accepted: true };
    }
    case 'finish': {
      if (state.phase === 'finished') return reject('loop is already finished');
      const status = (event as { status?: unknown }).status;
      if (typeof status !== 'string' || !TERMINAL_STATUSES.has(status as Exclude<NativeLoopStatus, 'running'>)) {
        return reject('finish status is invalid');
      }
      state.status = status as Exclude<NativeLoopStatus, 'running'>;
      state.phase = 'finished';
      state.budget.elapsedMs = Math.max(0, at - state.budget.startedAt);
      state.budget.remainingMs = Math.max(0, state.budget.maxMs - state.budget.elapsedMs);
      state.revision += 1;
      return { state, accepted: true };
    }
    default:
      return reject(`unknown event type ${type}`);
  }
}

function traceDetail(event: NativeLoopEvent): string {
  switch (event.type) {
    case 'begin': return `maxSteps=${event.maxSteps}, maxMs=${event.maxMs}`;
    case 'tick': return `step=${event.step}, remainingSteps=${event.remainingSteps}, remainingMs=${event.remainingMs}`;
    case 'observation': return `dhash=${clip(event.dhash, 128) || 'none'}`;
    case 'decision': return `action=${actionSignature(event.action)}, candidates=${Array.isArray(event.candidates) ? event.candidates.length : 0}`;
    case 'gate': return `allowed=${event.allowed === true}, riskTier=${clip(event.riskTier, 32)}`;
    case 'dispatch': return `action=${actionSignature(event.action)}`;
    case 'outcome': return `outcome=${clip(event.outcome, 32)}, physical=${event.physicalDispatches ?? 'none'}`;
    case 'verification': return `criteria=${Array.isArray(event.criteriaEvidence) ? event.criteriaEvidence.length : 0}, final=${clip(event.finalStateStatus, 32) || 'none'}`;
    case 'remember': return `cycle complete`;
    case 'finish': return `status=${clip(event.status, 32)}`;
    default: return 'unknown';
  }
}

export class NativeLoopMachine implements NativeLoopPort {
  private state = createNativeLoopState();
  private entries: NativeLoopTraceEntry[] = [];
  private nextSeq = 1;
  private evictedTraceEntries = 0;

  dispatch(event: NativeLoopEvent): void {
    const phaseBefore = this.state.phase;
    const reduction = reduceNativeLoop(this.state, event);
    this.state = reduction.state;
    const rawType = event && typeof event === 'object' ? (event as { type?: unknown }).type : undefined;
    const type = typeof rawType === 'string' ? rawType as NativeLoopEvent['type'] : 'unknown';
    const at = event && typeof event === 'object' ? nonNegative((event as { at?: unknown }).at) : 0;
    const detail = event && typeof event === 'object' && typeof rawType === 'string'
      ? traceDetail(event)
      : 'malformed event';
    this.entries.push({
      seq: this.nextSeq++,
      type,
      at,
      phaseBefore,
      phaseAfter: this.state.phase,
      accepted: reduction.accepted,
      detail: clip(detail, 512),
    });
    while (this.entries.length > NATIVE_LOOP_MAX_TRACE) {
      this.entries.shift();
      this.evictedTraceEntries++;
    }
  }

  snapshot(): NativeLoopState {
    return cloneState(this.state);
  }

  trace(): NativeLoopTraceEntry[] {
    return this.entries.map(entry => ({ ...entry }));
  }

  stats(): NativeLoopStats {
    return {
      traceEntries: this.entries.length,
      evictedTraceEntries: this.evictedTraceEntries,
      invariants: this.state.invariants.length,
      revision: this.state.revision,
    };
  }

  reset(): void {
    this.state = createNativeLoopState();
    this.entries = [];
    this.nextSeq = 1;
    this.evictedTraceEntries = 0;
  }
}
