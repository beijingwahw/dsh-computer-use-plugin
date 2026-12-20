import { test } from 'node:test';
import { runDistProbe } from './lib/distProbe.ts';

test('dist memory attestation: Merkle proofs and Ed25519 envelopes verify and reject tampering', () => {
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const attestationUrl = new URL('../dist/memoryProvenanceAttestation.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    import { generateKeyPairSync } from 'node:crypto';
    const { MemoryProvenanceLedger } = await import(${JSON.stringify(memoryUrl)});
    const {
      memoryProvenanceMerkleRoot, memoryProvenanceMerkleProof, verifyMemoryProvenanceMerkleProof,
      createNodeEd25519Signer, createNodeEd25519Verifier, attestMemoryProvenanceEnvelope,
      verifyMemoryProvenanceEnvelope,
    } = await import(${JSON.stringify(attestationUrl)});
    const ledger = new MemoryProvenanceLedger();
    for (let i = 0; i < 5; i++) ledger.register({
      version: 1, id: 'record-' + i, origin: 'system', parents: i ? ['record-' + (i - 1)] : [],
      contentDigest: String(i + 1).repeat(64), createdAt: 100 + i, evidenceRefs: [],
    });
    const snapshot = ledger.snapshot();
    const root = memoryProvenanceMerkleRoot(snapshot.records);
    for (let i = 0; i < snapshot.records.length; i++) {
      const proof = memoryProvenanceMerkleProof(snapshot.records, i);
      assert.ok(proof);
      assert.equal(verifyMemoryProvenanceMerkleProof(proof, root, snapshot.records.length), true);
    }
    const pair = generateKeyPairSync('ed25519');
    const signer = createNodeEd25519Signer(pair.privateKey);
    const verifier = createNodeEd25519Verifier(pair.publicKey);
    assert.ok(signer && verifier);
    const envelope = attestMemoryProvenanceEnvelope(snapshot, signer, 100);
    assert.ok(envelope);
    assert.equal(verifyMemoryProvenanceEnvelope(envelope, verifier), true);
    const tampered = structuredClone(envelope);
    tampered.snapshot.records[0].origin = 'external';
    assert.equal(verifyMemoryProvenanceEnvelope(tampered, verifier), false);
    assert.doesNotMatch(JSON.stringify(envelope), /PRIVATE KEY|BEGIN PRIVATE/);
  `);
});

test('dist memory attestation: atomic store restores only verified public envelopes', () => {
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const attestationUrl = new URL('../dist/memoryProvenanceAttestation.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    import { generateKeyPairSync } from 'node:crypto';
    import { mkdtemp, rm } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    const { MemoryProvenanceLedger } = await import(${JSON.stringify(memoryUrl)});
    const {
      createNodeEd25519Signer, createNodeEd25519Verifier, attestMemoryProvenanceEnvelope,
      createMemoryProvenanceAttestationFileStore, loadVerifiedMemoryProvenanceEnvelope,
      restoreAttestedMemoryProvenance,
    } = await import(${JSON.stringify(attestationUrl)});
    const dir = await mkdtemp(join(tmpdir(), 'dsh-dist-memory-attestation-'));
    try {
      const ledger = new MemoryProvenanceLedger();
      ledger.register({ version: 1, id: 'trusted', origin: 'system', parents: [], contentDigest: 'a'.repeat(64), createdAt: 100, evidenceRefs: [] });
      const pair = generateKeyPairSync('ed25519');
      const signer = createNodeEd25519Signer(pair.privateKey);
      const verifier = createNodeEd25519Verifier(pair.publicKey);
      assert.ok(signer && verifier);
      const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), signer, 100);
      assert.ok(envelope);
      const store = createMemoryProvenanceAttestationFileStore(join(dir, 'proof.json'));
      assert.equal(store.save(envelope).ok, true);
      const loaded = loadVerifiedMemoryProvenanceEnvelope(store, verifier);
      assert.deepEqual(loaded, envelope);
      const restored = new MemoryProvenanceLedger();
      assert.equal(restoreAttestedMemoryProvenance(restored, loaded, verifier), true);
      assert.deepEqual(restored.snapshot(), ledger.snapshot());
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  `);
});
