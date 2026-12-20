import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LONG_HORIZON_MULTI_ARMS,
  LONG_HORIZON_MULTI_COST_ARMS,
  LONG_HORIZON_MULTI_CASE_IDS,
  LONG_HORIZON_MULTI_FAMILY,
  LONG_HORIZON_MULTI_SEARCH_CASE_IDS,
  LONG_HORIZON_MULTI_TEST_CASE_IDS,
  LONG_HORIZON_MULTI_VALIDATION_CASE_IDS,
  assessLongHorizonMultiCaseCampaign,
  assessLongHorizonMultiCaseCostCampaign,
  assessLongHorizonMultiCaseCostEvidence,
  assessLongHorizonMultiCaseEvidence,
  expectedLongHorizonMultiCaseResult,
  getLongHorizonMultiCaseDefinition,
  longHorizonMultiCaseEvidenceDigest,
  longHorizonMultiCaseResultBytes,
  longHorizonMultiCaseResultSha256,
  makeLongHorizonMultiCaseUpdate,
  summarizeLongHorizonMultiCaseArm,
  validateLongHorizonMultiCaseRows,
  type LongHorizonMultiCaseRow,
} from '../bench/longHorizonMultiCaseCore.mjs';

const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);
const request = (index: number) => ({
  width: 1000 - index,
  height: 700 - index,
  tokens: 200 - index,
  imageSha256: hex(index + 1),
  promptSha256: hex(index + 5),
  requestSha256: hex(index + 9),
  cacheHit: false,
});
const cleanup = () => ({
  fixtureExited: true,
  residualFixtureWindows: 0,
  backendStopped: true,
  fetchRestored: true,
  tempRemoved: true,
});

function row(
  caseId: (typeof LONG_HORIZON_MULTI_CASE_IDS)[number],
  arm: LongHorizonMultiCaseRow['arm'],
  ok: boolean,
  run = 1,
  requestCount = 2,
): LongHorizonMultiCaseRow {
  const definition = getLongHorizonMultiCaseDefinition(caseId);
  const actions = Array.from({ length: ok ? 8 : 6 }, (_, index) => ({
    kind: index % 2 === 0 ? 'type' : 'click',
    label: index % 2 === 0 ? 'NAME' : 'NEXT STEP',
    outcome: 'progress',
  }));
  const expected = expectedLongHorizonMultiCaseResult(caseId);
  return {
    caseId,
    family: LONG_HORIZON_MULTI_FAMILY,
    run,
    arm,
    ok,
    stepCount: actions.length,
    requestFailures: 0,
    actions,
    requests: Array.from({ length: requestCount }, (_, index) => request(index + 1)),
    semanticUpdate: { applied: true, observedAtStep: 2 },
    ...(arm === 'stage-aware-local-grounding' ? {
      localGrounding: { assessedFrames: 3, sufficientFrames: 1, skippedFrames: 1 },
    } : {}),
    recoveredStages: (arm === 'stage-aware' || arm === 'stage-aware-local-grounding') && ok
      ? [...definition.recoveryStageIds] : [],
    repeatedCompletedStage: false,
    finalState: {
      status: ok ? 'pass' : 'error',
      ...(ok ? { partialScore: { passed: 3, total: 3, score: 1 } } : {}),
    },
    fixture: ok
      ? { stage: 3, ...expected, resultSha256: longHorizonMultiCaseResultSha256(caseId) }
      : { stage: 3, name: 'ALPHA', amount: '100', saved: true, resultSha256: hex(99) },
    cleanup: cleanup(),
  };
}

function allRows(runs = 3): LongHorizonMultiCaseRow[] {
  const rows: LongHorizonMultiCaseRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const caseId of LONG_HORIZON_MULTI_CASE_IDS) {
      for (const arm of LONG_HORIZON_MULTI_ARMS) rows.push(row(caseId, arm, arm === 'stage-aware', run));
    }
  }
  return rows;
}

