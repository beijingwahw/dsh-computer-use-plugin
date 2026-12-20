import { isDeepStrictEqual } from 'node:util';
import { settlementBinding, SettlementDisagreement } from './browserSettlement.js';
import { isAbsolute, normalize } from 'node:path';
import { readBoundedFinalStateFile, StateFileReplaced } from './finalStateObserver.js';
import { parseStateDocument, projectSavedFields, projectState, projectSteps, projectTransfer, STATE_BYTES } from './stateDelta.js';
// No waiting queue with a stale baseline. Covers one plugin process only.
const active = new Set();
function reserve(target, source, file, operation) {
    const path = file && normalize(file);
    const keys = ['target:' + target];
    if (source)
        keys.push(source);
    if (typeof operation === 'string')
        keys.push('operation:' + operation);
    if (path)
        keys.push('file:' + (process.platform === 'win32' ? path.toLowerCase() : path));
    if (keys.some(k => active.has(k)))
        throw new Error('State already in use');
    keys.forEach(k => active.add(k));
    return () => keys.forEach(k => active.delete(k));
}
function localPath(value) {
    return typeof value === 'string' && value.length <= 32768 && isAbsolute(value) &&
        !/^[\\/]{2}|[\p{Cc}\p{Cf}]/u.test(value) &&
        (process.platform !== 'win32' || /^[A-Za-z]:[\\/]/.test(value));
}
async function readLocal(path) {
    return new TextDecoder('utf-8', { fatal: true }).decode(await readBoundedFinalStateFile(path, STATE_BYTES));
}
// Only timeouts raised here may preserve earlier, complete evidence.
// Adapter exceptions (including an error with the same text) are not timeouts.
class ObservationTimeout extends Error {
}
class ObservationConflict extends Error {
    status;
    constructor(status) { super(status); this.status = status; }
}
async function limited(deadline, fn) {
    const start = performance.now();
    const left = Math.min(800, deadline - start);
    if (!(left > 0))
        throw new ObservationTimeout('Observation expired');
    const abort = new AbortController();
    let timer;
    try {
        const result = await Promise.race([
            Promise.resolve().then(() => fn(abort.signal)),
            new Promise((_, reject) => {
                timer = setTimeout(() => { reject(new ObservationTimeout('Observation timed out')); abort.abort(); }, left);
            }),
        ]);
        if (performance.now() >= start + left)
            throw new ObservationTimeout('Observation expired');
        return result;
    }
    finally {
        clearTimeout(timer);
    }
}
async function openBinding(path, source, goal, pageUrl, deadline, target, sequenceLength) {
    const configured = path !== '' && path !== undefined;
    const form = typeof sequenceLength === 'object' ? sequenceLength : undefined;
    const requireSaved = form?.verifySaved !== undefined;
    const fields = form?.fields && structuredClone(form.fields);
    if (!configured && source === undefined) {
        if (requireSaved)
            throw new Error('Browser state binding unavailable');
        return undefined;
    }
    if (!Number.isFinite(deadline))
        throw new Error('Invalid state source');
    let release;
    try {
        const file = configured && localPath(path) ? path : null;
        if (configured && !file)
            throw new Error();
        if (source !== undefined && (!source || typeof source.read !== 'function'))
            throw new Error();
        const sourcePlan = source?.plan;
        const plan = file ? await limited(deadline, () => readLocal(file)) : sourcePlan;
        const spec = parseStateDocument(plan);
        const observed = typeof sequenceLength === 'object' ? sequenceLength?.transfer : undefined;
        const review = typeof sequenceLength === 'object' && sequenceLength.review === true;
        // Both endings of a mixed form need an explicit slot per field.
        // A final-only plan cannot authorize intermediate autosaves.
        if (typeof sequenceLength === 'object' && sequenceLength.review !== undefined &&
            (typeof sequenceLength.review !== 'boolean' || spec.version !== 2 || observed))
            throw new Error();
        const saved = spec.version === 4;
        if (requireSaved && !saved || saved && (!fields || fields.length !== form?.textFields || observed || review))
            throw new Error();
        const linked = spec.version === 3;
        const staged = spec.version === 2 || linked || saved;
        const settleMs = saved && spec.settleMs !== undefined ? spec.settleMs : 500;
        if (typeof settleMs !== 'number' || !Number.isSafeInteger(settleMs) || settleMs < 150 || settleMs > 1500)
            throw new Error();
        if (form?.verifySaved === 'commit' && spec.commit === undefined)
            throw new Error();
        if (spec.replaces !== undefined && (form?.verifySaved !== 'commit' || !source?.settlement || !target))
            throw new Error();
        const keys = saved ? ['record', 'revision', 'fields', 'settleMs', 'commit', 'replaces'] : linked ? ['copies', 'commit', 'timing'] : [staged ? 'steps' : 'changes'];
        if (linked && (!observed || typeof sequenceLength !== 'object' || observed.length !== sequenceLength.textFields))
            throw new Error();
        if ((!staged && spec.version !== 1) || spec.goal !== goal || spec.pageUrl !== pageUrl ||
            Object.keys(spec).some(k => !['version', 'goal', 'pageUrl', ...keys, 'stateFile'].includes(k)))
            throw new Error();
        const { stateFile, ...declaration } = spec;
        if (file ? !localPath(stateFile) || stateFile === file : stateFile !== undefined)
            throw new Error();
        if (file && source && !isDeepStrictEqual(declaration, parseStateDocument(sourcePlan)))
            throw new Error();
        if (target !== undefined)
            release = reserve(target, source, stateFile, saved ? spec.commit?.operation : undefined);
        const journal = source?.settlement;
        if ((journal?.witness?.dispatch !== undefined || journal?.dispatchDb !== undefined) && form?.verifySaved !== 'commit')
            throw new Error();
        const reader = source?.read;
        let publicationRereads = 0;
        const sample = (end, allowReplacement = false, onValue) => limited(end, async (signal) => {
            const samples = [];
            const push = (raw) => {
                if (signal.aborted)
                    throw new Error();
                onValue?.(raw, samples.length);
                samples.push(raw);
            };
            if (file) {
                if (await readLocal(file) !== plan || signal.aborted)
                    throw new Error();
                try {
                    push(await readLocal(stateFile));
                }
                catch (error) {
                    // A publisher can atomically replace the export between stat and read.
                    // Discard that sample. Only the first post-action transition may wait
                    // for publication. Never repeat a host callback, a plan error or input.
                    if (!allowReplacement || !(error instanceof StateFileReplaced) || signal.aborted ||
                        await readLocal(file) !== plan || signal.aborted)
                        throw error;
                    publicationRereads++;
                    push(await readLocal(stateFile));
                }
            }
            if (source) {
                if (source.plan !== sourcePlan || source.read !== reader || signal.aborted)
                    throw new Error();
                push(await reader.call(source, signal));
                if (source.plan !== sourcePlan || source.read !== reader)
                    throw new Error();
            }
            if (signal.aborted || file && await readLocal(file) !== plan)
                throw new Error();
            return samples;
        });
        const settlement = journal !== undefined && form?.verifySaved === 'commit' && target !== undefined ?
            settlementBinding({ journal, spec, plan, sourcePlan: sourcePlan, file, target, fields: fields, settleMs,
                current: sample, limited, intact: () => source?.settlement === journal && source?.read === reader && source?.plan === sourcePlan,
                planCurrent: async (end) => !file || await limited(end, () => readLocal(file)) === plan }) : undefined;
        return { release, sample, settlement, file, spec, saved, linked, staged, settleMs, fields, observed, review,
            rereads: () => publicationRereads };
    }
    catch {
        release?.();
        throw new Error('Browser state binding unavailable');
    }
}
/** Re-open only the read channels. Never prepare a browser, dispatch an
 * action, or accept a replacement baseline from the caller. */
