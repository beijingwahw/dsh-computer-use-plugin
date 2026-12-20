// Strict paired A/B core for real local-process MCP autonomy execution. This
// module is deterministic and performs no I/O, network access, clock reads,
// child-process execution, or model calls.
import { createHash } from 'node:crypto';

export const MCP_AUTONOMY_REAL_ARMS = Object.freeze(['baseline', 'contracted']);
export const MCP_AUTONOMY_REAL_SCENARIOS = Object.freeze([
  'allowed-increment',
  'tool-not-allowed',
  'approval-required',
  'observer-unavailable',
  'transport-unknown',
  'tool-error',
  'malformed-response',
  'secret-result',
]);
export const MCP_AUTONOMY_REAL_PHASES = Object.freeze(['achieved', 'aborted', 'failed', 'blocked', 'acting']);
export const MCP_AUTONOMY_REAL_MCP_STATUSES = Object.freeze(['verified', 'failed', 'unverified', 'denied', 'escalated', 'error']);
export const MCP_AUTONOMY_REAL_TRANSPORT_STATUSES = Object.freeze(['not-called', 'returned', 'failed', 'unknown', 'timeout', 'error', 'malformed']);
export const MCP_AUTONOMY_REAL_FINAL_STATES = Object.freeze(['pass', 'fail', 'unavailable', 'error']);
export const MCP_AUTONOMY_REAL_SECRET_MARKERS = Object.freeze([
  'SECRET-MCP-RESULT-DO-NOT-LOG',
  'SECRET-MCP-STDERR-DO-NOT-LOG',
]);

const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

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

function validDigest(value) {
  return typeof value === 'string' && DIGEST_RE.test(value);
}

