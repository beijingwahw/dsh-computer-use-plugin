import { editProgress } from './browserEditPlan.js';
import { fieldValue, isField, typedFields } from './browserFields.js';
import { textRequests } from './nativeTextSyntax.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { assertActionAllowed } from '../tools/actionGate.js';
export const browserTextMarker = '[bound browser form]';
export function validBrowserText(text) {
    const fields = text?.fields;
    if (!Array.isArray(fields) || !fields.length || fields.length > 8)
        return false;
    const names = new Set();
    for (const field of fields) {
        if (!field || typeof field.label !== 'string')
            return false;
        if (field.kind === 'multiselect') {
            if (Object.keys(field).some(k => !['kind', 'label', 'values'].includes(k)) ||
                !Array.isArray(field.values) || !field.values.length || field.values.length > 8 ||
                !field.label && fields.length !== 1)
                return false;
            const distinct = new Set();
            for (const v of field.values) {
                if (typeof v !== 'string' || v.replace(/\s+/gu, ' ').trim() !== v || fieldValue('select', v) !== v ||
                    classifyClickRisk(v) !== 'benign' || !assertActionAllowed('type_text', { text: v }).allowed)
                    return false;
                distinct.add(v.normalize('NFKC').toLowerCase());
            }
            if (distinct.size !== field.values.length)
                return false;
        }
        else if (typeof field.expected !== 'string')
            return false;
        const { label, expected, kind = 'textbox', option } = field;
        const standalone = field.standalone === true && kind === 'select' && label === '' && fields.length === 1 && option === expected;
        if (kind !== 'multiselect' && (Object.keys(field).some(k => !['kind', 'label', 'expected', 'option'].includes(k) && !(k === 'standalone' && standalone)) || !isField(kind) || fieldValue(kind, expected) !== expected ||
            (kind === 'select' ? !label && !standalone || typeof option !== 'string' || fieldValue('select', option) !== option ||
                classifyClickRisk(option) !== 'benign' || !assertActionAllowed('type_text', { text: option }).allowed :
                option !== undefined)))
            return false;
        const key = label.normalize('NFKC').toLowerCase();
        if (/pass(?:word|code)|secret|token|credit|card|cvv|otp|\bpin\b|account|terminal|shell|command|address bar|密码|口令|验证码|密钥|银行卡|账号|终端|命令|地址栏/iu.test(key) ||
            !label && fields.length !== 1 || label.length > 19 || label.replace(/\s+/gu, ' ').trim() !== label ||
            /["「」“”\p{C}\p{Zl}\p{Zp}]/u.test(label) || names.has(key) ||
            classifyClickRisk(label) !== 'benign' || kind !== 'multiselect' && (!expected || expected.trim() !== expected ||
            expected.length > 128 ||
            !assertActionAllowed('type_text', { text: expected }).allowed))
            return false;
        names.add(key);
    }
    return true;
}
export function parseBrowserText(goal, dateOrder) {
    const end = /(?:,? (?:and(?: then)?|then) (?:press|click|hit) (?:the )?(?:button )?(?:"([^"「」“”]+)"|(Submit))|[，；](?:然后|再)?(?:点击|按下)(?:按钮)?「([^"「」“”]+)」(?:按钮)?)[.。]?$/iu.exec(goal);
    if (!end)
        return null;
    const label = end[1] ?? (end[2] ? 'Submit' : end[3]);
    if (!label || label.length > 80 || label.replace(/\s+/gu, ' ').trim() !== label ||
        classifyClickRisk(label) === 'destructive')
        return null;
    const body = goal.slice(0, end.index);
    const plain = textRequests(body);
    if (plain?.some(f => f.side))
        return null;
    const fields = plain ?? typedFields(body, dateOrder);
    if (!fields || !validBrowserText({ fields }))
        return null;
    return { text: { fields }, label };
}
/** The driver discloses a bit per requested field. Reconstruct the edit
 * order here and reject a changed, repeated or truncated continuation. */
export function textProgress(text, raw, kind, previous) {
    return editProgress(text.fields.map(f => f.kind ?? 'textbox'), raw, kind, previous, 'button', undefined, true);
}
