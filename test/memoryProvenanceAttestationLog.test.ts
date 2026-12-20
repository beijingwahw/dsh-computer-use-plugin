import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { MemoryProvenanceLedger } from '../src/memoryProvenance.ts';
import {
  attestMemoryProvenanceEnvelope,
  createNodeEd25519Signer,
  verifyMemoryProvenanceMerkleProof,
  type MemoryProvenanceAttestationEnvelope,
} from '../src/memoryProvenanceAttestation.ts';
import {
  MemoryProvenanceAttestationLog,
  createMemoryProvenanceAttestationLogFileStore,
  createNodeEd25519LogVerifier,
  memoryProvenanceAttestationLogConsistencyProof,
  memoryProvenanceAttestationLogMerkleProof,
  memoryProvenanceAttestationLogMerkleRoot,
  verifyMemoryProvenanceAttestationLog,
  verifyMemoryProvenanceAttestationLogConsistencyProof,
  type MemoryProvenanceAttestationLogConsistencyProof,
} from '../src/memoryProvenanceAttestationLog.ts';

function fingerprint(key: KeyObject): string {
  return createHash('sha256').update(key.export({ format: 'der', type: 'spki' })).digest('hex');
}

function consistencyDigest(proof: Omit<MemoryProvenanceAttestationLogConsistencyProof, 'digest'>): string {
  return createHash('sha256').update(canonicalJson({
    domain: 'dsh-memory-provenance-attestation-log-consistency-v1',
    ...proof,
  })).digest('hex');
}

function ledgerWith(ids: string[] = ['record-a', 'record-b']): MemoryProvenanceLedger {
  const ledger = new MemoryProvenanceLedger();
  for (const [index, id] of ids.entries()) {
    const result = ledger.register({
      version: 1,
      id,
      origin: 'system',
      parents: index === 0 ? [] : [ids[index - 1]!],
      contentDigest: String(index + 1).repeat(64),
      createdAt: 100 + index,
      evidenceRefs: [],
    });
    assert.equal(result.ok, true);
  }
  return ledger;
}

function envelopeWith(ledger: MemoryProvenanceLedger, privateKey: KeyObject, signedAt = 100): MemoryProvenanceAttestationEnvelope {
  const signer = createNodeEd25519Signer(privateKey);
  assert.ok(signer);
  const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), signer, signedAt);
  assert.ok(envelope);
  return envelope;
}

