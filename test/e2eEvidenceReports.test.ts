import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../src/dialects/canonical.ts';
import { windowsEvidence } from './lib/appEvidence.ts';
import { readRealAppInputGateReport, validateRealAppInputGateReport, validateWindowsSeries } from '../scripts/verify_real_app_input_gate_report.mjs';
import { readTaintPersistenceRestartReport, validateTaintPersistenceRestartReport } from '../scripts/verify_taint_persistence_restart_report.mjs';

test('real Notepad/Edge application evidence passes its machine gate', () => {
  assert.deepEqual(validateRealAppInputGateReport(readRealAppInputGateReport(windowsEvidence.input)), []);
});

test('stress gate checks every rebound, measured CPU, deadlines, and worker termination', async () => {
  const file = '../bench/windowsForegroundStress.mjs';
  const { checkForegroundStress } = await import(file);
  const rows = Array.from({ length: 300 }, (_, i) => ({ seq: i + 1, from: i % 2 ? 'b' : 'a',
    to: i % 2 ? 'a' : 'b', readback: i % 2 ? 'a' : 'b', activation: 'fallback', switchMs: 10, elapsedMs: 11 }));
  const input = { edge: { windowDigest: 'b' }, arms: [{ windowBinding: { hostWindowDigest: 'a' } }],
    probePhases: { startupMs: 4200 }, stress: { rows, count: 300, workers: 6, logical: 8, capacity: 8,
      stopped: true, durationMs: 3750, samples: Array.from({ length: 15 }, (_, i) =>
        ({ through: (i + 1) * 20, total: 2000, idle: 510 })) } };
  assert.deepEqual(checkForegroundStress(input, true), []);
  for (const change of [
    (s: typeof input.stress) => { s.rows[201]!.readback = 'different'; },
    (s: typeof input.stress) => { s.rows[87]!.seq++; },
    (s: typeof input.stress) => { s.rows[23]!.elapsedMs = 1; },
    (s: typeof input.stress) => { s.samples.forEach(p => p.idle = 1500); },
    (s: typeof input.stress) => { s.samples.pop(); },
    (s: typeof input.stress) => { s.durationMs = 3150; },
    (s: typeof input.stress) => { s.stopped = false; },
  ]) {
    const tmp = structuredClone(input);
    change(tmp.stress);
    assert.ok(checkForegroundStress(tmp, true).length);
  }
});

test('Linux long-stress gate binds every editor sample to cleanup and CPU lifecycle', async () => {
  const { checkLinuxLongStress } = await import('../bench/probe-linux-long-horizon-stress.mjs');
  const rows = Array.from({ length: 20 }, (_, i) => ({
    seq: i + 1,
    editor: i % 2 ? 'gnome-text-editor' : 'gedit',
    status: 'PASS',
    sessionMs: 120,
    latencyMs: 40,
    cleanup: { residualWindows: 0, residualProcesses: 0 },
  }));
  const input = {
    status: 'PASS',
    platform: 'linux',
    stress: {
      count: 20, workers: 4, capacity: 8, stopped: true, rows,
      samples: Array.from({ length: 4 }, (_, i) => ({ through: (i + 1) * 5, total: 1000, idle: 400 })),
      durationMs: 3000,
    },
  };
  assert.deepEqual(checkLinuxLongStress(input, true), []);
  for (const change of [
    (s: typeof input.stress) => { s.rows[6]!.cleanup.residualProcesses = 1; },
    (s: typeof input.stress) => { s.rows[10]!.editor = 'mousepad'; },
    (s: typeof input.stress) => { s.samples[2]!.through = 11; },
    (s: typeof input.stress) => { s.stopped = false; },
  ]) {
    const copy = structuredClone(input);
    change(copy.stress);
    assert.ok(checkLinuxLongStress(copy, true).length);
  }
});

test('repeated receipts cannot stand in for independently launched Windows applications', () => {
  const sample = readRealAppInputGateReport(windowsEvidence.input);
  const errors = validateWindowsSeries([sample, structuredClone(sample), structuredClone(sample)]);
  assert.ok(errors.some(error => error.includes('reused Notepad generation')));
  assert.ok(errors.some(error => error.includes('reused fixture or causal run')));
});

test('a rewritten causal digest cannot relabel a focus veto as a physical input', () => {
  const input = readRealAppInputGateReport(windowsEvidence.input);
  const arm = input.arms[1];
  const row = arm.causalRun.recent.at(-1);
  assert.equal(row.observed, 'withheld');
  assert.equal(row.physicalDispatches, 0);
  row.physicalDispatches = 1;
  arm.feedback.at(-1).physicalDispatches = 1;
  const { reportDigest, ...body } = arm.causalRun;
  arm.causalRun.reportDigest = createHash('sha256').update(canonicalJson(body)).digest('hex');
  const { evidenceDigest, ...unsigned } = input;
  input.evidenceDigest = createHash('sha256').update(canonicalJson(unsigned)).digest('hex');
  assert.match(validateRealAppInputGateReport(input).join(), /causalRun/);
});

