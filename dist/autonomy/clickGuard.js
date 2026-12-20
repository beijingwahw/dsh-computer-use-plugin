import { extractQuotedSpans } from '../intentGrammar.js';
import { captionKey as key, usable } from './ocrCaption.js';
import { ambiguous, missing, named, roles, menuName } from './namedTarget.js';
// Test cardinality before filtering disabled controls. Unknown conditions must
// never degrade to an unconstrained best-effort click in the planner.
function conditionalClick(elements, text) {
    if (!/^(?:只有|仅有|仅在|仅当|如果|若|当|(?:only )?(?:if|when)\b)/i.test(text)
        || !/(?:点击|单击|\b(?:click|tap|press)\b)/i.test(text))
        return null;
    const spans = extractQuotedSpans(text);
    if (spans.length !== 2)
        return missing;
    const [a, b] = spans;
    const name = key(a.content);
    const target = key(b.content);
    if (!name || !target || !/^[.!。！]?$/.test(text.slice(b.range.end).trim()))
        return missing;
    const head = key(text.slice(0, a.range.start));
    const body = key(text.slice(a.range.end, b.range.start));
    // A condition about visible text requires a separate, exact status label.
    // A button or an OCR fragment containing the phrase is insufficient.
    const visible = /^(?:若|如果|仅当)(?:界面|屏幕|页面)上?(?:写着|显示)$/.test(head)
        ? /^,?\s*请?(?:点击|单击)$/.test(body)
        : /^(?:only )?if the (?:screen|page) (?:says|shows)$/.test(head) && /^,? (?:then )?click$/.test(body);
    if (visible) {
        const evidence = elements.filter(el => el.role === 'text' && el.interactive === false
            && typeof el.label === 'string' && key(el.label) === name);
        const status = evidence[0];
        if (name === target || evidence.length !== 1 || !usable(status) || status.source !== 'local'
            || !(status.confidence >= 0.8 && status.confidence <= 1))
            return missing;
        const result = named(elements, target, { literal: true, requireInteractive: true });
        return 'reason' in result ? result : { ...result, statusEvidence: status };
    }
    if (name !== target)
        return missing;
    const zh = /^(?:只有一个|仅有一个)$/.test(head) ? /^(.+?)(?:唯一)?时才?(?:点击|单击)$/
        : /^(?:仅在|仅当)$/.test(head) ? /^(.+?)唯一时才?(?:点击|单击)$/ : null;
    const syntax = zh ?? (/^(?:only )?(?:if|when) there is (?:exactly one|only one|a single)$/.test(head)
        ? /^(.+?),? (?:then )?(?:click|tap|press)$/ : null);
    const role = roles.get(syntax?.exec(body)?.[1] ?? '');
    if (!role)
        return missing;
    const occurrences = elements.filter(el => el.role === role && typeof el.label === 'string'
        && (key(el.label) === name || menuName(el) === name));
    if (occurrences.length > 1)
        return ambiguous;
    if (occurrences[0]?.interactive !== true)
        return missing;
    return named(elements, name, { role, literal: true, requireInteractive: true });
}
// A constraint may qualify any step, even when the active criterion is a
// different sentence. Never use text inside a quoted caption as an instruction.
const restriction = /\b(?:do\s+not|don['’]t|never(?=\s+\S)|must\s+not|should\s+not|shouldn['’]t|cannot|unless|only\s+(?:if|when|after|once)|at\s+most|no\s+more\s+than|not\s+until|if|when)\b|不要|禁止|不许|不得|不准|不能|不可|勿|别(?:选|点|打|删|改|买|发|提|覆|付)|只在|只允许|仅允许|仅限|只限|只要|如果|要是|仅当|仅在|仅有|只有|否则|不超过|不少于|至多|至少|^(?:若|当(?!前|然))/i;
function hasRestriction(text) {
    if (!restriction.test(text))
        return false;
    const spans = extractQuotedSpans(text);
    if (!spans.length)
        return true;
    let at = 0;
    // Keep caption boundaries. Removing a whole caption could join unrelated words.
    const parts = [];
    for (const { range } of spans) {
        parts.push(text.slice(at, range.start));
        at = range.end;
    }
    parts.push(text.slice(at));
    return restriction.test(parts.join(' "" '));
}
// Contrast is safe only when both clauses are complete and explicitly
// disagree. Never mine the remainder of a prohibition for another command.
function contrastedClick(elements, text) {
    const spans = extractQuotedSpans(text);
    if (spans.length !== 2)
        return null;
    const [a, b] = spans;
    const head = key(text.slice(0, a.range.start)), end = key(text.slice(b.range.end));
    const between = key(text.slice(a.range.end, b.range.start));
    const first = ((head === 'click' && /^(?:, )?(?:not|instead of)$/.test(between))
        || (head === '点击' && /^,?\s*(?:不要|别)点(?:击)?$/.test(between))) && /^[.!。]?$/.test(end);
    const second = (/^(?:do not|don't|don’t) click$/.test(head) && /^[.,] (?:please )?click$/.test(between)
        && /^(?:instead)?[.!]?$/.test(end))
        || (/^(?:不要|别)点(?:击)?$/.test(head) && /^[,。.]\s*请?(?:单击|点击|点)$/.test(between) && /^[。.!]?$/.test(end));
    if (!first && !second)
        return null;
    const wanted = key((first ? a : b).content), rejected = key((first ? b : a).content);
    if (!wanted || !rejected || wanted === rejected)
        return missing;
    const hit = named(elements, wanted, { literal: true, requireInteractive: true });
    if ('reason' in hit)
        return hit;
    const box = hit.element.bbox;
    for (const peer of elements) {
        if (typeof peer.label !== 'string' || (key(peer.label) !== rejected && menuName(peer) !== rejected))
            continue;
        if (!usable(peer) || (peer.bbox.x0 < box.x1 && box.x0 < peer.bbox.x1 &&
            peer.bbox.y0 < box.y1 && box.y0 < peer.bbox.y1))
            return missing;
    }
    return hit;
}
export function clickGuard(elements, text) {
    if (/^(?:click|点击|do not click|don['’]t click|不要点|别点)/i.test(text)
        && /(?:\bnot\b|\binstead\b|don['’]t|不要|别点)/i.test(text)) {
        const contrast = contrastedClick(elements, text);
        if (contrast)
            return contrast;
    }
    if (!hasRestriction(text))
        return null;
    return conditionalClick(elements, text) ?? missing;
}
