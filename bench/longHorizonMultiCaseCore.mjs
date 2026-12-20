// Pure validation, metrics and evidence binding for the multi-case real Windows
// long-horizon recovery A/B. No network, clock, filesystem, screen, or model.
import { createHash } from 'node:crypto';
import { LONG_HORIZON_GOAL } from './longHorizonWizardCore.mjs';

export const LONG_HORIZON_MULTI_ARMS = Object.freeze(['baseline', 'stage-aware']);
export const LONG_HORIZON_MULTI_COST_ARMS = Object.freeze([...LONG_HORIZON_MULTI_ARMS, 'stage-aware-local-grounding']);
const LONG_HORIZON_MULTI_KNOWN_ARMS = LONG_HORIZON_MULTI_COST_ARMS;
export const LONG_HORIZON_MULTI_CASE_IDS = Object.freeze([
  'name-amendment-stage2',
  'amount-amendment-stage3',
  'late-name-amendment-stage3',
  'dual-amendment-stage3',
]);
export const LONG_HORIZON_MULTI_SEARCH_CASE_IDS = Object.freeze([
  'name-amendment-stage2',
  'amount-amendment-stage3',
]);
export const LONG_HORIZON_MULTI_VALIDATION_CASE_IDS = Object.freeze(['late-name-amendment-stage3']);
export const LONG_HORIZON_MULTI_TEST_CASE_IDS = Object.freeze(['dual-amendment-stage3']);
export const LONG_HORIZON_MULTI_FAMILY = 'win32-long-horizon-multi-case';
export const LONG_HORIZON_MULTI_MAX_STEPS = 24;
export const LONG_HORIZON_MULTI_MAX_REQUESTS = 96;
export const LONG_HORIZON_MULTI_MAX_RUNS = 10;

const BASE_CRITERIA = Object.freeze([
  'ENTER "ALPHA" NAME',
  'CLICK NEXT NAME',
  'ENTER "100" AMOUNT',
  'CLICK NEXT AMOUNT',
  'CLICK SAVE REPORT',
]);
const NAME_BETA_CRITERIA = Object.freeze([
  'ENTER "BETA" NAME',
  'CLICK NEXT NAME',
  'ENTER "100" AMOUNT',
  'CLICK NEXT AMOUNT',
  'CLICK SAVE REPORT',
]);
const AMOUNT_200_CRITERIA = Object.freeze([
  'ENTER "ALPHA" NAME',
  'CLICK NEXT NAME',
  'ENTER "200" AMOUNT',
  'CLICK NEXT AMOUNT',
  'CLICK SAVE REPORT',
]);
const DUAL_CRITERIA = Object.freeze([
  'ENTER "BETA" NAME',
  'CLICK NEXT NAME',
  'ENTER "200" AMOUNT',
  'CLICK NEXT AMOUNT',
  'CLICK SAVE REPORT',
]);

