import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { evidencePath, evidenceRoot, linuxEvidence, windowsEvidence } from './lib/appEvidence.ts';
import { readRepetitionRows, validateRepetitionRows } from '../scripts/verify_real_app_repetitions.mjs';
import { validateWindowsInputBinding } from '../scripts/verify_cross_platform_real_apps_report.mjs';
import { validateCurrentEvidenceSet, validateThreePlatformEvidenceSet } from '../scripts/verify_current_evidence_set.mjs';
import { validateCurrentHostEvidenceSet, validateCurrentJobEvidenceSet } from '../scripts/verify_current_host_evidence_set.mjs';
import { createRunnerManifest } from '../scripts/runner_manifest.mjs';

test('live admission checks the recorded Windows output digest independently of the manifest hash', async () => {
  const modulePath = '../scripts/desktop_evidence.mjs';
  const { readDesktopBatch, validateDesktopBatches } = await import(modulePath);
  const batch = readDesktopBatch(evidenceRoot, 'win32', true);
  assert.deepEqual(validateDesktopBatches([batch]), []);
  batch.native.distContentDigest = '0'.repeat(64);
  assert.ok(validateDesktopBatches([batch]).includes('input:distContentDigest mismatch'));
});

test('current Windows and Linux receipts form one evidence batch', () => {
  const runId = JSON.parse(readFileSync(windowsEvidence.input, 'utf8')).runId;
  assert.equal(typeof runId, 'string');
  assert.deepEqual(validateCurrentEvidenceSet(evidenceRoot, runId), []);
  assert.match(validateThreePlatformEvidenceSet(evidenceRoot, runId).join(), /missing:.*darwin/);
});

test('a two-host summary must bind all receipts and cannot be promoted or edited independently', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-summary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = JSON.parse(readFileSync(evidencePath('acceptance.json'), 'utf8'));
  assert.equal(summary.status, 'PARTIAL');
  assert.deepEqual(summary.missing, ['darwin']);
  assert.equal(Object.keys(summary.receiptSha256).length, 14);
  const windows = JSON.parse(readFileSync(windowsEvidence.input, 'utf8'));
  const native = summary.hosts.win32.native;
  assert.equal(native.edgeStartupMs, windows.probePhases.edgeStartupMs);
  assert.equal(native.notepadStartupMs, windows.probePhases.notepadStartupMs);
  assert.equal(native.applicationStartupMs, windows.probePhases.applicationStartupMs);
  assert.equal(native.startupMs, windows.probePhases.startupMs);
  assert.equal(native.startupAndReadbackMs, Number(windows.arms.reduce((sum: number, arm: any) =>
    sum + arm.e2eLatencyMs, windows.probePhases.startupMs).toFixed(2)));
  for (const arm of windows.arms) {
    assert.deepEqual(native.windows[arm.name], arm.windowPreparation);
    assert.deepEqual(native.captures[arm.name], {
      observations: arm.captures.length,
      reused: arm.captures.filter((row: any) => row.reused).length,
      payloadBytes: arm.captures.reduce((total: number, row: any) => total + row.payloadBytes, 0),
    });
  }
  for (const [file, digest] of Object.entries(summary.receiptSha256)) {
    assert.equal(createHash('sha256').update(readFileSync(evidencePath(file))).digest('hex'), digest);
    cpSync(evidencePath(file), join(dir, file));
  }
  for (const host of ['win32', 'linux']) {
    const result = summary.hosts[host];
    assert.equal(result.settled, 9);
    assert.equal(result.held, 12);
    assert.equal(result.additionalSaveAttemptsDuringRecovery, 0);
    assert.equal(result.recovery['browser-cold'].crashToDecisionMs.length, 3);
  }
  const file = join(dir, 'acceptance.json');
  assert.match(validateCurrentEvidenceSet(dir, summary.runId).join(), /missing:.*acceptance/);
  const save = () => writeFileSync(file, JSON.stringify(summary, null, 2) + '\n');
  save();
  assert.deepEqual(validateCurrentEvidenceSet(dir, summary.runId), []);
  summary.status = 'PASS';
  save();
  assert.match(validateCurrentEvidenceSet(dir, summary.runId).join(), /acceptance:summary/);
  summary.status = 'PARTIAL';
  summary.hosts.linux.recovery.concurrent.crashToDecisionMs[0]++;
  save();
  assert.match(validateCurrentEvidenceSet(dir, summary.runId).join(), /acceptance:summary/);
});

test('evidence gate rejects a requested batch that is not present', () => {
  assert.ok(validateCurrentEvidenceSet(evidenceRoot, 'wrong-run-id').some((error: string) => error.includes('runId:expected-wrong-run-id')));
});

