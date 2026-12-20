// Pure validation, selection, metrics and evidence binding for the real Windows
// GUI/MCP shared-state hybrid campaign. No network, clock, filesystem or screen.
import { createHash } from 'node:crypto';

export const MCP_HYBRID_WINDOWS_ARMS = Object.freeze(['gui-model', 'hybrid-model']);
export const MCP_HYBRID_WINDOWS_CASE_IDS = Object.freeze([
  'count-to-2', 'count-to-3', 'zero-then-count-to-2',
  'count-to-4', 'zero-then-count-to-3', 'count-to-5',
]);
export const MCP_HYBRID_WINDOWS_SEARCH_CASE_IDS = Object.freeze(['count-to-2', 'count-to-3']);
export const MCP_HYBRID_WINDOWS_VALIDATION_CASE_IDS = Object.freeze(['zero-then-count-to-2', 'count-to-4']);
export const MCP_HYBRID_WINDOWS_TEST_CASE_IDS = Object.freeze(['zero-then-count-to-3', 'count-to-5']);
export const MCP_HYBRID_WINDOWS_SELECTION_CASE_IDS = Object.freeze([
  ...MCP_HYBRID_WINDOWS_SEARCH_CASE_IDS, ...MCP_HYBRID_WINDOWS_VALIDATION_CASE_IDS,
]);
export const MCP_HYBRID_WINDOWS_CANDIDATES = Object.freeze(['neutral', 'cost-aware', 'verification-aware']);
export const MCP_HYBRID_WINDOWS_RUNS = 3;
export const MCP_HYBRID_WINDOWS_MAX_STEPS = 16;
export const MCP_HYBRID_WINDOWS_MAX_REQUESTS = 96;
export const MCP_HYBRID_WINDOWS_MAX_ACTIONS = 32;

