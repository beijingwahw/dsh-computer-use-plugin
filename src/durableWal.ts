// Strict durable WAL primitives: injectable fs, file/directory fsync, atomic
// single-writer lease and stale-lock quarantine. No approval or physical I/O.
import { randomBytes } from 'node:crypto';
import {
  closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync,
  renameSync, rmdirSync, statSync, truncateSync, unlinkSync, writeSync,
} from 'node:fs';
import path from 'node:path';

export interface DurableWalFs {
  existsSync: typeof existsSync;
  mkdirSync: typeof mkdirSync;
  openSync: typeof openSync;
  writeSync: typeof writeSync;
  readFileSync: typeof readFileSync;
  renameSync: typeof renameSync;
  unlinkSync: typeof unlinkSync;
  rmdirSync: typeof rmdirSync;
  statSync: typeof statSync;
  fstatSync: typeof fstatSync;
  fsyncSync: typeof fsyncSync;
  closeSync: typeof closeSync;
  truncateSync: typeof truncateSync;
}

export function defaultDurableWalFs(): DurableWalFs {
  return {
    existsSync, mkdirSync, openSync, writeSync, readFileSync, renameSync,
    unlinkSync, rmdirSync, statSync, fstatSync, fsyncSync, closeSync, truncateSync,
  };
}

export type DurableWalDirectoryFsync = 'supported' | 'unsupported' | 'failed';

export function durableWalWriteAll(fd: number, chunk: Buffer, fs: DurableWalFs = defaultDurableWalFs()): void {
  let offset = 0;
  while (offset < chunk.length) {
    const written = fs.writeSync(fd, chunk, offset, chunk.length - offset, null);
    if (!Number.isSafeInteger(written) || written <= 0) throw new Error('short-write');
    offset += written;
  }
}

export function durableWalFsyncDirectory(
  directory: string,
  fs: DurableWalFs = defaultDurableWalFs(),
  platform: NodeJS.Platform = process.platform,
): DurableWalDirectoryFsync {
  // Node v24.21.0 on this Windows host can open a directory handle, but
  // fsyncSync returns EPERM. Keep the capability honest instead of retrying or
  // claiming power-loss safety; file-level fsync remains available.
  if (platform === 'win32') return 'unsupported';
  let fd: number | undefined;
  try {
    fd = fs.openSync(directory, 'r');
    fs.fsyncSync(fd);
    return 'supported';
  } catch {
    return 'failed';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve the fsync verdict */ }
    }
  }
}

export interface DurableWalAppendResult {
  ok: boolean;
  created: boolean;
  directoryFsync: DurableWalDirectoryFsync;
  error?: string;
}

/** Append one complete line, fsync it, roll back a failed append when possible. */
export function durableWalAppendLine(input: {
  filePath: string;
  line: string;
  fsyncFile?: boolean;
  fsyncDirectory?: boolean;
  fs?: DurableWalFs;
  platform?: NodeJS.Platform;
}): DurableWalAppendResult {
  const fs = input.fs ?? defaultDurableWalFs();
  const platform = input.platform ?? process.platform;
  const created = !fs.existsSync(input.filePath);
  let fd: number | undefined;
  let offset = 0;
  let opened = false;
  try {
    fs.mkdirSync(path.dirname(input.filePath), { recursive: true });
    fd = fs.openSync(input.filePath, 'a');
    opened = true;
    offset = fs.fstatSync(fd).size;
    durableWalWriteAll(fd, Buffer.from(input.line, 'utf8'), fs);
    if (input.fsyncFile !== false) fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    const directoryFsync = !created
      ? (platform === 'win32' ? 'unsupported' : 'supported')
      : input.fsyncDirectory === false
        ? 'unsupported'
        : durableWalFsyncDirectory(path.dirname(input.filePath), fs, platform);
    if (directoryFsync === 'failed') {
      return { ok: false, created, directoryFsync, error: 'append-directory-fsync-failed' };
    }
    return { ok: true, created, directoryFsync };
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve the append failure */ }
    }
    if (opened) {
      try {
        const rollback = fs.openSync(input.filePath, 'r+');
        try {
          fs.truncateSync(input.filePath, offset);
          if (input.fsyncFile !== false) fs.fsyncSync(rollback);
        } finally {
          fs.closeSync(rollback);
        }
      } catch {
        return { ok: false, created, directoryFsync: 'failed', error: 'append-rollback-failed' };
      }
    }
    return { ok: false, created, directoryFsync: 'failed', error: 'append-failed' };
  }
}

