import { buildRuntimeActionIdentity } from './runtimeActionIdentity.js';
import { safeCount } from '../dialects/numbers.js';
export class CommitContractRejection extends Error {
    reasonCode;
    receipt;
    constructor(reasonCode, receipt) {
        super(`commit-contract:${reasonCode}`);
        this.name = 'CommitContractRejection';
        this.reasonCode = reasonCode;
        if (receipt !== undefined)
            this.receipt = receipt;
    }
}
function unavailableObservations(contract, action, now) {
    const observations = contract.readbackChannels.map(channel => ({
        channel,
        surface: action.surface,
        sessionDigest: action.sessionDigest,
        revision: '',
        stateDigest: '',
        observedAt: now,
        available: false,
        evidenceRefs: [],
    }));
    return { sessionDigest: action.sessionDigest, surface: action.surface, observations };
}
function withCommitNote(result, receipt) {
    const note = `commit-contract:${receipt.status}:${receipt.reasonCode}`;
    return {
        ...result,
        outcome: receipt.status === 'verified' || result.outcome !== 'progress' ? result.outcome : 'error',
        note: result.note ? `${result.note}；${note}`.slice(0, 1000) : note,
        commitEvidence: receipt,
    };
}
export class CommitContractRuntime {
    options;
    active = null;
    resolved = false;
    dispatchAttempted = false;
    preparing = false;
    settling = false;
    constructor(options) {
        this.options = options;
    }
    get covered() {
        return this.active !== null;
    }
    clock() {
        try {
            const at = this.options.now();
            return safeCount(at) ? at : null;
        }
        catch {
            return null;
        }
    }
    reset() {
        this.active = null;
        this.resolved = false;
        this.dispatchAttempted = false;
        this.preparing = false;
        this.settling = false;
    }
    async prepare(action, surface) {
        if (this.preparing || this.settling)
            throw new CommitContractRejection('invalid-transition');
        if (this.active !== null) {
            this.assertDispatchFresh();
            this.assertDispatchBudget();
            return { allowed: true };
        }
        if (this.resolved)
            return { allowed: true };
        this.preparing = true;
        try {
            const identity = buildRuntimeActionIdentity(action, surface, this.options.sessionDigest);
            const now = this.clock();
            if (now === null)
                throw new CommitContractRejection('invalid-observation');
            if (this.options.registry === undefined || this.options.observer === undefined) {
                throw new CommitContractRejection('invalid-contract');
            }
            const registry = this.options.registry;
            const observer = this.options.observer;
            let contract;
            try {
                contract = registry.resolve({
                    action: identity,
                    snapshotDhash: this.options.snapshotDhash(),
                    now,
                });
            }
            catch {
                throw new CommitContractRejection('invalid-contract');
            }
            if (contract === null) {
                try {
                    this.options.ledger.recordUncovered();
                }
                catch {
                    throw new CommitContractRejection('invalid-contract');
                }
                this.resolved = true;
                return { allowed: true };
            }
            let registered;
            try {
                // Keep the dispatch limits independent of later edits by the host.
                contract = structuredClone(contract);
                registered = this.options.ledger.register(contract);
            }
            catch {
                throw new CommitContractRejection('invalid-contract');
            }
            if (!registered.ok || registered.digest === undefined) {
                throw new CommitContractRejection(registered.reason ?? 'invalid-contract');
            }
            let observations;
            try {
                observations = await observer.observe({
                    contractDigest: registered.digest,
                    phase: 'precondition',
                    action: identity,
                    snapshotDhash: this.options.snapshotDhash(),
                    now,
                });
            }
            catch {
                throw new CommitContractRejection('invalid-observation');
            }
            const preparedAt = this.clock();
            if (preparedAt === null || preparedAt < now)
                throw new CommitContractRejection('precondition-stale');
            let preparation;
            try {
                preparation = this.options.ledger.prepare({
                    contractId: contract.id,
                    action: identity,
                    observations,
                    now: preparedAt,
                });
            }
            catch {
                throw new CommitContractRejection('invalid-observation');
            }
            if (!preparation.allowed || preparation.commitId === null) {
                throw new CommitContractRejection(preparation.reasonCode ?? 'invalid-contract', preparation.receipt);
            }
            this.active = {
                commitId: preparation.commitId,
                contract,
                contractDigest: registered.digest,
                action: identity,
                markedDispatches: 0,
                dispatchAttempts: 0,
                oldestPreconditionAt: observations.observations.reduce((oldest, row) => row.available ? Math.min(oldest, row.observedAt) : oldest, preparedAt),
                lastClock: preparedAt,
                clockFault: false,
            };
            this.dispatchAttempted = false;
            return { allowed: true };
        }
        finally {
            this.preparing = false;
        }
    }
    /** Revalidate after any asynchronous host gate or time spent on the input queue. */
    assertDispatchFresh() {
        const active = this.active;
        if (!active)
            return;
        const now = this.clock();
        if (now === null || now < active.lastClock)
            active.clockFault = true;
        else
            active.lastClock = now;
        if (active.clockFault || now === null || now >= active.contract.expiresAt ||
            now - active.oldestPreconditionAt > active.contract.maxPreconditionAgeMs) {
            // A queue veto is known to precede physical input.
            this.dispatchAttempted = false;
            throw new CommitContractRejection(now !== null && now >= active.contract.expiresAt
                ? 'contract-expired' : 'precondition-stale');
        }
    }
    assertDispatchBudget() {
        if (this.active && this.active.dispatchAttempts >= this.active.contract.maxPhysicalDispatches) {
            throw new CommitContractRejection('dispatch-limit-exceeded');
        }
    }
    markDispatchAttempted() {
        this.assertDispatchFresh();
        this.assertDispatchBudget();
        // An uncertain call cannot safely return its slot to a retry.
        if (this.active)
            this.active.dispatchAttempts++;
        this.dispatchAttempted = true;
    }
    markDispatched() {
        if (this.active === null)
            return;
        try {
            const now = this.clock();
            if (now === null || now < this.active.lastClock)
                this.active.clockFault = true;
            else
                this.active.lastClock = now;
            const result = this.options.ledger.markDispatched({
                commitId: this.active.commitId,
                at: this.active.lastClock,
            });
            if (result.ok)
                this.active.markedDispatches++;
            else
                this.active.clockFault = true;
        }
        catch {
            this.active.clockFault = true;
        }
    }
    async settle(result, physicalDispatches) {
        const active = this.active;
        if (active === null) {
            this.resolved = false;
            this.dispatchAttempted = false;
            return result;
        }
        if (this.settling)
            return { ...result, outcome: 'error', note: `${result.note ?? ''}；commit-contract:invalid-transition`.trim().slice(0, 1000) };
        this.settling = true;
        try {
            if (physicalDispatches > active.markedDispatches)
                this.markDispatched();
            const requestedAt = this.clock();
            if (requestedAt === null || requestedAt < active.lastClock)
                active.clockFault = true;
            const now = Math.max(requestedAt ?? 0, active.lastClock);
            if (active.markedDispatches === 0 && physicalDispatches === 0 && !(this.dispatchAttempted && result.outcome === 'error')) {
                try {
                    const receipt = this.options.ledger.abort({ commitId: active.commitId, now });
                    if (receipt !== null)
                        return withCommitNote({ ...result, physicalDispatches: 0 }, receipt);
                }
                catch { /* fall through to fail-closed outcome */ }
                return { ...result, outcome: 'error', physicalDispatches: 0, note: `${result.note ?? ''}；commit-contract:abort-failed`.trim().slice(0, 1000) };
            }
            let observations;
            try {
                const observer = this.options.observer;
                if (observer === undefined || active.clockFault || now >= active.contract.expiresAt) {
                    throw new Error('commit observer unavailable');
                }
                observations = await observer.observe({
                    contractDigest: active.contractDigest,
                    commitId: active.commitId,
                    phase: 'readback',
                    action: active.action,
                    snapshotDhash: this.options.snapshotDhash(),
                    physicalDispatches: physicalDispatches > 0 ? physicalDispatches : null,
                    now,
                });
            }
            catch {
                observations = unavailableObservations(active.contract, active.action, now);
            }
            try {
                const returnedAt = this.clock();
                // Never validate a delayed reply against the request timestamp. A
                // faulty clock cannot establish age, but dispatch still happened.
                if (returnedAt === null || returnedAt < now) {
                    observations = unavailableObservations(active.contract, active.action, now);
                }
                const receipt = this.options.ledger.settle({
                    commitId: active.commitId,
                    observations,
                    executorOutcome: result.outcome,
                    physicalDispatches: physicalDispatches > 0 ? physicalDispatches : null,
                    now: Math.max(now, returnedAt ?? 0),
                });
                if (receipt === null)
                    return { ...result, outcome: 'error', note: `${result.note ?? ''}；commit-contract:settle-failed`.trim().slice(0, 1000) };
                return withCommitNote({ ...result, ...(physicalDispatches > 0 ? { physicalDispatches } : {}) }, receipt);
            }
            catch {
                return { ...result, outcome: 'error', note: `${result.note ?? ''}；commit-contract:settle-failed`.trim().slice(0, 1000) };
            }
        }
        finally {
            this.active = null;
            this.resolved = false;
            this.dispatchAttempted = false;
            this.settling = false;
        }
    }
}
