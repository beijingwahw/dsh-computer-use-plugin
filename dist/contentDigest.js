/** Persisted digest formats. Raw UTF-8 and canonical JSON have different byte domains. */
import * as crypto from 'node:crypto';
import { canonicalJson } from './dialects/canonical.js';
// Keep the streaming API for Node releases without crypto.hash.
export function textDigest(value) {
    return typeof crypto.hash === 'function'
        ? crypto.hash('sha256', value, 'hex')
        : crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}
export function canonicalDigest(value) {
    return textDigest(canonicalJson(value));
}
