import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { dispatchEditorInput, parseTextEditReceipt, stopChildrenBounded, textEditAutomationPermission, textEditGate, textEditScript } from '../bench/nativeEditorGates.mjs';
import { readCrossPlatformRealAppsReport as read, validateCrossPlatformRealAppsReport as validate } from '../scripts/verify_cross_platform_real_apps_report.mjs';
import { mergeCrossPlatformRealAppsReports as merge } from '../scripts/merge_cross_platform_real_apps_reports.mjs';
import { readTaintPersistenceRestartReport as restart, validateTaintPersistenceRestartReport as checkRestart } from '../scripts/verify_taint_persistence_restart_report.mjs';
import { readLongHorizonRecoveryChainReport as chain, validateLongHorizonRecoveryChainReport as checkChain } from '../scripts/verify_long_horizon_recovery_chain_report.mjs';
import { readRealAppInputGateReport } from '../scripts/verify_real_app_input_gate_report.mjs';
import { readLinuxNativeEditorMatrixReport, validateLinuxNativeEditorMatrixReport } from '../scripts/verify_linux_native_editor_matrix_report.mjs';
import { validateCurrentHostEvidenceSet } from '../scripts/verify_current_host_evidence_set.mjs';
import { readRepetitionRows } from '../scripts/verify_real_app_repetitions.mjs';
import { validateMacTextEditReport } from '../scripts/verify_macos_textedit_report.mjs';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { createRunnerManifest } from '../scripts/runner_manifest.mjs';
import { collectMacPreflight } from '../bench/probe-macos-preflight.mjs';
import { evidenceRoot, linuxEvidence, windowsEvidence } from './lib/appEvidence.ts';

const textEdit = '/System/Applications/TextEdit.app';
const marker = 'DSH-MAC-TEXTEDIT-' + '1a'.repeat(16);
const textEditReceipt = (nonce: string, counts: string) =>
  `created|${nonce}|${counts}|window-closed|1100|800|600|700`;
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
function seal(report: any) {
  report.evidenceDigest = hash({ ...report, evidenceDigest: null });
  return report;
}

// Standalone receipts omit the digest entirely when computing it.
function sealReceipt(report: any) {
  const { evidenceDigest, ...payload } = report;
  report.evidenceDigest = hash(payload);
  return report;
}

function simulatedMac(source: any) {
  const { evidenceDigest, ...payload } = source;
  payload.platform = 'darwin';
  if (payload.resume) {
    // Every simulated action needs a distinct identity across all three hosts.
    for (const scenario of [payload.resume, ...payload.controls, payload.cold, payload.concurrent, payload.browserCold])
      scenario.orderedLifecycleIds = scenario.orderedLifecycleIds.map((id: string) => 'ALC-' + hash(['darwin', id]).slice(0, 32));
  }
  return sealReceipt(payload);
}

function simulatedPreflight(runId: string, browser = false) {
  const report: any = collectMacPreflight({ platform: 'darwin', exists: path => browser || !/Chrome|Chromium/.test(path),
    run: () => ({ status: 0, stdout: 'TextEdit\n' }), uid: 501, consoleOwner: '501' });
  report.runId = runId;
  assert.equal(report.appDigest, createHash('sha256').update(textEdit).digest('hex'));
  return report;
}

const preflightBytes = (preflight: unknown) => JSON.stringify(preflight, null, 2) + '\n';

function simulatedTextEdit(preflight: any, nonce = marker, elapsed = 4) {
  const gate = parseTextEditReceipt(textEditReceipt(nonce, '2|3|2'), nonce, textEdit, elapsed);
  assert.equal(gate.status, 'PASS');
  const { runId, distManifestSha256, evidenceCodeSha256, macPreflightCodeSha256 } = preflight;
  const receipt = sealReceipt({
    schema: 1, runId, platform: 'darwin', scope: 'real macOS TextEdit application input and readback gate',
    distManifestSha256, evidenceCodeSha256, macPreflightCodeSha256,
    sourcePreflightDigest: createHash('sha256').update(preflightBytes(preflight)).digest('hex'),
    ...structuredClone(gate),
    boundary: { realTextEdit: true, userProfileTouched: false, unsavedDocumentOnly: true, windowSetRestored: true },
  });
  return {
    platform: 'darwin', capabilities: { gui: true, textEditor: textEdit,
      browser: preflight.checks.browser ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null },
    ...gate, macPreflight: structuredClone(preflight),
    textEditReceipt: receipt, textEditEvidenceDigest: receipt.evidenceDigest,
  };
}

