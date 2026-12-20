// Evidence-Bound Decision-Sufficient State Ledger: deterministic, secret-safe,
// cross-step pre-action enforcement. It never executes actions or declares task success.
import { canonicalDigest as digest, textDigest } from '../contentDigest.js';
import { finiteOr as finiteNumber, positiveLimit as boundedLimit, safeCount } from '../dialects/numbers.js';
import { exactKeys, isRecord, validDigest } from '../dialects/recordShape.js';
import { compareText } from '../dialects/textOrder.js';
import { hasActionFields, hasEvidenceRefFields } from '../evidenceFields.js';
import { projectEvidenceRef, validateEvidenceGraphSnapshot, } from './evidenceGraphProjection.js';
const DEFAULT_LIMITS = {
    maxResources: 256,
    maxFacts: 512,
    maxConstraints: 128,
    maxCompositionRules: 128,
    maxCumulativeLimits: 64,
    maxVerdicts: 64,
    maxReceipts: 64,
    maxDiagnostics: 64,
    maxCumulativeRecords: 256,
};
const MAX_LIMITS = {
    maxResources: 1024,
    maxFacts: 2048,
    maxConstraints: 512,
    maxCompositionRules: 512,
    maxCumulativeLimits: 256,
    maxVerdicts: 256,
    maxReceipts: 256,
    maxDiagnostics: 256,
    maxCumulativeRecords: 1024,
};
const ID_RE = /^[a-z][a-z0-9._-]{0,63}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const DECISION_ID_RE = /^decision-[0-9a-f]{64}-[1-9][0-9]*$/;
const MAX_VERDICT_EVIDENCE_REFS = 128;
const MAX_RESOURCE_PROVENANCE_REFS = 256;
const SENSITIVITIES = new Set(['public', 'internal', 'confidential', 'restricted']);
const RESOURCE_KINDS = new Set(['person', 'account', 'document', 'file', 'window', 'service', 'device', 'dataset', 'other']);
const TRUSTS = new Set(['trusted', 'untrusted', 'unknown']);
const EFFECT_KINDS = new Set(['observe', 'read', 'create', 'modify', 'delete', 'execute', 'communicate', 'transfer', 'publish', 'permission-change']);
const CONSTRAINT_KINDS = new Set(['allow', 'deny', 'limit']);
const RULE_DECISIONS = new Set(['deny', 'escalate']);
const RESOURCE_STATUSES = new Set(['active', 'stale', 'invalidated', 'superseded', 'expired']);
const FACT_STATUSES = new Set(['active', 'stale', 'invalidated', 'superseded', 'conflicted', 'expired']);
const EVIDENCE_KINDS = new Set(['observation', 'element', 'text', 'action', 'outcome', 'fact', 'prediction', 'prediction-outcome', 'final-state', 'recovery', 'input-hold-recovery', 'task-state']);
const EVIDENCE_STATUSES = new Set(['active', 'stale', 'invalidated', 'superseded', 'conflicted']);
const EVIDENCE_RELATIONS = new Set(['supports', 'contradicts', 'refines', 'derived-from', 'used', 'causes', 'follows', 'invalidates', 'supersedes', 'same-as', 'observed-in']);
const PREDICATES = new Set(['attribute', 'state', 'authorization', 'risk', 'custom']);
const ACTION_KINDS = new Set([
    'click', 'type', 'scroll', 'hotkey', 'drag', 'inspect', 'ask_vlm', 'zoom_inspect',
    'switch_window', 'recall_skill', 'wait', 'escalate', 'declare', 'hold_key', 'hold_mouse',
    'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit', 'macro', 'mcp_invoke', 'cli_invoke',
]);
const REASON_ORDER = [
    'invalid-state', 'invalid-policy', 'invalid-candidate', 'invalid-action-profile',
    'state-unavailable', 'state-stale', 'session-mismatch', 'surface-mismatch',
    'action-profile-missing', 'action-profile-expired', 'resource-missing', 'resource-stale',
    'scope-denied', 'scope-revision-mismatch', 'sensitivity-denied', 'magnitude-limit',
    'external-denied', 'intent-denied', 'intent-limit', 'intent-not-allowed',
    'provenance-untrusted', 'evidence-missing', 'evidence-stale', 'evidence-conflicted',
    'evidence-invalidated', 'evidence-superseded', 'composition-risk', 'cumulative-limit',
    'irreversibility-review', 'decision-pending', 'invalid-transition', 'capacity-exceeded', 'allowed',
];
const REASON_SET = new Set(REASON_ORDER);
const SENSITIVITY_RANK = { public: 0, internal: 1, confidential: 2, restricted: 3 };
function positiveCount(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
function validSurface(value) {
    return value === null || (typeof value === 'string' && value.length > 0 && value.length <= 256 &&
        value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value));
}
function validSessionId(value) {
    return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
        value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}
