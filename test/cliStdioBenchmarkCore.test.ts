import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  CLI_STDIO_ARMS,
  CLI_STDIO_SCENARIOS,
  CLI_STDIO_SECRET_MARKERS,
  assessCliStdioEvidence,
  cliStdioEvidenceDigest,
  cliStdioIdentity,
  cliStdioReplayDigest,
  cliStdioReplayRecords,
  cliStdioScenario,
  expectedCliStdioOutcome,
  summarizeCliStdioArm,
  validateCliStdioReplay,
  validateCliStdioRows,
  type CliStdioBenchmarkRow,
} from '../bench/cliStdioBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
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

function row(arm: 'legacy' | 'contracted', scenario: string, run = 1): CliStdioBenchmarkRow {
  const expected = expectedCliStdioOutcome(scenario, arm);
  const identity = cliStdioIdentity(run, arm, scenario);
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
    argumentKeyCount: Object.keys(cliStdioScenario(scenario).arguments).length,
    argumentBytes: 12,
    sensitiveArguments: false,
    createdAt: 100,
    expiresAt: 1000,
  };
  const decision = arm === 'legacy' ? null : { ...decisionBody, digest: digest(decisionBody) };
  const transport = expected.dispatches === 0 ? null : {
    status: expected.transportStatus as 'returned' | 'failed' | 'unknown',
    reasonCode: expected.transportReasonCode!,
    exitCode: expected.transportStatus === 'returned' ? 0 : expected.transportStatus === 'failed' ? 7 : null,
    signal: null,
    stdoutDigest: hex(3),
    stdoutBytes: 10,
    stderrDigest: scenario === 'secret-result' || scenario === 'tool-error' ? hex(4) : null,
    stderrBytes: scenario === 'secret-result' || scenario === 'tool-error' ? 42 : 0,
    resultDigest: hex(5),
    resultBytes: 10,
    revision: hex(6),
    observedAt: 200,
    evidenceRefs: [],
  };
  const receiptBody = {
    invocationId: identity.invocationId,
    source: (expected.receiptStatus === 'unverified' ? 'synthetic-fallback' : 'independent-observer') as 'independent-observer' | 'synthetic-fallback',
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
    enabled: true as const,
    state: 'closed' as const,
    closed: true as const,
    childPid: null,
    allowedLaunchDigests: [hex(7)],
    limits: { timeoutMs: 100, maxStdoutBytes: 1_048_576, maxStderrBytes: 1_048_576 },
    counts: {
      invocations: expected.dispatches,
      spawns: expected.dispatches,
      returned: expected.transportStatus === 'returned' ? 1 : 0,
      failed: expected.transportStatus === 'failed' ? 1 : 0,
      unknown: expected.transportStatus === 'unknown' ? 1 : 0,
      timeouts: scenario === 'timeout' ? 1 : 0,
      outputLimits: 0,
      processExits: expected.dispatches,
      stdoutBytes: expected.dispatches * 10,
      stderrBytes: scenario === 'secret-result' || scenario === 'tool-error' ? 42 : 0,
    },
  };
  return {
    caseId: 'local-cli-stdio-paired-ab',
    family: 'local-cli-stdio-evidence-bound',
    run,
    arm,
    scenario: scenario as CliStdioBenchmarkRow['scenario'],
    ok: true,
    secretSafe: true,
    outputStatus: expected.outputStatus,
    toolDispatches: expected.dispatches,
    invocationId: identity.invocationId,
    toolId: identity.toolId,
    toolDigest: identity.toolDigest,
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

function allRows(runs = 1): CliStdioBenchmarkRow[] {
  const rows: CliStdioBenchmarkRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of CLI_STDIO_SCENARIOS) {
      for (const arm of CLI_STDIO_ARMS) rows.push(row(arm, scenario, run));
    }
  }
  return rows;
}

test('CLI stdio benchmark: ten scenarios validate, summarize, digest and replay deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateCliStdioRows(rows), true);
  const summaries = Object.fromEntries(CLI_STDIO_ARMS.map(arm => [arm, summarizeCliStdioArm(rows, arm)]));
  assert.equal(summaries.legacy!.successes, 30);
  assert.equal(summaries.contracted!.successes, 30);
  assert.equal(summaries.contracted!.zeroDispatch, 15);
  assert.equal(summaries.contracted!.returned, 9);
  assert.equal(summaries.contracted!.failed, 3);
  assert.equal(summaries.contracted!.unknown, 3);
  assert.equal(summaries.contracted!.verified, 6);
  assert.equal(summaries.contracted!.failedReceipts, 3);
  assert.equal(summaries.contracted!.unverified, 6);
  const assessment = assessCliStdioEvidence(summaries, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.blockedObservations, 15);
  assert.equal(assessment.independentVerificationPasses, 6);
  assert.equal(assessment.toolFailurePasses, 3);
  assert.equal(assessment.unknownDispatchPasses, 6);
  assert.equal(assessment.realProcess, true);
  assert.equal(assessment.network, false);
  assert.equal(assessment.productionWired, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  const evidenceDigest = cliStdioEvidenceDigest(rows);
  assert.match(evidenceDigest, /^[0-9a-f]{64}$/);
  assert.equal(evidenceDigest, cliStdioEvidenceDigest(allRows(3)));
  assert.notEqual(evidenceDigest, cliStdioEvidenceDigest(allRows(2)));
  const replay = cliStdioReplayRecords(rows);
  assert.equal(validateCliStdioReplay(replay, rows), true);
  assert.equal(cliStdioReplayDigest(rows), cliStdioReplayDigest(allRows(3)));
  assert.notEqual(cliStdioReplayDigest(rows), cliStdioReplayDigest(allRows(2)));
});

