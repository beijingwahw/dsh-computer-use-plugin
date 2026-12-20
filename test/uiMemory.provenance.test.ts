import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landmarkContentDigest, uiMemory } from '../src/uiMemory.ts';
import {
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
  type MemoryProvenanceBinding,
} from '../src/memoryProvenance.ts';

function trustedBinding(landmark: ReturnType<typeof uiMemory.remember>): MemoryProvenanceBinding {
  const contentDigest = landmarkContentDigest(landmark);
  const registered = memoryProvenanceLedger.register({
    version: 1,
    id: `ui-${landmark.id}-${contentDigest.slice(0, 12)}`,
    origin: 'system',
    parents: [],
    contentDigest,
    createdAt: 100,
    evidenceRefs: [],
  });
  assert.equal(registered.ok, true);
  return { nodeId: registered.record!.id, nodeDigest: registered.record!.digest, contentDigest };
}

test('ui memory provenance: exact host binding attaches and survives outcome counters', () => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  const landmark = uiMemory.remember('Trusted button', 0.4, 0.6);
  const provenance = trustedBinding(landmark);
  assert.equal(uiMemory.bindProvenance(landmark.id, provenance), true);
  assert.deepEqual(uiMemory.get(landmark.id)?.provenance, provenance);
  uiMemory.reportOutcome(landmark.id, false);
  uiMemory.reportOutcome(landmark.id, true);
  assert.deepEqual(uiMemory.get(landmark.id)?.provenance, provenance);
});

test('ui memory provenance: semantic updates and tips invalidate old authority', () => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  const landmark = uiMemory.remember('Mutable button', 0.4, 0.6);
  const provenance = trustedBinding(landmark);
  assert.equal(uiMemory.bindProvenance(landmark.id, provenance), true);
  assert.equal(uiMemory.setTip(landmark.id, 'new instruction'), true);
  assert.equal(uiMemory.get(landmark.id)?.provenance, undefined);
  assert.equal(uiMemory.bindProvenance(landmark.id, provenance), false);

  const second = trustedBinding(uiMemory.get(landmark.id)!);
  assert.equal(uiMemory.bindProvenance(landmark.id, second), true);
  uiMemory.remember('Mutable button', 0.405, 0.598);
  assert.equal(uiMemory.get(landmark.id)?.provenance, undefined, 'model reinforcement must not launder trusted provenance');
});

test('ui memory provenance: restore keeps only well-formed exact-content bindings', () => {
  uiMemory.reset();
  resetMemoryProvenanceForTests();
  const landmark = uiMemory.remember('Restored button', 0.4, 0.6);
  const provenance = trustedBinding(landmark);
  assert.equal(uiMemory.bindProvenance(landmark.id, provenance), true);
  const dump = uiMemory.dump();
  uiMemory.reset();
  uiMemory.restore(dump);
  assert.deepEqual(uiMemory.get(landmark.id)?.provenance, provenance);

  const tampered = structuredClone(dump);
  tampered.landmarks[0]!.provenance = { ...provenance, contentDigest: 'f'.repeat(64) };
  uiMemory.restore(tampered);
  assert.equal(uiMemory.get(landmark.id)?.provenance, undefined);
});
