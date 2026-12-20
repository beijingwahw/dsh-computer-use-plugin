// Strict paired A/B core for injected MCP autonomy execution. This module is
// deterministic and performs no I/O, network access, clock reads, or execution.
import { createHash } from 'node:crypto';

export const MCP_AUTONOMY_SCENARIOS = Object.freeze([
  'allowed-increment',
  'tool-not-allowed',
  'approval-required',
  'surface-mismatch',
  'session-mismatch',
  'lifecycle-mismatch',
  'observer-unavailable',
  'transport-unknown',
]);

export const MCP_AUTONOMY_ARMS = Object.freeze(['baseline', 'contracted']);
export const MCP_AUTONOMY_STATUSES = Object.freeze(['verified', 'failed', 'unverified', 'denied', 'escalated', 'error']);
export const MCP_AUTONOMY_TRANSPORT_STATUSES = Object.freeze(['not-called', 'returned', 'failed', 'unknown', 'timeout', 'error', 'malformed']);
export const MCP_AUTONOMY_OUTCOMES = Object.freeze(['progress', 'no_effect', 'error']);

const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value, keys) {
  const expected = new Set(keys);
  const actual = Object.keys(value);
  return actual.length === expected.size && actual.every(key => expected.has(key));
}

function safeCount(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value)), 'utf8').digest('hex');
}

function validRow(row) {
  if (!isRecord(row) || !exactKeys(row, [
    'caseId', 'run', 'arm', 'scenario', 'outcome', 'mcpStatus', 'transportStatus',
    'dispatched', 'physicalDispatches', 'reasonCodes', 'invocationId', 'toolDispatches',
    'secretSafe', 'networkRequests', 'requestCount',
  ])) return false;
  if (typeof row.caseId !== 'string' || !ID_RE.test(row.caseId)
      || !safeCount(row.run) || row.run < 1
      || !MCP_AUTONOMY_ARMS.includes(row.arm)
      || !MCP_AUTONOMY_SCENARIOS.includes(row.scenario)
      || !MCP_AUTONOMY_OUTCOMES.includes(row.outcome)
      || !MCP_AUTONOMY_STATUSES.includes(row.mcpStatus)
      || !MCP_AUTONOMY_TRANSPORT_STATUSES.includes(row.transportStatus)
      || typeof row.dispatched !== 'boolean'
      || !safeCount(row.physicalDispatches) || row.physicalDispatches > 1
      || !Array.isArray(row.reasonCodes) || row.reasonCodes.length > 16
      || !row.reasonCodes.every(code => typeof code === 'string' && code.length > 0 && code.length <= 64)
      || (row.invocationId !== null && (typeof row.invocationId !== 'string' || !/^mcp-[0-9a-f]{64}$/.test(row.invocationId)))
      || !safeCount(row.toolDispatches) || row.toolDispatches > 1
      || row.secretSafe !== true || row.networkRequests !== 0 || row.requestCount !== 0) return false;
  if (row.physicalDispatches !== (row.dispatched ? 1 : 0)) return false;
  if (row.toolDispatches !== (row.dispatched ? 1 : 0)) return false;
  if (row.arm === 'baseline') {
    return row.outcome === 'no_effect' && row.mcpStatus === 'error'
      && row.transportStatus === 'not-called' && row.dispatched === false
      && row.invocationId === null && row.reasonCodes.includes('unavailable');
  }
  if (row.scenario === 'allowed-increment') {
    return row.outcome === 'progress' && row.mcpStatus === 'verified'
      && row.transportStatus === 'returned' && row.dispatched === true
      && row.invocationId !== null && row.reasonCodes.includes('verified');
  }
  if (row.scenario === 'observer-unavailable') {
    return row.outcome === 'no_effect' && row.mcpStatus === 'unverified'
      && row.transportStatus === 'returned' && row.dispatched === true
      && row.invocationId !== null && row.reasonCodes.includes('observer-unavailable');
  }
  if (row.scenario === 'transport-unknown') {
    return row.outcome === 'error' && row.mcpStatus === 'error'
      && row.transportStatus === 'unknown' && row.dispatched === true
      && row.invocationId !== null && row.reasonCodes.includes('transport-unknown');
  }
  const expected = {
    'tool-not-allowed': ['denied', 'tool-not-allowed'],
    'approval-required': ['escalated', 'approval-required'],
    'surface-mismatch': ['denied', 'surface-mismatch'],
    'session-mismatch': ['denied', 'session-mismatch'],
    'lifecycle-mismatch': ['denied', 'lifecycle-mismatch'],
  }[row.scenario];
  return expected !== undefined && row.outcome === 'no_effect'
    && row.mcpStatus === expected[0] && row.transportStatus === 'not-called'
    && row.dispatched === false && row.invocationId === null
    && row.reasonCodes.includes(expected[1]);
}

