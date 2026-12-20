import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  REPORT_WORKFLOW_CANDIDATES,
  REPORT_WORKFLOW_SELECTION_CASE_IDS,
  REPORT_WORKFLOW_TEST_CASE_IDS,
  reportWorkflowCaseDefinition,
  reportWorkflowExpectedActions,
  reportWorkflowExpectedEdgeChecks,
  reportWorkflowExpectedSemanticUpdate,
  reportWorkflowExpectedStaleBuffer,
  reportWorkflowExpectedState,
  reportWorkflowExpectedTruth,
  reportWorkflowFileTruth,
  reportWorkflowReplayRecords,
  type ReportWorkflowAction,
  type ReportWorkflowArm,
  type ReportWorkflowCandidateId,
  type ReportWorkflowEvidenceRow,
  type ReportWorkflowRequest,
} from '../bench/reportWorkflowBenchmarkCore.mjs';
import {
  assessSaved,
  assessSmokeSaved,
  choicesFor,
  edgeChoicesFor,
  parseArgs,
} from '../bench/probe-report-workflow-windows-ab.mjs';

const emptyArgumentDigest = digest({ canonical: '{}' });

function request(index: number, choiceId: string, phase: 'notepad' | 'edge', candidateId: ReportWorkflowCandidateId, arm: ReportWorkflowArm): ReportWorkflowRequest {
  const hybrid = arm === 'gui-cli-model';
  return {
    requestSha256: sha(`request-${candidateId}-${arm}-${index}`),
    promptSha256: sha(`prompt-${candidateId}-${arm}-${index}`),
    catalogSha256: sha(`catalog-${candidateId}-${arm}-${index}`),
    model: 'fake-model',
    phase,
    temperature: 0,
    maxTokens: 1024,
    cacheHit: false,
    replySha256: sha(`reply-${candidateId}-${arm}-${index}`),
    replyBytes: 100,
    choiceId,
    argumentDigest: phase === 'notepad' && choiceId.startsWith('cli:') ? emptyArgumentDigest : null,
    promptTokens: hybrid ? (candidateId === 'cost-aware' ? 60 : candidateId === 'verification-aware' ? 80 : 100) : 160,
    completionTokens: hybrid ? 8 : 16,
    latencyMs: hybrid ? (candidateId === 'cost-aware' ? 8 : 12) : 24,
    ok: true,
    imageByteDrift: false,
    imageIdentityDrift: false,
  };
}

function row(caseId: string, arm: ReportWorkflowArm, run: number, candidateId: ReportWorkflowCandidateId): ReportWorkflowEvidenceRow {
  const definition = reportWorkflowCaseDefinition(caseId);
  const actions: ReportWorkflowAction[] = reportWorkflowExpectedActions(caseId, arm).map((item, index) => ({
    kind: item.kind,
    choiceId: item.choiceId,
    outcome: 'progress',
    effect: item.effect,
    toolId: item.toolId ?? null,
    textDigest: item.textDigest ?? null,
    keys: item.keys === undefined ? null : [...item.keys],
    physicalDispatches: item.physicalDispatches ?? 1,
    macroDigest: item.kind === 'macro' ? sha(`macro-${caseId}-${arm}-${run}-${index}`) : null,
    targetDigest: item.kind === 'click' ? sha(`target-${caseId}-${arm}-${run}-${index}`) : null,
  }));
  const requests = actions
    .filter(action => action.choiceId !== 'web:select-document')
    .map((action, index) => request(index, action.choiceId!, action.kind === 'click' ? 'edge' : 'notepad', candidateId, arm));
  const cliActions = actions.filter(action => action.kind === 'cli_invoke');
  const guiActions = actions.filter(action => action.kind === 'macro' || action.kind === 'hotkey');
  const webActions = actions.filter(action => action.kind === 'click');
  const after = reportWorkflowExpectedState(caseId, arm);
  return {
    caseId,
    split: definition.split,
    run,
    arm,
    candidateId,
    model: 'fake-model',
    promptVersion: 'hybrid-v3',
    catalogStyle: candidateId,
    catalogSha256: sha(`catalog-${caseId}-${arm}-${candidateId}-${run}`),
    steps: actions.length,
    phase: 'achieved',
    achieved: true,
    finalStateStatus: 'pass',
    actions,
    cliCalls: cliActions.map((action, index) => ({
      toolId: action.toolId!,
      argumentDigest: emptyArgumentDigest,
      status: 'verified',
      dispatched: true,
      argumentCorrect: true,
      reasonCodes: ['verified'],
      observationDigest: sha(`observation-${caseId}-${arm}-${run}-${index}`),
      invocationId: `cli-${sha(`invocation-${caseId}-${arm}-${run}-${index}`)}`,
    })),
    guiCalls: guiActions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome, physicalDispatches: action.physicalDispatches })),
    webCalls: webActions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome, physicalDispatches: action.physicalDispatches })),
    modelRequests: requests.length,
    canonicalRequests: requests.length,
    cacheHits: 0,
    promptTokens: requests.reduce((sum, item) => sum + item.promptTokens, 0),
    completionTokens: requests.reduce((sum, item) => sum + item.completionTokens, 0),
    latencyMs: requests.reduce((sum, item) => sum + item.latencyMs, 0),
    requests,
    fixture: {
      before: { revision: 0, lastTool: null, lastSource: null, events: [], ...reportWorkflowFileTruth(definition.initialText) },
      after,
      stateDigest: digest(after),
      mtimeOrdering: caseId === 'idempotent-noop' ? 'unchanged' : 'advanced',
    },
    uiaChecks: {
      sourceTextMatches: true,
      resultTextMatches: true,
      sourceTitleClean: true,
      resultTitleClean: true,
      sourceWindowDigest: sha(`source-window-${caseId}-${arm}-${run}`),
      resultWindowDigest: sha(`result-window-${caseId}-${arm}-${run}`),
    },
    edgeChecks: reportWorkflowExpectedEdgeChecks(caseId, arm),
    semanticUpdate: reportWorkflowExpectedSemanticUpdate(caseId),
    staleBuffer: reportWorkflowExpectedStaleBuffer(caseId, arm),
    cleanup: {
      notepadExited: true,
      cliChildExited: true,
      edgeExited: true,
      backendStopped: true,
      residualNotepadProcesses: 0,
      residualEdgeProcesses: 0,
      fetchRestored: true,
      tempRemoved: true,
    },
    secretSafe: true,
    networkRequests: 0,
  };
}

