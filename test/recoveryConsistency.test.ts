import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readTaintPersistenceRestartReport, validateTaintPersistenceRestartReport } from '../scripts/verify_taint_persistence_restart_report.mjs';
import { readLongHorizonRecoveryChainReport } from '../scripts/verify_long_horizon_recovery_chain_report.mjs';
import { readRepetitionRows, validateRepetitionRows } from '../scripts/verify_real_app_repetitions.mjs';
import { validateRecoveryConsistency } from '../scripts/verify_recovery_consistency.mjs';
import { readCrossPlatformRealAppsReport, validateCrossPlatformRealAppsReport } from '../scripts/verify_cross_platform_real_apps_report.mjs';
import { readLinuxNativeEditorMatrixReport } from '../scripts/verify_linux_native_editor_matrix_report.mjs';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { linuxEvidence, windowsEvidence } from './lib/appEvidence.ts';

const batches = ([
  ['win32', windowsEvidence],
  ['linux', linuxEvidence],
] as const).map(([platform, paths]) => ({
  platform,
  restart: readTaintPersistenceRestartReport(paths.restart),
  long: readLongHorizonRecoveryChainReport(paths.long),
  repeats: readRepetitionRows(paths.repeats),
}));

function rehash(report: Record<string, unknown>) {
  const { evidenceDigest, ...payload } = report;
  report.evidenceDigest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

test('current recovery and application repetitions share one run, build and probe revision across hosts', () => {
  const expectedRunId = process.env.DSH_EVIDENCE_RUN ?? batches[0].restart.runId;
  assert.equal(typeof expectedRunId, 'string');
  assert.ok(expectedRunId.trim());
  const windows = readCrossPlatformRealAppsReport(windowsEvidence.cross);
  const linux = readCrossPlatformRealAppsReport(linuxEvidence.cross);
  const matrix = readLinuxNativeEditorMatrixReport(linuxEvidence.matrix);
  const editors = readRepetitionRows(linuxEvidence.editorRepeats);
  assert.deepEqual(validateCrossPlatformRealAppsReport(windows, true), []);
  assert.deepEqual(validateCrossPlatformRealAppsReport(linux, true), []);
  assert.deepEqual(validateRepetitionRows(editors, {
    kind: 'linux-editor-matrix', platform: 'linux', expectedRunId, expectedCount: 5, anchor: matrix,
  }), []);
  for (const { platform, restart, long, repeats } of batches) {
    assert.equal(restart.platform, platform);
    assert.deepEqual(validateTaintPersistenceRestartReport(restart), []);
    assert.deepEqual(validateRepetitionRows(repeats, {
      kind: 'long-horizon', platform, expectedRunId, expectedCount: 2, anchor: long,
    }), []);
  }
  const currentCode = evidenceCodeSha256();
  const recovery = batches.flatMap(({ restart, long, repeats }) => [restart, long, ...repeats]);
  for (const report of [windows, linux, matrix, ...editors, ...recovery]) {
    assert.equal(report.runId, expectedRunId);
    assert.equal(report.distManifestSha256, batches[0].restart.distManifestSha256);
    assert.equal(report.evidenceCodeSha256, currentCode);
  }
});

test('recovery consistency spans both hosts and every repetition, allowing PID reuse between runs', () => {
  assert.deepEqual(validateRecoveryConsistency(batches), []);
  const copy = structuredClone(batches);
  const { previousPid, newPid } = copy[0].long.cold.application;
  Object.assign(copy[0].repeats[1].cold.application, { previousPid, newPid });
  rehash(copy[0].repeats[1]);
  assert.deepEqual(validateRecoveryConsistency(copy), []);
  copy[1].repeats[1].controls[2].orderedLifecycleIds[4] = copy[0].long.cold.orderedLifecycleIds[2];
  rehash(copy[1].repeats[1]);
  assert.deepEqual(validateRecoveryConsistency(copy), ['linux.long.2.scenario.3:reused-lifecycle']);
});

test('a fresh digest cannot reconcile conflicting append or incident evidence after restart', () => {
  for (const batch of batches) {
    const copy = structuredClone(batch);
    copy.restart.restart.second.appendError = 'denied';
    copy.restart.rollbackRejection.restart.incidentDigest = '0'.repeat(64);
    rehash(copy.restart);
    assert.deepEqual(validateRecoveryConsistency([copy]), [
      batch.platform + '.restart:incident-mismatch', batch.platform + '.restart:unexpected-append-error',
    ]);
  }
});

test('recovery rejects inconsistent restart, settlement and timing evidence even after rehashing', () => {
  for (const batch of batches) {
    const copy = structuredClone(batch);
    const [a, b] = copy.repeats;
    copy.long.cold.application.newPid = copy.long.cold.application.previousPid;
    a.concurrent.application.samePort = false;
    a.browserCold.application.previousPid = 0;
    a.resume.writerRejected = true;
    b.controls[0].secondCrash = b.cold.secondCrash;
    // The quantiles each fit into the total in isolation, but cannot fit together.
    b.controls[1].phaseLatency.grounding = { n: 24, p50: 2, p95: 5, totalMs: 31 };
    b.controls[2].phaseLatency.verification.totalMs = b.suiteMs;
    for (const report of [copy.long, a, b]) rehash(report);
    assert.deepEqual(validateRecoveryConsistency([copy]), [
      '0.scenario.4:application-restart-mismatch',
      '1.scenario.0:contradictory-fault',
      '1.scenario.5:application-restart-mismatch',
      '1.scenario.6:application-restart-mismatch',
      '2.scenario.1:contradictory-fault',
      '2.scenario.2.grounding:impossible-quantiles',
      '2.scenario.3:phases-exceed-controller-time',
    ].map(error => batch.platform + '.long.' + error));
  }
});
