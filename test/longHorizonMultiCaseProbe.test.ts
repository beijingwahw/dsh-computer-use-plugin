import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  LONG_HORIZON_MULTI_ARMS,
  LONG_HORIZON_MULTI_COST_ARMS,
  LONG_HORIZON_MULTI_CASE_IDS,
  LONG_HORIZON_MULTI_FAMILY,
  expectedLongHorizonMultiCaseResult,
  getLongHorizonMultiCaseDefinition,
  longHorizonMultiCaseEvidenceDigest,
  longHorizonMultiCaseResultSha256,
  type LongHorizonMultiCaseRow,
} from '../bench/longHorizonMultiCaseCore.mjs';

const execFileAsync = promisify(execFile);
const probeUrl = pathToFileURL(resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-long-horizon-multi-case-ab.mjs')).href;
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);

async function runModule(source: string): Promise<any> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-long-horizon-multi-helper-'));
  try {
    const script = join(dir, 'probe-test.mjs');
    await writeFile(script, source);
    const { stdout } = await execFileAsync(process.execPath, [script], {
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
      env: childEnv(),
    });
    return JSON.parse(stdout.trim());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('long-horizon multi-case probe: arguments and case configs are deterministic', async () => {
  const result = await runModule(`
    import { parseArgs, caseConfigFor } from ${JSON.stringify(probeUrl)};
    const errors = [];
    for (const argv of [['--replay-only','--offline-only'], ['--runs','0'], ['--unknown']]) {
      try { parseArgs(argv); } catch (error) { errors.push(String(error.message)); }
    }
    const configs = ['name-amendment-stage2','amount-amendment-stage3','late-name-amendment-stage3','dual-amendment-stage3'].map(id => {
      const c = caseConfigFor(id);
      return { id: c.caseId, injectAtStage: c.injectAtStage, recoveryStageIds: c.recoveryStageIds, maxSteps: c.maxSteps,
        nameActions: c.stagePlan.stages[0].recoveryActions?.length ?? 0,
        amountActions: c.stagePlan.stages[1].recoveryActions?.length ?? 0,
        firstAmountAction: c.stagePlan.stages[1].recoveryActions?.[0]?.kind ?? null };
    });
    console.log(JSON.stringify({ runs: parseArgs(['--runs','2']).runs, errors, configs }));
  `);
  assert.equal(result.runs, 2);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors[0], /mutually exclusive/);
  assert.match(result.errors[1], /1\.\.10/);
  assert.match(result.errors[2], /unknown argument/);
  assert.deepEqual(result.configs.map((item: any) => item.injectAtStage), [2, 3, 3, 3]);
  assert.deepEqual(result.configs.map((item: any) => item.nameActions), [3, 0, 4, 4]);
  assert.deepEqual(result.configs.map((item: any) => item.amountActions), [0, 3, 1, 2]);
  assert.equal(result.configs[2].firstAmountAction, 'click');
  assert.equal(result.configs[3].firstAmountAction, 'type');
  assert.ok(result.configs.every((item: any) => item.maxSteps === 24));
});

test('long-horizon multi-case probe: criteria recheck and final checks bind each case', async () => {
  const result = await runModule(`
    import { caseConfigFor } from ${JSON.stringify(probeUrl)};
    const out = {};
    for (const id of ['name-amendment-stage2','amount-amendment-stage3','late-name-amendment-stage3','dual-amendment-stage3']) {
      const c = caseConfigFor(id);
      const before = c.criteriaRecheck({ name: 'ALPHA', amount: '100', saved: false }, ['next:name','next:amount'], false, 0);
      const expected = id === 'amount-amendment-stage3' ? { name: 'ALPHA', amount: '200', saved: true } : id === 'dual-amendment-stage3' ? { name: 'BETA', amount: '200', saved: true } : { name: 'BETA', amount: '100', saved: true };
      const after = c.criteriaRecheck(expected, ['next:name','next:amount','save'], true, 0);
      const checks = c.finalChecks(expected, { exists: true, sha256: c.expectedResultSha256, value: expected });
      out[id] = { before, after, checks };
    }
    console.log(JSON.stringify(out));
  `);
  for (const id of ['name-amendment-stage2', 'amount-amendment-stage3', 'late-name-amendment-stage3', 'dual-amendment-stage3']) {
    assert.match(result[id].before, /ENTER "ALPHA" NAME/);
    assert.match(result[id].after, /CLICK SAVE REPORT/);
    assert.ok(result[id].checks.every((check: any) => check.status === 'pass'));
  }
});

