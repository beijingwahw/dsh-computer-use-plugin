/** Repeated wire formats. Value, trust and signature checks remain with their owner. */
import { keyMatcher } from './dialects/recordShape.js';
export const hasEvidenceRefFields = keyMatcher([
    'nodeId', 'nodeDigest', 'kind', 'status', 'relation', 'at', 'expiredAsOf',
]);
export const hasActionFields = keyMatcher([
    'kind', 'targetDigest', 'payloadDigest', 'surface', 'sessionDigest',
]);
export const hasSignatureFields = keyMatcher(['publicKey', 'signature']);
