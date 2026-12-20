import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  checkBrowserChoiceSettlement as lookup, createExecute, GoalStateMachine, PilotStore,
  type BrowserChoiceSettlement, type PolicyAction, type WebBrowserChoicePort,
} from '../src/autonomy/index.ts';
import { bindBrowserChoiceSettlement as bind } from '../src/autonomy/browserChoiceSettlement.ts';
import type { Config } from '../src/config.ts';
import { approvalQueue } from '../src/approval.ts';
import { system } from '../src/system.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';

const sqlite = { skip: Number(process.versions.node.split('.')[0]) < 24 };
const signal = new AbortController().signal;
const region = { name: 'area', type: 'select' as const, value: 'B' };
const fields = [region, { ...region, type: 'radio' as const, checked: true },
  ...[true, false].map(checked => ({ ...region, type: 'checkbox' as const, checked }))];

async function fixture(t: TestContext, field = fields[0]) {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = mkdtempSync(join(tmpdir(), 'choice-ledger-'));
  const path = join(dir, 'claims.db');
  const db = new DatabaseSync(path), peer = new DatabaseSync(path);
  t.after(() => { peer.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const ids = { operation: randomUUID(), record: 'R001', account: 'user-1' };
  const ready = { ...ids, revision: 7, status: 'ready', effects: 0 };
  const pending = { ...ready, status: 'pending' };
  const committed = { ...ids, revision: 8, status: 'committed', effects: 1, field };
  const live = { raw: JSON.stringify(ready), onRead: () => {} };
  const source: BrowserChoiceSettlement = {
    dispatchDb: db, key: randomBytes(32),
    plan: { ...ids, revision: 7, ...field, label: 'Region', pageUrl: 'https://example.org/', targetId: 'Page-1' },
    async read(operation, abort) {
      assert.equal(operation, ids.operation);
      abort.throwIfAborted();
      const raw = live.raw;
      live.onRead();
      return raw;
    },
  };
  return { source, peer, live, ready, pending, committed };
}

for (const field of fields) {
  test('bind and reopen exact ' + JSON.stringify(field), sqlite, async t => {
    const { source, peer, live, pending, committed } = await fixture(t, field);
    const view = { ...source, dispatchDb: peer };
    peer.exec('PRAGMA query_only=ON');
    assert.equal((await lookup(view)).status, 'unavailable');
    assert.equal(peer.prepare('SELECT name FROM sqlite_schema').get(), undefined);
    const b = bind(source);
    await b.claim(signal);
    assert.equal((await lookup(view)).status, 'unobserved');
    live.raw = JSON.stringify(pending);
    assert.equal((await lookup(view)).status, 'pending');
    live.raw = JSON.stringify(committed);
    const before = peer.prepare('SELECT * FROM dsh_browser_dispatch_v1').get();
    assert.equal((await lookup(view)).status, 'confirmed');
    assert.deepEqual(peer.prepare('SELECT * FROM dsh_browser_dispatch_v1').get(), before);
    await b.confirm(signal);
    await b.verify(signal);
    assert.equal((await lookup(view)).status, 'confirmed');
    assert.equal((await lookup({ ...view, key: randomBytes(32) })).status, 'unavailable');
    assert.equal((await lookup({ ...view, plan: { ...source.plan, targetId: 'Other' } })).status, 'unavailable');
    live.raw = JSON.stringify(pending);
    assert.equal((await lookup(view)).status, 'conflict');
  });
}

test('one claim wins across connections even with a rotated key and a new target', sqlite, async t => {
  const { source, peer } = await fixture(t);
  const other = { ...source, dispatchDb: peer, key: randomBytes(32), plan: { ...source.plan, targetId: 'Page-2' } };
  const states = await Promise.allSettled([bind(source).claim(signal), bind(other).claim(signal)]);
  assert.deepEqual(states.map(s => s.status).sort(), ['fulfilled', 'rejected']);
  for (const s of [source, other]) await assert.rejects(bind(s).claim(signal));
});

test('reject divergent, ambiguous or malformed application projections', sqlite, async t => {
  const { source, live, committed } = await fixture(t);
  await bind(source).claim(signal);
  for (const delta of [
    { operation: randomUUID() }, { account: 'user-2' }, { record: 'R001 ' }, { revision: 7 }, { revision: 9 },
    { effects: 0 }, { effects: 2 }, { extra: true }, { status: 'pending' },
    ...[{ value: 'b' }, { name: 'AREA' }, { checked: false }, { type: 'radio' }]
      .map(change => ({ field: { ...region, ...change } })),
  ]) {
    live.raw = JSON.stringify({ ...committed, ...delta });
    assert.equal((await lookup(source)).status, 'conflict');
  }
  const raw = JSON.stringify(committed);
  for (const text of ['[', ' '.repeat(262144) + raw, raw.replace('{', '{"effects":2,'),
    raw.replace('"effects":1', '"effects":1.00000000000000001')]) {
    live.raw = text;
    assert.equal((await lookup(source)).status, 'unavailable');
  }
  live.raw = raw;
  live.onRead = () => { live.raw = '{}'; };
  assert.equal((await lookup(source)).status, 'conflict');
});

test('no claim for a prior commit, invalid plan or an invalid evidence budget', sqlite, async t => {
  const { source, live, committed } = await fixture(t);
  for (const waitMs of [0, 1.1, Infinity, 30_001]) assert.throws(() => bind({ ...source, waitMs }));
  for (const delta of [{ operation: 'short' }, { revision: Number.MAX_SAFE_INTEGER }, { checked: true },
    { type: 'radio' as const, checked: false }, { pageUrl: 'https://user@example.org/' }]) {
    assert.throws(() => bind({ ...source, plan: { ...source.plan, ...delta } }));
  }
  live.raw = JSON.stringify(committed);
  await assert.rejects(bind(source).claim(signal));
  assert.equal((await lookup(source)).status, 'unavailable');
});

test('pending cannot revert to ready, and partial confirmation cannot survive a changed mark', sqlite, async t => {
  const { source, peer, live, pending, ready, committed } = await fixture(t);
  const b = bind(source);
  await b.claim(signal);
  live.raw = JSON.stringify(pending);
  live.onRead = () => { live.raw = JSON.stringify(ready); };
  await assert.rejects(b.confirm(AbortSignal.timeout(2000)), /settlement unavailable/);
  live.raw = JSON.stringify(committed);
  let samples = 0;
  live.onRead = () => {
    if (++samples === 2) peer.prepare('UPDATE dsh_browser_dispatch_v1 SET mark=?').run('0'.repeat(64));
  };
  await assert.rejects(b.confirm(signal));
  assert.equal(samples, 2);
  assert.equal((await lookup(source)).status, 'unavailable');
});

test('SQLite BUSY during commit retries the observation alone, including on a read-only connection', sqlite, async t => {
  const { source, peer, live, committed } = await fixture(t);
  const { DatabaseSync } = await import('node:sqlite');
  const path = join(source.dispatchDb.location('main')!, '..', 'app.db');
  const app = new DatabaseSync(path);
  app.exec('CREATE TABLE snapshots(data TEXT)');
  app.prepare('INSERT INTO snapshots VALUES(?)').run(JSON.stringify(committed));
  const reader = new DatabaseSync(path, { readOnly: true });
  const get = reader.prepare('SELECT data FROM snapshots');
  let busy = 0, unlocked = 0;
  const s = { ...source, async read() {
    if (!live.raw) {
      try { return get.get()!.data as string; }
      catch (err) {
        busy++;
        // Release from the writer only after the read encountered the lock.
        queueMicrotask(() => { app.exec('COMMIT'); unlocked++; });
        throw err;
      }
    }
    return live.raw;
  } };
  try {
    const b = bind(s);
    await b.claim(signal);
    live.raw = '';
    app.exec('BEGIN EXCLUSIVE');
    await b.confirm(AbortSignal.timeout(2_000));
    app.exec('BEGIN EXCLUSIVE');
    assert.equal((await lookup({ ...s, dispatchDb: peer })).status, 'confirmed');
    assert.equal(busy, 2);
    assert.equal(unlocked, busy);
    assert.equal(peer.prepare('SELECT count(*) AS n FROM dsh_browser_dispatch_v1').get()?.n, 1);
  } finally { reader.close(); app.close(); }
});

test('read retries stop on a real response, a different SQLite error, cancellation or the backoff limit', sqlite, async t => {
  const { source, committed } = await fixture(t);
  await bind(source).claim(signal);
  const busy = () => Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR', errcode: 5 });
  for (const mode of ['conflict', 'locked', 'generic', 'permanent'] as const) {
    let calls = 0;
    const status = await lookup({ ...source, async read() {
      calls++;
      if (mode === 'permanent' || calls === 1) throw busy();
      if (calls > 2) return JSON.stringify(committed);
      if (mode === 'locked') throw Object.assign(busy(), { errcode: 6 });
      if (mode === 'generic') throw new Error('database is locked');
      return JSON.stringify({ ...committed, effects: 2 });
    } });
    assert.equal(status.status, mode === 'conflict' ? 'conflict' : 'unavailable');
    assert.equal(calls, mode === 'permanent' ? 7 : 2);
  }
  let calls = 0;
  const ac = new AbortController();
  const b = bind({ ...source, async read() {
    calls++;
    queueMicrotask(() => ac.abort());
    throw busy();
  } });
  await assert.rejects(b.claim(ac.signal));
  assert.equal(calls, 1);
});

for (const mode of ['sync-throw', 'async-reject', 'hang', 'dropped', 'early', 'after-read'] as const) {
  test('a commit notification is optional and can only wake a fresh read (' + mode + ')', sqlite, async t => {
    const { source, live, committed, pending } = await fixture(t);
    let hints = 0, reads = 0, releases = 0;
    let late = () => {};
    const s: BrowserChoiceSettlement = { ...source, onCommit(id, notify, lifetime) {
      assert.equal(id, source.plan.operation);
      hints++;
      late = notify;
      lifetime.addEventListener('abort', () => { releases++; }, { once: true });
      if (mode === 'sync-throw') throw new Error('not available');
      if (mode === 'async-reject') return Promise.reject(new Error('registration failed'));
      if (mode === 'hang') return new Promise<void>(() => {});
      if (mode === 'early') for (let i = 0; i < 500; i++) notify();
    } };
    const b = bind(s);
    await b.claim(signal);
    assert.equal(hints, 0);
    live.raw = JSON.stringify(pending);
    live.onRead = () => {
      assert.equal(hints, 1);
      if (++reads !== 1) return;
      if (mode === 'after-read') {
        setImmediate(() => { live.raw = JSON.stringify(committed); late(); });
      } else live.raw = JSON.stringify(committed);
    };
    await b.confirm(AbortSignal.timeout(2000));
    assert.equal(hints, 1);
    assert.equal(releases, 1);
    assert.equal(reads, 3);
    assert.equal((await lookup(s)).status, 'confirmed');
    late();
    assert.equal(hints, 1);
    assert.equal(reads, 5);
  });
}

test('notification storm cannot replace proof, hide a conflicting value, or restart a write', sqlite, async t => {
  const { source, live, pending, committed } = await fixture(t);
  let calls = 0, fired = 0, releases = 0;
  let trigger = () => {};
  const s: BrowserChoiceSettlement = { ...source, onCommit(_id, notify, lifetime) {
    trigger = () => { for (let i = 0; i < 1000; i++) { fired++; notify(); } };
    lifetime.addEventListener('abort', () => { releases++; }, { once: true });
  } };
  const b = bind(s);
  await b.claim(signal);
  live.raw = JSON.stringify(pending);
  live.onRead = () => {
    calls++;
    trigger();
    live.raw = JSON.stringify({ ...committed, effects: calls === 2 ? 2 : 1 });
    if (calls === 1) live.raw = JSON.stringify(pending);
  };
  await assert.rejects(b.confirm(AbortSignal.timeout(2_000)), /settlement unavailable/);
  assert.equal(calls, 3);
  assert.equal(fired, 3000);
  assert.equal(releases, 1);
  trigger();
  assert.equal(calls, 3);
  assert.equal(source.dispatchDb.prepare('SELECT count(*) AS n FROM dsh_browser_dispatch_v1').get()?.n, 1);
});

test('cancelling a parked confirmation closes the subscription and ignores future notifications', sqlite, async t => {
  const { source, live, pending } = await fixture(t);
  let reads = 0, releases = 0;
  let notify = () => {};
  const ac = new AbortController();
  const b = bind({ ...source, onCommit(_id, fire, lifetime) {
    notify = fire;
    lifetime.addEventListener('abort', () => { releases++; }, { once: true });
  } });
  await b.claim(signal);
  live.raw = JSON.stringify(pending);
  live.onRead = () => {
    reads++;
    queueMicrotask(() => { ac.abort(); notify(); });
  };
  await assert.rejects(b.confirm(ac.signal));
  notify();
  assert.equal(reads, 1);
  assert.equal(releases, 1);
});

test('deadline bounds a read that ignores cancellation, without unlocking the operation', sqlite, async t => {
  const { source } = await fixture(t);
  await bind(source).claim(signal);
  let issued: AbortSignal | undefined;
  const result = await lookup({ ...source, read: async (_, s) => {
    issued = s;
    return new Promise<string>(() => {});
  } }, 25);
  assert.equal(result.status, 'unavailable');
  assert.ok(issued?.aborted);
  await assert.rejects(bind(source).claim(signal));
});

const now = () => 100;
const spec = { goal: 'Select South', successCriteria: ['South'], maxSteps: 3 };
const target = { label: 'Region', bbox: { x0: 20, y0: 20, x1: 80, y1: 40 }, center: { x: 50, y: 30 } };
const action: PolicyAction = { kind: 'click', target, payload: { value: 'B' }, rationale: 'Choose region',
  expectedEffect: 'South', riskTier: 'benign', utility: 1 };
const receipt = { ...region, validityValid: true, ariaInvalid: false } as const;

test('a bound application action cannot fall back to pixels or a different tool', async t => {
  const pixels = t.mock.method(system, 'clickMouse', async () => {});
  let writes = 0;
  const execute = createExecute({ spec, now, sleep: async () => {}, webBrowserChoice: {
    checkChoiceSettlement: async () => ({ status: 'confirmed' }),
    setChoice: async () => { writes++; return receipt; },
  } });
  for (const a of [{ ...action, riskTier: 'destructive' as const }, { ...action, payload: undefined }, { ...action, payload: { filePath: 'x' } },
    { ...action, kind: 'type' as const, payload: { text: 'x' } }]) {
    assert.notEqual((await execute(a)).outcome, 'progress');
  }
  assert.equal(pixels.mock.callCount(), 0);
  assert.equal(writes, 0);
  assert.equal((await execute(action)).browserChoiceConfirmed, true);
  assert.equal((await execute(action)).browserChoiceConfirmed, undefined);
  assert.equal(writes, 1);
});

test('incompatible configuration refuses before reserving an operation', async () => {
  const store = new PilotStore('');
  const token = store.begin(spec, 100);
  const result = await runPilotLoop({
    toolName: 'autonomous_run', config: { dryRun: true } as Config, spec, store, token,
    goalMachine: new GoalStateMachine(spec, now),
    deps: { now, webBrowserChoice: {
      checkChoiceSettlement: async () => ({ status: 'confirmed' }),
      setChoice: async () => { throw new Error('unexpected write'); },
    } },
  });
  assert.equal(JSON.parse(result).status, 'FAILED');
  assert.equal(store.load(token)?.pendingPublication, undefined);
});

for (const mode of ['confirmed', 'conflict', 'exception', 'already-visible', 'no-match'] as const) {
  test('published choice needs a fresh write and a final application check (' + mode + ')', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'choice-pilot-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const trace = join(dir, 'runs.jsonl');
    const store = new PilotStore(trace);
    const token = store.begin(spec, 100);
    const config = {
      autonomyEnabled: true, autonomySpeculativeExecution: true, autonomyTracePath: trace,
      autonomyMaxSteps: 3, autonomyTimeBudgetSec: 30, autonomyAllowTiers: 'benign',
      autonomyForbiddenKeywords: '', autonomyVlmWhenUncertain: false, autonomyW1Exec: false,
      autonomyW1FrameGate: false, enableSelfModel: false, enableProphecy: false, enableEpistemicGate: false,
    } as Config;
    t.mock.method(system, 'getScreenSize', async () => ({ width: 800, height: 600 }));
    const pixels = t.mock.method(system, 'clickMouse', async () => {});
    const approvals = t.mock.method(approvalQueue, 'takeGranted', () => null);
    let writes = 0, checks = 0;
    const webBrowserChoice: WebBrowserChoicePort = {
      async setChoice() { writes++; return receipt; },
      async checkChoiceSettlement() {
        checks++;
        if (mode === 'exception') throw new Error('private detail');
        return { status: mode === 'conflict' ? 'conflict' : 'confirmed' };
      },
    };
    const visible = () => mode !== 'no-match' && (writes || mode === 'already-visible') ? 'South' : 'North';
    const decide = async () => {
      const next: PolicyAction = mode === 'already-visible' || writes
        ? { ...action, kind: 'declare', payload: undefined } : action;
      return { action: next, candidates: [next], uncertain: false, degraded: false };
    };
    const result = JSON.parse(await runPilotLoop({
      toolName: 'autonomous_run', config, spec, store, token, goalMachine: new GoalStateMachine(spec, now),
      deps: {
        now, sleep: async () => {}, capture: async () => Buffer.from([1]), groundVlm: async () => [],
        imageSize: async () => ({ width: 800, height: 600 }),
        readWords: async () => [{ ...target, label: visible(), confidence: 1 }],
        dhashOf: async () => 'aaaaaaaaaaaa0000', preDispatchFrameHash: async () => 'aaaaaaaaaaaa0000',
        criteriaRecheck: async () => visible(), webBrowserChoice, resumeGranted: async () => '',
        policy: { decide },
      },
    }));
    const encoded = JSON.stringify(result);
    assert.equal(pixels.mock.callCount(), 0);
    assert.equal(approvals.mock.callCount(), 0);
    assert.equal(writes, mode === 'already-visible' ? 0 : 1, encoded);
    assert.equal(checks, mode === 'no-match' ? 0 : writes, encoded);
    assert.equal(result.status === 'SUCCESS', mode === 'confirmed', encoded);
    const saved = new PilotStore(trace);
    assert.equal(saved.load(token)?.applicationChoice, true);
    const ordinary = { now, webBrowserChoice: {
      setChoice: async () => { assert.fail('replayed a host-bound action'); },
    } };
    const resume = await createAutonomyResumeTool(config, ordinary).execute({ token });
    assert.equal(JSON.parse(String(resume)).status, 'FAILED');
    assert.doesNotMatch(String(resume), /resume_token/);
    const direct = await runPilotLoop({
      toolName: 'autonomy_resume', config, deps: ordinary, spec, store: saved, token, goalMachine: new GoalStateMachine(spec, now),
    });
    assert.equal(JSON.parse(direct).status, 'FAILED');
    assert.doesNotMatch(direct, /resume_token/);
    assert.doesNotMatch(encoded, /resume_token|private detail/);
    assert.equal(encoded.includes('"browser_choice_commit":"confirmed"'), mode === 'confirmed', encoded);
    if (mode === 'conflict' || mode === 'exception')
      assert.equal(new PilotStore(trace).load(token)?.browserFormCommit, 'unknown', encoded);
  });
}
