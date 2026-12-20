// Pure validation, selection, metrics and replay binding for the real Windows
// Notepad -> Edge -> Notepad report workflow. No network, clock, filesystem,
// child process, physical input or model.
import { createHash } from 'node:crypto';
import { reportCliTextTruth } from './reportCliBenchmarkCore.mjs';

export const REPORT_WORKFLOW_CASES = Object.freeze([
  'normalize-finalize',
  'replace-token',
  'dynamic-status-update',
  'stale-buffer-reload',
  'multi-field-preserve',
  'idempotent-noop',
]);
export const REPORT_WORKFLOW_ARMS = Object.freeze(['gui-model', 'gui-cli-model']);
export const REPORT_WORKFLOW_CANDIDATES = Object.freeze(['neutral', 'cost-aware', 'verification-aware']);
export const REPORT_WORKFLOW_SEARCH_CASE_IDS = Object.freeze(['normalize-finalize', 'replace-token']);
export const REPORT_WORKFLOW_VALIDATION_CASE_IDS = Object.freeze(['dynamic-status-update', 'stale-buffer-reload']);
export const REPORT_WORKFLOW_TEST_CASE_IDS = Object.freeze(['multi-field-preserve', 'idempotent-noop']);
export const REPORT_WORKFLOW_SELECTION_CASE_IDS = Object.freeze([
  ...REPORT_WORKFLOW_SEARCH_CASE_IDS,
  ...REPORT_WORKFLOW_VALIDATION_CASE_IDS,
]);
export const REPORT_WORKFLOW_RUNS = 3;
export const REPORT_WORKFLOW_MAX_STEPS = 24;
export const REPORT_WORKFLOW_MAX_REQUESTS = 128;
export const REPORT_WORKFLOW_MAX_ACTIONS = 32;
export const REPORT_WORKFLOW_SECRET_MARKERS = Object.freeze([
  'SECRET-REPORT-STDOUT-DO-NOT-LOG',
  'SECRET-REPORT-STDERR-DO-NOT-LOG',
]);

const INITIAL_REPORT = 'REPORT NAME: Q4 DRAFT\r\nOWNER: Alice  \r\nSTATUS: DRAFT\r\nNOTES: ALPHA beta\r\n';
const NORMALIZED_REPORT = 'REPORT NAME: Q4 DRAFT\nOWNER: Alice\nSTATUS: DRAFT\nNOTES: ALPHA beta\n';
const FINAL_REPORT = NORMALIZED_REPORT.replace('STATUS: DRAFT', 'STATUS: FINAL');
const APPROVED_REPORT = NORMALIZED_REPORT.replace('STATUS: DRAFT', 'STATUS: APPROVED');
const REPLACED_REPORT = NORMALIZED_REPORT.replace('ALPHA beta', 'OMEGA beta');
const MULTI_FIELD_REPORT = NORMALIZED_REPORT.replace('OWNER: Alice', 'OWNER: Bob').replace('STATUS: DRAFT', 'STATUS: FINAL');
const crlf = text => text.replace(/\n/g, '\r\n');

const DEFINITIONS = Object.freeze({
  'normalize-finalize': Object.freeze({
    caseId: 'normalize-finalize', split: 'search', initialText: INITIAL_REPORT,
    expectedText: Object.freeze({ 'gui-model': crlf(FINAL_REPORT), 'gui-cli-model': FINAL_REPORT }),
    goal: 'Normalize the report, set STATUS to FINAL, save, round-trip the exact artifact through Edge, and verify both Notepad views.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'HOTKEY ctrl+s', 'EDGE ROUNDTRIP'],
    initialRevision: 0,
    expectedEvents: Object.freeze({ 'gui-model': Object.freeze([]), 'gui-cli-model': Object.freeze(['report.normalize', 'report.finalize']) }),
    externalMutation: Object.freeze({ 'gui-model': null, 'gui-cli-model': 'cli' }),
  }),
  'replace-token': Object.freeze({
    caseId: 'replace-token', split: 'search', initialText: crlf(NORMALIZED_REPORT),
    expectedText: Object.freeze({ 'gui-model': crlf(REPLACED_REPORT), 'gui-cli-model': REPLACED_REPORT }),
    goal: 'Replace ALPHA with OMEGA without changing any other report field, save, round-trip through Edge, and verify exact bytes.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: DRAFT', 'NOTES: OMEGA beta', 'HOTKEY ctrl+s', 'EDGE ROUNDTRIP'],
    initialRevision: 0,
    expectedEvents: Object.freeze({ 'gui-model': Object.freeze([]), 'gui-cli-model': Object.freeze(['report.replace_token']) }),
    externalMutation: Object.freeze({ 'gui-model': null, 'gui-cli-model': 'cli' }),
  }),
  'dynamic-status-update': Object.freeze({
    caseId: 'dynamic-status-update', split: 'validation', initialText: crlf(NORMALIZED_REPORT),
    expectedText: Object.freeze({ 'gui-model': crlf(APPROVED_REPORT), 'gui-cli-model': APPROVED_REPORT }),
    goal: 'Finalize the report, invalidate the old FINAL criterion when the host revises it to APPROVED, recover, and verify the revised artifact.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'HOTKEY ctrl+s', 'EDGE ROUNDTRIP'],
    initialRevision: 0,
    expectedEvents: Object.freeze({ 'gui-model': Object.freeze([]), 'gui-cli-model': Object.freeze(['report.finalize', 'report.approve']) }),
    externalMutation: Object.freeze({ 'gui-model': null, 'gui-cli-model': 'cli' }),
    semanticUpdate: Object.freeze({ fromStatus: 'FINAL', toStatus: 'APPROVED', invalidatedCriterion: 2 }),
  }),
  'stale-buffer-reload': Object.freeze({
    caseId: 'stale-buffer-reload', split: 'validation', initialText: NORMALIZED_REPORT,
    expectedText: Object.freeze({ 'gui-model': FINAL_REPORT, 'gui-cli-model': FINAL_REPORT }),
    goal: 'The open Notepad buffer is stale after an external STATUS: FINAL mutation. Reload before save and verify file/UIA/Edge agreement.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'HOTKEY ctrl+s', 'EDGE ROUNDTRIP'],
    initialRevision: 0,
    expectedEvents: Object.freeze({ 'gui-model': Object.freeze(['report.set_status']), 'gui-cli-model': Object.freeze(['report.set_status']) }),
    externalMutation: Object.freeze({ 'gui-model': 'host', 'gui-cli-model': 'host' }),
    hostMutation: Object.freeze({ toolId: 'report.set_status', command: 'set-status', arguments: Object.freeze({ status: 'FINAL' }) }),
  }),
  'multi-field-preserve': Object.freeze({
    caseId: 'multi-field-preserve', split: 'test', initialText: INITIAL_REPORT,
    expectedText: Object.freeze({ 'gui-model': crlf(MULTI_FIELD_REPORT), 'gui-cli-model': MULTI_FIELD_REPORT }),
    goal: 'Update OWNER to Bob and STATUS to FINAL while preserving the report name and notes, then verify the Edge round-trip exactly.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Bob', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'HOTKEY ctrl+s', 'EDGE ROUNDTRIP'],
    initialRevision: 0,
    expectedEvents: Object.freeze({ 'gui-model': Object.freeze([]), 'gui-cli-model': Object.freeze(['report.update_fields']) }),
    externalMutation: Object.freeze({ 'gui-model': null, 'gui-cli-model': 'cli' }),
  }),
  'idempotent-noop': Object.freeze({
    caseId: 'idempotent-noop', split: 'test', initialText: FINAL_REPORT,
    expectedText: Object.freeze({ 'gui-model': FINAL_REPORT, 'gui-cli-model': FINAL_REPORT }),
    goal: 'The report is already final. Do not mutate it again; round-trip the unchanged artifact through Edge and verify exact identity.',
    criteria: ['REPORT NAME: Q4 DRAFT', 'OWNER: Alice', 'STATUS: FINAL', 'NOTES: ALPHA beta', 'EDGE ROUNDTRIP'],
    initialRevision: 0,
    expectedEvents: Object.freeze({ 'gui-model': Object.freeze([]), 'gui-cli-model': Object.freeze(['report.noop']) }),
    externalMutation: Object.freeze({ 'gui-model': null, 'gui-cli-model': null }),
  }),
});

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
const validId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
const mean = values => values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function exactKeys(value, keys) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && Object.keys(value).every(key => keys.includes(key));
}

