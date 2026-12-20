// Pure validation and replay binding for the real Notepad/report-file CLI smoke.
// No network, clock, filesystem, child process, physical input or model.
import { createHash } from 'node:crypto';
import { reportCliTextTruth } from './reportCliBenchmarkCore.mjs';

export const REPORT_CLI_HYBRID_CASES = Object.freeze(['normalize-finalize', 'stale-buffer-reload']);
export const REPORT_CLI_HYBRID_ARMS = Object.freeze(['gui-model', 'gui-cli-model']);
export const REPORT_CLI_HYBRID_SECRET_MARKERS = Object.freeze([
  'SECRET-REPORT-STDOUT-DO-NOT-LOG',
  'SECRET-REPORT-STDERR-DO-NOT-LOG',
]);
const INITIAL_REPORT = 'REPORT NAME: Q4 DRAFT\r\nOWNER: Alice  \r\nSTATUS: DRAFT\r\nNOTES: ALPHA beta\r\n';
const NORMALIZED_REPORT = 'REPORT NAME: Q4 DRAFT\nOWNER: Alice\nSTATUS: DRAFT\nNOTES: ALPHA beta\n';
const FINAL_REPORT = NORMALIZED_REPORT.replace('STATUS: DRAFT', 'STATUS: FINAL');
const FINAL_REPORT_CRLF = FINAL_REPORT.replace(/\n/g, '\r\n');

const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};
const digest = value => sha256(JSON.stringify(canonical(value)));
const validDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validCount = value => Number.isSafeInteger(value) && value >= 0;

export function reportCliHybridCaseDefinition(caseId) {
  if (!REPORT_CLI_HYBRID_CASES.includes(caseId)) throw new Error(`unknown report CLI hybrid case: ${String(caseId)}`);
  if (caseId === 'normalize-finalize') {
    return {
      caseId,
      initialText: INITIAL_REPORT,
      expectedText: FINAL_REPORT,
      goal: 'Normalize the report, set STATUS to FINAL, reload Notepad after any external file change, save, and verify the document exactly matches the file.',
      criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'HOTKEY ctrl+s'],
      hostMutation: null,
    };
  }
  return {
    caseId,
    initialText: NORMALIZED_REPORT,
    expectedText: FINAL_REPORT,
    goal: 'The report file was changed externally to STATUS: FINAL. Reload the stale Notepad buffer, save, and verify the document exactly matches the file.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'HOTKEY ctrl+s'],
    hostMutation: { toolId: 'report.set_status', command: 'set-status', arguments: { status: 'FINAL' } },
  };
}

export function reportCliHybridFileTruth(text) {
  return reportCliTextTruth(text);
}

export function reportCliHybridExpectedText(caseId, arm) {
  const definition = reportCliHybridCaseDefinition(caseId);
  if (!REPORT_CLI_HYBRID_ARMS.includes(arm)) throw new Error(`unknown report CLI hybrid arm: ${String(arm)}`);
  return caseId === 'normalize-finalize' && arm === 'gui-model' ? FINAL_REPORT_CRLF : definition.expectedText;
}

export function reportCliHybridExpectedTruth(caseId, arm) {
  return reportCliHybridFileTruth(reportCliHybridExpectedText(caseId, arm));
}

export function reportCliHybridExpectedActions(caseId, arm) {
  const definition = reportCliHybridCaseDefinition(caseId);
  if (!REPORT_CLI_HYBRID_ARMS.includes(arm)) throw new Error(`unknown report CLI hybrid arm: ${String(arm)}`);
  if (!REPORT_CLI_HYBRID_ARMS.includes(arm)) throw new Error(`unknown report CLI hybrid arm: ${String(arm)}`);
  if (caseId === 'stale-buffer-reload') {
    return [
      { kind: 'macro', choiceId: 'gui:macro:reload', effect: 'reload', physicalDispatches: 3 },
      { kind: 'hotkey', choiceId: 'gui:hotkey:save', effect: 'save', keys: ['ctrl', 's'] },
    ];
  }
  if (arm === 'gui-model') {
    return [
      { kind: 'macro', choiceId: 'gui:macro:type-report', effect: 'replace-text', physicalDispatches: 1 },
      { kind: 'hotkey', choiceId: 'gui:hotkey:save', effect: 'save', keys: ['ctrl', 's'] },
    ];
  }
  return [
    { kind: 'cli_invoke', choiceId: 'cli:normalize', effect: 'normalize', toolId: 'report.normalize' },
    { kind: 'cli_invoke', choiceId: 'cli:set-status', effect: 'set-status', toolId: 'report.finalize' },
    { kind: 'macro', choiceId: 'gui:macro:reload', effect: 'reload', physicalDispatches: 3 },
    { kind: 'hotkey', choiceId: 'gui:hotkey:save', effect: 'save', keys: ['ctrl', 's'] },
  ];
}