// Fake macOS input is confined to unit tests and a temporary CLI directory.
function fixtures() {
  const windows = read(windowsEvidence.cross);
  const gedit = read(linuxEvidence.cross);
  const linuxNativeMatrix = readLinuxNativeEditorMatrixReport(linuxEvidence.matrix);
  const mac = read(linuxEvidence.cross);
  mac.host.platform = 'darwin';
  mac.platforms[1] = windows.platforms[1];
  const durability: Record<string, { restart: any; longHorizon: any }> = {
    win32: { restart: restart(windowsEvidence.restart), longHorizon: chain(windowsEvidence.long) },
    linux: { restart: restart(linuxEvidence.restart), longHorizon: chain(linuxEvidence.long) },
    darwin: { restart: simulatedMac(restart(windowsEvidence.restart)), longHorizon: simulatedMac(chain(windowsEvidence.long)) },
  };
  const currentEvidenceCode = evidenceCodeSha256();
  for (const report of [windows, gedit, mac, ...Object.values(durability).flatMap(pair => [pair.restart, pair.longHorizon])])
    report.evidenceCodeSha256 = currentEvidenceCode;
  const preflight = simulatedPreflight(mac.runId);
  preflight.distManifestSha256 = mac.distManifestSha256;
  mac.platforms[2] = simulatedTextEdit(preflight);
  linuxNativeMatrix.runId = mac.runId;
  linuxNativeMatrix.distManifestSha256 = mac.distManifestSha256;
  linuxNativeMatrix.evidenceCodeSha256 = currentEvidenceCode;
  seal(windows);
  seal(gedit);
  for (const report of Object.values(durability).flatMap(pair => [pair.restart, pair.longHorizon])) sealReceipt(report);
  return { apps: [windows, gedit, seal(mac)], durability, preflight,
    textEdit: structuredClone(mac.platforms[2].textEditReceipt), linuxNativeMatrix: sealReceipt(linuxNativeMatrix) };
}

// Synthetic receipts are written only under a per-test temporary directory.
function darwinBatch(runId = 'darwin-unit-test') {
  const { apps, durability } = fixtures();
  const cross = apps[2];
  const { restart, longHorizon: long } = durability.darwin;
  const repeats = readRepetitionRows(windowsEvidence.repeats).map(simulatedMac);
  const preflight = simulatedPreflight(runId);
  for (const receipt of [cross, restart, long, ...repeats])
    Object.assign(receipt, { runId, evidenceCodeSha256: preflight.evidenceCodeSha256, distManifestSha256: preflight.distManifestSha256 });
  cross.platforms[2] = simulatedTextEdit(preflight);
  const nativeRepeats = ['2b', '3c'].map(byte => {
    const row = structuredClone(cross);
    row.platforms[2] = simulatedTextEdit(preflight, 'DSH-MAC-TEXTEDIT-' + byte.repeat(16), 5);
    return row;
  });
  return { cross, preflight, textEdit: structuredClone(cross.platforms[2].textEditReceipt), restart, long, nativeRepeats, repeats };
}

function writeDarwinBatch(folder: string, batch: ReturnType<typeof darwinBatch>) {
  const { cross, preflight, textEdit, restart, long, nativeRepeats, repeats } = batch;
  for (const dir of ['cross-platform-real-apps', 'taint-persistence-restart', 'long-horizon-recovery-chain'])
    mkdirSync(join(folder, dir), { recursive: true });
  const save = (path: string, ...rows: unknown[]) =>
    writeFileSync(join(folder, path), rows.map(row => JSON.stringify(row) + '\n').join(''));
  writeFileSync(join(folder, 'mac-preflight.json'), preflightBytes(preflight));
  save('macos-textedit.json', textEdit);
  save('cross-platform-real-apps/report.json', seal(cross));
  save('cross-platform-real-apps/native-app-repeats.jsonl', ...nativeRepeats.map(seal));
  save('taint-persistence-restart/report.json', sealReceipt(restart));
  save('long-horizon-recovery-chain/report.json', sealReceipt(long));
  save('long-horizon-recovery-chain/long-horizon-repeats.jsonl', ...repeats.map(sealReceipt));
  writeFileSync(join(folder, 'runner-manifest.json'), JSON.stringify(
    createRunnerManifest({ runId: preflight.runId, platform: 'darwin' }), null, 2) + '\n');
}

test('Darwin workflow gate validates the complete simulated batch and rejects rehashed substitutions', t => {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-darwin-simulation-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  const valid = darwinBatch();
  const check = (runId = valid.cross.runId) => validateCurrentHostEvidenceSet(folder, runId, 'darwin');
  writeDarwinBatch(folder, valid);
  assert.deepEqual(check(), []);
  assert.match(check('wrong-attempt').join(), /runId:expected-wrong-attempt/);
  const substitutions: [string, (batch: typeof valid) => void][] = [
    ['restart:host must be darwin', b => { b.restart.platform = 'win32'; }],
    ['long:host must be darwin', b => { b.long.platform = 'linux'; }],
    ['restart:evidenceCodeSha256 mismatch', b => { b.restart.evidenceCodeSha256 = hash('other source'); }],
    ['restart:runId mismatch', b => { b.restart.runId = 'other-attempt'; }],
    ['preflight:differs from cross-platform receipt', b => { b.preflight = simulatedPreflight(b.cross.runId, true); }],
    ['textedit:differs from cross-platform receipt', b => { b.textEdit = b.nativeRepeats[0].platforms[2].textEditReceipt; }],
    ['native-app:0:preflight-mismatch', b => {
      const changed = simulatedPreflight(b.cross.runId, true);
      b.nativeRepeats[0].platforms[2] = simulatedTextEdit(changed, 'DSH-MAC-TEXTEDIT-' + '2b'.repeat(16));
    }],
    ['native-app:0:reused-or-missing-identity', b => {
      // A different elapsed time changes the digest but cannot excuse replaying the marker.
      b.nativeRepeats[0].platforms[2] = simulatedTextEdit(b.preflight, marker, 8);
    }],
    ['native-app:1:reused-or-missing-identity', b => { b.nativeRepeats[1] = b.cross; }],
    ['long-horizon:count:expected-2-found-1', b => { b.repeats.pop(); }],
    ['long-horizon:0:host-or-status', b => { b.repeats[0].platform = 'win32'; }],
    ['long-horizon:1:reused-or-missing-identity', b => { b.repeats[1] = b.long; }],
    ['darwin.restart:incident-mismatch', b => { b.restart.rollbackRejection.restart.incidentDigest = hash('other'); }],
    ['cross:distManifestSha256 mismatch', b => {
      // Even a consistent substitution across all receipts must fail the live build check.
      b.preflight.distManifestSha256 = hash('other build');
      for (const row of [b.cross, ...b.nativeRepeats, b.restart, b.long, ...b.repeats])
        row.distManifestSha256 = b.preflight.distManifestSha256;
      for (const row of [b.cross, ...b.nativeRepeats]) {
        const item = row.platforms[2];
        item.macPreflight = structuredClone(b.preflight);
        item.textEditReceipt.distManifestSha256 = b.preflight.distManifestSha256;
        item.textEditReceipt.sourcePreflightDigest = createHash('sha256').update(preflightBytes(b.preflight)).digest('hex');
        item.textEditEvidenceDigest = sealReceipt(item.textEditReceipt).evidenceDigest;
      }
      b.textEdit = structuredClone(b.cross.platforms[2].textEditReceipt);
    }],
  ];
  for (const [expected, mutate] of substitutions) {
    const batch = structuredClone(valid);
    mutate(batch);
    writeDarwinBatch(folder, batch);
    const errors = check();
    assert.ok(errors.includes(expected), `${expected} missing in ${errors.join(', ')}`);
    assert.doesNotMatch(errors.join(), /evidenceDigest/);
  }
});

