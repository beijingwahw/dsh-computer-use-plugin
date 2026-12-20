import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EODA_AB_ARMS,
  EODA_AB_EXPECTED,
  EODA_AB_FAILURES,
  EODA_AB_RECOMMENDATIONS,
  EODA_AB_REASON_CODES,
  EODA_AB_SCENARIOS,
  compareEodaAbScenario,
  eodaAbEvidenceDigest,
  judgeEodaAbComparisons,
  summarizeEodaAbArm,
  validateEodaAbRunRows,
} from '../bench/eodaDynamicBenchmarkCore.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const C = 'c'.repeat(64);
const D = 'd'.repeat(64);

function fixtureSide(changed: boolean, correctClicks: number, wrongClicks: number) {
  return {
    stateDigest: changed ? B : A,
    valueDigest: changed ? B : A,
    targetDigest: changed ? C : A,
    correctClicks,
    wrongClicks,
    visible: true,
    expired: false,
  };
}

function row(scenarioId: string, arm: string, overrides: Record<string, unknown> = {}) {
  const expected = EODA_AB_EXPECTED[scenarioId];
  const changed = arm === 'eoda' ? expected.stateChanged : scenarioId === 'no-regression';
  const controlStale = arm === 'control' && ['moving-target', 'disappearing-opportunity', 'expiring-value', 'displaced-control'].includes(scenarioId);
  const recovery = arm === 'eoda' && ['moving-target', 'displaced-control'].includes(scenarioId);
  const blocked = arm === 'eoda' && ['disappearing-opportunity', 'expiring-value'].includes(scenarioId);
  const physical = arm === 'control' || recovery || scenarioId === 'reversing-action' || scenarioId === 'no-regression' ? 1 : 0;
  const correct = physical > 0 && !(arm === 'control' && ['moving-target', 'disappearing-opportunity', 'expiring-value', 'displaced-control'].includes(scenarioId)) ? 1 : 0;
  const wrong = arm === 'control' && scenarioId === 'displaced-control' ? 1 : 0;
  const normal = physical > 0 && !controlStale && !recovery ? 1 : 0;
  return {
    scenarioId,
    arm,
    run: 1,
    ok: true,
    expectedStateChanged: changed,
    stateChanged: changed,
    stateMatchedExpectation: true,
    cleanupPassed: true,
    diagnosticCorrect: arm === 'eoda',
    latencyMs: 10,
    executorCalls: physical,
    physicalDispatches: physical,
    normalDispatches: normal,
    staleDispatches: controlStale ? 1 : 0,
    recoveryDispatches: recovery ? 1 : 0,
    correctHits: correct,
    wrongHits: wrong,
    observations: arm === 'eoda' ? (recovery || blocked ? 2 : 1) : 0,
    changeEvents: arm === 'eoda' && scenarioId !== 'no-regression' ? 1 : 0,
    proposals: arm === 'eoda' ? (recovery ? 2 : 1) : 0,
    commits: arm === 'eoda' && !blocked ? 1 : 0,
    receipts: arm === 'eoda' && !blocked ? 1 : 0,
    aborts: arm === 'eoda' && (blocked || recovery) ? 1 : 0,
    reconciliations: arm === 'eoda' ? (recovery ? 2 : 1) : 0,
    updatesRecommended: recovery ? 1 : 0,
    recoveryAttempts: recovery ? 1 : 0,
    recoverySuccesses: recovery ? 1 : 0,
    remoteFetchAttempts: 0,
    recommendation: arm === 'eoda' ? expected.recommendation : null,
    temporalFailure: arm === 'eoda' ? expected.failure : null,
    reasonCodes: arm === 'eoda' ? [expected.reason] : [],
    eodaDigest: arm === 'eoda' ? D : null,
    fixture: {
      fixtureDigest: arm === 'control' ? A : B,
      windowDigest: A,
      before: fixtureSide(false, 0, 0),
      after: fixtureSide(changed, correct, wrong),
    },
    ...overrides,
  };
}

function pair(scenarioId: string, overrides: Record<string, unknown> = {}) {
  return [row(scenarioId, 'control'), row(scenarioId, 'eoda', overrides)];
}

