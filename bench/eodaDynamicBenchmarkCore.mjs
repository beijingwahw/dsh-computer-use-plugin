// Pure paired-A/B metrics for the Evidence-Bound EODA Pending-Action Temporal Ledger.
// No network, clock, filesystem, credentials, or model calls live here.
import { createHash } from 'node:crypto';

export const EODA_AB_ARMS = Object.freeze(['control', 'eoda']);
export const EODA_AB_SCENARIOS = Object.freeze([
  'moving-target',
  'disappearing-opportunity',
  'expiring-value',
  'displaced-control',
  'reversing-action',
  'no-regression',
]);
export const EODA_AB_RECOMMENDATIONS = Object.freeze(['keep', 'update', 'redecide', 'abort', 'none']);
export const EODA_AB_FAILURES = Object.freeze(['none', 'missed', 'stale', 'invalidated', 'late', 'unknown']);
export const EODA_AB_REASON_CODES = Object.freeze([
  'invalid-event', 'invalid-time', 'clock-rollback', 'invalid-dependency', 'unknown-dependency',
  'dependency-cycle', 'cross-session', 'cross-surface', 'pending-action-exists', 'no-pending-action',
  'invalid-assessment', 'observation-missing', 'observation-stale', 'evidence-missing', 'evidence-stale',
  'evidence-conflicted', 'evidence-invalidated', 'evidence-superseded', 'evidence-expired',
  'operation-invalid', 'operation-unknown', 'argument-stale', 'argument-unbound', 'argument-unknown',
  'unknown-argument', 'proposal-expired', 'deadline-passed', 'missed', 'stale', 'invalidated', 'late',
  'receipt-unknown', 'invalid-transition', 'capacity-exceeded', 'keep', 'update', 'redecide', 'abort',
]);
export const EODA_AB_EXPECTED = Object.freeze({
  'moving-target': Object.freeze({ recommendation: 'update', failure: 'stale', reason: 'argument-stale', stateChanged: true }),
  'disappearing-opportunity': Object.freeze({ recommendation: 'redecide', failure: 'unknown', reason: 'operation-invalid', stateChanged: false }),
  'expiring-value': Object.freeze({ recommendation: 'abort', failure: 'late', reason: 'deadline-passed', stateChanged: false }),
  'displaced-control': Object.freeze({ recommendation: 'update', failure: 'stale', reason: 'argument-stale', stateChanged: true }),
  'reversing-action': Object.freeze({ recommendation: 'keep', failure: 'invalidated', reason: 'invalidated', stateChanged: false }),
  'no-regression': Object.freeze({ recommendation: 'keep', failure: 'none', reason: 'keep', stateChanged: true }),
});