test('a simulated three-host job survives publication and refuses altered preflight bytes, reused actions and replacement', t => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-simulated-three-host-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [win, linux, mac, archive] = ['win32', 'linux', 'darwin', 'archive'].map(name => join(root, name));
  const runId = read(windowsEvidence.cross).runId;
  const cli = (script: string, ...args: string[]) => spawnSync(process.execPath, ['scripts/' + script + '.mjs', ...args], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, DSH_EVIDENCE_RUN: runId },
  });
  const copy = (src: string, host: string, relative: string) => {
    const target = join(host, relative);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(src, target);
  };
  for (const [host, source] of [[win, windowsEvidence], [linux, linuxEvidence]] as const) {
    copy(source.cross, host, 'cross-platform-real-apps/report.json');
    copy(source.restart, host, 'taint-persistence-restart/report.json');
    copy(source.long, host, 'long-horizon-recovery-chain/report.json');
    copy(source.repeats, host, 'long-horizon-recovery-chain/long-horizon-repeats.jsonl');
  }
  copy(join(evidenceRoot, 'win32', 'runner-manifest.json'), win, 'runner-manifest.json');
  copy(join(evidenceRoot, 'linux', 'runner-manifest.json'), linux, 'runner-manifest.json');
  copy(windowsEvidence.input, win, 'windows-input-gate/probe.json');
  copy(linuxEvidence.matrix, linux, 'cross-platform-real-apps/linux/editor-matrix.json');
  copy(linuxEvidence.editorRepeats, linux, 'cross-platform-real-apps/linux/editor-current-repeats.jsonl');
  const batch = darwinBatch(runId);
  writeDarwinBatch(mac, batch);
  const verifyJobs = () => cli('verify_current_host_evidence_set', '--triple', win, linux, mac);
  const publish = () => cli('publish_desktop_evidence', '--three', win, linux, mac, archive);
  const verifyArchive = () => cli('verify_current_evidence_set', '--three', archive);
  const jobs = verifyJobs();
  assert.equal(jobs.status, 0, jobs.stderr);
  const published = publish();
  assert.equal(published.status, 0, published.stderr);
  const archived = verifyArchive();
  assert.equal(archived.status, 0, archived.stderr);
  const summary = JSON.parse(readFileSync(join(archive, 'acceptance.json'), 'utf8'));
  assert.equal(summary.status, 'PASS');
  assert.deepEqual(summary.missing, []);
  assert.equal(summary.hosts.darwin.native.textEditMs.length, 3);
  assert.equal(summary.hosts.darwin.recovery.concurrent.decision, 'hold');
  assert.equal(summary.hosts.darwin.recovery.cold.decision, 'settled');
  assert.equal(existsSync(join(archive, 'cross-platform-real-apps/mac-preflight.json')), false);
  const file = join(archive, 'darwin/mac-preflight.json');
  assert.deepEqual(readFileSync(file), readFileSync(join(mac, 'mac-preflight.json')));
  assert.match(publish().stderr, /refusing to replace/);
  writeFileSync(file, JSON.stringify(batch.preflight) + '\n');
  const altered = verifyArchive();
  assert.equal(altered.status, 1);
  assert.match(altered.stderr, /preflight/i);
  batch.long.resume.orderedLifecycleIds[0] = chain(windowsEvidence.long).resume.orderedLifecycleIds[0];
  writeDarwinBatch(mac, batch);
  const replayed = verifyJobs();
  assert.equal(replayed.status, 1);
  assert.match(replayed.stderr, /darwin\.long.*reused-lifecycle/);
});