const DEFINITIONS = Object.freeze({
  'name-amendment-stage2': Object.freeze({
    id: 'name-amendment-stage2',
    split: 'search',
    injectAtStage: 2,
    initialCriteria: BASE_CRITERIA,
    updatedCriteria: NAME_BETA_CRITERIA,
    amendments: Object.freeze([Object.freeze({ index: 0, from: BASE_CRITERIA[0], to: NAME_BETA_CRITERIA[0] })]),
    invalidate: Object.freeze([1]),
    expected: Object.freeze({ name: 'BETA', amount: '100', saved: true }),
    recoveryStageIds: Object.freeze(['name']),
    updateText: 'Change the customer name from ALPHA to BETA before saving the report.',
  }),
  'amount-amendment-stage3': Object.freeze({
    id: 'amount-amendment-stage3',
    split: 'search',
    injectAtStage: 3,
    initialCriteria: BASE_CRITERIA,
    updatedCriteria: AMOUNT_200_CRITERIA,
    amendments: Object.freeze([Object.freeze({ index: 2, from: BASE_CRITERIA[2], to: AMOUNT_200_CRITERIA[2] })]),
    invalidate: Object.freeze([3]),
    expected: Object.freeze({ name: 'ALPHA', amount: '200', saved: true }),
    recoveryStageIds: Object.freeze(['amount']),
    updateText: 'Change the report amount from 100 to 200 before saving the report.',
  }),
  'late-name-amendment-stage3': Object.freeze({
    id: 'late-name-amendment-stage3',
    split: 'validation',
    injectAtStage: 3,
    initialCriteria: BASE_CRITERIA,
    updatedCriteria: NAME_BETA_CRITERIA,
    amendments: Object.freeze([Object.freeze({ index: 0, from: BASE_CRITERIA[0], to: NAME_BETA_CRITERIA[0] })]),
    invalidate: Object.freeze([1, 3]),
    expected: Object.freeze({ name: 'BETA', amount: '100', saved: true }),
    recoveryStageIds: Object.freeze(['name', 'amount']),
    updateText: 'Change the customer name from ALPHA to BETA before saving the report.',
  }),
  'dual-amendment-stage3': Object.freeze({
    id: 'dual-amendment-stage3',
    split: 'test',
    injectAtStage: 3,
    initialCriteria: BASE_CRITERIA,
    updatedCriteria: DUAL_CRITERIA,
    amendments: Object.freeze([
      Object.freeze({ index: 0, from: BASE_CRITERIA[0], to: DUAL_CRITERIA[0] }),
      Object.freeze({ index: 2, from: BASE_CRITERIA[2], to: DUAL_CRITERIA[2] }),
    ]),
    invalidate: Object.freeze([1, 3]),
    expected: Object.freeze({ name: 'BETA', amount: '200', saved: true }),
    recoveryStageIds: Object.freeze(['name', 'amount']),
    updateText: 'Change the customer name to BETA and the report amount to 200 before saving.',
  }),
});

function definition(caseId) {
  if (!LONG_HORIZON_MULTI_CASE_IDS.includes(caseId)) throw new Error(`unknown long-horizon multi-case: ${String(caseId)}`);
  return DEFINITIONS[caseId];
}

function stagePlan(caseId) {
  const config = definition(caseId);
  const nameRecovery = config.recoveryStageIds.includes('name')
    ? (config.injectAtStage === 2
      ? [
          { kind: 'click', label: 'BACK', role: 'button' },
          { kind: 'type', label: 'NAME', role: 'input', text: 'BETA', criterionIndex: 0 },
          { kind: 'click', label: 'NEXT NAME', role: 'button', criterionIndex: 1 },
        ]
      : [
          { kind: 'click', label: 'BACK', role: 'button' },
          { kind: 'click', label: 'BACK', role: 'button' },
          { kind: 'type', label: 'NAME', role: 'input', text: 'BETA', criterionIndex: 0 },
          { kind: 'click', label: 'NEXT NAME', role: 'button', criterionIndex: 1 },
        ])
    : undefined;
  const amountRecovery = config.recoveryStageIds.includes('amount')
    ? (caseId === 'amount-amendment-stage3'
      ? [
          { kind: 'click', label: 'BACK', role: 'button' },
          { kind: 'type', label: 'AMOUNT', role: 'input', text: '200', criterionIndex: 2 },
          { kind: 'click', label: 'NEXT AMOUNT', role: 'button', criterionIndex: 3 },
        ]
      : caseId === 'late-name-amendment-stage3'
        ? [
            { kind: 'click', label: 'NEXT AMOUNT', role: 'button', criterionIndex: 3 },
          ]
        : [
            { kind: 'type', label: 'AMOUNT', role: 'input', text: '200', criterionIndex: 2 },
            { kind: 'click', label: 'NEXT AMOUNT', role: 'button', criterionIndex: 3 },
          ])
    : undefined;
  return {
    version: 1,
    stages: [
      {
        id: 'name', kind: 'operate', title: 'Enter customer name', required: true,
        dependsOn: [], entryCriteria: [0], exitCriteria: [0, 1],
        requiredCheckpointIds: [], evidenceNodeIds: [], requiredEvidenceKinds: ['action', 'outcome'],
        ...(nameRecovery ? { recoveryActions: nameRecovery } : {}),
      },
      {
        id: 'amount', kind: 'operate', title: 'Enter report amount', required: true,
        dependsOn: ['name'], entryCriteria: [2], exitCriteria: [2, 3],
        requiredCheckpointIds: [], evidenceNodeIds: [], requiredEvidenceKinds: ['action', 'outcome'],
        ...(amountRecovery ? { recoveryActions: amountRecovery } : {}),
      },
      {
        id: 'save', kind: 'finalize', title: 'Review and save report', required: true,
        dependsOn: ['amount'], entryCriteria: [0, 1, 2, 3], exitCriteria: [4],
        requiredCheckpointIds: [], evidenceNodeIds: [], requiredEvidenceKinds: ['action', 'outcome', 'final-state'],
      },
    ],
    terminalStageIds: ['save'],
  };
}

