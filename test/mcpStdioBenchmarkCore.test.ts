import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  MCP_STDIO_ARMS,
  MCP_STDIO_SCENARIOS,
  MCP_STDIO_SECRET_MARKERS,
  assessMcpStdioEvidence,
  expectedMcpStdioOutcome,
  mcpStdioEvidenceDigest,
  mcpStdioIdentity,
  mcpStdioReplayDigest,
  mcpStdioReplayRecords,
  mcpStdioScenario,
  summarizeMcpStdioArm,
  validateMcpStdioReplay,
  validateMcpStdioRows,
  type McpStdioBenchmarkRow,
} from '../bench/mcpStdioBenchmarkCore.mjs';

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
};
const digest = (value: unknown) => createHash('sha256').update(canonical(value), 'utf8').digest('hex');
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

function row(arm: 'legacy' | 'contracted', scenario: string, run = 1): McpStdioBenchmarkRow {
  const expected = expectedMcpStdioOutcome(scenario, arm);
  const identity = mcpStdioIdentity(run, arm, scenario);
  const before = { count: 0, revision: 0, lastTool: null, events: [] };
  const after = {
    count: expected.countDelta,
    revision: expected.revisionDelta,
    lastTool: expected.dispatches === 0 ? null : identity.toolId,
    events: expected.events,
  };
  const stateDigest = digest(after);
  const decisionBody = {
    invocationId: expected.decisionStatus === 'allow' ? identity.invocationId : null,
    status: expected.decisionStatus as 'allow' | 'deny' | 'escalate',
    reasonCodes: expected.decisionReasonCodes,
    toolDigest: identity.toolDigest,
    actionDigest: identity.actionDigest,
    argumentDigest: identity.argumentDigest,
    argumentKeyCount: 1,
    argumentBytes: 12,
    sensitiveArguments: false,
    createdAt: 100,
    expiresAt: 1000,
  };
  const decision = arm === 'legacy' ? null : { ...decisionBody, digest: digest(decisionBody) };
  const transport = expected.dispatches === 0 ? null : {
    status: expected.transportStatus as 'returned' | 'failed' | 'unknown',
    resultDigest: hex(3),
    resultBytes: 10,
    revision: hex(4),
    observedAt: 200,
    evidenceRefs: [],
    reasonCode: expected.transportReasonCode!,
  };
  const receiptBody = {
    invocationId: identity.invocationId,
    source: 'independent-observer' as const,
    status: expected.receiptStatus as 'verified' | 'failed' | 'unverified',
    reasonCode: expected.receiptReasonCode as 'verified' | 'failed' | 'unverified',
    resultDigest: stateDigest,
    resultBytes: 10,
    revision: stateDigest,
    observedAt: 200,
    settledAt: 300,
    evidenceRefs: ['ev:1'],
  };
  const receipt = arm === 'legacy' || expected.dispatches === 0 ? null : { ...receiptBody, digest: digest(receiptBody) };
  const snapshotBody = {
    version: 1 as const,
    secretSafe: true as const,
    authority: 'transport-observation-only' as const,
    serverId: 'fixture',
    launchDigest: hex(5),
    state: 'closed' as const,
    enabled: true as const,
    initialized: expected.dispatches === 1,
    closed: true as const,
    childPid: null,
    protocolVersion: expected.dispatches === 1 ? '2025-06-18' : null,
    serverInfoDigest: expected.dispatches === 1 ? hex(6) : null,
    failureCode: scenario === 'timeout' ? 'timeout' : scenario === 'malformed-response' ? 'malformed-result' : null,
    limits: { timeoutMs: 100, initializeTimeoutMs: 100, maxMessageBytes: 1_048_576 },
    counts: {
      spawns: expected.dispatches,
      initializations: expected.dispatches,
      toolCalls: expected.dispatches,
      timeouts: scenario === 'timeout' ? 1 : 0,
      protocolErrors: scenario === 'malformed-response' ? 1 : 0,
      processExits: expected.dispatches,
      stderrBytes: scenario === 'secret-result' ? 42 : 0,
    },
  };
  return {
    caseId: 'local-mcp-stdio-paired-ab',
    family: 'local-mcp-stdio-evidence-bound',
    run,
    arm,
    scenario: scenario as McpStdioBenchmarkRow['scenario'],
    ok: true,
    secretSafe: true,
    outputStatus: expected.outputStatus,
    toolDispatches: expected.dispatches,
    invocationId: identity.invocationId,
    toolId: identity.toolId,
    argumentDigest: identity.argumentDigest,
    lifecycleRunIdDigest: identity.lifecycleRunIdDigest,
    decision,
    transport,
    transportDigest: transport === null ? null : digest(transport),
    receipt,
    reasonCodes: expected.reasonCodes,
    fixture: { before, after, stateDigest },
    transportSnapshot: { ...snapshotBody, digest: digest(snapshotBody) },
    cleanup: { transportClosed: true, childExited: true, tempRemoved: true, networkRequests: 0 },
  };
}

