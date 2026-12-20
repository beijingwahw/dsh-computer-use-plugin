// Cross-restart persistence for screen-injection incidents.
//
// The persistence surface deliberately stores only a digest of the normalized
// screen text, the source channel, signal classes, and a monotonic revision.
// Screen text and action payloads never leave process memory. Each JSONL row is
// HMAC authenticated and chained to the previous row. A missing or invalid key,
// malformed row, sequence gap, or chain mismatch restores no incidents.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { defaultDurableWalFs, durableWalAcquireLock, durableWalAppendLine, durableWalWriteFileAtomic, type DurableWalFs } from './durableWal';
import { loadOrCreateHexKeyFile, readHexKeyFile } from './hmacKeyFile';

const VERSION = 2;
const GENESIS = 'TAINT-GENESIS-V1';
const DIGEST_RE = /^[0-9a-f]{64}$/;
const MAC_RE = /^[0-9a-f]{64}$/;
const MAX_ROWS = 2000;
const MAX_LEDGER_BYTES = MAX_ROWS * 8192; // includes worst-case JSON escaping of bounded metadata
const MAX_SOURCE = 160;
const MAX_SIGNAL = 64;
const MAX_SIGNALS = 16;
const LOCK_STALE_MS = 30_000;

export type TaintPersistenceStatus = 'disabled' | 'empty' | 'trusted' | 'untrusted' | 'tampered' | 'error';

export interface PersistedTaintIncident {
  revision: number;
  digest: string;
  source: string;
  signals: readonly string[];
}

interface StoredRow extends PersistedTaintIncident {
  v: number;
  seq: number;
  prev: string;
  mac: string;
}

interface Head {
  seq: number;
  tip: string;
}
const INITIAL_HEAD: Head = { seq: 0, tip: GENESIS };

function canonicalRow(row: Omit<StoredRow, 'mac'>): string {
  return JSON.stringify({
    v: row.v,
    seq: row.seq,
    revision: row.revision,
    digest: row.digest,
    source: row.source,
    signals: row.signals,
    prev: row.prev,
  });
}

function validIncident(value: unknown): value is PersistedTaintIncident {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as unknown as Record<string, unknown>;
  if (!Number.isSafeInteger(row.revision) || (row.revision as number) < 1) return false;
  if (typeof row.digest !== 'string' || !DIGEST_RE.test(row.digest)) return false;
  if (typeof row.source !== 'string' || row.source.length < 1 || row.source.length > MAX_SOURCE) return false;
  if (!Array.isArray(row.signals) || row.signals.length < 1 || row.signals.length > MAX_SIGNALS) return false;
  return row.signals.every(signal => typeof signal === 'string' && signal.length > 0 && signal.length <= MAX_SIGNAL);
}

function validStoredRow(value: unknown): value is StoredRow {
  if (!validIncident(value)) return false;
  const row = value as unknown as Record<string, unknown>;
  return (row.v === 1 || row.v === VERSION) && Number.isSafeInteger(row.seq) && (row.seq as number) >= 1 &&
    typeof row.prev === 'string' && row.prev.length > 0 &&
    typeof row.mac === 'string' && MAC_RE.test(row.mac);
}

