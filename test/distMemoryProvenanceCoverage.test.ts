import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  MemoryProvenanceLedger,
  digestMemoryProvenanceContent,
  resetMemoryProvenance,
  verifyMemoryProvenanceSnapshot,
} = require('../dist/memoryProvenance.js');
const { uiMemory, landmarkContentDigest } = require('../dist/uiMemory.js');

const CONTENT = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

function input(overrides: Record<string, unknown> = {}) {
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

test('dist memory provenance: authority propagation and exact-content authorization are deterministic', () => {
  const ledger = new MemoryProvenanceLedger();
  const trusted = ledger.register(input()).record;
  const external = ledger.register(input({ id: 'external', origin: 'external', contentDigest: OTHER })).record;
  const derived = ledger.register(input({ id: 'derived', origin: 'system', parents: ['external'], contentDigest: OTHER })).record;
  assert.equal(trusted.authority, 'trusted');
  assert.equal(external.authority, 'external');
  assert.equal(derived.authority, 'external');
  const use = { nodeId: trusted.id, nodeDigest: trusted.digest, contentDigest: trusted.contentDigest };
  assert.equal(ledger.authorize({ riskTier: 'destructive', memoryReferenced: true, uses: [use] }).reasonCode, 'allowed');
  assert.equal(ledger.authorize({ riskTier: 'benign', memoryReferenced: true, uses: [{ ...use, nodeId: 'external', nodeDigest: external.digest, contentDigest: OTHER }] }).reasonCode, 'benign-recall');
  assert.equal(ledger.authorize({ riskTier: 'sensitive', memoryReferenced: true, uses: [{ ...use, contentDigest: OTHER }] }).reasonCode, 'memory-content-mismatch');
});

test('dist memory provenance: snapshots verify, round-trip, and reject tampering', () => {
  const ledger = new MemoryProvenanceLedger();
  ledger.register(input());
  ledger.register(input({ id: 'derived', origin: 'system', parents: ['memory-1'], contentDigest: OTHER }));
  const snapshot = ledger.snapshot();
  assert.equal(verifyMemoryProvenanceSnapshot(snapshot), true);
  const restored = new MemoryProvenanceLedger();
  assert.equal(restored.restore(snapshot), true);
  assert.deepEqual(restored.snapshot(), snapshot);
  const tampered = structuredClone(snapshot);
  tampered.records[0].authority = 'external';
  assert.equal(verifyMemoryProvenanceSnapshot(tampered), false);
  assert.doesNotMatch(JSON.stringify(snapshot), /SECRET-TARGET|SECRET-RATIONALE|password=/);
});

test('dist ui memory: provenance binds exact content and semantic updates invalidate it', () => {
  uiMemory.reset();
  resetMemoryProvenance();
  const landmark = uiMemory.remember('Trusted button', 0.4, 0.6);
  const contentDigest = landmarkContentDigest(landmark);
  assert.equal(contentDigest, digestMemoryProvenanceContent({
    description: landmark.description,
    appHint: undefined,
    sceneHash: undefined,
    regionHash: undefined,
    regionHashOrigin: undefined,
    regionRadius: undefined,
    surface: undefined,
    display: undefined,
    normalized: landmark.normalized,
    tips: undefined,
  }));
  const record = resetMemoryProvenanceLedgerRegister(contentDigest);
  assert.equal(uiMemory.bindProvenance(landmark.id, { nodeId: record.id, nodeDigest: record.digest, contentDigest }), true);
  assert.equal(uiMemory.setTip(landmark.id, 'changed'), true);
  assert.equal(uiMemory.get(landmark.id).provenance, undefined);
});

function resetMemoryProvenanceLedgerRegister(contentDigest: string) {
  const ledger = new MemoryProvenanceLedger();
  return ledger.register(input({ contentDigest })).record;
}
