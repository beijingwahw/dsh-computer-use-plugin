import { captionKey, readRun, usable, word } from './ocrCaption.js';
// For these actions a page title, a sibling option or a keyword in the
// digest cannot stand in for a missing caption, even on a mixed surface.
export function requestsCaption(subject) {
    return /^(?:please +|请\s*)?(?:(?:check|uncheck|unselect|enable|disable|toggle|expand|browse|activate|sort)\s|启用|停用|勾选)/i.test(subject.trim());
}
// Free-form requests can name both a target and its surroundings. Only a
// complete caption is actionable on a word-only surface. Keep numbers,
// short words and punctuation: saving "Copy 2" as "Copy" loses identity.
function captions(subject) {
    const s = captionKey(subject).replace(/^(?:please |请\s*)/, '').replace(/[.!。！]$/, '');
    if (!s || s.length > 256 || /\b(?:drag|resize|slider|scrollbar|arrow|chevron|icon|ruler|handle|canvas|left of|right of|next to|above|below|except|not|without|instead|then|unless|or|and)\b|拖动|拖拽|滑块|滚动条|图标|箭头|旁边|左侧|右侧|而非|然后|或/i.test(s))
        return [];
    // A quoted target is usable only in a known grammatical position. Never
    // extract the name of a window to be dismissed or an input payload.
    const quoted = /^(?:(?:check|uncheck|expand|inspect|view|enable|disable|toggle) (?:the )?(?:menu item )?)?(?:"([^"]+)"|'([^']+)'|“([^”]+)”|「([^」]+)」|\x60([^\x60]+)\x60)(?: selection| in the menu bar)?$/.exec(s);
    if (quoted)
        return [quoted.slice(1).find(v => !!v)];
    if (/["「『“‘\x60]|(?:^|\s)'/.test(s))
        return [];
    const result = [s];
    // A completion state can be preceded by a start action for the same
    // process. Keep the full process name, not just a shared CJK bigram.
    const process = /^([\p{Script=Han}]{0,12}(?:任务|作业|流程|进程|程序|服务))(?:已?完成|已?启动|已?运行)$/u.exec(s);
    if (process && !/未|不|禁止|停止|取消/.test(process[1]))
        result.push(process[1] + '启动', '启动' + process[1]);
    const state = /^([\p{Script=Han}]{2,12})已(更新|刷新|同步|展开|收起|打开|加载)$/u.exec(s);
    if (state && !/未|不|禁止|停止|取消/.test(state[1]))
        result.push(state[2] + state[1]);
    const explore = /^(?:i want to (?:know|see) )?what(?:'s| is) (?:under|in) (?:the )?([a-z ]+) (?:menu|function)\??$/.exec(s);
    if (explore)
        result.push(explore[1]);
    if (/^browse for (?:the |an? )?[\p{L}\d -]+$/u.test(s))
        result.push('browse');
    if (/^edit this [\p{L}\d-]+$/u.test(s))
        result.push('edit', 'edit...');
    if (/^cancel \w+ing\b/.test(s))
        result.push('cancel');
    // Consider the full visible command. Strip descriptive context only after
    // recognised verbs. Do not reduce a state change to its generic verb.
    const verb = /^(?:check|uncheck|unselect|expand|browse|inspect|enter|visit|enable|disable|toggle|use|activate|find|locate|view) (?:the )?/.exec(s);
    const main = s.split(/ (?:of|in|for|under|to be|by clicking) /, 1)[0];
    if (verb) {
        const name = main.slice(verb[0].length);
        if (name) {
            result.push(main, name);
            if (!/ (?:to be|by clicking) /.test(s))
                result.push(s.slice(verb[0].length));
            const section = /^(.+) (?:preferences|options|settings group)$/.exec(name);
            if (section && !s.startsWith('expand '))
                result.push(section[1]);
        }
    }
    else if (/^(?:insert|add|create|filter|clear|manage) /.test(s)) {
        result.push(main);
    }
    else if (/^(?:set|restore|move|copy|send) (?:this|the) \w+ (?:as|from|to|by) /.test(s)) {
        result.push(s.replace(/ (?:this|the) \w+ /, ' '));
    }
    else if (/^(?:close|cancel|reset|restart|mirror|preview) (?:the |this |to |from )/.test(s)) {
        result.push(s.split(' ', 1)[0]);
    }
    else if (/^(?:查看|查找|启用|停用|检查|展开|勾选)/.test(s)) {
        result.push(s.slice(2).trim());
    }
    // OCR sometimes retains a period at the end of a caption. Preserve it
    // on the returned word and never relax quoted identifiers or extensions.
    return result.flatMap(name => /^[a-z ]+$/.test(name) ? [name, name + '.'] : [name]);
}
// A sort key must be a column header. Require peers on the same baseline
// and beneath the header row, and never infer a requested sort direction.
function sortHeader(subject) {
    if (!/^(?:please +)?sort\b/i.test(subject.trim()))
        return null;
    const m = /^sort (?:the )?(?:shown |selected )?(?:files|items|records|list|table) (?:by|according to|in the order of) (?:the )?((?:file )?(?:name|size|type)|date|modified(?: time)?|date modified|created(?: time)?)\.?$/.exec(captionKey(subject).replace(/^please /, ''));
    if (!m)
        return [];
    const key = m[1].replace(/^file /, '').replace(/^date modified$/, 'modified').replace(/ time$/, '');
    return [m[1], key];
}
function isColumnHeader(target, elements) {
    const h = target.bbox.y1 - target.bbox.y0;
    let peer = false, below = false;
    for (const el of elements) {
        if (!word(el) || el === target || !usable(el) || !(el.confidence >= 0.6 && el.confidence <= 1))
            continue;
        const dy = el.center.y - target.center.y;
        if (Math.abs(dy) < h * 0.45 && Math.abs(el.center.x - target.center.x) >= h * 2
            && /^(?:name|size|type|date|modified|created|kind|owner)$/i.test(el.label))
            peer = true;
        if (dy > h && dy < 8 * h && Math.abs(el.bbox.x0 - target.bbox.x0) <= 12 * h)
            below = true;
        if (peer && below)
            return true;
    }
    return false;
}
// Descriptions of a destination can include a purpose clause. Never loosen
// a quoted label or a requested control role to a lexical substring. For
// a dialog prefer the explicit ellipsis used by desktop menu commands.
export function destination(elements, request) {
    if (request.length > 200 || !/^(?:open|show|switch to|view|visit) /i.test(request))
        return null;
    const text = captionKey(request).replace(/[.!]$/, '');
    if (/\b(?:and|or|not|except|after|before|without|then|only|unless|instead|first|last|left|right|above|below|next|other|another|different|button|link|icon|checkbox|menu|slider|dropdown)\b/.test(text))
        return null;
    const object = /^(open|show|switch to|view|visit) (?:the )?([\p{L}\d -]+)$/u.exec(text);
    if (!object)
        return null;
    const base = object[2].split(/ to (?:view|see|check|review|browse|inspect|read|look at) /, 1)[0];
    const prompt = /^(.+?) (?:dialog(?: box)?|window)(?: for (?:the |this ).+)?$/.exec(base);
    if (prompt) {
        if (/\b(?:delete|erase|submit|send|pay|remove|purchase|install|format|reset|allow|accept|confirm|buy|publish|approve|uninstall)\b/.test(prompt[1]))
            return null;
        return matchReadings(elements, [prompt[1] + '...'], true);
    }
    const section = /^(.+?) (settings|sheet|tab|page|adjustment controls)$/.exec(base);
    const of = object[1] === 'show' && /^(.+) of (?:this|the current) .+$/.exec(base);
    const name = section?.[1] ?? (of ? of[1] : base !== object[2] ? base : '');
    if (name.length < 3 || /\b(?:delete|clear|remove|save|send|share|submit|publish|pay|install|uninstall|download|upload|export|buy|confirm|cancel|reset|allow|accept|decline|close|start|stop|run|quit|exit|erase|format|import|replace|sign)\b/.test(name))
        return null;
    const tab = section?.[2] === 'tab' || section?.[2] === 'sheet';
    const match = matchReadings(elements, [name], true, false, tab ? 'tab' : undefined);
    if (!match || !word(match.element))
        return match;
    // In a sidebar, a lone category label can remain readable under a
    // blocking dialog. Require an observed navigation strip for that reading.
    if (!tab && section?.[2] !== 'settings')
        return match;
    // No role information in raw OCR. Require a row of separated tab peers.
    const el = match.element, h = el.bbox.y1 - el.bbox.y0;
    return elements.some(p => p !== el && word(p) && usable(p) && typeof p.label === 'string'
        && p.confidence >= 0.6 && p.confidence <= 1
        && Math.abs(p.center.y - el.center.y) < h * 0.45 && /\p{L}{2}/u.test(p.label)
        && Math.max(el.bbox.x0 - p.bbox.x1, p.bbox.x0 - el.bbox.x1) >= h
        && Math.abs(p.center.x - el.center.x) <= 14 * h) ? match : null;
}
/** Resolve all phrase starts in one pass. Different plausible readings
 * must agree on a unique landing. A fixed scan budget bounds work on dense or repeated text. */
export function captionLanding(elements, subject) {
    const header = sortHeader(subject);
    return matchReadings(elements, header ?? captions(subject), requestsCaption(subject), !!header);
}
function matchReadings(elements, labels, includeControls, header = false, role) {
    const readings = [...new Set(labels)].filter(s => s && s.split(' ').length <= 8);
    if (!readings.length)
        return null;
    const starts = new Map();
    for (const phrase of readings) {
        const first = phrase.split(' ', 1)[0];
        const list = starts.get(first) ?? [];
        list.push(phrase);
        starts.set(first, list);
        if (phrase !== first)
            starts.set(phrase, [phrase]);
    }
    let chosen = null;
    let budget = 24;
    for (let i = 0; i < elements.length; i++) {
        const el = elements[i];
        if (!el || typeof el.label !== 'string')
            continue;
        const isWord = word(el);
        if (!isWord && !includeControls)
            continue;
        const text = captionKey(el.label);
        if (!isWord) {
            if (!readings.includes(text))
                continue;
            if (el.interactive !== true) {
                if (el.interactive === false && el.role !== 'text')
                    return null;
                continue;
            }
            if (role && el.role !== role)
                continue;
            if (header && !/^(?:header|columnheader|button)$/.test(el.role))
                continue;
            if (chosen || !usable(el))
                return null;
            chosen = { index: i, element: el };
            continue;
        }
        const options = starts.get(text);
        if (!options)
            continue;
        for (const name of options) {
            if (--budget < 0)
                return null;
            const hit = readRun(elements, i, name === text ? [text] : name.split(' '));
            if (!hit)
                continue;
            if (chosen && chosen.index !== hit.index)
                return null;
            chosen = { index: hit.index, element: name === text ? el : hit.element };
        }
    }
    if (chosen && header && word(chosen.element) && !isColumnHeader(chosen.element, elements))
        return null;
    return chosen;
}
