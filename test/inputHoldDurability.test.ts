import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { journal, readDurableInputHoldWal } from '../src/journal.ts';
import type { DurableInputHoldEvent } from '../src/inputHoldLifecycle.ts';
import { resetDurableInputHoldLeasesForTest } from '../src/inputHoldDurability.ts';
import { system } from '../src/system.ts';
import {
  createHoldKeyTool,
  createHoldMouseTool,
  createReleaseAllHoldsTool,
  createReleaseHoldTool,
} from '../src/tools/inputHoldTools.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;
const HELD = {
  hold_id: 'raw-hold-id', kind: 'key' as const, target: 'alt', ttl_ms: 1_000, held: true, dry_run: false,
};
let dir = '';
let wal = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-input-hold-tools-'));
  wal = path.join(dir, 'journal.jsonl.wal');
  journal.reset();
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
  resetDurableInputHoldLeasesForTest();
});

afterEach(() => {
  resetDurableInputHoldLeasesForTest();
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
    actionSpineLifecycle: true,
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: true,
    ...overrides,
  });
}

async function run(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await (tool as { execute: (input: unknown) => Promise<string> }).execute(args));
}

function mockPhysical(t: TestContext, overrides: Partial<Record<'holdKey' | 'holdMouse' | 'releaseHold' | 'releaseAllHolds' | 'getInputHolds', (...args: any[]) => any>> = {}) {
  const calls: Array<[string, unknown[]]> = [];
  t.mock.method(system, 'holdKey', async (...args: unknown[]) => {
    calls.push(['holdKey', args]);
    return overrides.holdKey ? overrides.holdKey(...args) : { ...HELD };
  });
  t.mock.method(system, 'holdMouse', async (...args: unknown[]) => {
    calls.push(['holdMouse', args]);
    return overrides.holdMouse ? overrides.holdMouse(...args) : { ...HELD, kind: 'mouse', target: 'right' };
  });
  t.mock.method(system, 'releaseHold', async (...args: unknown[]) => {
    calls.push(['releaseHold', args]);
    return overrides.releaseHold ? overrides.releaseHold(...args) : { hold_id: args[0], released: true, reason: 'explicit' };
  });
  t.mock.method(system, 'releaseAllHolds', async (...args: unknown[]) => {
    calls.push(['releaseAllHolds', args]);
    return overrides.releaseAllHolds ? overrides.releaseAllHolds(...args) : { released: 1, hold_ids: ['raw-hold-id'], reason: args[0] };
  });
  t.mock.method(system, 'getInputHolds', async (...args: unknown[]) => {
    calls.push(['getInputHolds', args]);
    return overrides.getInputHolds ? overrides.getInputHolds(...args) : [{ hold_id: 'raw-hold-id', kind: 'key', target: 'alt', ttl_ms: 1_000, remaining_ms: 500 }];
  });
  return calls;
}

function events(): string[] {
  const read = readDurableInputHoldWal(wal);
  return read.ok ? read.rows.map(row => row.event.event) : [];
}

test('durable input holds are default-off and preserve legacy output with zero WAL rows', async t => {
  const calls = mockPhysical(t);
  const result = await run(createHoldKeyTool(config({ actionSpineInputHoldLifecycle: false })), { key: 'alt', ttl_ms: 1_000 });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.state_anchor.input_hold, undefined);
  assert.equal(calls.length, 1);
  assert.equal(existsSync(wal), false);
});

test('durable input holds fail closed when lifecycle or durable prerequisites are missing', async t => {
  const calls = mockPhysical(t);
  for (const overrides of [{ actionSpineLifecycle: false }, { actionSpineLifecycleDurable: false }]) {
    const result = await run(createHoldKeyTool(config(overrides)), { key: 'alt', ttl_ms: 1_000 });
    assert.equal(result.status, 'FAILED');
    assert.match(result.state_anchor.error, /requires/);
  }
  assert.equal(calls.length, 0);
  assert.equal(existsSync(wal), false);
});

test('hold acquisition writes intent before physical down and acquired after, with a secret-safe anchor', async t => {
  const calls = mockPhysical(t);
  const result = await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  assert.equal(result.status, 'SUCCESS');
  assert.deepEqual(events(), ['acquire-intent', 'acquired']);
  assert.equal(calls.length, 1);
  assert.equal(result.state_anchor.hold_id, 'raw-hold-id');
  assert.equal(result.state_anchor.input_hold.state, 'held');
  assert.match(result.state_anchor.input_hold.hold_ref, /^[0-9a-f]{16}$/);
  assert.equal(JSON.stringify(result.state_anchor.input_hold).includes('raw-hold-id'), false);
  assert.equal(JSON.stringify(result.state_anchor.input_hold).includes('alt'), false);
  const walText = readFileSync(wal, 'utf8');
  assert.equal(walText.includes('raw-hold-id'), false);
  assert.equal(walText.includes('"alt"'), false);
});

