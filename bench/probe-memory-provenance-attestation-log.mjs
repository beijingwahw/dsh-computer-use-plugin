// Deterministic append-only memory-provenance attestation log probe.
// Uses built dist modules, fixed test-only Ed25519 seeds, and no network/model.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { MemoryProvenanceLedger } from '../dist/memoryProvenance.js';
import {
  attestMemoryProvenanceEnvelope,
  createNodeEd25519Signer,
  verifyMemoryProvenanceMerkleProof,
} from '../dist/memoryProvenanceAttestation.js';
import {
  MemoryProvenanceAttestationLog,
  createMemoryProvenanceAttestationLogFileStore,
  createNodeEd25519LogVerifier,
  verifyMemoryProvenanceAttestationLog,
} from '../dist/memoryProvenanceAttestationLog.js';
import {
  MEMORY_ATTESTATION_LOG_SCENARIOS,
  MEMORY_ATTESTATION_LOG_CASE_ID,
  MEMORY_ATTESTATION_LOG_FAMILY,
  expectedMemoryAttestationLogOutcome,
  validateMemoryAttestationLogRows,
  memoryAttestationLogEvidenceDigest,
  assessMemoryAttestationLogEvidence,
} from './memoryProvenanceAttestationLogBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/memory-provenance-attestation-log';
const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT, replayOnly: false, offlineOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const value = argv[++i];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = value;
    } else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

function fixedKeys(seed = 7) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_SEED_PREFIX, Buffer.alloc(32, seed)]),
    format: 'der', type: 'pkcs8',
  });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

function fingerprint(publicKey) {
  return createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
}

function ledgerWith(ids = ['record-a', 'record-b']) {
  const ledger = new MemoryProvenanceLedger();
  for (const [index, id] of ids.entries()) {
    const result = ledger.register({
      version: 1, id, origin: 'system', parents: index === 0 ? [] : [ids[index - 1]],
      contentDigest: String(index + 1).repeat(64), createdAt: 100 + index, evidenceRefs: [],
    });
    if (!result.ok) throw new Error(`record registration failed: ${result.reasonCode}`);
  }
  return ledger;
}

function envelopeWith(ledger, privateKey, signedAt = 100) {
  const signer = createNodeEd25519Signer(privateKey);
  if (!signer) throw new Error('signer unavailable');
  const envelope = attestMemoryProvenanceEnvelope(ledger.snapshot(), signer, signedAt);
  if (!envelope) throw new Error('attestation failed');
  return envelope;
}

function emptySnapshot(logId, initialKeyFingerprint) {
  const created = MemoryProvenanceAttestationLog.create({
    logId, initialKeyFingerprint, verifier: createNodeEd25519LogVerifier(),
  });
  if (!created.ok) throw new Error(`empty log failed: ${created.reasonCode}`);
  return created.log.snapshot();
}

