import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  MCP_HYBRID_MODEL_ARMS,
  MCP_HYBRID_MODEL_CASE_IDS,
  MCP_HYBRID_MODEL_V2_CASE_IDS,
  assessMcpHybridModelEvidence,
  mcpHybridModelCaseDefinition,
  mcpHybridModelExpectedArgumentCorrect,
  mcpHybridModelEvidenceDigest,
  mcpHybridModelReplayDigest,
  mcpHybridModelReplayRecords,
  summarizeMcpHybridModelRows,
  validateMcpHybridModelReplay,
  validateMcpHybridModelRows,
  type McpHybridModelEvidenceRow,
} from '../bench/mcpHybridModelBenchmarkCore.mjs';

const request = (index: number, choiceId: string, argumentDigest: string | null = null) => ({
  requestSha256: sha(`request-${index}`),
  promptSha256: sha(`prompt-${index}`),
  catalogSha256: sha(`catalog-${index}`),
  model: 'fake-model',
  temperature: 0,
  maxTokens: 512,
  cacheHit: false,
  replySha256: sha(`reply-${index}`),
  replyBytes: 100,
  choiceId,
  argumentDigest,
  promptTokens: 100,
  completionTokens: 20,
  latencyMs: 10,
  ok: true,
});

function row(arm: 'gui-model' | 'hybrid-model', caseId: string, run: number, schemaVersion: 'v1' | 'v2' = 'v1'): McpHybridModelEvidenceRow {
  const definition = mcpHybridModelCaseDefinition(caseId);
  const hybrid = arm === 'hybrid-model';
  const requiresZero = schemaVersion === 'v2' && definition.requiresZero;
  const zeroTool = schemaVersion === 'v2' ? 'fixture.zero' : 'fixture.reset';
  const zeroChoice = schemaVersion === 'v2' ? 'mcp:fixture.zero' : 'mcp:fixture.reset';
  const zeroGuiChoice = schemaVersion === 'v2' ? 'gui:click:zero' : 'gui:click:reset';
  const zeroEffect = schemaVersion === 'v2' ? 'zero' as const : 'reset' as const;
  const actions: McpHybridModelEvidenceRow['actions'] = hybrid
    ? [
        ...((definition.requiresReset || requiresZero) ? [{ kind: 'mcp_invoke' as const, choiceId: zeroChoice, outcome: 'progress' as const, effect: zeroEffect, amount: null, toolId: zeroTool }] : []),
        { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'progress', effect: 'increment', amount: definition.target, toolId: 'fixture.increment_by' },
      ]
    : [
        ...((definition.requiresReset || requiresZero) ? [{ kind: 'click' as const, choiceId: zeroGuiChoice, outcome: 'progress' as const, effect: zeroEffect, amount: null, toolId: null }] : []),
        ...Array.from({ length: definition.target }, () => ({ kind: 'click' as const, choiceId: 'gui:click:plus-one', outcome: 'progress' as const, effect: 'increment' as const, amount: 1, toolId: null })),
      ];
  const requests = actions.map((action, index) => request(index, action.choiceId ?? '', action.kind === 'mcp_invoke' && action.effect === 'increment' ? digest({ amount: action.amount }) : null));
  const mcpCalls: McpHybridModelEvidenceRow['mcpCalls'] = hybrid
    ? [
        ...((definition.requiresReset || requiresZero) ? [{
          toolId: zeroTool, amount: null, status: 'verified' as const, dispatched: true, argumentCorrect: true,
          ...(schemaVersion === 'v2' ? { reasonCodes: ['verified'], observationDigest: '1'.repeat(64), invocationId: `mcp-${sha(`zero-${caseId}-${run}`)}` } : {}),
        }] : []),
        {
          toolId: 'fixture.increment_by', amount: definition.target, status: 'verified', dispatched: true, argumentCorrect: true,
          ...(schemaVersion === 'v2' ? { reasonCodes: ['verified'], observationDigest: '2'.repeat(64), invocationId: `mcp-${sha(`increment-${caseId}-${run}`)}` } : {}),
        },
      ]
    : [];
  const guiCalls: McpHybridModelEvidenceRow['guiCalls'] = hybrid
    ? []
    : actions.map(action => ({ choiceId: action.choiceId!, outcome: action.outcome }));
  const after = {
    count: definition.target,
    revision: actions.length,
    lastSource: hybrid ? 'mcp' as const : 'gui' as const,
    events: actions.map(action => action.toolId ?? action.choiceId!),
  };
  return {
    caseId,
    run,
    arm,
    ...(schemaVersion === 'v2' ? { schemaVersion: 'v2' as const } : {}),
    model: 'fake-model',
    promptVersion: schemaVersion === 'v2' ? 'hybrid-v2' : 'hybrid-v1',
    catalogStyle: 'neutral',
    catalogSha256: sha(`${arm}-${caseId}`),
    steps: actions.length,
    phase: 'achieved',
    achieved: true,
    finalStateStatus: 'pass',
    actions,
    mcpCalls,
    guiCalls,
    invalidOutputs: 0,
    requestFailures: 0,
    denied: 0,
    escalated: 0,
    unknownDispatch: 0,
    requests,
    fixture: {
      before: { count: definition.initial, revision: 0, lastSource: null, events: [] },
      after,
      stateDigest: digest(after),
    },
    cleanup: { childExited: true, tempRemoved: true, fetchRestored: true },
    secretSafe: true,
    networkRequests: 0,
  };
}

