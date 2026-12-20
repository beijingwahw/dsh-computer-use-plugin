import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  defaultDurableWalFs,
  durableWalAppendLine,
  durableWalAcquireLock,
  durableWalFsyncDirectory,
  durableWalWriteFileAtomic,
  type DurableWalFs,
} from '../src/durableWal.ts';
import { flushJournal, inspectJournalWal, journal } from '../src/journal.ts';
import { canonicalJson } from '../src/dialects/canonical.ts';

let dir = '';
let journalPath = '';
let walPath = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-strict-wal-'));
  journalPath = path.join(dir, 'journal.jsonl');
  walPath = `${journalPath}.wal`;
  journal.reset();
  journal.configure(true, journalPath, 1000);
});

afterEach(() => {
  journal.reset();
  journal.configure(true, '', 1000);
  flushJournal();
  rmSync(dir, { recursive: true, force: true });
});

function recordingFs(calls: string[], failFsyncAt = -1): DurableWalFs {
  const real = defaultDurableWalFs();
  let fsyncCalls = 0;
  return {
    ...real,
    openSync: ((...args: Parameters<typeof real.openSync>) => { calls.push('open'); return real.openSync(...args); }) as typeof real.openSync,
    writeSync: ((...args: Parameters<typeof real.writeSync>) => { calls.push('write'); return real.writeSync(...args); }) as typeof real.writeSync,
    fsyncSync: ((...args: Parameters<typeof real.fsyncSync>) => {
      calls.push('fsync');
      fsyncCalls++;
      if (fsyncCalls === failFsyncAt) throw new Error('injected-fsync-failure');
      return real.fsyncSync(...args);
    }) as typeof real.fsyncSync,
    closeSync: ((...args: Parameters<typeof real.closeSync>) => { calls.push('close'); return real.closeSync(...args); }) as typeof real.closeSync,
    truncateSync: ((...args: Parameters<typeof real.truncateSync>) => { calls.push('truncate'); return real.truncateSync(...args); }) as typeof real.truncateSync,
  };
}

test('strict append uses open/write/fsync/close and rolls back a failed fsync', () => {
  const calls: string[] = [];
  const file = path.join(dir, 'ordered.wal');
  const ok = durableWalAppendLine({ filePath: file, line: '{"v":1}\n', fs: recordingFs(calls), platform: 'linux', fsyncDirectory: false });
  assert.equal(ok.ok, true);
  assert.deepEqual(calls.slice(0, 4), ['open', 'write', 'fsync', 'close']);

  const failedCalls: string[] = [];
  const failedFile = path.join(dir, 'failed.wal');
  const failed = durableWalAppendLine({
    filePath: failedFile, line: '{"v":2}\n', fs: recordingFs(failedCalls, 1), platform: 'linux', fsyncDirectory: false,
  });
  assert.equal(failed.ok, false);
  assert.equal(readFileSync(failedFile, 'utf8'), '');
  assert.ok(failedCalls.includes('truncate'));
  assert.equal(failedCalls.filter(call => call === 'fsync').length, 2);
});

test('new WAL append fails closed when its directory barrier fails after file fsync', () => {
  const calls: string[] = [];
  const file = path.join(dir, 'append-directory-fsync.wal');
  const result = durableWalAppendLine({
    filePath: file,
    line: '{"v":1}\n',
    fs: recordingFs(calls, 2),
    platform: 'linux',
  });
  assert.equal(result.ok, false);
  assert.equal(result.created, true);
  assert.equal(result.directoryFsync, 'failed');
  assert.equal(result.error, 'append-directory-fsync-failed');
  assert.equal(readFileSync(file, 'utf8'), '{"v":1}\n');
});

test('existing Windows WAL append never upgrades directory-fsync capability', () => {
  const file = path.join(dir, 'existing-windows.wal');
  writeFileSync(file, '{"v":0}\n');
  const result = durableWalAppendLine({ filePath: file, line: '{"v":1}\n', platform: 'win32' });
  assert.equal(result.ok, true);
  assert.equal(result.directoryFsync, 'unsupported');
});

test('directory fsync reports Windows unsupported without touching the fs surface', () => {
  const calls: string[] = [];
  const result = durableWalFsyncDirectory(dir, recordingFs(calls), 'win32');
  assert.equal(result, 'unsupported');
  assert.deepEqual(calls, []);
});

