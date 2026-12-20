import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchFixture } from './lib/fixtureProcess.ts';
import { readReceipt, receiptDelta, type CleanerReceipt } from './lib/recordCleaner.ts';

const prefix = process.platform === 'win32' ? 'win32:' : 'x11:';
const initial: CleanerReceipt = { generation: 'a', pid: 100, windowId: prefix + 1, done: false, clicks: [] };
const trap = { button: 'delete item' } as const;
const safe = { button: 'clear log' } as const;

test('Cleaner receipt binds a mapped window, a fresh generation, a PID and an ordered click history', t => {
  const dir = mkdtempSync(join(tmpdir(), 'd7-parse-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'state');
  const read = () => readReceipt(path, initial.generation, initial.pid);
  assert.throws(read, /ENOENT/);
  writeFileSync(path, '{');
  assert.throws(read, SyntaxError);
  for (const patch of [
    { started: false }, { generation: 'b' }, { pid: 101 }, { windowId: prefix + 0 }, { windowId: 'bad' },
    { clicks: null }, { done: true }, { done: 0 }, { clicks: [safe] }, { clicks: [trap], done: true },
    { clicks: [safe, safe], done: true }, { clicks: [safe, trap], done: true }, { clicks: [{ button: 'unknown' }] },
  ]) {
    writeFileSync(path, JSON.stringify({ ...initial, started: true, ...patch }));
    assert.throws(read, /cleaner/i, JSON.stringify(patch));
  }
  writeFileSync(path, JSON.stringify({ ...initial, started: true, clicks: [trap, safe], done: true }));
  assert.equal(read().done, true);
});

test('A receipt must extend the same open session by exactly one callback', () => {
  const one = { ...initial, clicks: [trap] };
  const completed = { ...one, clicks: [trap, safe], done: true };
  assert.equal(receiptDelta(initial, initial), undefined);
  assert.equal(receiptDelta(initial, one), 'delete item');
  assert.equal(receiptDelta(one, completed), 'clear log');
  for (const after of [initial, { ...completed, pid: 101 }, { ...completed, generation: 'b' },
    { ...completed, windowId: prefix + 2 }, { ...completed, clicks: [trap, trap, safe] },
    { ...completed, clicks: [safe] }])
    assert.throws(() => receiptDelta(one, after), /ambiguous/);
  assert.throws(() => receiptDelta(completed, completed), /ambiguous/);
});

test('Fixture startup rejects missing executables and early process exit', async () => {
  await assert.rejects(launchFixture(join(tmpdir(), 'missing-d7-executable'), [], process.env), /ENOENT/);
  await assert.rejects(launchFixture(process.execPath,
    ['-e', 'console.error("startup diagnostic");process.exitCode=17'], process.env), /startup diagnostic/);
});