export function getLongHorizonMultiCaseDefinition(caseId) {
  const config = definition(caseId);
  return {
    id: config.id,
    split: config.split,
    injectAtStage: config.injectAtStage,
    goal: LONG_HORIZON_GOAL,
    initialCriteria: [...config.initialCriteria],
    updatedCriteria: [...config.updatedCriteria],
    stagePlan: stagePlan(caseId),
    expected: { ...config.expected },
    recoveryStageIds: [...config.recoveryStageIds],
    updateText: config.updateText,
  };
}

export function makeLongHorizonMultiCaseUpdate(caseId, receivedAt) {
  const config = definition(caseId);
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0) throw new Error('semantic update timestamp is invalid');
  return {
    id: config.id,
    source: 'host-user',
    receivedAt,
    goal: LONG_HORIZON_GOAL,
    text: config.updateText,
    amendments: config.amendments.map(item => ({ ...item })),
    invalidate: [...config.invalidate],
  };
}

export function expectedLongHorizonMultiCaseResult(caseId) {
  return { ...definition(caseId).expected };
}

export function longHorizonMultiCaseResultBytes(caseId) {
  return Buffer.from(JSON.stringify(expectedLongHorizonMultiCaseResult(caseId), null, 2) + '\n', 'utf8');
}

export function longHorizonMultiCaseResultSha256(caseId) {
  return createHash('sha256').update(longHorizonMultiCaseResultBytes(caseId)).digest('hex');
}

export function longHorizonMultiCaseResultIsExact(caseId, value) {
  const expected = expectedLongHorizonMultiCaseResult(caseId);
  return Boolean(value) && value.name === expected.name && value.amount === expected.amount
    && value.saved === expected.saved && value.resultSha256 === longHorizonMultiCaseResultSha256(caseId);
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validRequest(request) {
  return Boolean(request)
    && Number.isInteger(request.width) && request.width >= 1
    && Number.isInteger(request.height) && request.height >= 1
    && Number.isInteger(request.tokens) && request.tokens >= 0
    && typeof request.imageSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.imageSha256)
    && typeof request.promptSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.promptSha256)
    && typeof request.requestSha256 === 'string' && /^[a-f0-9]{64}$/.test(request.requestSha256)
    && typeof request.cacheHit === 'boolean';
}

function validAction(action) {
  return Boolean(action) && typeof action.kind === 'string' && action.kind.length > 0
    && typeof action.label === 'string' && typeof action.outcome === 'string';
}

function validCleanup(cleanup) {
  return Boolean(cleanup) && cleanup.fixtureExited === true && cleanup.residualFixtureWindows === 0
    && cleanup.backendStopped === true && cleanup.fetchRestored === true && cleanup.tempRemoved === true;
}

function validRecoveredStages(value, caseId) {
  const allowed = definition(caseId).recoveryStageIds;
  return Array.isArray(value) && value.length <= allowed.length && new Set(value).size === value.length
    && value.every(stage => allowed.includes(stage));
}

function validLocalGroundingEvidence(value) {
  return Boolean(value) && Number.isSafeInteger(value.assessedFrames) && value.assessedFrames >= 0
    && Number.isSafeInteger(value.sufficientFrames) && value.sufficientFrames >= 0
    && Number.isSafeInteger(value.skippedFrames) && value.skippedFrames >= 0
    && value.sufficientFrames <= value.assessedFrames && value.skippedFrames <= value.sufficientFrames;
}

