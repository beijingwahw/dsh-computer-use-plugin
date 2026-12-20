// Deterministic RFC-6962 memory-provenance consistency proof probe.
// Uses built dist modules, fixed test-only Ed25519 seeds, and no network/model.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { MemoryProvenanceLedger } from '../dist/memoryProvenance.js';
import {
  attestMemoryProvenanceEnvelope,
  createNodeEd25519Signer,
} from '../dist/memoryProvenanceAttestation.js';
import {
  MemoryProvenanceAttestationLog,
  createNodeEd25519LogVerifier,
  verifyMemoryProvenanceAttestationLogConsistencyProof,
} from '../dist/memoryProvenanceAttestationLog.js';
import { canonicalJson } from '../dist/dialects/canonical.js';
import {
  MEMORY_CONSISTENCY_SCENARIOS,
  MEMORY_CONSISTENCY_CASE_ID,
  MEMORY_CONSISTENCY_FAMILY,
  expectedMemoryConsistencyOutcome,
  validateMemoryConsistencyRows,
  memoryConsistencyEvidenceDigest,
  assessMemoryConsistencyEvidence,
} from './memoryProvenanceAttestationLogConsistencyBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/memory-provenance-attestation-log-consistency';
const ED25519_PKCS8_SEED_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const CONSISTENCY_DOMAIN = 'dsh-memory-provenance-attestation-log-consistency-v1';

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

function fixedKeys(seed = 11) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_SEED_PREFIX, Buffer.alloc(32, seed)]),
    format: 'der', type: 'pkcs8',
  });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

function fingerprint(publicKey) {
  return createHash('sha256').update(publicKey.export({ format: 'der', type: 'spki' })).digest('hex');
}