function allCostRows(runs = 3): LongHorizonMultiCaseRow[] {
  const rows: LongHorizonMultiCaseRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const caseId of LONG_HORIZON_MULTI_CASE_IDS) {
      for (const arm of LONG_HORIZON_MULTI_COST_ARMS) {
        const candidate = arm === 'stage-aware-local-grounding';
        rows.push(row(caseId, arm, arm !== 'baseline', run, candidate ? 1 : 2));
      }
    }
  }
  return rows;
}

function summaries(rows: readonly LongHorizonMultiCaseRow[], arms: readonly string[] = LONG_HORIZON_MULTI_ARMS) {
  return Object.fromEntries(arms.map(arm => [arm, summarizeLongHorizonMultiCaseArm(rows, arm)]));
}

test('long-horizon multi-case core: definitions, updates and exact results are deterministic', () => {
  assert.deepEqual([...LONG_HORIZON_MULTI_CASE_IDS], [
    'name-amendment-stage2',
    'amount-amendment-stage3',
    'late-name-amendment-stage3',
    'dual-amendment-stage3',
  ]);
  assert.deepEqual([...LONG_HORIZON_MULTI_SEARCH_CASE_IDS], ['name-amendment-stage2', 'amount-amendment-stage3']);
  assert.deepEqual([...LONG_HORIZON_MULTI_VALIDATION_CASE_IDS], ['late-name-amendment-stage3']);
  assert.deepEqual([...LONG_HORIZON_MULTI_TEST_CASE_IDS], ['dual-amendment-stage3']);
  const name = getLongHorizonMultiCaseDefinition('name-amendment-stage2');
  const amount = getLongHorizonMultiCaseDefinition('amount-amendment-stage3');
  const late = getLongHorizonMultiCaseDefinition('late-name-amendment-stage3');
  const dual = getLongHorizonMultiCaseDefinition('dual-amendment-stage3');
  assert.equal(name.injectAtStage, 2);
  assert.equal(name.stagePlan.stages[0]!.recoveryActions?.length, 3);
  assert.equal(amount.injectAtStage, 3);
  assert.equal(amount.stagePlan.stages[1]!.recoveryActions?.length, 3);
  assert.equal(late.stagePlan.stages[0]!.recoveryActions?.length, 4);
  assert.equal(late.stagePlan.stages[1]!.recoveryActions?.length, 1);
  const lateAmountAction = late.stagePlan.stages[1]!.recoveryActions?.[0];
  assert.equal(lateAmountAction?.kind, 'click');
  assert.equal(lateAmountAction?.kind === 'click' ? lateAmountAction.label : null, 'NEXT AMOUNT');
  assert.equal(dual.stagePlan.stages[0]!.recoveryActions?.length, 4);
  assert.equal(dual.stagePlan.stages[1]!.recoveryActions?.[0]?.kind, 'type');
  assert.equal(amount.stagePlan.stages[1]!.recoveryActions?.[0]?.criterionIndex, undefined);
  assert.equal(late.stagePlan.stages[0]!.recoveryActions?.[0]?.criterionIndex, undefined);
  assert.equal(dual.stagePlan.stages[0]!.recoveryActions?.[0]?.criterionIndex, undefined);
  const update = makeLongHorizonMultiCaseUpdate('dual-amendment-stage3', 1234);
  assert.deepEqual(update.amendments.map(item => item.index), [0, 2]);
  assert.deepEqual(update.invalidate, [1, 3]);
  assert.deepEqual(makeLongHorizonMultiCaseUpdate('late-name-amendment-stage3', 1234).invalidate, [1, 3]);
  assert.throws(() => makeLongHorizonMultiCaseUpdate('dual-amendment-stage3', -1), /timestamp/);
  assert.deepEqual(expectedLongHorizonMultiCaseResult('dual-amendment-stage3'), { name: 'BETA', amount: '200', saved: true });
  assert.equal(longHorizonMultiCaseResultBytes('dual-amendment-stage3').toString('utf8'), JSON.stringify({ name: 'BETA', amount: '200', saved: true }, null, 2) + '\n');
  assert.match(longHorizonMultiCaseResultSha256('dual-amendment-stage3'), /^[a-f0-9]{64}$/);
});