function row(caseId: (typeof LONG_HORIZON_MULTI_CASE_IDS)[number], arm: LongHorizonMultiCaseRow['arm'], ok: boolean): LongHorizonMultiCaseRow {
  const definition = getLongHorizonMultiCaseDefinition(caseId);
  const expected = expectedLongHorizonMultiCaseResult(caseId);
  const actions = Array.from({ length: ok ? 8 : 6 }, (_, index) => ({
    kind: index % 2 === 0 ? 'type' : 'click',
    label: index % 2 === 0 ? 'NAME' : 'NEXT STEP',
    outcome: 'progress',
  }));
  return {
    caseId,
    family: LONG_HORIZON_MULTI_FAMILY,
    run: 1,
    arm,
    ok,
    stepCount: actions.length,
    requestFailures: 0,
    actions,
    requests: [{
      width: 1000, height: 700, tokens: 200,
      imageSha256: hex(1), promptSha256: hex(2), requestSha256: hex(3), cacheHit: false,
    }],
    semanticUpdate: { applied: true, observedAtStep: 2 },
    ...(arm === 'stage-aware-local-grounding' ? {
      localGrounding: { assessedFrames: 2, sufficientFrames: 1, skippedFrames: 1 },
    } : {}),
    recoveredStages: (arm === 'stage-aware' || arm === 'stage-aware-local-grounding') && ok
      ? [...definition.recoveryStageIds] : [],
    repeatedCompletedStage: false,
    finalState: { status: ok ? 'pass' : 'error' },
    fixture: ok
      ? { stage: 3, ...expected, resultSha256: longHorizonMultiCaseResultSha256(caseId) }
      : { stage: 3, name: 'ALPHA', amount: '100', saved: true, resultSha256: hex(99) },
    cleanup: { fixtureExited: true, residualFixtureWindows: 0, backendStopped: true, fetchRestored: true, tempRemoved: true },
  };
}

test('long-horizon multi-case probe: offline CLI validates saved rows without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-long-horizon-multi-offline-'));
  try {
    const rows = LONG_HORIZON_MULTI_CASE_IDS.flatMap(caseId => [
      row(caseId, 'baseline', false),
      row(caseId, 'stage-aware', true),
    ]);
    const evidenceDigest = longHorizonMultiCaseEvidenceDigest(
      rows, LONG_HORIZON_MULTI_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 1,
    );
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest, model: 'glm-4v-flash', runs: 1,
      arms: [...LONG_HORIZON_MULTI_ARMS], caseIds: [...LONG_HORIZON_MULTI_CASE_IDS], rows,
    }));
    const script = resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-long-horizon-multi-case-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.rows, 8);
    assert.equal(report.cases, 4);
    assert.equal(report.boundaries.realScreen, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});

test('long-horizon multi-case probe: offline CLI validates three-arm cost evidence without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-long-horizon-multi-cost-offline-'));
  try {
    const rows = LONG_HORIZON_MULTI_CASE_IDS.flatMap(caseId => [
      row(caseId, 'baseline', false),
      row(caseId, 'stage-aware', true),
      row(caseId, 'stage-aware-local-grounding', true),
    ]);
    const evidenceDigest = longHorizonMultiCaseEvidenceDigest(
      rows, LONG_HORIZON_MULTI_COST_ARMS, LONG_HORIZON_MULTI_CASE_IDS, 1,
    );
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest, model: 'glm-4v-flash', runs: 1,
      arms: [...LONG_HORIZON_MULTI_COST_ARMS], caseIds: [...LONG_HORIZON_MULTI_CASE_IDS], rows,
    }));
    const script = resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-long-horizon-multi-case-ab.mjs');
    await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.rows, 12);
    assert.equal(report.cases, 4);
    assert.deepEqual(report.arms, [...LONG_HORIZON_MULTI_COST_ARMS]);
    assert.equal(report.evidenceDigest, evidenceDigest);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