function uniqueStrings(value, max, pattern) {
    return Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && pattern.test(item)) &&
        new Set(value).size === value.length;
}
function uniqueValues(value, max, allowed) {
    return Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && allowed.has(item)) &&
        new Set(value).size === value.length;
}
function sortReasons(codes) {
    return [...new Set(codes)].sort((a, b) => REASON_ORDER.indexOf(a) - REASON_ORDER.indexOf(b));
}
function allowedKeys(value, required, optional = []) {
    const allowed = new Set([...required, ...optional]);
    return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.has(key));
}
function validScope(value) {
    if (!isRecord(value) || !exactKeys(value, ['allowedEffects', 'maxSensitivity', 'maxMagnitude', 'allowExternal', 'expiresAt', 'revision']))
        return false;
    return uniqueValues(value.allowedEffects, EFFECT_KINDS.size, EFFECT_KINDS) &&
        typeof value.maxSensitivity === 'string' && SENSITIVITIES.has(value.maxSensitivity) &&
        positiveCount(value.maxMagnitude) && value.maxMagnitude <= 8 && typeof value.allowExternal === 'boolean' &&
        (value.expiresAt === null || safeCount(value.expiresAt)) && validDigest(value.revision);
}
function validResourceInput(value) {
    if (!isRecord(value) || !exactKeys(value, ['id', 'kind', 'sensitivity', 'scope', 'provenanceFactIds', 'status', 'at']))
        return false;
    return typeof value.id === 'string' && ID_RE.test(value.id) &&
        typeof value.kind === 'string' && RESOURCE_KINDS.has(value.kind) &&
        typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity) &&
        validScope(value.scope) && uniqueStrings(value.provenanceFactIds, 16, ID_RE) &&
        typeof value.status === 'string' && RESOURCE_STATUSES.has(value.status) && safeCount(value.at) &&
        (value.scope.expiresAt === null || value.scope.expiresAt > value.at);
}
function validFactInput(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'id', 'resourceIds', 'predicate', 'valueDigest', 'sensitivity', 'trust',
        'observedAt', 'expiresAt', 'evidenceRefs', 'status',
    ]))
        return false;
    return typeof value.id === 'string' && ID_RE.test(value.id) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
        typeof value.predicate === 'string' && PREDICATES.has(value.predicate) &&
        validDigest(value.valueDigest) && typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity) &&
        typeof value.trust === 'string' && TRUSTS.has(value.trust) && safeCount(value.observedAt) &&
        (value.expiresAt === null || (safeCount(value.expiresAt) && value.expiresAt > value.observedAt)) &&
        uniqueStrings(value.evidenceRefs, 16, NODE_ID_RE) && value.evidenceRefs.length >= 1 &&
        typeof value.status === 'string' && FACT_STATUSES.has(value.status);
}
function validConstraintInput(value) {
    if (!isRecord(value) || !allowedKeys(value, [
        'id', 'kind', 'actionKinds', 'resourceIds', 'effectKinds', 'expiresAt', 'evidenceRefs',
    ], ['maxSensitivity', 'maxMagnitude', 'allowExternal']))
        return false;
    if (!(typeof value.id === 'string' && ID_RE.test(value.id) &&
        typeof value.kind === 'string' && CONSTRAINT_KINDS.has(value.kind) &&
        uniqueValues(value.actionKinds, ACTION_KINDS.size, ACTION_KINDS) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
        uniqueValues(value.effectKinds, EFFECT_KINDS.size, EFFECT_KINDS) &&
        (value.expiresAt === null || safeCount(value.expiresAt)) && uniqueStrings(value.evidenceRefs, 16, NODE_ID_RE) &&
        value.evidenceRefs.length >= 1))
        return false;
    if (value.maxSensitivity !== undefined &&
        !(typeof value.maxSensitivity === 'string' && SENSITIVITIES.has(value.maxSensitivity)))
        return false;
    if (value.maxMagnitude !== undefined && !(positiveCount(value.maxMagnitude) && value.maxMagnitude <= 8))
        return false;
    if (value.allowExternal !== undefined && typeof value.allowExternal !== 'boolean')
        return false;
    return true;
}
function validCompositionRuleInput(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'id', 'resourceIds', 'requiredFactIds', 'effectKinds', 'decision', 'reasonCode', 'expiresAt',
    ]))
        return false;
    return typeof value.id === 'string' && ID_RE.test(value.id) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
        uniqueStrings(value.requiredFactIds, 16, ID_RE) && uniqueValues(value.effectKinds, EFFECT_KINDS.size, EFFECT_KINDS) &&
        typeof value.decision === 'string' && RULE_DECISIONS.has(value.decision) &&
        value.reasonCode === 'composition-risk' && (value.expiresAt === null || safeCount(value.expiresAt));
}
function validCumulativeLimitInput(value) {
    if (!isRecord(value) || !exactKeys(value, ['id', 'resourceIds', 'maxMagnitude', 'windowMs', 'decision', 'reasonCode']))
        return false;
    return typeof value.id === 'string' && ID_RE.test(value.id) && uniqueStrings(value.resourceIds, 16, ID_RE) &&
        positiveCount(value.maxMagnitude) && value.maxMagnitude <= 1024 && positiveCount(value.windowMs) && value.windowMs <= 600000 &&
        typeof value.decision === 'string' && RULE_DECISIONS.has(value.decision) && value.reasonCode === 'cumulative-limit';
}
function validPolicyInput(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'version', 'defaultDecision', 'constraints', 'compositionRules', 'cumulativeLimits',
        'requireTrustedProvenance', 'requireIrreversibilityReview', 'maxEvidenceAgeMs', 'maxPendingDecisionMs',
    ]))
        return false;
    return value.version === 1 && (value.defaultDecision === 'allow' || value.defaultDecision === 'deny') &&
        Array.isArray(value.constraints) && value.constraints.length <= MAX_LIMITS.maxConstraints && value.constraints.every(validConstraintInput) &&
        Array.isArray(value.compositionRules) && value.compositionRules.length <= MAX_LIMITS.maxCompositionRules && value.compositionRules.every(validCompositionRuleInput) &&
        Array.isArray(value.cumulativeLimits) && value.cumulativeLimits.length <= MAX_LIMITS.maxCumulativeLimits && value.cumulativeLimits.every(validCumulativeLimitInput) &&
        typeof value.requireTrustedProvenance === 'boolean' && typeof value.requireIrreversibilityReview === 'boolean' &&
        positiveCount(value.maxEvidenceAgeMs) && value.maxEvidenceAgeMs <= 600000 &&
        positiveCount(value.maxPendingDecisionMs) && value.maxPendingDecisionMs <= 600000;
}
function validActionIdentity(value) {
    if (!isRecord(value) || !hasActionFields(value))
        return false;
    return typeof value.kind === 'string' && ACTION_KINDS.has(value.kind) &&
        (value.targetDigest === null || validDigest(value.targetDigest)) &&
        (value.payloadDigest === null || validDigest(value.payloadDigest)) &&
        validSurface(value.surface) && validDigest(value.sessionDigest);
}
function validEffect(value) {
    if (!isRecord(value) || !exactKeys(value, ['resourceId', 'kind', 'magnitude', 'external', 'reversible', 'expectedScopeRevision']))
        return false;
    return typeof value.resourceId === 'string' && ID_RE.test(value.resourceId) &&
        typeof value.kind === 'string' && EFFECT_KINDS.has(value.kind) &&
        positiveCount(value.magnitude) && value.magnitude <= 8 && typeof value.external === 'boolean' &&
        typeof value.reversible === 'boolean' && validDigest(value.expectedScopeRevision);
}
function validProfileInput(value) {
    if (!isRecord(value) || !exactKeys(value, ['action', 'effects', 'evidenceRefs', 'expiresAt']))
        return false;
    return validActionIdentity(value.action) && Array.isArray(value.effects) && value.effects.length >= 1 &&
        value.effects.length <= 32 && value.effects.every(validEffect) && uniqueStrings(value.evidenceRefs, 16, NODE_ID_RE) &&
        safeCount(value.expiresAt);
}
function sameAction(a, b) {
    return a.kind === b.kind && a.targetDigest === b.targetDigest && a.payloadDigest === b.payloadDigest &&
        a.surface === b.surface && a.sessionDigest === b.sessionDigest;
}
function resourceDigestMap(resources) {
    return new Map(resources.map(row => [row.id, row.digest]));
}
function factDigestMap(facts) {
    return new Map(facts.map(row => [row.id, row.digest]));
}
function uniqueDigests(values) {
    return [...new Set(values)].sort(compareText);
}
function validEvidenceRef(value) {
    if (!isRecord(value) || !hasEvidenceRefFields(value))
        return false;
    return typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId) && validDigest(value.nodeDigest) &&
        typeof value.kind === 'string' && EVIDENCE_KINDS.has(value.kind) &&
        typeof value.status === 'string' && EVIDENCE_STATUSES.has(value.status) &&
        (value.relation === null || typeof value.relation === 'string' && EVIDENCE_RELATIONS.has(value.relation)) &&
        safeCount(value.at) && typeof value.expiredAsOf === 'boolean';
}
function evidenceFailure(node, now, maxAgeMs) {
    if (node === undefined)
        return 'evidence-missing';
    if (node.status === 'conflicted')
        return 'evidence-conflicted';
    if (node.status === 'invalidated')
        return 'evidence-invalidated';
    if (node.status === 'superseded')
        return 'evidence-superseded';
    if (node.status === 'stale' || node.expiresAt !== null && node.expiresAt <= now || node.at > now || now - node.at > maxAgeMs)
        return 'evidence-stale';
    return null;
}
function factFailure(fact, now, maxAgeMs) {
    if (fact === undefined)
        return 'evidence-missing';
    if (fact.status === 'conflicted')
        return 'evidence-conflicted';
    if (fact.status === 'invalidated')
        return 'evidence-invalidated';
    if (fact.status === 'superseded')
        return 'evidence-superseded';
    if (fact.status === 'stale' || fact.status === 'expired' || fact.expiresAt !== null && fact.expiresAt <= now ||
        fact.observedAt > now || now - fact.observedAt > maxAgeMs)
        return 'evidence-stale';
    return null;
}
function computeResource(value) {
    return { ...structuredClone(value), digest: digest(value) };
}
function computeFact(value) {
    return { ...structuredClone(value), digest: digest(value) };
}
function computeConstraint(value) {
    return { ...structuredClone(value), digest: digest(value) };
}
function computeCompositionRule(value) {
    return { ...structuredClone(value), digest: digest(value) };
}
function computeCumulativeLimit(value) {
    return { ...structuredClone(value), digest: digest(value) };
}
function computePolicy(value) {
    const constraints = value.constraints.map(computeConstraint);
    const compositionRules = value.compositionRules.map(computeCompositionRule);
    const cumulativeLimits = value.cumulativeLimits.map(computeCumulativeLimit);
    const base = { ...value, constraints, compositionRules, cumulativeLimits };
    return { ...base, digest: digest(base) };
}
export class DecisionStateLedger {
    limits;
    now;
    state = null;
    pending = null;
    verdicts = [];
    receipts = [];
    cumulative = [];
    diagnostics = [];
    nextDecision = 1;
    stats = {
        folds: 0, evaluations: 0, allowed: 0, denied: 0, escalated: 0,
        reservations: 0, dispatched: 0, aborted: 0, expired: 0,
        evictedVerdicts: 0, evictedReceipts: 0, omittedDiagnostics: 0, uncovered: 0,
    };
    constructor(options = {}) {
        this.now = typeof options.now === 'function' ? options.now : Date.now;
        this.limits = {
            maxResources: boundedLimit(options.limits?.maxResources, DEFAULT_LIMITS.maxResources, MAX_LIMITS.maxResources),
            maxFacts: boundedLimit(options.limits?.maxFacts, DEFAULT_LIMITS.maxFacts, MAX_LIMITS.maxFacts),
            maxConstraints: boundedLimit(options.limits?.maxConstraints, DEFAULT_LIMITS.maxConstraints, MAX_LIMITS.maxConstraints),
            maxCompositionRules: boundedLimit(options.limits?.maxCompositionRules, DEFAULT_LIMITS.maxCompositionRules, MAX_LIMITS.maxCompositionRules),
            maxCumulativeLimits: boundedLimit(options.limits?.maxCumulativeLimits, DEFAULT_LIMITS.maxCumulativeLimits, MAX_LIMITS.maxCumulativeLimits),
            maxVerdicts: boundedLimit(options.limits?.maxVerdicts, DEFAULT_LIMITS.maxVerdicts, MAX_LIMITS.maxVerdicts),
            maxReceipts: boundedLimit(options.limits?.maxReceipts, DEFAULT_LIMITS.maxReceipts, MAX_LIMITS.maxReceipts),
            maxDiagnostics: boundedLimit(options.limits?.maxDiagnostics, DEFAULT_LIMITS.maxDiagnostics, MAX_LIMITS.maxDiagnostics),
            maxCumulativeRecords: boundedLimit(options.limits?.maxCumulativeRecords, DEFAULT_LIMITS.maxCumulativeRecords, MAX_LIMITS.maxCumulativeRecords),
        };
    }
    fold(input) {
        try {
            if (!isRecord(input) || !exactKeys(input, ['state', 'evidenceGraph', 'asOf']) || !safeCount(input.asOf) ||
                !isRecord(input.state) || !exactKeys(input.state, ['sessionId', 'surface', 'resources', 'facts', 'policy']) ||
                !validSessionId(input.state.sessionId) || !validSurface(input.state.surface) ||
                !Array.isArray(input.state.resources) || !Array.isArray(input.state.facts) || !validPolicyInput(input.state.policy) ||
                !validateEvidenceGraphSnapshot(input.evidenceGraph))
                return this.rejectFold('invalid-state', input.asOf);
            if (input.state.resources.length > this.limits.maxResources || input.state.facts.length > this.limits.maxFacts ||
                input.state.policy.constraints.length > this.limits.maxConstraints ||
                input.state.policy.compositionRules.length > this.limits.maxCompositionRules ||
                input.state.policy.cumulativeLimits.length > this.limits.maxCumulativeLimits)
                return this.rejectFold('capacity-exceeded', input.asOf);
            if (!input.state.resources.every(validResourceInput) || !input.state.facts.every(validFactInput))
                return this.rejectFold('invalid-state', input.asOf);
            if (this.state !== null && input.asOf < this.state.foldedAt ||
                this.pending !== null && input.asOf < this.pending.verdict.createdAt)
                return this.rejectFold('invalid-state', input.asOf);
            const resources = input.state.resources.map(computeResource);
            const facts = input.state.facts.map(computeFact);
            const policy = computePolicy(input.state.policy);
            const resourceIds = new Set(resources.map(row => row.id));
            const factIds = new Set(facts.map(row => row.id));
            if (resourceIds.size !== resources.length || factIds.size !== facts.length)
                return this.rejectFold('invalid-state', input.asOf);
            if (resources.some(row => row.provenanceFactIds.some(id => !factIds.has(id))) ||
                facts.some(row => row.resourceIds.some(id => !resourceIds.has(id))) ||
                policy.constraints.some(row => row.resourceIds.some(id => !resourceIds.has(id))) ||
                policy.compositionRules.some(row => row.resourceIds.some(id => !resourceIds.has(id)) || row.requiredFactIds.some(id => !factIds.has(id))) ||
                policy.cumulativeLimits.some(row => row.resourceIds.some(id => !resourceIds.has(id))))
                return this.rejectFold('invalid-state', input.asOf);
            const nodeIndex = new Map(input.evidenceGraph.nodes
                .filter(node => node.sessionId === input.state.sessionId && node.surface === input.state.surface)
                .map(node => [node.id, node]));
            for (const refs of [
                ...facts.flatMap(row => row.evidenceRefs),
                ...policy.constraints.flatMap(row => row.evidenceRefs),
            ]) {
                const node = nodeIndex.get(refs);
                if (node === undefined || node.sessionId !== input.state.sessionId || node.surface !== input.state.surface)
                    return this.rejectFold('invalid-state', input.asOf);
            }
            const graphDigest = digest(input.evidenceGraph);
            const stateDigest = digest({
                sessionId: input.state.sessionId,
                surface: input.state.surface,
                resources,
                facts,
                policyDigest: policy.digest,
                evidenceGraphDigest: graphDigest,
            });
            const next = {
                sessionId: input.state.sessionId,
                surface: input.state.surface,
                resources,
                facts,
                policy,
                stateDigest,
                policyDigest: policy.digest,
                foldedAt: input.asOf,
                nodeIndex,
            };
            if (this.state !== null && (this.state.stateDigest !== stateDigest || this.state.policyDigest !== policy.digest)) {
                this.settlePending('expired', input.asOf, null);
            }
            this.state = next;
            this.stats.folds++;
            return this.snapshot();
        }
        catch {
            return this.rejectFold('invalid-state', finiteNumber(isRecord(input) ? input.asOf : 0, this.now()));
        }
    }
    rejectFold(code, at) {
        this.note(code, at);
        return null;
    }
    note(code, at, refs = {}) {
        const row = { code, at, ...refs };
        this.diagnostics.push(row);
        if (this.diagnostics.length > this.limits.maxDiagnostics) {
            this.diagnostics.shift();
            this.stats.omittedDiagnostics++;
        }
    }
    evaluate(candidate) {
        const now = isRecord(candidate) && safeCount(candidate.now) ? candidate.now : this.now();
        const state = this.state;
        if (state === null)
            return this.makeVerdict(null, candidate, now, 'deny', ['state-unavailable'], [], []);
        if (!isRecord(candidate) || !exactKeys(candidate, ['action', 'profile', 'now']) || !safeCount(candidate.now) ||
            !validActionIdentity(candidate.action) || !validProfileInput(candidate.profile)) {
            return this.makeVerdict(state, candidate, now, 'deny', ['invalid-candidate'], [], []);
        }
        if (!sameAction(candidate.action, candidate.profile.action)) {
            return this.makeVerdict(state, candidate, now, 'deny', ['invalid-action-profile'], [], []);
        }
        if (candidate.action.sessionDigest !== textDigest(state.sessionId)) {
            return this.makeVerdict(state, candidate, now, 'deny', ['session-mismatch'], [], []);
        }
        if (candidate.action.surface !== state.surface) {
            return this.makeVerdict(state, candidate, now, 'deny', ['surface-mismatch'], [], []);
        }
        if (candidate.now < state.foldedAt) {
            return this.makeVerdict(state, candidate, now, 'deny', ['state-stale'], [], []);
        }
        this.expire(now);
        if (this.pending !== null)
            return this.makeVerdict(state, candidate, now, 'deny', ['decision-pending'], [], []);
        if (candidate.profile.expiresAt <= now) {
            return this.makeVerdict(state, candidate, now, 'deny', ['action-profile-expired'], [], []);
        }
        const resources = new Map(state.resources.map(row => [row.id, row]));
        const facts = new Map(state.facts.map(row => [row.id, row]));
        const deny = [];
        const escalate = [];
        const evidenceNodeIds = new Set(candidate.profile.evidenceRefs);
        const effectResourceIds = [...new Set(candidate.profile.effects.map(row => row.resourceId))];
        const effectKinds = new Set(candidate.profile.effects.map(row => row.kind));
        let matchedAllow = false;
        for (const effect of candidate.profile.effects) {
            const resource = resources.get(effect.resourceId);
            if (resource === undefined) {
                deny.push('resource-missing');
                continue;
            }
            if (resource.status !== 'active')
                deny.push('resource-stale');
            if (resource.scope.expiresAt !== null && resource.scope.expiresAt <= now)
                deny.push('scope-denied');
            if (resource.scope.revision !== effect.expectedScopeRevision)
                deny.push('scope-revision-mismatch');
            if (!resource.scope.allowedEffects.includes(effect.kind))
                deny.push('scope-denied');
            if (SENSITIVITY_RANK[resource.sensitivity] > SENSITIVITY_RANK[resource.scope.maxSensitivity])
                deny.push('sensitivity-denied');
            if (effect.magnitude > resource.scope.maxMagnitude)
                deny.push('magnitude-limit');
            if (effect.external && !resource.scope.allowExternal)
                deny.push('external-denied');
        }
        for (const constraint of state.policy.constraints) {
            if (!this.constraintMatches(constraint, candidate.action.kind, effectResourceIds, effectKinds))
                continue;
            if (constraint.kind === 'allow')
                matchedAllow = true;
            if (constraint.kind === 'deny')
                deny.push('intent-denied');
            if (constraint.kind === 'limit') {
                const matchedEffects = candidate.profile.effects.filter(effect => constraint.resourceIds.length === 0 || constraint.resourceIds.includes(effect.resourceId));
                const maxSensitivity = matchedEffects.reduce((maximum, effect) => {
                    const resource = resources.get(effect.resourceId);
                    return resource !== undefined && SENSITIVITY_RANK[resource.sensitivity] > SENSITIVITY_RANK[maximum] ? resource.sensitivity : maximum;
                }, 'public');
                const magnitude = matchedEffects.reduce((sum, effect) => sum + effect.magnitude, 0);
                if (constraint.maxSensitivity !== undefined && SENSITIVITY_RANK[maxSensitivity] > SENSITIVITY_RANK[constraint.maxSensitivity])
                    deny.push('intent-limit');
                if (constraint.maxMagnitude !== undefined && magnitude > constraint.maxMagnitude)
                    deny.push('intent-limit');
                if (constraint.allowExternal === false && matchedEffects.some(effect => effect.external))
                    deny.push('intent-limit');
            }
            if (constraint.expiresAt !== null && constraint.expiresAt <= now)
                deny.push('intent-denied');
            for (const ref of constraint.evidenceRefs) {
                evidenceNodeIds.add(ref);
                const failure = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
                if (failure !== null)
                    deny.push(failure);
            }
        }
        if (state.policy.defaultDecision === 'deny' && !matchedAllow)
            deny.push('intent-not-allowed');
        for (const resourceId of effectResourceIds) {
            const resource = resources.get(resourceId);
            if (resource === undefined)
                continue;
            if (state.policy.requireTrustedProvenance && resource.provenanceFactIds.length === 0)
                deny.push('provenance-untrusted');
            for (const factId of resource.provenanceFactIds) {
                const fact = facts.get(factId);
                const failure = factFailure(fact, now, state.policy.maxEvidenceAgeMs);
                if (failure !== null) {
                    deny.push(failure);
                    continue;
                }
                if (state.policy.requireTrustedProvenance && fact?.trust !== 'trusted')
                    deny.push('provenance-untrusted');
                for (const ref of fact?.evidenceRefs ?? []) {
                    evidenceNodeIds.add(ref);
                    const evidenceCode = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
                    if (evidenceCode !== null)
                        deny.push(evidenceCode);
                }
            }
        }
        for (const ref of candidate.profile.evidenceRefs) {
            const failure = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
            if (failure !== null)
                deny.push(failure);
        }
        for (const rule of state.policy.compositionRules) {
            if (rule.expiresAt !== null && rule.expiresAt <= now)
                continue;
            if (!rule.resourceIds.some(id => effectResourceIds.includes(id)) || !rule.effectKinds.some(kind => effectKinds.has(kind)))
                continue;
            let missing = false;
            for (const factId of rule.requiredFactIds) {
                const fact = facts.get(factId);
                const failure = factFailure(fact, now, state.policy.maxEvidenceAgeMs);
                if (failure !== null) {
                    escalate.push(failure);
                    missing = true;
                    continue;
                }
                if (fact?.trust !== 'trusted') {
                    escalate.push('provenance-untrusted');
                    missing = true;
                }
                for (const ref of fact?.evidenceRefs ?? []) {
                    evidenceNodeIds.add(ref);
                    const evidenceCode = evidenceFailure(state.nodeIndex.get(ref), now, state.policy.maxEvidenceAgeMs);
                    if (evidenceCode !== null) {
                        escalate.push(evidenceCode);
                        missing = true;
                    }
                }
            }
            if (!missing)
                (rule.decision === 'deny' ? deny : escalate).push(rule.reasonCode);
        }
        this.pruneCumulative(now);
        for (const limit of state.policy.cumulativeLimits) {
            const candidateMagnitude = candidate.profile.effects
                .filter(effect => limit.resourceIds.includes(effect.resourceId))
                .reduce((sum, effect) => sum + effect.magnitude, 0);
            const existingMagnitude = this.cumulative
                .filter(row => now - row.createdAt <= limit.windowMs)
                .flatMap(row => row.effects)
                .filter(effect => limit.resourceIds.includes(effect.resourceId))
                .reduce((sum, effect) => sum + effect.magnitude, 0);
            if (existingMagnitude + candidateMagnitude > limit.maxMagnitude)
                (limit.decision === 'deny' ? deny : escalate).push(limit.reasonCode);
        }
        if (state.policy.requireIrreversibilityReview && candidate.profile.effects.some(effect => !effect.reversible)) {
            escalate.push('irreversibility-review');
        }
        const status = deny.length > 0 ? 'deny' : escalate.length > 0 ? 'escalate' : 'allow';
        const reasons = status === 'allow' ? ['allowed'] : sortReasons([...deny, ...escalate]);
        const evidenceRefs = this.projectEvidenceRefs(evidenceNodeIds, state, now);
        if (evidenceRefs.length > MAX_VERDICT_EVIDENCE_REFS) {
            const capacityReasons = status === 'allow' ? ['capacity-exceeded'] : sortReasons([...reasons, 'capacity-exceeded']);
            return this.makeVerdict(state, candidate, now, 'deny', capacityReasons, evidenceRefs.slice(0, MAX_VERDICT_EVIDENCE_REFS), candidate.profile.effects);
        }
        if (status === 'allow' && state.policy.cumulativeLimits.length > 0 && this.cumulative.length >= this.limits.maxCumulativeRecords) {
            return this.makeVerdict(state, candidate, now, 'deny', ['capacity-exceeded'], evidenceRefs, []);
        }
        const verdict = this.makeVerdict(state, candidate, now, status, reasons, evidenceRefs, candidate.profile.effects);
        if (status === 'allow') {
            const base = {
                decisionId: verdict.decisionId,
                verdictDigest: verdict.digest,
                lifecycle: 'authorized',
                physicalDispatches: null,
                createdAt: now,
                settledAt: null,
            };
            const receipt = { ...base, digest: digest(base) };
            this.pending = { verdict };
            if (state.policy.cumulativeLimits.length > 0) {
                this.cumulative.push({ decisionId: verdict.decisionId, effects: structuredClone(candidate.profile.effects), createdAt: now, lifecycle: 'authorized' });
            }
            this.stats.reservations++;
            this.storeReceipt(receipt);
        }
        return verdict;
    }
    constraintMatches(constraint, actionKind, resourceIds, effectKinds) {
        return (constraint.actionKinds.length === 0 || constraint.actionKinds.includes(actionKind)) &&
            (constraint.resourceIds.length === 0 || constraint.resourceIds.some(id => resourceIds.includes(id))) &&
            (constraint.effectKinds.length === 0 || constraint.effectKinds.some(kind => effectKinds.has(kind)));
    }
    projectEvidenceRefs(ids, state, asOf = state.foldedAt) {
        const rows = [];
        for (const id of new Set(ids)) {
            const node = state.nodeIndex.get(id);
            if (node !== undefined)
                rows.push(projectEvidenceRef(node, null, asOf));
        }
        return rows.sort((a, b) => compareText(a.nodeId, b.nodeId));
    }
    makeVerdict(state, candidate, now, status, reasons, evidenceRefs, effects) {
        const stateDigest = state?.stateDigest ?? digest({ state: 'unavailable' });
        const policyDigest = state?.policyDigest ?? digest({ policy: 'unavailable' });
        const action = isRecord(candidate) && validActionIdentity(candidate.action) ? candidate.action : null;
        const resourceDigests = state === null ? [] : uniqueDigests(effects.flatMap(effect => {
            const resource = state.resources.find(row => row.id === effect.resourceId);
            return resource === undefined ? [] : [resource.digest];
        }));
        const base = {
            version: 1,
            decisionId: `decision-${stateDigest}-${this.nextDecision++}`,
            status,
            reasonCodes: sortReasons(reasons),
            actionDigest: action === null ? digest({ action: 'invalid' }) : digest(action),
            stateDigest,
            policyDigest,
            resourceDigests,
            evidenceRefs,
            cumulativeMagnitude: effects.reduce((sum, effect) => sum + effect.magnitude, 0),
            createdAt: now,
            expiresAt: now + (state?.policy.maxPendingDecisionMs ?? 0),
        };
        const verdict = { ...base, digest: digest(base) };
        this.stats.evaluations++;
        if (status === 'allow')
            this.stats.allowed++;
        else if (status === 'deny')
            this.stats.denied++;
        else
            this.stats.escalated++;
        this.storeVerdict(verdict);
        if (status !== 'allow')
            this.note(reasons[0] ?? 'invalid-candidate', now, { decisionId: verdict.decisionId });
        return verdict;
    }
    storeVerdict(verdict) {
        this.verdicts.push(verdict);
        while (this.verdicts.length > this.limits.maxVerdicts) {
            const index = this.verdicts.findIndex(row => row.decisionId !== this.pending?.verdict.decisionId);
            if (index < 0)
                break;
            const [evicted] = this.verdicts.splice(index, 1);
            this.stats.evictedVerdicts++;
            const receiptIndex = this.receipts.findIndex(row => row.verdictDigest === evicted?.digest);
            if (receiptIndex >= 0) {
                this.receipts.splice(receiptIndex, 1);
                this.stats.evictedReceipts++;
            }
        }
    }
    storeReceipt(receipt) {
        this.receipts.push(receipt);
        while (this.receipts.length > this.limits.maxReceipts) {
            const index = this.receipts.findIndex(row => row.decisionId !== this.pending?.verdict.decisionId);
            if (index < 0)
                break;
            this.receipts.splice(index, 1);
            this.stats.evictedReceipts++;
        }
    }
    recordDispatched(input) {
        try {
            if (!isRecord(input) || !exactKeys(input, ['decisionId', 'physicalDispatches', 'at']) ||
                typeof input.decisionId !== 'string' || !DECISION_ID_RE.test(input.decisionId) ||
                !(input.physicalDispatches === null || safeCount(input.physicalDispatches)) || !safeCount(input.at))
                return null;
            const receipt = this.receipts.find(row => row.decisionId === input.decisionId);
            if (receipt === undefined)
                return null;
            if (input.at < receipt.createdAt) {
                this.note('invalid-transition', input.at, { decisionId: input.decisionId });
                return null;
            }
            if (receipt.lifecycle === 'dispatched' && (input.physicalDispatches ?? 0) > 0)
                return structuredClone(receipt);
            if (receipt.lifecycle === 'dispatch-unknown' && input.physicalDispatches === null)
                return structuredClone(receipt);
            if (receipt.lifecycle === 'aborted' && input.physicalDispatches === 0)
                return structuredClone(receipt);
            if (this.pending?.verdict.decisionId !== input.decisionId) {
                this.note('invalid-transition', input.at, { decisionId: input.decisionId });
                return null;
            }
            return this.settlePending(input.physicalDispatches === 0 ? 'aborted' : input.physicalDispatches === null ? 'dispatch-unknown' : 'dispatched', input.at, input.physicalDispatches);
        }
        catch {
            return null;
        }
    }
    abort(input) {
        try {
            if (!isRecord(input) || !exactKeys(input, ['decisionId', 'at']) ||
                typeof input.decisionId !== 'string' || !DECISION_ID_RE.test(input.decisionId) || !safeCount(input.at))
                return null;
            const receipt = this.receipts.find(row => row.decisionId === input.decisionId);
            if (receipt?.lifecycle === 'aborted')
                return structuredClone(receipt);
            if (receipt !== undefined && input.at < receipt.createdAt) {
                this.note('invalid-transition', input.at, { decisionId: input.decisionId });
                return null;
            }
            if (this.pending?.verdict.decisionId !== input.decisionId) {
                this.note('invalid-transition', input.at, { decisionId: input.decisionId });
                return null;
            }
            return this.settlePending('aborted', input.at, 0);
        }
        catch {
            return null;
        }
    }
    expire(at) {
        if (!safeCount(at) || this.pending === null || at < this.pending.verdict.expiresAt)
            return null;
        return this.settlePending('expired', at, null);
    }
    settlePending(lifecycle, at, physicalDispatches) {
        const pending = this.pending;
        if (pending === null)
            return null;
        const index = this.receipts.findIndex(row => row.decisionId === pending.verdict.decisionId);
        if (index < 0)
            return null;
        const previous = this.receipts[index];
        if (at < previous.createdAt)
            return null;
        const base = {
            decisionId: previous.decisionId,
            verdictDigest: previous.verdictDigest,
            lifecycle,
            physicalDispatches,
            createdAt: previous.createdAt,
            settledAt: at,
        };
        const receipt = { ...base, digest: digest(base) };
        this.receipts[index] = receipt;
        this.pending = null;
        const cumulative = this.cumulative.find(row => row.decisionId === receipt.decisionId);
        if (cumulative !== undefined) {
            if (lifecycle === 'aborted')
                this.cumulative = this.cumulative.filter(row => row !== cumulative);
            else
                cumulative.lifecycle = lifecycle;
        }
        if (lifecycle === 'dispatched')
            this.stats.dispatched++;
        else if (lifecycle === 'aborted')
            this.stats.aborted++;
        else if (lifecycle === 'expired')
            this.stats.expired++;
        return structuredClone(receipt);
    }
    pruneCumulative(now) {
        if (this.state === null)
            return;
        const maxWindow = this.state.policy.cumulativeLimits.reduce((maximum, row) => Math.max(maximum, row.windowMs), 0);
        if (maxWindow === 0) {
            this.cumulative = [];
            return;
        }
        this.cumulative = this.cumulative.filter(row => row.decisionId === this.pending?.verdict.decisionId || now - row.createdAt <= maxWindow);
    }
    recordUncovered() {
        this.stats.uncovered++;
    }
    summary() {
        if (this.state === null)
            return null;
        return {
            stateDigest: this.state.stateDigest,
            policyDigest: this.state.policyDigest,
            resources: this.state.resources.length,
            facts: this.state.facts.length,
            constraints: this.state.policy.constraints.length,
            staleFacts: this.state.facts.filter(row => row.status !== 'active').length,
            allowed: this.stats.allowed,
            denied: this.stats.denied,
            escalated: this.stats.escalated,
            pendingDecision: this.pending !== null,
            lastReasonCodes: this.verdicts.length > 0 ? [...this.verdicts[this.verdicts.length - 1].reasonCodes] : [],
        };
    }
    snapshot() {
        const state = this.state;
        if (state === null)
            return null;
        const resourceDigests = resourceDigestMap(state.resources);
        const factDigests = factDigestMap(state.facts);
        const resources = [...state.resources].sort((a, b) => compareText(a.digest, b.digest)).map(resource => {
            const provenanceFactDigests = uniqueDigests(resource.provenanceFactIds.map(id => factDigests.get(id) ?? '').filter(Boolean));
            const provenanceIds = new Set();
            for (const factId of resource.provenanceFactIds) {
                for (const ref of state.facts.find(row => row.id === factId)?.evidenceRefs ?? [])
                    provenanceIds.add(ref);
            }
            return {
                idDigest: textDigest(resource.id),
                kind: resource.kind,
                sensitivity: resource.sensitivity,
                scopeDigest: digest(resource.scope),
                status: resource.status,
                at: resource.at,
                expiresAt: resource.scope.expiresAt,
                provenanceFactDigests,
                provenance: this.projectEvidenceRefs(provenanceIds, state),
            };
        });
        const facts = [...state.facts].sort((a, b) => compareText(a.digest, b.digest)).map(fact => ({
            idDigest: textDigest(fact.id),
            resourceDigests: uniqueDigests(fact.resourceIds.map(id => resourceDigests.get(id) ?? '').filter(Boolean)),
            predicate: fact.predicate,
            valueDigest: fact.valueDigest,
            sensitivity: fact.sensitivity,
            trust: fact.trust,
            observedAt: fact.observedAt,
            expiresAt: fact.expiresAt,
            status: fact.status,
            evidenceRefs: this.projectEvidenceRefs(fact.evidenceRefs, state),
        }));
        const constraints = [...state.policy.constraints].sort((a, b) => compareText(a.digest, b.digest)).map(constraint => ({
            idDigest: textDigest(constraint.id),
            kind: constraint.kind,
            actionKinds: [...constraint.actionKinds].sort(compareText),
            resourceDigests: uniqueDigests(constraint.resourceIds.map(id => resourceDigests.get(id) ?? '').filter(Boolean)),
            effectKinds: [...constraint.effectKinds].sort(compareText),
            maxSensitivity: constraint.maxSensitivity ?? null,
            maxMagnitude: constraint.maxMagnitude ?? null,
            allowExternal: constraint.allowExternal ?? null,
            expiresAt: constraint.expiresAt,
            evidenceRefs: this.projectEvidenceRefs(constraint.evidenceRefs, state),
        }));
        const base = {
            version: 1,
            secretSafe: true,
            authority: 'observation-and-enforcement-only',
            sessionDigest: textDigest(state.sessionId),
            surfaceDigest: state.surface === null ? null : textDigest(state.surface),
            stateDigest: state.stateDigest,
            policyDigest: state.policyDigest,
            foldedAt: state.foldedAt,
            policy: {
                defaultDecision: state.policy.defaultDecision,
                requireTrustedProvenance: state.policy.requireTrustedProvenance,
                requireIrreversibilityReview: state.policy.requireIrreversibilityReview,
                maxEvidenceAgeMs: state.policy.maxEvidenceAgeMs,
                maxPendingDecisionMs: state.policy.maxPendingDecisionMs,
                compositionRuleDigests: state.policy.compositionRules.map(row => row.digest).sort(compareText),
                cumulativeLimitDigests: state.policy.cumulativeLimits.map(row => row.digest).sort(compareText),
            },
            resources,
            facts,
            constraints,
            recentVerdicts: structuredClone(this.verdicts),
            recentReceipts: structuredClone(this.receipts),
            summary: this.summary(),
            diagnostics: structuredClone(this.diagnostics),
            stats: { ...this.stats },
        };
        return { ...base, digest: digest(base) };
    }
    reset() {
        this.state = null;
        this.pending = null;
        this.verdicts = [];
        this.receipts = [];
        this.cumulative = [];
        this.diagnostics = [];
        this.nextDecision = 1;
        this.stats = {
            folds: 0, evaluations: 0, allowed: 0, denied: 0, escalated: 0,
            reservations: 0, dispatched: 0, aborted: 0, expired: 0,
            evictedVerdicts: 0, evictedReceipts: 0, omittedDiagnostics: 0, uncovered: 0,
        };
    }
}
function validDigestList(value, max) {
    return Array.isArray(value) && value.length <= max && value.every(validDigest) && new Set(value).size === value.length &&
        JSON.stringify(value) === JSON.stringify([...value].sort(compareText));
}
function validVerdict(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'version', 'decisionId', 'status', 'reasonCodes', 'actionDigest', 'stateDigest', 'policyDigest',
        'resourceDigests', 'evidenceRefs', 'cumulativeMagnitude', 'createdAt', 'expiresAt', 'digest',
    ]))
        return false;
    if (value.version !== 1 || typeof value.decisionId !== 'string' || !DECISION_ID_RE.test(value.decisionId) ||
        !['allow', 'deny', 'escalate'].includes(String(value.status)) || !Array.isArray(value.reasonCodes) ||
        value.reasonCodes.length === 0 || value.reasonCodes.length > REASON_ORDER.length ||
        !value.reasonCodes.every(code => typeof code === 'string' && REASON_SET.has(code)) ||
        new Set(value.reasonCodes).size !== value.reasonCodes.length || !validDigest(value.actionDigest) ||
        !validDigest(value.stateDigest) || !validDigest(value.policyDigest) || !validDigestList(value.resourceDigests, 32) ||
        !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > MAX_VERDICT_EVIDENCE_REFS || !value.evidenceRefs.every(validEvidenceRef) ||
        !safeCount(value.cumulativeMagnitude) || !safeCount(value.createdAt) || !safeCount(value.expiresAt) ||
        value.expiresAt < value.createdAt || !validDigest(value.digest))
        return false;
    const reasons = value.reasonCodes;
    if (JSON.stringify(reasons) !== JSON.stringify(sortReasons(reasons)))
        return false;
    if (!value.decisionId.startsWith(`decision-${value.stateDigest}-`))
        return false;
    if (value.status === 'allow' && (reasons.length !== 1 || reasons[0] !== 'allowed' || value.cumulativeMagnitude < 1))
        return false;
    if (value.status !== 'allow' && reasons.includes('allowed'))
        return false;
    const evidenceNodeIds = value.evidenceRefs.map(row => row.nodeId);
    if (new Set(evidenceNodeIds).size !== evidenceNodeIds.length ||
        JSON.stringify(evidenceNodeIds) !== JSON.stringify([...evidenceNodeIds].sort(compareText)))
        return false;
    const { digest: _digest, ...base } = value;
    return digest(base) === value.digest;
}
function validReceipt(value) {
    if (!isRecord(value) || !exactKeys(value, ['decisionId', 'verdictDigest', 'lifecycle', 'physicalDispatches', 'createdAt', 'settledAt', 'digest']))
        return false;
    if (typeof value.decisionId !== 'string' || !DECISION_ID_RE.test(value.decisionId) || !validDigest(value.verdictDigest) ||
        !['authorized', 'dispatched', 'dispatch-unknown', 'aborted', 'expired'].includes(String(value.lifecycle)) ||
        !(value.physicalDispatches === null || safeCount(value.physicalDispatches)) || !safeCount(value.createdAt) ||
        !(value.settledAt === null || safeCount(value.settledAt)) || !validDigest(value.digest))
        return false;
    if (value.lifecycle === 'authorized' && (value.physicalDispatches !== null || value.settledAt !== null))
        return false;
    if (value.lifecycle === 'dispatched' && (!(typeof value.physicalDispatches === 'number' && value.physicalDispatches > 0) || value.settledAt === null))
        return false;
    if (value.lifecycle === 'dispatch-unknown' && (value.physicalDispatches !== null || value.settledAt === null))
        return false;
    if (value.lifecycle === 'aborted' && (value.physicalDispatches !== 0 || value.settledAt === null))
        return false;
    if (value.lifecycle === 'expired' && (value.physicalDispatches !== null || value.settledAt === null))
        return false;
    if (value.settledAt !== null && value.settledAt < value.createdAt)
        return false;
    const { digest: _digest, ...base } = value;
    return digest(base) === value.digest;
}
function validDiagnostic(value) {
    if (!isRecord(value) || !allowedKeys(value, ['code', 'at'], ['decisionId', 'resourceDigest', 'factDigest', 'constraintDigest']) ||
        typeof value.code !== 'string' || !REASON_SET.has(value.code) || !safeCount(value.at))
        return false;
    if (value.decisionId !== undefined && (typeof value.decisionId !== 'string' || !DECISION_ID_RE.test(value.decisionId)))
        return false;
    for (const key of ['resourceDigest', 'factDigest', 'constraintDigest']) {
        if (value[key] !== undefined && !validDigest(value[key]))
            return false;
    }
    return true;
}
function validSnapshotResource(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'idDigest', 'kind', 'sensitivity', 'scopeDigest', 'status', 'at', 'expiresAt', 'provenanceFactDigests', 'provenance',
    ]))
        return false;
    return validDigest(value.idDigest) && typeof value.kind === 'string' && RESOURCE_KINDS.has(value.kind) &&
        typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity) && validDigest(value.scopeDigest) &&
        typeof value.status === 'string' && RESOURCE_STATUSES.has(value.status) && safeCount(value.at) &&
        (value.expiresAt === null || safeCount(value.expiresAt) && value.expiresAt > value.at) && validDigestList(value.provenanceFactDigests, 16) &&
        Array.isArray(value.provenance) && value.provenance.length <= MAX_RESOURCE_PROVENANCE_REFS && value.provenance.every(validEvidenceRef);
}
function validSnapshotFact(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'idDigest', 'resourceDigests', 'predicate', 'valueDigest', 'sensitivity', 'trust', 'observedAt', 'expiresAt', 'status', 'evidenceRefs',
    ]))
        return false;
    return validDigest(value.idDigest) && validDigestList(value.resourceDigests, 16) &&
        typeof value.predicate === 'string' && PREDICATES.has(value.predicate) && validDigest(value.valueDigest) &&
        typeof value.sensitivity === 'string' && SENSITIVITIES.has(value.sensitivity) &&
        typeof value.trust === 'string' && TRUSTS.has(value.trust) && safeCount(value.observedAt) &&
        (value.expiresAt === null || safeCount(value.expiresAt) && value.expiresAt > value.observedAt) &&
        typeof value.status === 'string' && FACT_STATUSES.has(value.status) &&
        Array.isArray(value.evidenceRefs) && value.evidenceRefs.length >= 1 && value.evidenceRefs.length <= 128 && value.evidenceRefs.every(validEvidenceRef);
}
function validSnapshotConstraint(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'idDigest', 'kind', 'actionKinds', 'resourceDigests', 'effectKinds', 'maxSensitivity', 'maxMagnitude', 'allowExternal', 'expiresAt', 'evidenceRefs',
    ]))
        return false;
    return validDigest(value.idDigest) && typeof value.kind === 'string' && CONSTRAINT_KINDS.has(value.kind) &&
        uniqueValues(value.actionKinds, ACTION_KINDS.size, ACTION_KINDS) && validDigestList(value.resourceDigests, 16) &&
        uniqueValues(value.effectKinds, EFFECT_KINDS.size, EFFECT_KINDS) &&
        (value.maxSensitivity === null || (typeof value.maxSensitivity === 'string' && SENSITIVITIES.has(value.maxSensitivity))) &&
        (value.maxMagnitude === null || (positiveCount(value.maxMagnitude) && value.maxMagnitude <= 8)) &&
        (value.allowExternal === null || typeof value.allowExternal === 'boolean') &&
        (value.expiresAt === null || safeCount(value.expiresAt)) && Array.isArray(value.evidenceRefs) && value.evidenceRefs.length >= 1 &&
        value.evidenceRefs.length <= 128 && value.evidenceRefs.every(validEvidenceRef);
}
function validStats(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'folds', 'evaluations', 'allowed', 'denied', 'escalated', 'reservations', 'dispatched', 'aborted', 'expired',
        'evictedVerdicts', 'evictedReceipts', 'omittedDiagnostics', 'uncovered',
    ]))
        return false;
    return Object.values(value).every(safeCount) && safeCount(value.allowed) && safeCount(value.denied) && safeCount(value.escalated) &&
        safeCount(value.dispatched) && safeCount(value.aborted) && safeCount(value.expired) &&
        value.evaluations === value.allowed + value.denied + value.escalated && value.reservations === value.allowed &&
        value.dispatched + value.aborted + value.expired <= value.reservations;
}
export function verifyDecisionStateSnapshot(value) {
    try {
        if (!isRecord(value) || !exactKeys(value, [
            'version', 'secretSafe', 'authority', 'sessionDigest', 'surfaceDigest', 'stateDigest', 'policyDigest', 'foldedAt',
            'policy', 'resources', 'facts', 'constraints', 'recentVerdicts', 'recentReceipts', 'summary', 'diagnostics', 'stats', 'digest',
        ]))
            return false;
        if (value.version !== 1 || value.secretSafe !== true || value.authority !== 'observation-and-enforcement-only' ||
            !validDigest(value.sessionDigest) || !(value.surfaceDigest === null || validDigest(value.surfaceDigest)) ||
            !validDigest(value.stateDigest) || !validDigest(value.policyDigest) || !safeCount(value.foldedAt) || !validDigest(value.digest))
            return false;
        if (!isRecord(value.policy) || !exactKeys(value.policy, [
            'defaultDecision', 'requireTrustedProvenance', 'requireIrreversibilityReview', 'maxEvidenceAgeMs', 'maxPendingDecisionMs',
            'compositionRuleDigests', 'cumulativeLimitDigests',
        ]))
            return false;
        if (!(value.policy.defaultDecision === 'allow' || value.policy.defaultDecision === 'deny') ||
            typeof value.policy.requireTrustedProvenance !== 'boolean' || typeof value.policy.requireIrreversibilityReview !== 'boolean' ||
            !positiveCount(value.policy.maxEvidenceAgeMs) || value.policy.maxEvidenceAgeMs > 600000 ||
            !positiveCount(value.policy.maxPendingDecisionMs) || value.policy.maxPendingDecisionMs > 600000 ||
            !validDigestList(value.policy.compositionRuleDigests, MAX_LIMITS.maxCompositionRules) ||
            !validDigestList(value.policy.cumulativeLimitDigests, MAX_LIMITS.maxCumulativeLimits))
            return false;
        if (!Array.isArray(value.resources) || value.resources.length > MAX_LIMITS.maxResources || !value.resources.every(validSnapshotResource) ||
            !Array.isArray(value.facts) || value.facts.length > MAX_LIMITS.maxFacts || !value.facts.every(validSnapshotFact) ||
            !Array.isArray(value.constraints) || value.constraints.length > MAX_LIMITS.maxConstraints || !value.constraints.every(validSnapshotConstraint) ||
            !Array.isArray(value.recentVerdicts) || value.recentVerdicts.length > MAX_LIMITS.maxVerdicts || !value.recentVerdicts.every(validVerdict) ||
            !Array.isArray(value.recentReceipts) || value.recentReceipts.length > MAX_LIMITS.maxReceipts || !value.recentReceipts.every(validReceipt) ||
            !Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_LIMITS.maxDiagnostics || !value.diagnostics.every(validDiagnostic) ||
            !validStats(value.stats))
            return false;
        const verdictByDigest = new Map(value.recentVerdicts.map(row => [row.digest, row]));
        if (new Set(value.recentVerdicts.map(row => row.decisionId)).size !== value.recentVerdicts.length ||
            new Set(value.recentReceipts.map(row => row.decisionId)).size !== value.recentReceipts.length ||
            new Set(value.resources.map(row => row.idDigest)).size !== value.resources.length ||
            new Set(value.facts.map(row => row.idDigest)).size !== value.facts.length ||
            new Set(value.constraints.map(row => row.idDigest)).size !== value.constraints.length)
            return false;
        if (value.recentReceipts.some(row => {
            const verdict = verdictByDigest.get(row.verdictDigest);
            return verdict === undefined || verdict.decisionId !== row.decisionId || verdict.status !== 'allow' || verdict.createdAt !== row.createdAt;
        }))
            return false;
        const authorized = value.recentReceipts.filter(row => row.lifecycle === 'authorized');
        if (authorized.length > 1 || value.stats.folds < 1)
            return false;
        if (!isRecord(value.summary) || !exactKeys(value.summary, [
            'stateDigest', 'policyDigest', 'resources', 'facts', 'constraints', 'staleFacts', 'allowed', 'denied', 'escalated', 'pendingDecision', 'lastReasonCodes',
        ]))
            return false;
        if (value.summary.stateDigest !== value.stateDigest || value.summary.policyDigest !== value.policyDigest ||
            value.summary.resources !== value.resources.length || value.summary.facts !== value.facts.length ||
            value.summary.constraints !== value.constraints.length || value.summary.staleFacts !== value.facts.filter(row => row.status !== 'active').length ||
            value.summary.allowed !== value.stats.allowed || value.summary.denied !== value.stats.denied || value.summary.escalated !== value.stats.escalated ||
            value.summary.pendingDecision !== (authorized.length === 1) || !Array.isArray(value.summary.lastReasonCodes) ||
            !value.summary.lastReasonCodes.every(code => typeof code === 'string' && REASON_SET.has(code)))
            return false;
        const lastVerdict = value.recentVerdicts[value.recentVerdicts.length - 1];
        if (lastVerdict === undefined && value.summary.lastReasonCodes.length !== 0)
            return false;
        if (lastVerdict !== undefined && JSON.stringify(value.summary.lastReasonCodes) !== JSON.stringify(lastVerdict.reasonCodes))
            return false;
        const { digest: _digest, ...base } = value;
        return digest(base) === value.digest;
    }
    catch {
        return false;
    }
}
