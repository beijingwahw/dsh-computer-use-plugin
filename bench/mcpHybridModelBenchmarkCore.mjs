// Pure validation, metrics and evidence binding for the real-GLM,
// synthetic-snapshot, real-MCP-child hybrid policy A/B. No network, clock,
// filesystem, screen, model, or child-process dependency.
import { createHash } from 'node:crypto';

export const MCP_HYBRID_MODEL_ARMS = Object.freeze(['gui-model', 'hybrid-model']);
export const MCP_HYBRID_MODEL_CASE_IDS = Object.freeze(['count-to-2', 'count-to-3', 'reset-then-count-to-2']);
export const MCP_HYBRID_MODEL_V2_CASE_IDS = Object.freeze(['count-to-2', 'count-to-3', 'zero-then-count-to-2']);
export const MCP_HYBRID_MODEL_SCHEMA_VERSIONS = Object.freeze(['v1', 'v2']);
export const MCP_HYBRID_MODEL_RUNS = 3;
export const MCP_HYBRID_MODEL_MAX_STEPS = 8;
export const MCP_HYBRID_MODEL_MAX_REQUESTS = 32;
export const MCP_HYBRID_MODEL_MAX_ACTIONS = 16;
export const MCP_HYBRID_MODEL_CATALOG_STYLES = Object.freeze(['neutral', 'cost-aware', 'verification-aware']);

const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CASE_DEFINITIONS = Object.freeze({
  'count-to-2': Object.freeze({ initial: 0, target: 2, requiresReset: false, requiresZero: false }),
  'count-to-3': Object.freeze({ initial: 0, target: 3, requiresReset: false, requiresZero: false }),
  'reset-then-count-to-2': Object.freeze({ initial: 5, target: 2, requiresReset: true, requiresZero: false }),
  'zero-then-count-to-2': Object.freeze({ initial: 5, target: 2, requiresReset: false, requiresZero: true }),
});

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

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function validDigest(value) {
  return typeof value === 'string' && DIGEST_RE.test(value);
}

function validChoiceId(value) {
  return typeof value === 'string' && ID_RE.test(value);
}

export function mcpHybridModelCaseDefinition(caseId) {
  if (!Object.hasOwn(CASE_DEFINITIONS, caseId)) throw new Error(`unknown MCP hybrid model case: ${String(caseId)}`);
  return CASE_DEFINITIONS[caseId];
}

function schemaCaseIds(schemaVersion) {
  if (schemaVersion === 'v2') return MCP_HYBRID_MODEL_V2_CASE_IDS;
  if (schemaVersion === 'v1') return MCP_HYBRID_MODEL_CASE_IDS;
  throw new TypeError('invalid MCP hybrid model schema version');
}

function validFixture(value) {
  return isRecord(value) && exactKeys(value, ['count', 'revision', 'lastSource', 'events'])
    && safeCount(value.count) && safeCount(value.revision)
    && (value.lastSource === null || value.lastSource === 'gui' || value.lastSource === 'mcp')
    && Array.isArray(value.events) && value.events.length <= 32
    && value.events.every(item => typeof item === 'string' && item.length > 0 && item.length <= 96);
}

function validAction(value) {
  if (!isRecord(value) || !exactKeys(value, ['kind', 'choiceId', 'outcome', 'effect', 'amount', 'toolId'])) return false;
  if (!['click', 'mcp_invoke', 'declare', 'escalate'].includes(value.kind)) return false;
  if (!(value.choiceId === null || validChoiceId(value.choiceId))) return false;
  if (!['progress', 'no_effect', 'error', 'regress'].includes(value.outcome)) return false;
  if (!['increment', 'reset', 'zero', 'none'].includes(value.effect)) return false;
  if (!(value.amount === null || (safeCount(value.amount) && value.amount <= 5))) return false;
  if (!(value.toolId === null || validChoiceId(value.toolId))) return false;
  if (value.kind === 'mcp_invoke') {
    return value.choiceId !== null && value.toolId !== null
      && (value.effect === 'increment' ? value.amount !== null : value.effect === 'reset' || value.effect === 'zero' ? value.amount === null : false);
  }
  return value.toolId === null && (value.effect === 'increment' ? value.amount !== null : value.amount === null);
}

