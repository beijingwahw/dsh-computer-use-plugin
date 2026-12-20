// Deterministic Ed25519 + RFC-6962 memory-provenance attestation probe.
// Uses built dist modules, a fixed test-only key seed, and no network or model.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { MemoryProvenanceLedger } from '../dist/memoryProvenance.js';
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
} from '../dist/memoryProvenanceAttestation.js';
import {
  MEMORY_ATTESTATION_SCENARIOS,
  MEMORY_ATTESTATION_CASE_ID,
  MEMORY_ATTESTATION_FAMILY,
  expectedMemoryAttestationOutcome,
  validateMemoryAttestationRows,
  memoryAttestationEvidenceDigest,
  assessMemoryAttestationEvidence,
} from './memoryProvenanceAttestationBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/memory-provenance-attestation';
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

function fixedKeys() {
  // Benchmark-only deterministic seed; never used by production code or evidence.
  const privateKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_SEED_PREFIX, Buffer.alloc(32, 7)]),
    format: 'der',
    type: 'pkcs8',
  });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

function buildLedger() {
  const ledger = new MemoryProvenanceLedger();
  for (let i = 0; i < 5; i++) {
    const result = ledger.register({
      version: 1,
      id: `record-${i}`,
      origin: i === 0 ? 'external' : 'system',
      parents: i === 0 ? [] : [`record-${i - 1}`],
      contentDigest: String(i + 1).repeat(64),
      createdAt: 100 + i,
      evidenceRefs: [],
    });
    if (!result.ok) throw new Error(`record registration failed: ${result.reasonCode}`);
  }
  return ledger;
}