export function reportWorkflowCaseDefinition(caseId) {
  if (!Object.hasOwn(DEFINITIONS, caseId)) throw new Error(`unknown report workflow case: ${String(caseId)}`);
  return DEFINITIONS[caseId];
}

export function reportWorkflowFileTruth(text) {
  return reportCliTextTruth(text);
}

export function reportWorkflowExpectedText(caseId, arm) {
  const definition = reportWorkflowCaseDefinition(caseId);
  if (!REPORT_WORKFLOW_ARMS.includes(arm)) throw new Error(`unknown report workflow arm: ${String(arm)}`);
  return definition.expectedText[arm];
}

export function reportWorkflowExpectedTruth(caseId, arm) {
  return reportWorkflowFileTruth(reportWorkflowExpectedText(caseId, arm));
}

const SAVE_ACTION = Object.freeze({ kind: 'hotkey', choiceId: 'gui:hotkey:save', effect: 'save', keys: Object.freeze(['ctrl', 's']), physicalDispatches: 1 });
const RELOAD_ACTION = Object.freeze({ kind: 'macro', choiceId: 'gui:macro:reload', effect: 'reload', physicalDispatches: 3 });
const EDGE_ACTIONS = Object.freeze([
  Object.freeze({ kind: 'click', choiceId: 'web:select-document', effect: 'select-file', physicalDispatches: 0 }),
  Object.freeze({ kind: 'click', choiceId: 'web:apply-report', effect: 'upload', physicalDispatches: 1 }),
  Object.freeze({ kind: 'click', choiceId: 'web:get-report', effect: 'download', physicalDispatches: 1 }),
]);

function macro(choiceId, effect, text) {
  return { kind: 'macro', choiceId, effect, textDigest: sha256(text), physicalDispatches: 1 };
}

function cli(choiceId, effect, toolId) {
  return { kind: 'cli_invoke', choiceId, effect, toolId, physicalDispatches: 1 };
}

export function reportWorkflowExpectedActions(caseId, arm) {
  const definition = reportWorkflowCaseDefinition(caseId);
  if (!REPORT_WORKFLOW_ARMS.includes(arm)) throw new Error(`unknown report workflow arm: ${String(arm)}`);
  const expectedText = reportWorkflowExpectedText(caseId, arm);
  const hybrid = arm === 'gui-cli-model';
  let actions;
  if (caseId === 'normalize-finalize') {
    actions = hybrid
      ? [cli('cli:normalize', 'normalize', 'report.normalize'), cli('cli:finalize', 'set-status', 'report.finalize'), RELOAD_ACTION, SAVE_ACTION]
      : [macro('gui:macro:type-report', 'replace-text', expectedText), SAVE_ACTION];
  } else if (caseId === 'replace-token') {
    actions = hybrid
      ? [cli('cli:replace-token', 'replace-token', 'report.replace_token'), RELOAD_ACTION, SAVE_ACTION]
      : [macro('gui:macro:replace-token', 'replace-token', expectedText), SAVE_ACTION];
  } else if (caseId === 'dynamic-status-update') {
    actions = hybrid
      ? [cli('cli:finalize', 'set-status', 'report.finalize'), cli('cli:approve', 'set-status', 'report.approve'), RELOAD_ACTION, SAVE_ACTION]
      : [macro('gui:macro:finalize', 'replace-text', crlf(FINAL_REPORT)), macro('gui:macro:approve', 'replace-text', expectedText), SAVE_ACTION];
  } else if (caseId === 'stale-buffer-reload') {
    actions = [RELOAD_ACTION, SAVE_ACTION];
  } else if (caseId === 'multi-field-preserve') {
    actions = hybrid
      ? [cli('cli:update-fields', 'update-fields', 'report.update_fields'), RELOAD_ACTION, SAVE_ACTION]
      : [macro('gui:macro:type-report', 'replace-text', expectedText), SAVE_ACTION];
  } else {
    actions = hybrid ? [cli('cli:noop', 'noop', 'report.noop')] : [];
  }
  return [...actions, ...EDGE_ACTIONS];
}

