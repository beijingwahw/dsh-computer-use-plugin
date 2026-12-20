// Evidence-Bound Continuation Carriers: deterministic, secret-safe long-horizon context.
// Observation/planning sidecar only; never executes actions or declares success.
import { canonicalDigest as digest } from '../contentDigest.js';
import { finiteOr as finiteNumber, positiveLimit as boundedLimit, safeCount } from '../dialects/numbers.js';
import { exactKeys, isRecord } from '../dialects/recordShape.js';
import { compareText } from '../dialects/textOrder.js';
import { hasEvidenceRefFields } from '../evidenceFields.js';
import { projectEvidenceRef, validateEvidenceGraphSnapshot, } from './evidenceGraphProjection.js';
import { TaskStateLedger } from './taskState.js';
import { verifyBehaviorNarrative } from './behaviorNarrative.js';
const DEFAULT_LIMITS = { maxCarriers: 256, maxEvidenceRefs: 16, maxExecutionConstraints: 64, maxLiveTail: 32 };
const MAX_LIMITS = { maxCarriers: 1024, maxEvidenceRefs: 64, maxExecutionConstraints: 256, maxLiveTail: 128 };
const DIGEST_RE = /^[0-9a-f]{64}$/;
const NODE_ID_RE = /^ev:[1-9]\d*$/;
const CARRIER_ID_RE = /^(?:(?:criterion|action):[0-9]+|(?:constraint|checkpoint|fact):[1-9]\d*)$/;
const EVIDENCE_KINDS = new Set(['observation', 'element', 'text', 'action', 'outcome', 'fact', 'prediction', 'prediction-outcome', 'final-state', 'recovery', 'input-hold-recovery', 'task-state']);
const EVIDENCE_STATUSES = new Set(['active', 'stale', 'invalidated', 'superseded', 'conflicted']);
const CARRIER_STATUSES = new Set(['unverified', 'met', 'violated', 'active', 'stale', 'invalidated', 'superseded', 'conflicted', 'progress', 'no_effect', 'regress', 'error', 'pending', 'pass', 'fail']);
const ACTION_KINDS = new Set(['click', 'type', 'scroll', 'hotkey', 'drag', 'inspect', 'ask_vlm', 'zoom_inspect', 'switch_window', 'recall_skill', 'mcp_invoke', 'cli_invoke', 'wait', 'escalate', 'declare', 'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit']);
const OUTCOMES = new Set(['progress', 'no_effect', 'regress', 'error']);
const RISK_TIERS = new Set(['benign', 'sensitive', 'destructive', 'unknown']);
const PHASES = new Set(['planning', 'acting', 'verifying', 'blocked', 'achieved', 'failed', 'aborted']);
const EVENT_TYPES = new Set(['begin', 'sync', 'invalidate-derived', 'semantic-update', 'step', 'final-state', 'resume']);
const EFFECTS = new Set(['observed-change', 'reported-progress-no-frame-change', 'reported-progress-unverified', 'no-change', 'regression', 'error', 'dispatch-unverified']);
function nullableDigestValue(value) {
    return value === null || (typeof value === 'string' && DIGEST_RE.test(value));
}
function textDigest(value) {
    return digest(value);
}
function nullableDigest(value) {
    return value === null ? null : textDigest(value);
}
function surfaceKey(surface) {
    return surface !== null && surface.trim() !== '' ? surface.trim() : 'main';
}
function validTaskState(value) {
    if (!isRecord(value))
        return false;
    const arrays = [value.criteria, value.constraints, value.checkpoints, value.facts, value.recentActions, value.recentEvents];
    if (arrays.some(item => !Array.isArray(item) || item.length > 4096))
        return false;
    const ledger = new TaskStateLedger({
        now: () => 0,
        maxCriteria: Math.max(1, value.criteria.length),
        maxConstraints: Math.max(1, value.constraints.length),
        maxCheckpoints: Math.max(1, value.checkpoints.length),
        maxFacts: Math.max(1, value.facts.length),
        maxActions: Math.max(1, value.recentActions.length),
        maxEvents: Math.max(1, value.recentEvents.length),
    });
    if (!ledger.importSnapshot(value).ok)
        return false;
    const task = value;
    return PHASES.has(task.phase) && (task.finalStatus === null || ['pass', 'fail', 'unavailable', 'error'].includes(task.finalStatus)) &&
        task.recentActions.every(row => ACTION_KINDS.has(row.kind) && OUTCOMES.has(row.outcome) && RISK_TIERS.has(row.riskTier)) &&
        task.recentEvents.every(row => EVENT_TYPES.has(row.type));
}
function validAudit(value) {
    if (!isRecord(value) || value.version !== 1 || typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest) ||
        value.statusScope !== 'snapshot-status-not-historical' || value.secretSafe !== true || !isRecord(value.counts) ||
        !Array.isArray(value.diagnostics) || value.diagnostics.length > 256 ||
        !Array.isArray(value.recentEvents) || !Array.isArray(value.chains))
        return false;
    return Object.values(value.counts).every(count => safeCount(count));
}
function validNarrative(value) {
    try {
        if (!verifyBehaviorNarrative(value))
            return false;
        return PHASES.has(value.phase) &&
            value.actions.every(row => ACTION_KINDS.has(row.kind) && OUTCOMES.has(row.outcome) && EFFECTS.has(row.effect) && RISK_TIERS.has(row.riskTier)) &&
            value.failures.every(row => ACTION_KINDS.has(row.kind) && OUTCOMES.has(row.outcome) && EFFECTS.has(row.effect)) &&
            value.actionCounts.every(row => ACTION_KINDS.has(row.kind) && OUTCOMES.has(row.outcome)) &&
            value.finalState.checkpoints.every(row => ['pending', 'pass', 'fail', 'error'].includes(row.status));
    }
    catch {
        return false;
    }
}
function validateInput(input, now) {
    if (!input || typeof input !== 'object')
        return null;
    if (!validTaskState(input.taskState) || !validateEvidenceGraphSnapshot(input.evidenceGraph))
        return null;
    if (input.evidenceAudit != null && !validAudit(input.evidenceAudit))
        return null;
    if (input.behaviorNarrative != null && !validNarrative(input.behaviorNarrative))
        return null;
    const asOf = typeof input.asOf === 'number' && Number.isFinite(input.asOf) && input.asOf >= 0
        ? input.asOf
        : finiteNumber(input.taskState.updatedAt, now);
    return {
        taskState: input.taskState,
        evidenceGraph: input.evidenceGraph,
        evidenceAudit: input.evidenceAudit ?? null,
        behaviorNarrative: input.behaviorNarrative ?? null,
        asOf,
    };
}
function evidenceKey(sessionId, surface, subject) {
    return JSON.stringify([sessionId, surface, subject]);
}
function buildEvidenceIndex(graph) {
    const nodes = new Map();
    const subjects = new Map();
    const incoming = new Map();
    const outgoing = new Map();
    for (const node of graph.nodes) {
        nodes.set(node.id, node);
        const key = evidenceKey(node.sessionId, node.surface, node.subject);
        const bucket = subjects.get(key) ?? [];
        bucket.push(node);
        subjects.set(key, bucket);
    }
    for (const bucket of subjects.values()) {
        bucket.sort((a, b) => a.at - b.at || compareText(a.id, b.id));
    }
    for (const edge of graph.edges) {
        const from = outgoing.get(edge.from) ?? [];
        from.push(edge);
        outgoing.set(edge.from, from);
        const to = incoming.get(edge.to) ?? [];
        to.push(edge);
        incoming.set(edge.to, to);
    }
    for (const bucket of outgoing.values())
        bucket.sort((a, b) => a.at - b.at || compareText(a.id, b.id));
    for (const bucket of incoming.values())
        bucket.sort((a, b) => a.at - b.at || compareText(a.id, b.id));
    return { nodes, subjects, incoming, outgoing };
}
function latestSubjectNode(index, sessionId, surface, subject) {
    const bucket = index.subjects.get(evidenceKey(sessionId, surface, subject));
    return bucket && bucket.length > 0 ? bucket[bucket.length - 1] : null;
}
function compareEvidenceRefs(a, b) {
    return compareText(a.nodeId, b.nodeId) || compareText(a.relation ?? '', b.relation ?? '') || a.at - b.at;
}
function deriveEvidenceStatus(refs, omitted, directMissing, explicitMissing) {
    if (refs.length === 0)
        return 'missing';
    if (refs.some(ref => ref.status === 'invalidated'))
        return 'invalidated';
    if (refs.some(ref => ref.status === 'conflicted'))
        return 'conflicted';
    if (refs.some(ref => ref.status === 'superseded'))
        return 'superseded';
    if (refs.some(ref => ref.expiredAsOf))
        return 'expired';
    if (refs.some(ref => ref.status === 'stale'))
        return 'stale';
    if (omitted > 0 || directMissing || explicitMissing > 0)
        return 'partial';
    return 'bound';
}
function carrierCandidates(task) {
    const sessionId = task.sessionId.trim().slice(0, 128) || '_anon';
    const surface = typeof task.surface === 'string' && task.surface.trim() !== '' ? task.surface.trim().slice(0, 256) : null;
    const scope = surfaceKey(surface);
    const out = [];
    for (const row of task.criteria) {
        out.push({
            id: `criterion:${row.index}`,
            kind: 'criterion',
            status: row.status,
            at: row.updatedAt,
            text: row.text,
            subject: `task-criterion:${sessionId}:${scope}:${row.index}`,
            explicitRefs: row.evidenceRefs,
        });
    }
    for (const row of task.constraints) {
        out.push({
            id: row.id,
            kind: 'constraint',
            status: row.status,
            at: row.at,
            text: row.text,
            subject: `task-constraint:${sessionId}:${scope}:${row.id}`,
            explicitRefs: [],
        });
    }
    for (const row of task.facts) {
        out.push({
            id: row.id,
            kind: 'fact',
            status: row.status,
            at: row.at,
            text: JSON.stringify([row.subject, row.claim]),
            subject: `task-fact:${sessionId}:${scope}:${row.id}`,
            explicitRefs: [row.evidenceRef],
        });
    }
    for (const row of task.recentActions) {
        out.push({
            id: `action:${row.seq}`,
            kind: 'action',
            status: row.outcome,
            at: row.at,
            text: row.targetLabel,
            subject: `task-action:${sessionId}:${scope}:${row.seq}`,
            explicitRefs: [],
        });
    }
    for (const row of task.checkpoints) {
        out.push({
            id: row.id,
            kind: 'checkpoint',
            status: row.status,
            at: row.at,
            text: row.kind,
            subject: `task-checkpoint:${sessionId}:${scope}:${row.id}`,
            explicitRefs: [],
            checkpointCriterion: row.index,
        });
    }
    return out;
}
function validCandidateStatus(kind, status) {
    if (kind === 'criterion')
        return status === 'unverified' || status === 'met' || status === 'violated';
    if (kind === 'constraint' || kind === 'fact')
        return status === 'active' || status === 'stale' || status === 'invalidated' || status === 'superseded' || status === 'conflicted';
    if (kind === 'action')
        return status === 'progress' || status === 'no_effect' || status === 'regress' || status === 'error';
    return status === 'pending' || status === 'pass' || status === 'fail' || status === 'error';
}
function carrierFingerprint(carrier) {
    return digest({
        id: carrier.id,
        kind: carrier.kind,
        status: carrier.status,
        textLength: carrier.textLength,
        textDigest: carrier.textDigest,
        evidenceRefs: carrier.evidenceRefs,
        evidenceOmitted: carrier.evidenceOmitted,
        evidenceStatus: carrier.evidenceStatus,
        invalidatedBy: carrier.invalidatedBy,
    });
}
function carrierDigest(carrier) {
    return digest(carrier);
}
function resolveCandidate(candidate, task, index, limits, asOf) {
    if (!validCandidateStatus(candidate.kind, candidate.status))
        return null;
    const sessionId = task.sessionId.trim().slice(0, 128) || '_anon';
    const surface = typeof task.surface === 'string' && task.surface.trim() !== '' ? task.surface.trim().slice(0, 256) : null;
    const direct = latestSubjectNode(index, sessionId, surface, candidate.subject);
    const refs = [];
    const invalidatedBy = new Set();
    let incomingSupersedes = false;
    let unresolvedContradiction = false;
    let explicitMissing = 0;
    if (direct)
        refs.push(projectEvidenceRef(direct, null, asOf));
    for (const rawRef of candidate.explicitRefs) {
        if (typeof rawRef !== 'string' || !NODE_ID_RE.test(rawRef)) {
            explicitMissing++;
            continue;
        }
        const node = index.nodes.get(rawRef);
        if (!node || node.sessionId !== sessionId || node.surface !== surface) {
            explicitMissing++;
            continue;
        }
        refs.push(projectEvidenceRef(node, null, asOf));
    }
    if (direct) {
        for (const edge of [...(index.incoming.get(direct.id) ?? []), ...(index.outgoing.get(direct.id) ?? [])]) {
            if (!['supports', 'contradicts', 'invalidates', 'supersedes'].includes(edge.relation))
                continue;
            const incoming = edge.to === direct.id;
            if (!incoming && (edge.relation === 'invalidates' || edge.relation === 'supersedes'))
                continue;
            const otherId = incoming ? edge.from : edge.to;
            const other = index.nodes.get(otherId);
            if (!other || other.sessionId !== sessionId || other.surface !== surface)
                continue;
            refs.push(projectEvidenceRef(other, edge.relation, asOf));
            if (edge.relation === 'invalidates' && incoming)
                invalidatedBy.add(edge.from);
            if (edge.relation === 'supersedes' && incoming)
                incomingSupersedes = true;
            if (edge.relation === 'contradicts' && !edge.resolved)
                unresolvedContradiction = true;
        }
    }
    if (candidate.kind === 'checkpoint' && candidate.checkpointCriterion !== undefined && direct) {
        const criterionSubject = `task-criterion:${sessionId}:${surfaceKey(surface)}:${candidate.checkpointCriterion}`;
        const criterion = latestSubjectNode(index, sessionId, surface, criterionSubject);
        if (criterion) {
            for (const edge of index.outgoing.get(direct.id) ?? []) {
                if ((edge.relation === 'supports' || edge.relation === 'contradicts') && edge.to === criterion.id) {
                    refs.push(projectEvidenceRef(criterion, edge.relation, asOf));
                }
            }
        }
    }
    if (direct?.status === 'invalidated')
        invalidatedBy.add(direct.id);
    const unique = new Map();
    for (const ref of refs)
        unique.set(`${ref.nodeId}\u0000${ref.relation ?? ''}`, ref);
    const sorted = [...unique.values()].sort(compareEvidenceRefs);
    const retained = sorted.slice(0, limits.maxEvidenceRefs);
    const evidenceOmitted = Math.max(0, sorted.length - retained.length);
    const derivedStatus = deriveEvidenceStatus(retained, evidenceOmitted, direct === null, explicitMissing);
    const evidenceStatus = invalidatedBy.size > 0
        ? 'invalidated'
        : unresolvedContradiction
            ? 'conflicted'
            : incomingSupersedes
                ? 'superseded'
                : derivedStatus;
    const base = {
        id: candidate.id,
        kind: candidate.kind,
        status: candidate.status,
        revision: task.revision,
        firstSeenAt: candidate.at,
        lastSeenAt: candidate.at,
        version: 1,
        textLength: candidate.text.length,
        textDigest: textDigest(candidate.text),
        evidenceRefs: retained,
        evidenceOmitted,
        evidenceStatus,
        invalidatedBy: [...invalidatedBy].sort(compareText),
        supersedes: null,
        lifecycle: 'active',
    };
    return { ...base, digest: carrierDigest(base) };
}
function actionCounts(rows) {
    const counts = new Map();
    for (const row of rows) {
        const key = JSON.stringify([row.kind, row.outcome]);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()].map(([key, count]) => {
        const [kind, outcome] = JSON.parse(key);
        return { kind, outcome, count };
    }).sort((a, b) => b.count - a.count || compareText(a.kind, b.kind) || compareText(a.outcome, b.outcome));
}
function buildExecutionContext(task, audit, narrative, maxConstraints) {
    const active = task.constraints.filter(row => row.status === 'active');
    const retained = active.slice(0, maxConstraints);
    const actions = task.recentActions.map(row => ({ kind: row.kind, outcome: row.outcome }));
    const outcomeRows = task.recentActions.map(row => ({ kind: '', outcome: row.outcome }));
    return {
        context: {
            phase: task.phase,
            stepIndex: task.stepIndex,
            taskRevision: task.revision,
            specRevisionDigest: nullableDigest(task.specRevision),
            unmetCriteria: task.criteria.filter(row => row.status !== 'met').map(row => row.index),
            activeConstraints: retained.map(row => ({
                idDigest: textDigest(row.id),
                keyDigest: textDigest(row.key),
                textLength: row.text.length,
            })),
            staleFacts: task.facts.filter(row => row.status === 'stale' || row.status === 'conflicted').length,
            pendingCheckpoints: task.checkpoints.filter(row => row.status === 'pending').length,
            failedCheckpoints: task.checkpoints.filter(row => row.status === 'fail' || row.status === 'error').length,
            recentActionCounts: actionCounts(actions),
            recentOutcomeCounts: actionCounts(outcomeRows),
            finalStateStatus: task.finalStatus,
            partialScore: narrative?.finalState.partialScore ? { ...narrative.finalState.partialScore } : null,
            evidenceAuditDigest: audit?.digest ?? null,
            behaviorNarrativeDigest: narrative?.digest ?? null,
        },
        omitted: Math.max(0, active.length - retained.length),
    };
}
function liveAction(index, kind, outcome, effect, riskTier, physicalDispatches, frameChanged, at, target) {
    return {
        index,
        kind,
        outcome,
        effect,
        riskTier,
        physicalDispatches,
        frameChanged,
        at,
        targetLength: target.length,
        targetDigest: textDigest(target),
    };
}
function buildLiveTail(task, narrative, maxTail) {
    const taskActions = task.recentActions.slice(-maxTail).map(row => liveAction(row.seq, row.kind, row.outcome, row.outcome, row.riskTier, row.physicalDispatches, null, row.at, row.targetLabel));
    const taskEvents = task.recentEvents.slice(-maxTail).map(row => ({
        seq: row.seq,
        type: row.type,
        at: row.at,
        revision: row.revision,
        detailLength: row.detail.length,
        detailDigest: textDigest(row.detail),
    }));
    const narrativeActions = narrative?.actions.slice(-maxTail).map(row => liveAction(row.index, row.kind, row.outcome, row.effect, row.riskTier, row.physicalDispatches, row.frameChanged, row.at, row.target)) ?? [];
    const narrativeFailures = narrative?.failures.slice(-maxTail).map(row => liveAction(row.index, row.kind, row.outcome, row.effect, '', null, null, row.at, row.target)) ?? [];
    const omitted = Math.max(0, task.recentActions.length - taskActions.length) +
        Math.max(0, task.recentEvents.length - taskEvents.length) +
        Math.max(0, (narrative?.actions.length ?? 0) - narrativeActions.length) +
        Math.max(0, (narrative?.failures.length ?? 0) - narrativeFailures.length);
    return {
        tail: {
            actions: taskActions,
            events: taskEvents,
            narrativeActions,
            narrativeFailures,
            truncated: omitted > 0,
            omitted,
        },
        omitted,
    };
}
function compareCarriers(a, b) {
    const order = { criterion: 0, constraint: 1, fact: 2, action: 3, checkpoint: 4 };
    return order[a.kind] - order[b.kind] || compareText(a.id, b.id);
}
function copySnapshot(snapshot) {
    return structuredClone(snapshot);
}
function snapshotDigest(snapshot) {
    return digest(snapshot);
}
function finalizeSnapshot(snapshot) {
    return { ...snapshot, digest: snapshotDigest(snapshot) };
}
function evictCarrier(carrier, revision) {
    const { digest: _digest, ...rest } = carrier;
    const base = {
        ...rest,
        revision,
        version: carrier.version + 1,
        supersedes: carrier.digest,
        lifecycle: 'evicted',
    };
    return { ...base, digest: carrierDigest(base) };
}
export class ContinuationCarrierLedger {
    limits;
    now;
    current = null;
    sessionDigest = null;
    surfaceDigest = null;
    folds = 0;
    inherited = 0;
    revised = 0;
    evictedCarriers = 0;
    constructor(options = {}) {
        this.now = typeof options.now === 'function' ? options.now : Date.now;
        this.limits = {
            maxCarriers: boundedLimit(options.limits?.maxCarriers, DEFAULT_LIMITS.maxCarriers, MAX_LIMITS.maxCarriers),
            maxEvidenceRefs: boundedLimit(options.limits?.maxEvidenceRefs, DEFAULT_LIMITS.maxEvidenceRefs, MAX_LIMITS.maxEvidenceRefs),
            maxExecutionConstraints: boundedLimit(options.limits?.maxExecutionConstraints, DEFAULT_LIMITS.maxExecutionConstraints, MAX_LIMITS.maxExecutionConstraints),
            maxLiveTail: boundedLimit(options.limits?.maxLiveTail, DEFAULT_LIMITS.maxLiveTail, MAX_LIMITS.maxLiveTail),
        };
    }
    fold(input) {
        try {
            const now = this.now();
            const valid = validateInput(input, Number.isFinite(now) ? now : 0);
            if (!valid)
                return null;
            const task = valid.taskState;
            const sessionDigest = textDigest(task.sessionId);
            const surface = typeof task.surface === 'string' && task.surface.trim() !== '' ? task.surface.trim().slice(0, 256) : null;
            const surfaceDigest = nullableDigest(surface);
            if (this.current === null || this.sessionDigest !== sessionDigest || this.surfaceDigest !== surfaceDigest || task.revision < this.current.taskRevision) {
                this.current = null;
                this.sessionDigest = sessionDigest;
                this.surfaceDigest = surfaceDigest;
                this.folds = 0;
                this.inherited = 0;
                this.revised = 0;
                this.evictedCarriers = 0;
            }
            const index = buildEvidenceIndex(valid.evidenceGraph);
            const candidates = carrierCandidates(task);
            const previous = new Map((this.current?.carriers ?? []).map(carrier => [carrier.id, carrier]));
            const seen = new Set();
            const folded = [];
            let inheritedNow = 0;
            let revisedNow = 0;
            for (const candidate of candidates) {
                const resolved = resolveCandidate(candidate, task, index, this.limits, valid.asOf);
                if (!resolved)
                    continue;
                seen.add(candidate.id);
                const prior = previous.get(candidate.id);
                if (prior && prior.lifecycle === 'active' && carrierFingerprint(prior) === carrierFingerprint(resolved)) {
                    const { digest: _priorDigest, ...priorRest } = prior;
                    const base = {
                        ...priorRest,
                        lastSeenAt: Math.max(prior.lastSeenAt, resolved.lastSeenAt),
                    };
                    folded.push({ ...base, digest: carrierDigest(base) });
                    inheritedNow++;
                    continue;
                }
                if (prior) {
                    const { digest: _resolvedDigest, ...resolvedRest } = resolved;
                    const base = {
                        ...resolvedRest,
                        firstSeenAt: prior.firstSeenAt,
                        lastSeenAt: Math.max(prior.lastSeenAt, resolved.lastSeenAt),
                        version: prior.version + 1,
                        supersedes: prior.digest,
                    };
                    folded.push({ ...base, digest: carrierDigest(base) });
                    revisedNow++;
                }
                else {
                    folded.push(resolved);
                }
            }
            for (const prior of previous.values()) {
                if (seen.has(prior.id))
                    continue;
                if (prior.lifecycle === 'evicted') {
                    folded.push(prior);
                    continue;
                }
                folded.push(evictCarrier(prior, task.revision));
                revisedNow++;
            }
            folded.sort((a, b) => a.lastSeenAt - b.lastSeenAt || compareCarriers(a, b));
            let omitted = 0;
            if (folded.length > this.limits.maxCarriers) {
                const excess = folded.length - this.limits.maxCarriers;
                const removed = folded.splice(0, excess);
                omitted += removed.filter(carrier => carrier.lifecycle === 'active').length;
                this.evictedCarriers += removed.length;
            }
            folded.sort(compareCarriers);
            const execution = buildExecutionContext(task, valid.evidenceAudit, valid.behaviorNarrative, this.limits.maxExecutionConstraints);
            const live = buildLiveTail(task, valid.behaviorNarrative, this.limits.maxLiveTail);
            const evidenceCounts = {
                bound: 0, partial: 0, missing: 0, stale: 0, conflicted: 0, invalidated: 0, superseded: 0, expired: 0,
            };
            let evidenceRefs = 0;
            for (const carrier of folded) {
                evidenceCounts[carrier.evidenceStatus]++;
                evidenceRefs += carrier.evidenceRefs.length;
            }
            this.folds++;
            this.inherited += inheritedNow;
            this.revised += revisedNow;
            const stats = {
                total: folded.length,
                active: folded.filter(carrier => carrier.lifecycle === 'active').length,
                evicted: folded.filter(carrier => carrier.lifecycle === 'evicted').length,
                omitted: omitted + execution.omitted + live.omitted + folded.reduce((sum, carrier) => sum + carrier.evidenceOmitted, 0),
                evidenceRefs,
                folds: this.folds,
                inherited: this.inherited,
                revised: this.revised,
                evictedCarriers: this.evictedCarriers,
            };
            const snapshot = finalizeSnapshot({
                version: 1,
                secretSafe: true,
                authority: 'observation-and-planning-only',
                sessionDigest,
                surfaceDigest,
                goalDigest: textDigest(task.goal),
                goalLength: task.goal.length,
                taskRevision: task.revision,
                foldedAt: valid.asOf,
                carriers: folded,
                executionContext: execution.context,
                liveTail: live.tail,
                evidence: {
                    nodeCount: valid.evidenceGraph.nodes.length,
                    edgeCount: valid.evidenceGraph.edges.length,
                    boundCarriers: evidenceCounts.bound,
                    partialCarriers: evidenceCounts.partial,
                    missingCarriers: evidenceCounts.missing,
                    staleCarriers: evidenceCounts.stale,
                    conflictedCarriers: evidenceCounts.conflicted,
                    invalidatedCarriers: evidenceCounts.invalidated,
                    supersededCarriers: evidenceCounts.superseded,
                    expiredCarriers: evidenceCounts.expired,
                    auditDigest: valid.evidenceAudit?.digest ?? null,
                },
                stats,
            });
            this.current = snapshot;
            return copySnapshot(snapshot);
        }
        catch {
            return null;
        }
    }
    snapshot() {
        return this.current === null ? null : copySnapshot(this.current);
    }
    reset() {
        this.current = null;
        this.sessionDigest = null;
        this.surfaceDigest = null;
        this.folds = 0;
        this.inherited = 0;
        this.revised = 0;
        this.evictedCarriers = 0;
    }
}
function validEvidenceRef(value) {
    return isRecord(value) && hasEvidenceRefFields(value) &&
        typeof value.nodeId === 'string' && NODE_ID_RE.test(value.nodeId) &&
        typeof value.nodeDigest === 'string' && DIGEST_RE.test(value.nodeDigest) &&
        EVIDENCE_KINDS.has(value.kind) && EVIDENCE_STATUSES.has(value.status) &&
        (value.relation === null || ['supports', 'contradicts', 'invalidates', 'supersedes'].includes(String(value.relation))) &&
        typeof value.at === 'number' && Number.isFinite(value.at) && typeof value.expiredAsOf === 'boolean';
}
function validCarrier(value) {
    if (!isRecord(value) || !exactKeys(value, ['id', 'kind', 'status', 'revision', 'firstSeenAt', 'lastSeenAt', 'version', 'textLength', 'textDigest', 'evidenceRefs', 'evidenceOmitted', 'evidenceStatus', 'invalidatedBy', 'supersedes', 'lifecycle', 'digest']) ||
        typeof value.id !== 'string' || !CARRIER_ID_RE.test(value.id) ||
        !['criterion', 'constraint', 'fact', 'action', 'checkpoint'].includes(String(value.kind)) ||
        !CARRIER_STATUSES.has(value.status) || !validCandidateStatus(value.kind, String(value.status)) ||
        !safeCount(value.revision) || !safeCount(value.version) || value.version < 1 ||
        typeof value.firstSeenAt !== 'number' || !Number.isFinite(value.firstSeenAt) ||
        typeof value.lastSeenAt !== 'number' || !Number.isFinite(value.lastSeenAt) || value.lastSeenAt < value.firstSeenAt ||
        !safeCount(value.textLength) || typeof value.textDigest !== 'string' || !DIGEST_RE.test(value.textDigest) ||
        !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > 64 || !value.evidenceRefs.every(validEvidenceRef) ||
        !safeCount(value.evidenceOmitted) || !['bound', 'partial', 'missing', 'stale', 'conflicted', 'invalidated', 'superseded', 'expired'].includes(String(value.evidenceStatus)) ||
        !Array.isArray(value.invalidatedBy) || value.invalidatedBy.length > 64 || !value.invalidatedBy.every(item => typeof item === 'string' && (NODE_ID_RE.test(item) || CARRIER_ID_RE.test(item))) ||
        !(value.supersedes === null || (typeof value.supersedes === 'string' && DIGEST_RE.test(value.supersedes))) ||
        !['active', 'evicted'].includes(String(value.lifecycle)) || typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest))
        return false;
    const { digest: _digest, ...base } = value;
    return carrierDigest(base) === value.digest;
}
function validActionCount(value) {
    return isRecord(value) && exactKeys(value, ['kind', 'outcome', 'count']) &&
        (value.kind === '' || ACTION_KINDS.has(String(value.kind))) && OUTCOMES.has(String(value.outcome)) &&
        safeCount(value.count) && value.count >= 1;
}
function validExecutionConstraint(value) {
    return isRecord(value) && exactKeys(value, ['idDigest', 'keyDigest', 'textLength']) &&
        typeof value.idDigest === 'string' && DIGEST_RE.test(value.idDigest) &&
        typeof value.keyDigest === 'string' && DIGEST_RE.test(value.keyDigest) && safeCount(value.textLength);
}
function validPartialScore(value) {
    return isRecord(value) && exactKeys(value, ['passed', 'total', 'score']) &&
        safeCount(value.passed) && safeCount(value.total) && value.passed <= value.total &&
        typeof value.score === 'number' && Number.isFinite(value.score) && value.score === value.passed / value.total;
}
function validExecutionContext(value) {
    if (!isRecord(value) || !exactKeys(value, ['phase', 'stepIndex', 'taskRevision', 'specRevisionDigest', 'unmetCriteria', 'activeConstraints', 'staleFacts', 'pendingCheckpoints', 'failedCheckpoints', 'recentActionCounts', 'recentOutcomeCounts', 'finalStateStatus', 'partialScore', 'evidenceAuditDigest', 'behaviorNarrativeDigest']) ||
        !PHASES.has(String(value.phase)) || !safeCount(value.stepIndex) || !safeCount(value.taskRevision) ||
        !nullableDigestValue(value.specRevisionDigest) || !Array.isArray(value.unmetCriteria) || value.unmetCriteria.length > 256 ||
        !value.unmetCriteria.every(safeCount) || !Array.isArray(value.activeConstraints) || value.activeConstraints.length > 256 ||
        !value.activeConstraints.every(validExecutionConstraint) || !safeCount(value.staleFacts) ||
        !safeCount(value.pendingCheckpoints) || !safeCount(value.failedCheckpoints) ||
        !Array.isArray(value.recentActionCounts) || value.recentActionCounts.length > 256 || !value.recentActionCounts.every(validActionCount) ||
        !Array.isArray(value.recentOutcomeCounts) || value.recentOutcomeCounts.length > 256 || !value.recentOutcomeCounts.every(validActionCount) ||
        !(value.finalStateStatus === null || ['pass', 'fail', 'unavailable', 'error'].includes(String(value.finalStateStatus))) ||
        !(value.partialScore === null || validPartialScore(value.partialScore)) ||
        !nullableDigestValue(value.evidenceAuditDigest) || !nullableDigestValue(value.behaviorNarrativeDigest))
        return false;
    return true;
}
function validLiveAction(value) {
    return isRecord(value) && exactKeys(value, ['index', 'kind', 'outcome', 'effect', 'riskTier', 'physicalDispatches', 'frameChanged', 'at', 'targetLength', 'targetDigest']) &&
        safeCount(value.index) && ACTION_KINDS.has(String(value.kind)) && OUTCOMES.has(String(value.outcome)) &&
        (EFFECTS.has(value.effect) || OUTCOMES.has(String(value.effect))) &&
        (value.riskTier === '' || RISK_TIERS.has(String(value.riskTier))) &&
        (value.physicalDispatches === null || safeCount(value.physicalDispatches)) &&
        (value.frameChanged === null || typeof value.frameChanged === 'boolean') &&
        typeof value.at === 'number' && Number.isFinite(value.at) && safeCount(value.targetLength) &&
        typeof value.targetDigest === 'string' && DIGEST_RE.test(value.targetDigest);
}
function validLiveEvent(value) {
    return isRecord(value) && exactKeys(value, ['seq', 'type', 'at', 'revision', 'detailLength', 'detailDigest']) &&
        safeCount(value.seq) && EVENT_TYPES.has(String(value.type)) && typeof value.at === 'number' && Number.isFinite(value.at) &&
        safeCount(value.revision) && safeCount(value.detailLength) && typeof value.detailDigest === 'string' && DIGEST_RE.test(value.detailDigest);
}
function validLiveTail(value) {
    return isRecord(value) && exactKeys(value, ['actions', 'events', 'narrativeActions', 'narrativeFailures', 'truncated', 'omitted']) &&
        Array.isArray(value.actions) && value.actions.length <= 128 && value.actions.every(validLiveAction) &&
        Array.isArray(value.events) && value.events.length <= 128 && value.events.every(validLiveEvent) &&
        Array.isArray(value.narrativeActions) && value.narrativeActions.length <= 128 && value.narrativeActions.every(validLiveAction) &&
        Array.isArray(value.narrativeFailures) && value.narrativeFailures.length <= 128 && value.narrativeFailures.every(validLiveAction) &&
        typeof value.truncated === 'boolean' && safeCount(value.omitted);
}
function validEvidenceSummary(value) {
    return isRecord(value) && exactKeys(value, ['nodeCount', 'edgeCount', 'boundCarriers', 'partialCarriers', 'missingCarriers', 'staleCarriers', 'conflictedCarriers', 'invalidatedCarriers', 'supersededCarriers', 'expiredCarriers', 'auditDigest']) &&
        safeCount(value.nodeCount) && safeCount(value.edgeCount) && safeCount(value.boundCarriers) &&
        safeCount(value.partialCarriers) && safeCount(value.missingCarriers) && safeCount(value.staleCarriers) &&
        safeCount(value.conflictedCarriers) && safeCount(value.invalidatedCarriers) && safeCount(value.supersededCarriers) &&
        safeCount(value.expiredCarriers) && nullableDigestValue(value.auditDigest);
}
function validStats(value) {
    return isRecord(value) && exactKeys(value, ['total', 'active', 'evicted', 'omitted', 'evidenceRefs', 'folds', 'inherited', 'revised', 'evictedCarriers']) &&
        safeCount(value.total) && safeCount(value.active) && safeCount(value.evicted) && safeCount(value.omitted) &&
        safeCount(value.evidenceRefs) && safeCount(value.folds) && safeCount(value.inherited) &&
        safeCount(value.revised) && safeCount(value.evictedCarriers);
}
export function verifyContinuationCarrierSnapshot(value) {
    try {
        if (!isRecord(value) || !exactKeys(value, ['version', 'secretSafe', 'authority', 'sessionDigest', 'surfaceDigest', 'goalDigest', 'goalLength', 'taskRevision', 'foldedAt', 'carriers', 'executionContext', 'liveTail', 'evidence', 'stats', 'digest']) ||
            value.version !== 1 || value.secretSafe !== true || value.authority !== 'observation-and-planning-only' ||
            typeof value.sessionDigest !== 'string' || !DIGEST_RE.test(value.sessionDigest) ||
            !(value.surfaceDigest === null || (typeof value.surfaceDigest === 'string' && DIGEST_RE.test(value.surfaceDigest))) ||
            typeof value.goalDigest !== 'string' || !DIGEST_RE.test(value.goalDigest) || !safeCount(value.goalLength) ||
            !safeCount(value.taskRevision) || typeof value.foldedAt !== 'number' || !Number.isFinite(value.foldedAt) ||
            !Array.isArray(value.carriers) || value.carriers.length > 1024 || !value.carriers.every(validCarrier) ||
            !validExecutionContext(value.executionContext) || !validLiveTail(value.liveTail) ||
            !validEvidenceSummary(value.evidence) || !validStats(value.stats) ||
            typeof value.digest !== 'string' || !DIGEST_RE.test(value.digest))
            return false;
        const ids = new Set();
        let evidenceRefs = 0;
        const evidenceCounts = { bound: 0, partial: 0, missing: 0, stale: 0, conflicted: 0, invalidated: 0, superseded: 0, expired: 0 };
        for (const carrier of value.carriers) {
            if (ids.has(carrier.id))
                return false;
            ids.add(carrier.id);
            evidenceRefs += carrier.evidenceRefs.length;
            evidenceCounts[carrier.evidenceStatus]++;
        }
        if (value.stats.total !== value.carriers.length ||
            value.stats.active !== value.carriers.filter(carrier => carrier.lifecycle === 'active').length ||
            value.stats.evicted !== value.carriers.filter(carrier => carrier.lifecycle === 'evicted').length ||
            value.stats.evidenceRefs !== evidenceRefs ||
            value.evidence.boundCarriers !== evidenceCounts.bound || value.evidence.partialCarriers !== evidenceCounts.partial ||
            value.evidence.missingCarriers !== evidenceCounts.missing || value.evidence.staleCarriers !== evidenceCounts.stale ||
            value.evidence.conflictedCarriers !== evidenceCounts.conflicted || value.evidence.invalidatedCarriers !== evidenceCounts.invalidated ||
            value.evidence.supersededCarriers !== evidenceCounts.superseded || value.evidence.expiredCarriers !== evidenceCounts.expired ||
            value.executionContext.taskRevision !== value.taskRevision)
            return false;
        const { digest: _digest, ...base } = value;
        return snapshotDigest(base) === value.digest;
    }
    catch {
        return false;
    }
}
