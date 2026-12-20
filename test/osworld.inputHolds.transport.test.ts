import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_CAPS } from '../src/physicalExecution/contracts.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import { PhysicalActionRouterImpl } from '../src/physicalExecution/router.ts';
import { SANDBOX_ACTION_KINDS, type SandboxAction } from '../src/sandbox/types.ts';

function adapterWithStubs(): { adapter: PhysicalExecutionAdapterImpl; calls: any[] } {
  const adapter = new PhysicalExecutionAdapterImpl();
  const calls: any[] = [];
  (adapter as any).call = async (path: string, body: unknown, signal?: AbortSignal, features: string[] = []) => {
    calls.push({ transport: 'POST', path, body, signal, features });
    if (path === '/hold_key') return { ok: true, value: { hold_id: 'hold_server_key', kind: 'key', target: 'alt', ttl_ms: 1234, held: true, dry_run: false } };
    if (path === '/hold_mouse') return { ok: true, value: { hold_id: 'hold_server_mouse', kind: 'mouse', target: 'right', ttl_ms: 4321, held: true, dry_run: false } };
    if (path === '/release_hold') return { ok: true, value: { hold_id: body && (body as any).hold_id, released: true, reason: 'explicit' } };
    if (path === '/release_all_holds') return { ok: true, value: { released: 2, hold_ids: ['hold_server_key', 'hold_server_mouse'], reason: 'abort' } };
    throw new Error(`unexpected POST ${path}`);
  };
  (adapter as any).callGet = async (path: string, signal?: AbortSignal, features: string[] = []) => {
    calls.push({ transport: 'GET', path, signal, features });
    if (path === '/input_holds') return { ok: true, value: [{ hold_id: 'hold_server_key', kind: 'key', target: 'alt', ttl_ms: 30000, remaining_ms: 12000 }] };
    if (path === '/input_hold_audit') return { ok: true, value: [{ audit_seq: 1, event: 'hold_acquired', hold_id: 'hold_server_key', kind: 'key', target: 'alt', ttl_ms: 30000 }] };
    throw new Error(`unexpected GET ${path}`);
  };
  return { adapter, calls };
}

test('OSWorld hold transport: capability and sandbox action vocabularies are additive', () => {
  assert.ok(ALL_CAPS.includes('input_hold' as any));
  for (const kind of ['hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit']) {
    assert.ok(SANDBOX_ACTION_KINDS.has(kind), `${kind} must be admitted by the action parser`);
  }
});

test('OSWorld hold transport: six adapter methods preserve server leases and gate fresh input_holds', async () => {
  const { adapter, calls } = adapterWithStubs();
  const signal = new AbortController().signal;
  const heldKey = await (adapter as any).holdKey({ key: 'ALT', ttlMs: 1234, dryRun: false, signal });
  assert.equal(heldKey.value.hold_id, 'hold_server_key');
  const heldMouse = await (adapter as any).holdMouse({ button: 'right', ttlMs: 4321, signal });
  assert.equal(heldMouse.value.hold_id, 'hold_server_mouse');
  const released = await (adapter as any).releaseHold({ holdId: 'hold_server_key', signal });
  assert.equal(released.value.hold_id, 'hold_server_key');
  const releasedAll = await (adapter as any).releaseAllHolds({ reason: 'abort', signal });
  assert.deepEqual(releasedAll.value.hold_ids, ['hold_server_key', 'hold_server_mouse']);
  await (adapter as any).getInputHolds(signal);
  await (adapter as any).getInputHoldAudit(signal);

  assert.deepEqual(calls.map(({ transport, path, features }) => [transport, path, features]), [
    ['POST', '/hold_key', ['input_holds']],
    ['POST', '/hold_mouse', ['input_holds']],
    ['POST', '/release_hold', ['input_holds']],
    ['POST', '/release_all_holds', ['input_holds']],
    ['GET', '/input_holds', ['input_holds']],
    ['GET', '/input_hold_audit', ['input_holds']],
  ]);
  assert.deepEqual(calls[0].body, { key: 'ALT', ttl_ms: 1234, dry_run: false });
  assert.deepEqual(calls[1].body, { button: 'right', ttl_ms: 4321, dry_run: false });
  assert.deepEqual(calls[2].body, { hold_id: 'hold_server_key' });
  assert.deepEqual(calls[3].body, { reason: 'abort' });
  assert.ok(calls.every(call => call.signal === signal), 'cancellation reaches every hold endpoint');
});

