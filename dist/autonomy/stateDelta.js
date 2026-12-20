import { derive, validCalculation } from './browserDerive.js';
import { createHash } from 'node:crypto';
/** Exact JSON projections. Neither the content nor its digest is a public receipt. */
export const STATE_BYTES = 262144;
const own = (record, key) => Object.hasOwn(record, key);
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const scalar = (v) => v === null || typeof v === 'string' || typeof v === 'boolean' ||
    (typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0));
const invalid = () => { throw new Error('Invalid state document'); };
export function parseStateDocument(raw) {
    if (typeof raw !== 'string' || raw.length > STATE_BYTES || Buffer.byteLength(raw) > STATE_BYTES)
        return invalid();
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return invalid();
    }
    if (!object(parsed))
        return invalid();
    // JSON.parse normally collapses duplicate names and rounds numeric literals.
    // Count property separators outside strings in the validated source, then
    // consume exactly one for every surviving key (including escaped aliases).
    let quoted = false, properties = 0;
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (quoted && c === '\\') {
            i++;
            continue;
        }
        if (c === '"')
            quoted = !quoted;
        if (quoted)
            continue;
        if (c === ':')
            properties++;
        if (c === '.' || (c === 'E' || c === 'e') && /\d/.test(raw[i - 1]))
            return invalid();
    }
    let nodes = 0;
    const visit = (v, depth) => {
        if (++nodes > 16384 || depth > 32)
            invalid();
        if (object(v)) {
            for (const [name, value] of Object.entries(v)) {
                if (/[\uD800-\uDFFF]/u.test(name))
                    invalid();
                properties--;
                visit(value, depth + 1);
            }
        }
        else if (Array.isArray(v)) {
            for (const item of v)
                visit(item, depth + 1);
        }
        else if (!scalar(v) || typeof v === 'string' && /[\uD800-\uDFFF]/u.test(v))
            invalid();
    };
    visit(parsed, 0);
    if (properties !== 0)
        return invalid();
    return parsed;
}
export { digest as stateDigest };
function digest(doc) {
    const encode = (v) => {
        if (Array.isArray(v))
            return '[' + v.map(encode).join(',') + ']';
        if (object(v))
            return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + encode(v[k])).join(',') + '}';
        if (!scalar(v))
            return invalid();
        return JSON.stringify(v);
    };
    return createHash('sha256').update(encode(doc)).digest('hex');
}
function pointer(value) {
    if (typeof value !== 'string' || !value.startsWith('/') || value.length > 1024 ||
        /~(?![01])|[\p{Cc}\p{Cf}]/u.test(value))
        return invalid();
    const parts = value.slice(1).split('/').map(s => s.replace(/~1/g, '/').replace(/~0/g, '~'));
    if (parts.length > 32 || parts.some(k => !k || ['__proto__', 'constructor', 'prototype'].includes(k)))
        return invalid();
    return parts;
}
function member(parent, key) {
    if (Array.isArray(parent)) {
        if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= parent.length)
            return invalid();
        return parent;
    }
    if (!object(parent))
        return invalid();
    return parent;
}
/** A trusted projection contains both the original values and the destination.
 * Host pointers, target names and timing come only from the host declaration.
 * No page value can become a pointer, a new target, or a new step. */
