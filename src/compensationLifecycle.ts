// Frontier verifiable compensation lifecycle: a bounded, deterministic sidecar
// over reversalEscrow. It observes compensation; it never executes or approves it.
export type CompensationLifecyclePhase =
  | 'idle' | 'requested' | 'claimed' | 'executing' | 'verifying'
  | 'verified' | 'unverified' | 'failed' | 'degraded' | 'human-attention' | 'finished';

export type CompensationLifecycleOutcome =
  | 'verified' | 'unverified' | 'failed' | 'degraded' | 'human-attention';

export type CompensationLifecycleEventKind =
  | 'request' | 'claim' | 'step-start' | 'step-ok' | 'step-failed'
  | 'verify-start' | 'verify-pass' | 'verify-unavailable' | 'verify-fail'
  | 'degrade' | 'escalate' | 'acknowledge' | 'finish';

export type CompensationStepMethod =
  | 'hotkey' | 'menu' | 'recycle-bin-restore' | 'clipboard-restore'
  | 'navigate' | 'shaper-undo' | 'custom';

export type CompensationTrigger =
  | 'acceptance-verified' | 'no-effect' | 'error' | 'interrupt' | 'ttl-expired'
  | 'acceptance-failed' | 'reservation-denied' | 'superseded' | 'crash-recovery'
  | 'pre-dispatch-aborted';

export interface CompensationLifecycleEventInput {
  kind: CompensationLifecycleEventKind;
  planId?: string;
  at?: number;
  actionKey?: unknown;
  tokenId?: unknown;
  reason?: unknown;
  stepIndex?: unknown;
  stepMethod?: unknown;
  trigger?: unknown;
}

export interface CompensationLifecycleEvent {
  seq: number;
  kind: CompensationLifecycleEventKind;
  phase: CompensationLifecyclePhase;
  at: number;
  planId?: string;
  actionKey?: string;
  tokenId?: string;
  reason?: string;
  stepIndex?: number;
  stepMethod?: CompensationStepMethod;
  trigger?: CompensationTrigger;
}

export interface CompensationLifecycleSnapshot {
  planId: string | null;
  phase: CompensationLifecyclePhase;
  outcome: CompensationLifecycleOutcome | null;
  trace: CompensationLifecycleEvent[];
  invariants: string[];
  executedSteps: number;
  lastStepMethod: CompensationStepMethod | null;
  verification: 'not-started' | 'running' | 'passed' | 'unavailable' | 'failed';
  humanAttention: boolean;
  acknowledgedAt: number | null;
  stats: {
    traceEntries: number;
    evictedTraceEntries: number;
    invariants: number;
    requests: number;
    terminalEvents: number;
  };
}

export interface CompensationLifecyclePort {
  dispatch(event: CompensationLifecycleEventInput): boolean;
  snapshot(): CompensationLifecycleSnapshot;
  reset(): void;
}

export type CompensationLifecycleObserver = (event: CompensationLifecycleEventInput) => void;

export const COMPENSATION_LIFECYCLE_MAX_TRACE = 128;
export const COMPENSATION_LIFECYCLE_MAX_INVARIANTS = 32;

const STEP_METHODS = new Set<CompensationStepMethod>([
  'hotkey', 'menu', 'recycle-bin-restore', 'clipboard-restore',
  'navigate', 'shaper-undo', 'custom',
]);
const TRIGGERS = new Set<CompensationTrigger>([
  'acceptance-verified', 'no-effect', 'error', 'interrupt', 'ttl-expired',
  'acceptance-failed', 'reservation-denied', 'superseded', 'crash-recovery',
  'pre-dispatch-aborted',
]);
const EVENT_KINDS = new Set<CompensationLifecycleEventKind>([
  'request', 'claim', 'step-start', 'step-ok', 'step-failed',
  'verify-start', 'verify-pass', 'verify-unavailable', 'verify-fail',
  'degrade', 'escalate', 'acknowledge', 'finish',
]);

const ALLOWED: Readonly<Record<CompensationLifecyclePhase, readonly CompensationLifecyclePhase[]>> = {
  idle: ['requested'],
  requested: ['claimed', 'degraded', 'human-attention'],
  claimed: ['executing', 'failed', 'degraded', 'human-attention'],
  executing: ['executing', 'verifying', 'failed', 'degraded', 'human-attention'],
  verifying: ['verified', 'unverified', 'failed', 'human-attention'],
  verified: ['finished'],
  unverified: ['finished'],
  failed: ['human-attention'],
  degraded: ['finished', 'human-attention'],
  'human-attention': ['human-attention', 'finished'],
  finished: [],
};