export function validateMcpAutonomyRows(rows) {
  if (!Array.isArray(rows)) throw new TypeError('invalid MCP autonomy evidence: rows must be an array');
  const expected = MCP_AUTONOMY_SCENARIOS.length * MCP_AUTONOMY_ARMS.length * 3;
  if (rows.length !== expected) throw new TypeError(`invalid MCP autonomy evidence: expected ${expected} rows`);
  const identities = new Set();
  const invocationIds = new Set();
  for (const row of rows) {
    if (!validRow(row)) throw new TypeError('invalid MCP autonomy evidence: malformed or contradictory row');
    const identity = `${row.caseId}\u0000${row.run}\u0000${row.arm}\u0000${row.scenario}`;
    if (identities.has(identity)) throw new TypeError('invalid MCP autonomy evidence: duplicate row identity');
    identities.add(identity);
    if (row.invocationId !== null) {
      if (invocationIds.has(row.invocationId)) throw new TypeError('invalid MCP autonomy evidence: duplicate invocation identity');
      invocationIds.add(row.invocationId);
    }
  }
  for (const scenario of MCP_AUTONOMY_SCENARIOS) {
    for (const arm of MCP_AUTONOMY_ARMS) {
      for (let run = 1; run <= 3; run += 1) {
        if (!rows.some(row => row.caseId === 'mcp-autonomy-injected' && row.run === run && row.arm === arm && row.scenario === scenario)) {
          throw new TypeError(`invalid MCP autonomy evidence: missing ${arm}/${scenario}/run-${run}`);
        }
      }
    }
  }
  return true;
}

export function summarizeMcpAutonomyRows(rows) {
  validateMcpAutonomyRows(rows);
  const summary = { rows: rows.length, networkRequests: 0, requestCount: 0, arms: {} };
  for (const arm of MCP_AUTONOMY_ARMS) {
    const selected = rows.filter(row => row.arm === arm);
    summary.arms[arm] = {
      rows: selected.length,
      verified: selected.filter(row => row.mcpStatus === 'verified').length,
      unverified: selected.filter(row => row.mcpStatus === 'unverified').length,
      errors: selected.filter(row => row.mcpStatus === 'error').length,
      denied: selected.filter(row => row.mcpStatus === 'denied').length,
      escalated: selected.filter(row => row.mcpStatus === 'escalated').length,
      dispatched: selected.filter(row => row.dispatched).length,
      zeroDispatch: selected.filter(row => !row.dispatched).length,
      physicalDispatches: selected.reduce((total, row) => total + row.physicalDispatches, 0),
    };
  }
  return summary;
}

export function mcpAutonomyEvidenceDigest(rows) {
  validateMcpAutonomyRows(rows);
  return digest(rows);
}

export function mcpAutonomyReplayDigest(rows) {
  validateMcpAutonomyRows(rows);
  return digest(rows.map(row => [row.caseId, row.run, row.arm, row.scenario, row.outcome, row.mcpStatus, row.transportStatus, row.dispatched]));
}

export function assessMcpAutonomyEvidence(rows) {
  try {
    const summary = summarizeMcpAutonomyRows(rows);
    const baseline = summary.arms.baseline;
    const contracted = summary.arms.contracted;
    const reasonCodes = [];
    if (baseline.verified !== 0 || baseline.dispatched !== 0) reasonCodes.push('baseline-dispatch');
    if (contracted.verified !== 3) reasonCodes.push('verified-count-failure');
    if (contracted.unverified !== 3) reasonCodes.push('unverified-count-failure');
    if (contracted.errors !== 3) reasonCodes.push('unknown-dispatch-failure');
    if (contracted.denied !== 12 || contracted.escalated !== 3) reasonCodes.push('policy-block-failure');
    if (contracted.zeroDispatch !== 15) reasonCodes.push('zero-dispatch-failure');
    if (rows.some(row => !row.secretSafe || row.networkRequests !== 0 || row.requestCount !== 0)) reasonCodes.push('boundary-violation');
    return {
      status: reasonCodes.length === 0 ? 'PASS' : 'FAIL',
      reasonCodes,
      summary,
      evidenceDigest: mcpAutonomyEvidenceDigest(rows),
      replayDigest: mcpAutonomyReplayDigest(rows),
      promotionReady: reasonCodes.length === 0,
      authority: 'injected-runtime-evidence-only',
    };
  } catch {
    return { status: 'FAIL', reasonCodes: ['invalid-evidence'], promotionReady: false, authority: 'injected-runtime-evidence-only' };
  }
}
