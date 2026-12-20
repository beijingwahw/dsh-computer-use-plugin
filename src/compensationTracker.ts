// Bounded per-plan adapter over the neutral compensation lifecycle machine.
// The tracker observes reversalEscrow; it never executes compensation itself.
import {
  CompensationLifecycleMachine,
  type CompensationLifecycleEventInput,
  type CompensationLifecycleSnapshot,
} from './compensationLifecycle';

export interface CompensationTrackingInput {
  planId: string;
  actionKey?: string;
  tokenId?: string;
  reasonCode?: string;
}

export interface CompensationTrackingReceipt {
  planId: string;
  snapshot: CompensationLifecycleSnapshot;
  done: Promise<CompensationLifecycleSnapshot>;
}

export interface CompensationTrackerPort {
  track(input: CompensationTrackingInput): CompensationTrackingReceipt;
  snapshot(planId: string): CompensationLifecycleSnapshot | null;
  wait(planId: string, timeoutMs: number): Promise<CompensationLifecycleSnapshot | null>;
}

export const COMPENSATION_TRACKER_MAX_RECORDS = 256;
export const COMPENSATION_TRACKER_MAX_WAIT_MS = 120_000;

let configuredTracker: CompensationTrackerPort | null = null;

/** Root composition point; default null preserves historical Action Lifecycle behavior. */
export function configureCompensationTracker(port: CompensationTrackerPort | null): void {
  configuredTracker = port;
}

export function getCompensationTracker(): CompensationTrackerPort | null {
  return configuredTracker;
}

interface TrackerEntry {
  machine: CompensationLifecycleMachine;
  done: Promise<CompensationLifecycleSnapshot>;
  resolve: (snapshot: CompensationLifecycleSnapshot) => void;
  settled: boolean;
}

function planIdOf(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed !== '' && trimmed.length <= 64 ? trimmed : null;
}

function terminal(snapshot: CompensationLifecycleSnapshot): boolean {
  return snapshot.phase === 'verified' || snapshot.phase === 'unverified'
    || snapshot.phase === 'failed' || snapshot.phase === 'degraded'
    || snapshot.phase === 'human-attention' || snapshot.phase === 'finished';
}

export class CompensationTracker implements CompensationTrackerPort {
  private readonly entries = new Map<string, TrackerEntry>();
  private readonly now: () => number;
  private readonly maxRecords: number;
  private droppedRecords = 0;

  constructor(options: { now?: () => number; maxRecords?: number } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxRecords = Math.max(1, Math.min(
      COMPENSATION_TRACKER_MAX_RECORDS,
      typeof options.maxRecords === 'number' && Number.isFinite(options.maxRecords)
        ? Math.floor(options.maxRecords)
        : COMPENSATION_TRACKER_MAX_RECORDS,
    ));
  }

  track(input: CompensationTrackingInput): CompensationTrackingReceipt {
    const planId = planIdOf(input?.planId);
    if (planId === null) throw new Error('compensation planId is required');
    const existing = this.entries.get(planId);
    if (existing) return this.receipt(planId, existing);
    const entry = this.create(planId, input);
    entry.machine.dispatch({
      kind: 'request',
      planId,
      actionKey: input.actionKey,
      tokenId: input.tokenId,
      reason: input.reasonCode,
    });
    return this.receipt(planId, entry);
  }

  /** Observer entry point used by reversalEscrow. Fail-soft and idempotent. */
  record = (event: CompensationLifecycleEventInput): boolean => {
    const planId = planIdOf(event?.planId);
    if (planId === null) return false;
    let entry = this.entries.get(planId);
    if (!entry) {
      if (this.entries.size >= this.maxRecords && !this.evictOne()) {
        this.droppedRecords++;
        return false;
      }
      entry = this.create(planId, {
        planId,
        actionKey: typeof event.actionKey === 'string' ? event.actionKey : undefined,
        tokenId: typeof event.tokenId === 'string' ? event.tokenId : undefined,
        reasonCode: typeof event.reason === 'string' ? event.reason : undefined,
      });
      entry.machine.dispatch({
        kind: 'request',
        planId,
        actionKey: event.actionKey,
        tokenId: event.tokenId,
        reason: event.reason,
      });
    }
    const accepted = entry.machine.dispatch(event);
    const snapshot = entry.machine.snapshot();
    if (!entry.settled && terminal(snapshot)) {
      entry.settled = true;
      entry.resolve(snapshot);
    }
    return accepted;
  };

  snapshot(planId: string): CompensationLifecycleSnapshot | null {
    return this.entries.get(planId)?.machine.snapshot() ?? null;
  }

  async wait(planId: string, timeoutMs: number): Promise<CompensationLifecycleSnapshot | null> {
    const entry = this.entries.get(planId);
    if (!entry) return null;
    if (entry.settled) return entry.machine.snapshot();
    const timeout = Math.max(0, Math.min(
      COMPENSATION_TRACKER_MAX_WAIT_MS,
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : 0,
    ));
    if (timeout === 0) return entry.machine.snapshot();
    return await new Promise<CompensationLifecycleSnapshot>(resolve => {
      const timer = setTimeout(() => resolve(entry.machine.snapshot()), timeout);
      timer.unref?.();
      void entry.done.then(snapshot => {
        clearTimeout(timer);
        resolve(snapshot);
      }).catch(() => {
        clearTimeout(timer);
        resolve(entry.machine.snapshot());
      });
    });
  }

  stats(): { records: number; droppedRecords: number } {
    return { records: this.entries.size, droppedRecords: this.droppedRecords };
  }

  reset(): void {
    this.entries.clear();
    this.droppedRecords = 0;
  }

  private create(planId: string, input: CompensationTrackingInput): TrackerEntry {
    let resolve!: (snapshot: CompensationLifecycleSnapshot) => void;
    const done = new Promise<CompensationLifecycleSnapshot>(doneResolve => { resolve = doneResolve; });
    const entry: TrackerEntry = {
      machine: new CompensationLifecycleMachine({ now: this.now }),
      done,
      resolve,
      settled: false,
    };
    this.entries.set(planId, entry);
    return entry;
  }

  private receipt(planId: string, entry: TrackerEntry): CompensationTrackingReceipt {
    return {
      planId,
      get snapshot(): CompensationLifecycleSnapshot {
        return entry.machine.snapshot();
      },
      done: entry.done,
    };
  }

  private evictOne(): boolean {
    for (const [planId, entry] of this.entries) {
      if (!entry.settled) continue;
      this.entries.delete(planId);
      return true;
    }
    return false;
  }
}
