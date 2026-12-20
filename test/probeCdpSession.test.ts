import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';
import { discoverProbePage } from '../bench/probeCdpSession.mjs';

const url = 'http://127.0.0.1:44103/';
const title = 'temporary page';
const target = { type: 'page', id: 'T1', url, webSocketDebuggerUrl: 'ws://127.0.0.1:44104/devtools/page/T1' };

class Socket {
  readyState = 0;
  closed = 0;
  frames: { id: number; method: string; params: { expression: string } }[] = [];
  listeners = new Map<string, (event: { data?: unknown }) => void>();
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) { this.listeners.set(type, listener); }
  emit(type: string, data?: unknown) { this.listeners.get(type)?.({ data }); }
  open() { this.readyState = 1; this.emit('open'); }
  close() { this.closed++; this.readyState = 3; this.emit('close'); }
  send(frame: string) { this.frames.push(JSON.parse(frame)); }
  reply(value: unknown) { this.emit('message', JSON.stringify(value)); }
  evaluated(value: unknown) { this.reply({ id: this.frames.at(-1)?.id, result: { result: { value } } }); }
}

async function fixture(t: TestContext) {
  const profile = mkdtempSync(join(tmpdir(), 'dsh-cdp-'));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const path = join(profile, 'DevToolsActivePort');
  writeFileSync(path, '44104\r\n/devtools/browser/AB-CD');
  const discover = (targets = [target]) => discoverProbePage(profile, url, 500, async (input, init) => {
    assert.equal(input, 'http://127.0.0.1:44104/json/list');
    assert.equal(init?.redirect, 'error');
    return Response.json(targets);
  });
  const page = await discover();
  assert.ok(page);
  const socket = new Socket();
  const connections: string[] = [];
  const clock = { time: 0 };
  const options = { title, now: () => clock.time, connect(endpoint: string) { connections.push(endpoint); return socket; } };
  return { socket, connections, clock, options, page, path, discover };
}

test('CDP discovery binds an exact page, unique target and current profile', async t => {
  const { path, page, discover, options, connections } = await fixture(t);
  assert.equal(await discover([{ ...target, url: url + 'next' }]), null);
  await assert.rejects(discover([target, target]), /invalid-page-target/);
  for (const webSocketDebuggerUrl of [
    target.webSocketDebuggerUrl + '?query', target.webSocketDebuggerUrl + '/../T1',
    'ws://127.0.0.1:44104/devtools/page/T2', 'ws://127.0.0.1:44103/devtools/page/T1',
    'ws://127.0.0.1:44104/devtools/browser/T1', 'ws://example.invalid:44104/devtools/page/T1',
  ]) await assert.rejects(discover([{ ...target, webSocketDebuggerUrl }]), /invalid-page-target/);
  writeFileSync(path, '44104\n/devtools/browser/CD-EF');
  assert.throws(() => page.open({ ...options, mode: 'edge' }), /stale-target/);
  assert.deepEqual(connections, []);
});

test('diagnostic uses one socket, matches IDs, and never queues a second write', async t => {
  const { socket, connections, page, options } = await fixture(t);
  const session = page.open({ ...options, mode: 'diagnostic' });
  t.after(() => session.close());
  assert.equal('reset' in session, false);
  await assert.rejects(session.insertText('early', () => assert.fail()), /out-of-order/);
  const grounding = session.ground();
  socket.open();
  socket.reply({ method: 'Page.lifecycleEvent' });
  socket.reply({ id: 2, error: {} });
  socket.evaluated(true);
  await grounding;
  const focus = session.focus();
  socket.reply({ id: 1, result: { result: { value: false } } });
  socket.evaluated(true);
  await focus;
  let guards = 0;
  const first = session.insertText('marker', () => { assert.equal(socket.frames.length, 2); guards++; });
  await assert.rejects(session.insertText('duplicate', () => guards++), /busy/);
  socket.reply({ id: 3, result: {} });
  await first;
  await assert.rejects(session.insertText('late', () => guards++), /out-of-order/);
  const read = session.read();
  socket.evaluated('marker');
  assert.equal(await read, 'marker');
  assert.deepEqual(connections, [target.webSocketDebuggerUrl]);
  assert.equal(guards, 1);
  assert.deepEqual(socket.frames.map(({ id, method }) => [id, method]), [
    [1, 'Runtime.evaluate'], [2, 'Runtime.evaluate'], [3, 'Input.insertText'], [4, 'Runtime.evaluate'],
  ]);
  session.close();
  session.close();
  assert.equal(socket.closed, 1);
});