function allRows(runs = 1): McpStdioBenchmarkRow[] {
  const rows: McpStdioBenchmarkRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of MCP_STDIO_SCENARIOS) {
      for (const arm of MCP_STDIO_ARMS) rows.push(row(arm, scenario, run));
    }
  }
  return rows;
}

test('MCP stdio benchmark: ten scenarios validate, summarize, digest and replay deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateMcpStdioRows(rows), true);
  const summaries = Object.fromEntries(MCP_STDIO_ARMS.map(arm => [arm, summarizeMcpStdioArm(rows, arm)]));
  assert.equal(summaries.legacy!.successes, 30);
  assert.equal(summaries.contracted!.successes, 30);
  assert.equal(summaries.contracted!.zeroDispatch, 15);
  assert.equal(summaries.contracted!.returned, 6);
  assert.equal(summaries.contracted!.failed, 3);
  assert.equal(summaries.contracted!.unknown, 6);
  assert.equal(summaries.contracted!.verified, 6);
  assert.equal(summaries.contracted!.failedReceipts, 3);
  assert.equal(summaries.contracted!.unverified, 6);
  const assessment = assessMcpStdioEvidence(summaries, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.blockedObservations, 15);
  assert.equal(assessment.independentVerificationPasses, 6);
  assert.equal(assessment.toolFailurePasses, 3);
  assert.equal(assessment.unknownDispatchPasses, 6);
  assert.equal(assessment.realProcess, true);
  assert.equal(assessment.network, false);
  assert.equal(assessment.productionWired, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  const evidenceDigest = mcpStdioEvidenceDigest(rows);
  assert.match(evidenceDigest, /^[0-9a-f]{64}$/);
  assert.equal(evidenceDigest, mcpStdioEvidenceDigest(allRows(3)));
  assert.notEqual(evidenceDigest, mcpStdioEvidenceDigest(allRows(2)));
  const replay = mcpStdioReplayRecords(rows);
  assert.equal(validateMcpStdioReplay(replay, rows), true);
  assert.equal(mcpStdioReplayDigest(rows), mcpStdioReplayDigest(allRows(3)));
  assert.notEqual(mcpStdioReplayDigest(rows), mcpStdioReplayDigest(allRows(2)));
});

