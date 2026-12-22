/**
 * Causal Spine
 *
 * A small, optional causal ledger for the end-to-end action path.  It stores
 * only stage/status metadata and digests of evidence.  Raw screenshots,
 * payloads, tokens, window names, and model responses never enter the trace.
 */
import { canonicalDigest } from '../contentDigest.js';
export const CAUSAL_SPINE_MAX_EVENTS = 256;
export const CAUSAL_SPINE_MAX_INVARIANTS = 64;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const REASON_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const STAGES = new Set(['idle', 'observe', 'decide', 'act', 'verify', 'learn', 'recover', 'terminal']);
const STATUSES = new Set(['pending', 'started', 'accepted', 'rejected', 'unknown', 'completed', 'failed', 'aborted', 'escalated']);
const EVENT_STAGES = new Set(['observe', 'decide', 'act', 'verify', 'learn', 'recover', 'terminal']);
const EVENT_STATUSES = new Set(['started', 'accepted', 'rejected', 'unknown', 'completed', 'failed', 'aborted', 'escalated']);
const ALLOWED = {
    idle: ['observe', 'decide', 'recover', 'terminal'],
    observe: ['observe', 'decide', 'recover', 'terminal'],
    decide: ['decide', 'act', 'verify', 'observe', 'recover', 'terminal'],
    act: ['act', 'decide', 'verify', 'recover', 'terminal'],
    verify: ['verify', 'learn', 'recover', 'terminal'],
    learn: ['learn', 'observe', 'terminal'],
    recover: ['recover', 'observe', 'decide', 'terminal'],
    // A runtime call may contain several bounded physical sub-actions.  A new
    // action may therefore reopen the spine while retaining the prior terminal
    // event in the digest chain.
    terminal: ['terminal', 'observe', 'decide', 'act', 'verify', 'recover'],
};
const INVARIANT_CODES = new Set(['invalid-event-shape']);
for (const from of STAGES) {
    for (const to of EVENT_STAGES) {
        if (!ALLOWED[from].includes(to))
            INVARIANT_CODES.add(`illegal:${from}->${to}`);
    }
}
function rootDigest(runId) {
    return canonicalDigest({ version: 1, runId, kind: 'causal-spine-anchor' });
}
function boundedLimit(value, ceiling) {
    if (value === undefined || !Number.isFinite(value))
        return ceiling;
    return Math.max(1, Math.min(ceiling, Math.trunc(value)));
}
function digest(value) {
    try {
        return canonicalDigest(value);
    }
    catch {
        return canonicalDigest({ unavailable: true });
    }
}
function normalizeRunId(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    return digest(text === '' ? 'anonymous' : text);
}
function normalizeReason(value) {
    if (typeof value !== 'string')
        return value === undefined ? undefined : 'invalid-reason';
    const text = value.trim();
    return REASON_RE.test(text) ? text : 'invalid-reason';
}
function safeAt(value, fallback) {
    const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
    return Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, n));
}
function cloneEvent(event) {
    return { ...event };
}
function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function hasExactKeys(value, keys) {
    const actual = Object.keys(value);
    return actual.length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
}
function hasRequiredKeys(value, required, optional = []) {
    const allowed = new Set([...required, ...optional]);
    const actual = Object.keys(value);
    return actual.every(key => allowed.has(key)) && required.every(key => Object.prototype.hasOwnProperty.call(value, key));
}
function eventBody(event) {
    const { eventDigest: _eventDigest, ...body } = event;
    return body;
}
function snapshotBody(snapshot) {
    const { snapshotDigest: _snapshotDigest, ...body } = snapshot;
    return body;
}
function verifyEvent(event) {
    if (!isRecord(event))
        return false;
    const value = event;
    if (!hasRequiredKeys(value, [
        'version', 'seq', 'runId', 'stage', 'status', 'at', 'parentDigest',
        'evidenceDigest', 'eventDigest',
    ], ['reasonCode']))
        return false;
    if (value.version !== 1 || !Number.isSafeInteger(value.seq) || (value.seq ?? 0) < 1 ||
        !Number.isSafeInteger(value.at) || (value.at ?? 0) < 0 || typeof value.runId !== 'string' || !DIGEST_RE.test(value.runId) ||
        (value.stage === 'terminal' && value.status === 'started') ||
        !EVENT_STAGES.has(value.stage) ||
        !EVENT_STATUSES.has(value.status) ||
        typeof value.parentDigest !== 'string' || !DIGEST_RE.test(value.parentDigest) ||
        typeof value.evidenceDigest !== 'string' || !DIGEST_RE.test(value.evidenceDigest) ||
        typeof value.eventDigest !== 'string' || !DIGEST_RE.test(value.eventDigest) ||
        (value.reasonCode !== undefined &&
            (typeof value.reasonCode !== 'string' ||
                (!REASON_RE.test(value.reasonCode) && value.reasonCode !== 'invalid-reason'))))
        return false;
    return canonicalDigest(eventBody(value)) === value.eventDigest;
}
/** Verify a persisted causal trace before it is trusted or restored. */
function verifyCausalSpineSnapshotUnsafe(snapshot) {
    if (!isRecord(snapshot))
        return { ok: false, error: 'snapshot-not-object' };
    const value = snapshot;
    const events = value.events;
    const invariants = value.invariants;
    const limits = value.limits;
    if (!hasExactKeys(value, [
        'version', 'runId', 'stage', 'status', 'seq', 'anchorDigest', 'headDigest',
        'limits', 'events', 'invariants', 'snapshotDigest',
    ]))
        return { ok: false, error: 'snapshot-shape-invalid' };
    if (isRecord(limits) && !hasExactKeys(limits, ['maxEvents', 'maxInvariants'])) {
        return { ok: false, error: 'snapshot-shape-invalid' };
    }
    if (value.version !== 1 || typeof value.runId !== 'string' || !DIGEST_RE.test(value.runId) ||
        !STAGES.has(value.stage) || !STATUSES.has(value.status) ||
        typeof value.anchorDigest !== 'string' || !DIGEST_RE.test(value.anchorDigest) ||
        typeof value.headDigest !== 'string' || !DIGEST_RE.test(value.headDigest) ||
        typeof value.seq !== 'number' || !Number.isSafeInteger(value.seq) || value.seq < 0 || !Array.isArray(events) ||
        !Array.isArray(invariants) ||
        !isRecord(limits) || !Number.isInteger(limits.maxEvents) || limits.maxEvents < 1 ||
        limits.maxEvents > CAUSAL_SPINE_MAX_EVENTS || !Number.isInteger(limits.maxInvariants) ||
        limits.maxInvariants < 1 || limits.maxInvariants > CAUSAL_SPINE_MAX_INVARIANTS ||
        typeof value.snapshotDigest !== 'string' ||
        !DIGEST_RE.test(value.snapshotDigest))
        return { ok: false, error: 'snapshot-shape-invalid' };
    if (events.length > CAUSAL_SPINE_MAX_EVENTS || invariants.length > CAUSAL_SPINE_MAX_INVARIANTS) {
        return { ok: false, error: 'snapshot-bounds-invalid' };
    }
    if (events.length !== Math.min(value.seq, limits.maxEvents) || invariants.length > limits.maxInvariants) {
        return { ok: false, error: 'snapshot-limits-invalid' };
    }
    for (const code of invariants) {
        if (!INVARIANT_CODES.has(code))
            return { ok: false, error: 'invariant-code-invalid' };
    }
    // The stage before a truncated suffix cannot be inferred from its anchor.
    const rooted = value.seq === events.length;
    if (rooted && value.anchorDigest !== rootDigest(value.runId))
        return { ok: false, error: 'anchor-invalid' };
    let previousStage = rooted ? 'idle' : undefined;
    let previous = value.anchorDigest;
    let expectedSeq = value.seq - events.length + 1;
    for (const event of events) {
        if (!verifyEvent(event) || event.runId !== value.runId || event.parentDigest !== previous || event.seq !== expectedSeq) {
            return { ok: false, error: 'event-chain-invalid' };
        }
        if (previousStage !== undefined && !ALLOWED[previousStage].includes(event.stage)) {
            return { ok: false, error: 'event-transition-invalid' };
        }
        previousStage = event.stage;
        previous = event.eventDigest;
        expectedSeq += 1;
    }
    const tail = events.at(-1);
    if (value.headDigest !== previous || value.seq !== (tail?.seq ?? 0) ||
        (tail === undefined
            ? value.stage !== 'idle' || value.status !== 'pending' || value.headDigest !== value.anchorDigest
            : value.stage !== tail.stage || value.status !== tail.status)) {
        return { ok: false, error: 'head-invalid' };
    }
    if (canonicalDigest(snapshotBody(value)) !== value.snapshotDigest) {
        return { ok: false, error: 'snapshot-digest-invalid' };
    }
    return { ok: true };
}
/** Verify a persisted causal trace without allowing hostile object shapes to throw. */
export function verifyCausalSpineSnapshot(snapshot) {
    try {
        return verifyCausalSpineSnapshotUnsafe(snapshot);
    }
    catch {
        return { ok: false, error: 'snapshot-invalid' };
    }
}
/** A successful call alone does not establish an observed effect. */
export function causalEffectStatus(ok, verified) {
    if (!ok)
        return 'failed';
    return verified === true ? 'completed' : verified === false ? 'rejected' : 'unknown';
}
/** A broken optional telemetry sink must not change the result of a physical operation. */
export function readCausalSpineSnapshot(spine) {
    try {
        if (!spine)
            return undefined;
        const snapshot = spine.snapshot();
        return verifyCausalSpineSnapshot(snapshot).ok ? snapshot : undefined;
    }
    catch {
        return undefined;
    }
}
/**
 * Bounded, digest-chained causal state.  Invalid transitions are recorded as
 * invariant strings and leave the trusted state untouched.
 */
