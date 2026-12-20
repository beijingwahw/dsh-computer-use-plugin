import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  MCP_AUTONOMY_ARMS,
  MCP_AUTONOMY_SCENARIOS,
  assessMcpAutonomyEvidence,
  mcpAutonomyEvidenceDigest,
  mcpAutonomyReplayDigest,
  summarizeMcpAutonomyRows,
  validateMcpAutonomyRows,
  type McpAutonomyEvidenceRow,
} from '../bench/mcpAutonomyExecutionBenchmarkCore.mjs';

function invocationId(scenario: string, run: number, salt: string): string {
  return `mcp-${createHash('sha256').update(`${scenario}:${run}:${salt}`, 'utf8').digest('hex')}`;
}

function contractedRow(scenario: string, run: number): McpAutonomyEvidenceRow {
  const base = {
    caseId: 'mcp-autonomy-injected',
    run,
    arm: 'contracted' as const,
    scenario,
    secretSafe: true as const,
    networkRequests: 0 as const,
    requestCount: 0 as const,
  };
  if (scenario === 'allowed-increment') return {
    ...base, outcome: 'progress', mcpStatus: 'verified', transportStatus: 'returned',
    dispatched: true, physicalDispatches: 1, reasonCodes: ['verified'],
    invocationId: invocationId(scenario, run, 'verified'), toolDispatches: 1,
  };
  if (scenario === 'observer-unavailable') return {
    ...base, outcome: 'no_effect', mcpStatus: 'unverified', transportStatus: 'returned',
    dispatched: true, physicalDispatches: 1, reasonCodes: ['observer-unavailable', 'unverified'],
    invocationId: invocationId(scenario, run, 'unverified'), toolDispatches: 1,
  };
  if (scenario === 'transport-unknown') return {
    ...base, outcome: 'error', mcpStatus: 'error', transportStatus: 'unknown',
    dispatched: true, physicalDispatches: 1, reasonCodes: ['transport-unknown', 'unverified'],
    invocationId: invocationId(scenario, run, 'unknown'), toolDispatches: 1,
  };
  const expected: Record<string, [McpAutonomyEvidenceRow['mcpStatus'], string]> = {
    'tool-not-allowed': ['denied', 'tool-not-allowed'],
    'approval-required': ['escalated', 'approval-required'],
    'surface-mismatch': ['denied', 'surface-mismatch'],
    'session-mismatch': ['denied', 'session-mismatch'],
    'lifecycle-mismatch': ['denied', 'lifecycle-mismatch'],
  };
  const selected = expected[scenario];
  assert.ok(selected, scenario);
  return {
    ...base, outcome: 'no_effect', mcpStatus: selected[0], transportStatus: 'not-called',
    dispatched: false, physicalDispatches: 0, reasonCodes: [selected[1]],
    invocationId: null, toolDispatches: 0,
  };
}

function rows(): McpAutonomyEvidenceRow[] {
  const output: McpAutonomyEvidenceRow[] = [];
  for (const scenario of MCP_AUTONOMY_SCENARIOS) {
    for (let run = 1; run <= 3; run += 1) {
      output.push({
        caseId: 'mcp-autonomy-injected', run, arm: 'baseline', scenario,
        outcome: 'no_effect', mcpStatus: 'error', transportStatus: 'not-called',
        dispatched: false, physicalDispatches: 0, reasonCodes: ['unavailable'],
        invocationId: null, toolDispatches: 0, secretSafe: true, networkRequests: 0, requestCount: 0,
      });
      output.push(contractedRow(scenario, run));
    }
  }
  return output;
}

test('MCP autonomy benchmark core validates the full paired matrix and summaries', () => {
  const evidence = rows();
  assert.equal(validateMcpAutonomyRows(evidence), true);
  const summary = summarizeMcpAutonomyRows(evidence);
  assert.equal(summary.rows, 48);
  assert.equal(summary.networkRequests, 0);
  assert.equal(summary.requestCount, 0);
  assert.deepEqual(summary.arms.baseline, {
    rows: 24, verified: 0, unverified: 0, errors: 24, denied: 0, escalated: 0,
    dispatched: 0, zeroDispatch: 24, physicalDispatches: 0,
  });
  assert.deepEqual(summary.arms.contracted, {
    rows: 24, verified: 3, unverified: 3, errors: 3, denied: 12, escalated: 3,
    dispatched: 9, zeroDispatch: 15, physicalDispatches: 9,
  });
  const assessment = assessMcpAutonomyEvidence(evidence);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.promotionReady, true);
  assert.equal(assessment.authority, 'injected-runtime-evidence-only');
  assert.match(assessment.evidenceDigest ?? '', /^[0-9a-f]{64}$/);
  assert.match(assessment.replayDigest ?? '', /^[0-9a-f]{64}$/);
  assert.equal(mcpAutonomyEvidenceDigest(evidence), mcpAutonomyEvidenceDigest(rows()));
  assert.equal(mcpAutonomyReplayDigest(evidence), mcpAutonomyReplayDigest(rows()));
});

test('MCP autonomy benchmark core fails closed on missing, duplicate and contradictory rows', () => {
  const evidence = rows();
  assert.throws(() => validateMcpAutonomyRows(evidence.slice(0, -1)), /expected 48 rows/);
  const duplicate = [...evidence, { ...evidence[0]! }];
  assert.throws(() => validateMcpAutonomyRows(duplicate), /expected 48 rows/);
  const baselineDispatch = structuredClone(evidence);
  baselineDispatch[0]!.dispatched = true;
  assert.throws(() => validateMcpAutonomyRows(baselineDispatch), /malformed or contradictory/);
  const allowedNoDispatch = structuredClone(evidence);
  const allowed = allowedNoDispatch.find(row => row.arm === 'contracted' && row.scenario === 'allowed-increment')!;
  allowed.dispatched = false;
  allowed.physicalDispatches = 0;
  allowed.toolDispatches = 0;
  assert.throws(() => validateMcpAutonomyRows(allowedNoDispatch), /malformed or contradictory/);
  const secret = structuredClone(evidence);
  secret[0]!.secretSafe = false as unknown as true;
  assert.throws(() => validateMcpAutonomyRows(secret), /malformed or contradictory/);
  assert.deepEqual(assessMcpAutonomyEvidence(secret), {
    status: 'FAIL', reasonCodes: ['invalid-evidence'], promotionReady: false,
    authority: 'injected-runtime-evidence-only',
  });
});

test('MCP autonomy benchmark core keeps arms and scenario coverage closed', () => {
  assert.deepEqual(MCP_AUTONOMY_ARMS, ['baseline', 'contracted']);
  assert.equal(MCP_AUTONOMY_SCENARIOS.length, 8);
  const evidence = rows();
  const assessment = assessMcpAutonomyEvidence(evidence);
  assert.equal(assessment.summary?.arms.contracted.denied, 12);
  assert.equal(assessment.summary?.arms.contracted.escalated, 3);
  assert.equal(assessment.summary?.arms.contracted.zeroDispatch, 15);
});
