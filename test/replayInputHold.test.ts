import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { journal, readDurableActionLifecycleWal, readDurableInputHoldWal } from '../src/journal.ts';
import type { DurableInputHoldEvent } from '../src/inputHoldLifecycle.ts';
import { resetDurableInputHoldLeasesForTest } from '../src/inputHoldDurability.ts';
import {
  cleanupReplayInputHolds,
  executeReplayInputHold,
  loadReplayInputHoldBaseline,
  ReplayInputHoldTracker,
} from '../src/replayInputHold.ts';
import { gatedReplayOne } from '../src/replayGate.ts';
import { createReplayActionsTool, replayOneLifecycle, replayOneTraced } from '../src/tools/replayActions.ts';
import { createRunSkillTool } from '../src/tools/skillTools.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { physicalBackendHostExecutor, physicalBackendReplayExecutor } from '../src/sandbox/apply.ts';
import * as backend from '../src/physicalBackend.ts';
import { system } from '../src/system.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;
let dir = '';
let wal = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-replay-input-hold-'));
  wal = path.join(dir, 'journal.jsonl.wal');
  journal.reset();
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  resetDurableInputHoldLeasesForTest();
  skillLibrary.reset();
  backend._setAdapterForTests(null);
});

afterEach(() => {
  resetDurableInputHoldLeasesForTest();
  skillLibrary.reset();
  backend._setAdapterForTests(null);
  journal.reset();
  journal.configure(true, '', 1000);
  rmSync(dir, { recursive: true, force: true });
});

function config(overrides: Record<string, unknown> = {}): ConfigType {
  return resolve({
    enableApprovalGate: false,
    enableRiskGate: false,
    dangerPatterns: '',
    riskPatterns: '',
    hotkeyBlacklist: 'alt+f4',
    enableJournal: true,
    journalPath: path.join(dir, 'journal.jsonl'),
    enableSkillLibrary: true,
    replayMaxSteps: 20,
    verifyActions: false,
    actionSpineLifecycle: true,
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: true,
    ...overrides,
  });
}

function events(): string[] {
  const read = readDurableInputHoldWal(wal);
  return read.ok ? read.rows.map(row => row.event.event) : [];
}

function actionLifecycleEvents(): number {
  const read = readDurableActionLifecycleWal(wal);
  return read.ok ? read.rows.length : 0;
}

async function run(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await (tool as { execute: (input: unknown) => Promise<string> }).execute(args));
}

function mockPhysical(
  t: TestContext,
  overrides: Partial<Record<'holdKey' | 'holdMouse' | 'releaseHold' | 'releaseAllHolds' | 'getInputHolds', (...args: any[]) => any>> = {},
) {
  const calls: Array<[string, unknown[]]> = [];
  const active = new Map<string, any>();
  let sequence = 0;
  t.mock.method(system, 'holdKey', async (...args: unknown[]) => {
    calls.push(['holdKey', args]);
    if (overrides.holdKey) return overrides.holdKey(...args);
    const hold_id = `raw-hold-${++sequence}`;
    const value = { hold_id, kind: 'key', target: args[0], ttl_ms: args[1], remaining_ms: args[1], held: true, dry_run: false };
    active.set(hold_id, value);
    return value;
  });
  t.mock.method(system, 'holdMouse', async (...args: unknown[]) => {
    calls.push(['holdMouse', args]);
    if (overrides.holdMouse) return overrides.holdMouse(...args);
    const hold_id = `raw-hold-${++sequence}`;
    const value = { hold_id, kind: 'mouse', target: args[0], ttl_ms: args[1], remaining_ms: args[1], held: true, dry_run: false };
    active.set(hold_id, value);
    return value;
  });
  t.mock.method(system, 'releaseHold', async (...args: unknown[]) => {
    calls.push(['releaseHold', args]);
    if (overrides.releaseHold) return overrides.releaseHold(...args);
    const hold_id = args[0] as string;
    const released = active.delete(hold_id);
    return { hold_id, released, reason: released ? 'explicit' : 'not_found' };
  });
  t.mock.method(system, 'releaseAllHolds', async (...args: unknown[]) => {
    calls.push(['releaseAllHolds', args]);
    if (overrides.releaseAllHolds) return overrides.releaseAllHolds(...args);
    const hold_ids = [...active.keys()];
    active.clear();
    return { released: hold_ids.length, hold_ids, reason: args[0] };
  });
  t.mock.method(system, 'getInputHolds', async (...args: unknown[]) => {
    calls.push(['getInputHolds', args]);
    if (overrides.getInputHolds) return overrides.getInputHolds(...args);
    return [...active.values()];
  });
  return { calls, active };
}