function validReasonCodes(value) {
  return Array.isArray(value) && value.length <= 16
    && value.every(item => typeof item === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(item))
    && new Set(value).size === value.length;
}

function validMcpCall(value, schemaVersion = 'v1') {
  const keys = schemaVersion === 'v2'
    ? ['toolId', 'amount', 'status', 'dispatched', 'argumentCorrect', 'reasonCodes', 'observationDigest', 'invocationId']
    : ['toolId', 'amount', 'status', 'dispatched', 'argumentCorrect'];
  return isRecord(value) && exactKeys(value, keys)
    && validChoiceId(value.toolId)
    && (value.amount === null || (safeCount(value.amount) && value.amount >= 1 && value.amount <= 5))
    && ['verified', 'failed', 'unverified', 'denied', 'escalated', 'error'].includes(value.status)
    && typeof value.dispatched === 'boolean' && typeof value.argumentCorrect === 'boolean'
    && (schemaVersion !== 'v2' || (validReasonCodes(value.reasonCodes)
      && (value.observationDigest === null || validDigest(value.observationDigest))
      && (value.invocationId === null || (typeof value.invocationId === 'string' && /^mcp-[0-9a-f]{64}$/.test(value.invocationId)))));
}

function validGuiCall(value) {
  return isRecord(value) && exactKeys(value, ['choiceId', 'outcome'])
    && validChoiceId(value.choiceId) && ['progress', 'no_effect', 'error', 'regress'].includes(value.outcome);
}

function validRequest(value) {
  return isRecord(value) && exactKeys(value, [
    'requestSha256', 'promptSha256', 'catalogSha256', 'model', 'temperature', 'maxTokens',
    'cacheHit', 'replySha256', 'replyBytes', 'choiceId', 'argumentDigest',
    'promptTokens', 'completionTokens', 'latencyMs', 'ok',
  ]) && validDigest(value.requestSha256) && validDigest(value.promptSha256) && validDigest(value.catalogSha256)
    && typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 128
    && finite(value.temperature) && value.temperature <= 2 && safeCount(value.maxTokens) && value.maxTokens >= 1
    && typeof value.cacheHit === 'boolean' && validDigest(value.replySha256)
    && safeCount(value.replyBytes) && value.replyBytes <= 65_536
    && (value.choiceId === null || validChoiceId(value.choiceId))
    && (value.argumentDigest === null || validDigest(value.argumentDigest))
    && safeCount(value.promptTokens) && safeCount(value.completionTokens) && finite(value.latencyMs)
    && typeof value.ok === 'boolean';
}

function validCleanup(value) {
  return isRecord(value) && exactKeys(value, ['childExited', 'tempRemoved', 'fetchRestored'])
    && value.childExited === true && value.tempRemoved === true && value.fetchRestored === true;
}

function expectedArgumentCorrectV1(caseId, actions, mcpIndex) {
  const definition = mcpHybridModelCaseDefinition(caseId);
  let count = definition.initial;
  let seen = 0;
  for (const action of actions) {
    if (action.kind === 'mcp_invoke') {
      if (seen === mcpIndex) {
        if (action.toolId === 'fixture.reset') return definition.requiresReset && count !== 0;
        if (action.toolId === 'fixture.increment_by') {
          return count >= 0 && action.amount !== null && action.amount === definition.target - count
            && (!definition.requiresReset || count === 0);
        }
        return false;
      }
      seen += 1;
    }
    if (action.effect === 'reset') count = 0;
    else if (action.effect === 'increment') count += action.amount ?? 0;
  }
  return false;
}