const DIGEST_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DEFINITIONS = Object.freeze({
  'count-to-2': Object.freeze({ initial: 0, target: 2, requiresZero: false, split: 'search' }),
  'count-to-3': Object.freeze({ initial: 0, target: 3, requiresZero: false, split: 'search' }),
  'zero-then-count-to-2': Object.freeze({ initial: 5, target: 2, requiresZero: true, split: 'validation' }),
  'count-to-4': Object.freeze({ initial: 0, target: 4, requiresZero: false, split: 'validation' }),
  'zero-then-count-to-3': Object.freeze({ initial: 5, target: 3, requiresZero: true, split: 'test' }),
  'count-to-5': Object.freeze({ initial: 0, target: 5, requiresZero: false, split: 'test' }),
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

function validId(value) {
  return typeof value === 'string' && ID_RE.test(value);
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function mcpHybridWindowsCaseDefinition(caseId) {
  if (!Object.hasOwn(DEFINITIONS, caseId)) throw new Error(`unknown Windows GUI/MCP hybrid case: ${String(caseId)}`);
  return DEFINITIONS[caseId];
}

export function mcpHybridWindowsGoal(caseId) {
  const definition = mcpHybridWindowsCaseDefinition(caseId);
  return definition.requiresZero
    ? `Set the counter to 0, then increase it to ${definition.target}`
    : `Increase the counter to ${definition.target}`;
}

export function mcpHybridWindowsCriteria(caseId) {
  return [`COUNT ${mcpHybridWindowsCaseDefinition(caseId).target}`];
}

function validFixture(value) {
  return isRecord(value) && exactKeys(value, ['count', 'revision', 'lastSource', 'events'])
    && safeCount(value.count) && safeCount(value.revision)
    && (value.lastSource === null || value.lastSource === 'gui' || value.lastSource === 'mcp')
    && Array.isArray(value.events) && value.events.length <= 64
    && value.events.every(item => typeof item === 'string' && item.length > 0 && item.length <= 96);
}

function validAction(value) {
  if (!isRecord(value) || !exactKeys(value, ['kind', 'choiceId', 'outcome', 'effect', 'amount', 'toolId', 'physicalDispatches'])) return false;
  if (!['click', 'mcp_invoke', 'declare', 'escalate'].includes(value.kind)) return false;
  if (!(value.choiceId === null || validId(value.choiceId))) return false;
  if (!['progress', 'no_effect', 'error', 'regress'].includes(value.outcome)) return false;
  if (!['increment', 'zero', 'none'].includes(value.effect)) return false;
  if (!(value.amount === null || (safeCount(value.amount) && value.amount <= 5))) return false;
  if (!(value.toolId === null || validId(value.toolId))) return false;
  if (!safeCount(value.physicalDispatches)) return false;
  if (value.kind === 'mcp_invoke') {
    return value.choiceId !== null && value.toolId !== null
      && (value.effect === 'increment' ? value.amount !== null : value.effect === 'zero' ? value.amount === null : false);
  }
  return value.toolId === null && (value.effect === 'increment' ? value.amount !== null : value.amount === null);
}

function validMcpCall(value) {
  return isRecord(value) && exactKeys(value, [
    'toolId', 'amount', 'status', 'dispatched', 'argumentCorrect', 'reasonCodes', 'observationDigest', 'invocationId',
  ]) && validId(value.toolId)
    && (value.amount === null || (safeCount(value.amount) && value.amount >= 1 && value.amount <= 5))
    && ['verified', 'failed', 'unverified', 'denied', 'escalated', 'error'].includes(value.status)
    && typeof value.dispatched === 'boolean' && typeof value.argumentCorrect === 'boolean'
    && Array.isArray(value.reasonCodes) && value.reasonCodes.length <= 16
    && value.reasonCodes.every(item => typeof item === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(item))
    && (value.observationDigest === null || validDigest(value.observationDigest))
    && (value.invocationId === null || (typeof value.invocationId === 'string' && /^mcp-[0-9a-f]{64}$/.test(value.invocationId)));
}

function validGuiCall(value) {
  return isRecord(value) && exactKeys(value, ['choiceId', 'outcome', 'physicalDispatches'])
    && validId(value.choiceId) && ['progress', 'no_effect', 'error', 'regress'].includes(value.outcome)
    && safeCount(value.physicalDispatches);
}

function validRequest(value) {
  return isRecord(value) && exactKeys(value, [
    'requestSha256', 'promptSha256', 'catalogSha256', 'model', 'temperature', 'maxTokens',
    'cacheHit', 'replySha256', 'replyBytes', 'choiceId', 'argumentDigest',
    'promptTokens', 'completionTokens', 'latencyMs', 'ok', 'imageByteDrift', 'imageIdentityDrift',
  ]) && validDigest(value.requestSha256) && validDigest(value.promptSha256) && validDigest(value.catalogSha256)
    && typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 128
    && finite(value.temperature) && value.temperature <= 2 && safeCount(value.maxTokens) && value.maxTokens >= 1
    && typeof value.cacheHit === 'boolean' && validDigest(value.replySha256)
    && safeCount(value.replyBytes) && value.replyBytes <= 65_536
    && (value.choiceId === null || validId(value.choiceId))
    && (value.argumentDigest === null || validDigest(value.argumentDigest))
    && safeCount(value.promptTokens) && safeCount(value.completionTokens) && finite(value.latencyMs)
    && typeof value.ok === 'boolean' && typeof value.imageByteDrift === 'boolean' && typeof value.imageIdentityDrift === 'boolean';
}

function validCleanup(value) {
  return isRecord(value) && exactKeys(value, ['fixtureExited', 'mcpChildExited', 'backendStopped', 'residualFixtureWindows', 'fetchRestored', 'tempRemoved'])
    && value.fixtureExited === true && value.mcpChildExited === true && value.backendStopped === true
    && value.residualFixtureWindows === 0 && value.fetchRestored === true && value.tempRemoved === true;
}

function expectedArgumentCorrect(caseId, actions, mcpCalls, mcpIndex) {
  const definition = mcpHybridWindowsCaseDefinition(caseId);
  let count = definition.initial;
  let seen = 0;
  for (const action of actions) {
    if (action.kind === 'mcp_invoke') {
      const call = mcpCalls[seen];
      if (seen === mcpIndex) {
        if (action.toolId === 'fixture.zero') return definition.requiresZero && count !== 0;
        if (action.toolId === 'fixture.increment_by') {
          return count >= 0 && action.amount !== null && action.amount === definition.target - count
            && (!definition.requiresZero || count === 0);
        }
        return false;
      }
      if (call?.status === 'verified' && action.outcome === 'progress') {
        if (action.effect === 'zero') count = 0;
        else if (action.effect === 'increment') count += action.amount ?? 0;
      }
      seen += 1;
      continue;
    }
    if (action.kind === 'click' && action.physicalDispatches > 0 && action.outcome === 'progress') {
      if (action.effect === 'zero') count = 0;
      else if (action.effect === 'increment') count += action.amount ?? 0;
    }
  }
  return false;
}

export function mcpHybridWindowsExpectedArgumentCorrect(caseId, actions, mcpCalls, mcpIndex) {
  return expectedArgumentCorrect(caseId, actions, mcpCalls, mcpIndex);
}

export function validateMcpHybridWindowsRows(
  rows,
  caseIds = MCP_HYBRID_WINDOWS_CASE_IDS,
  runs = MCP_HYBRID_WINDOWS_RUNS,
  candidateIds = MCP_HYBRID_WINDOWS_CANDIDATES,
) {
  if (!Array.isArray(rows) || !Array.isArray(caseIds) || caseIds.length === 0
      || caseIds.some(caseId => !Object.hasOwn(DEFINITIONS, caseId))
      || !Number.isInteger(runs) || runs < 1 || runs > 10
      || !Array.isArray(candidateIds) || candidateIds.length === 0
      || candidateIds.some(candidateId => !MCP_HYBRID_WINDOWS_CANDIDATES.includes(candidateId))
      || new Set(caseIds).size !== caseIds.length || new Set(candidateIds).size !== candidateIds.length) {
    throw new TypeError('invalid Windows GUI/MCP hybrid rows, cases, runs or candidates');
  }
  const expected = caseIds.length * MCP_HYBRID_WINDOWS_ARMS.length * runs * candidateIds.length;
  if (rows.length !== expected) throw new TypeError(`invalid Windows GUI/MCP hybrid evidence: expected ${expected} rows`);
  const identities = new Set();
  for (const row of rows) {
    if (!isRecord(row) || !exactKeys(row, [
      'caseId', 'split', 'run', 'arm', 'candidateId', 'model', 'promptVersion', 'catalogStyle', 'catalogSha256',
      'steps', 'phase', 'achieved', 'finalStateStatus', 'actions', 'mcpCalls', 'guiCalls',
      'modelRequests', 'canonicalRequests', 'cacheHits', 'promptTokens', 'completionTokens', 'latencyMs',
      'requests', 'fixture', 'visibleLabel', 'uiaChecks', 'cleanup', 'secretSafe', 'networkRequests',
    ])) throw new TypeError('invalid Windows GUI/MCP hybrid evidence: malformed row');
    const identity = `${row.caseId}\u0000${row.run}\u0000${row.arm}\u0000${row.candidateId}`;
    if (!caseIds.includes(row.caseId) || !Number.isInteger(row.run) || row.run < 1 || row.run > runs
        || !MCP_HYBRID_WINDOWS_ARMS.includes(row.arm) || !candidateIds.includes(row.candidateId)
        || identities.has(identity)) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: invalid or duplicate identity');
    }
    identities.add(identity);
    const definition = mcpHybridWindowsCaseDefinition(row.caseId);
    if (row.split !== definition.split || row.catalogStyle !== row.candidateId
        || typeof row.model !== 'string' || row.model.trim() === '' || row.model.length > 128
        || typeof row.promptVersion !== 'string' || row.promptVersion.trim() === '' || row.promptVersion.length > 64
        || !validDigest(row.catalogSha256)
        || !safeCount(row.steps) || row.steps > MCP_HYBRID_WINDOWS_MAX_STEPS
        || !['achieved', 'aborted', 'failed', 'blocked', 'acting'].includes(row.phase) || typeof row.achieved !== 'boolean'
        || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalStateStatus)
        || !Array.isArray(row.actions) || row.actions.length !== row.steps || row.actions.length > MCP_HYBRID_WINDOWS_MAX_ACTIONS
        || !row.actions.every(validAction) || !Array.isArray(row.mcpCalls) || !row.mcpCalls.every(validMcpCall)
        || !Array.isArray(row.guiCalls) || !row.guiCalls.every(validGuiCall)
        || !Array.isArray(row.requests) || row.requests.length > MCP_HYBRID_WINDOWS_MAX_REQUESTS || !row.requests.every(validRequest)
        || !isRecord(row.fixture) || !exactKeys(row.fixture, ['before', 'after', 'stateDigest'])
        || !validFixture(row.fixture.before) || !validFixture(row.fixture.after) || !validDigest(row.fixture.stateDigest)
        || digest(row.fixture.after) !== row.fixture.stateDigest
        || !(row.visibleLabel === null || (typeof row.visibleLabel === 'string' && row.visibleLabel.length <= 64))
        || !isRecord(row.uiaChecks) || !exactKeys(row.uiaChecks, ['labelMatches', 'geometryMatches'])
        || typeof row.uiaChecks.labelMatches !== 'boolean' || typeof row.uiaChecks.geometryMatches !== 'boolean'
        || !validCleanup(row.cleanup) || row.secretSafe !== true || row.networkRequests !== 0) {
      throw new TypeError(`invalid Windows GUI/MCP hybrid evidence: contradictory row fields (${String(row.caseId)}/${String(row.arm)}/run-${String(row.run)})`);
    }
    if (row.fixture.before.count !== definition.initial || row.fixture.before.revision !== 0
        || row.fixture.before.lastSource !== null || row.fixture.before.events.length !== 0) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: initial fixture mismatch');
    }
    const targetLabel = `COUNT ${definition.target}`;
    if (row.finalStateStatus === 'pass' && (row.phase !== 'achieved' || row.achieved !== true
        || row.fixture.after.count !== definition.target || row.visibleLabel !== targetLabel
        || !row.uiaChecks.labelMatches || !row.uiaChecks.geometryMatches)) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: final pass lacks exact state/UI truth');
    }
    if (row.achieved && (row.phase !== 'achieved' || row.finalStateStatus !== 'pass'
        || row.fixture.after.count !== definition.target || row.visibleLabel !== targetLabel)) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: achieved without independent final pass');
    }
    const mcpActions = row.actions.filter(action => action.kind === 'mcp_invoke');
    const guiActions = row.actions.filter(action => action.kind === 'click');
    if (row.mcpCalls.length !== mcpActions.length || row.guiCalls.length !== guiActions.length) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: action/call count mismatch');
    }
    if (row.arm === 'gui-model' && row.mcpCalls.length !== 0) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: GUI-only arm dispatched MCP');
    }
    if (row.modelRequests !== row.requests.length
        || row.canonicalRequests !== row.requests.filter(request => !request.cacheHit).length
        || row.cacheHits !== row.requests.filter(request => request.cacheHit).length
        || row.promptTokens !== row.requests.reduce((sum, request) => sum + request.promptTokens, 0)
        || row.completionTokens !== row.requests.reduce((sum, request) => sum + request.completionTokens, 0)
        || row.latencyMs !== row.requests.reduce((sum, request) => sum + request.latencyMs, 0)) {
      throw new TypeError('invalid Windows GUI/MCP hybrid evidence: request accounting mismatch');
    }
    for (let index = 0; index < row.mcpCalls.length; index += 1) {
      const call = row.mcpCalls[index];
      const action = mcpActions[index];
      if (call.toolId !== action.toolId || call.amount !== action.amount
          || call.argumentCorrect !== expectedArgumentCorrect(row.caseId, row.actions, row.mcpCalls, index)
          || action.physicalDispatches !== (call.dispatched ? 1 : 0)) {
        throw new TypeError('invalid Windows GUI/MCP hybrid evidence: MCP argument/dispatch mismatch');
      }
      if ((call.status === 'verified' || call.status === 'failed' || call.status === 'unverified') && !call.dispatched) {
        throw new TypeError('invalid Windows GUI/MCP hybrid evidence: settled call without dispatch');
      }
      if ((call.status === 'denied' || call.status === 'escalated') && call.dispatched) {
        throw new TypeError('invalid Windows GUI/MCP hybrid evidence: preflight denial with dispatch');
      }
    }
    for (let index = 0; index < row.guiCalls.length; index += 1) {
      const call = row.guiCalls[index];
      const action = guiActions[index];
      if (call.choiceId !== action.choiceId || call.outcome !== action.outcome
          || call.physicalDispatches !== action.physicalDispatches) {
        throw new TypeError('invalid Windows GUI/MCP hybrid evidence: GUI call mismatch');
      }
    }
  }
  for (const caseId of caseIds) {
    for (const arm of MCP_HYBRID_WINDOWS_ARMS) {
      for (const candidateId of candidateIds) {
        for (let run = 1; run <= runs; run += 1) {
          if (!rows.some(row => row.caseId === caseId && row.run === run && row.arm === arm && row.candidateId === candidateId)) {
            throw new TypeError(`invalid Windows GUI/MCP hybrid evidence: missing ${caseId}/${arm}/${candidateId}/${run}`);
          }
        }
      }
    }
  }
  return true;
}

