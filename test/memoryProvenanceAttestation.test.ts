import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MemoryProvenanceLedger,
  memoryProvenanceLedger,
  resetMemoryProvenanceForTests,
} from '../src/memoryProvenance.ts';
import {
  attestMemoryProvenanceEnvelope,
  createMemoryProvenanceAttestationFileStore,
  createNodeEd25519Signer,
  createNodeEd25519Verifier,
  loadVerifiedMemoryProvenanceEnvelope,
  memoryProvenanceMerkleProof,
  memoryProvenanceMerkleRoot,
  restoreAttestedMemoryProvenance,
  verifyMemoryProvenanceEnvelope,
  verifyMemoryProvenanceMerkleProof,
} from '../src/memoryProvenanceAttestation.ts';

function snapshotWithRecords(count = 3): MemoryProvenanceLedger {
  const ledger = new MemoryProvenanceLedger();
  for (let i = 0; i < count; i++) {
    const result = ledger.register({
      version: 1,
      id: `record-${i}`,
      origin: 'system',
      parents: i === 0 ? [] : [`record-${i - 1}`],
      contentDigest: String(i + 1).repeat(64),
      createdAt: 100 + i,
      evidenceRefs: [],
    });
    assert.equal(result.ok, true);
  }
  return ledger;
}

function keys() {
  return generateKeyPairSync('ed25519');
}

beforeEach(() => {
  resetMemoryProvenanceForTests();
});

test('memory attestation: RFC-6962 roots and inclusion proofs are deterministic and tamper-evident', () => {
  const records = ['a', 'b', 'c', 'd', 'e'].map(value => ({ digest: value.repeat(64) }));
  const root = memoryProvenanceMerkleRoot(records);
  assert.match(root, /^[a-f0-9]{64}$/);
  assert.equal(root, memoryProvenanceMerkleRoot(records));
  assert.equal(memoryProvenanceMerkleRoot([]), createHash('sha256').update('').digest('hex'));
  for (let index = 0; index < records.length; index++) {
    const proof = memoryProvenanceMerkleProof(records, index);
    assert.ok(proof);
    assert.equal(verifyMemoryProvenanceMerkleProof(proof, root, records.length), true);
    const tampered = structuredClone(proof);
    if (tampered.path.length > 0) tampered.path[0]!.hash = 'f'.repeat(64);
    else tampered.leaf = 'f'.repeat(64);
    assert.equal(verifyMemoryProvenanceMerkleProof(tampered, root, records.length), false);
  }
  assert.equal(memoryProvenanceMerkleProof(records, 9), null);
  assert.equal(verifyMemoryProvenanceMerkleProof({ index: 0, treeSize: 1, leaf: 'a'.repeat(64), path: [] }, root, 5), false);
});

test('memory attestation: Ed25519 envelope verifies only for the exact snapshot and signer', () => {
  const ledger = snapshotWithRecords();
  const snapshot = ledger.snapshot();
  const pair = keys();
  const signer = createNodeEd25519Signer(pair.privateKey);
  const verifier = createNodeEd25519Verifier(pair.publicKey);
  assert.ok(signer);
  assert.ok(verifier);
  const envelope = attestMemoryProvenanceEnvelope(snapshot, signer, 100);
  assert.ok(envelope);
  assert.equal(verifyMemoryProvenanceEnvelope(envelope, verifier), true);
  assert.deepEqual(envelope, attestMemoryProvenanceEnvelope(snapshot, signer, 100));
  assert.doesNotMatch(JSON.stringify(envelope), /PRIVATE KEY|BEGIN PRIVATE/);

  const other = keys();
  const otherVerifier = createNodeEd25519Verifier(other.publicKey);
  assert.ok(otherVerifier);
  assert.equal(verifyMemoryProvenanceEnvelope(envelope, otherVerifier), false);

  const tamperedSnapshot = structuredClone(envelope);
  tamperedSnapshot.snapshot.records[0]!.origin = 'user';
  assert.equal(verifyMemoryProvenanceEnvelope(tamperedSnapshot, verifier), false);
  const tamperedSignature = structuredClone(envelope);
  tamperedSignature.attestation.signature = Buffer.alloc(64, 7).toString('base64');
  assert.equal(verifyMemoryProvenanceEnvelope(tamperedSignature, verifier), false);
});

test('memory attestation: malformed signer output and invalid snapshots fail closed', () => {
  const snapshot = snapshotWithRecords().snapshot();
  assert.equal(attestMemoryProvenanceEnvelope(snapshot, () => null, 100), null);
  assert.equal(attestMemoryProvenanceEnvelope(snapshot, () => ({ publicKey: 'bad', signature: 'bad' }), 100), null);
  assert.equal(attestMemoryProvenanceEnvelope({ ...snapshot, digest: 'f'.repeat(64) }, () => null, 100), null);
  assert.equal(attestMemoryProvenanceEnvelope(snapshot, () => null, -1), null);
});

test('memory attestation: atomic store round-trips public proof and restores authority', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-attestation-'));
  const file = join(dir, 'memory-provenance.json');
  try {
    const ledger = snapshotWithRecords();
    const pair = keys();
    const signer = createNodeEd25519Signer(pair.privateKey);
    const verifier = createNodeEd25519Verifier(pair.publicKey);
    assert.ok(signer && verifier);
    const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), signer, 100);
    assert.ok(envelope);
    const store = createMemoryProvenanceAttestationFileStore(file);
    assert.equal(store.save(envelope).ok, true);
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, /PRIVATE KEY|BEGIN PRIVATE/);
    const loaded = loadVerifiedMemoryProvenanceEnvelope(store, verifier);
    assert.deepEqual(loaded, envelope);
    const restored = new MemoryProvenanceLedger();
    assert.equal(restoreAttestedMemoryProvenance(restored, loaded, verifier), true);
    assert.deepEqual(restored.snapshot(), ledger.snapshot());
    const trusted = restored.get('record-2');
    assert.ok(trusted);
    assert.equal(restored.authorize({
      riskTier: 'destructive',
      memoryReferenced: true,
      uses: [{ nodeId: trusted.id, nodeDigest: trusted.digest, contentDigest: trusted.contentDigest }],
    }).allowed, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('memory attestation: corrupted or truncated files never restore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-attestation-corrupt-'));
  const file = join(dir, 'memory-provenance.json');
  try {
    const store = createMemoryProvenanceAttestationFileStore(file);
    await writeFile(file, '{"version":1,"snapshot":', 'utf8');
    assert.equal(store.load(), null);
    const pair = keys();
    const verifier = createNodeEd25519Verifier(pair.publicKey);
    assert.ok(verifier);
    assert.equal(loadVerifiedMemoryProvenanceEnvelope(store, verifier), null);
    assert.equal(store.save({} as never).ok, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('memory attestation: singleton ledger can produce a secret-safe signed snapshot', () => {
  resetMemoryProvenanceForTests();
  const record = memoryProvenanceLedger.register({
    version: 1, id: 'singleton', origin: 'system', parents: [],
    contentDigest: 'a'.repeat(64), createdAt: 100, evidenceRefs: [],
  }).record;
  assert.ok(record);
  const pair = keys();
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const envelope = attestMemoryProvenanceEnvelope(memoryProvenanceLedger.snapshot(), signer, 100);
  assert.ok(envelope);
  assert.doesNotMatch(JSON.stringify(envelope), /SECRET-CONTENT|password|PRIVATE KEY/);
});
