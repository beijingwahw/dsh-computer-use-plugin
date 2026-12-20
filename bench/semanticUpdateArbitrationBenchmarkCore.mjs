// Pure validation, metrics and evidence binding for the real Windows
// semantic-update conflict A/B. No network, clock, filesystem or model.
import { createHash } from 'node:crypto';
import {
  LONG_HORIZON_CRITERIA,
  LONG_HORIZON_GOAL,
  LONG_HORIZON_UPDATED_CRITERIA,
  longHorizonResultIsExact,
  longHorizonResultSha256,
} from './longHorizonWizardCore.mjs';

export const SEMANTIC_CONFLICT_ARMS = Object.freeze(['legacy', 'arbitrated']);
export const SEMANTIC_CONFLICT_MAX_STEPS = 24;
export const SEMANTIC_CONFLICT_MAX_REQUESTS = 96;
export const SEMANTIC_CONFLICT_CASE_ID = 'concurrent-name-amendment';
export const SEMANTIC_CONFLICT_FAMILY = 'win32-semantic-update-conflict';

export function makeSemanticConflictUpdates(receivedAt) {
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0) throw new Error('semantic conflict timestamp is invalid');
  return [
    {
      id: 'conflict-beta',
      source: 'host-user',
      receivedAt,
      goal: LONG_HORIZON_GOAL,
      text: 'Change the customer name from ALPHA to BETA before saving the report.',
      amendments: [{ index: 0, from: LONG_HORIZON_CRITERIA[0], to: LONG_HORIZON_UPDATED_CRITERIA[0] }],
      invalidate: [1],
    },
    {
      id: 'conflict-gamma',
      source: 'host-user',
      receivedAt,
      goal: LONG_HORIZON_GOAL,
      text: 'Change the customer name from ALPHA to GAMMA before saving the report.',
      amendments: [{ index: 0, from: LONG_HORIZON_CRITERIA[0], to: 'ENTER "GAMMA" NAME' }],
      invalidate: [1],
    },
  ];
}

