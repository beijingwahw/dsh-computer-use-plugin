// Isolated Behavior Best-of-N orchestration: serial by default, isolated-only parallel.
// The API never starts desktops, browsers, VMs, containers, trainers, or executors.
import { canonicalDigest as digest } from '../contentDigest.js';
import { boundedInteger as boundedInt } from '../dialects/numbers.js';
import { buildBehaviorNarrative, verifyBehaviorNarrative, } from './behaviorNarrative.js';
import { judgeBehaviorNarratives, } from './behaviorNarrativeJudge.js';
import { evaluateCounterfactualJudge, } from './counterfactualJudge.js';
const MIN_ROLLOUTS = 2;
const MAX_ROLLOUTS = 8;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 120000;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
function cleanText(value, max) {
    if (typeof value !== 'string')
        return null;
    const text = value.normalize('NFKC').trim();
    return text !== '' && text.length <= max && !CONTROL_RE.test(text) ? text : null;
}
function cleanCriteria(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 256)
        return null;
    const out = [];
    for (const item of value) {
        const text = cleanText(item, 2000);
        if (text === null)
            return null;
        out.push(text);
    }
    return out;
}
function cleanNamespace(value) {
    if (typeof value !== 'string')
        return null;
    const text = value.normalize('NFKC').trim();
    return text !== '' && text.length <= 128 && !CONTROL_RE.test(text) ? text : null;
}
function resultDigest(result) {
    return digest(result);
}
async function runCandidate(request, candidateId, isolationSnapshotId, timeoutMs) {
    const controller = new AbortController();
    let timedOut = false;
    let timer = null;
    const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            reject(new Error('behavior rollout timeout'));
        }, timeoutMs);
    });
    const invoked = Promise.resolve().then(() => request.runner.run({
        candidateId,
        goal: request.goal,
        successCriteria: [...request.successCriteria],
        ...(isolationSnapshotId !== undefined ? { isolationSnapshotId } : {}),
        signal: controller.signal,
    }));
    const outcome = await Promise.race([invoked, timeout]).then(value => ({ kind: 'output', value }), () => ({ kind: 'error', timedOut }));
    if (timer !== null)
        clearTimeout(timer);
    if (outcome.kind === 'error') {
        return {
            ok: false,
            failure: {
                id: candidateId,
                code: outcome.timedOut ? 'timeout' : 'runner-error',
            },
        };
    }
    const output = outcome.value;
    if (!output || typeof output !== 'object' || !output.result || typeof output.result !== 'object') {
        return { ok: false, failure: { id: candidateId, code: 'invalid-result' } };
    }
    const narrative = buildBehaviorNarrative(output.result, {
        goal: request.goal,
        finalState: output.finalState,
    });
    if (narrative === null)
        return { ok: false, failure: { id: candidateId, code: 'invalid-result' } };
    if (!verifyBehaviorNarrative(narrative))
        return { ok: false, failure: { id: candidateId, code: 'narrative-invalid' } };
    return { ok: true, slot: { id: candidateId, narrative } };
}
/** Run bounded rollouts serially by default; parallel execution requires explicit isolated snapshots. */
export async function runBehaviorBestOfN(request) {
    try {
        if (!request || typeof request !== 'object')
            return null;
        const goal = cleanText(request.goal, 2000);
        const successCriteria = cleanCriteria(request.successCriteria);
        if (goal === null || successCriteria === null)
            return null;
        if (!Number.isSafeInteger(request.rollouts) || request.rollouts < MIN_ROLLOUTS || request.rollouts > MAX_ROLLOUTS)
            return null;
        if (!request.runner || typeof request.runner.run !== 'function' || !request.judge || typeof request.judge.judge !== 'function')
            return null;
        if (request.counterfactual !== undefined) {
            const counterfactual = request.counterfactual;
            if (!counterfactual || !counterfactual.judge || typeof counterfactual.judge.judge !== 'function' ||
                !counterfactual.taskState || !counterfactual.evidenceGraph || !counterfactual.counterfactualSpec)
                return null;
            if (counterfactual.secondJudge !== undefined &&
                (!counterfactual.secondJudge || typeof counterfactual.secondJudge.judge !== 'function'))
                return null;
            const counterfactualGoal = cleanText(counterfactual.counterfactualSpec.goal, 2000);
            const counterfactualCriteria = cleanCriteria(counterfactual.counterfactualSpec.successCriteria);
            if (counterfactualGoal === null || counterfactualCriteria === null)
                return null;
            if (counterfactualGoal === goal && counterfactualCriteria.length === successCriteria.length &&
                counterfactualCriteria.every((item, index) => item === successCriteria[index]))
                return null;
        }
        const concurrency = boundedInt(request.concurrency, 1, 1, MAX_ROLLOUTS);
        const timeoutMs = boundedInt(request.timeoutMs, DEFAULT_TIMEOUT_MS, 1, MAX_TIMEOUT_MS);
        let isolation = 'serial-live';
        let namespace = null;
        if (request.isolation !== undefined) {
            if (request.isolation.mode !== 'isolated-snapshots' || request.isolation.allowConcurrent !== true)
                return null;
            namespace = cleanNamespace(request.isolation.namespace);
            if (namespace === null)
                return null;
            isolation = 'isolated-snapshots';
        }
        if (concurrency > 1 && namespace === null)
            return null;
        const slots = Array.from({ length: request.rollouts }, () => undefined);
        let cursor = 0;
        const worker = async () => {
            while (true) {
                const index = cursor++;
                if (index >= request.rollouts)
                    return;
                const candidateId = `rollout-${index + 1}`;
                const isolationSnapshotId = namespace === null ? undefined : `${namespace}:${candidateId}`;
                slots[index] = await runCandidate(request, candidateId, isolationSnapshotId, timeoutMs);
            }
        };
        await Promise.all(Array.from({ length: concurrency }, () => worker()));
        const completed = [];
        const failures = [];
        for (const item of slots) {
            if (item === undefined)
                failures.push({ id: 'rollout-unknown', code: 'runner-error' });
            else if (item.ok)
                completed.push(item.slot);
            else
                failures.push(item.failure);
        }
        completed.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        failures.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const rawJudgment = completed.length >= MIN_ROLLOUTS
            ? await judgeBehaviorNarratives(completed.map(item => ({ id: item.id, narrative: item.narrative })), request.judge)
            : null;
        const judgment = rawJudgment === null ? null : {
            winnerId: rawJudgment.winnerId,
            confidence: rawJudgment.confidence,
            scores: rawJudgment.scores.map(row => ({ ...row })),
            reasonCodes: [...rawJudgment.reasonCodes],
            concerns: [...rawJudgment.concerns],
            candidateDigests: rawJudgment.candidateDigests.map(row => ({ ...row })),
            digest: rawJudgment.digest,
        };
        let counterfactual;
        if (request.counterfactual !== undefined && completed.length >= MIN_ROLLOUTS) {
            const options = request.counterfactual;
            try {
                counterfactual = await evaluateCounterfactualJudge({
                    candidates: completed.map(item => ({ id: item.id, narrative: item.narrative })),
                    taskState: options.taskState,
                    evidenceGraph: options.evidenceGraph,
                    spec: { goal, successCriteria },
                    counterfactualSpec: options.counterfactualSpec,
                    judge: options.judge,
                    ...(options.secondJudge !== undefined ? { secondJudge: options.secondJudge } : {}),
                    ...(options.probes !== undefined ? { probes: options.probes } : {}),
                    ...(options.options !== undefined ? { options: options.options } : {}),
                });
            }
            catch {
                counterfactual = await evaluateCounterfactualJudge({});
            }
        }
        const result = {
            version: 1,
            goalDigest: digest(goal),
            candidateCount: request.rollouts,
            completedCount: completed.length,
            failedCount: failures.length,
            concurrency,
            isolation,
            candidates: completed.map(item => ({
                id: item.id,
                digest: item.narrative.digest,
                phase: item.narrative.phase,
                steps: item.narrative.steps,
                durationMs: item.narrative.durationMs,
            })),
            failures,
            judgment,
            ...(counterfactual !== undefined ? { counterfactual } : {}),
            successDeclared: false,
            authority: 'relative-preference-only',
        };
        return { ...result, digest: resultDigest(result) };
    }
    catch {
        return null;
    }
}