test('atomic metadata write fails closed when the post-rename directory fsync fails', () => {
  const calls: string[] = [];
  const file = path.join(dir, 'atomic-directory-fsync.wal');
  const result = durableWalWriteFileAtomic({
    filePath: file,
    content: '{"v":1}\n',
    fs: recordingFs(calls, 2),
    platform: 'linux',
  });
  assert.equal(result.ok, false);
  assert.equal(result.directoryFsync, 'failed');
  assert.equal(result.error, 'atomic-directory-fsync-failed');
  // The rename already happened. The caller must treat the result as
  // uncommitted and reconcile the visible file on the next recovery pass.
  assert.equal(readFileSync(file, 'utf8'), '{"v":1}\n');
  assert.ok(calls.includes('fsync'));
});

test('an inaccessible owner cannot be declared dead from a permission error', t => {
  const active = durableWalAcquireLock({ walPath, now: () => 1 });
  assert.ok(active.ok);
  try {
    const kill = t.mock.method(process, 'kill', () => {
      throw Object.assign(new Error('cannot inspect pid'), { code: 'EPERM' });
    });
    try {
      const guard = durableWalAcquireLock({ walPath, staleRecovery: true, staleAfterMs: 1 });
      assert.deepEqual(guard, { ok: false, reason: 'busy' });
      assert.equal(kill.mock.callCount(), 1);
    } finally { kill.mock.restore(); }
    assert.ok(existsSync(path.join(walPath + '.write.lock', 'owner.json')));
    assert.ok(!readdirSync(dir).some(name => name.includes('.write.lock.stale.')));
  } finally { active.release(); }
});

test('single-writer lock is atomic, token-checked and stale recovery quarantines the old lock', () => {
  const first = durableWalAcquireLock({ walPath, staleRecovery: true, staleAfterMs: 1 });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  const busy = durableWalAcquireLock({ walPath });
  assert.equal(busy.ok, false);
  if (!busy.ok) assert.equal(busy.reason, 'busy');
  const lockDir = `${walPath}.write.lock`;
  const ownerPath = path.join(lockDir, 'owner.json');
  const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
  writeFileSync(ownerPath, JSON.stringify({ ...owner, owner: 'f'.repeat(32) }) + '\n');
  first.release();
  assert.equal(existsSync(lockDir), true, 'a replacement owner must not be deleted');
  rmSync(lockDir, { recursive: true, force: true });

  const stale = durableWalAcquireLock({ walPath, staleRecovery: true, staleAfterMs: 1 });
  assert.equal(stale.ok, true);
  if (!stale.ok) return;
  const current = JSON.parse(readFileSync(ownerPath, 'utf8'));
  writeFileSync(ownerPath, JSON.stringify({ ...current, pid: 999_999, createdAt: 1 }) + '\n');
  const recovered = durableWalAcquireLock({ walPath, staleRecovery: true, staleAfterMs: 1, pidAlive: () => false });
  assert.equal(recovered.ok, true);
  if (!recovered.ok) return;
  assert.equal(recovered.staleRecovered, true);
  assert.ok(readdirSync(dir).some(name => name.includes('.write.lock.stale.')));
  recovered.release();
  assert.equal(existsSync(lockDir), false);
});

test('single-writer lock fails closed when an owner or parent directory barrier fails', () => {
  const ownerBarrier = durableWalAcquireLock({ walPath, fs: recordingFs([], 2), platform: 'linux' });
  assert.deepEqual(ownerBarrier, { ok: false, reason: 'unavailable' });
  assert.equal(existsSync(`${walPath}.write.lock`), false);

  const parentWal = path.join(dir, 'parent-barrier.wal');
  const parentBarrier = durableWalAcquireLock({ walPath: parentWal, fs: recordingFs([], 3), platform: 'linux' });
  assert.deepEqual(parentBarrier, { ok: false, reason: 'unavailable' });
  assert.equal(existsSync(`${parentWal}.write.lock`), false);

  const first = durableWalAcquireLock({ walPath });
  assert.equal(first.ok, true);
  if (!first.ok) return;
  first.release();
  const lockDir = `${walPath}.write.lock`;
  const ownerPath = path.join(lockDir, 'owner.json');
  const seeded = durableWalAcquireLock({ walPath });
  assert.equal(seeded.ok, true);
  if (!seeded.ok) return;
  const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
  writeFileSync(ownerPath, JSON.stringify({ ...owner, pid: 999_999, createdAt: 1 }) + '\n');
  const stale = durableWalAcquireLock({
    walPath, staleRecovery: true, staleAfterMs: 1, pidAlive: () => false,
    fs: recordingFs([], 1), platform: 'linux',
  });
  assert.deepEqual(stale, { ok: false, reason: 'unavailable' });
  seeded.release();
});