function macMatches(key: Buffer, payload: string, mac: string): boolean {
  try {
    const expected = createHmac('sha256', key).update(payload, 'utf8').digest();
    const provided = Buffer.from(mac, 'hex');
    return MAC_RE.test(mac) && provided.length === expected.length && timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}

// The sidecar authenticates the last committed row independently of the WAL.
// It detects a valid prefix replacing the WAL while the sidecar survives.
// An attacker who rolls back all local files together needs an external witness.
function checkpointPayload(head: Head): string {
  return JSON.stringify(['taint-head-v2', head.seq, head.tip]);
}

function publishHead(filePath: string, key: Buffer, head: Head, fs: DurableWalFs): void {
  const mac = createHmac('sha256', key).update(checkpointPayload(head)).digest('hex');
  const saved = durableWalWriteFileAtomic({
    filePath: filePath + '.head', content: JSON.stringify({ ...head, mac }) + '\n', fs,
  });
  if (!saved.ok) throw new Error('taint-persistence-head-write');
}

function verifyHead(filePath: string, key: Buffer, fs: DurableWalFs): Head | null {
  const sidecar = filePath + '.head';
  if (!fs.existsSync(sidecar)) return null;
  if (fs.statSync(sidecar).size > 512) throw new Error('taint-persistence-head-size');
  const head = JSON.parse(fs.readFileSync(sidecar, 'utf8'));
  if (!head || !Number.isSafeInteger(head.seq) || head.seq < 0 || head.seq > MAX_ROWS ||
      typeof head.tip !== 'string' || (head.seq === 0 ? head.tip !== GENESIS : !MAC_RE.test(head.tip)) ||
      typeof head.mac !== 'string' || !macMatches(key, checkpointPayload(head), head.mac)) {
    throw new Error('taint-persistence-head-invalid');
  }
  return { seq: head.seq, tip: head.tip };
}

function persistLine(filePath: string, line: string, fs: DurableWalFs): void {
  const written = durableWalAppendLine({ filePath, line, fs });
  if (!written.ok || written.directoryFsync === 'failed') throw new Error('taint-persistence-append');
}

// Fully authenticate both the on-disk checkpoint and the process's last seen
// tip before making any repair. A writer can crash after WAL fsync and before
// the atomic head rename, leaving at most ONE signed successor to roll forward.
function readVerifiedLedger(filePath: string, key: Buffer, seen: Head, fs: DurableWalFs) {
  const saved = verifyHead(filePath, key, fs);
  if (fs.statSync(filePath).size > MAX_LEDGER_BYTES) throw new Error('taint-persistence-size');
  const text = fs.readFileSync(filePath, 'utf8');
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > MAX_ROWS) throw new Error('taint-persistence-row-cap');
  if (lines.length < seen.seq || (saved && (lines.length < saved.seq || lines.length > saved.seq + 1))) {
    throw new Error('taint-persistence-rollback');
  }
  if (!saved && lines.length === 0) throw new Error('taint-persistence-empty');
  let head = INITIAL_HEAD;
  let revision = 0;
  let legacy = true;
  const rows: PersistedTaintIncident[] = [];
  for (const line of lines) {
    const row: unknown = JSON.parse(line);
    if (!validStoredRow(row) || row.seq !== head.seq + 1 || row.prev !== head.tip ||
        row.revision <= revision || !macMatches(key, canonicalRow(row), row.mac)) {
      throw new Error('taint-persistence-row-invalid');
    }
    if (row.v === VERSION) legacy = false;
    if ((row.v === 1 && !legacy) || (!legacy && !saved) ||
        (row.seq === saved?.seq && row.mac !== saved.tip) ||
        (row.seq === seen.seq && row.mac !== seen.tip)) {
      throw new Error('taint-persistence-head-mismatch');
    }
    head = { seq: row.seq, tip: row.mac };
    revision = row.revision;
    rows.push({ revision, digest: row.digest, source: row.source, signals: row.signals });
  }
  // Only a complete, authenticated record can have its delimiter repaired.
  // A torn JSON object or bad MAC is evidence, never truncate or skip it.
  if (text && !text.endsWith('\n')) persistLine(filePath, '\n', fs);
  // The only headless format we migrate is an authenticated, nonempty v1 WAL.
  if (!saved || head.seq > saved.seq) publishHead(filePath, key, head, fs);
  return { rows, head, revision };
}

// A permission failure is not evidence of death. Reclamation also requires
// expiry, owner-token comparison and quarantine in durableWalAcquireLock.
function ownerMayBeAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

export function digestTaintText(normalizedKey: string): string {
  return createHash('sha256').update(normalizedKey, 'utf8').digest('hex');
}

export class TaintIncidentPersistence {
  private filePath = '';
  private key: Buffer | null = null;
  private statusValue: TaintPersistenceStatus = 'disabled';
  private revision = 0;
  private head = INITIAL_HEAD;

  private readonly fs: DurableWalFs;

  constructor(fs: DurableWalFs = defaultDurableWalFs()) { this.fs = fs; }

  private lock() {
    return durableWalAcquireLock({
      walPath: this.filePath, fs: this.fs, staleRecovery: true,
      staleAfterMs: LOCK_STALE_MS, pidAlive: ownerMayBeAlive,
    });
  }

