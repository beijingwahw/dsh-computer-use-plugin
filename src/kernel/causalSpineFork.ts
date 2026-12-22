/**
 * Bounded, proposal-only branches for a verified causal spine.
 *
 * A branch clones one trusted prefix and lets a caller explore a candidate
 * continuation without mutating the live spine.  Adoption is explicit and
 * requires an unchanged parent prefix plus a verified terminal branch.  The
 * ledger stores only digests and bounded summaries.  It never stores labels,
 * payloads, tokens, or execution capabilities.
 */
import { canonicalDigest } from '../contentDigest';
import {
  CAUSAL_SPINE_MAX_EVENTS,
  CAUSAL_SPINE_MAX_INVARIANTS,
  CausalSpine,
  verifyCausalSpineSnapshot,
  type CausalSpineRecordInput,
  type CausalSpineRecordResult,
  type CausalSpineSnapshot,
  type CausalSpineStage,
  type CausalSpineStatus,
} from './causalSpine';

const MAX_BRANCHES = 16;
const DIGEST_RE = /^[0-9a-f]{64}$/;

export type CausalSpineForkStatus = 'open' | 'sealed' | 'abandoned';

export interface CausalSpineForkSummary {
  version: 1;
  ordinal: number;
  forkId: string;
  parentSnapshotDigest: string;
  branchSnapshotDigest: string;
  runId: string;
  status: CausalSpineForkStatus;
  parentSeq: number;
  branchSeq: number;
  deltaEvents: number;
  eventCount: number;
  invariantCount: number;
  terminalStage?: Exclude<CausalSpineStage, 'idle'>;
  terminalStatus?: Exclude<CausalSpineStatus, 'pending'>;
  summaryDigest: string;
}

export interface CausalSpineForkLedgerSnapshot {
  version: 1;
  maxBranches: number;
  nextOrdinal: number;
  branches: CausalSpineForkSummary[];
  ledgerDigest: string;
}

export interface CausalSpineForkResult {
  ok: boolean;
  forkId?: string;
  parentSnapshotDigest?: string;
  error?: string;
}

export interface CausalSpineForkSealResult extends CausalSpineForkResult {
  summary?: CausalSpineForkSummary;
}

export interface CausalSpineForkAdoptResult extends CausalSpineForkResult {
  proposal?: Readonly<CausalSpineForkSummary>;
}

export type CausalSpineComparison =
  | { outcome: 'inconclusive'; reason: 'unknown-fork' | 'fork-not-sealed' | 'invalid-observation'
      | 'different-prefix' | 'truncated' | 'unfinished' }
  | { outcome: 'diverged'; firstDifference: number }
  | { outcome: 'matched'; comparedEvents: number; evidenceMatches: boolean };

export interface CausalSpineForkLedgerOptions {
  maxBranches?: number;
}