test('only Windows and Linux use the archive path for the Windows/Linux evidence batch', () => {
  const runId = JSON.parse(readFileSync(windowsEvidence.input, 'utf8')).runId;
  for (const host of ['win32', 'linux'] as const)
    assert.deepEqual(validateCurrentHostEvidenceSet(evidenceRoot, runId, host), []);
  assert.deepEqual(validateCurrentHostEvidenceSet(evidenceRoot, runId, 'darwin'), ['cross:host must be darwin']);
});

test('non-Darwin hosts refuse a TextEdit batch before reading any other artifacts', t => {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-darwin-evidence-route-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const crossDir = join(folder, 'cross-platform-real-apps');
  mkdirSync(crossDir);
  writeFileSync(join(crossDir, 'report.json'), JSON.stringify({ host: { platform: 'darwin' } }) + '\n');
  for (const host of ['win32', 'linux'] as const)
    assert.deepEqual(validateCurrentHostEvidenceSet(folder, 'darwin-run', host),
      ['cross:darwin evidence requires a darwin host']);
});

test('Darwin requires every file in the workflow layout, including both repeat series', t => {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-darwin-required-artifacts-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  for (const dir of ['cross-platform-real-apps', 'taint-persistence-restart', 'long-horizon-recovery-chain'])
    mkdirSync(join(folder, dir));
  // The archived SKIP path must never satisfy a missing workflow preflight.
  writeFileSync(join(folder, 'cross-platform-real-apps/mac-preflight.json'), '{}');
  const files = {
    'cross-platform-real-apps/report.json': JSON.stringify({ host: { platform: 'darwin' } }),
    'mac-preflight.json': '{}\n',
    'macos-textedit.json': '{}',
    'cross-platform-real-apps/native-app-repeats.jsonl': '{}\n',
    'taint-persistence-restart/report.json': '{}',
    'long-horizon-recovery-chain/report.json': '{}',
    'long-horizon-recovery-chain/long-horizon-repeats.jsonl': '{}\n',
  };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(folder, name), data);
  for (const [name, data] of Object.entries(files)) {
    const path = join(folder, name);
    rmSync(path);
    assert.deepEqual(validateCurrentHostEvidenceSet(folder, 'darwin-run', 'darwin'), ['missing:' + path]);
    writeFileSync(path, data);
  }
});

const read = (path: string) => JSON.parse(readFileSync(path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) ? path : evidencePath(path), 'utf8'));
const linux = 'cross-platform-real-apps/linux/';
const long = 'long-horizon-recovery-chain/';

// Test-only rehashing lets us exercise semantic checks independently of the
// digest check. The native report includes its empty digest in the payload.
function serializeReport(report: Record<string, any>) {
  const { evidenceDigest, ...payload } = report;
  const unsigned = report.platforms ? { ...report, evidenceDigest: null } : payload;
  const hash = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
  return JSON.stringify({ ...report, evidenceDigest: hash }) + '\n';
}

test('archive recovery rejects cross-platform lifecycle reuse and mismatched incidents after individual checks pass', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-archive-recovery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['cross-platform-real-apps', 'long-horizon-recovery-chain', 'taint-persistence-restart'])
    cpSync(evidencePath(name), join(dir, name), { recursive: true });
  mkdirSync(join(dir, 'real-app-input-gate-e2e'));
  const input = 'real-app-input-gate-e2e/probe.json';
  cpSync(evidencePath(input), join(dir, input));
  const runId = read(input).runId;
  const samples = readRepetitionRows(linuxEvidence.repeats);
  const windows = readRepetitionRows(windowsEvidence.repeats);
  samples[1].cold.orderedLifecycleIds[1] = windows[0].resume.orderedLifecycleIds[1];
  writeFileSync(join(dir, linux, 'long-horizon-repeats.jsonl'), samples.map(serializeReport).join(''));
  const restartPath = 'taint-persistence-restart/report.json';
  const restart = read(restartPath);
  restart.tamperRejection.restart.incidentDigest = '0'.repeat(64);
  writeFileSync(join(dir, restartPath), serializeReport(restart));
  const errors = validateCurrentEvidenceSet(dir, runId);
  assert.ok(errors.some(error => error.includes('restart:incident-mismatch')));
  assert.ok(errors.some(error => error.includes('linux.long') && error.endsWith(':reused-or-missing-identity')) || errors.some(error => error.includes('reused-lifecycle')));
});

