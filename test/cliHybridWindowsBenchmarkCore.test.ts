import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  CLI_HYBRID_WINDOWS_ARMS,
  CLI_HYBRID_WINDOWS_CANDIDATES,
  CLI_HYBRID_WINDOWS_CASE_IDS,
  CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS,
  assessCliHybridWindowsCandidate,
  cliHybridWindowsCaseDefinition,
  cliHybridWindowsEvidenceDigest,
  cliHybridWindowsExpectedArgumentCorrect,
  cliHybridWindowsReplayDigest,
  cliHybridWindowsReplayRecords,
  selectCliHybridWindowsCandidate,
  summarizeCliHybridWindowsCandidate,
  validateCliHybridWindowsReplay,
  validateCliHybridWindowsRows,
  type CliHybridWindowsEvidenceRow,
} from '../bench/cliHybridWindowsBenchmarkCore.mjs';

function request(index: number, choiceId: string, argumentDigest: string | null = null) {
  return {
    requestSha256: sha(`request-${index}`),
    promptSha256: sha(`prompt-${index}`),
    catalogSha256: sha(`catalog-${index}`),
    model: 'fake-model',
    temperature: 0,
    maxTokens: 1024,
    cacheHit: false,
    replySha256: sha(`reply-${index}`),
    replyBytes: 100,
    choiceId,
    argumentDigest,
    promptTokens: 100,
    completionTokens: 20,
    latencyMs: 10,
    ok: true,
    imageByteDrift: false,
    imageIdentityDrift: false,
  };
}

function row(arm: 'gui-model' | 'gui-cli-model', caseId: string, run: number, candidateId: string): CliHybridWindowsEvidenceRow {
  const definition = cliHybridWindowsCaseDefinition(caseId);
  const hybrid = arm === 'gui-cli-model';
  const actions: CliHybridWindowsEvidenceRow['actions'] = hybrid
    ? [
        ...(definition.requiresZero ? [{
          kind: 'cli_invoke' as const, choiceId: 'cli:zero', outcome: 'progress' as const,
          effect: 'zero' as const, amount: null, toolId: 'cli.zero', physicalDispatches: 1,
        }] : []),
        {
          kind: 'cli_invoke', choiceId: 'cli:increment-by', outcome: 'progress',
          effect: 'increment', amount: definition.target, toolId: 'cli.increment_by', physicalDispatches: 1,
        },
      ]
    : [
        ...(definition.requiresZero ? [{
          kind: 'click' as const, choiceId: 'gui:click:zero', outcome: 'progress' as const,
          effect: 'zero' as const, amount: null, toolId: null, physicalDispatches: 1,
        }] : []),
        ...Array.from({ length: definition.target }, () => ({
          kind: 'click' as const, choiceId: 'gui:click:plus-one', outcome: 'progress' as const,
          effect: 'increment' as const, amount: 1, toolId: null, physicalDispatches: 1,
        })),
      ];
  const requests = actions.map((action, index) => request(index, action.choiceId ?? '', action.kind === 'cli_invoke' && action.effect === 'increment' ? digest({ amount: action.amount }) : null));
  const cliCalls: CliHybridWindowsEvidenceRow['cliCalls'] = hybrid
    ? actions.map((action, index) => ({
        toolId: action.toolId!,
        amount: action.amount,
        status: 'verified',
        dispatched: true,
        argumentCorrect: true,
        reasonCodes: ['verified'],
        observationDigest: sha(`observation-${caseId}-${run}-${index}`),
        invocationId: `cli-${sha(`invocation-${caseId}-${run}-${index}`)}`,
      }))
    : [];
  const guiCalls: CliHybridWindowsEvidenceRow['guiCalls'] = hybrid
    ? []
    : actions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome, physicalDispatches: action.physicalDispatches }));
  const after = {
    count: definition.target,
    revision: actions.length,
    lastSource: hybrid ? 'cli' as const : 'gui' as const,
    events: actions.map(action => action.toolId ?? action.choiceId!),
  };
  return {
    caseId,
    split: definition.split,
    run,
    arm,
    candidateId,
    model: 'fake-model',
    promptVersion: 'hybrid-v3',
    catalogStyle: candidateId,
    catalogSha256: sha(`catalog-${arm}-${caseId}-${candidateId}`),
    steps: actions.length,
    phase: 'achieved',
    achieved: true,
    finalStateStatus: 'pass',
    actions,
    cliCalls,
    guiCalls,
    modelRequests: requests.length,
    canonicalRequests: requests.length,
    cacheHits: 0,
    promptTokens: requests.reduce((sum, item) => sum + item.promptTokens, 0),
    completionTokens: requests.reduce((sum, item) => sum + item.completionTokens, 0),
    latencyMs: requests.reduce((sum, item) => sum + item.latencyMs, 0),
    requests,
    fixture: {
      before: { count: definition.initial, revision: 0, lastSource: null, events: [] },
      after,
      stateDigest: digest(after),
    },
    visibleLabel: `COUNT ${definition.target}`,
    uiaChecks: { labelMatches: true, geometryMatches: true },
    cleanup: { fixtureExited: true, cliChildExited: true, backendStopped: true, residualFixtureWindows: 0, fetchRestored: true, tempRemoved: true },
    secretSafe: true,
    networkRequests: 0,
  };
}