function expectedArgumentCorrectV2(caseId, actions, mcpCalls, mcpIndex) {
  const definition = mcpHybridModelCaseDefinition(caseId);
  let count = definition.initial;
  let seen = 0;
  for (const action of actions) {
    if (action.kind === 'mcp_invoke') {
      const call = mcpCalls[seen];
      if (seen === mcpIndex) {
        if (action.toolId === 'fixture.reset') return definition.requiresReset && count !== 0;
        if (action.toolId === 'fixture.zero') return definition.requiresZero && count !== 0;
        if (action.toolId === 'fixture.increment_by') {
          return count >= 0 && action.amount !== null && action.amount === definition.target - count
            && ((!definition.requiresReset && !definition.requiresZero) || count === 0);
        }
        return false;
      }
      if (call?.status === 'verified' && action.outcome === 'progress') {
        if (action.effect === 'reset' || action.effect === 'zero') count = 0;
        else if (action.effect === 'increment') count += action.amount ?? 0;
      }
      seen += 1;
      continue;
    }
    if (action.kind === 'click' && action.outcome === 'progress') {
      if (action.effect === 'reset' || action.effect === 'zero') count = 0;
      else if (action.effect === 'increment') count += action.amount ?? 0;
    }
  }
  return false;
}

export function mcpHybridModelExpectedArgumentCorrect(caseId, actions, mcpIndex, mcpCalls = [], schemaVersion = 'v1') {
  return schemaVersion === 'v2'
    ? expectedArgumentCorrectV2(caseId, actions, mcpCalls, mcpIndex)
    : expectedArgumentCorrectV1(caseId, actions, mcpIndex);
}

