// A host-owned, copy-on-write execution contract for hiding desktop latency.
//
// The autonomy loop never treats a shadow result as live state by itself.  A
// host must provide a branch runner that can isolate the desktop, and the
// ledger only exposes a one-shot commit after the live action has passed all
// ordinary gates.  This keeps speculative work on the latency path while
// preserving the live desktop as the authority.
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson } from '../dialects/canonical';
import type { GoalSpec } from './goalState';
import type { ExecOutcome } from './runtime.types';
import type { PolicyAction } from './policyEngine';
import type { WorldSnapshot } from './worldSnapshot';
import { quantizedScreenTypeOf } from './counterfactualUtil';
import type {
  ValidatedReplayHead,
  ValidatedReplayPlanStep,
  ValidatedReplayPort,
  ValidatedReplayResult,
  ValidatedReplayTrace,
} from './validatedReplay';
import { isValidatedReplayTrace, ValidatedReplayPlanner } from './validatedReplay';

export interface SpeculativeExecutionPrepareInput {
  action: PolicyAction;
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  now?: number;
}

export interface SpeculativeExecutionCommitInput {
  preparation: SpeculativeExecutionPreparation;
  action: PolicyAction;
  snapshot: WorldSnapshot;
  spec: GoalSpec;
  now?: number;
  /** For callers already holding a revision. The runner must still compare it atomically. */
  replayHead?: ValidatedReplayHead;
  /** Sample hidden state after the branch is ready, even when the pixels agree. */
  readReplayHead?: () => ValidatedReplayHead | null;
  /** Recheck authorization, frame and revision immediately before publication. */
  beforePublish?: () => Promise<boolean>;
}

export interface SpeculativeExecutionPreparation {
  version: 1;
  secretSafe: true;
  token: string;
  actionSignature: string;
  sourceType: string;
  specDigest: string;
  snapshotDigest: string;
  armedAt: number;
}

export interface SpeculativeExecutionSnapshot {
  version: 1;
  secretSafe: true;
  armed: boolean;
  prepared: number;
  committed: number;
  misses: number;
  discarded: number;
  timeouts: number;
  waitBudgetMisses: number;
  waitedMs: number;
  replayed: number;
  replayConflicts: number;
  uncertain: number;
  digest: string;
}

export interface SpeculativeExecutionOptions {
  /** The host has audited the runner as an atomic live commit boundary. */
  liveCommitBoundary?: true;
  /** Maximum time the live loop may wait for an isolated branch result. */
  maxReadyMs?: number;
  /** Extra wait after authorization and other gates. Zero accepts only ready work. */
  maxExposedWaitMs?: number;
  /** A lost publication receipt stops the run. Default 5s, capped at 30s. */
  maxCommitMs?: number;
  /** Optional host monotonic clock in milliseconds for deterministic deadlines. */
  now?: () => number;
  /** Optional validated-replay planner for head changes after a branch was forked. */
  validatedReplay?: ValidatedReplayPort;
}

export interface SpeculativeExecutionPort {
  /** Explicit host promise that commit already owns the full live dispatch boundary. */
  readonly liveCommitBoundary?: true;
  /** True only when commit invokes beforePublish after waiting for the branch. */
  readonly latePublicationCheck?: true;
  readonly publicationState?: 'idle' | 'busy' | 'unknown';
  prepare(input: SpeculativeExecutionPrepareInput): SpeculativeExecutionPreparation | null;
  commit(input: SpeculativeExecutionCommitInput): Promise<ExecOutcome | null> | ExecOutcome | null;
  discard(reason?: string): void;
  snapshot(): SpeculativeExecutionSnapshot;
}

/**
 * The only component allowed to touch a shadow desktop. `liveCommitBoundary`
 * must be explicitly set by a host adapter before the autonomy loop may use
 * `commit` in place of the normal executor. `begin` must return
 * immediately with a promise that resolves when the isolated branch has
 * finished. Only an explicit null guarantees no publication, including late
 * delivery. Throwing, returning an error or losing the receipt makes the
 * live effect unknown, even if the runner counted physical dispatches.
 */