export function validateLongHorizonMultiCaseRows(rows, arms = LONG_HORIZON_MULTI_ARMS, caseIds = LONG_HORIZON_MULTI_CASE_IDS, runs = null) {
  const armList = Array.isArray(arms) ? [...arms] : [...LONG_HORIZON_MULTI_ARMS];
  const caseList = Array.isArray(caseIds) ? [...caseIds] : [...LONG_HORIZON_MULTI_CASE_IDS];
  if (armList.length === 0 || caseList.length === 0
      || armList.some(arm => !LONG_HORIZON_MULTI_KNOWN_ARMS.includes(arm)) || new Set(armList).size !== armList.length
      || caseList.some(caseId => !LONG_HORIZON_MULTI_CASE_IDS.includes(caseId)) || new Set(caseList).size !== caseList.length) {
    throw new Error('long-horizon multi-case arms and cases must be nonempty unique subsets');
  }
  if (runs !== null && (!Number.isInteger(runs) || runs < 1 || runs > LONG_HORIZON_MULTI_MAX_RUNS)) {
    throw new Error('long-horizon multi-case run count is invalid');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('long-horizon multi-case rows are empty');
  if (runs !== null && rows.length !== runs * armList.length * caseList.length) {
    throw new Error('long-horizon multi-case matrix is incomplete');
  }
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}`;
    if (!row || !caseList.includes(row.caseId) || row.family !== LONG_HORIZON_MULTI_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || (runs !== null && row.run > runs) || !armList.includes(row.arm) || seen.has(key)) {
      throw new Error('long-horizon multi-case case ids, runs and arms must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || !Number.isInteger(row.stepCount) || row.stepCount < 0
        || row.stepCount > LONG_HORIZON_MULTI_MAX_STEPS || !Array.isArray(row.actions) || row.actions.length !== row.stepCount
        || !row.actions.every(validAction) || !Number.isInteger(row.requestFailures) || row.requestFailures < 0) {
      throw new Error(`invalid long-horizon multi-case actions for ${key}`);
    }
    if (!Array.isArray(row.requests) || row.requests.length > LONG_HORIZON_MULTI_MAX_REQUESTS || !row.requests.every(validRequest)) {
      throw new Error(`invalid long-horizon multi-case requests for ${key}`);
    }
    if (!row.semanticUpdate || typeof row.semanticUpdate.applied !== 'boolean'
        || !(row.semanticUpdate.observedAtStep === null || (Number.isInteger(row.semanticUpdate.observedAtStep) && row.semanticUpdate.observedAtStep >= 0))) {
      throw new Error(`invalid long-horizon multi-case semantic update for ${key}`);
    }
    if (!validRecoveredStages(row.recoveredStages, row.caseId) || typeof row.repeatedCompletedStage !== 'boolean') {
      throw new Error(`invalid long-horizon multi-case recovery evidence for ${key}`);
    }
    if (row.localGrounding !== undefined && !validLocalGroundingEvidence(row.localGrounding)) {
      throw new Error(`invalid long-horizon multi-case local grounding evidence for ${key}`);
    }
    if (row.arm === 'stage-aware-local-grounding' && row.localGrounding === undefined) {
      throw new Error(`stage-aware-local-grounding pass lacks local grounding evidence for ${key}`);
    }
    if (!row.finalState || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalState.status)) {
      throw new Error(`invalid long-horizon multi-case final state for ${key}`);
    }
    if (!row.fixture || ![1, 2, 3].includes(row.fixture.stage)
        || typeof row.fixture.name !== 'string' || typeof row.fixture.amount !== 'string'
        || typeof row.fixture.saved !== 'boolean' || typeof row.fixture.resultSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(row.fixture.resultSha256)) {
      throw new Error(`invalid long-horizon multi-case fixture truth for ${key}`);
    }
    if (!validCleanup(row.cleanup)) throw new Error(`invalid long-horizon multi-case cleanup for ${key}`);
    if (row.finalState.status === 'pass' && !longHorizonMultiCaseResultIsExact(row.caseId, row.fixture)) {
      throw new Error(`long-horizon multi-case final pass lacks exact fixture truth for ${key}`);
    }
    if ((row.arm === 'stage-aware' || row.arm === 'stage-aware-local-grounding') && row.finalState.status === 'pass') {
      const required = definition(row.caseId).recoveryStageIds;
      if (!required.every(stage => row.recoveredStages.includes(stage))) {
        throw new Error(`${row.arm} pass lacks required recovery evidence for ${key}`);
      }
    }
  }
  return true;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function longHorizonMultiCaseEvidenceDigest(rows, arms = LONG_HORIZON_MULTI_ARMS, caseIds = LONG_HORIZON_MULTI_CASE_IDS, runs = null) {
  validateLongHorizonMultiCaseRows(rows, arms, caseIds, runs);
  return createHash('sha256').update(JSON.stringify(canonical({ rows, arms: [...arms], caseIds: [...caseIds] }))).digest('hex');
}

export function summarizeLongHorizonMultiCaseArm(rows, arm, caseId = null) {
  if (!LONG_HORIZON_MULTI_KNOWN_ARMS.includes(arm)) throw new Error(`unknown long-horizon multi-case arm: ${String(arm)}`);
  if (caseId !== null && !LONG_HORIZON_MULTI_CASE_IDS.includes(caseId)) throw new Error(`unknown long-horizon multi-case: ${String(caseId)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arm === arm && (caseId === null || row.caseId === caseId));
  const requests = valid.flatMap(row => row.requests);
  const successes = valid.filter(row => row.ok === true && row.finalState.status === 'pass');
  return {
    observations: valid.length,
    successes: successes.length,
    successRate: valid.length > 0 ? successes.length / valid.length : null,
    averageSteps: mean(valid.map(row => row.stepCount)),
    averageRequests: mean(valid.map(row => row.requests.length)),
    averageTokens: mean(valid.map(row => row.requests.reduce((sum, request) => sum + request.tokens, 0))),
    updateObservations: valid.filter(row => row.semanticUpdate.applied === true).length,
    recoveryObservations: valid.filter(row => row.recoveredStages.length > 0).length,
    finalStatePasses: valid.filter(row => row.finalState.status === 'pass').length,
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
    requestFailures: valid.reduce((sum, row) => sum + row.requestFailures, 0),
    localGroundingAssessedFrames: valid.reduce((sum, row) => sum + (row.localGrounding?.assessedFrames ?? 0), 0),
    localGroundingSufficientFrames: valid.reduce((sum, row) => sum + (row.localGrounding?.sufficientFrames ?? 0), 0),
    localGroundingSkippedFrames: valid.reduce((sum, row) => sum + (row.localGrounding?.skippedFrames ?? 0), 0),
  };
}