export function projectTransfer(before, plan, observation) {
    const { copies, commit, timing } = plan;
    if (!Array.isArray(copies) || !Array.isArray(commit) || !commit.length ||
        !Array.isArray(observation) || !observation.length || observation.length > 8 ||
        observation.length !== copies.length || timing !== 'edit' && timing !== 'submit')
        return invalid();
    const doc = parseStateDocument(before);
    const paths = [];
    const reserve = (value, source = false) => {
        const path = pointer(value);
        for (const p of paths) {
            const length = Math.min(path.length, p.path.length);
            if (!path.slice(0, length).every((s, i) => s === p.path[i]))
                continue;
            if (!source || !p.source || path.length !== p.path.length)
                return invalid();
        }
        paths.push({ path, source });
        return path;
    };
    const lookup = (path) => {
        let current = doc;
        for (const key of path) {
            const parent = member(current, key);
            if (!own(parent, key))
                return invalid();
            current = parent[key];
        }
        return current;
    };
    const finish = [];
    const fields = Array.from(copies, (item, i) => {
        const seen = observation[i];
        if (!object(item) || Object.keys(item).length !== 4 ||
            !['key', 'field', 'from', 'to'].every(k => own(item, k)) || !seen ||
            typeof item.key !== 'string' || typeof item.field !== 'string' ||
            item.key !== seen.key || item.field !== seen.field || typeof seen.write !== 'boolean')
            return invalid();
        const source = lookup(reserve(item.from, true)), existing = lookup(reserve(item.to));
        let value = source;
        if (seen.calculation) {
            const { program, operands } = seen.calculation;
            if (!validCalculation(program) || !Array.isArray(operands) || observation.length !== 1 ||
                item.key !== (program.from === 'column' ? program.column : program.from))
                return invalid();
            const trusted = program.from === 'column' || program.from === 'shapes' ? source : [source];
            if (!Array.isArray(trusted) || trusted.length !== operands.length ||
                !trusted.every((s, i) => typeof s === 'string' && operands[i] === s))
                return invalid();
            value = derive(program, trusted);
        }
        if (typeof value !== 'string' || !value || value.length > 128 || value !== seen.value ||
            existing !== (seen.write ? '' : value))
            return invalid();
        if (!seen.write)
            return [];
        const change = { pointer: item.to, before: '', after: value };
        if (timing === 'edit')
            return [change];
        finish.push(change);
        return [];
    });
    if (commit.length > 64)
        return invalid();
    for (const change of commit) {
        if (!object(change))
            return invalid();
        reserve(change.pointer);
        finish.push(change);
    }
    return projectSteps(before, [...fields, finish], observation.length + 1, true);
}
/** A host declares the record, version counter, field layout and publication
 * times. Only the parsed instruction supplies the desired values. All other
 * data, including order in unrelated arrays, remains under the original hash. */
