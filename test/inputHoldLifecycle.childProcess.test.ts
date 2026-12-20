import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { journal, type DurableWalCapability } from '../src/journal.ts';
import { queryDurableInputHoldRecovery } from '../src/inputHoldRecovery.ts';
import {
  evaluateAutonomyInputHoldRecoveryGate,
  reviewAutonomyInputHoldRecovery,
} from '../src/autonomy/inputHoldRecoveryGate.ts';
import { system } from '../src/system.ts';

const root = process.cwd();
const registerUrl = pathToFileURL(path.join(root, 'test/register.mjs')).href;
const journalUrl = pathToFileURL(path.join(root, 'src/journal.ts')).href;
let dir = '';
let journalPath = '';
let walPath = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-input-hold-child-'));
  journalPath = path.join(dir, 'journal.jsonl');
  walPath = `${journalPath}.wal`;
  journal.reset();
  journal.configure(true, journalPath, 1000);
});

afterEach(() => {
  journal.reset();
  journal.configure(true, '', 1000);
  rmSync(dir, { recursive: true, force: true });
});

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stderr: string;
}

async function waitForFile(file: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file)) {
    if (Date.now() >= deadline) throw new Error(`timeout waiting for ${file}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const CAPABILITY: DurableWalCapability = {
  level: 'file-fsync',
  singleWriter: true,
  platform: process.platform,
  directoryFsync: process.platform === 'win32' ? 'unsupported' : 'supported',
  lock: 'stale-recovered',
  adopted: true,
  walTip: 'b'.repeat(64),
  walSeq: 2,
  boot: 1,
  incompleteHistory: false,
};

test('SIGKILLed input-hold writer is recovered read-only without touching WAL, stale lock, active holds or audit', async t => {
  const ready = path.join(dir, 'ready');
  const activePath = path.join(dir, 'active-holds.json');
  const auditPath = path.join(dir, 'hold-audit.json');
  const crashScript = `
    import { writeFileSync } from 'node:fs';
    import { journal } from ${JSON.stringify(journalUrl)};
    journal.configure(true, process.env.DSH_JOURNAL_PATH, 1000);
    const armed = journal.armDurableWal({ fsync: true, singleWriter: true });
    if (!armed.ok) process.exit(2);
    const at = Date.now();
    const base = {
      v: 1,
      holdLifecycleId: 'IHL-${'a'.repeat(32)}',
      kind: 'key',
      targetDigest: '0123456789abcdef',
      surface: 'host:0',
    };
    const intent = journal.appendDurableInputHold({
      ...base, event: 'acquire-intent', at, ttlMs: 120000, expiresAt: at + 120000,
    });
    const acquired = journal.appendDurableInputHold({
      ...base, event: 'acquired', at: at + 1, holdRef: '0011223344556677', ttlMs: 120000, expiresAt: at + 120000,
    });
    if (!intent.ok || !acquired.ok) process.exit(3);
    writeFileSync(process.env.DSH_READY, 'ready');
    setInterval(() => {}, 1000);
  `;
  const child: ChildProcess = spawn(process.execPath, ['--import', registerUrl, '--input-type=module', '--eval', crashScript], {
    cwd: root,
    env: { ...process.env, DSH_JOURNAL_PATH: journalPath, DSH_READY: ready },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', chunk => { stderr += String(chunk); });
  await waitForFile(ready);
  const exited = new Promise<ChildResult>(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal, stderr }));
  });
  child.kill('SIGKILL');
  assert.equal((await exited).signal, 'SIGKILL', stderr);

  const lockDir = `${walPath}.write.lock`;
  const ownerPath = path.join(lockDir, 'owner.json');
  assert.equal(existsSync(lockDir), true);
  const walBefore = readFileSync(walPath, 'utf8');
  const ownerBefore = readFileSync(ownerPath, 'utf8');
  const lockEntriesBefore = readdirSync(lockDir).sort();
  writeFileSync(activePath, JSON.stringify([{ hold_id: 'raw-hold-id', kind: 'key', target: 'ctrl', ttl_ms: 120000, remaining_ms: 119000 }]));
  writeFileSync(auditPath, JSON.stringify([{ audit_seq: 1, event: 'hold_acquired', hold_id: 'raw-hold-id', kind: 'key', target: 'ctrl', ttl_ms: 120000 }]));
  const activeBefore = readFileSync(activePath, 'utf8');
  const auditBefore = readFileSync(auditPath, 'utf8');
  let physicalReads = 0;
  t.mock.method(system, 'getInputHolds', async () => { physicalReads++; throw new Error('must-not-read-active'); });
  t.mock.method(system, 'getInputHoldAudit', async () => { physicalReads++; throw new Error('must-not-read-audit'); });

  const result = queryDurableInputHoldRecovery(walPath, { limit: 10, capability: () => CAPABILITY });
  assert.equal(result.status, 'DEGRADED');
  assert.equal(result.state_anchor.counts.held, 1);
  assert.equal(result.holds[0]?.classification, 'held');
  assert.equal(result.holds[0]?.holdLifecycleId, `IHL-${'a'.repeat(32)}`);
  assert.equal(result.holds[0]?.holdRef, '0011223344556677');
  assert.equal(result.holds[0]?.recommendedAction, 'release-required');
  assert.equal(physicalReads, 0);
  assert.equal(readFileSync(walPath, 'utf8'), walBefore);
  assert.equal(existsSync(lockDir), true);
  assert.equal(readFileSync(ownerPath, 'utf8'), ownerBefore);
  assert.deepEqual(readdirSync(lockDir).sort(), lockEntriesBefore);
  assert.equal(readFileSync(activePath, 'utf8'), activeBefore);
  assert.equal(readFileSync(auditPath, 'utf8'), auditBefore);
  assert.equal(JSON.stringify(result).includes('raw-hold-id'), false);
  assert.equal(JSON.stringify(result).includes('ctrl'), false);

  const heldGate = evaluateAutonomyInputHoldRecoveryGate({
    query: (_wal, options) => queryDurableInputHoldRecovery(walPath, { ...options, capability: () => CAPABILITY }),
  });
  assert.equal(heldGate.ok, false);
  assert.equal(!heldGate.ok && heldGate.kind, 'human-review');
  assert.equal(!heldGate.ok && heldGate.reasonCode, 'input-hold-still-held');

  const expiredAt = Date.now() + 120_001;
  const expiryGate = evaluateAutonomyInputHoldRecoveryGate({
    query: (_wal, options) => queryDurableInputHoldRecovery(walPath, { ...options, now: expiredAt, capability: () => CAPABILITY }),
  });
  assert.equal(expiryGate.ok, true);
  assert.equal(expiryGate.ok && expiryGate.pending.length, 1);
  if (expiryGate.ok) {
    const reviewed = await reviewAutonomyInputHoldRecovery({
      pending: expiryGate.pending,
      getInputHolds: async () => [],
      surface: 'host:0',
      snapshotTakenAt: expiredAt,
    });
    assert.deepEqual(reviewed, { ok: true });
  }
  assert.equal(physicalReads, 0);
  assert.equal(readFileSync(walPath, 'utf8'), walBefore);
  assert.equal(existsSync(lockDir), true);
  assert.equal(readFileSync(ownerPath, 'utf8'), ownerBefore);
  assert.deepEqual(readdirSync(lockDir).sort(), lockEntriesBefore);
  assert.equal(readFileSync(activePath, 'utf8'), activeBefore);
  assert.equal(readFileSync(auditPath, 'utf8'), auditBefore);
});
