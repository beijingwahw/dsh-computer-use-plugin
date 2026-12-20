import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  VerifierEnsembleMachine,
  VERIFIER_ENSEMBLE_MAX_REPORTS,
  type VerifierReportInput,
} from '../src/autonomy/verifierEnsemble.ts';
import type { FinalStateObservation } from '../src/autonomy/runtime.deps.ts';

const FINAL_STATE_SIGNATURE_CAPACITY = 256;

function report(overrides: Partial<VerifierReportInput> = {}): VerifierReportInput {
  return {
    kind: 'pixel',
    scope: 'process',
    status: 'pass',
    confidence: 0.9,
    trusted: true,
    independent: true,
    sourceRef: 'pixel:1',
    at: 1_000,
    ...overrides,
  };
}

function passObservation(): FinalStateObservation {
  return {
    status: 'pass',
    evidence: 'ok',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
    partialScore: { passed: 1, total: 1, score: 1 },
  };
}

test('verifier ensemble: quorum requires distinct trusted independent kinds', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'pixel', sourceRef: 'pixel:a' }));
  machine.record(report({ kind: 'pixel', sourceRef: 'pixel:b' }));
  assert.equal(machine.processVerdicts()[0]?.status, 'unavailable');
  machine.record(report({ kind: 'uia', sourceRef: 'uia:a' }));
  const verdict = machine.processVerdicts()[0]!;
  assert.equal(verdict.status, 'pass');
  assert.deepEqual(verdict.passKinds, ['pixel', 'uia']);
});

test('verifier ensemble: surface-bound quorum never combines reports from different surfaces', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'pixel', surface: 'host:0', sourceRef: 'pixel:host0' }));
  machine.record(report({ kind: 'uia', surface: 'host:1', sourceRef: 'uia:host1' }));
  assert.equal(machine.processVerdicts('host:0')[0]?.status, 'unavailable');
  assert.equal(machine.processVerdicts('host:1')[0]?.status, 'unavailable');
  assert.equal(machine.processVerdicts()[0]?.status, 'pass', 'legacy unbound aggregation remains unchanged');
});

test('verifier ensemble: surface-bound final-state arbitration ignores other-surface failures', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'file', status: 'fail', surface: 'host:1', sourceRef: 'file:host1' }));
  assert.equal(machine.finalize(passObservation(), 'host:0').status, 'pass');
  assert.equal(machine.finalize(passObservation(), 'host:1').status, 'fail');
  assert.equal(machine.finalize(passObservation(), null).status, 'fail', 'legacy unbound arbitration still sees all surfaces');
});

test('verifier ensemble: final-state projection is surface-bound and deduplicated per surface', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  machine.finalize(passObservation(), 'host:0');
  machine.finalize(passObservation(), 'host:1');
  const reports = machine.snapshot().reports.filter(item => item.scope === 'final-state');
  assert.equal(reports.length, 2);
  assert.deepEqual(reports.map(item => item.surface), ['host:0', 'host:1']);
});

test('verifier ensemble: a trusted failure vetoes all passes', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'pixel', status: 'pass' }));
  machine.record(report({ kind: 'uia', status: 'pass' }));
  machine.record(report({ kind: 'file', status: 'fail', sourceRef: 'file:missing' }));
  const verdict = machine.processVerdicts()[0]!;
  assert.equal(verdict.status, 'fail');
  assert.deepEqual(verdict.failSources, ['file:missing']);
});

test('verifier ensemble: model and untrusted reports are audit-only', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'model', trusted: true, independent: true, sourceRef: 'model:claim' }));
  machine.record(report({ kind: 'ocr', trusted: false, independent: true, sourceRef: 'ocr:untrusted' }));
  const snapshot = machine.snapshot();
  assert.equal(snapshot.reports.length, 2);
  assert.ok(snapshot.reports.every(item => item.trusted === false));
  assert.equal(machine.processVerdicts()[0]?.status, 'unavailable');
});

test('verifier ensemble: unavailable and error never count as pass', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'pixel', status: 'unavailable' }));
  machine.record(report({ kind: 'uia', status: 'error' }));
  assert.equal(machine.processVerdicts()[0]?.status, 'unavailable');
});