test('memory attestation log: valid chain, Merkle proof, snapshot and ledger restore pass', () => {
  const first = generateKeyPairSync('ed25519');
  const initialKeyFingerprint = fingerprint(first.publicKey);
  const signer = createNodeEd25519Signer(first.privateKey);
  assert.ok(signer);
  const created = MemoryProvenanceAttestationLog.create({
    logId: 'log-valid', initialKeyFingerprint, verifier: createNodeEd25519LogVerifier(),
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const ledger = ledgerWith();
  const appended = created.log.appendAttestation(envelopeWith(ledger, first.privateKey), signer, 100);
  assert.equal(appended.ok, true);
  if (!appended.ok) return;
  const snapshot = created.log.snapshot();
  assert.equal(snapshot.entries.length, 1);
  assert.equal(snapshot.latestEnvelope?.digest, appended.entry.payload.kind === 'attestation' ? appended.entry.payload.envelope.digest : null);
  const proof = created.log.inclusionProof(0);
  assert.ok(proof);
  assert.equal(verifyMemoryProvenanceMerkleProof(proof, snapshot.merkleRoot, 1), true);
  assert.equal(memoryProvenanceAttestationLogMerkleRoot(snapshot.entries), snapshot.merkleRoot);
  assert.deepEqual(memoryProvenanceAttestationLogMerkleProof(snapshot.entries, 0), proof);
  const restored = new MemoryProvenanceLedger();
  assert.deepEqual(created.log.restoreLedger(restored), { ok: true, reasonCode: 'allowed' });
  assert.deepEqual(restored.snapshot(), ledger.snapshot());
  assert.equal(created.log.verify().ok, true);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE KEY|BEGIN PRIVATE/);
});

test('memory attestation log: tampering, wrong signer and broken chain fail closed', () => {
  const first = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(first.privateKey);
  const otherSigner = createNodeEd25519Signer(other.privateKey);
  assert.ok(signer && otherSigner);
  const options = {
    logId: 'log-tamper', initialKeyFingerprint: fingerprint(first.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const appended = created.log.appendAttestation(envelopeWith(ledgerWith(), first.privateKey), signer, 100);
  assert.equal(appended.ok, true);
  if (!appended.ok) return;
  const entries = created.log.snapshot().entries;
  const variants: Array<[string, (rows: typeof entries) => void, string]> = [
    ['payload', rows => { (rows[0]!.payload as { envelope: MemoryProvenanceAttestationEnvelope }).envelope.snapshot.records[0]!.origin = 'external'; }, 'payload-digest-mismatch'],
    ['entry-hash', rows => { rows[0]!.entryHash = 'f'.repeat(64); }, 'entry-hash-mismatch'],
    ['root', rows => { rows[0]!.merkleRoot = 'f'.repeat(64); }, 'merkle-root-mismatch'],
    ['signature', rows => { rows[0]!.signature = Buffer.alloc(64, 7).toString('base64'); }, 'signature-invalid'],
    ['sequence', rows => { rows[0]!.seq = 2; }, 'invalid-entry'],
    ['previous', rows => { rows[0]!.prevHash = 'f'.repeat(64); }, 'previous-hash-mismatch'],
  ];
  for (const [, mutate, reason] of variants) {
    const rows = structuredClone(entries);
    mutate(rows);
    assert.equal(verifyMemoryProvenanceAttestationLog(rows, options).reasonCode, reason);
  }
  const wrong = MemoryProvenanceAttestationLog.create(options);
  assert.equal(wrong.ok, true);
  if (!wrong.ok) return;
  assert.equal(wrong.log.appendAttestation(envelopeWith(ledgerWith(), other.privateKey), otherSigner, 100).ok, false);
});

test('memory attestation log: rollback anchors are explicit and honest', () => {
  const pair = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const options = {
    logId: 'log-rollback', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const first = created.log.appendAttestation(envelopeWith(ledgerWith(['a']), pair.privateKey), signer, 100);
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const second = created.log.appendAttestation(envelopeWith(ledgerWith(['a', 'b']), pair.privateKey, 200), signer, 200);
  assert.equal(second.ok, true);
  const rows = created.log.snapshot().entries;
  assert.equal(verifyMemoryProvenanceAttestationLog(rows, options).freshness, 'unverifiable');
  assert.equal(verifyMemoryProvenanceAttestationLog(rows, options).reasonCode, 'rollback-unverifiable');
  assert.equal(verifyMemoryProvenanceAttestationLog(rows.slice(0, 1), { ...options, expectedHead: second.ok ? second.entry.entryHash : '' }).reasonCode, 'rollback-detected');
  assert.equal(verifyMemoryProvenanceAttestationLog(rows.slice(0, 1), { ...options, minSequence: 2 }).reasonCode, 'rollback-detected');
  assert.equal(verifyMemoryProvenanceAttestationLog(rows, { ...options, expectedHead: second.ok ? second.entry.entryHash : '' }).ok, true);
});

test('memory attestation log: record revocation blocks later snapshots and restore', () => {
  const pair = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const options = {
    logId: 'log-record-revocation', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a', 'b']), pair.privateKey), signer, 100).ok, true);
  const revoked = created.log.appendRevocation({
    recordIds: ['a'], keyFingerprints: [], reasonCode: 'compromised-record',
  }, signer, 200);
  assert.equal(revoked.ok, true);
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a', 'b']), pair.privateKey, 300), signer, 300).ok, false);
  const restored = new MemoryProvenanceLedger();
  assert.deepEqual(created.log.restoreLedger(restored), { ok: false, reasonCode: 'revoked-record' });
  const unknown = MemoryProvenanceAttestationLog.create(options);
  assert.equal(unknown.ok, true);
  if (!unknown.ok) return;
  assert.equal(unknown.log.appendAttestation(envelopeWith(ledgerWith(['a']), pair.privateKey), signer, 100).ok, true);
  assert.equal(unknown.log.appendRevocation({
    recordIds: ['missing'], keyFingerprints: [], reasonCode: 'host-revocation',
  }, signer, 200).ok, false);
});

test('memory attestation log: key rotation transfers authority and old key cannot append', () => {
  const first = generateKeyPairSync('ed25519');
  const second = generateKeyPairSync('ed25519');
  const firstSigner = createNodeEd25519Signer(first.privateKey);
  const secondSigner = createNodeEd25519Signer(second.privateKey);
  assert.ok(firstSigner && secondSigner);
  const options = {
    logId: 'log-key-rotation', initialKeyFingerprint: fingerprint(first.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a']), first.privateKey), firstSigner, 100).ok, true);
  const rotated = created.log.appendKeyRotation({
    previousKeyFingerprint: fingerprint(first.publicKey),
    nextPublicKey: second.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    nextKeyFingerprint: fingerprint(second.publicKey),
    reasonCode: 'scheduled',
  }, firstSigner, 200);
  assert.equal(rotated.ok, true);
  assert.equal(created.log.snapshot().activeKeyFingerprint, fingerprint(second.publicKey));
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a', 'b']), first.privateKey, 300), firstSigner, 300).ok, false);
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a', 'b']), second.privateKey, 300), secondSigner, 300).ok, true);
  assert.equal(created.log.appendRevocation({
    recordIds: [], keyFingerprints: [fingerprint(first.publicKey)], reasonCode: 'compromised-key',
  }, secondSigner, 400).ok, true);
  const rows = created.log.snapshot().entries;
  assert.equal(verifyMemoryProvenanceAttestationLog(rows, { ...options, expectedHead: created.log.snapshot().headHash }).ok, true);
  const restored = new MemoryProvenanceLedger();
  assert.equal(created.log.restoreLedger(restored).ok, true);
});

test('memory attestation log: invalid options, missing freshness and failed stores fail closed', () => {
  const pair = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const options = {
    logId: 'log-options', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  assert.equal(MemoryProvenanceAttestationLog.create({ ...options, logId: '' }).ok, false);
  assert.equal(MemoryProvenanceAttestationLog.create({ ...options, initialKeyFingerprint: 'bad' }).ok, false);
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const appended = created.log.appendAttestation(envelopeWith(ledgerWith(['a']), pair.privateKey), signer, 100);
  assert.equal(appended.ok, true);
  const rows = created.log.snapshot().entries;
  const restored = MemoryProvenanceAttestationLog.restore({ ...options, entries: rows });
  assert.equal(restored.ok, false);
  if (!restored.ok) assert.equal(restored.reasonCode, 'rollback-unverifiable');
  assert.equal(MemoryProvenanceAttestationLog.restore({ ...options, entries: rows, allowUnverifiableFreshness: true }).ok, true);
  const failing = MemoryProvenanceAttestationLog.create({
    ...options,
    store: { load: () => [], append: () => { throw new Error('disk failed'); } },
  });
  assert.equal(failing.ok, true);
  if (!failing.ok) return;
  const emptyDigest = failing.log.snapshot().digest;
  assert.equal(failing.log.appendAttestation(envelopeWith(ledgerWith(['a']), pair.privateKey), signer, 100).ok, false);
  assert.equal(failing.log.snapshot().digest, emptyDigest);
});

test('memory attestation log: active-key revocation and invalid rotations are rejected', () => {
  const first = generateKeyPairSync('ed25519');
  const second = generateKeyPairSync('ed25519');
  const firstSigner = createNodeEd25519Signer(first.privateKey);
  const secondSigner = createNodeEd25519Signer(second.privateKey);
  assert.ok(firstSigner && secondSigner);
  const options = {
    logId: 'log-invalid-revocation', initialKeyFingerprint: fingerprint(first.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a']), first.privateKey), firstSigner, 100).ok, true);
  assert.equal(created.log.appendRevocation({
    recordIds: [], keyFingerprints: [fingerprint(first.publicKey)], reasonCode: 'compromised-key',
  }, firstSigner, 200).ok, false);
  assert.equal(created.log.appendRevocation({
    recordIds: [], keyFingerprints: [fingerprint(second.publicKey)], reasonCode: 'compromised-key',
  }, firstSigner, 200).ok, false);
  assert.equal(created.log.appendKeyRotation({
    previousKeyFingerprint: fingerprint(first.publicKey),
    nextPublicKey: first.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    nextKeyFingerprint: fingerprint(first.publicKey), reasonCode: 'scheduled',
  }, firstSigner, 200).ok, false);
  const rotated = created.log.appendKeyRotation({
    previousKeyFingerprint: fingerprint(first.publicKey),
    nextPublicKey: second.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    nextKeyFingerprint: fingerprint(second.publicKey), reasonCode: 'scheduled',
  }, firstSigner, 200);
  assert.equal(rotated.ok, true);
  assert.deepEqual(created.log.restoreLedger(new MemoryProvenanceLedger()), { ok: false, reasonCode: 'inactive-key' });
  assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a']), second.privateKey, 300), secondSigner, 300).ok, true);
  assert.equal(created.log.restoreLedger(new MemoryProvenanceLedger()).ok, true);
});

test('memory attestation log: RFC-6962 consistency proofs verify for every prefix pair', () => {
  const pair = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const options = {
    logId: 'log-consistency', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const created = MemoryProvenanceAttestationLog.create(options);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const envelope = envelopeWith(ledgerWith(['a']), pair.privateKey);
  for (let seq = 1; seq <= 33; seq++) {
    assert.equal(created.log.appendAttestation(envelope, signer, 100 + seq).ok, true);
  }
  const snapshot = created.log.snapshot();
  for (let from = 1; from <= snapshot.entries.length; from++) {
    for (let to = from; to <= snapshot.entries.length; to++) {
      const proof = created.log.consistencyProof(from, to);
      assert.ok(proof, `missing proof ${from}->${to}`);
      assert.equal(proof.fromSize, from);
      assert.equal(proof.toSize, to);
      assert.equal(proof.fromRoot, snapshot.entries[from - 1]!.merkleRoot);
      assert.equal(proof.toRoot, snapshot.entries[to - 1]!.merkleRoot);
      assert.equal(proof.digest, consistencyDigest({
        version: 1, logId: proof.logId, fromSize: from, toSize: to,
        fromRoot: proof.fromRoot, toRoot: proof.toRoot, path: proof.path,
      }));
      assert.deepEqual(created.log.verifyConsistencyProof(proof), { ok: true, reasonCode: 'allowed', digest: proof.digest });
      assert.deepEqual(verifyMemoryProvenanceAttestationLogConsistencyProof(proof), { ok: true, reasonCode: 'allowed', digest: proof.digest });
      if (from === to) assert.deepEqual(proof.path, []);
    }
  }
  assert.equal(created.log.consistencyProof(0, 1), null);
  assert.equal(created.log.consistencyProof(2, 1), null);
  assert.equal(created.log.consistencyProof(1, 34), null);
});

test('memory attestation log: consistency proof tampering and size violations fail closed', () => {
  const pair = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const created = MemoryProvenanceAttestationLog.create({
    logId: 'log-consistency-tamper', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
  });
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const envelope = envelopeWith(ledgerWith(['a']), pair.privateKey);
  for (let seq = 1; seq <= 10; seq++) assert.equal(created.log.appendAttestation(envelope, signer, 100 + seq).ok, true);
  const proof = created.log.consistencyProof(3, 10);
  assert.ok(proof);
  const rehash = (value: MemoryProvenanceAttestationLogConsistencyProof) => {
    const rest: Omit<MemoryProvenanceAttestationLogConsistencyProof, 'digest'> = {
      version: value.version,
      logId: value.logId,
      fromSize: value.fromSize,
      toSize: value.toSize,
      fromRoot: value.fromRoot,
      toRoot: value.toRoot,
      path: value.path,
    };
    return { ...rest, digest: consistencyDigest(rest) };
  };
  const pathTampered = structuredClone(proof);
  pathTampered.path[0] = 'f'.repeat(64);
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(pathTampered)).reasonCode, 'root-mismatch');
  const rootTampered = structuredClone(proof);
  rootTampered.toRoot = 'f'.repeat(64);
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(rootTampered)).reasonCode, 'root-mismatch');
  const oldRootTampered = structuredClone(proof);
  oldRootTampered.fromRoot = 'f'.repeat(64);
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(oldRootTampered)).ok, false);
  const sizeTampered = structuredClone(proof);
  sizeTampered.fromSize = 0;
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(sizeTampered)).reasonCode, 'size-mismatch');
  const reverseSize = structuredClone(proof);
  reverseSize.fromSize = 10;
  reverseSize.toSize = 3;
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(reverseSize)).reasonCode, 'size-mismatch');
  const digestTampered = structuredClone(proof);
  digestTampered.digest = 'f'.repeat(64);
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(digestTampered).reasonCode, 'invalid-proof');
  const extra = { ...proof, extra: true };
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(extra).reasonCode, 'invalid-proof');
  const longPath = { ...proof, path: Array.from({ length: 33 }, () => 'a'.repeat(64)) };
  assert.equal(verifyMemoryProvenanceAttestationLogConsistencyProof(longPath).reasonCode, 'invalid-proof');
});

