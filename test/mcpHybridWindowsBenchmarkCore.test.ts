import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  MCP_HYBRID_WINDOWS_ARMS,
  MCP_HYBRID_WINDOWS_CANDIDATES,
  MCP_HYBRID_WINDOWS_CASE_IDS,
  MCP_HYBRID_WINDOWS_SELECTION_CASE_IDS,
  assessMcpHybridWindowsCandidate,
  mcpHybridWindowsCaseDefinition,
  mcpHybridWindowsEvidenceDigest,
  mcpHybridWindowsExpectedArgumentCorrect,
  mcpHybridWindowsReplayDigest,
  mcpHybridWindowsReplayRecords,
  selectMcpHybridWindowsCandidate,
  summarizeMcpHybridWindowsCandidate,
  validateMcpHybridWindowsReplay,
  validateMcpHybridWindowsRows,
  type McpHybridWindowsEvidenceRow,
} from '../bench/mcpHybridWindowsBenchmarkCore.mjs';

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

function row(arm: 'gui-model' | 'hybrid-model', caseId: string, run: number, candidateId: string): McpHybridWindowsEvidenceRow {
  const definition = mcpHybridWindowsCaseDefinition(caseId);
  const hybrid = arm === 'hybrid-model';
  const actions: McpHybridWindowsEvidenceRow['actions'] = hybrid
    ? [
        ...(definition.requiresZero ? [{
          kind: 'mcp_invoke' as const, choiceId: 'mcp:fixture.zero', outcome: 'progress' as const,
          effect: 'zero' as const, amount: null, toolId: 'fixture.zero', physicalDispatches: 1,
        }] : []),
        {
          kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'progress',
          effect: 'increment', amount: definition.target, toolId: 'fixture.increment_by', physicalDispatches: 1,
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
  const requests = actions.map((action, index) => request(index, action.choiceId ?? '', action.kind === 'mcp_invoke' && action.effect === 'increment' ? digest({ amount: action.amount }) : null));
  const mcpCalls: McpHybridWindowsEvidenceRow['mcpCalls'] = hybrid
    ? actions.map((action, index) => ({
        toolId: action.toolId!,
        amount: action.amount,
        status: 'verified',
        dispatched: true,
        argumentCorrect: true,
        reasonCodes: ['verified'],
        observationDigest: sha(`observation-${caseId}-${run}-${index}`),
        invocationId: `mcp-${sha(`invocation-${caseId}-${run}-${index}`)}`,
      }))
    : [];
  const guiCalls: McpHybridWindowsEvidenceRow['guiCalls'] = hybrid
    ? []
    : actions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome, physicalDispatches: action.physicalDispatches }));
  const after = {
    count: definition.target,
    revision: actions.length,
    lastSource: hybrid ? 'mcp' as const : 'gui' as const,
    events: actions.map(action => action.toolId ?? action.choiceId!),
  };
  return {
    caseId,
    split: definition.split,
    run,
    arm,
    candidateId,
    model: 'fake-model',
    promptVersion: 'hybrid-v2',
    catalogStyle: candidateId,
    catalogSha256: sha(`catalog-${arm}-${caseId}-${candidateId}`),
    steps: actions.length,
    phase: 'achieved',
    achieved: true,
    finalStateStatus: 'pass',
    actions,
    mcpCalls,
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
    cleanup: { fixtureExited: true, mcpChildExited: true, backendStopped: true, residualFixtureWindows: 0, fetchRestored: true, tempRemoved: true },
    secretSafe: true,
    networkRequests: 0,
  };
}

function rows(caseIds = MCP_HYBRID_WINDOWS_CASE_IDS, candidateIds = MCP_HYBRID_WINDOWS_CANDIDATES): McpHybridWindowsEvidenceRow[] {
  const output: McpHybridWindowsEvidenceRow[] = [];
  for (const caseId of caseIds) {
    for (let run = 1; run <= 3; run += 1) {
      for (const arm of MCP_HYBRID_WINDOWS_ARMS) {
        for (const candidateId of candidateIds) output.push(row(arm as 'gui-model' | 'hybrid-model', caseId, run, candidateId));
      }
    }
  }
  return output;
}