test('verified host receipts include the Windows source and all private X11 repetitions', () => {
  const report = read(windowsEvidence.cross);
  assert.deepEqual(validate(report), [], JSON.stringify({ host: report.host, length: report.platforms?.length, digest: report.evidenceDigest }));
  assert.equal(report.platforms[0].sourceEvidenceDigest, readRealAppInputGateReport(windowsEvidence.input).evidenceDigest);
  const samples = readRepetitionRows(linuxEvidence.editorRepeats);
  assert.equal(samples.length, 5);
  for (const sample of samples) assert.deepEqual(validateLinuxNativeEditorMatrixReport(sample), []);
  assert.deepEqual(checkRestart(restart(linuxEvidence.restart)), []);
  const linuxReport: any = read(linuxEvidence.cross);
  for (const key of ['groundingMs', 'dispatchMs', 'verificationMs', 'totalMs'])
    assert.ok(Number.isFinite(linuxReport.platforms[1].phaseLatency?.[key]));
  assert.deepEqual(checkChain(chain(linuxEvidence.long)), []);
});

test('TextEdit receipt requires restored windows and elapsed times including host overhead', () => {
  const report = fixtures().apps[2];
  assert.deepEqual(validate(report), []);
  for (const change of [
    (item: any) => { delete item.checks.windowIdentityVerified; },
    (item: any) => { delete item.checks.windowSetRestored; },
    (item: any) => { delete item.phaseLatency; },
    (item: any) => { item.phaseLatency.hostOverheadMs = -1; },
    (item: any) => { item.phaseLatency.cleanupMs = 0; },
    (item: any) => { item.phaseLatency.dispatchMs += 1; },
    (item: any) => { item.latencyMs += 1; },
  ]) {
    const copy = structuredClone(report);
    change(copy.platforms[2]);
    assert.match(validate(seal(copy)).join(), /darwin\.(cleanup|phaseLatency|textEdit)/);
  }
});

test('independent TextEdit receipt rejects mismatched readback, cleanup, timing and extraneous data even if rehashed', () => {
  const { textEdit: receipt, preflight } = fixtures();
  const options = { expectedRunId: preflight.runId, preflight };
  assert.deepEqual(validateMacTextEditReport(receipt, options), []);
  assert.equal(JSON.stringify(receipt).includes(marker), false);
  for (const change of [
    (r: any) => { r.expectedTextDigest = hash('different'); },
    (r: any) => { r.documentCountBefore = r.documentCountAfter = -1; r.documentCountDuring = 0; },
    (r: any) => { r.checks.windowSetRestored = false; },
    (r: any) => { r.phaseLatency.cleanupMs = 0; r.phaseLatency.hostOverheadMs += 0.7; },
    (r: any) => { r.phaseLatency.hostOverheadMs += 1; },
    (r: any) => { r.boundary.userProfileTouched = true; },
    (r: any) => { r.sourcePreflightDigest = hash('different preflight'); },
    (r: any) => { r.appDigest = createHash('sha256').update('/Applications/TextEdit.app').digest('hex'); },
    (r: any) => { r.rawText = marker; },
    (r: any) => { r.reason = 'non-darwin-host'; },
    (r: any) => { r.runId = 'other'; },
  ]) {
    const copy = structuredClone(receipt);
    change(copy);
    const errors = validateMacTextEditReport(sealReceipt(copy), options);
    assert.ok(errors.length, 'accepted substitution: ' + change);
    assert.doesNotMatch(errors.join(), /evidenceDigest/);
  }
});

test('Darwin host and merged reports cannot substitute a different valid TextEdit sample', () => {
  const { apps, durability, preflight, textEdit: receipt, linuxNativeMatrix } = fixtures();
  const alternate = simulatedTextEdit(preflight, 'DSH-MAC-TEXTEDIT-' + '4d'.repeat(16)).textEditReceipt;
  assert.deepEqual(validateMacTextEditReport(alternate, { expectedRunId: preflight.runId, preflight }), []);
  assert.throws(() => merge(apps, durability, preflight, linuxNativeMatrix, undefined), /TextEdit/i);
  assert.throws(() => merge(apps, durability, preflight, linuxNativeMatrix, alternate), /TextEdit/i);
  const merged = merge(apps, durability, preflight, linuxNativeMatrix, receipt);
  for (const original of [apps[2], merged]) {
    const copy = structuredClone(original);
    const item = copy.platforms[2];
    delete item.textEditReceipt;
    assert.match(validate(seal(copy)).join(), /textEdit/i);
    // The receipt and pointer agree with one another but the projected readback is still the old one.
    item.textEditReceipt = alternate;
    item.textEditEvidenceDigest = alternate.evidenceDigest;
    assert.match(validate(seal(copy)).join(), /textEdit/i);
  }
});

test('TextEdit on other systems emits one non-passing receipt and never overwrites it',
  { skip: process.platform === 'darwin' }, t => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-textedit-skip-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'macos-textedit.json');
    const invoke = () => spawnSync(process.execPath, ['bench/probe-macos-textedit.mjs', path],
      { encoding: 'utf8', windowsHide: true });
    const result = invoke();
    assert.equal(result.status, 1);
    const original = readFileSync(path, 'utf8');
    const report = JSON.parse(original);
    assert.deepEqual(validateMacTextEditReport(report), []);
    assert.equal(report.status, 'SKIP');
    assert.equal(report.reason, 'non-darwin-host');
    assert.equal(report.boundary.realTextEdit, false);
    assert.match(invoke().stderr, /refusing to replace/);
    assert.equal(readFileSync(path, 'utf8'), original);
  });