export interface DurableWalAtomicWriteResult {
  ok: boolean;
  directoryFsync: DurableWalDirectoryFsync;
  error?: string;
}

/** Write a complete metadata file through temp + fsync + atomic rename. */
export function durableWalWriteFileAtomic(input: {
  filePath: string;
  content: string;
  fs?: DurableWalFs;
  platform?: NodeJS.Platform;
}): DurableWalAtomicWriteResult {
  const fs = input.fs ?? defaultDurableWalFs();
  const platform = input.platform ?? process.platform;
  const tempPath = `${input.filePath}.tmp.${randomBytes(8).toString('hex')}`;
  let fd: number | undefined;
  try {
    fs.mkdirSync(path.dirname(input.filePath), { recursive: true });
    fd = fs.openSync(tempPath, 'wx', 0o600);
    durableWalWriteAll(fd, Buffer.from(input.content, 'utf8'), fs);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tempPath, input.filePath);
    const directoryFsync = durableWalFsyncDirectory(path.dirname(input.filePath), fs, platform);
    // A successful rename only changes the directory entry in memory. If the
    // directory barrier fails, report the write as uncommitted so callers can
    // fail closed after a power-loss window instead of claiming durability.
    if (directoryFsync === 'failed') {
      return { ok: false, directoryFsync, error: 'atomic-directory-fsync-failed' };
    }
    return { ok: true, directoryFsync };
  } catch {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* preserve the write failure */ }
    }
    try { fs.unlinkSync(tempPath); } catch { /* temp may not exist */ }
    return { ok: false, directoryFsync: 'failed', error: 'atomic-write-failed' };
  }
}

export interface DurableWalLockOwner {
  v: 1;
  owner: string;
  pid: number;
  createdAt: number;
  bootId: string;
}

export type DurableWalLockResult =
  | { ok: true; staleRecovered: boolean; release: () => void }
  | { ok: false; reason: 'busy' | 'stale-recovery-required' | 'unavailable' };

export interface DurableWalLockOptions {
  walPath: string;
  staleRecovery?: boolean;
  staleAfterMs?: number;
  /** Signed snapshots have a separate durable commit. Keep WAL audit entries by default. */
  discardReleasedOwner?: boolean;
  now?: () => number;
  pidAlive?: (pid: number) => boolean;
  fs?: DurableWalFs;
  platform?: NodeJS.Platform;
}

function defaultPidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    // Permission errors and unavailable process information do not prove death.
    return (error as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

function readOwner(filePath: string, fs: DurableWalFs): DurableWalLockOwner | null {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<DurableWalLockOwner>;
    if (raw.v !== 1 || typeof raw.owner !== 'string' || !/^[0-9a-f]{32}$/.test(raw.owner)) return null;
    if (!Number.isSafeInteger(raw.pid) || (raw.pid ?? 0) <= 0) return null;
    if (!Number.isSafeInteger(raw.createdAt) || (raw.createdAt ?? -1) < 0) return null;
    if (typeof raw.bootId !== 'string' || raw.bootId.length < 8 || raw.bootId.length > 64) return null;
    return raw as DurableWalLockOwner;
  } catch {
    return null;
  }
}

function writeOwner(lockDir: string, owner: DurableWalLockOwner, options: Required<Pick<DurableWalLockOptions, 'fs' | 'platform'>>): void {
  const ownerPath = path.join(lockDir, 'owner.json');
  const fd = options.fs.openSync(ownerPath, 'wx', 0o600);
  try {
    durableWalWriteAll(fd, Buffer.from(JSON.stringify(owner) + '\n', 'utf8'), options.fs);
    options.fs.fsyncSync(fd);
  } finally {
    options.fs.closeSync(fd);
  }
  const lockDirectoryFsync = durableWalFsyncDirectory(lockDir, options.fs, options.platform);
  if (lockDirectoryFsync === 'failed') throw new Error('lock-directory-fsync-failed');
}

