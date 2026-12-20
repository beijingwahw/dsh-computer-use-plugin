import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  COMMIT_CONTRACT_ARMS,
  COMMIT_CONTRACT_SCENARIOS,
  assessCommitContractEvidence,
  commitContractEvidenceDigest,
  commitContractExpectedResultSha256,
  commitContractTargetFromState,
  expectedCommitContractOutcome,
  summarizeCommitContractArm,
  validateCommitContractRows,
  type CommitContractBenchmarkRow,
} from '../bench/commitContractBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);

function row(arm: 'legacy' | 'contracted', scenario: string, run = 1): CommitContractBenchmarkRow {
  const expected = expectedCommitContractOutcome(scenario, arm);
  const commit = expected.status === null ? null : {
    status: expected.status as 'verified' | 'failed' | 'unverified',
    reasonCode: expected.reasonCode!,
    physicalDispatches: expected.dispatches,
    boundaryCrossed: expected.dispatches > 0,
    preconditionRevision: hex(1),
    readbackRevisions: expected.dispatches > 0 ? [{ channel: 'file', revision: hex(2) }] : [],
  };
  return {
    caseId: 'transactional-save-report',
    family: 'win32-transactional-commit',
    run,
    arm,
    scenario: scenario as CommitContractBenchmarkRow['scenario'],
    ok: true,
    stepCount: expected.dispatches === 0 ? 2 : 1,
    actions: Array.from({ length: expected.dispatches === 0 ? 2 : 1 }, (_, index) => ({
      kind: index === 0 ? 'click' : 'escalate',
      label: index === 0 ? 'SAVE REPORT' : '',
      outcome: index === 0 ? (expected.dispatches === 0 ? 'error' : 'progress') : 'no_effect',
    })),
    physicalDispatches: expected.dispatches,
    saveDispatches: expected.dispatches,
    commit,
    outputStatus: expected.output,
    fixture: {
      revision: expected.dispatches === 0 ? 1 : 2,
      ready: scenario !== 'precondition-rejection',
      saved: expected.saved,
      resultSha256: expected.saved ? commitContractExpectedResultSha256() : hex(0),
      events: expected.saved ? ['save'] : [],
    },
    finalState: { status: expected.finalState, partialScore: { passed: expected.finalState === 'pass' ? 1 : 0, total: 1, score: expected.finalState === 'pass' ? 1 : 0 } },
    cleanup: { fixtureExited: true, residualFixtureWindows: 0, backendStopped: true, fetchRestored: true, tempRemoved: true },
  };
}

function allRows(runs = 1): CommitContractBenchmarkRow[] {
  const rows: CommitContractBenchmarkRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of COMMIT_CONTRACT_SCENARIOS) {
      for (const arm of COMMIT_CONTRACT_ARMS) rows.push(row(arm, scenario, run));
    }
  }
  return rows;
}

test('commit contract benchmark: five scenarios validate, summarize and digest deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateCommitContractRows(rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS), true);
  const summaries = Object.fromEntries(COMMIT_CONTRACT_ARMS.map(arm => [arm, summarizeCommitContractArm(rows, arm)]));
  assert.equal(summaries.legacy.successes, 15);
  assert.equal(summaries.contracted.successes, 15);
  assert.equal(summaries.contracted.zeroDispatch, 6);
  assert.equal(summaries.contracted.verified, 3);
  assert.equal(summaries.contracted.failed, 9);
  assert.equal(summaries.contracted.unverified, 3);
  const assessment = assessCommitContractEvidence(summaries, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.benefit, 'transactional-commit-enforcement');
  assert.equal(assessment.zeroDispatchBlocks, 6);
  assert.equal(assessment.independentReadbackPasses, 3);
  assert.equal(assessment.postconditionFailurePasses, 3);
  assert.equal(assessment.noRollbackPasses, 3);
  const digest = commitContractEvidenceDigest(rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, commitContractEvidenceDigest(allRows(3), COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS));
  assert.notEqual(digest, commitContractEvidenceDigest(allRows(2), COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS));
});