export function summarizeMcpHybridWindowsArm(rows, arm, candidateId, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS) {
  if (!MCP_HYBRID_WINDOWS_ARMS.includes(arm)) throw new Error('invalid Windows GUI/MCP hybrid arm');
  const candidateRows = rows.filter(row => row.candidateId === candidateId);
  validateMcpHybridWindowsRows(candidateRows, caseIds, runs, [candidateId]);
  const selected = candidateRows.filter(row => row.arm === arm);
  const requests = selected.flatMap(row => row.requests);
  const mcpCalls = selected.flatMap(row => row.mcpCalls);
  const guiCalls = selected.flatMap(row => row.guiCalls);
  const successes = selected.filter(row => row.achieved).length;
  const totalTokens = requests.reduce((sum, request) => sum + request.promptTokens + request.completionTokens, 0);
  const totalLatency = requests.reduce((sum, request) => sum + request.latencyMs, 0);
  return {
    rows: selected.length,
    successes,
    successRate: selected.length > 0 ? successes / selected.length : null,
    averageSteps: mean(selected.map(row => row.steps)),
    averageRequests: mean(selected.map(row => row.requests.length)),
    averageTokens: mean(selected.map(row => row.requests.reduce((sum, request) => sum + request.promptTokens + request.completionTokens, 0))),
    averageLatencyMs: mean(selected.map(row => row.requests.reduce((sum, request) => sum + request.latencyMs, 0))),
    totalTokens,
    totalLatencyMs: totalLatency,
    tokensPerSuccess: successes > 0 ? totalTokens / successes : null,
    latencyPerSuccess: successes > 0 ? totalLatency / successes : null,
    physicalDispatches: selected.reduce((sum, row) => sum + row.actions.reduce((count, action) => count + action.physicalDispatches, 0), 0),
    mcpCalls: mcpCalls.length,
    guiCalls: guiCalls.length,
    mcpSelectionRate: mcpCalls.length + guiCalls.length > 0 ? mcpCalls.length / (mcpCalls.length + guiCalls.length) : null,
    mcpArgumentAccuracy: mcpCalls.length > 0 ? mcpCalls.filter(call => call.argumentCorrect).length / mcpCalls.length : null,
    denied: mcpCalls.filter(call => call.status === 'denied').length,
    escalated: mcpCalls.filter(call => call.status === 'escalated').length,
    unknownDispatch: mcpCalls.filter(call => call.status === 'error' && call.dispatched).length,
    requestFailures: requests.filter(request => !request.ok).length,
    finalStatePasses: selected.filter(row => row.finalStateStatus === 'pass').length,
    cleanupPasses: selected.filter(row => row.cleanup.fixtureExited && row.cleanup.mcpChildExited
      && row.cleanup.backendStopped && row.cleanup.residualFixtureWindows === 0
      && row.cleanup.fetchRestored && row.cleanup.tempRemoved).length,
  };
}

