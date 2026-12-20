import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  runActionLifecycle,
  runActionLifecycleDeferred,
  type ActionLifecycleDurabilitySummary,
} from '../src/actionLifecycle.ts';
import { recoverDurableActionLifecycleEvents, type DurableActionLifecycleEvent } from '../src/actionLifecycleJournal.ts';
import { flushJournal, journal, readDurableActionLifecycleWal } from '../src/journal.ts';
import { createScrollPageTool } from '../src/tools/scrollPage.ts';
import { replayOneLifecycle } from '../src/tools/replayActions.ts';
import { system } from '../src/system.ts';
import type { Config } from '../src/config.ts';

let dir = '';
let wal = '';
const originalAppend = journal.appendDurableActionLifecycle.bind(journal);
const originalScroll = system.scroll.bind(system);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-durable-lifecycle-'));
  wal = path.join(dir, 'journal.jsonl.wal');
  journal.reset();
  journal.configure(true, path.join(dir, 'journal.jsonl'), 1000);
});

afterEach(() => {
  journal.appendDurableActionLifecycle = originalAppend;
  system.scroll = originalScroll;
  flushJournal();
  journal.reset();
  journal.configure(true, '', 1000);
  rmSync(dir, { recursive: true, force: true });
});

function rows(): DurableActionLifecycleEvent[] {
  return readDurableActionLifecycleWal(wal).rows.map(row => row.event);
}

function summaryOf(value: ActionLifecycleDurabilitySummary | undefined): ActionLifecycleDurabilitySummary {
  assert.ok(value);
  return value;
}