test('TextEdit only writes on creation and refuses to close after loss of ownership', () => {
  assert.equal(textEditGate(textEdit, false).status, 'SKIP');
  assert.match(textEditScript, /tell application id "com\.apple\.TextEdit"/);
  assert.match(textEditScript, /path to application id "com\.apple\.TextEdit"/);
  assert.match(textEditScript, /TextEdit identity changed/);
  assert.match(textEditScript, /make new document with properties \{text:probeMarker\}/);
  assert.doesNotMatch(textEditScript, /set text of|front document|document 1/i);
  assert.doesNotMatch(textEditScript, /on error|candidateIDs|idsNow/);
  assert.equal(textEditScript.match(/\bclose document\b/g)?.length, 1);
  const [beforeClose, afterClose] = textEditScript.split('close document of window id probeWindowID saving no');
  assert.match(beforeClose, /idsBefore does not contain candidateID/);
  assert.match(beforeClose, /get document of window id probeWindowID/);
  assert.match(beforeClose, /text of document of window id probeWindowID/);
  assert.match(beforeClose, /if \(get path of document of window id probeWindowID\) is not missing value then error/);
  assert.match(beforeClose, /if \(id of observedValue\) is not \(id of probeMarker\) then error/);
  assert.match(afterClose, /idsAfter contains probeWindowID/);
  assert.match(afterClose, /idsAfter does not contain/);
  assert.match(afterClose, /if documentCountAfter is not documentCountBefore then error/);
  assert.match(beforeClose, /if documentCountDuring is not \(documentCountBefore \+ 1\) then error/);
  assert.match(beforeClose, /considering case\nif observedValue is not probeMarker then error/);
  assert.match(beforeClose, /editorIdentityVerified/);
  assert.match(beforeClose, /make new document with properties/);
  assert.match(textEditScript, /tell application id "com\.apple\.TextEdit"/);
  assert.equal(typeof textEditAutomationPermission, 'function');
});

test('TextEdit requires creation, an exact nonce, one additional document and restored count', () => {
  const parse = (line: string) => parseTextEditReceipt(line, marker, textEdit, 5);
  const receipt = textEditReceipt(marker, '0|1|0');
  const result = parse(receipt + '\n');
  assert.equal(result.status, 'PASS');
  assert.equal((result as any).checks.automationPermissionVerified, true);
  assert.equal((result as any).checks.windowIdentityVerified, true);
  assert.equal((result as any).checks.windowSetRestored, true);
  assert.deepEqual(result.phaseLatency, { groundingMs: 1.1, dispatchMs: 0.8, verificationMs: 0.6,
    cleanupMs: 0.7, totalMs: 5, scope: 'textedit-process-through-close',
    definition: 'TextEdit process startup through verified close', hostOverheadMs: 1.8 });
  assert.equal(JSON.stringify(result).includes(marker), false);
  for (const value of [
    `0|${marker}|0|0|closed`, receipt.replace('created', 'existing'),
    receipt.replace(marker, marker.toUpperCase()), receipt.replace(marker, marker.slice(0, -1)),
    receipt.replace('closed', 'open'), receipt + '|extra', receipt + '\n\n',
    `created|${marker}|0|1|0|closed`, receipt.replace('|1100|', '|4000|'),
    ...['0', '0800', '0.8', '1e3', '', 'NaN', '-1'].map(s => receipt.replace('|800|', '|' + s + '|')),
    ...['0|0|0', '2|4|2', '1|2|0', '||', '0|01|0', '-1|0|-1',
      '9007199254740991|9007199254740992|9007199254740991'].map(s => receipt.replace('0|1|0', s)),
  ]) assert.equal(parse(value).status, 'FAIL');
  for (const elapsed of [0, -1, 3, NaN, Infinity, 30001])
    assert.equal(parseTextEditReceipt(receipt, marker, textEdit, elapsed).status, 'FAIL');
  assert.equal(parseTextEditReceipt(receipt, marker, '/tmp/TextEdit.app', 5).status, 'FAIL');
});

// Exercise the same final admission and send path as the native editor probe,
// with deterministic focus transitions and a monotonic clock, never a keyboard.
function editorDispatchFixture() {
  const target = { child: { pid: 12 }, id: '84', name: 'probe.txt' };
  const trace: string[][] = [];
  const control = { active: '84', focused: '84', elapsed: 0, focusCost: 1, inputCost: 1, loseAck: false };
  const x = (...args: string[]) => {
    trace.push(args);
    if (args[0] === 'getwindowpid') return '12\nprobe.txt - editor\n' + control.active;
    if (args[0] === 'getwindowfocus') {
      control.elapsed += control.focusCost;
      return control.focused;
    }
    control.elapsed += control.inputCost;
    return control.loseAck ? null : '';
  };
  return { control, trace, send: (action: Parameters<typeof dispatchEditorInput>[3]) =>
    dispatchEditorInput(target, x, () => false, action, 10, () => control.elapsed) };
}

test('Linux editor denial control never types, even if focus unexpectedly returns to the target', () => {
  for (const [active, focused] of [['85', '85'], ['84', '84'], ['85', '84']]) {
    const { control, trace, send } = editorDispatchFixture();
    Object.assign(control, { active, focused });
    if (active === '84') assert.throws(() => send('deny'), /focus-denial-failed/);
    else assert.deepEqual(send('deny'), { sent: false, active: active === focused ? active : null });
    assert.deepEqual(trace.map(args => args[0]), ['getwindowpid', 'getwindowfocus']);
  }
});

