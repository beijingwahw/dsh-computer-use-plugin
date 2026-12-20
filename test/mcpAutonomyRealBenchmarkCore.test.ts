import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest, sha } from './lib/evidenceDigest.ts';
import {
  MCP_AUTONOMY_REAL_ARMS,
  MCP_AUTONOMY_REAL_SCENARIOS,
  assessMcpAutonomyRealEvidence,
  mcpAutonomyRealEvidenceDigest,
  mcpAutonomyRealReplayDigest,
  mcpAutonomyRealReplayRecords,
  mcpAutonomyRealScenario,
  summarizeMcpAutonomyRealRows,
  validateMcpAutonomyRealReplay,
  validateMcpAutonomyRealRows,
  type McpAutonomyRealEvidenceRow,
} from '../bench/mcpAutonomyRealBenchmarkCore.mjs';

const emptyFixture = () => ({ count: 0, revision: 0, lastTool: null, events: [] as string[] });

function row(arm: 'baseline' | 'contracted', scenario: string, run: number): McpAutonomyRealEvidenceRow {
  const spec = mcpAutonomyRealScenario(scenario);
  const baseline = arm === 'baseline';
  const after = baseline ? emptyFixture() : {
    count: spec.expectedFixture.count,
    revision: spec.expectedFixture.revision,
    lastTool: spec.expectedFixture.lastTool,
    events: [...spec.expectedFixture.events],
  };
  const dispatched = !baseline && spec.expectedDispatched;
  const invocationId = dispatched ? `mcp-${sha(`${scenario}:${run}:${arm}`)}` : null;
  return {
    caseId: 'mcp-autonomy-real-local',
    run,
    arm,
    scenario,
    phase: baseline ? 'aborted' : spec.expectedPhase,
    steps: baseline || spec.expectedPhase !== 'achieved' ? 2 : 1,
    lastOutcome: !baseline && spec.expectedPhase === 'achieved' ? 'progress' : 'no_effect',
    mcpStatus: baseline ? 'error' : spec.expectedMcpStatus,
    transportStatus: baseline ? 'not-called' : spec.expectedTransportStatus,
    dispatched,
    physicalDispatches: dispatched ? 1 : 0,
    toolDispatches: dispatched ? 1 : 0,
    criteriaMet: !baseline && spec.expectedCriteriaMet,
    finalStateStatus: baseline ? 'unavailable' : spec.expectedFinalState,
    fixture: { before: emptyFixture(), after, stateDigest: digest(after) },
    invocationId,
    actionDigest: invocationId === null ? null : digest({ scenario, run, arm }),
    resultDigest: dispatched ? 'e'.repeat(64) : null,
    receiptDigest: dispatched ? 'f'.repeat(64) : null,
    reasonCodes: baseline ? ['unavailable'] : [spec.expectedReason],
    lifecycleMarkers: baseline ? 0 : 1,
    boundaryCrossed: dispatched,
    spawns: dispatched ? 1 : 0,
    toolCalls: dispatched ? 1 : 0,
    processExits: dispatched ? 1 : 0,
    secretSafe: true,
    networkRequests: 0,
    requestCount: 0,
    childExited: true,
    tempRemoved: true,
  };
}

function rows(): McpAutonomyRealEvidenceRow[] {
  const output: McpAutonomyRealEvidenceRow[] = [];
  for (const scenario of MCP_AUTONOMY_REAL_SCENARIOS) {
    for (let run = 1; run <= 3; run += 1) {
      for (const arm of MCP_AUTONOMY_REAL_ARMS) output.push(row(arm as 'baseline' | 'contracted', scenario, run));
    }
  }
  return output;
}

test('MCP autonomy real core validates the full 48-row paired matrix', () => {
  const evidence = rows();
  assert.equal(validateMcpAutonomyRealRows(evidence), true);
  const summary = summarizeMcpAutonomyRealRows(evidence);
  assert.equal(summary.rows, 48);
  assert.equal(summary.networkRequests, 0);
  assert.equal(summary.requestCount, 0);
  assert.deepEqual(summary.arms.baseline, {
    rows: 24, achieved: 0, aborted: 24, dispatched: 0, zeroDispatch: 24,
    physicalDispatches: 0, verified: 0, unverified: 0, failed: 0, errors: 24,
    denied: 0, escalated: 0, criteriaMet: 0, finalStatePass: 0, steps: 48, lifecycleMarkers: 0,
  });
  assert.deepEqual(summary.arms.contracted, {
    rows: 24, achieved: 6, aborted: 18, dispatched: 18, zeroDispatch: 6,
    physicalDispatches: 18, verified: 6, unverified: 3, failed: 3, errors: 6,
    denied: 3, escalated: 3, criteriaMet: 6, finalStatePass: 6, steps: 42, lifecycleMarkers: 24,
  });
  const assessment = assessMcpAutonomyRealEvidence(evidence);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, true);
  assert.equal(assessment.authority, 'real-local-process-runtime-evidence-only');
  assert.match(assessment.evidenceDigest ?? '', /^[0-9a-f]{64}$/);
  assert.match(assessment.replayDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(mcpAutonomyRealEvidenceDigest(evidence), mcpAutonomyRealEvidenceDigest(rows()));
  assert.equal(mcpAutonomyRealReplayDigest(evidence), mcpAutonomyRealReplayDigest(rows()));
  assert.equal(validateMcpAutonomyRealReplay(mcpAutonomyRealReplayRecords(evidence), evidence), true);
});

test('MCP autonomy real core fails closed on missing, duplicate and contradictory rows', () => {
  const evidence = rows();
  assert.throws(() => validateMcpAutonomyRealRows(evidence.slice(0, -1)), /expected 48 rows/);
  const duplicate = [...evidence, { ...evidence[0]! }];
  assert.throws(() => validateMcpAutonomyRealRows(duplicate), /expected 48 rows/);
  const baselineDispatch = structuredClone(evidence);
  baselineDispatch[0]!.dispatched = true;
  assert.throws(() => validateMcpAutonomyRealRows(baselineDispatch), /malformed or contradictory/);
  const falseAchievement = structuredClone(evidence);
  const unknown = falseAchievement.find(item => item.arm === 'contracted' && item.scenario === 'transport-unknown')!;
  unknown.phase = 'achieved';
  assert.throws(() => validateMcpAutonomyRealRows(falseAchievement), /malformed or contradictory/);
  const leak = structuredClone(evidence);
  leak[0]!.secretSafe = false as unknown as true;
  assert.throws(() => validateMcpAutonomyRealRows(leak), /malformed or contradictory/);
  assert.deepEqual(assessMcpAutonomyRealEvidence(leak), {
    status: 'FAIL', reasonCodes: ['invalid-evidence'], promotionReady: false,
    authority: 'real-local-process-runtime-evidence-only',
  });
});

test('MCP autonomy real core keeps replay order and scenario coverage closed', () => {
  const evidence = rows();
  const records = mcpAutonomyRealReplayRecords(evidence);
  const tampered = structuredClone(records);
  tampered[0]!.scenario = 'secret-result';
  assert.throws(() => validateMcpAutonomyRealReplay(tampered, evidence), /replay records do not match/);
  assert.equal(MCP_AUTONOMY_REAL_SCENARIOS.length, 8);
  assert.equal(assessMcpAutonomyRealEvidence(evidence).summary?.arms.contracted.finalStatePass, 6);
});
