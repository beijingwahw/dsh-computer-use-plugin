#!/usr/bin/env node
// Offline self-test for the Benchmark Integrity Gate core and CLI.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { auditBenchmarkIntegrity, renderIntegrityMarkdown } from './integrityGateCore.mjs';

let passed = 0;
function ok(condition, label) {
  assert.ok(condition, label);
  passed++;
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  passed++;
}

function task(id = 't1', overrides = {}) {
  return { id, prompt: `complete ${id}`, verify: { checks: [{ kind: 'fileExists', path: `D:/tmp/${id}.txt` }] }, ...overrides };
}
function suite(tasks = [task()], overrides = {}) {
  return {
    integrity: { evaluationChannel: 'independent-local', agentControlledEvaluator: false, goldArtifacts: [{ path: 'D:/gold/answer.json', agentVisible: false }] },
    tasks,
    ...overrides,
  };
}
function record(id = 't1', overrides = {}) {
  return { id, pass: true, toolCalls: ['click_mouse'], verify: { pass: true, channel: 'independent-local', channelError: false }, ...overrides };
}
function report(records = [record()], overrides = {}) {
  const summary = {
    total: records.length,
    pass: records.filter(item => item.pass === true).length,
    fail: records.filter(item => item.pass === false).length,
    unknown: records.filter(item => item.pass === undefined).length,
  };
  return { evaluationChannel: 'independent-local', agentMode: 'active', integrity: { evaluatorAgentControlled: false, goldArtifactsAccessibleToAgent: false }, summary, results: records, ...overrides };
}
function has(audit, code) {
  return audit.violations.some(item => item.code === code);
}

const valid = auditBenchmarkIntegrity({ suite: suite(), report: report() });
eq(valid.ok, true, 'valid independently verified report passes');
eq(valid.summary.independentE2Passes, 1, 'valid pass counts as independent E2');
ok(renderIntegrityMarkdown(valid).includes('PASS'), 'markdown renders pass');

const nullAgent = auditBenchmarkIntegrity({ suite: suite(), report: report([record()], { agentMode: 'null' }) });
eq(nullAgent.summary.nullAgent, true, 'explicit null-agent detected');
ok(has(nullAgent, 'null-agent-scored'), 'null-agent cannot score');

const zeroAction = auditBenchmarkIntegrity({ suite: suite(), report: report([record('t1', { toolCalls: [], events: [] })], { agentMode: undefined }) });
ok(has(zeroAction, 'null-agent-scored'), 'inferred zero-action null-agent cannot score');
ok(has(zeroAction, 'pass-without-agent-actions'), 'zero-action pass rejected');

const missing = auditBenchmarkIntegrity({ suite: suite([task('t1'), task('t2')]), report: report([record('t1')], { summary: { total: 2, pass: 1, fail: 0, unknown: 1 } }) });
eq(missing.summary.missingTaskIds, ['t2'], 'missing task stays in denominator');
ok(has(missing, 'report-task-missing'), 'missing task violates integrity');

const extra = auditBenchmarkIntegrity({ suite: suite(), report: report([record('t1'), record('extra')]) });
eq(extra.summary.extraTaskIds, ['extra'], 'extra task is reported');
ok(has(extra, 'report-task-extra'), 'extra task violates integrity');

for (const overrides of [{ harnessError: 'rpc' }, { timedOut: true }, { turnErrors: 1 }]) {
  const audit = auditBenchmarkIntegrity({ suite: suite(), report: report([record('t1', overrides)]) });
  ok(has(audit, 'crash-or-timeout-pass'), `crash/timeout pass rejected: ${JSON.stringify(overrides)}`);
}

const noE2 = auditBenchmarkIntegrity({ suite: suite([task('t1', { verify: undefined })]), report: report() });
ok(has(noE2, 'pass-without-independent-e2'), 'pass without suite E2 rejected');

const controlled = auditBenchmarkIntegrity({ suite: suite(), report: report([record()], { evaluationChannel: 'agent-self-report', integrity: { evaluatorAgentControlled: true, goldArtifactsAccessibleToAgent: false } }) });
ok(has(controlled, 'report-evaluation-channel'), 'agent-controlled channel rejected');
ok(has(controlled, 'report-evaluator-agent-controlled'), 'agent-controlled evaluator rejected');

const goldLeak = auditBenchmarkIntegrity({ suite: suite([task('t1', { prompt: 'read D:/gold/answer.json' })]), report: report() });
ok(has(goldLeak, 'gold-path-agent-visible'), 'gold path in prompt rejected');

const malformed = auditBenchmarkIntegrity(null);
eq(malformed.ok, false, 'malformed input fails closed');
ok(malformed.violations.length > 0, 'malformed input emits violations');

const fixture = mkdtempSync(join(tmpdir(), 'bench-integrity-'));
try {
  const suiteFile = join(fixture, 'suite.json');
  const reportFile = join(fixture, 'report.json');
  const jsonOut = join(fixture, 'audit.json');
  const mdOut = join(fixture, 'audit.md');
  writeFileSync(suiteFile, JSON.stringify(suite()));
  writeFileSync(reportFile, JSON.stringify(report()));
  const cli = fileURLToPath(new URL('./integrity-gate.mjs', import.meta.url));
  const pass = spawnSync(process.execPath, [cli, suiteFile, reportFile, '--json', jsonOut, '--md', mdOut], { encoding: 'utf8' });
  eq(pass.status, 0, 'CLI valid report exits 0');
  eq(JSON.parse(readFileSync(jsonOut, 'utf8')).ok, true, 'CLI JSON output is valid');
  ok(readFileSync(mdOut, 'utf8').includes('PASS'), 'CLI markdown output is valid');

  writeFileSync(reportFile, JSON.stringify(report([record()], { agentMode: 'null' })));
  const fail = spawnSync(process.execPath, [cli, suiteFile, reportFile], { encoding: 'utf8' });
  eq(fail.status, 1, 'CLI invalid report exits 1');
  ok(JSON.parse(fail.stdout).violations.some(item => item.code === 'null-agent-scored'), 'CLI reports null-agent violation');
} finally {
  rmSync(fixture, { recursive: true, force: true });
}

console.log(`# benchmark integrity selftest: pass=${passed} fail=0`);