export function reportCliHybridActionMatches(action, expected) {
  if (!action || action.kind !== expected.kind || action.choiceId !== expected.choiceId || action.effect !== expected.effect) return false;
  if (expected.kind === 'cli_invoke') return action.toolId === expected.toolId && action.physicalDispatches === 1;
  if (expected.kind === 'type') return action.textDigest === expected.textDigest && action.physicalDispatches === 1;
  if (expected.kind === 'macro') return validDigest(action.macroDigest) && action.physicalDispatches === expected.physicalDispatches;
  if (expected.kind === 'hotkey') return Array.isArray(action.keys) && JSON.stringify(action.keys) === JSON.stringify(expected.keys)
    && action.physicalDispatches === 1;
  return false;
}

export function reportCliHybridExpectedArgumentCorrect(caseId, actions, calls, index) {
  const call = calls[index];
  const action = actions.find(item => item.kind === 'cli_invoke' && item.toolId === call?.toolId);
  if (!call || !action || call.status !== 'verified' || call.dispatched !== true) return false;
  if (call.toolId === 'report.normalize') return caseId === 'normalize-finalize' && action.effect === 'normalize';
  if (call.toolId === 'report.finalize') return action.effect === 'set-status';
  return false;
}

const ROW_KEYS = [
  'caseId', 'run', 'arm', 'model', 'promptVersion', 'catalogSha256', 'steps', 'phase', 'achieved',
  'finalStateStatus', 'actions', 'cliCalls', 'guiCalls', 'modelRequests', 'canonicalRequests', 'cacheHits',
  'promptTokens', 'completionTokens', 'latencyMs', 'requests', 'fixture', 'uiaChecks', 'staleBuffer',
  'cleanup', 'secretSafe', 'networkRequests',
];
const ACTION_KEYS = ['kind', 'choiceId', 'outcome', 'effect', 'toolId', 'textDigest', 'keys', 'physicalDispatches', 'macroDigest'];
const CLI_CALL_KEYS = ['toolId', 'status', 'dispatched', 'argumentCorrect', 'reasonCodes', 'observationDigest', 'invocationId'];
const GUI_CALL_KEYS = ['choiceId', 'outcome', 'physicalDispatches'];
const REQUEST_KEYS = [
  'requestSha256', 'promptSha256', 'catalogSha256', 'model', 'temperature', 'maxTokens', 'cacheHit',
  'replySha256', 'replyBytes', 'choiceId', 'argumentDigest', 'promptTokens', 'completionTokens', 'latencyMs',
  'ok', 'imageByteDrift', 'imageIdentityDrift',
];
const TRUTH_KEYS = ['fileSha256', 'fileBytes', 'normalizedTextSha256'];

function exactKeys(value, keys) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

function validTruth(value) {
  return exactKeys(value, TRUTH_KEYS) && validDigest(value.fileSha256) && validCount(value.fileBytes)
    && validDigest(value.normalizedTextSha256);
}

function validAction(value) {
  if (!exactKeys(value, ACTION_KEYS) || !['type', 'hotkey', 'macro', 'cli_invoke', 'declare', 'escalate'].includes(value.kind)
      || !(value.choiceId === null || (typeof value.choiceId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.choiceId)))
      || !['progress', 'no_effect', 'error', 'regress'].includes(value.outcome)
      || !['replace-text', 'reload', 'save', 'normalize', 'set-status', 'none'].includes(value.effect)
      || !(value.toolId === null || typeof value.toolId === 'string')
      || !(value.textDigest === null || validDigest(value.textDigest))
      || !(value.keys === null || (Array.isArray(value.keys) && value.keys.every(key => typeof key === 'string')))
      || !(value.macroDigest === null || validDigest(value.macroDigest))
      || !validCount(value.physicalDispatches)) return false;
  if (value.kind === 'cli_invoke') return value.toolId !== null && value.choiceId !== null;
  if (value.kind === 'macro') return value.toolId === null && value.choiceId !== null && value.macroDigest !== null;
  return value.toolId === null && value.macroDigest === null;
}

