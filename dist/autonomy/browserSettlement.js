import { isDeepStrictEqual } from 'node:util';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createSqliteDispatchWitness } from './browserSettlementSqlite.js';
import { parseStateDocument, projectSavedFields, stateDigest } from './stateDelta.js';
const lifetime = 15 * 60000;
const invalid = () => { throw new Error('Invalid settlement binding'); };
const mac = (key, parts) => createHmac('sha256', key)
    .update(JSON.stringify(['browser-settlement/v1', ...parts])).digest('hex');
const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export class SettlementDisagreement extends Error {
}
/** The public reference contains no operation number,
 * target, plaintext data or unkeyed hash of a low-entropy field. */
export function settlementBinding(binding) {
    const { journal, spec, plan, sourcePlan, file, target, fields, current, settleMs, limited } = binding;
    const ticket = spec.commit?.operation;
    const operation = typeof ticket === 'string' ? ticket : invalid();
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(operation) ||
        !Buffer.isBuffer(journal?.key) || journal.key.length !== 32 || typeof journal.read !== 'function')
        return invalid();
    const key = Buffer.from(journal.key);
    const read = journal.read;
    const injected = journal.witness;
    const db = journal.dispatchDb;
    if (db !== undefined && injected !== undefined)
        return invalid();
    const witness = db !== undefined ? createSqliteDispatchWitness(db) : injected;
    const authority = journal.authority;
    const authorityId = authority?.id;
    const corroborate = authority?.read;
    if (authority !== undefined && (!witness || typeof authorityId !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(authorityId) || typeof corroborate !== 'function' || corroborate === read))
        return invalid();
    const dispatch = witness?.dispatch;
    const claim = dispatch?.claim, lookup = dispatch?.lookup, replace = dispatch?.replace;
    const prior = journal.predecessor, priorPlan = prior?.plan, priorSource = prior?.sourcePlan;
    const predecessor = spec.replaces;
    if (predecessor !== undefined && (typeof predecessor !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(predecessor) ||
        predecessor === operation || !dispatch))
        return invalid();
    if (dispatch !== undefined && (typeof claim !== 'function' || typeof lookup !== 'function'))
        return invalid();
    const exists = witness?.exists;
    const exchange = witness?.compareAndSet;
    if (witness !== undefined && (typeof exchange !== 'function' || typeof exists !== 'function'))
        return invalid();
    const intact = () => binding.intact() && read === journal.read &&
        journal.authority === authority && authority?.id === authorityId && authority?.read === corroborate &&
        witness?.dispatch === dispatch && dispatch?.claim === claim && dispatch?.lookup === lookup && dispatch?.replace === replace &&
        journal.predecessor === prior && prior?.plan === priorPlan && prior?.sourcePlan === priorSource &&
        journal.dispatchDb === db && journal.witness === injected && witness?.exists === exists && witness?.compareAndSet === exchange &&
        Buffer.isBuffer(journal.key) && journal.key.equals(key);
    const scope = mac(key, ['scope', plan, sourcePlan, file, target, fields, ...(authority ? ['authority', authorityId] : [])]);
    const seal = (doc) => mac(key, ['initial', scope, stateDigest(doc)]);
    const sign = (head) => mac(key, ['pending', scope, head]);
    const version = dispatch ? (authority ? '5' : '4') : authority ? '3' : witness ? '2' : '1';
    const witnessId = mac(key, ['operation', operation]);
    const mark = (seal, value) => mac(key, ['witness', scope, seal, value]);
    // Once an operation is attributed, only a documented reversal can supersede
    // a commit. Cancellation and reversal are distinct absorbing outcomes.
    const predecessors = {
        pending: ['pending'], observed: ['pending', 'observed'],
        confirmed: ['pending', 'observed', 'confirmed'],
        reversed: ['pending', 'observed', 'confirmed', 'reversed'],
        cancelled: ['pending', 'cancelled'],
    };
    const currentPlan = async (end) => intact() && await binding.planCurrent(end) && intact();
    async function remember(seal, stage, create, end) {
        if (!witness)
            return true;
        if (!await currentPlan(end))
            return invalid();
        if (performance.now() >= end)
            return invalid();
        const prior = predecessors[stage].map(value => mark(seal, value));
        if (dispatch)
            prior.push(mark(seal, 'claimed'));
        const allowed = create && !dispatch ? null : Object.freeze(prior);
        const ok = await limited(end, signal => exchange.call(witness, witnessId, allowed, mark(seal, stage), signal));
        if (typeof ok !== 'boolean' || !await currentPlan(end) || performance.now() >= end)
            return invalid();
        return ok;
    }
    // Record a complete observation before another read can fail. The row
    // constrains future histories. It never supplies a sample or a success.
    async function retain(seal, stage, end) {
        if (await remember(seal, stage, false, end))
            return true;
        // A racing reader may already have certified the same settlement.
        // Accept ONLY that existing mark without promoting or downgrading it.
        if (stage !== 'observed' || !witness || !await currentPlan(end))
            return false;
        const confirmed = mark(seal, 'confirmed');
        const ok = await limited(end, s => exchange.call(witness, witnessId, Object.freeze([confirmed]), confirmed, s));
        return ok === true && await currentPlan(end) && performance.now() < end;
    }
    function issue(initialSeal, stage) {
        if (!intact())
            return;
        const head = ({ pending: 'bs', observed: 'bu', confirmed: 'bc', claimed: 'bd' })[stage] + version + '.' + Date.now() + '.' + initialSeal;
        return head + '.' + sign(head);
    }
    async function inspect(end, onRead, id = operation) {
        if (!intact())
            return invalid();
        const doc = await limited(end, async (signal) => {
            const raw = await read.call(journal, id, signal);
            if (signal.aborted)
                return invalid();
            const parsed = parseStateDocument(raw);
            // Notice contradictions even when a synchronous adapter overran its budget.
            onRead?.(parsed);
            if (authority) {
                if (!intact() || signal.aborted)
                    return invalid();
                const independentlyRead = await corroborate.call(authority, id, signal);
                if (signal.aborted)
                    return invalid();
                // Two independently opened channels, one deadline. Canonical record
                // equality is intentionally strict, including array order.
                if (!isDeepStrictEqual(parsed, parseStateDocument(independentlyRead)))
                    throw new SettlementDisagreement();
            }
            return parsed;
        });
        if (!await currentPlan(end) || performance.now() >= end)
            return invalid();
        return doc;
    }
    // The submitted projection, not an arbitrary journal label, determines
    // which transition this operation could have made.
    function classify(doc, initialSeal, final) {
        if (Object.keys(doc).length !== 5 || doc.operation !== operation ||
            !['initial', 'candidate', 'current'].every(k => doc[k] !== null && typeof doc[k] === 'object' && !Array.isArray(doc[k])) ||
            !Array.isArray(doc.events) || !equal(initialSeal, seal(doc.initial)) ||
            final.compare(JSON.stringify(doc.candidate)) !== 'pending')
            return 'conflict';
        const history = JSON.stringify(doc.events);
        const state = history === '["accepted"]' ? 'pending' :
            history === '["accepted","settled"]' ? 'confirmed' :
                history === '["accepted","cancelled"]' ? 'cancelled' :
                    history === '["accepted","settled","reversed"]' ? 'reversed' : undefined;
        if (!state)
            return 'conflict';
        const expected = state === 'confirmed' ? 'expected' : state === 'pending' ? 'pending' : 'baseline';
        return final.compare(JSON.stringify(doc.current)) === expected ? state : 'conflict';
    }
    const empty = (doc) => Object.keys(doc).length === 2 && doc.operation === operation &&
        Array.isArray(doc.events) && !doc.events.length;
    const load = (end) => limited(end, s => lookup.call(dispatch, witnessId, s));
    // A terminal CAS precedes the last application sample. Another reader can
    // record a reversal during that sample, even if this reader saw stale data.
    // Require the same claim and stage at the end, without another write.
    async function recorded(reference, initialSeal, stage, end) {
        if (!reference || !intact())
            return invalid();
        const row = await load(end);
        const matches = row?.reference === reference && row.mark === mark(initialSeal, stage);
        if (!await currentPlan(end) || performance.now() >= end)
            return invalid();
        return matches;
    }
    function authentic(token, claimOnly) {
        return typeof token === 'string' && token.length === 147 && token[2] === version &&
            (token[1] === 'd') === claimOnly && /^b[scud][12345]\.[0-9]{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/.test(token) &&
            equal(token.slice(-64), sign(token.slice(0, -65)));
    }
    // An empty log is never evidence of permanent rejection. The application
    // must fence late writes and name exactly one successor, in the same
    // transaction as reserving its record. The evidence DB arbitrates writers.
    async function link(raw, end) {
        if (predecessor === undefined)
            return;
        if (typeof predecessor !== 'string')
            return invalid();
        if (!prior || !dispatch || typeof replace !== 'function' || typeof priorPlan !== 'string' ||
            (file ? typeof priorSource !== 'string' : priorSource !== undefined && priorSource !== priorPlan))
            return invalid();
        const old = parseStateDocument(priorPlan);
        const oldSource = priorSource ?? priorPlan;
        const { stateFile, ...decl } = old;
        if (file && !isDeepStrictEqual(decl, parseStateDocument(oldSource)))
            return invalid();
        const { replaces: _parent, ...base } = old;
        const { replaces: _child, ...next } = spec;
        const commit = base.commit;
        const revision = base.revision;
        if (commit?.operation !== predecessor || !revision ||
            !isDeepStrictEqual({ ...base, commit: { ...commit, operation },
                revision: { ...revision, value: next.revision.value } }, next))
            return invalid();
        const scope0 = mac(key, ['scope', priorPlan, oldSource, file, target, fields, ...(authority ? ['authority', authorityId] : [])]);
        const id = mac(key, ['operation', predecessor]);
        const row = await limited(end, s => lookup.call(dispatch, id, s));
        if (!row || !intact())
            return invalid();
        const { reference, mark: previous } = row;
        if (typeof reference !== 'string' || reference.length !== 147 || !/^bd[45]\.\d{13}\.[0-9a-f]{64}\.[0-9a-f]{64}$/.test(reference) ||
            reference[2] !== version || !equal(reference.slice(-64), mac(key, ['pending', scope0, reference.slice(0, -65)])))
            return invalid();
        const [, stamp, initialSeal] = reference.split('.');
        const fresh = () => Date.now() >= Number(stamp) && Date.now() - Number(stamp) <= lifetime;
        if (!fresh())
            return invalid();
        const proof = await inspect(end, undefined, predecessor);
        const cancelled = isDeepStrictEqual(proof.events, ['accepted', 'cancelled', 'retired']);
        if (proof.operation !== predecessor || proof.successor !== operation ||
            !isDeepStrictEqual(Object.keys(proof).sort(), ['operation', 'events', 'initial', 'checkpoint', 'successor', ...(cancelled ? ['candidate'] : [])].sort()) ||
            !cancelled && !isDeepStrictEqual(proof.events, ['retired']))
            return invalid();
        const doc = parseStateDocument(JSON.stringify(proof.initial));
        if (!equal(initialSeal, mac(key, ['initial', scope0, stateDigest(doc)])))
            return invalid();
        const original = projectSavedFields(JSON.stringify(doc), old, fields);
        const final = original.steps.at(-1);
        if (!original.replacementBaseline(raw, operation, proof.checkpoint) ||
            cancelled && (final.compare(JSON.stringify(proof.candidate)) !== 'pending' ||
                final.compare(JSON.stringify(proof.checkpoint)) !== 'baseline'))
            return invalid();
        const allowed = cancelled ? ['claimed', 'pending', 'cancelled'] : ['claimed'];
        if (!allowed.some(s => previous === mac(key, ['witness', scope0, initialSeal, s])))
            return invalid();
        const retired = mac(key, ['retired', scope0, initialSeal, witnessId, scope, stateDigest(proof)]);
        const priorRow = Object.freeze({ id, mark: previous, reference, retired });
        return {
            fresh,
            async verify(stop, used) {
                if (!fresh() || !await currentPlan(stop))
                    return false;
                const latest = await limited(stop, s => lookup.call(dispatch, id, s));
                return latest?.reference === reference && latest.mark === (used ? retired : previous) &&
                    isDeepStrictEqual(proof, await inspect(stop, undefined, predecessor)) && fresh();
            },
            insert: (expected, ref, s) => replace.call(dispatch, priorRow, witnessId, expected, ref, s),
        };
    }
    function prepare(raw, final) {
        const initialSeal = seal(parseStateDocument(raw));
        let owned;
        let attempted = false;
        let retained;
        let linked;
        const live = () => intact() && (!linked || linked.fresh());
        // All edits (including autosaves) share this one claim. Never adopt a
        // stored claim as a new writer, even if the original issuer has died.
        async function beforeInput(end) {
            if (!dispatch)
                return true;
            const expected = mark(initialSeal, 'claimed');
            if (!owned) {
                if (attempted)
                    return false;
                attempted = true;
                if (!await currentPlan(end))
                    return false;
                const reference = issue(initialSeal, 'claimed');
                if (!reference || await limited(end, s => linked ? linked.insert(expected, reference, s) :
                    claim.call(dispatch, witnessId, expected, reference, s)) !== true)
                    return false;
                owned = reference;
            }
            if (!await currentPlan(end))
                return false;
            const row = await load(end);
            return !!row && row.reference === owned && row.mark === expected && await currentPlan(end);
        }
        return {
            intact: live, currentPlan,
            async bindPredecessor(before, end) {
                if (predecessor !== undefined)
                    linked = await link(before, end);
            },
            dispatchGuard: !!dispatch,
            replacement: predecessor !== undefined,
            claimed: () => !!owned,
            witnessed: !!witness, corroborated: !!authority,
            register: (stage, end) => !dispatch || !!owned ? remember(initialSeal, stage, true, end) : false,
            confirmed: (end) => recorded(owned, initialSeal, 'confirmed', end),
            reference: (stage) => issue(initialSeal, stage),
            async unused(end, forInput = false) {
                if (witness && !owned && (!intact() || await limited(end, s => exists.call(witness, witnessId, s)) !== false))
                    return false;
                if (predecessor !== undefined && (!linked || !await linked.verify(end, !!owned)))
                    return false;
                if (forInput && !await beforeInput(end))
                    return false;
                return empty(await inspect(end)) && (!linked || !forInput || await linked.verify(end, true));
            },
            async retainRollback(end, active) {
                if (!owned || !active())
                    return;
                const state = classify(await inspect(end), initialSeal, final);
                if ((state === 'cancelled' || state === 'reversed') && active() && !await retain(initialSeal, state, end))
                    throw new SettlementDisagreement();
            },
            async observe(end, onValue, agrees) {
                let stage;
                await inspect(end, doc => {
                    const state = classify(doc, initialSeal, final);
                    if (state === 'conflict')
                        return onValue('conflict');
                    stage = state === 'confirmed' ? 'observed' : state;
                    if (state === 'confirmed' || state === 'pending')
                        onValue(state === 'confirmed' ? 'expected' : 'pending');
                });
                if (!stage)
                    throw new SettlementDisagreement();
                const negative = stage === 'cancelled' || stage === 'reversed';
                // Only a pre-existing dispatch claim can be recovered without a
                // reference. Never create a row on a partial or vetoed observation.
                if (owned && retained !== stage && agrees(negative ? 'baseline' : stage === 'pending' ? 'pending' : 'expected')) {
                    if (!await retain(initialSeal, stage, end))
                        throw new SettlementDisagreement();
                    retained = stage;
                }
                if (negative)
                    onValue('conflict');
            },
        };
    }
    async function check(token, deadline, recover = false, wait = false) {
        let samples = 0;
        const result = (status, span) => ({
            status, read_only: true, samples, commit_verified: status === 'confirmed',
            ...(witness ? { history_guard: true } : {}),
            ...(wait ? { wait_requested: true } : {}),
            ...(recover ? { dispatch_recovery: true, input_verified: false } : {}),
            ...(authority ? { authority_bound: true } : {}),
            ...(span === undefined ? {} : { sample_span_ms: Math.floor(span) }),
        });
        if (wait && !recover)
            return result('invalid');
        let stored;
        if (recover) {
            if (token !== undefined || !dispatch || !intact())
                return result('invalid');
            try {
                const row = await load(deadline);
                if (!row || !await currentPlan(deadline))
                    return result('invalid');
                token = row.reference;
                stored = row.mark;
            }
            catch {
                return result('unavailable');
            }
        }
        if (!authentic(token, recover))
            return result('invalid');
        const [kind, stamp, initialSeal] = token.split('.');
        const provisional = kind[1] === 's' || recover;
        const initialClaim = mark(initialSeal, 'claimed');
        if (recover && stored !== initialClaim &&
            !Object.keys(predecessors).some(stage => stored === mark(initialSeal, stage)))
            return result('invalid');
        const expired = () => {
            const age = Date.now() - Number(stamp);
            return age < 0 || age > lifetime;
        };
        if (expired())
            return result('expired');
        // A signed follow-up has its own lifetime and stage. Pin its underlying
        // dispatch reference before sampling, just as recovery pins the host claim.
        let reference = recover ? token : undefined;
        if (dispatch && !recover) {
            if (!intact())
                return result('invalid');
            try {
                reference = (await load(deadline))?.reference;
                if (!await currentPlan(deadline) || performance.now() >= deadline)
                    return result('unavailable');
                if (expired())
                    return result('expired');
                if (!authentic(reference, true) || reference.split('.')[2] !== initialSeal)
                    return result('conflict');
            }
            catch {
                return result('unavailable');
            }
        }
        const stop = Math.min(deadline, performance.now() + 2000 + settleMs);
        // A later reversal is a valid extension, but invalidates this query's
        // stability window. Keep it even when the caller must query again.
        const keepReversal = async (live, final, end) => {
            if (witness && live.every(raw => final.compare(raw) === 'baseline') && !expired())
                await retain(initialSeal, 'reversed', end);
            return result('conflict');
        };
        const finish = async (stage, span) => {
            if (!witness)
                return result(stage, span);
            if (expired())
                return result('expired');
            if (!await remember(initialSeal, stage, false, deadline))
                return result('conflict');
            if (expired())
                return result('expired');
            if (!intact() || performance.now() >= deadline)
                return result('unavailable');
            if (stage !== 'pending') {
                // The evidence store can be slow. Never let a durable marker certify a
                // business snapshot that changed while the marker was being written.
                const live = await current(deadline);
                const doc = await inspect(deadline);
                samples++;
                const final = project.steps.at(-1);
                const expected = stage === 'confirmed' ? 'expected' : 'baseline';
                const latest = classify(doc, initialSeal, final);
                if (stage === 'confirmed' && latest === 'reversed')
                    return await keepReversal(live, final, deadline);
                if (latest !== stage || live.some(raw => final.compare(raw) !== expected))
                    return result('conflict');
                if (expired())
                    return result('expired');
                if (!intact() || performance.now() >= deadline)
                    return result('unavailable');
            }
            if (dispatch) {
                const matches = await recorded(reference, initialSeal, stage, deadline);
                if (expired())
                    return result('expired');
                if (!intact() || performance.now() >= deadline)
                    return result('unavailable');
                if (!matches)
                    return result('conflict');
            }
            return result(stage, span);
        };
        let project;
        let last, start = 0, matches = 0;
        let retained;
        let emptyDelay = 80;
        const advanced = new Set();
        try {
            while (performance.now() < stop) {
                if (!intact())
                    return result('invalid');
                if (expired())
                    return result('expired');
                const at = performance.now();
                const live = await current(stop);
                const doc = await inspect(stop);
                if (expired())
                    return result('expired');
                samples++;
                // Absence may mean that an accepted write is still in flight.
                // It cannot authorize another execution or erase a recorded event.
                if (recover && empty(doc)) {
                    if (last || stored !== initialClaim)
                        return result('conflict');
                    if (wait && stop - performance.now() > emptyDelay + 85) {
                        await new Promise(resolve => setTimeout(resolve, emptyDelay));
                        emptyDelay = Math.min(320, emptyDelay * 2);
                        continue;
                    }
                    // The claim might have advanced or been retired during the read.
                    const row = await load(deadline);
                    if (!await currentPlan(deadline) || performance.now() >= deadline)
                        return result('unavailable');
                    if (expired())
                        return result('expired');
                    return result(row?.reference === token && row.mark === initialClaim ? 'unobserved' : 'conflict');
                }
                if (!doc.initial || typeof doc.initial !== 'object' || Array.isArray(doc.initial) ||
                    !equal(initialSeal, seal(doc.initial)))
                    return result('conflict');
                project ??= projectSavedFields(JSON.stringify(doc.initial), spec, fields);
                const final = project.steps.at(-1);
                const state = classify(doc, initialSeal, final);
                if (last === 'confirmed' && state === 'reversed')
                    return await keepReversal(live, final, stop);
                if (state === 'conflict' || !provisional && state !== 'confirmed' && state !== 'reversed' ||
                    last && last !== 'pending' && last !== state)
                    return result('conflict');
                last = state;
                // A cancellation restores the pre-submit state (including any edits
                // already autosaved). A reversal also requires explicit journal proof.
                const expected = state === 'confirmed' ? 'expected' : state === 'pending' ? 'pending' : 'baseline';
                let agree = true;
                for (const [i, snapshot] of live.entries()) {
                    const actual = final.compare(snapshot);
                    if (actual === 'conflict')
                        return result('conflict');
                    if (actual === expected) {
                        if (actual !== 'pending')
                            advanced.add(i);
                    }
                    else {
                        if (!provisional || actual !== 'pending' || advanced.has(i))
                            return result('conflict');
                        agree = false;
                    }
                }
                // Record the first unanimous acceptance before waiting on an
                // asynchronous worker. A later read can advance this same row.
                if (recover && !wait && state === 'pending' && agree)
                    return await finish('pending');
                const prefix = state === 'confirmed' ? 'observed' : state;
                if (witness && agree && retained !== prefix) {
                    if (!await retain(initialSeal, prefix, stop))
                        return result('conflict');
                    if (expired())
                        return result('expired');
                    retained = prefix;
                }
                if (state !== 'pending' && agree) {
                    if (matches++ === 0)
                        start = performance.now();
                    if (matches >= 3 && at - start >= settleMs) {
                        if (expired())
                            return result('expired');
                        if (performance.now() >= stop)
                            return result('unavailable');
                        return await finish(state, at - start);
                    }
                }
                if (stop - performance.now() < 85)
                    break;
                await new Promise(resolve => setTimeout(resolve, 80));
            }
            return last === 'pending' ? await finish('pending') : result('unavailable');
        }
        catch (error) {
            return result(error instanceof SettlementDisagreement ? 'conflict' : 'unavailable');
        }
    }
    return { prepare, check };
}