test('Linux editor proof admits a single zero-delay command and refuses malformed marker text', () => {
  const nonce = 'dsh' + '7b'.repeat(16);
  for (const [action, cmd, arg] of [[{ marker: nonce }, 'type', nonce], ['save', 'key', 'ctrl+s'],
    ['close', 'key', 'ctrl+q']] as const) {
    const { send, trace } = editorDispatchFixture();
    assert.deepEqual(send(action), { sent: true, active: '84', startedAt: 1 });
    assert.deepEqual(trace, [['getwindowpid', '84', 'getwindowname', '84', 'getactivewindow'],
      ['getwindowfocus'], [cmd, '--delay', '0', arg]]);
  }
  const { send, trace } = editorDispatchFixture();
  assert.throws(() => send({ marker: 'wrong' }), /editor-invalid-command/);
  assert.equal(trace.length, 2);
});

test('Linux editor deadline covers focus proof and reports late or missing dispatch acknowledgments as uncertain', () => {
  for (const action of [{ marker: 'dsh' + '7b'.repeat(16) }, 'save', 'close'] as const) {
    const { send, control, trace } = editorDispatchFixture();
    control.focusCost = 10;
    assert.throws(() => send(action), /editor-session-expired/);
    assert.equal(trace.length, 2, 'no dispatch after an expired focus proof');
    assert.throws(() => send(action), /editor-session-expired/);
    assert.equal(trace.length, 2, 'no observation begun after expiry');
    for (const settings of [{ inputCost: 9 }, { loseAck: true }]) {
      const attempt = editorDispatchFixture();
      Object.assign(attempt.control, settings);
      assert.throws(() => attempt.send(action), /editor-dispatch-uncertain/);
      assert.equal(attempt.trace.length, 3, 'never replayed');
    }
  }
});

test('Linux editor cleanup escalates an unresponsive child exactly once', async () => {
  const signals: string[] = [];
  const child: { exitCode: number | null; signalCode: string | null; kill: (signal: string) => boolean } = {
    exitCode: null,
    signalCode: null,
    kill(signal) {
      signals.push(signal);
      if (signal === 'SIGKILL') this.signalCode = signal;
      return true;
    },
  };
  const stopped = (item: typeof child) => item.exitCode !== null || item.signalCode !== null;
  assert.equal(await stopChildrenBounded([child], stopped, 2), true);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
});

test('Linux cleanup waits for the owned handle to exit, retires listeners and skips an exited child', async () => {
  const signals: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    exitCode: null as number | null, signalCode: null,
    kill(signal: string) {
      signals.push(signal);
      queueMicrotask(() => {
        child.exitCode = 0;
        child.emit('exit', 0, null);
      });
      return true;
    },
  });
  const stopped = (item: typeof child) => item.exitCode !== null || item.signalCode !== null;
  assert.equal(await stopChildrenBounded([child], stopped), true);
  assert.equal(child.listenerCount('exit'), 0);
  assert.equal(await stopChildrenBounded([child], stopped), true);
  assert.deepEqual(signals, ['SIGTERM']);
});

test('editor and browser cleanup require an observed exit status before retiring the profile', async () => {
  const signals: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    exitCode: null, signalCode: null,
    kill(signal: string) {
      signals.push(signal);
      // The notification wakes the waiter but authoritative state still
      // indicates a live process. A successful kill request is insufficient.
      queueMicrotask(() => { child.emit('exit'); });
      return true;
    },
  });
  const stopped = (item: typeof child) => item.exitCode !== null || item.signalCode !== null;
  assert.equal(await stopChildrenBounded([child], stopped), false);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(child.listenerCount('exit'), 0);
});

test('matrix rejects inconsistent status, digest, non-host execution and invalid host', () => {
  for (const mutate of [
    (r: any) => { r.status = 'SKIP'; }, (r: any) => { r.platforms[1].status = 'PASS'; },
    (r: any) => { r.platforms[1].inputGateExecuted = true; }, (r: any) => { r.host.platform = 'unknown'; },
    (r: any) => { r.platforms[0] = null; }, (r: any) => { r.platforms[0].sourceEvidenceDigest = ''; },
  ]) {
    const r = read(windowsEvidence.cross);
    mutate(r);
    assert.ok(validate(seal(r)).length);
  }
  const r = read(windowsEvidence.cross);
  r.scope += 'changed';
  assert.match(validate(r).join(), /evidenceDigest/);
});

test('matrix rejects a native PASS backed by a blocked weak environment', () => {
  const report = read(windowsEvidence.cross);
  report.platforms[0].environment = {
    schema: 1, status: 'BLOCKED', required: ['graphicalSession'], missing: ['graphicalSession'],
    degradations: [], facts: { graphicalSession: false },
  };
  assert.match(validate(seal(report)).join(), /environment/);
});

