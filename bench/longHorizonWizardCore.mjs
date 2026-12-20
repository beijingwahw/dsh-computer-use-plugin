// Pure validation, metrics and evidence binding for the real Windows
// long-horizon dynamic-update wizard A/B. No network, clock, filesystem or model.
import { createHash } from 'node:crypto';

export const LONG_HORIZON_ARMS = Object.freeze(['baseline', 'stage-aware']);
export const LONG_HORIZON_MAX_STEPS = 16;
export const LONG_HORIZON_MAX_REQUESTS = 64;
export const LONG_HORIZON_GOAL = 'Enter ALPHA into NAME, enter 100 into AMOUNT, review and save the report';
export const LONG_HORIZON_CRITERIA = Object.freeze([
  'ENTER "ALPHA" NAME',
  'CLICK NEXT NAME',
  'ENTER "100" AMOUNT',
  'CLICK NEXT AMOUNT',
  'CLICK SAVE REPORT',
]);
export const LONG_HORIZON_UPDATED_CRITERIA = Object.freeze([
  'ENTER "BETA" NAME',
  'CLICK NEXT NAME',
  'ENTER "100" AMOUNT',
  'CLICK NEXT AMOUNT',
  'CLICK SAVE REPORT',
]);
export const LONG_HORIZON_STAGE_PLAN = Object.freeze({
  version: 1,
  stages: Object.freeze([
    Object.freeze({
      id: 'name', kind: 'operate', title: 'Enter customer name', required: true,
      dependsOn: Object.freeze([]), entryCriteria: Object.freeze([0]), exitCriteria: Object.freeze([0, 1]),
      requiredCheckpointIds: Object.freeze([]), evidenceNodeIds: Object.freeze([]),
      requiredEvidenceKinds: Object.freeze(['action', 'outcome']),
      recoveryActions: Object.freeze([
        Object.freeze({ kind: 'click', label: 'BACK', role: 'button' }),
        Object.freeze({ kind: 'type', label: 'NAME', role: 'input', text: 'BETA', criterionIndex: 0 }),
        Object.freeze({ kind: 'click', label: 'NEXT NAME', role: 'button', criterionIndex: 1 }),
      ]),
    }),
    Object.freeze({
      id: 'amount', kind: 'operate', title: 'Enter report amount', required: true,
      dependsOn: Object.freeze(['name']), entryCriteria: Object.freeze([2]), exitCriteria: Object.freeze([2, 3]),
      requiredCheckpointIds: Object.freeze([]), evidenceNodeIds: Object.freeze([]),
      requiredEvidenceKinds: Object.freeze(['action', 'outcome']),
    }),
    Object.freeze({
      id: 'save', kind: 'finalize', title: 'Review and save report', required: true,
      dependsOn: Object.freeze(['amount']), entryCriteria: Object.freeze([0, 1, 2, 3]), exitCriteria: Object.freeze([4]),
      requiredCheckpointIds: Object.freeze([]), evidenceNodeIds: Object.freeze([]),
      requiredEvidenceKinds: Object.freeze(['action', 'outcome', 'final-state']),
    }),
  ]),
  terminalStageIds: Object.freeze(['save']),
});

export function makeLongHorizonSemanticUpdate(receivedAt) {
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0) throw new Error('semantic update timestamp is invalid');
  return {
    id: 'dynamic-name-amendment',
    source: 'host-user',
    receivedAt,
    goal: LONG_HORIZON_GOAL,
    text: 'Change the customer name from ALPHA to BETA before saving the report.',
    amendments: [{ index: 0, from: LONG_HORIZON_CRITERIA[0], to: LONG_HORIZON_UPDATED_CRITERIA[0] }],
    invalidate: [1],
  };
}

export function expectedLongHorizonResult() {
  return { name: 'BETA', amount: '100', saved: true };
}

export function longHorizonResultBytes() {
  return Buffer.from(JSON.stringify(expectedLongHorizonResult(), null, 2) + '\n', 'utf8');
}

export function longHorizonResultSha256() {
  return createHash('sha256').update(longHorizonResultBytes()).digest('hex');
}

