import { editProgress } from './browserEditPlan.js';
const name = (s) => typeof s === 'string' && !!s && s.length <= 128 &&
    s.replace(/\s+/gu, ' ').trim() === s && !/[\p{Cc}\p{Cf}"「」“”]/u.test(s);
export function validChoices(input) {
    if (!input || !Array.isArray(input.fields) || input.fields.length > 16 ||
        (input.exact !== undefined && input.exact !== true) || (!input.exact && !input.fields.length))
        return false;
    const seen = new Set();
    for (const f of input.fields) {
        if (!f || !name(f.label) || seen.has(f.label) || typeof f.checked !== 'boolean')
            return false;
        if (input.exact ? f.kind !== 'choice' || !f.checked :
            f.kind !== 'checkbox' && (f.kind !== 'radio' || !f.checked))
            return false;
        seen.add(f.label);
    }
    return true;
}
export function parseBrowserChoices(goal) {
    // Unquoted shorthand only accepts simple identifiers, never a second verb.
    const list = /^Select ([a-z0-9_-]+(?:, [a-z0-9_-]+)*) and click ([a-z0-9_-]+)\.?$/i.exec(goal);
    if (list) {
        const labels = /^nothing$/i.test(list[1]) ? [] : list[1].split(', ');
        const choices = {
            exact: true, fields: labels.map(label => ({ label, kind: 'choice', checked: true })),
        };
        if (labels.some(s => /^nothing$/i.test(s)) || !name(list[2]) || !validChoices(choices))
            return null;
        return { choices, label: list[2] };
    }
    const en = /, then click (?:the )?button "([^"]+)"\.?$/iu.exec(goal);
    const zh = /，然后点击「([^」]+)」按钮。?$/u.exec(goal);
    const end = en ?? zh;
    if (!end || !name(end[1]))
        return null;
    let rest = goal.slice(0, end.index);
    const fields = [];
    while (rest) {
        const part = en ? /^(check|uncheck|select radio) "([^"]+)"/iu.exec(rest) :
            /^(勾选|取消勾选|选择单选项)「([^」]+)」/u.exec(rest);
        if (!part)
            return null;
        const verb = part[1].toLowerCase();
        const kind = verb === 'select radio' || verb === '选择单选项' ? 'radio' : 'checkbox';
        fields.push({ label: part[2], kind, checked: verb !== 'uncheck' && verb !== '取消勾选' });
        rest = rest.slice(part[0].length);
        if (!rest)
            break;
        const sep = en ? ', ' : '，';
        if (!rest.startsWith(sep) || rest === sep)
            return null;
        rest = rest.slice(sep.length);
    }
    return validChoices({ fields }) ? { choices: { fields }, label: end[1] } : null;
}
/** Reconstruct the minimum click sequence on the host as well as in the
 * isolated world. A continuation cannot add, skip, repeat or re-order work. */
export function choiceProgress(plan, raw, kind, previous) {
    return editProgress(plan.fields.map(f => f.kind), raw, kind, previous, 'button', {
        checked: plan.fields.map(f => f.checked), exact: plan.exact,
    });
}