test('default-off replay holds preserve legacy identities and write no durable rows', async t => {
  const { calls } = mockPhysical(t);
  const result = await replayOneTraced(
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } },
    config({ actionSpineInputHoldLifecycle: false }),
  );
  assert.equal(result.line.startsWith('FAILED'), false);
  assert.match(result.line, /raw-hold-1/);
  assert.deepEqual(calls.map(([name]) => name), ['holdKey']);
  assert.equal(existsSync(wal), false);
});

test('gated durable hold replay uses the lease lifecycle instead of an ordinary action lifecycle', async t => {
  mockPhysical(t);
  const result = await gatedReplayOne(
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 30_000 } },
    config(),
    { origin: 'test' },
  );
  assert.equal(result.ok, true);
  assert.equal(result.createdHoldId, 'raw-hold-1');
  assert.equal(result.inputHold?.state, 'held');
  assert.deepEqual(events(), ['acquire-intent', 'acquired']);
  assert.equal(actionLifecycleEvents(), 0);
});

test('replay acquire-intent failure performs zero physical calls', async t => {
  const { calls } = mockPhysical(t);
  t.mock.method(journal, 'appendDurableInputHold', () => ({ ok: false, error: 'E_DISK_FULL' }));
  const result = await replayOneLifecycle(
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } },
    config(),
  );
  assert.equal(result.result.line, 'FAILED: durable-input-hold-intent-failed');
  assert.equal(result.lifecycle, undefined);
  assert.deepEqual(calls, []);
  assert.equal(existsSync(wal), false);
});

test('replay acquired-receipt failure never retries and cleanup closes the created lease', async t => {
  const { calls } = mockPhysical(t);
  const original = journal.appendDurableInputHold.bind(journal);
  let failAcquired = true;
  t.mock.method(journal, 'appendDurableInputHold', (event: DurableInputHoldEvent) => {
    if (failAcquired && event.event === 'acquired') return { ok: false, error: 'E_DISK_FULL' };
    return original(event);
  });
  const result = await replayOneLifecycle(
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } },
    config(),
  );
  assert.equal(result.result.line, 'FAILED: physical-input-hold-state-unknown');
  assert.equal(result.result.createdHoldId, 'raw-hold-1');
  assert.equal(result.result.inputHold?.state, 'acquire-unknown');
  assert.equal(calls.filter(([name]) => name === 'holdKey').length, 1);
  assert.deepEqual(events(), ['acquire-intent']);

  failAcquired = false;
  const cleanup = await cleanupReplayInputHolds(['raw-hold-1'], config(), system);
  assert.deepEqual(cleanup, [{ holdId: 'raw-hold-1', ok: true }]);
  assert.equal(calls.filter(([name]) => name === 'releaseHold').length, 1);
  assert.deepEqual(events(), ['acquire-intent', 'release-intent', 'released']);
});

test('replay release failure and exception never report success', async t => {
  mockPhysical(t, { releaseHold: async () => ({ hold_id: 'raw-hold-1', released: false, reason: 'busy' }) });
  await replayOneLifecycle({ tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } }, config());
  const failed = await replayOneLifecycle({ tool: 'release_hold', args: { hold_id: 'raw-hold-1' } }, config());
  assert.equal(failed.result.line.startsWith('FAILED'), true);
  assert.equal(failed.result.inputHold?.state, 'release-failed');
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'release-failed']);
});

