const hues = ['red', 'green', 'blue'];
export function parseVisualChoices(goal) {
    const s = goal.toLowerCase().replace(/[.。]$/u, '');
    const end = / (?:and|then) (?:press|click) (submit|check)(?: when done)?$|[，,]?然后点击(提交|核对)$/u.exec(s);
    if (!end)
        return null;
    const body = s.slice(0, end.index), button = (end[1] ?? end[2]);
    if (/^(?:(?:mark|classify) (?:the numbers(?: below)?|each number) as (?:odd or even|even or odd)|逐行标记数字的奇偶性|将每个数字标记为奇数或偶数)$/u.test(body))
        return { op: 'mark', rule: 'parity', button };
    const m = /^(?:select all (?:the )?shades of (red|green|blue)|select all (red|green|blue) swatches|选择所有([红绿蓝])色色块)$/u.exec(body);
    if (!m)
        return null;
    const rule = hues[m[3] ? '红绿蓝'.indexOf(m[3]) : hues.findIndex(h => h === (m[1] ?? m[2]))];
    return rule ? { op: 'mark', rule, button } : null;
}
export const validVisualQuery = (q) => q.op === 'mark' && Object.keys(q).length === 3 &&
    Object.hasOwn(q, 'rule') && Object.hasOwn(q, 'button') &&
    ['submit', 'check', '提交', '核对'].includes(q.button) && ['parity', ...hues].includes(q.rule);
const color = (n) => Number.isInteger(n) && n >= 0 && n <= 0xffffff;
const channels = (n) => [n >> 16, (n >> 8) & 255, n & 255];
const contrast = (a, b) => channels(a).some((v, i) => Math.abs(v - channels(b)[i]) >= 70);
function hue(rgb) {
    const c = channels(rgb), lo = Math.min(...c), hi = Math.max(...c);
    // Reject grey, secondary hues, and near ties instead of rounding to a category.
    if (hi - lo < 12 || c.filter(v => v - lo <= 2).length !== 2)
        return undefined;
    return hues[c.indexOf(hi)];
}
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a, b) => a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h;
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Derive a complete target set once. At revision t, compare every member
// against the prefix of length t, including those we will never touch.
export function visualChoices(q, initial) {
    const { items, buttons, board } = initial, n = items.length, rows = q.rule === 'parity';
    if (!validVisualQuery(q) || !board || initial.grid || initial.cards || buttons.length !== 1 ||
        buttons[0].name.toLowerCase() !== q.button || n < 2 || n > 16 || board.marks.length !== n ||
        board.marks.some(m => m !== null) || board.keys.length !== (rows ? n : 0) ||
        board.rows.length !== (rows ? n / 2 : 0) || board.ink.length !== (rows ? n : 0))
        return null;
    const boxes = [...items, ...board.rows, buttons[0]];
    if (boxes.some((a, i) => !inside(initial.box, a) || boxes.slice(i + 1).some(b => overlap(a, b))) ||
        boxes.slice(0, -1).some(m => m.y + m.h > buttons[0].y))
        return null;
    const wanted = [];
    if (rows) {
        const odd = ['odd', '奇数'], even = ['even', '偶数'];
        for (const [i, label] of board.rows.entries()) {
            const j = 2 * i, a = items[j], b = items[j + 1], v = label.value;
            if (!Number.isSafeInteger(v) || Math.abs(v) > 999999 || a.kind !== 'rectangle' || b.kind !== 'rectangle' ||
                a.x + a.w > label.x || label.x + label.w > b.x || a.y !== b.y || a.h !== b.h ||
                label.y < a.y || label.y + label.h > a.y + a.h || i && items[j - 1].y + items[j - 1].h >= a.y)
                return null;
            const pair = board.keys.slice(j, j + 2).map(k => k.toLowerCase());
            const side = pair.findIndex(k => odd.includes(k));
            if (side < 0 || odd.indexOf(pair[side]) !== even.indexOf(pair[1 - side]))
                return null;
            wanted.push(j + (v % 2 === 0 ? 1 - side : side));
        }
        if (board.ink.some((k, i) => !inside(items[i], k) || k.rgb !== board.ink[0].rgb || !color(k.rgb)))
            return null;
    }
    else {
        for (const [i, m] of items.entries()) {
            const h = hue(m.rgb);
            if (m.kind !== 'swatch' || !color(m.rgb) || !h)
                return null;
            if (h === q.rule)
                wanted.push(i);
        }
    }
    if (!wanted.length)
        return null;
    const base = structuredClone(initial), fixed = base.board;
    const verified = new Map();
    let revision = 0, accent = null;
    return { next(scene) {
            const { board: b, items: live, ...rest } = scene;
            const { board: _, items: orig, ...header } = base;
            if (!b || revision > wanted.length || !equal(rest, header) || !equal(b.rows, fixed.rows) || !equal(b.keys, fixed.keys) ||
                !equal(b.terminal, fixed.terminal) || live.length !== n || b.marks.length !== n || b.ink.length !== fixed.ink.length)
                return null;
            let paint = accent;
            const prefix = new Set(wanted.slice(0, revision));
            for (const [i, m] of live.entries()) {
                const chosen = prefix.has(i), mark = b.marks[i], a = orig[i];
                if (chosen !== (mark !== null) || verified.has(i) && verified.get(i) !== JSON.stringify([m, b.ink[i], mark]))
                    return null;
                if (mark !== null) {
                    if (!color(mark) || paint !== null && mark !== paint || !contrast(mark, rows ? fixed.ink[i].rgb : base.bg))
                        return null;
                    paint = mark;
                }
                if (!rows) {
                    if (!equal(m, a))
                        return null;
                    continue;
                }
                const k = b.ink[i], before = fixed.ink[i];
                if (!k || !inside(m, k) || k.rgb !== (mark ?? before.rgb) || k.w !== before.w || k.h !== before.h || k.x !== before.x ||
                    m.x !== a.x || m.y !== a.y || m.w !== a.w || m.rgb !== a.rgb || m.kind !== a.kind ||
                    Math.abs(m.h - a.h) > (chosen ? 2 : 0) || Math.abs(k.y - before.y) > (chosen ? 1 : 0))
                    return null;
            }
            if (revision) {
                const i = wanted[revision - 1];
                verified.set(i, JSON.stringify([live[i], b.ink[i], b.marks[i]]));
            }
            accent = paint;
            const index = wanted[revision] ?? n;
            return Object.freeze({ step: revision++, count: wanted.length, stage: index === n ? 'submit' : 'select', index });
        } };
}
