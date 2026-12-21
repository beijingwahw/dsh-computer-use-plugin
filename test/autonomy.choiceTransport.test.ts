import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserFormRefused, createWebBrowserDriver, type WebBrowserDriver, type WebBrowserDriverOptions }
  from '../src/autonomy/webBrowser.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import { type BrowserChoiceSettlement } from '../src/autonomy/browserChoiceSettlement.ts';

const sqlite = { skip: Number(process.versions.node.split('.')[0]) < 24 };
const choice = { label: 'Area', value: 'B' };
const receipt = { name: 'area', type: 'select', value: 'B', validityValid: true, ariaInvalid: false };
const uncertain = (error: unknown) => error instanceof Error && !(error instanceof BrowserFormRefused);

// The production settlement path deliberately uses the native global CDP
// transport. Keep each fixture's globals isolated until all of its drivers are
// closed, because settlement may open a second writer socket after discovery.
let nativeTransportTail = Promise.resolve();
async function acquireNativeTransport(): Promise<() => void> {
  const prior = nativeTransportTail;
  let release!: () => void;
  nativeTransportTail = new Promise(resolve => { release = resolve; });
  await prior;
  return release;
}

// Keep both real CDP transport state machines and the durable claim. Mock only
// the loopback endpoints and application. Drive faults by events, not read counts.
async function fixture(t: TestContext) {
  const { DatabaseSync } = await import('node:sqlite');
  const releaseNativeTransport = await acquireNativeTransport();
  const dir = mkdtempSync(join(tmpdir(), 'dsh-choice-transport-'));
  const path = join(dir, 'dispatch.sqlite');
  const db = new DatabaseSync(path);
  const peer = new DatabaseSync(path);
  const drivers: WebBrowserDriver[] = [];
  const originalFetch = globalThis.fetch, originalSocket = globalThis.WebSocket;
  t.after(async () => {
    try {
      await Promise.all(drivers.map(d => d.close()));
      globalThis.fetch = originalFetch;
      if (originalSocket === undefined) delete (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
      else globalThis.WebSocket = originalSocket;
      peer.close();
      db.close();
      rmSync(dir, { recursive: true, force: true });
    } finally {
      releaseNativeTransport();
    }
  });
  const targetId = randomUUID(), pageUrl = 'http://localhost/form';
  const key = randomBytes(32), operation = randomUUID();
  const state = {
    writes: 0, attempts: 0, reads: 0, connections: 0, writer: 0, reader: 0,
    reply: 'ack' as 'ack' | 'refused' | 'lost',
    loader: 'original',
    dom: receipt as unknown,
    onFrame: () => {},
    onReadback: () => {},
    afterInput: (committed: string): string => committed,
  };
  const source: BrowserChoiceSettlement = {
    key, dispatchDb: db,
    plan: { operation, targetId, pageUrl, account: 'account', record: 'record', revision: 1,
      ...choice, type: 'select', name: 'area' },
    async read(id) {
      const base = { operation: id, account: 'account', record: 'record' };
      if (!state.writes) return JSON.stringify({ ...base, revision: 1, status: 'ready', effects: 0 });
      return state.afterInput(JSON.stringify({ ...base, revision: 2, status: 'committed', effects: 1,
        field: { name: 'area', type: 'select', value: 'B' } }));
    },
  };
  // Full-suite coverage can briefly starve the event loop while other workers
  // compile instrumented modules. Keep the transport behavior bounded without
  // turning that scheduler contention into a false delivery failure.
  const options: WebBrowserDriverOptions = {
    endpoint: 'http://127.0.0.1:9222', targetId, expectedPageUrl: pageUrl, choiceSettlement: source, timeoutMs: 10_000,
  };
  const targets = [targetId];
  globalThis.fetch = async () => new Response(JSON.stringify(targets.map(id => ({
    type: 'page', id, webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/' + id,
  }))));
  class Socket {
    readyState = 1;
    id = ++state.connections;
    frameId: string;
    listeners = new Map<string, (event?: { data: string }) => void>();
    constructor(url: string) {
      this.frameId = new URL(url).pathname.split('/').at(-1)!;
      queueMicrotask(() => this.listeners.get('open')?.());
    }
    addEventListener(type: string, listener: (event?: { data: string }) => void) { this.listeners.set(type, listener); }
    close() { this.readyState = 3; this.listeners.get('close')?.(); }
    send(message: string) {
      const { id, method, params } = JSON.parse(message);
      const respond = (result: unknown) => queueMicrotask(() =>
        this.listeners.get('message')?.({ data: JSON.stringify({ id, result }) }));
      const value = (v: unknown) => respond({ result: { value: v } });
      switch (method) {
        case 'Page.getFrameTree':
          state.onFrame();
          return respond({ frameTree: { frame: { id: this.frameId, loaderId: state.loader, url: pageUrl } } });
        case 'Page.createIsolatedWorld': return respond({ executionContextId: 11 });
        case 'Runtime.evaluate': return respond({ result: { objectId: 'control-' + this.id } });
        case 'Runtime.callFunctionOn': {
          const fn: string = params.functionDeclaration;
          if (fn.includes('this.once()')) {
            state.attempts++;
            state.writer = this.id;
            if (state.reply === 'refused') return value('refused');
            state.writes++;
            if (state.reply === 'lost') return;
            return value(true);
          }
          if (fn.includes('this.prepare()')) return value(true);
          if (fn.includes('this.read()')) {
            state.reads++;
            state.reader = this.id;
            state.onReadback();
            return value(state.dom);
          }
          if (fn.includes('this.revoke()')) return value(undefined);
          throw new Error('Unexpected renderer command');
        }
        case 'Runtime.releaseObjectGroup': return respond({});
        default: throw new Error('Unexpected CDP method ' + method);
      }
    }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  const open = async (opts = options) => {
    const driver = await createWebBrowserDriver(opts);
    drivers.push(driver);
    return driver;
  };
  const fresh = () => open({ ...options, choiceSettlement: {
    ...source, dispatchDb: peer, plan: { ...source.plan, operation: randomUUID() },
  } });
  const claims = () => peer.prepare('SELECT id FROM main.dsh_browser_dispatch_v1').all().length;
  return { state, options, targets, source, open, fresh, peer, claims };
}

for (const where of ['before', 'after'] as const) {
  test('a changed task during a slow application read cannot authorize input or progress (' + where + ')', sqlite, async t => {
    const { open, source, state } = await fixture(t);
    let goal = 'Select South';
    const read = source.read;
    source.read = async (...args) => {
      const result = await read.apply(source, args);
      if (where === 'before' || state.writes) goal = 'Do not select South';
      return result;
    };
    const execute = createExecute({
      spec: () => ({ goal, successCriteria: ['South'] }), now: Date.now, webBrowserChoice: await open(),
    });
    const out = await execute({ kind: 'click', target: { label: 'Area', center: { x: 2, y: 2 },
      bbox: { x0: 0, y0: 0, x1: 4, y1: 4 } }, payload: { value: 'B' }, riskTier: 'benign',
      utility: 1, expectedEffect: 'South', rationale: 'Set Area' });
    assert.equal(goal, 'Do not select South');
    assert.equal(state.writes, where === 'before' ? 0 : 1);
    assert.equal(out.browserChoiceConfirmed, undefined);
    assert.equal(out.browserFormCommit, where === 'before' ? undefined : 'unknown');
  });
}

test('a read-side BrowserFormRefused cannot undo a sent write or release the same target', sqlite, async t => {
  const { open, fresh, state, claims } = await fixture(t);
  state.afterInput = () => { throw new BrowserFormRefused('read failed after delivery'); };
  const driver = await open();
  await assert.rejects(driver.setChoice(choice), uncertain);
  assert.equal(state.writes, 1);
  await driver.close();
  const next = await fresh();
  await assert.rejects(next.setChoice(choice), /contact termination unconfirmed/i);
  assert.equal(state.attempts, 1);
  assert.equal(claims(), 1);
});

test('changing options.connect during discovery cannot replace the native observer', sqlite, async t => {
  const { open, options, state } = await fixture(t);
  let injected = 0;
  const pending = open();
  options.connect = async () => { injected++; throw new Error('unexpected transport'); };
  const driver = await pending;
  assert.equal(injected, 0);
  assert.equal(state.connections, 1);
  await assert.rejects(open(), /native browser connection/);
  assert.equal(injected, 0);
  await driver.close();
});

test('an explicit writer refusal releases the target for a different authorized operation', sqlite, async t => {
  const { open, fresh, state } = await fixture(t);
  const driver = await open();
  state.reply = 'refused';
  await assert.rejects(driver.setChoice(choice), BrowserFormRefused);
  assert.equal(state.attempts, 1);
  assert.equal(state.writes, 0);
  assert.equal(state.reads, 0);
  state.reply = 'ack';
  assert.deepEqual(await (await fresh()).setChoice(choice), receipt);
  assert.equal(state.writes, 1);
});

test('a lost reply can settle through a different socket and the independent application proof', sqlite, async t => {
  const { open, state, claims } = await fixture(t);
  state.reply = 'lost';
  const driver = await open();
  assert.equal((await driver.checkChoiceSettlement!()).status, 'unavailable');
  assert.equal(claims(), 0);
  assert.deepEqual(await driver.setChoice(choice), receipt);
  assert.ok(state.reader && state.writer && state.reader !== state.writer);
  await driver.close();
  assert.equal((await driver.checkChoiceSettlement!()).status, 'confirmed');
  assert.equal(state.writes, 1);
  assert.equal(claims(), 1);
});

for (const fault of ['no application proof', 'no DOM receipt', 'reader claims refusal', 'application reverted',
  'witness removed', 'document replaced']) {
  test('a writer acknowledgement alone is insufficient when evidence is invalid (' + fault + ')', sqlite, async t => {
    const { open, state, peer } = await fixture(t);
    if (fault === 'no application proof') state.afterInput = () => '{}';
    if (fault === 'no DOM receipt') state.dom = null;
    if (fault === 'reader claims refusal') state.dom = { error: 'untrusted refusal', beforeWrite: true };
    if (fault === 'application reverted') state.onReadback = () => { state.afterInput = () => '{}'; };
    if (fault === 'witness removed') state.onReadback = () => { peer.exec('DELETE FROM main.dsh_browser_dispatch_v1'); };
    if (fault === 'document replaced') state.onReadback = () => { state.loader = 'replacement'; };
    await assert.rejects((await open()).setChoice(choice), uncertain);
    assert.equal(state.writes, 1);
    if (fault !== 'no application proof') assert.ok(state.reads > 0);
  });
}

for (const fault of ['document replaced', 'witness removed']) {
  test('no writer request when the claim loses its binding before dispatch (' + fault + ')', sqlite, async t => {
    const { open, state, claims, peer } = await fixture(t);
    let changed = false;
    state.onFrame = () => {
      if (!claims()) return;
      changed = true;
      if (fault === 'document replaced') state.loader = 'replacement';
      else peer.exec('DELETE FROM main.dsh_browser_dispatch_v1');
    };
    await assert.rejects((await open()).setChoice(choice), BrowserFormRefused);
    assert.ok(changed);
    assert.equal(state.attempts, 0);
  });
}

test('changing target and signing key cannot acquire the same operation on another connection', sqlite, async t => {
  const { open, options, state, claims, source, targets, peer } = await fixture(t);
  const first = await open();
  state.afterInput = () => { throw new Error('reply lost'); };
  await assert.rejects(first.setChoice(choice), uncertain);
  await first.close();
  assert.equal(state.writes, 1);
  const targetId = randomUUID();
  targets.push(targetId);
  let sampled = false;
  const next = await open({ ...options, targetId, choiceSettlement: {
    ...source, dispatchDb: peer, plan: { ...source.plan, targetId }, key: randomBytes(32),
    async read(id) {
      sampled = true;
      return JSON.stringify({ operation: id, account: 'account', record: 'record', revision: 1, effects: 0, status: 'ready' });
    },
  } });
  await assert.rejects(next.setChoice(choice));
  assert.equal(sampled, true);
  assert.equal(state.attempts, 1);
  assert.equal(claims(), 1);
});