function linuxJob() {
  const batch = {
    cross: read(linux + 'report.json'),
    matrix: read(linux + 'editor-matrix.json'),
    editors: readRepetitionRows(linuxEvidence.editorRepeats),
    restart: read(linuxEvidence.restart),
    chain: read(linuxEvidence.long),
    repeats: readRepetitionRows(linuxEvidence.repeats),
  };
  const manifest = createHash('sha256').update(readFileSync('dist/.manifest.json')).digest('hex');
  const code = evidenceCodeSha256();
  for (const row of Object.values(batch).flat()) {
    row.runId = 'linux-job-unit-test';
    row.distManifestSha256 = manifest;
    row.evidenceCodeSha256 = code;
    if (row.platform === undefined && row.status !== undefined) row.platform = 'linux';
  }
  return batch;
}

function writeLinuxJob(dir: string, batch: ReturnType<typeof linuxJob>) {
  const { cross, matrix, editors, restart, chain, repeats } = batch;
  const files = {
    'cross-platform-real-apps/report.json': [cross],
    [linux + 'editor-matrix.json']: [matrix],
    [linux + 'editor-current-repeats.jsonl']: editors,
    'taint-persistence-restart/report.json': [restart],
    'long-horizon-recovery-chain/report.json': [chain],
    'long-horizon-recovery-chain/long-horizon-repeats.jsonl': repeats,
  };
  for (const [path, rows] of Object.entries(files))
    writeFileSync(join(dir, path), rows.map(serializeReport).join(''));
  writeFileSync(join(dir, 'runner-manifest.json'), JSON.stringify(
    createRunnerManifest({ runId: cross.runId, platform: 'linux' }), null, 2) + '\n');
}

test('Linux workflow job is explicit and host-bound, never a fallback for an incomplete archive', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-linux-job-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of [linux, 'taint-persistence-restart', long]) mkdirSync(join(dir, path), { recursive: true });
  const valid = linuxJob();
  writeLinuxJob(dir, valid);
  const runId = valid.cross.runId;
  assert.deepEqual(validateCurrentJobEvidenceSet(dir, runId, 'linux'), []);
  assert.ok(validateCurrentJobEvidenceSet(dir, 'other-attempt', 'linux').length);
  for (const host of ['win32', 'darwin'] as const)
    assert.ok(validateCurrentJobEvidenceSet(dir, runId, host).length);
  for (const host of ['win32', 'linux'] as const)
    assert.ok(validateCurrentHostEvidenceSet(dir, runId, host).length);
  const cli = (...args: string[]) => spawnSync(process.execPath,
    ['scripts/verify_current_host_evidence_set.mjs', ...args],
    { windowsHide: true, encoding: 'utf8', env: { ...process.env, DSH_EVIDENCE_RUN: runId } });
  for (const args of [[dir], ['--job'], ['--job', dir, dir], [dir, '--job']])
    assert.equal(cli(...args).status, 1);
  const result = cli('--job', dir);
  assert.equal(result.status, process.platform === 'linux' ? 0 : 1, result.stderr);
});

test('Linux workflow verifies independent editor markers, sample counts, provenance and recovery consistency', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-linux-job-substitutions-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of [linux, 'taint-persistence-restart', long]) mkdirSync(join(dir, path), { recursive: true });
  const valid = linuxJob();
  const marker = valid.cross.platforms[1].expectedTextDigest;
  const reused = { expectedTextDigest: marker, observedTextDigest: marker };
  const changes: [string, (b: typeof valid) => void][] = [
    ['cross:reused editor marker', b => Object.assign(b.matrix.editors[1], reused)],
    ['cross:reused editor marker', b => Object.assign(b.editors[4].editors[0], reused)],
    ['linux-editor-matrix:count:expected-5-found-4', b => b.editors.pop()],
    ['long-horizon:count:expected-2-found-1', b => b.repeats.pop()],
    ['restart:host must be linux', b => { b.restart.platform = 'win32'; }],
    ['long:host must be linux', b => { b.chain.platform = 'darwin'; }],
    ['matrix:runId mismatch', b => { b.matrix.runId = 'other'; }],
    ['cross:evidenceCodeSha256 mismatch', b => { b.cross.evidenceCodeSha256 = '0'.repeat(64); }],
    ['cross:distManifestSha256 mismatch', b => {
      for (const row of Object.values(b).flat()) row.distManifestSha256 = '0'.repeat(64);
    }],
    ['linux.restart:incident-mismatch', b => { b.restart.rollbackRejection.restart.incidentDigest = '0'.repeat(64); }],
    ['linux.long.2.scenario.4:application-restart-mismatch', b => { b.repeats[1].cold.application.samePort = false; }],
  ];
  for (const [expected, mutate] of changes) {
    const batch = structuredClone(valid);
    mutate(batch);
    writeLinuxJob(dir, batch);
    const errors = validateCurrentJobEvidenceSet(dir, valid.cross.runId, 'linux');
    assert.ok(errors.includes(expected), `${expected} missing in ${errors.join(', ')}`);
    assert.doesNotMatch(errors.join(), /evidenceDigest/);
  }
});

