import { derive, parseCalculation, validCalculation } from './browserDerive.js';
import { validBrowserText } from './browserText.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { assertActionAllowed } from '../tools/actionGate.js';
const safeName = (name) => typeof name === 'string' && name.length <= 19 &&
    /^[\p{L}\p{N}\p{M} _.-]+$/u.test(name) && name.replace(/\s+/gu, ' ').trim() === name &&
    validBrowserText({ fields: [{ label: name, expected: 'sample' }] });
const canonical = (s) => s.normalize('NFKC').toLowerCase();
const exact = (obj, keys) => Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
export function validTransfer(t) {
    if (!t || typeof t !== 'object' || Array.isArray(t))
        return false;
    if (t.source === 'derived')
        return exact(t, ['source', 'program', 'target']) && validCalculation(t.program) &&
            (t.target === '' || safeName(t.target)) && (t.program.from !== 'column' || safeName(t.program.column));
    if (t.source === 'matching')
        return exact(t, ['source']);
    if (t.source === 'textarea')
        return exact(t, ['source', 'name', 'ordinal', 'target']) &&
            (t.name === '' || safeName(t.name)) && (t.target === '' || safeName(t.target)) &&
            Number.isSafeInteger(t.ordinal) && t.ordinal >= 0 && t.ordinal <= 16 && !(t.name && t.ordinal);
    if (t.source !== 'table' || !exact(t, ['source', 'pairs']) || !Array.isArray(t.pairs) ||
        t.pairs.length < 1 || t.pairs.length > 8)
        return false;
    const targets = new Set();
    for (const pair of t.pairs) {
        if (!pair || !exact(pair, ['key', 'target']) || !safeName(pair.key) ||
            !(pair.target === '' && t.pairs.length === 1 || safeName(pair.target)))
            return false;
        const id = canonical(pair.target);
        if (targets.has(id))
            return false;
        targets.add(id);
    }
    return true;
}
// Only the instruction chooses the sources, destinations, operation and button.
// "matching" quantifies over all plain inputs. It cannot invent an extra verb.
export function parseTransfer(goal) {
    if (typeof goal !== 'string' || goal.length > 640 || /\p{C}/u.test(goal))
        return null;
    const all = /^enter the value that corresponds with each label into the form and submit when done\.?$/i.test(goal);
    const mathEnd = /\. press submit when done\.?$/iu.exec(goal);
    const end = all ? null : mathEnd ?? /(?:,? (?:and(?: then)?|then) (?:press|click|hit) (?:the )?(?:button )?(?:"([^"「」]+)"|(Submit))|[，；](?:然后|再)?(?:点击|按下)(?:按钮)?「([^"「」]+)」(?:按钮)?)[.。]?$/iu.exec(goal);
    if (!all && !end)
        return null;
    const label = all || mathEnd || end?.[2] ? 'Submit' : end?.[1] ?? end?.[3];
    if (!label || label.length > 80 || label.replace(/\s+/gu, ' ').trim() !== label ||
        /[\p{C}“”]/u.test(label) || classifyClickRisk(label) === 'destructive')
        return null;
    const body = goal.slice(0, end?.index);
    const calculation = parseCalculation(body);
    if (calculation)
        return validTransfer(calculation) ? { label, role: 'button', transfer: calculation } : null;
    if (mathEnd)
        return null;
    const pair = (s) => {
        const m = /^copy (?:table (?:value |entry )?|the value of )"([^"]+)" (?:to|into) (?:textbox )?"([^"]+)"$/i.exec(s) ??
            /^将表格中「([^」]+)」的值填入「([^」]+)」(?:文本框)?$/.exec(s);
        return m && { key: m[1], target: m[2] };
    };
    let transfer;
    const key = /^enter the value of ([\p{L}\p{N}\p{M} _.-]{1,19}) into the text field$/iu.exec(body);
    const area = /^copy the text (?:in|from) the (?:([1-9]\d?)(st|nd|rd|th) )?text ?area(?: below)?,? (?:and )?paste it into the (?:textbox|text input)$/i.exec(body);
    const named = /^copy (?:the )?text ?area "([^"]+)" (?:into|to) (?:textbox )?"([^"]+)"$/i.exec(body) ??
        /^将文本区「([^」]+)」(?:的内容)?填入「([^」]+)」(?:文本框)?$/.exec(body);
    if (all || /^(?:fill each (?:labeled )?field from the table|按标签将表格中的值填入表单)$/i.test(body)) {
        transfer = { source: 'matching' };
    }
    else if (key)
        transfer = { source: 'table', pairs: [{ key: key[1], target: '' }] };
    else if (area || named) {
        const ordinal = Number(area?.[1] ?? 0);
        if (area?.[1] && area[2].toLowerCase() !== (['st', 'nd', 'rd'][ordinal - 1] ?? 'th'))
            return null;
        transfer = { source: 'textarea', name: named?.[1] ?? '', ordinal, target: named?.[2] ?? '' };
    }
    else {
        const saved = [];
        const template = body.replace(/"[^"「」]+"|「[^"「」]+」/gu, v => { saved.push(v); return '\x01'; });
        if (/\p{C}/u.test(body) || /["「」]/u.test(template))
            return null;
        const parts = template.split(/,? (?:and(?: then)?|then) (?=copy )|[，；](?:再|然后)?(?=将表格)/i)
            .map(p => p.replace(/\x01/g, () => saved.shift()));
        const pairs = parts.map(pair);
        if (!pairs.every((p) => p !== null))
            return null;
        transfer = { source: 'table', pairs };
    }
    return validTransfer(transfer) ? { label, role: 'button', transfer } : null;
}
// The host receives the selected values and, for calculations, their operands.
// Never put them, or runtime labels, in a public browser proof.
export function bindTransfer(t, raw, inputs) {
    const invalid = () => { throw new Error('Invalid source binding'); };
    if (!validTransfer(t) || !Array.isArray(raw) || !raw.length || raw.length > 8 ||
        t.source === 'table' && raw.length !== t.pairs.length || t.source === 'textarea' && raw.length !== 1)
        return invalid();
    let operands;
    if (t.source === 'derived') {
        if (raw.length !== 1 || !Array.isArray(inputs) || inputs.length > 24 || !inputs.length ||
            !Array.from(inputs).every(s => typeof s === 'string' && s.length <= 4096) ||
            raw[0]?.key !== (t.program.from === 'column' ? t.program.column : t.program.from) || raw[0]?.name !== t.target ||
            derive(t.program, inputs) !== raw[0]?.value)
            return invalid();
        operands = Object.freeze([...inputs]);
    }
    else if (inputs !== undefined)
        return invalid();
    const accessible = [];
    const fields = Array.from(raw, (r, i) => {
        if (!r || typeof r !== 'object' || !exact(r, ['name', 'key', 'value', 'ax']))
            return invalid();
        const { name, key, value, ax } = r;
        if (typeof name !== 'string' || name !== '' && !safeName(name) || typeof key !== 'string' ||
            typeof value !== 'string' || value.length > 128 || !value.trim() ||
            value.trimStart() !== value || t.source !== 'textarea' && value.trim() !== value ||
            !/^[\p{L}\p{N}\p{M} .,'_()\-]+$/u.test(value) ||
            !assertActionAllowed('type_text', { text: value }).allowed ||
            ![name, name + ':', name + '：', ''].includes(ax) || !name && ax !== '' ||
            t.source === 'table' && (key !== t.pairs[i].key || name !== t.pairs[i].target) ||
            t.source === 'matching' && (!key || key !== name) ||
            t.source === 'textarea' && (key !== t.name || name !== t.target))
            return invalid();
        accessible.push(ax);
        return { label: name, expected: value };
    });
    if (!validBrowserText({ fields: fields.map(f => ({ ...f, expected: f.expected.trimEnd() })) }))
        return invalid();
    fields.forEach(Object.freeze);
    return Object.freeze({ text: Object.freeze({ fields: Object.freeze(fields) }), keys: Object.freeze(raw.map(r => r.key)), accessible: Object.freeze(accessible), source: t.source, ...(operands ? { operands } : {}) });
}
