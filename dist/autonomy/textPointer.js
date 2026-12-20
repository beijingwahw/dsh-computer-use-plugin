// Read-only text geometry. No event, browser or input API is reachable here.
// A request may ask for a point on a word, an insertion boundary, a glyph,
// a punctuation mark, or a bounding box. Only geometry leaves this module.
import { glyphColumns } from './opticalSpan.js';
import { locateField, parseField } from './documentFields.js';
import { readInk } from './textInk.js';
const ord = (s) => {
    const keys = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
    const m = /\b(last|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d{1,2}(?:st|nd|rd|th))\b|第(\d{1,2})个|最后一个/u.exec(s);
    if (!m)
        return undefined;
    if (m[2])
        return +m[2];
    if (!m[1] || m[1] === 'last')
        return -1;
    return keys.indexOf(m[1]) + 1 || parseInt(m[1], 10);
};
const punctuation = { colon: ':', period: '.', comma: ',', semicolon: ';', hyphen: '-', slash: '/', dot: '.', dash: '-', apostrophe: "'", 冒号: '：', 逗号: '，', 句号: '。' };
const styles = { bold: 'bold', boldfaced: 'bold', italicized: 'italic', italic: 'italic', italics: 'italic', underlined: 'underline', underline: 'underline', red: 'red', green: 'green', blue: 'blue', 粗体: 'bold', 斜体: 'italic', 下划线: 'underline', 红色: 'red', 蓝色: 'blue', 绿色: 'green' };
export function parsePointer(goal) {
    if (typeof goal !== 'string' || goal.length > 480 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const quoted = [];
    const s = goal.replace(/"([^"]+)"|(?<![\p{L}\p{N}])'(.+?)'(?![\p{L}\p{N}])|“([^”]+)”|「([^」]+)」|«(«?[^»]+(?:» [^»]+)?)»|`([^`]+)`/gu, (_, a, b, c, d, e, f) => { quoted.push((a ?? b ?? c ?? d ?? e ?? f).trim()); return ' # '; })
        .replace(/\s+/gu, ' ').trim().toLowerCase();
    const box = /\b(?:bbox|box|rectangle|rect|top.left|bottom.right|bounds|bounding region|extents?|(?:one )?corner per line|corner pair|upper.left corner|two corners)\b|边界框|矩形框|外接框|框出/u.test(s) && !/\bhit box center\b/u.test(s);
    if (!quoted.length && box) {
        const field = parseField(s);
        return field ? { field, box, target: field } : null;
    }
    if (quoted.length < 1 || quoted.length > 4 || quoted.some(t => !t || t.length > 320) ||
        s.split('#').length !== quoted.length + 1)
        return null;
    if (box && /\bline[ -]item\b/u.test(s))
        return null;
    const [a, b, c] = quoted;
    const requested = Object.keys(styles).filter(k => /[a-z]/u.test(k) ? s.split(/[^\p{L}]+/u).includes(k) : s.includes(k));
    if (new Set(requested.map(k => styles[k])).size > 1)
        return null;
    const q = { target: a, box, occurrence: ord(s), style: styles[requested[0]] };
    if (q.occurrence === 0 || /\b(?:then click|and click|then send|then delete)\b|然后点击|并提交/u.test(s))
        return null;
    const interval = /\bbetween\b|# 和 # 之间|# 与 # 之间|# 和 # 中间|# 与 # 中间|gap after # and before #/u.test(s);
    if (interval && b) {
        if (c && a.length === 1 && b.length === 1 && c.includes(a + b)) {
            return { ...q, target: c, pair: a + b, context: quoted[3] };
        }
        if (c && b.length === 1 && c.length === 1 && a.includes(b + c))
            return { ...q, pair: b + c, context: quoted[3] };
        if (c && !quoted[3] && c.includes(a) && c.includes(b))
            return { ...q, neighbor: b, context: c };
        return c ? null : { ...q, neighbor: b };
    }
    if (interval)
        return null;
    if (quoted.length > 3)
        return null;
    const marker = Object.keys(punctuation).find(k => /[a-z]/u.test(k) ? s.split(/\W+/u).includes(k) : s.includes(k));
    if (marker)
        return c ? null : { ...q, mark: punctuation[marker], context: b };
    if (b && [...a].length === 1 && b.includes(a) && /(?:# (?:glyph |character |letter )?(?:in|within|of|inside)\b)|# 在 #/u.test(s)) {
        const side = /# (?:just |right )?after #/u.test(s) ? 'after' : /# (?:just |right )?before #/u.test(s) ? 'before' : undefined;
        const [letter, word] = s.split('#');
        if (ord(letter) === 0 || ord(word) === 0)
            return null;
        return { ...q, target: b, glyph: a, glyphIndex: ord(letter), occurrence: ord(word), context: c, side };
    }
    if (b && [...b].length === 1 && a.includes(b) && /(?:isolate|letter|character|glyph|中的|的字符|中第)/u.test(s)) {
        const [word, letter] = s.split('#');
        if (ord(letter) === 0 || ord(word) === 0)
            return null;
        return { ...q, glyph: b, glyphIndex: ord(letter), occurrence: ord(word), context: c };
    }
    if (c)
        return null;
    if (b && !/\b(?:before|after|within|in|inside|preceding|following|phrase|sentence|snippet|near|context)\b|上下文|附近/u.test(s))
        return null;
    const prefix = s.split('#')[0];
    const left = /\b(?:pre-|before|preceding|ahead of|head of|start of|beginning of|left of|opening of)/u.test(prefix) || /# (?:的|之)?(?:前面?|左侧|开头)|行首/u.test(s);
    const right = /\b(?:post-|after|following|past|end of|right of|end at|ends? with|ending in)/u.test(prefix) || /# (?:的|之)?(?:后面?|右侧|末尾)|行尾/u.test(s);
    if (left && right && !/\b(?:line|paragraph)\b/u.test(s))
        return null;
    const row = /\bline\b|行首|行尾|所在行/u.test(s.replace(/\b(?:one |each )?per line\b/gu, '')) && !/\bline item\b/u.test(s);
    const paragraph = /\bparagraph\b|所在段落/u.test(s);
    const edge = left ? 'left' : right ? 'right' : undefined;
    const sentence = /\bsentence (?:ending|that ends|which ends)/u.test(s);
    const side = /# (?:just |right |immediately )?(?:before|preceding) #/u.test(s) ? 'before' :
        /# (?:just |right |immediately )?(?:after|following) #/u.test(s) ? 'after' : undefined;
    return { ...q, row, paragraph, edge, context: b, side, sentence };
}
const normalize = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[’‘]/gu, "'").replace(/[‐‑–—]/gu, '-').replace(/ð/gu, 'd').replace(/ł/gu, 'l').replace(/ø/gu, 'o');
const compact = (s) => normalize(s).replace(/[^\p{L}\p{N}]/gu, '');
const middle = (b) => (b.y0 + b.y1) / 2;
const h = (b) => b.y1 - b.y0;
const bound = (b, w, height) => b && [b.x0, b.y0, b.x1, b.y1].every(Number.isInteger) &&
    b.x0 >= 0 && b.y0 >= 0 && b.x1 <= w && b.y1 <= height && b.x0 < b.x1 && b.y0 < b.y1;
