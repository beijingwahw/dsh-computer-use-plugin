import { afterExpansion, nextInTree, validTree, visibleTree } from './browserTree.js';
import { buttonPoint, matchesAccessibleButton } from './browserReach.js';
import { dispatchBoundMouse } from './browserMouse.js';
import { observationDelay } from './browserFeedbackProbe.js';
const bindings = new WeakMap();
export const hasTree = (a) => bindings.has(a);
export function treeBinding(a, q, label) {
    const b = bindings.get(a);
    return q && b?.live() && validTree(q, label) && b.key === JSON.stringify([q, label]) ? b.step : undefined;
}
function geometry(p, kind) {
    const { x, y, w, h } = p;
    if (p.kind !== kind || p.pageOffset || ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
        x + w > 1.000001 || y + h > 1.000001)
        throw Error('Invalid tree target');
    return Object.freeze({ kind, x, y, w, h, point: buttonPoint(p.point, p) });
}
export async function prepareTree(q, label, port) {
    if (!validTree(q, label))
        throw Error('Invalid tree request');
    q = structuredClone(q);
    const key = JSON.stringify([q, label]), chain = Object.freeze({}), limit = q.mode === 'path' ? q.names.length : 12;
    const { stage, live, checkPage, capture, release, request } = port;
    const visited = new Set(), pins = new Map();
    async function prepare(index, previous, expanded) {
        await checkPage();
        const rows = visibleTree(await stage('rows'));
        if (previous && !afterExpansion(previous, expanded, rows))
            throw Error('Unexpected tree transition');
        const pick = nextInTree(q, rows);
        if (!pick || visited.has(pick.id) || index + pick.minimum > limit)
            throw Error('No unambiguous tree transition');
        const branch = pick.stage === 'expand';
        const folder = rows.find(r => r.id === pick.id).state !== 'leaf';
        const o = await stage('offer', pick.id, pick.stage);
        if (!o || typeof o.aria !== 'boolean' || !Number.isSafeInteger(o.depth) || !Number.isSafeInteger(o.rootIndex) ||
            o.rootIndex !== 2 * pick.depth || o.depth < o.rootIndex + 3 || o.depth > 26 ||
            (branch && o.aria ? !['Expand', '展开'].includes(o.toggle) : o.toggle !== undefined))
            throw Error('Unbound tree path');
        const proof = geometry(o.proof, 'treeitem'), caption = geometry(o.labelProof, 'button');
        if (!Array.isArray(o.ink) || o.ink.length !== 3 || o.ink.some(p => !Array.isArray(p) || p.length !== 2 ||
            !p.every(Number.isSafeInteger) || p[0] < caption.x * caption.point.width - 1 ||
            p[0] >= (caption.x + caption.w) * caption.point.width || p[1] < caption.y * caption.point.height - 1 ||
            p[1] >= (caption.y + caption.h) * caption.point.height))
            throw Error('Invalid caption bounds');
        const slots = [...Array.from({ length: o.depth }, (_, i) => i), -2, -1, -3, ...(branch ? [-4] : [])];
        const path = await Promise.all(slots.map(async (i) => {
            const pin = await port.pin(i);
            const known = pins.get(pin.id);
            if (known && !await known.verify(i))
                throw Error('Tree handler changed');
            pins.set(pin.id, pin);
            return pin;
        }));
        if (new Set(path.map(p => p.id)).size !== path.length)
            throw Error('Repeated tree node');
        // Only the selected row or its dedicated expander should handle the
        // action. A legacy nested list can also observe clicks on ancestor rows.
        for (const [j, p] of path.entries()) {
            const i = slots[j];
            if (i === -1)
                continue;
            const leaf = i === 0 || i === -4;
            const row = i > 0 && i < o.rootIndex && i % 2 === 1;
            const body = i === o.depth - 2 && i > o.rootIndex;
            const n = p.events.filter(e => e === 'click').length;
            const legacyCaption = !o.aria && i === (branch ? -4 : 0);
            if (legacyCaption && (folder ? !(n && p.events.includes('mouseover') && p.events.includes('mouseout')) : !!n) ||
                n > 1 || n && !leaf && !row && !body ||
                p.events.some(k => k !== 'click' && (!leaf || !['mouseover', 'mouseout'].includes(k))) ||
                new Set(p.events).size !== p.events.length ||
                !o.aria && row && !n || o.aria && row && n || i === 0 && branch && !n ||
                o.aria && i === 0 && !n)
                throw Error('Ambiguous tree listeners');
        }
        const text = path[slots.indexOf(-3)], target = path[0], name = branch ? path[slots.indexOf(-4)] : target;
        const attest = async () => {
            if (!live() || await stage('current') !== true)
                return false;
            const checks = path.map((p, i) => p.verify(slots[i]));
            checks.push(port.ax(text.id).then(n => matchesAccessibleButton(n, text.id, pick.name, 'StaticText')));
            if (o.aria) {
                const item = path[1];
                checks.push(port.ax(item.id).then(n => matchesAccessibleButton(n, item.id, pick.name, 'treeitem')));
                if (branch)
                    checks.push(port.ax(target.id).then(n => matchesAccessibleButton(n, target.id, o.toggle)));
            }
            else {
                checks.push(port.ax(path[1].id).then(n => matchesAccessibleButton(n, path[1].id, '', 'listitem')));
            }
            for (const [x, y] of o.ink)
                checks.push(port.paint(x, y, name.id, true));
            const targets = branch ? [{ p: proof.point, id: target.id }, { p: caption.point, id: name.id }] : [{ p: proof.point, id: target.id }];
            for (const { p, id } of targets)
                for (const [dx, dy] of [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]])
                    checks.push(port.paint(p.x + dx, p.y + dy, id, true));
            if (!(await Promise.allSettled(checks)).every(r => r.status === 'fulfilled' && r.value))
                return false;
            await checkPage();
            return live() && await stage('current') === true;
        };
        if (!await attest())
            throw Error('Unverified tree item');
        let used = false, observed = false, continued = false, moved = false;
        const log = { press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        const action = Object.freeze({
            proof, capture, release, inputMode: 'native',
            get mouse() { return Object.freeze({ ...log }); },
            async activate(beforeSend, verify, fresh, guard) {
                if (used)
                    return 'refused';
                used = true;
                const ready = () => live() && (!fresh || fresh()) && (!guard || guard());
                const recheck = async () => (!verify || await verify()) && await attest();
                try {
                    if (!await recheck() || await stage('arm') !== true || !ready())
                        return 'refused';
                    beforeSend();
                    moved = true;
                    const { point } = proof;
                    const ack = await request('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y,
                        pointerType: 'mouse', button: 'none', buttons: 0, modifiers: 0 });
                    if (!ack || typeof ack !== 'object' || Array.isArray(ack) || Object.keys(ack).length ||
                        await stage('arrived') !== true || !await recheck() || !ready())
                        return 'uncertain';
                    const outcome = await dispatchBoundMouse(point, { request, recheck, fresh: ready,
                        beforeSend() { if (!ready())
                            throw Error('Expired tree action'); }, stage: p => stage('mouse', p) }, log);
                    if (typeof outcome === 'string')
                        return 'uncertain';
                    await checkPage();
                    observed = true;
                    return 'observed';
                }
                catch {
                    return moved ? 'uncertain' : 'refused';
                }
            },
            async followUp() {
                if (!branch || !observed || continued || !live())
                    return { confirmed: false };
                continued = true;
                const stop = performance.now() + 1900;
                let last, poll = 0;
                while (live() && performance.now() < stop) {
                    const sample = await stage('sample');
                    if (sample === false)
                        break;
                    if (typeof sample === 'string' && sample && sample === last) {
                        if (await stage('advance', sample) !== true)
                            break;
                        visited.add(pick.id);
                        return { confirmed: true, next: await prepare(index + 1, rows, pick.id) };
                    }
                    last = sample;
                    await new Promise(resolve => setTimeout(resolve, observationDelay(poll++, 70)));
                }
                return { confirmed: false };
            }
        });
        bindings.set(action, { key, live, step: Object.freeze({ ...pick, index, chain, limit, visible: rows.length }) });
        return action;
    }
    return prepare(0);
}
