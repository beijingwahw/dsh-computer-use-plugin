// Explicit, host-attested persistence for memory-provenance snapshots.
// RFC-6962 Merkle proofs + Ed25519 signatures; no private key is stored here.
import { canonicalDigest as digest } from './contentDigest';
import { exactKeys, isRecord, validDigest } from './dialects/recordShape';
import { hasSignatureFields } from './evidenceFields';
import { createHash, createPublicKey, sign as ed25519Sign, timingSafeEqual, verify as ed25519Verify, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { canonicalJson } from './dialects/canonical';
import { durableWalWriteFileAtomic } from './durableWal';
import { tightenExistingFilePerms, tightenFilePerms } from './filePerms';
import { verifyMemoryProvenanceSnapshot, type MemoryProvenanceLedger, type MemoryProvenanceSnapshot } from './memoryProvenance';

const MEMORY_PROVENANCE_ATTESTATION_DOMAIN = 'dsh-memory-provenance-attestation-v1';
const MEMORY_PROVENANCE_ATTESTATION_LIMITS = Object.freeze({
  maxRecords: 4_096,
  maxProofPath: 32,
  maxEnvelopeBytes: 8 * 1024 * 1024,
});

export interface MemoryProvenanceMerkleProof {
  index: number;
  treeSize: number;
  leaf: string;
  path: Array<{ hash: string; leafIsLeft: boolean }>;
}

export interface MemoryProvenanceAttestation {
  version: 1;
  domain: typeof MEMORY_PROVENANCE_ATTESTATION_DOMAIN;
  snapshotDigest: string;
  merkleRoot: string;
  recordCount: number;
  signedAt: number;
  publicKey: string;
  keyFingerprint: string;
  signature: string;
}

export interface MemoryProvenanceAttestationEnvelope {
  version: 1;
  snapshot: MemoryProvenanceSnapshot;
  attestation: MemoryProvenanceAttestation;
  digest: string;
}

export interface MemoryProvenanceSignature {
  publicKey: string;
  signature: string;
}

export type MemoryProvenanceSigner = (digest: string) => MemoryProvenanceSignature | null;
export type MemoryProvenanceVerifier = (digest: string, signature: MemoryProvenanceSignature) => boolean;

export interface MemoryProvenanceAttestationStore {
  load(): unknown | null;
  save(envelope: MemoryProvenanceAttestationEnvelope): { ok: boolean; error?: string; perms?: 'insecure-perms' };
}

const SIGNATURE_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function leafHash(recordDigest: string): string {
  return createHash('sha256').update(Buffer.concat([Buffer.from([0]), Buffer.from(recordDigest, 'hex')])).digest('hex');
}

function nodeHash(left: string, right: string): string {
  return createHash('sha256').update(Buffer.concat([
    Buffer.from([1]), Buffer.from(left, 'hex'), Buffer.from(right, 'hex'),
  ])).digest('hex');
}

function largestPowerOfTwoLessThan(n: number): number {
  let p = 1;
  while (p * 2 < n) p *= 2;
  return p;
}

function merkleRootFromLeaves(leaves: readonly string[]): string {
  if (leaves.length === 0) return createHash('sha256').update('').digest('hex');
  if (leaves.length === 1) return leaves[0]!;
  const split = largestPowerOfTwoLessThan(leaves.length);
  return nodeHash(merkleRootFromLeaves(leaves.slice(0, split)), merkleRootFromLeaves(leaves.slice(split)));
}

export function memoryProvenanceMerkleRoot(records: readonly { digest: string }[]): string {
  if (!Array.isArray(records) || records.length > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
      records.some(record => !isRecord(record) || !validDigest(record.digest))) {
    throw new Error('invalid memory provenance records');
  }
  return merkleRootFromLeaves(records.map(record => leafHash(record.digest)));
}

export function memoryProvenanceMerkleProof(
  records: readonly { digest: string }[],
  index: number,
): MemoryProvenanceMerkleProof | null {
  if (!Array.isArray(records) || records.length > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
      !Number.isSafeInteger(index) || index < 0 || index >= records.length ||
      records.some(record => !isRecord(record) || !validDigest(record.digest))) return null;
  const leaves = records.map(record => leafHash(record.digest));
  const path: MemoryProvenanceMerkleProof['path'] = [];
  const visit = (nodes: readonly string[], target: number): string => {
    if (nodes.length === 1) return nodes[0]!;
    const split = largestPowerOfTwoLessThan(nodes.length);
    if (target < split) {
      path.push({ hash: merkleRootFromLeaves(nodes.slice(split)), leafIsLeft: true });
      return visit(nodes.slice(0, split), target);
    }
    path.push({ hash: merkleRootFromLeaves(nodes.slice(0, split)), leafIsLeft: false });
    return visit(nodes.slice(split), target - split);
  };
  const leaf = visit(leaves, index);
  path.reverse();
  return { index, treeSize: records.length, leaf, path };
}

export function verifyMemoryProvenanceMerkleProof(
  proof: unknown,
  root: string,
  recordCount: number,
): boolean {
  if (!isRecord(proof) || !validDigest(root) || !Number.isSafeInteger(recordCount) || recordCount < 0 ||
      recordCount > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
      !exactKeys(proof, ['index', 'treeSize', 'leaf', 'path']) ||
      !Number.isSafeInteger(proof.index) || (proof.index as number) < 0 ||
      !Number.isSafeInteger(proof.treeSize) || proof.treeSize !== recordCount ||
      (proof.index as number) >= recordCount || !validDigest(proof.leaf) || !Array.isArray(proof.path) ||
      proof.path.length > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxProofPath) return false;
  let hash = proof.leaf;
  for (const step of proof.path) {
    if (!isRecord(step) || !exactKeys(step, ['hash', 'leafIsLeft']) ||
        !validDigest(step.hash) || typeof step.leafIsLeft !== 'boolean') return false;
    hash = step.leafIsLeft ? nodeHash(hash, step.hash) : nodeHash(step.hash, hash);
  }
  return hash === root;
}

function parseEd25519PublicKey(value: unknown): { key: KeyObject; spki: Buffer } | null {
  if (typeof value !== 'string' || value.length > 256 || !SIGNATURE_RE.test(value)) return null;
  try {
    const spki = Buffer.from(value, 'base64');
    const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' ? { key, spki } : null;
  } catch {
    return null;
  }
}

function validSignature(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 128 || !SIGNATURE_RE.test(value)) return false;
  try { return Buffer.from(value, 'base64').length === 64; } catch { return false; }
}