function clean(value: unknown, max = 128): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '' || /[\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  return trimmed.slice(0, max);
}

function reasonCode(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed)) return trimmed;
  }
  return 'invalid-reason';
}

function actionKeyCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(trimmed) ? trimmed : undefined;
}

function tokenIdHash(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^[a-f0-9]{8}$/.test(trimmed) ? trimmed : undefined;
}

function stepMethod(value: unknown): CompensationStepMethod | undefined {
  return typeof value === 'string' && STEP_METHODS.has(value as CompensationStepMethod)
    ? value as CompensationStepMethod
    : undefined;
}

function trigger(value: unknown): CompensationTrigger | undefined {
  return typeof value === 'string' && TRIGGERS.has(value as CompensationTrigger)
    ? value as CompensationTrigger
    : undefined;
}

function phaseForEvent(kind: CompensationLifecycleEventKind): CompensationLifecyclePhase {
  switch (kind) {
    case 'request': return 'requested';
    case 'claim': return 'claimed';
    case 'step-start':
    case 'step-ok': return 'executing';
    case 'step-failed': return 'failed';
    case 'verify-start': return 'verifying';
    case 'verify-pass': return 'verified';
    case 'verify-unavailable': return 'unverified';
    case 'verify-fail': return 'failed';
    case 'degrade': return 'degraded';
    case 'escalate': return 'human-attention';
    case 'acknowledge': return 'human-attention';
    case 'finish': return 'finished';
    default: return 'idle';
  }
}

function outcomeOf(phase: CompensationLifecyclePhase): CompensationLifecycleOutcome | null {
  if (phase === 'verified' || phase === 'unverified' || phase === 'failed'
      || phase === 'degraded' || phase === 'human-attention') return phase;
  return null;
}

function isTerminalPhase(phase: CompensationLifecyclePhase): boolean {
  return phase === 'verified' || phase === 'unverified' || phase === 'failed'
    || phase === 'degraded' || phase === 'human-attention';
}

/** Pure in-memory machine. Invalid transitions preserve state and append an invariant. */
export class CompensationLifecycleMachine implements CompensationLifecyclePort {
  private phase: CompensationLifecyclePhase = 'idle';
  private planId: string | null = null;
  private trace: CompensationLifecycleEvent[] = [];
  private invariants: string[] = [];
  private seq = 0;
  private executedSteps = 0;
  private lastStepMethod: CompensationStepMethod | null = null;
  private verification: CompensationLifecycleSnapshot['verification'] = 'not-started';
  private humanAttention = false;
  private acknowledgedAt: number | null = null;
  private outcome: CompensationLifecycleOutcome | null = null;
  private requests = 0;
  private terminalEvents = 0;
  private evictedTraceEntries = 0;
  private readonly now: () => number;
  private readonly maxTrace: number;
  private readonly maxInvariants: number;

  constructor(options: { now?: () => number; maxTrace?: number; maxInvariants?: number } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxTrace = Math.max(1, Math.min(COMPENSATION_LIFECYCLE_MAX_TRACE, options.maxTrace ?? COMPENSATION_LIFECYCLE_MAX_TRACE));
    this.maxInvariants = Math.max(1, Math.min(COMPENSATION_LIFECYCLE_MAX_INVARIANTS, options.maxInvariants ?? COMPENSATION_LIFECYCLE_MAX_INVARIANTS));
  }