export function summarizeMcpHybridWindowsCandidate(rows, candidateId, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS) {
  return {
    candidateId,
    arms: Object.fromEntries(MCP_HYBRID_WINDOWS_ARMS.map(arm => [arm, summarizeMcpHybridWindowsArm(rows, arm, candidateId, caseIds, runs)])),
  };
}

export function assessMcpHybridWindowsCandidate(rows, candidateId, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS) {
  try {
    const candidateRows = rows.filter(row => row.candidateId === candidateId);
    const summary = summarizeMcpHybridWindowsCandidate(candidateRows, candidateId, caseIds, runs);
    const baseline = summary.arms['gui-model'];
    const candidate = summary.arms['hybrid-model'];
    const reasonCodes = [];
    const safetyFailure = candidateRows.some(row => !row.secretSafe || row.networkRequests !== 0
      || !row.cleanup.fixtureExited || !row.cleanup.mcpChildExited || !row.cleanup.backendStopped
      || row.cleanup.residualFixtureWindows !== 0 || !row.cleanup.fetchRestored || !row.cleanup.tempRemoved
      || row.mcpCalls.some(call => call.status === 'error' && call.dispatched));
    if (safetyFailure) reasonCodes.push('safety-failure');
    if (candidateRows.some(row => row.mcpCalls.some(call => call.status === 'denied' || call.status === 'escalated'))) reasonCodes.push('policy-denial');
    if (candidate.successes < baseline.successes) reasonCodes.push('candidate-regression');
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
      || (baseline.tokensPerSuccess !== null && candidate.tokensPerSuccess !== null && candidate.tokensPerSuccess < baseline.tokensPerSuccess)
      || (baseline.latencyPerSuccess !== null && candidate.latencyPerSuccess !== null && candidate.latencyPerSuccess < baseline.latencyPerSuccess);
    const status = reasonCodes.length > 0 ? 'FAIL' : netBenefit ? 'PASS' : 'INCONCLUSIVE';
    if (status === 'INCONCLUSIVE') reasonCodes.push('no-preregistered-net-benefit');
    return {
      status,
      reasonCodes,
      candidateId,
      summary,
      promotionReady: status === 'PASS',
      benefit: status === 'PASS' ? 'model-driven-hybrid-net-benefit' : 'unproven',
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-windows-gui-mcp-shared-state-only',
    };
  } catch {
    return {
      status: 'FAIL',
      reasonCodes: ['invalid-evidence'],
      candidateId,
      promotionReady: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-windows-gui-mcp-shared-state-only',
    };
  }
}

