import { isDeepStrictEqual as equal } from 'node:util';
import { center, round, inside, placementPlan, verifiedLayout, validPlacement } from './browserPlacement.js';
import { changedOnlyPiece, compareBoard, placementPixels } from './browserPlacementPixels.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { matchesAccessibleButton, buttonPoint } from './browserReach.js';
const scopes = new WeakMap();
export const hasPlacement = (action) => scopes.has(action);
export function placementBinding(action, q, label) {
    const b = scopes.get(action);
    return q && b?.live() && b.key === JSON.stringify([q, label]) ? b.info : undefined;
}
const distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
export async function preparePlacement(q, label, port) {
    if (!validPlacement(q, label))
        throw Error('Invalid placement');
    const key = JSON.stringify([q, label]), html = q.kind === 'inside';
    const { stage, request, live, checkPage, release, capture } = port;
    const scene = await stage('sample');
    const plan = placementPlan(q, scene);
    if (!plan || scene.end?.kind !== 'button' || scene.end.pageOffset || plan.submit && scene.caption !== label)
        throw Error('Invalid placement plan');
    const { width, height } = scene;
    const terminal = Object.freeze({ ...scene.end, point: buttonPoint(scene.end.point, scene.end) });
    const buttonBox = { x: terminal.x * width, y: terminal.y * height, w: terminal.w * width, h: terminal.h * height };
    if (terminal.point.width !== width || terminal.point.height !== height)
        throw Error('Inconsistent viewport');
    const total = scene.pieces.length + scene.bins.length;
    const pins = await Promise.all(Array.from({ length: total + 2 }, (_, i) => port.pin(i)));
    const button = pins[total + 1];
    const ids = new Set(pins.slice(0, -1).map(t => t.id));
    if (ids.size !== total + 1 || ids.has(button.id) || !equal(button.events, ['click']) || pins[total].events.length)
        throw Error('Ambiguous controls');
    for (const [i, item] of pins.slice(0, total).entries()) {
        const names = [...item.events].sort();
        if (i < scene.pieces.length || html) {
            if (!equal(names, ['mousedown']) && !equal(names, html ? ['click', 'mousedown'] : ['mousedown', 'touchstart']))
                throw Error('Ambiguous draggable');
        }
        else if (names.length)
            throw Error('Active container');
    }
    const path = await port.path();
    const handlers = async (dragging = false) => {
        const checks = await Promise.allSettled([path(dragging), ...pins.map(p => p.verify())]);
        return checks.every(r => r.status === 'fulfilled' && r.value);
    };
    const visual = async (b) => {
        await checkPage();
        const image = await request('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
        const pic = await placementPixels(b, image.data);
        await checkPage();
        return pic;
    };
    let fixed = scene, prior, revision = 0;
    const attest = async (index, pixels = true) => {
        if (!live() || !equal(await stage('sample'), fixed) || !verifiedLayout(scene, fixed, plan, index))
            return false;
        const probes = [handlers(), ...(port.contact ? [port.contact(button.id)] : []), port.ax(button.id).then(n => matchesAccessibleButton(n, button.id, scene.caption))];
        for (const [i, m] of [...fixed.pieces, buttonBox].entries()) {
            const p = round(center(m)), id = i === fixed.pieces.length ? button.id : pins[i].id;
            for (const [x, y] of [[0, 0], [1, 1], [-1, -1], [-1, 1], [1, -1]]) {
                probes.push(port.paint(p.x + x, p.y + y, id, true));
                if (!x)
                    probes.push(port.paint(p.x, p.y, id, false));
            }
        }
        if (!(await Promise.allSettled(probes)).every(v => v.status === 'fulfilled' && v.value))
            return false;
        if (pixels) {
            const img = await visual(fixed);
            if (prior && !compareBoard(fixed, prior, img, buttonBox))
                return false;
            prior = img;
        }
        return live() && equal(await stage('sample'), fixed);
    };
    const prepare = async (index) => {
        const move = plan.moves[index], m = move && fixed.pieces[move.from];
        if (index !== revision || index > 0 && index >= plan.steps || !await attest(index))
            throw Error('Unstable board');
        const start = m && round(center(m));
        const proof = m ? Object.freeze({ kind: 'diagram', x: m.x / width, y: m.y / height, w: m.w / width, h: m.h / height,
            point: Object.freeze({ ...start, width, height }) }) : terminal;
        const log = { samples: [], release: 'none', ack: false, checked: false };
        const mouse = { ...(port.contact ? { pointer_type: 'touch' } : {}), press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        const info = Object.freeze({ index, plan, name: m ? 'Place ' + m.kind : label, end: move?.aim, log: () => structuredClone(log) });
        let used = false, confirmed = false, continued = false;
        const valid = () => live() && index === revision;
        const action = Object.freeze({
            proof, terminal: plan.submit ? terminal : undefined, capture, release, inputMode: 'native',
            get mouse() { return m ? undefined : Object.freeze({ ...mouse }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (!plan.steps || used || !valid())
                    return 'refused';
                used = true;
                const ready = () => valid() && (!fresh || fresh()) && (!guard || guard());
                const recheck = async () => ready() && (!verify || await verify()) && await attest(index);
                let pressed = false;
                const send = async (type, p) => {
                    const result = await request('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left',
                        buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 0, pointerType: 'mouse', modifiers: 0 });
                    if (!equal(result, {}))
                        throw Error('Lost drag acknowledgement');
                };
                try {
                    if (!await recheck() || !ready())
                        return 'refused';
                    if (!move) {
                        const click = await dispatchBoundMouse(terminal.point, { request, beforeSend, recheck, touch: !!port.contact,
                            fresh: ready, stage: phase => stage('mouse', phase) }, mouse);
                        log.release = mouse.release === 'not_sent' ? 'none' : mouse.release;
                        log.ack = mouse.release_acknowledged;
                        if (typeof click === 'string')
                            return click;
                    }
                    else {
                        const aim = move.aim;
                        if (!await port.boardHit(aim, ids) || !ready() || await stage('start', index, move.from, start) !== true || !ready())
                            return 'refused';
                        beforeSend();
                        pressed = true;
                        await send('mousePressed', start);
                        let b = await stage('check');
                        if (!equal(b, fixed) || !await handlers(true))
                            return 'uncertain';
                        let last = start;
                        const sample = async (p) => {
                            if (!ready() || !await port.boardHit(p, ids) || await stage('next', p, b) !== true || !ready())
                                throw Error('Stale move');
                            await send('mouseMoved', p);
                            last = p;
                            b = await stage('check');
                            const c = center(b.pieces[move.from]);
                            const error = distance(c, p);
                            if (!Number.isFinite(error) || error > Math.min(4, Math.min(m.w, m.h) * .22))
                                throw Error('Lost contact');
                            log.samples.push(Math.round(error * 1000));
                            return c;
                        };
                        // Measure pointer-to-center offset once, while the same button
                        // is held. Compensate within four CSS pixels of the authorized aim.
                        const mid = round({ x: (start.x + aim.x) / 2, y: (start.y + aim.y) / 2 });
                        const measured = await sample(mid);
                        if (distance(measured, center(m)) < 1)
                            return 'uncertain';
                        const offset = round({ x: mid.x - measured.x, y: mid.y - measured.y });
                        const corrected = { x: aim.x + offset.x, y: aim.y + offset.y };
                        if (Math.hypot(offset.x, offset.y) > 4 || !inside(fixed.bins[move.to], { ...corrected, w: 0, h: 0 }, 2) ||
                            !await handlers(true))
                            return 'uncertain';
                        log.offset = offset;
                        await sample(corrected);
                        if (!verifiedLayout(scene, b, plan, index + 1) || !await handlers(true) || verify && !await verify() || !ready())
                            return 'uncertain';
                        const after = await visual(b);
                        if (!prior || !changedOnlyPiece(b, prior, after, m, b.pieces[move.from], buttonBox) ||
                            !await port.paint(last.x, last.y, pins[move.from].id, true) || !ready() ||
                            await stage('allow', b) !== true || !ready())
                            return 'uncertain';
                        log.release = 'normal';
                        try {
                            await send('mouseReleased', last);
                        }
                        catch {
                            // A missing response is neither proof of failure nor a license
                            // to repeat a side effect. Read once, keep the action uncertain.
                            if (ready() && await stage('finish', b) === true) {
                                fixed = b;
                                prior = after;
                                if (await attest(index + 1) && ready())
                                    log.visible_after_lost_release = true;
                            }
                            return 'uncertain';
                        }
                        log.ack = true;
                        if (await stage('finish', b) !== true)
                            return 'uncertain';
                        fixed = b;
                        prior = after;
                        if (!await attest(index + 1))
                            return 'uncertain';
                    }
                    await checkPage();
                    log.checked = confirmed = true;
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
                        catch { /* no replay */ }
                    }
                    if (!confirmed)
                        try {
                            await stage('close');
                        }
                        catch { /* binding expired */ }
                }
            },
            async followUp() {
                if (!confirmed || continued || !valid() || index + 1 >= plan.steps)
                    return { confirmed: false };
                continued = true;
                revision++;
                return { confirmed: true, next: await prepare(index + 1) };
            },
        });
        scopes.set(action, { key, info, live: valid });
        return action;
    };
    return prepare(0);
}