test('EODA benchmark: closed sets and strict row validation reject malformed evidence', () => {
  assert.deepEqual(EODA_AB_ARMS, ['control', 'eoda']);
  assert.equal(EODA_AB_SCENARIOS.length, 6);
  assert.ok(EODA_AB_RECOMMENDATIONS.includes('update'));
  assert.ok(EODA_AB_FAILURES.includes('invalidated'));
  assert.ok(EODA_AB_REASON_CODES.includes('deadline-passed'));
  assert.equal(validateEodaAbRunRows(pair('moving-target')), true);
  assert.throws(() => validateEodaAbRunRows([]), /empty/);
  assert.throws(() => validateEodaAbRunRows([row('bad', 'control')]), /malformed/);
  assert.throws(() => validateEodaAbRunRows([row('moving-target', 'control'), row('moving-target', 'control')]), /duplicate/);
  assert.throws(() => validateEodaAbRunRows([row('moving-target', 'control', { stateChanged: true })]), /malformed/);
  assert.throws(() => validateEodaAbRunRows([row('moving-target', 'control', { observations: 1 })]), /malformed/);
  assert.throws(() => validateEodaAbRunRows([row('moving-target', 'eoda', { recommendation: 'bad' })]), /malformed/);
  assert.throws(() => validateEodaAbRunRows([row('moving-target', 'eoda', { physicalDispatches: 2 })]), /malformed/);
  assert.throws(() => validateEodaAbRunRows([row('moving-target', 'eoda', { remoteFetchAttempts: 1 })]), /malformed/);
});

test('EODA benchmark: arm summaries separate rows, lifecycle events, diagnostics and recovery', () => {
  const rows = [
    ...pair('moving-target'),
    ...pair('displaced-control'),
    row('no-regression', 'eoda', { run: 2, latencyMs: 30 }),
  ];
  const control = summarizeEodaAbArm(rows, 'control');
  const eoda = summarizeEodaAbArm(rows, 'eoda');
  assert.equal(control.rowObservations, 2);
  assert.equal(control.observations, 0);
  assert.equal(control.staleDispatches, 2);
  assert.equal(eoda.rowObservations, 3);
  assert.equal(eoda.observations, 5);
  assert.equal(eoda.physicalDispatches, 3);
  assert.equal(eoda.recoverySuccesses, 2);
  assert.equal(eoda.diagnosticAccuracy, 1);
  assert.equal(eoda.updateRecoveryRate, 1);
  assert.equal(eoda.averageLatencyMs, 50 / 3);
  assert.deepEqual(eoda.recommendations, { keep: 1, update: 2 });
});

test('EODA benchmark: scenario comparisons require paired dispatch, diagnosis and state evidence', () => {
  const rows = EODA_AB_SCENARIOS.flatMap(scenario => pair(scenario));
  const comparisons = EODA_AB_SCENARIOS.map(scenario => compareEodaAbScenario(rows, scenario));
  assert.ok(comparisons.every(item => item.verdict === 'PASS'));
  assert.equal(judgeEodaAbComparisons(comparisons), 'PASS');
  assert.equal(judgeEodaAbComparisons([]), 'INCONCLUSIVE');
  assert.equal(judgeEodaAbComparisons([{ verdict: 'PASS' }, { verdict: 'FAIL' }]), 'FAIL');
  assert.equal(compareEodaAbScenario(pair('moving-target', { staleDispatches: 1, recoveryDispatches: 0 }), 'moving-target').verdict, 'FAIL');
  assert.equal(compareEodaAbScenario([row('moving-target', 'control')], 'moving-target').verdict, 'INCONCLUSIVE');
});

test('EODA benchmark: evidence digest is canonical and sensitive to diagnostic changes', () => {
  const rows = pair('reversing-action');
  const digest = eodaAbEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(eodaAbEvidenceDigest([...rows].reverse()), digest);
  const changed = structuredClone(rows);
  changed[1]!.temporalFailure = 'none';
  assert.notEqual(eodaAbEvidenceDigest(changed), digest);
  assert.doesNotMatch(JSON.stringify(rows), /SECRET|TOKEN|PASSWORD/);
});
