// Frontier Task State persistence: versioned, digest-checked, atomic snapshots.
// Restores observation/planning history only; never restores authority or approval.
import { canonicalDigest as digestOf } from '../contentDigest.js';
import { canonicalJson } from '../dialects/canonical.js';
import { defaultDurableWalFs, durableWalWriteFileAtomic, } from '../durableWal.js';
import { tightenFilePerms } from '../filePerms.js';
const TASK_STATE_SNAPSHOT_VERSION = 1;
function serializeTaskStateSnapshot(taskState, savedAt) {
    const envelope = {
        version: TASK_STATE_SNAPSHOT_VERSION,
        savedAt,
        taskState,
        digest: digestOf(taskState),
    };
    return canonicalJson(envelope);
}
function parseTaskStateSnapshot(text) {
    try {
        const raw = JSON.parse(text);
        if (!raw || typeof raw !== 'object' || raw.version !== TASK_STATE_SNAPSHOT_VERSION) {
            return { ok: false, error: 'unsupported-version' };
        }
        if (typeof raw.savedAt !== 'number' || !Number.isFinite(raw.savedAt)) {
            return { ok: false, error: 'invalid-saved-at' };
        }
        if (!raw.taskState || typeof raw.taskState !== 'object' || Array.isArray(raw.taskState)) {
            return { ok: false, error: 'invalid-task-state' };
        }
        if (typeof raw.digest !== 'string' || !/^[0-9a-f]{64}$/.test(raw.digest)) {
            return { ok: false, error: 'invalid-digest' };
        }
        if (digestOf(raw.taskState) !== raw.digest)
            return { ok: false, error: 'digest-mismatch' };
        return { ok: true, taskState: raw.taskState };
    }
    catch {
        return { ok: false, error: 'invalid-json' };
    }
}
export class TaskStateStore {
    taskState;
    filePath;
    now;
    fs;
    platform;
    constructor(taskState, filePath, options = {}) {
        this.taskState = taskState;
        this.filePath = typeof filePath === 'string' ? filePath.trim() : '';
        this.now = typeof options.now === 'function' ? options.now : Date.now;
        this.fs = options.fs ?? defaultDurableWalFs();
        this.platform = options.platform ?? process.platform;
    }
    load() {
        if (this.filePath === '')
            return { ok: false, loaded: false, error: 'not-configured' };
        try {
            if (!this.fs.existsSync(this.filePath))
                return { ok: true, loaded: false };
            const text = this.fs.readFileSync(this.filePath, 'utf8');
            const parsed = parseTaskStateSnapshot(text);
            if (!parsed.ok)
                return { ok: false, loaded: false, error: parsed.error };
            const restored = this.taskState.importSnapshot(parsed.taskState);
            return restored.ok
                ? { ok: true, loaded: true }
                : { ok: false, loaded: false, error: restored.reason ?? 'invalid-snapshot' };
        }
        catch {
            return { ok: false, loaded: false, error: 'read-failed' };
        }
    }
    save() {
        if (this.filePath === '')
            return { ok: false, error: 'not-configured' };
        try {
            const text = serializeTaskStateSnapshot(this.taskState.snapshot(), this.now());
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
