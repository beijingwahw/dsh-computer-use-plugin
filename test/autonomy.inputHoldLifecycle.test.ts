import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Config } from '../src/config.ts';
import { journal, readDurableInputHoldWal } from '../src/journal.ts';
import type { DurableInputHoldEvent } from '../src/inputHoldLifecycle.ts';
import { resetDurableInputHoldLeasesForTest } from '../src/inputHoldDurability.ts';
import {
  buildAutonomyStack,
  createExecute,
  type RuntimeDeps,
  type RuntimePolicyAction,
} from '../src/autonomy/index.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

const HASH_A = 'aaaaaaaaaaaaaaaa';
const HASH_B = 'bbbbbbbbbbbbbbbb';
let dir = '';
let wal = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-autonomy-input-hold-'));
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

function snapshot(): WorldSnapshot {
  return composeSnapshot({ width: 512, height: 384, dhash: HASH_A, now: 1_000 });
}

function config(overrides: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    actionSpineLifecycle: true,
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: true,
    ...overrides,
  } as Config;
}

type RuntimeTestDeps = RuntimeDeps & {
  spec: { goal: string; successCriteria: string[] };
  width: number;
  height: number;
};

function runtimeDeps(overrides: Partial<RuntimeTestDeps> = {}): RuntimeTestDeps {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => HASH_B,
    readWords: async () => [],
    now: () => 1_000,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    spec: { goal: 'g', successCriteria: [] },
    width: 512,
    height: 384,
    actionSpineLifecycle: true,
    actionSpineLifecycleDurable: true,
    actionSpineInputHoldLifecycle: true,
    ...overrides,
  };
}

function action(kind: 'hold_key' | 'hold_mouse' | 'release_hold' | 'release_all_holds', payload: Record<string, unknown>): RuntimePolicyAction {
  return { kind, payload, rationale: 'test', expectedEffect: 'test', utility: 0.5, riskTier: 'benign' };
}

function inputHolds(overrides: Partial<RuntimeDeps['inputHolds']> = {}) {
  const calls: string[] = [];
  const port: NonNullable<RuntimeDeps['inputHolds']> = {
    holdKey: async (key, ttlMs = 30_000) => {
      calls.push(`holdKey:${key}:${ttlMs}`);
      return { hold_id: 'raw-hold-id', kind: 'key', target: key, ttl_ms: ttlMs, held: true, dry_run: false };
    },
    holdMouse: async (button = 'left', ttlMs = 30_000) => {
      calls.push(`holdMouse:${button}:${ttlMs}`);
      return { hold_id: 'raw-mouse-id', kind: 'mouse', target: button, ttl_ms: ttlMs, held: true, dry_run: false };
    },
    releaseHold: async holdId => {
      calls.push(`releaseHold:${holdId}`);
      return { hold_id: holdId, released: true, reason: 'explicit' };
    },
    releaseAllHolds: async (reason = 'explicit') => {
      calls.push(`releaseAllHolds:${reason}`);
      return { released: 1, hold_ids: ['raw-hold-id'], reason };
    },
    getInputHolds: async () => {
      calls.push('getInputHolds');
      return [{ hold_id: 'raw-hold-id', kind: 'key', target: 'alt', ttl_ms: 1_000, remaining_ms: 500 }];
    },
    getInputHoldAudit: async () => {
      calls.push('getInputHoldAudit');
      return [];
    },
    ...overrides,
  };
  return { port, calls };
}

function events(): DurableInputHoldEvent[] {
  return readDurableInputHoldWal(wal).rows.map(row => row.event);
}

test('autonomy durable input-hold config wiring is opt-in and explicit injection wins', () => {
  const off = runtimeDeps({ actionSpineInputHoldLifecycle: undefined });
  buildAutonomyStack(config({ actionSpineInputHoldLifecycle: false }), off);
  assert.equal(off.actionSpineInputHoldLifecycle, undefined);

  const on = runtimeDeps();
  buildAutonomyStack(config(), on);
  assert.equal(on.actionSpineInputHoldLifecycle, true);

  const explicit = runtimeDeps({ actionSpineInputHoldLifecycle: false });
  buildAutonomyStack(config(), explicit);
  assert.equal(explicit.actionSpineInputHoldLifecycle, false);
});

test('autonomy input holds remain legacy by default and write no WAL rows', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port, actionSpineInputHoldLifecycle: false }));
  const out = await execute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  assert.equal(out.outcome, 'progress');
  assert.equal(out.inputHold, undefined);
  assert.deepEqual(holds.calls, ['holdKey:alt:1000']);
  assert.equal(readDurableInputHoldWal(wal).rows.length, 0);
});