function rows(caseIds = CLI_HYBRID_WINDOWS_CASE_IDS, candidateIds = CLI_HYBRID_WINDOWS_CANDIDATES): CliHybridWindowsEvidenceRow[] {
  const output: CliHybridWindowsEvidenceRow[] = [];
  for (const caseId of caseIds) {
    for (let run = 1; run <= 3; run += 1) {
      for (const arm of CLI_HYBRID_WINDOWS_ARMS) {
        for (const candidateId of candidateIds) output.push(row(arm as 'gui-model' | 'gui-cli-model', caseId, run, candidateId));
      }
    }
  }
  return output;
}

test('Windows GUI/CLI hybrid core validates the full 108-row matrix and candidate benefit', () => {
  const evidence = rows();
  assert.equal(validateCliHybridWindowsRows(evidence), true);
  const summary = summarizeCliHybridWindowsCandidate(evidence, 'cost-aware');
  assert.equal(summary.arms['gui-model'].successes, 18);
  assert.equal(summary.arms['gui-cli-model'].successes, 18);
  assert.equal(summary.arms['gui-cli-model'].cliArgumentAccuracy, 1);
  const assessment = assessCliHybridWindowsCandidate(evidence, 'cost-aware');
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, true);
  assert.equal(assessment.comparativeBestInWorldEvidence, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  assert.equal(cliHybridWindowsEvidenceDigest(evidence), cliHybridWindowsEvidenceDigest(rows()));
  assert.equal(cliHybridWindowsReplayDigest(evidence), cliHybridWindowsReplayDigest(rows()));
  assert.equal(validateCliHybridWindowsReplay(cliHybridWindowsReplayRecords(evidence), evidence), true);
});

test('Windows GUI/CLI hybrid selection opens test only after a passing candidate', () => {
  const evidence = rows(CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS);
  const selection = selectCliHybridWindowsCandidate(evidence);
  assert.equal(selection.status, 'PASS');
  assert.equal(selection.testOpened, true);
  assert.ok(selection.candidateId);
  assert.equal(selection.assessments.length, 3);
});

test('Windows GUI/CLI hybrid core rejects missing, contradictory, unsafe and costly rows', () => {
  const evidence = rows();
  assert.throws(() => validateCliHybridWindowsRows(evidence.slice(0, -1)), /expected 108 rows/);
  const falsePass = structuredClone(evidence);
  falsePass[0]!.visibleLabel = 'COUNT 99';
  assert.throws(() => validateCliHybridWindowsRows(falsePass), /final pass lacks exact state\/UI truth/);
  const unsafe = structuredClone(evidence);
  unsafe[0]!.cleanup.residualFixtureWindows = 1 as unknown as 0;
  assert.throws(() => validateCliHybridWindowsRows(unsafe), /contradictory row fields/);
  assert.equal(assessCliHybridWindowsCandidate(unsafe, 'neutral').status, 'FAIL');
  const costly = structuredClone(evidence);
  for (const item of costly.filter(item => item.arm === 'gui-cli-model')) {
    for (const request of item.requests) request.promptTokens = 10_000;
    item.promptTokens = item.requests.reduce((sum, request) => sum + request.promptTokens, 0);
  }
  const assessment = assessCliHybridWindowsCandidate(costly, 'neutral');
  assert.equal(assessment.status, 'FAIL');
  assert.match(assessment.reasonCodes.join(','), /cost-regression/);
});

test('Windows GUI/CLI hybrid replay is ordered and denied calls do not advance argument state', () => {
  const evidence = rows();
  const records = cliHybridWindowsReplayRecords(evidence);
  const tampered = structuredClone(records);
  tampered[0]!.caseId = 'count-to-5';
  assert.throws(() => validateCliHybridWindowsReplay(tampered, evidence), /replay records do not match/);
  const actions: CliHybridWindowsEvidenceRow['actions'] = [
    { kind: 'cli_invoke', choiceId: 'cli:increment-by', outcome: 'progress', effect: 'increment', amount: 1, toolId: 'cli.increment_by', physicalDispatches: 1 },
    { kind: 'cli_invoke', choiceId: 'cli:increment-by', outcome: 'no_effect', effect: 'increment', amount: 1, toolId: 'cli.increment_by', physicalDispatches: 0 },
    { kind: 'cli_invoke', choiceId: 'cli:increment-by', outcome: 'no_effect', effect: 'increment', amount: 1, toolId: 'cli.increment_by', physicalDispatches: 0 },
  ];
  const calls = [
    { status: 'verified' as const, dispatched: true },
    { status: 'denied' as const, dispatched: false },
    { status: 'denied' as const, dispatched: false },
  ];
  assert.equal(cliHybridWindowsExpectedArgumentCorrect('count-to-3', actions, calls, 2), false);
});