test('replay release exception remains unknown and does not leak exception text', async t => {
  mockPhysical(t, { releaseHold: async () => { throw new Error('secret release exception'); } });
  await replayOneLifecycle({ tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } }, config());
  const result = await replayOneLifecycle({ tool: 'release_hold', args: { hold_id: 'raw-hold-1' } }, config());
  assert.equal(result.result.line, 'FAILED: physical-input-release-state-unknown');
  assert.equal(result.result.inputHold?.state, 'release-unknown');
  assert.equal(JSON.stringify(result).includes('secret release exception'), false);
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent']);
});

test('replay release-all writes bounded batch events and rejects oversized reasons before dispatch', async t => {
  const { calls } = mockPhysical(t);
  await replayOneLifecycle({ tool: 'hold_key', args: { key: 'alt', ttl_ms: 30_000 } }, config());
  const released = await replayOneLifecycle(
    { tool: 'release_all_holds', args: { reason: 'workflow-complete' } },
    config(),
  );
  assert.equal(released.result.line.startsWith('FAILED'), false);
  assert.equal(released.result.releasedAllHolds, true);
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-all-intent', 'release-all-completed']);
  assert.equal(calls.filter(([name]) => name === 'releaseAllHolds').length, 1);

  const before = readFileSync(wal, 'utf8');
  const invalid = await replayOneLifecycle(
    { tool: 'release_all_holds', args: { reason: 'x'.repeat(65) } },
    config(),
  );
  assert.equal(invalid.result.line, 'FAILED: invalid input-hold release-all reason');
  assert.equal(calls.filter(([name]) => name === 'releaseAllHolds').length, 1);
  assert.equal(readFileSync(wal, 'utf8'), before);
});

test('invalid durable hold configuration fails before model-side dry-run', async t => {
  const { calls } = mockPhysical(t);
  const result = await executeReplayInputHold(
    { tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } },
    { actionSpineInputHoldLifecycle: true, actionSpineLifecycle: false, actionSpineLifecycleDurable: true, dryRun: true },
    system,
  );
  assert.equal(result.ok, false);
  assert.match(result.line, /requires actionSpineLifecycle/);
  assert.deepEqual(calls, []);
  assert.equal(existsSync(wal), false);
});

test('recorded-id aliasing never captures a pre-existing lease', () => {
  const tracker = new ReplayInputHoldTracker(['pre-existing-lease']);
  tracker.record({ createdHoldId: 'new-lease' });
  assert.equal(tracker.resolve('pre-existing-lease'), 'pre-existing-lease');
  assert.equal(tracker.resolve('recorded-old-lease'), 'new-lease');
  tracker.record({ releasedAllHolds: true });
  assert.equal(tracker.resolve('pre-existing-lease'), 'pre-existing-lease');
});

test('macro-start baseline reads active leases only for durable release correlation', async t => {
  const { calls, active } = mockPhysical(t);
  active.set('pre-existing-lease', { hold_id: 'pre-existing-lease', kind: 'key', target: 'ctrl', ttl_ms: 1_000, remaining_ms: 500 });
  const baseline = await loadReplayInputHoldBaseline(config(), system);
  assert.deepEqual(baseline.map(hold => hold.hold_id), ['pre-existing-lease']);
  assert.deepEqual(calls.map(([name]) => name), ['getInputHolds']);
  const disabled = await loadReplayInputHoldBaseline(config({ actionSpineInputHoldLifecycle: false }), system);
  assert.deepEqual(disabled, []);
  assert.deepEqual(calls.map(([name]) => name), ['getInputHolds']);
});