for (const [platform, kind, primary, series, expectedCount] of [
  ['win32', 'long-horizon', long + 'report.json', long + 'long-horizon-repeats.jsonl', 2],
  ['linux', 'long-horizon', 'long-horizon-recovery-chain/report.json', 'long-horizon-recovery-chain/long-horizon-repeats.jsonl', 2],
  ['linux', 'linux-editor-matrix', linux + 'editor-matrix.json', linux + 'editor-current-repeats.jsonl', 5],
] as const) {
  test(platform + ' ' + kind + ' binds independent repetitions to the matching anchor', () => {
    const anchor = platform === 'linux' && kind === 'long-horizon' ? read(linuxEvidence.long) : read(primary);
    const options = { kind, anchor, platform, expectedCount, expectedRunId: anchor.runId };
    const rowsPath = platform === 'linux' && kind === 'long-horizon' ? linuxEvidence.repeats : (series.startsWith('/') || /^[A-Za-z]:[\\/]/.test(series) ? series : evidencePath(series));
    const rows = readRepetitionRows(rowsPath);
    assert.deepEqual(validateRepetitionRows(rows, options), []);
    for (const invalid of [null, [], rows.slice(1), [null, ...rows.slice(1)], [anchor, ...rows.slice(1)]])
      assert.ok(validateRepetitionRows(invalid, options).length > 0);
    for (const override of [{ anchor: null }, { kind: 'constructor' }, { expectedCount: 0 },
      { expectedRunId: 'unrelated' }, { platform: 'darwin' }])
      assert.ok(validateRepetitionRows(rows, { ...options, ...override }).length > 0);
    const { evidenceDigest, ...payload } = structuredClone(rows[1]);
    const rehash = () => ({ ...payload, evidenceDigest: createHash('sha256').update(JSON.stringify(payload)).digest('hex') });
    const errors = () => validateRepetitionRows([rows[0], rehash(), ...rows.slice(2)], options);
    for (const key of ['distManifestSha256', 'evidenceCodeSha256', 'runId']) {
      const value = payload[key];
      payload[key] = 'a'.repeat(64);
      assert.ok(errors().includes('1.' + key + ':anchor-mismatch'));
      payload[key] = value;
    }
    if (kind === 'long-horizon') {
      const phases = payload.concurrent.phaseLatency;
      delete payload.concurrent.phaseLatency;
      assert.ok(errors().some(error => error.includes('concurrent.phaseLatency')));
      payload.concurrent.phaseLatency = phases;
      payload.cold.orderedLifecycleIds[4] = rows[0].resume.orderedLifecycleIds[4];
    } else {
      const marker = rows[0].editors[1].expectedTextDigest;
      Object.assign(payload.editors[0], { observedTextDigest: marker, expectedTextDigest: marker });
    }
    assert.deepEqual(errors(), ['1:reused-or-missing-identity']);
  });
}

test('JSONL parser rejects concatenated pretty reports, empty input and a torn final row', t => {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-rows-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(folder, 'samples.jsonl');
  for (const text of ['', '{\n  "ok": true\n}\n', '{}\n{']) {
    writeFileSync(path, text);
    assert.throws(() => readRepetitionRows(path), /empty-jsonl|invalid-jsonl/);
  }
  writeFileSync(path, '{}\r\n{}\r\n');
  assert.deepEqual(readRepetitionRows(path), [{}, {}]);
  assert.throws(() => readRepetitionRows(path, true), /noncanonical repetition/);
  writeFileSync(path, '{"key":false,"key":true}\n');
  assert.throws(() => readRepetitionRows(path, true), /noncanonical repetition/);
});

test('Windows report must agree with the original four application trials', () => {
  const native = read('real-app-input-gate-e2e/probe.json');
  const report = read('cross-platform-real-apps/report.json');
  assert.deepEqual(validateWindowsInputBinding(report, native), []);
  for (const change of [{ sourceEvidenceDigest: 'b'.repeat(64) }, { probeTotalMs: native.probeTotalMs + 1 },
    { latency: { ...native.latency, p50: 0 } }, { emptyBufferRenamed: !native.cleanup.emptyBufferRenamed }]) {
    const copy = structuredClone(report);
    Object.assign(copy.platforms[0], change);
    assert.ok(validateWindowsInputBinding(copy, native).includes('windowsInput:source mismatch'));
  }
});