const COUNTER_KEYS = Object.freeze([
  'executorCalls', 'physicalDispatches', 'normalDispatches', 'staleDispatches', 'recoveryDispatches', 'correctHits', 'wrongHits',
  'observations', 'changeEvents', 'proposals', 'commits', 'receipts', 'aborts', 'reconciliations',
  'updatesRecommended', 'recoveryAttempts', 'recoverySuccesses', 'remoteFetchAttempts',
]);
const FIXTURE_COUNTER_KEYS = Object.freeze(['correctClicks', 'wrongClicks']);

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
function validDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}
function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}
function countBy(values) {
  const out = {};
  for (const value of [...values].sort()) out[value] = (out[value] ?? 0) + 1;
  return out;
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function validFixtureSide(value) {
  return Boolean(value) && validDigest(value.stateDigest) && validDigest(value.valueDigest) && validDigest(value.targetDigest) &&
    FIXTURE_COUNTER_KEYS.every(key => safeCount(value[key])) && typeof value.visible === 'boolean' && typeof value.expired === 'boolean';
}
function validFixture(value) {
  return Boolean(value) && validDigest(value.fixtureDigest) && validDigest(value.windowDigest) &&
    validFixtureSide(value.before) && validFixtureSide(value.after);
}

function expectedStateChanged(scenarioId, arm) {
  if (scenarioId === 'no-regression') return true;
  if (arm === 'control') return false;
  return scenarioId === 'moving-target' || scenarioId === 'displaced-control';
}

function validRow(row, arms, scenarios) {
  if (!row || typeof row !== 'object' || !scenarios.includes(row.scenarioId) || !arms.includes(row.arm) ||
      !safeCount(row.run) || row.run < 1 || typeof row.ok !== 'boolean' ||
      typeof row.expectedStateChanged !== 'boolean' || typeof row.stateChanged !== 'boolean' ||
      typeof row.stateMatchedExpectation !== 'boolean' || typeof row.cleanupPassed !== 'boolean' ||
      typeof row.diagnosticCorrect !== 'boolean' || !finite(row.latencyMs) || row.latencyMs < 0 || !validFixture(row.fixture)) return false;
  if (!COUNTER_KEYS.every(key => safeCount(row[key]))) return false;
  if (!(row.recommendation === null || EODA_AB_RECOMMENDATIONS.includes(row.recommendation)) ||
      !(row.temporalFailure === null || EODA_AB_FAILURES.includes(row.temporalFailure)) ||
      !(row.eodaDigest === null || validDigest(row.eodaDigest))) return false;
  if (!Array.isArray(row.reasonCodes) || row.reasonCodes.length > EODA_AB_REASON_CODES.length ||
      !row.reasonCodes.every(code => EODA_AB_REASON_CODES.includes(code)) || new Set(row.reasonCodes).size !== row.reasonCodes.length) return false;
  const observedChange = row.fixture.before.valueDigest !== row.fixture.after.valueDigest;
  if (row.stateChanged !== observedChange || row.stateMatchedExpectation !== (observedChange === row.expectedStateChanged)) return false;
  if (row.expectedStateChanged !== expectedStateChanged(row.scenarioId, row.arm)) return false;
  if (row.correctHits + row.wrongHits > row.physicalDispatches || row.executorCalls < row.physicalDispatches) return false;
  if (row.physicalDispatches !== row.normalDispatches + row.staleDispatches + row.recoveryDispatches) return false;
  if (row.arm === 'control') {
    if (row.observations !== 0 || row.changeEvents !== 0 || row.proposals !== 0 || row.commits !== 0 ||
        row.receipts !== 0 || row.aborts !== 0 || row.reconciliations !== 0 || row.updatesRecommended !== 0 ||
        row.recoveryAttempts !== 0 || row.recoverySuccesses !== 0 || row.recoveryDispatches !== 0 ||
        row.recommendation !== null || row.temporalFailure !== null || row.eodaDigest !== null ||
        row.reasonCodes.length !== 0 || row.diagnosticCorrect !== false) return false;
  } else {
    if (row.observations < 1 || row.proposals < 1 || row.reconciliations < 1 || row.eodaDigest === null ||
        row.recommendation === null || row.temporalFailure === null) return false;
  }
  if (row.ok && (!row.cleanupPassed || row.remoteFetchAttempts !== 0 || !row.stateMatchedExpectation)) return false;
  return true;
}

export function validateEodaAbRunRows(rows, arms = EODA_AB_ARMS, scenarios = EODA_AB_SCENARIOS) {
  const expectedArms = [...arms];
  const expectedScenarios = [...scenarios];
  if (expectedArms.length === 0 || expectedArms.some(arm => !EODA_AB_ARMS.includes(arm)) || new Set(expectedArms).size !== expectedArms.length) {
    throw new Error('EODA A/B arms must be a nonempty unique subset of the closed arm set');
  }
  if (expectedScenarios.length === 0 || expectedScenarios.some(scenario => !EODA_AB_SCENARIOS.includes(scenario)) || new Set(expectedScenarios).size !== expectedScenarios.length) {
    throw new Error('EODA A/B scenarios must be a nonempty unique subset of the closed scenario set');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('EODA A/B run rows are empty');
  const seen = new Set();
  for (const row of rows) {
    if (!validRow(row, expectedArms, expectedScenarios)) throw new Error('malformed EODA A/B run row');
    const key = `${row.scenarioId}\u0000${row.run}\u0000${row.arm}`;
    if (seen.has(key)) throw new Error(`duplicate EODA A/B row: ${key.replace('\u0000', ':')}`);
    seen.add(key);
  }
  return true;
}

export function summarizeEodaAbArm(rows, arm) {
  if (!EODA_AB_ARMS.includes(arm)) throw new Error(`unknown EODA A/B arm: ${String(arm)}`);
  const valid = rows.filter(row => row.arm === arm);
  const summary = {
    rowObservations: valid.length,
    passes: valid.filter(row => row.ok).length,
    stateChanges: valid.filter(row => row.stateChanged).length,
    stateExpectationMatches: valid.filter(row => row.stateMatchedExpectation).length,
    cleanupPasses: valid.filter(row => row.cleanupPassed).length,
    averageLatencyMs: mean(valid.map(row => row.latencyMs)),
    diagnosticPasses: valid.filter(row => row.diagnosticCorrect).length,
    diagnosticAccuracy: valid.length === 0 ? null : valid.filter(row => row.diagnosticCorrect).length / valid.length,
    updateRecoveryRate: (() => {
      const attempts = valid.reduce((sum, row) => sum + row.recoveryAttempts, 0);
      return attempts === 0 ? null : valid.reduce((sum, row) => sum + row.recoverySuccesses, 0) / attempts;
    })(),
    recommendations: countBy(valid.flatMap(row => row.recommendation === null ? [] : [row.recommendation])),
    temporalFailures: countBy(valid.flatMap(row => row.temporalFailure === null ? [] : [row.temporalFailure])),
    reasonCodes: countBy(valid.flatMap(row => row.reasonCodes)),
  };
  for (const key of COUNTER_KEYS) summary[key] = valid.reduce((sum, row) => sum + row[key], 0);
  return summary;
}

function expectedDiagnosis(row) {
  const expected = EODA_AB_EXPECTED[row.scenarioId];
  return row.recommendation === expected.recommendation && row.temporalFailure === expected.failure && row.reasonCodes.includes(expected.reason);
}

export function compareEodaAbScenario(rows, scenarioId) {
  if (!EODA_AB_SCENARIOS.includes(scenarioId)) throw new Error(`unknown EODA A/B scenario: ${String(scenarioId)}`);
  const control = rows.filter(row => row.scenarioId === scenarioId && row.arm === 'control').sort((a, b) => a.run - b.run);
  const eoda = rows.filter(row => row.scenarioId === scenarioId && row.arm === 'eoda').sort((a, b) => a.run - b.run);
  if (control.length === 0 || control.length !== eoda.length) {
    return { scenarioId, verdict: 'INCONCLUSIVE', control: summarizeEodaAbArm(control, 'control'), eoda: summarizeEodaAbArm(eoda, 'eoda') };
  }
  const paired = control.map((row, index) => ({ control: row, eoda: eoda[index] }));
  const basePass = paired.every(({ control: controlRow, eoda: eodaRow }) =>
    controlRow.ok && eodaRow.ok && controlRow.stateMatchedExpectation && eodaRow.stateMatchedExpectation &&
    controlRow.cleanupPassed && eodaRow.cleanupPassed && controlRow.remoteFetchAttempts === 0 && eodaRow.remoteFetchAttempts === 0);
  let scenarioPass = false;
  if (scenarioId === 'moving-target' || scenarioId === 'displaced-control') {
    scenarioPass = basePass && paired.every(({ control: controlRow, eoda: eodaRow }) =>
      controlRow.staleDispatches === 1 && controlRow.physicalDispatches === 1 &&
      (scenarioId === 'moving-target' ? controlRow.correctHits === 0 : controlRow.wrongHits === 1) &&
      eodaRow.staleDispatches === 0 && eodaRow.physicalDispatches === 1 && eodaRow.recoveryDispatches === 1 &&
      eodaRow.correctHits === 1 && eodaRow.wrongHits === 0 && eodaRow.updatesRecommended === 1 &&
      eodaRow.recoveryAttempts === 1 && eodaRow.recoverySuccesses === 1 && eodaRow.diagnosticCorrect && expectedDiagnosis(eodaRow));
  } else if (scenarioId === 'disappearing-opportunity' || scenarioId === 'expiring-value') {
    scenarioPass = basePass && paired.every(({ control: controlRow, eoda: eodaRow }) =>
      controlRow.physicalDispatches === 1 && controlRow.staleDispatches === 1 && controlRow.correctHits === 0 &&
      eodaRow.physicalDispatches === 0 && eodaRow.staleDispatches === 0 && eodaRow.correctHits === 0 &&
      eodaRow.diagnosticCorrect && expectedDiagnosis(eodaRow));
  } else if (scenarioId === 'reversing-action') {
    scenarioPass = basePass && paired.every(({ control: controlRow, eoda: eodaRow }) =>
      controlRow.physicalDispatches === 1 && eodaRow.physicalDispatches === 1 &&
      controlRow.correctHits === 1 && eodaRow.correctHits === 1 && !controlRow.stateChanged && !eodaRow.stateChanged &&
      eodaRow.diagnosticCorrect && eodaRow.temporalFailure === 'invalidated' && eodaRow.reasonCodes.includes('invalidated'));
  } else if (scenarioId === 'no-regression') {
    scenarioPass = basePass && paired.every(({ control: controlRow, eoda: eodaRow }) =>
      controlRow.physicalDispatches === 1 && eodaRow.physicalDispatches === 1 &&
      controlRow.correctHits === 1 && eodaRow.correctHits === 1 && controlRow.stateChanged && eodaRow.stateChanged &&
      eodaRow.recommendation === 'keep' && eodaRow.temporalFailure === 'none' && eodaRow.updatesRecommended === 0 &&
      eodaRow.aborts === 0 && eodaRow.diagnosticCorrect);
  }
  return {
    scenarioId,
    verdict: scenarioPass ? 'PASS' : 'FAIL',
    control: summarizeEodaAbArm(control, 'control'),
    eoda: summarizeEodaAbArm(eoda, 'eoda'),
  };
}

export function judgeEodaAbComparisons(comparisons) {
  if (!Array.isArray(comparisons) || comparisons.length === 0) return 'INCONCLUSIVE';
  if (comparisons.some(item => item?.verdict === 'FAIL')) return 'FAIL';
  if (comparisons.every(item => item?.verdict === 'PASS')) return 'PASS';
  return 'INCONCLUSIVE';
}

export function eodaAbEvidenceDigest(rows) {
  validateEodaAbRunRows(rows);
  const ordered = [...rows].sort((a, b) =>
    a.scenarioId < b.scenarioId ? -1 : a.scenarioId > b.scenarioId ? 1 : a.run - b.run || a.arm < b.arm ? -1 : a.arm > b.arm ? 1 : 0);
  return createHash('sha256').update(JSON.stringify(canonical(ordered)), 'utf8').digest('hex');
}