test('long-horizon multi-case core: rows validate, summarize and digest deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateLongHorizonMultiCaseRows(rows), true);
  const baseline = summarizeLongHorizonMultiCaseArm(rows, 'baseline');
  const candidate = summarizeLongHorizonMultiCaseArm(rows, 'stage-aware');
  assert.equal(baseline.observations, 12);
  assert.equal(baseline.successes, 0);
  assert.equal(candidate.observations, 12);
  assert.equal(candidate.successes, 12);
  assert.equal(candidate.recoveryObservations, 12);
  const digest = longHorizonMultiCaseEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, longHorizonMultiCaseEvidenceDigest(allRows(3)));
  assert.equal(validateLongHorizonMultiCaseRows(rows, LONG_HORIZON_MULTI_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 3), true);
  assert.throws(
    () => validateLongHorizonMultiCaseRows(rows.slice(1), LONG_HORIZON_MULTI_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 3),
    /incomplete/,
  );
  const changed = structuredClone(rows);
  changed[0]!.requestFailures = 1;
  assert.notEqual(longHorizonMultiCaseEvidenceDigest(changed), digest);
});

test('long-horizon multi-case core: final truth and recovery evidence cannot be laundered', () => {
  const rows = allRows(1);
  const missingRecovery = structuredClone(rows);
  missingRecovery.find(item => item.arm === 'stage-aware' && item.caseId === 'dual-amendment-stage3')!.recoveredStages = ['name'];
  assert.throws(() => validateLongHorizonMultiCaseRows(missingRecovery), /required recovery evidence/);
  const wrongTruth = structuredClone(rows);
  wrongTruth.find(item => item.arm === 'stage-aware' && item.caseId === 'amount-amendment-stage3')!.fixture.amount = '100';
  assert.throws(() => validateLongHorizonMultiCaseRows(wrongTruth), /exact fixture truth/);
  const duplicate = structuredClone(rows);
  duplicate.push(duplicate[0]!);
  assert.throws(() => validateLongHorizonMultiCaseRows(duplicate), /valid and unique/);
});

test('long-horizon multi-case core: campaign keeps search, validation and test isolated', () => {
  const rows = allRows(3);
  const campaign = assessLongHorizonMultiCaseCampaign(summaries(rows), rows);
  assert.equal(campaign.status, 'PASS');
  assert.equal(campaign.selectionStatus, 'PASS');
  assert.equal(campaign.search.status, 'PASS');
  assert.equal(campaign.validation.status, 'PASS');
  assert.equal(campaign.test.status, 'PASS');
  assert.equal(campaign.topLevelGoalComplete, false);

  const sealedRows = rows.filter(row => row.caseId !== 'dual-amendment-stage3');
  const sealed = assessLongHorizonMultiCaseCampaign(summaries(sealedRows), sealedRows);
  assert.equal(sealed.selectionStatus, 'PASS');
  assert.equal(sealed.test.status, 'INCONCLUSIVE');
  assert.equal(sealed.status, 'INCONCLUSIVE');
  assert.ok(sealed.test.reasonCodes.includes('not-evaluated'));

  const testFailure = structuredClone(rows);
  const target = testFailure.find(item => item.arm === 'stage-aware' && item.caseId === 'dual-amendment-stage3')!;
  target.ok = false;
  target.finalState.status = 'fail';
  target.fixture.resultSha256 = hex(88);
  const failedCampaign = assessLongHorizonMultiCaseCampaign(summaries(testFailure), testFailure);
  assert.equal(failedCampaign.selectionStatus, 'PASS');
  assert.equal(failedCampaign.test.status, 'FAIL');
  assert.equal(failedCampaign.status, 'FAIL');

  const dirtyTest = structuredClone(rows);
  dirtyTest.find(item => item.caseId === 'dual-amendment-stage3')!.cleanup.tempRemoved = false;
  const searchOnly = assessLongHorizonMultiCaseEvidence(summaries(dirtyTest), dirtyTest, LONG_HORIZON_MULTI_SEARCH_CASE_IDS);
  assert.equal(searchOnly.status, 'PASS');
  const dirtyCampaign = assessLongHorizonMultiCaseCampaign(summaries(dirtyTest), dirtyTest);
  assert.equal(dirtyCampaign.search.status, 'PASS');
  assert.equal(dirtyCampaign.test.status, 'FAIL');
});

