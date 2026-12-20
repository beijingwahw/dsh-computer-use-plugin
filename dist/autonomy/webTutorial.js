import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { isAbsolute } from 'node:path';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
const MAX_HTML_BYTES = 1048576;
const MAX_RESPONSE_BYTES = 4194304;
const MAX_STEPS = 128;
const MAX_FIELDS = 32;
const MAX_NODES = 20000;
const MAX_DEPTH = 128;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_PATTERN_LENGTH = 256;
const MAX_PATTERN_TOKENS = 128;
const MAX_PATTERN_REPEAT = 32;
const MAX_DECIMAL_EXPONENT = 1000;
const SUPPORTED_INPUT_TYPES = new Set([
    'text', 'search', 'email', 'tel', 'url', 'password', 'number', 'date', 'time', 'textarea',
    'select', 'checkbox', 'radio', 'file',
]);
const CONSTRAINT_ATTRIBUTES = ['type', 'pattern', 'minlength', 'maxlength', 'min', 'max', 'step'];
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const RAW_TAGS = new Set(['script', 'style', 'noscript', 'template']);
const ENTITIES = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    hellip: '…', mdash: '—', ndash: '–', laquo: '«', raquo: '»',
};
function decodeEntities(value) {
    return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (whole, entity) => {
        if (entity[0] === '#') {
            const hex = entity[1]?.toLowerCase() === 'x';
            const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
            if (!Number.isSafeInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff))
                return whole;
            try {
                return String.fromCodePoint(code);
            }
            catch {
                return whole;
            }
        }
        return ENTITIES[entity.toLowerCase()] ?? whole;
    });
}
function normalizeWs(value) {
    return value.replace(/\s+/g, ' ').trim();
}
function tagEnd(html, start) {
    let quote = '';
    for (let index = start; index < html.length; index++) {
        const char = html[index];
        if (quote !== '') {
            if (char === quote)
                quote = '';
        }
        else if (char === '"' || char === "'") {
            quote = char;
        }
        else if (char === '>') {
            return index;
        }
    }
    return -1;
}
function parseAttributes(source) {
    const attrs = {};
    const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const match of source.matchAll(pattern)) {
        const name = match[1]?.toLowerCase();
        if (!name || Object.hasOwn(attrs, name))
            continue;
        attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '');
    }
    return attrs;
}
function parseHtml(html) {
    if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES)
        throw new Error('web tutorial HTML exceeds the byte limit');
    const root = { tag: '#document', attrs: {}, children: [] };
    const stack = [root];
    let nodes = 1;
    let index = 0;
    const append = (node) => {
        const parent = stack[stack.length - 1];
        if (parent)
            parent.children.push(node);
    };
    while (index < html.length) {
        const parent = stack[stack.length - 1];
        if (!parent || stack.length > MAX_DEPTH || nodes > MAX_NODES)
            throw new Error('web tutorial HTML structure limit exceeded');
        if (html[index] !== '<') {
            const next = html.indexOf('<', index);
            const end = next === -1 ? html.length : next;
            append(decodeEntities(html.slice(index, end)));
            index = end;
            continue;
        }
        if (html.startsWith('<!--', index)) {
            const end = html.indexOf('-->', index + 4);
            index = end === -1 ? html.length : end + 3;
            continue;
        }
        if (html.startsWith('<!', index) || html.startsWith('<?', index)) {
            const end = tagEnd(html, index + 2);
            index = end === -1 ? html.length : end + 1;
            continue;
        }
        const end = tagEnd(html, index + 1);
        if (end === -1)
            throw new Error('web tutorial HTML has an unterminated tag');
        const token = html.slice(index + 1, end);
        index = end + 1;
        if (token.startsWith('/')) {
            const tag = token.slice(1).trim().toLowerCase();
            for (let depth = stack.length - 1; depth > 0; depth--) {
                if (stack[depth]?.tag === tag) {
                    stack.length = depth;
                    break;
                }
            }
            continue;
        }
        const match = /^([a-z][a-z0-9:-]*)/i.exec(token);
        if (!match)
            continue;
        const tag = match[1].toLowerCase();
        const selfClosing = /\/\s*$/.test(token);
        if (tag === 'li') {
            for (let depth = stack.length - 1; depth > 0; depth--) {
                if (stack[depth]?.tag === 'li') {
                    stack.length = depth;
                    break;
                }
                if (stack[depth]?.tag === 'ol' || stack[depth]?.tag === 'ul')
                    break;
            }
        }
        const node = { tag, attrs: parseAttributes(token.slice(match[0].length)), children: [] };
        append(node);
        nodes++;
        if (RAW_TAGS.has(tag)) {
            const close = new RegExp(`</${tag}\\s*>`, 'ig');
            close.lastIndex = index;
            const found = close.exec(html);
            const rawEnd = found?.index ?? html.length;
            const raw = html.slice(index, rawEnd);
            if (raw !== '')
                node.children.push(raw);
            index = found ? close.lastIndex : html.length;
            continue;
        }
        if (!selfClosing && !VOID_TAGS.has(tag))
            stack.push(node);
    }
    return root;
}
function descendants(node, tag, excluded = new Set()) {
    const out = [];
    const visit = (current) => {
        for (const child of current.children) {
            if (typeof child === 'string' || excluded.has(child.tag))
                continue;
            if (tag === undefined || child.tag === tag)
                out.push(child);
            visit(child);
        }
    };
    visit(node);
    return out;
}
function textOf(node, excluded = new Set()) {
    let text = '';
    const visit = (current) => {
        for (const child of current.children) {
            if (typeof child === 'string')
                text += child;
            else if (!excluded.has(child.tag) && !RAW_TAGS.has(child.tag))
                visit(child);
        }
    };
    visit(node);
    return normalizeWs(text);
}
function firstDescendant(node, tag) {
    return descendants(node, tag)[0];
}
function fieldName(value, fallback) {
    const slug = value.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
    return slug || fallback;
}
function constraintInteger(value, attribute) {
    if (!/^\d+$/.test(value) || value.length > 3)
        throw new Error(`web tutorial field ${attribute} constraint is invalid`);
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed > 500)
        throw new Error(`web tutorial field ${attribute} constraint is invalid`);
    return parsed;
}
function fieldsOf(step, stepIndex) {
    const nestedLists = new Set(['ol', 'ul']);
    const labels = new Map();
    for (const label of descendants(step, 'label', nestedLists)) {
        const target = label.attrs.for;
        const text = textOf(label);
        if (target && text)
            labels.set(target, text);
    }
    const controls = descendants(step, undefined, nestedLists).filter(node => ['input', 'select', 'textarea'].includes(node.tag));
    if (controls.length > MAX_FIELDS)
        throw new Error(`web tutorial step ${stepIndex + 1} field limit exceeded`);
    const explicitLabel = (control) => normalizeWs(control.attrs['aria-label'] ?? (control.attrs.id ? labels.get(control.attrs.id) : undefined) ?? '');
    const controlType = (control) => control.tag === 'input'
        ? (control.attrs.type?.toLowerCase() ?? 'text')
        : control.tag === 'textarea' ? 'textarea' : 'select';
    const groups = [];
    const radioGroups = new Map();
    for (const control of controls) {
        const type = controlType(control);
        if (type !== 'radio' || control.attrs.name === undefined) {
            groups.push([control]);
            continue;
        }
        const group = radioGroups.get(control.attrs.name);
        if (group === undefined) {
            const created = [control];
            radioGroups.set(control.attrs.name, created);
            groups.push(created);
        }
        else {
            group.push(control);
        }
    }
    const seen = new Set();
    return groups.map((group, fieldIndex) => {
        const control = group[0];
        const type = controlType(control);
        const label = explicitLabel(group.find(item => explicitLabel(item) !== '') ?? control) || control.attrs.placeholder || control.attrs.name || `字段 ${fieldIndex + 1}`;
        const name = fieldName(control.attrs.name ?? control.attrs.id ?? label, `field_${fieldIndex + 1}`);
        if (seen.has(name))
            throw new Error(`web tutorial step ${stepIndex + 1} has duplicate field '${name}'`);
        seen.add(name);
        const conditions = new Set(group.map(item => item.attrs['data-condition']));
        if (conditions.size > 1)
            throw new Error(`web tutorial step ${stepIndex + 1} radio group '${name}' has inconsistent conditions`);
        const condition = control.attrs['data-condition'];
        let options;
        if (type === 'select') {
            if (Object.hasOwn(control.attrs, 'multiple'))
                throw new Error(`web tutorial step ${stepIndex + 1} select multiple is not supported`);
            const values = descendants(control, 'option').map(option => normalizeWs(option.attrs.value ?? textOf(option)));
            if (values.some(value => value === ''))
                throw new Error(`web tutorial step ${stepIndex + 1} select option is empty`);
            options = values;
        }
        else if (type === 'checkbox' || type === 'radio') {
            options = group.map(item => {
                const value = normalizeWs(item.attrs.value ?? 'on');
                if (value === '')
                    throw new Error(`web tutorial step ${stepIndex + 1} ${type} option is empty`);
                return value;
            });
        }
        if (type === 'select' && CONSTRAINT_ATTRIBUTES.some(attribute => Object.hasOwn(control.attrs, attribute))) {
            throw new Error(`web tutorial step ${stepIndex + 1} select constraints are not supported`);
        }
        if (type === 'file' && Object.hasOwn(control.attrs, 'multiple')) {
            throw new Error(`web tutorial step ${stepIndex + 1} file multiple is not supported`);
        }
        for (const item of group) {
            if (item.tag !== control.tag || controlType(item) !== type) {
                throw new Error(`web tutorial step ${stepIndex + 1} field '${name}' mixes incompatible control types`);
            }
            if (SELECTION_TYPES.has(type) && ['pattern', 'minlength', 'maxlength', 'min', 'max', 'step'].some(attribute => Object.hasOwn(item.attrs, attribute))) {
                throw new Error(`web tutorial step ${stepIndex + 1} ${type} constraints are not supported`);
            }
            if (item.tag === 'textarea' && Object.hasOwn(item.attrs, 'type')) {
                throw new Error(`web tutorial step ${stepIndex + 1} textarea type attribute is invalid`);
            }
            const itemType = controlType(item);
            if (!SUPPORTED_INPUT_TYPES.has(itemType)) {
                throw new Error(`web tutorial step ${stepIndex + 1} input type constraint is not supported`);
            }
        }
        const minLength = Object.hasOwn(control.attrs, 'minlength') ? constraintInteger(control.attrs.minlength, 'minLength') : undefined;
        const maxLength = Object.hasOwn(control.attrs, 'maxlength') ? constraintInteger(control.attrs.maxlength, 'maxLength') : undefined;
        return {
            name,
            label,
            required: group.some(item => Object.hasOwn(item.attrs, 'required') || item.attrs['aria-required'] === 'true'),
            ...(control.attrs.placeholder ? { placeholder: control.attrs.placeholder } : {}),
            ...(condition ? { condition } : {}),
            ...(options && options.length > 0 ? { options } : {}),
            type: type,
            ...(Object.hasOwn(control.attrs, 'pattern') ? { pattern: control.attrs.pattern } : {}),
            ...(minLength === undefined ? {} : { minLength }),
            ...(maxLength === undefined ? {} : { maxLength }),
            ...(Object.hasOwn(control.attrs, 'min') ? { min: control.attrs.min } : {}),
            ...(Object.hasOwn(control.attrs, 'max') ? { max: control.attrs.max } : {}),
            ...(Object.hasOwn(control.attrs, 'step') ? { step: control.attrs.step } : {}),
        };
    });
}
function targetsOf(step) {
    const targets = new Set();
    for (const node of descendants(step, undefined, new Set(['ol', 'ul']))) {
        if (!['button', 'a', 'strong', 'b'].includes(node.tag) && !node.attrs['data-target'])
            continue;
        const target = normalizeWs(node.attrs['data-target'] ?? textOf(node));
        if (target)
            targets.add(target);
        if (targets.size >= 16)
            break;
    }
    return [...targets];
}
function validateSource(source) {
    if (typeof source !== 'string' || source.trim() === '' || source.trim() !== source || source.length > 128) {
        throw new Error('web tutorial source must be trimmed and at most 128 characters');
    }
    return source;
}
export function parseWebTutorialHtml(html, options) {
    const source = validateSource(options.source);
    if (typeof html !== 'string')
        throw new Error('web tutorial HTML must be a string');
    const root = parseHtml(html);
    const scope = firstDescendant(root, 'article') ?? firstDescendant(root, 'main') ?? firstDescendant(root, 'body') ?? root;
    const title = normalizeWs(firstDescendant(scope, 'h1') ? textOf(firstDescendant(scope, 'h1')) : firstDescendant(root, 'title') ? textOf(firstDescendant(root, 'title')) : 'Web tutorial');
    const list = firstDescendant(scope, 'ol');
    if (!list)
        throw new Error('web tutorial has no tutorial steps (expected an ordered list)');
    const items = list.children.filter((child) => typeof child !== 'string' && child.tag === 'li');
    if (items.length === 0)
        throw new Error('web tutorial has no tutorial steps');
    if (items.length > MAX_STEPS)
        throw new Error(`web tutorial step limit ${MAX_STEPS} exceeded`);
    const seen = new Set();
    const steps = items.map((item, index) => {
        const stepId = item.attrs['data-step-id'] ?? `step-${index + 1}`;
        if (!/^[^\s]{1,128}$/.test(stepId))
            throw new Error(`web tutorial step ${index + 1} has an invalid stepId`);
        if (seen.has(stepId))
            throw new Error(`web tutorial has duplicate stepId '${stepId}'`);
        seen.add(stepId);
        const instruction = textOf(item, new Set(['ol', 'ul']));
        if (instruction === '')
            throw new Error(`web tutorial step '${stepId}' has an empty instruction`);
        if (instruction.length > 500)
            throw new Error(`web tutorial step '${stepId}' instruction exceeds 500 characters`);
        return { stepId, instruction, fields: fieldsOf(item, index), targets: targetsOf(item) };
    });
    const document = { source, title: title.slice(0, 200), steps };
    assertDocument(document);
    return document;
}
function conditionTokens(source) {
    const tokens = [];
    let index = 0;
    while (index < source.length) {
        if (/\s/.test(source[index])) {
            index++;
            continue;
        }
        if (tokens.length >= 64)
            throw new Error('web tutorial field condition token limit exceeded');
        const pair = source.slice(index, index + 2);
        if (pair === '==' || pair === '!=' || pair === '&&' || pair === '||') {
            tokens.push({ kind: 'operator', value: pair });
            index += 2;
            continue;
        }
        const char = source[index];
        if (char === '(' || char === ')') {
            tokens.push({ kind: 'paren', value: char });
            index++;
            continue;
        }
        if (char === '"' || char === "'") {
            const quote = char;
            const start = ++index;
            while (index < source.length && source[index] !== quote) {
                if (source[index] === '\\' || source[index] === '\n' || source[index] === '\r' || source[index] === '\u0000') {
                    throw new Error('web tutorial field condition literal is invalid');
                }
                index++;
            }
            if (source[index] !== quote)
                throw new Error('web tutorial field condition literal is unterminated');
            tokens.push({ kind: 'literal', value: source.slice(start, index) });
            index++;
            continue;
        }
        const match = /^[A-Za-z0-9_@.+:/-]+/.exec(source.slice(index));
        if (!match)
            throw new Error('web tutorial field condition has an invalid token');
        tokens.push({ kind: 'name', value: match[0] });
        index += match[0].length;
    }
    return tokens;
}
function compileCondition(source, allowedNames) {
    const tokens = conditionTokens(source);
    let cursor = 0;
    const peek = () => tokens[cursor];
    const take = (value) => {
        const token = tokens[cursor++];
        if (!token || value !== undefined && token.value !== value)
            throw new Error('web tutorial field condition is invalid');
        return token;
    };
    const primary = (depth) => {
        if (depth > 16)
            throw new Error('web tutorial field condition nesting limit exceeded');
        if (peek()?.value === '(') {
            take('(');
            const expression = disjunction(depth + 1);
            take(')');
            return expression;
        }
        const name = take();
        if (name.kind !== 'name' || !allowedNames.has(name.value)) {
            throw new Error('web tutorial field condition references an unknown field');
        }
        const operator = take();
        if (operator.kind !== 'operator' || operator.value !== '==' && operator.value !== '!=') {
            throw new Error('web tutorial field condition requires == or !=');
        }
        const value = take();
        if (value.kind !== 'name' && value.kind !== 'literal')
            throw new Error('web tutorial field condition literal is invalid');
        return { kind: 'compare', name: name.value, operator: operator.value, value: value.value };
    };
    const conjunction = (depth) => {
        let expression = primary(depth);
        while (peek()?.value === '&&') {
            take('&&');
            expression = { kind: 'and', left: expression, right: primary(depth) };
        }
        return expression;
    };
    const disjunction = (depth) => {
        let expression = conjunction(depth);
        while (peek()?.value === '||') {
            take('||');
            expression = { kind: 'or', left: expression, right: conjunction(depth) };
        }
        return expression;
    };
    if (tokens.length === 0)
        throw new Error('web tutorial field condition is empty');
    const expression = disjunction(0);
    if (cursor !== tokens.length)
        throw new Error('web tutorial field condition has trailing tokens');
    return expression;
}
function evaluateCondition(expression, values) {
    if (expression.kind === 'compare') {
        if (!Object.hasOwn(values, expression.name))
            return null;
        const equal = values[expression.name] === expression.value;
        return expression.operator === '==' ? equal : !equal;
    }
    const left = evaluateCondition(expression.left, values);
    const right = evaluateCondition(expression.right, values);
    if (expression.kind === 'and') {
        if (left === false || right === false)
            return false;
        return left === null || right === null ? null : true;
    }
    if (left === true || right === true)
        return true;
    return left === null || right === null ? null : false;
}
function patternSpace(codePoint) {
    return codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0b || codePoint === 0x0c || codePoint === 0x0d ||
        codePoint === 0x20 || codePoint === 0xa0 || codePoint === 0x1680 ||
        codePoint >= 0x2000 && codePoint <= 0x200a || codePoint === 0x2028 || codePoint === 0x2029 ||
        codePoint === 0x202f || codePoint === 0x205f || codePoint === 0x3000 || codePoint === 0xfeff;
}
function compilePattern(source) {
    if (typeof source !== 'string' || source.length === 0 || source.length > MAX_PATTERN_LENGTH) {
        throw new Error('web tutorial field pattern constraint is invalid');
    }
    let from = 0;
    let to = source.length;
    if (source[from] === '^')
        from++;
    if (source[to - 1] === '$')
        to--;
    const text = source.slice(from, to);
    if (text.length === 0)
        throw new Error('web tutorial field pattern constraint is empty');
    let index = 0;
    let tokens = 0;
    const tick = () => {
        if (++tokens > MAX_PATTERN_TOKENS)
            throw new Error('web tutorial field pattern token limit exceeded');
    };
    const escapedClass = () => {
        const escaped = text[index++];
        if (escaped === undefined)
            throw new Error('web tutorial field pattern escape is invalid');
        if (escaped === 'd')
            return { predicate: codePoint => codePoint >= 0x30 && codePoint <= 0x39 };
        if (escaped === 'w')
            return { predicate: codePoint => codePoint >= 0x30 && codePoint <= 0x39 ||
                    codePoint >= 0x41 && codePoint <= 0x5a || codePoint >= 0x61 && codePoint <= 0x7a || codePoint === 0x5f };
        if (escaped === 's')
            return { predicate: patternSpace };
        if (escaped === 'n' || escaped === 'r' || escaped === 't' || escaped === 'f' || escaped === 'v') {
            const value = escaped === 'n' ? 0x0a : escaped === 'r' ? 0x0d : escaped === 't' ? 0x09 : escaped === 'f' ? 0x0c : 0x0b;
            return { predicate: codePoint => codePoint === value, single: value };
        }
        if (/[A-Za-z0-9]/.test(escaped))
            throw new Error('web tutorial field pattern escape is not supported');
        const value = escaped.codePointAt(0);
        return { predicate: codePoint => codePoint === value, single: value };
    };
    const parseClass = () => {
        const negated = text[index] === '^';
        if (negated)
            index++;
        const predicates = [];
        let units = 0;
        while (index < text.length && text[index] !== ']') {
            if (text[index] === '[')
                throw new Error('web tutorial field pattern nested class is not supported');
            const unit = () => {
                const char = text[index++];
                if (char === undefined)
                    throw new Error('web tutorial field pattern class is invalid');
                if (char === '\\')
                    return escapedClass();
                const value = char.codePointAt(0);
                return { predicate: codePoint => codePoint === value, single: value };
            };
            const start = unit();
            units++;
            if (text[index] === '-' && text[index + 1] !== ']' && index + 1 < text.length) {
                index++;
                const end = unit();
                if (start.single === undefined || end.single === undefined || start.single > end.single) {
                    throw new Error('web tutorial field pattern class range is invalid');
                }
                predicates.push(codePoint => codePoint >= start.single && codePoint <= end.single);
            }
            else {
                predicates.push(start.predicate);
            }
            tick();
        }
        if (text[index] !== ']' || units === 0)
            throw new Error('web tutorial field pattern class is invalid');
        index++;
        if (predicates.length === 0)
            throw new Error('web tutorial field pattern class is invalid');
        return { kind: 'class', predicate: codePoint => predicates.some(predicate => predicate(codePoint)) !== negated };
    };
    const parseEscape = () => {
        const unit = escapedClass();
        if (unit.single !== undefined)
            return { kind: 'literal', value: unit.single };
        return { kind: 'class', predicate: unit.predicate };
    };
    const parseSequence = () => {
        const terms = [];
        while (index < text.length && text[index] !== ')') {
            if (text[index] === '|')
                throw new Error('web tutorial field pattern alternation is not supported');
            terms.push(parseTerm());
        }
        if (terms.length === 0)
            throw new Error('web tutorial field pattern group is empty');
        return terms;
    };
    const parseAtom = () => {
        tick();
        const char = text[index++];
        if (char === undefined)
            throw new Error('web tutorial field pattern atom is invalid');
        if (char === '(') {
            const terms = parseSequence();
            if (text[index] !== ')')
                throw new Error('web tutorial field pattern group is unterminated');
            index++;
            return { kind: 'group', terms };
        }
        if (char === '[')
            return parseClass();
        if (char === '.')
            return { kind: 'any' };
        if (char === '\\')
            return parseEscape();
        if ('^$*+?{}|)'.includes(char))
            throw new Error('web tutorial field pattern token is invalid');
        return { kind: 'literal', value: char.codePointAt(0) };
    };
    const parseTerm = () => {
        const atom = parseAtom();
        let min = 1;
        let max = 1;
        const quantifier = text[index];
        if (quantifier === '?') {
            min = 0;
            max = 1;
            index++;
        }
        else if (quantifier === '*') {
            min = 0;
            max = MAX_PATTERN_REPEAT;
            index++;
        }
        else if (quantifier === '+') {
            min = 1;
            max = MAX_PATTERN_REPEAT;
            index++;
        }
        else if (quantifier === '{') {
            const match = /^\{(\d+)(?:,(\d*))?\}/.exec(text.slice(index));
            if (!match)
                throw new Error('web tutorial field pattern quantifier is invalid');
            min = Number(match[1]);
            max = match[2] === undefined ? min : match[2] === '' ? MAX_PATTERN_REPEAT : Number(match[2]);
            if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || max > MAX_PATTERN_REPEAT) {
                throw new Error('web tutorial field pattern quantifier is outside its limit');
            }
            index += match[0].length;
        }
        if (min !== 1 || max !== 1)
            tick();
        if (index < text.length && '*+?{'.includes(text[index]))
            throw new Error('web tutorial field pattern has duplicate quantifiers');
        return { atom, min, max };
    };
    const terms = parseSequence();
    if (index !== text.length)
        throw new Error('web tutorial field pattern has trailing tokens');
    const states = [];
    const newState = () => {
        if (states.length >= MAX_PATTERN_TOKENS * (MAX_PATTERN_REPEAT + 2))
            throw new Error('web tutorial field pattern state limit exceeded');
        states.push({ epsilon: [] });
        return states.length - 1;
    };
    const compileAtom = (atom) => {
        const start = newState();
        const end = newState();
        if (atom.kind === 'literal')
            states[start].consume = { predicate: codePoint => codePoint === atom.value, next: end };
        else if (atom.kind === 'any') {
            states[start].consume = { predicate: codePoint => codePoint !== 0x0a && codePoint !== 0x0d && codePoint !== 0x2028 && codePoint !== 0x2029, next: end };
        }
        else if (atom.kind === 'class')
            states[start].consume = { predicate: atom.predicate, next: end };
        else {
            const compiled = compileSequence(atom.terms);
            states[start].epsilon.push(compiled.start);
            states[compiled.end].epsilon.push(end);
        }
        return { start, end };
    };
    const compileSequence = (sequence) => {
        const start = newState();
        let current = start;
        for (const term of sequence) {
            for (let count = 0; count < term.min; count++) {
                const atom = compileAtom(term.atom);
                states[current].epsilon.push(atom.start);
                current = atom.end;
            }
            for (let count = term.min; count < term.max; count++) {
                const branch = newState();
                const skip = newState();
                const atom = compileAtom(term.atom);
                states[current].epsilon.push(skip);
                states[branch].epsilon.push(atom.start);
                states[atom.end].epsilon.push(skip);
                states[current].epsilon.push(branch);
                current = skip;
            }
        }
        return { start, end: current };
    };
    const compiled = compileSequence(terms);
    const closure = (seeds) => {
        const seen = new Set(seeds);
        const stack = [...seeds];
        while (stack.length > 0) {
            const stateIndex = stack.pop();
            for (const next of states[stateIndex]?.epsilon ?? []) {
                if (!seen.has(next)) {
                    seen.add(next);
                    stack.push(next);
                }
            }
        }
        return seen;
    };
    return value => {
        let active = closure([compiled.start]);
        for (const char of value) {
            const codePoint = char.codePointAt(0);
            const next = [];
            for (const stateIndex of active) {
                const consume = states[stateIndex]?.consume;
                if (consume?.predicate(codePoint))
                    next.push(consume.next);
            }
            active = closure(next);
            if (active.size === 0)
                return false;
        }
        return active.has(compiled.end);
    };
}
function parseDecimal(source) {
    const match = /^-?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(source);
    if (!match)
        return null;
    const integer = match[1] ?? '';
    const fraction = match[2] ?? match[3] ?? '';
    const exponentText = match[4] ?? '0';
    if (exponentText.length > 5)
        return null;
    const exponent = Number(exponentText) - fraction.length;
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_DECIMAL_EXPONENT)
        return null;
    const digits = `${integer}${fraction}`;
    const coefficient = BigInt(`${source.startsWith('-') ? '-' : ''}${digits}`);
    return coefficient === 0n ? { coefficient: 0n, exponent: 0 } : { coefficient, exponent };
}
function compareDecimal(left, right) {
    const exponent = Math.min(left.exponent, right.exponent);
    const a = left.coefficient * 10n ** BigInt(left.exponent - exponent);
    const b = right.coefficient * 10n ** BigInt(right.exponent - exponent);
    return a < b ? -1 : a > b ? 1 : 0;
}
function decimalStepValid(value, base, step) {
    const exponent = Math.min(value.exponent, base.exponent, step.exponent);
    const scaledValue = value.coefficient * 10n ** BigInt(value.exponent - exponent);
    const scaledBase = base.coefficient * 10n ** BigInt(base.exponent - exponent);
    const scaledStep = step.coefficient * 10n ** BigInt(step.exponent - exponent);
    return (scaledValue - scaledBase) % scaledStep === 0n;
}
function parseDateValue(source) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(source);
    if (!match)
        return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31)
        return null;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (day > days[month - 1])
        return null;
    const date = new Date(0);
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCFullYear(year, month - 1, day);
    return date.getTime() / 86400000;
}
function parseTimeValue(source) {
    const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(source);
    if (!match)
        return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    const second = Number(match[3] ?? '0');
    const fraction = match[4] ?? '';
    if (hour > 23 || minute > 59 || second > 59)
        return null;
    const whole = BigInt(hour * 3600 + minute * 60 + second);
    if (fraction === '')
        return { coefficient: whole, exponent: 0 };
    return { coefficient: whole * 10n ** BigInt(fraction.length) + BigInt(fraction), exponent: -fraction.length };
}
function parseTimeStep(source) {
    const match = /^(\d+)(?:\.(\d+))?$/.exec(source);
    if (!match)
        return null;
    const fraction = match[2] ?? '';
    if (fraction.length > MAX_DECIMAL_EXPONENT)
        return null;
    return {
        coefficient: BigInt(`${match[1]}${fraction}`),
        exponent: -fraction.length,
    };
}
const LENGTH_TYPES = new Set(['text', 'search', 'email', 'tel', 'url', 'password', 'textarea']);
const PATTERN_TYPES = new Set(['text', 'search', 'email', 'tel', 'url', 'password']);
const RANGE_TYPES = new Set(['number', 'date', 'time']);
const SELECTION_TYPES = new Set(['select', 'checkbox', 'radio']);
function fieldType(field) {
    return field.type ?? (field.options === undefined ? 'text' : 'select');
}
function assertFieldConstraints(field) {
    const type = fieldType(field);
    if (!SUPPORTED_INPUT_TYPES.has(type))
        throw new Error(`web tutorial field ${field.name} type constraint is invalid`);
    for (const [name, value] of [['minLength', field.minLength], ['maxLength', field.maxLength]]) {
        if (value !== undefined && (!Number.isSafeInteger(value) || value < 0 || value > 500)) {
            throw new Error(`web tutorial field ${field.name} ${name} constraint is invalid`);
        }
    }
    if (field.minLength !== undefined && field.maxLength !== undefined && field.minLength > field.maxLength) {
        throw new Error(`web tutorial field ${field.name} length constraints are inconsistent`);
    }
    if ((field.minLength !== undefined || field.maxLength !== undefined) && !LENGTH_TYPES.has(type)) {
        throw new Error(`web tutorial field ${field.name} length constraint is not applicable`);
    }
    if (field.pattern !== undefined) {
        if (typeof field.pattern !== 'string' || !PATTERN_TYPES.has(type))
            throw new Error(`web tutorial field ${field.name} pattern constraint is invalid`);
        compilePattern(field.pattern);
    }
    const hasRange = field.min !== undefined || field.max !== undefined || field.step !== undefined;
    if (hasRange && !RANGE_TYPES.has(type))
        throw new Error(`web tutorial field ${field.name} range constraint is not applicable`);
    for (const value of [field.min, field.max, field.step]) {
        if (value !== undefined && (typeof value !== 'string' || value.length === 0 || value.length > 64 || /[\u0000-\u001f\u007f\s]/.test(value))) {
            throw new Error(`web tutorial field ${field.name} range constraint is invalid`);
        }
    }
    const parseBound = (value) => type === 'number' ? parseDecimal(value) : type === 'date' ? parseDateValue(value) : parseTimeValue(value);
    const compareBound = (left, right) => type === 'date'
        ? left - right
        : compareDecimal(left, right);
    if (field.min !== undefined && parseBound(field.min) === null || field.max !== undefined && parseBound(field.max) === null) {
        throw new Error(`web tutorial field ${field.name} range constraint is invalid`);
    }
    if (field.step !== undefined) {
        if (type === 'date') {
            if (!/^\d+$/.test(field.step) || BigInt(field.step) <= 0n)
                throw new Error(`web tutorial field ${field.name} step constraint is invalid`);
        }
        else {
            const step = type === 'time' ? parseTimeStep(field.step) : parseBound(field.step);
            if (step === null || compareBound(step, { coefficient: 0n, exponent: 0 }) <= 0) {
                throw new Error(`web tutorial field ${field.name} step constraint is invalid`);
            }
        }
    }
    if (field.min !== undefined && field.max !== undefined && compareBound(parseBound(field.min), parseBound(field.max)) > 0) {
        throw new Error(`web tutorial field ${field.name} range constraints are inconsistent`);
    }
}
function emailValueValid(value) {
    return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(value);
}
function fieldValueViolation(field, matcher, value) {
    if (value.length === 0)
        return field.required ? 'required' : null;
    if (field.minLength !== undefined && value.length < field.minLength)
        return 'minLength';
    if (field.maxLength !== undefined && value.length > field.maxLength)
        return 'maxLength';
    if (matcher !== undefined && !matcher(value))
        return 'pattern';
    const type = fieldType(field);
    if (type === 'email' && !emailValueValid(value))
        return 'type';
    if (type === 'url') {
        if (/\s/.test(value))
            return 'type';
        try {
            new URL(value);
        }
        catch {
            return 'type';
        }
    }
    if (!RANGE_TYPES.has(type)) {
        if (SELECTION_TYPES.has(type) && field.options !== undefined && !field.options.includes(value))
            return 'options';
        return null;
    }
    const current = type === 'number' ? parseDecimal(value) : type === 'date' ? parseDateValue(value) : parseTimeValue(value);
    if (current === null)
        return 'type';
    const parseBound = (bound) => type === 'number' ? parseDecimal(bound) : type === 'date' ? parseDateValue(bound) : parseTimeValue(bound);
    const compareBound = (left, right) => type === 'date'
        ? left - right
        : compareDecimal(left, right);
    if (field.min !== undefined && compareBound(current, parseBound(field.min)) < 0)
        return 'min';
    if (field.max !== undefined && compareBound(current, parseBound(field.max)) > 0)
        return 'max';
    if (field.step !== undefined) {
        if (type === 'date') {
            const step = BigInt(field.step);
            const base = BigInt(parseBound(field.min ?? '1970-01-01'));
            if ((BigInt(current) - base) % step !== 0n)
                return 'step';
        }
        else {
            const step = type === 'time' ? parseTimeStep(field.step) : parseBound(field.step);
            const base = field.min === undefined ? { coefficient: 0n, exponent: 0 } : parseBound(field.min);
            if (!decimalStepValid(current, base, step))
                return 'step';
        }
    }
    return null;
}
function assertDocument(document) {
    if (!document || typeof document !== 'object')
        throw new Error('web tutorial document is invalid');
    validateSource(document.source);
    if (typeof document.title !== 'string' || document.title.length > 200)
        throw new Error('web tutorial title is invalid');
    if (!Array.isArray(document.steps) || document.steps.length === 0 || document.steps.length > MAX_STEPS) {
        throw new Error('web tutorial steps are invalid');
    }
    const ids = new Set();
    const fieldNames = new Set();
    for (const step of document.steps) {
        for (const field of step.fields) {
            if (field && typeof field.name === 'string')
                fieldNames.add(field.name);
        }
    }
    for (const step of document.steps) {
        if (!step || typeof step.stepId !== 'string' || !/^[^\s]{1,128}$/.test(step.stepId) || ids.has(step.stepId)) {
            throw new Error('web tutorial step identity is invalid');
        }
        ids.add(step.stepId);
        if (typeof step.instruction !== 'string' || step.instruction.trim() === '' || step.instruction.length > 500) {
            throw new Error('web tutorial step instruction is invalid');
        }
        if (!Array.isArray(step.fields) || step.fields.length > MAX_FIELDS || !Array.isArray(step.targets) || step.targets.length > 16) {
            throw new Error('web tutorial step metadata is invalid');
        }
        if (step.targets.some(target => typeof target !== 'string' || target.trim() === '' || target.trim() !== target || target.length > 500)) {
            throw new Error('web tutorial step target is invalid');
        }
        const fields = new Set();
        for (const field of step.fields) {
            if (!field || typeof field.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(field.name) || fields.has(field.name) ||
                typeof field.label !== 'string' || field.label.trim() === '' || field.label.length > 500 || typeof field.required !== 'boolean') {
                throw new Error('web tutorial field is invalid');
            }
            if (field.placeholder !== undefined && (typeof field.placeholder !== 'string' || field.placeholder.length > 500)) {
                throw new Error('web tutorial field placeholder is invalid');
            }
            if (field.condition !== undefined) {
                if (typeof field.condition !== 'string' || field.condition.trim() === '' || field.condition.length > 500) {
                    throw new Error('web tutorial field condition is invalid');
                }
                compileCondition(field.condition, fieldNames);
            }
            if (field.options !== undefined && (!Array.isArray(field.options) || field.options.length > 128 ||
                field.options.some((option) => typeof option !== 'string' || option.length === 0 || option.length > 500) ||
                new Set(field.options).size !== field.options.length)) {
                throw new Error('web tutorial field options are invalid');
            }
            if (field.options !== undefined && !SELECTION_TYPES.has(fieldType(field))) {
                throw new Error(`web tutorial field ${field.name} options are not applicable`);
            }
            if (SELECTION_TYPES.has(fieldType(field)) && (field.type === 'checkbox' || field.type === 'radio') && field.options === undefined) {
                throw new Error(`web tutorial field ${field.name} options are required`);
            }
            assertFieldConstraints(field);
            fields.add(field.name);
        }
    }
}
function normalizedLabel(value) {
    return normalizeWs(value).toLowerCase();
}
function normalizeObservedFields(value, fieldNames, label) {
    if (!Array.isArray(value) || value.length > fieldNames.size)
        throw new Error(`web tutorial ${label} fields are invalid`);
    const fields = new Set();
    for (const name of value) {
        if (typeof name !== 'string' || !fieldNames.has(name) || fields.has(name))
            throw new Error(`web tutorial ${label} field is invalid`);
        fields.add(name);
    }
    return fields;
}
function normalizeFormObservation(value, fieldNames) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('web tutorial form observation is invalid');
    const raw = value;
    if (!raw.values || typeof raw.values !== 'object' || Array.isArray(raw.values))
        throw new Error('web tutorial form values are invalid');
    const values = Object.create(null);
    for (const [name, fieldValue] of Object.entries(raw.values)) {
        if (!fieldNames.has(name) || typeof fieldValue !== 'string' || fieldValue.length > 500 || /[\u0000-\u001f\u007f]/.test(fieldValue)) {
            throw new Error('web tutorial form value is invalid');
        }
        values[name] = fieldValue;
    }
    const visibleFields = raw.visibleFields === undefined ? undefined : normalizeObservedFields(raw.visibleFields, fieldNames, 'visible');
    const invalidFields = raw.invalidFields === undefined ? undefined : normalizeObservedFields(raw.invalidFields, fieldNames, 'invalid');
    return { values: Object.freeze(values), ...(visibleFields === undefined ? {} : { visibleFields }), ...(invalidFields === undefined ? {} : { invalidFields }) };
}
export function createWebTutorialPort(options) {
    assertDocument(options.document);
    const source = options.document.source;
    const observeForm = options.observeForm;
    if (observeForm !== undefined && typeof observeForm !== 'function')
        throw new Error('web tutorial observeForm is invalid');
    const fieldNames = new Set(options.document.steps.flatMap(step => step.fields.map(field => field.name)));
    if (options.goal !== undefined && typeof options.goal !== 'string')
        throw new Error('web tutorial goal is invalid');
    if (options.successCriteria !== undefined && (!Array.isArray(options.successCriteria) ||
        options.successCriteria.some(value => typeof value !== 'string'))) {
        throw new Error('web tutorial successCriteria are invalid');
    }
    if (Object.hasOwn(options, 'specRevision') && options.specRevision !== null && typeof options.specRevision !== 'string') {
        throw new Error('web tutorial specRevision is invalid');
    }
    const goal = options.goal;
    const successCriteria = options.successCriteria === undefined
        ? undefined
        : Object.freeze([...options.successCriteria]);
    const hasSpecRevision = Object.hasOwn(options, 'specRevision');
    const specRevision = options.specRevision;
    if (options.pilotId !== undefined && (typeof options.pilotId !== 'string' || options.pilotId.trim() === '' || options.pilotId.length > 128)) {
        throw new Error('web tutorial pilotId is invalid');
    }
    const boundPilotId = options.pilotId;
    const inputs = options.inputs ?? {};
    if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs))
        throw new Error('web tutorial inputs are invalid');
    const boundInputs = Object.freeze({ ...inputs });
    const placeholders = new Set();
    for (const step of options.document.steps) {
        for (const match of step.instruction.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g))
            placeholders.add(match[1]);
    }
    const conditionalInputs = new Set();
    const unconditionalInputs = new Set();
    for (const step of options.document.steps) {
        for (const field of step.fields) {
            if (!placeholders.has(field.name))
                continue;
            if (field.condition === undefined)
                unconditionalInputs.add(field.name);
            else
                conditionalInputs.add(field.name);
        }
    }
    for (const name of unconditionalInputs)
        conditionalInputs.delete(name);
    for (const name of Object.keys(boundInputs)) {
        if (!placeholders.has(name))
            throw new Error(`web tutorial has unknown input '${name}'`);
        const value = boundInputs[name];
        const inputFields = options.document.steps.flatMap(step => step.fields).filter(field => field.name === name);
        const emptySelection = value === '' && inputFields.length > 0 && inputFields.every(field => SELECTION_TYPES.has(fieldType(field)));
        const fileInput = inputFields.length > 0 && inputFields.every(field => fieldType(field) === 'file');
        if (typeof value !== 'string' || !emptySelection && (value.trim() === '' || value.length > (fileInput ? 4096 : 500) || /[\u0000-\u001f\u007f]/.test(value) ||
            fileInput && !isAbsolute(value))) {
            throw new Error(`web tutorial input '${name}' is invalid`);
        }
    }
    for (const name of placeholders) {
        if (!Object.hasOwn(boundInputs, name) && !conditionalInputs.has(name))
            throw new Error(`web tutorial is missing input '${name}'`);
    }
    const steps = Object.freeze(options.document.steps.map(step => {
        const fields = step.fields.map(field => {
            const options = field.options === undefined ? undefined : Object.freeze([...field.options]);
            return Object.freeze({ ...field, ...(options === undefined ? {} : { options }) });
        });
        return Object.freeze({
            ...step,
            instruction: step.instruction.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g, (match, name) => Object.hasOwn(boundInputs, name) ? boundInputs[name] : match),
            fields: Object.freeze(fields),
            targets: Object.freeze([...step.targets]),
        });
    }));
    const conditions = steps.map(step => new Map(step.fields.map(field => [
        field.name,
        field.condition === undefined ? undefined : compileCondition(field.condition, fieldNames),
    ])));
    const fieldConstraints = steps.map(step => new Map(step.fields.map(field => [
        field.name,
        field.pattern === undefined ? undefined : compilePattern(field.pattern),
    ])));
    for (const [stepIndex, step] of steps.entries()) {
        for (const field of step.fields) {
            if (!Object.hasOwn(boundInputs, field.name))
                continue;
            const violation = fieldValueViolation(field, fieldConstraints[stepIndex]?.get(field.name), boundInputs[field.name]);
            if (violation !== null)
                throw new Error(`web tutorial input '${field.name}' violates ${violation} constraint`);
        }
    }
    let cursor = 0;
    const filledFields = new Set();
    const settledValues = new Map();
    let pending = null;
    let authorizing = false;
    const block = (stepId, instruction) => ({
        status: 'block', stepId, source, instruction,
    });
    const requestMatches = (request) => {
        if (typeof request.goal !== 'string' || !Array.isArray(request.successCriteria) ||
            request.successCriteria.some(value => typeof value !== 'string'))
            return false;
        if (request.specRevision !== null && typeof request.specRevision !== 'string')
            return false;
        if (goal !== undefined && request.goal !== goal)
            return false;
        if (successCriteria !== undefined &&
            (request.successCriteria.length !== successCriteria.length ||
                request.successCriteria.some((value, index) => value !== successCriteria[index])))
            return false;
        if (hasSpecRevision && request.specRevision !== specRevision)
            return false;
        return true;
    };
    const choicePayloadPresent = (action) => {
        const payload = action.payload;
        return payload !== undefined && payload !== null && typeof payload === 'object' &&
            (Object.hasOwn(payload, 'value') || Object.hasOwn(payload, 'checked'));
    };
    const filePayloadPresent = (action) => {
        const payload = action.payload;
        return payload !== undefined && payload !== null && typeof payload === 'object' && Object.hasOwn(payload, 'filePath');
    };
    const filePathValue = (field, action) => {
        if (!filePayloadPresent(action) || fieldType(field) !== 'file')
            return undefined;
        const payload = action.payload;
        if (typeof payload.filePath !== 'string' || payload.filePath.length === 0 || payload.filePath.length > 4096 ||
            Object.hasOwn(payload, 'value') || Object.hasOwn(payload, 'checked'))
            return undefined;
        return payload.filePath;
    };
    const choiceValue = (field, action) => {
        if (!choicePayloadPresent(action))
            return null;
        const payload = action.payload;
        if (!SELECTION_TYPES.has(fieldType(field)))
            return undefined;
        const hasValue = Object.hasOwn(payload, 'value');
        const hasChecked = Object.hasOwn(payload, 'checked');
        if (!hasValue || typeof payload.value !== 'string' || !(field.options ?? []).includes(payload.value))
            return undefined;
        if (fieldType(field) === 'select')
            return hasChecked ? undefined : payload.value;
        if (!hasChecked || typeof payload.checked !== 'boolean')
            return undefined;
        if (fieldType(field) === 'radio' && !payload.checked)
            return undefined;
        return payload.checked ? payload.value : '';
    };
    const actionMatches = (step, action) => {
        const label = normalizedLabel(action.target?.label ?? '');
        if (label === '')
            return false;
        if (action.kind === 'click') {
            if (filePayloadPresent(action)) {
                const matches = step.fields.filter(field => fieldType(field) === 'file' &&
                    (normalizedLabel(field.label) === label || field.name === label));
                if (matches.length !== 1 || !Object.hasOwn(boundInputs, matches[0].name))
                    return false;
                return filePathValue(matches[0], action) === boundInputs[matches[0].name];
            }
            if (choicePayloadPresent(action)) {
                const matches = step.fields.filter(field => normalizedLabel(field.label) === label || field.name === label);
                if (matches.length !== 1)
                    return false;
                const choice = choiceValue(matches[0], action);
                return choice !== undefined && choice !== null;
            }
            return step.targets.some(target => normalizedLabel(target) === label) ||
                step.fields.some(field => normalizedLabel(field.label) === label);
        }
        if (action.kind === 'type') {
            const text = action.payload?.text;
            if (typeof text !== 'string')
                return false;
            return step.fields.some(field => !SELECTION_TYPES.has(fieldType(field)) &&
                (normalizedLabel(field.label) === label || field.name === label) &&
                Object.hasOwn(boundInputs, field.name) && text === boundInputs[field.name]);
        }
        return false;
    };
    const currentBranch = async () => {
        let observed;
        try {
            observed = observeForm === undefined
                ? { values: boundInputs }
                : normalizeFormObservation(await observeForm(), fieldNames);
        }
        catch {
            return { error: '表单观察失败或返回畸形快照' };
        }
        const values = Object.freeze({ ...boundInputs, ...observed.values, ...Object.fromEntries(settledValues) });
        const activeFields = new Set();
        const invalidFields = new Set();
        const missingInputs = new Set();
        const reportedInvalidFields = observed.invalidFields ?? new Set();
        const step = steps[cursor];
        for (const field of step.fields) {
            if (observed.visibleFields !== undefined && !observed.visibleFields.has(field.name))
                continue;
            const condition = conditions[cursor]?.get(field.name);
            let active = true;
            if (condition !== undefined) {
                const decision = evaluateCondition(condition, values);
                if (decision === null)
                    return { error: `条件字段 ${field.name} 缺少可判定事实` };
                active = decision;
            }
            if (!active)
                continue;
            if (field.condition !== undefined && placeholders.has(field.name) && !Object.hasOwn(boundInputs, field.name)) {
                missingInputs.add(field.name);
            }
            activeFields.add(field.name);
            if (reportedInvalidFields.has(field.name))
                invalidFields.add(field.name);
            const currentValue = settledValues.get(field.name) ?? values[field.name];
            if ((Object.hasOwn(values, field.name) || filledFields.has(field.name)) &&
                fieldValueViolation(field, fieldConstraints[cursor]?.get(field.name), currentValue) !== null) {
                invalidFields.add(field.name);
            }
        }
        for (const name of filledFields) {
            if (!activeFields.has(name)) {
                filledFields.delete(name);
                settledValues.delete(name);
            }
        }
        return { activeFields, values, invalidFields, reportedInvalidFields, missingInputs };
    };
    const requiredInputs = (step, activeFields) => step.fields.filter(field => field.required && placeholders.has(field.name) && activeFields.has(field.name));
    const proposeChoice = async (snapshot) => {
        if (pending !== null || authorizing || cursor >= steps.length || snapshot === null || typeof snapshot !== 'object' ||
            !Array.isArray(snapshot.popups) || snapshot.popups.length > 0 || !Array.isArray(snapshot.elements) ||
            !Number.isFinite(snapshot.width) || !Number.isFinite(snapshot.height) || snapshot.width <= 0 || snapshot.height <= 0) {
            return null;
        }
        authorizing = true;
        try {
            const branch = await currentBranch();
            if ('error' in branch)
                return null;
            const step = steps[cursor];
            for (const field of step.fields) {
                const type = fieldType(field);
                if ((!SELECTION_TYPES.has(type) && type !== 'file') || !branch.activeFields.has(field.name) || filledFields.has(field.name) ||
                    !Object.hasOwn(boundInputs, field.name) || branch.reportedInvalidFields.has(field.name))
                    continue;
                const label = normalizedLabel(field.label);
                let matches = snapshot.elements.filter(element => element !== null && typeof element === 'object' &&
                    typeof element.label === 'string' && normalizedLabel(element.label) === label);
                if (matches.length > 1) {
                    const interactive = matches.filter(element => element.interactive === true);
                    if (interactive.length > 0)
                        matches = interactive;
                }
                if (matches.length > 1) {
                    const compatible = matches.filter(element => {
                        const role = typeof element.role === 'string' ? element.role.toLowerCase() : '';
                        if (type === 'select')
                            return role === 'select' || role === 'combobox';
                        if (type === 'checkbox')
                            return role === 'checkbox';
                        if (type === 'file')
                            return role === 'input' || role === 'button' || role === 'edit';
                        return role === 'radio' || role === 'radiobutton';
                    });
                    if (compatible.length > 0)
                        matches = compatible;
                }
                if (matches.length !== 1)
                    continue;
                const target = matches[0];
                const box = target.bbox;
                const center = target.center;
                if (box === null || typeof box !== 'object' || center === null || typeof center !== 'object' ||
                    ![box.x0, box.y0, box.x1, box.y1, center.x, center.y].every(value => typeof value === 'number' && Number.isFinite(value)) ||
                    box.x0 < 0 || box.y0 < 0 || box.x1 <= box.x0 || box.y1 <= box.y0 ||
                    box.x1 > snapshot.width || box.y1 > snapshot.height ||
                    center.x < box.x0 || center.x > box.x1 || center.y < box.y0 || center.y > box.y1)
                    continue;
                const input = boundInputs[field.name];
                if (type === 'file') {
                    if (typeof input !== 'string' || input.length === 0 || input.length > 4096)
                        continue;
                    return Object.freeze({
                        label,
                        target: Object.freeze({
                            bbox: Object.freeze({ x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }),
                            center: Object.freeze({ x: center.x, y: center.y }),
                        }),
                        filePath: input,
                    });
                }
                const value = type === 'checkbox' && input === '' ? field.options?.[0] : input;
                if (typeof value !== 'string' || value.length > 500 || type !== 'select' && value.length === 0)
                    continue;
                const checked = type === 'select' ? undefined : type === 'radio' ? true : input !== '';
                return Object.freeze({
                    label,
                    target: Object.freeze({
                        bbox: Object.freeze({ x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 }),
                        center: Object.freeze({ x: center.x, y: center.y }),
                    }),
                    value,
                    ...(checked === undefined ? {} : { checked }),
                });
            }
            return null;
        }
        catch {
            return null;
        }
        finally {
            authorizing = false;
        }
    };
    return {
        get cursor() { return cursor; },
        get steps() { return steps; },
        proposeChoice,
        async authorize(request) {
            if (!request || typeof request !== 'object' || !request.action || typeof request.action !== 'object' ||
                request.signal?.aborted || !requestMatches(request)) {
                return block(`step-${cursor + 1}`, '教程任务绑定不匹配或授权已取消');
            }
            const step = steps[cursor];
            if (pending !== null || authorizing)
                return block(pending?.authorization.stepId ?? step.stepId, '上一步尚未结算');
            if (cursor >= steps.length)
                return block('complete', '教程步骤已全部完成');
            authorizing = true;
            let branch;
            try {
                branch = await currentBranch();
            }
            finally {
                authorizing = false;
            }
            if (request.signal?.aborted)
                return block(step.stepId, '教程授权已取消');
            if ('error' in branch)
                return block(step.stepId, branch.error);
            const targetLabel = normalizedLabel(request.action.target?.label ?? '');
            const targetField = step.fields.find(field => normalizedLabel(field.label) === targetLabel || field.name === targetLabel);
            if (targetField !== undefined && !branch.activeFields.has(targetField.name)) {
                return block(step.stepId, `字段 ${targetField.name} 当前不可见或条件未激活`);
            }
            const choice = request.action.kind === 'click' && targetField !== undefined
                ? choiceValue(targetField, request.action)
                : null;
            const filePath = request.action.kind === 'click' && targetField !== undefined
                ? filePathValue(targetField, request.action)
                : null;
            const settledChoice = typeof choice === 'string' ? choice : filePath;
            if (typeof settledChoice === 'string' && !Object.hasOwn(boundInputs, targetField?.name ?? '')) {
                return block(step.stepId, `web tutorial is missing input '${targetField?.name}'`);
            }
            if (typeof filePath === 'string' && filePath !== boundInputs[targetField?.name ?? '']) {
                return block(step.stepId, `web tutorial file path for '${targetField?.name}' does not match the host binding`);
            }
            if (request.action.kind === 'type' && targetField !== undefined && !Object.hasOwn(boundInputs, targetField.name)) {
                return block(step.stepId, `web tutorial is missing input '${targetField.name}'`);
            }
            const outstanding = requiredInputs(step, branch.activeFields).filter(field => !filledFields.has(field.name));
            if (typeof settledChoice === 'string' && targetField !== undefined) {
                const violation = fieldValueViolation(targetField, fieldConstraints[cursor]?.get(targetField.name), settledChoice);
                if (violation !== null)
                    return block(step.stepId, `web tutorial input '${targetField.name}' violates ${violation} constraint`);
                if (branch.reportedInvalidFields.has(targetField.name)) {
                    return block(step.stepId, `字段 ${targetField.name} 仍被宿主报告为无效`);
                }
            }
            if (request.action.kind === 'type' && targetField !== undefined) {
                const violation = fieldValueViolation(targetField, fieldConstraints[cursor]?.get(targetField.name), boundInputs[targetField.name]);
                if (violation !== null)
                    return block(step.stepId, `web tutorial input '${targetField.name}' violates ${violation} constraint`);
                if (branch.reportedInvalidFields.has(targetField.name)) {
                    return block(step.stepId, `字段 ${targetField.name} 仍被宿主报告为无效`);
                }
            }
            if (request.action.kind === 'click' && targetField === undefined && branch.missingInputs.size > 0) {
                return block(step.stepId, `web tutorial is missing input '${[...branch.missingInputs].join(', ')}' for active conditional field`);
            }
            if (request.action.kind === 'click' && targetField === undefined &&
                (outstanding.length > 0 || branch.invalidFields.size > 0)) {
                return block(step.stepId, branch.invalidFields.size > 0
                    ? `无效字段尚未修复: ${[...branch.invalidFields].join(', ')}`
                    : `必填字段尚未完成: ${outstanding.map(field => field.name).join(', ')}`);
            }
            if (!actionMatches(step, request.action))
                return block(step.stepId, '动作与当前教程步骤不匹配');
            const authorization = {
                status: 'allow', stepId: step.stepId, source, instruction: step.instruction,
            };
            const invalidFields = new Set(branch.invalidFields);
            if ((request.action.kind === 'type' || typeof settledChoice === 'string') && targetField !== undefined && !branch.reportedInvalidFields.has(targetField.name)) {
                invalidFields.delete(targetField.name);
            }
            pending = {
                authorization: Object.freeze({ ...authorization }),
                stepIndex: cursor,
                activeFields: branch.activeFields,
                invalidFields,
                ...(targetField !== undefined && (request.action.kind === 'type' || typeof settledChoice === 'string') ? { fieldName: targetField.name } : {}),
                ...(typeof settledChoice === 'string' ? { choice: settledChoice } : {}),
            };
            return Object.freeze({ ...authorization });
        },
        async acknowledge(authorization, result, pilotId) {
            if (pending === null || !authorization || typeof authorization !== 'object' ||
                pilotId !== undefined && pilotId !== boundPilotId)
                return false;
            if (authorization.status !== pending.authorization.status || authorization.stepId !== pending.authorization.stepId ||
                authorization.source !== pending.authorization.source || authorization.instruction !== pending.authorization.instruction)
                return false;
            if (!result || !['progress', 'no_effect', 'error', 'regress'].includes(result.outcome))
                return false;
            const settled = pending;
            pending = null;
            if (result.outcome === 'progress') {
                if (settled.fieldName !== undefined) {
                    filledFields.add(settled.fieldName);
                    settledValues.set(settled.fieldName, settled.choice ?? boundInputs[settled.fieldName]);
                }
                const step = steps[settled.stepIndex];
                let activeFields = settled.activeFields;
                let invalidFields = settled.invalidFields;
                if (settled.choice !== undefined) {
                    authorizing = true;
                    let fresh;
                    try {
                        fresh = await currentBranch();
                    }
                    finally {
                        authorizing = false;
                    }
                    if ('error' in fresh)
                        return false;
                    activeFields = fresh.activeFields;
                    invalidFields = fresh.invalidFields;
                }
                const complete = requiredInputs(step, activeFields).every(field => filledFields.has(field.name)) &&
                    invalidFields.size === 0;
                if (complete) {
                    cursor = settled.stepIndex + 1;
                    filledFields.clear();
                    settledValues.clear();
                }
            }
            return result.outcome === 'progress' || result.outcome === 'no_effect';
        },
    };
}
const blockedAddressesV4 = new BlockList();
for (const [address, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
    ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4],
])
    blockedAddressesV4.addSubnet(address, prefix, 'ipv4');
