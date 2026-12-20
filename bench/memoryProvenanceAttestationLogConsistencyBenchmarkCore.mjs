// Pure validation and evidence binding for memory-provenance consistency proofs.
// No network, clock, filesystem, screen, or model dependency.
import { createHash } from 'node:crypto';

export const MEMORY_CONSISTENCY_SCENARIOS = Object.freeze([
  'valid-proof',
  'equal-size',
  'tampered-path',
  'tampered-old-root',
  'tampered-new-root',
  'fork-rejected',
  'invalid-size',
]);
export const MEMORY_CONSISTENCY_CASE_ID = 'memory-provenance-attestation-log-consistency';
export const MEMORY_CONSISTENCY_FAMILY = 'deterministic-rfc6962-consistency';

const sha256 = value => createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function expectedMemoryConsistencyOutcome(scenario) {
  if (!MEMORY_CONSISTENCY_SCENARIOS.includes(scenario)) {
    throw new Error(`unknown memory-consistency scenario: ${String(scenario)}`);
  }
  return scenario === 'valid-proof' || scenario === 'equal-size';
}

export function validateMemoryConsistencyRows(rows, scenarios = MEMORY_CONSISTENCY_SCENARIOS) {
  const list = Array.isArray(scenarios) ? [...scenarios] : [...MEMORY_CONSISTENCY_SCENARIOS];
  if (list.length === 0 || list.some(item => !MEMORY_CONSISTENCY_SCENARIOS.includes(item)) || new Set(list).size !== list.length) {
    throw new Error('memory-consistency scenarios must be a nonempty unique subset');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('memory-consistency rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.scenario}`;
    if (!row || row.caseId !== MEMORY_CONSISTENCY_CASE_ID || row.family !== MEMORY_CONSISTENCY_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !list.includes(row.scenario) || seen.has(key)) {
      throw new Error('memory-consistency case ids, runs and scenarios must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || typeof row.expected !== 'boolean' || typeof row.actual !== 'boolean'
        || row.expected !== expectedMemoryConsistencyOutcome(row.scenario) || row.actual !== row.expected
        || row.ok !== (row.actual === row.expected) || row.networkRequests !== 0 || row.secretSafe !== true
        || typeof row.proofDigest !== 'string' || !/^[0-9a-f]{64}$/.test(row.proofDigest)
        || typeof row.fromRoot !== 'string' || !/^[0-9a-f]{64}$/.test(row.fromRoot)
        || typeof row.toRoot !== 'string' || !/^[0-9a-f]{64}$/.test(row.toRoot)) {
      throw new Error(`invalid memory-consistency row for ${key}`);
    }
  }
  return true;
}

export function memoryConsistencyEvidenceDigest(rows, scenarios = MEMORY_CONSISTENCY_SCENARIOS) {
  validateMemoryConsistencyRows(rows, scenarios);
  return sha256(JSON.stringify(canonical({ rows, scenarios: [...scenarios] })));
}

export function assessMemoryConsistencyEvidence(rows) {
  const valid = Array.isArray(rows) ? rows : [];
  const reasonCodes = [];
  if (valid.length === 0 || !valid.every(row => row.ok === true)) reasonCodes.push('scenario-failure');
  if (!valid.every(row => row.networkRequests === 0)) reasonCodes.push('network-observed');
  if (!valid.every(row => row.secretSafe === true)) reasonCodes.push('secret-safety-failure');
  const status = reasonCodes.length === 0 ? 'PASS' : 'FAIL';
  return {
    status,
    reasonCodes,
    observations: valid.length,
    verified: valid.filter(row => row.actual === true).length,
    rejected: valid.filter(row => row.actual === false).length,
    networkRequests: valid.reduce((sum, row) => sum + row.networkRequests, 0),
    realScreen: false,
    modelPlanning: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
  };
}