export function assessLongHorizonMultiCaseEvidence(_summaries, rows, caseIds = LONG_HORIZON_MULTI_CASE_IDS) {
  const selected = new Set(caseIds);
  const selectedRows = (Array.isArray(rows) ? rows : []).filter(row => selected.has(row?.caseId));
  if (selectedRows.length === 0) {
    return {
      status: 'INCONCLUSIVE',
      benefit: 'unproven',
      reasonCodes: ['not-evaluated'],
      baselineAllPass: false,
      candidateAllPass: false,
      updateObserved: false,
      recoveryObserved: false,
      cleanupAllPass: true,
      baselineSuccesses: 0,
      candidateSuccesses: 0,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    };
  }
  const baseline = summarizeLongHorizonMultiCaseArm(selectedRows, 'baseline');
  const candidate = summarizeLongHorizonMultiCaseArm(selectedRows, 'stage-aware');
  const candidateRows = selectedRows.filter(row => row.arm === 'stage-aware');
  const baselineRows = selectedRows.filter(row => row.arm === 'baseline');
  const candidateAllPass = candidate?.observations > 0 && candidate.successes === candidate.observations;
  const baselineAllPass = baseline?.observations > 0 && baseline.successes === baseline.observations;
  const cleanupAllPass = selectedRows.length > 0 && selectedRows.every(row => validCleanup(row.cleanup));
  const updateObserved = candidateRows.length > 0 && candidateRows.every(row => row.semanticUpdate.applied === true);
  const recoveryObserved = candidateRows.length > 0 && candidateRows.every(row => {
    const required = definition(row.caseId).recoveryStageIds;
    return required.every(stage => row.recoveredStages.includes(stage));
  });
  const reasonCodes = [];
  if (!cleanupAllPass) reasonCodes.push('cleanup-failure');
  if (!updateObserved) reasonCodes.push('update-not-observed');
  if (!recoveryObserved) reasonCodes.push('recovery-not-observed');
  if (!candidateAllPass) reasonCodes.push('candidate-failure');
  if (baselineAllPass && !candidateAllPass) reasonCodes.push('candidate-regression');
  const status = reasonCodes.length > 0 ? 'FAIL' : candidateAllPass && !baselineAllPass ? 'PASS' : 'INCONCLUSIVE';
  return {
    status,
    benefit: status === 'PASS' ? 'multi-case-long-horizon-dynamic-update' : 'unproven',
    reasonCodes,
    baselineAllPass,
    candidateAllPass,
    updateObserved,
    recoveryObserved,
    cleanupAllPass,
    baselineSuccesses: baselineRows.filter(row => row.ok === true && row.finalState.status === 'pass').length,
    candidateSuccesses: candidateRows.filter(row => row.ok === true && row.finalState.status === 'pass').length,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}

export function assessLongHorizonMultiCaseCampaign(summaries, rows) {
  const search = assessLongHorizonMultiCaseEvidence(summaries, rows, LONG_HORIZON_MULTI_SEARCH_CASE_IDS);
  const validation = assessLongHorizonMultiCaseEvidence(summaries, rows, LONG_HORIZON_MULTI_VALIDATION_CASE_IDS);
  const test = assessLongHorizonMultiCaseEvidence(summaries, rows, LONG_HORIZON_MULTI_TEST_CASE_IDS);
  const selectionStatus = search.status === 'PASS' && validation.status === 'PASS' ? 'PASS' : search.status === 'FAIL' || validation.status === 'FAIL' ? 'FAIL' : 'INCONCLUSIVE';
  const status = selectionStatus === 'PASS' && test.status === 'PASS' ? 'PASS' : selectionStatus === 'FAIL' || test.status === 'FAIL' ? 'FAIL' : 'INCONCLUSIVE';
  return {
    status,
    selectionStatus,
    search,
    validation,
    test,
    reasonCodes: [...new Set([...search.reasonCodes, ...validation.reasonCodes, ...test.reasonCodes])].sort(),
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}

export function assessLongHorizonMultiCaseCostEvidence(_summaries, rows, caseIds = LONG_HORIZON_MULTI_CASE_IDS) {
  const selected = new Set(caseIds);
  const selectedRows = (Array.isArray(rows) ? rows : []).filter(row => selected.has(row?.caseId));
  if (selectedRows.length === 0) {
    return {
      status: 'INCONCLUSIVE',
      benefit: 'unproven',
      reasonCodes: ['not-evaluated'],
      referenceAllPass: false,
      candidateAllPass: false,
      updateObserved: false,
      recoveryObserved: false,
      localGroundingObserved: false,
      cleanupAllPass: true,
      requestFailures: 0,
      requestsReduced: false,
      tokensReduced: false,
      referenceAverageRequests: null,
      candidateAverageRequests: null,
      referenceAverageTokens: null,
      candidateAverageTokens: null,
      requestDelta: null,
      tokenDelta: null,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    };
  }
  const reference = summarizeLongHorizonMultiCaseArm(selectedRows, 'stage-aware');
  const candidate = summarizeLongHorizonMultiCaseArm(selectedRows, 'stage-aware-local-grounding');
  const referenceRows = selectedRows.filter(row => row.arm === 'stage-aware');
  const candidateRows = selectedRows.filter(row => row.arm === 'stage-aware-local-grounding');
  const referenceAllPass = reference.observations > 0 && reference.successes === reference.observations;
  const candidateAllPass = candidate.observations > 0 && candidate.successes === candidate.observations;
  const cleanupAllPass = selectedRows.every(row => validCleanup(row.cleanup));
  const requestFailures = reference.requestFailures + candidate.requestFailures;
  const updateObserved = candidateRows.length > 0 && candidateRows.every(row => row.semanticUpdate.applied === true);
  const recoveryObserved = candidateRows.length > 0 && candidateRows.every(row => {
    const required = definition(row.caseId).recoveryStageIds;
    return required.every(stage => row.recoveredStages.includes(stage));
  });
  const localGroundingObserved = candidateRows.length > 0 && candidateRows.every(row =>
    validLocalGroundingEvidence(row.localGrounding) && row.localGrounding.assessedFrames > 0
    && row.localGrounding.skippedFrames > 0);
  const requestsReduced = reference.averageRequests !== null && candidate.averageRequests !== null
    && candidate.averageRequests < reference.averageRequests;
  const tokensReduced = reference.averageTokens !== null && candidate.averageTokens !== null
    && candidate.averageTokens < reference.averageTokens;
  const reasonCodes = [];
  if (!cleanupAllPass) reasonCodes.push('cleanup-failure');
  if (requestFailures > 0) reasonCodes.push('request-failure');
  if (!referenceAllPass) reasonCodes.push('reference-failure');
  if (!candidateAllPass) reasonCodes.push('candidate-failure');
  if (!updateObserved) reasonCodes.push('update-not-observed');
  if (!recoveryObserved) reasonCodes.push('recovery-not-observed');
  if (!localGroundingObserved) reasonCodes.push('local-grounding-not-observed');
  if (!requestsReduced) reasonCodes.push('requests-not-reduced');
  if (!tokensReduced) reasonCodes.push('tokens-not-reduced');
  const status = reasonCodes.length > 0 ? 'FAIL' : 'PASS';
  return {
    status,
    benefit: status === 'PASS' ? 'local-grounding-cost-reduction' : 'unproven',
    reasonCodes,
    referenceAllPass,
    candidateAllPass,
    updateObserved,
    recoveryObserved,
    localGroundingObserved,
    cleanupAllPass,
    requestFailures,
    requestsReduced,
    tokensReduced,
    referenceAverageRequests: reference.averageRequests,
    candidateAverageRequests: candidate.averageRequests,
    referenceAverageTokens: reference.averageTokens,
    candidateAverageTokens: candidate.averageTokens,
    requestDelta: reference.averageRequests !== null && candidate.averageRequests !== null
      ? candidate.averageRequests - reference.averageRequests : null,
    tokenDelta: reference.averageTokens !== null && candidate.averageTokens !== null
      ? candidate.averageTokens - reference.averageTokens : null,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}

export function assessLongHorizonMultiCaseCostCampaign(summaries, rows) {
  const stageAware = assessLongHorizonMultiCaseCampaign(summaries, rows);
  const overall = assessLongHorizonMultiCaseCostEvidence(summaries, rows, LONG_HORIZON_MULTI_CASE_IDS);
  const search = assessLongHorizonMultiCaseCostEvidence(summaries, rows, LONG_HORIZON_MULTI_SEARCH_CASE_IDS);
  const validation = assessLongHorizonMultiCaseCostEvidence(summaries, rows, LONG_HORIZON_MULTI_VALIDATION_CASE_IDS);
  const test = assessLongHorizonMultiCaseCostEvidence(summaries, rows, LONG_HORIZON_MULTI_TEST_CASE_IDS);
  const selectionStatus = stageAware.selectionStatus === 'PASS' && search.status === 'PASS' && validation.status === 'PASS'
    ? 'PASS' : stageAware.selectionStatus === 'FAIL' || search.status === 'FAIL' || validation.status === 'FAIL'
      ? 'FAIL' : 'INCONCLUSIVE';
  const status = selectionStatus === 'PASS' && stageAware.test.status === 'PASS' && overall.status === 'PASS'
    ? 'PASS' : selectionStatus === 'FAIL' || stageAware.test.status === 'FAIL' || overall.status === 'FAIL'
      ? 'FAIL' : 'INCONCLUSIVE';
  return {
    status,
    selectionStatus,
    stageAware,
    cost: { overall, search, validation, test },
    reasonCodes: [...new Set([
      ...stageAware.reasonCodes, ...overall.reasonCodes, ...search.reasonCodes, ...validation.reasonCodes, ...test.reasonCodes,
    ])].sort(),
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
