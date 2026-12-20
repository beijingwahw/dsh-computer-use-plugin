import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { journal } from '../src/journal.ts';
import {
  MemoryProvenanceLedger,
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
} from '../src/memoryProvenance.ts';
import {
  authorizeJournalReplayProvenance,
  bindJournalRangeProvenance,
  journalRangeDigest,
  replayProvenanceSummary,
  resetReplayProvenanceForTests,
} from '../src/replayProvenance.ts';

const CONFIG = { dangerPatterns: 'delete,删除,send,发送', riskPatterns: 'password,密码,secret' };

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

function binding(record: { id: string; digest: string; contentDigest: string }) {
  return { nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest };
}

beforeEach(() => {
  journal.reset();
  resetMemoryProvenanceForTests();
  resetReplayProvenanceForTests();
});

test('replay provenance: range digest is canonical, bounded, and sensitive to exact content', async () => {
  await seed();
  const first = journalRangeDigest(0, 0);
  assert.match(first, /^[a-f0-9]{64}$/);
  assert.equal(first, journalRangeDigest(0, 0));
  assert.throws(() => journalRangeDigest(-1, 0), /invalid journal action range/);
  assert.throws(() => journalRangeDigest(1, 0), /invalid journal action range/);
  assert.throws(() => journalRangeDigest(0, 1), /invalid journal action range/);
  journal.list()[0]!.args.target_description = 'Open report';
  assert.notEqual(first, journalRangeDigest(0, 0));
});

test('replay provenance: host binding is exact, idempotent, and rejects conflicts', async () => {
  await seed();
  const rangeDigest = journalRangeDigest(0, 0);
  const record = register('trusted-range', rangeDigest);
  const provenance = binding(record);
  assert.equal(bindJournalRangeProvenance(0, 0, provenance).ok, true);
  assert.equal(bindJournalRangeProvenance(0, 0, provenance).ok, true);
  assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG }).decision.reasonCode, 'allowed');
  assert.equal(bindJournalRangeProvenance(0, 0, { ...provenance, contentDigest: 'f'.repeat(64) }).reasonCode, 'range-digest-mismatch');
  assert.equal(bindJournalRangeProvenance(0, 0, binding(register('other-range', rangeDigest))).reasonCode, 'duplicate-binding');
  assert.equal(replayProvenanceSummary().bindings, 1);
});

test('replay provenance: sensitive replay requires trusted authority and range drift fails closed', async () => {
  await seed();
  const rangeDigest = journalRangeDigest(0, 0);
  assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG }).decision.reasonCode, 'provenance-missing');

  const external = register('external-range', rangeDigest, 'external');
  assert.equal(bindJournalRangeProvenance(0, 0, binding(external)).ok, true);
  assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG }).decision.reasonCode, 'external-ancestry');

  resetReplayProvenanceForTests();
  const trusted = register('trusted-range', rangeDigest);
  assert.equal(bindJournalRangeProvenance(0, 0, binding(trusted)).ok, true);
  assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG }).decision.reasonCode, 'allowed');

  journal.list()[0]!.args.target_description = 'Send report';
  const drifted = authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG });
  assert.equal(drifted.decision.reasonCode, 'memory-content-mismatch');
  assert.equal(drifted.ok, false);
});

test('replay provenance: derived external ancestry propagates and benign recall remains usable', async () => {
  await seed('Open report');
  const rangeDigest = journalRangeDigest(0, 0);
  register('external-parent', rangeDigest, 'external');
  const derived = register('derived-range', rangeDigest, 'system', ['external-parent']);
  assert.equal(bindJournalRangeProvenance(0, 0, binding(derived)).ok, true);
  assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG }).decision.reasonCode, 'benign-recall');
  assert.equal(authorizeJournalReplayProvenance({ from: 0, to: 0, config: CONFIG }).ok, true);
});

test('replay provenance: independent ledger snapshots remain deterministic and secret-safe', () => {
  const ledger = new MemoryProvenanceLedger();
  const record = ledger.register({
    version: 1, id: 'range', origin: 'system', parents: [], contentDigest: 'a'.repeat(64), createdAt: 100, evidenceRefs: [],
  }).record!;
  assert.equal(ledger.authorize({
    riskTier: 'destructive', memoryReferenced: true,
    uses: [{ nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest }],
  }).allowed, true);
  assert.doesNotMatch(JSON.stringify(ledger.snapshot()), /Delete report|Open report|password/);
});