function digest(value: unknown): string {
  try {
    return canonicalDigest(value);
  } catch {
    return canonicalDigest({ unavailable: true });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}

function summaryBody(summary: CausalSpineForkSummary): Omit<CausalSpineForkSummary, 'summaryDigest'> {
  const { summaryDigest: _summaryDigest, ...body } = summary;
  return body;
}

function ledgerBody(snapshot: CausalSpineForkLedgerSnapshot): Omit<CausalSpineForkLedgerSnapshot, 'ledgerDigest'> {
  const { ledgerDigest: _ledgerDigest, ...body } = snapshot;
  return body;
}

function verifySummary(value: unknown): value is CausalSpineForkSummary {
  if (!isRecord(value)) return false;
  const summary = value as Partial<CausalSpineForkSummary>;
  const keys = [
    'version', 'ordinal', 'forkId', 'parentSnapshotDigest', 'branchSnapshotDigest',
    'runId', 'status', 'parentSeq', 'branchSeq', 'deltaEvents', 'eventCount',
    'invariantCount', 'summaryDigest',
  ];
  const optional = ['terminalStage', 'terminalStatus'];
  const allowed = new Set([...keys, ...optional]);
  const actual = Object.keys(value);
  if (actual.some(key => !allowed.has(key)) || keys.some(key => !Object.hasOwn(value, key))) return false;
  if (summary.version !== 1 || !Number.isSafeInteger(summary.ordinal) || (summary.ordinal ?? 0) < 1 ||
      typeof summary.forkId !== 'string' || !DIGEST_RE.test(summary.forkId) ||
      typeof summary.parentSnapshotDigest !== 'string' || !DIGEST_RE.test(summary.parentSnapshotDigest) ||
      typeof summary.branchSnapshotDigest !== 'string' || !DIGEST_RE.test(summary.branchSnapshotDigest) ||
      typeof summary.runId !== 'string' || !DIGEST_RE.test(summary.runId) ||
      !(['open', 'sealed', 'abandoned'] as const).includes(summary.status as CausalSpineForkStatus) ||
      !Number.isSafeInteger(summary.parentSeq) || (summary.parentSeq ?? 0) < 0 ||
      !Number.isSafeInteger(summary.branchSeq) || (summary.branchSeq ?? 0) < summary.parentSeq! ||
      !Number.isInteger(summary.deltaEvents) || summary.deltaEvents !== summary.branchSeq! - summary.parentSeq! ||
      !Number.isInteger(summary.eventCount) || (summary.eventCount ?? 0) < 0 ||
      !Number.isInteger(summary.invariantCount) || (summary.invariantCount ?? 0) < 0 ||
      typeof summary.summaryDigest !== 'string' || !DIGEST_RE.test(summary.summaryDigest)) return false;
  if (summary.eventCount! > Math.min(summary.branchSeq!, CAUSAL_SPINE_MAX_EVENTS) ||
      (summary.eventCount === 0) !== (summary.branchSeq === 0) ||
      summary.invariantCount! > CAUSAL_SPINE_MAX_INVARIANTS ||
      (summary.status === 'sealed' && (!summary.deltaEvents || summary.terminalStage !== 'terminal'))) return false;
  if (summary.terminalStage !== undefined &&
      !(['observe', 'decide', 'act', 'verify', 'learn', 'recover', 'terminal'] as const).includes(summary.terminalStage)) return false;
  if (summary.terminalStatus !== undefined &&
      !['accepted', 'rejected', 'unknown', 'completed', 'failed', 'aborted', 'escalated'].includes(summary.terminalStatus)) return false;
  if ((summary.terminalStage === undefined) !== (summary.terminalStatus === undefined) ||
      (summary.terminalStage !== undefined && summary.terminalStage !== 'terminal')) return false;
  return canonicalDigest(summaryBody(summary as CausalSpineForkSummary)) === summary.summaryDigest;
}

/** Verify a digest-only branch ledger without trusting its contents. */
export function verifyCausalSpineForkLedgerSnapshot(snapshot: unknown): { ok: boolean; error?: string } {
  try {
    if (!isRecord(snapshot) || !hasExactKeys(snapshot, ['version', 'maxBranches', 'nextOrdinal', 'branches', 'ledgerDigest'])) {
      return { ok: false, error: 'ledger-shape-invalid' };
    }
    const value = snapshot as Partial<CausalSpineForkLedgerSnapshot>;
    const maxBranches = value.maxBranches;
    const nextOrdinal = value.nextOrdinal;
    const branches = value.branches;
    const maxBranchLimit = maxBranches ?? 0;
    const nextOrdinalValue = nextOrdinal ?? 0;
    if (value.version !== 1 || !Number.isInteger(maxBranches) || (maxBranches ?? 0) < 1 ||
        maxBranchLimit > MAX_BRANCHES || !Number.isInteger(nextOrdinal) || nextOrdinalValue < 1 ||
        !Array.isArray(branches) || branches.length > maxBranchLimit || nextOrdinalValue !== branches.length + 1 ||
        typeof value.ledgerDigest !== 'string' || !DIGEST_RE.test(value.ledgerDigest)) {
      return { ok: false, error: 'ledger-shape-invalid' };
    }
    const seenIds = new Set<string>();
    let previousOrdinal = 0;
    for (const branch of branches) {
      if (!verifySummary(branch) || seenIds.has(branch.forkId) || branch.ordinal <= previousOrdinal ||
          branch.ordinal >= nextOrdinalValue) return { ok: false, error: 'branch-summary-invalid' };
      seenIds.add(branch.forkId);
      previousOrdinal = branch.ordinal;
    }
    if (canonicalDigest(ledgerBody(value as CausalSpineForkLedgerSnapshot)) !== value.ledgerDigest) {
      return { ok: false, error: 'ledger-digest-invalid' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'ledger-invalid' };
  }
}

interface BranchState {
  readonly ordinal: number;
  readonly forkId: string;
  readonly parent: CausalSpineSnapshot;
  readonly spine: CausalSpine;
  recording: boolean;
  status: CausalSpineForkStatus;
}

function normalizeLimit(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : MAX_BRANCHES;
  return Math.max(1, Math.min(MAX_BRANCHES, n));
}

/** A deterministic, bounded, proposal-only ledger of causal continuations. */
export class CausalSpineForkLedger {
  private readonly maxBranches: number;
  private nextOrdinal = 1;
  readonly #branches = new Map<string, BranchState>();

  constructor(options: CausalSpineForkLedgerOptions = {}) {
    this.maxBranches = normalizeLimit(options.maxBranches);
  }

  fork(base: CausalSpine, label?: unknown): CausalSpineForkResult {
    if (!(base instanceof CausalSpine)) return { ok: false, error: 'invalid-base-spine' };
    if (this.#branches.size >= this.maxBranches) return { ok: false, error: 'branch-limit' };
    const labelDigest = digest(label);
    const restored = CausalSpine.restore(base.snapshot());
    if (!restored.ok || !restored.spine) return { ok: false, error: restored.error ?? 'invalid-base-snapshot' };
    const parent = restored.spine.snapshot();
    if (this.#branches.size >= this.maxBranches) return { ok: false, error: 'branch-limit' };
    const ordinal = this.nextOrdinal++;
    const forkId = digest({ version: 1, ordinal, parentSnapshotDigest: parent.snapshotDigest, labelDigest });
    this.#branches.set(forkId, { ordinal, forkId, parent, spine: restored.spine, status: 'open', recording: false });
    return { ok: true, forkId, parentSnapshotDigest: parent.snapshotDigest };
  }

  record(forkId: string, input: CausalSpineRecordInput): CausalSpineRecordResult {
    const branch = this.#branches.get(forkId);
    if (!branch) return { accepted: false, reason: 'unknown-fork' };
    if (branch.status !== 'open' || branch.recording) return { accepted: false, reason: 'fork-not-open' };
    branch.recording = true;
    try {
      const result = branch.spine.record(input);
      if (result.accepted) return { accepted: true };
      branch.status = 'abandoned';
      return result;
    } catch {
      branch.status = 'abandoned';
      return { accepted: false, reason: 'invalid-event-shape' };
    } finally {
      branch.recording = false;
    }
  }

  seal(forkId: string): CausalSpineForkSealResult {
    const branch = this.#branches.get(forkId);
    if (!branch) return { ok: false, error: 'unknown-fork' };
    if (branch.status !== 'open' || branch.recording) return { ok: false, error: 'fork-not-open' };
    const candidate = branch.spine.snapshot();
    if (!verifyCausalSpineSnapshot(candidate).ok) {
      branch.status = 'abandoned';
      return { ok: false, error: 'invalid-branch-snapshot' };
    }
    if (candidate.seq === branch.parent.seq) return { ok: false, error: 'empty-branch' };
    if (candidate.stage !== 'terminal') return { ok: false, error: 'branch-not-terminal' };
    branch.status = 'sealed';
    const summary = this.summaryFor(branch);
    return { ok: true, forkId, parentSnapshotDigest: branch.parent.snapshotDigest, summary };
  }

  abandon(forkId: string): CausalSpineForkResult {
    const branch = this.#branches.get(forkId);
    if (!branch) return { ok: false, error: 'unknown-fork' };
    if (branch.status !== 'open' || branch.recording) return { ok: false, error: 'fork-not-open' };
    branch.status = 'abandoned';
    return { ok: true, forkId, parentSnapshotDigest: branch.parent.snapshotDigest };
  }

  adopt(forkId: string, base: CausalSpine): CausalSpineForkAdoptResult {
    const branch = this.#branches.get(forkId);
    if (!branch) return { ok: false, error: 'unknown-fork' };
    if (branch.status !== 'sealed') return { ok: false, error: 'fork-not-sealed' };
    if (!(base instanceof CausalSpine)) return { ok: false, error: 'invalid-base-spine' };
    const current = base.snapshot();
    if (!verifyCausalSpineSnapshot(current).ok) return { ok: false, error: 'invalid-base-snapshot' };
    if (current.snapshotDigest !== branch.parent.snapshotDigest) return { ok: false, error: 'stale-base' };
    const candidate = branch.spine.snapshot();
    if (candidate.stage !== 'terminal' || !verifyCausalSpineSnapshot(candidate).ok) {
      return { ok: false, error: 'branch-not-terminal' };
    }
    return { ok: true, forkId, parentSnapshotDigest: branch.parent.snapshotDigest,
      proposal: Object.freeze(this.summaryFor(branch)) };
  }

  /** Compare complete suffixes. Timing is ignored, evidence equality is reported separately. */
  compare(forkId: string, observation: CausalSpineSnapshot): CausalSpineComparison {
    const branch = this.#branches.get(forkId);
    if (!branch) return { outcome: 'inconclusive', reason: 'unknown-fork' };
    if (branch.status !== 'sealed') return { outcome: 'inconclusive', reason: 'fork-not-sealed' };
    const actual = CausalSpine.restore(observation).spine?.snapshot();
    if (!actual) return { outcome: 'inconclusive', reason: 'invalid-observation' };
    const { parent } = branch;
    if (actual.runId !== parent.runId || actual.seq < parent.seq) {
      return { outcome: 'inconclusive', reason: 'different-prefix' };
    }
    if (actual.seq === parent.seq || actual.stage !== 'terminal') {
      return { outcome: 'inconclusive', reason: 'unfinished' };
    }
    const candidate = branch.spine.snapshot();
    if (actual.seq - parent.seq > actual.events.length || candidate.seq - parent.seq > candidate.events.length) {
      return { outcome: 'inconclusive', reason: 'truncated' };
    }
    const observed = actual.events.filter(event => event.seq > parent.seq);
    const predicted = candidate.events.filter(event => event.seq > parent.seq);
    if (observed[0].parentDigest !== parent.headDigest || predicted[0].parentDigest !== parent.headDigest) {
      return { outcome: 'inconclusive', reason: 'different-prefix' };
    }
    let evidenceMatches = true;
    for (let i = 0; i < Math.max(observed.length, predicted.length); i++) {
      const a = observed[i], b = predicted[i];
      if (!a || !b || a.stage !== b.stage || a.status !== b.status) {
        return { outcome: 'diverged', firstDifference: parent.seq + i + 1 };
      }
      if (a.evidenceDigest !== b.evidenceDigest || a.reasonCode !== b.reasonCode) evidenceMatches = false;
    }
    return { outcome: 'matched', comparedEvents: observed.length, evidenceMatches };
  }

  summary(forkId: string): CausalSpineForkSummary | undefined {
    const branch = this.#branches.get(forkId);
    return branch ? this.summaryFor(branch) : undefined;
  }

  snapshot(): CausalSpineForkLedgerSnapshot {
    const branches = [...this.#branches.values()].sort((a, b) => a.ordinal - b.ordinal).map(branch => this.summaryFor(branch));
    const body: Omit<CausalSpineForkLedgerSnapshot, 'ledgerDigest'> = {
      version: 1,
      maxBranches: this.maxBranches,
      nextOrdinal: this.nextOrdinal,
      branches,
    };
    return { ...body, ledgerDigest: digest(body) };
  }

  validate(): { ok: boolean; error?: string } {
    return verifyCausalSpineForkLedgerSnapshot(this.snapshot());
  }

  private summaryFor(branch: BranchState): CausalSpineForkSummary {
    const snapshot = branch.spine.snapshot();
    const body: Omit<CausalSpineForkSummary, 'summaryDigest'> = {
      version: 1,
      ordinal: branch.ordinal,
      forkId: branch.forkId,
      parentSnapshotDigest: branch.parent.snapshotDigest,
      branchSnapshotDigest: snapshot.snapshotDigest,
      runId: snapshot.runId,
      status: branch.status,
      parentSeq: branch.parent.seq,
      branchSeq: snapshot.seq,
      deltaEvents: Math.max(0, snapshot.seq - branch.parent.seq),
      eventCount: snapshot.events.length,
      invariantCount: snapshot.invariants.length,
      ...(snapshot.stage === 'terminal' && snapshot.status !== 'pending'
        ? { terminalStage: snapshot.stage, terminalStatus: snapshot.status } : {}),
    };
    return { ...body, summaryDigest: digest(body) };
  }
}