function rows(schemaVersion: 'v1' | 'v2' = 'v1'): McpHybridModelEvidenceRow[] {
  const output: McpHybridModelEvidenceRow[] = [];
  const caseIds = schemaVersion === 'v2' ? MCP_HYBRID_MODEL_V2_CASE_IDS : MCP_HYBRID_MODEL_CASE_IDS;
  for (const caseId of caseIds) {
    for (let run = 1; run <= 3; run += 1) {
      for (const arm of MCP_HYBRID_MODEL_ARMS) output.push(row(arm as 'gui-model' | 'hybrid-model', caseId, run, schemaVersion));
    }
  }
  return output;
}

test('MCP hybrid model core validates the 18-row paired matrix and reports net benefit', () => {
  const evidence = rows();
  assert.equal(validateMcpHybridModelRows(evidence), true);
  const summary = summarizeMcpHybridModelRows(evidence);
  assert.equal(summary.rows, 18);
  assert.equal(summary.arms['gui-model'].successes, 9);
  assert.equal(summary.arms['hybrid-model'].successes, 9);
  assert.equal(summary.arms['gui-model'].averageSteps, 8 / 3);
  assert.equal(summary.arms['hybrid-model'].averageSteps, 4 / 3);
  assert.equal(summary.arms['hybrid-model'].mcpArgumentAccuracy, 1);
  const assessment = assessMcpHybridModelEvidence(evidence);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, true);
  assert.equal(assessment.comparativeBestInWorldEvidence, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  assert.match(assessment.summary?.arms['hybrid-model'].mcpSelectionRate?.toString() ?? '', /1/);
  assert.equal(mcpHybridModelEvidenceDigest(evidence), mcpHybridModelEvidenceDigest(rows()));
  assert.equal(mcpHybridModelReplayDigest(evidence), mcpHybridModelReplayDigest(rows()));
  assert.equal(validateMcpHybridModelReplay(mcpHybridModelReplayRecords(evidence), evidence), true);
});