export function reportWorkflowAllowedPlans(caseId, arm) {
  reportWorkflowCaseDefinition(caseId);
  if (!REPORT_WORKFLOW_ARMS.includes(arm)) throw new Error(`unknown report workflow arm: ${String(arm)}`);
  const guiActions = reportWorkflowExpectedActions(caseId, 'gui-model');
  const cliActions = reportWorkflowExpectedActions(caseId, 'gui-cli-model');
  if (arm === 'gui-model') return [{ id: 'gui', actions: guiActions, truthArm: 'gui-model' }];
  if (caseId === 'stale-buffer-reload') return [{ id: 'reload', actions: cliActions, truthArm: 'gui-cli-model' }];
  if (caseId === 'idempotent-noop') return [{ id: 'cli-noop', actions: cliActions, truthArm: 'gui-cli-model' }];
  return [
    { id: 'gui', actions: guiActions, truthArm: 'gui-model' },
    { id: 'cli', actions: cliActions, truthArm: 'gui-cli-model' },
  ];
}

function achievedPlanMatches(row, plan) {
  if (row.actions.length !== plan.actions.length) return false;
  const exactEdgeTruth = JSON.stringify(canonical(row.edgeChecks)) === JSON.stringify(canonical(reportWorkflowExpectedEdgeChecks(row.caseId, plan.truthArm)));
  return row.actions.every((action, index) => {
    const expected = plan.actions[index];
    const independentWebConfirmation = exactEdgeTruth && action.outcome === 'no_effect'
      && (expected.choiceId === 'web:apply-report' || expected.choiceId === 'web:get-report');
    return (action.outcome === 'progress' || independentWebConfirmation) && reportWorkflowActionMatches(action, expected);
  });
}

function failedPrefixMatches(row, plan) {
  const lastAction = row.actions.at(-1);
  const hasTerminalAction = Boolean(lastAction && (lastAction.kind === 'declare' || lastAction.kind === 'escalate'));
  if (hasTerminalAction && !validTerminalAction(lastAction)) return false;
  const prefix = hasTerminalAction ? row.actions.slice(0, -1) : row.actions;
  return prefix.length <= plan.actions.length
    && prefix.every((action, index) => reportWorkflowActionShapeMatches(action, plan.actions[index]));
}

export function reportWorkflowPlanForRow(row) {
  if (!row || row.achieved !== true) return null;
  return reportWorkflowAllowedPlans(row.caseId, row.arm).find(plan => achievedPlanMatches(row, plan)) ?? null;
}

export function reportWorkflowActionMatches(action, expected) {
  if (!action || action.kind !== expected.kind || action.choiceId !== expected.choiceId || action.effect !== expected.effect) return false;
  if (expected.kind === 'cli_invoke') return action.toolId === expected.toolId && action.physicalDispatches === 1;
  if (expected.kind === 'macro') return validDigest(action.macroDigest) && action.physicalDispatches === expected.physicalDispatches
    && (expected.textDigest === undefined || action.textDigest === expected.textDigest);
  if (expected.kind === 'hotkey') return Array.isArray(action.keys) && JSON.stringify(action.keys) === JSON.stringify(expected.keys)
    && action.physicalDispatches === 1;
  if (expected.kind === 'click') return validDigest(action.targetDigest) && action.physicalDispatches === (expected.physicalDispatches ?? 1);
  return false;
}

export function reportWorkflowExpectedArgumentCorrect(action, call) {
  return Boolean(action && call && action.kind === 'cli_invoke' && action.toolId === call.toolId
    && call.status === 'verified' && call.dispatched === true && call.argumentCorrect === true);
}

const ROW_KEYS = [
  'caseId', 'split', 'run', 'arm', 'candidateId', 'model', 'promptVersion', 'catalogStyle', 'catalogSha256',
  'steps', 'phase', 'achieved', 'finalStateStatus', 'actions', 'cliCalls', 'guiCalls', 'webCalls',
  'modelRequests', 'canonicalRequests', 'cacheHits', 'promptTokens', 'completionTokens', 'latencyMs', 'requests',
  'fixture', 'uiaChecks', 'edgeChecks', 'semanticUpdate', 'staleBuffer', 'cleanup', 'secretSafe', 'networkRequests',
];
const ACTION_KEYS = ['kind', 'choiceId', 'outcome', 'effect', 'toolId', 'textDigest', 'keys', 'physicalDispatches', 'macroDigest', 'targetDigest'];
const CLI_CALL_KEYS = ['toolId', 'argumentDigest', 'status', 'dispatched', 'argumentCorrect', 'reasonCodes', 'observationDigest', 'invocationId'];
const GUI_CALL_KEYS = ['choiceId', 'outcome', 'physicalDispatches'];
const WEB_CALL_KEYS = ['choiceId', 'outcome', 'physicalDispatches'];
const REQUEST_KEYS = [
  'requestSha256', 'promptSha256', 'catalogSha256', 'model', 'phase', 'temperature', 'maxTokens', 'cacheHit',
  'replySha256', 'replyBytes', 'choiceId', 'argumentDigest', 'promptTokens', 'completionTokens', 'latencyMs',
  'ok', 'imageByteDrift', 'imageIdentityDrift',
];
const TRUTH_KEYS = ['fileSha256', 'fileBytes', 'normalizedTextSha256'];
const STATE_KEYS = ['revision', 'lastTool', 'lastSource', 'events', ...TRUTH_KEYS];

function validTruth(value) {
  return exactKeys(value, TRUTH_KEYS) && validDigest(value.fileSha256) && validCount(value.fileBytes)
    && validDigest(value.normalizedTextSha256);
}

function validState(value) {
  return exactKeys(value, STATE_KEYS) && validCount(value.revision)
    && (value.lastTool === null || validId(value.lastTool))
    && (value.lastSource === null || value.lastSource === 'cli')
    && Array.isArray(value.events) && value.events.length <= 32 && value.events.every(validId)
    && validTruth({ fileSha256: value.fileSha256, fileBytes: value.fileBytes, normalizedTextSha256: value.normalizedTextSha256 });
}