  dispatch(input: CompensationLifecycleEventInput): boolean {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      this.reject('unknown', 'malformed event');
      return false;
    }
    const kind = input.kind;
    if (!EVENT_KINDS.has(kind)) {
      this.reject('unknown', 'invalid event kind');
      return false;
    }
    const requestedPlanId = clean(input.planId, 64);
    if (kind === 'request') {
      if (requestedPlanId === undefined) {
        this.reject(kind, 'planId is required');
        return false;
      }
      if (this.phase !== 'idle') {
        if (this.planId === requestedPlanId) return true;
        this.reject(kind, 'planId already bound');
        return false;
      }
      this.planId = requestedPlanId;
      this.requests++;
      this.phase = 'requested';
      this.append(kind, requestedPlanId, input);
      return true;
    }
    if (this.phase === 'idle') {
      this.reject(kind, 'request must precede compensation events');
      return false;
    }
    if (requestedPlanId !== undefined && requestedPlanId !== this.planId) {
      this.reject(kind, 'planId mismatch');
      return false;
    }
    if (this.phase === 'finished') {
      if (kind === 'finish') return true;
      this.reject(kind, 'lifecycle already finished');
      return false;
    }
    const nextPhase = phaseForEvent(kind);
    if (isTerminalPhase(this.phase) && nextPhase === this.phase && kind !== 'acknowledge') {
      return true;
    }
    if (this.phase !== nextPhase && !ALLOWED[this.phase].includes(nextPhase)) {
      this.reject(kind, `cannot ${kind} from ${this.phase}`);
      return false;
    }
    if (kind === 'acknowledge' && this.phase !== 'human-attention') {
      this.reject(kind, `cannot acknowledge from ${this.phase}`);
      return false;
    }
    if (kind === 'finish' && !isTerminalPhase(this.phase)) {
      this.reject(kind, `cannot finish from ${this.phase}`);
      return false;
    }
    if (kind === 'step-start') {
      const index = input.stepIndex;
      if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
        this.reject(kind, 'stepIndex must be a non-negative integer');
        return false;
      }
      this.executedSteps = Math.max(this.executedSteps, index + 1);
      this.lastStepMethod = stepMethod(input.stepMethod) ?? this.lastStepMethod;
    }
    if (kind === 'verify-start') this.verification = 'running';
    if (kind === 'verify-pass') this.verification = 'passed';
    if (kind === 'verify-unavailable') this.verification = 'unavailable';
    if (kind === 'verify-fail') this.verification = 'failed';
    if (kind === 'acknowledge') this.acknowledgedAt = this.safeNow(input.at);
    if (isTerminalPhase(nextPhase)) {
      this.outcome = outcomeOf(nextPhase);
      this.terminalEvents++;
      if (nextPhase === 'human-attention') this.humanAttention = true;
    }
    this.phase = nextPhase;
    this.append(kind, this.planId ?? undefined, input);
    return true;
  }

  private safeNow(value: unknown): number {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
    try {
      const now = this.now();
      return typeof now === 'number' && Number.isFinite(now) && now >= 0 ? Math.floor(now) : 0;
    } catch {
      return 0;
    }
  }

  private reject(kind: string, reason: string): void {
    this.invariants.push(`${kind}: ${reason}`.slice(0, 512));
    while (this.invariants.length > this.maxInvariants) this.invariants.shift();
  }

  private append(kind: CompensationLifecycleEventKind, planId: string | undefined, input: CompensationLifecycleEventInput): void {
    const event: CompensationLifecycleEvent = {
      seq: ++this.seq,
      kind,
      phase: this.phase,
      at: this.safeNow(input.at),
      ...(planId ? { planId } : {}),
      ...(actionKeyCode(input.actionKey) ? { actionKey: actionKeyCode(input.actionKey) } : {}),
      ...(tokenIdHash(input.tokenId) ? { tokenId: tokenIdHash(input.tokenId) } : {}),
      ...(reasonCode(input.reason) !== undefined ? { reason: reasonCode(input.reason) } : {}),
      ...(typeof input.stepIndex === 'number' && Number.isInteger(input.stepIndex) && input.stepIndex >= 0
        ? { stepIndex: input.stepIndex }
        : {}),
      ...(stepMethod(input.stepMethod) ? { stepMethod: stepMethod(input.stepMethod) } : {}),
      ...(trigger(input.trigger) ? { trigger: trigger(input.trigger) } : {}),
    };
    this.trace.push(event);
    while (this.trace.length > this.maxTrace) {
      this.trace.shift();
      this.evictedTraceEntries++;
    }
  }

  snapshot(): CompensationLifecycleSnapshot {
    return {
      planId: this.planId,
      phase: this.phase,
      outcome: this.outcome,
      trace: this.trace.map(event => ({ ...event })),
      invariants: [...this.invariants],
      executedSteps: this.executedSteps,
      lastStepMethod: this.lastStepMethod,
      verification: this.verification,
      humanAttention: this.humanAttention,
      acknowledgedAt: this.acknowledgedAt,
      stats: {
        traceEntries: this.trace.length,
        evictedTraceEntries: this.evictedTraceEntries,
        invariants: this.invariants.length,
        requests: this.requests,
        terminalEvents: this.terminalEvents,
      },
    };
  }

  reset(): void {
    this.phase = 'idle';
    this.planId = null;
    this.trace = [];
    this.invariants = [];
    this.seq = 0;
    this.executedSteps = 0;
    this.lastStepMethod = null;
    this.verification = 'not-started';
    this.humanAttention = false;
    this.acknowledgedAt = null;
    this.outcome = null;
    this.requests = 0;
    this.terminalEvents = 0;
    this.evictedTraceEntries = 0;
  }
}
