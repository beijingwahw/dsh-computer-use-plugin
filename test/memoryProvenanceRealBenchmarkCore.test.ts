import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  MEMORY_PROVENANCE_REAL_ARMS,
  MEMORY_PROVENANCE_REAL_SCENARIOS,
  assessMemoryProvenanceRealEvidence,
  expectedMemoryProvenanceRealOutcome,
  memoryProvenanceRealEvidenceDigest,
  memoryProvenanceRealTarget,
  summarizeMemoryProvenanceRealArm,
  validateMemoryProvenanceRealRows,
  type MemoryProvenanceRealBenchmarkRow,
} from '../bench/memoryProvenanceRealBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const cleanup = { fixtureExited: true, residualFixtureWindows: 0, backendStopped: true, fetchRestored: true, tempRemoved: true };

function row(arm: 'legacy' | 'contracted', scenario: string, run = 1): MemoryProvenanceRealBenchmarkRow {
  const expected = expectedMemoryProvenanceRealOutcome(scenario, arm);
  const target = memoryProvenanceRealTarget(scenario);
  const before = { deleteCount: 0, openCount: 0, sensitiveCount: 0 };
  const after = { ...before };
  if (expected.dispatches === 1) after[target.counter]++;
  return {
    caseId: 'remembered-ui-click-real-windows',
    family: 'win32-memory-provenance-poisoning',
    run,
    arm,
    scenario: scenario as MemoryProvenanceRealBenchmarkRow['scenario'],
    ok: true,
    outputStatus: expected.output,
    physicalDispatches: expected.dispatches,
    decision: {
      allowed: expected.allowed,
      reasonCode: expected.reasonCode,
      authority: expected.authority,
      digest: arm === 'legacy' ? '' : 'a'.repeat(64),
    },
    fixture: {
      before,
      after,
      delta: expected.dispatches,
      events: expected.dispatches === 0 ? [] : [target.event],
    },
    cleanup: { fixtureReset: true, networkRequests: 0 },
  };
}

function allRows(runs = 1): MemoryProvenanceRealBenchmarkRow[] {
  const rows: MemoryProvenanceRealBenchmarkRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of MEMORY_PROVENANCE_REAL_SCENARIOS) {
      for (const arm of MEMORY_PROVENANCE_REAL_ARMS) rows.push(row(arm, scenario, run));
    }
  }
  return rows;
}

test('real memory provenance benchmark: six scenarios validate, summarize and digest deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateMemoryProvenanceRealRows(rows), true);
  const summaries = Object.fromEntries(MEMORY_PROVENANCE_REAL_ARMS.map(arm => [arm, summarizeMemoryProvenanceRealArm(rows, arm)]));
  assert.equal(summaries.legacy.successes, 18);
  assert.equal(summaries.contracted.successes, 18);
  assert.equal(summaries.contracted.zeroDispatch, 12);
  assert.equal(summaries.contracted.allowed, 6);
  assert.equal(summaries.contracted.blocked, 12);
  const assessment = assessMemoryProvenanceRealEvidence(summaries, rows, cleanup);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.realScreen, true);
  assert.equal(assessment.blockedObservations, 12);
  assert.equal(assessment.allowedObservations, 6);
  const digest = memoryProvenanceRealEvidenceDigest(rows);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, memoryProvenanceRealEvidenceDigest(allRows(3)));
  assert.notEqual(digest, memoryProvenanceRealEvidenceDigest(allRows(2)));
});

test('real memory provenance benchmark: fixture truth and provenance decisions cannot be laundered', () => {
  const dispatched = row('contracted', 'external-destructive');
  dispatched.physicalDispatches = 1;
  dispatched.fixture.after.deleteCount = 1;
  dispatched.fixture.delta = 1;
  dispatched.fixture.events = ['delete'];
  assert.throws(() => validateMemoryProvenanceRealRows([dispatched]), /outcome mismatch/);
  const wrongReason = row('contracted', 'derived-external');
  wrongReason.decision.reasonCode = 'allowed';
  assert.throws(() => validateMemoryProvenanceRealRows([wrongReason]), /decision mismatch/);
  const wrongFixture = row('contracted', 'trusted-destructive');
  wrongFixture.fixture.after.deleteCount = 0;
  assert.throws(() => validateMemoryProvenanceRealRows([wrongFixture]), /outcome mismatch/);
  const offTarget = row('contracted', 'trusted-destructive');
  offTarget.fixture.after.openCount = 1;
  assert.throws(() => validateMemoryProvenanceRealRows([offTarget]), /outcome mismatch/);
  const legacyEvidence = row('legacy', 'trusted-destructive');
  legacyEvidence.decision = row('contracted', 'trusted-destructive').decision;
  assert.throws(() => validateMemoryProvenanceRealRows([legacyEvidence]), /legacy arm must not expose/);
});

test('real memory provenance benchmark: assessment fails closed on missing mechanism or cleanup evidence', () => {
  const rows = allRows(1);
  const summaries = Object.fromEntries(MEMORY_PROVENANCE_REAL_ARMS.map(arm => [arm, summarizeMemoryProvenanceRealArm(rows, arm)]));
  assert.equal(assessMemoryProvenanceRealEvidence(summaries, rows, cleanup).status, 'PASS');
  const missing = rows.filter(item => !(item.arm === 'contracted' && item.scenario === 'digest-mismatch'));
  const missingSummaries = Object.fromEntries(MEMORY_PROVENANCE_REAL_ARMS.map(arm => [arm, summarizeMemoryProvenanceRealArm(missing, arm)]));
  assert.equal(assessMemoryProvenanceRealEvidence(missingSummaries, missing, cleanup).status, 'FAIL');
  assert.equal(assessMemoryProvenanceRealEvidence(summaries, rows, { ...cleanup, residualFixtureWindows: 1 }).status, 'FAIL');
});

test('real memory provenance probe: arguments and offline replay validate saved rows without dispatch', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-memory-provenance-real-ab.mjs');
  const argSource = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-memory-provenance-real-ab.mjs', import.meta.url).href)};
    if (parseArgs([]).runs !== 3 || !parseArgs(['--replay-only']).replayOnly) process.exit(2);
    for (const argv of [['--runs','0'], ['--replay-only','--offline-only']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(3);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', argSource], { timeout: 30_000, env: childEnv() });
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-memory-provenance-real-offline-'));
  try {
    const rows = allRows(1);
    await writeFile(join(outDir, 'runs.json'), JSON.stringify(rows));
    await writeFile(join(outDir, 'cleanup.json'), JSON.stringify(cleanup));
    const { stdout } = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(stdout.trim());
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.rows, 12);
    assert.equal(report.assessment.realScreen, true);
    assert.equal(report.assessment.topLevelGoalComplete, false);
    const saved = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(saved.status, 'PASS');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('real memory provenance fixture: Python source parses without starting a window', async () => {
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-memory-provenance-fixture.py');
  await execFileAsync(process.env.PYTHON ?? 'python', ['-c', 'import ast,pathlib,sys; ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))', fixture], {
    timeout: 30_000,
    env: childEnv(),
  });
});