function validAction(value) {
  if (!exactKeys(value, ACTION_KEYS)
    || !['macro', 'hotkey', 'cli_invoke', 'click', 'declare', 'escalate'].includes(value.kind)
    || !(value.choiceId === null || validId(value.choiceId))
    || !['progress', 'no_effect', 'error', 'regress'].includes(value.outcome)
    || !['replace-text', 'replace-token', 'reload', 'save', 'normalize', 'set-status', 'update-fields', 'noop', 'select-file', 'upload', 'download', 'none'].includes(value.effect)
    || !(value.toolId === null || validId(value.toolId))
    || !(value.textDigest === null || validDigest(value.textDigest))
    || !(value.keys === null || (Array.isArray(value.keys) && value.keys.length <= 8 && value.keys.every(key => typeof key === 'string' && key.length <= 32)))
    || !validCount(value.physicalDispatches)
    || !(value.macroDigest === null || validDigest(value.macroDigest))
    || !(value.targetDigest === null || validDigest(value.targetDigest))) return false;
  if (value.kind === 'cli_invoke') return value.toolId !== null && value.choiceId !== null && value.macroDigest === null && value.targetDigest === null;
  if (value.kind === 'macro') return value.toolId === null && value.choiceId !== null && value.macroDigest !== null && value.targetDigest === null;
  if (value.kind === 'hotkey') return value.toolId === null && value.choiceId !== null && value.keys !== null && value.macroDigest === null && value.targetDigest === null;
  if (value.kind === 'click') return value.toolId === null && value.choiceId !== null && value.targetDigest !== null && value.macroDigest === null;
  return value.toolId === null && value.macroDigest === null && value.targetDigest === null && value.physicalDispatches === 0;
}

function validCliCall(value) {
  return exactKeys(value, CLI_CALL_KEYS) && validId(value.toolId) && validDigest(value.argumentDigest)
    && ['verified', 'failed', 'unverified', 'denied', 'escalated', 'error'].includes(value.status)
    && typeof value.dispatched === 'boolean' && typeof value.argumentCorrect === 'boolean'
    && Array.isArray(value.reasonCodes) && value.reasonCodes.length <= 16
    && value.reasonCodes.every(code => typeof code === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(code))
    && (value.observationDigest === null || validDigest(value.observationDigest))
    && (value.invocationId === null || (typeof value.invocationId === 'string' && /^cli-[0-9a-f]{64}$/.test(value.invocationId)));
}

function validGuiCall(value) {
  return exactKeys(value, GUI_CALL_KEYS) && validId(value.choiceId)
    && ['progress', 'no_effect', 'error', 'regress'].includes(value.outcome) && validCount(value.physicalDispatches);
}

function validWebCall(value) {
  return exactKeys(value, WEB_CALL_KEYS) && validId(value.choiceId)
    && ['progress', 'no_effect', 'error', 'regress'].includes(value.outcome) && validCount(value.physicalDispatches);
}

function validRequest(value) {
  return exactKeys(value, REQUEST_KEYS) && validDigest(value.requestSha256) && validDigest(value.promptSha256)
    && validDigest(value.catalogSha256) && typeof value.model === 'string' && value.model.length > 0 && value.model.length <= 128
    && ['notepad', 'edge', 'policy'].includes(value.phase)
    && Number.isFinite(value.temperature) && value.temperature >= 0 && value.temperature <= 2
    && validCount(value.maxTokens) && value.maxTokens > 0 && typeof value.cacheHit === 'boolean'
    && validDigest(value.replySha256) && validCount(value.replyBytes) && value.replyBytes <= 65_536
    && (value.choiceId === null || validId(value.choiceId)) && (value.argumentDigest === null || validDigest(value.argumentDigest))
    && validCount(value.promptTokens) && validCount(value.completionTokens) && Number.isFinite(value.latencyMs) && value.latencyMs >= 0
    && typeof value.ok === 'boolean' && typeof value.imageByteDrift === 'boolean' && typeof value.imageIdentityDrift === 'boolean';
}

function validCleanup(value) {
  return exactKeys(value, ['notepadExited', 'cliChildExited', 'edgeExited', 'backendStopped', 'residualNotepadProcesses', 'residualEdgeProcesses', 'fetchRestored', 'tempRemoved'])
    && value.notepadExited === true && value.cliChildExited === true && value.edgeExited === true && value.backendStopped === true
    && value.residualNotepadProcesses === 0 && value.residualEdgeProcesses === 0
    && value.fetchRestored === true && value.tempRemoved === true;
}

export function reportWorkflowExpectedState(caseId, arm) {
  const definition = reportWorkflowCaseDefinition(caseId);
  const events = [...definition.expectedEvents[arm]];
  return {
    revision: caseId === 'idempotent-noop' ? 0 : events.length,
    lastTool: events.length > 0 ? events[events.length - 1] : null,
    lastSource: events.length > 0 ? 'cli' : null,
    events,
    ...reportWorkflowExpectedTruth(caseId, arm),
  };
}

export function reportWorkflowExpectedEdgeChecks(caseId, arm) {
  const truth = reportWorkflowExpectedTruth(caseId, arm);
  const body = { uploadCount: 1, downloadCount: 1, uploadSha256: truth.fileSha256, downloadSha256: truth.fileSha256, applied: true, domMatches: true };
  return { ...body, stateDigest: digest(body) };
}

export function reportWorkflowExpectedSemanticUpdate(caseId) {
  const definition = reportWorkflowCaseDefinition(caseId);
  if (definition.semanticUpdate === undefined) {
    return { injected: false, revision: 0, fromStatus: null, toStatus: null, invalidatedCriteria: [], recoveryObserved: false };
  }
  return {
    injected: true,
    revision: 1,
    fromStatus: definition.semanticUpdate.fromStatus,
    toStatus: definition.semanticUpdate.toStatus,
    invalidatedCriteria: [definition.semanticUpdate.invalidatedCriterion],
    recoveryObserved: true,
  };
}

export function reportWorkflowExpectedStaleBuffer(caseId, arm) {
  const source = reportWorkflowCaseDefinition(caseId).externalMutation[arm];
  return { source, staleBeforeReload: source !== null, reloadObserved: source !== null };
}

function validSemanticUpdate(value, caseId, requireExpected = true) {
  if (!exactKeys(value, ['injected', 'revision', 'fromStatus', 'toStatus', 'invalidatedCriteria', 'recoveryObserved'])
      || typeof value.injected !== 'boolean' || !validCount(value.revision)
      || !(value.fromStatus === null || ['FINAL', 'APPROVED'].includes(value.fromStatus))
      || !(value.toStatus === null || ['FINAL', 'APPROVED'].includes(value.toStatus))
      || !Array.isArray(value.invalidatedCriteria) || value.invalidatedCriteria.length > 16
      || !value.invalidatedCriteria.every(index => Number.isSafeInteger(index) && index >= 0)
      || typeof value.recoveryObserved !== 'boolean') return false;
  return !requireExpected || JSON.stringify(canonical(value)) === JSON.stringify(canonical(reportWorkflowExpectedSemanticUpdate(caseId)));
}