function validAttestation(value: unknown): value is MemoryProvenanceAttestation {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'domain', 'snapshotDigest', 'merkleRoot', 'recordCount',
    'signedAt', 'publicKey', 'keyFingerprint', 'signature',
  ])) return false;
  if (value.version !== 1 || value.domain !== MEMORY_PROVENANCE_ATTESTATION_DOMAIN ||
      !validDigest(value.snapshotDigest) || !validDigest(value.merkleRoot) ||
      !Number.isSafeInteger(value.recordCount) || (value.recordCount as number) < 0 ||
      (value.recordCount as number) > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
      !Number.isSafeInteger(value.signedAt) || (value.signedAt as number) < 0 ||
      !validDigest(value.keyFingerprint) || !validSignature(value.signature)) return false;
  const parsed = parseEd25519PublicKey(value.publicKey);
  return parsed !== null && createHash('sha256').update(parsed.spki).digest('hex') === value.keyFingerprint;
}

function attestationDomainDigest(value: {
  snapshotDigest: string;
  merkleRoot: string;
  recordCount: number;
  signedAt: number;
}): string {
  return digest({
    version: 1,
    domain: MEMORY_PROVENANCE_ATTESTATION_DOMAIN,
    snapshotDigest: value.snapshotDigest,
    merkleRoot: value.merkleRoot,
    recordCount: value.recordCount,
    signedAt: value.signedAt,
  });
}

function validEnvelopeShape(value: unknown): value is MemoryProvenanceAttestationEnvelope {
  if (!isRecord(value) || !exactKeys(value, ['version', 'snapshot', 'attestation', 'digest']) ||
      value.version !== 1 || !validDigest(value.digest) || !validAttestation(value.attestation) ||
      !verifyMemoryProvenanceSnapshot(value.snapshot)) return false;
  const snapshot = value.snapshot as MemoryProvenanceSnapshot;
  return value.attestation.snapshotDigest === snapshot.digest &&
    value.attestation.recordCount === snapshot.records.length &&
    value.attestation.merkleRoot === memoryProvenanceMerkleRoot(snapshot.records) &&
    value.digest === digest({ version: 1, snapshot, attestation: value.attestation });
}

