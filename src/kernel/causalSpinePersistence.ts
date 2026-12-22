// Optional persistence for the causal spine.
// The store carries only a verified digest-only snapshot. It never restores
// approval, authority, leases, or any other execution capability.
import { canonicalDigest as digestOf } from '../contentDigest';
import { canonicalJson } from '../dialects/canonical';
import {
  defaultDurableWalFs,
  durableWalWriteFileAtomic,
  type DurableWalFs,
} from '../durableWal';
import { tightenFilePerms } from '../filePerms';
import {
  CausalSpine,
  verifyCausalSpineSnapshot,
  type CausalSpineSnapshot,
} from './causalSpine';

const CAUSAL_SPINE_ENVELOPE_VERSION = 2 as const;
const DIGEST_RE = /^[0-9a-f]{64}$/;

export interface CausalSpineSnapshotEnvelope {
  version: typeof CAUSAL_SPINE_ENVELOPE_VERSION;
  savedAt: number;
  snapshot: CausalSpineSnapshot;
  digest: string;
}

export interface CausalSpineStoreLoadResult {
  ok: boolean;
  loaded: boolean;
  spine?: CausalSpine;
  error?: string;
}

export interface CausalSpineStoreOptions {
  now?: () => number;
  fs?: DurableWalFs;
  platform?: NodeJS.Platform;
  /** Bind this store to one run correlation. The raw value is never persisted. */
  expectedRunId?: string;
  /** Set when expectedRunId is already the 64-hex digest in a snapshot. */
  expectedRunIdIsDigest?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function runIdDigest(value: unknown, alreadyDigest: boolean): string | undefined {
  if (alreadyDigest) {
    return typeof value === 'string' && DIGEST_RE.test(value) ? value : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return digestOf(text === '' ? 'anonymous' : text);
}

function serializeSnapshot(snapshot: CausalSpineSnapshot, savedAt: number): string {
  const body = {
    version: CAUSAL_SPINE_ENVELOPE_VERSION,
    savedAt,
    snapshot,
  };
  const envelope: CausalSpineSnapshotEnvelope = { ...body, digest: digestOf(body) };
  return canonicalJson(envelope);
}

function parseSnapshot(text: string):
  | { ok: true; snapshot: CausalSpineSnapshot }
  | { ok: false; error: string } {
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw) || raw.version !== CAUSAL_SPINE_ENVELOPE_VERSION) {
      return { ok: false, error: 'unsupported-version' };
    }
    if (Object.keys(raw).length !== 4) return { ok: false, error: 'invalid-envelope' };
    if (typeof raw.savedAt !== 'number' || !Number.isSafeInteger(raw.savedAt) || raw.savedAt < 0) {
      return { ok: false, error: 'invalid-saved-at' };
    }
    if (!isRecord(raw.snapshot)) return { ok: false, error: 'invalid-snapshot' };
    if (typeof raw.digest !== 'string' || !DIGEST_RE.test(raw.digest)) {
      return { ok: false, error: 'invalid-digest' };
    }
    const snapshot = raw.snapshot as unknown as CausalSpineSnapshot;
    const verified = verifyCausalSpineSnapshot(snapshot);
    if (!verified.ok) return { ok: false, error: verified.error ?? 'invalid-snapshot' };
    const body = { version: raw.version, savedAt: raw.savedAt, snapshot };
    if (digestOf(body) !== raw.digest) return { ok: false, error: 'digest-mismatch' };
    return { ok: true, snapshot };
  } catch {
    return { ok: false, error: 'invalid-json' };
  }
}

/**
 * Atomic, opt-in persistence for one causal run. Missing or malformed files
 * never produce a usable spine, and save/load faults never throw.
 */
export class CausalSpineStore {
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly fs: DurableWalFs;
  private readonly platform: NodeJS.Platform;
  private readonly expectedRunIdDigest?: string;
  private readonly invalidRunIdBinding: boolean;

  constructor(filePath: string, options: CausalSpineStoreOptions = {}) {
    this.filePath = typeof filePath === 'string' ? filePath.trim() : '';
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this.fs = options.fs ?? defaultDurableWalFs();
    this.platform = options.platform ?? process.platform;
    this.invalidRunIdBinding = (options.expectedRunId !== undefined || options.expectedRunIdIsDigest === true) &&
      runIdDigest(options.expectedRunId, options.expectedRunIdIsDigest === true) === undefined;
    this.expectedRunIdDigest = this.invalidRunIdBinding
      ? undefined
      : options.expectedRunId === undefined
        ? undefined
        : runIdDigest(options.expectedRunId, options.expectedRunIdIsDigest === true);
  }

  load(): CausalSpineStoreLoadResult {
    if (this.filePath === '') return { ok: false, loaded: false, error: 'not-configured' };
    if (this.invalidRunIdBinding) return { ok: false, loaded: false, error: 'invalid-run-id-binding' };
    try {
      if (!this.fs.existsSync(this.filePath)) return { ok: true, loaded: false };
      const parsed = parseSnapshot(this.fs.readFileSync(this.filePath, 'utf8'));
      if (!parsed.ok) return { ok: false, loaded: false, error: parsed.error };
      if (this.expectedRunIdDigest !== undefined && parsed.snapshot.runId !== this.expectedRunIdDigest) {
        return { ok: false, loaded: false, error: 'run-id-mismatch' };
      }
      const restored = CausalSpine.restore(parsed.snapshot);
      return restored.ok && restored.spine
        ? { ok: true, loaded: true, spine: restored.spine }
        : { ok: false, loaded: false, error: restored.error ?? 'invalid-snapshot' };
    } catch {
      return { ok: false, loaded: false, error: 'read-failed' };
    }
  }

  save(spine: CausalSpine): { ok: boolean; error?: string } {
    if (this.filePath === '') return { ok: false, error: 'not-configured' };
    if (this.invalidRunIdBinding) return { ok: false, error: 'invalid-run-id-binding' };
    try {
      if (!(spine instanceof CausalSpine)) return { ok: false, error: 'invalid-spine' };
      const snapshot = structuredClone(spine.snapshot());
      const verified = verifyCausalSpineSnapshot(snapshot);
      if (!verified.ok) return { ok: false, error: verified.error ?? 'invalid-snapshot' };
      if (this.expectedRunIdDigest !== undefined && snapshot.runId !== this.expectedRunIdDigest) {
        return { ok: false, error: 'run-id-mismatch' };
      }
      if (this.expectedRunIdDigest !== undefined && this.fs.existsSync(this.filePath)) {
        const previous = parseSnapshot(this.fs.readFileSync(this.filePath, 'utf8'));
        if (!previous.ok) return { ok: false, error: previous.error };
        if (previous.snapshot.runId !== this.expectedRunIdDigest) return { ok: false, error: 'run-id-mismatch' };
      }
      const savedAt = this.now();
      const written = durableWalWriteFileAtomic({
        filePath: this.filePath,
        content: serializeSnapshot(snapshot, Number.isSafeInteger(savedAt) && savedAt >= 0 ? savedAt : Date.now()),
        fs: this.fs,
        platform: this.platform,
      });
      if (!written.ok) return { ok: false, error: written.error ?? 'atomic-write-failed' };
      tightenFilePerms(this.filePath);
      return { ok: true };
    } catch {
      return { ok: false, error: 'write-failed' };
    }
  }
}

