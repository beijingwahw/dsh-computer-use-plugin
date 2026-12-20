import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
import { finishFeedbackChecks, observationDelay } from './browserFeedbackProbe.js';
import { optionTap, tapOffsets } from './browserTap.js';
import { nativeContact, tapSeparationMs } from './browserContactDeadline.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { chooseSuggestion, safeSuggestionText, suggestionSteps, validSuggestion } from './browserSuggestion.js';
const bindings = new WeakMap();
export const hasSuggestion = (action) => bindings.has(action);
export function suggestionBinding(action, q, label) {
    const item = bindings.get(action);
    return q && item?.live() && validSuggestion(q, label) && item.key === JSON.stringify([q, label]) ? item.step : undefined;
}
function pointProof(raw, kind) {
    const { x, y, w, h } = raw;
    if (raw.kind !== kind || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.000001 ||
        y + h > 1.000001 || raw.pageOffset)
        throw Error('Invalid suggestion geometry');
    return Object.freeze({ kind, x, y, w, h, point: buttonPoint(raw.point, raw) });
}
export async function prepareSuggestion(q, label, port, touch = false) {
    if (!validSuggestion(q, label))
        throw Error('Invalid suggestion request');
    q = structuredClone(q);
    const { stage, live, checkPage, capture, release, request } = port;
    const chain = Object.freeze({}), key = JSON.stringify([q, label]);
    const info = await stage('info');
    const { legacy, name, depth } = info;
    if (typeof touch !== 'boolean' || info.touch !== touch)
        throw Error('Suggestion pointer mode changed');
    if (typeof legacy !== 'boolean' || typeof name !== 'string' || !safeSuggestionText(name.replace(/[:：]$/u, '')) ||
        !Number.isSafeInteger(depth) || depth < 5 || depth > 16 || q.submit && info.buttonName !== label)
        throw Error('Invalid suggestion controls');
    const edit = pointProof(info.edit, 'textbox');
    const terminal = q.submit ? pointProof(info.submit, 'button') : undefined;
    const ids = [...Array.from({ length: depth }, (_, i) => i), -2, -1];
    const pins = await Promise.all(ids.map(i => port.pin(i)));
    if (new Set(pins.map(p => p.id)).size !== pins.length)
        throw Error('Duplicate suggestion controls');
    for (const [i, p] of pins.entries()) {
        const slot = ids[i];
        if (slot === -1)
            continue;
        const allowed = slot === 0 ? ['input', 'keydown', 'keypress', 'focus', 'blur', 'change', 'beforeinput'] :
            slot === 2 ? ['click', 'mousedown', 'mouseover', 'mouseout', 'focus', 'blur', 'keydown'] :
                slot === -2 && legacy ? ['mouseup', 'click'] : ['click'];
        if (p.events.some(k => !allowed.includes(k)) || new Set(p.events).size !== p.events.length ||
            (slot === 0 && !p.events.includes('input')) ||
            (slot === 2 || slot === 3 && !!info.submit) && !p.events.includes('click') ||
            (slot === 1 || slot >= (info.submit ? 4 : 3) && slot !== depth - 2) && p.events.length)
            throw Error('Unexpected suggestion listener');
    }
    const [initialPress, initialMove] = await Promise.all([port.pin(-3), port.pin(-4)]);
    if (initialPress.events.length || initialMove.events.length)
        throw Error('Competing document pointer handler');
    let option, item, target, text;
    let selected = '', centers = [], outside;
    const route = touch && legacy && !!terminal && nativeContact(request);
    let centered, nextTap = 0;
    const paint = (p, id) => (touch && p.kind !== 'textbox' ? tapOffsets : [[0, 0], [2, 0], [-2, 0], [0, 2], [0, -2]])
        .map(([dx, dy]) => port.paint(p.point.x + dx, p.point.y + dy, id, true));
    const attest = async (kind, held = false, confirmAfter = 0) => {
        const method = kind === 'selected' ? 'readback' : 'current';
        if (!live())
            return false;
        const checks = [];
        // Overlap independent reads before choosing. Keep the final page and
        // control read after all live probes, and preserve post-selection order.
        const overlap = (held || kind === 'write' || kind === 'choose') && nativeContact(request);
        const inspect = (pin, slot) => overlap && pin.probe ? pin.probe(slot) : pin.verify(slot);
        if (overlap)
            checks.push(stage(method).then(result => result === true));
        else if (await stage(method) !== true)
            return false;
        checks.push(...pins.map((p, i) => inspect(p, ids[i])));
        // Only the legacy popup installs document listeners. Its outside
        // press handler must disappear again when an option closes the list.
        if (kind !== 'choose' || !legacy)
            checks.push(inspect(initialPress));
        if (!legacy || kind === 'write')
            checks.push(inspect(initialMove));
        const value = kind === 'write' ? '' : kind === 'choose' ? q.prefix : selected;
        checks.push(...paint(edit, pins[0].id), port.ax(pins[0].id).then(nodes => matchesAccessibleButton(nodes, pins[0].id, name, legacy ? 'textbox' : 'combobox') &&
            (nodes[0].value?.value ?? '') === value));
        if (terminal && kind !== 'choose') {
            checks.push(...paint(terminal, pins[3].id), port.ax(pins[3].id).then(nodes => matchesAccessibleButton(nodes, pins[3].id, label)));
        }
        if (kind === 'choose') {
            checks.push(inspect(item), inspect(target), inspect(text), ...paint(option, target.id), ...(centered ? paint(centered, target.id) : []), port.ax(text.id).then(nodes => matchesAccessibleButton(nodes, text.id, selected, 'StaticText')), ...centers.map(([x, y]) => port.paint(x, y, target.id, true)));
            if (!legacy)
                checks.push(port.ax(item.id).then(nodes => matchesAccessibleButton(nodes, item.id, selected, 'option')));
            if (outside)
                checks.push(inspect(outside));
        }
        if (held || overlap)
            return finishFeedbackChecks(checks, async () => {
                const [page, current] = await Promise.allSettled([checkPage(), stage(method)]);
                return live() && page.status === 'fulfilled' && current.status === 'fulfilled' && current.value === true;
            });
        if (!await finishFeedbackChecks(checks))
            return false;
        // Spend the rollback window on the existing checks. An early timer or a
        // busy event loop must never move the last value read before the floor.
        if (confirmAfter) {
            while (live() && performance.now() < confirmAfter)
                await new Promise(resolve => setTimeout(resolve, Math.ceil(confirmAfter - performance.now())));
            if (!live())
                return false;
        }
        await checkPage();
        return live() && await stage(method) === true;
    };
    async function prepare(kind, index) {
        const writing = kind === 'write';
        const proof = writing ? edit : kind === 'choose' ? option : terminal;
        const log = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        // Separate taps even when the popup used to cover the submit point.
        // Wait before attestation so changes during the gap cannot authorize a tap.
        if (touch && !writing && nextTap > performance.now())
            await new Promise(resolve => setTimeout(resolve, Math.ceil(nextTap - performance.now())));
        if (!await attest(kind))
            throw Error('Suggestion evidence changed');
        let used = false, observed = false, continued = false, reread = false;
        let reason, response;
        const action = Object.freeze({
            proof, terminal, capture, release, inputMode: writing ? 'dom' : 'native',
            get mouse() { return writing ? undefined : Object.freeze({ ...log }); },
            async activate(before, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                const ready = () => live() && (!fresh || fresh()) && (!guard || guard());
                const recheck = async () => (!verify || await verify()) && await attest(kind, crossed && (touch || nativeContact(request)));
                let crossed = false;
                const cross = () => { if (!ready())
                    throw Error('Expired suggestion action'); before(); crossed = true; };
                try {
                    if (!live() || !await recheck() || !ready())
                        return 'refused';
                    if (writing) {
                        cross();
                        if (await stage('write') !== true)
                            return 'uncertain';
                    }
                    else {
                        const result = await dispatchBoundMouse(proof.point, { touch, request, recheck, tapChain: chain, readOnlyRecheck: !verify, fresh: ready, beforeSend: cross,
                            stage: k => stage('mouse', k) }, log);
                        if (typeof result === 'string')
                            return result;
                        if (touch && !nativeContact(request))
                            nextTap = performance.now() + tapSeparationMs;
                    }
                    await checkPage();
                    observed = true;
                    return 'observed';
                }
                catch {
                    return crossed ? 'uncertain' : 'refused';
                }
            },
            async followUp() {
                if (!observed || continued || !live())
                    return { confirmed: false };
                continued = true;
                if (kind === 'submit')
                    return { confirmed: true };
                const end = performance.now() + 1900;
                let last, matched = false, confirmAfter = 0, poll = 0;
                while (live() && performance.now() < end) {
                    let sample;
                    try {
                        sample = await stage(writing ? 'sample' : 'readback');
                    }
                    catch {
                        if (reread || !live())
                            break;
                        await checkPage();
                        reread = true;
                        // No sample exists on a lost reply. In particular, the renderer
                        // may never have installed the revision used by waitForList.
                        last = undefined;
                        matched = false;
                        continue;
                    }
                    if (performance.now() >= end || !live())
                        break;
                    if (sample === false) {
                        reason = 'invalid';
                        break;
                    }
                    if (writing) {
                        if (sample === true)
                            break;
                        if (sample && last && last.token === sample.token && JSON.stringify(last.names) === JSON.stringify(sample.names)) {
                            const pos = chooseSuggestion(q, sample.names);
                            if (pos < 0 || !Number.isSafeInteger(sample.token) || sample.token < 1) {
                                reason = 'invalid';
                                break;
                            }
                            selected = sample.names[pos];
                            const bound = await stage('bind', sample.token, pos, ...(route ? [true] : []));
                            if (!bound || !Array.isArray(bound.centers) || !bound.centers.length || bound.centers.length > 3 ||
                                bound.centers.some(p => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isSafeInteger)))
                                break;
                            option = pointProof(bound.proof, 'option');
                            if (bound.extra !== undefined) {
                                if (!route || !terminal)
                                    break;
                                const center = option.point;
                                const patch = optionTap(center, terminal.point, option.w * center.width);
                                const extra = bound.extra;
                                if (!extra || patch === center || extra.x !== patch.x || extra.y !== patch.y ||
                                    extra.width !== center.width || extra.height !== center.height)
                                    break;
                                centered = option;
                                option = Object.freeze({ ...option, point: Object.freeze(patch) });
                            }
                            centers = bound.centers;
                            [item, target, text] = await Promise.all([50, 51, 52].map(i => port.pin(i)));
                            if ([item, target, text].some(p => p.events.length) || legacy === (item.id === target.id))
                                break;
                            if (legacy) {
                                outside = await port.pin(-3);
                                if (outside.id !== pins[depth].id || outside.events.join() !== 'mousedown')
                                    break;
                            }
                            const next = await prepare('choose', index + 1);
                            response = 'match';
                            return { confirmed: true, next };
                        }
                        last = sample ?? undefined;
                    }
                    else {
                        if (sample === true && matched) {
                            if (!await attest('selected', false, confirmAfter) || performance.now() >= end || !live())
                                break;
                            if (!q.submit) {
                                response = 'accepted';
                                return { confirmed: true };
                            }
                            try {
                                if (await stage('readySubmit') !== true)
                                    break;
                            }
                            catch (error) {
                                // Preserve the observed selection on transport loss. The
                                // unknown arming outcome must never cause a second attempt.
                                response = 'accepted';
                                throw error;
                            }
                            const next = await prepare('submit', index + 1).catch(() => undefined);
                            if (!next)
                                break;
                            response = 'accepted';
                            return { confirmed: true, next };
                        }
                        matched = sample === true;
                        // A closed popup can still roll back its input in a later task.
                        // Bound the observation before a separately authorized submission.
                        if (matched && q.submit)
                            confirmAfter = performance.now() + 40;
                    }
                    if (writing && port.waitForList) {
                        // Empty reads cost no stability interval. Once the list appears,
                        // allow a longer settling period for async population or a reorder.
                        const delay = last ? observationDelay(poll, 85) : 0;
                        poll = last ? poll + 1 : Math.max(poll, 1);
                        const limit = Math.min(delay ? 180 : 85, Math.floor(end - performance.now()));
                        if (limit <= delay || !live())
                            break;
                        try {
                            if (await port.waitForList(delay, limit) !== true)
                                break;
                        }
                        catch {
                            break;
                        } // An unresolved wait is not a second observation.
                    }
                    else
                        await new Promise(resolve => setTimeout(resolve, observationDelay(poll++, 85)));
                }
                reason ??= 'unavailable';
                return { confirmed: false };
            }
        });
        const step = Object.freeze({ chain, index, minimum: suggestionSteps(q) - index, name: writing ? name : kind === 'choose' ? selected : label,
            round: Object.freeze({ stage: kind }), touch, get reread() { return reread; }, get reason() { return reason; }, get response() { return response; } });
        bindings.set(action, { live, key, step });
        return action;
    }
    return prepare('write', 0);
}
