import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  REPORT_CLI_HYBRID_ARMS,
  REPORT_CLI_HYBRID_CASES,
  REPORT_CLI_HYBRID_SECRET_MARKERS,
  assessReportCliHybridSmoke,
  reportCliHybridCaseDefinition,
  reportCliHybridEvidenceDigest,
  reportCliHybridExpectedActions,
  reportCliHybridExpectedTruth,
  reportCliHybridFileTruth,
  reportCliHybridReplayDigest,
  reportCliHybridReplayRecords,
  summarizeReportCliHybridArm,
  validateReportCliHybridReplay,
  validateReportCliHybridRows,
  type ReportCliHybridAction,
  type ReportCliHybridEvidenceRow,
  type ReportCliHybridRequest,
} from '../bench/reportCliHybridWindowsBenchmarkCore.mjs';

function request(index: number, choiceId: string, argumentDigest: string | null = null): ReportCliHybridRequest {
  return {
    requestSha256: sha(`request-${index}`), promptSha256: sha(`prompt-${index}`), catalogSha256: sha(`catalog-${index}`),
    model: 'fake-model', temperature: 0, maxTokens: 1024, cacheHit: false,
    replySha256: sha(`reply-${index}`), replyBytes: 100, choiceId, argumentDigest,
    promptTokens: 100, completionTokens: 20, latencyMs: 10, ok: true,
    imageByteDrift: false, imageIdentityDrift: false,
  };
}

function row(caseId: string, arm: 'gui-model' | 'gui-cli-model', run: number): ReportCliHybridEvidenceRow {
  const definition = reportCliHybridCaseDefinition(caseId);
  const expected = reportCliHybridExpectedActions(caseId, arm);
  const actions: ReportCliHybridAction[] = expected.map((item, index) => ({
    kind: item.kind,
    choiceId: item.choiceId,
    outcome: 'progress',
    effect: item.effect,
    toolId: item.toolId ?? null,
    textDigest: item.textDigest ?? null,
    keys: item.keys ?? null,
    physicalDispatches: item.physicalDispatches ?? 1,
    macroDigest: item.kind === 'macro' ? sha(`macro-${caseId}-${arm}-${run}-${index}`) : null,
  }));
  const requests = actions.map((action, index) => request(index, action.choiceId ?? ''));
  const cliActions = actions.filter(action => action.kind === 'cli_invoke');
  const guiActions = actions.filter(action => action.kind !== 'cli_invoke');
  const after = reportCliHybridExpectedTruth(caseId, arm);
  return {
    caseId, run, arm, model: 'fake-model', promptVersion: 'hybrid-v3', catalogSha256: sha(`catalog-${caseId}-${arm}-${run}`),
    steps: actions.length, phase: 'achieved', achieved: true, finalStateStatus: 'pass',
    actions,
    cliCalls: cliActions.map((action, index) => ({
      toolId: action.toolId!, status: 'verified', dispatched: true, argumentCorrect: true,
      reasonCodes: ['verified'], observationDigest: sha(`observation-${caseId}-${arm}-${run}-${index}`),
      invocationId: `cli-${sha(`invocation-${caseId}-${arm}-${run}-${index}`)}`,
    })),
    guiCalls: guiActions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome, physicalDispatches: action.physicalDispatches })),
    modelRequests: requests.length, canonicalRequests: requests.length, cacheHits: 0,
    promptTokens: requests.reduce((sum, item) => sum + item.promptTokens, 0),
    completionTokens: requests.reduce((sum, item) => sum + item.completionTokens, 0),
    latencyMs: requests.reduce((sum, item) => sum + item.latencyMs, 0),
    requests,
    fixture: { before: reportCliHybridFileTruth(definition.initialText), after, stateDigest: digest(after) },
    uiaChecks: { textMatches: true, titleClean: true },
    staleBuffer: {
      hostMutated: definition.hostMutation !== null,
      staleBeforeReload: definition.hostMutation !== null,
      reloadObserved: actions.some(action => action.kind === 'macro'),
    },
    cleanup: { notepadExited: true, cliChildExited: true, backendStopped: true, residualNotepadProcesses: 0, fetchRestored: true, tempRemoved: true },
    secretSafe: true,
    networkRequests: 0,
  };
}

