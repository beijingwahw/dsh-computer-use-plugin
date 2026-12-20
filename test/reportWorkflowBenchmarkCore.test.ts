import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  REPORT_WORKFLOW_ARMS,
  REPORT_WORKFLOW_CANDIDATES,
  REPORT_WORKFLOW_CASES,
  REPORT_WORKFLOW_SECRET_MARKERS,
  REPORT_WORKFLOW_SELECTION_CASE_IDS,
  REPORT_WORKFLOW_TEST_CASE_IDS,
  assessReportWorkflowCampaign,
  assessReportWorkflowCandidate,
  reportWorkflowCaseDefinition,
  reportWorkflowEvidenceDigest,
  reportWorkflowExpectedActions,
  reportWorkflowExpectedEdgeChecks,
  reportWorkflowExpectedSemanticUpdate,
  reportWorkflowExpectedStaleBuffer,
  reportWorkflowExpectedState,
  reportWorkflowExpectedTruth,
  reportWorkflowFileTruth,
  reportWorkflowReplayDigest,
  reportWorkflowReplayRecords,
  reportWorkflowSelectionDigest,
  reportWorkflowTestDigest,
  selectReportWorkflowCandidate,
  summarizeReportWorkflowCandidate,
  validateReportWorkflowReplay,
  validateReportWorkflowRows,
  type ReportWorkflowAction,
  type ReportWorkflowArm,
  type ReportWorkflowCandidateId,
  type ReportWorkflowEvidenceRow,
  type ReportWorkflowRequest,
} from '../bench/reportWorkflowBenchmarkCore.mjs';

const emptyArgumentDigest = digest({ canonical: '{}' });

function request(index: number, choiceId: string, phase: 'notepad' | 'edge' | 'policy', candidateId: ReportWorkflowCandidateId, arm: ReportWorkflowArm): ReportWorkflowRequest {
  const hybrid = arm === 'gui-cli-model';
  const promptTokens = hybrid ? (candidateId === 'cost-aware' ? 60 : candidateId === 'verification-aware' ? 80 : 100) : 160;
  const completionTokens = hybrid ? 8 : 16;
  const latencyMs = hybrid ? (candidateId === 'cost-aware' ? 8 : 12) : 24;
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
    promptTokens,
    completionTokens,
    latencyMs,
    ok: true,
    imageByteDrift: false,
    imageIdentityDrift: false,
  };
}

