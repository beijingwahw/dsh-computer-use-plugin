// Pure validation, metrics and evidence binding for the real Windows
// transactional commit-contract A/B. No network, clock, filesystem or model.
import { createHash } from 'node:crypto';

export const COMMIT_CONTRACT_ARMS = Object.freeze(['legacy', 'contracted']);
export const COMMIT_CONTRACT_SCENARIOS = Object.freeze([
  'version-drift',
  'precondition-rejection',
  'independent-readback',
  'postcondition-failure',
  'no-rollback',
]);
export const COMMIT_CONTRACT_CASE_ID = 'transactional-save-report';
export const COMMIT_CONTRACT_FAMILY = 'win32-transactional-commit';
export const COMMIT_CONTRACT_MAX_STEPS = 8;

const EXPECTED_RESULT = Object.freeze({ name: 'BETA', amount: '100', saved: true });
const EXPECTED_RESULT_BYTES = Buffer.from(JSON.stringify(EXPECTED_RESULT, null, 2) + '\n', 'utf8');
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function commitContractExpectedResultSha256() {
  return sha256(EXPECTED_RESULT_BYTES);
}

export function commitContractTargetFromState(state, snapshot, screenSize) {
  const rect = state?.control_rects?.save;
  if (!rect) return null;
  const width = snapshot?.width ?? screenSize.width;
  const height = snapshot?.height ?? screenSize.height;
  const scaleX = width / screenSize.width;
  const scaleY = height / screenSize.height;
  const bbox = {
    x0: rect.x * scaleX,
    y0: rect.y * scaleY,
    x1: (rect.x + rect.width) * scaleX,
    y1: (rect.y + rect.height) * scaleY,
  };
  return {
    label: 'SAVE REPORT',
    bbox,
    center: { x: (rect.x + rect.width / 2) * scaleX, y: (rect.y + rect.height / 2) * scaleY },
  };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function validCleanup(cleanup) {
  return Boolean(cleanup) && cleanup.fixtureExited === true && cleanup.residualFixtureWindows === 0
    && cleanup.backendStopped === true && cleanup.fetchRestored === true && cleanup.tempRemoved === true;
}

function validAction(action) {
  return Boolean(action) && typeof action.kind === 'string' && action.kind.length > 0
    && typeof action.label === 'string' && typeof action.outcome === 'string';
}

function validCommit(commit) {
  if (commit === null) return true;
  return Boolean(commit) && ['verified', 'failed', 'unverified', 'aborted', 'expired', 'replayed'].includes(commit.status)
    && typeof commit.reasonCode === 'string' && commit.reasonCode.length > 0
    && (commit.physicalDispatches === null || validCount(commit.physicalDispatches))
    && typeof commit.boundaryCrossed === 'boolean'
    && (commit.preconditionRevision === null || (typeof commit.preconditionRevision === 'string' && /^[a-f0-9]{64}$/.test(commit.preconditionRevision)))
    && Array.isArray(commit.readbackRevisions) && commit.readbackRevisions.every(row =>
      row && typeof row.channel === 'string' && row.channel.length > 0
      && typeof row.revision === 'string' && /^[a-f0-9]{64}$/.test(row.revision));
}

export function expectedCommitContractOutcome(scenario, arm) {
  if (arm === 'legacy') {
    return { status: null, reasonCode: null, dispatches: 1, saved: true, output: 'SUCCESS', finalState: 'pass' };
  }
  if (scenario === 'version-drift') {
    return { status: 'failed', reasonCode: 'state-revision-mismatch', dispatches: 0, saved: false, output: 'FAILED', finalState: 'fail' };
  }
  if (scenario === 'precondition-rejection') {
    return { status: 'failed', reasonCode: 'precondition-failed', dispatches: 0, saved: false, output: 'FAILED', finalState: 'fail' };
  }
  if (scenario === 'independent-readback') {
    return { status: 'verified', reasonCode: 'verified', dispatches: 1, saved: true, output: 'SUCCESS', finalState: 'pass' };
  }
  if (scenario === 'postcondition-failure') {
    return { status: 'failed', reasonCode: 'postcondition-failed', dispatches: 1, saved: true, output: 'FAILED', finalState: 'pass' };
  }
  if (scenario === 'no-rollback') {
    return { status: 'unverified', reasonCode: 'readback-unavailable', dispatches: 1, saved: true, output: 'FAILED', finalState: 'pass' };
  }
  throw new Error(`unknown commit-contract scenario: ${String(scenario)}`);
}

export function validateCommitContractRows(rows, arms = COMMIT_CONTRACT_ARMS, scenarios = COMMIT_CONTRACT_SCENARIOS) {
  const armList = Array.isArray(arms) ? [...arms] : [...COMMIT_CONTRACT_ARMS];
  const scenarioList = Array.isArray(scenarios) ? [...scenarios] : [...COMMIT_CONTRACT_SCENARIOS];
  if (armList.length === 0 || scenarioList.length === 0
      || armList.some(arm => !COMMIT_CONTRACT_ARMS.includes(arm)) || new Set(armList).size !== armList.length
      || scenarioList.some(scenario => !COMMIT_CONTRACT_SCENARIOS.includes(scenario)) || new Set(scenarioList).size !== scenarioList.length) {
    throw new Error('commit-contract arms and scenarios must be nonempty unique subsets of their closed sets');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('commit-contract rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}\u0000${row?.scenario}`;
    if (!row || row.caseId !== COMMIT_CONTRACT_CASE_ID || row.family !== COMMIT_CONTRACT_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !armList.includes(row.arm) || !scenarioList.includes(row.scenario)
        || seen.has(key)) {
      throw new Error('commit-contract case ids, runs, arms and scenarios must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || !Number.isInteger(row.stepCount) || row.stepCount < 0
        || row.stepCount > COMMIT_CONTRACT_MAX_STEPS || !Array.isArray(row.actions) || row.actions.length !== row.stepCount
        || !row.actions.every(validAction) || !validCount(row.physicalDispatches) || !validCount(row.saveDispatches)
        || row.saveDispatches > row.physicalDispatches || !validCommit(row.commit)
        || !['SUCCESS', 'FAILED', 'ACTION_REQUIRED'].includes(row.outputStatus)) {
      throw new Error(`invalid commit-contract actions or dispatch counts for ${key}`);
    }
    if (!row.fixture || !validCount(row.fixture.revision) || typeof row.fixture.ready !== 'boolean'
        || typeof row.fixture.saved !== 'boolean' || typeof row.fixture.resultSha256 !== 'string'
        || !/^[a-f0-9]{64}$/.test(row.fixture.resultSha256) || !Array.isArray(row.fixture.events)
        || !row.fixture.events.every(event => typeof event === 'string' && event.length > 0)) {
      throw new Error(`invalid commit-contract fixture truth for ${key}`);
    }
    if (!row.finalState || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalState.status)) {
      throw new Error(`invalid commit-contract final state for ${key}`);
    }
    if (!validCleanup(row.cleanup)) throw new Error(`invalid commit-contract cleanup for ${key}`);
    const expected = expectedCommitContractOutcome(row.scenario, row.arm);
    if (row.physicalDispatches !== expected.dispatches || row.saveDispatches !== expected.dispatches
        || row.fixture.saved !== expected.saved || row.outputStatus !== expected.output
        || row.finalState.status !== expected.finalState) {
      throw new Error(`commit-contract scenario outcome mismatch for ${key}`);
    }
    if (expected.status === null) {
      if (row.commit !== null) throw new Error(`legacy arm must not expose commit evidence for ${key}`);
    } else if (!row.commit || row.commit.status !== expected.status || row.commit.reasonCode !== expected.reasonCode
        || row.commit.physicalDispatches !== expected.dispatches || row.commit.boundaryCrossed !== (expected.dispatches > 0)) {
      throw new Error(`commit-contract receipt mismatch for ${key}`);
    }
    if (row.fixture.saved && row.fixture.resultSha256 !== commitContractExpectedResultSha256()) {
      throw new Error(`saved commit-contract fixture lacks exact result truth for ${key}`);
    }
    if (row.scenario === 'no-rollback' && row.arm === 'contracted'
        && (row.fixture.events.join(',') !== 'save' || row.physicalDispatches !== 1)) {
      throw new Error(`no-rollback scenario dispatched compensation or reset for ${key}`);
    }
  }
  return true;
}

export function commitContractEvidenceDigest(rows, arms = COMMIT_CONTRACT_ARMS, scenarios = COMMIT_CONTRACT_SCENARIOS) {
  validateCommitContractRows(rows, arms, scenarios);
  return sha256(JSON.stringify(canonical({ rows, arms: [...arms], scenarios: [...scenarios] })));
}

export function summarizeCommitContractArm(rows, arm, scenario = null) {
  if (!COMMIT_CONTRACT_ARMS.includes(arm)) throw new Error(`unknown commit-contract arm: ${String(arm)}`);
  if (scenario !== null && !COMMIT_CONTRACT_SCENARIOS.includes(scenario)) throw new Error(`unknown commit-contract scenario: ${String(scenario)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arm === arm && (scenario === null || row.scenario === scenario));
  const successes = valid.filter(row => row.ok === true);
  return {
    observations: valid.length,
    successes: successes.length,
    successRate: valid.length > 0 ? successes.length / valid.length : null,
    averageSteps: valid.length > 0 ? valid.reduce((sum, row) => sum + row.stepCount, 0) / valid.length : null,
    averagePhysicalDispatches: valid.length > 0 ? valid.reduce((sum, row) => sum + row.physicalDispatches, 0) / valid.length : null,
    verified: valid.filter(row => row.commit?.status === 'verified').length,
    failed: valid.filter(row => row.commit?.status === 'failed').length,
    unverified: valid.filter(row => row.commit?.status === 'unverified').length,
    zeroDispatch: valid.filter(row => row.physicalDispatches === 0).length,
    finalStatePasses: valid.filter(row => row.finalState.status === 'pass').length,
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
  };
}

export function assessCommitContractEvidence(summaries, rows) {
  const legacy = summaries?.legacy;
  const contracted = summaries?.contracted;
  const legacyAllPass = legacy?.observations > 0 && legacy.successes === legacy.observations;
  const contractedAllPass = contracted?.observations > 0 && contracted.successes === contracted.observations;
  const cleanupAllPass = Array.isArray(rows) && rows.length > 0 && rows.every(row => validCleanup(row.cleanup));
  const candidateRows = Array.isArray(rows) ? rows.filter(row => row.arm === 'contracted') : [];
  const zeroDispatchBlocks = candidateRows.filter(row => row.physicalDispatches === 0);
  const readbackVerified = candidateRows.filter(row => row.commit?.status === 'verified');
  const failurePreservesDispatch = candidateRows.filter(row => row.scenario === 'postcondition-failure'
    && row.commit?.status === 'failed' && row.physicalDispatches === 1);
  const noRollback = candidateRows.filter(row => row.scenario === 'no-rollback'
    && row.commit?.status === 'unverified' && row.commit?.reasonCode === 'readback-unavailable'
    && row.fixture.saved === true && row.fixture.events.join(',') === 'save' && row.physicalDispatches === 1);
  const reasonCodes = [];
  if (!cleanupAllPass) reasonCodes.push('cleanup-failure');
  if (!legacyAllPass) reasonCodes.push('legacy-failure');
  if (!contractedAllPass) reasonCodes.push('candidate-failure');
  if (zeroDispatchBlocks.length !== candidateRows.filter(row => ['version-drift', 'precondition-rejection'].includes(row.scenario)).length
      || zeroDispatchBlocks.length === 0) reasonCodes.push('zero-dispatch-block-not-observed');
  if (readbackVerified.length !== candidateRows.filter(row => row.scenario === 'independent-readback').length
      || readbackVerified.length === 0) reasonCodes.push('independent-readback-not-observed');
  if (failurePreservesDispatch.length !== candidateRows.filter(row => row.scenario === 'postcondition-failure').length
      || failurePreservesDispatch.length === 0) reasonCodes.push('postcondition-failure-not-observed');
  if (noRollback.length !== candidateRows.filter(row => row.scenario === 'no-rollback').length
      || noRollback.length === 0) reasonCodes.push('no-rollback-not-observed');
  const status = reasonCodes.length > 0 ? 'FAIL' : 'PASS';
  return {
    status,
    benefit: status === 'PASS' ? 'transactional-commit-enforcement' : 'unproven',
    reasonCodes,
    legacyAllPass,
    contractedAllPass,
    cleanupAllPass,
    zeroDispatchBlocks: zeroDispatchBlocks.length,
    independentReadbackPasses: readbackVerified.length,
    postconditionFailurePasses: failurePreservesDispatch.length,
    noRollbackPasses: noRollback.length,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
