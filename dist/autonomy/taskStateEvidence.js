const clip = (value, max = 256) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const surfaceKey = (surface) => surface && surface.trim() !== '' ? surface.trim() : 'main';
const finite = (value, fallback = 0) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const fingerprint = (value) => JSON.stringify(value);
const evidenceStatus = (status) => {
    if (status === 'active' || status === 'met' || status === 'unverified' || status === 'pending' || status === 'pass')
        return 'active';
    if (status === 'violated' || status === 'fail')
        return 'conflicted';
    if (status === 'error')
        return 'stale';
    if (status === 'stale' || status === 'invalidated' || status === 'superseded' || status === 'conflicted')
        return status;
    return 'active';
};
export class TaskStateEvidenceProjector {
    graph;
    now;
    rootId = null;
    sessionId = '';
    surface = null;
    lastRevision = -1;
    lastObservationId = null;
    lastFinalStateId = null;
    lastSemanticEventId = null;
    invalidationLinks = new Set();
    criteria = new Map();
    constraints = new Map();
    facts = new Map();
    actions = new Map();
    checkpoints = new Map();
    events = new Map();
    constructor(graph, options = {}) {
        this.graph = graph;
        this.now = typeof options.now === 'function' ? options.now : Date.now;
    }
    reset() {
        this.rootId = null;
        this.sessionId = '';
        this.surface = null;
        this.lastRevision = -1;
        this.lastObservationId = null;
        this.lastFinalStateId = null;
        this.lastSemanticEventId = null;
        this.invalidationLinks.clear();
        this.criteria.clear();
        this.constraints.clear();
        this.facts.clear();
        this.actions.clear();
        this.checkpoints.clear();
        this.events.clear();
    }
    project(snapshot, context = {}) {
        try {
            if (!snapshot || typeof snapshot !== 'object')
                return;
            const sessionId = clip(snapshot.sessionId, 128) || '_anon';
            const surface = typeof snapshot.surface === 'string' && snapshot.surface.trim() !== '' ? snapshot.surface.trim().slice(0, 256) : null;
            if (sessionId !== this.sessionId || surface !== this.surface)
                this.reset();
            this.sessionId = sessionId;
            this.surface = surface;
            const at = finite(context.at, finite(snapshot.updatedAt, this.now()));
            const root = this.projectRoot(snapshot, at);
            if (!root)
                return;
            this.linkObservation(root, context, at);
            this.linkFinalState(root, context, at);
            for (const criterion of snapshot.criteria ?? [])
                this.projectCriterion(criterion, root, at);
            for (const constraint of snapshot.constraints ?? [])
                this.projectConstraint(constraint, root, at);
            for (const fact of snapshot.facts ?? [])
                this.projectFact(fact, root, at);
            for (const action of snapshot.recentActions ?? [])
                this.projectAction(action, root, at);
            for (const checkpoint of snapshot.checkpoints ?? [])
                this.projectCheckpoint(checkpoint, root, at);
            for (const event of snapshot.recentEvents ?? [])
                this.projectEvent(event, root, at);
            this.lastRevision = snapshot.revision;
        }
        catch {
            // Projection is a sidecar; graph/ledger failures never change autonomy behavior.
        }
    }
    projectRoot(snapshot, at) {
        const revision = Number.isSafeInteger(snapshot.revision) ? snapshot.revision : 0;
        if (this.rootId && this.lastRevision === revision && this.graph.getNode(this.rootId)) {
            return this.graph.getNode(this.rootId);
        }
        const subject = `task-state:${this.sessionId}:${surfaceKey(this.surface)}`;
        const node = this.graph.addNode({
            kind: 'task-state',
            subject,
            claim: `revision:${revision};phase:${clip(snapshot.phase, 32)};step:${finite(snapshot.stepIndex)};final:${clip(snapshot.finalStatus, 32) || 'none'}`,
            value: {
                revision,
                phase: clip(snapshot.phase, 32),
                stepIndex: finite(snapshot.stepIndex),
                specRevision: clip(snapshot.specRevision, 256) || null,
                startedAt: finite(snapshot.startedAt),
                updatedAt: finite(snapshot.updatedAt),
                finalStatus: snapshot.finalStatus,
                goalLength: typeof snapshot.goal === 'string' ? snapshot.goal.length : 0,
                stats: snapshot.stats,
            },
            confidence: null,
            source: 'memory',
            sourceRef: 'task-state-ledger',
            sessionId: this.sessionId,
            surface: this.surface,
            scope: `${subject}:r${revision}`,
            at,
        });
        if (!node)
            return null;
        if (this.rootId)
            this.graph.supersede(this.rootId, node.id, 'task state revision advanced');
        this.rootId = node.id;
        return node;
    }
    linkObservation(root, context, at) {
        const explicit = context.observationNodeId ? this.contextNode(context.observationNodeId, 'observation') : null;
        const candidate = explicit ?? this.graph.latest(`snapshot:${this.sessionId}:${surfaceKey(this.surface)}`, {
            sessionId: this.sessionId, surface: this.surface, kind: 'observation', now: at,
        });
        if (!candidate || candidate.id === this.lastObservationId)
            return;
        this.graph.addEdge({ from: root.id, to: candidate.id, relation: 'derived-from', at, reason: 'task state derived from latest perception' });
        this.lastObservationId = candidate.id;
    }
    linkFinalState(root, context, at) {
        const explicit = context.finalStateNodeId ? this.contextNode(context.finalStateNodeId, 'final-state') : null;
        const candidate = explicit ?? this.graph.latest(`final-state:${this.sessionId}:${surfaceKey(this.surface)}`, {
            sessionId: this.sessionId, surface: this.surface, kind: 'final-state', now: at,
        });
        if (!candidate || candidate.id === this.lastFinalStateId)
            return;
        this.graph.addEdge({ from: root.id, to: candidate.id, relation: 'derived-from', at, reason: 'task state includes independent final-state observation' });
        this.lastFinalStateId = candidate.id;
    }
    projectCriterion(row, root, at) {
        const subject = `task-criterion:${this.sessionId}:${surfaceKey(this.surface)}:${row.index}`;
        const value = { index: row.index, text: clip(row.text, 2000), status: row.status, updatedAt: finite(row.updatedAt), evidenceRefs: Array.isArray(row.evidenceRefs) ? [...row.evidenceRefs] : [] };
        const status = evidenceStatus(row.status);
        const node = this.addEntity(subject, `status:${row.status};text:${clip(row.text, 512)}`, value, status, root, at, `task-state:${this.sessionId}:r${String(root.value.revision ?? '')}`, 'fact', 'memory', this.criteria.get(row.index));
        if (node)
            this.criteria.set(row.index, { id: node.id, fingerprint: fingerprint(value), status });
    }
    projectConstraint(row, root, at) {
        const subject = `task-constraint:${this.sessionId}:${surfaceKey(this.surface)}:${clip(row.id, 128)}`;
        const value = { key: clip(row.key, 256), text: clip(row.text, 1000), source: clip(row.source, 80), status: row.status, at: finite(row.at) };
        const status = evidenceStatus(row.status);
        const node = this.addEntity(subject, `status:${row.status};key:${clip(row.key, 256)}`, value, status, root, at, `task-state:${this.sessionId}:r${String(root.value.revision ?? '')}`, 'fact', 'memory', this.constraints.get(row.id));
        if (node)
            this.constraints.set(row.id, { id: node.id, fingerprint: fingerprint(value), status });
    }
    projectFact(row, root, at) {
        const subject = `task-fact:${this.sessionId}:${surfaceKey(this.surface)}:${clip(row.id, 128)}`;
        const value = { subject: clip(row.subject, 256), claim: clip(row.claim, 256), source: clip(row.source, 80), status: row.status, at: finite(row.at), evidenceRef: clip(row.evidenceRef, 256) };
        const status = evidenceStatus(row.status);
        const node = this.addEntity(subject, `status:${row.status};claim:${clip(row.claim, 256)}`, value, status, root, at, `task-state:${this.sessionId}:r${String(root.value.revision ?? '')}`, 'fact', 'memory', this.facts.get(row.id));
        if (node)
            this.facts.set(row.id, { id: node.id, fingerprint: fingerprint(value), status });
    }
    projectAction(row, root, at) {
        const subject = `task-action:${this.sessionId}:${surfaceKey(this.surface)}:${row.seq}`;
        const value = { seq: row.seq, kind: clip(row.kind, 64), targetLabel: clip(row.targetLabel, 256), outcome: row.outcome, riskTier: clip(row.riskTier, 32), physicalDispatches: row.physicalDispatches, at: finite(row.at) };
        const node = this.addEntity(subject, `${clip(row.kind, 64)}:${row.outcome}`, value, 'active', root, at, `${subject}:s${row.seq}`, 'action', 'system', this.actions.get(row.seq));
        if (node) {
            this.actions.set(row.seq, { id: node.id, fingerprint: fingerprint(value), status: 'active' });
            const previous = this.actions.get(row.seq - 1);
            if (previous)
                this.graph.addEdge({ from: node.id, to: previous.id, relation: 'follows', at, reason: 'task action sequence' });
        }
    }
    projectCheckpoint(row, root, at) {
        const subject = `task-checkpoint:${this.sessionId}:${surfaceKey(this.surface)}:${clip(row.id, 128)}`;
        const value = { index: row.index, kind: clip(row.kind, 128), status: row.status, at: finite(row.at), evidenceLength: finite(row.evidenceLength) };
        const status = evidenceStatus(row.status);
        const node = this.addEntity(subject, `${clip(row.kind, 128)}:${row.status}`, value, status, root, at, `task-state:${this.sessionId}:r${String(root.value.revision ?? '')}`, 'final-state', 'final-state', this.checkpoints.get(row.id));
        if (!node)
            return;
        this.checkpoints.set(row.id, { id: node.id, fingerprint: fingerprint(value), status });
        const criterion = this.criteria.get(row.index);
        if (criterion && (row.status === 'pass' || row.status === 'fail')) {
            this.graph.addEdge({ from: node.id, to: criterion.id, relation: row.status === 'pass' ? 'supports' : 'contradicts', at, reason: `final-state checkpoint ${row.index} ${row.status}` });
        }
    }
    projectEvent(row, root, at) {
        const subject = `task-event:${this.sessionId}:${surfaceKey(this.surface)}:${row.seq}`;
        const value = { seq: row.seq, type: clip(row.type, 64), at: finite(row.at), revision: finite(row.revision), detail: clip(row.detail, 256) };
        const node = this.addEntity(subject, `${clip(row.type, 64)}:r${finite(row.revision)}`, value, 'active', root, at, `${subject}:s${row.seq}`, 'task-state', 'system', this.events.get(row.seq));
        if (!node)
            return;
        this.events.set(row.seq, { id: node.id, fingerprint: fingerprint(value), status: 'active' });
        const previous = this.events.get(row.seq - 1);
        if (previous)
            this.graph.addEdge({ from: node.id, to: previous.id, relation: 'follows', at, reason: 'task event sequence' });
        if (row.type === 'semantic-update' && node.id !== this.lastSemanticEventId) {
            this.lastSemanticEventId = node.id;
            for (const cursor of [...this.criteria.values(), ...this.constraints.values(), ...this.facts.values(), ...this.checkpoints.values()]) {
                if (cursor.status !== 'active')
                    this.linkInvalidation(node.id, cursor.id, at);
            }
        }
    }
    contextNode(id, kind) {
        const node = this.graph.getNode(id);
        return node && node.kind === kind && node.sessionId === this.sessionId && node.surface === this.surface ? node : null;
    }
    linkInvalidation(causeId, targetId, at) {
        const key = `${causeId}->${targetId}`;
        if (this.invalidationLinks.has(key) || !this.graph.getNode(causeId) || !this.graph.getNode(targetId))
            return;
        this.graph.addEdge({ from: causeId, to: targetId, relation: 'invalidates', at, reason: 'semantic update invalidated derived task state' });
        this.invalidationLinks.add(key);
    }
    addEntity(subject, claim, value, status, root, at, scope, kind = 'fact', source = 'memory', previous = null) {
        const nextFingerprint = fingerprint(value);
        if (previous && previous.fingerprint === nextFingerprint && previous.status === status && this.graph.getNode(previous.id)) {
            return this.graph.getNode(previous.id);
        }
        const node = this.graph.addNode({
            kind,
            subject,
            claim,
            value,
            confidence: null,
            source,
            sourceRef: root.id,
            sessionId: this.sessionId,
            surface: this.surface,
            scope,
            at,
            status,
        });
        if (!node)
            return null;
        this.graph.addEdge({ from: node.id, to: root.id, relation: 'derived-from', at, reason: 'task state entity' });
        if (previous && this.graph.getNode(previous.id)) {
            if (status === 'active' && previous.status !== 'active') {
                this.graph.addEdge({ from: node.id, to: previous.id, relation: 'derived-from', at, reason: 'task state entity recovered' });
            }
            else if (status === 'superseded') {
                this.graph.supersede(previous.id, node.id, 'task state entity superseded');
            }
            else if (status !== 'active') {
                this.graph.invalidateNode(previous.id, { causeNodeId: node.id, reason: 'task state entity invalidated', at });
                this.graph.addEdge({ from: node.id, to: previous.id, relation: 'follows', at, reason: 'task state status transition' });
            }
            else {
                this.graph.supersede(previous.id, node.id, 'task state entity updated');
            }
        }
        return node;
    }
}