test('Edge checks the actual document before clearing, focusing or reading the field', async t => {
  const { socket, page, options } = await fixture(t);
  const session = page.open({ ...options, mode: 'edge' });
  t.after(() => session.close());
  assert.equal('insertText' in session, false);
  class Input {
    name = 'reportValue';
    value = 'untouched';
    isConnected = true;
    focus() { document.activeElement = this; }
  }
  const field = new Input();
  const document = { title, activeElement: null as Input | null, querySelectorAll: () => [field] };
  const evaluate = (href: string) => runInNewContext(socket.frames.at(-1)!.params.expression,
    { location: { href }, document, HTMLInputElement: Input });
  const reset = session.reset();
  socket.open();
  assert.equal(evaluate(url + 'navigated'), null);
  document.title = 'unrelated';
  assert.equal(evaluate(url), null);
  document.title = title;
  field.name = 'other';
  assert.equal(evaluate(url), null);
  assert.equal(field.value, 'untouched');
  assert.equal(document.activeElement, null);
  field.name = 'reportValue';
  socket.evaluated(evaluate(url));
  await reset;
  assert.equal(field.value, '');
  assert.equal(document.activeElement, field);
  const read = session.read();
  socket.evaluated(evaluate(url + 'other'));
  await assert.rejects(read, /fixture-refused-read/);
  await assert.rejects(session.reset(), /closed/);
});

test('late socket opening, exceptions and failed replies retire the target', async t => {
  for (const fault of ['timeout', 'exception', 'malformed', 'error', 'close', 'cancel']) {
    const { socket, page, options, clock, connections } = await fixture(t);
    const session = page.open({ ...options, mode: 'edge' });
    const reset = session.reset();
    if (fault === 'timeout') clock.time = 3000;
    if (fault === 'cancel') session.close();
    socket.open();
    if (fault === 'exception') socket.reply({ id: 1, result: { exceptionDetails: {}, result: { value: true } } });
    if (fault === 'malformed') socket.emit('message', '{');
    if (fault === 'error' || fault === 'close') socket.emit(fault);
    await assert.rejects(reset, /cdp-(timeout|closed|invalid-response|socket-error)/);
    socket.evaluated(true);
    await assert.rejects(session.reset(), /closed/);
    assert.throws(() => page.open({ ...options, mode: 'edge' }), /stale-target/);
    assert.equal(connections.length, 1);
    assert.equal(socket.frames.length, fault === 'timeout' || fault === 'cancel' ? 0 : 1);
    assert.equal(socket.closed, 1);
  }
});

test('input guard revocation blocks send and lost acknowledgements cannot replay', async t => {
  for (const fault of ['revoked', 'expired', 'lost', 'late', 'rejected']) {
    const { page, options, socket, clock } = await fixture(t);
    const session = page.open({ ...options, mode: 'diagnostic' });
    const ground = session.ground();
    socket.open();
    socket.evaluated(true);
    await ground;
    const focus = session.focus();
    socket.evaluated(true);
    await focus;
    const insert = session.insertText('marker', () => {
      if (fault === 'revoked') throw new Error('revoked');
      if (fault === 'expired') clock.time = 5001;
    });
    if (fault === 'lost') socket.emit('close');
    if (fault === 'late') { clock.time = 5000; socket.reply({ id: 3, result: {} }); }
    if (fault === 'rejected') socket.reply({ id: 3, error: { message: 'failed' } });
    await assert.rejects(insert, /revoked|closed|timeout|invalid-response/);
    await assert.rejects(session.insertText('marker', () => assert.fail()), /closed/);
    assert.equal(socket.frames.length, fault === 'expired' || fault === 'revoked' ? 2 : 3);
  }
});