/** Acquire an atomic lock directory. Stale recovery quarantines, never unlinks, the old lock. */
export function durableWalAcquireLock(options: DurableWalLockOptions): DurableWalLockResult {
  const fs = options.fs ?? defaultDurableWalFs();
  const platform = options.platform ?? process.platform;
  const now = options.now ?? (() => Date.now());
  const pidAlive = options.pidAlive ?? defaultPidAlive;
  const staleAfterMs = Math.max(1, options.staleAfterMs ?? 60_000);
  const lockDir = `${options.walPath}.write.lock`;
  const ownerPath = path.join(lockDir, 'owner.json');
  const mkdirOwner = (staleRecovered: boolean): DurableWalLockResult => {
    try {
      fs.mkdirSync(path.dirname(lockDir), { recursive: true });
      fs.mkdirSync(lockDir, { mode: 0o700 });
    } catch (error) {
      return { ok: false, reason: (error as NodeJS.ErrnoException)?.code === 'EEXIST' ? 'busy' : 'unavailable' };
    }
    const owner: DurableWalLockOwner = {
      v: 1, owner: randomBytes(16).toString('hex'), pid: process.pid,
      createdAt: now(), bootId: randomBytes(12).toString('hex'),
    };
    try {
      writeOwner(lockDir, owner, { fs, platform });
      const parentDirectoryFsync = durableWalFsyncDirectory(path.dirname(lockDir), fs, platform);
      if (parentDirectoryFsync === 'failed') throw new Error('lock-parent-directory-fsync-failed');
    } catch {
      try { fs.unlinkSync(ownerPath); } catch { /* best effort */ }
      try { fs.rmdirSync(lockDir); } catch { /* leave fail-closed residue */ }
      return { ok: false, reason: 'unavailable' };
    }
    let released = false;
    return {
      ok: true,
      staleRecovered,
      release: () => {
        if (released) return;
        released = true;
        const parentDirectory = path.dirname(lockDir);
        const releasedDir = `${lockDir}.released.${owner.owner}`;
        try {
          const current = readOwner(ownerPath, fs);
          if (current?.owner !== owner.owner) return;
          fs.renameSync(lockDir, releasedDir);
          const moved = readOwner(path.join(releasedDir, 'owner.json'), fs);
          if (moved?.owner !== owner.owner) {
            try { if (!fs.existsSync(lockDir)) fs.renameSync(releasedDir, lockDir); } catch { /* preserve evidence */ }
            return;
          }
          // The rename itself changes the parent directory. If that barrier
          // fails, restoring the active lock is safer than exposing an
          // apparently released lease that may reappear after a reboot.
          // WAL leases retain the durable audit tombstone. Snapshot leases
          // can discard their own released token after the rename barrier.
          const parentDirectoryFsync = durableWalFsyncDirectory(parentDirectory, fs, platform);
          if (parentDirectoryFsync === 'failed') {
            try {
              if (!fs.existsSync(lockDir)) fs.renameSync(releasedDir, lockDir);
            } catch { /* preserve whichever lock state is visible */ }
            return;
          }
          if (options.discardReleasedOwner) {
            const retiredOwner = path.join(releasedDir, 'owner.json');
            if (readOwner(retiredOwner, fs)?.owner !== owner.owner) return;
            fs.unlinkSync(retiredOwner);
            fs.rmdirSync(releasedDir);
          }
        } catch { /* never delete a replacement owner */ }
      },
    };
  };

  const first = mkdirOwner(false);
  if (first.ok || first.reason !== 'busy' || options.staleRecovery !== true) return first;
  const previous = readOwner(ownerPath, fs);
  if (previous === null) return { ok: false, reason: 'unavailable' };
  if (pidAlive(previous.pid)) return { ok: false, reason: 'busy' };
  if (now() - previous.createdAt < staleAfterMs) return { ok: false, reason: 'busy' };
  const staleDir = `${lockDir}.stale.${previous.owner}`;
  try {
    fs.renameSync(lockDir, staleDir);
  } catch (error) {
    return { ok: false, reason: (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'busy' : 'unavailable' };
  }
  const moved = readOwner(path.join(staleDir, 'owner.json'), fs);
  if (moved?.owner !== previous.owner) {
    try { if (!fs.existsSync(lockDir)) fs.renameSync(staleDir, lockDir); } catch { /* preserve evidence */ }
    return { ok: false, reason: 'unavailable' };
  }
  const staleParentDirectoryFsync = durableWalFsyncDirectory(path.dirname(lockDir), fs, platform);
  if (staleParentDirectoryFsync === 'failed') return { ok: false, reason: 'unavailable' };
  return mkdirOwner(true);
}