test('restart-lost lease resolution uses active holds plus durable recovery', async t => {
  const { calls } = mockPhysical(t);
  await replayOneLifecycle({ tool: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } }, config());
  resetDurableInputHoldLeasesForTest();
  const result = await replayOneLifecycle({ tool: 'release_hold', args: { hold_id: 'raw-hold-1' } }, config());
  assert.equal(result.result.line.startsWith('FAILED'), false);
  assert.equal(result.result.releasedHoldId, 'raw-hold-1');
  assert.equal(calls.filter(([name]) => name === 'getInputHolds').length, 1);
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'released']);
});

test('durable replay anchors and WAL never contain raw targets or hold ids', async t => {
  mockPhysical(t);
  const result = await replayOneLifecycle(
    { tool: 'hold_key', args: { key: 'Ctrl+Secret', ttl_ms: 1_000 } },
    config(),
  );
  const serialized = JSON.stringify(result.result.inputHold);
  assert.equal(serialized.includes('Ctrl+Secret'), false);
  assert.equal(serialized.includes('raw-hold-1'), false);
  const walText = readFileSync(wal, 'utf8');
  assert.equal(walText.includes('Ctrl+Secret'), false);
  assert.equal(walText.includes('raw-hold-1'), false);
});

test('replay_actions keeps a durable lease open until explicit release', async t => {
  const { calls, active } = mockPhysical(t);
  journal.append({ ts: 1, tool: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'release_hold', args: { hold_id: 'recorded-old-lease' }, status: 'SUCCESS' });
  const result = await run(createReplayActionsTool(config()), { confirm: true });
  assert.equal(result.status, 'SUCCESS');
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.equal(active.size, 0);
  assert.deepEqual(calls.map(([name, args]) => [name, ...args]), [
    ['getInputHolds'],
    ['holdKey', 'ctrl', 1_000],
    ['releaseHold', 'raw-hold-1'],
  ]);
});

test('run_skill uses the same durable hold lifecycle and recorded-id alias', async t => {
  const { calls, active } = mockPhysical(t);
  const skill = skillLibrary.induce('durable hold flow', [
    { tool: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 } },
    { tool: 'release_hold', args: { hold_id: 'recorded-old-lease' } },
  ]);
  assert.ok(skill);
  const result = await run(createRunSkillTool(config()), { id: skill.id, confirm: true });
  assert.match(result.status, /^SUCCESS/);
  assert.equal(result.state_anchor.steps_failed, 0);
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.equal(active.size, 0);
  assert.deepEqual(calls.map(([name, args]) => [name, ...args]), [
    ['getInputHolds'],
    ['holdKey', 'ctrl', 1_000],
    ['releaseHold', 'raw-hold-1'],
  ]);
});

test('halted replay cleanup writes a durable release receipt for the open lease', async t => {
  const { active } = mockPhysical(t);
  t.mock.method(system, 'typeText', async () => { throw new Error('dispatch exploded'); });
  journal.append({ ts: 1, tool: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 }, status: 'SUCCESS' });
  journal.append({ ts: 2, tool: 'type_text', args: { text: 'explode' }, status: 'SUCCESS' });
  const result = await run(createReplayActionsTool(config()), { confirm: true });
  assert.equal(result.status, 'PARTIAL_FAILURE');
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.equal(active.size, 0);
});

