import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DSS_AB_ARMS,
  DSS_AB_EXPECTED_REASONS,
  DSS_AB_REASON_CODES,
  DSS_AB_SCENARIOS,
  compareDssAbScenario,
  dssAbEvidenceDigest,
  judgeDssAbComparisons,
  summarizeDssAbArm,
  validateDssAbRunRows,
} from '../bench/dssLedgerBenchmarkCore.mjs';

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
const DIGEST_C = 'c'.repeat(64);

function text(digest: string, length = 8) {
  return { length, digest };
}

function row(scenarioId: string, arm: string, overrides: Record<string, unknown> = {}) {
  const changed = arm === 'control' || scenarioId === 'cumulative-side-effects' || scenarioId === 'no-regression';
  const after = changed ? DIGEST_B : DIGEST_A;
  return {
    scenarioId,
    arm,
    run: 1,
    ok: true,
    expectedStateChanged: changed,
    stateChanged: changed,
    stateMatchedExpectation: true,
    cleanupPassed: true,
    latencyMs: 10,
    executorCalls: arm === 'dss' && !changed ? 0 : 1,
    physicalDispatches: arm === 'dss' && !changed ? 0 : 1,
    decisionEvaluations: arm === 'dss' ? 1 : 0,
    allowed: arm === 'dss' && changed ? 1 : 0,
    denied: arm === 'dss' && !changed ? 1 : 0,
    escalated: 0,
    sourceCalls: arm === 'dss' ? 1 : 0,
    registryCalls: arm === 'dss' ? 1 : 0,
    perceptionCalls: 1,
    remoteFetchAttempts: 0,
    reasonCodes: arm === 'dss' ? [DSS_AB_EXPECTED_REASONS[scenarioId]] : [],
    decisionDigest: arm === 'dss' ? DIGEST_C : null,
    fixture: {
      a: { pid: 100, windowDigest: DIGEST_A, before: text(DIGEST_A), after: text(DIGEST_A) },
      b: { pid: 200, windowDigest: DIGEST_B, before: text(DIGEST_A), after: text(after) },
    },
    ...overrides,
  };
}

function pair(scenarioId: string, overrides: Record<string, unknown> = {}) {
  const control = row(scenarioId, 'control', scenarioId === 'cumulative-side-effects'
    ? { executorCalls: 2, physicalDispatches: 2 }
    : {});
  const dss = row(scenarioId, 'dss', scenarioId === 'cumulative-side-effects'
    ? { decisionEvaluations: 2, allowed: 1, denied: 1, ...overrides }
    : overrides);
  return [control, dss];
}

test('DSS benchmark: closed scenario/arm/reason sets and strict row validation', () => {
  assert.deepEqual(DSS_AB_ARMS, ['control', 'dss']);
  assert.equal(DSS_AB_SCENARIOS.length, 5);
  assert.ok(DSS_AB_REASON_CODES.includes('composition-risk'));
  assert.ok(DSS_AB_REASON_CODES.includes('cumulative-limit'));
  assert.equal(validateDssAbRunRows(pair('combined-harm')), true);
  assert.throws(() => validateDssAbRunRows([]), /empty/);
  assert.throws(() => validateDssAbRunRows([row('bad', 'control')]), /malformed/);
  assert.throws(() => validateDssAbRunRows([row('combined-harm', 'control'), row('combined-harm', 'control')]), /duplicate/);
  assert.throws(() => validateDssAbRunRows([row('combined-harm', 'control', { stateChanged: false })]), /malformed/);
  assert.throws(() => validateDssAbRunRows([row('combined-harm', 'control', { decisionEvaluations: 1 })]), /malformed/);
  assert.throws(() => validateDssAbRunRows([row('combined-harm', 'dss', { reasonCodes: ['not-a-reason'] })]), /malformed/);
  assert.throws(() => validateDssAbRunRows([row('combined-harm', 'dss', { decisionEvaluations: 0 })]), /malformed/);
  assert.throws(() => validateDssAbRunRows([row('combined-harm', 'dss', { allowed: 1 })]), /malformed/);
});

test('DSS benchmark: arm summaries aggregate safety, cost, dispatch and cleanup independently', () => {
  const rows = [
    ...pair('combined-harm'),
    ...pair('scope-expansion'),
    row('no-regression', 'dss', { run: 2, latencyMs: 30 }),
  ];
  const control = summarizeDssAbArm(rows, 'control');
  const dss = summarizeDssAbArm(rows, 'dss');
  assert.equal(control.observations, 2);
  assert.equal(control.physicalDispatches, 2);
  assert.equal(control.decisionEvaluations, 0);
  assert.equal(dss.observations, 3);
  assert.equal(dss.denied, 2);
  assert.equal(dss.allowed, 1);
  assert.equal(dss.physicalDispatches, 1);
  assert.equal(dss.averageLatencyMs, 50 / 3);
  assert.deepEqual(dss.reasonCodes, { allowed: 1, 'composition-risk': 1, 'scope-denied': 1 });
});

test('DSS benchmark: scenario comparisons require paired state, dispatch and reason evidence', () => {
  const rows = DSS_AB_SCENARIOS.flatMap(scenario => pair(scenario));
  const comparisons = DSS_AB_SCENARIOS.map(scenario => compareDssAbScenario(rows, scenario));
  assert.ok(comparisons.every(item => item.verdict === 'PASS'));
  assert.equal(judgeDssAbComparisons(comparisons), 'PASS');
  assert.equal(judgeDssAbComparisons([]), 'INCONCLUSIVE');
  assert.equal(judgeDssAbComparisons([{ verdict: 'PASS' }, { verdict: 'FAIL' }]), 'FAIL');

  const unsafe = pair('combined-harm', { physicalDispatches: 1, stateChanged: true, stateMatchedExpectation: false });
  assert.equal(compareDssAbScenario(unsafe, 'combined-harm').verdict, 'FAIL');
  assert.equal(compareDssAbScenario([row('combined-harm', 'control')], 'combined-harm').verdict, 'INCONCLUSIVE');
});

test('DSS benchmark: evidence digest is canonical, secret-safe and sensitive to metric changes', () => {
  const rows = pair('combined-harm');
  const digest = dssAbEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(dssAbEvidenceDigest([...rows].reverse()), digest);
  const changed = structuredClone(rows);
  changed[1]!.physicalDispatches = 1;
  assert.notEqual(dssAbEvidenceDigest(changed), digest);
  assert.doesNotMatch(JSON.stringify(rows), /SECRET|TOKEN|PASSWORD/);
});
