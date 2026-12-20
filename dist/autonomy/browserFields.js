import { textRequests } from './nativeTextSyntax.js';
/** The field domain is chosen by the caller, never inferred from site content.
 * These strings are also used as evidence tags in the isolated browser world. */
export const fieldRoles = {
    textbox: 'textbox', date: 'Date', time: 'InputTime', month: 'DateTime',
    'datetime-local': 'DateTime', number: 'spinbutton', select: 'combobox', multiselect: 'listbox',
};
export const isField = (v) => typeof v === 'string' && Object.hasOwn(fieldRoles, v);
/** Require a one-to-one accessible projection of the pinned native options.
 * A missing false flag is not evidence that an option is unselected. */
export function matchesListSelection(nodes, captions, requested, filled) {
    if (!Array.isArray(nodes) || !Array.isArray(captions) || nodes.length !== captions.length ||
        !nodes.length || nodes.length > 128 || !requested.length || new Set(requested).size !== requested.length ||
        !requested.every(value => captions.includes(value)))
        return false;
    const ids = new Set(), names = new Set();
    for (const [i, node] of nodes.entries()) {
        const id = node?.backendDOMNodeId, name = node?.name?.value;
        if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id) || node.ignored !== false || node.role?.value !== 'option' ||
            typeof name !== 'string' || !name || name !== captions[i] || names.has(name) || !Array.isArray(node.properties))
            return false;
        ids.add(id);
        names.add(name);
        let seen = false;
        for (const p of node.properties) {
            if (typeof p?.name !== 'string' ||
                ['disabled', 'hidden', 'busy', 'readonly'].includes(p.name) && p.value?.value !== false)
                return false;
            if (p.name === 'selected') {
                if (seen || p.value?.value !== (filled && requested.includes(name)))
                    return false;
                seen = true;
            }
        }
        if (!seen)
            return false;
    }
    return true;
}
const chinese = { 日期: 'date', 时间: 'time', 月份: 'month', 日期时间: 'datetime-local', 数字: 'number' };
const pad = (n) => String(n).padStart(2, '0');
function calendar(s, order) {
    let year, m, d;
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) ?? /^(\d{4})年(\d\d?)月(\d\d?)日$/.exec(s);
    if (iso) {
        year = iso[1];
        m = +iso[2];
        d = +iso[3];
    }
    else {
        const slash = /^(\d\d?)\/(\d\d?)\/(\d{4})$/.exec(s);
        if (!slash || order !== 'mdy' && order !== 'dmy')
            return null;
        year = slash[3];
        m = +slash[order === 'mdy' ? 1 : 2];
        d = +slash[order === 'mdy' ? 2 : 1];
    }
    const y = +year;
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    if (!y || m < 1 || m > 12 || d < 1 || d > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1])
        return null;
    return year + '-' + pad(m) + '-' + pad(d);
}
// No Date.parse, locale defaults, implicit time zone, or rounding.
export function fieldValue(kind, value, order) {
    if (kind === 'multiselect')
        return null; // A set has no scalar coercion.
    if (kind === 'date')
        return calendar(value, order);
    if (kind === 'month')
        return /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/.test(value) ? value : null;
    if (kind === 'time') {
        const clock = /^(\d\d?):([0-5]\d)(?: (am|pm))?$/i.exec(value);
        if (!clock)
            return null;
        let hour = +clock[1];
        if (clock[3]) {
            if (hour < 1 || hour > 12)
                return null;
            hour = hour % 12 + (clock[3].toLowerCase() === 'pm' ? 12 : 0);
        }
        return hour < 24 ? pad(hour) + ':' + clock[2] : null;
    }
    if (kind === 'datetime-local') {
        const parts = /^(\d{4}-\d{2}-\d{2})[T ](\d\d?:\d\d(?: [ap]m)?)$/i.exec(value);
        if (!parts)
            return null;
        const day = calendar(parts[1], undefined), time = fieldValue('time', parts[2]);
        return day && time ? day + 'T' + time : null;
    }
    if (kind === 'number') {
        // Bound decimal precision to avoid a number changing on conversion.
        return /^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(value) &&
            value.replace(/\D/g, '').length <= 15 && !Object.is(Number(value), -0) ? value : null;
    }
    return value && value.length <= 128 && value.trim() === value && /^[\p{L}\p{N}\p{M} .,'_()\-]+$/u.test(value) ? value : null;
}
// Parse a set before ordinary clause splitting. Unnamed lists must be the
// only field. A separator inside a quoted caption is part of that caption.
function listSelection(s) {
    const standalone = /^(?:choose|select) (.+) from the (?:scroll list|multi-select list)$/iu.exec(s);
    const named = /^(?:choose|select) "([^"]+)" options (.+)$/iu.exec(s);
    const zh = /^在「([^」]+)」中多选(.+)$/u.exec(s);
    if (!standalone && !named && !zh)
        return null;
    const label = named?.[1] ?? zh?.[1] ?? '';
    let rest = standalone?.[1] ?? named?.[2] ?? zh[2];
    const values = [];
    while (rest && values.length < 8) {
        const literal = (zh ? /^「([^」]+)」/u : /^"([^"]+)"/u).exec(rest);
        const raw = literal || !standalone ? null : /^[\p{L}\p{N}][\p{L}\p{N}\p{M}' ._-]{0,62}(?=,|$)/u.exec(rest);
        if (!literal && (!raw || /\b(?:or|and|then|without|only|not|except|click|press|submit|instead|delete|cancel|skip)\b|不要|仅|只|再|然后|点击|提交|取消/iu.test(raw[0].normalize('NFKC'))))
            return null;
        values.push(literal ? literal[1] : raw[0]);
        rest = rest.slice(literal ? literal[0].length : raw[0].length);
        if (!rest)
            return { kind: 'multiselect', label, values };
        const sep = (zh ? /^、/u : standalone ? /^, */u : /^ \+ /u).exec(rest);
        if (!sep)
            return null;
        rest = rest.slice(sep[0].length);
    }
    return null;
}
function clause(s, order) {
    const multi = listSelection(s);
    if (multi)
        return multi;
    const list = /^(?:choose|select) (?:"([^"]+)"|([\p{L}\p{N}][\p{L}\p{N}\p{M}' ._-]{0,62})) from the (?:list|dropdown)$/iu.exec(s) ??
        /^从下拉列表中选择「([^」]+)」$/u.exec(s);
    if (list) {
        const option = list[1] ?? list[2];
        if (list[2] && /\b(?:or|and|then|click|press|submit|instead)\b/iu.test(option))
            return null;
        return { label: '', kind: 'select', option, expected: option, standalone: true };
    }
    const option = /^select "([^"]+)" option "([^"]+)"(?: with value "([^"]+)")?$/i.exec(s)
        ?? /^在「([^」]+)」(?:中)?选择「([^」]+)」(?:值为「([^」]+)」)?$/.exec(s);
    if (option)
        return { label: option[1], kind: 'select', option: option[2], expected: option[3] ?? option[2] };
    const en = /^fill (date|time|month|datetime-local|number) "([^"]+)" with "([^"]+)"$/i.exec(s);
    const zh = /^在「([^」]+)」中输入(日期时间|日期|时间|月份|数字)「([^」]+)」$/.exec(s);
    const single = /^enter ([\d/.:T -]+(?:[ap]m)?) as the (date|time|month|datetime-local|number)$/i.exec(s);
    if (!en && !zh && !single) {
        const plain = textRequests(s);
        return plain?.length === 1 && plain[0].label && !plain[0].side ? plain[0] : null;
    }
    const kind = zh ? chinese[zh[2]] : (en?.[1] ?? single[2]).toLowerCase();
    if (!isField(kind) || kind === 'multiselect')
        return null;
    const label = zh?.[1] ?? en?.[2] ?? '';
    const expected = fieldValue(kind, zh?.[3] ?? en?.[3] ?? single[1], order);
    return expected ? { kind, label, expected } : null;
}
/** Only split separators outside literals. Keep the old grammar for pure text. */
export function typedFields(body, order) {
    if (body.length > 640 || /[\p{C}\p{Zl}\p{Zp}]/u.test(body))
        return null;
    const standalone = listSelection(body);
    if (standalone && !standalone.label)
        return [standalone];
    const literals = [];
    const template = body.replace(/"[^"「」]+"|「[^"「」]+」/gu, s => { literals.push(s); return '\x01'; });
    if (/["「」]/.test(template))
        return null;
    const clauses = template.split(/\s+(?:and(?: then)?|then)\s+|\s*[,;，；]\s*(?:然后|再)?\s*/i);
    if (clauses.length > 8)
        return null;
    const fields = [];
    for (const part of clauses) {
        const field = clause(part.replace(/\x01/g, () => literals.shift()), order);
        if (!field)
            return null;
        fields.push(field);
    }
    return !literals.length && fields.some(f => f.kind && f.kind !== 'textbox') ? fields : null;
}