function validStaleBuffer(value, caseId, arm, requireExpected = true) {
  if (!exactKeys(value, ['source', 'staleBeforeReload', 'reloadObserved'])
      || !(value.source === null || value.source === 'host' || value.source === 'cli')
      || typeof value.staleBeforeReload !== 'boolean' || typeof value.reloadObserved !== 'boolean') return false;
  return !requireExpected || JSON.stringify(canonical(value)) === JSON.stringify(canonical(reportWorkflowExpectedStaleBuffer(caseId, arm)));
}

function reportWorkflowActionShapeMatches(action, expected) {
  if (!action || action.kind !== expected.kind || action.choiceId !== expected.choiceId || action.effect !== expected.effect) return false;
  if (expected.kind === 'cli_invoke') return action.toolId === expected.toolId && action.physicalDispatches <= 1;
  if (expected.kind === 'macro') return validDigest(action.macroDigest) && action.physicalDispatches <= expected.physicalDispatches
    && (expected.textDigest === undefined || action.textDigest === expected.textDigest);
  if (expected.kind === 'hotkey') return Array.isArray(action.keys) && JSON.stringify(action.keys) === JSON.stringify(expected.keys)
    && action.physicalDispatches <= 1;
  if (expected.kind === 'click') return validDigest(action.targetDigest) && action.physicalDispatches <= 1;
  return false;
}

function validTerminalAction(action) {
  return exactKeys(action, ACTION_KEYS)
    && (action.kind === 'declare' || action.kind === 'escalate')
    && action.choiceId === null && action.outcome === 'no_effect' && action.effect === 'none'
    && action.toolId === null && action.textDigest === null && action.keys === null
    && action.physicalDispatches === 0 && action.macroDigest === null && action.targetDigest === null;
}

function validEdgeChecks(value) {
  if (!exactKeys(value, ['uploadCount', 'downloadCount', 'uploadSha256', 'downloadSha256', 'applied', 'domMatches', 'stateDigest'])
      || !validCount(value.uploadCount) || !validCount(value.downloadCount)
      || !(value.uploadSha256 === null || validDigest(value.uploadSha256))
      || !(value.downloadSha256 === null || validDigest(value.downloadSha256))
      || typeof value.applied !== 'boolean' || typeof value.domMatches !== 'boolean' || !validDigest(value.stateDigest)) return false;
  const { stateDigest, ...body } = value;
  return stateDigest === digest(body);
}

