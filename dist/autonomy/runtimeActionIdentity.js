// Shared secret-safe runtime action identity for autonomy enforcement sidecars.
import { canonicalDigest as digestOf, textDigest as textDigestOf } from '../contentDigest.js';
export { digestOf, textDigestOf };
function payloadDigestOf(value) {
    if (value === undefined || value === null)
        return null;
    try {
        return digestOf(value);
    }
    catch {
        return digestOf('<unserializable-payload>');
    }
}
export function buildRuntimeActionIdentity(action, surface, sessionDigest) {
    const target = action.target;
    return {
        kind: action.kind,
        targetDigest: target === undefined ? null : digestOf({
            label: target.label,
            bbox: target.bbox,
            center: target.center,
        }),
        payloadDigest: payloadDigestOf(action.payload),
        surface,
        sessionDigest,
    };
}
