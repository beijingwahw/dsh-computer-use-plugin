import { isDeepStrictEqual } from 'node:util';
import { rangePlan } from './browserRange.js';
import { buttonPoint } from './browserReach.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { classifyClickRisk } from './policyEngineUtil.js';
const scopes = new WeakMap();
export const hasRange = (action) => scopes.has(action);
export function rangeBinding(action, q, label) {
    const b = scopes.get(action);
    return b && b.active() && q && b.signature === JSON.stringify([q, label]) ? b.info : undefined;
}
function validate(q, label, s) {
    const n = q.targets.length, last = n + s.checked.length;
    if (s.values.length !== n || s.layout.length !== last + 1 || s.positions.length !== n ||
        s.points.length !== last + 1 || s.types.length !== last + 1 || s.checked.length > 8 ||
        s.checked.some(v => typeof v !== 'boolean') || !Array.isArray(s.sources))
        throw Error('Invalid range observation');
    const legacy = [];
    const proofs = s.points.map(({ kind, x, y, w, h, point }, i) => {
        const { role, name } = s.types[i];
        if (typeof name !== 'string' || name.length > 64 || i !== last && name && classifyClickRisk(name) !== 'benign' ||
            ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.000001 || y + h > 1.000001 ||
            !Array.isArray(s.layout[i]) || s.layout[i].length !== 4 || !s.layout[i].every(Number.isFinite))
            throw Error('Invalid range control');
        const category = i < n ? q.kind : i === last ? 'button' : 'checkbox';
        if (kind !== category || (i >= n ? role !== kind || name !== (i === last ? label : '') :
            q.kind === 'spinner' ? role !== 'spinbutton' : role !== 'generic' && role !== 'slider'))
            throw Error('Wrong range role');
        if (role === 'generic') {
            if (!Number.isFinite(s.positions[i]))
                throw Error('Missing handle position');
            legacy.push(i);
        }
        else if (i < n && s.positions[i] !== null)
            throw Error('Unexpected handle');
        return Object.freeze({ kind, x, y, w, h, point: buttonPoint(point, { x, y, w, h }) });
    });
    if (s.sources.length !== legacy.length || s.sources.some(({ slot, x, y }, i) => slot !== legacy[i] ||
        ![x, y].every(Number.isSafeInteger) || x < 0 || x >= proofs[slot].point.width || y < 0 || y >= proofs[slot].point.height))
        throw Error('Missing slider readout');
    return Object.freeze(proofs);
}
// Once a down is attempted, always attempt exactly one key-up on that
// transport. Never retry a lost acknowledgement or try an alternative key.
async function rangePress(request, key) {
    if (key !== 'ArrowUp' && key !== 'ArrowDown')
        throw Error('Invalid range key');
    const send = async (type) => {
        const ack = await request('Input.dispatchKeyEvent', { type, key, code: key, modifiers: 0, autoRepeat: false,
            windowsVirtualKeyCode: key === 'ArrowUp' ? 38 : 40 });
        if (!isDeepStrictEqual(ack, {}))
            throw Error('Missing key acknowledgement');
    };
    try {
        await send('rawKeyDown');
    }
    finally {
        await send('keyUp');
    }
}
export async function prepareRange(q, label, port) {
    q = structuredClone(q);
    const { stage, live, checkPage, request, release, capture } = port;
    const initial = await stage('sample');
    const plan = initial && rangePlan(q, initial.values, initial.checked);
    if (!plan)
        throw Error('Unreachable range');
    const proofs = validate(q, label, initial);
    const attest = await port.bind(initial);
    const names = Object.freeze(initial.types.map(({ name }, i) => name || proofs[i].kind + ' ' + (i + 1)));
    const signature = JSON.stringify([q, label]);
    let sample = initial;
    const stable = async (slot) => {
        await checkPage();
        if (await stage('current') !== true || !await attest(sample, slot))
            return false;
        await checkPage();
        return await stage('current') === true;
    };
    const prepare = async (index) => {
        const move = plan.changes[index], slot = move?.slot ?? plan.terminal;
        const key = move?.key;
        if (!await stable(slot))
            throw Error('Range binding lost');
        const log = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        let completed = 0, attempted = 0, used = false, observed = false, continued = false;
        const info = Object.freeze({ plan, index, proofs, names, get completed() { return completed; }, get attempted() { return attempted; } });
        const proof = proofs[slot];
        const action = Object.freeze({
            proof, terminal: proofs[plan.terminal], capture, release, inputMode: 'native',
            get mouse() { return key ? undefined : Object.freeze({ ...log }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                let started = false;
                const checkpoint = () => live() && (!guard || guard()) && (!fresh || fresh());
                const recheck = async () => (!verify || await verify()) && await stable(slot);
                try {
                    if (!await recheck() || !checkpoint())
                        return 'refused';
                    if (key) {
                        beforeSend();
                        started = true;
                        if (await stage('start', slot, key) !== true || !await recheck())
                            return 'uncertain';
                        const delta = sample.values[slot].step * (key === 'ArrowUp' ? 1 : -1);
                        for (let i = 0; i < move.count; i++) {
                            // Intermediate keys are within one approved adjustment. Recheck
                            // the other controls and the final handler before every key.
                            if (i && !await recheck())
                                return 'uncertain';
                            if (await stage('ready') !== true || !checkpoint())
                                return 'uncertain';
                            attempted++;
                            await rangePress(request, key);
                            const next = await stage('advance');
                            validate(q, label, next);
                            const expected = sample.values.map((v, j) => j === slot ? { ...v, value: v.value + delta } : v);
                            if (!isDeepStrictEqual(next.values, expected) || !isDeepStrictEqual(next.checked, sample.checked) ||
                                !isDeepStrictEqual(initial.types, next.types) || !isDeepStrictEqual(initial.layout, next.layout) ||
                                next.positions.some((p, j) => j === slot && p !== null ?
                                    (p - sample.positions[j]) * delta <= 0 : p !== sample.positions[j]) ||
                                next.points.some((p, j) => j !== slot && !isDeepStrictEqual(p, sample.points[j])))
                                return 'uncertain';
                            sample = next;
                            completed++;
                        }
                        if (sample.values[slot].value !== q.targets[slot] || await stage('finish') !== true)
                            return 'uncertain';
                    }
                    else {
                        if (!sample.values.every((v, i) => v.value === q.targets[i]) ||
                            !sample.checked.every((b, i) => b === (!move && i + 1 === q.checkbox)) ||
                            await stage('armClick', slot) !== true)
                            return 'refused';
                        const result = await dispatchBoundMouse(proof.point, {
                            request, beforeSend: () => { beforeSend(); started = true; }, recheck, fresh: checkpoint, stage: p => stage('mouse', p),
                        }, log);
                        if (typeof result === 'string')
                            return result;
                        if (move) {
                            if (await stage('commitBox') !== true)
                                return 'uncertain';
                            sample = { ...sample, checked: sample.checked.map((_, i) => i + 1 === q.checkbox) };
                            if (!isDeepStrictEqual(await stage('sample'), sample))
                                return 'uncertain';
                        }
                    }
                    await checkPage();
                    if (move && !await stable(slot))
                        return 'uncertain';
                    observed = true;
                    return 'observed';
                }
                catch {
                    return started ? 'uncertain' : 'refused';
                }
                finally {
                    if (!observed)
                        try {
                            await stage('cancel');
                        }
                        catch { /* world gone or transport closed */ }
                }
            },
            async followUp() {
                if (!observed || !move || continued)
                    return { confirmed: false };
                continued = true;
                return { confirmed: true, next: await prepare(index + 1) };
            },
        });
        scopes.set(action, { info, signature, active: live });
        return action;
    };
    return prepare(0);
}