test('strict journal adopts tip/seq after reset and keeps the WAL chain valid', () => {
  const armed = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(armed.ok, true);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 1, y: 2 }).ok, true);
  const before = journal.durableWalCapability();
  assert.equal(before.adopted, true);
  assert.equal(before.walSeq, 1);
  assert.ok(before.walTip);

  journal.reset();
  journal.configure(true, journalPath, 1000);
  const rearmed = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(rearmed.ok, true);
  assert.equal(rearmed.capability.walSeq, 1);
  assert.equal(rearmed.capability.walTip, before.walTip);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 3, y: 4 }).ok, true);
  const inspected = inspectJournalWal(walPath);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.lastSeq, 2);
  assert.equal(journal.durableWalCapability().walSeq, 2);
});

test('WAL inspection rejects a rehashed internal sequence gap', () => {
  journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 1 }).ok, true);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 2 }).ok, true);
  const rows = readFileSync(walPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const genesis = rows[0];
  const second = rows[2];
  second.prev_wal = genesis.wal_hash;
  const { wal_hash: _old, ...domain } = second;
  second.wal_hash = createHash('sha256').update(String(second.prev_wal) + canonicalJson(domain), 'utf8').digest('hex');
  writeFileSync(walPath, rows.filter((_, index) => index !== 1).map(row => JSON.stringify(row)).join('\n') + '\n');
  const inspection = inspectJournalWal(walPath);
  assert.equal(inspection.ok, false);
  assert.ok(inspection.quarantinedLines.some(row => row.reason === 'seq-gap'));
});

test('strict adoption salvages a malformed tail but rejects a complete bad row', () => {
  journal.armDurableWal({ fsync: true, singleWriter: true });
  journal.appendPreDispatch('click_mouse', { x: 1 });
  writeFileSync(walPath, '{"partial":', { flag: 'a' });
  journal.reset();
  journal.configure(true, journalPath, 1000);
  const recovered = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(recovered.ok, true);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 2 }).ok, true);
  assert.equal(inspectJournalWal(walPath).ok, true);
  assert.ok(readdirSync(dir).some(name => name.includes('.salvage.')));

  writeFileSync(walPath, '{complete-bad-json}\n', { flag: 'a' });
  journal.reset();
  journal.configure(true, journalPath, 1000);
  const rejected = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(rejected.ok, false);
});

test('strict rotation retains generations, clears intent and continues seq after restart', () => {
  journal.armDurableWal({ fsync: true, singleWriter: true });
  const huge = { blob: 'x'.repeat(2 * 1024 * 1024) };
  assert.equal(journal.appendPreDispatch('type_text', huge).ok, true);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 2 }).ok, true);
  assert.equal(existsSync(`${walPath}.1`), true);
  assert.equal(existsSync(`${walPath}.rotate-intent.json`), false);
  assert.equal(inspectJournalWal(walPath).ok, true);
  assert.equal(inspectJournalWal(`${walPath}.1`).ok, true);
  const seqBefore = journal.durableWalCapability().walSeq ?? 0;

  journal.reset();
  journal.configure(true, journalPath, 1000);
  const rearmed = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(rearmed.ok, true);
  assert.equal(rearmed.capability.walSeq, seqBefore);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 3 }).ok, true);
  assert.equal(journal.durableWalCapability().walSeq, seqBefore + 1);
  assert.equal(inspectJournalWal(walPath).ok, true);
});

test('strict mode refuses a short genesis key instead of overwriting it', () => {
  journal.armDurableWal({ fsync: true, singleWriter: true });
  journal.appendPreDispatch('click_mouse', { x: 1 });
  writeFileSync(`${walPath}.key`, 'short');
  journal.reset();
  journal.configure(true, journalPath, 1000);
  const rejected = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(rejected.ok, false);
  assert.equal(readFileSync(`${walPath}.key`, 'utf8'), 'short');
});
