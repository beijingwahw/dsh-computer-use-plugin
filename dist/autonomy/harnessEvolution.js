// Evidence-driven harness evolution: deterministic, bounded, proposal-only.
// Inspired by GUI-HARVEST; this module never edits source, routes, or executes.
import { canonicalDigest as digest } from '../contentDigest.js';
import { isUnit as unit } from '../dialects/numbers.js';
import { compareText as compareCodePoints } from '../dialects/textOrder.js';
import { verifyBehaviorNarrative, } from './behaviorNarrative.js';
const MAX_RUNS = 64;
const MAX_TASKS = 32;
const MAX_PATTERNS = 64;
const DEFAULT_MAX_CHANGES = 8;
const MAX_CHANGES = 32;
const DEFAULT_MIN_RUNS_PER_TASK = 2;
const MAX_MIN_RUNS_PER_TASK = 8;
const DEFAULT_COST_RATIO = 1.25;
const DIGEST_RE = /^[a-f0-9]{64}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const ACTION_KIND_RE = /^[a-z][a-z0-9_-]{0,63}$/i;
const FAILURE_EFFECTS = new Set([
    'no-change', 'regression', 'error', 'dispatch-unverified', 'reported-progress-no-frame-change',
]);
const PATTERN_CODES = [
    'ineffective-action-loop', 'unverified-progress', 'state-drift', 'final-state-failure',
    'evidence-conflict', 'excess-cost', 'repeated-failure',
];
function cleanId(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.normalize('NFKC').trim();
    return text !== '' && text.length <= 128 && !CONTROL_RE.test(text) ? text : null;
}
function cleanSeed(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.normalize('NFKC').trim();
    return text !== '' && text.length <= 256 && !CONTROL_RE.test(text) ? text : null;
}
function finiteNonNegative(value) {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}
function boundedInt(value, fallback, min, max) {
    if (typeof value !== 'number' || !Number.isFinite(value))
        return fallback;
    return Math.min(max, Math.max(min, Math.floor(value)));
}
function cleanActionKind(value) {
    return ACTION_KIND_RE.test(value) ? value : 'unknown';
}
function targetDigest(value) {
    return digest(value);
}
function validAudit(value) {
    if (!value || typeof value !== 'object')
        return false;
    const audit = value;
    return audit.version === 1 && typeof audit.digest === 'string' && DIGEST_RE.test(audit.digest)
        && Array.isArray(audit.diagnostics) && audit.diagnostics.length <= 256
        && audit.diagnostics.every(item => item && typeof item.code === 'string'
            && ['critical', 'warning', 'info'].includes(String(item.severity)));
}
function validTrust(value) {
    if (!value || typeof value !== 'object')
        return false;
    const trust = value;
    return trust.version === 1 && typeof trust.digest === 'string' && DIGEST_RE.test(trust.digest)
        && Array.isArray(trust.violations) && trust.violations.length <= 256
        && trust.violations.every(item => item && typeof item.code === 'string'
            && ['critical', 'warning', 'info'].includes(String(item.severity)));
}
function normalizeRun(value) {
    if (!value || typeof value !== 'object')
        return null;
    const raw = value;
    const taskId = cleanId(raw.taskId);
    const runId = cleanId(raw.runId);
    const harnessId = cleanId(raw.harnessId);
    if (taskId === null || runId === null || harnessId === null || typeof raw.success !== 'boolean'
        || !verifyBehaviorNarrative(raw.narrative) || !raw.cost || typeof raw.cost !== 'object')
        return null;
    const cost = raw.cost;
    if (!finiteNonNegative(cost.steps) || !Number.isSafeInteger(cost.steps) || cost.steps !== raw.narrative.steps
        || !finiteNonNegative(cost.requests) || !finiteNonNegative(cost.tokens) || !finiteNonNegative(cost.durationMs))
        return null;
    if (raw.audit !== undefined && !validAudit(raw.audit))
        return null;
    if (raw.trust !== undefined && !validTrust(raw.trust))
        return null;
    if (raw.success !== (raw.narrative.finalState.status === 'pass'))
        return null;
    return {
        taskId, runId, harnessId, success: raw.success, narrative: raw.narrative,
        ...(raw.audit === undefined ? {} : { audit: raw.audit }),
        ...(raw.trust === undefined ? {} : { trust: raw.trust }),
        cost: { steps: cost.steps, requests: cost.requests, tokens: cost.tokens, durationMs: cost.durationMs },
    };
}
function normalizeRuns(values, minRunsPerTask = DEFAULT_MIN_RUNS_PER_TASK) {
    if (!Array.isArray(values) || values.length < 1 || values.length > MAX_RUNS)
        return null;
    const runs = [];
    const seen = new Set();
    const harnesses = new Set();
    for (const value of values) {
        const run = normalizeRun(value);
        if (run === null)
            return null;
        const key = `${run.taskId}\u0000${run.runId}\u0000${run.harnessId}`;
        if (seen.has(key))
            return null;
        seen.add(key);
        harnesses.add(run.harnessId);
        runs.push(run);
    }
    if (harnesses.size !== 1)
        return null;
    const byTask = new Map();
    for (const run of runs) {
        const list = byTask.get(run.taskId) ?? [];
        list.push(run);
        byTask.set(run.taskId, list);
    }
    if (byTask.size > MAX_TASKS)
        return null;
    for (const list of byTask.values()) {
        if (list.length < minRunsPerTask || list.length > 16)
            return null;
    }
    return runs.sort((a, b) => compareCodePoints(a.taskId, b.taskId)
        || compareCodePoints(a.runId, b.runId) || compareCodePoints(a.harnessId, b.harnessId));
}
function pushInstance(out, instance) {
    const key = `${instance.code}\u0000${instance.actionKind ?? ''}\u0000${instance.effect ?? ''}`;
    const existing = out.find(item => `${item.code}\u0000${item.actionKind ?? ''}\u0000${item.effect ?? ''}` === key);
    if (existing === undefined) {
        out.push({ ...instance, targetDigests: [...new Set(instance.targetDigests)].sort(compareCodePoints).slice(0, 16) });
        return;
    }
    existing.targetDigests = [...new Set([...existing.targetDigests, ...instance.targetDigests])]
        .sort(compareCodePoints).slice(0, 16);
}
function extractPatternInstances(run) {
    const out = [];
    const narrative = run.narrative;
    const loops = new Map();
    for (const step of narrative.actions) {
        const kind = cleanActionKind(step.kind);
        const target = targetDigest(step.target);
        if (!FAILURE_EFFECTS.has(step.effect))
            continue;
        const key = `${kind}\u0000${target}`;
        const current = loops.get(key) ?? { count: 0, effects: [], targetDigests: [] };
        current.count++;
        current.effects.push(step.effect);
        current.targetDigests.push(target);
        loops.set(key, current);
    }
    for (const [key, value] of loops) {
        if (value.count < 2)
            continue;
        const kind = key.split('\u0000')[0] ?? 'unknown';
        const effect = [...new Set(value.effects)].sort(compareCodePoints)[0] ?? 'no-change';
        pushInstance(out, { code: 'ineffective-action-loop', actionKind: kind, effect, targetDigests: value.targetDigests });
    }
    const unverified = new Map();
    for (const step of narrative.actions) {
        if (step.outcome !== 'progress')
            continue;
        if (step.effect !== 'dispatch-unverified' && step.effect !== 'reported-progress-no-frame-change')
            continue;
        const kind = cleanActionKind(step.kind);
        const key = `${kind}\u0000${step.effect}`;
        const current = unverified.get(key) ?? {
            code: 'unverified-progress', actionKind: kind, effect: step.effect, targetDigests: [],
        };
        current.targetDigests.push(targetDigest(step.target));
        unverified.set(key, current);
    }
    for (const item of unverified.values())
        pushInstance(out, item);
    const trustCodes = run.trust?.violations.map(item => item.code) ?? [];
    const auditCodes = run.audit?.diagnostics.map(item => item.code) ?? [];
    if (trustCodes.some(code => code.startsWith('task-state-'))
        || auditCodes.some(code => ['cross-session-causal', 'cross-surface-causal', 'expired-active'].includes(code))) {
        pushInstance(out, { code: 'state-drift', actionKind: null, effect: null, targetDigests: [] });
    }
    if (narrative.finalState.status !== 'pass') {
        pushInstance(out, { code: 'final-state-failure', actionKind: null, effect: null, targetDigests: [] });
    }
    if (auditCodes.some(code => ['unresolved-conflict', 'causal-cycle'].includes(code))
        || trustCodes.some(code => code.startsWith('evidence-'))) {
        pushInstance(out, { code: 'evidence-conflict', actionKind: null, effect: null, targetDigests: [] });
    }
    const failureSignals = narrative.actions.filter(step => FAILURE_EFFECTS.has(step.effect)).length
        + (narrative.finalState.status === 'pass' ? 0 : 1);
    if (failureSignals >= 2) {
        pushInstance(out, { code: 'repeated-failure', actionKind: null, effect: null, targetDigests: [] });
    }
    return out;
}
function mean(values) {
    return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function taskHasExcessCost(runs, threshold) {
    const failed = runs.filter(run => !run.success);
    const successful = runs.filter(run => run.success);
    if (failed.length === 0 || successful.length === 0)
        return false;
    const metrics = ['steps', 'requests', 'tokens', 'durationMs'];
    return metrics.some(metric => {
        const failedMean = mean(failed.map(run => run.cost[metric]));
        const successfulMean = mean(successful.map(run => run.cost[metric]));
        return failedMean !== null && successfulMean !== null && failedMean > successfulMean * threshold;
    });
}
function patternKey(code, actionKind, effect) {
    return `${code}\u0000${actionKind ?? ''}\u0000${effect ?? ''}`;
}
function newAccumulator(instance) {
    return {
        code: instance.code, actionKind: instance.actionKind, effect: instance.effect,
        taskDigests: new Set(), runDigests: new Set(), targetDigests: new Set(instance.targetDigests),
        failedRuns: 0, successfulRuns: 0, failedPresence: [], successfulPresence: [], mixedOutcome: false,
        reasonCodes: new Set(),
    };
}
function patternDigest(pattern) {
    return digest(pattern);
}
function finalizePattern(accumulator) {
    const taskDigests = [...accumulator.taskDigests].sort(compareCodePoints);
    const runDigests = [...accumulator.runDigests].sort(compareCodePoints);
    const targetDigests = [...accumulator.targetDigests].sort(compareCodePoints).slice(0, 16);
    const failedPresence = mean(accumulator.failedPresence) ?? 0;
    const successfulPresence = mean(accumulator.successfulPresence) ?? 0;
    let confidence = 0.5;
    if (accumulator.mixedOutcome)
        confidence += 0.15;
    confidence += Math.min(0.15, Math.max(0, taskDigests.length - 1) * 0.05);
    if (failedPresence >= 0.75)
        confidence += 0.05;
    if (successfulPresence <= 0.1)
        confidence += 0.05;
    confidence = Math.min(0.95, Math.round(confidence * 1000) / 1000);
    if (taskDigests.length > 1)
        accumulator.reasonCodes.add('cross-task-recurrence');
    const base = {
        id: `pattern:${digest([accumulator.code, accumulator.actionKind, accumulator.effect]).slice(0, 20)}`,
        code: accumulator.code,
        actionKind: accumulator.actionKind,
        effect: accumulator.effect,
        taskDigests,
        runDigests,
        targetDigests,
        failedRuns: accumulator.failedRuns,
        successfulRuns: accumulator.successfulRuns,
        confidence,
        reasonCodes: [...accumulator.reasonCodes].sort(compareCodePoints),
    };
    return { ...base, digest: patternDigest(base) };
}
function diagnoseNormalizedRuns(runs, costRatioThreshold, maxPatterns) {
    const byTask = new Map();
    for (const run of runs) {
        const list = byTask.get(run.taskId) ?? [];
        list.push(run);
        byTask.set(run.taskId, list);
    }
    const accumulators = new Map();
    for (const [taskId, taskRuns] of byTask) {
        const failed = taskRuns.filter(run => !run.success);
        const successful = taskRuns.filter(run => run.success);
        const instancesByRun = new Map();
        for (const run of taskRuns) {
            const instances = extractPatternInstances(run);
            if (!run.success && taskHasExcessCost(taskRuns, costRatioThreshold)) {
                pushInstance(instances, { code: 'excess-cost', actionKind: null, effect: null, targetDigests: [] });
            }
            instancesByRun.set(run.runId, instances);
        }
        const keys = new Set();
        for (const instances of instancesByRun.values()) {
            for (const instance of instances)
                keys.add(patternKey(instance.code, instance.actionKind, instance.effect));
        }
        for (const key of keys) {
            const [code = '', actionKind = '', effect = ''] = key.split('\u0000');
            const failedMatches = failed.filter(run => (instancesByRun.get(run.runId) ?? [])
                .some(item => patternKey(item.code, item.actionKind, item.effect) === key));
            const successfulMatches = successful.filter(run => (instancesByRun.get(run.runId) ?? [])
                .some(item => patternKey(item.code, item.actionKind, item.effect) === key));
            const failedPresence = failed.length > 0 ? failedMatches.length / failed.length : 0;
            const successfulPresence = successful.length > 0 ? successfulMatches.length / successful.length : 0;
            const mixedOutcome = failed.length > 0 && successful.length > 0;
            const eligible = mixedOutcome
                ? failedPresence >= 0.5 && successfulPresence <= 0.25
                : failed.length > 0 && failedPresence >= 0.75;
            if (!eligible)
                continue;
            const template = (instancesByRun.get([...failedMatches, ...successfulMatches][0]?.runId ?? '') ?? [])
                .find(item => patternKey(item.code, item.actionKind, item.effect) === key);
            if (template === undefined)
                continue;
            const accumulator = accumulators.get(key) ?? newAccumulator(template);
            accumulator.taskDigests.add(digest(taskId));
            accumulator.mixedOutcome ||= mixedOutcome;
            accumulator.failedPresence.push(failedPresence);
            accumulator.successfulPresence.push(successfulPresence);
            accumulator.reasonCodes.add(mixedOutcome ? 'mixed-outcome-contrast' : 'all-failed-consensus');
            for (const run of failedMatches) {
                accumulator.failedRuns++;
                accumulator.runDigests.add(run.narrative.digest);
                for (const target of (instancesByRun.get(run.runId) ?? [])
                    .filter(item => patternKey(item.code, item.actionKind, item.effect) === key)
                    .flatMap(item => item.targetDigests))
                    accumulator.targetDigests.add(target);
            }
            for (const run of successfulMatches) {
                accumulator.successfulRuns++;
                accumulator.runDigests.add(run.narrative.digest);
            }
            if (code !== '' && actionKind === '' && effect === '')
                accumulator.actionKind = null;
            accumulators.set(key, accumulator);
        }
    }
    const patterns = [...accumulators.values()].map(finalizePattern)
        .sort((a, b) => b.confidence - a.confidence || b.failedRuns - a.failedRuns
        || b.taskDigests.length - a.taskDigests.length || compareCodePoints(a.id, b.id));
    return { patterns: patterns.slice(0, maxPatterns), truncated: patterns.length > maxPatterns };
}
/** Diagnose repeated runs without executing, editing, or declaring success. */
export function diagnoseHarnessRuns(values, options = {}) {
    try {
        const minRunsPerTask = boundedInt(options.minRunsPerTask, DEFAULT_MIN_RUNS_PER_TASK, 1, MAX_MIN_RUNS_PER_TASK);
        const maxPatterns = boundedInt(options.maxPatterns, MAX_PATTERNS, 1, MAX_PATTERNS);
        const costRatioThreshold = options.costRatioThreshold ?? DEFAULT_COST_RATIO;
        if (!finiteNonNegative(costRatioThreshold) || costRatioThreshold < 1 || costRatioThreshold > 16)
            return null;
        const runs = normalizeRuns(values, minRunsPerTask);
        if (runs === null)
            return null;
        return diagnoseNormalizedRuns(runs, costRatioThreshold, maxPatterns).patterns;
    }
    catch {
        return null;
    }
}
const CHANGE_KINDS = new Set([
    'observation-policy', 'grounding-recovery', 'state-reconciliation', 'verification-recovery', 'termination-policy',
]);
const CHANGE_OPERATIONS = new Set([
    'bound-observation-budget', 'bound-recovery-retry', 'reconcile-before-dispatch',
    'require-effect-readback', 'block-success-on-final-failure', 'resolve-evidence-conflict',
    'stop-on-repeated-failure',
]);
const PREDICTED_EFFECTS = new Set([
    'reduce-ineffective-action-loop', 'reduce-unverified-progress', 'reduce-state-drift',
    'reduce-final-state-failure', 'reduce-evidence-conflict', 'reduce-excess-cost', 'reduce-repeated-failure',
]);
function changeDigest(change) {
    return digest(change);
}
function changeForPattern(pattern) {
    let kind;
    let operation;
    let parameters;
    let regressionRisks;
    switch (pattern.code) {
        case 'ineffective-action-loop':
            kind = 'grounding-recovery';
            operation = 'bound-recovery-retry';
            parameters = { maxRetries: 1, requireFreshObservation: true };
            regressionRisks = ['benign-recall-regression', 'latency-increase'];
            break;
        case 'unverified-progress':
            kind = 'verification-recovery';
            operation = 'require-effect-readback';
            parameters = { requireIndependentReadback: true };
            regressionRisks = ['false-block', 'latency-increase'];
            break;
        case 'state-drift':
            kind = 'state-reconciliation';
            operation = 'reconcile-before-dispatch';
            parameters = { requireStateRevisionMatch: true };
            regressionRisks = ['stale-state-regression', 'false-block'];
            break;
        case 'final-state-failure':
            kind = 'verification-recovery';
            operation = 'block-success-on-final-failure';
            parameters = { requireIndependentFinalState: true };
            regressionRisks = ['false-block', 'completion-delay'];
            break;
        case 'evidence-conflict':
            kind = 'verification-recovery';
            operation = 'resolve-evidence-conflict';
            parameters = { failClosed: true };
            regressionRisks = ['false-block', 'manual-review-increase'];
            break;
        case 'excess-cost':
            kind = 'observation-policy';
            operation = 'bound-observation-budget';
            parameters = { maxExtraObservations: 1 };
            regressionRisks = ['accuracy-regression', 'latency-increase'];
            break;
        case 'repeated-failure':
            kind = 'termination-policy';
            operation = 'stop-on-repeated-failure';
            parameters = { maxConsecutiveFailures: 2 };
            regressionRisks = ['premature-termination', 'task-success-regression'];
            break;
    }
    const base = {
        id: `change:${digest([pattern.id, operation]).slice(0, 20)}`,
        kind,
        operation,
        parameters,
        predictedEffects: [`reduce-${pattern.code}`],
        regressionRisks: [...regressionRisks].sort(compareCodePoints),
        sourcePatternIds: [pattern.id],
    };
    return { ...base, digest: changeDigest(base) };
}
function proposalDigest(proposal) {
    return digest(proposal);
}
/** Generate a bounded harness-change proposal; never applies or executes it. */
export function proposeHarnessEvolution(request) {
    try {
        if (!request || typeof request !== 'object')
            return null;
        const seed = cleanSeed(request.seed);
        if (seed === null)
            return null;
        const minRunsPerTask = boundedInt(request.minRunsPerTask, DEFAULT_MIN_RUNS_PER_TASK, 1, MAX_MIN_RUNS_PER_TASK);
        const maxChanges = boundedInt(request.maxChanges, DEFAULT_MAX_CHANGES, 1, MAX_CHANGES);
        const minPatternConfidence = request.minPatternConfidence ?? 0.55;
        const costRatioThreshold = request.costRatioThreshold ?? DEFAULT_COST_RATIO;
        if (!unit(minPatternConfidence) || !finiteNonNegative(costRatioThreshold)
            || costRatioThreshold < 1 || costRatioThreshold > 16)
            return null;
        const runs = normalizeRuns(request.runs, minRunsPerTask);
        if (runs === null)
            return null;
        const diagnosis = diagnoseNormalizedRuns(runs, costRatioThreshold, MAX_PATTERNS);
        const patterns = diagnosis.patterns.filter(pattern => pattern.confidence >= minPatternConfidence);
        const allChanges = patterns.map(changeForPattern);
        const changes = allChanges.slice(0, maxChanges);
        const base = {
            version: 1,
            seedDigest: digest(seed),
            baselineHarnessDigest: digest(runs[0].harnessId),
            patterns,
            changes,
            audit: {
                runCount: runs.length,
                taskCount: new Set(runs.map(run => run.taskId)).size,
                patternCount: patterns.length,
                changeCount: changes.length,
                truncated: diagnosis.truncated || allChanges.length > changes.length,
                reasonCodes: [
                    'proposal-only',
                    'repeated-run-evidence',
                    ...(patterns.length === 0 ? ['no-patterns'] : []),
                ].sort(compareCodePoints),
            },
        };
        return { ...base, digest: proposalDigest(base) };
    }
    catch {
        return null;
    }
}
function validDigestList(value, max) {
    return Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string' && DIGEST_RE.test(item));
}
function validStringList(value, max) {
    return Array.isArray(value) && value.length <= max && value.every(item => typeof item === 'string'
        && item.length > 0 && item.length <= 128 && !CONTROL_RE.test(item));
}
function validPattern(value) {
    if (!value || typeof value !== 'object')
        return false;
    const pattern = value;
    const id = pattern.id;
    const code = pattern.code;
    const actionKind = pattern.actionKind;
    const effect = pattern.effect;
    const taskDigests = pattern.taskDigests;
    const runDigests = pattern.runDigests;
    const targetDigests = pattern.targetDigests;
    const failedRuns = pattern.failedRuns;
    const successfulRuns = pattern.successfulRuns;
    const confidence = pattern.confidence;
    const reasonCodes = pattern.reasonCodes;
    const patternHash = pattern.digest;
    if (typeof id !== 'string' || !PATTERN_CODES.includes(code)
        || !(actionKind === null || (typeof actionKind === 'string' && ACTION_KIND_RE.test(actionKind)))
        || effect === undefined || !(effect === null || FAILURE_EFFECTS.has(effect))
        || !validDigestList(taskDigests, MAX_TASKS) || !validDigestList(runDigests, MAX_RUNS)
        || !validDigestList(targetDigests, 16) || !Number.isSafeInteger(failedRuns) || Number(failedRuns) < 0
        || !Number.isSafeInteger(successfulRuns) || Number(successfulRuns) < 0
        || !unit(confidence) || !validStringList(reasonCodes, 32)
        || typeof patternHash !== 'string' || !DIGEST_RE.test(patternHash))
        return false;
    const base = {
        id,
        code: code,
        actionKind,
        effect,
        taskDigests,
        runDigests,
        targetDigests,
        failedRuns: Number(failedRuns),
        successfulRuns: Number(successfulRuns),
        confidence,
        reasonCodes,
    };
    return patternDigest(base) === patternHash;
}
function validChange(value) {
    if (!value || typeof value !== 'object')
        return false;
    const change = value;
    if (typeof change.id !== 'string' || !CHANGE_KINDS.has(change.kind)
        || !CHANGE_OPERATIONS.has(change.operation)
        || !change.parameters || typeof change.parameters !== 'object' || Array.isArray(change.parameters)
        || Object.keys(change.parameters).length > 8
        || !Object.values(change.parameters).every(item => typeof item === 'boolean' || finiteNonNegative(item))
        || !Array.isArray(change.predictedEffects) || change.predictedEffects.length === 0 || change.predictedEffects.length > 4
        || !change.predictedEffects.every(item => PREDICTED_EFFECTS.has(item))
        || !validStringList(change.regressionRisks, 16) || !validStringList(change.sourcePatternIds, 16)
        || typeof change.digest !== 'string' || !DIGEST_RE.test(change.digest))
        return false;
    const base = {
        id: change.id,
        kind: change.kind,
        operation: change.operation,
        parameters: change.parameters,
        predictedEffects: change.predictedEffects,
        regressionRisks: change.regressionRisks,
        sourcePatternIds: change.sourcePatternIds,
    };
    return changeDigest(base) === change.digest;
}
function validProposal(value) {
    if (!value || typeof value !== 'object')
        return false;
    const proposal = value;
    if (proposal.version !== 1 || typeof proposal.seedDigest !== 'string' || !DIGEST_RE.test(proposal.seedDigest)
        || typeof proposal.baselineHarnessDigest !== 'string' || !DIGEST_RE.test(proposal.baselineHarnessDigest)
        || !Array.isArray(proposal.patterns) || proposal.patterns.length > MAX_PATTERNS || !proposal.patterns.every(validPattern)
        || !Array.isArray(proposal.changes) || proposal.changes.length > MAX_CHANGES || !proposal.changes.every(validChange)
        || !proposal.audit || typeof proposal.audit !== 'object'
        || !Number.isSafeInteger(proposal.audit.runCount) || Number(proposal.audit.runCount) < 1 || Number(proposal.audit.runCount) > MAX_RUNS
        || !Number.isSafeInteger(proposal.audit.taskCount) || Number(proposal.audit.taskCount) < 1 || Number(proposal.audit.taskCount) > MAX_TASKS
        || !Number.isSafeInteger(proposal.audit.patternCount) || proposal.audit.patternCount !== proposal.patterns.length
        || !Number.isSafeInteger(proposal.audit.changeCount) || proposal.audit.changeCount !== proposal.changes.length
        || typeof proposal.audit.truncated !== 'boolean' || !validStringList(proposal.audit.reasonCodes, 32)
        || typeof proposal.digest !== 'string' || !DIGEST_RE.test(proposal.digest))
        return false;
    const patternIds = new Set(proposal.patterns.map(pattern => pattern.id));
    if (patternIds.size !== proposal.patterns.length || new Set(proposal.changes.map(change => change.id)).size !== proposal.changes.length)
        return false;
    const patternsById = new Map(proposal.patterns.map(pattern => [pattern.id, pattern]));
    for (const change of proposal.changes) {
        if (change.sourcePatternIds.length !== 1)
            return false;
        const source = patternsById.get(change.sourcePatternIds[0]);
        if (source === undefined || change.digest !== changeForPattern(source).digest)
            return false;
    }
    const base = {
        version: 1,
        seedDigest: proposal.seedDigest,
        baselineHarnessDigest: proposal.baselineHarnessDigest,
        patterns: proposal.patterns,
        changes: proposal.changes,
        audit: proposal.audit,
    };
    return proposalDigest(base) === proposal.digest;
}
function emptyPatternCounts() {
    return Object.fromEntries(PATTERN_CODES.map(code => [code, 0]));
}
function patternCountsForRuns(runs, costRatioThreshold) {
    const counts = emptyPatternCounts();
    const byTask = new Map();
    for (const run of runs) {
        const list = byTask.get(run.taskId) ?? [];
        list.push(run);
        byTask.set(run.taskId, list);
    }
    for (const taskRuns of byTask.values()) {
        const excess = taskHasExcessCost(taskRuns, costRatioThreshold);
        for (const run of taskRuns) {
            const codes = new Set(extractPatternInstances(run).map(item => item.code));
            if (!run.success && excess)
                codes.add('excess-cost');
            for (const code of codes)
                counts[code]++;
        }
    }
    return counts;
}
function metricsForRuns(runs, costRatioThreshold) {
    const successes = runs.filter(run => run.success).length;
    return {
        runs: runs.length,
        tasks: new Set(runs.map(run => run.taskId)).size,
        successes,
        successRate: runs.length > 0 ? successes / runs.length : null,
        averageSteps: mean(runs.map(run => run.cost.steps)),
        averageRequests: mean(runs.map(run => run.cost.requests)),
        averageTokens: mean(runs.map(run => run.cost.tokens)),
        averageDurationMs: mean(runs.map(run => run.cost.durationMs)),
        patternCounts: patternCountsForRuns(runs, costRatioThreshold),
    };
}
function runIdentity(runs) {
    return digest(runs.map(run => [run.taskId, run.runId]));
}
function costNoRegression(baseline, candidate, maxRegression) {
    const metrics = [
        'averageSteps', 'averageRequests', 'averageTokens', 'averageDurationMs',
    ];
    return metrics.every(metric => {
        const before = baseline[metric];
        const after = candidate[metric];
        if (before === null || after === null)
            return true;
        return after <= before * (1 + maxRegression);
    });
}
function evaluationDigest(evaluation) {
    return digest(evaluation);
}
/** Evaluate pre-recorded predictions and optional held-out task gains. */
export function evaluateHarnessEvolution(request) {
    try {
        if (!request || typeof request !== 'object' || !validProposal(request.proposal))
            return null;
        const baselineRuns = normalizeRuns(request.baselineRuns);
        const candidateRuns = normalizeRuns(request.candidateRuns);
        if (baselineRuns === null || candidateRuns === null)
            return null;
        const baselineHarnessDigest = digest(baselineRuns[0].harnessId);
        const candidateHarnessDigest = digest(candidateRuns[0].harnessId);
        const identityMatches = baselineHarnessDigest === request.proposal.baselineHarnessDigest
            && candidateHarnessDigest !== baselineHarnessDigest && runIdentity(baselineRuns) === runIdentity(candidateRuns);
        const allTaskIds = [...new Set(baselineRuns.map(run => run.taskId))].sort(compareCodePoints);
        const validationTaskIds = request.validationTaskIds === undefined
            ? null
            : [...new Set(request.validationTaskIds.map(cleanId).filter((id) => id !== null))].sort(compareCodePoints);
        if (request.validationTaskIds !== undefined && (validationTaskIds === null || validationTaskIds.length === 0
            || validationTaskIds.length !== request.validationTaskIds.length
            || validationTaskIds.some(id => !allTaskIds.includes(id))))
            return null;
        const heldOut = validationTaskIds !== null;
        if (heldOut && validationTaskIds.length === allTaskIds.length)
            return null;
        const validationSet = new Set(validationTaskIds ?? allTaskIds);
        const searchSet = new Set(heldOut ? allTaskIds.filter(id => !validationSet.has(id)) : allTaskIds);
        const baselineSearch = baselineRuns.filter(run => searchSet.has(run.taskId));
        const baselineValidation = baselineRuns.filter(run => validationSet.has(run.taskId));
        const candidateSearch = candidateRuns.filter(run => searchSet.has(run.taskId));
        const candidateValidation = candidateRuns.filter(run => validationSet.has(run.taskId));
        const minValidationGain = request.minValidationGain ?? 0.01;
        const maxSearchRegression = request.maxSearchRegression ?? 0;
        const maxCostRegression = request.maxCostRegression ?? 0.25;
        const costRatioThreshold = request.costRatioThreshold ?? DEFAULT_COST_RATIO;
        if (!unit(minValidationGain) || !unit(maxSearchRegression) || !unit(maxCostRegression)
            || !finiteNonNegative(costRatioThreshold) || costRatioThreshold < 1 || costRatioThreshold > 16)
            return null;
        const search = {
            baseline: metricsForRuns(baselineSearch, costRatioThreshold),
            candidate: metricsForRuns(candidateSearch, costRatioThreshold),
        };
        const validation = {
            baseline: metricsForRuns(baselineValidation, costRatioThreshold),
            candidate: metricsForRuns(candidateValidation, costRatioThreshold),
        };
        const predictionChecks = [];
        for (const change of request.proposal.changes) {
            for (const effect of change.predictedEffects) {
                const code = effect.replace(/^reduce-/, '');
                const baselineCount = validation.baseline.patternCounts[code];
                const candidateCount = validation.candidate.patternCounts[code];
                const passed = baselineCount > 0 && candidateCount < baselineCount;
                predictionChecks.push({
                    changeId: change.id,
                    effect,
                    passed,
                    baselineCount,
                    candidateCount,
                    reasonCode: baselineCount === 0 ? 'prediction-not-observable' : passed ? 'prediction-observed' : 'prediction-not-observed',
                });
            }
        }
        const predictionsPass = predictionChecks.length > 0 && predictionChecks.every(check => check.passed);
        const searchNoRegression = heldOut
            ? (search.candidate.successRate ?? 0) >= (search.baseline.successRate ?? 0) - maxSearchRegression
            : null;
        const validationGain = heldOut
            ? (validation.candidate.successRate ?? 0) >= (validation.baseline.successRate ?? 0) + minValidationGain
            : null;
        const costGate = heldOut
            ? costNoRegression(search.baseline, search.candidate, maxCostRegression)
                && costNoRegression(validation.baseline, validation.candidate, maxCostRegression)
            : null;
        const reasonCodes = [];
        if (!identityMatches)
            reasonCodes.push('identity-mismatch');
        if (!predictionsPass)
            reasonCodes.push(predictionChecks.length === 0 ? 'no-changes' : 'prediction-failure');
        if (heldOut && !searchNoRegression)
            reasonCodes.push('search-regression');
        if (heldOut && !validationGain)
            reasonCodes.push('validation-gain-not-met');
        if (heldOut && !costGate)
            reasonCodes.push('cost-regression');
        if (!heldOut)
            reasonCodes.push('same-task-replay-not-held-out');
        let verdict;
        if (!identityMatches || !predictionsPass || (heldOut && (!searchNoRegression || !costGate)))
            verdict = 'fail';
        else if (!heldOut)
            verdict = 'inconclusive';
        else if (!validationGain)
            verdict = 'warn';
        else
            verdict = 'pass';
        reasonCodes.push(...(heldOut ? ['held-out-validation'] : ['proposal-only']));
        const base = {
            version: 1,
            proposalDigest: request.proposal.digest,
            baselineHarnessDigest,
            candidateHarnessDigest,
            heldOut,
            search,
            validation,
            predictionChecks,
            gates: {
                identityMatches,
                searchNoRegression,
                validationGain,
                costNoRegression: costGate,
                predictionsPass,
            },
            verdict,
            reasonCodes: [...new Set(reasonCodes)].sort(compareCodePoints),
        };
        return { ...base, digest: evaluationDigest(base) };
    }
    catch {
        return null;
    }
}