function rows(): ReportCliHybridEvidenceRow[] {
  const output: ReportCliHybridEvidenceRow[] = [];
  for (const caseId of REPORT_CLI_HYBRID_CASES) {
    for (const arm of REPORT_CLI_HYBRID_ARMS) output.push(row(caseId, arm as 'gui-model' | 'gui-cli-model', 1));
  }
  return output;
}

test('Notepad report CLI hybrid core validates exact file/UIA truth, macro reload and replay', () => {
  const evidence = rows();
  assert.equal(validateReportCliHybridRows(evidence), true);
  const assessment = assessReportCliHybridSmoke(evidence);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, false);
  assert.equal(assessment.comparativeBestInWorldEvidence, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  assert.equal(assessment.summaries['gui-model'].successes, 2);
  assert.equal(assessment.summaries['gui-cli-model'].successes, 2);
  assert.equal(assessment.summaries['gui-cli-model'].cliArgumentAccuracy, 1);
  assert.equal(reportCliHybridEvidenceDigest(evidence), reportCliHybridEvidenceDigest(rows()));
  assert.equal(reportCliHybridReplayDigest(evidence), reportCliHybridReplayDigest(rows()));
  assert.equal(validateReportCliHybridReplay(reportCliHybridReplayRecords(evidence), evidence), true);
  const reload = evidence.flatMap(item => item.actions).find(action => action.choiceId === 'gui:macro:reload');
  assert.equal(reload?.physicalDispatches, 3);
  assert.equal(reload?.choiceId, 'gui:macro:reload');
  const typeReport = evidence.flatMap(item => item.actions).find(action => action.choiceId === 'gui:macro:type-report');
  assert.equal(typeReport?.physicalDispatches, 1);
  assert.equal(typeReport?.effect, 'replace-text');
  const guiTruth = reportCliHybridExpectedTruth('normalize-finalize', 'gui-model');
  const cliTruth = reportCliHybridExpectedTruth('normalize-finalize', 'gui-cli-model');
  assert.equal(guiTruth.fileBytes, 71);
  assert.equal(cliTruth.fileBytes, 67);
  assert.equal(guiTruth.normalizedTextSha256, cliTruth.normalizedTextSha256);
});

test('Notepad report CLI hybrid core rejects sequence, final-state, cleanup, secret and reload tampering', () => {
  const evidence = rows();
  assert.throws(() => validateReportCliHybridRows(evidence.slice(0, -1)), /expected 4 rows/);
  const sequence = structuredClone(evidence);
  sequence.find(item => item.arm === 'gui-cli-model')!.actions.find(action => action.kind === 'macro')!.physicalDispatches = 2;
  assert.throws(() => validateReportCliHybridRows(sequence), /action sequence mismatch/);
  const finalState = structuredClone(evidence);
  finalState[0]!.fixture.after.fileSha256 = sha('tampered');
  finalState[0]!.fixture.stateDigest = digest(finalState[0]!.fixture.after);
  assert.throws(() => validateReportCliHybridRows(finalState), /final pass lacks exact file\/UIA truth/);
  const cleanup = structuredClone(evidence);
  cleanup[0]!.cleanup.residualNotepadProcesses = 1 as unknown as 0;
  assert.throws(() => validateReportCliHybridRows(cleanup), /contradictory row fields/);
  const secret = structuredClone(evidence);
  secret[0]!.requests[0]!.choiceId = REPORT_CLI_HYBRID_SECRET_MARKERS[0];
  assert.throws(() => validateReportCliHybridRows(secret), /secret marker/);
  const reload = structuredClone(evidence);
  reload.find(item => item.caseId === 'stale-buffer-reload')!.staleBuffer.reloadObserved = false;
  assert.throws(() => validateReportCliHybridRows(reload), /host-owned reload was not observed/);
  assert.equal(assessReportCliHybridSmoke(reload).status, 'FAIL');
});

test('Notepad report CLI hybrid replay is ordered and fails closed on tampering', () => {
  const evidence = rows();
  const records = reportCliHybridReplayRecords(evidence);
  const tampered = structuredClone(records);
  tampered[0]!.caseId = 'stale-buffer-reload';
  assert.throws(() => validateReportCliHybridReplay(tampered, evidence), /replay records do not match/);
  assert.equal(summarizeReportCliHybridArm(evidence, 'gui-model').cleanupPasses, 2);
});
