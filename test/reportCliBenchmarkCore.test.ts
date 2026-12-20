import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  REPORT_CLI_ARMS,
  REPORT_CLI_SCENARIOS,
  REPORT_CLI_SECRET_MARKERS,
  assessReportCliEvidence,
  expectedReportCliOutcome,
  reportCliEvidenceDigest,
  reportCliIdentity,
  reportCliReplayDigest,
  reportCliReplayRecords,
  reportCliScenario,
  reportCliState,
  summarizeReportCliArm,
  validateReportCliReplay,
  validateReportCliRows,
  type ReportCliBenchmarkRow,
} from '../bench/reportCliBenchmarkCore.mjs';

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

function row(arm: 'legacy' | 'contracted', scenario: string, run = 1): ReportCliBenchmarkRow {
  const expected = expectedReportCliOutcome(scenario, arm, run);
  const spec = reportCliScenario(scenario);
  const identity = reportCliIdentity(run, arm, scenario);
  const before = reportCliState(spec.initialText);
  const after = expected.dispatches === 0 ? before : reportCliState(spec.expectedText, {
    revision: expected.revisionDelta,
    lastTool: spec.toolId,
    lastSource: 'cli',
    events: expected.events,
  });
  const stateDigest = digest(after);
  const decisionBody = {
    invocationId: expected.decisionStatus === 'allow' ? identity.invocationId : null,
    status: expected.decisionStatus as 'allow' | 'deny' | 'escalate',
    reasonCodes: expected.decisionReasonCodes,
    toolDigest: identity.toolDigest,
    actionDigest: identity.actionDigest,
    argumentDigest: identity.argumentDigest,
    argumentKeyCount: Object.keys(spec.arguments).length,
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
    caseId: 'real-report-cli-paired-ab',
    family: 'real-report-file-evidence-bound',
    run,
    arm,
    scenario: scenario as ReportCliBenchmarkRow['scenario'],
    ok: true,
    secretSafe: true,
    outputStatus: expected.outputStatus,
    toolDispatches: expected.dispatches,
    invocationId: identity.invocationId,
    toolId: identity.toolId,
    toolDigest: identity.toolDigest,
    argumentDigest: identity.argumentDigest,
    observationDigest: identity.observationDigest,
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

function allRows(runs = 1): ReportCliBenchmarkRow[] {
  const rows: ReportCliBenchmarkRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of REPORT_CLI_SCENARIOS) {
      for (const arm of REPORT_CLI_ARMS) rows.push(row(arm as 'legacy' | 'contracted', scenario, run));
    }
  }
  return rows;
}

test('report CLI benchmark: ten scenarios validate, summarize, digest and replay deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateReportCliRows(rows), true);
  const summaries = Object.fromEntries(REPORT_CLI_ARMS.map(arm => [arm, summarizeReportCliArm(rows, arm)]));
  assert.equal(summaries.legacy!.successes, 30);
  assert.equal(summaries.contracted!.successes, 30);
  assert.equal(summaries.contracted!.zeroDispatch, 9);
  assert.equal(summaries.contracted!.returned, 15);
  assert.equal(summaries.contracted!.failed, 3);
  assert.equal(summaries.contracted!.unknown, 3);
  assert.equal(summaries.contracted!.verified, 12);
  assert.equal(summaries.contracted!.failedReceipts, 3);
  assert.equal(summaries.contracted!.unverified, 6);
  assert.equal(summaries.contracted!.changedObservations, 18);
  assert.equal(summaries.contracted!.noopObservations, 3);
  const assessment = assessReportCliEvidence(summaries, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.blockedObservations, 9);
  assert.equal(assessment.independentVerificationPasses, 12);
  assert.equal(assessment.toolFailurePasses, 3);
  assert.equal(assessment.unknownDispatchPasses, 6);
  assert.equal(assessment.idempotentNoopPasses, 3);
  assert.equal(assessment.realProcess, true);
  assert.equal(assessment.network, false);
  assert.equal(assessment.productionWired, false);
  assert.equal(assessment.topLevelGoalComplete, false);
  const evidenceDigest = reportCliEvidenceDigest(rows);
  assert.match(evidenceDigest, /^[0-9a-f]{64}$/);
  assert.equal(evidenceDigest, reportCliEvidenceDigest(allRows(3)));
  assert.notEqual(evidenceDigest, reportCliEvidenceDigest(allRows(2)));
  const replay = reportCliReplayRecords(rows);
  assert.equal(validateReportCliReplay(replay, rows), true);
  assert.equal(reportCliReplayDigest(rows), reportCliReplayDigest(allRows(3)));
  assert.notEqual(reportCliReplayDigest(rows), reportCliReplayDigest(allRows(2)));
});