export function attestMemoryProvenanceEnvelope(
  snapshot: MemoryProvenanceSnapshot,
  signer: MemoryProvenanceSigner,
  signedAt: number,
): MemoryProvenanceAttestationEnvelope | null {
  try {
    if (!verifyMemoryProvenanceSnapshot(snapshot) || typeof signer !== 'function' ||
        !Number.isSafeInteger(signedAt) || signedAt < 0) return null;
    const merkleRoot = memoryProvenanceMerkleRoot(snapshot.records);
    const domainDigest = attestationDomainDigest({
      snapshotDigest: snapshot.digest,
      merkleRoot,
      recordCount: snapshot.records.length,
      signedAt,
    });
    const signed = signer(domainDigest);
    if (!isRecord(signed) || !hasSignatureFields(signed) ||
        !validSignature(signed.signature)) return null;
    const parsed = parseEd25519PublicKey(signed.publicKey);
    if (parsed === null) return null;
    const attestation: MemoryProvenanceAttestation = {
      version: 1,
      domain: MEMORY_PROVENANCE_ATTESTATION_DOMAIN,
      snapshotDigest: snapshot.digest,
      merkleRoot,
      recordCount: snapshot.records.length,
      signedAt,
      publicKey: signed.publicKey,
      keyFingerprint: createHash('sha256').update(parsed.spki).digest('hex'),
      signature: signed.signature,
    };
    return {
      version: 1,
      snapshot,
      attestation,
      digest: digest({ version: 1, snapshot, attestation }),
    };
  } catch {
    return null;
  }
}

export function verifyMemoryProvenanceEnvelope(
  envelope: unknown,
  verifier: MemoryProvenanceVerifier,
): boolean {
  try {
    if (!validEnvelopeShape(envelope) || typeof verifier !== 'function') return false;
    const domainDigest = attestationDomainDigest({
      snapshotDigest: envelope.attestation.snapshotDigest,
      merkleRoot: envelope.attestation.merkleRoot,
      recordCount: envelope.attestation.recordCount,
      signedAt: envelope.attestation.signedAt,
    });
    return verifier(domainDigest, {
      publicKey: envelope.attestation.publicKey,
      signature: envelope.attestation.signature,
    }) === true;
  } catch {
    return false;
  }
}

export function createNodeEd25519Signer(privateKey: KeyObject): MemoryProvenanceSigner | null {
  try {
    if (privateKey.asymmetricKeyType !== 'ed25519') return null;
    const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
    return (domainDigest: string): MemoryProvenanceSignature | null => {
      try {
        if (!validDigest(domainDigest)) return null;
        return {
          publicKey,
          signature: ed25519Sign(null, Buffer.from(domainDigest, 'hex'), privateKey).toString('base64'),
        };
      } catch {
        return null;
      }
    };
  } catch {
    return null;
  }
}

export function createNodeEd25519Verifier(publicKey: KeyObject): MemoryProvenanceVerifier | null {
  try {
    if (publicKey.asymmetricKeyType !== 'ed25519') return null;
    const allowed = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
    return (domainDigest: string, signed: MemoryProvenanceSignature): boolean => {
      try {
        if (!validDigest(domainDigest) || !validSignature(signed?.signature)) return false;
        const parsed = parseEd25519PublicKey(signed?.publicKey);
        if (parsed === null || parsed.spki.length !== allowed.length ||
            !timingSafeEqual(parsed.spki, allowed)) return false;
        return ed25519Verify(null, Buffer.from(domainDigest, 'hex'), parsed.key, Buffer.from(signed.signature, 'base64'));
      } catch {
        return false;
      }
    };
  } catch {
    return null;
  }
}

export function createMemoryProvenanceAttestationFileStore(filePath: string): MemoryProvenanceAttestationStore {
  return {
    load(): unknown | null {
      try {
        if (!existsSync(filePath)) return null;
        tightenExistingFilePerms(filePath);
        if (statSync(filePath).size > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxEnvelopeBytes) return null;
        return JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
      } catch {
        return null;
      }
    },
    save(envelope: MemoryProvenanceAttestationEnvelope): { ok: boolean; error?: string; perms?: 'insecure-perms' } {
      if (!validEnvelopeShape(envelope)) return { ok: false, error: 'invalid-envelope' };
      const written = durableWalWriteFileAtomic({
        filePath,
        content: canonicalJson(envelope) + '\n',
      });
      if (!written.ok) return { ok: false, error: written.error ?? 'atomic-write-failed' };
      const tightened = tightenFilePerms(filePath);
      return tightened ? { ok: true } : { ok: true, perms: 'insecure-perms' };
    },
  };
}

export function loadVerifiedMemoryProvenanceEnvelope(
  store: MemoryProvenanceAttestationStore,
  verifier: MemoryProvenanceVerifier,
): MemoryProvenanceAttestationEnvelope | null {
  const loaded = store.load();
  return verifyMemoryProvenanceEnvelope(loaded, verifier) ? loaded as MemoryProvenanceAttestationEnvelope : null;
}

export function restoreAttestedMemoryProvenance(
  ledger: MemoryProvenanceLedger,
  envelope: unknown,
  verifier: MemoryProvenanceVerifier,
): boolean {
  return verifyMemoryProvenanceEnvelope(envelope, verifier) && ledger.restore((envelope as MemoryProvenanceAttestationEnvelope).snapshot);
}
