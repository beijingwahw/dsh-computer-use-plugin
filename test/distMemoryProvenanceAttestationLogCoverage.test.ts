import { test } from 'node:test';
import { runDistProbe } from './lib/distProbe.ts';

test('dist memory attestation log: signed chain, Merkle proof and tamper rejection pass', () => {
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const attestationUrl = new URL('../dist/memoryProvenanceAttestation.js', import.meta.url).href;
  const logUrl = new URL('../dist/memoryProvenanceAttestationLog.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    import { createHash, generateKeyPairSync } from 'node:crypto';
    const { MemoryProvenanceLedger } = await import(${JSON.stringify(memoryUrl)});
    const { createNodeEd25519Signer, attestMemoryProvenanceEnvelope, verifyMemoryProvenanceMerkleProof } = await import(${JSON.stringify(attestationUrl)});
    const {
      MemoryProvenanceAttestationLog, createNodeEd25519LogVerifier,
      memoryProvenanceAttestationLogMerkleRoot, verifyMemoryProvenanceAttestationLog,
    } = await import(${JSON.stringify(logUrl)});
    const pair = generateKeyPairSync('ed25519');
    const fingerprint = createHash('sha256').update(pair.publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
    const signer = createNodeEd25519Signer(pair.privateKey);
    assert.ok(signer);
    const options = { logId: 'dist-log', initialKeyFingerprint: fingerprint, verifier: createNodeEd25519LogVerifier() };
    const created = MemoryProvenanceAttestationLog.create(options);
    assert.equal(created.ok, true);
    const ledger = new MemoryProvenanceLedger();
    ledger.register({ version: 1, id: 'record', origin: 'system', parents: [], contentDigest: 'a'.repeat(64), createdAt: 100, evidenceRefs: [] });
    const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), signer, 100);
    assert.ok(envelope);
    assert.equal(created.log.appendAttestation(envelope, signer, 100).ok, true);
    const snapshot = created.log.snapshot();
    const proof = created.log.inclusionProof(0);
    assert.ok(proof);
    assert.equal(verifyMemoryProvenanceMerkleProof(proof, snapshot.merkleRoot, 1), true);
    assert.equal(memoryProvenanceAttestationLogMerkleRoot(snapshot.entries), snapshot.merkleRoot);
    const tampered = structuredClone(snapshot.entries);
    tampered[0].entryHash = 'f'.repeat(64);
    assert.equal(verifyMemoryProvenanceAttestationLog(tampered, options).reasonCode, 'entry-hash-mismatch');
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE KEY|BEGIN PRIVATE/);
  `);
});

test('dist memory attestation log: RFC-6962 consistency proofs verify and reject tampering', () => {
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const attestationUrl = new URL('../dist/memoryProvenanceAttestation.js', import.meta.url).href;
  const logUrl = new URL('../dist/memoryProvenanceAttestationLog.js', import.meta.url).href;
  const canonicalUrl = new URL('../dist/dialects/canonical.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    import { createHash, generateKeyPairSync } from 'node:crypto';
    const { MemoryProvenanceLedger } = await import(${JSON.stringify(memoryUrl)});
    const { createNodeEd25519Signer, attestMemoryProvenanceEnvelope } = await import(${JSON.stringify(attestationUrl)});
    const {
      MemoryProvenanceAttestationLog, createNodeEd25519LogVerifier,
      verifyMemoryProvenanceAttestationLogConsistencyProof,
    } = await import(${JSON.stringify(logUrl)});
    const { canonicalJson } = await import(${JSON.stringify(canonicalUrl)});
    const pair = generateKeyPairSync('ed25519');
    const fingerprint = createHash('sha256').update(pair.publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
    const signer = createNodeEd25519Signer(pair.privateKey);
    assert.ok(signer);
    const created = MemoryProvenanceAttestationLog.create({
      logId: 'dist-log-consistency', initialKeyFingerprint: fingerprint, verifier: createNodeEd25519LogVerifier(),
    });
    assert.equal(created.ok, true);
    const ledger = new MemoryProvenanceLedger();
    ledger.register({ version: 1, id: 'record', origin: 'system', parents: [], contentDigest: 'a'.repeat(64), createdAt: 100, evidenceRefs: [] });
    const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), signer, 100);
    assert.ok(envelope);
    for (let seq = 1; seq <= 8; seq++) assert.equal(created.log.appendAttestation(envelope, signer, 100 + seq).ok, true);
    const proof = created.log.consistencyProof(3, 8);
    assert.ok(proof);
    assert.deepEqual(created.log.verifyConsistencyProof(proof), { ok: true, reasonCode: 'allowed', digest: proof.digest });
    assert.deepEqual(verifyMemoryProvenanceAttestationLogConsistencyProof(proof), { ok: true, reasonCode: 'allowed', digest: proof.digest });
    const rehash = value => {
      const rest = {
        version: value.version, logId: value.logId, fromSize: value.fromSize, toSize: value.toSize,
        fromRoot: value.fromRoot, toRoot: value.toRoot, path: value.path,
      };
      return { ...rest, digest: createHash('sha256').update(canonicalJson({
        domain: 'dsh-memory-provenance-attestation-log-consistency-v1', ...rest,
      })).digest('hex') };
    };
    const badPath = structuredClone(proof);
    badPath.path[0] = 'f'.repeat(64);
    assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(badPath)).ok, false);
    const badOldRoot = structuredClone(proof);
    badOldRoot.fromRoot = 'f'.repeat(64);
    assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(badOldRoot)).reasonCode, 'root-mismatch');
    const badNewRoot = structuredClone(proof);
    badNewRoot.toRoot = 'f'.repeat(64);
    assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(badNewRoot)).reasonCode, 'root-mismatch');
    assert.equal(created.log.consistencyProof(0, 1), null);
    assert.equal(created.log.consistencyProof(2, 1), null);
    assert.equal(created.log.consistencyProof(1, 9), null);
  `);
});