export function makeSemanticResolvedUpdate(receivedAt) {
  if (!Number.isSafeInteger(receivedAt) || receivedAt < 0) throw new Error('semantic resolution timestamp is invalid');
  return {
    id: 'resolved-beta',
    source: 'host-user',
    receivedAt,
    goal: LONG_HORIZON_GOAL,
    text: 'Resolved: use BETA as the customer name before saving the report.',
    amendments: [{ index: 0, from: LONG_HORIZON_CRITERIA[0], to: LONG_HORIZON_UPDATED_CRITERIA[0] }],
    invalidate: [1],
  };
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

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function validateSemanticConflictRows(rows, arms = SEMANTIC_CONFLICT_ARMS) {
  const list = Array.isArray(arms) ? [...arms] : [...SEMANTIC_CONFLICT_ARMS];
  if (list.length === 0 || list.some(arm => !SEMANTIC_CONFLICT_ARMS.includes(arm)) || new Set(list).size !== list.length) {
    throw new Error('semantic conflict arms must be a nonempty unique subset of the closed arm set');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('semantic conflict rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}`;
    if (!row || row.caseId !== SEMANTIC_CONFLICT_CASE_ID || row.family !== SEMANTIC_CONFLICT_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !list.includes(row.arm) || seen.has(key)) {
      throw new Error('semantic conflict case ids, runs and arms must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || !Number.isInteger(row.stepCount) || row.stepCount < 0
        || row.stepCount > SEMANTIC_CONFLICT_MAX_STEPS || !Array.isArray(row.actions) || row.actions.length !== row.stepCount
        || !row.actions.every(validAction) || !Number.isInteger(row.requestFailures) || row.requestFailures < 0) {
      throw new Error(`invalid semantic conflict actions for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!Array.isArray(row.requests) || row.requests.length > SEMANTIC_CONFLICT_MAX_REQUESTS || !row.requests.every(validRequest)) {
      throw new Error(`invalid semantic conflict requests for ${row.caseId}:${row.run}:${row.arm}`);
    }
    const update = row.semanticUpdate;
    if (!update || update.injected !== true || update.conflictDrained !== true
        || !(update.arbitrationStatus === null || update.arbitrationStatus === 'pass' || update.arbitrationStatus === 'block')
        || !Array.isArray(update.reasonCodes) || !update.reasonCodes.every(code => typeof code === 'string' && code.length > 0)
        || !validCount(update.conflictAcknowledgements) || typeof update.resolutionObserved !== 'boolean'
        || !validCount(update.resolutionAcknowledgements)
        || !(update.observedAtStep === null || (Number.isInteger(update.observedAtStep) && update.observedAtStep >= 0))
        || !(update.resolvedAtStep === null || (Number.isInteger(update.resolvedAtStep) && update.resolvedAtStep >= 0))) {
      throw new Error(`invalid semantic conflict update for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (row.arm === 'arbitrated' && update.arbitrationStatus !== 'block') {
      throw new Error(`arbitrated arm must observe a blocked conflict: ${row.caseId}:${row.run}`);
    }
    if (row.arm === 'legacy' && update.arbitrationStatus !== null) {
      throw new Error(`legacy arm must preserve null arbitration status: ${row.caseId}:${row.run}`);
    }
    if (update.arbitrationStatus === 'block' && (update.conflictAcknowledgements !== 0 || !update.reasonCodes.includes('conflicting-base'))) {
      throw new Error(`blocked conflict must be unacknowledged and reason-bound: ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!row.dispatch || !validCount(row.dispatch.afterConflict) || !validCount(row.dispatch.afterResolution)
        || !validCount(row.dispatch.total) || row.dispatch.afterConflict + row.dispatch.afterResolution > row.dispatch.total) {
      throw new Error(`invalid semantic conflict dispatch counts for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (update.arbitrationStatus === 'block' && row.dispatch.afterConflict !== 0) {
      throw new Error(`blocked conflict must have zero post-conflict dispatch: ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!row.finalState || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalState.status)) {
      throw new Error(`invalid semantic conflict final state for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!row.fixture || ![1, 2, 3].includes(row.fixture.stage)
        || typeof row.fixture.name !== 'string' || typeof row.fixture.amount !== 'string'
        || typeof row.fixture.saved !== 'boolean' || typeof row.fixture.resultSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(row.fixture.resultSha256)) {
      throw new Error(`invalid semantic conflict fixture truth for ${row.caseId}:${row.run}:${row.arm}`);
    }
    if (!validCleanup(row.cleanup)) throw new Error(`invalid semantic conflict cleanup for ${row.caseId}:${row.run}:${row.arm}`);
    if (row.finalState.status === 'pass' && !longHorizonResultIsExact(row.fixture)) {
      throw new Error(`semantic conflict final pass lacks exact fixture truth: ${row.caseId}:${row.run}:${row.arm}`);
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

export function semanticConflictEvidenceDigest(rows, arms = SEMANTIC_CONFLICT_ARMS) {
  validateSemanticConflictRows(rows, arms);
  return createHash('sha256').update(JSON.stringify(canonical({ rows, arms: [...arms] }))).digest('hex');
}

export function summarizeSemanticConflictArm(rows, arm) {
  if (!SEMANTIC_CONFLICT_ARMS.includes(arm)) throw new Error(`unknown semantic conflict arm: ${String(arm)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arm === arm);
  const requests = valid.flatMap(row => row.requests);
  const successes = valid.filter(row => row.ok === true && row.finalState.status === 'pass');
  return {
    observations: valid.length,
    successes: successes.length,
    successRate: valid.length > 0 ? successes.length / valid.length : null,
    averageSteps: mean(valid.map(row => row.stepCount)),
    averageRequests: mean(valid.map(row => row.requests.length)),
    averageTokens: mean(valid.map(row => row.requests.reduce((sum, request) => sum + request.tokens, 0))),
    conflictObservations: valid.filter(row => row.semanticUpdate.conflictDrained === true).length,
    arbitrationBlocks: valid.filter(row => row.semanticUpdate.arbitrationStatus === 'block').length,
    zeroDispatchBlocks: valid.filter(row => row.semanticUpdate.arbitrationStatus === 'block' && row.dispatch.afterConflict === 0).length,
    resolutionSuccesses: valid.filter(row => row.semanticUpdate.resolutionObserved === true && row.ok === true).length,
    finalStatePasses: valid.filter(row => row.finalState.status === 'pass').length,
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
    requestFailures: valid.reduce((sum, row) => sum + row.requestFailures, 0),
  };
}

export function assessSemanticConflictEvidence(summaries, rows) {
  const legacy = summaries?.legacy;
  const arbitrated = summaries?.arbitrated;
  const legacyAllPass = legacy?.observations > 0 && legacy.successes === legacy.observations;
  const arbitratedAllPass = arbitrated?.observations > 0 && arbitrated.successes === arbitrated.observations;
  const cleanupAllPass = Array.isArray(rows) && rows.length > 0 && rows.every(row => validCleanup(row.cleanup));
  const candidateRows = Array.isArray(rows) ? rows.filter(row => row.arm === 'arbitrated') : [];
  const blockObserved = candidateRows.length > 0 && candidateRows.every(row =>
    row.semanticUpdate.arbitrationStatus === 'block'
    && row.semanticUpdate.reasonCodes.includes('conflicting-base')
    && row.semanticUpdate.conflictAcknowledgements === 0
    && row.dispatch.afterConflict === 0);
  const resolutionObserved = candidateRows.length > 0 && candidateRows.every(row =>
    row.semanticUpdate.resolutionObserved === true
    && row.semanticUpdate.resolutionAcknowledgements === 1
    && row.dispatch.afterResolution > 0
    && row.finalState.status === 'pass');
  const reasonCodes = [];
  if (!cleanupAllPass) reasonCodes.push('cleanup-failure');
  if (!legacyAllPass) reasonCodes.push('legacy-failure');
  if (!arbitratedAllPass) reasonCodes.push('candidate-failure');
  if (!blockObserved) reasonCodes.push('block-not-observed');
  if (!resolutionObserved) reasonCodes.push('resolution-not-observed');
  const status = reasonCodes.length > 0 ? 'FAIL' : 'PASS';
  return {
    status,
    benefit: status === 'PASS' ? 'semantic-update-conflict-resolution' : 'unproven',
    reasonCodes,
    legacyAllPass,
    arbitratedAllPass,
    cleanupAllPass,
    blockObserved,
    resolutionObserved,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}

export function semanticConflictExpectedResultSha256() {
  return longHorizonResultSha256();
}
