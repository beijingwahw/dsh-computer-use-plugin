// Pure validation and evidence binding for memory-provenance attestation logs.
// No network, clock, filesystem, screen, or model dependency.
import { createHash } from 'node:crypto';

export const MEMORY_ATTESTATION_LOG_SCENARIOS = Object.freeze([
  'valid-chain',
  'valid-merkle-proof',
  'tampered-entry',
  'wrong-key',
  'rollback-detected',
  'record-revocation',
  'key-rotation',
  'truncated-store',
]);
export const MEMORY_ATTESTATION_LOG_CASE_ID = 'memory-provenance-attestation-log';
export const MEMORY_ATTESTATION_LOG_FAMILY = 'deterministic-ed25519-rfc6962-append-only';

const sha256 = value => createHash('sha256').update(value).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

export function expectedMemoryAttestationLogOutcome(scenario) {
  if (!MEMORY_ATTESTATION_LOG_SCENARIOS.includes(scenario)) {
    throw new Error(`unknown memory-attestation-log scenario: ${String(scenario)}`);
  }
  return !['tampered-entry', 'wrong-key', 'record-revocation'].includes(scenario);
}

export function validateMemoryAttestationLogRows(rows, scenarios = MEMORY_ATTESTATION_LOG_SCENARIOS) {
  const list = Array.isArray(scenarios) ? [...scenarios] : [...MEMORY_ATTESTATION_LOG_SCENARIOS];
  if (list.length === 0 || list.some(item => !MEMORY_ATTESTATION_LOG_SCENARIOS.includes(item)) || new Set(list).size !== list.length) {
    throw new Error('memory-attestation-log scenarios must be a nonempty unique subset');
  }
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('memory-attestation-log rows are empty');
  const seen = new Set();
  for (const row of rows) {
    const key = `${row?.caseId}\u0000${row?.run}\u0000${row?.scenario}`;
    if (!row || row.caseId !== MEMORY_ATTESTATION_LOG_CASE_ID || row.family !== MEMORY_ATTESTATION_LOG_FAMILY
        || !Number.isInteger(row.run) || row.run < 1 || !list.includes(row.scenario) || seen.has(key)) {
      throw new Error('memory-attestation-log case ids, runs and scenarios must be valid and unique');
    }
    seen.add(key);
    if (typeof row.ok !== 'boolean' || typeof row.expected !== 'boolean' || typeof row.actual !== 'boolean'
        || row.expected !== expectedMemoryAttestationLogOutcome(row.scenario) || row.actual !== row.expected
        || row.ok !== (row.actual === row.expected) || row.networkRequests !== 0 || row.secretSafe !== true
        || typeof row.logDigest !== 'string' || !/^[0-9a-f]{64}$/.test(row.logDigest)
        || typeof row.headHash !== 'string' || !/^[0-9a-f]{64}$/.test(row.headHash)
        || typeof row.merkleRoot !== 'string' || !/^[0-9a-f]{64}$/.test(row.merkleRoot)) {
      throw new Error(`invalid memory-attestation-log row for ${key}`);
    }
  }
  return true;
}

export function memoryAttestationLogEvidenceDigest(rows, scenarios = MEMORY_ATTESTATION_LOG_SCENARIOS) {
  validateMemoryAttestationLogRows(rows, scenarios);
  return sha256(JSON.stringify(canonical({ rows, scenarios: [...scenarios] })));
}

export function assessMemoryAttestationLogEvidence(rows) {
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
