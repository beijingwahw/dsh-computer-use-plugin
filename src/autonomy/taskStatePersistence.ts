// Frontier Task State persistence: versioned, digest-checked, atomic snapshots.
// Restores observation/planning history only; never restores authority or approval.
import { canonicalDigest as digestOf } from '../contentDigest';
import { canonicalJson } from '../dialects/canonical';
import {
  defaultDurableWalFs,
  durableWalWriteFileAtomic,
  type DurableWalFs,
} from '../durableWal';
import { tightenFilePerms } from '../filePerms';
import type { TaskStateLedgerPort, TaskStateSnapshot } from './taskState';

const TASK_STATE_SNAPSHOT_VERSION = 1;

export interface TaskStateStorePort {
  load(): { ok: boolean; loaded: boolean; error?: string };
  save(): { ok: boolean; error?: string };
}

export interface TaskStateSnapshotEnvelope {
  version: typeof TASK_STATE_SNAPSHOT_VERSION;
  savedAt: number;
  taskState: TaskStateSnapshot;
  digest: string;
}

function serializeTaskStateSnapshot(taskState: TaskStateSnapshot, savedAt: number): string {
  const envelope: TaskStateSnapshotEnvelope = {
    version: TASK_STATE_SNAPSHOT_VERSION,
    savedAt,
    taskState,
    digest: digestOf(taskState),
  };
  return canonicalJson(envelope);
}

function parseTaskStateSnapshot(text: string):
  | { ok: true; taskState: unknown }
  | { ok: false; error: string } {
  try {
    const raw = JSON.parse(text) as Partial<TaskStateSnapshotEnvelope> | null;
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
    if (digestOf(raw.taskState) !== raw.digest) return { ok: false, error: 'digest-mismatch' };
    return { ok: true, taskState: raw.taskState };
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
}

export class TaskStateStore implements TaskStateStorePort {
  private readonly taskState: TaskStateLedgerPort;
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly fs: DurableWalFs;
  private readonly platform: NodeJS.Platform;

  constructor(taskState: TaskStateLedgerPort, filePath: string, options: {
    now?: () => number;
    fs?: DurableWalFs;
    platform?: NodeJS.Platform;
  } = {}) {
    this.taskState = taskState;
    this.filePath = typeof filePath === 'string' ? filePath.trim() : '';
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.fs = options.fs ?? defaultDurableWalFs();
    this.platform = options.platform ?? process.platform;
  }

  load(): { ok: boolean; loaded: boolean; error?: string } {
    if (this.filePath === '') return { ok: false, loaded: false, error: 'not-configured' };
    try {
      if (!this.fs.existsSync(this.filePath)) return { ok: true, loaded: false };
      const text = this.fs.readFileSync(this.filePath, 'utf8');
      const parsed = parseTaskStateSnapshot(text);
      if (!parsed.ok) return { ok: false, loaded: false, error: parsed.error };
      const restored = this.taskState.importSnapshot(parsed.taskState);
      return restored.ok
        ? { ok: true, loaded: true }
        : { ok: false, loaded: false, error: restored.reason ?? 'invalid-snapshot' };
    } catch {
      return { ok: false, loaded: false, error: 'read-failed' };
    }
  }

  save(): { ok: boolean; error?: string } {
    if (this.filePath === '') return { ok: false, error: 'not-configured' };
    try {
      const text = serializeTaskStateSnapshot(this.taskState.snapshot(), this.now());
      const written = durableWalWriteFileAtomic({
        filePath: this.filePath,
        content: text,
        fs: this.fs,
        platform: this.platform,
      });
      if (!written.ok) return { ok: false, error: written.error ?? 'atomic-write-failed' };
      tightenFilePerms(this.filePath);
      return { ok: true };
    } catch {
      return { ok: false, error: 'serialize-failed' };
    }
  }
}