test('acquire-intent failure performs zero physical calls', async t => {
  const calls = mockPhysical(t);
  t.mock.method(journal, 'appendDurableInputHold', () => ({ ok: false, error: 'E_DISK_FULL' }));
  const result = await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.state_anchor.error, 'durable-input-hold-intent-failed');
  assert.equal(calls.length, 0);
  assert.equal(existsSync(wal), false);
});

test('acquired receipt failure never retries physical acquisition and reports acquire-unknown', async t => {
  const calls = mockPhysical(t);
  const original = journal.appendDurableInputHold.bind(journal);
  let writes = 0;
  t.mock.method(journal, 'appendDurableInputHold', (event: DurableInputHoldEvent) => {
    writes++;
    return writes === 1 ? original(event) : { ok: false, error: 'E_DISK_FULL' };
  });
  const result = await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.state_anchor.error, 'physical-input-hold-state-unknown');
  assert.equal(result.state_anchor.input_hold.state, 'acquire-unknown');
  assert.equal(calls.filter(([name]) => name === 'holdKey').length, 1);
  assert.deepEqual(events(), ['acquire-intent']);
});

test('release writes intent before physical up and closes only after an explicit released receipt', async t => {
  const calls = mockPhysical(t);
  await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  const result = await run(createReleaseHoldTool(config()), { hold_id: 'raw-hold-id' });
  assert.equal(result.status, 'SUCCESS');
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.equal(result.state_anchor.input_hold.state, 'released');
  assert.equal(calls.filter(([name]) => name === 'releaseHold').length, 1);
});

test('release-intent failure performs zero physical release calls', async t => {
  const calls = mockPhysical(t);
  await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  const original = journal.appendDurableInputHold.bind(journal);
  t.mock.method(journal, 'appendDurableInputHold', (event: DurableInputHoldEvent) => event.event === 'release-intent'
    ? { ok: false, error: 'E_DISK_FULL' }
    : original(event));
  const result = await run(createReleaseHoldTool(config()), { hold_id: 'raw-hold-id' });
  assert.equal(result.status, 'FAILED');
  assert.equal(result.state_anchor.error, 'durable-intent-failed');
  assert.equal(calls.filter(([name]) => name === 'releaseHold').length, 0);
});

test('release failure and release exception never report success', async t => {
  mockPhysical(t, { releaseHold: async () => ({ hold_id: 'raw-hold-id', released: false, reason: 'busy' }) });
  await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  const failed = await run(createReleaseHoldTool(config()), { hold_id: 'raw-hold-id' });
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.state_anchor.input_hold.state, 'release-failed');
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent', 'release-failed']);

  journal.reset();
  journal.configure(true, path.join(dir, 'journal-2.jsonl'), 1000);
  wal = path.join(dir, 'journal-2.jsonl.wal');
  resetDurableInputHoldLeasesForTest();
  mockPhysical(t, { releaseHold: async () => { throw new Error('secret exception text'); } });
  await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  const thrown = await run(createReleaseHoldTool(config()), { hold_id: 'raw-hold-id' });
  assert.equal(thrown.status, 'FAILED');
  assert.equal(thrown.state_anchor.input_hold.state, 'release-unknown');
  assert.equal(JSON.stringify(thrown).includes('secret exception text'), false);
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-intent']);
});

test('release-all writes a bounded batch lifecycle and dry-run writes no WAL rows', async t => {
  const calls = mockPhysical(t);
  await run(createHoldKeyTool(config()), { key: 'alt', ttl_ms: 1_000 });
  const result = await run(createReleaseAllHoldsTool(config()), { reason: 'workflow-complete' });
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.state_anchor.input_hold.state, 'released');
  assert.deepEqual(events(), ['acquire-intent', 'acquired', 'release-all-intent', 'release-all-completed']);
  assert.equal(calls.filter(([name]) => name === 'releaseAllHolds').length, 1);

  journal.reset();
  journal.configure(true, path.join(dir, 'journal-2.jsonl'), 1000);
  wal = path.join(dir, 'journal-2.jsonl.wal');
  resetDurableInputHoldLeasesForTest();
  const dryCalls = mockPhysical(t);
  const dry = await run(createHoldKeyTool(config({ dryRun: true })), { key: 'alt', ttl_ms: 1_000 });
  assert.equal(dry.status, 'SUCCESS');
  assert.equal(dry.state_anchor.input_hold, undefined);
  assert.equal(dryCalls.length, 1);
  assert.equal(existsSync(wal), false);
});