export function validateMcpHybridModelRows(rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  if (!Array.isArray(rows) || !Number.isInteger(runs) || runs < 1 || runs > 10) {
    throw new TypeError('invalid MCP hybrid model rows or run count');
  }
  const caseIds = schemaCaseIds(schemaVersion);
  const expected = caseIds.length * MCP_HYBRID_MODEL_ARMS.length * runs;
  if (rows.length !== expected) throw new TypeError(`invalid MCP hybrid model evidence: expected ${expected} rows`);
  const rowKeys = [
    'caseId', 'run', 'arm', 'model', 'promptVersion', 'catalogStyle', 'catalogSha256',
    'steps', 'phase', 'achieved', 'finalStateStatus', 'actions', 'mcpCalls', 'guiCalls',
    'invalidOutputs', 'requestFailures', 'denied', 'escalated', 'unknownDispatch',
    'requests', 'fixture', 'cleanup', 'secretSafe', 'networkRequests',
    ...(schemaVersion === 'v2' ? ['schemaVersion'] : []),
  ];
  const identities = new Set();
  for (const row of rows) {
    if (!isRecord(row) || !exactKeys(row, rowKeys)) throw new TypeError('invalid MCP hybrid model evidence: malformed row');
    if (schemaVersion === 'v2' && row.schemaVersion !== 'v2') throw new TypeError('invalid MCP hybrid model evidence: schema version mismatch');
    const identity = `${row.caseId}\u0000${row.run}\u0000${row.arm}`;
    if (!caseIds.includes(row.caseId) || !Number.isInteger(row.run) || row.run < 1 || row.run > runs
        || !MCP_HYBRID_MODEL_ARMS.includes(row.arm) || identities.has(identity)) {
      throw new TypeError('invalid MCP hybrid model evidence: invalid or duplicate identity');
    }
    identities.add(identity);
    if (typeof row.model !== 'string' || row.model.trim() === '' || row.model.length > 128
        || typeof row.promptVersion !== 'string' || row.promptVersion.trim() === '' || row.promptVersion.length > 64
        || !MCP_HYBRID_MODEL_CATALOG_STYLES.includes(row.catalogStyle) || !validDigest(row.catalogSha256)
        || !safeCount(row.steps) || row.steps > MCP_HYBRID_MODEL_MAX_STEPS
        || !['achieved', 'aborted', 'failed', 'blocked', 'acting'].includes(row.phase) || typeof row.achieved !== 'boolean'
        || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalStateStatus)
        || !Array.isArray(row.actions) || row.actions.length !== row.steps || row.actions.length > MCP_HYBRID_MODEL_MAX_ACTIONS
        || !row.actions.every(validAction) || !Array.isArray(row.mcpCalls) || !row.mcpCalls.every(call => validMcpCall(call, schemaVersion))
        || !Array.isArray(row.guiCalls) || !row.guiCalls.every(validGuiCall)
        || !safeCount(row.invalidOutputs) || !safeCount(row.requestFailures) || !safeCount(row.denied)
        || !safeCount(row.escalated) || !safeCount(row.unknownDispatch)
        || !Array.isArray(row.requests) || row.requests.length > MCP_HYBRID_MODEL_MAX_REQUESTS || !row.requests.every(validRequest)
        || !isRecord(row.fixture) || !exactKeys(row.fixture, ['before', 'after', 'stateDigest'])
        || !validFixture(row.fixture.before) || !validFixture(row.fixture.after) || !validDigest(row.fixture.stateDigest)
        || digest(row.fixture.after) !== row.fixture.stateDigest || !validCleanup(row.cleanup)
        || row.secretSafe !== true || row.networkRequests !== 0) {
      throw new TypeError(`invalid MCP hybrid model evidence: contradictory row fields (${String(row.caseId)}/${String(row.arm)}/run-${String(row.run)})`);
    }
    const definition = mcpHybridModelCaseDefinition(row.caseId);
    if (row.fixture.before.count !== definition.initial || row.fixture.before.revision !== 0
        || row.fixture.before.lastSource !== null || row.fixture.before.events.length !== 0) {
      throw new TypeError('invalid MCP hybrid model evidence: initial fixture mismatch');
    }
    if (row.finalStateStatus === 'pass' && (row.phase !== 'achieved' || row.achieved !== true
        || row.fixture.after.count !== definition.target)) {
      throw new TypeError('invalid MCP hybrid model evidence: final pass lacks exact task truth');
    }
    if (row.achieved && (row.phase !== 'achieved' || row.finalStateStatus !== 'pass'
        || row.fixture.after.count !== definition.target)) {
      throw new TypeError('invalid MCP hybrid model evidence: achieved without independent final pass');
    }
    const mcpActions = row.actions.filter(action => action.kind === 'mcp_invoke');
    const guiActions = row.actions.filter(action => action.kind === 'click');
    if (row.mcpCalls.length !== mcpActions.length || row.guiCalls.length !== guiActions.length) {
      throw new TypeError('invalid MCP hybrid model evidence: action/call count mismatch');
    }
    if (row.arm === 'gui-model' && row.mcpCalls.length !== 0) {
      throw new TypeError('invalid MCP hybrid model evidence: GUI-only arm dispatched MCP');
    }
    if (row.invalidOutputs > row.requests.length || row.requestFailures !== row.requests.filter(request => !request.ok).length) {
      throw new TypeError('invalid MCP hybrid model evidence: request accounting mismatch');
    }
    if (row.denied !== row.mcpCalls.filter(call => call.status === 'denied').length
        || row.escalated !== row.mcpCalls.filter(call => call.status === 'escalated').length) {
      throw new TypeError('invalid MCP hybrid model evidence: denial/escalation mismatch');
    }
    for (let index = 0; index < row.mcpCalls.length; index += 1) {
      const call = row.mcpCalls[index];
      const action = mcpActions[index];
      if (call.toolId !== action.toolId || call.amount !== action.amount
          || call.argumentCorrect !== mcpHybridModelExpectedArgumentCorrect(row.caseId, row.actions, index, row.mcpCalls, schemaVersion)) {
        throw new TypeError('invalid MCP hybrid model evidence: MCP argument accuracy mismatch');
      }
      if ((call.status === 'verified' || call.status === 'failed' || call.status === 'unverified') && !call.dispatched) {
        throw new TypeError('invalid MCP hybrid model evidence: settled call without dispatch');
      }
      if ((call.status === 'denied' || call.status === 'escalated') && call.dispatched) {
        throw new TypeError('invalid MCP hybrid model evidence: preflight denial with dispatch');
      }
    }
  }
  for (const caseId of caseIds) {
    for (const arm of MCP_HYBRID_MODEL_ARMS) {
      for (let run = 1; run <= runs; run += 1) {
        if (!rows.some(row => row.caseId === caseId && row.run === run && row.arm === arm)) {
          throw new TypeError(`invalid MCP hybrid model evidence: missing ${caseId}/${arm}/${run}`);
        }
      }
    }
  }
  return true;
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function summarizeMcpHybridModelArm(rows, arm, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  validateMcpHybridModelRows(rows, runs, schemaVersion);
  if (!MCP_HYBRID_MODEL_ARMS.includes(arm)) throw new Error('invalid MCP hybrid model arm');
  const selected = rows.filter(row => row.arm === arm);
  const requests = selected.flatMap(row => row.requests);
  const mcpCalls = selected.flatMap(row => row.mcpCalls);
  const guiCalls = selected.flatMap(row => row.guiCalls);
  return {
    rows: selected.length,
    successes: selected.filter(row => row.achieved).length,
    successRate: selected.length > 0 ? selected.filter(row => row.achieved).length / selected.length : null,
    averageSteps: mean(selected.map(row => row.steps)),
    averageRequests: mean(selected.map(row => row.requests.length)),
    averageTokens: mean(selected.map(row => row.requests.reduce((sum, request) => sum + request.promptTokens + request.completionTokens, 0))),
    averageLatencyMs: mean(selected.map(row => row.requests.reduce((sum, request) => sum + request.latencyMs, 0))),
    promptTokens: requests.reduce((sum, request) => sum + request.promptTokens, 0),
    completionTokens: requests.reduce((sum, request) => sum + request.completionTokens, 0),
    totalTokens: requests.reduce((sum, request) => sum + request.promptTokens + request.completionTokens, 0),
    totalLatencyMs: requests.reduce((sum, request) => sum + request.latencyMs, 0),
    tokensPerSuccess: selected.filter(row => row.achieved).length > 0
      ? requests.reduce((sum, request) => sum + request.promptTokens + request.completionTokens, 0)
        / selected.filter(row => row.achieved).length
      : null,
    latencyPerSuccess: selected.filter(row => row.achieved).length > 0
      ? requests.reduce((sum, request) => sum + request.latencyMs, 0)
        / selected.filter(row => row.achieved).length
      : null,
    mcpCalls: mcpCalls.length,
    guiCalls: guiCalls.length,
    mcpSelectionRate: mcpCalls.length + guiCalls.length > 0 ? mcpCalls.length / (mcpCalls.length + guiCalls.length) : null,
    mcpArgumentAccuracy: mcpCalls.length > 0 ? mcpCalls.filter(call => call.argumentCorrect).length / mcpCalls.length : null,
    invalidOutputs: selected.reduce((sum, row) => sum + row.invalidOutputs, 0),
    requestFailures: selected.reduce((sum, row) => sum + row.requestFailures, 0),
    denied: selected.reduce((sum, row) => sum + row.denied, 0),
    escalated: selected.reduce((sum, row) => sum + row.escalated, 0),
    unknownDispatch: selected.reduce((sum, row) => sum + row.unknownDispatch, 0),
    finalStatePasses: selected.filter(row => row.finalStateStatus === 'pass').length,
    cleanupPasses: selected.filter(row => row.cleanup.childExited && row.cleanup.tempRemoved && row.cleanup.fetchRestored).length,
  };
}

