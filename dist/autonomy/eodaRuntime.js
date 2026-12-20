import { recordSnapshotEvidence, snapshotEvidenceSubject } from './evidenceGraphAdapters.js';
import { buildRuntimeActionIdentity, digestOf, textDigestOf } from './runtimeActionIdentity.js';
export class EodaRuntimeRejection extends Error {
    recommendation;
    constructor(recommendation = null) {
        super(recommendation === null ? 'eoda:commit-rejected' : `eoda:${recommendation.recommendation}:${recommendation.reasonCodes.join(',')}`);
        this.name = 'EodaRuntimeRejection';
        this.recommendation = recommendation;
    }
}
const WORLD_ACTION_KINDS = new Set([
    'click', 'type', 'scroll', 'hotkey', 'drag', 'hold_key', 'hold_mouse',
    'release_hold', 'release_all_holds', 'switch_window', 'macro', 'recall_skill', 'mcp_invoke', 'cli_invoke',
]);
export function isEodaWorldAction(action) {
    return WORLD_ACTION_KINDS.has(String(action?.kind));
}
export class EodaRuntime {
    options;
    sessionDigest;
    topicDigest;
    pending = null;
    lastObservationId = null;
    lastEvidenceRefs = [];
    lastSnapshotDhash = null;
    observationIds = [];
    constructor(options) {
        this.options = options;
        this.sessionDigest = textDigestOf(options.sessionId);
        this.topicDigest = digestOf({ scope: 'autonomy-eoda', surface: options.surface });
    }
    reset() {
        this.pending = null;
        this.lastObservationId = null;
        this.lastEvidenceRefs = [];
        this.lastSnapshotDhash = null;
        this.observationIds = [];
        this.options.ledger.reset();
    }
    recordObservation(snapshot, evidenceRefs = []) {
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
                if (latest !== null && latest.frameId === snapshot.dhash)
                    refs = [latest.id];
                else {
                    const recorded = recordSnapshotEvidence(this.options.evidenceGraph, snapshot, {
                        sessionId: this.options.sessionId,
                        surface: this.options.surface,
                        at: snapshot.takenAt,
                    });
                    if (recorded !== null)
                        refs = [recorded.id];
                }
            }
            catch { /* evidence binding failures are diagnosed by the ledger */ }
        }
        if (observationDigest === null && refs.length === 0)
            return null;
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
    async recordChanges(observationIds = this.observationIds) {
        if (this.options.changeSource === undefined)
            return;
        const events = await this.options.changeSource.list({
            sessionId: this.options.sessionId,
            surface: this.options.surface,
            now: this.options.now(),
            observationIds: [...observationIds],
        });
        if (!Array.isArray(events))
            throw new Error('eoda:invalid-change-source');
        for (const event of events) {
            if (event === null || typeof event !== 'object' || event.kind !== 'E')
                throw new Error('eoda:invalid-change-event');
            if (this.options.ledger.recordEvent(event) === null)
                throw new Error('eoda:invalid-change-event');
        }
    }
    propose(action, observationId = this.lastObservationId, evidenceRefs = this.lastEvidenceRefs, deadlineAt = null) {
        if (this.pending !== null || observationId === null)
            return null;
        const identity = buildRuntimeActionIdentity(action, this.options.surface, this.sessionDigest);
        const input = {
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
        if (pending !== null)
            this.pending = pending;
        return pending;
    }
    async reconcile(observationIds = this.observationIds, evidenceRefs = this.lastEvidenceRefs, snapshotDhash = this.lastSnapshotDhash) {
        const pending = this.pending;
        if (pending === null)
            return null;
        const at = this.options.now();
        if (this.options.ledger.fold({ evidenceGraph: this.options.evidenceGraph.snapshot(), asOf: at }) === null)
            return null;
        const assessment = await this.assess(pending, observationIds, snapshotDhash, at);
        if (assessment === null)
            return null;
        return this.options.ledger.reconcile({ at, assessment });
    }
    /** Commit once at the real dispatch boundary; repeated macro/retry dispatches reuse D. */
    async ensureCommitted(action, surface = this.options.surface) {
        const pending = this.pending;
        if (pending === null)
            return false;
        if (surface !== this.options.surface)
            return false;
        const identity = buildRuntimeActionIdentity(action, surface, this.sessionDigest);
        if (digestOf(identity) !== digestOf(pending.action))
            return false;
        if (pending.phase === 'committed')
            return true;
        if (pending.phase !== 'proposed')
            return false;
        const at = this.options.now();
        if (this.options.ledger.fold({ evidenceGraph: this.options.evidenceGraph.snapshot(), asOf: at }) === null)
            return false;
        const assessment = await this.assess(pending, this.observationIds, this.lastSnapshotDhash, at);
        if (assessment === null)
            return false;
        const event = this.options.ledger.commit({
            proposalId: pending.proposalId,
            at,
            assessment,
            evidenceRefs: this.lastEvidenceRefs,
        });
        if (event === null)
            return false;
        const snapshot = this.options.ledger.snapshot().pending;
        this.pending = snapshot === null ? null : { ...snapshot, action: pending.action };
        return true;
    }
    recordReceipt(input) {
        const pending = this.pending;
        if (pending === null)
            return null;
        const { outcome, ...receipt } = input;
        const physicalDispatches = receipt.physicalDispatches;
        const receiptStatus = physicalDispatches == null ? 'unknown' : physicalDispatches > 0 ? 'received' : 'failed';
        const event = this.options.ledger.recordReceipt({
            ...receipt,
            proposalId: pending.proposalId,
            receiptStatus,
            receiptDigest: receiptStatus === 'unknown' ? null : digestOf({ outcome, physicalDispatches: physicalDispatches ?? null }),
        });
        if (event !== null)
            this.pending = null;
        return event;
    }
    /** Settle after any executor; proposed actions abort, committed actions record A or unknown. */
    settle(result, physicalDispatches, occurredAt = null) {
        const pending = this.pending;
        if (pending === null)
            return;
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
    close(at) {
        const pending = this.pending;
        if (pending === null)
            return;
        if (pending.phase === 'proposed')
            this.abort(at, 'abort');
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
    abort(at, reasonCode = 'abort') {
        const pending = this.pending;
        if (pending === null)
            return null;
        const aborted = this.options.ledger.abort({ proposalId: pending.proposalId, at, reasonCode, physicalDispatches: 0 });
        if (aborted !== null)
            this.pending = null;
        return aborted;
    }
    fold(asOf = this.options.now()) {
        return this.options.ledger.fold({ evidenceGraph: this.options.evidenceGraph.snapshot(), asOf });
    }
    hasPending() {
        return this.pending !== null && (this.pending.phase === 'proposed' || this.pending.phase === 'committed');
    }
    pendingSnapshot() {
        return this.pending === null ? null : this.options.ledger.snapshot().pending;
    }
    observationEventIds() {
        return [...this.observationIds];
    }
    summary() {
        return this.options.ledger.summary();
    }
    snapshot() {
        return this.options.ledger.snapshot();
    }
    async assess(pending, observationIds, snapshotDhash, assessedAt) {
        try {
            return await this.options.assessor.assess({
                action: pending.action,
                proposal: this.options.ledger.snapshot().pending ?? pending,
                observationIds: [...observationIds],
                snapshotDhash,
                evidenceGraph: this.options.evidenceGraph.snapshot(),
                now: assessedAt,
            });
        }
        catch {
            return null;
        }
    }
}
