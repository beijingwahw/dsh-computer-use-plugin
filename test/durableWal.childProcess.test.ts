import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { flushJournal, inspectJournalWal, journal } from '../src/journal.ts';
import { queryDurableActionLifecycleRecovery } from '../src/actionLifecycleRecovery.ts';
import { durableActionLifecycleRunId } from '../src/actionLifecycleJournal.ts';
import { evaluateAutonomyRecoveryGate } from '../src/autonomy/recoveryGate.ts';

const root = process.cwd();
const registerUrl = pathToFileURL(path.join(root, 'test/register.mjs')).href;
const journalUrl = pathToFileURL(path.join(root, 'src/journal.ts')).href;
let dir = '';
let journalPath = '';
let walPath = '';

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'dsh-strict-wal-child-'));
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

interface ChildResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function runChild(script: string, env: Record<string, string> = {}): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', registerUrl, '--input-type=module', '--eval', script], {
      cwd: root,
      env: { ...process.env, DSH_JOURNAL_PATH: journalPath, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function parseResults(output: string): Array<Record<string, unknown>> {
  return output.split('\n').filter(line => line.trim().startsWith('{')).map(line => JSON.parse(line));
}

async function waitForFile(file: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(file)) {
    if (Date.now() >= deadline) throw new Error(`timeout waiting for ${file}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

const writerScript = `
import { journal } from ${JSON.stringify(journalUrl)};
journal.configure(true, process.env.DSH_JOURNAL_PATH, 1000);
const armed = journal.armDurableWal({ fsync: true, singleWriter: true });
if (!armed.ok) {
  console.log(JSON.stringify({ armed: false, reason: armed.reason, append: false }));
  process.exit(0);
}
const appended = journal.appendPreDispatch('click_mouse', { child: Number(process.env.DSH_CHILD_ID) });
console.log(JSON.stringify({ armed: true, append: appended.ok, pid: process.pid }));
await new Promise(resolve => setTimeout(resolve, 250));
journal.reset();
`;

test('two real child processes cannot both write the same strict WAL', async () => {
  const [first, second] = await Promise.all([
    runChild(writerScript, { DSH_CHILD_ID: '1' }),
    runChild(writerScript, { DSH_CHILD_ID: '2' }),
  ]);
  assert.equal(first.code, 0, first.stderr);
  assert.equal(second.code, 0, second.stderr);
  const rows = [...parseResults(first.stdout), ...parseResults(second.stdout)];
  assert.equal(rows.filter(row => row.armed === true).length, 1, JSON.stringify(rows));
  assert.equal(rows.filter(row => row.armed === false).length, 1, JSON.stringify(rows));
  assert.equal(rows.find(row => row.armed === false)?.reason, 'wal-writer-busy');
  assert.equal(rows.find(row => row.armed === true)?.append, true);
  assert.equal(inspectJournalWal(walPath).ok, true);
  assert.equal(existsSync(`${walPath}.write.lock`), false);
});

test('a SIGKILLed writer leaves a recoverable stale lock and restartable WAL chain', async () => {
  const ready = path.join(dir, 'ready');
  const crashScript = `
import { writeFileSync } from 'node:fs';
import { journal } from ${JSON.stringify(journalUrl)};
journal.configure(true, process.env.DSH_JOURNAL_PATH, 1000);
const armed = journal.armDurableWal({ fsync: true, singleWriter: true });
if (!armed.ok) process.exit(2);
journal.appendPreDispatch('click_mouse', { x: 1 });
writeFileSync(process.env.DSH_READY, 'ready');
setInterval(() => {}, 1000);
`;
  const child = spawn(process.execPath, ['--import', registerUrl, '--input-type=module', '--eval', crashScript], {
    cwd: root,
    env: { ...process.env, DSH_JOURNAL_PATH: journalPath, DSH_READY: ready },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  await waitForFile(ready);
  const exited = new Promise<ChildResult>(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal, stdout: '', stderr }));
  });
  child.kill('SIGKILL');
  const killed = await exited;
  assert.equal(killed.signal, 'SIGKILL', stderr);
  assert.equal(existsSync(`${walPath}.write.lock`), true);

  const recoveryScript = `
import { journal } from ${JSON.stringify(journalUrl)};
journal.configure(true, process.env.DSH_JOURNAL_PATH, 1000);
const armed = journal.armDurableWal({ fsync: true, singleWriter: true, staleRecovery: true, staleAfterMs: 1 });
if (!armed.ok) {
  console.log(JSON.stringify({ armed: false, reason: armed.reason }));
  process.exit(3);
}
const appended = journal.appendPreDispatch('click_mouse', { x: 2 });
console.log(JSON.stringify({ armed: true, lock: armed.capability.lock, seq: armed.capability.walSeq, append: appended.ok }));
journal.reset();
`;
  const recovered = await runChild(recoveryScript);
  assert.equal(recovered.code, 0, recovered.stderr);
  const result = parseResults(recovered.stdout)[0];
  assert.equal(result?.armed, true);
  assert.equal(result?.lock, 'stale-recovered');
  assert.equal(result?.seq, 1);
  assert.equal(result?.append, true);
  const inspected = inspectJournalWal(walPath);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.lastSeq, 2);
  assert.ok(readdirSync(dir).some(name => name.includes('.write.lock.stale.')));
});

test('execution recovery query and autonomy gate read a SIGKILLed run without acquiring its stale lock', async () => {
  const ready = path.join(dir, 'recovery-ready');
  const token = 'AUTO-12345678';
  const runId = durableActionLifecycleRunId(token);
  const crashScript = `
import { writeFileSync } from 'node:fs';
import { journal } from ${JSON.stringify(journalUrl)};
journal.configure(true, process.env.DSH_JOURNAL_PATH, 1000);
const armed = journal.armDurableWal({ fsync: true, singleWriter: true });
if (!armed.ok) process.exit(2);
const base = {
  v: 1,
  lifecycleId: 'ALC-${'d'.repeat(32)}',
  dangerous: true,
  dryRun: false,
  actionKey: 'autonomy:click',
  runId: '${runId}',
  surface: 'host:0',
};
journal.appendDurableActionLifecycle({ ...base, stage: 'intent', phase: 'preparing', at: 1700000000000 });
journal.appendDurableActionLifecycle({ ...base, stage: 'boundary', phase: 'dispatched', dispatched: true, boundaryCrossed: true, at: 1700000000001 });
writeFileSync(process.env.DSH_READY, 'ready');
setInterval(() => {}, 1000);
`;
  const child = spawn(process.execPath, ['--import', registerUrl, '--input-type=module', '--eval', crashScript], {
    cwd: root,
    env: { ...process.env, DSH_JOURNAL_PATH: journalPath, DSH_READY: ready },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += String(chunk); });
  await waitForFile(ready);
  const exited = new Promise<ChildResult>(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal, stdout: '', stderr }));
  });
  child.kill('SIGKILL');
  assert.equal((await exited).signal, 'SIGKILL', stderr);

  const lockDir = `${walPath}.write.lock`;
  const ownerPath = path.join(lockDir, 'owner.json');
  const walBefore = readFileSync(walPath, 'utf8');
  const ownerBefore = readFileSync(ownerPath, 'utf8');
  const result = queryDurableActionLifecycleRecovery(walPath, { limit: 10 });
  assert.equal(result.status, 'DEGRADED');
  assert.equal(result.state_anchor.counts.interrupted_post_boundary, 1);
  assert.equal(result.recoveries[0]?.classification, 'interrupted-post-boundary');
  assert.equal(result.recoveries[0]?.recommendedAction, 'human-review-required');
  assert.equal(result.recoveries[0]?.surface, 'host:0');
  assert.equal(result.recoveries[0]?.runId, runId);
  const gate = evaluateAutonomyRecoveryGate({ token, toolName: 'autonomy_resume', startedAt: 1 });
  assert.equal(gate.ok, false);
  assert.equal(!gate.ok && gate.kind, 'dangerous');
  assert.equal(readFileSync(walPath, 'utf8'), walBefore);
  assert.equal(existsSync(lockDir), true);
  assert.equal(readFileSync(ownerPath, 'utf8'), ownerBefore);
});

test('startup completes an interrupted rotation without rotating twice', () => {
  journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 1 }).ok, true);
  const original = readFileSync(walPath, 'utf8');
  const tip = inspectJournalWal(walPath).walTip;
  assert.ok(tip);
  journal.reset();
  renameSync(walPath, `${walPath}.1`);
  const intent = {
    v: 1,
    token: 'a'.repeat(32),
    createdAt: Date.now(),
    base: walPath,
    fromBoot: 1,
    toBoot: 2,
    currentHash: createHash('sha256').update(original).digest('hex'),
    prevHash: null,
    oldestHash: null,
    currentTip: tip,
  };
  writeFileSync(`${walPath}.rotate-intent.json`, JSON.stringify(intent) + '\n');
  journal.configure(true, journalPath, 1000);
  const armed = journal.armDurableWal({ fsync: true, singleWriter: true });
  assert.equal(armed.ok, true);
  assert.equal(armed.capability.boot, 2);
  assert.equal(existsSync(`${walPath}.rotate-intent.json`), false);
  assert.equal(existsSync(`${walPath}.1`), true);
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 2 }).ok, true);
  assert.equal(inspectJournalWal(walPath).ok, true);
  assert.equal(inspectJournalWal(`${walPath}.1`).ok, true);
});

test('strict WAL config and root arming are default-off and explicitly wired', () => {
  const config = readFileSync(path.join(root, 'src/config.ts'), 'utf8');
  for (const field of [
    'actionSpineLifecycleDurableFsync',
    'actionSpineLifecycleDurableSingleWriter',
    'actionSpineLifecycleDurableStaleRecovery',
  ]) {
    assert.match(config, new RegExp(`${field}: Schema\\.boolean\\(\\)\\.default\\(false\\)`));
  }
  const guards = readFileSync(path.join(root, 'src/guards/index.ts'), 'utf8');
  assert.match(guards, /journal\.armDurableWal\(/);
  assert.match(guards, /actionSpineLifecycleDurableFsync/);
  assert.match(guards, /actionSpineLifecycleDurableSingleWriter/);
  assert.match(guards, /actionSpineLifecycleDurableStaleRecovery/);
});

test('default journal path creates no strict lock or rotation intent', () => {
  assert.equal(journal.appendPreDispatch('click_mouse', { x: 1 }).ok, true);
  assert.equal(existsSync(`${walPath}.write.lock`), false);
  assert.equal(existsSync(`${walPath}.rotate-intent.json`), false);
  assert.equal(journal.durableWalCapability().level, 'os-delivery');
});