function objectExecutorFixture(verify: Record<string, unknown> = {}) {
  const calls: Array<[string, unknown[]]> = [];
  const active = new Map<string, any>();
  let sequence = 0;
  const S = {
    async getInputHolds() { calls.push(['getInputHolds', []]); return [...active.values()]; },
    async holdKey(key: string, ttl_ms = 30_000) {
      calls.push(['holdKey', [key, ttl_ms]]);
      const hold_id = `object-lease-${++sequence}`;
      const value = { hold_id, kind: 'key' as const, target: key, ttl_ms, remaining_ms: ttl_ms, held: true, dry_run: false };
      active.set(hold_id, value);
      return value;
    },
    async holdMouse(button: 'left' | 'right' | 'middle' = 'left', ttl_ms = 30_000) {
      calls.push(['holdMouse', [button, ttl_ms]]);
      const hold_id = `object-lease-${++sequence}`;
      const value = { hold_id, kind: 'mouse' as const, target: button, ttl_ms, remaining_ms: ttl_ms, held: true, dry_run: false };
      active.set(hold_id, value);
      return value;
    },
    async releaseHold(hold_id: string) {
      calls.push(['releaseHold', [hold_id]]);
      const released = active.delete(hold_id);
      return { hold_id, released, reason: released ? 'explicit' : 'not_found' };
    },
    async releaseAllHolds(reason = 'explicit') {
      calls.push(['releaseAllHolds', [reason]]);
      const hold_ids = [...active.keys()];
      active.clear();
      return { released: hold_ids.length, hold_ids, reason };
    },
  };
  const executor = physicalBackendHostExecutor(
    { system: S, isHotkeyBlacklistError: () => false } as never,
    { appendMarker() {} },
    {
      actionSpineInputHoldLifecycle: true,
      actionSpineLifecycle: true,
      actionSpineLifecycleDurable: true,
      ...verify,
    },
  );
  return { executor, calls, active, system: S };
}

test('sandbox object executor aliases recorded releases without capturing pre-existing leases', async t => {
  const { executor, calls, active, system: S } = objectExecutorFixture();
  const preexisting = await executeReplayInputHold(
    { tool: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 } },
    config(),
    S,
  );
  assert.equal(preexisting.ok, true);
  calls.length = 0;
  await executor.withEffectiveHotkeys!([
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } },
    { kind: 'release_hold', args: { hold_id: preexisting.createdHoldId } },
  ]);
  const held = await executor.executeAction({ kind: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } });
  assert.equal(held.ok, true);
  const released = await executor.executeAction({ kind: 'release_hold', args: { hold_id: preexisting.createdHoldId } });
  assert.equal(released.ok, true);
  assert.deepEqual([...active.keys()], [held.createdHoldId]);
  assert.deepEqual(calls.filter(([name]) => name === 'releaseHold').map(([, args]) => args[0]), [preexisting.createdHoldId]);
});

test('sandbox object executor resets correlation state between macro invocations', async t => {
  const { executor, calls, active } = objectExecutorFixture();
  await executor.withEffectiveHotkeys!([{ kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 } }]);
  const held = await executor.executeAction({ kind: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 } });
  assert.equal(held.ok, true);
  calls.length = 0;
  await executor.withEffectiveHotkeys!([{ kind: 'release_hold', args: { hold_id: 'recorded-old-lease' } }]);
  const released = await executor.executeAction({ kind: 'release_hold', args: { hold_id: 'recorded-old-lease' } });
  assert.equal(released.ok, false);
  assert.deepEqual([...active.keys()], [held.createdHoldId]);
  assert.equal(calls.some(([name, args]) => name === 'releaseHold' && args[0] === held.createdHoldId), false);
});

test('sandbox function executor uses the same durable baseline and alias safety', async t => {
  const { calls, active } = mockPhysical(t);
  backend._setAdapterForTests({
    async getInputHolds() { return { ok: true, value: [...active.values()] }; },
  } as never);
  const preexisting = await replayOneLifecycle(
    { tool: 'hold_key', args: { key: 'ctrl', ttl_ms: 1_000 } },
    config(),
  );
  assert.equal(preexisting.result.line.startsWith('FAILED'), false);
  calls.length = 0;
  const executor = physicalBackendReplayExecutor(config());
  const results = await executor([
    { kind: 'hold_key', args: { key: 'alt', ttl_ms: 1_000 } },
    { kind: 'release_hold', args: { hold_id: preexisting.result.createdHoldId } },
  ], { origin: 'test' });
  assert.deepEqual(results.map(result => result.ok), [true, true]);
  assert.equal(active.has(preexisting.result.createdHoldId!), false);
  assert.equal(active.size, 1);
  assert.equal(calls.some(([name, args]) => name === 'releaseHold' && args[0] === preexisting.result.createdHoldId), true);
});
