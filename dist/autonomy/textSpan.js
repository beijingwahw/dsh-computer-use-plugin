import { styledRange, styleConstraint, validStyle } from './styledText.js';
const ordinals = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
function ordinal(s) {
    const i = ordinals.indexOf(s.toLowerCase());
    if (i >= 0)
        return i + 1;
    const m = /^([1-9]\d?)(st|nd|rd|th)?$/i.exec(s);
    if (!m)
        return 0;
    const n = Number(m[1]), suffix = n >= 11 && n <= 13 ? 'th' : (['', 'st', 'nd', 'rd'][n % 10] || 'th');
    return !m[2] || m[2].toLowerCase() === suffix ? n : 0;
}
function literal(s) {
    const pair = /^(?:"([^"]+)"|'([^']+)'|「([^」]+)」|“([^”]+)”)$/u.exec(s);
    return pair ? pair.slice(1).find(Boolean) : '';
}
const plain = (s) => literal(s) || (/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’()_-]*$/u.test(s) ? s : '');
const sane = (s) => typeof s === 'string' && s.length <= 160 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(s) && s.trim() === s;
export function validSpan(q, label) {
    if (!q || typeof q !== 'object' || Array.isArray(q) || Object.keys(q).length !== 7 ||
        !['kind', 'rule', 'index', 'count', 'scope', 'value', 'anchor'].every(k => Object.hasOwn(q, k)) ||
        !['Text selection', 'Submit', 'Done', 'Apply', '提交', '完成', '应用'].includes(label) ||
        !['paragraph', 'heading', 'title', 'sentence', 'literal', 'word', 'inside', 'style', 'line', 'following', 'titleWord', 'titlePart', 'fragment'].includes(q.kind) ||
        ![q.index, q.scope, q.count].every(n => Number.isInteger(n) && n >= 0 && n <= 99) || !q.count ||
        !sane(q.value) || !sane(q.anchor))
        return false;
    if (!['index', 'unique', 'last', 'exact'].includes(q.rule) && (!/[\p{L}\p{N}]/u.test(q.value) || q.rule === 'between' && !/[\p{L}\p{N}]/u.test(q.anchor)))
        return false;
    if (q.kind === 'style')
        return q.rule === 'exact' && q.count === 1 && validStyle(q.anchor);
    if (q.kind === 'line')
        return q.rule === 'exact' && q.index > 0 && !!q.value && !q.anchor;
    if (q.kind === 'titlePart')
        return q.rule === 'exact' && !q.index && !q.scope && q.count === 1 && !!q.value && q.anchor.includes(q.value);
    if (q.kind === 'fragment')
        return q.rule === 'between' && !q.index && q.count === 1;
    if (q.kind === 'titleWord')
        return q.rule === 'exact' && !q.index && !q.scope && q.count === 1 && !!q.value && !q.anchor;
    if (q.kind === 'following')
        return q.rule === 'exact' && !q.index && !!q.value && !q.anchor;
    if (q.scope && !['sentence', 'word', 'literal', 'inside'].includes(q.kind))
        return false;
    if (q.count > 1 && !['paragraph', 'sentence'].includes(q.kind))
        return false;
    if (q.kind === 'inside')
        return q.rule === 'exact' && !!q.value && !!q.anchor && !q.index && q.anchor.includes(q.value);
    if (q.kind === 'literal' || q.kind === 'word')
        return q.rule === 'exact' && !!q.value && !q.anchor && !q.index;
    if (q.rule === 'index' || q.rule === 'unique' || q.rule === 'last')
        return !q.value && !q.anchor && (q.rule === 'index' ? q.index > 0 : !q.index);
    return !q.index && ['exact', 'prefix', 'suffix', 'contains', 'between'].includes(q.rule) &&
        !!q.value && (q.rule === 'between' ? !!q.anchor : !q.anchor);
}
// Closed grammar for browser activation. A more permissive vocabulary is only
// available to the read-only screenshot locator, which cannot dispatch input.
export function parseSpanGoal(goal, locateOnly = false) {
    if (typeof goal !== 'string' || goal.length > 320)
        return null;
    if (locateOnly)
        goal = goal.replace(/[\r\n]+/gu, ' ').replace(/ +/g, ' ').trim();
    if (/[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const finish = /(?: and click (Submit|submit|Apply|Done)\.?|，点击「(提交|应用|完成)」。?)$/u.exec(goal);
    const label = finish?.[1] === 'submit' ? 'Submit' : finish?.[1] ?? finish?.[2] ?? 'Text selection';
    if (finish)
        goal = goal.slice(0, finish.index);
    const reference = locateOnly ? (s) => plain(s) || (/^'[^'].*'$/u.test(s) ? s.slice(1, -1) : '') : literal;
    let scope = 0;
    const make = (kind, rule, value = '', anchor = '', index = 0, count = 1) => {
        const highlight = { kind, rule, value, anchor, index, count, scope };
        return validSpan(highlight, label) ? { role: 'button', highlight, label } : null;
    };
    if (locateOnly) {
        goal = goal.replace(/^please /iu, '').replace(/^from first to last word, /iu, '');
        const front = /^in paragraph ([1-9]\d?), (.+)$/iu.exec(goal);
        if (front) {
            scope = +front[1];
            goal = front[2];
        }
        const reverse = /^from (.+?) to (.+?), (?:click and drag (?:to (?:select|highlight)|over)|drag (?:across|to (?:highlight|select))|draw a selection over|mark|outline|trace(?: over)?|swipe (?:across|to select)|highlight|select) (?:the (?:range|extent|span) of )?the (?:entire )?(sentence|paragraph|text)$/iu.exec(goal);
        if (reverse)
            return make(reverse[3].toLowerCase() === 'text' ? 'fragment' : reverse[3].toLowerCase(), 'between', reference(reverse[1]), reference(reverse[2]));
        const lead = /^starting with (.+?), (?:click and drag (?:to (?:select|highlight)|over)|drag (?:across|to (?:highlight|select))|draw a selection over|select|highlight|trace(?: over)?|outline|mark|swipe (?:across|to select)) (?:the (?:range|extent|span) of )?the next (\d+) words?\.?$/iu.exec(goal);
        if (lead)
            return make('following', 'exact', reference(lead[1]), '', 0, +lead[2]);
    }
    const styleName = (s) => styleConstraint(locateOnly ? s.replace(/ and /giu, ' ') : s);
    const styled = (name, term = '', index = 0) => {
        const flag = styleName(name);
        return flag ? make('style', 'exact', term, flag, index) : null;
    };
    const marked = /^选中(?:第([1-9]\d?)段中的)?(?:第([1-9]\d?)组)?([^「」]+?)(?:的)?(?:文字|文本|「([^」]+)」)。?$/u.exec(goal);
    if (marked) {
        scope = +(marked[1] ?? 0);
        const style = styled(marked[3], marked[4], +(marked[2] ?? 0));
        if (style)
            return style;
    }
    const zh = /^(?:选中|选择)(?:第([1-9]\d?)段(?:中的)?|)(?:「([^」]+)」(?:中的「([^」]+)」)?)?。?$/u.exec(goal);
    if (zh) {
        if (!zh[2])
            return make('paragraph', 'index', '', '', Number(zh[1]));
        scope = +(zh[1] ?? 0);
        return zh[3] ? make('inside', 'exact', zh[3], zh[2]) : make('literal', 'exact', zh[2]);
    }
    const multi = /^选中第([1-9]\d?)至第([1-9]\d?)段。?$/u.exec(goal);
    if (multi)
        return make('paragraph', 'index', '', '', +multi[1], +multi[2] - +multi[1] + 1);
    const verb = (locateOnly ? /^(?:click and drag (?:to (?:select|highlight)|over)|drag (?:across|to (?:highlight|select))|draw a selection over|mark|outline|trace(?: over)?|swipe (?:across|to select)|find|highlight|select) /iu :
        /^(?:Select|Highlight|Drag to (?:highlight|select)) /iu).exec(goal);
    if (!verb)
        return null;
    let text = goal.slice(verb[0].length).replace(/\.$/u, '').replace(/^the (?:range|extent|span) of /iu, '');
    const fromEnds = locateOnly && /^from start to end of /iu.test(text);
    if (locateOnly)
        text = text.replace(/^from start to end of /iu, '').replace(/ and (?:trace|select|outline|click and drag to select) (?:the span of )?it$/iu, '');
    if (locateOnly)
        text = text.replace(/^all of paragraph /iu, 'paragraph ').replace(/^the (closing|final|last) sentence/iu, 'last 1 sentence');
    const sub = / (?:in|of) (?:the (\w+) paragraph|paragraph (\d+))$/iu.exec(text);
    if (sub && !/^the text$/iu.test(text.slice(0, sub.index))) {
        if (scope)
            return null;
        scope = ordinal(sub[1] ?? sub[2]);
        if (!scope)
            return null;
        text = text.slice(0, sub.index);
    }
    if (locateOnly) {
        text = text.replace(/ and (?:trace(?: over)?|select(?: from start to end of)?|outline|mark|highlight|swipe (?:across|to select)|(?:click and )?drag (?:to select|over|across|to highlight)) (?:the (?:span|extent|range) of )?it$/iu, '')
            .replace(/^(?:the )?main title(?= |$)/iu, 'title')
            .replace(/^(?:the )?(?:whole |entire |full )paragraph (\d+)$/iu, 'paragraph $1')
            .replace(/^(?:the )?closing (\d+) sentences$/iu, 'last $1 sentences')
            .replace(/^(?:the )?(\w+) section header$/iu, '$1 heading')
            .replace(/^((?:the )?(?:sentence|paragraph) that )goes from /iu, '$1from ')
            .replace(/^(?:the )?opening sentence$/iu, 'first sentence');
        const limits = /^(?:the )?(sentence|paragraph) (?:that )?(?:starts?|starting|begins?|beginning) with (.+?) and (?:ends?|ending) with (.+)$/iu.exec(text);
        if (limits)
            return make(limits[1].toLowerCase(), 'between', reference(limits[2]), reference(limits[3]));
        const fragment = /^(?:the (?:phrase|text) )?from (.+?) to (.+)$/iu.exec(text);
        if (fragment)
            return make('fragment', 'between', reference(fragment[1]), reference(fragment[2]));
        const titlePart = /^(?:the (?:letters|characters) )?(.+?) (?:within|in|inside) (?:the word )?(.+) in the title$/iu.exec(text);
        if (titlePart)
            return make('titlePart', 'exact', reference(titlePart[1]), reference(titlePart[2]));
        const inTitle = /^(?:(?:the )?(?:word|term|place|city\/country|person(?:'s name)?|name|date:?|organization:?|location:?) )?(.+) in the title$/iu.exec(text);
        if (inTitle)
            return make('titleWord', 'exact', reference(inTitle[1]));
        const end = /^how paragraph ([1-9]\d?) ends$/iu.exec(text);
        if (end && !scope) {
            scope = +end[1];
            return make('sentence', 'last');
        }
        const group = /^(?:the )?(\w+) ([\p{L} -]+) (?:text|words)$/iu.exec(text);
        if (group && ordinal(group[1]) && styleName(group[2]))
            return styled(group[2], '', ordinal(group[1]));
    }
    if (literal(text))
        return make('literal', 'exact', literal(text));
    const style = /^(?:the )?(?:(\w+) group of )?([\p{L} -]+?) (?:words?|text)(?::? (.+))?$/iu.exec(text);
    if (style && styleName(style[2])) {
        const order = style[1] ? ordinal(style[1]) : 0;
        const term = style[3] ? reference(style[3]) : '';
        if (style[1] && !order || style[3] && !term)
            return null;
        return styled(style[2], term, order);
    }
    const shortStyle = /^(?:the )?([\p{L} -]+?) ("[^"]+"|'[^']+')$/iu.exec(text);
    if (shortStyle && styleConstraint(shortStyle[1]))
        return styled(shortStyle[1], literal(shortStyle[2]));
    if (locateOnly) {
        const attr = /^(.+?) \(the (?:text with (.+)|(.+) text)\)$/iu.exec(text);
        if (attr)
            return literal(attr[1]) ? styled(attr[2] ?? attr[3], literal(attr[1])) : null;
        const post = /^(?:the )?(?:words?|text) in ([\p{L} -]+)$/iu.exec(text);
        if (post && styleConstraint(post[1]))
            return styled(post[1]);
        const line = /^(?:the )?(?:(?:term|word) )?(?:(\w+) )?("[^"]+"|'[^']+') on (?:line (\d+)|the (\w+) line)$/iu.exec(text);
        if (line) {
            const occurrence = line[1] ? ordinal(line[1]) : 1;
            if (!occurrence)
                return null;
            return make('line', 'exact', literal(line[2]), '', ordinal(line[3] ?? line[4]), occurrence);
        }
        const onLine = /^(?:the )?(?:person|individual|name|date|(?:geographic )?location|organization|institution|company):? (.+) on (?:line (\d+)|the (\w+) line)$/iu.exec(text);
        if (onLine)
            return make('line', 'exact', reference(onLine[1]), '', ordinal(onLine[2] ?? onLine[3]));
        const follow = /^(.+?) (?:plus the following|and the next) (\d+) words?$/iu.exec(text);
        if (follow)
            return make('following', 'exact', plain(follow[1]), '', 0, +follow[2]);
        const entity = /^(?:the )?(?:individual|person(?:'s name)?|(?:geographic )?location|organization(?: name)?|institution|company|city\/country|place|temporal reference|time reference|date|name|entity)(?: mentioned)?:? (.+)$/iu.exec(text);
        if (entity && !/\bon (?:the )?(?:\w+ )?line\b/iu.test(entity[1]) && !/^mentioned /iu.test(entity[1]))
            return make('literal', 'exact', reference(entity[1]));
        const opening = /^how paragraph (\d+) begins$/iu.exec(text);
        if (opening && +opening[1] && !scope) {
            scope = +opening[1];
            return make('sentence', 'index', '', '', 1);
        }
        const first = /^(?:the )?(?:opening|beginning|first) (\d+) (sentences|paragraphs)$/iu.exec(text);
        if (first)
            return make(first[2].toLowerCase() === 'sentences' ? 'sentence' : 'paragraph', 'index', '', '', 1, +first[1]);
        text = text.replace(/^(?:the )?(?:closing|last|final) (paragraph|sentence)$/iu, 'last 1 $1')
            .replace(/^(?:the )?(?:whole |all of )/iu, '').replace(/^(?:the )?main title$/iu, 'title')
            .replace(/^the (?:letters|characters) /iu, '').replace(/ inside the word /iu, ' in the word ')
            .replace(/^the words /iu, 'the phrase ').replace(/^(the )?heading with /iu, 'heading containing ')
            .replace(/^((?:the )?(?:sentences|paragraphs) \d+)[–-](\d+)$/iu, '$1 to $2')
            .replace(/^(?:the )?(?:next )?(\d+) (paragraphs|sentences) (?:in a row from|starting at) /iu, '$1 $2 starting from ');
    }
    const inner = /^(?:the characters )?(.+?) (?:within|in) (?:the word )?(.+)$/iu.exec(text);
    if (inner && !/^(?:the )?(?:text|sentence|paragraph|heading|section header)\b/iu.test(inner[1])) {
        const a = reference(inner[1]), b = reference(inner[2]);
        if (a && b && b.includes(a))
            return make('inside', 'exact', a, b);
    }
    const explicit = /^(?:the )?(word|term|phrase|text) (.+)$/iu.exec(text);
    if (explicit) {
        const value = reference(explicit[2]);
        if (value && (!/^in the /iu.test(value) || locateOnly && !!literal(explicit[2])))
            return make(/^(?:word|term)$/iu.test(explicit[1]) ? 'word' : 'literal', 'exact', value);
    }
    const raw = text;
    text = text.replace(/^(?:the )?text in /iu, '').replace(/^the /iu, '').replace(/^document title$/iu, 'title');
    if (/^paragraph(?: below)?$/iu.test(text))
        return make('paragraph', 'unique');
    if (/^title$/iu.test(text))
        return make('title', 'unique');
    const ending = /^(?:last|final|concluding) ([1-9]\d?) (paragraph|sentence)s?$/iu.exec(text);
    if (ending)
        return make(ending[2].toLowerCase(), 'last', '', '', 0, +ending[1]);
    const num = /^(?:(\w+) (paragraph|sentence|heading)|(paragraph|sentence|heading) (\d+))$/iu.exec(text);
    if (num)
        return make((num[2] ?? num[3]).toLowerCase(), 'index', '', '', ordinal(num[1] ?? num[4]));
    const range = /^(paragraphs|sentences) (\d+) (?:through|to) (\d+)$/iu.exec(text);
    if (range)
        return make(range[1].toLowerCase().slice(0, -1), 'index', '', '', +range[2], +range[3] - +range[2] + 1);
    const run = /^(\d+) (?:consecutive )?(paragraph|sentence)s (?:starting (?:from|with)|beginning with) \2 (\d+)$/iu.exec(text);
    if (run)
        return make(run[2].toLowerCase(), 'index', '', '', +run[3], +run[1]);
    const block = /^(?:(\d+) (?:consecutive )?)?(?:full |entire )?(paragraph|sentence|heading|(?:section )?header|title)s? (.+)$/iu.exec(text);
    if (block) {
        const k = /header/i.test(block[2]) ? 'heading' : block[2].toLowerCase();
        const tail = block[3].replace(/^that /iu, ''), count = Number(block[1] ?? 1);
        const pair = /^from (.+) to (.+)$/iu.exec(tail);
        if (pair)
            return make(k, 'between', reference(pair[1]), reference(pair[2]), 0, count);
        const ref = /^(beginning|starting|starts?|begins?|ending|ends?|containing)(?: with| in)? (.+)$/iu.exec(tail);
        if (ref)
            return make(k, /^end/i.test(ref[1]) ? 'suffix' : /^containing/i.test(ref[1]) ? 'contains' : 'prefix', reference(ref[2]), '', 0, count);
        if (k === 'title' || k === 'heading')
            return make(k, 'exact', locateOnly ? plain(tail) : literal(tail));
    }
    if (locateOnly) {
        const quoted = [...text.matchAll(/"([^"]+)"|'([^']+)'/gu)];
        if (quoted.length === 1 && /^(?:the )?(?:individual|company|person(?:'s name)?|institution|location|entity|name|organization|geographic location|title|date|time reference|full name)(?: mentioned)?[ :]/iu.test(text) &&
            !/\b(?:next|occurrence|within|sentence|paragraph|characters?|line)\b/iu.test(text)) {
            return make('literal', 'exact', quoted[0][1] ?? quoted[0][2]);
        }
        if (/^'[^'].*'$/u.test(raw))
            return make('literal', 'exact', reference(raw));
        // Implicit quotations are restricted to the read-only resolver.
        if (!/\b(?:on line|paragraph|heading|sentence|words?|text|title|line|characters?|letters?|click|then|select|highlight|drag|submit|send|delete|copy|paste)\b/iu.test(raw) &&
            /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'’()–-]{0,94}$/u.test(raw))
            return make(/\s/u.test(raw) ? 'literal' : 'word', 'exact', raw);
        if (fromEnds && !/\b(?:on line|paragraph|heading|sentence|words?|text)\b/iu.test(text))
            return make('literal', 'exact', plain(text));
    }
    return null;
}
const whole = (b, block) => ({ start: { block, offset: 0 }, end: { block, offset: b.text.length } });
const norm = (s) => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
export function resolveSpan(q, blocks, optical = false) {
    if (!validSpan(q, 'Text selection') || !blocks.length || blocks.length > 512 ||
        blocks.some(b => !b.text || b.text.length > 16000) || blocks.reduce((s, b) => s + b.text.length, 0) > 80000)
        return null;
    if (q.kind === 'style')
        return styledRange(blocks, q, optical);
    if (!optical && (q.kind === 'line' || q.kind === 'following' || q.kind === 'titleWord' || q.kind === 'titlePart' || q.kind === 'fragment'))
        return null;
    const para = blocks.map((b, i) => b.kind === 'paragraph' ? i : -1).filter(i => i >= 0);
    if (q.scope > para.length)
        return null;
    const candidates = [];
    let line = 0, occurrence = 0;
    const segmenter = q.kind === 'sentence' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
    for (const [block, b] of blocks.entries()) {
        if (q.scope && block !== para[q.scope - 1])
            continue;
        if (q.kind === 'fragment') {
            const text = b.text.toLowerCase(), left = q.value.toLowerCase(), right = q.anchor.toLowerCase();
            if (text.length !== b.text.length || left.length !== q.value.length || right.length !== q.anchor.length)
                continue;
            const atWord = (i, key) => !/[\p{L}\p{N}]/u.test(text[i - 1] ?? '') && !/[\p{L}\p{N}]/u.test(text[i + key.length] ?? '');
            let start = -1;
            while ((start = text.indexOf(left, start + 1)) !== -1) {
                if (!atWord(start, left))
                    continue;
                const lo = start + left.length;
                const tail = text.slice(lo, lo + 180);
                let j = -1;
                while ((j = tail.indexOf(right, j + 1)) !== -1) {
                    const end = lo + j;
                    if (!atWord(end, right))
                        continue;
                    if (candidates.length)
                        return null;
                    candidates.push({ start: { block, offset: start }, end: { block, offset: end + right.length } });
                }
            }
            continue;
        }
        if (q.kind === 'line') {
            if (b.kind !== 'paragraph')
                continue;
            const starts = b.lines ?? [];
            for (let j = 0; j < starts.length; j++) {
                if (++line !== q.index)
                    continue;
                const start = starts[j], end = starts[j + 1] ?? b.text.length;
                if (/\s/u.test(q.value)) {
                    const part = b.text.slice(start, end);
                    const key = q.value.toLowerCase(), source = part.toLowerCase();
                    if (key.length !== q.value.length || source.length !== part.length)
                        return null;
                    let i = -1;
                    while ((i = source.indexOf(key, i + 1)) !== -1) {
                        if (/[\p{L}\p{N}]/u.test(source[i - 1] ?? '') || /[\p{L}\p{N}]/u.test(source[i + key.length] ?? ''))
                            continue;
                        if (++occurrence === q.count)
                            return { start: { block, offset: start + i }, end: { block, offset: start + i + key.length } };
                    }
                    return null;
                }
                const words = new Intl.Segmenter('und', { granularity: 'word' });
                for (const part of words.segment(b.text.slice(start, end))) {
                    if (part.isWordLike && norm(part.segment) === norm(q.value) && ++occurrence === q.count) {
                        const offset = start + part.index;
                        return { start: { block, offset }, end: { block, offset: offset + part.segment.length } };
                    }
                }
                return null;
            }
        }
        if (segmenter && b.kind === 'paragraph') {
            const marker = optical ? /^(?:\d+[.)]|[•▪◦*])\s+/u.exec(b.text)?.[0].length ?? 0 : 0;
            for (const seg of segmenter.segment(b.text.slice(marker))) {
                const offset = marker + seg.index + seg.segment.length - seg.segment.trimStart().length;
                if (seg.segment.trim())
                    candidates.push({ start: { block, offset }, end: { block, offset: offset + seg.segment.trim().length } });
            }
        }
        else if (b.kind === q.kind)
            candidates.push(whole(b, block));
        else if (['inside', 'word', 'literal', 'following', 'titleWord', 'titlePart'].includes(q.kind)) {
            if ((q.kind === 'titleWord' || q.kind === 'titlePart') && b.kind !== 'title')
                continue;
            const partial = q.kind === 'inside' || q.kind === 'titlePart';
            const search = partial ? q.anchor : q.value;
            const comparable = (s) => optical ? s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '') : s;
            const text = comparable(b.text), key = comparable(search);
            if (!key || text.length !== b.text.length || key.length !== search.length)
                continue;
            let at = -1;
            while ((at = text.indexOf(key, at + 1)) !== -1) {
                if ((q.kind !== 'literal' || optical && /^[\p{L}\p{N}]+$/u.test(key) && /\p{Script=Latin}/u.test(key)) && (/[\p{L}\p{N}]/u.test(text[at - 1] ?? '') || /[\p{L}\p{N}]/u.test(text[at + key.length] ?? '')))
                    continue;
                const inner = partial ? search.indexOf(q.value) : 0;
                if (partial && inner !== search.lastIndexOf(q.value))
                    continue;
                const offset = at + inner;
                if (q.kind === 'following') {
                    let left = q.count;
                    // Count whole whitespace-delimited tokens in alphabetic text.
                    // Attached quotes and punctuation are part of the final token.
                    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(search)) {
                        const tail = b.text.slice(at + key.length);
                        for (const word of tail.matchAll(/\s+(\S+)/gu)) {
                            if (/[\p{L}\p{N}]/u.test(word[1]) && !--left)
                                return { start: { block, offset }, end: { block, offset: at + key.length + word.index + word[0].length } };
                        }
                        continue;
                    }
                    for (const part of new Intl.Segmenter('und', { granularity: 'word' }).segment(b.text.slice(at + key.length))) {
                        if (part.isWordLike && !--left)
                            return { start: { block, offset }, end: { block, offset: at + key.length + part.index + part.segment.length } };
                    }
                    continue;
                }
                candidates.push({ start: { block, offset }, end: { block, offset: offset + q.value.length } });
                if (candidates.length > 1 && !optical)
                    return null;
                if (candidates.length > 512)
                    return null;
            }
        }
    }
    if (q.kind === 'fragment' || q.kind === 'titlePart')
        return candidates.length === 1 ? candidates[0] : null;
    if (optical && candidates.length > 1 && ['inside', 'word'].includes(q.kind)) {
        const exact = candidates.filter(({ start: { block, offset } }) => {
            const term = q.kind === 'inside' ? q.anchor : q.value;
            const at = q.kind === 'inside' ? offset - q.anchor.indexOf(q.value) : offset;
            return blocks[block].text.slice(at, at + term.length) === term;
        });
        const good = exact.length ? exact : candidates;
        const body = good.filter(c => blocks[c.start.block].kind === 'paragraph');
        if (q.kind === 'inside' && body.length === 1)
            return body[0];
        return good.length > 1 ? null : good[0];
    }
    if (optical && q.kind === 'heading') {
        // A page title is a level-one heading. Preserve explicit section matches
        // when possible, and use display order for numbered headings.
        const possible = [];
        for (const [i, b] of blocks.entries()) {
            const title = b.kind === 'title';
            const compact = b.text.length <= 90 && !/[.!?。！？]$/u.test(b.text);
            if (title || b.kind === 'heading' || compact && b.lines?.length === 1)
                possible.push(whole(b, i));
        }
        if (q.rule === 'index' || !candidates.length) {
            candidates.splice(0, candidates.length, ...possible);
        }
        else {
            for (const c of possible)
                if (blocks[c.start.block].kind !== 'heading')
                    candidates.push(c);
        }
    }
    if (!candidates.length || q.count > candidates.length)
        return null;
    if (q.rule === 'unique')
        return candidates.length === 1 ? candidates[0] : null;
    if (q.rule === 'exact' && ['literal', 'word', 'inside', 'titleWord'].includes(q.kind))
        return candidates[0];
    const matches = [];
    for (let i = 0; i + q.count <= candidates.length; i++) {
        const a = candidates[i].start, b = candidates[i + q.count - 1].end;
        if (q.rule === 'index' && i + 1 !== q.index || q.rule === 'last' && i + q.count !== candidates.length)
            continue;
        if (!optical && a.block !== b.block && blocks.slice(a.block, b.block + 1).some(p => p.kind !== 'paragraph'))
            continue;
        const left = norm(blocks[a.block].text.slice(a.offset, a.block === b.block ? b.offset : undefined));
        const right = norm(blocks[b.block].text.slice(a.block === b.block ? a.offset : 0, b.offset)).replace(/[\p{P}]+$/gu, '');
        const term = norm(q.value);
        if (q.rule === 'prefix' && !left.startsWith(term) || q.rule === 'suffix' && !right.endsWith(term.replace(/[\p{P}]+$/gu, '')) ||
            q.rule === 'contains' && !left.includes(term) || q.rule === 'exact' && left !== term ||
            q.rule === 'between' && (!left.startsWith(term) || !right.endsWith(norm(q.anchor).replace(/[\p{P}]+$/gu, ''))))
            continue;
        matches.push({ start: a, end: b });
        if (matches.length > 1)
            return optical ? matches[0] : null;
    }
    return matches[0] ?? null;
}