test('verifier ensemble: final-state pass is downgraded on trusted process conflict', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'file', scope: 'criterion', criterionIndex: 0, status: 'fail', sourceRef: 'file:missing' }));
  const finalized = machine.finalize(passObservation());
  assert.equal(finalized.status, 'fail');
  assert.match(finalized.evidence ?? '', /verifier ensemble conflict/);
  assert.equal(finalized.checkpoints, undefined);
  assert.equal(machine.snapshot().finalObservation?.status, 'fail');
});

test('verifier ensemble: independent final-state pass survives without trusted failures', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ kind: 'pixel', status: 'pass' }));
  const finalized = machine.finalize(passObservation());
  assert.deepEqual(finalized, passObservation());
  const failed = machine.finalize({ status: 'fail', evidence: 'missing' });
  assert.equal(failed.status, 'fail');
  assert.equal(failed.evidence, 'missing');
});

test('verifier ensemble: malformed final-state observations become errors', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  const finalized = machine.finalize({
    status: 'pass',
    checkpoints: [{ index: 1, kind: 'fileExists', status: 'pass', evidence: 'present' }],
  });
  assert.equal(finalized.status, 'error');
  assert.match(finalized.evidence ?? '', /malformed final-state/);
});

test('verifier ensemble: reports are bounded and snapshots are defensive copies', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  for (let index = 0; index < VERIFIER_ENSEMBLE_MAX_REPORTS + 5; index++) {
    machine.record(report({ sourceRef: `pixel:${index}`, at: index }));
  }
  const snapshot = machine.snapshot();
  assert.equal(snapshot.reports.length, VERIFIER_ENSEMBLE_MAX_REPORTS);
  assert.equal(snapshot.stats.evictedReports, 5);
  snapshot.reports[0]!.sourceRef = 'tampered';
  assert.notEqual(machine.snapshot().reports[0]!.sourceRef, 'tampered');
  machine.reset();
  assert.equal(machine.snapshot().reports.length, 0);
  assert.equal(machine.snapshot().stats.evictedReports, 0);
});

test('verifier ensemble: free-form summaries and secrets are not retained', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 2_000 });
  machine.record(report({ summary: 'TOP-SECRET-VALUE APR-SECRET-TOKEN' }));
  const serialized = JSON.stringify(machine.snapshot());
  assert.doesNotMatch(serialized, /TOP-SECRET-VALUE|APR-SECRET-TOKEN/);
  assert.equal(machine.snapshot().reports[0]?.summaryLength, 33);
});

test('verifier ensemble: validated final-state checkpoints become trusted secret-safe reports', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  const finalized = machine.finalize({
    status: 'pass',
    evidence: 'host checks passed',
    checkpoints: [
      { index: 0, kind: 'fileExists', status: 'pass', evidence: 'TOP-SECRET-FILE-PATH' },
      { index: 1, kind: 'inputHoldsEmpty', status: 'pass', evidence: 'no active leases' },
    ],
    partialScore: { passed: 2, total: 2, score: 1 },
  });
  assert.equal(finalized.status, 'pass');
  const snapshot = machine.snapshot();
  assert.ok(snapshot.reports.some(item => item.scope === 'final-state' && item.kind === 'file' && item.status === 'pass'));
  assert.ok(snapshot.reports.some(item => item.scope === 'final-state' && item.kind === 'system' && item.status === 'pass'));
  assert.equal(snapshot.processVerdicts.find(item => item.scope === 'final-state')?.status, 'pass');
  assert.doesNotMatch(JSON.stringify(snapshot.reports), /TOP-SECRET-FILE-PATH/);
});

test('verifier ensemble: final-state combinators and unknown kinds do not fabricate independent reports', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  machine.finalize({
    status: 'pass',
    checkpoints: [
      { index: 0, kind: 'allOf', status: 'pass', evidence: 'aggregate' },
      { index: 1, kind: 'anyOf', status: 'pass', evidence: 'aggregate' },
      { index: 2, kind: 'not', status: 'pass', evidence: 'aggregate' },
      { index: 3, kind: 'futureCheck', status: 'pass', evidence: 'unknown' },
    ],
  });
  assert.equal(machine.snapshot().reports.length, 0);
  assert.equal(machine.snapshot().processVerdicts.some(item => item.scope === 'final-state'), false);
});