export interface SpeculativeExecutionBranchRunner {
  /** Compare expectedRevisionDigest and publish the validated trace in one transaction. */
  readonly atomicReplayBoundary?: true;
  begin(input: SpeculativeExecutionPrepareInput): {
    id: string;
    ready: Promise<ExecOutcome | null>;
    trace?: ValidatedReplayTrace;
  } | null;
  commit(input: {
    branchId: string;
    result: ExecOutcome;
    action: PolicyAction;
    snapshot: WorldSnapshot;
    spec: GoalSpec;
    replayPlan?: readonly ValidatedReplayPlanStep[];
    expectedRevisionDigest?: string;
    replayTraceDigest?: string;
  }): Promise<ExecOutcome | null> | ExecOutcome | null;
  discard?(branchId: string, reason?: string): void;
}

const MAX_AGE_MS = 30_000;
// Keep the speculative branch on the current dispatch critical path. Hosts with measured longer gates can opt into a larger bounded value.
const DEFAULT_MAX_READY_MS = 500;
const MAX_READY_LIMIT_MS = 30_000;
// The ordinary executor owns payload-specific guards (including browser
// uploads, DOM choices, UIA, focus and key restrictions). A generic runner
// cannot attest to them. Check this at both the loop and direct ledger APIs.
export function allowsSpeculativeAction(action: PolicyAction): boolean {
  return action?.riskTier === 'benign' && action.kind === 'click' &&
    (action.payload === undefined || !!action.payload && typeof action.payload === 'object' &&
      Object.getPrototypeOf(action.payload) === Object.prototype && Reflect.ownKeys(action.payload).length === 0);
}
const READY_TIMEOUT = Symbol('speculative-ready-timeout');
const canonicalPlanner = new ValidatedReplayPlanner();

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof READY_TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<typeof READY_TIMEOUT>(resolve => {
      timer = setTimeout(() => resolve(READY_TIMEOUT), ms);
    });
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

function contextDigest(frame: WorldSnapshot): string {
  const { width, height, popups, focusedRegion, sceneLabel, degraded, elements } = frame;
  return digest({ width, height, popups, focusedRegion, sceneLabel, degraded, elements });
}

function safeNow(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : Date.now();
}

function boundedReadyMs(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(MAX_READY_LIMIT_MS, Math.max(1, Math.floor(value)))
    : DEFAULT_MAX_READY_MS;
}

function clockNow(clock: (() => number) | undefined): number {
  try {
    const value = clock?.();
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  } catch { /* fall through to the process clock */ }
  return performance.now();
}

function digest(value: unknown): string {
  try {
    return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
  } catch {
    return '';
  }
}

function snapshotDigest(snapshot: WorldSnapshot): string {
  // Include focus, popups and degradation. Time of capture alone is not drift.
  const { takenAt: _at, ...frame } = snapshot;
  return digest(frame);
}

/** Public host helper for binding a validated replay trace to its fork base. */
export function speculativeSnapshotDigest(snapshot: WorldSnapshot): string {
  return snapshotDigest(snapshot);
}

function sourceType(snapshot: WorldSnapshot): string {
  return typeof snapshot?.dhash === 'string' && /^[a-f0-9]{16}$/i.test(snapshot.dhash)
    ? quantizedScreenTypeOf(snapshot.dhash) : '';
}

function publicDigest(snapshot: SpeculativeExecutionSnapshot): string {
  return digest({
    armed: snapshot.armed,
    prepared: snapshot.prepared,
    committed: snapshot.committed,
    misses: snapshot.misses,
    discarded: snapshot.discarded,
    timeouts: snapshot.timeouts,
    waitBudgetMisses: snapshot.waitBudgetMisses,
    waitedMs: snapshot.waitedMs,
    replayed: snapshot.replayed,
    replayConflicts: snapshot.replayConflicts,
    uncertain: snapshot.uncertain,
  });
}