function routerWithSpies() {
  const adapter = new PhysicalExecutionAdapterImpl();
  const calls: Array<[string, any]> = [];
  for (const name of ['holdKey', 'holdMouse', 'releaseHold', 'releaseAllHolds', 'getInputHolds', 'getInputHoldAudit']) {
    (adapter as any)[name] = async (args: any) => {
      calls.push([name, args]);
      return { ok: true, value: undefined };
    };
  }
  return { router: new PhysicalActionRouterImpl(adapter), calls };
}

const action = (kind: string, args: Record<string, unknown> = {}): SandboxAction => ({ kind, args } as SandboxAction);

test('OSWorld hold transport: router preserves lease inputs and cancellation', async () => {
  const { router, calls } = routerWithSpies();
  const signal = new AbortController().signal;
  for (const [kind, args] of [
    ['hold_key', { key: 'ALT', ttl_ms: 1234, dry_run: false }],
    ['hold_mouse', { button: 'right', ttl_ms: 4321 }],
    ['release_hold', { hold_id: 'hold_server_key' }],
    ['release_all_holds', { reason: 'abort' }],
    ['input_holds', {}],
    ['input_hold_audit', {}],
  ] as const) {
    const result = await router.dispatch(action(kind, args), 1, signal);
    assert.ok(!result.failure, JSON.stringify(result));
  }
  assert.deepEqual(calls.map(([name]) => name), ['holdKey', 'holdMouse', 'releaseHold', 'releaseAllHolds', 'getInputHolds', 'getInputHoldAudit']);
  assert.deepEqual(calls[0][1], { key: 'ALT', ttlMs: 1234, dryRun: false, signal });
  assert.deepEqual(calls[1][1], { button: 'right', ttlMs: 4321, dryRun: false, signal });
  assert.deepEqual(calls[2][1], { holdId: 'hold_server_key', signal });
  assert.deepEqual(calls[3][1], { reason: 'abort', signal });
  assert.equal(calls[4][1], signal);
  assert.equal(calls[5][1], signal);
});

test('OSWorld hold transport: malformed hold requests and explicit surfaces dispatch nothing', async () => {
  const invalid: Array<[string, Record<string, unknown>]> = [
    ['hold_key', {}],
    ['hold_key', { key: '' }],
    ['hold_key', { key: 'ALT', ttl_ms: true }],
    ['hold_key', { key: 'ALT', ttl_ms: 0 }],
    ['hold_key', { key: 'ALT', ttl_ms: 120001 }],
    ['hold_key', { key: 'ALT', ttl_ms: 1.5 }],
    ['hold_key', { key: 'ALT', dry_run: 'false' }],
    ['hold_key', { key: 'ALT', surface: 'host:0' }],
    ['hold_mouse', { button: 'back' }],
    ['hold_mouse', { button: 'left', surface: 'android:device' }],
    ['release_hold', {}],
    ['release_hold', { hold_id: '' }],
    ['release_hold', { hold_id: 'x'.repeat(129) }],
    ['release_hold', { hold_id: 'hold_server_key', surface: 'host:0' }],
    ['release_all_holds', { reason: '' }],
    ['release_all_holds', { reason: 'x'.repeat(65) }],
    ['input_holds', { ignored: true }],
    ['input_hold_audit', { ignored: true }],
  ];
  for (const [kind, args] of invalid) {
    const { router, calls } = routerWithSpies();
    const result = await router.dispatch(action(kind, args), 1);
    assert.equal(result.failure?.kind, 'invalid-args', `${kind} ${JSON.stringify(args)}: ${JSON.stringify(result)}`);
    assert.equal(calls.length, 0, `${kind} must fail before adapter dispatch`);
  }
});