test('verifier ensemble: failed and errored final-state checkpoints retain their real status', () => {
  const failed = new VerifierEnsembleMachine({ now: () => 3_000 });
  failed.finalize({
    status: 'fail',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'fail', evidence: 'TOP-SECRET-MISSING-PATH' }],
    partialScore: { passed: 0, total: 1, score: 0 },
  });
  assert.equal(failed.snapshot().reports[0]?.status, 'fail');
  assert.doesNotMatch(JSON.stringify(failed.snapshot().reports), /TOP-SECRET-MISSING-PATH/);

  const errored = new VerifierEnsembleMachine({ now: () => 3_000 });
  errored.finalize({
    status: 'error',
    checkpoints: [{ index: 0, kind: 'inputHoldsEmpty', status: 'error', evidence: 'TOP-SECRET-READ-FAILURE' }],
  });
  assert.equal(errored.snapshot().reports[0]?.status, 'error');
  assert.doesNotMatch(JSON.stringify(errored.snapshot().reports), /TOP-SECRET-READ-FAILURE/);
});

test('verifier ensemble: repeated finalize is projection-idempotent and reset clears deduplication', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  const observation: FinalStateObservation = {
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
  };
  machine.finalize(observation);
  machine.finalize(observation);
  assert.equal(machine.snapshot().reports.length, 1);
  assert.equal(machine.snapshot().stats.finalizations, 2);
  machine.reset();
  machine.finalize(observation);
  assert.equal(machine.snapshot().reports.length, 1);
  assert.equal(machine.snapshot().stats.finalizations, 1);
});

test('verifier ensemble: non-consecutive repeated final-state observations are not reprojected', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  const first: FinalStateObservation = {
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
  };
  const second: FinalStateObservation = {
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'inputHoldsEmpty', status: 'pass', evidence: 'empty' }],
  };
  machine.finalize(first);
  machine.finalize(second);
  machine.finalize(first);
  const snapshot = machine.snapshot();
  assert.equal(snapshot.reports.length, 2);
  assert.deepEqual(snapshot.reports.map(item => item.sourceRef), [
    'final-state:0:fileExists',
    'final-state:0:inputHoldsEmpty',
  ]);
  assert.equal(snapshot.stats.finalizations, 3);
});

test('verifier ensemble: equal-length evidence keeps semantic projection deduplication', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  machine.finalize({
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'first' }],
  });
  machine.finalize({
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'other' }],
  });
  const snapshot = machine.snapshot();
  assert.equal(snapshot.reports.length, 1);
  assert.equal(snapshot.reports[0]?.summaryLength, 5);
  assert.doesNotMatch(JSON.stringify(snapshot.reports), /first|other/);
});

test('verifier ensemble: final-state signature FIFO retains then evicts old observations independently of reports', () => {
  const machine = new VerifierEnsembleMachine({ now: () => 3_000 });
  const target: FinalStateObservation = {
    status: 'pass',
    checkpoints: [{ index: 0, kind: 'fileExists', status: 'pass', evidence: 'present' }],
  };
  machine.finalize(target);
  for (let index = 1; index < FINAL_STATE_SIGNATURE_CAPACITY; index++) {
    machine.finalize({ status: 'pass', evidence: 'x'.repeat(index) });
  }
  machine.finalize(target);
  assert.equal(machine.snapshot().reports.length, 1);
  assert.equal(machine.snapshot().stats.evictedReports, 0);

  machine.finalize({
    status: 'pass',
    evidence: 'x'.repeat(FINAL_STATE_SIGNATURE_CAPACITY),
  });
  machine.finalize(target);
  const snapshot = machine.snapshot();
  assert.equal(snapshot.reports.length, 2);
  assert.equal(snapshot.stats.evictedReports, 0);
  assert.equal(snapshot.stats.finalizations, FINAL_STATE_SIGNATURE_CAPACITY + 3);
});