test('dist memory attestation log: revocation, rotation and JSONL restore fail closed', async () => {
  const memoryUrl = new URL('../dist/memoryProvenance.js', import.meta.url).href;
  const attestationUrl = new URL('../dist/memoryProvenanceAttestation.js', import.meta.url).href;
  const logUrl = new URL('../dist/memoryProvenanceAttestationLog.js', import.meta.url).href;
  runDistProbe(`
    import assert from 'node:assert/strict';
    import { createHash, generateKeyPairSync } from 'node:crypto';
    import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    const { MemoryProvenanceLedger } = await import(${JSON.stringify(memoryUrl)});
    const { createNodeEd25519Signer, attestMemoryProvenanceEnvelope } = await import(${JSON.stringify(attestationUrl)});
    const {
      MemoryProvenanceAttestationLog, createMemoryProvenanceAttestationLogFileStore, createNodeEd25519LogVerifier,
    } = await import(${JSON.stringify(logUrl)});
    const dir = await mkdtemp(join(tmpdir(), 'dsh-dist-memory-attestation-log-'));
    try {
      const first = generateKeyPairSync('ed25519');
      const second = generateKeyPairSync('ed25519');
      const fp = key => createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex');
      const firstSigner = createNodeEd25519Signer(first.privateKey);
      const secondSigner = createNodeEd25519Signer(second.privateKey);
      assert.ok(firstSigner && secondSigner);
      const options = { logId: 'dist-log-rotate', initialKeyFingerprint: fp(first.publicKey), verifier: createNodeEd25519LogVerifier() };
      const store = createMemoryProvenanceAttestationLogFileStore(join(dir, 'log.jsonl'));
      const created = MemoryProvenanceAttestationLog.create({ ...options, store });
      assert.equal(created.ok, true);
      const ledger = new MemoryProvenanceLedger();
      ledger.register({ version: 1, id: 'record', origin: 'system', parents: [], contentDigest: 'a'.repeat(64), createdAt: 100, evidenceRefs: [] });
      const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), firstSigner, 100);
      assert.ok(envelope);
      assert.equal(created.log.appendAttestation(envelope, firstSigner, 100).ok, true);
      assert.equal(created.log.appendRevocation({ recordIds: ['record'], keyFingerprints: [], reasonCode: 'compromised-record' }, firstSigner, 200).ok, true);
      assert.equal(created.log.restoreLedger(new MemoryProvenanceLedger()).reasonCode, 'revoked-record');
      assert.equal(created.log.appendKeyRotation({
        previousKeyFingerprint: fp(first.publicKey),
        nextPublicKey: second.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
        nextKeyFingerprint: fp(second.publicKey), reasonCode: 'scheduled',
      }, firstSigner, 300).ok, true);
      assert.equal(created.log.snapshot().activeKeyFingerprint, fp(second.publicKey));
      const text = await readFile(join(dir, 'log.jsonl'), 'utf8');
      assert.doesNotMatch(text, /PRIVATE KEY|BEGIN PRIVATE/);
      const restored = MemoryProvenanceAttestationLog.restore({ ...options, store, expectedHead: created.log.snapshot().headHash });
      assert.equal(restored.ok, true);
      await writeFile(join(dir, 'log.jsonl'), '{"version":1,', 'utf8');
      assert.equal(MemoryProvenanceAttestationLog.restore({ ...options, store, allowUnverifiableFreshness: true }).ok, false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  `);
});
