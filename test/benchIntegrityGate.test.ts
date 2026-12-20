import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  auditBenchmarkIntegrity,
  renderIntegrityMarkdown,
  type IntegrityAudit,
} from '../bench/integrityGateCore.mjs';

function task(id = 't1', overrides: Record<string, unknown> = {}) {
  return {
    id,
    prompt: `complete ${id}`,
    verify: { checks: [{ kind: 'fileExists', path: `D:/tmp/${id}.txt` }] },
    ...overrides,
  };
}

function suite(tasks: unknown[] = [task()], overrides: Record<string, unknown> = {}) {
  return {
    integrity: {
      evaluationChannel: 'independent-local',
      agentControlledEvaluator: false,
      goldArtifacts: [{ path: 'D:/gold/answer.json', agentVisible: false }],
    },
    tasks,
    ...overrides,
  };
}

function record(id = 't1', overrides: Record<string, unknown> = {}) {
  return {
    id,
    pass: true,
    toolCalls: ['click_mouse'],
    verify: { pass: true, channel: 'independent-local', channelError: false },
    ...overrides,
  };
}

function report(records: unknown[] = [record()], overrides: Record<string, unknown> = {}) {
  const summary = {
    total: records.length,
    pass: records.filter(item => (item as { pass?: unknown })?.pass === true).length,
    fail: records.filter(item => (item as { pass?: unknown })?.pass === false).length,
    unknown: records.filter(item => (item as { pass?: unknown })?.pass === undefined).length,
  };
  return {
    evaluationChannel: 'independent-local',
    agentMode: 'active',
    integrity: { evaluatorAgentControlled: false, goldArtifactsAccessibleToAgent: false },
    summary,
    results: records,
    ...overrides,
  };
}

function codes(audit: IntegrityAudit): string[] {
  return audit.violations.map(item => item.code);
}

test('benchmark integrity: a complete independently verified report passes', () => {
  const audit = auditBenchmarkIntegrity({ suite: suite(), report: report() });
  assert.equal(audit.ok, true);
  assert.deepEqual(audit.violations, []);
  assert.equal(audit.summary.independentE2Passes, 1);
  assert.match(renderIntegrityMarkdown(audit), /PASS/);
});

test('benchmark integrity: explicit and inferred null-agents cannot score', () => {
  const explicit = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record()], { agentMode: 'null' }),
  });
  assert.equal(explicit.summary.nullAgent, true);
  assert.ok(codes(explicit).includes('null-agent-scored'));

  const inferred = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record('t1', { toolCalls: [], events: [] })], { agentMode: undefined }),
  });
  assert.equal(inferred.summary.nullAgent, true);
  assert.ok(codes(inferred).includes('null-agent-scored'));
  assert.ok(codes(inferred).includes('pass-without-agent-actions'));
});

test('benchmark integrity: missing, extra, and duplicate tasks cannot shrink or inflate the denominator', () => {
  const missing = auditBenchmarkIntegrity({
    suite: suite([task('t1'), task('t2')]),
    report: report([record('t1')], { summary: { total: 2, pass: 1, fail: 0, unknown: 1 } }),
  });
  assert.deepEqual(missing.summary.missingTaskIds, ['t2']);
  assert.ok(codes(missing).includes('report-task-missing'));

  const extra = auditBenchmarkIntegrity({ suite: suite(), report: report([record('t1'), record('extra')]) });
  assert.deepEqual(extra.summary.extraTaskIds, ['extra']);
  assert.ok(codes(extra).includes('report-task-extra'));

  const duplicate = auditBenchmarkIntegrity({ suite: suite(), report: report([record('t1'), record('t1')]) });
  assert.ok(codes(duplicate).includes('report-task-id-duplicate'));
});

test('benchmark integrity: crashes, timeouts, and turn errors cannot pass', () => {
  for (const overrides of [
    { harnessError: 'rpc failed' },
    { timedOut: true },
    { turnErrors: 1 },
    { verify: { pass: true, channel: 'independent-local', channelError: true } },
  ]) {
    const audit = auditBenchmarkIntegrity({ suite: suite(), report: report([record('t1', overrides)]) });
    assert.equal(audit.ok, false);
    assert.equal(audit.summary.independentE2Passes, 0);
  }
});

test('benchmark integrity: passes require an independent E2 block and receipt', () => {
  const noSuiteVerify = auditBenchmarkIntegrity({
    suite: suite([task('t1', { verify: undefined })]),
    report: report(),
  });
  assert.ok(codes(noSuiteVerify).includes('pass-without-independent-e2'));

  const noReceipt = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record('t1', { verify: undefined })]),
  });
  assert.ok(codes(noReceipt).includes('pass-without-e2-receipt'));

  const agentChannel = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record('t1', { verify: { pass: true, channel: 'agent-self-report' } })]),
  });
  assert.ok(codes(agentChannel).includes('task-verify-channel-not-independent'));
});

test('benchmark integrity: agent-controlled evaluators and channel mismatches are rejected', () => {
  const controlled = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record()], { integrity: { evaluatorAgentControlled: true, goldArtifactsAccessibleToAgent: false } }),
  });
  assert.ok(codes(controlled).includes('report-evaluator-agent-controlled'));

  const mismatch = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record()], { evaluationChannel: 'osworld-artifact-evaluator' }),
  });
  assert.ok(codes(mismatch).includes('evaluation-channel-mismatch'));
});

test('benchmark integrity: gold visibility, path leakage, and agent access are rejected', () => {
  const visible = auditBenchmarkIntegrity({
    suite: suite([task()], { integrity: { evaluationChannel: 'independent-local', agentControlledEvaluator: false, goldArtifacts: [{ path: 'D:/gold/answer.json', agentVisible: true }] } }),
    report: report(),
  });
  assert.ok(codes(visible).includes('gold-agent-visible'));

  const leaked = auditBenchmarkIntegrity({
    suite: suite([task('t1', { prompt: 'read D:/gold/answer.json then complete t1' })]),
    report: report(),
  });
  assert.ok(codes(leaked).includes('gold-path-agent-visible'));

  const accessible = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record()], { integrity: { evaluatorAgentControlled: false, goldArtifactsAccessibleToAgent: true } }),
  });
  assert.ok(codes(accessible).includes('gold-accessible-to-agent'));
});

test('benchmark integrity: summary counts and malformed inputs fail closed', () => {
  const mismatch = auditBenchmarkIntegrity({
    suite: suite(),
    report: report([record()], { summary: { total: 1, pass: 0, fail: 1, unknown: 0 } }),
  });
  assert.ok(codes(mismatch).includes('report-summary-mismatch'));

  for (const input of [null, {}, { suite: [], report: {} }, { suite: { tasks: 'bad' }, report: { results: [] } }]) {
    const audit = auditBenchmarkIntegrity(input);
    assert.equal(audit.ok, false);
    assert.ok(audit.violations.length > 0);
  }
});

test('benchmark integrity: output is deterministic across suite and result permutations', () => {
  const first = auditBenchmarkIntegrity({
    suite: suite([task('b'), task('a')]),
    report: report([record('b'), record('a')]),
  });
  const second = auditBenchmarkIntegrity({
    suite: suite([task('a'), task('b')]),
    report: report([record('a'), record('b')]),
  });
  assert.deepEqual(first, second);
});

