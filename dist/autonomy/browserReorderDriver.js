import { isDeepStrictEqual } from 'node:util';
import { reorderPlan } from './browserReorder.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
const scopes = new WeakMap();
export const hasReorder = (a) => scopes.has(a);
export function reorderBinding(a, q, label) {
    const b = scopes.get(a);
    return q && b?.live() && b.key === JSON.stringify([q, label]) ? b.info : undefined;
}
function proofOf(p, kind) {
    const { x, y, w, h } = p;
    if (p.kind !== kind || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
        x + w > 1.000001 || y + h > 1.000001 || p.pageOffset)
        throw Error('Invalid sortable geometry');
    return Object.freeze({ kind, x, y, w, h, point: buttonPoint(p.point, p) });
}
export async function prepareReorder(q, label, port) {
    const key = JSON.stringify([q, label]);
    q = structuredClone(q);
    const { stage, request, live, checkPage, capture, release, paint, ax } = port;
    const { names, slots, hits, end } = await stage('sample');
    const plan = reorderPlan(q, names, slots);
    if (!plan?.steps || hits.length !== names.length || !!end !== plan.submit)
        throw Error('No executable permutation');
    const terminal = end ? proofOf(end, 'button') : undefined;
    const proofs = hits.map((h, i) => {
        const p = proofOf(h, 'sortable'), s = slots[i], { width, height } = p.point;
        if ([p.x * width - s.x, p.y * height - s.y, p.w * width - s.width, p.h * height - s.height].some(v => Math.abs(v) > 1e-6) ||
            width !== hits[0].point?.width || height !== hits[0].point?.height)
            throw Error('Layout mismatch');
        return p;
    });
    const pins = await Promise.all(Array.from({ length: 1 + Number(plan.submit) + names.length * 3 }, (_, i) => port.pin(i)));
    const list = pins.shift(), button = plan.submit ? pins.shift() : undefined;
    const items = pins.splice(0, names.length), leaves = pins.splice(0, names.length);
    if (list.events.length !== 2 || !list.events.includes('mousedown') || !list.events.includes('click') ||
        button && !isDeepStrictEqual(button.events, ['click']) || items.concat(leaves, pins).some(p => p.events.length) ||
        new Set(items.map(p => p.id)).size !== names.length)
        throw Error('Ambiguous sortable controls');
    const stableHandlers = async () => (await Promise.all([list.verify(), ...(button ? [button.verify()] : [])])).every(Boolean);
    const textMatches = async () => (await Promise.all(pins.map(async (p, i) => matchesAccessibleButton(await ax(p.id), p.id, names[i], 'StaticText')))).every(Boolean);
    const prepare = async (index) => {
        const move = plan.moves[index], order = plan.moves[index - 1]?.order ?? names.map((_, i) => i);
        const proof = move ? proofs[move.from] : terminal;
        const a = proof.point, b = move && proofs[move.to].point;
        const sign = move && move.to > move.from ? 1 : -1;
        const dx = plan.width === 1 ? 0 : 4 * sign, dy = 4 * sign;
        const target = b && Object.freeze({ x: b.x + dx, y: b.y + dy });
        const log = { samples: [], release: 'none', ack: false };
        const info = Object.freeze({ index, plan, name: move ? names[order[move.from]] : label, end: target, log: () => structuredClone(log) });
        const attest = async () => {
            await checkPage();
            if (!live() || await stage('current') !== true)
                return false;
            const checks = [stableHandlers(), textMatches()];
            if (button && port.contact)
                checks.push(port.contact(button.id));
            if (button && terminal) {
                const { x, y } = terminal.point;
                checks.push(ax(button.id).then(n => matchesAccessibleButton(n, button.id, label)), paint(x, y, button.id, false), paint(x, y, button.id, true));
            }
            if (move)
                for (const k of [move.from, move.to]) {
                    const id = order[k], leaf = leaves[id], { x, y } = proofs[k].point;
                    checks.push(items[id].verify(), leaf.verify(), paint(x, y, leaf.id, false), paint(x, y, leaf.id, true));
                }
            return (await Promise.all(checks)).every(Boolean) && await stage('current') === true;
        };
        if (!await attest())
            throw Error('Stale reorder binding');
        const mouse = { ...(port.contact ? { pointer_type: 'touch' } : {}), press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        let used = false, observed = false, continued = false;
        const action = Object.freeze({
            proof, terminal, capture, release, inputMode: 'native',
            get mouse() { return move ? undefined : Object.freeze({ ...mouse }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                const ready = () => live() && (!fresh || fresh()) && (!guard || guard());
                const recheck = async () => await attest() && (!verify || await verify());
                let pressed = false;
                const send = async (type, { x, y }) => {
                    const ack = await request('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1,
                        clickCount: 0, pointerType: 'mouse', modifiers: 0 });
                    if (!isDeepStrictEqual(ack, {}))
                        throw Error('Lost pointer acknowledgement');
                };
                try {
                    if (!await recheck() || !ready())
                        return 'refused';
                    if (!move) {
                        const result = await dispatchBoundMouse(a, { request, beforeSend, recheck, touch: !!port.contact, stage: p => stage('mouse', p), fresh: ready }, mouse);
                        log.release = mouse.release === 'not_sent' ? 'none' : mouse.release;
                        log.ack = mouse.release_acknowledged;
                        if (typeof result === 'string')
                            return result;
                    }
                    else {
                        if (await stage('start', move.from, move.to) !== true || !ready())
                            return 'refused';
                        beforeSend();
                        pressed = true;
                        await send('mousePressed', a);
                        const sample = async (p) => {
                            if (!ready() || await stage('move', p.x, p.y) !== true || !ready())
                                throw Error('Drag invalidated');
                            await send('mouseMoved', p);
                            const slot = await stage('slot');
                            if (!Number.isInteger(slot) || slot < 0 || slot >= names.length)
                                throw Error('Missing insertion feedback');
                            log.samples.push(slot);
                            return slot;
                        };
                        if (await sample({ x: a.x, y: a.y + 3 * sign }) !== move.from)
                            return 'uncertain';
                        const at = await sample(target);
                        if (at !== move.to) {
                            // A wrap can invert horizontal velocity. Cross the midpoint in
                            // the desired direction without leaving this destination cell.
                            if (at !== move.from && at !== move.to - sign)
                                return 'uncertain';
                            const via = await sample({ x: b.x - dx, y: b.y - dy });
                            if (via !== move.from && via !== move.to - sign && via !== move.to || await sample(target) !== move.to)
                                return 'uncertain';
                        }
                        await checkPage();
                        if (!await stableHandlers() || verify && !await verify() || await stage('releaseAt', target.x, target.y) !== true || !ready())
                            return 'uncertain';
                        log.release = 'normal';
                        await send('mouseReleased', target);
                        log.ack = true;
                        if (!isDeepStrictEqual(await stage('finish'), move.order) || !await textMatches() || !await stableHandlers() ||
                            await stage('settled') !== true)
                            return 'uncertain';
                    }
                    await checkPage();
                    observed = true;
                    return 'observed';
                }
                catch {
                    return pressed || mouse.press !== 'not_sent' ? 'uncertain' : 'refused';
                }
                finally {
                    if (pressed && log.release === 'none') {
                        log.release = 'cleanup';
                        try {
                            await send('mouseReleased', { x: -8, y: -8 });
                            log.ack = true;
                        }
                        catch { /* Never replay. */ }
                    }
                    if (!observed)
                        try {
                            await stage('close');
                        }
                        catch { /* world gone */ }
                }
            },
            async followUp() {
                if (!observed || continued || index + 1 >= plan.steps)
                    return { confirmed: false };
                continued = true;
                return { confirmed: true, next: await prepare(index + 1) };
            },
        });
        scopes.set(action, { key, info, live });
        return action;
    };
    return prepare(0);
}
