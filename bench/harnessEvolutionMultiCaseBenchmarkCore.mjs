// Pure validation and evidence binding for multi-case harness-evolution replay.
// No network, clock, filesystem, screen, or model dependency.
import { createHash } from 'node:crypto';
import {
  LONG_HORIZON_MULTI_ARMS,
  LONG_HORIZON_MULTI_CASE_IDS,
  LONG_HORIZON_MULTI_FAMILY,
  getLongHorizonMultiCaseDefinition,
} from './longHorizonMultiCaseCore.mjs';

export const HARNESS_EVOLUTION_MULTI_ARMS = LONG_HORIZON_MULTI_ARMS;
export const HARNESS_EVOLUTION_MULTI_CASE_IDS = LONG_HORIZON_MULTI_CASE_IDS;
export const HARNESS_EVOLUTION_MULTI_FAMILY = 'real-windows-glm-multi-case-harness-evolution';
export const HARNESS_EVOLUTION_MULTI_MAX_RUNS = 10;

const DIGEST_RE = /^[a-f0-9]{64}$/;
const FINAL_STATES = new Set(['pass', 'fail', 'unavailable', 'error']);
const VERDICTS = new Set(['pass', 'warn', 'fail', 'inconclusive']);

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

function validStrings(value, max = 32) {
  return Array.isArray(value) && value.length <= max
    && value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 128);
}

export function validateHarnessEvolutionMultiCaseRows(
  rows,
  runs = 1,
  arms = HARNESS_EVOLUTION_MULTI_ARMS,
  caseIds = HARNESS_EVOLUTION_MULTI_CASE_IDS,
) {
  const armList = Array.isArray(arms) ? [...arms] : [...HARNESS_EVOLUTION_MULTI_ARMS];
  const caseList = Array.isArray(caseIds) ? [...caseIds] : [...HARNESS_EVOLUTION_MULTI_CASE_IDS];
  if (!Number.isInteger(runs) || runs < 1 || runs > HARNESS_EVOLUTION_MULTI_MAX_RUNS
      || armList.length === 0 || caseList.length === 0
      || armList.some(arm => !HARNESS_EVOLUTION_MULTI_ARMS.includes(arm))
      || caseList.some(caseId => !HARNESS_EVOLUTION_MULTI_CASE_IDS.includes(caseId))
      || new Set(armList).size !== armList.length || new Set(caseList).size !== caseList.length) {
    throw new Error('harness evolution multi-case matrix dimensions are invalid');
  }
  if (!Array.isArray(rows) || rows.length !== runs * armList.length * caseList.length) {
    throw new Error('harness evolution multi-case matrix is incomplete');
  }
  const seen = new Set();
  let identity = null;
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.arm}`;
    if (!row || !caseList.includes(row.caseId) || !Number.isInteger(row.run) || row.run < 1 || row.run > runs
        || !armList.includes(row.arm) || seen.has(key)) {
      throw new Error('harness evolution multi-case rows must form a unique complete matrix');
    }
    seen.add(key);
    const definition = getLongHorizonMultiCaseDefinition(row.caseId);
    if (row.family !== HARNESS_EVOLUTION_MULTI_FAMILY || row.split !== definition.split
        || typeof row.ok !== 'boolean' || !validCount(row.stepCount) || !validCount(row.requestCount)
        || !validCount(row.tokens) || !FINAL_STATES.has(row.finalState)
        || typeof row.proposalDigest !== 'string' || !DIGEST_RE.test(row.proposalDigest)
        || typeof row.evaluationDigest !== 'string' || !DIGEST_RE.test(row.evaluationDigest)
        || !VERDICTS.has(row.evaluationVerdict) || !validStrings(row.evaluationReasonCodes)
        || typeof row.predictionsPass !== 'boolean' || row.heldOut !== true
        || row.networkRequests !== 0 || row.secretSafe !== true) {
      throw new Error(`invalid harness evolution multi-case row for ${key}`);
    }
    if (row.arm === 'baseline' && (row.ok !== false || row.finalState === 'pass')) {
      throw new Error(`baseline harness row must preserve failed evidence for ${key}`);
    }
    if (row.arm === 'stage-aware' && (row.ok !== true || row.finalState !== 'pass')) {
      throw new Error(`candidate harness row must preserve successful evidence for ${key}`);
    }
    const current = JSON.stringify([row.proposalDigest, row.evaluationDigest, row.evaluationVerdict,
      [...row.evaluationReasonCodes].sort(), row.predictionsPass, row.heldOut]);
    if (identity === null) identity = current;
    else if (identity !== current) throw new Error('harness evolution multi-case evaluation identity drifted');
  }
  return true;
}

export function harnessEvolutionMultiCaseEvidenceDigest(
  rows,
  runs = 1,
  arms = HARNESS_EVOLUTION_MULTI_ARMS,
  caseIds = HARNESS_EVOLUTION_MULTI_CASE_IDS,
) {
  validateHarnessEvolutionMultiCaseRows(rows, runs, arms, caseIds);
  return createHash('sha256').update(JSON.stringify(canonical({
    rows, runs, arms: [...arms], caseIds: [...caseIds],
  }))).digest('hex');
}

export function assessHarnessEvolutionMultiCaseEvidence(rows, runs = 1) {
  const reasonCodes = [];
  try {
    validateHarnessEvolutionMultiCaseRows(rows, runs);
  } catch {
    reasonCodes.push('invalid-matrix');
  }
  const valid = Array.isArray(rows) ? rows : [];
  if (!valid.every(row => row.predictionsPass === true)) reasonCodes.push('prediction-failure');
  if (!valid.every(row => row.heldOut === true)) reasonCodes.push('not-held-out');
  if (!valid.every(row => row.networkRequests === 0)) reasonCodes.push('network-observed');
  if (!valid.every(row => row.secretSafe === true)) reasonCodes.push('secret-safety-failure');
  const evaluationReasonCodes = [...new Set(valid.flatMap(row => row.evaluationReasonCodes ?? []))].sort();
  const evaluationVerdicts = [...new Set(valid.map(row => row.evaluationVerdict))].sort();
  const status = reasonCodes.length === 0 ? 'PASS' : 'FAIL';
  return {
    status,
    reasonCodes,
    observations: valid.length,
    runs,
    tasks: new Set(valid.map(row => row.caseId)).size,
    baselineFailures: valid.filter(row => row.arm === 'baseline' && !row.ok).length,
    candidateSuccesses: valid.filter(row => row.arm === 'stage-aware' && row.ok).length,
    networkRequests: valid.reduce((sum, row) => sum + (row.networkRequests ?? 0), 0),
    evaluationVerdicts,
    evaluationReasonCodes,
    promotionReady: status === 'PASS' && evaluationVerdicts.length === 1 && evaluationVerdicts[0] === 'pass',
    realArtifactReplay: true,
    sourceRealCampaign: true,
    heldOut: valid.length > 0 && valid.every(row => row.heldOut === true),
    newTaskSuccessEvidence: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
