import { editProgress } from './browserEditPlan.js';
import { parseRows, validRows } from './browserLayout.js';
import { parseRecord, validRecord } from './browserRecord.js';
import { validBrowserText } from './browserText.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { parseStateDocument } from './stateDelta.js';
const reviewLabel = 'Review fields';
const name = (s) => typeof s === 'string' && !!s &&
    /^[\p{L}\p{M}\p{N} ._-]{1,19}$/u.test(s) && validBrowserText({ fields: [{ label: s, expected: 'ok' }] });
const plain = (s) => typeof s === 'string' && !!s && s.length <= 64 &&
    s.replace(/\s+/gu, ' ').trim() === s && !/["「」“”\p{C}]/u.test(s) && classifyClickRisk(s) !== 'destructive';
export function validForm(p, label) {
    if (!p || typeof p !== 'object' || !Array.isArray(p.fields) || !p.fields.length || p.fields.length > 8 ||
        Object.keys(p).some(k => !['fields', 'finish', 'tableTitle', 'rows', 'record', 'scroll'].includes(k)) ||
        !(p.finish === 'button' ? plain(label) : p.finish === 'review' && label === reviewLabel) ||
        p.tableTitle !== undefined && (p.finish !== 'button' || !plain(p.tableTitle)))
        return false;
    if (Object.hasOwn(p, 'scroll') && (p.scroll !== true || !Object.hasOwn(p, 'record')))
        return false;
    if (Object.hasOwn(p, 'record'))
        return p.record === true && p.finish === 'review' &&
            !Object.hasOwn(p, 'rows') && !Object.hasOwn(p, 'tableTitle') && validRecord(p.fields);
    const seen = new Set();
    for (const f of p.fields) {
        if (!f || !['textbox', 'radio', 'checkbox'].includes(f.kind) ||
            Object.keys(f).some(k => !['label', 'kind', 'ordinal', 'expected'].includes(k)) ||
            p.tableTitle && (f.kind !== 'textbox' || !f.label) ||
            (f.ordinal !== undefined ? !Number.isSafeInteger(f.ordinal) || f.ordinal < 1 || f.ordinal > 16 || f.label !== '' : !name(f.label)) ||
            (f.kind === 'textbox' ? !validBrowserText({ fields: [{ label: f.label, expected: f.expected }] }) :
                !(f.expected === 'on' || f.kind === 'checkbox' && f.expected === 'off')))
            return false;
        const k = f.label ? f.label.normalize('NFKC').toLowerCase() : f.kind + ':' + f.ordinal;
        if (seen.has(k))
            return false;
        seen.add(k);
    }
    if (p.rows !== undefined) {
        if (p.fields.some(f => f.kind !== 'textbox' || !f.label || f.ordinal !== undefined) ||
            !validRows(p.rows, p.fields.map(f => f.label), label, name, !!p.tableTitle))
            return false;
        if (!p.tableTitle && (!p.rows.untitled || p.rows.buttons.length || p.rows.aliases.some(g => g.length)))
            return false;
    }
    return p.fields.some(f => f.kind === 'textbox') &&
        (!!p.rows || !!p.tableTitle || p.finish === 'review' || p.fields.some(f => f.kind !== 'textbox' || f.ordinal));
}
// A host may define one literal sentence for a pinned search form.
// Each slot names a canonical field. Only the host can add aliases.
function searchPlan(goal, raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 1024)
        return null;
    let spec;
    try {
        spec = parseStateDocument(raw);
    }
    catch {
        return null;
    }
    const { pattern, title, button } = spec;
    if (Object.keys(spec).some(k => !['pattern', 'title', 'button', 'rows'].includes(k)) || !plain(title) || classifyClickRisk(title) !== 'benign' || !plain(button) || typeof pattern !== 'string' ||
        pattern.length > 512 || !/^(?:Search for |Find |搜索|查找)/i.test(pattern) ||
        !/^(?:Search|Find|Submit|查询|搜索|查找|提交)$/i.test(button) || /[\p{C}\p{Zl}\p{Zp}]/u.test(pattern))
        return null;
    const parts = pattern.split(/\{([^{}]+)\}/u);
    if (parts.length < 3 || parts.length > 17 || parts.some(s => /[{}]/u.test(s)) || !goal.startsWith(parts[0]))
        return null;
    const fields = [];
    let rest = goal.slice(parts[0].length);
    for (let i = 1; i < parts.length; i += 2) {
        const label = parts[i], sep = parts[i + 1], last = i + 2 === parts.length;
        if (!name(label) || !last && !sep.trim())
            return null;
        const end = last ? rest.length - sep.length : rest.indexOf(sep);
        if (end < 1 || !rest.startsWith(sep, end) || !last && rest.indexOf(sep, end + 1) >= 0)
            return null;
        // An unquoted search term cannot include a second instruction or a
        // restriction on the requested action, even in the final slot.
        const expected = rest.slice(0, end);
        const term = expected.normalize('NFKC');
        if (!/^[\p{L}\p{M}\p{N} _'-]+$/u.test(term) ||
            /\b(?:and|or|then|without|not|never|don't|cancel|stop|click|submit|press|delete|review|only|except|instead)\b|然后|不要|不许|不得|取消|仅|只|点击|提交|并|再|停止|删除|核对/iu.test(term))
            return null;
        fields.push({ label, kind: 'textbox', expected });
        rest = rest.slice(end + sep.length);
    }
    const formPlan = { fields, tableTitle: title, finish: 'button' };
    if (spec.rows !== undefined) {
        const rows = parseRows(spec.rows, fields.map(f => f.label), button, name);
        if (!rows)
            return null;
        formPlan.rows = rows;
    }
    return !rest && validForm(formPlan, button) ? { role: 'button', label: button, formPlan } : null;
}
function field(part) {
    const ord = /^(check|uncheck) the ([1-9]\d?)(st|nd|rd|th) (radio button|checkbox)$/i.exec(part);
    const input = /^enter (?:the number )?"([^"]+)" into the ([1-9]\d?)(st|nd|rd|th) textbox$/i.exec(part);
    const zh = /^(选择|勾选|取消勾选)第([1-9]\d?)个(单选项|复选框)$/.exec(part);
    const number = /^在第([1-9]\d?)个文本框中输入「([^」]+)」$/.exec(part);
    const pos = ord ?? input;
    if (pos || zh || number) {
        const ordinal = Number(pos?.[2] ?? zh?.[2] ?? number?.[1]);
        if (pos && pos[3].toLowerCase() !== (['st', 'nd', 'rd'][ordinal - 1] ?? 'th'))
            return null;
        if (input || number) {
            const expected = input?.[1] ?? number[2];
            if (/^enter the number /i.test(part) && !/^-?(?:0|[1-9]\d{0,11})(?:\.\d{1,6})?$/.test(expected))
                return null;
            return { kind: 'textbox', ordinal, label: '', expected };
        }
        const radio = zh ? zh[3] === '单选项' : ord[4].toLowerCase() === 'radio button';
        if (zh && (zh[1] === '选择') !== radio)
            return null;
        const off = zh ? zh[1] === '取消勾选' : ord[1].toLowerCase() === 'uncheck';
        return { kind: radio ? 'radio' : 'checkbox', ordinal, label: '', expected: off ? 'off' : 'on' };
    }
    const box = /^fill "([^"]+)" with "([^"]+)"$/i.exec(part) ?? /^在「([^」]+)」中输入「([^」]+)」$/.exec(part);
    if (box)
        return { kind: 'textbox', label: box[1], expected: box[2] };
    const tick = /^(select radio|check|uncheck) "([^"]+)"$/i.exec(part) ?? /^(选择单选项|勾选|取消勾选)「([^」]+)」$/.exec(part);
    if (!tick)
        return null;
    const verb = tick[1].toLowerCase();
    return { kind: ['选择单选项', 'select radio'].includes(verb) ? 'radio' : 'checkbox', label: tick[2],
        expected: ['uncheck', '取消勾选'].includes(verb) ? 'off' : 'on' };
}
export function parseForm(goal, template) {
    if (typeof goal !== 'string' || goal.length > 640 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const prefix = /^(?:Scroll and draft from |滚动并从记录填写草稿，)/iu;
    const scroll = prefix.test(goal);
    const record = parseRecord(scroll ? goal.replace(prefix, 'Draft from ') : goal);
    if (record)
        return { role: 'button', label: reviewLabel,
            formPlan: { fields: record, finish: 'review', record: true, ...(scroll ? { scroll: true } : {}) } };
    if (scroll || /^(?:Draft from |从记录填写草稿，)/iu.test(goal))
        return null;
    const search = searchPlan(goal, template);
    if (search)
        return search;
    const byRow = /^(?:By row, |按行填写，)/iu.exec(goal);
    if (byRow)
        goal = goal.slice(byRow[0].length);
    const end = /(?:,? (?:and(?: then)?|then) (?:press|click|hit) (?:button )?(?:"([^"「」]+)"|(Submit))|[，；](?:再|然后)?点击「([^"「」]+)」(?:按钮)?)[.。]?$/iu.exec(goal);
    const review = !end && /(?:,? then review|，然后核对)[.。]?$/iu.exec(goal);
    const body = end ? goal.slice(0, end.index) : review ? goal.slice(0, review.index) : goal.replace(/[.。]$/u, '');
    const literals = [];
    const compiled = body.replace(/"[^"「」]+"|「[^"「」]+」/gu, s => { literals.push(s); return '\x01'; });
    if (/["「」]/u.test(compiled))
        return null;
    const fields = compiled.split(/,? (?:and(?: then)?|then) |, |[，；](?:再|然后)?/i)
        .map(p => field(p.replace(/\x01/g, () => literals.shift())));
    if (!fields.every((f) => !!f) ||
        !byRow && !end && !review && !fields.some(f => f.kind !== 'textbox' || f.ordinal))
        return null;
    const label = end ? (end[1] ?? end[2] ?? end[3]) : reviewLabel;
    const formPlan = { fields, finish: end ? 'button' : 'review' };
    if (byRow)
        formPlan.rows = { aliases: fields.map(() => []), buttons: [], untitled: true };
    return validForm(formPlan, label) ? { role: 'button', label, formPlan } : null;
}
export function formProgress(plan, raw, kind, previous) {
    return editProgress(plan.fields.map(f => f.kind), raw, kind, previous, plan.finish);
}
