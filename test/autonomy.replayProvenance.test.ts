import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { journal } from '../src/journal.ts';
import { notary } from '../src/notary/index.ts';
import { createReplayActionsTool } from '../src/tools/replayActions.ts';
import {
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
  type MemoryProvenanceBinding,
} from '../src/memoryProvenance.ts';
import {
  bindJournalRangeProvenance,
  journalRangeDigest,
  resetReplayProvenanceForTests,
} from '../src/replayProvenance.ts';

const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;

function config(overrides: Partial<Config> = {}): Config {
  return resolve({
    dryRun: false,
    enableApprovalGate: false,
    enableRiskGate: false,
    verifyActions: false,
    enableNotarizationLock: false,
    enableOcr: false,
    autoRemember: false,
    regionVerifyRadius: 0,
    clickFocusGuard: false,
    enableInteractivityProbe: false,
    actionSpineLifecycle: false,
    replayMaxSteps: 20,
    enableJournal: true,
    autonomyReplayProvenance: true,
    ...overrides,
  });
}

async function seed(target = 'Delete report') {
  await journal.append({
    ts: 100,
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: target },
    status: 'SUCCESS',
    thought: 'recorded action',
  });
}

function register(id: string, contentDigest: string, origin: 'system' | 'external' = 'system', parents: string[] = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.record!;
}

function bind(record: ReturnType<typeof register>) {
  const provenance: MemoryProvenanceBinding = {
    nodeId: record.id,
    nodeDigest: record.digest,
    contentDigest: record.contentDigest,
  };
  assert.equal(bindJournalRangeProvenance(0, 0, provenance).ok, true);
  return provenance;
}

async function replay(overrides: Partial<Config> = {}) {
  const tool = createReplayActionsTool(config(overrides)) as unknown as { execute: (a: unknown) => Promise<string> };
  return JSON.parse(await tool.execute({ confirm: true }));
}

beforeEach(() => {
  journal.reset();
  notary.reset();
  resetMemoryProvenanceForTests();
  resetReplayProvenanceForTests();
});

afterEach(() => {
  journal.reset();
});

test('replay_actions provenance: default off preserves legacy dispatch and output shape', async t => {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });
  await seed();
  bind(register('external-range', journalRangeDigest(0, 0), 'external'));
  const out = await replay({ autonomyReplayProvenance: false });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(clicks, 1);
  assert.equal(Object.hasOwn(out.state_anchor, 'replay_provenance'), false);
});

test('replay_actions provenance: external, derived-external, unknown, and range drift block before dispatch', async t => {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });

  await seed();
  bind(register('external-range', journalRangeDigest(0, 0), 'external'));
  const external = await replay();
  assert.equal(external.state_anchor.error, 'replay-provenance-rejected');
  assert.equal(external.state_anchor.reason_code, 'external-ancestry');

  journal.reset();
  resetReplayProvenanceForTests();
  await seed();
  const derivedDigest = journalRangeDigest(0, 0);
  register('external-parent', derivedDigest, 'external');
  bind(register('derived-range', derivedDigest, 'system', ['external-parent']));
  const derived = await replay();
  assert.equal(derived.state_anchor.reason_code, 'external-ancestry');

  journal.reset();
  resetReplayProvenanceForTests();
  await seed();
  const unknown = await replay();
  assert.equal(unknown.state_anchor.reason_code, 'provenance-missing');

  journal.reset();
  resetReplayProvenanceForTests();
  await seed();
  const provenance = bind(register('trusted-range', journalRangeDigest(0, 0)));
  journal.list()[0]!.args.target_description = 'Send report';
  const drifted = await replay();
  assert.equal(drifted.state_anchor.reason_code, 'memory-content-mismatch');
  assert.equal(drifted.state_anchor.range_digest, journalRangeDigest(0, 0));
  assert.notEqual(drifted.state_anchor.range_digest, provenance.contentDigest);
  assert.equal(clicks, 0);
});

test('replay_actions provenance: trusted destructive and benign external ranges remain usable', async t => {
  let clicks = 0;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 100, height: 100 }));
  t.mock.method(system, 'clickMouse', async () => { clicks++; });

  await seed();
  bind(register('trusted-range', journalRangeDigest(0, 0)));
  const trusted = await replay();
  assert.equal(trusted.status, 'SUCCESS');
  assert.equal(trusted.state_anchor.replay_provenance.authority, 'trusted');
  assert.equal(clicks, 1);

  journal.reset();
  await seed('Open report');
  bind(register('external-benign', journalRangeDigest(0, 0), 'external'));
  const benign = await replay();
  assert.equal(benign.status, 'SUCCESS');
  assert.equal(benign.state_anchor.replay_provenance.reason_code, 'benign-recall');
  assert.equal(clicks, 2);
});
