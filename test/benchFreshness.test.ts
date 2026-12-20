// Task-created file artifacts must not be proven by stale pre-existing files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const load = (p: string): Promise<any> => import(p);
const benchUrl = (f: string): string => new URL(`../bench/${f}`, import.meta.url).href;
const verifyCore = await load(benchUrl('verifyCore.mjs'));
const tmp = mkdtempSync(path.join(tmpdir(), 'bench-freshness-'));
test.after(() => rmSync(tmp, { recursive: true, force: true }));

const STARTED_AT = '2026-01-01T00:00:00.000Z';
function fileWorld(mtimeMs: number | undefined, text = 'ARTIFACT') {
  return verifyCore.createMockWorld({
    stat: async () => ({ ok: true, exists: true, isFile: true, isDir: false, size: text.length, mtimeMs, raw: `stat mtime=${mtimeMs}` }),
    readFileHead: async () => ({ ok: true, text, raw: `read ${text}` }),
  });
}

test('bench freshness: stale, fresh and missing artifacts have distinct honest outcomes', async () => {
  const stale = await verifyCore.evaluateCheck({ kind: 'fileExists', path: 'x', contains: 'ARTIFACT', modifiedAfter: STARTED_AT }, fileWorld(Date.parse('2025-12-31T23:59:59.000Z')));
  assert.equal(stale.status, 'fail');
  assert.match(stale.raw, /mtime=/);
  const fresh = await verifyCore.evaluateCheck({ kind: 'fileExists', path: 'x', contains: 'ARTIFACT', modifiedAfter: STARTED_AT }, fileWorld(Date.parse('2026-01-01T00:00:01.000Z')));
  assert.equal(fresh.status, 'pass');
  const missingWorld = verifyCore.createMockWorld({ stat: async () => ({ ok: true, exists: false, isFile: false, isDir: false, size: 0, raw: 'ENOENT' }) });
  const missing = await verifyCore.evaluateCheck({ kind: 'fileExists', path: 'x', modifiedAfter: STARTED_AT }, missingWorld);
  assert.equal(missing.status, 'fail');
});

test('bench freshness: missing mtime is a channel error and mode semantics stay unchanged', async () => {
  const noMtime = fileWorld(undefined);
  const error = await verifyCore.evaluateVerify({ checks: [{ kind: 'fileExists', path: 'x', modifiedAfter: STARTED_AT }] }, noMtime);
  assert.equal(error.pass, false);
  assert.equal(error.channelError, true);
  assert.equal(error.checks[0].status, 'error');

  const staleWorld = fileWorld(Date.parse('2025-12-31T23:59:59.000Z'));
  const freshWorld = fileWorld(Date.parse('2026-01-01T00:00:01.000Z'));
  const mixed = verifyCore.createMockWorld({
    stat: async (p: string) => p === 'stale' ? staleWorld.stat(p) : freshWorld.stat(p),
    readFileHead: async (p: string) => p === 'stale' ? staleWorld.readFileHead(p) : freshWorld.readFileHead(p),
  });
  const checks = [
    { kind: 'fileExists', path: 'stale', modifiedAfter: STARTED_AT },
    { kind: 'fileExists', path: 'fresh' },
  ];
  assert.equal((await verifyCore.evaluateVerify({ mode: 'all', checks }, mixed)).pass, false);
  assert.equal((await verifyCore.evaluateVerify({ mode: 'any', checks }, mixed)).pass, true);
});

test('bench freshness: task start binding is recursive, pure and never weakens explicit constraints', () => {
  const original: any = { checks: [{ kind: 'allOf', checks: [
    { kind: 'fileExists', path: 'a', freshAfterTaskStart: true },
    { kind: 'not', check: { kind: 'fileExists', path: 'b', freshAfterTaskStart: true, modifiedAfter: '2026-01-02T00:00:00.000Z' } },
  ] }] };
  const bound = verifyCore.bindTaskStartedAt(original, STARTED_AT);
  assert.equal(original.checks[0].checks[0].modifiedAfter, undefined);
  assert.equal(bound.checks[0].checks[0].modifiedAfter, STARTED_AT);
  assert.equal(bound.checks[0].checks[1].check.modifiedAfter, '2026-01-02T00:00:00.000Z');
  assert.throws(() => verifyCore.bindTaskStartedAt({ checks: [{ kind: 'fileExists', path: 'a', freshAfterTaskStart: true }] }), /taskStartedAt/);
});

test('bench freshness: runVerification binds task start and persists mtime evidence', async () => {
  const artifact = path.join(tmp, 'artifact.txt');
  writeFileSync(artifact, 'ARTIFACT\n', 'utf8');
  utimesSync(artifact, new Date('2025-12-31T23:59:59.000Z'), new Date('2025-12-31T23:59:59.000Z'));
  const reportDir = path.join(tmp, 'report');
  const { result, evidence } = await verifyCore.runVerification({
    taskId: 'freshness/stale',
    verify: { checks: [{ kind: 'fileExists', path: artifact, contains: 'ARTIFACT', freshAfterTaskStart: true }] },
    world: verifyCore.createWindowsWorld(), reportDir, captureScreenshot: false, taskStartedAt: STARTED_AT,
  });
  assert.equal(result.pass, false);
  assert.equal(result.checks[0].spec.modifiedAfter, STARTED_AT);
  assert.match(result.checks[0].raw, /mtime=/);
  assert.ok(evidence.files.every((f: string) => readFileSync(f, 'utf8').length >= 0));
  const saved = JSON.parse(readFileSync(path.join(evidence.evidenceDir, 'verify.json'), 'utf8'));
  assert.equal(saved.checks[0].status, 'fail');
  assert.equal(saved.checks[0].spec.modifiedAfter, STARTED_AT);
});

test('bench freshness: schema rejects malformed or misplaced freshness fields', () => {
  assert.equal(verifyCore.validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x', modifiedAfter: STARTED_AT, freshAfterTaskStart: true }] }).ok, true);
  assert.equal(verifyCore.validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x', modifiedAfter: 'not-a-date' }] }).ok, false);
  assert.equal(verifyCore.validateVerifyBlock({ checks: [{ kind: 'fileExists', path: 'x', freshAfterTaskStart: 'yes' }] }).ok, false);
  assert.equal(verifyCore.validateVerifyBlock({ checks: [{ kind: 'dirExists', path: 'x', modifiedAfter: STARTED_AT }] }).ok, false);
});

test('bench freshness: all drivers pass task start and K3 opts into artifact freshness', () => {
  for (const file of ['drive-desktop.mjs', 'drive-hardened.mjs', 'battery.mjs']) {
    const source = readFileSync(new URL(`../bench/${file}`, import.meta.url), 'utf8');
    assert.match(source, /taskStartedAt:\s*rec\.startedAt/, `${file} must bind E2 checks to task start`);
  }
  const suite = JSON.parse(readFileSync(new URL('../bench/suite-smoke-k3-single.json', import.meta.url), 'utf8'));
  assert.equal(suite.tasks[0].verify.checks[0].freshAfterTaskStart, true);
});
