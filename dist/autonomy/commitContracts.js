// Evidence-Bound Transactional Commit Contracts: deterministic, secret-safe
// precondition/postcondition/read-back state. Observation/planning only.
import { canonicalDigest as digest } from '../contentDigest.js';
import { positiveLimit as boundedLimit, safeCount } from '../dialects/numbers.js';
import { exactKeys, isRecord, validDigest } from '../dialects/recordShape.js';
import { hasActionFields } from '../evidenceFields.js';
const DEFAULT_LIMITS = { maxContracts: 128, maxCommits: 256, maxDiagnostics: 32 };
const MAX_LIMITS = { maxContracts: 1024, maxCommits: 4096, maxDiagnostics: 256 };
const ID_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const CONDITION_ID_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const COMMIT_ID_RE = /^commit-[0-9a-f]{64}-[1-8]$/;
const ACTION_KINDS = new Set([
    'click', 'type', 'scroll', 'hotkey', 'drag', 'inspect', 'ask_vlm', 'zoom_inspect',
    'switch_window', 'recall_skill', 'wait', 'escalate', 'declare', 'hold_key', 'hold_mouse',
    'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit', 'mcp_invoke', 'cli_invoke',
]);
const CHANNELS = new Set(['gui', 'uia', 'dom', 'file', 'program', 'system']);
const CONDITION_KINDS = new Set(['revision-equals', 'digest-equals', 'exists', 'changed']);
const RECEIPT_STATUSES = new Set(['verified', 'failed', 'unverified', 'aborted', 'expired', 'replayed']);
const REASON_CODES = new Set([
    'invalid-contract', 'duplicate-contract', 'contract-not-found', 'contract-expired',
    'contract-replay', 'action-mismatch', 'surface-mismatch', 'session-mismatch',
    'scope-denied', 'invalid-observation', 'precondition-missing', 'precondition-stale',
    'precondition-failed', 'state-revision-mismatch', 'channel-disagreement',
    'commit-not-active', 'commit-already-settled', 'invalid-transition',
    'dispatch-unknown', 'dispatch-limit-exceeded', 'readback-unavailable',
    'readback-stale', 'readback-channel-missing', 'postcondition-failed',
    'postcondition-revision-unchanged', 'capacity-exceeded', 'verified', 'aborted',
]);
const COMMIT_STATUSES = new Set(['authorized', 'dispatched', 'verified', 'failed', 'unverified', 'aborted', 'expired', 'replayed']);
const CONTRACT_STATUSES = new Set(['registered', 'active', 'exhausted', 'expired']);
function validSurface(value) {
    return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 256 &&
        value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
}
function validEvidenceRefs(value) {
    return Array.isArray(value) && value.length <= 16 && value.every(item => typeof item === 'string' && NODE_ID_RE.test(item)) &&
        new Set(value).size === value.length;
}
function validActionIdentity(value) {
    return isRecord(value) && hasActionFields(value) &&
        typeof value.kind === 'string' && ACTION_KINDS.has(value.kind) &&
        (value.targetDigest === null || validDigest(value.targetDigest)) &&
        (value.payloadDigest === null || validDigest(value.payloadDigest)) &&
        validSurface(value.surface) && validDigest(value.sessionDigest);
}
function validCondition(value) {
    if (!isRecord(value) || !['id', 'channel', 'kind', 'required'].every(key => Object.hasOwn(value, key)) ||
        Object.keys(value).some(key => !['id', 'channel', 'kind', 'expectedRevision', 'expectedDigest', 'required'].includes(key)) ||
        typeof value.id !== 'string' || !CONDITION_ID_RE.test(value.id) ||
        typeof value.channel !== 'string' || !CHANNELS.has(value.channel) ||
        typeof value.kind !== 'string' || !CONDITION_KINDS.has(value.kind) ||
        typeof value.required !== 'boolean')
        return false;
    if (value.kind === 'revision-equals')
        return validDigest(value.expectedRevision) && value.expectedDigest === undefined;
    if (value.kind === 'digest-equals')
        return validDigest(value.expectedDigest) && value.expectedRevision === undefined;
    return value.expectedRevision === undefined && value.expectedDigest === undefined;
}
function validConditionList(value) {
    return Array.isArray(value) && value.length <= 32 && value.every(validCondition) &&
        new Set(value.map(item => item.id)).size === value.length;
}
function validContractInput(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'version', 'id', 'action', 'issuedAt', 'expiresAt', 'maxUses', 'maxPhysicalDispatches',
        'expectedPreconditionRevision', 'maxPreconditionAgeMs', 'preconditions', 'postconditions',
        'readbackChannels', 'maxReadbackAgeMs', 'evidenceRefs',
    ]))
        return false;
    if (value.version !== 1 || typeof value.id !== 'string' || !ID_RE.test(value.id) ||
        !validActionIdentity(value.action) || !safeCount(value.issuedAt) || !safeCount(value.expiresAt) ||
        value.expiresAt <= value.issuedAt || !safeCount(value.maxUses) || value.maxUses < 1 || value.maxUses > 8 ||
        !safeCount(value.maxPhysicalDispatches) || value.maxPhysicalDispatches < 1 || value.maxPhysicalDispatches > 8 ||
        !validDigest(value.expectedPreconditionRevision) || !safeCount(value.maxPreconditionAgeMs) ||
        value.maxPreconditionAgeMs > 600000 || !validConditionList(value.preconditions) ||
        !validConditionList(value.postconditions) || !Array.isArray(value.readbackChannels) ||
        value.readbackChannels.length < 1 || value.readbackChannels.length > 8 ||
        !value.readbackChannels.every(channel => typeof channel === 'string' && CHANNELS.has(channel)) ||
        new Set(value.readbackChannels).size !== value.readbackChannels.length ||
        !safeCount(value.maxReadbackAgeMs) || value.maxReadbackAgeMs > 600000 || !validEvidenceRefs(value.evidenceRefs))
        return false;
    const ids = [...value.preconditions, ...value.postconditions].map(item => item.id);
    if (new Set(ids).size !== ids.length)
        return false;
    const readback = new Set(value.readbackChannels);
    return value.postconditions.every(condition => !condition.required || readback.has(condition.channel));
}
function validObservationSet(value) {
    if (!isRecord(value) || !exactKeys(value, ['sessionDigest', 'surface', 'observations']) ||
        !validDigest(value.sessionDigest) || !validSurface(value.surface) || !Array.isArray(value.observations) ||
        value.observations.length > 64)
        return false;
    const channels = new Set();
    for (const row of value.observations) {
        if (!isRecord(row) || !exactKeys(row, [
            'channel', 'surface', 'sessionDigest', 'revision', 'stateDigest', 'observedAt', 'available', 'evidenceRefs',
        ]) || typeof row.channel !== 'string' || !CHANNELS.has(row.channel) ||
            row.surface !== value.surface || row.sessionDigest !== value.sessionDigest ||
            !safeCount(row.observedAt) || typeof row.available !== 'boolean' || !validEvidenceRefs(row.evidenceRefs) ||
            channels.has(row.channel))
            return false;
        if (row.available) {
            if (!validDigest(row.revision) || !validDigest(row.stateDigest))
                return false;
        }
        else if (!((row.revision === '' || validDigest(row.revision)) && (row.stateDigest === '' || validDigest(row.stateDigest)))) {
            return false;
        }
        channels.add(row.channel);
    }
    return true;
}
function receiptDigest(receipt) {
    return digest(receipt);
}
function copyReceipt(receipt) {
    return structuredClone(receipt);
}
class DiagnosticCollector {
    rows = [];
    seen = new Set();
    limit;
    omitted = 0;
    constructor(limit) { this.limit = limit; }
    add(value) {
        if (!REASON_CODES.has(value.code))
            return;
        const key = JSON.stringify(value);
        if (this.seen.has(key))
            return;
        this.seen.add(key);
        if (this.rows.length >= this.limit) {
            this.rows.shift();
            this.omitted++;
        }
        this.rows.push({ ...value });
    }
    result() {
        return { diagnostics: this.rows.map(row => ({ ...row })), omitted: this.omitted };
    }
}
function actionMismatchReason(expected, actual) {
    if (expected.sessionDigest !== actual.sessionDigest)
        return 'session-mismatch';
    if (expected.surface !== actual.surface)
        return 'surface-mismatch';
    if (expected.kind !== actual.kind || expected.targetDigest !== actual.targetDigest || expected.payloadDigest !== actual.payloadDigest) {
        return 'action-mismatch';
    }
    return null;
}
function observationSetMismatchReason(set, action) {
    if (set.sessionDigest !== action.sessionDigest)
        return 'session-mismatch';
    if (set.surface !== action.surface)
        return 'surface-mismatch';
    return null;
}
function conditionPasses(condition, observation, baselineRevision) {
    if (!observation.available)
        return false;
    if (condition.kind === 'revision-equals')
        return observation.revision === condition.expectedRevision;
    if (condition.kind === 'digest-equals')
        return observation.stateDigest === condition.expectedDigest;
    if (condition.kind === 'exists')
        return observation.stateDigest !== '';
    return observation.revision !== baselineRevision;
}
function statusForPreparationFailure(reason) {
    if (reason === 'contract-expired')
        return 'expired';
    if (reason === 'contract-replay')
        return 'replayed';
    return 'failed';
}
export class CommitContractLedger {
    limits;
    now;
    contracts = new Map();
    commits = new Map();
    receipts = [];
    diagnostics = new DiagnosticCollector(DEFAULT_LIMITS.maxDiagnostics);
    uncovered = 0;
    lastReasonCode = null;
    registers = 0;
    prepares = 0;
    boundaries = 0;
    settlements = 0;
    aborts = 0;
    evictedContracts = 0;
    evictedCommits = 0;
    constructor(options = {}) {
        this.now = typeof options.now === 'function' ? options.now : Date.now;
        this.limits = {
            maxContracts: boundedLimit(options.limits?.maxContracts, DEFAULT_LIMITS.maxContracts, MAX_LIMITS.maxContracts),
            maxCommits: boundedLimit(options.limits?.maxCommits, DEFAULT_LIMITS.maxCommits, MAX_LIMITS.maxCommits),
            maxDiagnostics: boundedLimit(options.limits?.maxDiagnostics, DEFAULT_LIMITS.maxDiagnostics, MAX_LIMITS.maxDiagnostics),
        };
        this.diagnostics = new DiagnosticCollector(this.limits.maxDiagnostics);
    }
    register(contract) {
        try {
            if (!validContractInput(contract))
                return { ok: false, reason: 'invalid-contract' };
            const contractDigest = digest(contract);
            const existing = this.contracts.get(contract.id);
            if (existing !== undefined) {
                if (existing.contract.digest === contractDigest)
                    return { ok: true, digest: contractDigest };
                return this.rejectRegistration('duplicate-contract', contract.id);
            }
            if (this.contracts.size >= this.limits.maxContracts) {
                const oldest = this.contracts.keys().next().value;
                if (oldest !== undefined) {
                    this.contracts.delete(oldest);
                    this.evictedContracts++;
                }
            }
            const stored = { ...structuredClone(contract), digest: contractDigest };
            this.contracts.set(stored.id, { contract: stored, uses: 0, status: 'registered' });
            this.registers++;
            this.lastReasonCode = null;
            return { ok: true, digest: contractDigest };
        }
        catch {
            return { ok: false, reason: 'invalid-contract' };
        }
    }
    prepare(input) {
        try {
            if (!isRecord(input) || !exactKeys(input, ['contractId', 'action', 'observations', 'now']) ||
                typeof input.contractId !== 'string' || !ID_RE.test(input.contractId) ||
                !validActionIdentity(input.action) || !safeCount(input.now)) {
                return { commitId: null, allowed: false, reasonCode: 'invalid-observation' };
            }
            this.prepares++;
            const stored = this.contracts.get(input.contractId);
            if (stored === undefined)
                return this.denyPreparation(input, null, 'contract-not-found');
            const mismatch = actionMismatchReason(stored.contract.action, input.action);
            if (mismatch !== null)
                return this.denyPreparation(input, stored, mismatch);
            if (stored.status === 'expired' || input.now >= stored.contract.expiresAt) {
                stored.status = 'expired';
                return this.denyPreparation(input, stored, 'contract-expired');
            }
            if (input.now < stored.contract.issuedAt)
                return this.denyPreparation(input, stored, 'invalid-contract');
            if (stored.uses >= stored.contract.maxUses)
                return this.denyPreparation(input, stored, 'contract-replay');
            if (!validObservationSet(input.observations))
                return this.denyPreparation(input, stored, 'invalid-observation');
            const observationMismatch = observationSetMismatchReason(input.observations, input.action);
            if (observationMismatch !== null)
                return this.denyPreparation(input, stored, observationMismatch);
            const available = input.observations.observations.filter(row => row.available);
            if (available.length === 0)
                return this.denyPreparation(input, stored, 'precondition-missing');
            for (const observation of available) {
                if (observation.observedAt > input.now || input.now - observation.observedAt > stored.contract.maxPreconditionAgeMs) {
                    return this.denyPreparation(input, stored, 'precondition-stale');
                }
            }
            const revisions = new Set(available.map(row => row.revision));
            if (revisions.size !== 1)
                return this.denyPreparation(input, stored, 'channel-disagreement');
            if (!revisions.has(stored.contract.expectedPreconditionRevision)) {
                return this.denyPreparation(input, stored, 'state-revision-mismatch');
            }
            const byChannel = new Map(input.observations.observations.map(row => [row.channel, row]));
            for (const condition of stored.contract.preconditions) {
                const observation = byChannel.get(condition.channel);
                if (observation === undefined || !observation.available) {
                    if (condition.required)
                        return this.denyPreparation(input, stored, 'precondition-missing');
                    continue;
                }
                if (!conditionPasses(condition, observation, stored.contract.expectedPreconditionRevision) && condition.required) {
                    return this.denyPreparation(input, stored, 'precondition-failed');
                }
            }
            const evictable = [...this.commits.values()].find(row => row.settledAt !== null);
            if (evictable !== undefined) {
                this.commits.delete(evictable.commitId);
                this.evictedCommits++;
            }
            else if (this.commits.size >= this.limits.maxCommits) {
                return this.denyPreparation(input, stored, 'capacity-exceeded');
            }
            stored.uses++;
            stored.status = stored.uses >= stored.contract.maxUses ? 'exhausted' : 'active';
            const commitId = `commit-${stored.contract.digest}-${stored.uses}`;
            this.commits.set(commitId, {
                commitId,
                contract: stored.contract,
                actionDigest: digest(input.action),
                status: 'authorized',
                startedAt: input.now,
                dispatchedAt: null,
                dispatchClockFault: false,
                settledAt: null,
                physicalDispatches: null,
                boundaryCrossed: false,
                preconditionRevision: stored.contract.expectedPreconditionRevision,
                receiptDigest: null,
            });
            this.lastReasonCode = null;
            return { commitId, allowed: true };
        }
        catch {
            return { commitId: null, allowed: false, reasonCode: 'invalid-observation' };
        }
    }
    markDispatched(input) {
        try {
            if (!isRecord(input) || !exactKeys(input, ['commitId', 'at']) ||
                typeof input.commitId !== 'string' || !COMMIT_ID_RE.test(input.commitId) || !safeCount(input.at)) {
                return { ok: false, reasonCode: 'invalid-transition' };
            }
            const commit = this.commits.get(input.commitId);
            if (commit === undefined)
                return this.boundaryFailure('commit-not-active', input.commitId);
            if (commit.status !== 'authorized' && commit.status !== 'dispatched') {
                return this.boundaryFailure('commit-already-settled', input.commitId);
            }
            // A composite action crosses one logical boundary but each subsequent
            // input moves the earliest admissible read-back forward.
            const previous = commit.dispatchedAt ?? commit.startedAt;
            if (input.at < previous)
                commit.dispatchClockFault = true;
            commit.dispatchedAt = Math.max(previous, input.at);
            if (!commit.boundaryCrossed) {
                commit.status = 'dispatched';
                commit.boundaryCrossed = true;
                this.boundaries++;
            }
            this.lastReasonCode = null;
            return { ok: true };
        }
        catch {
            return { ok: false, reasonCode: 'invalid-transition' };
        }
    }
    settle(input) {
        try {
            if (!isRecord(input) || !exactKeys(input, [
                'commitId', 'observations', 'executorOutcome', 'physicalDispatches', 'now',
            ]) || typeof input.commitId !== 'string' || !COMMIT_ID_RE.test(input.commitId) ||
                !['progress', 'no_effect', 'regress', 'error'].includes(String(input.executorOutcome)) ||
                !(input.physicalDispatches === null || safeCount(input.physicalDispatches)) || !safeCount(input.now))
                return null;
            const commit = this.commits.get(input.commitId);
            if (commit === undefined) {
                this.note('commit-not-active', input.commitId);
                return null;
            }
            if (commit.receiptDigest !== null) {
                return this.receipts.find(row => row.digest === commit.receiptDigest) ?? null;
            }
            this.settlements++;
            if (commit.status === 'authorized') {
                return this.finishCommit(commit, {
                    status: 'unverified', reasonCode: 'dispatch-unknown', physicalDispatches: input.physicalDispatches,
                    boundaryCrossed: false, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            if (commit.status !== 'dispatched') {
                this.note('invalid-transition', commit.commitId, commit.contract.id);
                return null;
            }
            if (!validObservationSet(input.observations)) {
                return this.finishCommit(commit, {
                    status: 'failed', reasonCode: 'invalid-observation', physicalDispatches: input.physicalDispatches,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            const mismatch = observationSetMismatchReason(input.observations, commit.contract.action);
            if (mismatch !== null) {
                return this.finishCommit(commit, {
                    status: 'failed', reasonCode: mismatch, physicalDispatches: input.physicalDispatches,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            if (input.physicalDispatches === null) {
                return this.finishCommit(commit, {
                    status: 'unverified', reasonCode: 'dispatch-unknown', physicalDispatches: null,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            if (input.physicalDispatches === 0) {
                return this.finishCommit(commit, {
                    status: 'unverified', reasonCode: 'dispatch-unknown', physicalDispatches: 0,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            if (input.physicalDispatches > commit.contract.maxPhysicalDispatches) {
                return this.finishCommit(commit, {
                    status: 'failed', reasonCode: 'dispatch-limit-exceeded', physicalDispatches: input.physicalDispatches,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            // A late read-back cannot renew an expired contract. Preserve the
            // boundary and the physical count even when the clock moved backwards.
            if (input.now >= commit.contract.expiresAt || (commit.dispatchedAt !== null && commit.dispatchedAt >= commit.contract.expiresAt)) {
                const stored = this.contracts.get(commit.contract.id);
                if (stored?.contract.digest === commit.contract.digest)
                    stored.status = 'expired';
                return this.finishCommit(commit, {
                    status: 'unverified', reasonCode: 'contract-expired', physicalDispatches: input.physicalDispatches,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            const byChannel = new Map(input.observations.observations.map(row => [row.channel, row]));
            const readback = [];
            for (const channel of commit.contract.readbackChannels) {
                const observation = byChannel.get(channel);
                if (observation === undefined) {
                    return this.finishCommit(commit, {
                        status: 'failed', reasonCode: 'readback-channel-missing', physicalDispatches: input.physicalDispatches,
                        boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                    });
                }
                if (!observation.available) {
                    return this.finishCommit(commit, {
                        status: 'unverified', reasonCode: 'readback-unavailable', physicalDispatches: input.physicalDispatches,
                        boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                    });
                }
                if (commit.dispatchedAt === null || commit.dispatchClockFault ||
                    observation.observedAt < commit.dispatchedAt || observation.observedAt > input.now ||
                    input.now - observation.observedAt > commit.contract.maxReadbackAgeMs) {
                    return this.finishCommit(commit, {
                        status: 'unverified', reasonCode: 'readback-stale', physicalDispatches: input.physicalDispatches,
                        boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                    });
                }
                readback.push(observation);
            }
            const revisions = new Set(readback.map(row => row.revision));
            if (revisions.size !== 1) {
                return this.finishCommit(commit, {
                    status: 'failed', reasonCode: 'channel-disagreement', physicalDispatches: input.physicalDispatches,
                    boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                });
            }
            for (const condition of commit.contract.postconditions) {
                const observation = byChannel.get(condition.channel);
                if (observation === undefined || !observation.available) {
                    if (condition.required) {
                        return this.finishCommit(commit, {
                            status: 'failed', reasonCode: 'readback-channel-missing', physicalDispatches: input.physicalDispatches,
                            boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                        });
                    }
                    continue;
                }
                if (!conditionPasses(condition, observation, commit.preconditionRevision ?? '') && condition.required) {
                    const reason = condition.kind === 'changed' ? 'postcondition-revision-unchanged' : 'postcondition-failed';
                    return this.finishCommit(commit, {
                        status: 'failed', reasonCode: reason, physicalDispatches: input.physicalDispatches,
                        boundaryCrossed: true, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
                    });
                }
            }
            const readbackRevisions = readback.map(row => ({ channel: row.channel, revision: row.revision }))
                .sort((a, b) => a.channel < b.channel ? -1 : a.channel > b.channel ? 1 : 0);
            const evidenceRefs = [...new Set([
                    ...commit.contract.evidenceRefs,
                    ...readback.flatMap(row => row.evidenceRefs),
                ])].sort();
            return this.finishCommit(commit, {
                status: 'verified', reasonCode: 'verified', physicalDispatches: input.physicalDispatches,
                boundaryCrossed: true, readbackRevisions, evidenceRefs, now: input.now,
            });
        }
        catch {
            return null;
        }
    }
    abort(input) {
        try {
            if (!isRecord(input) || !['commitId', 'now'].every(key => Object.hasOwn(input, key)) ||
                Object.keys(input).some(key => !['commitId', 'reason', 'now'].includes(key)) ||
                typeof input.commitId !== 'string' || !COMMIT_ID_RE.test(input.commitId) || !safeCount(input.now) ||
                (input.reason !== undefined && !['preflight-no-dispatch', 'executor-not-called', 'boundary-missing', 'cancelled'].includes(String(input.reason))))
                return null;
            const commit = this.commits.get(input.commitId);
            if (commit === undefined) {
                this.note('commit-not-active', input.commitId);
                return null;
            }
            if (commit.receiptDigest !== null)
                return this.receipts.find(row => row.digest === commit.receiptDigest) ?? null;
            if (commit.status !== 'authorized') {
                this.note('invalid-transition', commit.commitId, commit.contract.id);
                return null;
            }
            this.aborts++;
            return this.finishCommit(commit, {
                status: 'aborted', reasonCode: 'aborted', physicalDispatches: 0,
                boundaryCrossed: false, readbackRevisions: [], evidenceRefs: commit.contract.evidenceRefs, now: input.now,
            });
        }
        catch {
            return null;
        }
    }
    recordUncovered() {
        this.uncovered++;
    }
    snapshot() {
        const diagnosticResult = this.diagnostics.result();
        if (this.contracts.size === 0 && this.commits.size === 0 && this.receipts.length === 0 &&
            diagnosticResult.diagnostics.length === 0 && this.uncovered === 0 && this.registers === 0 &&
            this.prepares === 0 && this.boundaries === 0 && this.settlements === 0 && this.aborts === 0)
            return null;
        const countCommit = (status) => [...this.commits.values()].filter(row => row.status === status).length;
        const summary = {
            contracts: this.contracts.size,
            commits: this.commits.size,
            authorized: countCommit('authorized'),
            dispatched: countCommit('dispatched'),
            verified: countCommit('verified'),
            failed: countCommit('failed'),
            unverified: countCommit('unverified'),
            aborted: countCommit('aborted'),
            expired: countCommit('expired'),
            replayed: this.receipts.filter(row => row.status === 'replayed').length,
            uncovered: this.uncovered,
            lastReasonCode: this.lastReasonCode,
        };
        const snapshot = {
            version: 1,
            secretSafe: true,
            authority: 'observation-and-planning-only',
            contracts: [...this.contracts.values()].map(row => ({
                id: row.contract.id,
                digest: row.contract.digest,
                actionDigest: digest(row.contract.action),
                expiresAt: row.contract.expiresAt,
                uses: row.uses,
                maxUses: row.contract.maxUses,
                status: row.status,
            })),
            commits: [...this.commits.values()].map(row => ({
                commitId: row.commitId,
                contractId: row.contract.id,
                status: row.status,
                startedAt: row.startedAt,
                settledAt: row.settledAt,
                physicalDispatches: row.physicalDispatches,
                boundaryCrossed: row.boundaryCrossed,
                receiptDigest: row.receiptDigest,
            })),
            receipts: this.receipts.map(copyReceipt),
            summary,
            diagnostics: diagnosticResult.diagnostics,
            stats: {
                contracts: this.contracts.size,
                commits: this.commits.size,
                receipts: this.receipts.length,
                diagnostics: diagnosticResult.diagnostics.length,
                omittedDiagnostics: diagnosticResult.omitted,
                evictedContracts: this.evictedContracts,
                evictedCommits: this.evictedCommits,
                registers: this.registers,
                prepares: this.prepares,
                boundaries: this.boundaries,
                settlements: this.settlements,
                aborts: this.aborts,
            },
            digest: '',
        };
        const { digest: _digest, ...base } = snapshot;
        snapshot.digest = digest(base);
        return structuredClone(snapshot);
    }
    summary() {
        const snapshot = this.snapshot();
        return snapshot === null ? null : structuredClone(snapshot.summary);
    }
    reset() {
        this.contracts.clear();
        this.commits.clear();
        this.receipts = [];
        this.diagnostics = new DiagnosticCollector(this.limits.maxDiagnostics);
        this.uncovered = 0;
        this.lastReasonCode = null;
        this.registers = 0;
        this.prepares = 0;
        this.boundaries = 0;
        this.settlements = 0;
        this.aborts = 0;
        this.evictedContracts = 0;
        this.evictedCommits = 0;
    }
    rejectRegistration(reason, contractId) {
        this.note(reason, undefined, contractId);
        return { ok: false, reason };
    }
    denyPreparation(input, stored, reason) {
        if (stored === null) {
            this.note(reason, undefined, input.contractId);
            return { commitId: null, allowed: false, reasonCode: reason };
        }
        const receipt = this.finishReceipt({
            contract: stored.contract,
            actionDigest: digest(input.action),
            status: statusForPreparationFailure(reason),
            reasonCode: reason,
            physicalDispatches: 0,
            boundaryCrossed: false,
            preconditionRevision: stored.contract.expectedPreconditionRevision,
            readbackRevisions: [],
            evidenceRefs: stored.contract.evidenceRefs,
            startedAt: input.now,
            settledAt: input.now,
        });
        this.note(reason, undefined, stored.contract.id);
        return { commitId: null, allowed: false, reasonCode: reason, receipt };
    }
    boundaryFailure(reason, commitId) {
        this.note(reason, commitId);
        return { ok: false, reasonCode: reason };
    }
    finishCommit(commit, input) {
        // The receipt records a logical close time. A regressed clock must
        // never invalidate the entire ledger, even on an aborted operation.
        const settledAt = Math.max(commit.startedAt, commit.dispatchedAt ?? 0, input.now);
        const receipt = this.finishReceipt({
            contract: commit.contract,
            actionDigest: commit.actionDigest,
            status: input.status,
            reasonCode: input.reasonCode,
            physicalDispatches: input.physicalDispatches,
            boundaryCrossed: input.boundaryCrossed,
            preconditionRevision: commit.preconditionRevision,
            readbackRevisions: input.readbackRevisions,
            evidenceRefs: input.evidenceRefs,
            startedAt: commit.startedAt,
            settledAt,
        });
        commit.status = input.status;
        commit.settledAt = settledAt;
        commit.physicalDispatches = input.physicalDispatches;
        commit.boundaryCrossed = input.boundaryCrossed;
        commit.receiptDigest = receipt.digest;
        if (input.status !== 'verified')
            this.note(input.reasonCode, commit.commitId, commit.contract.id);
        return receipt;
    }
    finishReceipt(input) {
        const base = {
            contractId: input.contract.id,
            contractDigest: input.contract.digest,
            actionDigest: input.actionDigest,
            status: input.status,
            reasonCode: input.reasonCode,
            physicalDispatches: input.physicalDispatches,
            boundaryCrossed: input.boundaryCrossed,
            preconditionRevision: input.preconditionRevision,
            readbackRevisions: input.readbackRevisions.map(row => ({ ...row })),
            evidenceRefs: [...new Set(input.evidenceRefs)].sort(),
            startedAt: input.startedAt,
            settledAt: input.settledAt,
        };
        const receipt = { ...base, digest: receiptDigest(base) };
        this.storeReceipt(receipt);
        this.lastReasonCode = input.reasonCode;
        return copyReceipt(receipt);
    }
    storeReceipt(receipt) {
        this.receipts.push(receipt);
        while (this.receipts.length > this.limits.maxCommits) {
            const referenced = new Set([...this.commits.values()].map(row => row.receiptDigest).filter((value) => value !== null));
            let index = this.receipts.findIndex((row, position) => position < this.receipts.length - 1 && !referenced.has(row.digest));
            if (index < 0) {
                const oldestSettled = [...this.commits.values()].find(row => row.settledAt !== null && row.receiptDigest !== null);
                if (oldestSettled === undefined)
                    break;
                this.commits.delete(oldestSettled.commitId);
                this.evictedCommits++;
                index = this.receipts.findIndex(row => row.digest === oldestSettled.receiptDigest);
            }
            if (index < 0)
                break;
            this.receipts.splice(index, 1);
        }
    }
    note(code, commitId, contractId) {
        this.lastReasonCode = code;
        this.diagnostics.add({
            code,
            ...(commitId !== undefined ? { commitId } : {}),
            ...(contractId !== undefined ? { contractId } : {}),
        });
    }
}
function validSummary(value) {
    return isRecord(value) && exactKeys(value, [
        'contracts', 'commits', 'authorized', 'dispatched', 'verified', 'failed', 'unverified',
        'aborted', 'expired', 'replayed', 'uncovered', 'lastReasonCode',
    ]) && Object.entries(value).every(([key, item]) => key === 'lastReasonCode'
        ? item === null || (typeof item === 'string' && REASON_CODES.has(item))
        : safeCount(item));
}
function validStats(value) {
    return isRecord(value) && exactKeys(value, [
        'contracts', 'commits', 'receipts', 'diagnostics', 'omittedDiagnostics', 'evictedContracts',
        'evictedCommits', 'registers', 'prepares', 'boundaries', 'settlements', 'aborts',
    ]) && Object.values(value).every(safeCount);
}
function validContractRow(value) {
    if (!isRecord(value) || !exactKeys(value, ['id', 'digest', 'actionDigest', 'expiresAt', 'uses', 'maxUses', 'status']) ||
        typeof value.id !== 'string' || !ID_RE.test(value.id) || !validDigest(value.digest) ||
        !validDigest(value.actionDigest) || !safeCount(value.expiresAt) || !safeCount(value.uses) ||
        !safeCount(value.maxUses) || value.maxUses < 1 || value.maxUses > 8 || value.uses > value.maxUses ||
        typeof value.status !== 'string' || !CONTRACT_STATUSES.has(value.status))
        return false;
    if (value.status === 'registered')
        return value.uses === 0;
    if (value.status === 'active')
        return value.uses > 0 && value.uses < value.maxUses;
    if (value.status === 'exhausted')
        return value.uses === value.maxUses;
    return true;
}
function validCommitRow(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'commitId', 'contractId', 'status', 'startedAt', 'settledAt', 'physicalDispatches', 'boundaryCrossed', 'receiptDigest',
    ]) || typeof value.commitId !== 'string' || !COMMIT_ID_RE.test(value.commitId) ||
        typeof value.contractId !== 'string' || !ID_RE.test(value.contractId) ||
        typeof value.status !== 'string' || !COMMIT_STATUSES.has(value.status) ||
        !safeCount(value.startedAt) || !(value.settledAt === null || (safeCount(value.settledAt) && value.settledAt >= value.startedAt)) ||
        !(value.physicalDispatches === null || safeCount(value.physicalDispatches)) ||
        typeof value.boundaryCrossed !== 'boolean' ||
        !(value.receiptDigest === null || validDigest(value.receiptDigest)))
        return false;
    const terminal = ['verified', 'failed', 'unverified', 'aborted', 'expired', 'replayed'].includes(value.status);
    if (terminal)
        return value.settledAt !== null && value.receiptDigest !== null;
    if (value.status === 'authorized')
        return value.settledAt === null && value.receiptDigest === null && !value.boundaryCrossed;
    return value.settledAt === null && value.receiptDigest === null && value.boundaryCrossed;
}
export { validReceipt as verifyCommitReceipt };
function validReceipt(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'contractId', 'contractDigest', 'actionDigest', 'status', 'reasonCode', 'physicalDispatches',
        'boundaryCrossed', 'preconditionRevision', 'readbackRevisions', 'evidenceRefs', 'startedAt', 'settledAt', 'digest',
    ]) || typeof value.contractId !== 'string' || !ID_RE.test(value.contractId) ||
        !validDigest(value.contractDigest) || !validDigest(value.actionDigest) ||
        typeof value.status !== 'string' || !RECEIPT_STATUSES.has(value.status) ||
        typeof value.reasonCode !== 'string' || !REASON_CODES.has(value.reasonCode) ||
        !(value.physicalDispatches === null || safeCount(value.physicalDispatches)) ||
        typeof value.boundaryCrossed !== 'boolean' ||
        !(value.preconditionRevision === null || validDigest(value.preconditionRevision)) ||
        !Array.isArray(value.readbackRevisions) || value.readbackRevisions.length > 8 ||
        !value.readbackRevisions.every(row => isRecord(row) && exactKeys(row, ['channel', 'revision']) &&
            typeof row.channel === 'string' && CHANNELS.has(row.channel) && validDigest(row.revision)) ||
        new Set(value.readbackRevisions.map(row => row.channel)).size !== value.readbackRevisions.length ||
        !validEvidenceRefs(value.evidenceRefs) || !safeCount(value.startedAt) || !safeCount(value.settledAt) ||
        value.settledAt < value.startedAt || !validDigest(value.digest))
        return false;
    const { digest: _digest, ...base } = value;
    if (receiptDigest(base) !== value.digest)
        return false;
    if (value.status === 'verified') {
        return value.reasonCode === 'verified' && value.boundaryCrossed && safeCount(value.physicalDispatches) && value.physicalDispatches > 0;
    }
    if (value.status === 'aborted' || value.status === 'expired' || value.status === 'replayed') {
        return value.reasonCode !== 'verified' && !value.boundaryCrossed && value.physicalDispatches === 0;
    }
    return value.reasonCode !== 'verified';
}
function validDiagnostic(value) {
    return isRecord(value) && Object.hasOwn(value, 'code') &&
        Object.keys(value).every(key => ['code', 'commitId', 'contractId'].includes(key)) &&
        typeof value.code === 'string' && REASON_CODES.has(value.code) &&
        (value.commitId === undefined || (typeof value.commitId === 'string' && COMMIT_ID_RE.test(value.commitId))) &&
        (value.contractId === undefined || (typeof value.contractId === 'string' && ID_RE.test(value.contractId)));
}
export function verifyCommitContractSnapshot(value) {
    try {
        if (!isRecord(value) || !exactKeys(value, [
            'version', 'secretSafe', 'authority', 'contracts', 'commits', 'receipts', 'summary', 'diagnostics', 'stats', 'digest',
        ]) || value.version !== 1 || value.secretSafe !== true || value.authority !== 'observation-and-planning-only' ||
            !Array.isArray(value.contracts) || value.contracts.length > MAX_LIMITS.maxContracts || !value.contracts.every(validContractRow) ||
            !Array.isArray(value.commits) || value.commits.length > MAX_LIMITS.maxCommits || !value.commits.every(validCommitRow) ||
            !Array.isArray(value.receipts) || value.receipts.length > MAX_LIMITS.maxCommits || !value.receipts.every(validReceipt) ||
            !validSummary(value.summary) || !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_LIMITS.maxDiagnostics ||
            !value.diagnostics.every(validDiagnostic) || !validStats(value.stats) || !validDigest(value.digest))
            return false;
        const contracts = value.contracts;
        const commits = value.commits;
        const receipts = value.receipts;
        const summary = value.summary;
        const diagnostics = value.diagnostics;
        const stats = value.stats;
        const countCommit = (status) => commits.filter(row => row.status === status).length;
        if (summary.contracts !== contracts.length || summary.commits !== commits.length ||
            summary.authorized !== countCommit('authorized') || summary.dispatched !== countCommit('dispatched') ||
            summary.verified !== countCommit('verified') || summary.failed !== countCommit('failed') ||
            summary.unverified !== countCommit('unverified') || summary.aborted !== countCommit('aborted') ||
            summary.expired !== countCommit('expired') ||
            summary.replayed !== receipts.filter(row => row.status === 'replayed').length ||
            stats.contracts !== contracts.length || stats.commits !== commits.length ||
            stats.receipts !== receipts.length || stats.diagnostics !== diagnostics.length)
            return false;
        if (stats.registers < contracts.length || stats.prepares < commits.length ||
            stats.boundaries < commits.filter(row => row.boundaryCrossed).length ||
            stats.settlements < receipts.filter(row => row.boundaryCrossed).length ||
            stats.aborts < receipts.filter(row => row.status === 'aborted').length)
            return false;
        const contractById = new Map(contracts.map(row => [row.id, row]));
        const receiptByDigest = new Map(receipts.map(row => [row.digest, row]));
        for (const commit of commits) {
            if (commit.receiptDigest !== null && !receiptByDigest.has(commit.receiptDigest))
                return false;
            const contract = contractById.get(commit.contractId);
            const receipt = commit.receiptDigest === null ? undefined : receiptByDigest.get(commit.receiptDigest);
            if (contract !== undefined && receipt !== undefined && receipt.contractDigest !== contract.digest)
                return false;
            if (receipt !== undefined && receipt.contractId !== commit.contractId)
                return false;
            if (receipt !== undefined && receipt.status !== commit.status)
                return false;
            if (receipt !== undefined && (receipt.startedAt !== commit.startedAt || receipt.settledAt !== commit.settledAt))
                return false;
            if (receipt !== undefined && receipt.physicalDispatches !== commit.physicalDispatches)
                return false;
            if (receipt !== undefined && receipt.boundaryCrossed !== commit.boundaryCrossed)
                return false;
        }
        for (const receipt of receipts) {
            const contract = contractById.get(receipt.contractId);
            if (contract !== undefined && contract.digest !== receipt.contractDigest)
                return false;
            if (contract !== undefined && receipt.status === 'verified' && receipt.settledAt >= contract.expiresAt)
                return false;
            if (receipt.status === 'verified' && receipt.reasonCode !== 'verified')
                return false;
            if (receipt.status !== 'verified' && receipt.reasonCode === 'verified')
                return false;
        }
        const { digest: _digest, ...base } = value;
        return digest(base) === value.digest;
    }
    catch {
        return false;
    }
}