test('real application evidence gate rejects a nonzero remote fetch count', () => {
  const report: any = structuredClone(readRealAppInputGateReport(windowsEvidence.input));
  report.network.remoteFetchAttemptCount = 1;
  assert.ok(validateRealAppInputGateReport(report).some((error: string) => error.includes('remoteFetchAttemptCount')));
});

test('cross-restart persistence evidence passes its machine gate', () => {
  assert.deepEqual(validateTaintPersistenceRestartReport(readTaintPersistenceRestartReport(windowsEvidence.restart)), []);
});

test('rehashed restart receipts must distinguish both sides of snapshot publication', () => {
  for (const mutate of [
    (s: any) => { s.outcomes[0].revision = 2; },
    (s: any) => { s.outcomes[1].signed = false; },
    (s: any) => { s.outcomes.reverse(); },
    (s: any) => { s.outcomes[0].killedSignal = 'SIGTERM'; },
    (s: any) => { delete s.wrongRoleRejected; },
    (s: any) => { delete s.staleWriterRejected; },
    (s: any) => { s.preservedRevision = 4; },
    (s: any) => { s.quarantined = 1; },
    (s: any) => { s.outcomes[1].restoreMs = -1; },
    (s: any) => { delete s.rejectStaleMs; },
    (s: any) => { s.createMs = null; },
    (s: any) => { s.recoverAndSaveMs = '0'; },
    (s: any) => { s.unchanged = false; },
  ]) {
    const { evidenceDigest, ...payload } = structuredClone(readTaintPersistenceRestartReport(windowsEvidence.restart));
    mutate(payload.snapshotRecovery);
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const errors = validateTaintPersistenceRestartReport({ ...payload, evidenceDigest: digest });
    assert.ok(errors.some(error => error.includes('snapshotRecovery')));
    assert.ok(!errors.some(error => error.includes('evidenceDigest')));
  }
});

test('cross-restart persistence gate rejects a tamper result that restored rows', () => {
  const report: any = structuredClone(readTaintPersistenceRestartReport(windowsEvidence.restart));
  report.tamperRejection.restart.restored = 1;
  assert.ok(validateTaintPersistenceRestartReport(report).some((error: string) => error.includes('tamperRejection')));
});

test('cross-restart persistence gate rejects rollback despite a valid WAL prefix', () => {
  const report: any = structuredClone(readTaintPersistenceRestartReport(windowsEvidence.restart));
  report.rollbackRejection.restart.status = 'trusted';
  assert.ok(validateTaintPersistenceRestartReport(report).some((error: string) => error.includes('rollbackRejection')));
});