test('memory attestation log: verifier accepts independent RFC-6962 consistency vectors', () => {
  const vectors = [
    {
      fromSize: 6,
      toSize: 8,
      fromRoot: 'duZ9rbzfHhDht03cYIq9L5jfsW+851J3tSMqEn8gh+8=',
      toRoot: 'XcnaeacGWamtVZy3Ad7ZoqudgjqtL0lgz+Nw7/RgQyg=',
      path: [
        'DrxdNDf74tsVi58Sah0RjjCBgQMdCpSfje3t68VY72o=',
        'yoVOoSjtBQtBs1/8G4e46yveRh6eO1WW7Oa51ZdaCuA=',
        '037kGJdt2VdTwcc4Yrk5j6Kiz5tP8P3+izDNlSCWFLc=',
      ],
    },
    {
      fromSize: 2,
      toSize: 5,
      fromRoot: '+sVCA+fMaWzw38tCySodnbr3CtnmIfS9jZhmLwDjwSU=',
      toRoot: 'Tju7H3tHjc/nH7YxYxUZo7yhLJrvyhYSv85ME6hiZNQ=',
      path: [
        'Xwg/ChozygdqlSeYMlgNs+DvRYS9/x9UyKNg9Q3jAx4=',
        'vBoGQ7EuTS18d5GPROD095qDi2z57FtcKD4fTYhZnms=',
      ],
    },
    {
      fromSize: 6,
      toSize: 7,
      fromRoot: 'duZ9rbzfHhDht03cYIq9L5jfsW+851J3tSMqEn8gh+8=',
      toRoot: '3bib5AOAnjJXUNPSY814kpwpQreUKjS3fhIslZSnTIw=',
      path: [
        'DrxdNDf74tsVi58Sah0RjjCBgQMdCpSfje3t68VY72o=',
        'sIaT7C5yFZcTBkHoIR5+7cy0wmQTlj7ubB4u0W/7Gl8=',
        '037kGJdt2VdTwcc4Yrk5j6Kiz5tP8P3+izDNlSCWFLc=',
      ],
    },
  ];
  for (const vector of vectors) {
    const proof: Omit<MemoryProvenanceAttestationLogConsistencyProof, 'digest'> = {
      version: 1,
      logId: 'rfc6962-consistency-vector',
      fromSize: vector.fromSize,
      toSize: vector.toSize,
      fromRoot: Buffer.from(vector.fromRoot, 'base64').toString('hex'),
      toRoot: Buffer.from(vector.toRoot, 'base64').toString('hex'),
      path: vector.path.map(value => Buffer.from(value, 'base64').toString('hex')),
    };
    assert.deepEqual(
      verifyMemoryProvenanceAttestationLogConsistencyProof({ ...proof, digest: consistencyDigest(proof) }),
      { ok: true, reasonCode: 'allowed', digest: consistencyDigest(proof) },
    );
  }
});