test('long-horizon multi-case core: candidate regression and all-pass baselines fail closed', () => {
  const rows = allRows(1);
  const regression = structuredClone(rows);
  const candidate = regression.find(item => item.arm === 'stage-aware' && item.caseId === 'late-name-amendment-stage3')!;
  candidate.ok = false;
  candidate.finalState.status = 'fail';
  candidate.fixture.resultSha256 = hex(77);
  assert.equal(assessLongHorizonMultiCaseCampaign(summaries(regression), regression).status, 'FAIL');

  const bothPass = allRows(1).map(item => item.arm === 'baseline' ? row(item.caseId, 'baseline', true, item.run) : item);
  const assessment = assessLongHorizonMultiCaseEvidence(summaries(bothPass), bothPass);
  assert.equal(assessment.status, 'INCONCLUSIVE');
});

test('long-horizon multi-case core: three-arm cost matrix is complete, deterministic and summarized', () => {
  const rows = allCostRows(3);
  assert.equal(rows.length, 36);
  assert.equal(validateLongHorizonMultiCaseRows(rows, LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 3), true);
  const candidate = summarizeLongHorizonMultiCaseArm(rows, 'stage-aware-local-grounding');
  assert.equal(candidate.observations, 12);
  assert.equal(candidate.successes, 12);
  assert.equal(candidate.localGroundingAssessedFrames, 36);
  assert.equal(candidate.localGroundingSkippedFrames, 12);
  const digest = longHorizonMultiCaseEvidenceDigest(rows, LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 3);
  assert.equal(digest, longHorizonMultiCaseEvidenceDigest(allCostRows(3), LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 3));
  assert.throws(
    () => validateLongHorizonMultiCaseRows(rows.slice(1), LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 3),
    /incomplete/,
  );
});

test('long-horizon multi-case core: third-arm recovery and local grounding evidence fail closed', () => {
  const rows = allCostRows(1);
  const missingRecovery = structuredClone(rows);
  missingRecovery.find(item => item.arm === 'stage-aware-local-grounding' && item.caseId === 'dual-amendment-stage3')!.recoveredStages = ['name'];
  assert.throws(
    () => validateLongHorizonMultiCaseRows(missingRecovery, LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 1),
    /required recovery evidence/,
  );
  const missingLocalGrounding = structuredClone(rows);
  delete missingLocalGrounding.find(item => item.arm === 'stage-aware-local-grounding')!.localGrounding;
  assert.throws(
    () => validateLongHorizonMultiCaseRows(missingLocalGrounding, LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 1),
    /lacks local grounding evidence/,
  );
  const invalidLocalGrounding = structuredClone(rows);
  invalidLocalGrounding.find(item => item.arm === 'stage-aware-local-grounding')!.localGrounding!.skippedFrames = 2;
  assert.throws(
    () => validateLongHorizonMultiCaseRows(invalidLocalGrounding, LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 1),
    /invalid long-horizon multi-case local grounding evidence/,
  );
});

