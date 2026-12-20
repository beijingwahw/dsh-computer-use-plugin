import { createHmac, timingSafeEqual } from 'node:crypto';
import { normalizeTaskSemanticUpdate } from './semanticUpdates.js';
export const SEMANTIC_MAX_AGE_MS = 7 * 86400000;
const SEMANTIC_MAX_FUTURE_MS = 300000;
export function canonicalSemanticUpdate(update, pilotId) {
    return JSON.stringify({
        pilotId: pilotId ?? null,
        update: {
            id: update.id,
            source: update.source,
            receivedAt: update.receivedAt,
            goal: update.goal,
            text: update.text,
            amendments: (update.amendments ?? []).map(a => ({ index: a.index, from: a.from, to: a.to })),
            invalidate: update.invalidate ?? [],
        },
    });
}
export function createSemanticEnvelope(update, secret, pilotId) {
    if (!Buffer.isBuffer(secret) || secret.length !== 32) {
        throw new Error('semantic envelope secret must be exactly 32 bytes');
    }
    if (pilotId !== undefined &&
        (typeof pilotId !== 'string' || pilotId.trim() === '' || pilotId.length > 128)) {
        throw new Error('semantic envelope pilotId is invalid');
    }
    const normalized = normalizeTaskSemanticUpdate(update);
    if (normalized === null)
        throw new Error('semantic envelope update is invalid');
    const pilot = pilotId?.trim();
    const mac = createHmac('sha256', secret)
        .update(canonicalSemanticUpdate(normalized, pilot), 'utf8').digest('hex');
    return {
        v: 1,
        ...(pilot !== undefined ? { pilotId: pilot } : {}),
        update: normalized,
        mac,
    };
}
export function semanticDedupKey(update, pilotId) {
    return JSON.stringify([pilotId ?? '', update.id]);
}
export function readSemanticKey(keyEnv) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv))
        throw new Error('semantic inbox key environment name is invalid');
    const value = process.env[keyEnv];
    if (typeof value !== 'string' || !/^[0-9a-fA-F]{64}$/.test(value)) {
        throw new Error(`semantic inbox key ${keyEnv} must be 64 hex characters`);
    }
    return Buffer.from(value, 'hex');
}
export function parseSemanticEnvelope(value, options) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return null;
    const envelope = value;
    if (envelope.v !== 1 || typeof envelope.mac !== 'string' || !/^[0-9a-fA-F]{64}$/.test(envelope.mac))
        return null;
    if (envelope.pilotId !== undefined &&
        (typeof envelope.pilotId !== 'string' || envelope.pilotId.trim() === '' || envelope.pilotId.length > 128))
        return null;
    const envelopePilot = typeof envelope.pilotId === 'string' ? envelope.pilotId.trim() : undefined;
    if (envelopePilot !== options.pilotId)
        return null;
    const update = normalizeTaskSemanticUpdate(envelope.update);
    if (update === null || !options.allowedSources.has(update.source.toLowerCase()))
        return null;
    if (update.receivedAt < options.now - SEMANTIC_MAX_AGE_MS || update.receivedAt > options.now + SEMANTIC_MAX_FUTURE_MS)
        return null;
    const expected = createHmac('sha256', options.secret)
        .update(canonicalSemanticUpdate(update, envelopePilot), 'utf8').digest();
    const provided = Buffer.from(envelope.mac, 'hex');
    if (provided.length !== expected.length || !timingSafeEqual(expected, provided))
        return null;
    return update;
}
