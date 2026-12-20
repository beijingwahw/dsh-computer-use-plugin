// Pure validation and evidence binding for the real-artifact harness-evolution replay.
// No network, clock, filesystem, screen, or model dependency.
import { createHash } from 'node:crypto';

export const HARNESS_REPLAY_ARMS = Object.freeze(['baseline', 'stage-aware']);
export const HARNESS_REPLAY_CASE_ID = 'dynamic-name-amendment';
export const HARNESS_REPLAY_FAMILY = 'real-windows-glm-long-horizon-replay';
export const HARNESS_REPLAY_SOURCE_DIGEST = '928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7';

const sha256 = value => createHash('sha256').update(value).digest('hex');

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

export function validateHarnessReplayRows(rows, arms = HARNESS_REPLAY_ARMS) {
  const list = Array.isArray(arms) ? [...arms] : [...HARNESS_REPLAY_ARMS];
  if (list.length === 0 || list.some(arm => !HARNESS_REPLAY_ARMS.includes(arm)) || new Set(list).size !== list.length) {
    throw new Error('harness replay arms must be a nonempty unique subset');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('harness replay rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}`;
    if (!row || row.caseId !== HARNESS_REPLAY_CASE_ID || row.family !== HARNESS_REPLAY_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !list.includes(row.arm) || seen.has(key)) {
      throw new Error('harness replay case ids, runs and arms must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || !validCount(row.stepCount) || !validCount(row.requestCount)
        || !validCount(row.tokens) || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalState)
        || !Array.isArray(row.patternCodes) || !row.patternCodes.every(code => typeof code === 'string' && code.length > 0)
        || typeof row.proposalDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.proposalDigest)
        || typeof row.evaluationDigest !== 'string' || !/^[a-f0-9]{64}$/.test(row.evaluationDigest)
        || !['pass', 'warn', 'fail', 'inconclusive'].includes(row.evaluationVerdict)
        || typeof row.predictionsPass !== 'boolean' || row.networkRequests !== 0 || row.secretSafe !== true) {
      throw new Error(`invalid harness replay row for ${key}`);
    }
    if (row.arm === 'baseline' && (row.ok !== false || row.finalState !== 'error' || row.patternCodes.length === 0)) {
      throw new Error(`baseline replay must preserve failed real evidence for ${key}`);
    }
    if (row.arm === 'stage-aware' && (row.ok !== true || row.finalState !== 'pass' || row.patternCodes.length !== 0)) {
      throw new Error(`stage-aware replay must preserve successful real evidence for ${key}`);
    }
    if (row.evaluationVerdict !== 'inconclusive' || row.predictionsPass !== true) {
      throw new Error(`same-task real replay must remain inconclusive with observed predictions for ${key}`);
    }
  }
  return true;
}

export function harnessReplayEvidenceDigest(rows, arms = HARNESS_REPLAY_ARMS) {
  validateHarnessReplayRows(rows, arms);
  return sha256(JSON.stringify(canonical({ rows, arms: [...arms] })));
}

export function assessHarnessReplayEvidence(rows) {
  const valid = Array.isArray(rows) ? rows : [];
  const reasonCodes = [];
  if (valid.length === 0 || !valid.every(row => row.arm === 'baseline' ? row.ok === false : row.ok === true)) {
    reasonCodes.push('scenario-failure');
  }
  if (!valid.every(row => row.networkRequests === 0)) reasonCodes.push('network-observed');
  if (!valid.every(row => row.secretSafe === true)) reasonCodes.push('secret-safety-failure');
  if (!valid.every(row => row.evaluationVerdict === 'inconclusive' && row.predictionsPass === true)) {
    reasonCodes.push('replay-boundary-failure');
  }
  const status = reasonCodes.length === 0 ? 'PASS' : 'FAIL';
  return {
    status,
    reasonCodes,
    observations: valid.length,
    baselineFailures: valid.filter(row => row.arm === 'baseline' && !row.ok).length,
    candidateSuccesses: valid.filter(row => row.arm === 'stage-aware' && row.ok).length,
    networkRequests: valid.reduce((sum, row) => sum + row.networkRequests, 0),
    realArtifactReplay: true,
    heldOut: false,
    newTaskSuccessEvidence: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
