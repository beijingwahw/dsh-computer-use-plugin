import { createHash, createHmac } from 'node:crypto';
import { normalizeTaskSemanticUpdate } from './semanticUpdates.js';
import { parseSemanticJsonValues, readSemanticBatch } from './semanticJson.js';
import { canonicalSemanticUpdate, parseSemanticEnvelope, readSemanticKey, semanticDedupKey, } from './semanticEnvelope.js';
import { createSemanticReceiptStore, semanticReceiptExpiry, semanticReceiptIdentity } from './semanticReceipts.js';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_RESPONSE_BYTES = 1048576;
const MAX_RESPONSE_BYTES = 4194304;
const MAX_MESSAGES = 256;
const MAX_PENDING = 4096;
function validatedUrl(value) {
    if (typeof value !== 'string' || value.trim() === '' || value.length > 2048) {
        throw new Error('semantic HTTP url is required and must be bounded');
    }
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new Error('semantic HTTP url is invalid');
    }
    if (url.protocol !== 'https:')
        throw new Error('semantic HTTP url must use HTTPS/TLS');
    if (url.username !== '' || url.password !== '')
        throw new Error('semantic HTTP url credentials are not allowed');
    if (url.hash !== '')
        throw new Error('semantic HTTP url fragments are not allowed');
    return url;
}
async function readBoundedJson(response, maxBytes, signal) {
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    if (!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/.test(contentType)) {
        throw new Error('semantic HTTP response content-type must be JSON');
    }
    const declared = response.headers.get('content-length');
    if (declared !== null) {
        if (!/^\d+$/.test(declared) || Number(declared) > maxBytes) {
            throw new Error('semantic HTTP response exceeds the byte limit');
        }
    }
    if (response.body === null)
        throw new Error('semantic HTTP response body is missing');
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                break;
            total += value.byteLength;
            if (total > maxBytes)
                throw new Error('semantic HTTP response exceeds the byte limit');
            chunks.push(value);
        }
    }
    finally {
        reader.releaseLock();
    }
    const bytes = Buffer.concat(chunks.map(chunk => Buffer.from(chunk)), total);
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    catch {
        throw new Error('semantic HTTP response is not valid UTF-8');
    }
    const value = (await parseSemanticJsonValues([text], signal, 'semantic HTTP'))[0];
    if (value === null)
        throw new Error('semantic HTTP response JSON is invalid');
    return value;
}
export function createSemanticHttpInbox(options) {
    const url = validatedUrl(options.url);
    if (typeof options.keyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(options.keyEnv)) {
        throw new Error('semantic HTTP key environment name is invalid');
    }
    const allowedSources = new Set(options.allowedSources.map(source => source.trim().toLowerCase()).filter(Boolean));
    if (allowedSources.size === 0)
        throw new Error('semantic HTTP allowed sources are required');
    const receiptDirectory = typeof options.receiptDirectory === 'string' ? options.receiptDirectory.trim() : '';
    if (receiptDirectory === '')
        throw new Error('semantic HTTP receipt directory is required');
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
        throw new Error('semantic HTTP timeout must be an integer from 1 to 60000 ms');
    }
    const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > MAX_RESPONSE_BYTES) {
        throw new Error('semantic HTTP response byte limit is invalid');
    }
    const receipts = createSemanticReceiptStore({ directory: receiptDirectory });
    const pending = new Map();
    const clock = () => {
        const now = options.now?.() ?? Date.now();
        if (!Number.isSafeInteger(now) || now < 0)
            throw new Error('semantic HTTP clock is invalid');
        return now;
    };
    const pilotOf = (pilotId) => {
        if (pilotId !== undefined && (typeof pilotId !== 'string' || pilotId.trim() === '' || pilotId.length > 128)) {
            throw new Error('semantic HTTP pilotId is invalid');
        }
        return pilotId?.trim();
    };
    return {
        replayableDrain: true,
        async drain(pilotId) {
            const pilot = pilotOf(pilotId);
            return await readSemanticBatch('HTTP', timeoutMs, async (signal, deadline) => {
                const ensureDeadline = () => {
                    if (signal.aborted || performance.now() >= deadline)
                        throw new Error('semantic HTTP request timeout');
                };
                const now = clock();
                const secret = readSemanticKey(options.keyEnv);
                const acknowledged = receipts.load(pilot ?? '', now, secret);
                ensureDeadline();
                const emptyHash = createHash('sha256').update('').digest('hex');
                const requestMac = createHmac('sha256', secret)
                    .update(`GET\n${url.href}\n${pilot ?? ''}\n${now}\n${emptyHash}`, 'utf8')
                    .digest('hex');
                const headers = {
                    accept: 'application/json',
                    'cache-control': 'no-store',
                    'x-dsh-timestamp': String(now),
                    'x-dsh-key-id': createHash('sha256').update(secret).digest('hex'),
                    'x-dsh-signature': requestMac,
                };
                if (pilot !== undefined)
                    headers['x-dsh-pilot-id'] = pilot;
                const transport = options.transport ?? ((input, init) => globalThis.fetch(input, init));
                let response;
                let payload;
                try {
                    response = await transport(url.href, { method: 'GET', headers, redirect: 'error', cache: 'no-store', signal });
                    if (response.status < 200 || response.status >= 300) {
                        throw new Error(`semantic HTTP response status ${response.status}`);
                    }
                    payload = await readBoundedJson(response, maxResponseBytes, signal);
                }
                catch (error) {
                    try {
                        void response?.body?.cancel().catch(() => { });
                    }
                    catch { /* preserve the channel failure */ }
                    throw error;
                }
                ensureDeadline();
                if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
                    throw new Error('semantic HTTP response shape is invalid');
                }
                const document = payload;
                if (document.v !== 1 || !Array.isArray(document.envelopes)) {
                    throw new Error('semantic HTTP response version or envelopes shape is invalid');
                }
                if (document.envelopes.length > MAX_MESSAGES)
                    throw new Error('semantic HTTP envelope limit exceeded');
                const drained = [];
                const drainedKeys = new Set();
                for (const raw of document.envelopes) {
                    ensureDeadline();
                    const update = parseSemanticEnvelope(raw, { secret, pilotId: pilot, allowedSources, now });
                    ensureDeadline();
                    if (update === null)
                        continue;
                    const dedupKey = semanticDedupKey(update, pilot);
                    if (acknowledged.has(dedupKey) || drainedKeys.has(dedupKey))
                        continue;
                    drainedKeys.add(dedupKey);
                    pending.set(dedupKey, canonicalSemanticUpdate(update, pilot));
                    if (pending.size > MAX_PENDING) {
                        const oldest = pending.keys().next().value;
                        pending.delete(oldest);
                    }
                    drained.push(update);
                }
                ensureDeadline();
                return drained;
            });
        },
        acknowledge(updateValue, pilotId) {
            const pilot = pilotOf(pilotId);
            const update = normalizeTaskSemanticUpdate(updateValue);
            if (update === null)
                throw new Error('semantic HTTP acknowledgement update is invalid');
            const key = semanticDedupKey(update, pilot);
            const canonical = canonicalSemanticUpdate(update, pilot);
            const delivered = pending.get(key);
            if (delivered === undefined) {
                const receipt = receipts.load(pilot ?? '', clock(), readSemanticKey(options.keyEnv)).get(key);
                if (receipt === undefined)
                    throw new Error('semantic HTTP update was not delivered');
                if (receipt !== semanticReceiptIdentity(canonical)) {
                    throw new Error('semantic HTTP acknowledgement identity mismatch');
                }
                return;
            }
            if (delivered !== canonical) {
                throw new Error('semantic HTTP acknowledgement identity mismatch');
            }
            receipts.persist(key, semanticReceiptExpiry(update.receivedAt), readSemanticKey(options.keyEnv), canonical);
            pending.delete(key);
        },
    };
}
