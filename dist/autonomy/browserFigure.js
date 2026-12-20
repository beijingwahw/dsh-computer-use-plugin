import { parseVisualChoices, validVisualQuery } from './browserVisualChoices.js';
import { parseCardChoice, validCardQuery } from './browserCardChoice.js';
import { parseNumberOrder } from './browserFigureOrder.js';
import { parseGrid, solveGrid, validGrid } from './browserGrid.js';
/** Compile a small bilingual visual question before reading the page.
 * Number order requires sequence permission. A bare question needs a
 * separate host grant to turn an answer into an action. */
export const figureLabel = 'Visual selection';
const names = ['circle', 'rectangle', 'triangle', 'shape', 'letter', 'digit', 'item'];
const kinds = ['圆形', '矩形', '三角形', '图形', '字母', '数字', '元素'];
const palette = {
    red: 0xff0000, blue: 0x0000ff, green: 0x008000, lime: 0x00ff00, yellow: 0xffff00, magenta: 0xff00ff,
    aqua: 0x00ffff, black: 0, white: 0xffffff, orange: 0xffa500, purple: 0x800080, pink: 0xffc0cb,
    olive: 0x808000, grey: 0x808080, brown: 0xa52a2a, navy: 0x000080, teal: 0x008080,
};
const colors = ['红', '蓝', '绿', '亮绿', '黄', '品红', '青', '黑', '白', '橙', '紫', '粉', '橄榄', '灰', '棕', '海军蓝', '蓝绿'];
const color = (s) => {
    const alias = s === 'cyan' ? 'aqua' : s === 'gray' ? 'grey' : s;
    const key = Object.keys(palette)[colors.indexOf(alias)] ?? alias;
    return Object.hasOwn(palette, key) ? palette[key] : undefined;
};
function filter(raw, plural) {
    const en = /^(?:(small|large) )?(?:([a-z]+) )?([a-z0-9]+)$/i.exec(raw);
    const zh = /^(大|小)?(?:([\u4e00-\u9fff]{1,3})色)?(?:的)?(圆形|矩形|三角形|图形|字母|数字|元素|[a-zA-Z0-9])$/.exec(raw);
    const match = (zh ?? en);
    if (!match)
        return null;
    const [, scale, tint, subject] = match;
    const size = scale ? (/^(?:small|小)$/i.test(scale) ? 'small' : 'large') : undefined;
    const rgb = tint ? color(tint.toLowerCase()) : undefined;
    if (tint && rgb === undefined)
        return null;
    if (!zh && plural && !subject.endsWith('s'))
        return null;
    const word = zh || !plural ? subject : subject.slice(0, -1);
    const glyph = /^[a-zA-Z0-9]$/.test(word) ? word : undefined;
    const kind = glyph ? (/\d/.test(word) ? 'digit' : 'letter') :
        names.find((k, i) => k === word.toLowerCase() || kinds[i] === word);
    if (!kind || kind === 'item' && rgb === undefined && !size)
        return null;
    return { kind, ...(size ? { size } : {}), ...(rgb !== undefined ? { rgb } : {}), ...(glyph ? { glyph } : {}) };
}
function region(raw, plural) {
    const en = /^(.+) (to the left of|to the right of|above|below) the (.+)$/iu.exec(raw);
    const zh = /^(.+?)(左侧|右侧|上方|下方)的(.+)$/.exec(raw);
    const m = zh ?? en;
    const where = filter(zh ? zh[3] : en ? en[1] : raw, plural);
    if (!where)
        return null;
    if (!m)
        return { where };
    const to = filter(zh ? zh[1] : m[3], false);
    const i = (zh ? ['左侧', '右侧', '上方', '下方'] : ['to the left of', 'to the right of', 'above', 'below']).indexOf(m[2].toLowerCase());
    const side = ['left', 'right', 'above', 'below'][i];
    return to && side ? { where, relative: { to, side } } : null;
}
export function parseFigure(goal) {
    if (typeof goal !== 'string' || goal.length > 160 || /\p{C}/u.test(goal))
        return null;
    const bind = (figure) => ({ role: 'button', label: figureLabel, figure });
    const mark = parseVisualChoices(goal);
    if (mark)
        return bind(mark);
    const cards = parseCardChoice(goal);
    if (cards)
        return bind(cards);
    const order = parseNumberOrder(goal);
    if (order)
        return bind(order);
    const grid = parseGrid(goal);
    if (grid)
        return bind(grid);
    if (/^(?:click (?:the )?button that best describes the figure below|点击与图中元素类型相符的按钮)[.。]?$/iu.test(goal))
        return bind({ op: 'identify' });
    if (/^(?:(?:press|click) the button (?:that correctly denotes how many sides the shape has|for the number of sides of the polygon)|点击与多边形边数相符的按钮)[.。]?$/iu.test(goal))
        return bind({ op: 'sides' });
    const swatch = /^(?:click (?:on )?the ([a-z]+) (?:colou?red box|swatch)|点击([\u4e00-\u9fff]{1,3})色块)[.。]?$/iu.exec(goal);
    if (swatch) {
        const rgb = color((swatch[1] ?? swatch[2]).toLowerCase());
        return rgb === undefined ? null : bind({ op: 'swatch', rgb });
    }
    const question = /^(?:how many (.+) are there\?|图中有多少个(.+)[?？])$/iu.exec(goal);
    const count = /^(?:count (?:the )?(.+) and click (?:the )?matching button|数出图中(.+)的数量，点击对应的数字按钮)[.。]?$/iu.exec(goal);
    if (question || count) {
        const m = (question ?? count);
        const spec = region(m[1] ?? m[2], !!m[1]);
        return spec ? bind({ op: 'count', question: !!question, ...spec }) : null;
    }
    const pick = /^(?:click (?:on )?(a|an|any|the) (.+)|点击(任意一个|一个|唯一的)(.+))$/iu.exec(goal.replace(/[.。]$/u, ''));
    if (!pick)
        return null;
    const spec = region(pick[2] ?? pick[4], false);
    return spec ? bind({ op: 'pick', any: !/^(?:the|唯一的)$/i.test(pick[1] ?? pick[3]), ...spec }) : null;
}
export function validFigure(q) {
    if (!q || typeof q !== 'object' || Array.isArray(q) || !Object.hasOwn(q, 'op'))
        return false;
    const keys = Object.keys(q);
    const known = (n) => typeof n === 'number' && Object.values(palette).includes(n);
    if (q.op === 'mark')
        return validVisualQuery(q);
    if (q.op === 'cards')
        return validCardQuery(q);
    if (q.op === 'order')
        return keys.length === 2 && keys.includes('direction') && ['ascending', 'descending'].includes(q.direction);
    if (q.op === 'grid')
        return validGrid(q);
    if (q.op === 'swatch')
        return keys.length === 2 && keys.includes('rgb') && known(q.rgb);
    if (q.op !== 'count' && q.op !== 'pick')
        return (q.op === 'sides' || q.op === 'identify') && keys.length === 1;
    if (keys.length !== (keys.includes('relative') ? 4 : 3) || !keys.includes('where') ||
        !(q.op === 'count' ? keys.includes('question') && typeof q.question === 'boolean' : keys.includes('any') && typeof q.any === 'boolean'))
        return false;
    const ok = (f) => !!f && typeof f === 'object' && !Array.isArray(f) && Object.hasOwn(f, 'kind') && names.includes(f.kind) &&
        (f.kind !== 'item' || f.size !== undefined || f.rgb !== undefined) &&
        Object.keys(f).every(k => k === 'kind' || k === 'size' && (f.size === 'small' || f.size === 'large') ||
            k === 'rgb' && known(f.rgb) || k === 'glyph' && typeof f.glyph === 'string' &&
            (f.kind === 'digit' ? /^\d$/.test(f.glyph) : f.kind === 'letter' && /^[a-zA-Z]$/.test(f.glyph)));
    const r = q.relative;
    return ok(q.where) && (!keys.includes('relative') || !!r && typeof r === 'object' && !Array.isArray(r) &&
        Object.keys(r).length === 2 && Object.hasOwn(r, 'to') && Object.hasOwn(r, 'side') && ok(r.to) &&
        ['left', 'right', 'above', 'below'].includes(r.side));
}
const answers = {
    circle: ['Circle', '圆形'], rectangle: ['Rectangle', '矩形'], triangle: ['Triangle', '三角形'],
    letter: ['Letter', '字母'], digit: ['Number', 'Digit', '数字'],
};
export function solveFigure(query, scene, sides) {
    const { items, buttons } = scene;
    if (!validFigure(query) || query.op === 'order' || query.op === 'cards' || query.op === 'mark' || scene.board || scene.cards)
        return null;
    if (query.op === 'grid')
        return solveGrid(query, scene);
    if (scene.grid)
        return null;
    const direct = query.op === 'pick' || query.op === 'swatch';
    if (!items.length || items.length > 48 || buttons.length > 16 ||
        (direct ? buttons.length !== 0 : buttons.length < 2) ||
        items.some(m => query.op === 'swatch' ? m.kind !== 'swatch' : query.op === 'sides' ? m.kind !== 'canvas' : !Object.hasOwn(answers, m.kind)))
        return null;
    const answer = (values, matches) => {
        const indices = buttons.flatMap((b, i) => values.includes(b.name) ? [i] : []);
        if (indices.length !== 1)
            return null;
        const at = indices[0];
        return { index: items.length + at, name: buttons[at].name, matches };
    };
    if (query.op === 'sides')
        return items.length === 1 && Number.isInteger(sides) && sides >= 3 && sides <= 8 ? answer([String(sides)], 1) : null;
    if (query.op === 'identify')
        return items.length === 1 ? answer(answers[items[0].kind], 1) : null;
    const sizes = [...new Set(items.map(m => Math.round(m.size * 100)))].sort((a, b) => a - b);
    const select = (f) => items.flatMap((m, i) => {
        if (f.rgb !== undefined && m.rgb !== f.rgb || f.glyph && f.glyph !== m.glyph ||
            f.size && Math.round(m.size * 100) !== sizes[f.size === 'small' ? 0 : 1] ||
            !(f.kind === m.kind || f.kind === 'item' || f.kind === 'shape' && ['circle', 'rectangle', 'triangle'].includes(m.kind)))
            return [];
        return [i];
    });
    const relative = 'relative' in query ? query.relative : undefined;
    if (('where' in query && query.where.size || relative?.to.size) && (sizes.length !== 2 || sizes[1] < sizes[0] * 1.25))
        return null;
    let matches = query.op === 'swatch' ? items.flatMap((m, i) => m.rgb === query.rgb ? [i] : []) : select(query.where);
    if (relative) {
        const anchors = select(relative.to);
        if (anchors.length !== 1)
            return null;
        const a = items[anchors[0]], side = relative.side;
        const horizontal = side === 'left' || side === 'right';
        const first = side === 'left' || side === 'above';
        const gap = (l, r) => horizontal ? r.x - l.x - l.w : r.y - l.y - l.h;
        // Do not turn an ambiguous overlap into a negative count.
        const kept = [];
        for (const i of matches) {
            if (i === anchors[0])
                continue;
            const b = items[i];
            if ((first ? gap(b, a) : gap(a, b)) >= 1)
                kept.push(i);
            else if ((first ? gap(a, b) : gap(b, a)) < 1)
                return null;
        }
        matches = kept;
    }
    if (query.op === 'count')
        return answer([String(matches.length)], matches.length);
    if (!matches.length || matches.length > 1 && !(query.op === 'pick' && query.any))
        return null;
    // Indefinite requests may pick any matching member. Prefer a larger
    // interior and break ties in reading order, independent of DOM order.
    const index = matches.sort((a, b) => {
        const l = items[a], r = items[b];
        return Math.min(r.w, r.h) - Math.min(l.w, l.h) || l.y - r.y || l.x - r.x;
    })[0];
    return { index, name: 'Visual ' + items[index].kind, matches: matches.length };
}