test('autonomy durable acquisition writes intent/acquired and exposes only a secret-safe anchor', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port }));
  const out = await execute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  assert.equal(out.outcome, 'progress');
  assert.deepEqual(events().map(event => event.event), ['acquire-intent', 'acquired']);
  assert.equal(out.inputHold?.state, 'held');
  assert.match(out.inputHold?.hold_ref as string, /^[0-9a-f]{16}$/);
  assert.equal(JSON.stringify(out.inputHold).includes('raw-hold-id'), false);
  assert.equal(JSON.stringify(out.inputHold).includes('alt'), false);
  const walText = readFileSync(wal, 'utf8');
  assert.equal(walText.includes('raw-hold-id'), false);
  assert.equal(walText.includes('"alt"'), false);
});

test('autonomy acquire-intent failure performs zero physical acquisition', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port }));
  (execute as unknown as { __unused?: never }).__unused = undefined;
  const original = journal.appendDurableInputHold.bind(journal);
  const restore = journal.appendDurableInputHold;
  journal.appendDurableInputHold = () => ({ ok: false, error: 'E_DISK_FULL' });
  try {
    const out = await execute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
    assert.equal(out.outcome, 'error');
    assert.equal(out.inputHold?.state, 'idle');
    assert.deepEqual(holds.calls, []);
  } finally {
    journal.appendDurableInputHold = restore;
    void original;
  }
});

test('autonomy acquired receipt failure never retries physical acquisition', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port }));
  const original = journal.appendDurableInputHold.bind(journal);
  let writes = 0;
  journal.appendDurableInputHold = event => {
    writes++;
    return writes === 1 ? original(event) : { ok: false, error: 'E_DISK_FULL' };
  };
  try {
    const out = await execute(action('hold_mouse', { button: 'right', ttl_ms: 1_000 }));
    assert.equal(out.outcome, 'error');
    assert.equal(out.inputHold?.state, 'acquire-unknown');
    assert.deepEqual(holds.calls, ['holdMouse:right:1000']);
    assert.deepEqual(events().map(event => event.event), ['acquire-intent']);
  } finally {
    journal.appendDurableInputHold = original;
  }
});

test('autonomy release resolves a restart-lost lease through active holds and closes the same lifecycle', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port }));
  await execute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  resetDurableInputHoldLeasesForTest();
  const out = await execute(action('release_hold', { hold_id: 'raw-hold-id' }));
  assert.equal(out.outcome, 'progress');
  assert.equal(out.inputHold?.state, 'released');
  const rows = events();
  assert.deepEqual(rows.map(event => event.event), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.equal(new Set(rows.map(event => event.holdLifecycleId)).size, 1);
  assert.ok(holds.calls.includes('getInputHolds'));
});

test('autonomy release failure and exception never report success', async () => {
  const failedHolds = inputHolds({ releaseHold: async holdId => ({ hold_id: holdId, released: false, reason: 'busy' }) });
  const failedExecute = createExecute(runtimeDeps({ inputHolds: failedHolds.port }));
  await failedExecute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  const failed = await failedExecute(action('release_hold', { hold_id: 'raw-hold-id' }));
  assert.equal(failed.outcome, 'error');
  assert.equal(failed.inputHold?.state, 'release-failed');

  journal.reset();
  journal.configure(true, path.join(dir, 'journal-2.jsonl'), 1000);
  wal = path.join(dir, 'journal-2.jsonl.wal');
  resetDurableInputHoldLeasesForTest();
  const thrownHolds = inputHolds({ releaseHold: async () => { throw new Error('secret exception text'); } });
  const thrownExecute = createExecute(runtimeDeps({ inputHolds: thrownHolds.port }));
  await thrownExecute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  const thrown = await thrownExecute(action('release_hold', { hold_id: 'raw-hold-id' }));
  assert.equal(thrown.outcome, 'error');
  assert.equal(thrown.inputHold?.state, 'release-unknown');
  assert.equal(JSON.stringify(thrown).includes('secret exception text'), false);
  assert.deepEqual(events().map(event => event.event), ['acquire-intent', 'acquired', 'release-intent']);
});

test('autonomy run-end cleanup writes explicit release receipts for owned leases', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port }));
  await execute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  await execute.releaseInputHolds('run-cleanup');
  assert.deepEqual(events().map(event => event.event), ['acquire-intent', 'acquired', 'release-intent', 'released']);
  assert.equal(holds.calls.filter(call => call === 'releaseHold:raw-hold-id').length, 1);
});

test('autonomy release-all writes a batch lifecycle without raw lease ids', async () => {
  const holds = inputHolds();
  const execute = createExecute(runtimeDeps({ inputHolds: holds.port }));
  await execute(action('hold_key', { key: 'alt', ttl_ms: 1_000 }));
  const out = await execute(action('release_all_holds', { reason: 'workflow-complete' }));
  assert.equal(out.outcome, 'progress');
  assert.equal(out.inputHold?.state, 'released');
  assert.deepEqual(events().map(event => event.event), ['acquire-intent', 'acquired', 'release-all-intent', 'release-all-completed']);
  assert.equal(readFileSync(wal, 'utf8').includes('raw-hold-id'), false);
});