const base = {
  dangerous: false,
  actionKey: 'click:ok',
  dryRun: false,
  verifyActions: true,
  allowUnverifiedDangerous: false,
  durable: true,
  runId: '0123456789abcdef',
  targetHint: { tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:0' },
} as const;

test('durable lifecycle is default-off and writes ordered intent/boundary/settlement when enabled', async () => {
  const off = await runActionLifecycle({
    ...base, durable: false,
    dispatch: async boundary => { boundary.markDispatched(); return 'ok'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(off.durability, undefined);
  assert.equal(rows().length, 0);

  const on = await runActionLifecycle({
    ...base,
    dispatch: async boundary => { boundary.markDispatched(); return 'ok'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(on.ok, true);
  assert.deepEqual(summaryOf(on.durability), {
    lifecycleId: summaryOf(on.durability).lifecycleId, intent: true, boundary: true, settlement: true,
  });
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary', 'settlement']);
  assert.deepEqual(rows().map(event => event.runId), ['0123456789abcdef', '0123456789abcdef', '0123456789abcdef']);
  const recovery = recoverDurableActionLifecycleEvents(readDurableActionLifecycleWal(wal).rows);
  assert.equal(recovery.lifecycles[0]?.classification, 'settled');
});

test('durable lifecycle rejects malformed runId before prepare or dispatch', async () => {
  let prepareCalls = 0;
  let dispatchCalls = 0;
  const out = await runActionLifecycle({
    ...base,
    runId: 'raw-pilot-token',
    prepare: async () => { prepareCalls++; return {}; },
    dispatch: async () => { dispatchCalls++; return 'must-not-dispatch'; },
  });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'invalid-run-id');
  assert.equal(prepareCalls, 0);
  assert.equal(dispatchCalls, 0);
  assert.equal(summaryOf(out.durability).intent, false);
  assert.equal(rows().length, 0);
});

test('durable intent failure aborts before prepare, reserve, dispatch or settlement', async () => {
  let prepareCalls = 0;
  let dispatchCalls = 0;
  journal.appendDurableActionLifecycle = () => ({ ok: false, error: 'E_DISK_FULL' });
  const out = await runActionLifecycle({
    ...base,
    prepare: async () => { prepareCalls++; return {}; },
    dispatch: async () => { dispatchCalls++; return 'must-not-dispatch'; },
  });
  assert.equal(out.ok, false);
  assert.equal(out.error, 'durable-wal-write-failed');
  assert.equal(out.settlement, 'not-applicable');
  assert.equal(prepareCalls, 0);
  assert.equal(dispatchCalls, 0);
  assert.equal(summaryOf(out.durability).intent, false);
  assert.equal(rows().length, 0);
});

test('durable boundary failure prevents the physical dispatch and records an aborted settlement', async () => {
  let physicalCalls = 0;
  journal.appendDurableActionLifecycle = event => event.stage === 'boundary'
    ? { ok: false, error: 'E_DISK_FULL' }
    : originalAppend(event);
  const out = await runActionLifecycle({
    ...base,
    dispatch: async boundary => { boundary.markDispatched(); physicalCalls++; return 'must-not-dispatch'; },
  });
  assert.equal(out.ok, false);
  assert.equal(physicalCalls, 0);
  assert.equal(out.boundaryCrossed, false);
  assert.equal(out.settlement, 'not-applicable');
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'settlement']);
  assert.equal(rows()[1]?.boundaryCrossed, false);
});

test('durable settlement failure preserves the real outcome and leaves an interrupted recovery record', async () => {
  journal.appendDurableActionLifecycle = event => event.stage === 'settlement'
    ? { ok: false, error: 'E_DISK_FULL' }
    : originalAppend(event);
  const out = await runActionLifecycle({
    ...base,
    dispatch: async boundary => { boundary.markDispatched(); return 'ok'; },
    verify: async () => ({ verified: true, available: true }),
  });
  assert.equal(out.ok, true);
  assert.equal(out.settlement, 'not-applicable');
  assert.equal(summaryOf(out.durability).settlement, false);
  assert.equal(summaryOf(out.durability).error, 'durable-wal-write-failed');
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary']);
  const recovery = recoverDurableActionLifecycleEvents(readDurableActionLifecycleWal(wal).rows);
  assert.equal(recovery.lifecycles[0]?.classification, 'interrupted-post-boundary');
});

test('deferred durable lifecycle waits for one idempotent finalization', async () => {
  const out = await runActionLifecycleDeferred({
    ...base,
    dispatch: async boundary => { boundary.markDispatched(); return 'ok'; },
  });
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary']);
  const finalized = out.finalize({ worldVerified: true, available: true });
  const repeated = out.finalize({ worldVerified: false, available: true, reason: 'must-not-rewrite' });
  assert.equal(finalized, repeated);
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary', 'settlement']);
  assert.equal(summaryOf(finalized.durability).settlement, true);
});

test('durable events preserve dry-run semantics and exclude raw tokens and exception text', async () => {
  const out = await runActionLifecycle({
    ...base,
    dryRun: true,
    token: 'raw-secret-token',
    dispatch: async boundary => { boundary.markDispatched(); throw new Error('https://secret.example/token'); },
  });
  assert.equal(out.ok, false);
  const text = readFileSync(wal, 'utf8');
  assert.equal(text.includes('raw-secret-token'), false);
  assert.equal(text.includes('secret.example'), false);
  const events = rows();
  assert.equal(events[0]?.dryRun, true);
  assert.equal(events[0]?.tokenId?.length, 8);
  assert.equal(events[2]?.reasonCode, 'dispatch-failed');
});

test('live scroll_page tool propagates the durable flag through a real lifecycle', async () => {
  system.scroll = (async (...args: unknown[]) => { await (args[3] as (() => Promise<unknown>) | undefined)?.(); }) as typeof system.scroll;
  const tool = createScrollPageTool({
    dryRun: true,
    verifyActions: false,
    actionSpineLifecycle: true,
    actionSpineLifecycleDurable: true,
    actionSettleMs: 1,
  } as Config);
  const output = await (tool as unknown as { execute: (args: unknown) => Promise<string> }).execute({ direction: 'down', amount: 1 });
  assert.equal(JSON.parse(output).status, 'SUCCESS');
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary', 'settlement']);
  assert.equal(rows()[0]?.actionKey, 'scroll:down:1');
});

test('live replay lifecycle propagates durability and settles only on explicit finalization', async () => {
  system.scroll = (async (...args: unknown[]) => { await (args[3] as (() => Promise<unknown>) | undefined)?.(); }) as typeof system.scroll;
  const stepped = await replayOneLifecycle(
    { tool: 'scroll_page', args: { direction: 'down', amount: 1 } },
    { actionSpineLifecycle: true, actionSpineLifecycleDurable: true, verifyActions: false, dryRun: false },
  );
  assert.ok(stepped.lifecycle);
  assert.equal(stepped.lifecycle.boundaryCrossed, true);
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary']);
  stepped.lifecycle.finalize({ worldVerified: null, available: false, reason: 'test-finalize' });
  assert.deepEqual(rows().map(event => event.stage), ['intent', 'boundary', 'settlement']);
});

test('all migrated tool, replay and autonomy paths forward the durable config flag', () => {
  const sources: Array<[string, RegExp]> = [
    ['../src/tools/clickMouse.ts', /durable: config\.actionSpineLifecycleDurable === true/],
    ['../src/tools/dragMouse.ts', /durable: config\.actionSpineLifecycleDurable === true/],
    ['../src/tools/clickElement.ts', /durable: config\.actionSpineLifecycleDurable === true/],
    ['../src/tools/typeText.ts', /durable: config\.actionSpineLifecycleDurable === true/],
    ['../src/tools/scrollPage.ts', /durable: config\.actionSpineLifecycleDurable === true/],
    ['../src/tools/pressHotkey.ts', /durable: config\?\.actionSpineLifecycleDurable === true/],
    ['../src/replayGate.ts', /durable: config\.actionSpineLifecycleDurable === true/],
    ['../src/tools/replayActions.ts', /durable: config\?\.actionSpineLifecycleDurable === true/],
    ['../src/autonomy/runtime.ts', /durable: deps\.actionSpineLifecycleDurable === true/],
    ['../src/autonomy/runtime.ts', /runId: deps\.lifecycleRunId/],
  ];
  for (const [file, pattern] of sources) {
    assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), pattern, file);
  }
  assert.match(readFileSync(new URL('../src/config.ts', import.meta.url), 'utf8'), /actionSpineLifecycleDurable: Schema\.boolean\(\)\.default\(false\)/);
});