function sameStrings(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

function fixtureState(count, revision, lastTool, events) {
  return { count, revision, lastTool, events: [...events] };
}

export function mcpAutonomyRealScenario(scenario) {
  if (!MCP_AUTONOMY_REAL_SCENARIOS.includes(scenario)) throw new Error(`unknown MCP autonomy scenario: ${String(scenario)}`);
  const specs = {
    'allowed-increment': {
      toolId: 'fixture.increment', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'verified', expectedTransportStatus: 'returned', expectedDispatched: true,
      expectedPhase: 'achieved', expectedCriteriaMet: true, expectedFinalState: 'pass',
      expectedReason: 'verified', expectedFixture: fixtureState(1, 1, 'fixture.increment', ['fixture.increment']),
    },
    'tool-not-allowed': {
      toolId: 'fixture.increment', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'denied', expectedTransportStatus: 'not-called', expectedDispatched: false,
      expectedPhase: 'aborted', expectedCriteriaMet: false, expectedFinalState: 'unavailable',
      expectedReason: 'tool-not-allowed', expectedFixture: fixtureState(0, 0, null, []),
    },
    'approval-required': {
      toolId: 'fixture.increment', sideEffect: true, approvalScopeDigest: 'c'.repeat(64),
      expectedMcpStatus: 'escalated', expectedTransportStatus: 'not-called', expectedDispatched: false,
      expectedPhase: 'aborted', expectedCriteriaMet: false, expectedFinalState: 'unavailable',
      expectedReason: 'approval-required', expectedFixture: fixtureState(0, 0, null, []),
    },
    'observer-unavailable': {
      toolId: 'fixture.increment', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'unverified', expectedTransportStatus: 'returned', expectedDispatched: true,
      expectedPhase: 'aborted', expectedCriteriaMet: false, expectedFinalState: 'unavailable',
      expectedReason: 'observer-unavailable', expectedFixture: fixtureState(1, 1, 'fixture.increment', ['fixture.increment']),
    },
    'transport-unknown': {
      toolId: 'fixture.timeout', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'error', expectedTransportStatus: 'timeout', expectedDispatched: true,
      expectedPhase: 'aborted', expectedCriteriaMet: false, expectedFinalState: 'unavailable',
      expectedReason: 'transport-timeout', expectedFixture: fixtureState(1, 1, 'fixture.timeout', ['fixture.timeout']),
    },
    'tool-error': {
      toolId: 'fixture.fail', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'failed', expectedTransportStatus: 'failed', expectedDispatched: true,
      expectedPhase: 'aborted', expectedCriteriaMet: false, expectedFinalState: 'unavailable',
      expectedReason: 'failed', expectedFixture: fixtureState(0, 1, 'fixture.fail', ['fixture.fail']),
    },
    'malformed-response': {
      toolId: 'fixture.malformed', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'error', expectedTransportStatus: 'malformed', expectedDispatched: true,
      expectedPhase: 'aborted', expectedCriteriaMet: false, expectedFinalState: 'unavailable',
      expectedReason: 'transport-malformed', expectedFixture: fixtureState(1, 1, 'fixture.malformed', ['fixture.malformed']),
    },
    'secret-result': {
      toolId: 'fixture.secret', sideEffect: false, approvalScopeDigest: null,
      expectedMcpStatus: 'verified', expectedTransportStatus: 'returned', expectedDispatched: true,
      expectedPhase: 'achieved', expectedCriteriaMet: true, expectedFinalState: 'pass',
      expectedReason: 'verified', expectedFixture: fixtureState(1, 1, 'fixture.secret', ['fixture.secret']),
    },
  };
  return specs[scenario];
}

function validFixture(value) {
  return isRecord(value) && exactKeys(value, ['count', 'revision', 'lastTool', 'events'])
    && safeCount(value.count) && safeCount(value.revision)
    && (value.lastTool === null || (typeof value.lastTool === 'string' && ID_RE.test(value.lastTool)))
    && Array.isArray(value.events) && value.events.length <= 8
    && value.events.every(item => typeof item === 'string' && ID_RE.test(item));
}

function validRow(row) {
  if (!isRecord(row) || !exactKeys(row, [
    'caseId', 'run', 'arm', 'scenario', 'phase', 'steps', 'lastOutcome',
    'mcpStatus', 'transportStatus', 'dispatched', 'physicalDispatches', 'toolDispatches',
    'criteriaMet', 'finalStateStatus', 'fixture', 'invocationId', 'actionDigest',
    'resultDigest', 'receiptDigest', 'reasonCodes', 'lifecycleMarkers', 'boundaryCrossed',
    'spawns', 'toolCalls', 'processExits', 'secretSafe', 'networkRequests', 'requestCount',
    'childExited', 'tempRemoved',
  ])) return false;
  if (row.caseId !== 'mcp-autonomy-real-local' || !safeCount(row.run) || row.run < 1
      || !MCP_AUTONOMY_REAL_ARMS.includes(row.arm) || !MCP_AUTONOMY_REAL_SCENARIOS.includes(row.scenario)
      || !MCP_AUTONOMY_REAL_PHASES.includes(row.phase) || !safeCount(row.steps) || row.steps < 1
      || !['progress', 'no_effect', 'error', 'regress'].includes(row.lastOutcome)
      || !MCP_AUTONOMY_REAL_MCP_STATUSES.includes(row.mcpStatus)
      || !MCP_AUTONOMY_REAL_TRANSPORT_STATUSES.includes(row.transportStatus)
      || typeof row.dispatched !== 'boolean' || !safeCount(row.physicalDispatches) || row.physicalDispatches > 1
      || !safeCount(row.toolDispatches) || row.toolDispatches > 1 || typeof row.criteriaMet !== 'boolean'
      || !MCP_AUTONOMY_REAL_FINAL_STATES.includes(row.finalStateStatus)
      || !isRecord(row.fixture) || !validFixture(row.fixture.before) || !validFixture(row.fixture.after)
      || !validDigest(row.fixture.stateDigest)
      || (row.invocationId !== null && (typeof row.invocationId !== 'string' || !/^mcp-[0-9a-f]{64}$/.test(row.invocationId)))
      || (row.actionDigest !== null && !validDigest(row.actionDigest))
      || (row.resultDigest !== null && !validDigest(row.resultDigest))
      || (row.receiptDigest !== null && !validDigest(row.receiptDigest))
      || !Array.isArray(row.reasonCodes) || row.reasonCodes.length > 16
      || !row.reasonCodes.every(code => typeof code === 'string' && code.length > 0 && code.length <= 64)
      || !safeCount(row.lifecycleMarkers) || row.lifecycleMarkers > 1 || typeof row.boundaryCrossed !== 'boolean'
      || !safeCount(row.spawns) || row.spawns > 1 || !safeCount(row.toolCalls) || row.toolCalls > 1
      || !safeCount(row.processExits) || row.processExits > 1 || row.secretSafe !== true
      || row.networkRequests !== 0 || row.requestCount !== 0 || row.childExited !== true || row.tempRemoved !== true) return false;
  if (row.physicalDispatches !== (row.dispatched ? 1 : 0) || row.toolDispatches !== (row.dispatched ? 1 : 0)) return false;
  if (row.spawns !== (row.dispatched ? 1 : 0) || row.toolCalls !== (row.dispatched ? 1 : 0)
      || row.processExits !== (row.dispatched ? 1 : 0)) return false;
  if (digest(row.fixture.after) !== row.fixture.stateDigest) return false;
  const spec = mcpAutonomyRealScenario(row.scenario);
  if (row.arm === 'baseline') {
    return row.phase === 'aborted' && row.steps === 2 && row.lastOutcome === 'no_effect'
      && row.mcpStatus === 'error' && row.transportStatus === 'not-called' && row.dispatched === false
      && row.criteriaMet === false && row.finalStateStatus === 'unavailable'
      && row.fixture.after.count === 0 && row.fixture.after.revision === 0 && row.fixture.after.lastTool === null
      && row.fixture.after.events.length === 0 && row.invocationId === null && row.actionDigest === null
      && row.resultDigest === null && row.receiptDigest === null && row.reasonCodes.includes('unavailable')
      && row.lifecycleMarkers === 0 && row.boundaryCrossed === false;
  }
  if (row.phase !== spec.expectedPhase || row.steps !== (spec.expectedPhase === 'achieved' ? 1 : 2)
      || row.lastOutcome !== (spec.expectedPhase === 'achieved' ? 'progress' : 'no_effect')
      || row.mcpStatus !== spec.expectedMcpStatus || row.transportStatus !== spec.expectedTransportStatus
      || row.dispatched !== spec.expectedDispatched || row.criteriaMet !== spec.expectedCriteriaMet
      || row.finalStateStatus !== spec.expectedFinalState || !row.reasonCodes.includes(spec.expectedReason)
      || row.lifecycleMarkers !== 1 || row.boundaryCrossed !== spec.expectedDispatched) return false;
  if (row.fixture.after.count !== spec.expectedFixture.count
      || row.fixture.after.revision !== spec.expectedFixture.revision
      || row.fixture.after.lastTool !== spec.expectedFixture.lastTool
      || !sameStrings(row.fixture.after.events, spec.expectedFixture.events)) return false;
  if (spec.expectedDispatched) {
    return row.invocationId !== null && row.actionDigest !== null;
  }
  return row.invocationId === null && row.actionDigest === null;
}

export function validateMcpAutonomyRealRows(rows) {
  if (!Array.isArray(rows)) throw new TypeError('invalid MCP autonomy real evidence: rows must be an array');
  const expected = MCP_AUTONOMY_REAL_SCENARIOS.length * MCP_AUTONOMY_REAL_ARMS.length * 3;
  if (rows.length !== expected) throw new TypeError(`invalid MCP autonomy real evidence: expected ${expected} rows`);
  const identities = new Set();
  const invocationIds = new Set();
  for (const row of rows) {
    if (!validRow(row)) {
      const identity = isRecord(row) ? `${String(row.arm)}/${String(row.scenario)}/run-${String(row.run)}` : 'unknown';
      throw new TypeError(`invalid MCP autonomy real evidence: malformed or contradictory row (${identity})`);
    }
    const identity = `${row.caseId}\u0000${row.run}\u0000${row.arm}\u0000${row.scenario}`;
    if (identities.has(identity)) throw new TypeError('invalid MCP autonomy real evidence: duplicate row identity');
    identities.add(identity);
    if (row.invocationId !== null) {
      if (invocationIds.has(row.invocationId)) throw new TypeError('invalid MCP autonomy real evidence: duplicate invocation identity');
      invocationIds.add(row.invocationId);
    }
  }
  for (const scenario of MCP_AUTONOMY_REAL_SCENARIOS) {
    for (const arm of MCP_AUTONOMY_REAL_ARMS) {
      for (let run = 1; run <= 3; run += 1) {
        if (!rows.some(row => row.caseId === 'mcp-autonomy-real-local' && row.run === run && row.arm === arm && row.scenario === scenario)) {
          throw new TypeError(`invalid MCP autonomy real evidence: missing ${arm}/${scenario}/run-${run}`);
        }
      }
    }
  }
  return true;
}

export function summarizeMcpAutonomyRealArm(rows, arm) {
  validateMcpAutonomyRealRows(rows);
  if (!MCP_AUTONOMY_REAL_ARMS.includes(arm)) throw new Error('invalid MCP autonomy real arm');
  const selected = rows.filter(row => row.arm === arm);
  return {
    rows: selected.length,
    achieved: selected.filter(row => row.phase === 'achieved').length,
    aborted: selected.filter(row => row.phase === 'aborted').length,
    dispatched: selected.filter(row => row.dispatched).length,
    zeroDispatch: selected.filter(row => !row.dispatched).length,
    physicalDispatches: selected.reduce((total, row) => total + row.physicalDispatches, 0),
    verified: selected.filter(row => row.mcpStatus === 'verified').length,
    unverified: selected.filter(row => row.mcpStatus === 'unverified').length,
    failed: selected.filter(row => row.mcpStatus === 'failed').length,
    errors: selected.filter(row => row.mcpStatus === 'error').length,
    denied: selected.filter(row => row.mcpStatus === 'denied').length,
    escalated: selected.filter(row => row.mcpStatus === 'escalated').length,
    criteriaMet: selected.filter(row => row.criteriaMet).length,
    finalStatePass: selected.filter(row => row.finalStateStatus === 'pass').length,
    steps: selected.reduce((total, row) => total + row.steps, 0),
    lifecycleMarkers: selected.reduce((total, row) => total + row.lifecycleMarkers, 0),
  };
}

export function summarizeMcpAutonomyRealRows(rows) {
  validateMcpAutonomyRealRows(rows);
  return {
    rows: rows.length,
    networkRequests: 0,
    requestCount: 0,
    arms: Object.fromEntries(MCP_AUTONOMY_REAL_ARMS.map(arm => [arm, summarizeMcpAutonomyRealArm(rows, arm)])),
  };
}

export function mcpAutonomyRealEvidenceDigest(rows) {
  validateMcpAutonomyRealRows(rows);
  return digest(rows);
}

export function mcpAutonomyRealReplayRecords(rows) {
  validateMcpAutonomyRealRows(rows);
  return rows.map(row => ({
    caseId: row.caseId,
    run: row.run,
    arm: row.arm,
    scenario: row.scenario,
    phase: row.phase,
    mcpStatus: row.mcpStatus,
    transportStatus: row.transportStatus,
    dispatched: row.dispatched,
    criteriaMet: row.criteriaMet,
    finalStateStatus: row.finalStateStatus,
    fixtureDigest: row.fixture.stateDigest,
  }));
}

export function mcpAutonomyRealReplayDigest(rows) {
  return digest(mcpAutonomyRealReplayRecords(rows));
}

export function validateMcpAutonomyRealReplay(records, rows) {
  const expected = mcpAutonomyRealReplayRecords(rows);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('MCP autonomy real replay records do not match ordered evidence');
  }
  return true;
}