  configure(filePath: string): PersistedTaintIncident[] {
    this.resetRuntime();
    if (!filePath || typeof filePath !== 'string') return [];
    this.filePath = filePath;
    const lock = this.lock();
    if (!lock.ok) {
      this.statusValue = 'error';
      return [];
    }
    try {
      if (!this.fs.existsSync(filePath)) {
        this.statusValue = this.fs.existsSync(filePath + '.key') || this.fs.existsSync(filePath + '.head')
          ? 'tampered' : 'empty';
        return [];
      }
      const key = readHexKeyFile(filePath + '.key');
      if (key === null) {
        this.statusValue = 'untrusted';
        return [];
      }
      const ledger = readVerifiedLedger(filePath, key, this.head, this.fs);
      this.key = key;
      this.head = ledger.head;
      this.revision = ledger.revision;
      this.statusValue = ledger.rows.length === 0 ? 'empty' : 'trusted';
      return ledger.rows;
    } catch {
      this.statusValue = 'tampered';
      return [];
    } finally {
      lock.release();
    }
  }

  private block(error: string, status: TaintPersistenceStatus = 'error') {
    this.statusValue = status;
    return { ok: false, error };
  }

  append(incident: PersistedTaintIncident): { ok: boolean; error?: string } {
    if (!this.filePath) return { ok: true };
    if (this.statusValue !== 'trusted' && this.statusValue !== 'empty') {
      return { ok: false, error: 'taint-persistence-untrusted' };
    }
    if (!validIncident(incident)) return this.block('invalid-taint-incident');
    const lock = this.lock();
    if (!lock.ok) return this.block('taint-persistence-busy');
    try {
      const keyPath = this.filePath + '.key';
      const existing = this.fs.existsSync(this.filePath);
      if (!existing && (this.key || this.fs.existsSync(keyPath) || this.fs.existsSync(this.filePath + '.head'))) {
        return this.block('taint-persistence-ledger-missing', 'tampered');
      }
      // Never mint a replacement key for existing data, even if this writer
      // was originally configured against an empty directory.
      const key = existing ? readHexKeyFile(keyPath) : loadOrCreateHexKeyFile(keyPath);
      if (this.key && (!key || !timingSafeEqual(key, this.key))) {
        return this.block('taint-persistence-key-changed', 'untrusted');
      }
      if (!key) return this.block('taint-persistence-key-unavailable', 'untrusted');
      if (existing) {
        const ledger = readVerifiedLedger(this.filePath, key, this.head, this.fs);
        this.head = ledger.head;
        this.revision = ledger.revision;
      } else {
        // Read back a freshly minted key before committing any history.
        const saved = readHexKeyFile(keyPath);
        if (!saved || !timingSafeEqual(key, saved)) return this.block('taint-persistence-key-unavailable', 'untrusted');
        publishHead(this.filePath, key, INITIAL_HEAD, this.fs);
      }
      if (this.head.seq >= MAX_ROWS) return this.block('taint-persistence-row-cap');
      if (incident.revision <= this.revision) return this.block('taint-persistence-revision-replay');
      const row = {
        v: VERSION, seq: this.head.seq + 1, revision: incident.revision, digest: incident.digest,
        source: incident.source, signals: [...incident.signals], prev: this.head.tip,
      };
      const mac = createHmac('sha256', key).update(canonicalRow(row)).digest('hex');
      persistLine(this.filePath, JSON.stringify({ ...row, mac }) + '\n', this.fs);
      const head = { seq: row.seq, tip: mac };
      publishHead(this.filePath, key, head, this.fs);
      this.key ??= key;
      this.head = head;
      this.revision = row.revision;
      this.statusValue = 'trusted';
      return { ok: true };
    } catch (error) {
      return this.block(error instanceof Error ? error.message : 'taint-persistence-write');
    } finally {
      lock.release();
    }
  }

  status(): TaintPersistenceStatus { return this.statusValue; }
  maxRevision(): number { return this.revision; }
  resetRuntime(): void {
    this.key?.fill(0);
    this.key = null;
    this.filePath = '';
    this.head = INITIAL_HEAD;
    this.revision = 0;
    this.statusValue = 'disabled';
  }
}

export const taintIncidentPersistence = new TaintIncidentPersistence();
