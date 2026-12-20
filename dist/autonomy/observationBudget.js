// Frontier observation-action budget: bounded, deterministic resource gate.
// It never executes actions or replaces safety gates and the final-state oracle.
import { boundedInteger as boundedInt } from '../dialects/numbers.js';
import { isRecord } from '../dialects/recordShape.js';
import { createHash } from 'node:crypto';
const DEFAULT_LIMITS = { maxActions: 6, maxMs: 12000, maxNoGain: 3 };
const OBSERVATION_KINDS = new Set(['scroll', 'inspect', 'ask_vlm', 'zoom_inspect', 'switch_window']);
const OUTCOMES = new Set(['progress', 'no_effect', 'regress', 'error']);
function cleanAt(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}
function cleanDhash(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.trim();
    return text === '' ? null : text.slice(0, 128);
}
function emptyKindCounts() {
    return { scroll: 0, inspect: 0, ask_vlm: 0, zoom_inspect: 0, switch_window: 0 };
}
function emptyOutcomeCounts() {
    return { progress: 0, no_effect: 0, regress: 0, error: 0 };
}
function digestSnapshot(snapshot) {
    return createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex');
}
export class ObservationActionBudget {
    limits;
    usedActions = 0;
    startedAt = null;
    lastAt = null;
    previousAt = null;
    previousDhash = null;
    previousObservationDhash = null;
    consecutiveNoGain = 0;
    byKind = emptyKindCounts();
    byOutcome = emptyOutcomeCounts();
    denied = 0;
    lastReason = null;
    frames = [];
    frameSet = new Set();
    observations = [];
    observationSet = new Set();
    constructor(options = {}) {
        this.limits = {
            maxActions: boundedInt(options.maxActions, DEFAULT_LIMITS.maxActions, 1, 64),
            maxMs: boundedInt(options.maxMs, DEFAULT_LIMITS.maxMs, 1, 600000),
            maxNoGain: boundedInt(options.maxNoGain, DEFAULT_LIMITS.maxNoGain, 1, 16),
        };
    }
    check(action, at) {
        try {
            const now = cleanAt(at) ?? this.lastAt ?? this.previousAt ?? 0;
            const remainingActions = Math.max(0, this.limits.maxActions - this.usedActions);
            const elapsedMs = this.startedAt === null ? 0 : Math.max(0, now - this.startedAt);
            const remainingMs = Math.max(0, this.limits.maxMs - elapsedMs);
            if (!isRecord(action) || !OBSERVATION_KINDS.has(action.kind)) {
                return { allowed: true, reason: 'allowed', remainingActions, remainingMs, consecutiveNoGain: this.consecutiveNoGain };
            }
            let reason = 'allowed';
            if (remainingActions <= 0)
                reason = 'action-limit';
            else if (this.startedAt !== null && remainingMs <= 0)
                reason = 'time-limit';
            else if (this.consecutiveNoGain >= this.limits.maxNoGain)
                reason = 'no-gain-limit';
            if (reason !== 'allowed') {
                this.denied++;
                this.lastReason = reason;
            }
            return { allowed: reason === 'allowed', reason, remainingActions, remainingMs, consecutiveNoGain: this.consecutiveNoGain };
        }
        catch {
            this.denied++;
            this.lastReason = 'budget-error';
            return {
                allowed: false,
                reason: 'budget-error',
                remainingActions: Math.max(0, this.limits.maxActions - this.usedActions),
                remainingMs: Math.max(0, this.limits.maxMs - (this.startedAt === null ? 0 : (this.lastAt ?? this.startedAt) - this.startedAt)),
                consecutiveNoGain: this.consecutiveNoGain,
            };
        }
    }
    record(input) {
        try {
            if (!isRecord(input) || !isRecord(input.action) || !OUTCOMES.has(input.outcome))
                return;
            const at = cleanAt(input.at);
            if (at === null)
                return;
            const afterDigest = cleanDhash(input.snapshotDhash);
            const beforeDigest = this.previousDhash;
            this.previousAt = at;
            this.previousDhash = afterDigest;
            if (!OBSERVATION_KINDS.has(input.action.kind))
                return;
            if (this.startedAt === null)
                this.startedAt = at;
            this.lastAt = at;
            this.usedActions++;
            this.byKind[input.action.kind]++;
            this.byOutcome[input.outcome]++;
            let gained = false;
            if (input.action.kind === 'zoom_inspect') {
                const raw = input.observationEvidence;
                const digest = raw !== null && typeof raw === 'object' && raw.domain === 'roi' &&
                    typeof raw.observationDigest === 'string' && /^[0-9a-f]{1,128}$/i.test(raw.observationDigest.trim())
                    ? raw.observationDigest.trim().toLowerCase()
                    : null;
                gained = digest !== null && !this.observationSet.has(digest) && input.outcome !== 'regress' && input.outcome !== 'error';
                this.previousObservationDhash = digest;
                if (digest !== null && !this.observationSet.has(digest)) {
                    this.observationSet.add(digest);
                    this.observations.push(digest);
                    if (this.observations.length > 512) {
                        const dropped = this.observations.shift();
                        this.observationSet.delete(dropped);
                    }
                }
            }
            else {
                const frameChanged = beforeDigest !== null && afterDigest !== null && beforeDigest !== afterDigest;
                if (afterDigest !== null && !this.frameSet.has(afterDigest)) {
                    this.frameSet.add(afterDigest);
                    this.frames.push(afterDigest);
                    if (this.frames.length > 512) {
                        const dropped = this.frames.shift();
                        this.frameSet.delete(dropped);
                    }
                }
                gained = input.outcome === 'progress' && frameChanged;
            }
            this.consecutiveNoGain = gained ? 0 : this.consecutiveNoGain + 1;
        }
        catch {
            // Budget accounting is best-effort; the gate remains fail-closed on check errors.
        }
    }
    snapshot() {
        const elapsedMs = this.startedAt === null ? 0 : Math.max(0, (this.lastAt ?? this.startedAt) - this.startedAt);
        const base = {
            version: 2,
            secretSafe: true,
            enabled: true,
            limits: { ...this.limits },
            usedActions: this.usedActions,
            remainingActions: Math.max(0, this.limits.maxActions - this.usedActions),
            startedAt: this.startedAt,
            lastAt: this.lastAt,
            elapsedMs,
            remainingMs: Math.max(0, this.limits.maxMs - elapsedMs),
            consecutiveNoGain: this.consecutiveNoGain,
            byKind: { ...this.byKind },
            byOutcome: { ...this.byOutcome },
            denied: this.denied,
            lastReason: this.lastReason,
        };
        return { ...base, digest: digestSnapshot(base) };
    }
    reset() {
        this.usedActions = 0;
        this.startedAt = null;
        this.lastAt = null;
        this.previousAt = null;
        this.previousDhash = null;
        this.previousObservationDhash = null;
        this.consecutiveNoGain = 0;
        this.byKind = emptyKindCounts();
        this.byOutcome = emptyOutcomeCounts();
        this.denied = 0;
        this.lastReason = null;
        this.frames = [];
        this.frameSet.clear();
        this.observations = [];
        this.observationSet.clear();
    }
}
