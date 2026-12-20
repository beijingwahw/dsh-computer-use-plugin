// Explicit append-only checkpoints for memory-provenance attestation.
// Host opt-in only; no private key, automatic signing, loading, or action dispatch.
import { canonicalDigest as digest } from './contentDigest';
import { exactKeys, isRecord, validDigest } from './dialects/recordShape';
import { hasSignatureFields } from './evidenceFields';
import {
  createHash, createPublicKey, verify as ed25519Verify, type KeyObject,
} from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { canonicalJson } from './dialects/canonical';
import { durableWalAcquireLock, durableWalAppendLine } from './durableWal';
import { tightenExistingFilePerms } from './filePerms';
import {
  memoryProvenanceMerkleProof,
  memoryProvenanceMerkleRoot,
  verifyMemoryProvenanceEnvelope,
  type MemoryProvenanceAttestationEnvelope,
  type MemoryProvenanceMerkleProof,
  type MemoryProvenanceSignature,
  type MemoryProvenanceSigner,
  type MemoryProvenanceVerifier,
} from './memoryProvenanceAttestation';
import type { MemoryProvenanceLedger } from './memoryProvenance';

export const MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS = Object.freeze({
  maxEntries: 4_096,
  maxLineBytes: 16 * 1024 * 1024,
  maxFileBytes: 64 * 1024 * 1024,
  maxRecordIds: 4_096,
  maxKeyFingerprints: 256,
  maxConsistencyPath: 32,
});

const LOG_DOMAIN = 'dsh-memory-provenance-attestation-log-v1';
const CONSISTENCY_DOMAIN = 'dsh-memory-provenance-attestation-log-consistency-v1';
const GENESIS_HASH = createHash('sha256').update(LOG_DOMAIN + ':genesis').digest('hex');
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const LOG_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SIGNATURE_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type MemoryProvenanceAttestationLogKind = 'attestation' | 'revocation' | 'key-rotation';
export type MemoryProvenanceAttestationLogReasonCode =
  | 'invalid-options'
  | 'invalid-log'
  | 'invalid-entry'
  | 'sequence-mismatch'
  | 'previous-hash-mismatch'
  | 'payload-digest-mismatch'
  | 'entry-hash-mismatch'
  | 'merkle-root-mismatch'
  | 'signature-invalid'
  | 'inactive-key'
  | 'revoked-key'
  | 'revoked-record'
  | 'unknown-record'
  | 'unknown-key'
  | 'invalid-rotation'
  | 'invalid-revocation'
  | 'rollback-detected'
  | 'rollback-unverifiable'
  | 'store-failed'
  | 'allowed';

export type MemoryProvenanceAttestationLogPayload =
  | { kind: 'attestation'; envelope: MemoryProvenanceAttestationEnvelope }
  | {
      kind: 'revocation';
      recordIds: string[];
      keyFingerprints: string[];
      reasonCode: 'compromised-record' | 'compromised-key' | 'host-revocation' | 'superseded';
    }
  | {
      kind: 'key-rotation';
      previousKeyFingerprint: string;
      nextPublicKey: string;
      nextKeyFingerprint: string;
      reasonCode: 'scheduled' | 'compromised' | 'host-rotation';
    };

export interface MemoryProvenanceAttestationLogEntry {
  version: 1;
  logId: string;
  seq: number;
  prevHash: string;
  kind: MemoryProvenanceAttestationLogKind;
  payload: MemoryProvenanceAttestationLogPayload;
  payloadDigest: string;
  entryHash: string;
  merkleRoot: string;
  signedAt: number;
  publicKey: string;
  keyFingerprint: string;
  signature: string;
}

export interface MemoryProvenanceAttestationLogSnapshot {
  version: 1;
  secretSafe: true;
  logId: string;
  entries: MemoryProvenanceAttestationLogEntry[];
  headHash: string;
  merkleRoot: string;
  activeKeyFingerprint: string;
  revokedRecordIds: string[];
  revokedKeyFingerprints: string[];
  knownKeyFingerprints: string[];
  latestEnvelope: MemoryProvenanceAttestationEnvelope | null;
  digest: string;
}

export interface MemoryProvenanceAttestationLogVerification {
  ok: boolean;
  reasonCode: MemoryProvenanceAttestationLogReasonCode;
  freshness: 'anchored' | 'unverifiable';
  entryCount: number;
  headHash: string;
  merkleRoot: string;
  activeKeyFingerprint: string;
  revokedRecordIds: string[];
  revokedKeyFingerprints: string[];
  knownKeyFingerprints: string[];
  latestEnvelope: MemoryProvenanceAttestationEnvelope | null;
  digest: string;
}

export interface MemoryProvenanceAttestationLogConsistencyProof {
  version: 1;
  logId: string;
  fromSize: number;
  toSize: number;
  fromRoot: string;
  toRoot: string;
  path: string[];
  digest: string;
}

export type MemoryProvenanceAttestationLogConsistencyReasonCode =
  | 'invalid-proof'
  | 'size-mismatch'
  | 'path-invalid'
  | 'root-mismatch'
  | 'allowed';