function row(caseId: string, arm: ReportWorkflowArm, run: number, candidateId: ReportWorkflowCandidateId): ReportWorkflowEvidenceRow {
  const definition = reportWorkflowCaseDefinition(caseId);
  const expectedActions = reportWorkflowExpectedActions(caseId, arm);
  const actions: ReportWorkflowAction[] = expectedActions.map((item, index) => ({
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

function rows(caseIds = REPORT_WORKFLOW_CASES, candidateIds = REPORT_WORKFLOW_CANDIDATES, runs = 3): ReportWorkflowEvidenceRow[] {
  const output: ReportWorkflowEvidenceRow[] = [];
  for (const caseId of caseIds) {
    for (let run = 1; run <= runs; run += 1) {
      for (const arm of REPORT_WORKFLOW_ARMS) {
        for (const candidateId of candidateIds) output.push(row(caseId, arm as ReportWorkflowArm, run, candidateId as ReportWorkflowCandidateId));
      }
    }
  }
  return output;
}

test('report workflow core validates six cases, three candidates and exact file/UIA/Edge truth', () => {
  const evidence = rows();
  assert.equal(evidence.length, 108);
  assert.equal(validateReportWorkflowRows(evidence), true);
  const summary = summarizeReportWorkflowCandidate(evidence, 'cost-aware');
  assert.equal(summary.arms['gui-model'].successes, 18);
  assert.equal(summary.arms['gui-cli-model'].successes, 18);
  assert.equal(summary.arms['gui-cli-model'].cliArgumentAccuracy, 1);
  assert.equal(summary.arms['gui-cli-model'].semanticUpdatePasses, 3);
  assert.equal(summary.arms['gui-cli-model'].staleBufferPasses, 15);
  assert.equal(summary.arms['gui-cli-model'].edgePasses, 18);
  const assessment = assessReportWorkflowCandidate(evidence, 'cost-aware');
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, true);
  assert.equal(assessment.comparativeBestInWorldEvidence, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  assert.equal(reportWorkflowEvidenceDigest(evidence), reportWorkflowEvidenceDigest(rows()));
  assert.equal(reportWorkflowReplayDigest(evidence), reportWorkflowReplayDigest(rows()));
  assert.equal(validateReportWorkflowReplay(reportWorkflowReplayRecords(evidence), evidence), true);
  const noop = evidence.find(item => item.caseId === 'idempotent-noop' && item.arm === 'gui-cli-model')!;
  assert.equal(noop.fixture.before.fileSha256, noop.fixture.after.fileSha256);
  assert.equal(noop.fixture.after.revision, 0);
  assert.deepEqual(noop.fixture.after.events, ['report.noop']);
  assert.equal(noop.fixture.mtimeOrdering, 'unchanged');
  assert.equal(reportWorkflowExpectedTruth('normalize-finalize', 'gui-model').fileBytes, 71);
  assert.equal(reportWorkflowExpectedTruth('normalize-finalize', 'gui-cli-model').fileBytes, 67);
});

test('report workflow selection opens 12 held-out rows only after a passing candidate', () => {
  const selectionRows = rows(REPORT_WORKFLOW_SELECTION_CASE_IDS);
  assert.equal(selectionRows.length, 72);
  const selection = selectReportWorkflowCandidate(selectionRows);
  assert.equal(selection.status, 'PASS');
  assert.equal(selection.testOpened, true);
  assert.equal(selection.candidateId, 'cost-aware');
  assert.equal(selection.assessments.length, 3);
  const testRows = rows(REPORT_WORKFLOW_TEST_CASE_IDS, [selection.candidateId!]);
  assert.equal(testRows.length, 12);
  assert.equal(validateReportWorkflowRows(testRows, REPORT_WORKFLOW_TEST_CASE_IDS, 3, [selection.candidateId!]), true);
  const campaign = assessReportWorkflowCampaign(selectionRows, testRows, selection);
  assert.equal(campaign.status, 'PASS');
  assert.equal(campaign.promotionReady, true);
  assert.equal(campaign.comparativeBestInWorldEvidence, false);
  assert.equal(campaign.topLevelGoalComplete, false);
  assert.equal(reportWorkflowSelectionDigest(selectionRows), reportWorkflowSelectionDigest(rows(REPORT_WORKFLOW_SELECTION_CASE_IDS)));
  assert.equal(reportWorkflowTestDigest(testRows, selection.candidateId!), reportWorkflowTestDigest(rows(REPORT_WORKFLOW_TEST_CASE_IDS, [selection.candidateId!]), selection.candidateId!));
});

test('report workflow core rejects action, final-state, Edge, semantic, stale, cleanup and secret tampering', () => {
  const evidence = rows();
  assert.throws(() => validateReportWorkflowRows(evidence.slice(0, -1)), /expected 108 rows/);
  const sequence = structuredClone(evidence);
  sequence.find(item => item.caseId === 'stale-buffer-reload')!.actions[0]!.physicalDispatches = 2;
  assert.throws(() => validateReportWorkflowRows(sequence), /action sequence mismatch/);
  const fileTruth = structuredClone(evidence);
  fileTruth[0]!.fixture.after.fileSha256 = sha('tampered-file');
  fileTruth[0]!.fixture.stateDigest = digest(fileTruth[0]!.fixture.after);
  assert.throws(() => validateReportWorkflowRows(fileTruth), /final pass lacks exact file\/UIA\/Edge truth/);
  const uia = structuredClone(evidence);
  uia[0]!.uiaChecks.resultTextMatches = false;
  assert.throws(() => validateReportWorkflowRows(uia), /final pass lacks exact file\/UIA\/Edge truth/);
  const edge = structuredClone(evidence);
  edge[0]!.edgeChecks.downloadSha256 = sha('tampered-edge');
  edge[0]!.edgeChecks.stateDigest = digest({
    uploadCount: edge[0]!.edgeChecks.uploadCount,
    downloadCount: edge[0]!.edgeChecks.downloadCount,
    uploadSha256: edge[0]!.edgeChecks.uploadSha256,
    downloadSha256: edge[0]!.edgeChecks.downloadSha256,
    applied: edge[0]!.edgeChecks.applied,
    domMatches: edge[0]!.edgeChecks.domMatches,
  });
  assert.throws(() => validateReportWorkflowRows(edge), /final pass lacks exact file\/UIA\/Edge truth/);
  const semantic = structuredClone(evidence);
  semantic.find(item => item.caseId === 'dynamic-status-update')!.semanticUpdate.invalidatedCriteria = [];
  assert.throws(() => validateReportWorkflowRows(semantic), /final pass lacks exact file\/UIA\/Edge truth/);
  const stale = structuredClone(evidence);
  stale.find(item => item.caseId === 'stale-buffer-reload')!.staleBuffer.reloadObserved = false;
  assert.throws(() => validateReportWorkflowRows(stale), /final pass lacks exact file\/UIA\/Edge truth/);
  const cleanup = structuredClone(evidence);
  cleanup[0]!.cleanup.residualEdgeProcesses = 1 as unknown as 0;
  assert.throws(() => validateReportWorkflowRows(cleanup), /contradictory row fields/);
  const secret = structuredClone(evidence);
  secret[0]!.model = REPORT_WORKFLOW_SECRET_MARKERS[0];
  assert.throws(() => validateReportWorkflowRows(secret), /secret marker/);
  const choices = structuredClone(evidence);
  choices[0]!.requests[0]!.choiceId = 'web:get-report';
  assert.throws(() => validateReportWorkflowRows(choices), /request\/action choice sequence mismatch/);
  assert.equal(assessReportWorkflowCandidate(secret, 'neutral').status, 'FAIL');
});

test('report workflow core preserves failed prefixes and fails promotion on cost regression', () => {
  const evidence = rows();
  const failed = structuredClone(evidence);
  const target = failed.find(item => item.caseId === 'normalize-finalize' && item.arm === 'gui-cli-model' && item.candidateId === 'neutral')!;
  target.actions = target.actions.slice(0, 1);
  target.cliCalls = target.cliCalls.slice(0, 1);
  target.guiCalls = [];
  target.webCalls = [];
  target.requests = target.requests.slice(0, 1);
  target.steps = 1;
  target.phase = 'aborted';
  target.achieved = false;
  target.finalStateStatus = 'fail';
  target.fixture.after = { ...target.fixture.before };
  target.fixture.stateDigest = digest(target.fixture.after);
  target.fixture.mtimeOrdering = 'unknown';
  target.uiaChecks.sourceTextMatches = false;
  target.uiaChecks.resultTextMatches = false;
  target.edgeChecks = {
    uploadCount: 0,
    downloadCount: 0,
    uploadSha256: null,
    downloadSha256: null,
    applied: false,
    domMatches: false,
    stateDigest: digest({ uploadCount: 0, downloadCount: 0, uploadSha256: null, downloadSha256: null, applied: false, domMatches: false }),
  };
  target.modelRequests = target.requests.length;
  target.canonicalRequests = target.requests.length;
  target.cacheHits = 0;
  target.promptTokens = target.requests.reduce((sum, item) => sum + item.promptTokens, 0);
  target.completionTokens = target.requests.reduce((sum, item) => sum + item.completionTokens, 0);
  target.latencyMs = target.requests.reduce((sum, item) => sum + item.latencyMs, 0);
  assert.equal(validateReportWorkflowRows(failed), true);
  assert.equal(assessReportWorkflowCandidate(failed, 'neutral').status, 'FAIL');
  target.actions.push({
    kind: 'escalate',
    choiceId: null,
    outcome: 'no_effect',
    effect: 'none',
    toolId: null,
    textDigest: null,
    keys: null,
    physicalDispatches: 0,
    macroDigest: null,
    targetDigest: null,
  });
  target.steps = target.actions.length;
  target.requests.push(request(1, 'cli:finalize', 'notepad', 'neutral', 'gui-cli-model'));
  target.modelRequests = target.requests.length;
  target.canonicalRequests = target.requests.length;
  target.promptTokens = target.requests.reduce((sum, item) => sum + item.promptTokens, 0);
  target.completionTokens = target.requests.reduce((sum, item) => sum + item.completionTokens, 0);
  target.latencyMs = target.requests.reduce((sum, item) => sum + item.latencyMs, 0);
  assert.equal(validateReportWorkflowRows(failed), true);
  const invalidTerminal = structuredClone(failed);
  invalidTerminal.find(item => item.caseId === 'normalize-finalize' && item.arm === 'gui-cli-model' && item.candidateId === 'neutral')!.actions.at(-1)!.choiceId = 'cli:normalize';
  assert.throws(() => validateReportWorkflowRows(invalidTerminal), /action sequence mismatch/);
  const costly = structuredClone(evidence);
  for (const item of costly.filter(item => item.arm === 'gui-cli-model')) {
    for (const itemRequest of item.requests) itemRequest.promptTokens = 10_000;
    item.promptTokens = item.requests.reduce((sum, itemRequest) => sum + itemRequest.promptTokens, 0);
  }
  const assessment = assessReportWorkflowCandidate(costly, 'neutral');
  assert.equal(assessment.status, 'FAIL');
  assert.match(assessment.reasonCodes.join(','), /cost-regression/);
  const selection = selectReportWorkflowCandidate(costly.filter(item => REPORT_WORKFLOW_SELECTION_CASE_IDS.includes(item.caseId)));
  assert.equal(selection.testOpened, false);
  assert.equal(selection.candidateId, null);
});

test('report workflow replay is ordered and fails closed on tampering', () => {
  const evidence = rows();
  const records = reportWorkflowReplayRecords(evidence);
  const tampered = structuredClone(records);
  tampered[0]!.caseId = 'idempotent-noop';
  assert.throws(() => validateReportWorkflowReplay(tampered, evidence), /replay records do not match/);
  assert.equal(summarizeReportWorkflowCandidate(evidence, 'verification-aware').arms['gui-model'].cleanupPasses, 18);
});

test('report workflow core requires independent Edge truth for visually unchanged web clicks', () => {
  const evidence = rows();
  for (const item of evidence) {
    for (const action of item.actions.filter(action => action.choiceId === 'web:apply-report' || action.choiceId === 'web:get-report')) {
      action.outcome = 'no_effect';
    }
    for (const call of item.webCalls.filter(call => call.choiceId === 'web:apply-report' || call.choiceId === 'web:get-report')) {
      call.outcome = 'no_effect';
    }
  }
  assert.equal(validateReportWorkflowRows(evidence), true);
  const tampered = structuredClone(evidence);
  tampered[0]!.edgeChecks.downloadSha256 = sha('tampered-edge');
  tampered[0]!.edgeChecks.stateDigest = digest({
    uploadCount: tampered[0]!.edgeChecks.uploadCount,
    downloadCount: tampered[0]!.edgeChecks.downloadCount,
    uploadSha256: tampered[0]!.edgeChecks.uploadSha256,
    downloadSha256: tampered[0]!.edgeChecks.downloadSha256,
    applied: tampered[0]!.edgeChecks.applied,
    domMatches: tampered[0]!.edgeChecks.domMatches,
  });
  // Without a visual effect, missing Edge proof disqualifies the action
  // sequence itself. With progress receipts it still fails the final check.
  assert.throws(() => validateReportWorkflowRows(tampered), /action sequence mismatch/);
  const claimedProgress = rows();
  claimedProgress[0]!.edgeChecks = tampered[0]!.edgeChecks;
  assert.throws(() => validateReportWorkflowRows(claimedProgress), /final pass lacks exact file\/UIA\/Edge truth/);
});
