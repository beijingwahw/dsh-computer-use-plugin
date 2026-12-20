import { closeSync, constants, fstatSync, openSync, readSync, readdirSync, unlinkSync, } from 'node:fs';
import { join } from 'node:path';
import { normalizeTaskSemanticUpdate } from './semanticUpdates.js';
import { canonicalSemanticUpdate, parseSemanticEnvelope, readSemanticKey, semanticDedupKey, } from './semanticEnvelope.js';
import { createSemanticReceiptStore, semanticReceiptExpiry, semanticReceiptIdentity } from './semanticReceipts.js';
import { semanticSpoolEnvelopeName, semanticSpoolPath } from './semanticSpoolProducer.js';
const MAX_FILE_BYTES = 65536;
const MAX_FILES = 256;
const MAX_SEEN_IDS = 4096;
function readCandidate(path) {
    let fd;
    try {
        fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    }
    catch {
        throw new Error('semantic inbox candidate could not be opened');
    }
    try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES)
            return null;
        const buffer = Buffer.allocUnsafe(MAX_FILE_BYTES + 1);
        let size = 0;
        while (size < buffer.length) {
            const read = readSync(fd, buffer, size, buffer.length - size, size);
            if (read === 0)
                break;
            size += read;
        }
        if (size > MAX_FILE_BYTES)
            return null;
        return buffer.subarray(0, size).toString('utf8');
    }
    finally {
        closeSync(fd);
    }
}
function removeAcknowledgedSpool(path) {
    try {
        unlinkSync(path);
    }
    catch (error) {
        if (error?.code === 'ENOENT')
            return;
        throw new Error('semantic inbox acknowledged envelope could not be removed');
    }
}
export function createSemanticUpdateInbox(options) {
    const allowedSources = new Set(options.allowedSources.map(source => source.trim().toLowerCase()).filter(Boolean));
    const seen = new Set();
    const pending = new Map();
    const receipts = createSemanticReceiptStore({ directory: options.directory });
    const clock = () => {
        const now = options.now?.() ?? Date.now();
        if (!Number.isFinite(now))
            throw new Error('semantic inbox clock is invalid');
        return now;
    };
    const pilotOf = (pilotId) => {
        if (pilotId !== undefined && (typeof pilotId !== 'string' || pilotId.trim() === '' || pilotId.length > 128)) {
            throw new Error('semantic inbox pilotId is invalid');
        }
        return pilotId?.trim();
    };
    return {
        drain(pilotId) {
            const directory = typeof options.directory === 'string' ? options.directory.trim() : '';
            if (directory === '' || allowedSources.size === 0) {
                throw new Error('semantic inbox directory and allowed sources are required');
            }
            const pilot = pilotOf(pilotId);
            const now = clock();
            const key = readSemanticKey(options.keyEnv);
            const acknowledged = receipts.load(pilot ?? '', now, key);
            const entries = readdirSync(directory, { withFileTypes: true })
                .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
                .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
            const acknowledgedNames = new Set([...acknowledged.keys()].map(semanticSpoolEnvelopeName));
            for (const entry of entries) {
                if (acknowledgedNames.has(entry.name))
                    removeAcknowledgedSpool(join(directory, entry.name));
            }
            const activeEntries = entries.filter(entry => !acknowledgedNames.has(entry.name));
            if (activeEntries.length > MAX_FILES)
                throw new Error('semantic inbox file limit exceeded');
            const drained = [];
            const drainedKeys = new Set();
            for (const entry of activeEntries) {
                const text = readCandidate(join(directory, entry.name));
                if (text === null)
                    continue;
                let raw;
                try {
                    raw = JSON.parse(text);
                }
                catch {
                    continue;
                }
                const update = parseSemanticEnvelope(raw, { secret: key, pilotId: pilot, allowedSources, now });
                if (update === null)
                    continue;
                const dedupKey = semanticDedupKey(update, pilot);
                if (acknowledged.has(dedupKey) || drainedKeys.has(dedupKey))
                    continue;
                drainedKeys.add(dedupKey);
                seen.add(dedupKey);
                pending.set(dedupKey, canonicalSemanticUpdate(update, pilot));
                if (seen.size > MAX_SEEN_IDS) {
                    const oldest = seen.values().next().value;
                    seen.delete(oldest);
                    pending.delete(oldest);
                }
                drained.push(update);
            }
            return drained;
        },
        acknowledge(updateValue, pilotId) {
            const pilot = pilotOf(pilotId);
            const directory = typeof options.directory === 'string' ? options.directory.trim() : '';
            const update = normalizeTaskSemanticUpdate(updateValue);
            if (update === null)
                throw new Error('semantic inbox acknowledgement update is invalid');
            const key = semanticDedupKey(update, pilot);
            const canonical = canonicalSemanticUpdate(update, pilot);
            const delivered = pending.get(key);
            if (delivered === undefined) {
                const receipt = receipts.load(pilot ?? '', clock(), readSemanticKey(options.keyEnv)).get(key);
                if (receipt === undefined)
                    throw new Error('semantic inbox update was not delivered');
                if (receipt !== semanticReceiptIdentity(canonical)) {
                    throw new Error('semantic inbox acknowledgement identity mismatch');
                }
                if (directory !== '')
                    removeAcknowledgedSpool(semanticSpoolPath(directory, update, pilot));
                return;
            }
            if (delivered !== canonical) {
                throw new Error('semantic inbox acknowledgement identity mismatch');
            }
            receipts.persist(key, semanticReceiptExpiry(update.receivedAt), readSemanticKey(options.keyEnv), canonical);
            if (directory !== '')
                removeAcknowledgedSpool(semanticSpoolPath(directory, update, pilot));
            pending.delete(key);
        },
    };
}