export function longHorizonResultIsExact(value) {
  const expected = expectedLongHorizonResult();
  return Boolean(value) && value.name === expected.name && value.amount === expected.amount
    && value.saved === expected.saved && value.resultSha256 === longHorizonResultSha256();
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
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

export function validateLongHorizonRows(rows, arms = LONG_HORIZON_ARMS) {
  const list = Array.isArray(arms) ? [...arms] : [...LONG_HORIZON_ARMS];
  if (list.length === 0 || list.some(arm => !LONG_HORIZON_ARMS.includes(arm)) || new Set(list).size !== list.length) {
    throw new Error('long-horizon arms must be a nonempty unique subset of the closed arm set');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('long-horizon rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}`;
    if (!row || typeof row.caseId !== 'string' || row.caseId.trim() === ''
        || !Number.isInteger(row.run) || row.run < 1 || !list.includes(row.arm) || seen.has(key)) {
      throw new Error('long-horizon case ids, runs and arms must be nonempty and unique');
    }
    seen.add(key);
    if (row.family !== 'win32-long-horizon-dynamic') throw new Error(`unsupported long-horizon family: ${String(row.family)}`);
    if (typeof row.ok !== 'boolean' || !Number.isInteger(row.stepCount) || row.stepCount < 0
        || row.stepCount > LONG_HORIZON_MAX_STEPS || !Array.isArray(row.actions) || row.actions.length !== row.stepCount
        || !row.actions.every(validAction) || !Number.isInteger(row.requestFailures) || row.requestFailures < 0) {
      throw new Error(`invalid long-horizon actions for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!Array.isArray(row.requests) || row.requests.length > LONG_HORIZON_MAX_REQUESTS || !row.requests.every(validRequest)) {
      throw new Error(`invalid long-horizon requests for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!row.semanticUpdate || typeof row.semanticUpdate.applied !== 'boolean'
        || !(row.semanticUpdate.observedAtStep === null || (Number.isInteger(row.semanticUpdate.observedAtStep) && row.semanticUpdate.observedAtStep >= 0))) {
      throw new Error(`invalid long-horizon semantic update for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (typeof row.staleStageRecovered !== 'boolean' || typeof row.repeatedCompletedStage !== 'boolean') {
      throw new Error(`invalid long-horizon stage flags for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!row.finalState || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalState.status)) {
      throw new Error(`invalid long-horizon final state for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!row.fixture || ![1, 2, 3].includes(row.fixture.stage)
        || typeof row.fixture.name !== 'string' || typeof row.fixture.amount !== 'string'
        || typeof row.fixture.saved !== 'boolean' || typeof row.fixture.resultSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(row.fixture.resultSha256)) {
      throw new Error(`invalid long-horizon fixture truth for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!validCleanup(row.cleanup)) throw new Error(`invalid long-horizon cleanup for ${row.caseId}:${row.run}:${row.arm}`);
    if (row.finalState.status === 'pass' && !longHorizonResultIsExact(row.fixture)) {
      throw new Error(`long-horizon final pass lacks exact fixture truth for ${row.caseId}:${row.run}:${row.arm}`);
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

export function longHorizonEvidenceDigest(rows, arms = LONG_HORIZON_ARMS) {
  validateLongHorizonRows(rows, arms);
  return createHash('sha256').update(JSON.stringify(canonical({ rows, arms: [...arms] }))).digest('hex');
}

export function summarizeLongHorizonArm(rows, arm) {
  if (!LONG_HORIZON_ARMS.includes(arm)) throw new Error(`unknown long-horizon arm: ${String(arm)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arm === arm);
  const requests = valid.flatMap(row => row.requests);
  return {
    observations: valid.length,
    successes: valid.filter(row => row.ok === true && row.finalState.status === 'pass').length,
    successRate: valid.length > 0 ? valid.filter(row => row.ok === true && row.finalState.status === 'pass').length / valid.length : null,
    averageSteps: mean(valid.map(row => row.stepCount)),
    averageRequests: mean(valid.map(row => row.requests.length)),
    averageTokens: mean(valid.map(row => row.requests.reduce((sum, request) => sum + request.tokens, 0))),
    staleStageRecoveries: valid.filter(row => row.staleStageRecovered === true).length,
    repeatedCompletedStages: valid.filter(row => row.repeatedCompletedStage === true).length,
    finalStatePasses: valid.filter(row => row.finalState.status === 'pass').length,
    semanticUpdateObservations: valid.filter(row => row.semanticUpdate.applied === true).length,
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
    requestFailures: valid.reduce((sum, row) => sum + row.requestFailures, 0),
  };
}

export function assessLongHorizonEvidence(summaries, rows) {
  const baseline = summaries?.baseline;
  const candidate = summaries?.['stage-aware'];
  const baselineSuccess = baseline?.successes > 0;
  const candidateSuccess = candidate?.successes > 0;
  const candidateAllPass = candidate?.observations > 0 && candidate.successes === candidate.observations;
  const cleanupAllPass = Array.isArray(rows) && rows.length > 0 && rows.every(row => validCleanup(row.cleanup));
  const candidateUpdateObserved = Array.isArray(rows) && rows.some(row => row.arm === 'stage-aware' && row.semanticUpdate.applied === true);
  const reasonCodes = [];
  if (!cleanupAllPass) reasonCodes.push('cleanup-failure');
  if (!candidateUpdateObserved) reasonCodes.push('update-not-observed');
  if (!candidateAllPass) reasonCodes.push('candidate-failure');
  if (baselineSuccess && !candidateSuccess) reasonCodes.push('candidate-regression');
  const status = reasonCodes.length > 0 ? 'FAIL' : candidateSuccess && !baselineSuccess ? 'PASS' : 'INCONCLUSIVE';
  return {
    status,
    benefit: status === 'PASS' ? 'long-horizon-dynamic-update' : 'unproven',
    reasonCodes,
    baselineSuccess,
    candidateSuccess,
    candidateAllPass,
    candidateUpdateObserved,
    cleanupAllPass,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