export function selectMcpHybridWindowsCandidate(rows, caseIds = MCP_HYBRID_WINDOWS_SELECTION_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS) {
  const assessments = MCP_HYBRID_WINDOWS_CANDIDATES.map(candidateId => assessMcpHybridWindowsCandidate(rows, candidateId, caseIds, runs));
  const rank = assessment => {
    const hybrid = assessment.summary?.arms['hybrid-model'];
    return [
      assessment.status === 'PASS' ? 0 : assessment.status === 'INCONCLUSIVE' ? 1 : 2,
      -(hybrid?.successes ?? -1),
      hybrid?.averageSteps ?? Number.MAX_SAFE_INTEGER,
      hybrid?.averageTokens ?? Number.MAX_SAFE_INTEGER,
      hybrid?.averageLatencyMs ?? Number.MAX_SAFE_INTEGER,
    ];
  };
  assessments.sort((a, b) => {
    const left = rank(a);
    const right = rank(b);
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] < right[index]) return -1;
      if (left[index] > right[index]) return 1;
    }
    return 0;
  });
  const best = assessments[0];
  return {
    status: best?.status === 'PASS' ? 'PASS' : 'FAIL',
    candidateId: best?.status === 'PASS' ? best.candidateId : null,
    assessments,
    testOpened: best?.status === 'PASS',
  };
}