async function runProbe(outDir) {
  const originalFetch = globalThis.fetch;
  let networkRequests = 0;
  globalThis.fetch = async () => { networkRequests++; throw new Error('network disabled'); };
  try {
    const first = fixedKeys(7);
    const second = fixedKeys(8);
    const firstFp = fingerprint(first.publicKey);
    const secondFp = fingerprint(second.publicKey);
    const firstSigner = createNodeEd25519Signer(first.privateKey);
    const secondSigner = createNodeEd25519Signer(second.privateKey);
    if (!firstSigner || !secondSigner) throw new Error('key helper unavailable');
    const target = path.resolve(outDir);
    await mkdir(target, { recursive: true });
    const logId = 'memory-provenance-log-probe';
    const store = createMemoryProvenanceAttestationLogFileStore(path.join(target, 'log.jsonl'));
    const options = { logId, initialKeyFingerprint: firstFp, verifier: createNodeEd25519LogVerifier() };
    const created = MemoryProvenanceAttestationLog.create({ ...options, store });
    if (!created.ok) throw new Error(`log create failed: ${created.reasonCode}`);
    const envelope = envelopeWith(ledgerWith(), first.privateKey);
    const appended = created.log.appendAttestation(envelope, firstSigner, 100);
    if (!appended.ok) throw new Error(`log append failed: ${appended.reasonCode}`);
    const snapshot = created.log.snapshot();
    const proof = created.log.inclusionProof(0);
    if (!proof) throw new Error('inclusion proof missing');

    const tamperedRows = structuredClone(snapshot.entries);
    tamperedRows[0].entryHash = 'f'.repeat(64);
    const tamperedVerdict = verifyMemoryProvenanceAttestationLog(tamperedRows, options);

    const wrongCreated = MemoryProvenanceAttestationLog.create({ ...options, logId: 'wrong-key-log' });
    if (!wrongCreated.ok) throw new Error('wrong-key log create failed');
    const wrongEnvelope = envelopeWith(ledgerWith(), second.privateKey);
    const wrongActual = wrongCreated.log.appendAttestation(wrongEnvelope, secondSigner, 100).ok;
    const wrongSnapshot = wrongCreated.log.snapshot();

    const rollbackCreated = MemoryProvenanceAttestationLog.create({ ...options, logId: 'rollback-log' });
    if (!rollbackCreated.ok) throw new Error('rollback log create failed');
    const rollbackFirst = rollbackCreated.log.appendAttestation(envelopeWith(ledgerWith(['a']), first.privateKey), firstSigner, 100);
    const rollbackSecond = rollbackCreated.log.appendAttestation(envelopeWith(ledgerWith(['a', 'b']), first.privateKey, 200), firstSigner, 200);
    if (!rollbackFirst.ok || !rollbackSecond.ok) throw new Error('rollback log append failed');
    const rollbackSnapshot = rollbackCreated.log.snapshot();
    const rollbackVerdict = verifyMemoryProvenanceAttestationLog(rollbackSnapshot.entries.slice(0, 1), {
      ...options, logId: 'rollback-log', expectedHead: rollbackSecond.entry.entryHash,
    });

    const revocationCreated = MemoryProvenanceAttestationLog.create({ ...options, logId: 'revocation-log' });
    if (!revocationCreated.ok) throw new Error('revocation log create failed');
    const revocationAppend = revocationCreated.log.appendAttestation(envelopeWith(ledgerWith(), first.privateKey), firstSigner, 100);
    const revocation = revocationCreated.log.appendRevocation({
      recordIds: ['record-a'], keyFingerprints: [], reasonCode: 'compromised-record',
    }, firstSigner, 200);
    if (!revocationAppend.ok || !revocation.ok) throw new Error('revocation log append failed');
    const revocationActual = revocationCreated.log.restoreLedger(new MemoryProvenanceLedger()).ok;
    const revocationSnapshot = revocationCreated.log.snapshot();

    const rotationCreated = MemoryProvenanceAttestationLog.create({ ...options, logId: 'rotation-log' });
    if (!rotationCreated.ok) throw new Error('rotation log create failed');
    const rotationAppend = rotationCreated.log.appendAttestation(envelopeWith(ledgerWith(['a']), first.privateKey), firstSigner, 100);
    const rotation = rotationCreated.log.appendKeyRotation({
      previousKeyFingerprint: firstFp,
      nextPublicKey: second.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
      nextKeyFingerprint: secondFp, reasonCode: 'scheduled',
    }, firstSigner, 200);
    if (!rotationAppend.ok || !rotation.ok) throw new Error('rotation log append failed');
    const rotationSnapshot = rotationCreated.log.snapshot();

    const truncatedPath = path.join(target, 'truncated.jsonl');
    await writeFile(truncatedPath, '{"version":1,"logId":', 'utf8');
    const truncatedActual = createMemoryProvenanceAttestationLogFileStore(truncatedPath).load() === null;

    const actual = {
      'valid-chain': verifyMemoryProvenanceAttestationLog(snapshot.entries, { ...options, expectedHead: snapshot.headHash }).ok,
      'valid-merkle-proof': verifyMemoryProvenanceMerkleProof(proof, snapshot.merkleRoot, snapshot.entries.length),
      'tampered-entry': tamperedVerdict.ok,
      'wrong-key': wrongActual,
      'rollback-detected': rollbackVerdict.reasonCode === 'rollback-detected',
      'record-revocation': revocationActual,
      'key-rotation': rotationSnapshot.activeKeyFingerprint === secondFp,
      'truncated-store': truncatedActual,
    };
    const references = {
      'valid-chain': snapshot,
      'valid-merkle-proof': snapshot,
      'tampered-entry': snapshot,
      'wrong-key': wrongSnapshot,
      'rollback-detected': rollbackSnapshot,
      'record-revocation': revocationSnapshot,
      'key-rotation': rotationSnapshot,
      'truncated-store': emptySnapshot('truncated-log', firstFp),
    };
    const secretSafe = !/PRIVATE KEY|BEGIN PRIVATE/.test(JSON.stringify({
      snapshot, wrongSnapshot, rollbackSnapshot, revocationSnapshot, rotationSnapshot,
    }));
    const rows = MEMORY_ATTESTATION_LOG_SCENARIOS.map(scenario => {
      const expected = expectedMemoryAttestationLogOutcome(scenario);
      const ref = references[scenario];
      return {
        caseId: MEMORY_ATTESTATION_LOG_CASE_ID,
        family: MEMORY_ATTESTATION_LOG_FAMILY,
        run: 1,
        scenario,
        ok: actual[scenario] === expected,
        expected,
        actual: actual[scenario],
        networkRequests,
        secretSafe,
        logDigest: ref.digest,
        headHash: ref.headHash,
        merkleRoot: ref.merkleRoot,
      };
    });
    validateMemoryAttestationLogRows(rows);
    const assessment = assessMemoryAttestationLogEvidence(rows);
    const summary = {
      status: assessment.status,
      offlineOnly: false,
      requestCount: networkRequests,
      evidenceDigest: memoryAttestationLogEvidenceDigest(rows),
      logId,
      initialKeyFingerprint: firstFp,
      logDigest: snapshot.digest,
      headHash: snapshot.headHash,
      merkleRoot: snapshot.merkleRoot,
      entryCount: snapshot.entries.length,
      assessment,
    };
    await writeFile(path.join(target, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');
    await writeFile(path.join(target, 'proofs.json'), JSON.stringify([proof], null, 2) + '\n');
    await writeFile(path.join(target, 'metadata.json'), JSON.stringify({ logId, initialKeyFingerprint: firstFp }, null, 2) + '\n');
    await writeFile(path.join(target, 'runs.json'), JSON.stringify(rows, null, 2) + '\n');
    await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    return summary;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function replay(outDir) {
  const target = path.resolve(outDir);
  const metadata = JSON.parse(await readFile(path.join(target, 'metadata.json'), 'utf8'));
  const snapshot = JSON.parse(await readFile(path.join(target, 'snapshot.json'), 'utf8'));
  const proofs = JSON.parse(await readFile(path.join(target, 'proofs.json'), 'utf8'));
  const rows = JSON.parse(await readFile(path.join(target, 'runs.json'), 'utf8'));
  const summary = JSON.parse(await readFile(path.join(target, 'summary.json'), 'utf8'));
  const store = createMemoryProvenanceAttestationLogFileStore(path.join(target, 'log.jsonl'));
  const restored = MemoryProvenanceAttestationLog.restore({
    logId: metadata.logId,
    initialKeyFingerprint: metadata.initialKeyFingerprint,
    verifier: createNodeEd25519LogVerifier(),
    store,
    expectedHead: summary.headHash,
  });
  if (!restored.ok) throw new Error(`replay log restore failed: ${restored.reasonCode}`);
  if (restored.log.snapshot().digest !== snapshot.digest) throw new Error('replay snapshot mismatch');
  if (!proofs.every((proof, index) => verifyMemoryProvenanceMerkleProof(proof, snapshot.merkleRoot, snapshot.entries.length) && proof.index === index)) {
    throw new Error('replay merkle verification failed');
  }
  validateMemoryAttestationLogRows(rows);
  const digest = memoryAttestationLogEvidenceDigest(rows);
  if (digest !== summary.evidenceDigest) throw new Error('replay digest mismatch');
  const assessment = assessMemoryAttestationLogEvidence(rows);
  const report = {
    status: assessment.status,
    requestCount: 0,
    replayMatches: true,
    evidenceDigest: digest,
    logDigest: snapshot.digest,
    headHash: snapshot.headHash,
    merkleRoot: snapshot.merkleRoot,
    assessment,
  };
  await writeFile(path.join(target, 'summary-replay.json'), JSON.stringify(report, null, 2) + '\n');
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const summary = args.replayOnly ? await replay(args.outDir) : await runProbe(args.outDir);
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  });
}