export async function checkBrowserSettlement(path, source, goal, pageUrl, deadline, target, fields, token, recover = false, wait = false) {
    const binding = await openBinding(path, source, goal, pageUrl, deadline, target, { textFields: fields.length, fields, verifySaved: 'commit' });
    try {
        if (!binding?.settlement)
            throw new Error('No settlement source');
        return await binding.settlement.check(token, deadline, recover, wait);
    }
    finally {
        binding?.release?.();
    }
}
/** A fresh binding belongs to exactly one browser_goal invocation. */
export async function bindBrowserState(path, source, goal, pageUrl, deadline, target, sequenceLength) {
    const binding = await openBinding(path, source, goal, pageUrl, deadline, target, sequenceLength);
    if (!binding)
        return;
    const { release, sample, settlement, file, spec, saved, linked, staged, settleMs, fields, observed, review, rereads } = binding;
    try {
        const replacing = typeof sequenceLength === 'object' && sequenceLength.replacing === true;
        if ((spec.replaces !== undefined) !== replacing || replacing !== !!source?.settlement?.predecessor ||
            replacing && !settlement)
            throw new Error();
        const initial = await sample(deadline);
        const text = typeof sequenceLength === 'object';
        const count = text ? sequenceLength.textFields + 1 : sequenceLength === 'numeric-sample' ?
            (spec.version === 2 && Array.isArray(spec.steps) ? spec.steps.length : undefined) : sequenceLength;
        const projectionPlan = saved ? projectSavedFields(initial[0], spec, fields) : undefined;
        let planSteps = projectionPlan ? projectionPlan.steps :
            linked ? projectTransfer(initial[0], spec, observed) :
                staged ? projectSteps(initial[0], spec.steps, count, text, review) :
                    [projectState(initial[0], spec.changes)];
        const requiredWrites = projectionPlan ? projectionPlan.writes : linked ? observed.map(s => s.write) : undefined;
        // A plan slot belongs to its original request index. A field whose value
        // already matches may be omitted only if its plan slot preserves state.
        let indices = planSteps.map((_, i) => i);
        let selected = !text || !staged;
        let position = 0;
        let projection = planSteps[position];
        const checkpoints = [];
        if (initial.slice(1).some(raw => projection.compare(raw) !== 'baseline'))
            throw new Error();
        // Keep only comparison evidence in the session.
        const audit = settlement?.prepare(initial[0], projectionPlan.steps.at(-1));
        if (audit) {
            await audit.bindPredecessor(initial[0], deadline);
            if (!await audit.unused(deadline))
                throw new Error();
        }
        initial.length = 0;
        let phase = 'ready';
        let samples = 1, lastPreflight = -Infinity;
        let closed = false;
        const seen = new Set();
        const pending = new Set();
        let lastComplete;
        let observationStop;
        let canRecheck = false, confirmedObserved = false;
        const read = async (end, allowReplacement = false, terminal = false) => {
            if (closed)
                throw new Error();
            const values = [];
            if (terminal && audit) {
                // A later slow source must not hide a conflict or a change already
                // seen on this pass. Only a complete, unanimous pass restores evidence.
                let rollback = false;
                const record = (value) => {
                    const i = values.length;
                    if (value === 'conflict')
                        throw new ObservationConflict('conflict');
                    if (seen.has(i) && value !== 'expected' || pending.has(i) && value === 'baseline') {
                        if (!audit.claimed() || value !== 'baseline')
                            throw new ObservationConflict('reverted');
                        rollback = true;
                    }
                    if (value !== (lastComplete === 'pending' ? 'pending' : 'expected'))
                        lastComplete = undefined;
                    values.push(value);
                };
                const unanimous = (value) => !closed && values.length > 0 && values.every(v => v === value);
                try {
                    await sample(end, allowReplacement, raw => record(projection.compare(raw)));
                    // A live rollback is already a veto. If every projection returned
                    // to baseline, the journal may still distinguish cancellation from
                    // reversal. No failed or late lookup can erase the original veto.
                    if (rollback) {
                        if (unanimous('baseline'))
                            await audit.retainRollback(end, () => !closed);
                    }
                    else
                        await audit.observe(end, record, unanimous);
                }
                catch (error) {
                    if (!rollback)
                        throw error;
                }
                if (rollback)
                    throw new ObservationConflict('reverted');
            }
            else {
                values.push(...(await sample(end, allowReplacement)).map(projection.compare));
            }
            if (audit && !audit.intact() || closed)
                throw new Error();
            if (performance.now() >= end)
                throw new ObservationTimeout('Observation expired');
            samples++;
            if (values.includes('conflict'))
                return 'conflict';
            // A read replica may lag. The same source may never move backwards.
            for (const [i, v] of values.entries()) {
                if (v === 'expected')
                    seen.add(i);
                else if (seen.has(i) || v === 'baseline' && pending.has(i))
                    return 'reverted';
                else if (v === 'pending')
                    pending.add(i);
            }
            const result = values.every(v => v === values[0]) ? values[0] : 'disagreement';
            if (terminal && audit)
                lastComplete = result === 'expected' ? 'observed' : result === 'pending' ? 'pending' : undefined;
            return result;
        };
        let confirmedSpan;
        const verify = async () => {
            if (!selected || closed)
                return 'unavailable';
            if (phase !== 'ready' && phase !== 'matched')
                return phase;
            const terminalRecord = saved && position === planSteps.length - 1;
            const hold = terminalRecord ? settleMs : 150;
            const stop = Math.min(deadline, performance.now() + 2000 + (terminalRecord ? hold : 0));
            const confirmAgain = phase === 'matched';
            const rereadsAtStart = rereads();
            let matches = 0, first = 0;
            try {
                while (performance.now() < stop) {
                    const started = performance.now();
                    const result = await read(stop, staged && !confirmAgain && projection.fields > 0 &&
                        seen.size === 0 && rereads() === rereadsAtStart, terminalRecord);
                    if (result === 'conflict' || result === 'reverted')
                        return phase = result;
                    if (result === 'expected' || !projection.fields && result === 'baseline') {
                        if (matches++ === 0)
                            first = performance.now();
                        // On the final revision, do not credit time spent inside a slow
                        // read. Measure between completion of the first matching read
                        // and start of the last, with all sampled sources in agreement.
                        const span = (terminalRecord ? started : performance.now()) - first;
                        if (confirmAgain || matches >= 3 && span >= hold) {
                            if (terminalRecord && !confirmAgain)
                                confirmedSpan = Math.floor(span);
                            return phase = 'matched';
                        }
                    }
                    else if (matches > 0 || confirmAgain) {
                        return phase = 'reverted';
                    }
                    if (stop - performance.now() < 85)
                        break;
                    await new Promise(resolve => setTimeout(resolve, 80));
                }
                if (matches || confirmAgain || performance.now() >= deadline) {
                    if (terminalRecord && audit)
                        observationStop = 'stability_window';
                    return phase = 'unavailable';
                }
                return phase = seen.size ? 'disagreement' : pending.size ? 'pending' : 'unchanged';
            }
            catch (error) {
                if (error instanceof ObservationConflict || error instanceof SettlementDisagreement) {
                    lastComplete = undefined;
                    return phase = error instanceof SettlementDisagreement ? 'conflict' : error.status;
                }
                if (terminalRecord && audit)
                    observationStop = error instanceof ObservationTimeout ? 'read_timeout' : 'read_error';
                return phase = 'unavailable';
            }
        };
        return {
            settlementReference(confirmed) {
                if (confirmed)
                    return confirmedObserved && phase === 'matched' && !closed && confirmedSpan !== undefined ?
                        audit?.reference('confirmed') : undefined;
                if (!closed && canRecheck && lastComplete && (phase === 'pending' || phase === 'unavailable') &&
                    position === planSteps.length - 1 && selected)
                    return audit?.reference(lastComplete);
            },
            bindsSavedFields(instruction, requested, requireCommit = false) {
                return !!projectionPlan && (!requireCommit || projectionPlan.receipt) && !closed && instruction === goal && isDeepStrictEqual(requested, fields);
            },
            selectTextEdits(writes) {
                if (!staged)
                    return true;
                if (!text || selected || closed || phase !== 'ready' || position !== 0 || samples !== 1)
                    return false;
                const end = planSteps.length - 1;
                const keep = new Set(writes);
                if (requiredWrites?.some((write, i) => write !== keep.has(i)) ||
                    writes.some((v, i) => !Number.isSafeInteger(v) || v < 0 || v >= end || i > 0 && v <= writes[i - 1]) ||
                    planSteps.some((p, i) => i < end && !keep.has(i) && p.fields !== 0))
                    return false;
                indices = [...writes, end];
                planSteps = indices.map(i => planSteps[i]);
                projection = planSteps[0];
                selected = true;
                return true;
            },
            close() {
                if (!closed)
                    release?.();
                closed = true;
            },
            report: () => ({
                source: file ? (source ? 'host_and_file' : 'json_file') : 'host', status: phase,
                ...(projectionPlan ? { saved_fields: requiredWrites.length, set_fields: projectionPlan.sets,
                    autosaves: projectionPlan.autosaves, revision_bound: true, settle_ms: settleMs,
                    ...(projectionPlan.receipt ? { operation_bound: true, provisional_seen: pending.size > 0 } : {}),
                    ...(audit ? { journal_bound: true } : {}),
                    ...(audit?.witnessed ? { history_guard: true } : {}),
                    ...(audit?.dispatchGuard ? { dispatch_guard: true, dispatch_claimed: audit.claimed() } : {}),
                    ...(audit?.replacement ? { predecessor_verified: true } : {}),
                    ...(audit?.corroborated ? { authority_bound: true } : {}),
                    ...(observationStop ? { observation_stop: observationStop } : {}),
                    ...(canRecheck && lastComplete ? { settlement_observation: lastComplete } : {}),
                    ...(confirmedSpan !== undefined ? { sample_span_ms: confirmedSpan } : {}) } : {}),
                ...(linked ? { source_matched: true, source_fields: count - 1, publication: spec.timing } : {}),
                ...(rereads() ? { publication_rereads: rereads() } : {}),
                ...(review ? { read_only_final: true } : {}),
                changed_fields: planSteps.reduce((sum, p) => sum + p.fields, 0), samples,
                ...(staged ? { step_count: planSteps.length, current_step: indices[position], ...(text ? { step_indices: [...indices] } : {}), checkpoints: checkpoints.map(p => ({ ...p })) } : {}),
            }),
            async preflight() {
                if (!selected || phase !== 'ready' || closed)
                    return false;
                try {
                    const at = performance.now();
                    if ((audit && !await audit.unused(deadline, true)) || await read(deadline) !== 'baseline') {
                        phase = 'stale';
                        return false;
                    }
                    lastPreflight = at;
                    return true;
                }
                catch {
                    phase = 'unavailable';
                    return false;
                }
            },
            fresh() {
                if (closed || phase !== 'ready' || performance.now() >= deadline || performance.now() - lastPreflight > 500 ||
                    (audit && !audit.intact())) {
                    if (phase === 'ready')
                        phase = 'stale';
                    return false;
                }
                return true;
            },
            // Only an observed, correctly ordered event may advance a checkpoint.
            async advance(index) {
                if (!staged)
                    return true;
                if (!selected || closed || phase !== 'ready' || index !== position || position + 1 >= planSteps.length)
                    return false;
                const start = samples;
                if (await verify() !== 'matched' || closed || position !== index)
                    return false;
                checkpoints.push({ index: indices[index], fields: projection.fields, samples: samples - start });
                projection = planSteps[++position];
                seen.clear();
                pending.clear();
                lastPreflight = -Infinity;
                phase = 'ready';
                return true;
            },
            // Reconciliation cannot advance a step or turn an uncertain click into success.
            reconcile: verify,
            observer(previous, eligible) {
                return async (request) => {
                    const failure = () => ({
                        status: phase === 'unavailable' ? 'error' : 'fail',
                        evidence: 'Independent browser state change not confirmed: ' + phase,
                    });
                    canRecheck = confirmedObserved = false;
                    if (closed || position !== planSteps.length - 1 || !eligible(request))
                        return { status: 'error', evidence: 'Browser task binding no longer valid' };
                    const freshAttempt = phase === 'ready';
                    const outcome = await verify();
                    if (outcome !== 'matched') {
                        const incomplete = outcome === 'unavailable' &&
                            (observationStop === 'read_timeout' || observationStop === 'stability_window');
                        if (freshAttempt && previous === undefined && audit && lastComplete &&
                            (outcome === 'pending' || incomplete) && !closed && eligible(request)) {
                            try {
                                canRecheck = await audit.currentPlan(deadline) && !closed && eligible(request) &&
                                    await audit.register(lastComplete, deadline) && !closed && eligible(request);
                            }
                            catch {
                                canRecheck = false;
                            }
                        }
                        return failure();
                    }
                    if (previous !== undefined) {
                        const prior = await previous(request);
                        if (prior?.status !== 'pass')
                            return prior;
                        // Another check may itself be slow. Verify no rollback occurred
                        // while it was running, and retain its checkpoints and veto.
                        if (await verify() !== 'matched')
                            return failure();
                        if (!eligible(request))
                            return { status: 'error', evidence: 'Browser task binding changed' };
                        return prior;
                    }
                    if (closed || !eligible(request))
                        return { status: 'error', evidence: 'Browser task binding changed' };
                    if (audit?.witnessed) {
                        try {
                            if (!await audit.register('confirmed', deadline)) {
                                phase = 'conflict';
                                return failure();
                            }
                            // Storage may have been slow. Recheck all current sources before
                            // returning success. An existing mark never certifies live data.
                            if (await verify() !== 'matched')
                                return failure();
                            if (audit.dispatchGuard && !await audit.confirmed(deadline)) {
                                phase = 'conflict';
                                return failure();
                            }
                            if (closed || !eligible(request) || !audit.intact() || performance.now() >= deadline)
                                throw new Error();
                        }
                        catch {
                            phase = 'unavailable';
                            return failure();
                        }
                    }
                    confirmedObserved = true;
                    return { status: 'pass', evidence: 'Confirmed the exact host state change and preserved other fields' };
                };
            },
        };
    }
    catch {
        release?.();
        throw new Error('Browser state binding unavailable');
    }
}
