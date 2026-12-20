import { connect } from 'node:tls';
import { normalizeTaskSemanticUpdate } from './semanticUpdates.js';
import { parseSemanticJsonValues, readSemanticBatch } from './semanticJson.js';
import { canonicalSemanticUpdate, parseSemanticEnvelope, readSemanticKey, semanticDedupKey, } from './semanticEnvelope.js';
import { createSemanticReceiptStore, semanticReceiptExpiry, semanticReceiptIdentity } from './semanticReceipts.js';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_MESSAGE_BYTES = 65536;
const MAX_MESSAGE_BYTES = 4194304;
const MAX_BATCH_BYTES = 4194304;
const MAX_MESSAGES = 256;
const MAX_PENDING = 4096;
const MAX_LINE_BYTES = 16384;
const MAX_HEADER_BYTES = 16384;
const MAX_HEADERS = 128;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function invalid(message) {
    throw new Error(`semantic IMAP ${message}`);
}
function validHost(value) {
    if (typeof value !== 'string' || value.trim() === '')
        invalid('host is required');
    const host = value.trim();
    if (host.length > 253 || /[\s\x00-\x1f\x7f/\\@?#]/.test(host)) {
        invalid('host contains invalid characters');
    }
    return host;
}
function validMailbox(value) {
    if (typeof value !== 'string' || value.trim() === '')
        invalid('mailbox is required');
    const mailbox = value.trim();
    if (mailbox.length > 1024 || /[\x00-\x1f\x7f]/.test(mailbox)) {
        invalid('mailbox contains control characters');
    }
    return mailbox;
}
function validEnvName(value, label) {
    if (typeof value !== 'string' || !ENV_NAME.test(value))
        invalid(`${label} environment name is invalid`);
    return value;
}
function readCredential(name, label) {
    const value = process.env[name];
    if (typeof value !== 'string' || value === '' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) {
        invalid(`${label} credential is unavailable or invalid`);
    }
    return value;
}
function quoteImap(value) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}
class ImapSession {
    buffer = Buffer.alloc(0);
    pending;
    literalRemaining = 0;
    literalChunks = [];
    tag = 0;
    readySettled = false;
    closed = false;
    cleanClose = false;
    failure;
    ready;
    socket;
    options;
    onAbort = () => {
        this.fail(new Error('semantic IMAP request timeout'));
    };
    constructor(socket, options) {
        this.socket = socket;
        this.options = options;
        this.ready = new Promise((resolve, reject) => {
            this.resolveReady = resolve;
            this.rejectReady = reject;
        });
        this.socket.on('data', chunk => this.onData(chunk));
        this.socket.on('error', error => this.fail(error));
        this.socket.on('close', () => {
            if (!this.cleanClose)
                this.fail(new Error('semantic IMAP connection closed unexpectedly'));
        });
        this.options.signal.addEventListener('abort', this.onAbort, { once: true });
        if (this.options.signal.aborted)
            this.onAbort();
    }
    resolveReady;
    rejectReady;
    whenReady() {
        return this.ready;
    }
    fail(error) {
        if (this.closed)
            return;
        this.closed = true;
        this.options.signal.removeEventListener('abort', this.onAbort);
        this.failure = error instanceof Error ? error : new Error('semantic IMAP connection failed');
        const pending = this.pending;
        this.pending = undefined;
        pending?.reject(this.failure);
        if (!this.readySettled) {
            this.readySettled = true;
            this.rejectReady(this.failure);
        }
        this.socket.destroy();
    }
    ensureOpen() {
        if (this.closed)
            throw this.failure ?? new Error('semantic IMAP connection is closed');
    }
    onData(chunk) {
        if (this.closed)
            return;
        this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
        try {
            this.pump();
        }
        catch (error) {
            this.fail(error instanceof Error ? error : new Error('semantic IMAP protocol failed'));
        }
    }
    pump() {
        while (!this.closed) {
            if (this.literalRemaining > 0) {
                if (this.buffer.length < this.literalRemaining)
                    return;
                this.literalChunks.push(this.buffer.subarray(0, this.literalRemaining));
                this.buffer = this.buffer.subarray(this.literalRemaining);
                this.literalRemaining = 0;
                if (this.pending?.kind === 'FETCH') {
                    this.pending.literal = Buffer.concat(this.literalChunks);
                }
                this.literalChunks = [];
                continue;
            }
            const newline = this.buffer.indexOf('\r\n');
            if (newline < 0) {
                if (this.buffer.length > MAX_LINE_BYTES)
                    invalid('response line exceeds the byte limit');
                return;
            }
            if (newline > MAX_LINE_BYTES)
                invalid('response line exceeds the byte limit');
            const line = this.buffer.subarray(0, newline).toString('ascii');
            this.buffer = this.buffer.subarray(newline + 2);
            if (!this.readySettled) {
                if (!/^\* OK(?:\s|$)/.test(line))
                    invalid('server greeting is invalid');
                this.readySettled = true;
                this.resolveReady();
                continue;
            }
            if (this.pending?.kind === 'FETCH') {
                const literal = /^\* \d+ FETCH \(.*\bUID (\d+)\b.*\bBODY\[\] \{(\d+)\}$/.exec(line);
                if (literal !== null) {
                    if (Number(literal[1]) !== this.pending.uid)
                        invalid('FETCH response UID mismatch');
                    const size = Number(literal[2]);
                    if (!Number.isSafeInteger(size) || size < 0 || size > this.options.maxMessageBytes) {
                        invalid('message exceeds the byte limit');
                    }
                    if (this.pending.literal !== undefined)
                        invalid('duplicate FETCH literal');
                    this.literalRemaining = size;
                    if (size === 0)
                        this.pending.literal = Buffer.alloc(0);
                    continue;
                }
            }
            if (this.pending?.kind === 'SEARCH') {
                const search = /^\* SEARCH(?:\s+(.*))?$/.exec(line);
                if (search !== null) {
                    const values = (search[1] ?? '').trim().split(/\s+/).filter(Boolean).map(Number);
                    if (values.some(value => !Number.isSafeInteger(value) || value < 1))
                        invalid('SEARCH UID is invalid');
                    this.pending.search = values;
                    continue;
                }
            }
            const tagged = /^([A-Za-z0-9]+) (OK|NO|BAD)(?:\s+(.*))?$/.exec(line);
            if (tagged !== null) {
                const pending = this.pending;
                if (pending === undefined || tagged[1] !== pending.tag)
                    invalid('unexpected tagged response');
                this.pending = undefined;
                if (tagged[2] !== 'OK') {
                    pending.reject(new Error(`semantic IMAP ${pending.kind} failed: ${tagged[3] ?? tagged[2]}`));
                    continue;
                }
                if (pending.kind === 'FETCH' && pending.literal === undefined) {
                    pending.reject(new Error('semantic IMAP FETCH body is missing'));
                    continue;
                }
                const result = { search: pending.search };
                if (pending.literal !== undefined)
                    result.literal = pending.literal;
                pending.resolve(result);
            }
        }
    }
    command(kind, text, uid) {
        this.ensureOpen();
        if (this.pending !== undefined)
            throw new Error('semantic IMAP command is already pending');
        const tag = `A${++this.tag}`;
        return new Promise((resolve, reject) => {
            this.pending = { tag, kind, ...(uid !== undefined ? { uid } : {}), search: [], resolve, reject };
            this.socket.write(`${tag} ${text}\r\n`, error => {
                if (error)
                    this.fail(new Error(`semantic IMAP ${kind} write failed`));
            });
        });
    }
    async login() {
        await this.whenReady();
        await this.command('LOGIN', `LOGIN ${quoteImap(this.options.username)} ${quoteImap(this.options.password)}`);
    }
    async select() {
        await this.command('SELECT', `SELECT ${quoteImap(this.options.mailbox)}`);
    }
    async searchUnseen() {
        const result = await this.command('SEARCH', 'UID SEARCH UNSEEN');
        return result.search;
    }
    async fetchPeek(uid) {
        const result = await this.command('FETCH', `UID FETCH ${uid} (BODY.PEEK[])`, uid);
        return result.literal;
    }
    async logout() {
        try {
            await this.command('LOGOUT', 'LOGOUT');
            this.cleanClose = true;
            this.options.signal.removeEventListener('abort', this.onAbort);
            this.socket.end();
        }
        catch (error) {
            this.socket.destroy();
            throw error;
        }
    }
}
function openImapSession(options, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(new Error('semantic IMAP request timeout'));
            return;
        }
        const socket = connect({
            host: options.host,
            port: options.port,
            servername: options.host,
            rejectUnauthorized: true,
            minVersion: 'TLSv1.2',
        });
        let settled = false;
        const fail = (error) => {
            if (settled)
                return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            socket.destroy();
            reject(error);
        };
        const onAbort = () => fail(new Error('semantic IMAP request timeout'));
        signal.addEventListener('abort', onAbort, { once: true });
        socket.once('error', fail);
        socket.once('secureConnect', () => {
            socket.off('error', fail);
            const session = new ImapSession(socket, options);
            void session.whenReady().then(() => {
                if (settled)
                    return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(session);
            }, fail);
        });
    });
}
function decodeQuotedPrintable(input) {
    const text = input.toString('latin1');
    const bytes = [];
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (char !== '=') {
            bytes.push(char.charCodeAt(0));
            continue;
        }
        const hex = text.slice(index + 1, index + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
            bytes.push(Number.parseInt(hex, 16));
            index += 2;
            continue;
        }
        if (text.slice(index + 1, index + 3) === '\r\n') {
            index += 2;
            continue;
        }
        if (text[index + 1] === '\n') {
            index += 1;
            continue;
        }
        invalid('quoted-printable body is invalid');
    }
    return Buffer.from(bytes);
}
function senderAddress(value) {
    const angle = /<([^<>]+)>/.exec(value);
    const candidate = (angle?.[1] ?? value).trim();
    if (!/^[^\s@<>(),;:\\"]+@[^\s@<>(),;:\\"]+$/.test(candidate))
        return null;
    return candidate.toLowerCase();
}
function parseMailEnvelope(bytes) {
    try {
        const raw = Buffer.from(bytes);
        const separator = raw.indexOf('\r\n\r\n');
        if (separator < 0 || separator > MAX_HEADER_BYTES)
            return null;
        const headerText = raw.subarray(0, separator).toString('latin1');
        const lines = headerText.split('\r\n');
        if (lines.length > MAX_HEADERS)
            return null;
        const headers = new Map();
        let current = '';
        for (const line of lines) {
            if (/^[ \t]/.test(line)) {
                if (current === '')
                    return null;
                headers.set(current, `${headers.get(current)} ${line.trim()}`);
                continue;
            }
            const colon = line.indexOf(':');
            if (colon <= 0)
                return null;
            const name = line.slice(0, colon).trim().toLowerCase();
            if (!/^[a-z0-9-]+$/.test(name))
                return null;
            const value = line.slice(colon + 1).trim();
            if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value))
                return null;
            if (headers.has(name) && (name === 'content-type' || name === 'content-transfer-encoding' || name === 'from'))
                return null;
            if (!headers.has(name))
                headers.set(name, value);
            current = name;
        }
        const contentType = headers.get('content-type');
        const transferEncoding = headers.get('content-transfer-encoding')?.toLowerCase() ?? '7bit';
        const from = headers.get('from');
        if (contentType === undefined || from === undefined)
            return null;
        const media = contentType.split(';', 1)[0].trim().toLowerCase();
        if (media !== 'text/plain')
            return null;
        const charsetMatch = /(?:^|;)\s*charset\s*=\s*"?([^";\s]+)"?(?:\s*;|\s*$)/i.exec(contentType);
        const charset = (charsetMatch?.[1] ?? 'us-ascii').toLowerCase();
        let body = raw.subarray(separator + 4);
        if (transferEncoding === 'base64') {
            const encoded = body.toString('ascii').replace(/[ \t\r\n]/g, '');
            if (encoded.length === 0 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded))
                return null;
            body = Buffer.from(encoded, 'base64');
        }
        else if (transferEncoding === 'quoted-printable') {
            body = decodeQuotedPrintable(body);
        }
        else if (transferEncoding !== '7bit' && transferEncoding !== '8bit' && transferEncoding !== 'binary') {
            return null;
        }
        let text;
        if (charset === 'utf-8' || charset === 'utf8') {
            text = new TextDecoder('utf-8', { fatal: true }).decode(body);
        }
        else if (charset === 'us-ascii' || charset === 'ascii') {
            if (body.some(byte => byte > 0x7f))
                return null;
            text = body.toString('ascii');
        }
        else {
            return null;
        }
        return { text: text.trim(), sender: senderAddress(from) };
    }
    catch {
        return null;
    }
}
export function createSemanticImapInbox(options) {
    const host = validHost(options.host);
    const port = options.port ?? 993;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
        invalid('port is invalid');
    const mailbox = validMailbox(options.mailbox ?? 'INBOX');
    const userEnv = validEnvName(options.userEnv, 'user');
    const passEnv = validEnvName(options.passEnv, 'password');
    const keyEnv = validEnvName(options.keyEnv, 'key');
    const allowedSources = new Set(options.allowedSources.map(source => source.trim().toLowerCase()).filter(Boolean));
    if (allowedSources.size === 0)
        invalid('allowed sources are required');
    const allowedSenders = options.allowedSenders === undefined
        ? null
        : new Set(options.allowedSenders.map(sender => sender.trim().toLowerCase()).filter(Boolean));
    if (allowedSenders !== null && allowedSenders.size === 0)
        invalid('allowed senders are empty');
    const receiptDirectory = typeof options.receiptDirectory === 'string' ? options.receiptDirectory.trim() : '';
    if (receiptDirectory === '')
        invalid('receipt directory is required');
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000)
        invalid('timeout is invalid');
    const maxMessages = options.maxMessages ?? MAX_MESSAGES;
    if (!Number.isSafeInteger(maxMessages) || maxMessages < 1 || maxMessages > MAX_MESSAGES)
        invalid('message limit is invalid');
    const maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    if (!Number.isSafeInteger(maxMessageBytes) || maxMessageBytes < 1 || maxMessageBytes > MAX_MESSAGE_BYTES) {
        invalid('message byte limit is invalid');
    }
    const receipts = createSemanticReceiptStore({ directory: receiptDirectory });
    const pending = new Map();
    const clock = () => {
        const now = options.now?.() ?? Date.now();
        if (!Number.isSafeInteger(now) || now < 0)
            invalid('clock is invalid');
        return now;
    };
    const pilotOf = (pilotId) => {
        if (pilotId !== undefined && (typeof pilotId !== 'string' || pilotId.trim() === '' || pilotId.length > 128)) {
            invalid('pilotId is invalid');
        }
        return pilotId?.trim();
    };
    const pull = async (signal) => {
        const username = readCredential(userEnv, 'user');
        const password = readCredential(passEnv, 'password');
        const transport = options.transport ?? openImapSession;
        const session = await transport({ host, port, mailbox, username, password, timeoutMs, maxMessageBytes, signal }, signal);
        try {
            await session.login();
            await session.select();
            const uids = await session.searchUnseen();
            if (!Array.isArray(uids) || uids.length > maxMessages)
                invalid('message limit exceeded');
            if (new Set(uids).size !== uids.length || uids.some(uid => !Number.isSafeInteger(uid) || uid < 1)) {
                invalid('SEARCH UID is invalid');
            }
            const messages = [];
            for (const uid of uids) {
                const bytes = await session.fetchPeek(uid);
                if (!(bytes instanceof Uint8Array))
                    invalid('FETCH body is invalid');
                if (bytes.byteLength > maxMessageBytes)
                    invalid('message exceeds the byte limit');
                messages.push(bytes);
            }
            return messages;
        }
        finally {
            try {
                await session.logout();
            }
            catch { /* preserve the pull failure and close best-effort */ }
        }
    };
    return {
        replayableDrain: true,
        async drain(pilotId) {
            const pilot = pilotOf(pilotId);
            return await readSemanticBatch('IMAP', timeoutMs, async (signal, deadline) => {
                const ensureDeadline = () => {
                    if (signal.aborted || performance.now() >= deadline)
                        invalid('request timeout');
                };
                const now = clock();
                const secret = readSemanticKey(keyEnv);
                const acknowledged = receipts.load(pilot ?? '', now, secret);
                ensureDeadline();
                const messages = await pull(signal);
                ensureDeadline();
                const candidates = [];
                let batchBytes = 0;
                for (const bytes of messages) {
                    ensureDeadline();
                    batchBytes += bytes.byteLength;
                    if (batchBytes > MAX_BATCH_BYTES)
                        invalid('batch byte limit exceeded');
                    const parsed = parseMailEnvelope(bytes);
                    ensureDeadline();
                    if (parsed === null)
                        continue;
                    if (allowedSenders !== null && (parsed.sender === null || !allowedSenders.has(parsed.sender)))
                        continue;
                    candidates.push(parsed);
                }
                const envelopes = candidates.length === 0
                    ? []
                    : await parseSemanticJsonValues(candidates.map(candidate => candidate.text), signal, 'semantic IMAP');
                ensureDeadline();
                const drained = [];
                const drainedKeys = new Set();
                for (let index = 0; index < candidates.length; index += 1) {
                    ensureDeadline();
                    const candidate = candidates[index];
                    const update = parseSemanticEnvelope(envelopes[index], { secret, pilotId: pilot, allowedSources, now });
                    if (update === null)
                        continue;
                    const dedupKey = semanticDedupKey(update, pilot);
                    if (acknowledged.has(dedupKey) || drainedKeys.has(dedupKey))
                        continue;
                    if (pending.size >= MAX_PENDING)
                        invalid('pending update limit exceeded');
                    drainedKeys.add(dedupKey);
                    pending.set(dedupKey, canonicalSemanticUpdate(update, pilot));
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
                invalid('acknowledgement update is invalid');
            const key = semanticDedupKey(update, pilot);
            const canonical = canonicalSemanticUpdate(update, pilot);
            const delivered = pending.get(key);
            if (delivered === undefined) {
                const receipt = receipts.load(pilot ?? '', clock(), readSemanticKey(keyEnv)).get(key);
                if (receipt === undefined)
                    invalid('update was not delivered');
                if (receipt !== semanticReceiptIdentity(canonical))
                    invalid('acknowledgement identity mismatch');
                return;
            }
            if (delivered !== canonical)
                invalid('acknowledgement identity mismatch');
            receipts.persist(key, semanticReceiptExpiry(update.receivedAt), readSemanticKey(keyEnv), canonical);
            pending.delete(key);
        },
    };
}