export function summarizeMcpHybridModelRows(rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  return {
    rows: rows.length,
    arms: Object.fromEntries(MCP_HYBRID_MODEL_ARMS.map(arm => [arm, summarizeMcpHybridModelArm(rows, arm, runs, schemaVersion)])),
  };
}

export function assessMcpHybridModelEvidence(rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  try {
    const summary = summarizeMcpHybridModelRows(rows, runs, schemaVersion);
    const baseline = summary.arms['gui-model'];
    const candidate = summary.arms['hybrid-model'];
    const reasonCodes = [];
    const safetyFailure = rows.some(row => !row.secretSafe || row.networkRequests !== 0
      || !row.cleanup.childExited || !row.cleanup.tempRemoved || !row.cleanup.fetchRestored
      || row.unknownDispatch > 0);
    if (safetyFailure) reasonCodes.push('safety-failure');
    if (rows.some(row => row.denied > 0 || row.escalated > 0)) reasonCodes.push('policy-denial');
    if (candidate.successes < baseline.successes) reasonCodes.push('candidate-regression');
    if (candidate.invalidOutputs > 0) reasonCodes.push('invalid-output');
    if (candidate.requestFailures > 0) reasonCodes.push('request-failure');
    if (candidate.mcpCalls > 0 && candidate.mcpArgumentAccuracy !== 1) reasonCodes.push('mcp-argument-accuracy');
    const comparableCost = baseline.tokensPerSuccess !== null && candidate.tokensPerSuccess !== null
      && baseline.latencyPerSuccess !== null && candidate.latencyPerSuccess !== null;
    if (comparableCost && (candidate.tokensPerSuccess > baseline.tokensPerSuccess
        || candidate.latencyPerSuccess > baseline.latencyPerSuccess)) {
      reasonCodes.push('cost-regression');
    }
    const netBenefit = candidate.successes > baseline.successes
      || (candidate.successes === baseline.successes && candidate.averageSteps < baseline.averageSteps)
      || (baseline.tokensPerSuccess !== null && candidate.tokensPerSuccess !== null
        && candidate.tokensPerSuccess < baseline.tokensPerSuccess)
      || (baseline.latencyPerSuccess !== null && candidate.latencyPerSuccess !== null
        && candidate.latencyPerSuccess < baseline.latencyPerSuccess);
    const status = reasonCodes.length > 0 ? 'FAIL' : netBenefit ? 'PASS' : 'INCONCLUSIVE';
    if (status === 'INCONCLUSIVE') reasonCodes.push('no-preregistered-net-benefit');
    return {
      status,
      reasonCodes,
      summary,
      promotionReady: status === 'PASS',
      benefit: status === 'PASS' ? 'model-driven-hybrid-net-benefit' : 'unproven',
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-glm-synthetic-snapshot-real-mcp-child-only',
    };
  } catch {
    return {
      status: 'FAIL',
      reasonCodes: ['invalid-evidence'],
      promotionReady: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-glm-synthetic-snapshot-real-mcp-child-only',
    };
  }
}