export class CausalSpine {
    runId;
    now;
    maxEvents;
    maxInvariants;
    stage = 'idle';
    status = 'pending';
    seq = 0;
    anchorDigest;
    headDigest;
    events = [];
    invariants = [];
    constructor(options) {
        this.runId = options.runIdIsDigest && DIGEST_RE.test(options.runId) ? options.runId : normalizeRunId(options.runId);
        this.now = options.now ?? (() => Date.now());
        this.maxEvents = boundedLimit(options.maxEvents, CAUSAL_SPINE_MAX_EVENTS);
        this.maxInvariants = boundedLimit(options.maxInvariants, CAUSAL_SPINE_MAX_INVARIANTS);
        this.anchorDigest = rootDigest(this.runId);
        this.headDigest = this.anchorDigest;
    }
    noteInvariant(reason) {
        this.invariants.push(reason);
        if (this.invariants.length > this.maxInvariants)
            this.invariants.shift();
    }
    record(input) {
        const stage = input?.stage;
        const status = input?.status;
        if (!EVENT_STAGES.has(stage) || !EVENT_STATUSES.has(status) || (stage === 'terminal' && status === 'started')) {
            this.noteInvariant('invalid-event-shape');
            return { accepted: false, reason: 'invalid-event-shape' };
        }
        const reasonCode = normalizeReason(input.reasonCode);
        const at = safeAt(input.at, safeAt(this.now(), Date.now()));
        const evidenceDigest = digest(input.evidence);
        if (this.seq >= Number.MAX_SAFE_INTEGER)
            return { accepted: false, reason: 'sequence-exhausted' };
        if (!ALLOWED[this.stage]?.includes(stage)) {
            this.noteInvariant(`illegal:${this.stage}->${stage}`);
            return { accepted: false, reason: 'invalid-transition' };
        }
        const eventWithoutDigest = {
            version: 1,
            seq: this.seq + 1,
            runId: this.runId,
            stage,
            status,
            at,
            parentDigest: this.headDigest,
            evidenceDigest,
            ...(reasonCode !== undefined ? { reasonCode } : {}),
        };
        const event = {
            ...eventWithoutDigest,
            eventDigest: digest(eventWithoutDigest),
        };
        this.seq = event.seq;
        this.stage = event.stage;
        this.status = event.status;
        this.headDigest = event.eventDigest;
        this.events.push(event);
        if (this.events.length > this.maxEvents) {
            const removed = this.events.shift();
            if (removed !== undefined)
                this.anchorDigest = removed.eventDigest;
        }
        return { accepted: true, event: cloneEvent(event) };
    }
    observe(status = 'started', evidence, reasonCode) {
        return this.record({ stage: 'observe', status, evidence, reasonCode });
    }
    decide(status = 'started', evidence, reasonCode) {
        return this.record({ stage: 'decide', status, evidence, reasonCode });
    }
    act(status = 'started', evidence, reasonCode) {
        return this.record({ stage: 'act', status, evidence, reasonCode });
    }
    verify(status = 'started', evidence, reasonCode) {
        return this.record({ stage: 'verify', status, evidence, reasonCode });
    }
    learn(status = 'completed', evidence, reasonCode) {
        return this.record({ stage: 'learn', status, evidence, reasonCode });
    }
    recover(status = 'started', evidence, reasonCode) {
        return this.record({ stage: 'recover', status, evidence, reasonCode });
    }
    terminal(status = 'completed', evidence, reasonCode) {
        return this.record({ stage: 'terminal', status, evidence, reasonCode });
    }
    /** Start a fresh action trace while retaining the same run correlation. */
    reset() {
        this.stage = 'idle';
        this.status = 'pending';
        this.seq = 0;
        this.events = [];
        this.invariants = [];
        this.anchorDigest = rootDigest(this.runId);
        this.headDigest = this.anchorDigest;
    }
    snapshot() {
        const body = {
            version: 1,
            runId: this.runId,
            stage: this.stage,
            status: this.status,
            seq: this.seq,
            anchorDigest: this.anchorDigest,
            headDigest: this.headDigest,
            limits: { maxEvents: this.maxEvents, maxInvariants: this.maxInvariants },
            events: this.events.map(cloneEvent),
            invariants: [...this.invariants],
        };
        return { ...body, snapshotDigest: digest(body) };
    }
    validate() {
        return verifyCausalSpineSnapshot(this.snapshot());
    }
    static restore(input) {
        let snapshot;
        try {
            // Restore exactly the data we validate, even if the caller supplied getters.
            snapshot = structuredClone(input);
        }
        catch {
            return { ok: false, error: 'snapshot-invalid' };
        }
        const verification = verifyCausalSpineSnapshot(snapshot);
        if (!verification.ok)
            return { ok: false, error: verification.error };
        const spine = new CausalSpine({
            runId: snapshot.runId,
            runIdIsDigest: true,
            maxEvents: snapshot.limits.maxEvents,
            maxInvariants: snapshot.limits.maxInvariants,
        });
        spine.stage = snapshot.stage;
        spine.status = snapshot.status;
        spine.seq = snapshot.seq;
        spine.anchorDigest = snapshot.anchorDigest;
        spine.headDigest = snapshot.headDigest;
        spine.events = snapshot.events.map(cloneEvent);
        spine.invariants = [...snapshot.invariants];
        return { ok: true, spine };
    }
}