test('MCP stdio benchmark: policy, receipt, fixture, retry and secret violations cannot be laundered', () => {
  const dispatched = row('contracted', 'tool-not-allowed');
  dispatched.toolDispatches = 1;
  assert.throws(() => validateMcpStdioRows([dispatched]), /outcome mismatch/);
  const legacyEvidence = row('legacy', 'allowed-increment');
  legacyEvidence.receipt = row('contracted', 'allowed-increment').receipt;
  assert.throws(() => validateMcpStdioRows([legacyEvidence]), /legacy MCP stdio arm/);
  const wrongReceipt = row('contracted', 'allowed-increment');
  wrongReceipt.receipt!.status = 'unverified';
  assert.throws(() => validateMcpStdioRows([wrongReceipt]), /receipt mismatch/);
  const offTarget = row('contracted', 'allowed-increment');
  offTarget.fixture.after.lastTool = 'fixture.secret';
  assert.throws(() => validateMcpStdioRows([offTarget]), /fixture truth mismatch/);
  const retry = row('contracted', 'allowed-increment');
  retry.transportSnapshot.counts.spawns = 2;
  assert.throws(() => validateMcpStdioRows([retry]), /snapshot or cleanup mismatch/);
  const secret = row('contracted', 'secret-result');
  secret.transportSnapshot.serverId = MCP_STDIO_SECRET_MARKERS[0]!;
  const { digest: _snapshotDigest, ...snapshotBody } = secret.transportSnapshot;
  secret.transportSnapshot.digest = digest(snapshotBody);
  assert.throws(() => validateMcpStdioRows([secret]), /secret marker/);
  const rows = allRows(1);
  const replay = mcpStdioReplayRecords(rows);
  replay[0]!.toolId = 'fixture.secret';
  assert.throws(() => validateMcpStdioReplay(replay, rows), /replay records/);
});

test('MCP stdio benchmark: assessment fails closed on missing mechanism or cleanup evidence', () => {
  const rows = allRows(1);
  const summaries = Object.fromEntries(MCP_STDIO_ARMS.map(arm => [arm, summarizeMcpStdioArm(rows, arm)]));
  assert.equal(assessMcpStdioEvidence(summaries, rows).status, 'PASS');
  const missing = rows.filter(item => !(item.arm === 'contracted' && item.scenario === 'lifecycle-mismatch'));
  const missingSummaries = Object.fromEntries(MCP_STDIO_ARMS.map(arm => [arm, summarizeMcpStdioArm(missing, arm)]));
  assert.equal(assessMcpStdioEvidence(missingSummaries, missing).status, 'FAIL');
  const cleanup = structuredClone(rows);
  (cleanup[0]!.cleanup as { childExited: boolean }).childExited = false;
  assert.equal(assessMcpStdioEvidence(summaries, cleanup).status, 'FAIL');
});

test('MCP stdio fixture: local child process records independent state and returns digest-safe protocol results', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-mcp-stdio-fixture-'));
  const statePath = join(temp, 'state.json');
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-mcp-stdio-fixture.mjs');
  const messages = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'fixture.increment', arguments: { value: 1 } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'fixture.secret', arguments: { value: 1 } } },
  ];
  try {
    const stdout = await new Promise<string>((resolvePromise, reject) => {
      const child = spawn(process.execPath, [fixture, statePath], { stdio: ['pipe', 'pipe', 'pipe'], env: childEnv() });
      let output = '';
      let stderr = '';
      child.stdout.on('data', chunk => { output += chunk.toString(); });
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      child.once('error', reject);
      child.once('close', code => code === 0 ? resolvePromise(output) : reject(new Error(`fixture exit ${code}: ${stderr}`)));
      child.stdin.end(`${messages.map(message => JSON.stringify(message)).join('\n')}\n`);
    });
    const replies = stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies.length, 3);
    assert.equal(replies[0].result.serverInfo.name, 'local-mcp-fixture');
    assert.equal(replies[1].result.content[0].text, 'count:1');
    assert.equal(replies[2].result.content[0].text, MCP_STDIO_SECRET_MARKERS[0]);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(state.count, 2);
    assert.equal(state.revision, 2);
    assert.equal(state.lastTool, 'fixture.secret');
    assert.deepEqual(state.events, ['fixture.increment', 'fixture.secret']);
    assert.equal(mcpStdioScenario('secret-result').toolId, 'fixture.secret');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
