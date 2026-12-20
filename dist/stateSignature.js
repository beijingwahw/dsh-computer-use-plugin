// Authenticate the exact bytes consumed by recovery. Both formats use the same
// root derivation, but SIG2 additionally binds the document's role.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { durableWalAcquireLock, durableWalWriteFileAtomic } from './durableWal.js';
const PREFIX = '{"$dshState":"SIG2-';
const TAG_END = PREFIX.length + 64;
let key;
let required = false;
const rejected = new Set();
// A successful read/write is the only source of a compare-and-swap witness.
// Never retain plaintext, signing keys or a second copy of a checkpoint here.
const observed = new Map();
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
// Once the plugin starts, losing the root key must never enable unsigned I/O.
export function configureStateKey(rootKey) {
    observed.clear();
    required = true;
    key?.fill(0);
    key = undefined;
    if (rootKey === null)
        return;
    if (rootKey.length < 32)
        throw new Error('state signing key too short');
    key = createHmac('sha256', rootKey).update('state-signature-v1').digest();
}
export function resetStateSignature(requireKey = false) {
    configureStateKey(null);
    required = requireKey;
    if (!requireKey)
        rejected.clear();
}
function sign(kind, payload) {
    return createHmac('sha256', key).update('state-v2\0').update(kind).update('\0').update(payload).digest();
}
function matches(tag, expected) {
    return /^[0-9a-f]{64}$/.test(tag) && timingSafeEqual(Buffer.from(tag, 'hex'), expected);
}
function identity(filePath) {
    const full = resolve(filePath);
    return process.platform === 'win32' ? full.toLowerCase() : full;
}
export function rejectStateFile(filePath) {
    const id = identity(filePath);
    observed.delete(id);
    rejected.add(id);
}
export function readStateFile(filePath, kind) {
    const id = identity(filePath);
    const refuse = (reason) => {
        rejectStateFile(filePath);
        return { ok: false, reason };
    };
    try {
        if (required && !key)
            return refuse('signing key unavailable');
        const bytes = readFileSync(filePath);
        const header = bytes.toString('latin1', 0, TAG_END + 2);
        let payload = bytes;
        let signed = false;
        let sidecar;
        if (header.startsWith(PREFIX)) {
            if (!key || header.slice(TAG_END) !== '",')
                return refuse('invalid or unverifiable SIG2 header');
            // Replace the separator with the original opening brace in our private
            // buffer. No second read, JSON normalization or full payload copy.
            payload = bytes.subarray(TAG_END + 1);
            payload[0] = 0x7b;
            if (!matches(header.slice(PREFIX.length, TAG_END), sign(kind, payload)))
                return refuse('SIGNATURE MISMATCH');
            signed = true;
        }
        else if (existsSync(filePath + '.sig')) {
            // Migration accepts only committed SIG1 sidecars. Never promote .tmp.
            if (!key)
                return refuse('signing key unavailable');
            const legacy = readFileSync(filePath + '.sig', 'latin1').trim();
            if (!legacy.startsWith('SIG1-') || !matches(legacy.slice(5), createHmac('sha256', key).update(bytes).digest())) {
                return refuse('SIGNATURE MISMATCH');
            }
            signed = true;
            sidecar = legacy;
        }
        else if (required) {
            return refuse('unsigned state rejected');
        }
        const text = payload.toString('utf8');
        if (signed) {
            // Restore the separator after decoding. Hash the exact published bytes.
            if (payload !== bytes)
                payload[0] = 0x2c;
            observed.set(id, { kind, digest: digest(bytes), ...(sidecar && { legacy: sidecar }) });
        }
        rejected.delete(id);
        return { ok: true, signed, text };
    }
    catch (e) {
        // A first read before initial creation has no prior generation to protect.
        // A missing file after a verified read must not reset the writer's base.
        if (e?.code === 'ENOENT' && !observed.has(id) &&
            !rejected.has(id) && !existsSync(filePath)) {
            return { ok: false, reason: 'state file missing' };
        }
        return refuse(e instanceof Error ? e.message : 'state read failed');
    }
}
export function writeStateFile(filePath, kind, text) {
    if (required && !key)
        throw new Error('signing key unavailable');
    const id = identity(filePath);
    if (!text.startsWith('{') || !text.endsWith('}') || text.length <= 2)
        throw new Error('expected a nonempty state object');
    if (!key) {
        // Only the explicitly unsigned standalone mode reaches this branch.
        if (rejected.has(id) && existsSync(filePath))
            throw new Error('refusing to overwrite rejected state');
        const result = durableWalWriteFileAtomic({ filePath, content: text });
        if (!result.ok)
            throw new Error(result.error);
        rejected.delete(id);
        return;
    }
    if (rejected.has(id))
        throw new Error('refusing to overwrite rejected state');
    const content = PREFIX + sign(kind, text).toString('hex') + '",' + text.slice(1);
    const next = digest(content);
    const lock = durableWalAcquireLock({ walPath: filePath, staleRecovery: true, staleAfterMs: 1, discardReleasedOwner: true });
    if (!lock.ok)
        throw new Error('state writer ' + lock.reason);
    try {
        const base = observed.get(id);
        if (base) {
            if (base.kind !== kind || !lstatSync(filePath).isFile() || digest(readFileSync(filePath)) !== base.digest ||
                (base.legacy !== undefined && readFileSync(filePath + '.sig', 'latin1').trim() !== base.legacy)) {
                throw new Error('state changed since verified read');
            }
        }
        else {
            // existsSync can hide access errors. Only ENOENT admits creation.
            try {
                lstatSync(filePath);
                throw new Error('existing state requires verified read');
            }
            catch (error) {
                if (error.code !== 'ENOENT')
                    throw error;
            }
        }
        const result = durableWalWriteFileAtomic({ filePath, content });
        if (!result.ok)
            throw new Error(result.error);
        observed.set(id, { kind, digest: next });
    }
    finally {
        lock.release();
    }
}