function ledgerWith(ids) {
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

function rehash(proof) {
  const rest = {
    version: proof.version,
    logId: proof.logId,
    fromSize: proof.fromSize,
    toSize: proof.toSize,
    fromRoot: proof.fromRoot,
    toRoot: proof.toRoot,
    path: proof.path,
  };
  return {
    ...rest,
    digest: createHash('sha256').update(canonicalJson({ domain: CONSISTENCY_DOMAIN, ...rest })).digest('hex'),
  };
}

async function runProbe(outDir) {
  const originalFetch = globalThis.fetch;
  let networkRequests = 0;
  globalThis.fetch = async () => { networkRequests++; throw new Error('network disabled'); };
  try {
    const first = fixedKeys(11);
    const second = fixedKeys(12);
    const firstSigner = createNodeEd25519Signer(first.privateKey);
    const secondSigner = createNodeEd25519Signer(second.privateKey);
    if (!firstSigner || !secondSigner) throw new Error('key helper unavailable');
    const options = {
      logId: 'memory-consistency-probe',
      initialKeyFingerprint: fingerprint(first.publicKey),
      verifier: createNodeEd25519LogVerifier(),
    };
    const created = MemoryProvenanceAttestationLog.create(options);
    if (!created.ok) throw new Error(`log create failed: ${created.reasonCode}`);
    const common = envelopeWith(ledgerWith(['record-a', 'record-b']), first.privateKey);
    for (let seq = 1; seq <= 8; seq++) {
      if (!created.log.appendAttestation(common, firstSigner, 100 + seq).ok) throw new Error('log append failed');
    }
    const snapshot = created.log.snapshot();
    const proof = created.log.consistencyProof(3, 8);
    const equalProof = created.log.consistencyProof(4, 4);
    if (!proof || !equalProof) throw new Error('consistency proof missing');

    const badPath = structuredClone(proof);
    badPath.path[0] = 'f'.repeat(64);
    const badOldRoot = structuredClone(proof);
    badOldRoot.fromRoot = 'f'.repeat(64);
    const badNewRoot = structuredClone(proof);
    badNewRoot.toRoot = 'f'.repeat(64);
    const invalidSize = structuredClone(proof);
    invalidSize.fromSize = 0;

    const left = MemoryProvenanceAttestationLog.create({ ...options, logId: 'consistency-fork' });
    const right = MemoryProvenanceAttestationLog.create({ ...options, logId: 'consistency-fork' });
    if (!left.ok || !right.ok) throw new Error('fork log create failed');
    const forkCommon = envelopeWith(ledgerWith(['common']), first.privateKey);
    for (let seq = 1; seq <= 3; seq++) {
      if (!left.log.appendAttestation(forkCommon, firstSigner, 100 + seq).ok ||
          !right.log.appendAttestation(forkCommon, firstSigner, 100 + seq).ok) throw new Error('fork prefix append failed');
    }
    if (!left.log.appendAttestation(envelopeWith(ledgerWith(['left']), first.privateKey, 200), firstSigner, 200).ok ||
        !right.log.appendAttestation(envelopeWith(ledgerWith(['right']), first.privateKey, 200), firstSigner, 200).ok) {
      throw new Error('fork append failed');
    }
    const forkProof = left.log.consistencyProof(3, 4);
    if (!forkProof) throw new Error('fork proof missing');
    const forgedFork = rehash({ ...forkProof, toRoot: right.log.snapshot().entries[3].merkleRoot });

    const actual = {
      'valid-proof': verifyMemoryProvenanceAttestationLogConsistencyProof(proof).ok,
      'equal-size': verifyMemoryProvenanceAttestationLogConsistencyProof(equalProof).ok,
      'tampered-path': verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(badPath)).ok,
      'tampered-old-root': verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(badOldRoot)).ok,
      'tampered-new-root': verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(badNewRoot)).ok,
      'fork-rejected': verifyMemoryProvenanceAttestationLogConsistencyProof(forgedFork).ok,
      'invalid-size': verifyMemoryProvenanceAttestationLogConsistencyProof(rehash(invalidSize)).ok,
    };
    const references = {
      'valid-proof': proof,
      'equal-size': equalProof,
      'tampered-path': proof,
      'tampered-old-root': proof,
      'tampered-new-root': proof,
      'fork-rejected': forkProof,
      'invalid-size': proof,
    };
    const secretSafe = !/PRIVATE KEY|BEGIN PRIVATE/.test(JSON.stringify({ snapshot, proof, equalProof, forgedFork }));
    const rows = MEMORY_CONSISTENCY_SCENARIOS.map(scenario => {
      const expected = expectedMemoryConsistencyOutcome(scenario);
      const ref = references[scenario];
      return {
        caseId: MEMORY_CONSISTENCY_CASE_ID,
        family: MEMORY_CONSISTENCY_FAMILY,
        run: 1,
        scenario,
        ok: actual[scenario] === expected,
        expected,
        actual: actual[scenario],
        networkRequests,
        secretSafe,
        proofDigest: ref.digest,
        fromRoot: ref.fromRoot,
        toRoot: ref.toRoot,
      };
    });
    validateMemoryConsistencyRows(rows);
    const assessment = assessMemoryConsistencyEvidence(rows);
    const summary = {
      status: assessment.status,
      offlineOnly: false,
      requestCount: networkRequests,
      evidenceDigest: memoryConsistencyEvidenceDigest(rows),
      logId: options.logId,
      logDigest: snapshot.digest,
      proofDigest: proof.digest,
      fromSize: proof.fromSize,
      toSize: proof.toSize,
      fromRoot: proof.fromRoot,
      toRoot: proof.toRoot,
      pathLength: proof.path.length,
      assessment,
    };
    const target = path.resolve(outDir);
    await mkdir(target, { recursive: true });
    await writeFile(path.join(target, 'snapshot.json'), JSON.stringify(snapshot, null, 2) + '\n');
    await writeFile(path.join(target, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
    await writeFile(path.join(target, 'equal-proof.json'), JSON.stringify(equalProof, null, 2) + '\n');
    await writeFile(path.join(target, 'metadata.json'), JSON.stringify({
      logId: options.logId,
      initialKeyFingerprint: options.initialKeyFingerprint,
    }, null, 2) + '\n');
    await writeFile(path.join(target, 'runs.json'), JSON.stringify(rows, null, 2) + '\n');
    await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    return summary;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function replay(outDir) {
  const target = path.resolve(outDir);
  const snapshot = JSON.parse(await readFile(path.join(target, 'snapshot.json'), 'utf8'));
  const proof = JSON.parse(await readFile(path.join(target, 'proof.json'), 'utf8'));
  const equalProof = JSON.parse(await readFile(path.join(target, 'equal-proof.json'), 'utf8'));
  const metadata = JSON.parse(await readFile(path.join(target, 'metadata.json'), 'utf8'));
  const rows = JSON.parse(await readFile(path.join(target, 'runs.json'), 'utf8'));
  const summary = JSON.parse(await readFile(path.join(target, 'summary.json'), 'utf8'));
  const restored = MemoryProvenanceAttestationLog.restore({
    ...metadata,
    verifier: createNodeEd25519LogVerifier(),
    entries: snapshot.entries,
    expectedHead: snapshot.headHash,
    minSequence: snapshot.entries.length,
  });
  if (!restored.ok) throw new Error(`replay log restore failed: ${restored.reasonCode}`);
  if (restored.log.snapshot().digest !== snapshot.digest) throw new Error('replay snapshot mismatch');
  if (!verifyMemoryProvenanceAttestationLogConsistencyProof(proof).ok ||
      !verifyMemoryProvenanceAttestationLogConsistencyProof(equalProof).ok) {
    throw new Error('replay consistency verification failed');
  }
  validateMemoryConsistencyRows(rows);
  const digest = memoryConsistencyEvidenceDigest(rows);
  if (digest !== summary.evidenceDigest) throw new Error('replay digest mismatch');
  const assessment = assessMemoryConsistencyEvidence(rows);
  const report = {
    status: assessment.status,
    requestCount: 0,
    replayMatches: true,
    evidenceDigest: digest,
    logDigest: snapshot.digest,
    proofDigest: proof.digest,
    fromRoot: proof.fromRoot,
    toRoot: proof.toRoot,
    pathLength: proof.path.length,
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
