// Bounded per-plan adapter over the neutral compensation lifecycle machine.
// The tracker observes reversalEscrow; it never executes compensation itself.
import { CompensationLifecycleMachine, } from './compensationLifecycle.js';
export const COMPENSATION_TRACKER_MAX_RECORDS = 256;
export const COMPENSATION_TRACKER_MAX_WAIT_MS = 120000;
let configuredTracker = null;
/** Root composition point; default null preserves historical Action Lifecycle behavior. */
export function configureCompensationTracker(port) {
    configuredTracker = port;
}
export function getCompensationTracker() {
    return configuredTracker;
}
function planIdOf(value) {
    if (typeof value !== 'string')
        return null;
    const trimmed = value.trim();
    return trimmed !== '' && trimmed.length <= 64 ? trimmed : null;
}
function terminal(snapshot) {
    return snapshot.phase === 'verified' || snapshot.phase === 'unverified'
        || snapshot.phase === 'failed' || snapshot.phase === 'degraded'
        || snapshot.phase === 'human-attention' || snapshot.phase === 'finished';
}
export class CompensationTracker {
    entries = new Map();
    now;
    maxRecords;
    droppedRecords = 0;
    constructor(options = {}) {
        this.now = options.now ?? (() => Date.now());
        this.maxRecords = Math.max(1, Math.min(COMPENSATION_TRACKER_MAX_RECORDS, typeof options.maxRecords === 'number' && Number.isFinite(options.maxRecords)
            ? Math.floor(options.maxRecords)
            : COMPENSATION_TRACKER_MAX_RECORDS));
    }
    track(input) {
        const planId = planIdOf(input?.planId);
        if (planId === null)
            throw new Error('compensation planId is required');
        const existing = this.entries.get(planId);
        if (existing)
            return this.receipt(planId, existing);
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
    record = (event) => {
        const planId = planIdOf(event?.planId);
        if (planId === null)
            return false;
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
    snapshot(planId) {
        return this.entries.get(planId)?.machine.snapshot() ?? null;
    }
    async wait(planId, timeoutMs) {
        const entry = this.entries.get(planId);
        if (!entry)
            return null;
        if (entry.settled)
            return entry.machine.snapshot();
        const timeout = Math.max(0, Math.min(COMPENSATION_TRACKER_MAX_WAIT_MS, typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? Math.floor(timeoutMs) : 0));
        if (timeout === 0)
            return entry.machine.snapshot();
        return await new Promise(resolve => {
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
    stats() {
        return { records: this.entries.size, droppedRecords: this.droppedRecords };
    }
    reset() {
        this.entries.clear();
        this.droppedRecords = 0;
    }
    create(planId, input) {
        let resolve;
        const done = new Promise(doneResolve => { resolve = doneResolve; });
        const entry = {
            machine: new CompensationLifecycleMachine({ now: this.now }),
            done,
            resolve,
            settled: false,
        };
        this.entries.set(planId, entry);
        return entry;
    }
    receipt(planId, entry) {
        return {
            planId,
            get snapshot() {
                return entry.machine.snapshot();
            },
            done: entry.done,
        };
    }
    evictOne() {
        for (const [planId, entry] of this.entries) {
            if (!entry.settled)
                continue;
            this.entries.delete(planId);
            return true;
        }
        return false;
    }
}