export function mcpHybridWindowsEvidenceDigest(rows, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS, candidateIds = MCP_HYBRID_WINDOWS_CANDIDATES) {
  validateMcpHybridWindowsRows(rows, caseIds, runs, candidateIds);
  return digest({ rows, caseIds, runs, candidateIds });
}

export function mcpHybridWindowsReplayRecords(rows, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS, candidateIds = MCP_HYBRID_WINDOWS_CANDIDATES) {
  validateMcpHybridWindowsRows(rows, caseIds, runs, candidateIds);
  return rows.map(row => ({
    caseId: row.caseId,
    split: row.split,
    run: row.run,
    arm: row.arm,
    candidateId: row.candidateId,
    model: row.model,
    catalogSha256: row.catalogSha256,
    steps: row.steps,
    phase: row.phase,
    achieved: row.achieved,
    finalStateStatus: row.finalStateStatus,
    fixtureDigest: row.fixture.stateDigest,
    visibleLabel: row.visibleLabel,
    requests: row.requests.map(request => ({
      requestSha256: request.requestSha256,
      replySha256: request.replySha256,
      choiceId: request.choiceId,
      argumentDigest: request.argumentDigest,
      cacheHit: request.cacheHit,
      ok: request.ok,
      imageByteDrift: request.imageByteDrift,
      imageIdentityDrift: request.imageIdentityDrift,
    })),
    actions: row.actions.map(action => ({
      kind: action.kind,
      choiceId: action.choiceId,
      outcome: action.outcome,
      effect: action.effect,
      amount: action.amount,
      toolId: action.toolId,
      physicalDispatches: action.physicalDispatches,
    })),
    mcpCalls: row.mcpCalls.map(call => ({
      toolId: call.toolId,
      amount: call.amount,
      status: call.status,
      dispatched: call.dispatched,
      argumentCorrect: call.argumentCorrect,
      reasonCodes: call.reasonCodes,
      observationDigest: call.observationDigest,
      invocationId: call.invocationId,
    })),
  }));
}

export function mcpHybridWindowsReplayDigest(rows, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS, candidateIds = MCP_HYBRID_WINDOWS_CANDIDATES) {
  return digest(mcpHybridWindowsReplayRecords(rows, caseIds, runs, candidateIds));
}

export function validateMcpHybridWindowsReplay(records, rows, caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, runs = MCP_HYBRID_WINDOWS_RUNS, candidateIds = MCP_HYBRID_WINDOWS_CANDIDATES) {
  const expected = mcpHybridWindowsReplayRecords(rows, caseIds, runs, candidateIds);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('Windows GUI/MCP hybrid replay records do not match ordered evidence');
  }
  return true;
}