const blockedAddressesV6 = new BlockList();
for (const [address, prefix] of [
    ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
])
    blockedAddressesV6.addSubnet(address, prefix, 'ipv6');
function publicAddress(address, family) {
    const detected = isIP(address);
    if (detected === 0)
        return false;
    const actualFamily = detected === 6 ? 6 : 4;
    if (family !== 0 && family !== actualFamily)
        return false;
    return !(actualFamily === 6 ? blockedAddressesV6 : blockedAddressesV4).check(address, actualFamily === 6 ? 'ipv6' : 'ipv4');
}
function validatedUrl(value) {
    if (typeof value !== 'string' || value.trim() === '' || value.length > 2048)
        throw new Error('web tutorial URL is required and bounded');
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new Error('web tutorial URL is invalid');
    }
    if (url.protocol !== 'https:')
        throw new Error('web tutorial URL must use HTTPS/TLS');
    if (url.username !== '' || url.password !== '')
        throw new Error('web tutorial URL credentials are not allowed');
    if (url.hash !== '')
        throw new Error('web tutorial URL fragments are not allowed');
    const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
        throw new Error('web tutorial URL points to a private or local host');
    }
    if (isIP(hostname) !== 0 && !publicAddress(hostname, 0))
        throw new Error('web tutorial URL points to a private or non-public address');
    return url;
}
async function resolveAddresses(hostname, resolver) {
    const resolve = resolver ?? ((host) => new Promise((resolveLookup, reject) => {
        dnsLookup(host, { all: true, verbatim: true }, (error, addresses) => {
            if (error)
                reject(error);
            else
                resolveLookup(addresses);
        });
    }));
    const addresses = await resolve(hostname);
    if (!Array.isArray(addresses) || addresses.length === 0 || addresses.length > 32)
        throw new Error('web tutorial DNS resolution is invalid');
    for (const entry of addresses) {
        if (!entry || !publicAddress(entry.address, entry.family))
            throw new Error('web tutorial URL resolves to a private or non-public address');
    }
    return addresses;
}
function sourceFor(url) {
    const readable = `${url.hostname}${url.pathname}`;
    if (readable.length <= 128)
        return readable;
    return `${readable.slice(0, 95)}#${createHash('sha256').update(url.href).digest('hex').slice(0, 16)}`;
}
async function readBoundedHtml(response, maxBytes, signal) {
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (!/^text\/html(?:\s*;|$)|^application\/xhtml\+xml(?:\s*;|$)/.test(contentType)) {
        throw new Error('web tutorial response content-type must be HTML');
    }
    const charset = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1]?.toLowerCase();
    if (charset !== undefined && charset !== 'utf-8' && charset !== 'utf8')
        throw new Error('web tutorial response charset must be UTF-8');
    const encoding = response.headers.get('content-encoding')?.toLowerCase() ?? null;
    if (encoding !== null && encoding !== 'identity')
        throw new Error('web tutorial response content-encoding is not supported');
    const declared = response.headers.get('content-length');
    if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
        throw new Error('web tutorial response exceeds the byte limit');
    }
    if (response.body === null)
        throw new Error('web tutorial response body is missing');
    const reader = response.body.getReader();
    const cancelReader = () => { void reader.cancel().catch(() => { }); };
    signal.addEventListener('abort', cancelReader, { once: true });
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            signal.throwIfAborted();
            const { done, value } = await reader.read();
            if (done)
                break;
            total += value.byteLength;
            if (total > maxBytes)
                throw new Error('web tutorial response exceeds the byte limit');
            chunks.push(value);
        }
    }
    finally {
        signal.removeEventListener('abort', cancelReader);
        reader.releaseLock();
    }
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), total));
    }
    catch {
        throw new Error('web tutorial response is not valid UTF-8');
    }
}
export async function loadWebTutorial(options) {
    const url = validatedUrl(options.url);
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
        throw new Error('web tutorial timeout must be an integer from 1 to 60000 ms');
    const maxBytes = options.maxBytes ?? MAX_HTML_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_RESPONSE_BYTES)
        throw new Error('web tutorial response byte limit is invalid');
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(() => {
            controller.abort(new Error('web tutorial request timeout'));
            reject(new Error('web tutorial request timeout'));
        }, timeoutMs);
    });
    try {
        return await Promise.race([(async () => {
                const hostname = url.hostname.replace(/^\[|\]$/g, '');
                const addresses = options.transport === undefined || options.resolve !== undefined
                    ? await resolveAddresses(hostname, options.resolve)
                    : [];
                controller.signal.throwIfAborted();
                let agent;
                const transport = options.transport ?? (async (input, init) => {
                    const pinned = addresses[0];
                    const lookup = (_host, lookupOptions, callback) => {
                        if (lookupOptions.all)
                            callback(null, addresses);
                        else
                            callback(null, pinned.address, pinned.family);
                    };
                    agent = new Agent({ connect: { lookup, autoSelectFamily: false }, maxResponseSize: maxBytes });
                    return await undiciFetch(input, {
                        method: 'GET',
                        dispatcher: agent,
                        redirect: 'error',
                        cache: 'no-store',
                        signal: init.signal ?? undefined,
                        headers: { accept: 'text/html,application/xhtml+xml', 'cache-control': 'no-store' },
                    });
                });
                let response;
                try {
                    response = await transport(url.href, {
                        method: 'GET', redirect: 'error', cache: 'no-store', signal: controller.signal,
                        headers: { accept: 'text/html,application/xhtml+xml', 'cache-control': 'no-store' },
                    });
                    if (response.status < 200 || response.status >= 300)
                        throw new Error(`web tutorial response status ${response.status}`);
                    const html = await readBoundedHtml(response, maxBytes, controller.signal);
                    controller.signal.throwIfAborted();
                    return parseWebTutorialHtml(html, { source: sourceFor(url) });
                }
                catch (error) {
                    try {
                        void response?.body?.cancel().catch(() => { });
                    }
                    catch { /* preserve the load failure */ }
                    throw error;
                }
                finally {
                    if (agent !== undefined)
                        void agent.close();
                }
            })(), timeout]);
    }
    finally {
        if (timer !== undefined)
            clearTimeout(timer);
    }
}