export interface MemoryProvenanceAttestationLogConsistencyVerification {
  ok: boolean;
  reasonCode: MemoryProvenanceAttestationLogConsistencyReasonCode;
  digest: string;
}

export interface MemoryProvenanceAttestationLogStore {
  load(): unknown[] | null;
  append(entry: MemoryProvenanceAttestationLogEntry): { ok: boolean; error?: string };
}

export interface MemoryProvenanceAttestationLogVerifyOptions {
  logId: string;
  initialKeyFingerprint: string;
  verifier: MemoryProvenanceVerifier;
  expectedHead?: string;
  minSequence?: number;
}

export interface MemoryProvenanceAttestationLogRestoreOptions extends MemoryProvenanceAttestationLogVerifyOptions {
  entries?: unknown[];
  store?: MemoryProvenanceAttestationLogStore;
  allowUnverifiableFreshness?: boolean;
}

export interface MemoryProvenanceAttestationLogCreateOptions {
  logId: string;
  initialKeyFingerprint: string;
  verifier: MemoryProvenanceVerifier;
  store?: MemoryProvenanceAttestationLogStore;
}

export type MemoryProvenanceAttestationLogAppendResult =
  | { ok: true; entry: MemoryProvenanceAttestationLogEntry }
  | { ok: false; reasonCode: MemoryProvenanceAttestationLogReasonCode };

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function validLogId(value: unknown): value is string {
  return typeof value === 'string' && LOG_ID_RE.test(value);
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

function publicKeyFingerprint(value: unknown): string | null {
  const parsed = parseEd25519PublicKey(value);
  return parsed === null ? null : createHash('sha256').update(parsed.spki).digest('hex');
}

function validStringList(value: unknown, max: number, valid: (item: unknown) => boolean): value is string[] {
  return Array.isArray(value) && value.length <= max && value.every(valid) && new Set(value).size === value.length;
}

function validPayload(value: unknown): value is MemoryProvenanceAttestationLogPayload {
  if (!isRecord(value)) return false;
  if (value.kind === 'attestation') {
    return exactKeys(value, ['kind', 'envelope']) && isRecord(value.envelope);
  }
  if (value.kind === 'revocation') {
    return exactKeys(value, ['kind', 'recordIds', 'keyFingerprints', 'reasonCode']) &&
      validStringList(value.recordIds, MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxRecordIds, validId) &&
      validStringList(value.keyFingerprints, MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxKeyFingerprints, validDigest) &&
      (value.recordIds.length > 0 || value.keyFingerprints.length > 0) &&
      ['compromised-record', 'compromised-key', 'host-revocation', 'superseded'].includes(value.reasonCode as string);
  }
  if (value.kind === 'key-rotation') {
    return exactKeys(value, ['kind', 'previousKeyFingerprint', 'nextPublicKey', 'nextKeyFingerprint', 'reasonCode']) &&
      validDigest(value.previousKeyFingerprint) && validDigest(value.nextKeyFingerprint) &&
      parseEd25519PublicKey(value.nextPublicKey) !== null &&
      publicKeyFingerprint(value.nextPublicKey) === value.nextKeyFingerprint &&
      ['scheduled', 'compromised', 'host-rotation'].includes(value.reasonCode as string);
  }
  return false;
}

function validEntryShape(value: unknown): value is MemoryProvenanceAttestationLogEntry {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'logId', 'seq', 'prevHash', 'kind', 'payload', 'payloadDigest',
    'entryHash', 'merkleRoot', 'signedAt', 'publicKey', 'keyFingerprint', 'signature',
  ])) return false;
  return value.version === 1 && validLogId(value.logId) && Number.isSafeInteger(value.seq) &&
    (value.seq as number) >= 1 && validDigest(value.prevHash) && validDigest(value.payloadDigest) &&
    validDigest(value.entryHash) && validDigest(value.merkleRoot) && Number.isSafeInteger(value.signedAt) &&
    (value.signedAt as number) >= 0 && validDigest(value.keyFingerprint) &&
    publicKeyFingerprint(value.publicKey) === value.keyFingerprint &&
    typeof value.signature === 'string' && value.signature.length <= 128 && SIGNATURE_RE.test(value.signature) &&
    validPayload(value.payload) && value.kind === value.payload.kind;
}

function entryHashOf(value: {
  logId: string;
  seq: number;
  prevHash: string;
  kind: MemoryProvenanceAttestationLogKind;
  payloadDigest: string;
}): string {
  return digest({ version: 1, ...value });
}

function logSignatureDigest(entry: Pick<MemoryProvenanceAttestationLogEntry,
  'logId' | 'seq' | 'entryHash' | 'merkleRoot' | 'signedAt'>): string {
  return digest({
    version: 1,
    domain: LOG_DOMAIN,
    logId: entry.logId,
    seq: entry.seq,
    entryHash: entry.entryHash,
    merkleRoot: entry.merkleRoot,
    signedAt: entry.signedAt,
  });
}