test('CLI stdio benchmark: policy, receipt, fixture, retry and secret violations cannot be laundered', () => {
  const dispatched = row('contracted', 'tool-not-allowed');
  dispatched.toolDispatches = 1;
  assert.throws(() => validateCliStdioRows([dispatched]), /outcome mismatch/);
  const legacyEvidence = row('legacy', 'allowed-increment');
  legacyEvidence.receipt = row('contracted', 'allowed-increment').receipt;
  assert.throws(() => validateCliStdioRows([legacyEvidence]), /legacy CLI stdio arm/);
  const wrongReceipt = row('contracted', 'allowed-increment');
  wrongReceipt.receipt!.status = 'unverified';
  assert.throws(() => validateCliStdioRows([wrongReceipt]), /receipt mismatch/);
  const offTarget = row('contracted', 'allowed-increment');
  offTarget.fixture.after.lastTool = 'cli.secret';
  assert.throws(() => validateCliStdioRows([offTarget]), /fixture truth mismatch/);
  const retry = row('contracted', 'allowed-increment');
  retry.transportSnapshot.counts.spawns = 2;
  assert.throws(() => validateCliStdioRows([retry]), /snapshot or cleanup mismatch/);
  const secret = row('contracted', 'secret-result');
  secret.transport!.signal = CLI_STDIO_SECRET_MARKERS[0]!;
  secret.transportDigest = digest(secret.transport);
  assert.throws(() => validateCliStdioRows([secret]), /secret marker/);
  const rows = allRows(1);
  const replay = cliStdioReplayRecords(rows);
  replay[0]!.toolId = 'cli.secret';
  assert.throws(() => validateCliStdioReplay(replay, rows), /replay records/);
});

test('CLI stdio benchmark: assessment fails closed on missing mechanism or cleanup evidence', () => {
  const rows = allRows(1);
  const summaries = Object.fromEntries(CLI_STDIO_ARMS.map(arm => [arm, summarizeCliStdioArm(rows, arm)]));
  assert.equal(assessCliStdioEvidence(summaries, rows).status, 'PASS');
  const missing = rows.filter(item => !(item.arm === 'contracted' && item.scenario === 'lifecycle-mismatch'));
  const missingSummaries = Object.fromEntries(CLI_STDIO_ARMS.map(arm => [arm, summarizeCliStdioArm(missing, arm)]));
  assert.equal(assessCliStdioEvidence(missingSummaries, missing).status, 'FAIL');
  const cleanup = structuredClone(rows);
  (cleanup[0]!.cleanup as { childExited: boolean }).childExited = false;
  assert.equal(assessCliStdioEvidence(summaries, cleanup).status, 'FAIL');
});

test('CLI shared fixture: local child process records independent state and secret output stays out of state', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-cli-stdio-fixture-'));
  const statePath = join(temp, 'state.json');
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-cli-shared-fixture.mjs');
  try {
    await execFileAsync(process.execPath, [fixture, statePath, 'increment-by', '2'], { timeout: 10_000, env: childEnv() });
    const secretRun = await execFileAsync(process.execPath, [fixture, statePath, 'secret'], { timeout: 10_000, env: childEnv() });
    assert.equal(secretRun.stdout.includes(CLI_STDIO_SECRET_MARKERS[0]), true);
    assert.equal(secretRun.stderr.includes(CLI_STDIO_SECRET_MARKERS[1]), true);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(state.count, 3);
    assert.equal(state.revision, 2);
    assert.equal(state.lastTool, 'cli.secret');
    assert.equal(state.lastSource, 'cli');
    assert.deepEqual(state.events, ['cli.increment_by', 'cli.secret']);
    assert.equal(JSON.stringify(state).includes(CLI_STDIO_SECRET_MARKERS[0]), false);
    assert.equal(cliStdioScenario('secret-result').toolId, 'cli.secret');
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
