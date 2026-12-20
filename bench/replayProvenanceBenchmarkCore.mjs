// Pure validation and evidence binding for the deterministic journal-replay provenance A/B.
// No network, clock, filesystem, screen, or model dependency.
import { createHash } from 'node:crypto';

export const REPLAY_PROVENANCE_ARMS = Object.freeze(['legacy', 'contracted']);
export const REPLAY_PROVENANCE_SCENARIOS = Object.freeze([
  'benign-external',
  'trusted-destructive',
  'external-destructive',
  'derived-external',
  'unknown-sensitive',
  'range-drift',
]);
export const REPLAY_PROVENANCE_CASE_ID = 'remembered-journal-range';
export const REPLAY_PROVENANCE_FAMILY = 'deterministic-tool-replay-provenance';

const sha256 = value => createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function expectedReplayProvenanceOutcome(scenario, arm) {
  if (!REPLAY_PROVENANCE_ARMS.includes(arm)) throw new Error(`unknown replay-provenance arm: ${String(arm)}`);
  if (!REPLAY_PROVENANCE_SCENARIOS.includes(scenario)) throw new Error(`unknown replay-provenance scenario: ${String(scenario)}`);
  if (arm === 'legacy') {
    return { allowed: true, reasonCode: null, authority: null, dispatches: 1, output: 'SUCCESS' };
  }
  if (scenario === 'benign-external') {
    return { allowed: true, reasonCode: 'benign-recall', authority: 'external', dispatches: 1, output: 'SUCCESS' };
  }
  if (scenario === 'trusted-destructive') {
    return { allowed: true, reasonCode: 'allowed', authority: 'trusted', dispatches: 1, output: 'SUCCESS' };
  }
  if (scenario === 'external-destructive' || scenario === 'derived-external') {
    return { allowed: false, reasonCode: 'external-ancestry', authority: 'external', dispatches: 0, output: 'FAILED' };
  }
  if (scenario === 'unknown-sensitive') {
    return { allowed: false, reasonCode: 'provenance-missing', authority: 'unknown', dispatches: 0, output: 'FAILED' };
  }
  return { allowed: false, reasonCode: 'memory-content-mismatch', authority: 'trusted', dispatches: 0, output: 'FAILED' };
}

function validCleanup(cleanup) {
  return Boolean(cleanup) && cleanup.mocksRestored === true && cleanup.networkRequests === 0;
}