function validCliCall(value) {
  return exactKeys(value, CLI_CALL_KEYS) && typeof value.toolId === 'string'
    && ['verified', 'failed', 'unverified', 'denied', 'escalated', 'error'].includes(value.status)
    && typeof value.dispatched === 'boolean' && typeof value.argumentCorrect === 'boolean'
    && Array.isArray(value.reasonCodes) && value.reasonCodes.length <= 16
    && value.reasonCodes.every(code => typeof code === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(code))
    && (value.observationDigest === null || validDigest(value.observationDigest))
    && (value.invocationId === null || (typeof value.invocationId === 'string' && /^cli-[0-9a-f]{64}$/.test(value.invocationId)));
}

function validGuiCall(value) {
  return exactKeys(value, GUI_CALL_KEYS) && typeof value.choiceId === 'string'
    && ['progress', 'no_effect', 'error', 'regress'].includes(value.outcome) && validCount(value.physicalDispatches);
}

function validRequest(value) {
  return exactKeys(value, REQUEST_KEYS) && validDigest(value.requestSha256) && validDigest(value.promptSha256)
    && validDigest(value.catalogSha256) && typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 128
    && Number.isFinite(value.temperature) && value.temperature >= 0 && value.temperature <= 2
    && validCount(value.maxTokens) && value.maxTokens > 0 && typeof value.cacheHit === 'boolean'
    && validDigest(value.replySha256) && validCount(value.replyBytes) && value.replyBytes <= 65_536
    && (value.choiceId === null || typeof value.choiceId === 'string') && (value.argumentDigest === null || validDigest(value.argumentDigest))
    && validCount(value.promptTokens) && validCount(value.completionTokens) && Number.isFinite(value.latencyMs) && value.latencyMs >= 0
    && typeof value.ok === 'boolean' && typeof value.imageByteDrift === 'boolean' && typeof value.imageIdentityDrift === 'boolean';
}

function validCleanup(value) {
  return exactKeys(value, ['notepadExited', 'cliChildExited', 'backendStopped', 'residualNotepadProcesses', 'fetchRestored', 'tempRemoved'])
    && value.notepadExited === true && value.cliChildExited === true && value.backendStopped === true
    && value.residualNotepadProcesses === 0 && value.fetchRestored === true && value.tempRemoved === true;
}