async function runProbe(outDir) {
  const originalFetch = globalThis.fetch;
  let networkRequests = 0;
  globalThis.fetch = async () => { networkRequests++; throw new Error('network disabled'); };
  try {
    const ledger = buildLedger();
    const snapshot = ledger.snapshot();
    const merkleRoot = memoryProvenanceMerkleRoot(snapshot.records);
    const proofs = snapshot.records.map((_, index) => memoryProvenanceMerkleProof(snapshot.records, index));
    const pair = fixedKeys();
    const signer = createNodeEd25519Signer(pair.privateKey);
    const verifier = createNodeEd25519Verifier(pair.publicKey);
    const otherPair = fixedKeys();
    otherPair.privateKey = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_SEED_PREFIX, Buffer.alloc(32, 8)]),
      format: 'der', type: 'pkcs8',
    });
    otherPair.publicKey = createPublicKey(otherPair.privateKey);
    const wrongVerifier = createNodeEd25519Verifier(otherPair.publicKey);
    if (!signer || !verifier || !wrongVerifier) throw new Error('key helper unavailable');
    const envelope = attestMemoryProvenanceEnvelope(snapshot, signer, 100);
    if (!envelope) throw new Error('attestation failed');
    const target = path.resolve(outDir);
    await mkdir(target, { recursive: true });
    const store = createMemoryProvenanceAttestationFileStore(path.join(target, 'envelope.json'));
    const saved = store.save(envelope);
    if (!saved.ok) throw new Error(`store save failed: ${saved.error ?? 'unknown'}`);
    const loaded = loadVerifiedMemoryProvenanceEnvelope(store, verifier);
    const restored = new MemoryProvenanceLedger();
    const restoredOk = restoreAttestedMemoryProvenance(restored, loaded, verifier);
    const tamperedRecord = structuredClone(envelope);
    tamperedRecord.snapshot.records[0].origin = 'user';
    const tamperedSignature = structuredClone(envelope);
    tamperedSignature.attestation.signature = Buffer.alloc(64, 9).toString('base64');
    const tamperedProof = structuredClone(proofs[0]);
    if (tamperedProof.path.length > 0) tamperedProof.path[0].hash = 'f'.repeat(64);
    else tamperedProof.leaf = 'f'.repeat(64);
    const truncatedPath = path.join(target, 'truncated.json');
    await writeFile(truncatedPath, '{"version":1,"snapshot":', 'utf8');
    const truncatedStore = createMemoryProvenanceAttestationFileStore(truncatedPath);
    const actual = {
      'valid-envelope': verifyMemoryProvenanceEnvelope(envelope, verifier),
      'wrong-key': verifyMemoryProvenanceEnvelope(envelope, wrongVerifier),
      'tampered-record': verifyMemoryProvenanceEnvelope(tamperedRecord, verifier),
      'tampered-signature': verifyMemoryProvenanceEnvelope(tamperedSignature, verifier),
      'tampered-merkle-proof': verifyMemoryProvenanceMerkleProof(tamperedProof, merkleRoot, snapshot.records.length),
      'atomic-store-roundtrip': restoredOk && restored.snapshot().digest === snapshot.digest,
      'truncated-store': truncatedStore.load() === null,
    };
    const secretSafe = !/PRIVATE KEY|BEGIN PRIVATE/.test(JSON.stringify(envelope));
    const rows = MEMORY_ATTESTATION_SCENARIOS.map(scenario => {
      const expected = expectedMemoryAttestationOutcome(scenario);
      return {
        caseId: MEMORY_ATTESTATION_CASE_ID,
        family: MEMORY_ATTESTATION_FAMILY,
        run: 1,
        scenario,
        ok: actual[scenario] === expected,
        expected,
        actual: actual[scenario],
        networkRequests,
        secretSafe,
        envelopeDigest: envelope.digest,
        merkleRoot,
      };
    });
    await writeFile(path.join(target, 'runs-debug.json'), JSON.stringify(rows, null, 2) + '\n');
    validateMemoryAttestationRows(rows);
    const assessment = assessMemoryAttestationEvidence(rows);
    const summary = {
      status: assessment.status,
      offlineOnly: false,
      requestCount: networkRequests,
      evidenceDigest: memoryAttestationEvidenceDigest(rows),
      envelopeDigest: envelope.digest,
      merkleRoot,
      recordCount: snapshot.records.length,
      assessment,
    };
    await writeFile(path.join(target, 'envelope.json'), JSON.stringify(envelope, null, 2) + '\n');
    await writeFile(path.join(target, 'proofs.json'), JSON.stringify(proofs, null, 2) + '\n');
    await writeFile(path.join(target, 'runs.json'), JSON.stringify(rows, null, 2) + '\n');
    await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    return summary;
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function replay(outDir) {
  const target = path.resolve(outDir);
  const envelope = JSON.parse(await readFile(path.join(target, 'envelope.json'), 'utf8'));
  const proofs = JSON.parse(await readFile(path.join(target, 'proofs.json'), 'utf8'));
  const rows = JSON.parse(await readFile(path.join(target, 'runs.json'), 'utf8'));
  const summary = JSON.parse(await readFile(path.join(target, 'summary.json'), 'utf8'));
  const publicKey = createPublicKey({ key: Buffer.from(envelope.attestation.publicKey, 'base64'), format: 'der', type: 'spki' });
  const verifier = createNodeEd25519Verifier(publicKey);
  if (!verifier || !verifyMemoryProvenanceEnvelope(envelope, verifier)) throw new Error('replay signature verification failed');
  const root = memoryProvenanceMerkleRoot(envelope.snapshot.records);
  if (root !== envelope.attestation.merkleRoot || !proofs.every((proof, index) =>
    verifyMemoryProvenanceMerkleProof(proof, root, envelope.snapshot.records.length) && proof.index === index)) {
    throw new Error('replay merkle verification failed');
  }
  validateMemoryAttestationRows(rows);
  const digest = memoryAttestationEvidenceDigest(rows);
  if (digest !== summary.evidenceDigest) throw new Error('replay digest mismatch');
  const assessment = assessMemoryAttestationEvidence(rows);
  const report = { status: assessment.status, requestCount: 0, replayMatches: true, evidenceDigest: digest, envelopeDigest: envelope.digest, merkleRoot: root, assessment };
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