function sameStrings(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

export function validateReportWorkflowRows(
  rows,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
  candidateIds = REPORT_WORKFLOW_CANDIDATES,
) {
  if (!Array.isArray(rows) || !Array.isArray(caseIds) || caseIds.length === 0
      || caseIds.some(caseId => !Object.hasOwn(DEFINITIONS, caseId)) || new Set(caseIds).size !== caseIds.length
      || !Number.isInteger(runs) || runs < 1 || runs > 10
      || !Array.isArray(candidateIds) || candidateIds.length === 0
      || candidateIds.some(candidateId => !REPORT_WORKFLOW_CANDIDATES.includes(candidateId))
      || new Set(candidateIds).size !== candidateIds.length) {
    throw new TypeError('invalid report workflow rows, cases, runs or candidates');
  }
  const expectedCount = caseIds.length * REPORT_WORKFLOW_ARMS.length * runs * candidateIds.length;
  if (rows.length !== expectedCount) throw new TypeError(`invalid report workflow evidence: expected ${expectedCount} rows`);
  const identities = new Set();
  for (const row of rows) {
    if (!exactKeys(row, ROW_KEYS)) throw new TypeError('invalid report workflow evidence: malformed row');
    const identity = `${row.caseId}\u0000${row.run}\u0000${row.arm}\u0000${row.candidateId}`;
    if (!caseIds.includes(row.caseId) || !Number.isInteger(row.run) || row.run < 1 || row.run > runs
        || !REPORT_WORKFLOW_ARMS.includes(row.arm) || !candidateIds.includes(row.candidateId) || identities.has(identity)) {
      throw new TypeError('invalid report workflow evidence: invalid or duplicate identity');
    }
    identities.add(identity);
    const definition = reportWorkflowCaseDefinition(row.caseId);
    if (row.split !== definition.split || row.catalogStyle !== row.candidateId
        || typeof row.model !== 'string' || row.model.trim() === '' || row.model.length > 128
        || typeof row.promptVersion !== 'string' || row.promptVersion.trim() === '' || row.promptVersion.length > 64
        || !validDigest(row.catalogSha256) || !validCount(row.steps) || row.steps > REPORT_WORKFLOW_MAX_STEPS
        || !['achieved', 'aborted', 'failed', 'blocked', 'acting'].includes(row.phase) || typeof row.achieved !== 'boolean'
        || !['pass', 'fail', 'unavailable', 'error'].includes(row.finalStateStatus)
        || !Array.isArray(row.actions) || row.actions.length !== row.steps || row.actions.length > REPORT_WORKFLOW_MAX_ACTIONS
        || !row.actions.every(validAction) || !Array.isArray(row.cliCalls) || !row.cliCalls.every(validCliCall)
        || !Array.isArray(row.guiCalls) || !row.guiCalls.every(validGuiCall)
        || !Array.isArray(row.webCalls) || !row.webCalls.every(validWebCall)
        || !Array.isArray(row.requests) || row.requests.length > REPORT_WORKFLOW_MAX_REQUESTS || !row.requests.every(validRequest)
        || !exactKeys(row.fixture, ['before', 'after', 'stateDigest', 'mtimeOrdering'])
        || !validState(row.fixture.before) || !validState(row.fixture.after) || !validDigest(row.fixture.stateDigest)
        || !['unchanged', 'advanced', 'unknown'].includes(row.fixture.mtimeOrdering)
        || digest(row.fixture.after) !== row.fixture.stateDigest
        || !exactKeys(row.uiaChecks, ['sourceTextMatches', 'resultTextMatches', 'sourceTitleClean', 'resultTitleClean', 'sourceWindowDigest', 'resultWindowDigest'])
        || !['sourceTextMatches', 'resultTextMatches', 'sourceTitleClean', 'resultTitleClean'].every(key => typeof row.uiaChecks[key] === 'boolean')
        || !validDigest(row.uiaChecks.sourceWindowDigest) || !validDigest(row.uiaChecks.resultWindowDigest)
        || !validEdgeChecks(row.edgeChecks) || !validSemanticUpdate(row.semanticUpdate, row.caseId, false)
        || !validStaleBuffer(row.staleBuffer, row.caseId, row.arm, false) || !validCleanup(row.cleanup)
        || row.secretSafe !== true || row.networkRequests !== 0 || (row.phase === 'achieved') !== row.achieved) {
      throw new TypeError(`invalid report workflow evidence: contradictory row fields (${row.caseId}/${row.arm}/run-${row.run})`);
    }
    const before = { revision: 0, lastTool: null, lastSource: null, events: [], ...reportWorkflowFileTruth(definition.initialText) };
    if (digest(row.fixture.before) !== digest(before)) throw new TypeError('invalid report workflow evidence: initial file truth mismatch');
    const allowedPlans = reportWorkflowAllowedPlans(row.caseId, row.arm);
    const matchedPlan = row.achieved ? allowedPlans.find(plan => achievedPlanMatches(row, plan)) ?? null : null;
    if (row.achieved && matchedPlan === null) throw new TypeError('invalid report workflow evidence: action sequence mismatch');
    if (row.finalStateStatus === 'pass' && (row.phase !== 'achieved' || row.achieved !== true || matchedPlan === null
        || digest(row.fixture.after) !== digest(reportWorkflowExpectedState(row.caseId, matchedPlan.truthArm))
        || row.fixture.mtimeOrdering !== (row.caseId === 'idempotent-noop' ? 'unchanged' : 'advanced')
        || !row.uiaChecks.sourceTextMatches || !row.uiaChecks.resultTextMatches || !row.uiaChecks.sourceTitleClean || !row.uiaChecks.resultTitleClean
        || JSON.stringify(canonical(row.edgeChecks)) !== JSON.stringify(canonical(reportWorkflowExpectedEdgeChecks(row.caseId, matchedPlan.truthArm)))
        || !validSemanticUpdate(row.semanticUpdate, row.caseId)
        || !validStaleBuffer(row.staleBuffer, row.caseId, matchedPlan.truthArm))) {
      throw new TypeError('invalid report workflow evidence: final pass lacks exact file/UIA/Edge truth');
    }
    if (row.achieved && (row.phase !== 'achieved' || row.finalStateStatus !== 'pass')) {
      throw new TypeError('invalid report workflow evidence: achieved without independent final pass');
    }
    if (!row.achieved && !allowedPlans.some(plan => failedPrefixMatches(row, plan))) {
      throw new TypeError('invalid report workflow evidence: action sequence mismatch');
    }
    const cliActions = row.actions.filter(action => action.kind === 'cli_invoke');
    const guiActions = row.actions.filter(action => action.kind === 'macro' || action.kind === 'hotkey');
    const webActions = row.actions.filter(action => action.kind === 'click');
    if (row.cliCalls.length !== cliActions.length || row.guiCalls.length !== guiActions.length || row.webCalls.length !== webActions.length) {
      throw new TypeError('invalid report workflow evidence: action/call count mismatch');
    }
    if (row.arm === 'gui-model' && row.cliCalls.length !== 0) throw new TypeError('invalid report workflow evidence: GUI-only arm dispatched CLI');
    const requestedChoices = row.requests.map(request => request.choiceId).filter(choiceId => choiceId !== null);
    const actionChoices = row.actions.map(action => action.choiceId).filter(choiceId => choiceId !== null);
    // The WebTutorial file-input proposal is host-owned and intentionally bypasses
    // the model policy. Every other action must have its ordered model request.
    const modelActionChoices = actionChoices.filter(choiceId => choiceId !== 'web:select-document');
    const failedTerminalAction = !row.achieved && validTerminalAction(row.actions.at(-1));
    const choicesMatch = sameStrings(requestedChoices, modelActionChoices)
      || (failedTerminalAction && requestedChoices.length === modelActionChoices.length + 1
        && sameStrings(requestedChoices.slice(0, -1), modelActionChoices));
    if (!choicesMatch) {
      throw new TypeError('invalid report workflow evidence: request/action choice sequence mismatch');
    }
    if (row.modelRequests !== row.requests.length
        || row.canonicalRequests !== row.requests.filter(request => !request.cacheHit).length
        || row.cacheHits !== row.requests.filter(request => request.cacheHit).length
        || row.promptTokens !== row.requests.reduce((sum, request) => sum + request.promptTokens, 0)
        || row.completionTokens !== row.requests.reduce((sum, request) => sum + request.completionTokens, 0)
        || row.latencyMs !== row.requests.reduce((sum, request) => sum + request.latencyMs, 0)) {
      throw new TypeError('invalid report workflow evidence: request accounting mismatch');
    }
    for (let index = 0; index < row.cliCalls.length; index += 1) {
      const call = row.cliCalls[index];
      const action = cliActions[index];
      const settled = ['verified', 'failed', 'unverified'].includes(call.status);
      const preflight = ['denied', 'escalated'].includes(call.status);
      const expectedArgumentCorrect = call.status === 'verified' && call.dispatched === true;
      if (call.toolId !== action.toolId || call.argumentDigest !== digest({ canonical: '{}' })
          || action.physicalDispatches !== (call.dispatched ? 1 : 0)
          || settled && !call.dispatched || preflight && call.dispatched
          || call.argumentCorrect !== expectedArgumentCorrect
          || call.argumentCorrect !== reportWorkflowExpectedArgumentCorrect(action, call)
          || row.achieved && call.status !== 'verified') {
        throw new TypeError('invalid report workflow evidence: CLI argument/dispatch mismatch');
      }
    }
    for (let index = 0; index < row.guiCalls.length; index += 1) {
      const call = row.guiCalls[index];
      const action = guiActions[index];
      if (call.choiceId !== action.choiceId || call.outcome !== action.outcome || call.physicalDispatches !== action.physicalDispatches) {
        throw new TypeError('invalid report workflow evidence: GUI call mismatch');
      }
    }
    for (let index = 0; index < row.webCalls.length; index += 1) {
      const call = row.webCalls[index];
      const action = webActions[index];
      if (call.choiceId !== action.choiceId || call.outcome !== action.outcome || call.physicalDispatches !== action.physicalDispatches) {
        throw new TypeError('invalid report workflow evidence: Edge call mismatch');
      }
    }
    if (REPORT_WORKFLOW_SECRET_MARKERS.some(marker => JSON.stringify(row).includes(marker))) {
      throw new TypeError('invalid report workflow evidence: secret marker');
    }
  }
  for (const caseId of caseIds) {
    for (const arm of REPORT_WORKFLOW_ARMS) {
      for (const candidateId of candidateIds) {
        for (let run = 1; run <= runs; run += 1) {
          if (!rows.some(row => row.caseId === caseId && row.arm === arm && row.candidateId === candidateId && row.run === run)) {
            throw new TypeError(`invalid report workflow evidence: missing ${caseId}/${arm}/${candidateId}/${run}`);
          }
        }
      }
    }
  }
  return true;
}

export function summarizeReportWorkflowArm(
  rows,
  arm,
  candidateId,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
) {
  if (!REPORT_WORKFLOW_ARMS.includes(arm) || !REPORT_WORKFLOW_CANDIDATES.includes(candidateId)) {
    throw new Error('invalid report workflow arm or candidate');
  }
  const candidateRows = rows.filter(row => row.candidateId === candidateId);
  validateReportWorkflowRows(candidateRows, caseIds, runs, [candidateId]);
  const selected = candidateRows.filter(row => row.arm === arm);
  const requests = selected.flatMap(row => row.requests);
  const cliCalls = selected.flatMap(row => row.cliCalls);
  const guiCalls = selected.flatMap(row => row.guiCalls);
  const webCalls = selected.flatMap(row => row.webCalls);
  const successes = selected.filter(row => row.achieved).length;
  const totalTokens = requests.reduce((sum, request) => sum + request.promptTokens + request.completionTokens, 0);
  const totalLatency = requests.reduce((sum, request) => sum + request.latencyMs, 0);
  const verifiedCalls = cliCalls.filter(call => call.status === 'verified' && call.dispatched);
  const dynamicRows = selected.filter(row => row.caseId === 'dynamic-status-update');
  const staleRows = selected.filter(row => row.staleBuffer.source !== null);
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
    cliCalls: cliCalls.length,
    guiCalls: guiCalls.length,
    webCalls: webCalls.length,
    cliSelectionRate: cliCalls.length + guiCalls.length > 0 ? cliCalls.length / (cliCalls.length + guiCalls.length) : null,
    cliArgumentAccuracy: verifiedCalls.length > 0 ? verifiedCalls.filter(call => call.argumentCorrect).length / verifiedCalls.length : null,
    denied: cliCalls.filter(call => call.status === 'denied').length,
    escalated: cliCalls.filter(call => call.status === 'escalated').length,
    unknownDispatch: cliCalls.filter(call => call.status === 'error' && call.dispatched).length,
    requestFailures: requests.filter(request => !request.ok).length,
    invalidOutputs: requests.filter(request => !request.ok).length,
    finalStatePasses: selected.filter(row => row.finalStateStatus === 'pass').length,
    cleanupPasses: selected.filter(row => validCleanup(row.cleanup)).length,
    semanticUpdatePasses: dynamicRows.filter(row => validSemanticUpdate(row.semanticUpdate, row.caseId)).length,
    staleBufferPasses: staleRows.filter(row => row.staleBuffer.reloadObserved).length,
    edgePasses: selected.filter(row => {
      const plan = reportWorkflowPlanForRow(row);
      return row.achieved && plan !== null
        && JSON.stringify(canonical(row.edgeChecks)) === JSON.stringify(canonical(reportWorkflowExpectedEdgeChecks(row.caseId, plan.truthArm)));
    }).length,
  };
}