test('memory attestation log: consistency proof rejects a fork with the same prefix', () => {
  const pair = generateKeyPairSync('ed25519');
  const signer = createNodeEd25519Signer(pair.privateKey);
  assert.ok(signer);
  const options = {
    logId: 'log-consistency-fork', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
  };
  const left = MemoryProvenanceAttestationLog.create(options);
  const right = MemoryProvenanceAttestationLog.create(options);
  assert.equal(left.ok, true);
  assert.equal(right.ok, true);
  if (!left.ok || !right.ok) return;
  const common = envelopeWith(ledgerWith(['common']), pair.privateKey);
  for (let seq = 1; seq <= 3; seq++) {
    assert.equal(left.log.appendAttestation(common, signer, 100 + seq).ok, true);
    assert.equal(right.log.appendAttestation(common, signer, 100 + seq).ok, true);
  }
  assert.deepEqual(left.log.snapshot().entries, right.log.snapshot().entries);
  assert.equal(left.log.appendAttestation(envelopeWith(ledgerWith(['left']), pair.privateKey, 200), signer, 200).ok, true);
  assert.equal(right.log.appendAttestation(envelopeWith(ledgerWith(['right']), pair.privateKey, 200), signer, 200).ok, true);
  const proof = left.log.consistencyProof(3, 4);
  assert.ok(proof);
  const forged = {
    version: 1 as const,
    logId: proof.logId,
    fromSize: proof.fromSize,
    toSize: proof.toSize,
    fromRoot: proof.fromRoot,
    toRoot: right.log.snapshot().entries[3]!.merkleRoot,
    path: proof.path,
  };
  const verdict = verifyMemoryProvenanceAttestationLogConsistencyProof({ ...forged, digest: consistencyDigest(forged) });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reasonCode, 'root-mismatch');
});

