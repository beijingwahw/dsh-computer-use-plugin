import { visualChoices } from './browserVisualChoices.js';
import { cardChoice } from './browserCardChoice.js';
import { rememberNumbers } from './browserFigureOrder.js';
import { solveFigure } from './browserFigure.js';
import { readFigurePixels, validateScene } from './browserFigurePixels.js';
import { dispatchBoundMouse } from './browserMouse.js';
const bindings = new WeakMap();
export const hasFigure = (action) => bindings.has(action);
export function figureBinding(action, q) {
    const b = bindings.get(action);
    return b && b.active() && q && b.signature === JSON.stringify(q) ? { name: b.name, finding: b.finding, chain: b.chain } : undefined;
}
export function figurePoint(scene, i) {
    const m = scene.items[i] ?? scene.buttons[i - scene.items.length];
    if (scene.cards?.open === i)
        return { x: Math.round(m.x + 4), y: Math.round(m.y + 4), radius: 1 };
    const radius = i >= scene.items.length || m.kind === 'swatch' ? 3 : m.kind === 'canvas' ? 0 :
        Math.max(1, Math.min(m.kind === 'triangle' ? 1 : 2, Math.floor((Math.min(m.w, m.h) - 1) / 2)));
    return { x: Math.round(m.x + m.w / 2), y: Math.round(m.y + m.h / 2), radius };
}
export async function prepareFigure(query, port) {
    const { stage, live, checkPage, request } = port;
    const initial = await stage('initial');
    const signature = JSON.stringify(query), chain = Object.freeze({});
    const touch = port.touch === true;
    if (touch && query.op !== 'mark')
        throw Error('Touch requires a choice board');
    const choices = query.op === 'mark' ? visualChoices(query, initial) : null;
    if (query.op === 'mark' && !choices)
        throw Error('Missing unambiguous choices');
    const cards = query.op === 'cards' ? cardChoice(query, initial) : null;
    if (query.op === 'cards' && !cards)
        throw Error('Missing covered cards');
    const memory = query.op === 'order' ? rememberNumbers(query, initial) : null;
    if (query.op === 'order' && !memory)
        throw Error('Missing distinct visible numbers');
    let revision = 0;
    const prepare = async (scene, step, previousHidden = false) => {
        if (!validateScene(scene))
            throw Error('Unsupported figure');
        const sample = async () => {
            await checkPage();
            const shot = await request('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
            const read = await readFigurePixels(scene, shot?.data);
            await checkPage();
            return read;
        };
        if (query.op === 'grid' && !solveFigure(query, scene) || query.op !== 'grid' && scene.grid)
            throw Error('Incomplete grid');
        const first = await sample();
        const correspondence = step ? memory?.match(scene, step) : null;
        const mark = choices?.next(scene);
        if (choices && (!mark || mark.step !== step))
            throw Error('Unexpected visual selection');
        const turn = cards?.next(scene, first.faceDigest);
        if (cards && (!turn || turn.step !== step))
            throw Error('No unique verified card');
        if (memory && step && (!correspondence || step > 1 && previousHidden !== correspondence.hidden))
            throw Error('Unverified visual transition');
        const hidden = !!correspondence?.hidden;
        const target = mark ? { index: mark.index, matches: mark.count,
            name: mark.stage === 'submit' ? scene.buttons[0].name : 'Choice ' + (mark.step + 1) + ' of ' + mark.count } : turn ? { index: turn.index, matches: 1,
            name: turn.stage === 'submit' ? scene.buttons[0].name : 'Card ' + (turn.index + 1) + ' of ' + turn.count } : memory ? { index: correspondence?.order[0] ?? memory.initial,
            name: 'Number ' + (step + 1) + ' of ' + memory.count, matches: 1 } : solveFigure(query, scene, first.sides);
        if (!target)
            throw Error('Ambiguous answer');
        const grid = target.grid ? Object.freeze(target.grid) : undefined;
        const { index, name, matches } = target;
        const nodes = [...scene.items, ...scene.buttons];
        const { x, y, w, h } = nodes[index], { width, height } = scene;
        const p = figurePoint(scene, index);
        const button = index >= scene.items.length;
        if (await stage('lock', index, p) !== true)
            throw Error('Target unavailable');
        const attest = await port.bind(index, name, scene);
        const stable = async () => live() && await stage('current') === true &&
            first.data.equals((await sample()).data) && await attest() && await stage('current') === true;
        if (!await stable())
            throw Error('Unstable figure');
        const proof = Object.freeze({ kind: button ? 'button' : 'diagram',
            x: x / width, y: y / height, w: w / width, h: h / height, point: Object.freeze({ x: p.x, y: p.y, width, height }) });
        const log = { ...(touch ? { pointer_type: 'touch' } : {}), press: 'not_sent', release: 'not_sent', release_acknowledged: false, trusted_click: false, stage: 'before_press' };
        let used = false, observed = false, continued = false;
        const action = Object.freeze({
            proof, capture: port.capture, release: port.release, inputMode: 'native',
            get mouse() { return Object.freeze({ ...log }); },
            async activate(beforeSend, verify, fresh) {
                if (used)
                    return 'refused';
                used = true;
                try {
                    const recheck = async () => (!verify || await verify()) && await stable();
                    if (!await recheck())
                        return 'refused';
                    const result = await dispatchBoundMouse(proof.point, {
                        request, beforeSend, recheck, touch, fresh: () => live() && (!fresh || fresh()), stage: phase => stage('mouse', phase),
                    }, log);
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
            ...(memory && step + 1 < memory.count || turn && turn.stage !== 'submit' || mark && mark.stage !== 'submit' ? { async followUp() {
                    if (!observed || continued || !live() || revision !== step)
                        return { confirmed: false };
                    continued = true;
                    revision++;
                    await checkPage();
                    const next = await stage('advance', revision);
                    if (!next)
                        return { confirmed: false };
                    return { confirmed: true, next: await prepare(next, revision, hidden) };
                } } : {}),
        });
        const finding = Object.freeze({ operation: query.op, items: scene.items.length, matches, radius: p.radius,
            ...(turn ? { cards: turn } : {}), ...(mark ? { mark } : {}),
            ...(memory ? { order: Object.freeze({ count: memory.count, step, hidden }) } : {}), ...(grid ? { grid } : {}), ...(button ? { answer: name } : {}) });
        bindings.set(action, { name, finding, signature, chain, active: () => live() && revision === step });
        return action;
    };
    return prepare(initial, 0);
}