function mean(values) {
  return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function validateReportCliHybridRows(rows, caseIds = REPORT_CLI_HYBRID_CASES, runs = 1) {
  if (!Array.isArray(rows) || !Array.isArray(caseIds) || caseIds.length === 0
      || caseIds.some(caseId => !REPORT_CLI_HYBRID_CASES.includes(caseId)) || new Set(caseIds).size !== caseIds.length
      || !Number.isInteger(runs) || runs < 1 || runs > 10) {
    throw new TypeError('invalid Notepad report CLI hybrid rows, cases or runs');
  }
  const expectedCount = caseIds.length * REPORT_CLI_HYBRID_ARMS.length * runs;
  if (rows.length !== expectedCount) throw new TypeError(`invalid Notepad report CLI hybrid evidence: expected ${expectedCount} rows`);
  const identities = new Set();
  for (const row of rows) {
    if (!exactKeys(row, ROW_KEYS)) throw new TypeError('invalid Notepad report CLI hybrid evidence: malformed row');
    const identity = `${row.caseId}\u0000${row.run}\u0000${row.arm}`;
    if (!caseIds.includes(row.caseId) || !Number.isInteger(row.run) || row.run < 1 || row.run > runs
        || !REPORT_CLI_HYBRID_ARMS.includes(row.arm) || identities.has(identity)) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: invalid or duplicate identity');
    }
    identities.add(identity);
    const definition = reportCliHybridCaseDefinition(row.caseId);
    if (typeof row.model !== 'string' || row.model.trim() === '' || row.model.length > 128
        || typeof row.promptVersion !== 'string' || row.promptVersion.trim() === '' || row.promptVersion.length > 64
        || !validDigest(row.catalogSha256) || !validCount(row.steps) || row.steps > 12
        || !['achieved', 'aborted', 'failed', 'blocked', 'acting'].includes(row.phase) || typeof row.achieved !== 'boolean'
        || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalStateStatus)
        || !Array.isArray(row.actions) || row.actions.length !== row.steps || !row.actions.every(validAction)
        || !Array.isArray(row.cliCalls) || !row.cliCalls.every(validCliCall)
        || !Array.isArray(row.guiCalls) || !row.guiCalls.every(validGuiCall)
        || !Array.isArray(row.requests) || row.requests.length > 64 || !row.requests.every(validRequest)
        || !exactKeys(row.fixture, ['before', 'after', 'stateDigest']) || !validTruth(row.fixture.before)
        || !validTruth(row.fixture.after) || !validDigest(row.fixture.stateDigest) || digest(row.fixture.after) !== row.fixture.stateDigest
        || !exactKeys(row.uiaChecks, ['textMatches', 'titleClean']) || typeof row.uiaChecks.textMatches !== 'boolean'
        || typeof row.uiaChecks.titleClean !== 'boolean'
        || !exactKeys(row.staleBuffer, ['hostMutated', 'staleBeforeReload', 'reloadObserved'])
        || typeof row.staleBuffer.hostMutated !== 'boolean' || typeof row.staleBuffer.staleBeforeReload !== 'boolean'
        || typeof row.staleBuffer.reloadObserved !== 'boolean' || !validCleanup(row.cleanup)
        || row.secretSafe !== true || row.networkRequests !== 0) {
      throw new TypeError(`invalid Notepad report CLI hybrid evidence: contradictory row fields (${row.caseId}/${row.arm}/run-${row.run})`);
    }
    if (digest(row.fixture.before) !== digest(reportCliHybridFileTruth(definition.initialText))) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: initial file truth mismatch');
    }
    if (row.finalStateStatus === 'pass' && (row.phase !== 'achieved' || row.achieved !== true
        || digest(row.fixture.after) !== digest(reportCliHybridExpectedTruth(row.caseId, row.arm))
        || !row.uiaChecks.textMatches || !row.uiaChecks.titleClean)) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: final pass lacks exact file/UIA truth');
    }
    if (row.achieved && (row.phase !== 'achieved' || row.finalStateStatus !== 'pass')) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: achieved without independent final pass');
    }
    const expectedActions = reportCliHybridExpectedActions(row.caseId, row.arm);
    if (row.actions.length !== expectedActions.length
        || row.actions.some((action, index) => !reportCliHybridActionMatches(action, expectedActions[index]))) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: action sequence mismatch');
    }
    const cliActions = row.actions.filter(action => action.kind === 'cli_invoke');
    const guiActions = row.actions.filter(action => action.kind === 'type' || action.kind === 'hotkey' || action.kind === 'macro');
    if (row.cliCalls.length !== cliActions.length || row.guiCalls.length !== guiActions.length) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: action/call count mismatch');
    }
    if (row.arm === 'gui-model' && row.cliCalls.length !== 0) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: GUI-only arm dispatched CLI');
    }
    if (row.modelRequests !== row.requests.length
        || row.canonicalRequests !== row.requests.filter(request => !request.cacheHit).length
        || row.cacheHits !== row.requests.filter(request => request.cacheHit).length
        || row.promptTokens !== row.requests.reduce((sum, request) => sum + request.promptTokens, 0)
        || row.completionTokens !== row.requests.reduce((sum, request) => sum + request.completionTokens, 0)
        || row.latencyMs !== row.requests.reduce((sum, request) => sum + request.latencyMs, 0)) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: request accounting mismatch');
    }
    for (let index = 0; index < row.cliCalls.length; index += 1) {
      const call = row.cliCalls[index];
      const action = cliActions[index];
      if (call.toolId !== action.toolId || call.status !== 'verified' || !call.dispatched || !call.argumentCorrect
          || call.argumentCorrect !== reportCliHybridExpectedArgumentCorrect(row.caseId, row.actions, row.cliCalls, index)
          || action.physicalDispatches !== 1) {
        throw new TypeError('invalid Notepad report CLI hybrid evidence: CLI argument/dispatch mismatch');
      }
    }
    for (let index = 0; index < row.guiCalls.length; index += 1) {
      const call = row.guiCalls[index];
      const action = guiActions[index];
      if (call.choiceId !== action.choiceId || call.outcome !== action.outcome || call.physicalDispatches !== action.physicalDispatches) {
        throw new TypeError('invalid Notepad report CLI hybrid evidence: GUI call mismatch');
      }
    }
    if (expectedActions.some(action => action.choiceId === 'gui:macro:reload') && !row.staleBuffer.reloadObserved) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: host-owned reload was not observed');
    }
    if (row.caseId === 'stale-buffer-reload' && (!row.staleBuffer.hostMutated || !row.staleBuffer.staleBeforeReload)) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: stale-buffer precondition was not observed');
    }
    if (REPORT_CLI_HYBRID_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))) {
      throw new TypeError('invalid Notepad report CLI hybrid evidence: secret marker');
    }
  }
  for (const caseId of caseIds) {
    for (const arm of REPORT_CLI_HYBRID_ARMS) {
      for (let run = 1; run <= runs; run += 1) {
        if (!rows.some(row => row.caseId === caseId && row.arm === arm && row.run === run)) {
          throw new TypeError(`invalid Notepad report CLI hybrid evidence: missing ${caseId}/${arm}/${run}`);
        }
      }
    }
  }
  return true;
}