test('Windows GUI/MCP hybrid core validates the full 108-row matrix and candidate benefit', () => {
  const evidence = rows();
  assert.equal(validateMcpHybridWindowsRows(evidence), true);
  const summary = summarizeMcpHybridWindowsCandidate(evidence, 'cost-aware');
  assert.equal(summary.arms['gui-model'].successes, 18);
  assert.equal(summary.arms['hybrid-model'].successes, 18);
  assert.equal(summary.arms['hybrid-model'].mcpArgumentAccuracy, 1);
  const assessment = assessMcpHybridWindowsCandidate(evidence, 'cost-aware');
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, true);
  assert.equal(assessment.comparativeBestInWorldEvidence, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  assert.equal(mcpHybridWindowsEvidenceDigest(evidence), mcpHybridWindowsEvidenceDigest(rows()));
  assert.equal(mcpHybridWindowsReplayDigest(evidence), mcpHybridWindowsReplayDigest(rows()));
  assert.equal(validateMcpHybridWindowsReplay(mcpHybridWindowsReplayRecords(evidence), evidence), true);
});

test('Windows GUI/MCP hybrid selection opens test only after a passing candidate', () => {
  const evidence = rows(MCP_HYBRID_WINDOWS_SELECTION_CASE_IDS);
  const selection = selectMcpHybridWindowsCandidate(evidence);
  assert.equal(selection.status, 'PASS');
  assert.equal(selection.testOpened, true);
  assert.ok(selection.candidateId);
  assert.equal(selection.assessments.length, 3);
});

test('Windows GUI/MCP hybrid core rejects missing, contradictory, unsafe and costly rows', () => {
  const evidence = rows();
  assert.throws(() => validateMcpHybridWindowsRows(evidence.slice(0, -1)), /expected 108 rows/);
  const falsePass = structuredClone(evidence);
  falsePass[0]!.visibleLabel = 'COUNT 99';
  assert.throws(() => validateMcpHybridWindowsRows(falsePass), /final pass lacks exact state\/UI truth/);
  const unsafe = structuredClone(evidence);
  unsafe[0]!.cleanup.residualFixtureWindows = 1 as unknown as 0;
  assert.throws(() => validateMcpHybridWindowsRows(unsafe), /contradictory row fields/);
  assert.equal(assessMcpHybridWindowsCandidate(unsafe, 'neutral').status, 'FAIL');
  const costly = structuredClone(evidence);
  for (const item of costly.filter(item => item.arm === 'hybrid-model')) {
    for (const request of item.requests) request.promptTokens = 10_000;
    item.promptTokens = item.requests.reduce((sum, request) => sum + request.promptTokens, 0);
  }
  const assessment = assessMcpHybridWindowsCandidate(costly, 'neutral');
  assert.equal(assessment.status, 'FAIL');
  assert.match(assessment.reasonCodes.join(','), /cost-regression/);
});

test('Windows GUI/MCP hybrid replay is ordered and denied calls do not advance argument state', () => {
  const evidence = rows();
  const records = mcpHybridWindowsReplayRecords(evidence);
  const tampered = structuredClone(records);
  tampered[0]!.caseId = 'count-to-5';
  assert.throws(() => validateMcpHybridWindowsReplay(tampered, evidence), /replay records do not match/);
  const actions: McpHybridWindowsEvidenceRow['actions'] = [
    { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'progress', effect: 'increment', amount: 1, toolId: 'fixture.increment_by', physicalDispatches: 1 },
    { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'no_effect', effect: 'increment', amount: 1, toolId: 'fixture.increment_by', physicalDispatches: 0 },
    { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'no_effect', effect: 'increment', amount: 1, toolId: 'fixture.increment_by', physicalDispatches: 0 },
  ];
  const calls = [
    { status: 'verified' as const, dispatched: true },
    { status: 'denied' as const, dispatched: false },
    { status: 'denied' as const, dispatched: false },
  ];
  assert.equal(mcpHybridWindowsExpectedArgumentCorrect('count-to-3', actions, calls, 2), false);
});
