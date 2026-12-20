import { extractQuotedSpans } from '../intentGrammar.js';
import { captionKey as key } from './ocrCaption.js';
import { isClickCriterion } from './criteriaEval.js';
import { destination } from './ocrSubject.js';
import { direction, relationAxis } from './clickPosition.js';
import { describedClick, normalizeRequest } from './clickDescription.js';
import { orderedControl } from './orderedControl.js';
import { clickGuard } from './clickGuard.js';
import { ambiguous, missing, named, relative, roles } from './namedTarget.js';
/** Explicit label constraints apply before confidence, failure history or model tie-breaking. */
function resolveQuotedClick(elements, criterion) {
    if (!/^(?:click\b|点击|单击)/i.test(criterion.trim()))
        return null;
    if (!/["'「『“‘]/.test(criterion))
        return null;
    const spans = extractQuotedSpans(criterion);
    if (!spans.length) {
        return /^(?:click\s+|点击|单击)["'「『“‘]/i.test(criterion.trim()) ? { reason: 'unresolved-target' } : null;
    }
    const prefix = key(criterion.slice(0, spans[0].range.start));
    const suffix = key(criterion.slice(spans.at(-1).range.end));
    // In "点击输入框并输入…", quotes delimit the payload, not the clickable label.
    if (/^点击.+并输入$/.test(prefix) && spans.length === 1 && !suffix) {
        return named(elements, prefix.slice(2, -3).trim());
    }
    const row = /^(?:click(?: on)?(?: the)? )(.+) (button|link|checkbox|menu item|tab) in the row (?:labelled|labeled|for|named)$/.exec(prefix);
    if (row && spans.length === 1 && /^[.!]?$/.test(suffix)) {
        return relative(elements, key(spans[0].content), row[1], 'row', roles.get(row[2]));
    }
    const head = prefix.replace(/^(?:click(?: on)?(?: the)?(?= |$)|点击|单击)\s*/, '');
    if (head === prefix || spans.length > 2 || spans.some(s => !key(s.content)))
        return missing;
    let position = direction(head);
    if (position && spans.length !== 1)
        return missing;
    const qualifiers = head.slice(position?.length ?? 0);
    const available = /^(?:可用的|(?:available|enabled)(?: |$))/.exec(qualifiers);
    const modifier = qualifiers.slice(available?.[0].length ?? 0);
    const before = /^(?:名为|名称(?:完全)?(?:等于|为)|文字|文本|完整文字为|text|words|label|filename|页面上写着)$/.test(modifier) ? ''
        : /^(?:菜单中|菜单里)的$/.test(modifier) ? '菜单项' : modifier === 'menu entry for' ? 'menu entry'
            : modifier.replace(/ (?:labelled|labeled|named)(?: exactly)?$/, '');
    let after = suffix.replace(/[.!。！]$/, '').replace(/^的(?=.)/, '');
    const where = /^(?:(.+?) )?in the ((?:top|bottom)[ -](?:left|right) corner)$/.exec(after);
    if (where) {
        if (position || spans.length !== 1)
            return missing;
        position = direction(where[2]);
        after = where[1] ?? '';
    }
    if (after === 'from this list' && roles.get(before) === 'menu')
        after = '';
    if (after === 'in the menu')
        after = 'menu item';
    if (before === '菜单项' && after === '一项')
        after = '';
    if (/^(?:这几个字|这段文字|字样)$/.test(after))
        after = '';
    if (/^(?:这个|该)(?:标签页|选项卡|按钮|链接)$/.test(after))
        after = after.slice(after.startsWith('这个') ? 2 : 1);
    if ((modifier === 'words' && after === 'on the page') || (modifier === '页面上写着' && after === '地方')
        || (modifier === '名为' && after === '文件'))
        after = '';
    const prefixRole = roles.get(before);
    let between = spans.length === 2 ? key(criterion.slice(spans[0].range.end, spans[1].range.start)) : '';
    const target = /[\u3400-\u9fff]/.test(between) ? 1 : 0;
    // The control type can be adjacent to the target instead of at sentence end.
    if (between && !after && !target) {
        for (const role of roles.keys())
            if (between.startsWith(role + ' ')) {
                after = role;
                between = between.slice(role.length + 1);
                break;
            }
    }
    const suffixRole = roles.get(after);
    if ((before && !prefixRole) || (after && !suffixRole) ||
        (prefixRole && suffixRole && prefixRole !== suffixRole))
        return missing;
    const role = prefixRole ?? suffixRole;
    if (spans.length === 1)
        return named(elements, key(spans[0].content), { role, literal: true, requireInteractive: !!available, side: position?.axis });
    if (available)
        return missing;
    const axis = relationAxis(between);
    if (!axis)
        return missing;
    return relative(elements, key(spans[1 - target].content), key(spans[target].content), axis, role);
}
/** Free-form compound goals use only the first object's terms in the planner. */
export function compoundClickObject(criterion) {
    return /^(?:请\s*)?(?:打开|选择|切换到)(.+?)(?:并确认|然后|接着|之后再)/.exec(criterion.trim())?.[1];
}
/** A derived criterion must not silently replace a direct instruction. */
export function originalClick(elements, goal) {
    const text = normalizeRequest(goal);
    const direct = isClickCriterion(text) || /^(?:(?:tap|press)\b|点击|单击|点一下)/i.test(text);
    return direct ? resolveClick(elements, text) : clickGuard(elements, text) ?? orderedControl(elements, text) ?? describedClick(elements, text);
}
/** Bind direct instructions before ranking. null delegates open-ended goals to the planner. */
export function resolveClick(elements, criterion) {
    // Multi-step state goals still need the planner. A later step must not
    // become part of an inferred literal control name.
    const request = normalizeRequest(criterion);
    // Natural SELECT/CHOOSE UI requests use the same exact caption resolver as
    // CLICK. File-selection criteria are intercepted by the policy engine.
    const described = describedClick(elements, request);
    if (described)
        return described;
    const guard = clickGuard(elements, request);
    if (guard)
        return guard;
    if (compoundClickObject(request))
        return null;
    const specific = orderedControl(elements, request) ?? describedClick(elements, request);
    if (specific)
        return specific;
    // An embedded click with an unsupported scope cannot become a keyword match.
    if (/[,，]\s*(?:please )?click\b/i.test(request))
        return missing;
    const text = request
        .replace(/^(?:tap|press|open|view|visit|show|go to|switch to|choose|select)\s+/i, 'click ')
        .replace(/^pick (?:the )?menu command called\s+(?=["'“‘「『])/i, 'click menu item ')
        .replace(/^(?:选择|打开|切换到|点一下)/, '点击');
    // A visual noun can itself be part of a caption. Require the entire phrase.
    const caption = /^(?:check|find|locate|enable|disable|toggle) (?:the )?([\p{L}\p{N} -]+?)(?: (?:of|in) .+)?[.!]?$/iu.exec(text);
    if (caption && /\b(?:slider|icon|handle|canvas|arrow|ruler)\b/i.test(caption[1]) && caption[1].includes(' ')) {
        return named(elements, key(caption[1]));
    }
    if (!/^(?:click\b|点击|单击)/i.test(text))
        return null;
    const normalized = key(text);
    const quoted = resolveQuotedClick(elements, text);
    if (quoted)
        return quoted;
    const raw = normalized.replace(/^(?:click(?:\s+|$)|点击|单击)/, '').replace(/[.!。！]$/, '').trim();
    if (!raw || raw === normalized || /并输入/.test(raw))
        return missing;
    const number = /^(?:(?:on )?page (\d+) in the page selector|编号为\s*(\d+)\s*的按钮)$/.exec(raw);
    if (number)
        return named(elements, number[1] || number[2], { role: 'button', literal: true, requireInteractive: true });
    // Alternatives are explicit. Both must be real, distinct labels, never fragments.
    if (/(?:\bor\b|或)/.test(raw)) {
        const choices = raw.split(/\s+or\s+|或/);
        if (choices.length !== 2 || choices.some(x => !x))
            return missing;
        const [a, b] = choices.map(name => named(elements, name));
        if ('reason' in a || 'reason' in b || a.index === b.index)
            return missing;
        return { alternatives: [a, b] };
    }
    const stripped = raw.replace(/^(?:on )?(?:the |an? )?/, '');
    const object = roles.has(stripped) ? raw : stripped;
    const where = direction(object);
    const side = where?.axis;
    const rest = object.slice(where?.length ?? 0);
    const explicit = /^(?:(?:available|enabled) |可用的)/.exec(rest);
    const phrase = rest.slice(explicit?.[0].length ?? 0);
    const suffix = /(?: (radio button|button|link|tab|menu entry|menu item|menu|icon|checkbox|input field|text field|text box|input)|(单选按钮|按钮|链接|选项卡|标签页|菜单项|菜单|图标|复选框|输入框))$/.exec(phrase);
    const prefix = /^(radio button|button|link|tab|menu entry|menu item|icon|checkbox|input field|text field|text box|input) (?:labelled|labeled|named) /.exec(phrase);
    if (suffix && prefix)
        return missing;
    const role = roles.get(suffix?.[1] || suffix?.[2] || prefix?.[1] || '');
    const name = phrase.slice(prefix?.[0].length ?? 0, suffix?.index).trim();
    const result = named(elements, name, { role, side, requireInteractive: !!explicit });
    if (explicit) {
        const literal = rest.slice(0, rest.length - (suffix?.[0].length ?? 0)).trim();
        const other = named(elements, literal, { role });
        if (!('reason' in other) || other.reason === 'ambiguous-target')
            return ambiguous;
        return result;
    }
    const fallback = () => 'reason' in result && result.reason === 'unresolved-target' && !side && !role
        ? destination(elements, request) ?? result : result;
    if (raw === object)
        return fallback();
    // "A" and "On" can be part of the actual label. Resolve both parses.
    const unstripped = raw.slice(0, raw.length - (suffix?.[0].length ?? 0)).trim();
    const literal = named(elements, unstripped, { role });
    if ('reason' in literal && literal.reason === 'unresolved-target')
        return fallback();
    if ('reason' in result && result.reason === 'unresolved-target')
        return literal;
    return ambiguous;
}