export function projectSavedFields(before, plan, requested) {
    const { record, revision, fields } = plan;
    const pair = (binding) => {
        if (!object(binding) || Object.keys(binding).length !== 2 || !own(binding, 'pointer') || !own(binding, 'value'))
            return invalid();
        return binding;
    };
    const identity = pair(record), counter = pair(revision);
    if (!Array.isArray(fields) || !Array.isArray(requested) || !requested.length || requested.length > 8 ||
        fields.length !== requested.length || !(typeof identity.value === 'string' && identity.value.trim() ||
        typeof identity.value === 'number' && Number.isSafeInteger(identity.value)) ||
        typeof counter.value !== 'number' || !Number.isSafeInteger(counter.value) || counter.value < 0)
        return invalid();
    // All addresses are distinct, existing and non-overlapping. No append,
    // aliases, missing leaves, container replacement or page-defined keys.
    const paths = [];
    const reserve = (raw) => {
        const path = pointer(raw);
        if (paths.some(p => p.slice(0, Math.min(p.length, path.length)).every((s, i) => s === path[i])))
            return invalid();
        paths.push(path);
        return (doc) => {
            let parent = doc;
            for (const key of path.slice(0, -1)) {
                const container = member(parent, key);
                if (!own(container, key))
                    return invalid();
                parent = container[key];
            }
            const key = path[path.length - 1], container = member(parent, key);
            if (!own(container, key))
                return invalid();
            return { get: () => container[key], set: (value) => { container[key] = value; } };
        };
    };
    const id = reserve(identity.pointer), rev = reserve(counter.pointer);
    // A host can attest one server-issued operation. The opaque identifier
    // is never supplied to the page and cannot be learned from a status label.
    const ticket = plan.commit;
    const receipt = (() => {
        if (ticket === undefined)
            return;
        if (!object(ticket) || Object.keys(ticket).length !== 2 || !own(ticket, 'pointer') || !own(ticket, 'operation') ||
            typeof ticket.operation !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(ticket.operation))
            return invalid();
        return { locate: reserve(ticket.pointer), operation: ticket.operation };
    })();
    const doc = parseStateDocument(before);
    if (id(doc).get() !== identity.value || rev(doc).get() !== counter.value)
        return invalid();
    if (receipt) {
        const slot = receipt.locate(doc).get();
        if (!object(slot) || Object.keys(slot).length !== 2 || slot.operation !== receipt.operation || slot.phase !== 'reserved')
            return invalid();
    }
    const layouts = fields.map((item, i) => {
        const f = requested[i];
        if (!object(item) || Object.keys(item).length !== 4 ||
            !['label', 'kind', 'pointer', 'timing'].every(k => own(item, k)) ||
            item.label !== f.label || item.kind !== (f.kind ?? 'textbox') ||
            item.timing !== 'edit' && item.timing !== 'submit')
            return invalid();
        const locate = reserve(item.pointer);
        const set = f.kind === 'multiselect';
        if (set ? !Array.isArray(f.values) || !f.values.length || f.values.length > 8 ||
            f.values.some((v) => typeof v !== 'string' || !v || v.length > 128) || new Set(f.values).size !== f.values.length :
            typeof f.expected !== 'string' || !f.expected || f.expected.length > 128)
            return invalid();
        const target = set ? [...f.values].sort() : f.expected;
        const canonical = (value) => {
            if (!set) {
                if (typeof value !== 'string')
                    return invalid();
                return value;
            }
            if (!Array.isArray(value) || value.length > 8 || !value.every(v => typeof v === 'string' && v.length > 0 && v.length <= 128) ||
                new Set(value).size !== value.length)
                return invalid();
            return [...value].sort();
        };
        const existing = canonical(locate(doc).get());
        if (existing.length && JSON.stringify(existing) !== JSON.stringify(target))
            return invalid();
        return { locate, canonical, target, edit: item.timing === 'edit', write: !existing.length, set };
    });
    const fingerprint = (value) => {
        for (const { locate, canonical } of layouts) {
            const cell = locate(value);
            cell.set(canonical(cell.get()));
        }
        return digest(value);
    };
    let version = counter.value;
    let prior = fingerprint(doc);
    const steps = Array.from({ length: fields.length + 1 }, (_, index) => {
        const baseline = prior, final = index === fields.length;
        let changed = 0;
        for (const [i, field] of layouts.entries()) {
            if (!field.write || (field.edit ? index !== i : !final))
                continue;
            field.locate(doc).set(field.target);
            changed++;
        }
        // A submit must advance the trusted revision even for a prefilled form.
        if (changed || final) {
            if (!Number.isSafeInteger(++version))
                return invalid();
            rev(doc).set(version);
            changed++;
        }
        // A provisional candidate must already have the exact expected data
        // and revision. Only this slot may move from pending to committed.
        let pending;
        if (final && receipt) {
            const slot = receipt.locate(doc), operation = receipt.operation;
            slot.set({ operation, phase: 'pending' });
            pending = fingerprint(parseStateDocument(JSON.stringify(doc)));
            slot.set({ operation, phase: 'committed' });
            changed++;
        }
        const expected = fingerprint(parseStateDocument(JSON.stringify(doc)));
        prior = expected;
        return Object.freeze({ fields: changed, compare(raw) {
                const parsed = parseStateDocument(raw);
                let live;
                try {
                    live = fingerprint(parsed);
                }
                catch {
                    return 'conflict';
                }
                return live === baseline ? 'baseline' : live === pending ? 'pending' : live === expected ? 'expected' : 'conflict';
            } });
    });
    // A successor must start from a real pre-submit checkpoint. Compare the
    // entire record, translating only the reserved operation at its bound path.
    const replacementBaseline = (raw, successor, prior) => {
        if (!receipt || successor === receipt.operation)
            return false;
        const value = parseStateDocument(raw);
        const cell = receipt.locate(value);
        const current = cell.get();
        if (!object(current) || Object.keys(current).length !== 2 || current.operation !== successor || current.phase !== 'reserved')
            return false;
        cell.set({ operation: receipt.operation, phase: 'reserved' });
        const changed = JSON.stringify(value);
        const snapshot = JSON.stringify(prior);
        return steps.some(p => p.compare(changed) === 'baseline' && p.compare(snapshot) === 'baseline');
    };
    return { steps: Object.freeze(steps), writes: layouts.map(f => f.write), receipt: !!receipt, replacementBaseline,
        sets: layouts.filter(f => f.set).length, autosaves: layouts.filter(f => f.edit && f.write).length };
}
/** Apply a set of non-overlapping scalar edits to a private parsed copy.
 * A before-only key must be removed, an after-only key must be new.
 * Equal values bind identity or revision without authorizing a change. */