test('memory attestation log: JSONL store round-trips and rejects truncated files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-memory-attestation-log-'));
  const file = join(dir, 'log.jsonl');
  try {
    const pair = generateKeyPairSync('ed25519');
    const signer = createNodeEd25519Signer(pair.privateKey);
    assert.ok(signer);
    const options = {
      logId: 'log-store', initialKeyFingerprint: fingerprint(pair.publicKey), verifier: createNodeEd25519LogVerifier(),
    };
    const store = createMemoryProvenanceAttestationLogFileStore(file);
    const created = MemoryProvenanceAttestationLog.create({ ...options, store });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.log.appendAttestation(envelopeWith(ledgerWith(['a']), pair.privateKey), signer, 100).ok, true);
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, /PRIVATE KEY|BEGIN PRIVATE/);
    const restored = MemoryProvenanceAttestationLog.restore({
      ...options, store, expectedHead: created.log.snapshot().headHash,
    });
    assert.equal(restored.ok, true);
    if (!restored.ok) return;
    assert.deepEqual(restored.log.snapshot(), created.log.snapshot());
    await writeFile(file, '{"version":1,"logId":', 'utf8');
    const truncated = MemoryProvenanceAttestationLog.restore({
      ...options, store, allowUnverifiableFreshness: true,
    });
    assert.equal(truncated.ok, false);
    if (!truncated.ok) assert.equal(truncated.reasonCode, 'invalid-log');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
