// Explicit, host-attested persistence for memory-provenance snapshots.
// RFC-6962 Merkle proofs + Ed25519 signatures; no private key is stored here.
import { canonicalDigest as digest } from './contentDigest.js';
import { exactKeys, isRecord, validDigest } from './dialects/recordShape.js';
import { hasSignatureFields } from './evidenceFields.js';
import { createHash, createPublicKey, sign as ed25519Sign, timingSafeEqual, verify as ed25519Verify } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { canonicalJson } from './dialects/canonical.js';
import { durableWalWriteFileAtomic } from './durableWal.js';
import { tightenExistingFilePerms, tightenFilePerms } from './filePerms.js';
import { verifyMemoryProvenanceSnapshot } from './memoryProvenance.js';
const MEMORY_PROVENANCE_ATTESTATION_DOMAIN = 'dsh-memory-provenance-attestation-v1';
const MEMORY_PROVENANCE_ATTESTATION_LIMITS = Object.freeze({
    maxRecords: 4096,
    maxProofPath: 32,
    maxEnvelopeBytes: 8 * 1024 * 1024,
});
const SIGNATURE_RE = /^[A-Za-z0-9+/]+={0,2}$/;
function leafHash(recordDigest) {
    return createHash('sha256').update(Buffer.concat([Buffer.from([0]), Buffer.from(recordDigest, 'hex')])).digest('hex');
}
function nodeHash(left, right) {
    return createHash('sha256').update(Buffer.concat([
        Buffer.from([1]), Buffer.from(left, 'hex'), Buffer.from(right, 'hex'),
    ])).digest('hex');
}
function largestPowerOfTwoLessThan(n) {
    let p = 1;
    while (p * 2 < n)
        p *= 2;
    return p;
}
function merkleRootFromLeaves(leaves) {
    if (leaves.length === 0)
        return createHash('sha256').update('').digest('hex');
    if (leaves.length === 1)
        return leaves[0];
    const split = largestPowerOfTwoLessThan(leaves.length);
    return nodeHash(merkleRootFromLeaves(leaves.slice(0, split)), merkleRootFromLeaves(leaves.slice(split)));
}
export function memoryProvenanceMerkleRoot(records) {
    if (!Array.isArray(records) || records.length > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
        records.some(record => !isRecord(record) || !validDigest(record.digest))) {
        throw new Error('invalid memory provenance records');
    }
    return merkleRootFromLeaves(records.map(record => leafHash(record.digest)));
}
export function memoryProvenanceMerkleProof(records, index) {
    if (!Array.isArray(records) || records.length > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
        !Number.isSafeInteger(index) || index < 0 || index >= records.length ||
        records.some(record => !isRecord(record) || !validDigest(record.digest)))
        return null;
    const leaves = records.map(record => leafHash(record.digest));
    const path = [];
    const visit = (nodes, target) => {
        if (nodes.length === 1)
            return nodes[0];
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
export function verifyMemoryProvenanceMerkleProof(proof, root, recordCount) {
    if (!isRecord(proof) || !validDigest(root) || !Number.isSafeInteger(recordCount) || recordCount < 0 ||
        recordCount > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
        !exactKeys(proof, ['index', 'treeSize', 'leaf', 'path']) ||
        !Number.isSafeInteger(proof.index) || proof.index < 0 ||
        !Number.isSafeInteger(proof.treeSize) || proof.treeSize !== recordCount ||
        proof.index >= recordCount || !validDigest(proof.leaf) || !Array.isArray(proof.path) ||
        proof.path.length > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxProofPath)
        return false;
    let hash = proof.leaf;
    for (const step of proof.path) {
        if (!isRecord(step) || !exactKeys(step, ['hash', 'leafIsLeft']) ||
            !validDigest(step.hash) || typeof step.leafIsLeft !== 'boolean')
            return false;
        hash = step.leafIsLeft ? nodeHash(hash, step.hash) : nodeHash(step.hash, hash);
    }
    return hash === root;
}
function parseEd25519PublicKey(value) {
    if (typeof value !== 'string' || value.length > 256 || !SIGNATURE_RE.test(value))
        return null;
    try {
        const spki = Buffer.from(value, 'base64');
        const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
        return key.asymmetricKeyType === 'ed25519' ? { key, spki } : null;
    }
    catch {
        return null;
    }
}
function validSignature(value) {
    if (typeof value !== 'string' || value.length > 128 || !SIGNATURE_RE.test(value))
        return false;
    try {
        return Buffer.from(value, 'base64').length === 64;
    }
    catch {
        return false;
    }
}
function validAttestation(value) {
    if (!isRecord(value) || !exactKeys(value, [
        'version', 'domain', 'snapshotDigest', 'merkleRoot', 'recordCount',
        'signedAt', 'publicKey', 'keyFingerprint', 'signature',
    ]))
        return false;
    if (value.version !== 1 || value.domain !== MEMORY_PROVENANCE_ATTESTATION_DOMAIN ||
        !validDigest(value.snapshotDigest) || !validDigest(value.merkleRoot) ||
        !Number.isSafeInteger(value.recordCount) || value.recordCount < 0 ||
        value.recordCount > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxRecords ||
        !Number.isSafeInteger(value.signedAt) || value.signedAt < 0 ||
        !validDigest(value.keyFingerprint) || !validSignature(value.signature))
        return false;
    const parsed = parseEd25519PublicKey(value.publicKey);
    return parsed !== null && createHash('sha256').update(parsed.spki).digest('hex') === value.keyFingerprint;
}
function attestationDomainDigest(value) {
    return digest({
        version: 1,
        domain: MEMORY_PROVENANCE_ATTESTATION_DOMAIN,
        snapshotDigest: value.snapshotDigest,
        merkleRoot: value.merkleRoot,
        recordCount: value.recordCount,
        signedAt: value.signedAt,
    });
}
function validEnvelopeShape(value) {
    if (!isRecord(value) || !exactKeys(value, ['version', 'snapshot', 'attestation', 'digest']) ||
        value.version !== 1 || !validDigest(value.digest) || !validAttestation(value.attestation) ||
        !verifyMemoryProvenanceSnapshot(value.snapshot))
        return false;
    const snapshot = value.snapshot;
    return value.attestation.snapshotDigest === snapshot.digest &&
        value.attestation.recordCount === snapshot.records.length &&
        value.attestation.merkleRoot === memoryProvenanceMerkleRoot(snapshot.records) &&
        value.digest === digest({ version: 1, snapshot, attestation: value.attestation });
}
export function attestMemoryProvenanceEnvelope(snapshot, signer, signedAt) {
    try {
        if (!verifyMemoryProvenanceSnapshot(snapshot) || typeof signer !== 'function' ||
            !Number.isSafeInteger(signedAt) || signedAt < 0)
            return null;
        const merkleRoot = memoryProvenanceMerkleRoot(snapshot.records);
        const domainDigest = attestationDomainDigest({
            snapshotDigest: snapshot.digest,
            merkleRoot,
            recordCount: snapshot.records.length,
            signedAt,
        });
        const signed = signer(domainDigest);
        if (!isRecord(signed) || !hasSignatureFields(signed) ||
            !validSignature(signed.signature))
            return null;
        const parsed = parseEd25519PublicKey(signed.publicKey);
        if (parsed === null)
            return null;
        const attestation = {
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
    }
    catch {
        return null;
    }
}
export function verifyMemoryProvenanceEnvelope(envelope, verifier) {
    try {
        if (!validEnvelopeShape(envelope) || typeof verifier !== 'function')
            return false;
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
    }
    catch {
        return false;
    }
}
export function createNodeEd25519Signer(privateKey) {
    try {
        if (privateKey.asymmetricKeyType !== 'ed25519')
            return null;
        const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64');
        return (domainDigest) => {
            try {
                if (!validDigest(domainDigest))
                    return null;
                return {
                    publicKey,
                    signature: ed25519Sign(null, Buffer.from(domainDigest, 'hex'), privateKey).toString('base64'),
                };
            }
            catch {
                return null;
            }
        };
    }
    catch {
        return null;
    }
}
export function createNodeEd25519Verifier(publicKey) {
    try {
        if (publicKey.asymmetricKeyType !== 'ed25519')
            return null;
        const allowed = publicKey.export({ format: 'der', type: 'spki' });
        return (domainDigest, signed) => {
            try {
                if (!validDigest(domainDigest) || !validSignature(signed?.signature))
                    return false;
                const parsed = parseEd25519PublicKey(signed?.publicKey);
                if (parsed === null || parsed.spki.length !== allowed.length ||
                    !timingSafeEqual(parsed.spki, allowed))
                    return false;
                return ed25519Verify(null, Buffer.from(domainDigest, 'hex'), parsed.key, Buffer.from(signed.signature, 'base64'));
            }
            catch {
                return false;
            }
        };
    }
    catch {
        return null;
    }
}
export function createMemoryProvenanceAttestationFileStore(filePath) {
    return {
        load() {
            try {
                if (!existsSync(filePath))
                    return null;
                tightenExistingFilePerms(filePath);
                if (statSync(filePath).size > MEMORY_PROVENANCE_ATTESTATION_LIMITS.maxEnvelopeBytes)
                    return null;
                return JSON.parse(readFileSync(filePath, 'utf8'));
            }
            catch {
                return null;
            }
        },
        save(envelope) {
            if (!validEnvelopeShape(envelope))
                return { ok: false, error: 'invalid-envelope' };
            const written = durableWalWriteFileAtomic({
                filePath,
                content: canonicalJson(envelope) + '\n',
            });
            if (!written.ok)
                return { ok: false, error: written.error ?? 'atomic-write-failed' };
            const tightened = tightenFilePerms(filePath);
            return tightened ? { ok: true } : { ok: true, perms: 'insecure-perms' };
        },
    };
}
export function loadVerifiedMemoryProvenanceEnvelope(store, verifier) {
    const loaded = store.load();
    return verifyMemoryProvenanceEnvelope(loaded, verifier) ? loaded : null;
}
export function restoreAttestedMemoryProvenance(ledger, envelope, verifier) {
    return verifyMemoryProvenanceEnvelope(envelope, verifier) && ledger.restore(envelope.snapshot);
}
