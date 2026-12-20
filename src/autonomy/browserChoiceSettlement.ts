import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { createSqliteDispatchWitness } from './browserSettlementSqlite';
import { parseStateDocument, stateDigest } from './stateDelta';
import type { WebBrowserChoice, WebBrowserChoiceType } from './webBrowser';

export interface BrowserChoicePlan extends WebBrowserChoice {
  /** A fresh application-issued identifier, present on the original control. */
  operation: string;
  account: string;
  record: string;
  revision: number;
  pageUrl: string;
  targetId: string;
  name: string;
  type: WebBrowserChoiceType;
}

/** Host-only. The application must reserve this operation for the specified
 * intent and commit its unique effect and projection in the same transaction.
 * read must not depend on the DOM, the dispatch database, or model output. */
export interface BrowserChoiceSettlement {
  plan: Readonly<BrowserChoicePlan>;
  key: Buffer;
  dispatchDb: DatabaseSync;
  /** Maximum time for post-dispatch evidence, within the driver deadline. Default 500 ms. */
  waitMs?: number;
  read(operation: string, signal: AbortSignal): Promise<string>;
  /** Optional, host-only, nonblocking. A hint can wake one read. Release
   * listeners on abort. Neither notification payload nor delivery is trusted. */
  onCommit?(operation: string, notify: () => void, lifetime: AbortSignal): void | Promise<void>;
}

type Status = 'confirmed' | 'pending' | 'unobserved' | 'conflict' | 'unavailable';
const fail = (): never => { throw new Error('Choice settlement unavailable'); };
const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length <= max && !!v.trim() && !/[\p{Cc}\p{Cs}]/u.test(v);

/** A hint may race a query. Remember it until we can read again. No hint
 * carries state, effects or permission to dispatch. */
function subscribe(source: BrowserChoiceSettlement, operation: string, signal: AbortSignal) {
  const listen = source.onCommit;
  if (typeof listen !== 'function') return;
  signal.throwIfAborted();
  const wake = new AbortController();
  const stop = new AbortController();
  const lifetime = AbortSignal.any([signal, stop.signal]);
  const interrupt = AbortSignal.any([signal, wake.signal]);
  const close = () => stop.abort();
  const notify = () => {
    if (!lifetime.aborted) wake.abort();
  };
  try {
    // Do not await registration. Slow or unavailable subscriptions cannot
    // hold up the initial read or the polling fallback.
    void Promise.resolve(listen.call(source, operation, notify, lifetime)).catch(close);
  } catch { close(); }
  const earlier = async (ms: number): Promise<boolean> => {
    try {
      await wait(ms, undefined, { signal: interrupt });
      return false;
    } catch (error) {
      signal.throwIfAborted();
      if (!wake.signal.aborted) throw error;
      return true;
    }
  };
  return { earlier, close };
}

