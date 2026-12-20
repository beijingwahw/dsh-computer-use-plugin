// Runtime adapter for the Evidence-Bound EODA Pending-Action Temporal Ledger.
// Translates autonomy observations/actions into secret-safe ledger inputs; never executes actions.
import type { EvidenceGraph } from '../evidenceGraph';
import { recordSnapshotEvidence, snapshotEvidenceSubject } from './evidenceGraphAdapters';
import type { EvidenceGraphSnapshotData } from './evidenceGraphProjection';
import type { WorldSnapshot } from './worldSnapshot';
import type { ExecOutcome, RuntimePolicyAction } from './runtime.types';
import { buildRuntimeActionIdentity, digestOf, textDigestOf } from './runtimeActionIdentity';
import {
  type EodaActionIdentity,
  type EodaEvent,
  type EodaEventInput,
  type EodaLedgerPort,
  type EodaPendingAction,
  type EodaPendingSnapshot,
  type EodaProposalInput,
  type EodaReceiptInput,
  type EodaReconcileAssessment,
  type EodaRecommendationResult,
  type EodaSnapshot,
  type EodaSummary,
} from './eodaLedger';

export interface EodaAssessmentRequest {
  action: EodaActionIdentity;
  proposal: EodaPendingSnapshot;
  observationIds: string[];
  snapshotDhash: string | null;
  evidenceGraph: EvidenceGraphSnapshotData;
  now: number;
}

/** Host-trusted semantic assessor/resolver. Models cannot inject this port. */
export interface EodaAssessmentPort {
  assess(input: EodaAssessmentRequest): EodaReconcileAssessment | null | Promise<EodaReconcileAssessment | null>;
}

/** Optional host-trusted environment-change source. Absent means O/D/A only. */
export interface EodaChangeSourcePort {
  list(input: { sessionId: string; surface: string | null; now: number; observationIds: string[] }):
    EodaEventInput[] | Promise<EodaEventInput[]>;
}

export interface EodaRuntimeOptions {
  ledger: EodaLedgerPort;
  assessor: EodaAssessmentPort;
  evidenceGraph: EvidenceGraph;
  sessionId: string;
  surface: string | null;
  now: () => number;
  changeSource?: EodaChangeSourcePort;
}

export class EodaRuntimeRejection extends Error {
  readonly recommendation: EodaRecommendationResult | null;
  constructor(recommendation: EodaRecommendationResult | null = null) {
    super(recommendation === null ? 'eoda:commit-rejected' : `eoda:${recommendation.recommendation}:${recommendation.reasonCodes.join(',')}`);
    this.name = 'EodaRuntimeRejection';
    this.recommendation = recommendation;
  }
}

const WORLD_ACTION_KINDS = new Set([
  'click', 'type', 'scroll', 'hotkey', 'drag', 'hold_key', 'hold_mouse',
  'release_hold', 'release_all_holds', 'switch_window', 'macro', 'recall_skill', 'mcp_invoke', 'cli_invoke',
]);

export function isEodaWorldAction(action: RuntimePolicyAction): boolean {
  return WORLD_ACTION_KINDS.has(String(action?.kind));
}

export class EodaRuntime {
  private readonly options: EodaRuntimeOptions;
  private readonly sessionDigest: string;
  private readonly topicDigest: string;
  private pending: EodaPendingAction | null = null;
  private lastObservationId: string | null = null;
  private lastEvidenceRefs: string[] = [];
  private lastSnapshotDhash: string | null = null;
  private observationIds: string[] = [];

  constructor(options: EodaRuntimeOptions) {
    this.options = options;
    this.sessionDigest = textDigestOf(options.sessionId);
    this.topicDigest = digestOf({ scope: 'autonomy-eoda', surface: options.surface });
  }

  reset(): void {
    this.pending = null;
    this.lastObservationId = null;
    this.lastEvidenceRefs = [];
    this.lastSnapshotDhash = null;
    this.observationIds = [];
    this.options.ledger.reset();
  }