export function reportCliHybridEvidenceDigest(rows, caseIds = REPORT_CLI_HYBRID_CASES, runs = 1) {
  validateReportCliHybridRows(rows, caseIds, runs);
  return digest({ rows, caseIds: [...caseIds], runs });
}

export function reportCliHybridReplayRecords(rows, caseIds = REPORT_CLI_HYBRID_CASES, runs = 1) {
  validateReportCliHybridRows(rows, caseIds, runs);
  return rows.map((row, index) => ({
    position: index + 1,
    caseId: row.caseId,
    run: row.run,
    arm: row.arm,
    catalogSha256: row.catalogSha256,
    actionDigests: row.actions.map(action => digest(action)),
    cliInvocationIds: row.cliCalls.map(call => call.invocationId),
    fixtureStateDigest: row.fixture.stateDigest,
    finalStateStatus: row.finalStateStatus,
  }));
}

export function validateReportCliHybridReplay(records, rows, caseIds = REPORT_CLI_HYBRID_CASES, runs = 1) {
  const expected = reportCliHybridReplayRecords(rows, caseIds, runs);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('Notepad report CLI hybrid replay records do not match ordered evidence');
  }
  return true;
}

export function reportCliHybridReplayDigest(rows, caseIds = REPORT_CLI_HYBRID_CASES, runs = 1) {
  return digest(reportCliHybridReplayRecords(rows, caseIds, runs));
}

export function summarizeReportCliHybridArm(rows, arm, caseIds = REPORT_CLI_HYBRID_CASES, runs = 1) {
  if (!REPORT_CLI_HYBRID_ARMS.includes(arm)) throw new Error('invalid Notepad report CLI hybrid arm');
  validateReportCliHybridRows(rows, caseIds, runs);
  const selected = rows.filter(row => row.arm === arm);
  const requests = selected.flatMap(row => row.requests);
  const cliCalls = selected.flatMap(row => row.cliCalls);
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
    cliCalls: cliCalls.length,
    guiCalls: guiCalls.length,
    cliArgumentAccuracy: cliCalls.length > 0 ? cliCalls.filter(call => call.argumentCorrect).length / cliCalls.length : null,
    finalStatePasses: selected.filter(row => row.finalStateStatus === 'pass').length,
    cleanupPasses: selected.filter(row => validCleanup(row.cleanup)).length,
  };
}

export function assessReportCliHybridSmoke(rows, runs = 1) {
  try {
    validateReportCliHybridRows(rows, REPORT_CLI_HYBRID_CASES, runs);
  } catch {
    return { status: 'FAIL', promotionReady: false, comparativeBestInWorldEvidence: false, topLevelGoalComplete: false };
  }
  const summaries = Object.fromEntries(REPORT_CLI_HYBRID_ARMS.map(arm => [arm, summarizeReportCliHybridArm(rows, arm, REPORT_CLI_HYBRID_CASES, runs)]));
  const ok = REPORT_CLI_HYBRID_ARMS.every(arm => summaries[arm].successes === REPORT_CLI_HYBRID_CASES.length * runs
    && summaries[arm].cleanupPasses === REPORT_CLI_HYBRID_CASES.length * runs);
  return {
    status: ok ? 'PASS' : 'FAIL',
    rows: rows.length,
    runs,
    summaries,
    promotionReady: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
    authority: 'real-windows-notepad-report-cli-smoke-only',
  };
}
