import { isDeepStrictEqual } from 'node:util';
import { resolveSpan } from './textSpan.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
const scopes = new WeakMap();
export const hasHighlight = (action) => scopes.has(action);
export function highlightBinding(action, q, label) {
    const bound = scopes.get(action);
    return q && bound?.live() && bound.key === JSON.stringify([q, label]) ? bound.info : undefined;
}
export async function prepareHighlight(q, label, port) {
    const key = JSON.stringify([q, label]);
    q = structuredClone(q);
    const { request, stage, live, checkPage, capture, release, paint, ax } = port;
    const { doc, names, owners, end } = await stage('sample');
    const submit = label !== 'Text selection';
    const plan = Object.freeze({ steps: submit ? 2 : 1, submit });
    const span = resolveSpan(q, doc);
    if (!span || !Number.isSafeInteger(owners) || owners < 1 || owners > 32 || !names.length || names.length > 32 ||
        !!end !== submit || end && (end.kind !== 'button' || end.pageOffset || ![end.x, end.y, end.w, end.h].every(Number.isFinite) ||
        end.x < 0 || end.y < 0 || end.x + end.w > 1.000001 || end.y + end.h > 1.000001))
        throw Error('No unique range');
    const terminal = end ? Object.freeze({ ...end, point: buttonPoint(end.point, end) }) : undefined;
    const { a, b, width, height } = await stage('bind', span);
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 4 && n <= 100000) ||
        terminal && (terminal.point.width !== width || terminal.point.height !== height) ||
        ![a, b].every(p => [p.x, p.y, p.owner].every(Number.isSafeInteger) && p.owner >= 0 && p.owner < owners &&
            p.x >= 2 && p.y >= 2 && p.x + 2 < width && p.y + 2 < height) || Math.hypot(a.x - b.x, a.y - b.y) < 4)
        throw Error('Invalid caret geometry');
    const origin = Object.freeze({ kind: 'selection', x: (a.x - 1) / width, y: (a.y - 1) / height, w: 2 / width, h: 2 / height,
        point: Object.freeze({ x: a.x, y: a.y, width, height }) });
    const target = Object.freeze({ x: b.x, y: b.y });
    const pins = await Promise.all(Array.from({ length: owners + names.length + Number(submit) }, (_, i) => port.pin(i)));
    const button = submit ? pins.pop() : undefined;
    if (button && !isDeepStrictEqual(button.events, ['click']) || pins.some(p => p.events.length) ||
        new Set(pins.map(p => p.id)).size !== pins.length)
        throw Error('Ambiguous selection surface');
    const attest = async (moving = false) => {
        await checkPage();
        const phase = moving ? 'ready' : 'current';
        if (!live() || await stage(phase) !== true)
            return false;
        const checks = pins.slice(owners).map(async (p, i) => matchesAccessibleButton(await ax(p.id), p.id, names[i], 'StaticText'));
        for (const p of pins.slice(0, owners))
            checks.push(p.verify());
        for (const { x, y, owner } of [a, b])
            checks.push(paint(x, y, pins[owner].id, false), paint(x, y, pins[owner].id, true));
        if (button && terminal) {
            const { x, y } = terminal.point;
            if (port.contact)
                checks.push(port.contact(button.id));
            checks.push(button.verify(), ax(button.id).then(n => matchesAccessibleButton(n, button.id, label)), paint(x, y, button.id, false), paint(x, y, button.id, true));
        }
        return (await Promise.all(checks)).every(Boolean) && await stage(phase) === true;
    };
    const prepare = async (index) => {
        const log = { samples: [], release: 'none', ack: false };
        const info = Object.freeze({ index, plan, name: index ? label : 'Select text', end: index ? undefined : target, log: () => structuredClone(log) });
        if (!await attest())
            throw Error('Stale text selection');
        const mouse = { ...(port.contact ? { pointer_type: 'touch' } : {}), press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        let observed = false, used = false, continued = false;
        const action = Object.freeze({
            proof: index ? terminal : origin, terminal, inputMode: 'native', capture, release,
            get mouse() { return index ? Object.freeze({ ...mouse }) : undefined; },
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
                    if (index) {
                        const result = await dispatchBoundMouse(terminal.point, { request, beforeSend, recheck, touch: !!port.contact, stage: p => stage('mouse', p), fresh: ready }, mouse);
                        log.release = mouse.release === 'not_sent' ? 'none' : mouse.release;
                        log.ack = mouse.release_acknowledged;
                        if (typeof result === 'string')
                            return result;
                    }
                    else {
                        if (await stage('start') !== true || !ready())
                            return 'refused';
                        beforeSend();
                        pressed = true;
                        await send('mousePressed', a);
                        if (!ready() || await stage('move') !== true || !ready())
                            return 'uncertain';
                        await send('mouseMoved', b);
                        if (!ready() || !await attest(true) || verify && !await verify() || await stage('allow') !== true || !ready())
                            return 'uncertain';
                        log.release = 'normal';
                        await send('mouseReleased', b);
                        log.ack = true;
                        if (await stage('finish') !== true || !await attest())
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
                        catch { /* never replay */ }
                    }
                    if (!observed)
                        try {
                            await stage('close');
                        }
                        catch { /* world gone */ }
                }
            },
            async followUp() {
                if (!observed || continued || index || !submit)
                    return { confirmed: false };
                continued = true;
                return { confirmed: true, next: await prepare(1) };
            }
        });
        scopes.set(action, { key, live, info });
        return action;
    };
    return prepare(0);
}
