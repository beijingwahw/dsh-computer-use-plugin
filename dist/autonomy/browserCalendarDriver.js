import { isDeepStrictEqual } from 'node:util';
import { fieldValue } from './browserFields.js';
import { nextMonth } from './browserCalendar.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
import { observationDelay } from './browserFeedbackProbe.js';
const scopes = new WeakMap();
export const hasCalendar = (a) => scopes.has(a);
export function calendarBinding(a, q, label) {
    const b = scopes.get(a);
    return q && b?.live() && b.key === JSON.stringify([q, label]) ? b.info : undefined;
}
function proofOf(p, kind) {
    const { x, y, w, h } = p;
    if (p.kind !== kind || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
        x + w > 1.000001 || y + h > 1.000001 || p.pageOffset)
        throw Error('Invalid calendar geometry');
    return Object.freeze({ kind, x, y, w, h, point: buttonPoint(p.point, p) });
}
function readOnly(nodes, id, name, value) {
    if (!Array.isArray(nodes) || nodes.length !== 1)
        return false;
    const [n] = nodes;
    if (!Array.isArray(n?.properties) || !n.properties.some((p) => p?.name === 'readonly' && p.value?.value === true) || (n.value?.value ?? '') !== value)
        return false;
    const properties = n.properties.filter((p) => p?.name !== 'readonly');
    return matchesAccessibleButton([{ ...n, properties }], id, name, 'textbox');
}
export async function prepareCalendar(q, label, port) {
    q = structuredClone(q);
    const { stage, live, checkPage, request, capture, release, ax, paint } = port;
    const key = JSON.stringify([q, label]), chain = Object.freeze({});
    let anchors;
    let terminal, initial, legacy;
    const prepare = async (index, phase, prior) => {
        await checkPage();
        const stop = Date.now() + 1800;
        let raw, previous, poll = 0;
        do {
            raw = await stage('sample', phase);
            if (raw !== 'pending') {
                const shown = raw?.reading;
                // Some widgets keep the previous grid until an async redraw. Wait
                // without another click, never skip an unexpected intermediate month.
                if (phase !== 'read' || !shown)
                    break;
                const next = nextMonth(q, shown);
                if (!next || prior && next.serial !== prior.serial && !nextMonth(q, shown, prior))
                    throw Error('Contradictory calendar month');
                if (next.serial !== prior?.serial && isDeepStrictEqual(raw, previous))
                    break;
                previous = raw;
                raw = 'pending';
            }
            else
                previous = undefined;
            await new Promise(resolve => setTimeout(resolve, observationDelay(poll++, 40)));
        } while (live() && Date.now() < stop);
        const view = raw;
        if (!view || typeof view !== 'object' || typeof view.value !== 'string' || !['', 'Date', '日期'].includes(view.caption) ||
            (phase === 'submit' ? fieldValue('date', view.value, q.order) !== q.iso : view.value !== ''))
            throw Error('Missing calendar state');
        initial ??= view;
        const move = phase === 'read' && view.reading ? nextMonth(q, view.reading, prior) : null;
        if (phase === 'read' && !move)
            throw Error('Unexpected calendar transition');
        const kind = move?.stage ?? (phase === 'submit' ? 'submit' : 'open');
        const o = await stage('offer', kind, move?.slot ?? -1);
        if (!o || o.caption !== initial.caption || o.value !== view.value || !isDeepStrictEqual(o.reading, view.reading) ||
            !isDeepStrictEqual(o.bounds, view.bounds) ||
            typeof o.legacy !== 'boolean' || typeof o.child !== 'boolean' || typeof o.parent !== 'boolean' ||
            !Array.isArray(o.titles) || o.titles.length !== (move ? 2 : 0))
            throw Error('Missing calendar control');
        legacy ??= o.legacy;
        const name = o.name;
        const role = kind === 'open' ? 'textbox' : kind === 'submit' || !legacy ? 'button' : 'link';
        const nav = kind === 'next' || kind === 'previous';
        if (o.role !== role || o.legacy !== legacy || o.child !== (nav && legacy) || o.parent !== (kind === 'pick' && legacy) ||
            !(kind === 'open' ? [o.caption] : kind === 'submit' ? [label] : kind === 'pick' ? [String(+q.iso.slice(-2))] :
                kind === 'previous' ? legacy ? ['Prev'] : ['Previous month', '上个月'] : legacy ? ['Next'] : ['Next month', '下个月']).includes(name))
            throw Error('Wrong calendar control');
        const proof = proofOf(o.proof, role === 'link' ? 'anchor' : role);
        const target = proofOf(o.terminal, 'button');
        terminal ??= target;
        if (!isDeepStrictEqual(target, terminal) || kind === 'submit' && !isDeepStrictEqual(proof, target))
            throw Error('Calendar submit moved');
        const end = terminal;
        const pins = await Promise.all(Array.from({ length: move ? 9 : 5 }, (_, i) => port.pin(i)));
        anchors ??= pins.slice(0, 2);
        const fixed = anchors;
        const [input, button, control, handler, hit] = pins;
        if (input.id === button.id || input.id !== fixed[0].id || button.id !== fixed[1].id ||
            button.events.length !== 1 || button.events[0] !== 'click' ||
            (kind === 'open' ? input.id !== control.id || input.events.filter(k => ['focus', 'click'].includes(k)).length !== 1 ||
                input.events.some(k => !['focus', 'click', 'keydown', 'keyup', 'blur', 'change', 'input'].includes(k)) :
                kind === 'submit' ? button.id !== control.id : control.id === button.id || control.id === input.id ||
                    handler.events.length !== 1 || handler.events[0] !== 'click' ||
                    o.parent && control.events.length !== 0 || o.child && hit.events.length !== 0) ||
            (control.id !== handler.id) !== o.parent || (control.id !== hit.id) !== o.child)
            throw Error('Ambiguous calendar handlers');
        const { x, y, width, height } = proof.point;
        const attest = async () => {
            await checkPage();
            if (!live() || await stage('current') !== true)
                return false;
            const checks = [...fixed.map(p => p.verify()),
                ax(input.id).then(nodes => readOnly(nodes, input.id, view.caption, view.value)),
                ax(button.id).then(nodes => matchesAccessibleButton(nodes, button.id, label)),
                ...[[0, 0, 0], [0, 0, 1], [-3, -3, 1], [3, 3, 1], [-3, 3, 1], [3, -3, 1]].map(([dx, dy, v]) => paint(x + dx, y + dy, hit.id, !!v))];
            if (move) {
                checks.push(control.verify(), ...(o.parent ? [handler.verify()] : []), ...(o.child ? [hit.verify()] : []), ax(control.id).then(nodes => matchesAccessibleButton(nodes, control.id, name, role)));
                for (const [i, text] of [view.reading.month, view.reading.year].entries()) {
                    const [a, b] = o.titles[i], id = pins[7 + i].id;
                    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || a >= width || b < 0 || b >= height)
                        return false;
                    checks.push(paint(a, b, pins[5 + i].id, true), ax(id).then(nodes => matchesAccessibleButton(nodes, id, text, 'StaticText')));
                }
            }
            if (!(await Promise.allSettled(checks)).every(r => r.status === 'fulfilled' && r.value))
                return false;
            await checkPage();
            return await stage('current') === true;
        };
        if (!await attest())
            throw Error('Unconfirmed calendar binding');
        let used = false, observed = false, continued = false;
        const log = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        const action = Object.freeze({
            proof, terminal: end, capture, release, inputMode: 'native',
            get mouse() { return Object.freeze({ ...log }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                const recheck = async () => (!verify || await verify()) && await attest();
                try {
                    if (!await recheck())
                        return 'refused';
                    const result = await dispatchBoundMouse(proof.point, { request, beforeSend, recheck,
                        stage: p => stage('mouse', p), fresh: () => live() && (!guard || guard()) && (!fresh || fresh()) }, log);
                    if (typeof result === 'string')
                        return result;
                    await checkPage();
                    observed = true;
                    return 'observed';
                }
                catch {
                    return log.press === 'not_sent' ? 'refused' : 'uncertain';
                }
            },
            async followUp() {
                if (!observed || continued || kind === 'submit')
                    return { confirmed: false };
                continued = true;
                return { confirmed: true, next: await prepare(index + 1, kind === 'pick' ? 'submit' : 'read', move ?? undefined) };
            }
        });
        scopes.set(action, { key, live, info: Object.freeze({ index, stage: kind, remaining: move?.remaining ?? (kind === 'open' ? 3 : 1),
                name: name || 'Date', chain }) });
        return action;
    };
    return prepare(0, 'open');
}
