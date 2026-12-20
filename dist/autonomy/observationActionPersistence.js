// Frontier observation-action persistence: versioned, digest-checked, atomic snapshots.
// Restores observation history only; never restores authority, budget, or completion.
import { canonicalDigest as digestOf } from '../contentDigest.js';
import { canonicalJson } from '../dialects/canonical.js';
import { defaultDurableWalFs, durableWalWriteFileAtomic, } from '../durableWal.js';
import { tightenFilePerms } from '../filePerms.js';
const OBSERVATION_ACTION_SNAPSHOT_VERSION = 2;
function serialize(snapshot, binding, savedAt) {
    const envelope = {
        version: OBSERVATION_ACTION_SNAPSHOT_VERSION,
        savedAt,
        binding,
        observationActions: snapshot,
        digest: digestOf(snapshot),
    };
    return canonicalJson(envelope);
}
function parse(text) {
    try {
        const raw = JSON.parse(text);
        const version = raw && typeof raw === 'object' ? raw.version : undefined;
        if (!raw || typeof raw !== 'object' || (version !== 1 && version !== OBSERVATION_ACTION_SNAPSHOT_VERSION)) {
            return { ok: false, error: 'unsupported-version' };
        }
        if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt))
            return { ok: false, error: 'invalid-saved-at' };
        if (!raw.binding || typeof raw.binding !== 'object' || typeof raw.binding.sessionId !== 'string' ||
            raw.binding.sessionId.trim() === '' || raw.binding.sessionId.length > 128 ||
            (raw.binding.surface !== null && (typeof raw.binding.surface !== 'string' || raw.binding.surface.trim() === '' || raw.binding.surface.length > 256))) {
            return { ok: false, error: 'invalid-binding' };
        }
        if (!raw.observationActions || typeof raw.observationActions !== 'object' || Array.isArray(raw.observationActions)) {
            return { ok: false, error: 'invalid-snapshot' };
        }
        if (typeof raw.digest !== 'string' || !/^[0-9a-f]{64}$/.test(raw.digest))
            return { ok: false, error: 'invalid-digest' };
        if (digestOf(raw.observationActions) !== raw.digest)
            return { ok: false, error: 'digest-mismatch' };
        return {
            ok: true,
            snapshot: raw.observationActions,
            binding: { sessionId: raw.binding.sessionId, surface: raw.binding.surface },
        };
    }
    catch {
        return { ok: false, error: 'invalid-json' };
    }
}
export class ObservationActionStore {
    ledger;
    filePath;
    now;
    fs;
    platform;
    constructor(ledger, filePath, options = {}) {
        this.ledger = ledger;
        this.filePath = typeof filePath === 'string' ? filePath.trim() : '';
        this.now = typeof options.now === 'function' ? options.now : Date.now;
        this.fs = options.fs ?? defaultDurableWalFs();
        this.platform = options.platform ?? process.platform;
    }
    load(expected) {
        if (this.filePath === '')
            return { ok: false, loaded: false, error: 'not-configured' };
        try {
            if (!this.fs.existsSync(this.filePath))
                return { ok: true, loaded: false };
            const parsed = parse(this.fs.readFileSync(this.filePath, 'utf8'));
            if (!parsed.ok)
                return { ok: false, loaded: false, error: parsed.error };
            if (expected && (expected.sessionId !== parsed.binding.sessionId || expected.surface !== parsed.binding.surface)) {
                return { ok: false, loaded: false, error: 'identity-mismatch' };
            }
            const restored = this.ledger.importSnapshot(parsed.snapshot);
            return restored.ok
                ? { ok: true, loaded: true }
                : { ok: false, loaded: false, error: restored.reason ?? 'invalid-snapshot' };
        }
        catch {
            return { ok: false, loaded: false, error: 'read-failed' };
        }
    }
    save(binding) {
        if (this.filePath === '')
            return { ok: false, error: 'not-configured' };
        try {
            if (!binding || typeof binding.sessionId !== 'string' || binding.sessionId.trim() === '' ||
                (binding.surface !== null && typeof binding.surface !== 'string')) {
                return { ok: false, error: 'invalid-binding' };
            }
            const text = serialize(this.ledger.snapshot(), {
                sessionId: binding.sessionId,
                surface: binding.surface,
            }, this.now());
            const written = durableWalWriteFileAtomic({
                filePath: this.filePath,
                content: text,
                fs: this.fs,
                platform: this.platform,
            });
            if (!written.ok)
                return { ok: false, error: written.error ?? 'atomic-write-failed' };
            tightenFilePerms(this.filePath);
            return { ok: true };
        }
        catch {
            return { ok: false, error: 'serialize-failed' };
        }
    }
}