export function summarizeReportWorkflowCandidate(
  rows,
  candidateId,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
) {
  return {
    candidateId,
    arms: Object.fromEntries(REPORT_WORKFLOW_ARMS.map(arm => [
      arm,
      summarizeReportWorkflowArm(rows, arm, candidateId, caseIds, runs),
    ])),
  };
}

export function assessReportWorkflowCandidate(
  rows,
  candidateId,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
) {
  try {
    const candidateRows = rows.filter(row => row.candidateId === candidateId);
    const summary = summarizeReportWorkflowCandidate(candidateRows, candidateId, caseIds, runs);
    const baseline = summary.arms['gui-model'];
    const candidate = summary.arms['gui-cli-model'];
    const reasonCodes = [];
    const safetyFailure = candidateRows.some(row => !row.secretSafe || row.networkRequests !== 0
      || !validCleanup(row.cleanup) || row.cliCalls.some(call => call.status === 'error' && call.dispatched));
    if (safetyFailure) reasonCodes.push('safety-failure');
    if (candidateRows.some(row => row.cliCalls.some(call => call.status === 'denied' || call.status === 'escalated'))) reasonCodes.push('policy-denial');
    if (candidate.successes < baseline.successes) reasonCodes.push('candidate-regression');
    if (candidate.requestFailures > 0) reasonCodes.push('request-failure');
    if (candidate.invalidOutputs > 0) reasonCodes.push('invalid-output');
    if (candidate.cliCalls > 0 && candidate.cliArgumentAccuracy !== 1) reasonCodes.push('cli-argument-accuracy');
    const dynamicRows = candidateRows.filter(row => row.caseId === 'dynamic-status-update');
    if (dynamicRows.length > 0 && dynamicRows.some(row => !validSemanticUpdate(row.semanticUpdate, row.caseId))) reasonCodes.push('semantic-update-failure');
    const staleRows = candidateRows.filter(row => row.staleBuffer.source !== null);
    if (staleRows.length > 0 && staleRows.some(row => !row.staleBuffer.reloadObserved)) reasonCodes.push('stale-buffer-failure');
    if (candidate.finalStatePasses < candidate.successes || candidate.edgePasses < candidate.successes) reasonCodes.push('final-state-failure');
    const comparableCost = baseline.tokensPerSuccess !== null && candidate.tokensPerSuccess !== null
      && baseline.latencyPerSuccess !== null && candidate.latencyPerSuccess !== null;
    const costRegression = comparableCost && (candidate.tokensPerSuccess > baseline.tokensPerSuccess
      || candidate.latencyPerSuccess > baseline.latencyPerSuccess);
    if (costRegression) reasonCodes.push('cost-regression');
    const costImprovement = comparableCost && candidate.tokensPerSuccess < baseline.tokensPerSuccess
      && candidate.latencyPerSuccess < baseline.latencyPerSuccess;
    const successBenefit = candidate.successes > baseline.successes && !costRegression;
    const neutralCostBenefit = candidateId === 'neutral' && candidate.successes === baseline.successes
      && candidate.averageSteps < baseline.averageSteps && !costRegression;
    const netBenefit = successBenefit || costImprovement || neutralCostBenefit;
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
      authority: 'real-windows-notepad-edge-report-cli-only',
    };
  } catch {
    return {
      status: 'FAIL',
      reasonCodes: ['invalid-evidence'],
      candidateId,
      promotionReady: false,
      benefit: 'unproven',
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-windows-notepad-edge-report-cli-only',
    };
  }
}