test('MCP hybrid model v2 uses benign zero semantics and settles argument accuracy from real dispatch state', () => {
  const evidence = rows('v2');
  assert.equal(validateMcpHybridModelRows(evidence, 3, 'v2'), true);
  const summary = summarizeMcpHybridModelRows(evidence, 3, 'v2');
  assert.equal(summary.arms['gui-model'].successes, 9);
  assert.equal(summary.arms['hybrid-model'].successes, 9);
  assert.equal(summary.arms['hybrid-model'].mcpArgumentAccuracy, 1);
  assert.equal(assessMcpHybridModelEvidence(evidence, 3, 'v2').status, 'PASS');
  assert.equal(validateMcpHybridModelReplay(mcpHybridModelReplayRecords(evidence, 3, 'v2'), evidence, 3, 'v2'), true);

  const actions: McpHybridModelEvidenceRow['actions'] = [
    { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'progress', effect: 'increment', amount: 1, toolId: 'fixture.increment_by' },
    { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'no_effect', effect: 'increment', amount: 1, toolId: 'fixture.increment_by' },
    { kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'no_effect', effect: 'increment', amount: 1, toolId: 'fixture.increment_by' },
  ];
  const calls = [
    { status: 'verified' as const, dispatched: true },
    { status: 'denied' as const, dispatched: false },
    { status: 'denied' as const, dispatched: false },
  ];
  assert.equal(mcpHybridModelExpectedArgumentCorrect('count-to-3', actions, 2, calls, 'v2'), false);
});

test('MCP hybrid model core fails closed on missing, duplicate, contradictory and unsafe rows', () => {
  const evidence = rows();
  assert.throws(() => validateMcpHybridModelRows(evidence.slice(0, -1)), /expected 18 rows/);
  const duplicate = [...evidence, { ...evidence[0]! }];
  assert.throws(() => validateMcpHybridModelRows(duplicate), /expected 18 rows/);
  const guiMcp = structuredClone(evidence);
  guiMcp[0]!.actions[0] = {
    kind: 'mcp_invoke', choiceId: 'mcp:fixture.increment_by', outcome: 'progress',
    effect: 'increment', amount: 2, toolId: 'fixture.increment_by',
  };
  guiMcp[0]!.mcpCalls.push({ toolId: 'fixture.increment_by', amount: 2, status: 'verified', dispatched: true, argumentCorrect: true });
  guiMcp[0]!.guiCalls.shift();
  assert.throws(() => validateMcpHybridModelRows(guiMcp), /GUI-only arm dispatched MCP/);
  const falsePass = structuredClone(evidence);
  falsePass[0]!.fixture.after.count = 99;
  falsePass[0]!.fixture.stateDigest = digest(falsePass[0]!.fixture.after);
  assert.throws(() => validateMcpHybridModelRows(falsePass), /final pass lacks exact task truth/);
  const wrongArgument = structuredClone(evidence);
  const hybrid = wrongArgument.find(item => item.arm === 'hybrid-model' && item.caseId === 'count-to-2')!;
  hybrid.mcpCalls[0]!.argumentCorrect = false;
  assert.throws(() => validateMcpHybridModelRows(wrongArgument), /argument accuracy mismatch/);
  const unsafe = structuredClone(evidence);
  unsafe[0]!.secretSafe = false as unknown as true;
  assert.throws(() => validateMcpHybridModelRows(unsafe), /contradictory row fields/);
  assert.equal(assessMcpHybridModelEvidence(unsafe).status, 'FAIL');
});

test('MCP hybrid model core keeps replay order closed and rejects cost regression', () => {
  const evidence = rows();
  const records = mcpHybridModelReplayRecords(evidence);
  const tampered = structuredClone(records);
  tampered[0]!.caseId = 'count-to-3';
  assert.throws(() => validateMcpHybridModelReplay(tampered, evidence), /replay records do not match/);
  const costly = structuredClone(evidence);
  for (const item of costly.filter(item => item.arm === 'hybrid-model')) {
    for (const request of item.requests) request.promptTokens = 10_000;
  }
  const assessment = assessMcpHybridModelEvidence(costly);
  assert.equal(assessment.status, 'FAIL');
  assert.match(assessment.reasonCodes.join(','), /cost-regression/);
  assert.equal(assessment.promotionReady, false);
});