test('commit contract benchmark: blocked conflicts, failed readback and rollback cannot be laundered', () => {
  const dispatched = row('contracted', 'version-drift');
  dispatched.physicalDispatches = 1;
  assert.throws(() => validateCommitContractRows([dispatched]), /scenario outcome mismatch/);
  const acknowledged = row('contracted', 'precondition-rejection');
  acknowledged.commit!.reasonCode = 'precondition-failed';
  acknowledged.commit!.physicalDispatches = 1;
  assert.throws(() => validateCommitContractRows([acknowledged]), /receipt mismatch/);
  const rollback = row('contracted', 'no-rollback');
  rollback.fixture.events = ['save', 'rollback'];
  assert.throws(() => validateCommitContractRows([rollback]), /dispatched compensation or reset/);
  const legacyCommit = row('legacy', 'independent-readback');
  legacyCommit.commit = row('contracted', 'independent-readback').commit;
  assert.throws(() => validateCommitContractRows([legacyCommit]), /legacy arm must not expose commit evidence/);
});

test('commit contract benchmark: assessment fails closed on missing mechanism evidence', () => {
  const rows = allRows(1);
  const summaries = Object.fromEntries(COMMIT_CONTRACT_ARMS.map(arm => [arm, summarizeCommitContractArm(rows, arm)]));
  assert.equal(assessCommitContractEvidence(summaries, rows).status, 'PASS');
  const missing = rows.filter(item => !(item.arm === 'contracted' && item.scenario === 'no-rollback'));
  const missingSummaries = Object.fromEntries(COMMIT_CONTRACT_ARMS.map(arm => [arm, summarizeCommitContractArm(missing, arm)]));
  assert.equal(assessCommitContractEvidence(missingSummaries, missing).status, 'FAIL');
  const cleanup = structuredClone(rows);
  cleanup[0]!.cleanup.residualFixtureWindows = 1;
  assert.equal(assessCommitContractEvidence(summaries, cleanup).status, 'FAIL');
});

test('commit contract probe: arguments and offline CLI validate saved rows without dispatch', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-commit-contract-ab.mjs');
  const argSource = `import { parseArgs } from ${JSON.stringify(new URL('../bench/probe-autonomy-commit-contract-ab.mjs', import.meta.url).href)};
    if (parseArgs([]).runs !== 3 || !parseArgs(['--replay-only']).replayOnly) process.exit(2);
    for (const argv of [['--runs','0'], ['--replay-only','--offline-only']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(3);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', argSource], {
    timeout: 30_000,
    env: childEnv(),
  });
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-commit-contract-offline-'));
  try {
    const rows = allRows(1);
    const evidenceDigest = commitContractEvidenceDigest(rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS);
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest,
      model: null,
      runs: 1,
      arms: [...COMMIT_CONTRACT_ARMS],
      scenarios: [...COMMIT_CONTRACT_SCENARIOS],
      rows,
    }));
    const { stdout } = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(stdout.trim());
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.rows, 10);
    assert.equal(report.boundaries.realScreen, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    const saved = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(saved.status, 'PASS');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('commit contract probe: fixture geometry is scaled from physical screen to perception coordinates', () => {
  const target = commitContractTargetFromState(
    { control_rects: { save: { x: 351, y: 335, width: 280, height: 84 } } },
    { width: 1600, height: 1000 },
    { width: 2560, height: 1600 },
  );
  assert.deepEqual(target, {
    label: 'SAVE REPORT',
    bbox: { x0: 219.375, y0: 209.375, x1: 394.375, y1: 261.875 },
    center: { x: 306.875, y: 235.625 },
  });
});

test('commit contract fixture: Python source parses without starting a window', async () => {
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-commit-contract-fixture.py');
  await execFileAsync(process.env.PYTHON ?? 'python', ['-c', 'import ast,pathlib,sys; ast.parse(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))', fixture], {
    timeout: 30_000,
    env: childEnv(),
  });
});
