import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import type { Config } from '../src/config.ts';

const CFG = { dryRun: false } as Config;
const originalForceLegacy = process.env.DSH_FORCE_LEGACY_SYSTEM;

beforeEach(() => {
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend._setAdapterForTests(null);
});

afterEach(() => {
  backend._setAdapterForTests(null);
  if (originalForceLegacy === undefined) delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  else process.env.DSH_FORCE_LEGACY_SYSTEM = originalForceLegacy;
});

function leaseAdapter() {
  const adapter = new PhysicalExecutionAdapterImpl();
  const calls: Array<{ method: string; args: any }> = [];
  const signal = new AbortController().signal;
  const methods = {
    holdKey: { hold_id: 'key-lease', kind: 'key', target: 'alt', ttl_ms: 1234, held: true, dry_run: false },
    holdMouse: { hold_id: 'mouse-lease', kind: 'mouse', target: 'right', ttl_ms: 4321, held: true, dry_run: false },
    releaseHold: { hold_id: 'key-lease', released: true, reason: 'explicit' },
    releaseAllHolds: { released: 2, hold_ids: ['key-lease', 'mouse-lease'], reason: 'stop' },
    getInputHolds: [{ hold_id: 'key-lease', kind: 'key', target: 'alt', ttl_ms: 1234, remaining_ms: 1000 }],
    getInputHoldAudit: [{ audit_seq: 1, event: 'hold_acquired', hold_id: 'key-lease', kind: 'key', target: 'alt', ttl_ms: 1234 }],
  } as const;
  for (const method of Object.keys(methods) as Array<keyof typeof methods>) {
    (adapter as any)[method] = async (args: unknown) => {
      calls.push({ method, args });
      return { ok: true, value: methods[method] };
    };
  }
  return { adapter, calls, signal };
}

test('OSWorld backend lease facade preserves server identities, options, and cancellation', async () => {
  const { adapter, calls, signal } = leaseAdapter();
  backend._setAdapterForTests(adapter);
  assert.equal((await backend.holdKey('ALT', 1234, false, signal)).hold_id, 'key-lease');
  assert.equal((await backend.holdMouse('right', 4321, false, signal)).hold_id, 'mouse-lease');
  assert.deepEqual(await backend.releaseHold('key-lease', signal), { hold_id: 'key-lease', released: true, reason: 'explicit' });
  assert.deepEqual(await backend.releaseAllHolds('stop', signal), { released: 2, hold_ids: ['key-lease', 'mouse-lease'], reason: 'stop' });
  assert.equal((await backend.getInputHolds(signal))[0].hold_id, 'key-lease');
  assert.equal((await backend.getInputHoldAudit(signal))[0].hold_id, 'key-lease');
  assert.deepEqual(calls, [
    { method: 'holdKey', args: { key: 'ALT', ttlMs: 1234, dryRun: false, signal } },
    { method: 'holdMouse', args: { button: 'right', ttlMs: 4321, dryRun: false, signal } },
    { method: 'releaseHold', args: { holdId: 'key-lease', signal } },
    { method: 'releaseAllHolds', args: { reason: 'stop', signal } },
    { method: 'getInputHolds', args: signal },
    { method: 'getInputHoldAudit', args: signal },
  ]);
});

test('OSWorld system facade delegates leases and dry-run creates no physical hold', async () => {
  await system.configure(CFG);
  const { adapter, calls } = leaseAdapter();
  backend._setAdapterForTests(adapter);
  assert.equal((await system.holdKey('alt')).hold_id, 'key-lease');
  assert.equal((await system.holdMouse('middle')).hold_id, 'mouse-lease');
  assert.equal((await system.releaseHold('key-lease')).released, true);
  assert.equal((await system.releaseAllHolds('abort')).released, 2);
  assert.equal((await system.getInputHolds())[0].target, 'alt');
  assert.equal((await system.getInputHoldAudit())[0].event, 'hold_acquired');
  assert.deepEqual(calls.map(c => c.method), ['holdKey', 'holdMouse', 'releaseHold', 'releaseAllHolds', 'getInputHolds', 'getInputHoldAudit']);

  await system.configure({ dryRun: true } as Config);
  const before = calls.length;
  assert.equal((await system.holdKey('shift')).held, false);
  assert.equal((await system.holdMouse()).held, false);
  assert.equal(calls.length, before);
});

test('OSWorld held Alt participates in the system hotkey blacklist before dispatch', async () => {
  await system.configure(CFG);
  const { adapter } = leaseAdapter();
  const dispatches: unknown[] = [];
  (adapter as any).pressHotkey = async (args: unknown) => {
    dispatches.push(args);
    return { ok: true, value: { pressed: ['f4'] } };
  };
  backend._setAdapterForTests(adapter);
  await assert.rejects(system.pressHotkey(['f4']), /SYSTEM_HOTKEY_BLOCKED/);
  assert.deepEqual(dispatches, []);
});

test('OSWorld held keys reach the dispatch guard without being released by the atomic hotkey', async () => {
  await system.configure(CFG);
  const { adapter } = leaseAdapter();
  const dispatches: any[] = [];
  const guarded: string[][] = [];
  (adapter as any).pressHotkey = async (args: unknown) => {
    dispatches.push(args);
    return { ok: true, value: { pressed: ['s'] } };
  };
  backend._setAdapterForTests(adapter);
  await system.pressHotkey(['s'], undefined, async (effectiveKeys) => { guarded.push([...effectiveKeys]); });
  assert.deepEqual(guarded, [['s', 'alt']]);
  assert.deepEqual(dispatches[0].keys, ['s']);
});

test('OSWorld active-hold lookup failure fails closed before a host hotkey', async () => {
  await system.configure(CFG);
  const { adapter } = leaseAdapter();
  let dispatched = false;
  (adapter as any).getInputHolds = async () => { throw new Error('hold inventory unavailable'); };
  (adapter as any).pressHotkey = async () => {
    dispatched = true;
    return { ok: true, value: { pressed: ['s'] } };
  };
  backend._setAdapterForTests(adapter);
  await assert.rejects(system.pressHotkey(['s']), /hold inventory unavailable/);
  assert.equal(dispatched, false);
});

test('OSWorld backend shutdown releases adopted-service leases before forgetting the adapter', async () => {
  const { adapter, calls } = leaseAdapter();
  backend._setAdapterForTests(adapter);
  await backend.stopBackend();
  assert.deepEqual(calls, [{ method: 'releaseAllHolds', args: { reason: 'shutdown' } }]);
  assert.equal(backend.healthSnapshot(), null);
});