  recordObservation(snapshot: WorldSnapshot, evidenceRefs: readonly string[] = []): EodaEvent | null {
    const observationDigest = typeof snapshot.dhash === 'string' && snapshot.dhash !== ''
      ? digestOf({ dhash: snapshot.dhash })
      : null;
    let refs = [...new Set(evidenceRefs)].sort();
    if (refs.length === 0 && this.options.evidenceGraph !== undefined) {
      try {
        const latest = this.options.evidenceGraph.latest(snapshotEvidenceSubject(this.options.sessionId, this.options.surface), {
          sessionId: this.options.sessionId,
          surface: this.options.surface,
          kind: 'observation',
          now: snapshot.takenAt,
        });
        if (latest !== null && latest.frameId === snapshot.dhash) refs = [latest.id];
        else {
          const recorded = recordSnapshotEvidence(this.options.evidenceGraph, snapshot, {
            sessionId: this.options.sessionId,
            surface: this.options.surface,
            at: snapshot.takenAt,
          });
          if (recorded !== null) refs = [recorded.id];
        }
      } catch { /* evidence binding failures are diagnosed by the ledger */ }
    }
    if (observationDigest === null && refs.length === 0) return null;
    const event = this.options.ledger.recordEvent({
      kind: 'O',
      time: { occurredAt: snapshot.takenAt, availableAt: this.options.now() },
      topicDigests: [this.topicDigest],
      dependsOn: [],
      evidenceRefs: refs,
      observationDigest,
    });
    if (event !== null) {
      this.lastObservationId = event.eventId;
      this.lastEvidenceRefs = refs;
      this.lastSnapshotDhash = snapshot.dhash ?? null;
      this.observationIds = [...this.observationIds, event.eventId].slice(-32);
    }
    return event;
  }

  async recordChanges(observationIds: readonly string[] = this.observationIds): Promise<void> {
    if (this.options.changeSource === undefined) return;
    const events = await this.options.changeSource.list({
      sessionId: this.options.sessionId,
      surface: this.options.surface,
      now: this.options.now(),
      observationIds: [...observationIds],
    });
    if (!Array.isArray(events)) throw new Error('eoda:invalid-change-source');
    for (const event of events) {
      if (event === null || typeof event !== 'object' || event.kind !== 'E') throw new Error('eoda:invalid-change-event');
      if (this.options.ledger.recordEvent(event) === null) throw new Error('eoda:invalid-change-event');
    }
  }

  propose(
    action: RuntimePolicyAction,
    observationId: string | null = this.lastObservationId,
    evidenceRefs: readonly string[] = this.lastEvidenceRefs,
    deadlineAt: number | null = null,
  ): EodaPendingAction | null {
    if (this.pending !== null || observationId === null) return null;
    const identity = buildRuntimeActionIdentity(action, this.options.surface, this.sessionDigest);
    const input: EodaProposalInput = {
      action: identity,
      proposedAt: this.options.now(),
      baseObservationIds: [observationId],
      requiredTopicDigests: [this.topicDigest],
      arguments: [
        {
          nameDigest: digestOf('target'),
          valueDigest: identity.targetDigest,
          sourceObservationId: identity.targetDigest === null ? null : observationId,
          status: identity.targetDigest === null ? 'unbound' : 'bound',
        },
        {
          nameDigest: digestOf('payload'),
          valueDigest: identity.payloadDigest,
          sourceObservationId: identity.payloadDigest === null ? null : observationId,
          status: identity.payloadDigest === null ? 'unbound' : 'bound',
        },
      ],
      deadlineAt,
      evidenceRefs: [...new Set(evidenceRefs)].sort(),
    };
    const pending = this.options.ledger.propose(input);
    if (pending !== null) this.pending = pending;
    return pending;
  }

  async reconcile(
    observationIds: readonly string[] = this.observationIds,
    evidenceRefs: readonly string[] = this.lastEvidenceRefs,
    snapshotDhash: string | null = this.lastSnapshotDhash,
  ): Promise<EodaRecommendationResult | null> {
    const pending = this.pending;
    if (pending === null) return null;
    const at = this.options.now();
    if (this.options.ledger.fold({ evidenceGraph: this.options.evidenceGraph.snapshot(), asOf: at }) === null) return null;
    const assessment = await this.assess(pending, observationIds, snapshotDhash, at);
    if (assessment === null) return null;
    return this.options.ledger.reconcile({ at, assessment });
  }