const combine = (a, b) => ({ x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) });
const near = (a, b) => Math.abs(middle(a) - middle(b)) <= Math.max(h(a), h(b)) * .6 && b.x0 >= a.x0 && b.x0 - a.x1 < 2 * Math.max(h(a), h(b));
// One insert, removal, substitution or a visually confused rn/m or ii/u.
// Never use an edit to choose a character within a different-length word.
function similar(a, b) {
    if (a === b)
        return true;
    if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1)
        return false;
    const flat = (s) => s.replace(/rn/g, 'm').replace(/ii/g, 'u').replace(/[1il]/g, 'l');
    if (flat(a) === flat(b))
        return true;
    if (a.length > b.length)
        return similar(b, a);
    let i = 0;
    while (a[i] === b[i])
        i++;
    return a.slice(i + Number(a.length === b.length)) === b.slice(i + 1);
}
function pixelBox(token, i, j, width, height, rgb) {
    const symbols = token.symbols ?? [];
    if (!symbols.length || symbols.map(s => s.text).join('') !== token.text)
        return null;
    let offset = 0, first = -1, last = -1;
    for (const [k, s] of symbols.entries()) {
        if (offset === i)
            first = k;
        offset += s.text.length;
        if (offset === j)
            last = k;
    }
    if (first < 0 || last < first || !bound(symbols[first].bbox, width, height) || !bound(symbols[last].bbox, width, height))
        return null;
    const columns = rgb ? glyphColumns(token, rgb, width, height) : null;
    const l = columns?.[first] ?? symbols[first].bbox, r = columns?.[last] ?? symbols[last].bbox;
    if (l.x0 >= r.x1)
        return null;
    return { ...token.bbox, x0: l.x0, x1: r.x1 };
}
// Sparse OCR splits justified lines into several runs. Connect fragments
// along the same baseline, stopping at wide gutters and column boundaries.
function textRegion(lines, at, paragraph) {
    const spans = lines.map(words => words.map(w => w.bbox).reduce(combine));
    const root = spans[at];
    const sizes = lines[at].map(w => h(w.bbox)).sort((a, b) => a - b);
    const size = sizes[Math.floor(sizes.length / 2)];
    const grow = (b) => {
        const row = spans.filter(t => Math.abs(middle(t) - middle(b)) <= size * .48);
        for (const t of row.sort((a, c) => c.x1 - a.x1)) {
            if (t.x1 <= b.x0 && b.x0 - t.x1 <= size * 2.6)
                b = combine(b, t);
        }
        for (const t of row.sort((a, c) => a.x0 - c.x0)) {
            if (t.x0 >= b.x1 && t.x0 - b.x1 <= size * 2.6)
                b = combine(b, t);
        }
        return b;
    };
    let b = grow(root);
    // Infer the text column from adjacent full lines. A single, short
    // isolated heading does not establish a column boundary.
    const left = b.x0;
    const peers = spans.filter(t => Math.abs(t.x0 - left) < size * .6 && Math.abs(t.y0 - b.y0) < size * 3.1 &&
        h(t) >= size * .65 && h(t) < size * 1.8 && t.x1 > b.x1 && t.x1 - left > size * 20);
    if (peers.length)
        b = { ...b, x1: Math.max(...peers.map(t => t.x1)) };
    if (!paragraph) {
        // Tall marks or attached decorations should not expand the line vertically.
        if (h(b) > h(root) * 1.28 || h(b) > size * 1.8)
            return { ...b, y0: root.y0, y1: root.y1 };
        return b;
    }
    const below = spans.filter(t => t.y0 > root.y0 && Math.abs(t.x0 - left) < size * 1.2).sort((a, c) => a.y0 - c.y0);
    let n = 0;
    for (const t of below) {
        if (t.y0 < b.y1 - size * .15)
            continue;
        if (++n > 80 || t.y0 - b.y1 > size * 1.4 || h(t) < size * .5 || h(t) > size * 2.3)
            break;
        b = combine(b, grow(t));
    }
    return b;
}
export function resolvePointer(q, blocks, width, height, rgb, ink = false) {
    if (!q || !q.target || !Array.isArray(blocks) || blocks.length > 2000 || ![width, height].every(n => Number.isSafeInteger(n) && n > 0) ||
        width * height > 16000000 || rgb && rgb.length !== 3 * width * height)
        return null;
    if (q.box && (q.neighbor || q.pair))
        return null;
    const items = [];
    const paper = [];
    let chars = 0;
    for (const block of blocks)
        for (const par of block.paragraphs)
            for (const line of par.lines) {
                if (!line.words.length)
                    continue;
                if (paper.length >= 1500)
                    return null;
                let text = '';
                const tokens = [];
                for (const word of line.words) {
                    if (typeof word.text !== 'string' || !word.text || !bound(word.bbox, width, height) || items.length >= 6000 || (chars += word.text.length) > 80000)
                        return null;
                    const clean = compact(word.text);
                    const token = { word, line: paper.length, offset: text.length, clean };
                    tokens.push(token);
                    items.push(token);
                    text += word.text + ' ';
                }
                paper.push({ kind: 'paragraph', text, tokens });
            }
    if (!items.length)
        return null;
    if (q.field)
        return locateField(q.field, items.map(t => t.word), width, height, ink);
    if (q.style && rgb && readInk(paper, rgb, width, height)) {
        for (const row of paper) {
            const styles = new Map(row.runs?.map(r => [r.start, r.styles]));
            for (const t of row.tokens)
                t.styles = styles.get(t.offset);
        }
    }
    const key = compact(q.target);
    if (!key)
        return null;
    const candidates = [];
    const context = q.context ? compact(q.context) : '';
    if (q.context && !context)
        return null;
    const neighbor = q.neighbor ? compact(q.neighbor) : '';
    if (q.neighbor && !neighbor)
        return null;
    const next = (i) => items[i]?.word.bbox;
    const fuzzy = !q.glyph && !q.pair;
    for (let i = 0; i < items.length; i++) {
        const t = items[i];
        if (!t.clean)
            continue;
        let joined = '', box = next(i);
        for (let j = i; j < Math.min(i + 24, items.length); j++) {
            if (j > i && !near(next(j - 1), next(j)))
                break;
            joined += items[j].clean;
            box = combine(box, next(j));
            if (joined.length > key.length + 1)
                break;
            if (!items[j].clean)
                continue;
            const exact = key === joined;
            if (!exact && (!similar(joined, key) || !fuzzy && joined.length !== key.length))
                continue;
            if (j > i && !/[\s\p{P}]/u.test(q.target) && !exact)
                continue;
            if (neighbor && (!items[j + 1] || !near(next(j), next(j + 1)) || !similar(items[j + 1].clean, neighbor)))
                continue;
            let score = exact ? 10 : 4;
            if (t.word.text === q.target)
                score += 1;
            if (q.style && items.slice(i, j + 1).some(v => !v.styles?.includes(q.style)))
                continue;
            if (context) {
                const prior = items.slice(Math.max(0, i - 30), i), following = items.slice(j + 1, j + 31);
                const before = prior.map(v => v.clean).join('');
                const after = following.map(v => v.clean).join('');
                const pos = context.indexOf(key);
                const l = q.side === 'after' ? context : q.side ? '' : pos < 0 ? context : context.slice(0, pos);
                const r = q.side === 'before' ? context : q.side ? '' : pos < 0 ? context : context.slice(pos + key.length);
                let evidence = 0;
                for (let k = 1; k <= Math.min(32, l.length) && before.endsWith(l.slice(-k)); k++)
                    evidence++;
                for (let k = 1; k <= Math.min(32, r.length) && after.startsWith(r.slice(0, k)); k++)
                    evidence++;
                const followingLine = following.filter(v => v.line === items[j].line).map(v => v.clean).join('');
                const priorLine = prior.filter(v => v.line === t.line).map(v => v.clean).join('');
                if (l && priorLine.endsWith(l))
                    score += 2;
                if (r && followingLine.startsWith(r))
                    score += 2;
                if ((l || r) && evidence < Math.min(2, l.length + r.length))
                    continue;
                score += Math.min(32, evidence);
            }
            if (q.row || q.paragraph) {
                const tokens = paper[t.line].tokens;
                if (tokens[0] === t)
                    score += 2;
            }
            candidates.push({ score, exact, start: i, end: j, box, word: t.word });
            break;
        }
    }
    if (!candidates.length)
        return null;
    const exact = candidates.filter(c => c.exact);
    const pool = exact.length ? exact : candidates;
    const best = Math.max(...pool.map(c => c.score));
    const ranked = q.occurrence ? pool : pool.filter(c => c.score === best);
    if (!q.occurrence && ranked.length !== 1)
        return null;
    const chosen = ranked.at(q.occurrence === -1 ? -1 : (q.occurrence ?? 1) - 1);
    if (!chosen)
        return null;
    const { start, end, word } = chosen;
    let b = chosen.box, x = (b.x0 + b.x1) / 2;
    const text = normalize(word.text), name = normalize(q.target), ix = text.indexOf(name);
    if (q.glyph || q.pair) {
        if (start !== end || text.length !== word.text.length || name.length !== q.target.length)
            return null;
        const value = normalize(q.glyph ?? q.pair);
        if (!value)
            return null;
        const positions = [];
        for (let i = name.indexOf(value); i >= 0; i = name.indexOf(value, i + 1))
            positions.push(i);
        if (!q.glyphIndex && positions.length !== 1)
            return null;
        const at = positions.at(q.glyphIndex === -1 ? -1 : (q.glyphIndex ?? 1) - 1);
        if (at === undefined)
            return null;
        const from = ix >= 0 ? ix : text.search(/[\p{L}\p{N}]/u);
        if (from < 0 || text.slice(from + at, from + at + value.length) !== value)
            return null;
        const left = pixelBox(word, from + at, from + at + (q.pair ? 1 : value.length), width, height, rgb);
        if (!left)
            return null;
        b = left;
        if (q.pair) {
            const right = pixelBox(word, from + at + 1, from + at + value.length, width, height, rgb);
            if (!right || right.x0 < left.x0)
                return null;
            x = (left.x1 + right.x0) / 2;
        }
        else
            x = (b.x0 + b.x1) / 2;
    }
    else if (q.neighbor) {
        const neighborBox = next(end + 1);
        if (neighborBox.x0 < b.x1)
            return null;
        x = (b.x1 + neighborBox.x0) / 2;
    }
    else if (q.mark || q.sentence) {
        const tail = items[end].word;
        const i = q.sentence ? tail.text.search(/[.?!。？！]$/u) : tail.text.lastIndexOf(q.mark);
        if (i < 0 || i < tail.text.length - 2)
            return null;
        const mark = pixelBox(tail, i, i + 1, width, height, rgb);
        if (!mark)
            return null;
        b = mark;
        x = q.sentence ? mark.x1 : Math.round((mark.x0 + mark.x1) / 2);
    }
    else {
        if (q.row || q.paragraph && q.box) {
            b = q.box ? textRegion(paper.map(row => row.tokens.map(t => t.word)), items[start].line, !!q.paragraph) :
                paper[items[start].line].tokens.map(t => t.word.bbox).reduce(combine);
        }
        else if (!(q.paragraph && q.edge === 'right') && start === end && ix >= 0 && text.length === word.text.length && name.length !== text.length) {
            const inner = pixelBox(word, ix, ix + name.length, width, height, rgb);
            if (inner)
                b = inner;
            else if (q.edge || q.box)
                return null;
        }
        if (!q.box && q.edge && start === end && ix < 0 && /^[\p{P}]|[\p{P}]$/u.test(text))
            return null;
        x = q.edge === 'left' ? b.x0 : q.edge === 'right' ? b.x1 : (b.x0 + b.x1) / 2;
    }
    if (!bound(b, width, height))
        return null;
    const pad = q.box ? Math.round(h(b) * (q.paragraph ? .045 : q.row ? .14 : .09)) : 0;
    const padX = q.glyph ? Math.max(pad, h(b) * .14, (b.x1 - b.x0 < h(b) * .32 ? Math.round(h(b) * .17) : 0)) : pad;
    if (q.box)
        return { box: { x0: Math.max(0, b.x0 - padX) / width, y0: Math.max(0, b.y0 - pad) / height,
                x1: Math.min(width, b.x1 + padX) / width, y1: Math.min(height, b.y1 + pad) / height } };
    return { point: { x: Math.max(0, Math.min(width - 1, x)) / width, y: middle(b) / height } };
}
