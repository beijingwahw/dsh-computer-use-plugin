import { afterFeedback, firstRound, generationLimit, numericBudget, validDraw, validNumeric } from './browserNumeric.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
import { finishFeedbackChecks, observationDelay } from './browserFeedbackProbe.js';
import { repeatedTap, tapOffsets } from './browserTap.js';
import { nativeContact, tapSeparationMs } from './browserContactDeadline.js';
import { dispatchBoundMouse } from './browserMouse.js';
const issued = new WeakMap();
export const hasNumeric = (action) => issued.has(action);
export function numericBinding(action, q, label) {
    const item = issued.get(action);
    return q && item?.live() && validNumeric(q, label) && item.key === JSON.stringify([q, label]) ? item.step : undefined;
}
export async function prepareNumeric(q, label, port, touch = false) {
    if (!validNumeric(q, label))
        throw Error('Invalid numeric instruction');
    q = structuredClone(q);
    const { stage, live, capture, release, checkPage, request } = port;
    const key = JSON.stringify([q, label]), chain = Object.freeze({}), search = q.kind === 'search';
    const { names, depth, proofs, touch: boundTouch, wide } = await stage('info');
    if (touch !== boundTouch)
        throw Error('Numeric pointer mode changed');
    if (!Number.isSafeInteger(depth) || depth < 6 || depth > 14 || names?.length !== 2 || names[1] !== label ||
        names[0] !== (search ? '' : label === '提交' ? '生成' : 'Generate') || !Array.isArray(proofs) || proofs.length !== 2)
        throw Error('Invalid numeric controls');
    const pair = Array.from(proofs, (p, i) => {
        const { x, y, w, h, kind } = p;
        if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.000001 || y + h > 1.000001 ||
            p.pageOffset || kind !== (search && !i ? 'number' : 'button'))
            throw Error('Invalid control geometry');
        return Object.freeze({ x, y, w, h, kind, point: buttonPoint(p.point, p) });
    });
    const slots = [...Array.from({ length: depth }, (_, i) => i), -2, -1];
    const pins = await Promise.all(slots.map(i => port.pin(i)));
    if (new Set(pins.map(p => p.id)).size !== pins.length)
        throw Error('Repeated control');
    for (const [i, p] of pins.entries()) {
        if (slots[i] === -1)
            continue;
        const control = i === 1 || !search && !i;
        if (p.events.some(k => k !== 'click') || (i === depth - 2 ? p.events.length > 1 : p.events.length !== Number(control)))
            throw Error('Ambiguous numeric listeners');
    }
    // Establish the route before the first policy decision. Missing geometry
    // keeps the original center and gap. Never re-route after a veto.
    const repeated = search ? 1 : 0, button = pair[repeated];
    const routed = (attempt) => {
        const p = button.point;
        const point = repeatedTap(p, button.w * p.width, attempt);
        if (point === p)
            throw Error('Invalid numeric tap geometry');
        return Object.freeze({ ...button, point: Object.freeze(point) });
    };
    const patchReads = (point) => tapOffsets.map(([dx, dy]) => port.paint(point.x + dx, point.y + dy, pins[repeated].id, true));
    let alternate = false;
    if (touch && nativeContact(request) && wide === true) {
        const probes = await Promise.allSettled([1, 2].flatMap(n => patchReads(routed(n).point)));
        if (probes.some(r => r.status !== 'fulfilled'))
            throw Error('Numeric tap inspection failed');
        alternate = probes.every(r => r.status === 'fulfilled' && r.value === true);
    }
    let fieldValue = '', revision = 0, nextTap = 0;
    let reading;
    async function bindPart(i, terminal) {
        const [node, owner] = await Promise.allSettled([port.pin(100 + i), terminal ? undefined : port.pin(200 + i)]);
        if (node.status !== 'fulfilled' || owner.status !== 'fulfilled')
            throw Error('Numeric fragment unavailable');
        return { node: node.value, owner: owner.value };
    }
    async function readback(frame, terminal = false) {
        if (!frame || typeof frame.text !== 'string' || !frame.text || frame.text.length > 96 ||
            !Number.isSafeInteger(frame.revision) || frame.revision < 0 || !Array.isArray(frame.fragments) ||
            !frame.fragments.length || frame.fragments.length > 5)
            return false;
        for (const { text, x, y } of frame.fragments) {
            if (!text || typeof text !== 'string' || text.length > 96 || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) ||
                x < 0 || y < 0 || x >= pair[0].point.width || y >= pair[0].point.height)
                return false;
        }
        if (frame.fragments.map(t => t.text.replace(/\s+/gu, '')).join('') !== frame.text.replace(/\s+/gu, ''))
            return false;
        const signature = JSON.stringify(frame);
        const prior = reading;
        if (prior && (terminal || prior.signature !== signature))
            return false;
        const results = await Promise.allSettled(frame.fragments.map(async ({ text, x, y }, i) => {
            const bound = prior?.parts[i];
            const { node, owner } = bound ?? await bindPart(i, terminal);
            if (node.events.length || owner?.events.length || !terminal && !owner)
                return;
            const checks = [port.ax(node.id).then(nodes => matchesAccessibleButton(nodes, node.id, text, 'StaticText'))];
            if (owner)
                checks.push(port.paint(x, y, owner.id, true));
            if (bound && owner)
                checks.push(node.verify(100 + i), owner.verify(200 + i));
            if ((await Promise.allSettled(checks)).every(r => r.status === 'fulfilled' && r.value === true))
                return { node, owner };
        }));
        const parts = results.flatMap(r => r.status === 'fulfilled' && r.value ? [r.value] : []);
        if (parts.length !== frame.fragments.length || reading !== prior)
            return false;
        if (!terminal && !prior)
            reading = { signature, parts };
        return true;
    }
    const attest = async (held = false, patch) => {
        if (!live())
            return false;
        // A prior revision can schedule reads but cannot validate them. The
        // freshly returned frame must match in full, including text and points.
        const snapshot = async () => {
            const [match, value] = await Promise.allSettled([stage('current'), stage('frame')]);
            if (match.status !== 'fulfilled' || match.value !== true || value.status !== 'fulfilled')
                return;
            const frame = value.value;
            return frame?.revision === revision ? frame : undefined;
        };
        const overlap = held && nativeContact(request);
        const checks = [];
        if (overlap) {
            const pinned = reading;
            if (!pinned)
                return false;
            const expected = JSON.parse(pinned.signature);
            checks.push(snapshot().then(f => !!f && reading === pinned && JSON.stringify(f) === pinned.signature));
            checks.push(...pins.map((p, i) => p.probe ? p.probe(slots[i]) : p.verify(slots[i])));
            checks.push(readback(expected));
        }
        else {
            let frame;
            if (held)
                frame = await snapshot();
            else {
                if (await stage('current') !== true)
                    return false;
                frame = await stage('frame');
            }
            if (!frame || frame.revision !== revision)
                return false;
            checks.push(...pins.map((p, i) => p.verify(slots[i])), readback(frame));
        }
        for (const [i, p] of pair.entries()) {
            const id = pins[i].id, field = search && !i;
            checks.push(port.ax(id).then(nodes => {
                if (!matchesAccessibleButton(nodes, id, names[i], field ? 'spinbutton' : 'button'))
                    return false;
                if (!field)
                    return true;
                const value = nodes[0].value?.value;
                return (value === undefined ? '' : String(value)) === fieldValue;
            }));
            const offsets = touch && !field ? tapOffsets : [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]];
            for (const [dx, dy] of offsets)
                checks.push(port.paint(p.point.x + dx, p.point.y + dy, id, true));
        }
        if (patch)
            checks.push(...patchReads(patch));
        if (held)
            return finishFeedbackChecks(checks, async () => {
                const [page, current] = await Promise.allSettled([checkPage(), stage('current')]);
                return live() && page.status === 'fulfilled' && current.status === 'fulfilled' && current.value === true;
            });
        if (!await finishFeedbackChecks(checks))
            return false;
        await checkPage();
        return live() && await stage('current') === true;
    };
    async function prepare(round, index) {
        const kind = round.stage, writing = kind === 'write', pos = kind === 'draw' || writing ? 0 : 1;
        const route = alternate && kind !== 'submit' ? routed(round.attempt) : undefined;
        const proof = route && !writing ? route : pair[pos], minimum = numericBudget(round);
        const terminal = search && route ? route : pair[1];
        // Chromium can merge consecutive taps into a double click. Wait outside
        // the armed interval, before offering the next button and checking it again.
        if (touch && !writing && nextTap > performance.now())
            await new Promise(resolve => setTimeout(resolve, Math.ceil(nextTap - performance.now())));
        if (!live() || await stage('offer', kind, ...(route ? [round.attempt] : [])) !== true || !await attest(false, route?.point))
            throw Error('Numeric evidence unavailable');
        let used = false, observed = false, continued = false, reread = false;
        let reason, response;
        const log = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        const action = Object.freeze({
            proof, capture, release, inputMode: writing ? 'dom' : 'native', terminal,
            get mouse() { return writing ? undefined : Object.freeze({ ...log }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                const ready = () => live() && (!fresh || fresh()) && (!guard || guard());
                const recheck = async () => (!verify || await verify()) && await attest(crossed && (touch || nativeContact(request)), route?.point);
                let crossed = false;
                const cross = () => {
                    if (!ready())
                        throw Error('Numeric action expired');
                    beforeSend();
                    crossed = true;
                };
                try {
                    // The state preflight establishes freshness for this dispatch.
                    if (!live() || !await recheck() || !ready())
                        return 'refused';
                    if (writing) {
                        const value = String(round.value);
                        cross();
                        if (await stage('write', value) !== true)
                            return 'uncertain';
                        fieldValue = value;
                    }
                    else {
                        const res = await dispatchBoundMouse(proof.point, { touch, request, recheck, tapChain: chain, readOnlyRecheck: !verify, fresh: ready,
                            beforeSend: cross, stage: p => stage('mouse', p) }, log);
                        if (typeof res === 'string')
                            return res;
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
                if (writing) {
                    if (!await attest(false, route?.point) || await stage('confirmEdit') !== true)
                        return { confirmed: false };
                    return { confirmed: true, next: await prepare(Object.freeze({ ...round, stage: 'check' }), index + 1) };
                }
                let last, poll = 0;
                const end = performance.now() + 1700;
                while (live() && performance.now() < end) {
                    // Losing a read is recoverable only on the same pinned document.
                    // Drop the earlier partial pair. Never replay writes or acceptance.
                    let sample;
                    try {
                        sample = await stage('sample');
                    }
                    catch {
                        if (reread || !live())
                            break;
                        await checkPage();
                        reread = true;
                        last = undefined;
                        await new Promise(resolve => setTimeout(resolve, observationDelay(poll++, 80)));
                        continue;
                    }
                    if (sample === false)
                        break;
                    if (sample && last && sample.token === last.token && JSON.stringify(last.frame) === JSON.stringify(sample.frame)) {
                        const { frame, token } = sample;
                        const next = afterFeedback(q, round, frame.text);
                        if (!Number.isSafeInteger(token) || token <= 0 || frame.revision <= revision ||
                            await stage('accept', token) !== true)
                            break;
                        reading = undefined;
                        if (!await readback(frame, next === 'done'))
                            break;
                        revision = frame.revision;
                        await checkPage();
                        if (!live() || await stage('matches', token, next === 'done') !== true)
                            break;
                        if (!next) {
                            reason = q.kind === 'sample' && round.attempt === generationLimit &&
                                validDraw(frame.text) ? 'limit' : 'invalid';
                            break;
                        }
                        response = next === 'done' ? 'accepted' : next.stage === 'write' ? 'narrowed' : next.stage === 'submit' ? 'match' : 'different';
                        if (next === 'done')
                            return { confirmed: true };
                        return { confirmed: true, next: await prepare(next, index + 1) };
                    }
                    last = sample || undefined;
                    await new Promise(resolve => setTimeout(resolve, observationDelay(poll++, 80)));
                }
                reason ??= 'unavailable';
                return { confirmed: false };
            }
        });
        const step = Object.freeze({ chain, index, round, minimum, touch, name: writing ? 'Number' : names[pos],
            get reread() { return reread; }, get reason() { return reason; }, get response() { return response; } });
        issued.set(action, { live, key, step });
        return action;
    }
    return prepare(firstRound(q), 0);
}