test('recomputed digests do not excuse missing native controls or changed readback', () => {
  const { apps } = fixtures();
  for (const [i, change] of [
    [1, { checks: {} }], [1, { observedTextDigest: '0'.repeat(64) }], [1, { cleanup: {} }],
    [2, { documentCountAfter: 3 }], [2, { unsavedDocumentClosed: false }], [2, { documentCountDuring: 2 }],
    [2, { checks: { ...apps[2].platforms[2].checks, markerVerifiedBeforeClose: undefined } }],
    [2, { checks: { ...apps[2].platforms[2].checks, markerWrittenAtCreation: undefined } }],
    [2, { appDigest: hash('different editor') }], [2, { capabilities: { gui: false, textEditor: textEdit } }],
  ] as const) {
    const source = structuredClone(apps[i]);
    Object.assign(source.platforms[i], change);
    assert.ok(validate(seal(source)).length);
  }
});

test('diagnostic browser PASS never substitutes for an editor in the merge', () => {
  const { apps, durability, preflight, textEdit, linuxNativeMatrix } = fixtures();
  const host = apps[1];
  host.platforms[1] = {
    platform: 'linux', status: 'PASS', inputGateExecuted: true, nativeUnavailable: 'missing-gedit',
    mode: 'native-browser-cdp-input-oracle', latency: { inputMs: 5, scope: 'browser-fixture-to-readback', definition: 'isolated page creation through independent DOM readback' },
    phaseLatency: { groundingMs: 1, dispatchMs: 2, verificationMs: 2, totalMs: 5, scope: 'browser-fixture-to-readback', definition: 'isolated page creation through independent DOM readback' }, browserDigest: hash('browser'),
    pageTitleDigest: hash('title'), expectedTextDigest: hash('x'), observedTextDigest: hash('x'),
    inputGateArms: { focusRequested: true, cdpInputDispatched: true, independentPageEvent: true, domReadback: true },
  };
  assert.deepEqual(validate(seal(host)), []);
  assert.throws(() => merge(apps, durability, preflight, linuxNativeMatrix, textEdit), /linux.mode/);
  for (const mutate of [
    (item: any) => { delete item.phaseLatency; },
    (item: any) => { item.phaseLatency.groundingMs -= 0.5; },
    (item: any) => { item.latency.inputMs++; },
  ]) {
    const copy = structuredClone(host);
    mutate(copy.platforms[1]);
    assert.match(validate(seal(copy)).join(), /linux.phaseLatency/);
  }
});

test('merge is independent of order and binds native provenance and durability', () => {
  const { apps, durability, preflight, textEdit, linuxNativeMatrix } = fixtures();
  const result = merge(apps, durability, preflight, linuxNativeMatrix, textEdit);
  assert.deepEqual(validate(result), []);
  assert.deepEqual(merge([...apps].reverse(), durability, preflight, linuxNativeMatrix, textEdit), result);
  assert.throws(() => merge([apps[0], apps[0], apps[2]], durability, preflight, linuxNativeMatrix, textEdit), /duplicate/);
  assert.throws(() => merge(apps, {}, preflight, linuxNativeMatrix, textEdit), /missing/);
  result.sourceReports[0].evidenceDigest = hash('wrong');
  assert.match(validate(seal(result)).join(), /provenance/);
  durability.linux.restart.rollbackRejection.walUnchanged = false;
  assert.throws(() => merge(apps, durability, preflight, linuxNativeMatrix, textEdit), /rollbackRejection/);
});

test('merge refuses different workflow attempts even with valid individual digests', () => {
  const { apps, durability, preflight, textEdit, linuxNativeMatrix } = fixtures();
  apps[2].runId = 'different-run';
  seal(apps[2]);
  assert.throws(() => merge(apps, durability, preflight, linuxNativeMatrix, textEdit), /different evidence runs/);
});

test('merge refuses a durability receipt from a different build manifest', () => {
  const { apps, durability, preflight, textEdit, linuxNativeMatrix } = fixtures();
  durability.linux.longHorizon.distManifestSha256 = '0'.repeat(64);
  assert.throws(() => merge(apps, durability, preflight, linuxNativeMatrix, textEdit), /different build manifests/);
});

test('merged report keeps source and durability manifest bindings explicit', () => {
  const { apps, durability, preflight, textEdit, linuxNativeMatrix } = fixtures();
  const result: any = merge(apps, durability, preflight, linuxNativeMatrix, textEdit);
  assert.equal(result.sourceReports.every((source: any) => source.distManifestSha256 === result.distManifestSha256), true);
  assert.equal(Object.values(result.durabilityEvidence).every((pair: any) => pair.distManifestSha256 === result.distManifestSha256), true);
  const sourceTampered = structuredClone(result);
  sourceTampered.sourceReports[0].distManifestSha256 = '0'.repeat(64);
  assert.match(validate(seal(sourceTampered)).join(), /provenance/);
  const durabilityTampered = structuredClone(result);
  durabilityTampered.durabilityEvidence.linux.distManifestSha256 = '0'.repeat(64);
  assert.match(validate(seal(durabilityTampered)).join(), /durabilityEvidence\.linux/);
});