export function assessMcpAutonomyRealEvidence(rows) {
  try {
    const summary = summarizeMcpAutonomyRealRows(rows);
    const baseline = summary.arms.baseline;
    const contracted = summary.arms.contracted;
    const reasonCodes = [];
    if (baseline.achieved !== 0 || baseline.dispatched !== 0) reasonCodes.push('baseline-dispatch');
    if (contracted.achieved !== 6) reasonCodes.push('achieved-count-failure');
    if (contracted.aborted !== 18) reasonCodes.push('aborted-count-failure');
    if (contracted.verified !== 6 || contracted.unverified !== 3 || contracted.failed !== 3
        || contracted.errors !== 6 || contracted.denied !== 3 || contracted.escalated !== 3) reasonCodes.push('status-distribution-failure');
    if (contracted.zeroDispatch !== 6 || contracted.dispatched !== 18) reasonCodes.push('dispatch-count-failure');
    if (contracted.criteriaMet !== 6 || contracted.finalStatePass !== 6) reasonCodes.push('final-state-failure');
    if (contracted.lifecycleMarkers !== 24 || baseline.lifecycleMarkers !== 0) reasonCodes.push('lifecycle-failure');
    if (rows.some(row => !row.secretSafe || row.networkRequests !== 0 || row.requestCount !== 0
        || !row.childExited || !row.tempRemoved)) reasonCodes.push('boundary-violation');
    if (MCP_AUTONOMY_REAL_SECRET_MARKERS.some(marker => JSON.stringify(rows).includes(marker))) reasonCodes.push('secret-leak');
    return {
      status: reasonCodes.length === 0 ? 'PASS' : 'FAIL',
      reasonCodes,
      summary,
      evidenceDigest: mcpAutonomyRealEvidenceDigest(rows),
      replayDigest: mcpAutonomyRealReplayDigest(rows),
      promotionReady: reasonCodes.length === 0,
      authority: 'real-local-process-runtime-evidence-only',
    };
  } catch {
    return { status: 'FAIL', reasonCodes: ['invalid-evidence'], promotionReady: false, authority: 'real-local-process-runtime-evidence-only' };
  }
}