interface Entry {
  contextDigest: string;
  preparation: SpeculativeExecutionPreparation;
  branchId: string;
  ready: Promise<ExecOutcome | null>;
  readyDeadlineAt: number;
  trace?: ValidatedReplayTrace;
  cancelled?: boolean;
}

/** No reliable receipt exists. Do not infer zero dispatches from that fact. */
export function unknownSpeculativeCommit(): ExecOutcome {
  return { outcome: 'error', speculativeCommit: 'unknown', note: 'speculative-commit-unknown' };
}

export function validSpeculativeReceipt(value: ExecOutcome | null): value is ExecOutcome {
  // A post-write verification error is indistinguishable from a pre-write
  // failure. Only a confirmed rejection can release the ordinary path.
  return !!value && typeof value === 'object' &&
    ['progress', 'no_effect', 'regress'].includes(value.outcome) &&
    value.speculativeCommit === undefined && value.browserFormCommit === undefined && value.browserChoiceConfirmed === undefined &&
    (value.physicalDispatches === undefined ||
      (Number.isSafeInteger(value.physicalDispatches) && value.physicalDispatches >= 0)) &&
    (value.dispatchFreshness === undefined ||
      (value.dispatchFreshness === 'stale' && value.outcome === 'no_effect' && value.physicalDispatches === 0));
}

export class SpeculativeExecutionLedger implements SpeculativeExecutionPort {
  public readonly latePublicationCheck = true;
  public readonly liveCommitBoundary?: true;
  private entry: Entry | null = null;
  private preparedCount = 0;
  private committedCount = 0;
  private missCount = 0;
  private discardedCount = 0;
  private timeoutCount = 0;
  private waitBudgetMisses = 0;
  private waitedMsTotal = 0;
  private replayedCount = 0;
  private replayConflictCount = 0;
  private inFlight: Entry | null = null;
  private preparing = false;
  private uncertain = false;
  private readonly runner: SpeculativeExecutionBranchRunner;
  private readonly maxReadyMs: number;
  private readonly maxExposedWaitMs: number;
  private readonly maxCommitMs: number;
  private readonly clock: (() => number) | undefined;
  private readonly validatedReplay: ValidatedReplayPort | undefined;

  get publicationState(): 'idle' | 'busy' | 'unknown' {
    return this.uncertain ? 'unknown' : this.preparing || this.entry || this.inFlight ? 'busy' : 'idle';
  }

  public constructor(runner: SpeculativeExecutionBranchRunner, options: SpeculativeExecutionOptions = {}) {
    this.runner = runner;
    if (options.liveCommitBoundary === true) this.liveCommitBoundary = true;
    this.maxReadyMs = boundedReadyMs(options.maxReadyMs);
    const wait = options.maxExposedWaitMs;
    this.maxExposedWaitMs = wait === undefined ? this.maxReadyMs :
      Number.isFinite(wait) ? Math.max(0, Math.min(this.maxReadyMs, Math.floor(wait))) : 0;
    this.maxCommitMs = boundedReadyMs(options.maxCommitMs ?? 5000);
    this.clock = typeof options.now === 'function' ? options.now : undefined;
    this.validatedReplay = options.validatedReplay;
  }

  private release(branchId: string, reason: string): void {
    this.discardedCount++;
    try { this.runner.discard?.(branchId, reason); } catch { /* best effort */ }
  }

