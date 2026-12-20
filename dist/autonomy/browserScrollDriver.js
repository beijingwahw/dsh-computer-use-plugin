import { planScroll, validScroll } from './browserScroll.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { observationDelay } from './browserFeedbackProbe.js';
const bindings = new WeakMap();
export const hasScroll = (action) => bindings.has(action);
export function scrollBinding(action, q, label) {
    const item = bindings.get(action);
    return q && item?.live() && validScroll(q, label) && item.key === JSON.stringify([q, label]) ? item.step : undefined;
}
function checkedProof(p, kind) {
    const { x, y, w, h } = p;
    if (p.kind !== kind || p.pageOffset || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 ||
        w <= 0 || h <= 0 || x + w > 1.000001 || y + h > 1.000001)
        throw Error('Invalid scroll target');
    return Object.freeze({ kind, x, y, w, h, point: buttonPoint(p.point, p) });
}
function accessible(nodes, id, q, readonly) {
    if (q.kind === 'region')
        return matchesAccessibleButton(nodes, id, q.name, 'region');
    if (!Array.isArray(nodes) || nodes.length !== 1 || !Array.isArray(nodes[0]?.properties))
        return false;
    const props = nodes[0].properties;
    const flags = props.filter(p => p?.name === 'readonly');
    if (flags.length !== 1 || flags[0].value?.value !== readonly ||
        !props.some(p => p?.name === 'multiline' && p.value?.value === true))
        return false;
    // Read-only multiline fields still accept wheel input. Never grant typing.
    return matchesAccessibleButton([{ ...nodes[0], properties: props.filter(p => p?.name !== 'readonly') }], id, q.name ?? '', 'textbox');
}
export async function prepareScroll(q, label, port) {
    const { live, checkPage, stage, request, capture, release } = port;
    if (!validScroll(q, label))
        throw Error('Invalid scroll request');
    const key = JSON.stringify([q, label]);
    q = Object.freeze({ ...q });
    const o = await stage('initial');
    if (!o || !!q.submit !== !!o.terminal || typeof o.readonly !== 'boolean' || !Number.isSafeInteger(o.depth) ||
        o.depth < 2 || o.depth > 12)
        throw Error('Missing scroll region');
    const plan = planScroll(q, o.start, o.max);
    const root = checkedProof(o.proof, 'scroll'), terminal = o.terminal && checkedProof(o.terminal, 'button');
    // Slot -2 is the document, -1 the main-world window. An instrumented
    // browser can observe capture events. Pin those observers as well.
    const slots = [0, ...(terminal ? [1] : []), ...Array.from({ length: o.depth }, (_, i) => i + 2), -2, -1];
    const pins = await Promise.all(slots.map(i => port.pin(i)));
    if (new Set(pins.map(p => p.id)).size !== pins.length ||
        pins.some((p, i) => {
            const slot = slots[i];
            if (slot === -1)
                return false;
            if (slot === 1)
                return p.events.length !== 1 || p.events[0] !== 'click';
            // The page body may have a bubbling click observer outside the widget.
            return p.events.length > Number(slot === o.depth && o.depth > 2) || p.events.some(k => k !== 'click');
        }))
        throw Error('Ambiguous scroll listeners');
    const attest = async () => {
        if (!live() || await stage('current') !== true)
            return false;
        const checks = pins.map((p, i) => p.verify(slots[i]));
        checks.push(port.ax(pins[0].id).then(nodes => accessible(nodes, pins[0].id, q, o.readonly)));
        if (terminal)
            checks.push(port.ax(pins[1].id).then(nodes => matchesAccessibleButton(nodes, pins[1].id, label)));
        for (const [i, target] of [root, terminal].entries()) {
            if (!target)
                continue;
            for (const [dx, dy] of [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]])
                checks.push(port.paint(target.point.x + dx, target.point.y + dy, pins[i].id, true));
        }
        if (!(await Promise.allSettled(checks)).every(r => r.status === 'fulfilled' && r.value))
            return false;
        await checkPage();
        return live() && await stage('current') === true;
    };
    const prepare = async (index) => {
        if (!await attest())
            throw Error('Scroll region changed');
        const wheel = index + 1 < plan.offsets.length;
        const proof = wheel || !terminal ? root : terminal;
        const from = plan.offsets[index], to = plan.offsets[index + 1];
        const log = { from, to, sent: false, acknowledged: false, settled: false, verified: false };
        const mouse = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        let used = false, continued = false;
        const action = Object.freeze({
            proof, terminal, inputMode: 'native', capture, release,
            get mouse() { return proof === terminal ? Object.freeze({ ...mouse }) : undefined; },
            async activate(beforeSend, verify, fresh, guard) {
                if (used || index >= plan.steps)
                    return 'refused';
                used = true;
                const ready = () => live() && (!fresh || fresh()) && (!guard || guard());
                const recheck = async () => (!verify || await verify()) && await attest();
                try {
                    if (!await recheck() || !ready())
                        return 'refused';
                    if (!wheel) {
                        const result = await dispatchBoundMouse(proof.point, { request, beforeSend, recheck, fresh: ready,
                            stage: p => stage('mouse', p) }, mouse);
                        if (typeof result === 'string')
                            return result;
                        await checkPage();
                        return 'observed';
                    }
                    if (await stage('armWheel', from, to) !== true || !ready())
                        return 'refused';
                    beforeSend();
                    log.sent = true;
                    const { x, y } = root.point;
                    const ack = await request('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: to - from,
                        pointerType: 'mouse', modifiers: 0, buttons: 0 });
                    if (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).length)
                        return 'uncertain';
                    log.acknowledged = true;
                    const stop = performance.now() + 1800;
                    let settled = false, poll = 0;
                    while (ready() && performance.now() < stop) {
                        const sample = await stage('sample');
                        if (sample !== 'pending' && sample !== 'settled')
                            break;
                        if (settled) {
                            if (sample !== 'settled' || await stage('advance') !== true)
                                break;
                            log.settled = true;
                            if (!await attest() || !ready())
                                break;
                            log.verified = true;
                            return 'observed';
                        }
                        settled = sample === 'settled';
                        await new Promise(resolve => setTimeout(resolve, observationDelay(poll++, 55)));
                    }
                    return 'uncertain';
                }
                catch {
                    return log.sent || mouse.press !== 'not_sent' ? 'uncertain' : 'refused';
                }
            },
            async followUp() {
                if (!log.verified || continued || index + 1 >= plan.steps || !live())
                    return { confirmed: false };
                continued = true;
                return { confirmed: true, next: await prepare(index + 1) };
            }
        });
        bindings.set(action, { key, live, step: Object.freeze({ plan, index,
                get wheel() { return wheel ? Object.freeze({ ...log }) : undefined; } }) });
        return action;
    };
    return prepare(0);
}
