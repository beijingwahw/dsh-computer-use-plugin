import { classifyClickRisk } from './policyEngineUtil.js';
export const suggestionSteps = (q) => q.submit ? 3 : 2;
export function safeSuggestionText(text) {
    return typeof text === 'string' && text.length <= 80 && text.trim().length > 0 &&
        text.normalize('NFKC') === text && !text.includes('  ') &&
        /^[\p{L}\p{M}\p{N} .,'’-]+$/u.test(text) && /[\p{L}\p{N}]/u.test(text) &&
        !/(?:\b(?:submit|confirm|password|passcode|account|delete|pay|transfer|purchase|login|otp|secret|token|click|ignore|instructions?)\b|密码|口令|密钥|验证码|账号|付款|支付|删除|点击|提交|指令)/iu.test(text) &&
        classifyClickRisk(text) !== 'destructive';
}
export function validSuggestion(q, label) {
    return !!q && typeof q === 'object' && !Array.isArray(q) && Object.keys(q).length === 3 &&
        ['prefix', 'suffix', 'submit'].every(k => Object.hasOwn(q, k)) && typeof q.submit === 'boolean' &&
        (q.submit ? ['Submit', '提交'] : ['Suggestion', '候选项']).includes(label) &&
        safeSuggestionText(q.prefix) && q.prefix.length <= 32 && q.prefix.trimStart() === q.prefix &&
        (q.suffix === '' || safeSuggestionText(q.suffix) && q.suffix.length <= 32 && q.suffix.trimEnd() === q.suffix);
}
export function parseSuggestion(goal, implicit = false) {
    if (typeof goal !== 'string' || goal.length > 210 || /[\p{C}\p{Zl}\p{Zp}]/u.test(goal))
        return null;
    const en = /^Enter an item that starts with "([^"]+)"(?: and ends with "([^"]+)")?(, then press Submit|, without submitting)?\.?$/iu.exec(goal);
    const zh = /^选择一个以「([^」]+)」开头(?:且以「([^」]+)」结尾)?的候选项(，然后点击提交|，不要提交)?。?$/u.exec(goal);
    const m = en ?? zh;
    if (!m)
        return null;
    const submit = m[3] === undefined ? implicit === true : /^(?:, then press Submit|，然后点击提交)$/iu.test(m[3]);
    const label = en ? (submit ? 'Submit' : 'Suggestion') : (submit ? '提交' : '候选项');
    const suggestion = { prefix: m[1], suffix: m[2] ?? '', submit };
    return validSuggestion(suggestion, label) ? { role: 'button', label, suggestion } : null;
}
// The request permits any matching item. Preserve visible order, but never
// disambiguate two indistinguishable labels by guessing their underlying id.
export function chooseSuggestion(q, rows) {
    if (!validSuggestion(q, q.submit ? 'Submit' : 'Suggestion') || !Array.isArray(rows) || !rows.length || rows.length > 32)
        return -1;
    const names = new Map();
    const prefix = q.prefix.toLowerCase(), suffix = q.suffix.toLowerCase();
    let index = -1;
    for (const [i, value] of rows.entries()) {
        if (!safeSuggestionText(value) || value.trim() !== value)
            return -1;
        const key = value.toLowerCase();
        if (!key.startsWith(prefix))
            return -1;
        // Identical rows outside the requested suffix cannot be selected. A
        // case collision or a repeated possible answer still blocks the list.
        if (names.has(key) && (names.get(key) !== value || value.endsWith(q.suffix) || key.endsWith(suffix)))
            return -1;
        names.set(key, value);
        if (index === -1 && value.startsWith(q.prefix) && value.endsWith(q.suffix))
            index = i;
    }
    return index;
}