  prepare(input: SpeculativeExecutionPrepareInput): SpeculativeExecutionPreparation | null {
    if (this.preparing || this.inFlight || this.uncertain || this.liveCommitBoundary !== true) return null;
    this.preparing = true;
    let started: string | undefined;
    try {
      if (!allowsSpeculativeAction(input?.action)
          || !input.spec || !input.snapshot) return null;
      // The policy's display signature truncates labels and ignores payloads.
      // Bind the entire dispatch, including coordinates, input text and risk.
      const signature = digest(input.action);
      const source = sourceType(input.snapshot);
      const spec = digest(input.spec);
      const boundSnapshot = snapshotDigest(input.snapshot);
      if (!source || !signature || !spec || !boundSnapshot) return null;
      if (this.entry) this.discard('replaced');
      const armedAt = safeNow(input.now);
      const readyDeadlineAt = clockNow(this.clock) + this.maxReadyMs;
      const branch = this.runner.begin(input);
      if (!branch) return null;
      if (typeof branch.id === 'string' && branch.id !== '') started = branch.id;
      // Observe rejection now. A later veto or invalid trace can skip commit entirely.
      const ready = Promise.resolve(branch.ready);
      void ready.catch(() => {});
      if (!started || !branch.ready || typeof branch.ready.then !== 'function') return null;
      let trace: ValidatedReplayTrace | undefined;
      if (branch.trace !== undefined) {
        if (this.runner.atomicReplayBoundary !== true || !isValidatedReplayTrace(branch.trace)
            || branch.trace.baseRevisionDigest !== boundSnapshot
            || branch.trace.branchDigest !== createHash('sha256').update(started).digest('hex')) return null;
        trace = structuredClone(branch.trace);
      }
      const preparation: SpeculativeExecutionPreparation = {
        version: 1, secretSafe: true,
        token: digest({ nonce: randomUUID(), signature, source, spec, boundSnapshot, armedAt, trace: trace?.digest }),
        actionSignature: signature, sourceType: source, specDigest: spec,
        snapshotDigest: boundSnapshot, armedAt,
      };
      this.entry = { preparation, branchId: started, ready, readyDeadlineAt, trace,
        contextDigest: contextDigest(input.snapshot) };
      started = undefined;
      this.preparedCount++;
      return { ...preparation };
    } catch {
      return null;
    } finally {
      if (started) this.release(started, 'invalid-branch');
      this.preparing = false;
    }
  }