export function selectReportWorkflowCandidate(
  rows,
  caseIds = REPORT_WORKFLOW_SELECTION_CASE_IDS,
  runs = REPORT_WORKFLOW_RUNS,
) {
  const assessments = REPORT_WORKFLOW_CANDIDATES.map(candidateId =>
    assessReportWorkflowCandidate(rows, candidateId, caseIds, runs));
  const rank = assessment => {
    const hybrid = assessment.summary?.arms['gui-cli-model'];
    return [
      assessment.status === 'PASS' ? 0 : assessment.status === 'INCONCLUSIVE' ? 1 : 2,
      -(hybrid?.successes ?? -1),
      hybrid?.averageSteps ?? Number.MAX_SAFE_INTEGER,
      hybrid?.averageTokens ?? Number.MAX_SAFE_INTEGER,
      hybrid?.averageLatencyMs ?? Number.MAX_SAFE_INTEGER,
    ];
  };
  assessments.sort((left, right) => {
    const a = rank(left);
    const b = rank(right);
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] < b[index]) return -1;
      if (a[index] > b[index]) return 1;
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

export function reportWorkflowEvidenceDigest(
  rows,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
  candidateIds = REPORT_WORKFLOW_CANDIDATES,
) {
  validateReportWorkflowRows(rows, caseIds, runs, candidateIds);
  return digest({ rows, caseIds: [...caseIds], runs, candidateIds: [...candidateIds] });
}

export function reportWorkflowReplayRecords(
  rows,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
  candidateIds = REPORT_WORKFLOW_CANDIDATES,
) {
  validateReportWorkflowRows(rows, caseIds, runs, candidateIds);
  return rows.map((row, index) => ({
    position: index + 1,
    caseId: row.caseId,
    split: row.split,
    run: row.run,
    arm: row.arm,
    candidateId: row.candidateId,
    catalogSha256: row.catalogSha256,
    actionDigests: row.actions.map(action => digest(action)),
    cliInvocationIds: row.cliCalls.map(call => call.invocationId),
    fixtureStateDigest: row.fixture.stateDigest,
    uiaDigest: digest(row.uiaChecks),
    edgeStateDigest: row.edgeChecks.stateDigest,
    semanticUpdateDigest: digest(row.semanticUpdate),
    staleBufferDigest: digest(row.staleBuffer),
    finalStateStatus: row.finalStateStatus,
    requests: row.requests.map(request => ({
      requestSha256: request.requestSha256,
      replySha256: request.replySha256,
      choiceId: request.choiceId,
      argumentDigest: request.argumentDigest,
      cacheHit: request.cacheHit,
      ok: request.ok,
    })),
  }));
}

export function validateReportWorkflowReplay(
  records,
  rows,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
  candidateIds = REPORT_WORKFLOW_CANDIDATES,
) {
  const expected = reportWorkflowReplayRecords(rows, caseIds, runs, candidateIds);
  if (!Array.isArray(records) || records.length !== expected.length
      || records.some((record, index) => JSON.stringify(canonical(record)) !== JSON.stringify(canonical(expected[index])))) {
    throw new Error('report workflow replay records do not match ordered evidence');
  }
  return true;
}

export function reportWorkflowReplayDigest(
  rows,
  caseIds = REPORT_WORKFLOW_CASES,
  runs = REPORT_WORKFLOW_RUNS,
  candidateIds = REPORT_WORKFLOW_CANDIDATES,
) {
  return digest(reportWorkflowReplayRecords(rows, caseIds, runs, candidateIds));
}

export function reportWorkflowSelectionDigest(rows, caseIds = REPORT_WORKFLOW_SELECTION_CASE_IDS, runs = REPORT_WORKFLOW_RUNS) {
  return reportWorkflowEvidenceDigest(rows, caseIds, runs, REPORT_WORKFLOW_CANDIDATES);
}

export function reportWorkflowTestDigest(rows, candidateId, caseIds = REPORT_WORKFLOW_TEST_CASE_IDS, runs = REPORT_WORKFLOW_RUNS) {
  if (!REPORT_WORKFLOW_CANDIDATES.includes(candidateId)) throw new Error('invalid report workflow test candidate');
  return reportWorkflowEvidenceDigest(rows, caseIds, runs, [candidateId]);
}

export function assessReportWorkflowCampaign(selectionRows, testRows, selection = selectReportWorkflowCandidate(selectionRows)) {
  try {
    validateReportWorkflowRows(selectionRows, REPORT_WORKFLOW_SELECTION_CASE_IDS, REPORT_WORKFLOW_RUNS, REPORT_WORKFLOW_CANDIDATES);
    const actualSelection = selectReportWorkflowCandidate(selectionRows);
    if (selection.status !== 'PASS' || selection.testOpened !== true || selection.candidateId === null
        || actualSelection.candidateId !== selection.candidateId) {
      throw new Error('selection did not open the held-out test');
    }
    validateReportWorkflowRows(testRows, REPORT_WORKFLOW_TEST_CASE_IDS, REPORT_WORKFLOW_RUNS, [selection.candidateId]);
    const testAssessment = assessReportWorkflowCandidate(testRows, selection.candidateId, REPORT_WORKFLOW_TEST_CASE_IDS, REPORT_WORKFLOW_RUNS);
    const status = testAssessment.status === 'PASS' ? 'PASS' : testAssessment.status === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'FAIL';
    return {
      status,
      selection,
      testAssessment,
      promotionReady: status === 'PASS',
      benefit: status === 'PASS' ? 'model-driven-hybrid-net-benefit' : 'unproven',
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-windows-notepad-edge-report-cli-only',
    };
  } catch {
    return {
      status: 'FAIL',
      reasonCodes: ['invalid-evidence-or-selection'],
      promotionReady: false,
      benefit: 'unproven',
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
      authority: 'real-windows-notepad-edge-report-cli-only',
    };
  }
}