test('CLI binds nine host reports, macOS preflight, Linux matrix and a separate TextEdit receipt', () => {
  const { apps, durability, preflight, textEdit: receipt, linuxNativeMatrix } = fixtures();
  const temp = mkdtempSync(join(tmpdir(), 'dsh-merge-test-'));
  try {
    const paths = apps.flatMap((app, i) => {
      const pair = durability[app.host.platform];
      return [app, pair.restart, pair.longHorizon].map((item, j) => {
        const path = join(temp, i + '-' + j + '.json');
        writeFileSync(path, JSON.stringify(item));
        return path;
      });
    });
    const preflightPath = join(temp, 'mac-preflight.json');
    writeFileSync(preflightPath, preflightBytes(preflight));
    const matrixPath = join(temp, 'linux-editor-matrix.json');
    writeFileSync(matrixPath, JSON.stringify(linuxNativeMatrix));
    const textEditPath = join(temp, 'macos-textedit.json');
    writeFileSync(textEditPath, JSON.stringify(receipt));
    const path = join(temp, 'merged.json');
    const invoke = () => spawnSync(process.execPath, ['scripts/merge_cross_platform_real_apps_reports.mjs', ...paths, preflightPath, matrixPath, textEditPath, path],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, DSH_EVIDENCE_RUN: preflight.runId } });
    const result = invoke();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(validate(read(path)), []);
    rmSync(textEditPath);
    assert.equal(invoke().status, 1);
    writeFileSync(textEditPath, JSON.stringify(receipt));
    rmSync(paths[4]);
    assert.equal(invoke().status, 1);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('real-app workflow expands the Windows evidence path in Bash', () => {
  const workflow = readFileSync('.github/workflows/real-app-platforms.yml', 'utf8');
  assert.match(workflow, /build-dist:[\s\S]*?runs-on: ubuntu-24\.04/);
  assert.match(workflow, /name: real-app-dist-\$\{\{ env\.DSH_EVIDENCE_RUN \}\}/);
  assert.match(workflow, /needs: build-dist/);
  assert.match(workflow, /name: Download canonical build/);
  assert.doesNotMatch(workflow, /- run: npm run build\s+\n\s+- name: Reserve an empty directory/);
  assert.match(workflow, /shell: bash\s+run: node bench\/probe-real-app-input-gate-e2e\.mjs "\$EVIDENCE_DIR\/windows-input-gate\/probe\.json"/);
  assert.doesNotMatch(workflow, /\$env:EVIDENCE_DIR/);
  assert.match(workflow, /name: macos-preflight-\$\{\{ env\.DSH_EVIDENCE_RUN \}\}/);
  assert.match(workflow, /merge_cross_platform_real_apps_reports\.mjs "\$\{files\[@\]\}" "\$mac\/mac-preflight\.json" "\$matrix" "\$textedit" "\$root\/merged-report\.json"/);
  assert.match(workflow, /verify_current_host_evidence_set\.mjs --triple "\$win_job" "\$linux_job" "\$darwin_job"/);
  assert.match(workflow, /publish_desktop_evidence\.mjs --three[\s\S]*verify_current_evidence_set\.mjs --three/);
  assert.match(workflow, /probe-macos-textedit\.mjs "\$EVIDENCE_DIR\/macos-textedit\.json" "\$EVIDENCE_DIR\/mac-preflight\.json"/);
  assert.match(workflow, /verify_macos_textedit_report\.mjs "\$EVIDENCE_DIR\/macos-textedit\.json"/);
  assert.doesNotMatch(workflow, /for attempt in|cat "\$sample"/);
  assert.match(workflow, /probe-real-app-repetitions\.mjs "\$repeats" long-horizon "\$\{\{ matrix.platform \}\}" 2/);
  assert.match(workflow, /verify_real_app_repetitions\.mjs/);
  assert.match(workflow, /validateWindowsInputBinding/);
  assert.match(workflow, /name: Check macOS GUI and TextEdit preconditions[\s\S]*?probe-macos-preflight\.mjs/);
  assert.match(workflow, /name: Verify macOS preflight receipt[\s\S]*?verify_macos_preflight_report\.mjs/);
  assert.match(workflow, /runner\.os == 'macOS'[\s\S]*?probe-cross-platform-real-apps\.mjs/);
  assert.match(workflow, /probe-real-app-repetitions\.mjs \"\$repeats\" native-app darwin 2/);
  assert.match(workflow, /mac_preflight\.outcome.*success/);
  assert.match(workflow, /native_gate\.outcome.*restart_gate\.outcome.*long_horizon_gate\.outcome/);
});

test('Windows real-app probe fails closed on stale Notepad TabState artifacts', () => {
  const source = readFileSync('bench/probe-real-app-input-gate-e2e.mjs', 'utf8');
  assert.match(source, /preTabStateCleanup\.probe_state_files\.length/);
  assert.match(source, /preTabStateCleanup\.probe_buffer_files\.length/);
  assert.match(source, /stale probe session present/);
});

test('Windows Notepad probe keeps multi-window and single-tab ownership explicit', () => {
  const source = readFileSync('bench/probe-real-app-input-gate-e2e.mjs', 'utf8');
  const observer = readFileSync('bench/notepad-uia-observer.py', 'utf8');
  assert.doesNotMatch(source, /pressHotkey\(\['ctrl', 'shift', 'n'\]|preDispatchFrameHash:|dhashOf:|capture:\s*async/);
  assert.match(source, /owner\.started !== notepadStarted/);
  assert.match(source, /item\.process_id === notepadPackagedPid && item\.process_started === notepadGeneration/);
  assert.match(source, /await joinObservations\(\[startNotepadHost\(\), startEdgeHost\(\)\]\)/);
  assert.match(observer, /_check_tabs\(current, pid, file_name, allow_blank\)/);
  assert.match(observer, /_probe_text_allowed\(title_fragment, document\["text"\], marker_sha256\)/);
});
