// Frontier observation-action budget: bounded, deterministic resource gate.
// It never executes actions or replaces safety gates and the final-state oracle.
import { boundedInteger as boundedInt } from '../dialects/numbers';
import { isRecord } from '../dialects/recordShape';
import { createHash } from 'node:crypto';
import type { ObservationActionEvidence } from './observationAction';

export type ObservationBudgetKind = 'scroll' | 'inspect' | 'ask_vlm' | 'zoom_inspect' | 'switch_window';
export type ObservationBudgetOutcome = 'progress' | 'no_effect' | 'regress' | 'error';

export type ObservationBudgetReason =
  | 'allowed'
  | 'action-limit'
  | 'time-limit'
  | 'no-gain-limit'
  | 'budget-error';

export interface ObservationBudgetDecision {
  allowed: boolean;
  reason: ObservationBudgetReason;
  remainingActions: number;
  remainingMs: number;
  consecutiveNoGain: number;
}

export interface ObservationBudgetInput {
  action: { kind: string; target?: unknown; payload?: unknown };
  outcome: ObservationBudgetOutcome;
  snapshotDhash: string | null;
  at: number;
  physicalDispatches?: number | null;
  observationEvidence?: ObservationActionEvidence;
}

export interface ObservationBudgetLimits {
  maxActions: number;
  maxMs: number;
  maxNoGain: number;
}

export interface ObservationBudgetSnapshot {
  version: 2;
  secretSafe: true;
  enabled: true;
  limits: ObservationBudgetLimits;
  usedActions: number;
  remainingActions: number;
  startedAt: number | null;
  lastAt: number | null;
  elapsedMs: number;
  remainingMs: number;
  consecutiveNoGain: number;
  byKind: Record<ObservationBudgetKind, number>;
  byOutcome: Record<ObservationBudgetOutcome, number>;
  denied: number;
  lastReason: ObservationBudgetReason | null;
  digest: string;
}

export interface ObservationBudgetSnapshotV1 extends Omit<ObservationBudgetSnapshot, 'version' | 'byKind'> {
  version: 1;
  byKind: Record<'scroll' | 'inspect' | 'ask_vlm', number>;
}

export type ObservationBudgetSnapshotInput = ObservationBudgetSnapshot | ObservationBudgetSnapshotV1;

export interface ObservationBudgetPort {
  check(action: { kind: string }, at?: number): ObservationBudgetDecision;
  record(input: ObservationBudgetInput): void;
  snapshot(): ObservationBudgetSnapshot;
  reset(): void;
}

export interface ObservationActionBudgetOptions {
  maxActions?: number;
  maxMs?: number;
  maxNoGain?: number;
}

const DEFAULT_LIMITS: ObservationBudgetLimits = { maxActions: 6, maxMs: 12_000, maxNoGain: 3 };
const OBSERVATION_KINDS = new Set<ObservationBudgetKind>(['scroll', 'inspect', 'ask_vlm', 'zoom_inspect', 'switch_window']);
const OUTCOMES = new Set<ObservationBudgetOutcome>(['progress', 'no_effect', 'regress', 'error']);

function cleanAt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function cleanDhash(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' ? null : text.slice(0, 128);
}

function emptyKindCounts(): Record<ObservationBudgetKind, number> {
  return { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 };
}

function emptyOutcomeCounts(): Record<ObservationBudgetOutcome, number> {
  return { progress: 0, no_effect: 0, regress: 0, error: 0 };
}

function digestSnapshot(snapshot: Omit<ObservationBudgetSnapshot, 'digest'>): string {
  return createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex');
}

export class ObservationActionBudget implements ObservationBudgetPort {
  private readonly limits: ObservationBudgetLimits;
  private usedActions = 0;
  private startedAt: number | null = null;
  private lastAt: number | null = null;
  private previousAt: number | null = null;
  private previousDhash: string | null = null;
  private previousObservationDhash: string | null = null;
  private consecutiveNoGain = 0;
  private byKind = emptyKindCounts();
  private byOutcome = emptyOutcomeCounts();
  private denied = 0;
  private lastReason: ObservationBudgetReason | null = null;
  private frames: string[] = [];
  private frameSet = new Set<string>();
  private observations: string[] = [];
  private observationSet = new Set<string>();

  constructor(options: ObservationActionBudgetOptions = {}) {
    this.limits = {
      maxActions: boundedInt(options.maxActions, DEFAULT_LIMITS.maxActions, 1, 64),
      maxMs: boundedInt(options.maxMs, DEFAULT_LIMITS.maxMs, 1, 600_000),
      maxNoGain: boundedInt(options.maxNoGain, DEFAULT_LIMITS.maxNoGain, 1, 16),
    };
  }

