import { classifyClickRisk } from './policyEngineUtil.js';
import { assertActionAllowed } from '../tools/actionGate.js';
import { parseStateDocument } from './stateDelta.js';
// Self-contained pure matching routine. The browser and host run the same
// code. Only explicitly marked keys may match additional words.
export function matchRecord(keys, captions, groups, identifiers) {
    if (!keys.length || keys.length > 8 || captions.length < keys.length || captions.length > 96)
        return null;
    function words(s) {
        return s.normalize('NFKC').replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2')
            .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
            .toLowerCase().replace(/[ _-]+/gu, ' ').trim();
    }
    const trim = (s) => words(s.replace(/(?:\s*[*:：]){1,2}\s*$/u, ''));
    const names = captions.map(trim);
    const edges = keys.map(path => {
        const parts = path.split(' > ');
        const key = parts.at(-1);
        const identifier = key.startsWith('@') ? key.slice(1) : '';
        const prefix = key.endsWith(' *'), suffix = key.startsWith('* ');
        const term = words(identifier || key.replace(/^\* | \*$/gu, ''));
        return names.flatMap((name, i) => {
            if (parts.length > 2 || parts.length === 2 && (!groups?.[i] || words(parts[0]) !== trim(groups[i])))
                return [];
            if (!term || !name || prefix && suffix)
                return [];
            if (identifier) {
                // Only an explicitly supplied, exact identifier can narrow the
                // candidate set. Require independent lexical evidence in the label.
                if (identifiers?.[i] !== identifier)
                    return [];
                const tokens = (s) => s.split(/[ /(),.]+/u).filter(Boolean);
                const a = tokens(term), b = tokens(name);
                const agrees = a.every(t => b.includes(t)) || b.every(t => a.includes(t));
                return (name.replace(/ /gu, '') === term.replace(/ /gu, '') ||
                    agrees && a.some(t => t.length >= 3 && b.includes(t))) ? [i] : [];
            }
            const match = prefix ? name.startsWith(term + ' ') : suffix ? name.endsWith(' ' + term) : term === name;
            return match ? [i] : [];
        });
    });
    // Find an injection by augmenting paths. A second solution necessarily
    // omits at least one edge of the first. Test each omission explicitly.
    function assign(skip = -1, removed = -1) {
        const owner = captions.map(() => -1);
        function place(k, seen) {
            for (const j of edges[k]) {
                if (k === skip && j === removed || seen.has(j))
                    continue;
                seen.add(j);
                if (owner[j] === -1 || place(owner[j], seen)) {
                    owner[j] = k;
                    return true;
                }
            }
            return false;
        }
        if (!keys.every((_, i) => place(i, new Set())))
            return null;
        return keys.map((_, i) => owner.indexOf(i));
    }
    const result = assign();
    if (!result || result.some((j, k) => assign(k, j) !== null))
        return null;
    return result;
}
// Shared with the isolated world. Keep acronym boundaries before folding
// case so adjacent words cannot accidentally spell a sensitive acronym.
export function protectedTerm(value) {
    const text = value.normalize('NFKC').replace(/([a-z])([A-Z])/gu, '$1 $2')
        .replace(/([A-Z])([A-Z][a-z])/gu, '$1 $2').toLowerCase();
    const flat = text.replace(/[^\p{L}\p{N}]/gu, '');
    return /(?:^|[^\p{L}])(?:pin|ssn|iban)(?:$|[^\p{L}])/u.test(text) ||
        /(?:^ssn|ssn$|iban|^pin(?:code|number)|pin$)/u.test(flat);
}
function safeName(label) {
    const normalized = label.normalize('NFKC').toLowerCase();
    const flat = normalized.replace(/[^\p{L}\p{N}]/gu, '');
    return label.length <= 72 && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _./(),'\-]*$/u.test(label) &&
        label.trim() === label && label.replace(/ +/gu, ' ') === label && classifyClickRisk(label) === 'benign' &&
        !/pass(?:word|code)|secret|token|authenticat|credential|credit|card|cvv|otp|account|payment|terminal|shell|command|addressbar|socialsecurity|passport|routingnumber|privatekey|密码|口令|验证码|密钥|银行卡|账号|终端|命令|地址栏|身份证|护照/u.test(flat) &&
        !protectedTerm(label) &&
        !/^(?:prototype|constructor|__proto__)$/u.test(normalized);
}
export function validRecord(fields) {
    return fields.length > 0 && fields.length <= 8 && fields.every(f => {
        if (!f || f.kind !== 'textbox' || Object.keys(f).length !== 3 || f.ordinal !== undefined ||
            typeof f.label !== 'string' || typeof f.expected !== 'string')
            return false;
        const parts = f.label.split(' > ');
        if (parts.length > 2 || parts.length === 2 && !safeName(parts[0]))
            return false;
        const last = parts.at(-1);
        if (last.startsWith('@') && !/^@[\p{L}][\p{L}\p{N}_.-]*$/u.test(last))
            return false;
        const key = last.startsWith('@') ? last.slice(1) : last.replace(/^\* | \*$/u, '');
        return safeName(key) && !/^\d+$/u.test(key) && f.expected.length <= 128 &&
            f.expected.trim() === f.expected &&
            (/^[\p{L}\p{N}\p{M} .,'_()@+\-]+$/u.test(f.expected) ||
                /^https:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\/[A-Za-z0-9._~-]*)*$/u.test(f.expected)) &&
            assertActionAllowed('type_text', { text: f.expected }).allowed;
    }) && new Set(fields.map(f => f.label.normalize('NFKC').toLowerCase())).size === fields.length;
}
export function parseRecord(goal) {
    const prefix = /^(?:Draft from |从记录填写草稿，)(\{.*\})$/iu.exec(goal);
    if (!prefix)
        return null;
    try {
        const data = parseStateDocument(prefix[1]);
        const fields = Object.entries(data).map(([label, value]) => ({
            kind: 'textbox', label, expected: typeof value === 'string' ? value : '',
        }));
        return validRecord(fields) ? fields : null;
    }
    catch {
        return null;
    }
}
export function bindRecord(keys, raw) {
    const valid = (s) => typeof s === 'string' && s.length <= 76 &&
        safeName(s.replace(/(?:\s*[*:：]){1,2}$/u, ''));
    if (!Array.isArray(raw) || raw.length !== keys.length ||
        !raw.every((r, i) => Array.isArray(r) && r.length === 4 && valid(r[0]) && typeof r[1] === 'boolean' &&
            (keys[i].includes(' > ') ? valid(r[2]) : r[2] === '') &&
            r[3] === (keys[i].split(' > ').at(-1).startsWith('@') ? keys[i].split('@')[1] : '')))
        throw new Error('Unverified field captions');
    const labels = raw.map(r => r[0]);
    const groups = raw.map(r => r[2]);
    const accessible = labels.map((s, i) => raw[i][1] ? s : '');
    const ids = raw.map(r => r[3]);
    if (!matchRecord(keys, labels, groups, ids)?.every((j, i) => j === i))
        throw new Error('Unverified field matching');
    const wildcards = keys.filter(k => k.includes('*')).length;
    const headers = Object.freeze([...labels, ...new Set(groups.filter(Boolean))]);
    return Object.freeze({ labels: Object.freeze(labels.map((s, i) => groups[i] ? groups[i] + ' > ' + s : s)),
        accessible: Object.freeze(accessible), headers, wildcards, scoped: groups.filter(Boolean).length,
        identifiers: ids.filter(Boolean).length,
        adjacent: accessible.filter(s => !s).length,
        reformatted: keys.filter((k, i) => !k.includes('*') && !ids[i] && k.split(' > ').at(-1) !== labels[i]).length });
}