  async commit(input: SpeculativeExecutionCommitInput): Promise<ExecOutcome | null> {
    if (this.uncertain) return unknownSpeculativeCommit();
    const entry = this.entry;
    if (!entry || this.inFlight || input?.preparation?.token !== entry.preparation.token) return null;
    this.entry = null;
    this.inFlight = entry;
    const reject = (reason: string, stale = false): ExecOutcome | null => {
      this.missCount++;
      this.release(entry.branchId, reason);
      return stale ? { outcome: 'no_effect', physicalDispatches: 0, dispatchFreshness: 'stale', note: reason } : null;
    };
    const conflict = (): ExecOutcome | null => {
      this.replayConflictCount++;
      return reject('replay-conflict', true);
    };
    const expire = (): ExecOutcome | null => {
      this.timeoutCount++;
      return reject('shadow-timeout', !!entry.trace);
    };
    let publishing = false;
    try {
      const bound = entry.preparation;
      const age = safeNow(input.now) - bound.armedAt;
      const matches = () => !entry.cancelled && this.liveCommitBoundary === true &&
        input.action.riskTier === 'benign' && digest(input.action) === bound.actionSignature &&
        digest(input.spec) === bound.specDigest && sourceType(input.snapshot) === bound.sourceType &&
        (entry.trace ? contextDigest(input.snapshot) === entry.contextDigest
          : snapshotDigest(input.snapshot) === bound.snapshotDigest);
      if (age < 0 || age > MAX_AGE_MS || !matches()) return reject('binding-mismatch', true);
      const checkAt = clockNow(this.clock);
      const remaining = entry.readyDeadlineAt - checkAt;
      if (remaining <= 0) return expire();
      const start = performance.now();
      const budget = Math.min(remaining, this.maxExposedWaitMs);
      // A sentinel scheduled after an already settled promise costs one
      // microtask turn. setTimeout(0) would wait for another event-loop turn.
      const result = await (budget === 0
        ? Promise.race([entry.ready, READY_TIMEOUT] as const)
        : withDeadline(entry.ready, budget)).catch(() => null);
      this.waitedMsTotal += Math.max(0, Math.round(performance.now() - start));
      const checkedAt = clockNow(this.clock);
      if (checkedAt >= entry.readyDeadlineAt || result === READY_TIMEOUT && budget === remaining) return expire();
      if (result === READY_TIMEOUT || budget > 0 && checkedAt - checkAt >= budget) {
        this.waitBudgetMisses++;
        return reject('shadow-wait-budget', !!entry.trace);
      }
      if (entry.cancelled || !matches()) return reject('binding-mismatch', true);
      if (!validSpeculativeReceipt(result) || result.outcome !== 'progress') {
        return reject('shadow-failed', !!entry.trace);
      }
      if (input.beforePublish && await input.beforePublish() !== true) return reject('publication-stale', true);

      // A matching frame says nothing about hidden application state. Sample
      // only after readiness and the last asynchronous live check. A custom
      // planner can veto the canonical plan but cannot weaken its checks.
      let replay: ValidatedReplayResult | undefined;
      if (entry.trace) {
        try {
          const head = input.readReplayHead ? input.readReplayHead() : input.replayHead;
          if (!head || this.runner.atomicReplayBoundary !== true) return conflict();
          const request = { trace: entry.trace, head };
          replay = canonicalPlanner.plan(request);
          if (replay.status !== 'replayable') return conflict();
          if (this.validatedReplay) {
            const proposed = this.validatedReplay.plan(structuredClone(request));
            if (canonicalJson(proposed) !== canonicalJson(replay)) return conflict();
          }
        } catch { return conflict(); }
      }
      if (!matches() || clockNow(this.clock) - (entry.readyDeadlineAt - this.maxReadyMs) >= MAX_AGE_MS) {
        return reject('binding-mismatch', true);
      }
      // From this point on, failure to obtain a receipt must never authorize
      // another dispatch. A timeout leaves the ledger quarantined as well.
      publishing = true;
      const committed = await withDeadline(Promise.resolve(this.runner.commit({
        branchId: entry.branchId, result, action: input.action, snapshot: input.snapshot, spec: input.spec,
        ...(replay ? { replayPlan: replay.plan, expectedRevisionDigest: replay.headRevisionDigest,
          replayTraceDigest: replay.traceDigest } : {}),
      })), this.maxCommitMs);
      if (committed === null) return replay ? conflict() : reject('commit-rejected');
      if (committed === READY_TIMEOUT || !validSpeculativeReceipt(committed)) {
        this.uncertain = true;
        return unknownSpeculativeCommit();
      }
      if (committed.dispatchFreshness === 'stale') return reject('publication-stale', true);
      this.committedCount++;
      if (replay) this.replayedCount++;
      return committed;
    } catch {
      if (!publishing) return reject('preflight-error', true);
      this.uncertain = true;
      return unknownSpeculativeCommit();
    } finally {
      this.inFlight = null;
    }
  }

  discard(reason = 'discarded'): void {
    if (this.inFlight) this.inFlight.cancelled = true;
    const entry = this.entry;
    this.entry = null;
    if (entry) this.release(entry.branchId, reason);
  }

  snapshot(): SpeculativeExecutionSnapshot {
    const out: SpeculativeExecutionSnapshot = {
      version: 1,
      secretSafe: true,
      armed: this.entry !== null,
      prepared: this.preparedCount,
      committed: this.committedCount,
      misses: this.missCount,
      discarded: this.discardedCount,
      timeouts: this.timeoutCount,
      waitBudgetMisses: this.waitBudgetMisses,
      waitedMs: this.waitedMsTotal,
      replayed: this.replayedCount,
      replayConflicts: this.replayConflictCount,
      uncertain: this.uncertain ? 1 : 0,
      digest: '',
    };
    return { ...out, digest: publicDigest(out) };
  }
}