test('long-horizon multi-case core: cost benefit requires success, observed skips and strict request/token reduction', () => {
  const rows = allCostRows(3);
  const summary = summaries(rows, LONG_HORIZON_MULTI_COST_ARMS);
  const assessment = assessLongHorizonMultiCaseCostEvidence(summary, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.referenceAllPass, true);
  assert.equal(assessment.candidateAllPass, true);
  assert.equal(assessment.localGroundingObserved, true);
  assert.equal(assessment.requestsReduced, true);
  assert.equal(assessment.tokensReduced, true);
  assert.ok(assessment.requestDelta! < 0);
  assert.ok(assessment.tokenDelta! < 0);

  const noCostReduction = structuredClone(rows);
  for (const item of noCostReduction) {
    if (item.arm === 'stage-aware-local-grounding') item.requests = [request(1), request(2)];
  }
  const costFailure = assessLongHorizonMultiCaseCostEvidence(summaries(noCostReduction, LONG_HORIZON_MULTI_COST_ARMS), noCostReduction);
  assert.equal(costFailure.status, 'FAIL');
  assert.ok(costFailure.reasonCodes.includes('requests-not-reduced'));
  assert.ok(costFailure.reasonCodes.includes('tokens-not-reduced'));

  const noSkip = structuredClone(rows);
  noSkip.find(item => item.arm === 'stage-aware-local-grounding')!.localGrounding!.skippedFrames = 0;
  const skipFailure = assessLongHorizonMultiCaseCostEvidence(summaries(noSkip, LONG_HORIZON_MULTI_COST_ARMS), noSkip);
  assert.equal(skipFailure.status, 'FAIL');
  assert.ok(skipFailure.reasonCodes.includes('local-grounding-not-observed'));

  const candidateFailure = structuredClone(rows);
  const failed = candidateFailure.find(item => item.arm === 'stage-aware-local-grounding' && item.caseId === 'dual-amendment-stage3')!;
  failed.ok = false;
  failed.finalState.status = 'fail';
  assert.equal(assessLongHorizonMultiCaseCostEvidence(summaries(candidateFailure, LONG_HORIZON_MULTI_COST_ARMS), candidateFailure).status, 'FAIL');

  const requestFailure = structuredClone(rows);
  requestFailure.find(item => item.arm === 'stage-aware-local-grounding')!.requestFailures = 1;
  const requestAssessment = assessLongHorizonMultiCaseCostEvidence(summaries(requestFailure, LONG_HORIZON_MULTI_COST_ARMS), requestFailure);
  assert.equal(requestAssessment.status, 'FAIL');
  assert.ok(requestAssessment.reasonCodes.includes('request-failure'));
});

test('long-horizon multi-case core: cost campaign keeps search, validation and test isolated', () => {
  const rows = allCostRows(3);
  const campaign = assessLongHorizonMultiCaseCostCampaign(summaries(rows, LONG_HORIZON_MULTI_COST_ARMS), rows);
  assert.equal(campaign.status, 'PASS');
  assert.equal(campaign.selectionStatus, 'PASS');
  assert.equal(campaign.stageAware.status, 'PASS');
  assert.equal(campaign.cost.overall.status, 'PASS');

  const sealedRows = rows.filter(item => item.caseId !== 'dual-amendment-stage3');
  const sealed = assessLongHorizonMultiCaseCostCampaign(summaries(sealedRows, LONG_HORIZON_MULTI_COST_ARMS), sealedRows);
  assert.equal(sealed.selectionStatus, 'PASS');
  assert.equal(sealed.status, 'INCONCLUSIVE');
  assert.equal(sealed.cost.test.status, 'INCONCLUSIVE');

  const validationFailure = structuredClone(rows);
  const invalid = validationFailure.find(item => item.arm === 'stage-aware-local-grounding' && item.caseId === 'late-name-amendment-stage3')!;
  invalid.ok = false;
  invalid.finalState.status = 'fail';
  const blocked = assessLongHorizonMultiCaseCostCampaign(summaries(validationFailure, LONG_HORIZON_MULTI_COST_ARMS), validationFailure);
  assert.equal(blocked.selectionStatus, 'FAIL');
  assert.equal(blocked.status, 'FAIL');

  const testFailure = structuredClone(rows);
  const invalidTest = testFailure.find(item => item.arm === 'stage-aware-local-grounding' && item.caseId === 'dual-amendment-stage3')!;
  invalidTest.ok = false;
  invalidTest.finalState.status = 'fail';
  const failed = assessLongHorizonMultiCaseCostCampaign(summaries(testFailure, LONG_HORIZON_MULTI_COST_ARMS), testFailure);
  assert.equal(failed.selectionStatus, 'PASS');
  assert.equal(failed.status, 'FAIL');
  assert.equal(failed.cost.overall.status, 'FAIL');
});