test('Notepad and Edge receipts require independently consistent state, identity and cleanup', () => {
  for (const [field, change] of [
    ['.focus', (r: any) => { r.arms[1].typeCalls[0].errorCode = null; }],
    ['.focus', (r: any) => { r.arms[2].typeCalls[0].expectedWindowIdDigest = r.arms[2].notepad.windowDigest; }],
    ['.readback', (r: any) => { r.arms[3].edge.finalState.events++; }],
    ['.checks', (r: any) => { r.arms[0].checks = {}; }],
    ['.latencyBreakdown', (r: any) => { delete r.arms[1].latencyBreakdown.prepareMs; }],
    ['.latencyBreakdown', (r: any) => { r.arms[2].latencyBreakdown.definition = 'autonomous-run execute only'; }],
    ['latency', (r: any) => { r.latency.definition = 'autonomous-run execute only'; }],
    ['.latencyBreakdown', (r: any) => { r.arms[0].e2eLatencyMs = r.arms[0].phaseLatency.dispatchMs; }],
    ['.latencyBreakdown', (r: any) => { r.arms[2].latencyBreakdown.cleanupMs++; }],
    ['.phaseLatency', (r: any) => { r.arms[2].phaseLatency.setupMs++; r.arms[2].phaseLatency.verificationMs--; }],
    ['.cleanup.activation', (r: any) => { delete r.arms[0].notepad.cleanup.activation; }],
    ['.switchCalls', (r: any) => { r.arms[0].switchCalls.push({ ...r.arms[0].switchCalls[0] }); }],
    ['.switchCalls', (r: any) => { r.arms[1].switchCalls.reverse(); }],
    ['.switchCalls', (r: any) => { delete r.arms[1].switchCalls[0].activation; }],
    ['.causalRun', (r: any) => { r.arms[1].feedback.at(-1).observed = 'effect'; }],
    ['.causalRun', (r: any) => { r.arms[0].causalRun.comparisons++; }],
    ['.switchCalls', (r: any) => { r.arms[3].switchCalls[0].latencyMs = r.arms[3].e2eLatencyMs; }],
    ['dispatchLatency', (r: any) => { r.dispatchLatency.p95 = r.latency.p95; }],
    ['latency', (r: any) => { r.latency.scope = 'autonomous-run'; }],
    ['probePhases', (r: any) => { r.probePhases.startupMs++; }],
    ['probePhases', (r: any) => { r.probePhases.edgeStartupMs = r.probePhases.startupMs + 1; }],
    ['.windowPreparation', (r: any) => { r.arms[0].windowPreparation.openMs++; }],
    ['.windowPreparation', (r: any) => { r.arms[0].windowPreparation.isolateMs = 0; }],
    ['.windowBinding', (r: any) => { r.arms[1].windowBinding.fileDigest = r.arms[0].windowBinding.fileDigest; }],
    ['.windowBinding', (r: any) => { r.arms[1].windowBinding.hostGenerationDigest = '0'.repeat(64); }],
    ['.windowBinding', (r: any) => { r.arms[2].notepad.pid++; }],
    ['.windowBinding', (r: any) => { r.arms[0].windowBinding.selectedAfter = false; }],
    ['.windowBinding', (r: any) => { r.arms[3].windowBinding.tabCount++; }],
    ['.windowBinding', (r: any) => { r.arms[2].windowBinding.route = 'unknown'; }],
    ['probePhases', (r: any) => { r.probePhases.applicationStartupMs = 1; }],
    ['probePhases', (r: any) => { r.probePhases.documentQueriesMs = []; }],
    ['probePhases', (r: any) => { delete r.probePhases.notepadStartupMs; }],
    ['.captures', (r: any) => { r.arms[0].captures[0].reused = true; }],
    ['.captures', (r: any) => { r.arms[1].captures[1].totalMs = 0; }],
    ['.captures', (r: any) => { r.arms[2].captures = []; }],
    ['.replans', (r: any) => { r.arms[1].replans = [{ priorTypeCalls: 1, observed: 3 }]; r.arms[1].decisions.splice(1, 0, 'type'); }],
    ['exact_frame_id', (r: any) => { r.arms[3].captures[0].exact_frame_id = 'unsafe'; }],
    ['probePhases', (r: any) => { r.probePhases.processQueriesMs = []; }],
    ['observerClosed', (r: any) => { r.cleanup.observerClosed = false; }],
    ['servicesClosed', (r: any) => { r.cleanup.servicesClosed = false; }],
    ['residualCreatedWindows', (r: any) => { r.cleanup.residualCreatedWindows++; }],
    ['evidenceDigest', (r: any) => { r.probeTotalMs++; }],
  ] as const) {
    const report = readRealAppInputGateReport(windowsEvidence.input);
    change(report);
    if (field !== 'evidenceDigest') {
      const { evidenceDigest, ...unsigned } = report;
      report.evidenceDigest = createHash('sha256').update(canonicalJson(unsigned)).digest('hex');
    }
    const errors = validateRealAppInputGateReport(report);
    assert.ok(errors.some(error => error.includes(field)), field);
    if (field !== 'evidenceDigest') assert.ok(!errors.some(error => error.includes('evidenceDigest')));
  }
});

test('a read-only tamper indication is insufficient without a rejected write', () => {
  for (const key of ['tamperRejection', 'rollbackRejection']) {
    const report = readTaintPersistenceRestartReport(windowsEvidence.restart);
    report[key].restart.appendOk = null;
    assert.ok(validateTaintPersistenceRestartReport(report).some(error => error.includes(key)));
  }
});

test('stale proposals may be replaced before dispatch, only with a new observation', () => {
  const report = readRealAppInputGateReport(windowsEvidence.input);
  const arm = report.arms[1];
  const switchFeedback = arm.feedback[arm.decisions.indexOf('type')];
  const typeFeedback = arm.feedback.at(-1);
  arm.replans = [
    { kind: 'switch_window', observed: 2, priorSwitchCalls: 0, priorTypeCalls: 0 },
    { kind: 'type', observed: 4, priorSwitchCalls: 2, priorTypeCalls: 0 },
  ];
  arm.decisions = ['switch_window', 'switch_window', 'type', 'type', 'escalate'];
  arm.feedback = [null, null, switchFeedback, null, typeFeedback];
  const errors = () => {
    const { evidenceDigest, ...unsigned } = report;
    report.evidenceDigest = createHash('sha256').update(canonicalJson(unsigned)).digest('hex');
    return validateRealAppInputGateReport(report);
  };
  assert.deepEqual(errors(), []);
  arm.replans[0].priorSwitchCalls = 1;
  assert.match(errors().join(), /replans/);
  arm.replans[0].priorSwitchCalls = 0;
  arm.replans[1].observed = 2;
  assert.match(errors().join(), /replans/);
  arm.replans[1].observed = 4;
  arm.replans.reverse();
  assert.match(errors().join(), /replans/);
});