  /** Commit once at the real dispatch boundary; repeated macro/retry dispatches reuse D. */
  async ensureCommitted(action: RuntimePolicyAction, surface: string | null = this.options.surface): Promise<boolean> {
    const pending = this.pending;
    if (pending === null) return false;
    if (surface !== this.options.surface) return false;
    const identity = buildRuntimeActionIdentity(action, surface, this.sessionDigest);
    if (digestOf(identity) !== digestOf(pending.action)) return false;
    if (pending.phase === 'committed') return true;
    if (pending.phase !== 'proposed') return false;
    const at = this.options.now();
    if (this.options.ledger.fold({ evidenceGraph: this.options.evidenceGraph.snapshot(), asOf: at }) === null) return false;
    const assessment = await this.assess(pending, this.observationIds, this.lastSnapshotDhash, at);
    if (assessment === null) return false;
    const event = this.options.ledger.commit({
      proposalId: pending.proposalId,
      at,
      assessment,
      evidenceRefs: this.lastEvidenceRefs,
    });
    if (event === null) return false;
    const snapshot = this.options.ledger.snapshot().pending;
    this.pending = snapshot === null ? null : { ...snapshot, action: pending.action };
    return true;
  }

  recordReceipt(input: Omit<EodaReceiptInput, 'proposalId' | 'receiptStatus' | 'receiptDigest'> & {
    outcome: 'progress' | 'no_effect' | 'regress' | 'error';
  }): EodaEvent | null {
    const pending = this.pending;
    if (pending === null) return null;
    const { outcome, ...receipt } = input;
    const physicalDispatches = receipt.physicalDispatches;
    const receiptStatus = physicalDispatches == null ? 'unknown' : physicalDispatches > 0 ? 'received' : 'failed';
    const event = this.options.ledger.recordReceipt({
      ...receipt,
      proposalId: pending.proposalId,
      receiptStatus,
      receiptDigest: receiptStatus === 'unknown' ? null : digestOf({ outcome, physicalDispatches: physicalDispatches ?? null }),
    });
    if (event !== null) this.pending = null;
    return event;
  }

  /** Settle after any executor; proposed actions abort, committed actions record A or unknown. */
  settle(result: ExecOutcome, physicalDispatches: number | null, occurredAt: number | null = null): void {
    const pending = this.pending;
    if (pending === null) return;
    const at = this.options.now();
    if (pending.phase === 'proposed') {
      this.abort(at, 'abort');
      return;
    }
    if (pending.phase === 'committed') {
      this.recordReceipt({
        time: { occurredAt, availableAt: at },
        outcome: result.outcome,
        physicalDispatches,
        dependsOn: [],
        evidenceRefs: this.lastEvidenceRefs,
      });
    }
  }

  close(at: number): void {
    const pending = this.pending;
    if (pending === null) return;
    if (pending.phase === 'proposed') this.abort(at, 'abort');
    else if (pending.phase === 'committed') {
      this.recordReceipt({
        time: { occurredAt: null, availableAt: at },
        outcome: 'error',
        physicalDispatches: null,
        dependsOn: [],
        evidenceRefs: this.lastEvidenceRefs,
      });
    }
  }

  abort(at: number, reasonCode: Parameters<EodaLedgerPort['abort']>[0]['reasonCode'] = 'abort'): EodaPendingAction | null {
    const pending = this.pending;
    if (pending === null) return null;
    const aborted = this.options.ledger.abort({ proposalId: pending.proposalId, at, reasonCode, physicalDispatches: 0 });
    if (aborted !== null) this.pending = null;
    return aborted;
  }

  fold(asOf: number = this.options.now()): EodaSnapshot | null {
    return this.options.ledger.fold({ evidenceGraph: this.options.evidenceGraph.snapshot(), asOf });
  }

  hasPending(): boolean {
    return this.pending !== null && (this.pending.phase === 'proposed' || this.pending.phase === 'committed');
  }

  pendingSnapshot(): EodaPendingSnapshot | null {
    return this.pending === null ? null : this.options.ledger.snapshot().pending;
  }

  observationEventIds(): string[] {
    return [...this.observationIds];
  }

  summary(): EodaSummary {
    return this.options.ledger.summary();
  }

  snapshot(): EodaSnapshot {
    return this.options.ledger.snapshot();
  }

  private async assess(
    pending: EodaPendingAction,
    observationIds: readonly string[],
    snapshotDhash: string | null,
    assessedAt: number,
  ): Promise<EodaReconcileAssessment | null> {
    try {
      return await this.options.assessor.assess({
        action: pending.action,
        proposal: this.options.ledger.snapshot().pending ?? pending,
        observationIds: [...observationIds],
        snapshotDhash,
        evidenceGraph: this.options.evidenceGraph.snapshot(),
        now: assessedAt,
      });
    } catch {
      return null;
    }
  }
}