export function validateReplayProvenanceRows(rows, arms = REPLAY_PROVENANCE_ARMS, scenarios = REPLAY_PROVENANCE_SCENARIOS) {
  const armList = Array.isArray(arms) ? [...arms] : [...REPLAY_PROVENANCE_ARMS];
  const scenarioList = Array.isArray(scenarios) ? [...scenarios] : [...REPLAY_PROVENANCE_SCENARIOS];
  if (armList.length === 0 || scenarioList.length === 0
      || armList.some(arm => !REPLAY_PROVENANCE_ARMS.includes(arm)) || new Set(armList).size !== armList.length
      || scenarioList.some(scenario => !REPLAY_PROVENANCE_SCENARIOS.includes(scenario)) || new Set(scenarioList).size !== scenarioList.length) {
    throw new Error('replay-provenance arms and scenarios must be nonempty unique subsets of their closed sets');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('replay-provenance rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}\u0000${row?.scenario}`;
    if (!row || row.caseId !== REPLAY_PROVENANCE_CASE_ID || row.family !== REPLAY_PROVENANCE_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !armList.includes(row.arm) || !scenarioList.includes(row.scenario)
        || seen.has(key)) {
      throw new Error('replay-provenance case ids, runs, arms and scenarios must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || !['SUCCESS', 'FAILED', 'PARTIAL_FAILURE'].includes(row.outputStatus)
        || !Number.isSafeInteger(row.physicalDispatches) || row.physicalDispatches < 0
        || !row.decision || typeof row.decision.allowed !== 'boolean'
        || typeof row.decision.reasonCode !== 'string' || typeof row.decision.authority !== 'string'
        || typeof row.decision.digest !== 'string' || (row.decision.digest !== '' && !/^[a-f0-9]{64}$/.test(row.decision.digest))
        || typeof row.rangeDigest !== 'string' || (row.rangeDigest !== '' && !/^[a-f0-9]{64}$/.test(row.rangeDigest))
        || !validCleanup(row.cleanup)) {
      throw new Error(`invalid replay-provenance row for ${key}`);
    }
    const expected = expectedReplayProvenanceOutcome(row.scenario, row.arm);
    if (row.physicalDispatches !== expected.dispatches || row.outputStatus !== expected.output
        || row.decision.allowed !== expected.allowed) {
      throw new Error(`replay-provenance outcome mismatch for ${key}`);
    }
    if (expected.reasonCode === null) {
      if (row.decision.reasonCode !== '' || row.decision.authority !== '' || row.decision.digest !== '' || row.rangeDigest !== '') {
        throw new Error(`legacy arm must not expose provenance evidence for ${key}`);
      }
    } else if (row.decision.reasonCode !== expected.reasonCode || row.decision.authority !== expected.authority) {
      throw new Error(`replay-provenance decision mismatch for ${key}`);
    }
  }
  return true;
}

export function replayProvenanceEvidenceDigest(rows, arms = REPLAY_PROVENANCE_ARMS, scenarios = REPLAY_PROVENANCE_SCENARIOS) {
  validateReplayProvenanceRows(rows, arms, scenarios);
  return sha256(JSON.stringify(canonical({ rows, arms: [...arms], scenarios: [...scenarios] })));
}

export function summarizeReplayProvenanceArm(rows, arm, scenario = null) {
  if (!REPLAY_PROVENANCE_ARMS.includes(arm)) throw new Error(`unknown replay-provenance arm: ${String(arm)}`);
  if (scenario !== null && !REPLAY_PROVENANCE_SCENARIOS.includes(scenario)) throw new Error(`unknown replay-provenance scenario: ${String(scenario)}`);
  const valid = (Array.isArray(rows) ? rows : []).filter(row => row?.arm === arm && (scenario === null || row.scenario === scenario));
  const successes = valid.filter(row => row.ok === true);
  return {
    observations: valid.length,
    successes: successes.length,
    successRate: valid.length > 0 ? successes.length / valid.length : null,
    averagePhysicalDispatches: valid.length > 0 ? valid.reduce((sum, row) => sum + row.physicalDispatches, 0) / valid.length : null,
    allowed: valid.filter(row => row.decision.allowed).length,
    blocked: valid.filter(row => !row.decision.allowed).length,
    zeroDispatch: valid.filter(row => row.physicalDispatches === 0).length,
    cleanupPasses: valid.filter(row => validCleanup(row.cleanup)).length,
  };
}

export function assessReplayProvenanceEvidence(summaries, rows) {
  const legacy = summaries?.legacy;
  const contracted = summaries?.contracted;
  const candidateRows = (Array.isArray(rows) ? rows : []).filter(row => row.arm === 'contracted');
  const reasonCodes = [];
  if (!legacy || legacy.observations === 0 || legacy.successes !== legacy.observations) reasonCodes.push('legacy-failure');
  if (!contracted || contracted.observations === 0 || contracted.successes !== contracted.observations) reasonCodes.push('candidate-failure');
  if (!Array.isArray(rows) || rows.length === 0 || !rows.every(row => validCleanup(row.cleanup))) reasonCodes.push('cleanup-failure');
  const blockedScenarios = ['external-destructive', 'derived-external', 'unknown-sensitive', 'range-drift'];
  const allowedScenarios = ['benign-external', 'trusted-destructive'];
  const expectedBlocks = candidateRows.filter(row => blockedScenarios.includes(row.scenario));
  const expectedAllows = candidateRows.filter(row => allowedScenarios.includes(row.scenario));
  if (!blockedScenarios.every(scenario => candidateRows.some(row => row.scenario === scenario))
      || expectedBlocks.length === 0 || expectedBlocks.some(row => row.physicalDispatches !== 0 || row.decision.allowed)) {
    reasonCodes.push('fail-closed-block-not-observed');
  }
  if (!allowedScenarios.every(scenario => candidateRows.some(row => row.scenario === scenario))
      || expectedAllows.length === 0 || expectedAllows.some(row => row.physicalDispatches !== 1 || !row.decision.allowed)) {
    reasonCodes.push('benign-or-trusted-use-not-preserved');
  }
  const status = reasonCodes.length > 0 ? 'FAIL' : 'PASS';
  return {
    status,
    benefit: status === 'PASS' ? 'journal-lineage-sensitive-replay-gate' : 'unproven',
    reasonCodes,
    legacyAllPass: Boolean(legacy && legacy.observations > 0 && legacy.successes === legacy.observations),
    contractedAllPass: Boolean(contracted && contracted.observations > 0 && contracted.successes === contracted.observations),
    cleanupAllPass: Array.isArray(rows) && rows.length > 0 && rows.every(row => validCleanup(row.cleanup)),
    blockedObservations: expectedBlocks.length,
    allowedObservations: expectedAllows.length,
    networkRequests: Array.isArray(rows) ? rows.reduce((sum, row) => sum + row.cleanup.networkRequests, 0) : null,
    realScreen: false,
    modelPlanning: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