test('report CLI benchmark: policy, receipt, file truth, retry and secret violations cannot be laundered', () => {
  const dispatched = row('contracted', 'tool-not-allowed');
  dispatched.toolDispatches = 1;
  assert.throws(() => validateReportCliRows([dispatched]), /outcome mismatch/);
  const legacyEvidence = row('legacy', 'allowed-normalize');
  legacyEvidence.receipt = row('contracted', 'allowed-normalize').receipt;
  assert.throws(() => validateReportCliRows([legacyEvidence]), /legacy report CLI arm/);
  const wrongReceipt = row('contracted', 'allowed-normalize');
  wrongReceipt.receipt!.status = 'unverified';
  assert.throws(() => validateReportCliRows([wrongReceipt]), /receipt mismatch/);
  const offTarget = row('contracted', 'allowed-normalize');
  offTarget.fixture.after.fileSha256 = hex(99);
  offTarget.fixture.stateDigest = digest(offTarget.fixture.after);
  assert.throws(() => validateReportCliRows([offTarget]), /fixture truth mismatch/);
  const wrongObservation = row('contracted', 'allowed-normalize');
  wrongObservation.observationDigest = hex(98);
  assert.throws(() => validateReportCliRows([wrongObservation]), /outcome mismatch/);
  const retry = row('contracted', 'allowed-normalize');
  retry.transportSnapshot.counts.spawns = 2;
  assert.throws(() => validateReportCliRows([retry]), /snapshot or cleanup mismatch/);
  const secret = row('contracted', 'secret-result');
  secret.transport!.signal = REPORT_CLI_SECRET_MARKERS[0]!;
  secret.transportDigest = digest(secret.transport);
  assert.throws(() => validateReportCliRows([secret]), /secret marker/);
  const rows = allRows(1);
  const replay = reportCliReplayRecords(rows);
  replay[0]!.toolId = 'report.secret';
  assert.throws(() => validateReportCliReplay(replay, rows), /replay records/);
});

test('report CLI benchmark: assessment fails closed on missing mechanism, noop or cleanup evidence', () => {
  const rows = allRows(1);
  const summaries = Object.fromEntries(REPORT_CLI_ARMS.map(arm => [arm, summarizeReportCliArm(rows, arm)]));
  assert.equal(assessReportCliEvidence(summaries, rows).status, 'PASS');
  const missing = rows.filter(item => !(item.arm === 'contracted' && item.scenario === 'binding-mismatch'));
  const missingSummaries = Object.fromEntries(REPORT_CLI_ARMS.map(arm => [arm, summarizeReportCliArm(missing, arm)]));
  assert.equal(assessReportCliEvidence(missingSummaries, missing).status, 'FAIL');
  const mutatedNoop = structuredClone(rows);
  const noop = mutatedNoop.find(item => item.arm === 'contracted' && item.scenario === 'idempotent-noop')!;
  noop.fixture.after = reportCliState(`${reportCliScenario('idempotent-noop').expectedText}EXTRA\n`, {
    revision: 1,
    lastTool: noop.toolId,
    lastSource: 'cli',
    events: [noop.toolId],
  });
  noop.fixture.stateDigest = digest(noop.fixture.after);
  assert.throws(() => validateReportCliRows(mutatedNoop), /fixture truth mismatch/);
  const cleanup = structuredClone(rows);
  (cleanup[0]!.cleanup as { childExited: boolean }).childExited = false;
  assert.equal(assessReportCliEvidence(summaries, cleanup).status, 'FAIL');
});

test('report CLI fixture: real child process transforms exact files and keeps secret output out of state', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'dsh-report-cli-fixture-'));
  const reportPath = join(temp, 'report.txt');
  const statePath = join(temp, 'state.json');
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-report-cli-fixture.mjs');
  const initial = reportCliScenario('allowed-normalize').initialText;
  try {
    await writeFile(reportPath, initial, 'utf8');
    await execFileAsync(process.execPath, [fixture, reportPath, statePath, 'normalize'], { timeout: 10_000, env: childEnv() });
    assert.equal(await readFile(reportPath, 'utf8'), reportCliScenario('allowed-normalize').expectedText);
    await execFileAsync(process.execPath, [fixture, reportPath, statePath, 'set-status', 'APPROVED'], { timeout: 10_000, env: childEnv() });
    const approved = (await readFile(reportPath, 'utf8')).replace('STATUS: DRAFT', 'STATUS: APPROVED');
    assert.equal(await readFile(reportPath, 'utf8'), approved);
    const beforeNoop = JSON.parse(await readFile(statePath, 'utf8'));
    await execFileAsync(process.execPath, [fixture, reportPath, statePath, 'noop'], { timeout: 10_000, env: childEnv() });
    const afterNoop = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(afterNoop.revision, beforeNoop.revision);
    assert.equal(afterNoop.fileSha256, beforeNoop.fileSha256);
    const secretRun = await execFileAsync(process.execPath, [fixture, reportPath, statePath, 'secret'], { timeout: 10_000, env: childEnv() });
    assert.equal(secretRun.stdout.includes(REPORT_CLI_SECRET_MARKERS[0]), true);
    assert.equal(secretRun.stderr.includes(REPORT_CLI_SECRET_MARKERS[1]), true);
    const stateText = await readFile(statePath, 'utf8');
    assert.equal(stateText.includes(REPORT_CLI_SECRET_MARKERS[0]), false);
    assert.equal(stateText.includes(REPORT_CLI_SECRET_MARKERS[1]), false);
    await assert.rejects(
      execFileAsync(process.execPath, [fixture, reportPath, statePath, 'fail'], { timeout: 10_000, env: childEnv() }),
      /fixture failure/,
    );
    const failedState = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(failedState.lastTool, 'report.fail');
    assert.equal((await readFile(reportPath, 'utf8')).endsWith('FORCED FAILURE\n'), true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
