import { classifyClickRisk } from './policyEngineUtil.js';
const places = /^(?:up|down|left|right|top|bottom|center|(?:top|center|bottom) (?:left|center|right)|[1-9]|1[0-6])$/u;
const safe = (v) => typeof v === 'string' && /^[\p{L}\p{N}+'-][\p{L}\p{M}\p{N} ._+'-]{0,47}$/u.test(v) &&
    v.trim() === v && !v.includes('  ') && classifyClickRisk(v) === 'benign';
export function validReorder(q, label) {
    if (!q || typeof q !== 'object' || Array.isArray(q) || Object.keys(q).length !== 3 || !Object.hasOwn(q, 'kind'))
        return false;
    if (q.kind === 'move')
        return Object.hasOwn(q, 'item') && Object.hasOwn(q, 'to') && safe(q.item) &&
            typeof q.to === 'string' && places.test(q.to) && label === 'Reorder';
    return q.kind === 'sort' && Object.hasOwn(q, 'direction') && Object.hasOwn(q, 'submit') && [1, -1].includes(q.direction) &&
        (q.submit === 'none' ? label === 'Reorder' : q.submit === 'implicit' ? label === 'Submit' :
            q.submit === 'explicit' && /^(?:Submit|Apply|Done|提交|应用|完成)$/u.test(label));
}
export function parseReorder(goal, implicit = false) {
    if (typeof goal !== 'string' || goal.length > 180 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const make = (reorder, label = 'Reorder') => validReorder(reorder, label) ? { role: 'button', reorder, label } : null;
    const move = /^(?:Drag|Move) (?:"([^"]+)"|([^\s"]+)) (?:to the (.+?)|(up|down|left|right) by one(?: position)?)\.?$/u.exec(goal);
    if (move) {
        const ordinal = /^([1-9]|1[0-6])(st|nd|rd|th) position$/u.exec(move[3]);
        if (!ordinal && /^(?:\d|up|down|left|right)/u.test(move[3]) || ordinal && ordinal[2] !== (['', 'st', 'nd', 'rd'][+ordinal[1]] ?? 'th'))
            return null;
        return make({ kind: 'move', item: move[1] ?? move[2], to: ordinal?.[1] ?? move[4] ?? move[3] });
    }
    const zh = /^将「([^」]+)」(?:拖到|移到)(?:第([1-9]|1[0-6])位|(顶部|底部|中心|左上角|右上角|左下角|右下角))。?$/u.exec(goal);
    if (zh)
        return make({ kind: 'move', item: zh[1], to: zh[2] ?? {
                顶部: 'top', 底部: 'bottom', 中心: 'center', 左上角: 'top left', 右上角: 'top right', 左下角: 'bottom left', 右下角: 'bottom right',
            }[zh[3]] });
    const en = /^Sort (?:the )?numbers in (increasing|ascending|decreasing|descending) order(?:, starting with the (lowest|highest) number at the top of the list)?(?: and click (Submit|Apply|Done))?\.?$/u.exec(goal);
    const cn = /^将数字按(升序|降序)排列(?:，点击「(提交|应用|完成)」)?。?$/u.exec(goal);
    if (!en && !cn)
        return null;
    const direction = /^(increasing|ascending|升序)$/u.test(en?.[1] ?? cn[1]) ? 1 : -1;
    if (en?.[2] && en[2] !== (direction === 1 ? 'lowest' : 'highest'))
        return null;
    const end = en?.[3] ?? cn?.[2];
    return make({ kind: 'sort', direction, submit: end ? 'explicit' : implicit ? 'implicit' : 'none' }, end ?? (implicit ? 'Submit' : 'Reorder'));
}
function columns(slots) {
    const first = slots[0];
    const wrap = slots.findIndex(s => s.y !== first.y);
    const n = wrap < 0 ? slots.length : wrap;
    if (slots.length % n)
        return 0;
    for (const [i, s] of slots.entries()) {
        const l = slots[i - 1], u = slots[i - n];
        if (![s.x, s.y, s.width, s.height].every(Number.isFinite) || s.width < 16 || s.height < 16 ||
            s.width !== first.width || s.height !== first.height || s.x !== slots[i % n].x || s.y !== slots[i - i % n].y ||
            i % n && s.x < l.x + l.width || i >= n && s.y < u.y + u.height)
            return 0;
    }
    return n;
}
function target(from, n, w, to) {
    const c = from % w, h = n / w;
    if (/^\d+$/u.test(to))
        return +to - 1;
    if (to === 'left' || to === 'right')
        return to === 'left' ? (c ? from - 1 : -1) : (c < w - 1 ? from + 1 : -1);
    if (to === 'up' || to === 'down')
        return to === 'up' ? from - w : from + w;
    if (to === 'top' || to === 'bottom')
        return w === 1 ? (to === 'top' ? 0 : n - 1) : -1;
    const [vertical, horizontal = 'center'] = to.split(' ');
    if (vertical === 'center' && h % 2 === 0 || horizontal === 'center' && w % 2 === 0 ||
        w === 1 && horizontal !== 'center' || h === 1 && vertical !== 'center')
        return -1;
    return (vertical === 'top' ? 0 : vertical === 'bottom' ? h - 1 : (h - 1) / 2) * w +
        (horizontal === 'left' ? 0 : horizontal === 'right' ? w - 1 : (w - 1) / 2);
}
// Each untouched subsequence has the same relative order in both permutations.
// Keep a longest one, then insert each other identity once before its successor.
// Equal integers retain their original identity order.
export function reorderPlan(q, names, slots) {
    const n = names.length;
    if (n < 2 || n > 16 || slots.length !== n || names.some(s => !safe(s)))
        return null;
    const width = columns(slots);
    if (!width)
        return null;
    const order = names.map((_, i) => i), moves = [];
    const insert = (from, to) => {
        order.splice(to, 0, ...order.splice(from, 1));
        moves.push(Object.freeze({ from, to, order: Object.freeze([...order]) }));
    };
    if (q.kind === 'move') {
        const from = names.indexOf(q.item), to = target(from, n, width, q.to);
        if (from < 0 || names.lastIndexOf(q.item) !== from || to < 0 || to >= n || to === from)
            return null;
        insert(from, to);
    }
    else {
        if (names.some(v => !/^[-+]?(?:0|[1-9]\d{0,14})$/u.test(v)))
            return null;
        const goal = [...order].sort((a, b) => q.direction * (Number(names[a]) - Number(names[b])) || a - b);
        const best = [];
        for (const id of goal) {
            let prefix = [];
            for (const chain of best)
                if (chain[chain.length - 1] < id && chain.length > prefix.length)
                    prefix = chain;
            best.push([...prefix, id]);
        }
        const keep = new Set(best.reduce((a, b) => a.length >= b.length ? a : b));
        for (let i = n - 1; i >= 0; i--)
            if (!keep.has(goal[i])) {
                const from = order.indexOf(goal[i]), anchor = i === n - 1 ? n : order.indexOf(goal[i + 1]);
                insert(from, anchor - Number(from < anchor));
            }
        if (order.some((id, i) => id !== goal[i]) || moves.some(m => m.from === m.to))
            return null;
    }
    const submit = q.kind === 'sort' && q.submit !== 'none';
    return Object.freeze({ width, moves: Object.freeze(moves), submit, steps: moves.length + Number(submit) });
}
