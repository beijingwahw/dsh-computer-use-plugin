import { textDigest as semanticReceiptIdentity } from '../contentDigest.js';
export { semanticReceiptIdentity };
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, unlinkSync, writeSync, } from 'node:fs';
import { join } from 'node:path';
import { SEMANTIC_MAX_AGE_MS } from './semanticEnvelope.js';
const MAX_SEEN_IDS = 4096;
const MAX_RECEIPT_BYTES = 4096;
const MAX_RECEIPT_TEMP_AGE_MS = 60000;
const RECEIPT_DIR = '.semantic-inbox-receipts';
const RECEIPT_NAME = /^\.receipt-([0-9a-f]{64})\.(\d+)$/;
const RECEIPT_TEMP = /^\.receipt-[0-9a-f]{64}\.\d+\.\d+\.[0-9a-f]+\.tmp$/;
function receiptMac(key, expiresAt, secret, identity) {
    const payload = identity === undefined
        ? { v: 1, key, expiresAt }
        : { v: 2, key, expiresAt, identity };
    return createHmac('sha256', secret).update(JSON.stringify(payload), 'utf8').digest('hex');
}
function readReceipt(path) {
    let fd;
    try {
        fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    }
    catch {
        throw new Error('semantic inbox receipt could not be read');
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_RECEIPT_BYTES)
            throw new Error('semantic inbox receipt shape is invalid');
        const buffer = Buffer.allocUnsafe(MAX_RECEIPT_BYTES + 1);
        let size = 0;
        while (size < buffer.length) {
            const read = readSync(fd, buffer, size, buffer.length - size, size);
            if (read === 0)
                break;
            size += read;
        }
        if (size > MAX_RECEIPT_BYTES)
            throw new Error('semantic inbox receipt shape is invalid');
        return buffer.subarray(0, size).toString('utf8');
    }
    finally {
        closeSync(fd);
    }
}
function parseReceipt(text, hash, expiresAt, secret) {
    let raw;
    try {
        raw = JSON.parse(text);
    }
    catch {
        throw new Error('semantic inbox receipt JSON is invalid');
    }
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('semantic inbox receipt shape is invalid');
    }
    const value = raw;
    let identity;
    if (typeof value.key === 'string') {
        try {
            identity = JSON.parse(value.key);
        }
        catch { /* invalid below */ }
    }
    const identityValid = Array.isArray(identity) && identity.length === 2 &&
        typeof identity[0] === 'string' && identity[0].length <= 128 &&
        typeof identity[1] === 'string' && identity[1].length > 0 && identity[1].length <= 128;
    const legacy = value.v === 1 && value.identity === undefined;
    const bound = value.v === 2 && typeof value.identity === 'string' && /^[0-9a-f]{64}$/.test(value.identity);
    if (!legacy && !bound)
        throw new Error('semantic inbox receipt content is invalid');
    const identityHash = bound ? value.identity : null;
    const expectedMac = Buffer.from(receiptMac(value.key, value.expiresAt, secret, identityHash ?? undefined), 'hex');
    const macValid = typeof value.mac === 'string' && /^[0-9a-fA-F]{64}$/.test(value.mac) &&
        timingSafeEqual(expectedMac, Buffer.from(value.mac, 'hex'));
    if (typeof value.key !== 'string' || !identityValid || !macValid ||
        typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt !== expiresAt || value.expiresAt < 0 ||
        createHash('sha256').update(value.key).digest('hex') !== hash) {
        throw new Error('semantic inbox receipt content is invalid');
    }
    return { key: value.key, pilot: identity[0], expiresAt: value.expiresAt, identity: identityHash };
}
export function createSemanticReceiptStore(options) {
    let receiptCache = null;
    const baseDirectory = typeof options.directory === 'string' ? options.directory.trim() : '';
    const receiptsDir = () => join(baseDirectory, RECEIPT_DIR);
    const load = (now, secret, pilot) => {
        // A caller may point the receipt root at an existing file to exercise the
        // fail-closed persistence path. Treat that root as an empty store during
        // reads so delivery can still be replayed. `persist` will reject the same
        // root when it tries to create the receipt directory.
        try {
            const baseStat = lstatSync(baseDirectory);
            if (!baseStat.isDirectory()) {
                receiptCache = null;
                return new Map();
            }
        }
        catch (err) {
            if (err?.code !== 'ENOENT') {
                throw new Error('semantic inbox receipt directory is unavailable');
            }
        }
        const directory = receiptsDir();
        const keyId = createHash('sha256').update(secret).digest('hex');
        let stat;
        try {
            stat = lstatSync(directory);
        }
        catch (err) {
            if (err?.code === 'ENOENT') {
                receiptCache = null;
                return new Map();
            }
            throw new Error('semantic inbox receipt directory is unavailable');
        }
        if (!stat.isDirectory())
            throw new Error('semantic inbox receipt directory is invalid');
        const signature = `${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
        if (receiptCache?.signature === signature && receiptCache.pilot === pilot && receiptCache.keyId === keyId) {
            return receiptCache.keys;
        }
        const keys = new Map();
        let changed = false;
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
            if (RECEIPT_TEMP.test(entry.name)) {
                const path = join(directory, entry.name);
                const tempStat = lstatSync(path);
                if (!tempStat.isFile())
                    throw new Error('semantic inbox receipt temp entry is invalid');
                if (now - tempStat.mtimeMs > MAX_RECEIPT_TEMP_AGE_MS) {
                    try {
                        unlinkSync(path);
                    }
                    catch (err) {
                        if (err?.code !== 'ENOENT') {
                            throw new Error('semantic inbox stale receipt temp could not be removed');
                        }
                    }
                    changed = true;
                }
                continue;
            }
            const match = RECEIPT_NAME.exec(entry.name);
            if (match === null || !entry.isFile())
                throw new Error('semantic inbox receipt entry is invalid');
            const path = join(directory, entry.name);
            const receipt = parseReceipt(readReceipt(path), match[1], Number(match[2]), secret);
            if (receipt.expiresAt < now) {
                try {
                    unlinkSync(path);
                }
                catch (err) {
                    if (err?.code !== 'ENOENT') {
                        throw new Error('semantic inbox expired receipt could not be removed');
                    }
                }
                changed = true;
                continue;
            }
            if (receipt.pilot === pilot) {
                const previous = keys.get(receipt.key);
                if (previous !== undefined && previous !== receipt.identity) {
                    throw new Error('semantic inbox receipt identity conflict');
                }
                keys.set(receipt.key, receipt.identity);
            }
        }
        if (keys.size > MAX_SEEN_IDS)
            throw new Error('semantic inbox receipt limit exceeded');
        receiptCache = changed ? null : { signature, pilot, keyId, keys };
        return keys;
    };
    const persist = (key, expiresAt, secret, identity) => {
        if (baseDirectory === '')
            throw new Error('semantic inbox receipt directory is required');
        const directory = receiptsDir();
        try {
            mkdirSync(directory, { recursive: true, mode: 0o700 });
        }
        catch {
            throw new Error('semantic inbox receipt directory could not be created');
        }
        const stat = lstatSync(directory);
        if (!stat.isDirectory())
            throw new Error('semantic inbox receipt directory is invalid');
        const hash = createHash('sha256').update(key).digest('hex');
        const identityHash = semanticReceiptIdentity(identity);
        const finalPath = join(directory, `.receipt-${hash}.${expiresAt}`);
        const tempPath = join(directory, `.receipt-${hash}.${expiresAt}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
        const body = JSON.stringify({ v: 2, key, expiresAt, identity: identityHash, mac: receiptMac(key, expiresAt, secret, identityHash) });
        let fd;
        try {
            fd = openSync(tempPath, 'wx', 0o600);
            const chunk = Buffer.from(body, 'utf8');
            if (writeSync(fd, chunk) !== chunk.length)
                throw new Error('short semantic inbox receipt write');
            fsyncSync(fd);
            closeSync(fd);
            fd = undefined;
            try {
                linkSync(tempPath, finalPath);
            }
            catch (err) {
                if (err?.code !== 'EEXIST')
                    throw err;
                const existing = parseReceipt(readReceipt(finalPath), hash, expiresAt, secret);
                if (existing.key !== key || existing.identity !== identityHash) {
                    throw new Error('semantic inbox receipt identity mismatch');
                }
            }
        }
        catch {
            throw new Error('semantic inbox receipt could not be persisted');
        }
        finally {
            if (fd !== undefined) {
                try {
                    closeSync(fd);
                }
                catch { /* preserve the persistence failure */ }
            }
            try {
                unlinkSync(tempPath);
            }
            catch { /* absent after successful link or failed creation */ }
        }
        receiptCache = null;
    };
    return {
        load(pilot, now, secret) { return load(now, secret, pilot); },
        persist,
    };
}
export function semanticReceiptExpiry(receivedAt) {
    return receivedAt + SEMANTIC_MAX_AGE_MS;
}