function rootForEntryHashes(hashes: readonly string[]): string {
  return memoryProvenanceMerkleRoot(hashes.map(hash => ({ digest: hash })));
}

function logLeafHash(entryHash: string): string {
  return createHash('sha256').update(Buffer.concat([Buffer.from([0]), Buffer.from(entryHash, 'hex')])).digest('hex');
}

function logNodeHash(left: string, right: string): string {
  return createHash('sha256').update(Buffer.concat([
    Buffer.from([1]), Buffer.from(left, 'hex'), Buffer.from(right, 'hex'),
  ])).digest('hex');
}

function largestPowerOfTwoLessThan(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

function merkleRootFromLeaves(leaves: readonly string[]): string {
  if (leaves.length === 0) return createHash('sha256').update('').digest('hex');
  if (leaves.length === 1) return leaves[0]!;
  const split = largestPowerOfTwoLessThan(leaves.length);
  return logNodeHash(merkleRootFromLeaves(leaves.slice(0, split)), merkleRootFromLeaves(leaves.slice(split)));
}

function consistencySubproof(m: number, leaves: readonly string[], complete: boolean): string[] {
  const n = leaves.length;
  if (m === n) return complete ? [] : [merkleRootFromLeaves(leaves)];
  const split = largestPowerOfTwoLessThan(n);
  if (m <= split) {
    return [
      ...consistencySubproof(m, leaves.slice(0, split), complete),
      merkleRootFromLeaves(leaves.slice(split)),
    ];
  }
  return [
    ...consistencySubproof(m - split, leaves.slice(split), false),
    merkleRootFromLeaves(leaves.slice(0, split)),
  ];
}

function verifyConsistencySubproof(
  oldRoot: string | null,
  m: number,
  n: number,
  complete: boolean,
  path: readonly string[],
  cursor: number,
): { oldRoot: string; newRoot: string; cursor: number } | null {
  if (m === n) {
    if (complete) return oldRoot === null ? null : { oldRoot, newRoot: oldRoot, cursor };
    if (cursor >= path.length) return null;
    const root = path[cursor]!;
    return { oldRoot: root, newRoot: root, cursor: cursor + 1 };
  }
  const split = largestPowerOfTwoLessThan(n);
  if (m <= split) {
    const left = verifyConsistencySubproof(oldRoot, m, split, complete, path, cursor);
    if (left === null || left.cursor >= path.length) return null;
    const right = path[left.cursor]!;
    return {
      oldRoot: left.oldRoot,
      newRoot: logNodeHash(left.newRoot, right),
      cursor: left.cursor + 1,
    };
  }
  const right = verifyConsistencySubproof(null, m - split, n - split, false, path, cursor);
  if (right === null || right.cursor >= path.length) return null;
  const left = path[right.cursor]!;
  return {
    oldRoot: logNodeHash(left, right.oldRoot),
    newRoot: logNodeHash(left, right.newRoot),
    cursor: right.cursor + 1,
  };
}

export function createMemoryProvenanceAttestationLogEntry(input: {
  logId: string;
  seq: number;
  prevHash: string;
  priorEntryHashes: readonly string[];
  payload: MemoryProvenanceAttestationLogPayload;
  signedAt: number;
  signer: MemoryProvenanceSigner;
}): MemoryProvenanceAttestationLogEntry | null {
  try {
    if (!validLogId(input.logId) || !Number.isSafeInteger(input.seq) || input.seq < 1 ||
        input.seq !== input.priorEntryHashes.length + 1 || !validDigest(input.prevHash) ||
        !Array.isArray(input.priorEntryHashes) || input.priorEntryHashes.length >= MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries ||
        input.priorEntryHashes.some(hash => !validDigest(hash)) || !validPayload(input.payload) ||
        !Number.isSafeInteger(input.signedAt) || input.signedAt < 0 || typeof input.signer !== 'function') return null;
    const payload = structuredClone(input.payload);
    const payloadDigest = digest(payload);
    const entryHash = entryHashOf({
      logId: input.logId, seq: input.seq, prevHash: input.prevHash,
      kind: payload.kind, payloadDigest,
    });
    const merkleRoot = rootForEntryHashes([...input.priorEntryHashes, entryHash]);
    const unsigned = {
      version: 1 as const, logId: input.logId, seq: input.seq, prevHash: input.prevHash,
      kind: payload.kind, payload, payloadDigest, entryHash, merkleRoot,
      signedAt: input.signedAt,
    };
    const signed = input.signer(logSignatureDigest(unsigned));
    if (!isRecord(signed) || !hasSignatureFields(signed) ||
        typeof signed.signature !== 'string' || signed.signature.length > 128 || !SIGNATURE_RE.test(signed.signature)) return null;
    const keyFingerprint = publicKeyFingerprint(signed.publicKey);
    if (keyFingerprint === null) return null;
    return { ...unsigned, publicKey: signed.publicKey, keyFingerprint, signature: signed.signature };
  } catch {
    return null;
  }
}

/** Cryptographic-only Ed25519 verifier for log entries; trust is enforced by log state. */
export function createNodeEd25519LogVerifier(): MemoryProvenanceVerifier {
  return (domainDigest: string, signed: MemoryProvenanceSignature): boolean => {
    try {
      if (!validDigest(domainDigest) || !isRecord(signed) || !hasSignatureFields(signed) ||
          typeof signed.signature !== 'string' || signed.signature.length > 128 || !SIGNATURE_RE.test(signed.signature)) return false;
      const signature = Buffer.from(signed.signature, 'base64');
      if (signature.length !== 64) return false;
      const parsed = parseEd25519PublicKey(signed.publicKey);
      return parsed !== null && ed25519Verify(null, Buffer.from(domainDigest, 'hex'), parsed.key, signature);
    } catch {
      return false;
    }
  };
}

function failedVerification(
  reasonCode: MemoryProvenanceAttestationLogReasonCode,
  details: Partial<MemoryProvenanceAttestationLogVerification> = {},
): MemoryProvenanceAttestationLogVerification {
  const base: MemoryProvenanceAttestationLogVerification = {
    ok: false,
    reasonCode,
    freshness: details.freshness ?? 'unverifiable',
    entryCount: details.entryCount ?? 0,
    headHash: details.headHash ?? GENESIS_HASH,
    merkleRoot: details.merkleRoot ?? rootForEntryHashes([]),
    activeKeyFingerprint: details.activeKeyFingerprint ?? '',
    revokedRecordIds: details.revokedRecordIds ?? [],
    revokedKeyFingerprints: details.revokedKeyFingerprints ?? [],
    knownKeyFingerprints: details.knownKeyFingerprints ?? [],
    latestEnvelope: details.latestEnvelope ?? null,
    digest: details.digest ?? digest({ reasonCode }),
  };
  return base;
}

export function memoryProvenanceAttestationLogMerkleRoot(
  entries: readonly { entryHash: string }[],
): string {
  if (!Array.isArray(entries) || entries.length > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries ||
      entries.some(entry => !isRecord(entry) || !validDigest(entry.entryHash))) {
    throw new Error('invalid memory provenance attestation log entries');
  }
  return rootForEntryHashes(entries.map(entry => entry.entryHash));
}

export function memoryProvenanceAttestationLogMerkleProof(
  entries: readonly { entryHash: string }[],
  index: number,
): MemoryProvenanceMerkleProof | null {
  if (!Array.isArray(entries) || entries.length > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries ||
      entries.some(entry => !isRecord(entry) || !validDigest(entry.entryHash))) return null;
  return memoryProvenanceMerkleProof(entries.map(entry => ({ digest: entry.entryHash })), index);
}

function consistencyProofDigest(value: Omit<MemoryProvenanceAttestationLogConsistencyProof, 'digest'>): string {
  return digest({ domain: CONSISTENCY_DOMAIN, ...value });
}

function validConsistencyProofShape(value: unknown): value is MemoryProvenanceAttestationLogConsistencyProof {
  if (!isRecord(value) || !exactKeys(value, [
    'version', 'logId', 'fromSize', 'toSize', 'fromRoot', 'toRoot', 'path', 'digest',
  ])) return false;
  return value.version === 1 && validLogId(value.logId) &&
    Number.isSafeInteger(value.fromSize) && Number.isSafeInteger(value.toSize) &&
    validDigest(value.fromRoot) && validDigest(value.toRoot) && validDigest(value.digest) &&
    Array.isArray(value.path) && value.path.length <= MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxConsistencyPath &&
    value.path.every(validDigest);
}

export function memoryProvenanceAttestationLogConsistencyProof(
  entries: readonly MemoryProvenanceAttestationLogEntry[],
  fromSize: number,
  toSize?: number,
): MemoryProvenanceAttestationLogConsistencyProof | null {
  try {
    if (!Array.isArray(entries) || entries.length === 0 || entries.length > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries ||
        !Number.isSafeInteger(fromSize)) return null;
    const targetSize = toSize ?? entries.length;
    if (!Number.isSafeInteger(targetSize) ||
        fromSize < 1 || targetSize < fromSize || targetSize > entries.length ||
        entries.some((entry, index) => !validEntryShape(entry) || entry.seq !== index + 1)) return null;
    const logId = entries[0]!.logId;
    if (entries.some(entry => entry.logId !== logId)) return null;
    const hashes = entries.slice(0, targetSize).map(entry => entry.entryHash);
    const fromRoot = rootForEntryHashes(hashes.slice(0, fromSize));
    const toRoot = rootForEntryHashes(hashes);
    if (entries[fromSize - 1]!.merkleRoot !== fromRoot || entries[targetSize - 1]!.merkleRoot !== toRoot) return null;
    const path = consistencySubproof(fromSize, hashes.map(logLeafHash), true);
    if (path.length > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxConsistencyPath) return null;
    const proof: Omit<MemoryProvenanceAttestationLogConsistencyProof, 'digest'> = {
      version: 1, logId, fromSize, toSize: targetSize, fromRoot, toRoot, path,
    };
    return { ...proof, digest: consistencyProofDigest(proof) };
  } catch {
    return null;
  }
}

export function verifyMemoryProvenanceAttestationLogConsistencyProof(
  proof: unknown,
): MemoryProvenanceAttestationLogConsistencyVerification {
  if (!validConsistencyProofShape(proof)) {
    return { ok: false, reasonCode: 'invalid-proof', digest: digest({ reasonCode: 'invalid-proof' }) };
  }
  if (proof.digest !== consistencyProofDigest({
    version: 1, logId: proof.logId, fromSize: proof.fromSize, toSize: proof.toSize,
    fromRoot: proof.fromRoot, toRoot: proof.toRoot, path: proof.path,
  })) {
    return { ok: false, reasonCode: 'invalid-proof', digest: proof.digest };
  }
  if (proof.fromSize < 1 || proof.toSize < proof.fromSize || proof.toSize > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries) {
    return { ok: false, reasonCode: 'size-mismatch', digest: proof.digest };
  }
  if (proof.fromSize === proof.toSize) {
    return proof.path.length === 0 && proof.fromRoot === proof.toRoot
      ? { ok: true, reasonCode: 'allowed', digest: proof.digest }
      : { ok: false, reasonCode: proof.path.length === 0 ? 'root-mismatch' : 'path-invalid', digest: proof.digest };
  }
  const verified = verifyConsistencySubproof(
    proof.fromRoot, proof.fromSize, proof.toSize, true, proof.path, 0,
  );
  if (verified === null || verified.cursor !== proof.path.length) {
    return { ok: false, reasonCode: 'path-invalid', digest: proof.digest };
  }
  if (verified.oldRoot !== proof.fromRoot) {
    return { ok: false, reasonCode: 'root-mismatch', digest: proof.digest };
  }
  return verified.newRoot === proof.toRoot
    ? { ok: true, reasonCode: 'allowed', digest: proof.digest }
    : { ok: false, reasonCode: 'root-mismatch', digest: proof.digest };
}

export type MemoryProvenanceAttestationLogRevocationInput = Omit<
  Extract<MemoryProvenanceAttestationLogPayload, { kind: 'revocation' }>, 'kind'
>;
export type MemoryProvenanceAttestationLogRotationInput = Omit<
  Extract<MemoryProvenanceAttestationLogPayload, { kind: 'key-rotation' }>, 'kind'
>;

export type MemoryProvenanceAttestationLogOpenResult =
  | { ok: true; log: MemoryProvenanceAttestationLog }
  | { ok: false; reasonCode: MemoryProvenanceAttestationLogReasonCode };

export class MemoryProvenanceAttestationLog {
  private readonly logId: string;
  private readonly initialKeyFingerprint: string;
  private readonly verifier: MemoryProvenanceVerifier;
  private readonly store: MemoryProvenanceAttestationLogStore | undefined;
  private entries: MemoryProvenanceAttestationLogEntry[];
  private state: MemoryProvenanceAttestationLogVerification;

  private constructor(
    logId: string,
    initialKeyFingerprint: string,
    verifier: MemoryProvenanceVerifier,
    store: MemoryProvenanceAttestationLogStore | undefined,
    entries: MemoryProvenanceAttestationLogEntry[],
    state: MemoryProvenanceAttestationLogVerification,
  ) {
    this.logId = logId;
    this.initialKeyFingerprint = initialKeyFingerprint;
    this.verifier = verifier;
    this.store = store;
    this.entries = entries;
    this.state = state;
  }

  static create(options: MemoryProvenanceAttestationLogCreateOptions): MemoryProvenanceAttestationLogOpenResult {
    if (!isRecord(options) || !validLogId(options.logId) ||
        !validDigest(options.initialKeyFingerprint) || typeof options.verifier !== 'function') {
      return { ok: false, reasonCode: 'invalid-options' };
    }
    const logId = options.logId;
    let stored: unknown[] = [];
    if (options.store !== undefined) {
      try {
        const loaded = options.store.load();
        if (loaded === null) return { ok: false, reasonCode: 'invalid-log' };
        if (!Array.isArray(loaded) || loaded.length !== 0) return { ok: false, reasonCode: 'invalid-log' };
        stored = loaded;
      } catch {
        return { ok: false, reasonCode: 'invalid-log' };
      }
    }
    const state = verifyMemoryProvenanceAttestationLog(stored, {
      logId, initialKeyFingerprint: options.initialKeyFingerprint, verifier: options.verifier,
    });
    if (!state.ok) return { ok: false, reasonCode: state.reasonCode };
    return { ok: true, log: new MemoryProvenanceAttestationLog(
      logId, options.initialKeyFingerprint, options.verifier, options.store, [], state,
    ) };
  }

  static restore(options: MemoryProvenanceAttestationLogRestoreOptions): MemoryProvenanceAttestationLogOpenResult {
    if (!isRecord(options) || !validLogId(options.logId) || !validDigest(options.initialKeyFingerprint) ||
        typeof options.verifier !== 'function') return { ok: false, reasonCode: 'invalid-options' };
    let entries: unknown;
    try {
      entries = options.store !== undefined ? options.store.load() : (options.entries === undefined ? [] : options.entries);
    } catch {
      return { ok: false, reasonCode: 'invalid-log' };
    }
    if (!Array.isArray(entries)) return { ok: false, reasonCode: 'invalid-log' };
    const state = verifyMemoryProvenanceAttestationLog(entries, options);
    if (!state.ok) return { ok: false, reasonCode: state.reasonCode };
    if (state.freshness === 'unverifiable' && options.allowUnverifiableFreshness !== true) {
      return { ok: false, reasonCode: 'rollback-unverifiable' };
    }
    return { ok: true, log: new MemoryProvenanceAttestationLog(
      options.logId, options.initialKeyFingerprint, options.verifier,
      options.store, structuredClone(entries) as MemoryProvenanceAttestationLogEntry[], state,
    ) };
  }

  appendAttestation(
    envelope: MemoryProvenanceAttestationEnvelope,
    signer: MemoryProvenanceSigner,
    signedAt: number,
  ): MemoryProvenanceAttestationLogAppendResult {
    if (!verifyMemoryProvenanceEnvelope(envelope, this.verifier) ||
        envelope.attestation.keyFingerprint !== this.state.activeKeyFingerprint ||
        envelope.snapshot.records.some(record => this.state.revokedRecordIds.includes(record.id))) {
      return { ok: false, reasonCode: 'invalid-entry' };
    }
    return this.append({ kind: 'attestation', envelope }, signer, signedAt);
  }

  appendRevocation(
    input: MemoryProvenanceAttestationLogRevocationInput,
    signer: MemoryProvenanceSigner,
    signedAt: number,
  ): MemoryProvenanceAttestationLogAppendResult {
    return this.append({ kind: 'revocation', ...input }, signer, signedAt);
  }

  appendKeyRotation(
    input: MemoryProvenanceAttestationLogRotationInput,
    signer: MemoryProvenanceSigner,
    signedAt: number,
  ): MemoryProvenanceAttestationLogAppendResult {
    return this.append({ kind: 'key-rotation', ...input }, signer, signedAt);
  }

  snapshot(): MemoryProvenanceAttestationLogSnapshot {
    const snapshot = {
      version: 1 as const,
      secretSafe: true as const,
      logId: this.logId,
      entries: structuredClone(this.entries),
      headHash: this.state.headHash,
      merkleRoot: this.state.merkleRoot,
      activeKeyFingerprint: this.state.activeKeyFingerprint,
      revokedRecordIds: [...this.state.revokedRecordIds],
      revokedKeyFingerprints: [...this.state.revokedKeyFingerprints],
      knownKeyFingerprints: [...this.state.knownKeyFingerprints],
      latestEnvelope: structuredClone(this.state.latestEnvelope),
    };
    return { ...snapshot, digest: digest(snapshot) };
  }

  inclusionProof(index: number): MemoryProvenanceMerkleProof | null {
    const proof = memoryProvenanceAttestationLogMerkleProof(this.entries, index);
    return proof !== null && proof.treeSize === this.entries.length ? proof : null;
  }

  consistencyProof(
    fromSize: number,
    toSize: number = this.entries.length,
  ): MemoryProvenanceAttestationLogConsistencyProof | null {
    return memoryProvenanceAttestationLogConsistencyProof(this.entries, fromSize, toSize);
  }

  verifyConsistencyProof(
    proof: unknown,
  ): MemoryProvenanceAttestationLogConsistencyVerification {
    return verifyMemoryProvenanceAttestationLogConsistencyProof(proof);
  }

  latestEnvelope(): MemoryProvenanceAttestationEnvelope | null {
    return structuredClone(this.state.latestEnvelope);
  }

  restoreLedger(ledger: MemoryProvenanceLedger): { ok: boolean; reasonCode: MemoryProvenanceAttestationLogReasonCode } {
    const envelope = this.state.latestEnvelope;
    if (envelope === null) return { ok: false, reasonCode: 'invalid-log' };
    if (this.state.revokedKeyFingerprints.includes(envelope.attestation.keyFingerprint)) {
      return { ok: false, reasonCode: 'revoked-key' };
    }
    if (envelope.attestation.keyFingerprint !== this.state.activeKeyFingerprint) {
      return { ok: false, reasonCode: 'inactive-key' };
    }
    if (envelope.snapshot.records.some(record => this.state.revokedRecordIds.includes(record.id))) {
      return { ok: false, reasonCode: 'revoked-record' };
    }
    return ledger.restore(envelope.snapshot)
      ? { ok: true, reasonCode: 'allowed' }
      : { ok: false, reasonCode: 'invalid-entry' };
  }

  verify(): MemoryProvenanceAttestationLogVerification {
    return verifyMemoryProvenanceAttestationLog(this.entries, {
      logId: this.logId,
      initialKeyFingerprint: this.initialKeyFingerprint,
      verifier: this.verifier,
      expectedHead: this.state.headHash,
      minSequence: this.entries.length,
    });
  }

  private append(
    payload: MemoryProvenanceAttestationLogPayload,
    signer: MemoryProvenanceSigner,
    signedAt: number,
  ): MemoryProvenanceAttestationLogAppendResult {
    const entry = createMemoryProvenanceAttestationLogEntry({
      logId: this.logId,
      seq: this.entries.length + 1,
      prevHash: this.state.headHash,
      priorEntryHashes: this.entries.map(item => item.entryHash),
      payload,
      signedAt,
      signer,
    });
    if (entry === null) return { ok: false, reasonCode: 'invalid-entry' };
    const candidate = [...this.entries, entry];
    const state = verifyMemoryProvenanceAttestationLog(candidate, {
      logId: this.logId,
      initialKeyFingerprint: this.initialKeyFingerprint,
      verifier: this.verifier,
      expectedHead: entry.entryHash,
      minSequence: candidate.length,
    });
    if (!state.ok) return { ok: false, reasonCode: state.reasonCode };
    if (this.store !== undefined) {
      try {
        const saved = this.store.append(entry);
        if (!saved.ok) return { ok: false, reasonCode: 'store-failed' };
      } catch {
        return { ok: false, reasonCode: 'store-failed' };
      }
    }
    this.entries = candidate;
    this.state = state;
    return { ok: true, entry };
  }
}

export function createMemoryProvenanceAttestationLogFileStore(
  filePath: string,
): MemoryProvenanceAttestationLogStore {
  return {
    load(): unknown[] | null {
      try {
        if (!existsSync(filePath)) return [];
        tightenExistingFilePerms(filePath);
        if (statSync(filePath).size > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxFileBytes) return null;
        const text = readFileSync(filePath, 'utf8');
        if (text === '') return [];
        if (!text.endsWith('\n')) return null;
        const lines = text.slice(0, -1).split('\n');
        if (lines.length > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries || lines.some(line => line === '')) return null;
        const rows: unknown[] = [];
        for (const line of lines) {
          if (Buffer.byteLength(line, 'utf8') > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxLineBytes) return null;
          rows.push(JSON.parse(line) as unknown);
        }
        return rows;
      } catch {
        return null;
      }
    },
    append(entry: MemoryProvenanceAttestationLogEntry): { ok: boolean; error?: string } {
      if (!validEntryShape(entry)) return { ok: false, error: 'invalid-entry' };
      const line = canonicalJson(entry) + '\n';
      if (Buffer.byteLength(line, 'utf8') > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxLineBytes) {
        return { ok: false, error: 'line-too-large' };
      }
      const lock = durableWalAcquireLock({ walPath: filePath, staleRecovery: false });
      if (!lock.ok) return { ok: false, error: `lock-${lock.reason}` };
      try {
        const currentSize = existsSync(filePath) ? statSync(filePath).size : 0;
        if (currentSize + Buffer.byteLength(line, 'utf8') > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxFileBytes) {
          return { ok: false, error: 'file-too-large' };
        }
        const appended = durableWalAppendLine({ filePath, line });
        if (!appended.ok) return { ok: false, error: appended.error ?? 'append-failed' };
        tightenExistingFilePerms(filePath);
        return { ok: true };
      } catch {
        return { ok: false, error: 'append-failed' };
      } finally {
        lock.release();
      }
    },
  };
}

export function verifyMemoryProvenanceAttestationLog(
  entries: unknown,
  options: MemoryProvenanceAttestationLogVerifyOptions,
): MemoryProvenanceAttestationLogVerification {
  if (!isRecord(options) || !validLogId(options.logId) || !validDigest(options.initialKeyFingerprint) ||
      typeof options.verifier !== 'function' || (options.expectedHead !== undefined && !validDigest(options.expectedHead)) ||
      (options.minSequence !== undefined && (!Number.isSafeInteger(options.minSequence) || options.minSequence < 0)) ||
      !Array.isArray(entries) || entries.length > MEMORY_PROVENANCE_ATTESTATION_LOG_LIMITS.maxEntries) {
    return failedVerification('invalid-options');
  }

  const hashes: string[] = [];
  const seenRecordIds = new Set<string>();
  const revokedRecordIds = new Set<string>();
  const revokedKeyFingerprints = new Set<string>();
  const knownKeyFingerprints = new Set<string>([options.initialKeyFingerprint]);
  let activeKeyFingerprint = options.initialKeyFingerprint;
  let latestEnvelope: MemoryProvenanceAttestationEnvelope | null = null;
  let lastSignedAt = -1;

  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (!validEntryShape(entry) || entry.logId !== options.logId || entry.seq !== index + 1) {
      return failedVerification('invalid-entry', { entryCount: index, headHash: hashes.at(-1) ?? GENESIS_HASH });
    }
    const expectedPrev = index === 0 ? GENESIS_HASH : hashes[index - 1]!;
    if (entry.prevHash !== expectedPrev) return failedVerification('previous-hash-mismatch', { entryCount: index });
    if (entry.payloadDigest !== digest(entry.payload)) return failedVerification('payload-digest-mismatch', { entryCount: index });
    const expectedEntryHash = entryHashOf({
      logId: entry.logId, seq: entry.seq, prevHash: entry.prevHash,
      kind: entry.kind, payloadDigest: entry.payloadDigest,
    });
    if (entry.entryHash !== expectedEntryHash) return failedVerification('entry-hash-mismatch', { entryCount: index });
    hashes.push(entry.entryHash);
    if (entry.merkleRoot !== rootForEntryHashes(hashes)) return failedVerification('merkle-root-mismatch', { entryCount: index });
    if (entry.signedAt < lastSignedAt) return failedVerification('invalid-entry', { entryCount: index });
    lastSignedAt = entry.signedAt;
    if (revokedKeyFingerprints.has(entry.keyFingerprint)) return failedVerification('revoked-key', { entryCount: index });
    if (entry.keyFingerprint !== activeKeyFingerprint) return failedVerification('inactive-key', { entryCount: index });
    let signatureOk = false;
    try {
      signatureOk = options.verifier(logSignatureDigest(entry), {
        publicKey: entry.publicKey, signature: entry.signature,
      }) === true;
    } catch {
      signatureOk = false;
    }
    if (!signatureOk) return failedVerification('signature-invalid', { entryCount: index });

    const payload = entry.payload;
    if (payload.kind === 'attestation') {
      const envelope = payload.envelope;
      const envelopeValid = verifyMemoryProvenanceEnvelope(envelope, options.verifier);
      const records = isRecord(envelope) && isRecord(envelope.snapshot) && Array.isArray(envelope.snapshot.records)
        ? envelope.snapshot.records : [];
      const hasRevokedRecord = records.some(record => isRecord(record) && typeof record.id === 'string' && revokedRecordIds.has(record.id));
      if (!envelopeValid || envelope.attestation.keyFingerprint !== activeKeyFingerprint || hasRevokedRecord) {
        return failedVerification(hasRevokedRecord ? 'revoked-record' : 'invalid-entry', { entryCount: index });
      }
      for (const record of records) {
        if (isRecord(record) && typeof record.id === 'string') seenRecordIds.add(record.id);
      }
      latestEnvelope = structuredClone(envelope);
    } else if (payload.kind === 'revocation') {
      if (payload.keyFingerprints.includes(activeKeyFingerprint) ||
          payload.recordIds.some(id => !seenRecordIds.has(id)) ||
          payload.keyFingerprints.some(fp => !knownKeyFingerprints.has(fp))) {
        return failedVerification(payload.keyFingerprints.includes(activeKeyFingerprint) ? 'invalid-revocation' :
          payload.recordIds.some(id => !seenRecordIds.has(id)) ? 'unknown-record' : 'unknown-key', { entryCount: index });
      }
      for (const id of payload.recordIds) revokedRecordIds.add(id);
      for (const fp of payload.keyFingerprints) revokedKeyFingerprints.add(fp);
    } else {
      if (payload.previousKeyFingerprint !== activeKeyFingerprint ||
          payload.nextKeyFingerprint === activeKeyFingerprint ||
          revokedKeyFingerprints.has(payload.nextKeyFingerprint) ||
          knownKeyFingerprints.has(payload.nextKeyFingerprint)) {
        return failedVerification('invalid-rotation', { entryCount: index });
      }
      knownKeyFingerprints.add(payload.nextKeyFingerprint);
      activeKeyFingerprint = payload.nextKeyFingerprint;
    }
  }

  const headHash = hashes.at(-1) ?? GENESIS_HASH;
  const merkleRoot = rootForEntryHashes(hashes);
  if (options.expectedHead !== undefined && options.expectedHead !== headHash) {
    return failedVerification('rollback-detected', { entryCount: entries.length, headHash, merkleRoot });
  }
  if (options.minSequence !== undefined && entries.length < options.minSequence) {
    return failedVerification('rollback-detected', { entryCount: entries.length, headHash, merkleRoot });
  }
  const freshness = options.expectedHead !== undefined || options.minSequence !== undefined ? 'anchored' : 'unverifiable';
  const revokedRecords = [...revokedRecordIds].sort();
  const revokedKeys = [...revokedKeyFingerprints].sort();
  const knownKeys = [...knownKeyFingerprints].sort();
  const summary = {
    logId: options.logId, entryCount: entries.length, headHash, merkleRoot,
    activeKeyFingerprint, revokedRecordIds: revokedRecords,
    revokedKeyFingerprints: revokedKeys, knownKeyFingerprints: knownKeys,
    latestEnvelopeDigest: latestEnvelope?.digest ?? null, freshness,
  };
  return {
    ok: true,
    reasonCode: freshness === 'anchored' ? 'allowed' : 'rollback-unverifiable',
    freshness,
    entryCount: entries.length,
    headHash,
    merkleRoot,
    activeKeyFingerprint,
    revokedRecordIds: revokedRecords,
    revokedKeyFingerprints: revokedKeys,
    knownKeyFingerprints: knownKeys,
    latestEnvelope,
    digest: digest(summary),
  };
}
