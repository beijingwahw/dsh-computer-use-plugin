import { radialInk } from './browserRadialPixels.js';
import { menuStage, menuSteps } from './browserMenu.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { observationDelay } from './browserFeedbackProbe.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
const bindings = new WeakMap();
export const hasMenu = (action) => bindings.has(action);
export function menuBinding(action, q) {
    const item = bindings.get(action);
    return q && item?.live() && item.key === JSON.stringify(q) ? item.step : undefined;
}
export async function prepareMenu(q, port) {
    const { request, stage, live, checkPage, capture, release } = port;
    const key = JSON.stringify(q), chain = Object.freeze({});
    const names = q.opener ? [q.opener, ...q.items] : q.items;
    const pins = new Map();
    const prepare = async (index) => {
        await checkPage();
        const kind = menuStage(q, index), name = names[index];
        let o = await stage('offer', index);
        const stop = performance.now() + 2500;
        let offerPoll = 0;
        while (q.radial && !index && o === 'settling' && live() && performance.now() < stop) {
            await new Promise(resolve => setTimeout(resolve, observationDelay(offerPoll++, 100)));
            await checkPage();
            o = await stage('offer', index);
        }
        if (!o || o === 'settling' || o.stage !== kind || o.text !== name || !Number.isSafeInteger(o.depth) || o.depth < 1 || o.depth > 19 ||
            kind === 'open' && !q.radial && o.depth !== 1 || q.radial && o.depth < 2)
            throw Error('No exact menu path');
        const { proof: { x, y, w, h }, depth } = o;
        const role = kind === 'open' ? 'button' : 'menuitem';
        if (o.proof.kind !== role || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
            x + w > 1.000001 || y + h > 1.000001 || o.proof.pageOffset)
            throw Error('Invalid menu geometry');
        const point = buttonPoint(o.proof.point, o.proof);
        const proof = Object.freeze({ kind: role, x, y, w, h, point });
        // Slots belong to this one offer. Resolve independent references in
        // parallel but never publish a partial path or race a failed read with
        // teardown. A repeated ancestor must still match its prior listener.
        const reads = await Promise.allSettled(Array.from({ length: depth + Number(!!q.radial) }, async (_, i) => {
            const slot = i === depth ? -1 : i;
            const pin = await port.pin(slot);
            if (!Number.isSafeInteger(pin.id) || pin.id <= 0)
                throw Error('Invalid menu node');
            const known = pins.get(pin.id);
            if (known && await known.verify(slot) !== true)
                throw Error('Changed menu listeners');
            return pin;
        }));
        const path = reads.map(r => {
            if (r.status === 'rejected')
                throw r.reason;
            return r.value;
        });
        if (!live())
            throw Error('Expired menu binding');
        const text = q.radial ? path.pop() : undefined;
        for (const pin of path)
            pins.set(pin.id, pin);
        const id = path[0].id;
        if (new Set(path.map(p => p.id)).size !== path.length)
            throw Error('Ambiguous menu event path');
        // Permit one delegated activation, or one direct activation, never both.
        const handlers = path.flatMap(n => n.events);
        const clicks = handlers.filter(k => k === 'click').length;
        // A graphical control may activate on mouseup and remove itself before
        // click. Decide this from the bound listener path BEFORE moving the mouse.
        const onUp = q.radial && kind === 'select' && handlers.includes('mouseup');
        if (text) {
            if (text.events.length || path.some(p => p.id === text.id) ||
                clicks !== Number(!onUp) || handlers.filter(k => k === 'mouseup').length !== Number(!!onUp) ||
                handlers.some(k => !['click', 'mouseup', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave'].includes(k)) ||
                !path.slice(0, -1).some(p => p.events.includes(onUp ? 'mouseup' : 'click')) ||
                await stage('bindActivation', onUp ? 'mouseup' : 'click') !== true)
                throw Error('Ambiguous graphical activation');
        }
        // Only the menu root may manage focus with a single mousedown.
        else if (clicks > 1 || kind !== 'hover' && !clicks || handlers.some(k => ['pointerdown', 'pointerup', 'mouseup'].includes(k)) ||
            handlers.filter(k => k === 'mousedown').length > 1 ||
            path.some((p, i) => p.events.includes('mousedown') && (i === 0 || i !== path.length - 1)) ||
            kind === 'hover' && !handlers.some(k => ['mouseover', 'mouseenter', 'pointerover', 'pointerenter', 'mousemove'].includes(k)))
            throw Error('Unsupported menu listeners');
        const ink = o.ink;
        let pixels;
        const attest = async () => {
            if (!live() || await stage('current') !== true)
                return false;
            const checks = [...path.map((p, i) => p.verify(i)),
                text ? port.ax(text.id).then(nodes => matchesAccessibleButton(nodes, text.id, kind === 'open' ? '+' : name, 'StaticText')) :
                    port.ax(id).then(nodes => matchesAccessibleButton(nodes, id, name, role))];
            if (text) {
                if (!ink)
                    return false;
                checks.push(text.verify(-1));
                checks.push(request('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false })
                    .then(async (raw) => {
                    const mask = await radialInk(proof, ink, raw?.data, pixels);
                    pixels ??= mask;
                    return true;
                }));
            }
            for (const [dx, dy] of [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]])
                checks.push(port.paint(point.x + dx, point.y + dy, id, true));
            if (!(await Promise.allSettled(checks)).every(r => r.status === 'fulfilled' && r.value === true))
                return false;
            await checkPage();
            return await stage('current') === true;
        };
        if (!await attest())
            throw Error('Unverified menu item');
        const log = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        let used = false, observed = false, continued = false, moved = false;
        const action = Object.freeze({
            proof, capture, release, inputMode: 'native',
            get mouse() { return kind === 'hover' ? undefined : Object.freeze({ ...log }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                const recheck = async () => (!verify || await verify()) && await attest();
                const current = () => live() && (!fresh || fresh()) && (!guard || guard());
                try {
                    if (!await recheck())
                        return 'refused';
                    // Move before pressing. A menu can reflow synchronously on
                    // mouseover, when a combined move/press is already too late.
                    if (await stage('arm') !== true || !current())
                        return 'refused';
                    beforeSend();
                    moved = true;
                    const ack = await request('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y,
                        pointerType: 'mouse', button: 'none', buttons: 0, modifiers: 0 });
                    if (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).length ||
                        await stage('arrived') !== true)
                        return 'uncertain';
                    if (kind !== 'hover') {
                        if (!await recheck() || !current())
                            return 'uncertain';
                        const result = await dispatchBoundMouse(point, { request, recheck, fresh: current, activation: onUp ? 'mouseup' : undefined,
                            beforeSend() { if (!current())
                                throw Error('Expired before press'); },
                            stage: p => stage('mouse', p) }, log);
                        // The pointer already moved even if no press was sent.
                        if (typeof result === 'string')
                            return 'uncertain';
                    }
                    await checkPage();
                    observed = true;
                    return 'observed';
                }
                catch {
                    return moved || log.press !== 'not_sent' ? 'uncertain' : 'refused';
                }
            },
            async followUp() {
                if (!observed || continued || index + 1 >= menuSteps(q))
                    return { confirmed: false };
                continued = true;
                const end = performance.now() + (q.radial ? 2600 : 1600);
                let previous, settlePoll = 0;
                while (live() && performance.now() < end) {
                    const sample = await stage('sample');
                    if (sample === false)
                        return { confirmed: false };
                    if (typeof sample === 'string' && previous === sample) {
                        if (await stage('advance', sample) !== true)
                            return { confirmed: false };
                        return { confirmed: true, next: await prepare(index + 1) };
                    }
                    previous = sample;
                    await new Promise(resolve => setTimeout(resolve, observationDelay(settlePoll++, 55)));
                }
                return { confirmed: false };
            },
        });
        bindings.set(action, { live, key, step: Object.freeze({ chain, index, stage: kind, name }) });
        return action;
    };
    return prepare(0);
}