function compileChange(before, changes) {
    const doc = parseStateDocument(before);
    const baseline = digest(doc);
    if (!Array.isArray(changes) || !changes.length || changes.length > 64)
        return invalid();
    const paths = [];
    let fields = 0;
    for (const edit of changes) {
        if (!object(edit) || Object.keys(edit).some(k => !['pointer', 'before', 'after'].includes(k)))
            return invalid();
        const parts = pointer(edit.pointer);
        if (paths.some(p => p.slice(0, Math.min(p.length, parts.length)).every((s, i) => s === parts[i])))
            return invalid();
        paths.push(parts);
        const hasBefore = own(edit, 'before'), hasAfter = own(edit, 'after');
        if (!hasBefore && !hasAfter || hasBefore && !scalar(edit.before) || hasAfter && !scalar(edit.after))
            return invalid();
        let parent = doc;
        for (const k of parts.slice(0, -1)) {
            const at = member(parent, k);
            if (!own(at, k))
                return invalid();
            parent = at[k];
        }
        const key = parts[parts.length - 1];
        const at = member(parent, key);
        if (Array.isArray(parent) && (!hasBefore || !hasAfter))
            return invalid();
        if (own(at, key) !== hasBefore || hasBefore && at[key] !== edit.before)
            return invalid();
        if (hasBefore && hasAfter && edit.before === edit.after)
            continue;
        if (hasAfter)
            at[key] = edit.after;
        else
            delete at[key];
        fields++;
    }
    const expected = digest(doc);
    if (!fields || baseline === expected || Buffer.byteLength(JSON.stringify(doc)) > STATE_BYTES)
        return invalid();
    // Reject additions that would exceed the same input limits on read-back.
    parseStateDocument(JSON.stringify(doc));
    return { next: JSON.stringify(doc), baseline, expected, projection: Object.freeze({
            fields,
            compare(raw) {
                const live = digest(parseStateDocument(raw));
                return live === baseline ? 'baseline' : live === expected ? 'expected' : 'conflict';
            },
        }) };
}
export function projectState(before, changes) {
    return compileChange(before, changes).projection;
}
/** Compile the ENTIRE plan before input. Empty intermediate edits are explicit
 * preservation requirements. No previously accepted snapshot can stand in for
 * a new transition, even if the same business field is edited twice. */
export function projectSteps(before, steps, count, textForm = false, review = false) {
    if (!Number.isInteger(count) || !Array.isArray(steps) || steps.length !== count ||
        count < 2 || count > (textForm ? 9 : 8))
        return invalid();
    const seen = new Set();
    let current = before;
    let total = 0;
    const plan = steps.map((changes, i) => {
        if (!Array.isArray(changes) || (total += changes.length) > 128)
            return invalid();
        // A final read-only review can only attest preservation. Any
        // autosaves must have been verified on the corresponding edit.
        if (i === steps.length - 1 && (changes.length === 0) !== review)
            return invalid();
        if (!changes.length) {
            const unchanged = digest(parseStateDocument(current));
            return Object.freeze({ fields: 0, compare(raw) {
                    return digest(parseStateDocument(raw)) === unchanged ? 'baseline' : 'conflict';
                } });
        }
        const step = compileChange(current, changes);
        seen.add(step.baseline);
        if (seen.has(step.expected))
            return invalid();
        seen.add(step.expected);
        current = step.next;
        return step.projection;
    });
    return Object.freeze(plan);
}
