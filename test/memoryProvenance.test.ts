import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryProvenanceLedger,
  digestMemoryProvenanceContent,
  verifyMemoryProvenanceSnapshot,
  type MemoryProvenanceInput,
} from '../src/memoryProvenance.ts';

const CONTENT = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function input(overrides: Partial<MemoryProvenanceInput> = {}): MemoryProvenanceInput {
  return {
    version: 1,
    id: 'memory-1',
    origin: 'user',
    parents: [],
    contentDigest: CONTENT,
    createdAt: 100,
    evidenceRefs: [],
    ...overrides,
  };
}

function binding(record: { id: string; digest: string; contentDigest: string }) {
  return { nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest };
}

test('memory provenance: trusted, unknown, and external authority propagate through derivation DAG', () => {
  const ledger = new MemoryProvenanceLedger();
  const user = ledger.register(input({ id: 'user', origin: 'user' }));
  const external = ledger.register(input({ id: 'external', origin: 'external', contentDigest: OTHER }));
  const tool = ledger.register(input({ id: 'tool', origin: 'tool', contentDigest: OTHER }));
  assert.equal(user.record?.authority, 'trusted');
  assert.equal(external.record?.authority, 'external');
  assert.equal(tool.record?.authority, 'unknown');

  const derived = ledger.register(input({ id: 'derived', origin: 'system', parents: ['user', 'external'] }));
  assert.equal(derived.record?.authority, 'external');
  const unknownChild = ledger.register(input({ id: 'unknown-child', origin: 'system', parents: ['tool'] }));
  assert.equal(unknownChild.record?.authority, 'unknown');
  assert.equal(ledger.summary().derivations, 2);
});

test('memory provenance: duplicate IDs are idempotent only for identical canonical input', () => {
  const ledger = new MemoryProvenanceLedger();
  const first = ledger.register(input());
  assert.equal(first.ok, true);
  assert.equal(ledger.register(input()).record?.digest, first.record?.digest);
  assert.equal(ledger.register(input({ contentDigest: OTHER })).reasonCode, 'duplicate-record');
  assert.equal(ledger.register(input({ id: 'child', parents: ['missing'] })).reasonCode, 'parent-not-found');
  assert.equal(ledger.register(input({ id: 'bad', parents: ['child'] })).reasonCode, 'parent-not-found');
});

test('memory provenance: sensitive actions require trusted exact-content authority; benign recall remains usable', () => {
  const ledger = new MemoryProvenanceLedger();
  const trusted = ledger.register(input({ id: 'trusted' })).record!;
  const external = ledger.register(input({ id: 'external', origin: 'external', contentDigest: OTHER })).record!;
  const unknown = ledger.register(input({ id: 'unknown', origin: 'agent', contentDigest: OTHER })).record!;

  assert.equal(ledger.authorize({ riskTier: 'destructive', memoryReferenced: true, uses: [binding(trusted)] }).reasonCode, 'allowed');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [binding(external)] }).reasonCode, 'external-ancestry');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [binding(unknown)] }).reasonCode, 'unknown-provenance');
  assert.equal(ledger.authorize({ riskTier: 'benign', memoryReferenced: true, uses: [binding(external)] }).allowed, true);
  assert.equal(ledger.authorize({ riskTier: 'benign', memoryReferenced: true, uses: [] }).reasonCode, 'benign-recall');
  assert.equal(ledger.authorize({ riskTier: 'destructive', memoryReferenced: false, uses: [] }).reasonCode, 'no-memory-use');
});

test('memory provenance: missing, malformed, node-digest, and content-digest failures fail closed', () => {
  const ledger = new MemoryProvenanceLedger();
  const trusted = ledger.register(input()).record!;
  const use = binding(trusted);
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [] }).reasonCode, 'provenance-missing');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [{ ...use, nodeId: 'missing' }] }).reasonCode, 'memory-not-found');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [{ ...use, nodeDigest: OTHER }] }).reasonCode, 'node-digest-mismatch');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [{ ...use, contentDigest: OTHER }] }).reasonCode, 'memory-content-mismatch');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: {} }).reasonCode, 'invalid-memory-use');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [{ ...use, extra: true }] }).reasonCode, 'invalid-memory-use');
});

test('memory provenance: snapshot round-trip is deterministic, secret-safe, and tamper-evident', () => {
  const ledger = new MemoryProvenanceLedger();
  const trusted = ledger.register(input()).record!;
  ledger.register(input({ id: 'derived', origin: 'system', parents: ['memory-1'], contentDigest: OTHER }));
  ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [binding(trusted)] });
  const snapshot = ledger.snapshot();
  assert.equal(verifyMemoryProvenanceSnapshot(snapshot), true);
  assert.deepEqual(snapshot, ledger.snapshot());
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET-TARGET|SECRET-RATIONALE|password=|api[_-]?key=/i);

  const restored = new MemoryProvenanceLedger();
  assert.equal(restored.restore(snapshot), true);
  assert.deepEqual(restored.snapshot(), snapshot);

  const tampered = structuredClone(snapshot);
  tampered.records[0]!.authority = 'external';
  assert.equal(verifyMemoryProvenanceSnapshot(tampered), false);
  const reordered = { ...snapshot, records: [...snapshot.records].reverse() };
  if (reordered.records.length > 1) assert.equal(verifyMemoryProvenanceSnapshot(reordered), true, 'record order is canonicalized');
});

test('memory provenance: content digest is canonical and independent of object key order', () => {
  assert.equal(
    digestMemoryProvenanceContent({ a: 1, b: { c: 2, d: 3 } }),
    digestMemoryProvenanceContent({ b: { d: 3, c: 2 }, a: 1 }),
  );
});