function rows(caseIds: readonly string[], candidateIds: readonly ReportWorkflowCandidateId[], runs = 3): ReportWorkflowEvidenceRow[] {
  const output: ReportWorkflowEvidenceRow[] = [];
  for (const caseId of caseIds) {
    for (let run = 1; run <= runs; run += 1) {
      for (const arm of ['gui-model', 'gui-cli-model'] as const) {
        for (const candidateId of candidateIds) output.push(row(caseId, arm, run, candidateId));
      }
    }
  }
  return output;
}

test('report workflow probe arguments and stage catalogs are bounded and host-owned', () => {
  assert.deepEqual(parseArgs(['--smoke', '--smoke-case', 'stale-buffer-reload', '--runs', '1']), {
    outDir: parseArgs([]).outDir,
    runs: 1,
    model: 'glm-4v-flash',
    timeoutMs: 60_000,
    smoke: true,
    smokeCaseId: 'stale-buffer-reload',
    replayOnly: false,
    offlineOnly: false,
  });
  assert.throws(() => parseArgs(['--runs', '4']), /runs must be 1\.\.3/);
  assert.throws(() => parseArgs(['--smoke-case', 'unknown']), /known report workflow case/);
  assert.throws(() => parseArgs(['--offline-only', '--replay-only']), /mutually exclusive/);
  const definition = reportWorkflowCaseDefinition('normalize-finalize');
  const first = choicesFor({ definition, arm: 'gui-cli-model', candidateId: 'cost-aware' });
  assert.deepEqual(first.map(choice => choice.id), ['gui:macro:type-report', 'cli:normalize']);
  const normalize = first[1]!;
  assert.equal(normalize.kind, 'cli_invoke');
  assert.equal(normalize.cli?.toolId, 'report.normalize');
  assert.deepEqual(normalize.argumentSchema?.required, []);
  assert.deepEqual(choicesFor({ definition, arm: 'gui-model' }).map(choice => choice.id), ['gui:macro:type-report']);
  const edgeSnapshot = {
    elements: [
      { label: 'DOCUMENT', role: 'input', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } },
      { label: 'APPLY REPORT', role: 'button', bbox: { x0: 5, y0: 6, x1: 7, y1: 8 }, center: { x: 6, y: 7 } },
      { label: 'GET REPORT', role: 'button', bbox: { x0: 9, y0: 10, x1: 11, y1: 12 }, center: { x: 10, y: 11 } },
    ],
  };
  const select = edgeChoicesFor({ snapshot: edgeSnapshot, cursor: 0, candidateId: 'neutral', filePath: 'C:/temp/report.txt' });
  assert.deepEqual(select.map(choice => choice.id), ['web:select-document']);
  assert.deepEqual(select[0]!.fixedPayload, { filePath: 'C:/temp/report.txt' });
  assert.equal(select[0]!.argumentSchema, undefined);
  assert.deepEqual(edgeChoicesFor({ snapshot: edgeSnapshot, cursor: 1, filePath: 'C:/temp/report.txt' }).map(choice => choice.id), ['web:apply-report']);
  assert.deepEqual(edgeChoicesFor({ snapshot: edgeSnapshot, cursor: 2, filePath: 'C:/temp/report.txt' }).map(choice => choice.id), ['web:get-report']);
  assert.deepEqual(edgeChoicesFor({ snapshot: edgeSnapshot, cursor: 3, filePath: 'C:/temp/report.txt' }), []);
});