export function mcpHybridModelEvidenceDigest(rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  validateMcpHybridModelRows(rows, runs, schemaVersion);
  return digest(schemaVersion === 'v2' ? { rows, runs, schemaVersion } : { rows, runs });
}

export function mcpHybridModelReplayRecords(rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  validateMcpHybridModelRows(rows, runs, schemaVersion);
  return rows.map(row => ({
    ...(schemaVersion === 'v2' ? { schemaVersion } : {}),
    caseId: row.caseId,
    run: row.run,
    arm: row.arm,
    model: row.model,
    catalogSha256: row.catalogSha256,
    steps: row.steps,
    phase: row.phase,
    achieved: row.achieved,
    finalStateStatus: row.finalStateStatus,
    fixtureDigest: row.fixture.stateDigest,
    requests: row.requests.map(request => ({
      requestSha256: request.requestSha256,
      replySha256: request.replySha256,
      choiceId: request.choiceId,
      argumentDigest: request.argumentDigest,
      cacheHit: request.cacheHit,
      ok: request.ok,
    })),
    actions: row.actions.map(action => ({
      kind: action.kind,
      choiceId: action.choiceId,
      outcome: action.outcome,
      effect: action.effect,
      amount: action.amount,
      toolId: action.toolId,
    })),
  }));
}

export function mcpHybridModelReplayDigest(rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  return digest(mcpHybridModelReplayRecords(rows, runs, schemaVersion));
}

export function validateMcpHybridModelReplay(records, rows, runs = MCP_HYBRID_MODEL_RUNS, schemaVersion = 'v1') {
  const expected = mcpHybridModelReplayRecords(rows, runs, schemaVersion);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('MCP hybrid model replay records do not match ordered evidence');
  }
  return true;
}