function bind(source: BrowserChoiceSettlement, readOnly: boolean) {
  const { dispatchDb, read, plan: original } = source;
  if (typeof read !== 'function' || !Buffer.isBuffer(source.key) || source.key.length !== 32) return fail();
  const waitMs = source.waitMs ?? 500;
  if (!Number.isSafeInteger(waitMs) || waitMs < 1 || waitMs > 30_000) return fail();
  const key = Buffer.from(source.key);
  const plan = Object.freeze({ ...original });
  const { operation, account, record, revision, pageUrl, targetId, label, type, name, value, checked } = plan;
  if (!text(operation, 128) || !/^[a-zA-Z0-9_-]{16,128}$/.test(operation) ||
      !text(account, 256) || !text(record, 256) || !text(label, 512) || !text(name, 512) ||
      !text(targetId, 128) || !/^[a-zA-Z0-9-]+$/.test(targetId) || !text(pageUrl, 4096) ||
      !Number.isSafeInteger(revision) || revision < 0 || Object.is(revision, -0) ||
      !Number.isSafeInteger(revision + 1) || !text(value, 500) ||
      (type === 'select' ? Object.hasOwn(plan,'checked') :
        type === 'radio' ? checked !== true : type !== 'checkbox' || typeof checked !== 'boolean')) return fail();
  const url = new URL(pageUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href !== pageUrl) return fail();
  const binding = { operation, account, record, revision, pageUrl, targetId, label, name, type, value,
    ...(type === 'select' ? {} : { checked }) };
  if (!isDeepStrictEqual(binding, plan)) return fail();
  const intact = (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (read !== source.read || dispatchDb !== source.dispatchDb || original !== source.plan ||
        !isDeepStrictEqual(original, plan) || !key.equals(source.key)) fail();
  };
  const mac = (...parts: string[]) => createHmac('sha256', key)
    .update(JSON.stringify(['choice-settlement/v1', ...parts])).digest('hex');
  // The operation is an opaque, high-entropy application ID. A signing key
  // rotation must invalidate old proof without creating a second claim slot.
  const id = createHash('sha256').update('choice-operation/v1\0').update(operation).digest('hex');
  const scope = mac('scope', stateDigest(binding));
  const witness = createSqliteDispatchWitness(dispatchDb, readOnly);
  const entries = witness.dispatch!;
  // Reuse the existing opaque envelope. The MAC domain separates choice
  // operations from saved-field submissions, even when sharing a database.
  const reference = (time: string, nonce: string) =>
    'bd4.' + time + '.' + nonce + '.' + mac('intent', scope, time, nonce);
  const row = async (signal: AbortSignal) => {
    intact(signal);
    const r = await entries.lookup(id, signal);
    intact(signal);
    if (!r) return null;
    const [, time, nonce] = r.reference.split('.');
    if (r.reference !== reference(time, nonce)) return fail();
    if (r.mark === mac('claimed', r.reference)) return { reference: r.reference, confirmed: false };
    if (r.mark === mac('confirmed', r.reference)) return { reference: r.reference, confirmed: true };
    return fail();
  };
  const ready = { operation, account, record, revision, status: 'ready', effects: 0 };
  const pending = { ...ready, status: 'pending' };
  const committed = { ...ready, revision: revision + 1, status: 'committed', effects: 1,
    field: { name, type, value, ...(type === 'select' ? {} : { checked }) } };
  // A read-only SQLite connection can briefly see SQLITE_BUSY while the
  // application commits. Only retry that observation, never the claim,
  // dispatch, CAS or a successfully returned (possibly conflicting) value.
  const observe = async (signal: AbortSignal): Promise<string> => {
    for (let delay = 2; ; delay *= 2) {
      intact(signal);
      try {
        return await read.call(source, operation, signal);
      } catch (error) {
        const e = error as { code?: unknown; errcode?: unknown };
        if (delay > 64 || !(error instanceof Error) ||
            e.code !== 'ERR_SQLITE_ERROR' || e.errcode !== 5) throw error;
        await wait(delay, undefined, { signal });
      }
    }
  };
  const sample = async (signal: AbortSignal): Promise<Status> => {
    const raw = await observe(signal);
    intact(signal);
    const state = parseStateDocument(raw);
    return isDeepStrictEqual(state, committed) ? 'confirmed' :
      isDeepStrictEqual(state, pending) ? 'pending' : isDeepStrictEqual(state, ready) ? 'unobserved' : 'conflict';
  };
  let owned: string | undefined;
  const verifyClaim = async (signal: AbortSignal, confirmed: boolean) => {
    const live = await row(signal);
    if (!live || live.reference !== owned || live.confirmed !== confirmed) return fail();
  };
  const claim = async (signal: AbortSignal) => {
    if (readOnly || owned || await sample(signal) !== 'unobserved') return fail();
    const ref = reference(String(Date.now()), randomBytes(32).toString('hex'));
    if (!await entries.claim(id, mac('claimed', ref), ref, signal)) return fail();
    const after = await sample(signal);
    const live = await row(signal);
    if (after !== 'unobserved' || live?.reference !== ref || live.confirmed) return fail();
    owned = ref;
  };
  const confirm = async (signal: AbortSignal) => {
    const ref = owned;
    if (readOnly || !ref) return fail();
    let delay = 8, accepted = false;
    const poll = async () => {
      const status = await sample(signal);
      if (status === 'conflict' || accepted && status === 'unobserved') return fail();
      accepted ||= status === 'pending';
      return status === 'confirmed';
    };
    // Subscribe after dispatch and before the first read. If the transaction
    // already committed, that read is sufficient even if no signal arrives.
    let hint = subscribe(source, operation, signal);
    try {
      while (!await poll()) {
        if (!hint) {
          await wait(delay, undefined, { signal });
        } else {
          const due = performance.now() + delay;
          if (await hint.earlier(delay)) {
            hint.close();
            hint = undefined;
            if (await poll()) break;
            // An early or stale hint costs one extra observation at most.
            const remaining = due - performance.now();
            if (remaining > 0) await wait(Math.ceil(remaining), undefined, { signal });
          }
        }
        delay = Math.min(80, delay * 2);
      }
    } finally {
      hint?.close();
    }
    const live = await row(signal);
    if (live?.reference !== ref || live.confirmed ||
        !await witness.compareAndSet(id, [mac('claimed', ref)], mac('confirmed', ref), signal)) return fail();
    if (await sample(signal) !== 'confirmed') return fail();
    const last = await row(signal);
    if (last?.reference !== ref || !last.confirmed) return fail();
  };
  const inspect = async (signal: AbortSignal): Promise<Status> => {
    const before = await row(signal);
    if (!before) return 'unavailable';
    const status = await sample(signal);
    if (before.confirmed && status !== 'confirmed') return 'conflict';
    if (status === 'confirmed' && await sample(signal) !== status) return 'conflict';
    const after = await row(signal);
    return isDeepStrictEqual(before, after) ? status : 'conflict';
  };
  const verify = async (signal: AbortSignal) => {
    if (await sample(signal) !== 'confirmed') return fail();
    await verifyClaim(signal, true);
  };
  return { plan, waitMs, claim, confirm, inspect, intact, verify, verifyClaim };
}

export function bindBrowserChoiceSettlement(source: BrowserChoiceSettlement) {
  return bind(source, false);
}

/** No browser, task continuation or writes. Re-open the same host database
 * and pass the original plan after a process exit. Confirms application state
 * only, never the completion of the interrupted run. */
export async function checkBrowserChoiceSettlement(source: BrowserChoiceSettlement,
  timeoutMs = 1500): Promise<{ status: Status }> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) return { status: 'unavailable' };
  const deadline = performance.now() + timeoutMs;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expiry = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('Lookup expired')); }, timeoutMs);
    });
    const status = await Promise.race([bind(source, true).inspect(controller.signal), expiry]);
    return { status: performance.now() < deadline ? status : 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