test('report workflow probe accepts host-owned file selection without a model request', () => {
  const evidence = rows(['normalize-finalize'], ['neutral'], 1);
  for (const item of evidence) {
    const selectIndex = item.actions.findIndex(action => action.choiceId === 'web:select-document');
    assert.ok(selectIndex >= 0);
    assert.equal(item.requests.some(request => request.choiceId === 'web:select-document'), false);
    assert.equal(item.actions[selectIndex]!.physicalDispatches, 0);
  }
  assert.equal(assessSmokeSaved({
    model: 'fake-model', runs: 1, caseId: 'normalize-finalize', rows: evidence,
    requestCount: evidence.reduce((sum, item) => sum + item.requests.length, 0),
    recordedRequestCount: evidence.reduce((sum, item) => sum + item.requests.length, 0),
    remoteFetchAttempts: [],
  }).status, 'PASS');
});

test('report workflow probe smoke and campaign assessors preserve governance and replay binding', () => {
  const smokeRows = rows(['normalize-finalize'], ['neutral'], 1);
  const smokePayload = {
    model: 'fake-model', runs: 1, caseId: 'normalize-finalize', rows: smokeRows,
    requestCount: smokeRows.reduce((sum, item) => sum + item.requests.length, 0),
    recordedRequestCount: smokeRows.reduce((sum, item) => sum + item.requests.length, 0),
    remoteFetchAttempts: [],
  };
  const smoke = assessSmokeSaved(smokePayload);
  assert.equal(smoke.status, 'PASS');
  assert.equal(smoke.promotionReady, false);
  assert.equal(smoke.comparativeBestInWorldEvidence, false);
  assert.equal(smoke.topLevelGoalComplete, false);
  const smokeReplay = { digest: smoke.replayDigest, records: reportWorkflowReplayRecords(smokeRows, ['normalize-finalize'], 1, ['neutral']) };
  assert.equal(assessSmokeSaved(smokePayload, smokeReplay).replayMatches, true);
  const badSmokeReplay = structuredClone(smokeReplay);
  badSmokeReplay.records[0]!.caseId = 'replace-token';
  assert.throws(() => assessSmokeSaved(smokePayload, badSmokeReplay), /replay records/);

  const selectionRows = rows(REPORT_WORKFLOW_SELECTION_CASE_IDS, [...REPORT_WORKFLOW_CANDIDATES] as ReportWorkflowCandidateId[], 3);
  assert.throws(() => assessSaved({ model: 'fake-model', runs: 3, rows: selectionRows }), /expected 12 rows/);
  const sealedRows = structuredClone(selectionRows);
  for (const item of sealedRows.filter(item => item.arm === 'gui-cli-model')) {
    for (const itemRequest of item.requests) itemRequest.promptTokens = 10_000;
    item.promptTokens = item.requests.reduce((sum, itemRequest) => sum + itemRequest.promptTokens, 0);
  }
  const selected = assessSaved({ model: 'fake-model', runs: 3, rows: sealedRows });
  assert.equal(selected.status, 'FAIL');
  assert.equal(selected.testOpened, false);
  const testRows = rows(REPORT_WORKFLOW_TEST_CASE_IDS, ['cost-aware'], 3);
  const allRows = [...selectionRows, ...testRows];
  const campaign = assessSaved({ model: 'fake-model', runs: 3, rows: allRows });
  assert.equal(campaign.status, 'PASS');
  assert.equal(campaign.selectedCandidateId, 'cost-aware');
  assert.equal(campaign.testOpened, true);
  assert.equal(campaign.promotionReady, true);
  assert.equal(campaign.comparativeBestInWorldEvidence, false);
  assert.equal(campaign.topLevelGoalComplete, false);
});