  check(action: { kind: string }, at?: number): ObservationBudgetDecision {
    try {
      const now = cleanAt(at) ?? this.lastAt ?? this.previousAt ?? 0;
      const remainingActions = Math.max(0, this.limits.maxActions - this.usedActions);
      const elapsedMs = this.startedAt === null ? 0 : Math.max(0, now - this.startedAt);
      const remainingMs = Math.max(0, this.limits.maxMs - elapsedMs);
      if (!isRecord(action) || !OBSERVATION_KINDS.has(action.kind as ObservationBudgetKind)) {
        return { allowed: true, reason: 'allowed', remainingActions, remainingMs, consecutiveNoGain: this.consecutiveNoGain };
      }
      let reason: ObservationBudgetReason = 'allowed';
      if (remainingActions <= 0) reason = 'action-limit';
      else if (this.startedAt !== null && remainingMs <= 0) reason = 'time-limit';
      else if (this.consecutiveNoGain >= this.limits.maxNoGain) reason = 'no-gain-limit';
      if (reason !== 'allowed') {
        this.denied++;
        this.lastReason = reason;
      }
      return { allowed: reason === 'allowed', reason, remainingActions, remainingMs, consecutiveNoGain: this.consecutiveNoGain };
    } catch {
      this.denied++;
      this.lastReason = 'budget-error';
      return {
        allowed: false,
        reason: 'budget-error',
        remainingActions: Math.max(0, this.limits.maxActions - this.usedActions),
        remainingMs: Math.max(0, this.limits.maxMs - (this.startedAt === null ? 0 : (this.lastAt ?? this.startedAt) - this.startedAt)),
        consecutiveNoGain: this.consecutiveNoGain,
      };
    }
  }

  record(input: ObservationBudgetInput): void {
    try {
      if (!isRecord(input) || !isRecord(input.action) || !OUTCOMES.has(input.outcome)) return;
      const at = cleanAt(input.at);
      if (at === null) return;
      const afterDigest = cleanDhash(input.snapshotDhash);
      const beforeDigest = this.previousDhash;
      this.previousAt = at;
      this.previousDhash = afterDigest;
      if (!OBSERVATION_KINDS.has(input.action.kind as ObservationBudgetKind)) return;

      if (this.startedAt === null) this.startedAt = at;
      this.lastAt = at;
      this.usedActions++;
      this.byKind[input.action.kind as ObservationBudgetKind]++;
      this.byOutcome[input.outcome]++;

      let gained = false;
      if (input.action.kind === 'zoom_inspect') {
        const raw = input.observationEvidence;
        const digest = raw !== null && typeof raw === 'object' && raw.domain === 'roi' &&
          typeof raw.observationDigest === 'string' && /^[0-9a-f]{1,128}$/i.test(raw.observationDigest.trim())
          ? raw.observationDigest.trim().toLowerCase()
          : null;
        gained = digest !== null && !this.observationSet.has(digest) && input.outcome !== 'regress' && input.outcome !== 'error';
        this.previousObservationDhash = digest;
        if (digest !== null && !this.observationSet.has(digest)) {
          this.observationSet.add(digest);
          this.observations.push(digest);
          if (this.observations.length > 512) {
            const dropped = this.observations.shift()!;
            this.observationSet.delete(dropped);
          }
        }
      } else {
        const frameChanged = beforeDigest !== null && afterDigest !== null && beforeDigest !== afterDigest;
        if (afterDigest !== null && !this.frameSet.has(afterDigest)) {
          this.frameSet.add(afterDigest);
          this.frames.push(afterDigest);
          if (this.frames.length > 512) {
            const dropped = this.frames.shift()!;
            this.frameSet.delete(dropped);
          }
        }
        gained = input.outcome === 'progress' && frameChanged;
      }
      this.consecutiveNoGain = gained ? 0 : this.consecutiveNoGain + 1;
    } catch {
      // Budget accounting is best-effort; the gate remains fail-closed on check errors.
    }
  }

  snapshot(): ObservationBudgetSnapshot {
    const elapsedMs = this.startedAt === null ? 0 : Math.max(0, (this.lastAt ?? this.startedAt) - this.startedAt);
    const base: Omit<ObservationBudgetSnapshot, 'digest'> = {
      version: 2,
      secretSafe: true,
      enabled: true,
      limits: { ...this.limits },
      usedActions: this.usedActions,
      remainingActions: Math.max(0, this.limits.maxActions - this.usedActions),
      startedAt: this.startedAt,
      lastAt: this.lastAt,
      elapsedMs,
      remainingMs: Math.max(0, this.limits.maxMs - elapsedMs),
      consecutiveNoGain: this.consecutiveNoGain,
      byKind: { ...this.byKind },
      byOutcome: { ...this.byOutcome },
      denied: this.denied,
      lastReason: this.lastReason,
    };
    return { ...base, digest: digestSnapshot(base) };
  }

  reset(): void {
    this.usedActions = 0;
    this.startedAt = null;
    this.lastAt = null;
    this.previousAt = null;
    this.previousDhash = null;
    this.previousObservationDhash = null;
    this.consecutiveNoGain = 0;
    this.byKind = emptyKindCounts();
    this.byOutcome = emptyOutcomeCounts();
    this.denied = 0;
    this.lastReason = null;
    this.frames = [];
    this.frameSet.clear();
    this.observations = [];
    this.observationSet.clear();
  }
}
