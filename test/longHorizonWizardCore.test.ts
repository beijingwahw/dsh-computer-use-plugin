import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  LONG_HORIZON_ARMS,
  LONG_HORIZON_CRITERIA,
  LONG_HORIZON_GOAL,
  LONG_HORIZON_STAGE_PLAN,
  LONG_HORIZON_UPDATED_CRITERIA,
  assessLongHorizonEvidence,
  longHorizonEvidenceDigest,
  longHorizonResultBytes,
  longHorizonResultIsExact,
  longHorizonResultSha256,
  makeLongHorizonSemanticUpdate,
  summarizeLongHorizonArm,
  validateLongHorizonRows,
  type LongHorizonRow,
} from '../bench/longHorizonWizardCore.mjs';

const execFileAsync = promisify(execFile);
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);
const request = (index: number) => ({
  width: 1000 - index,
  height: 700 - index,
  tokens: 200 - index,
  imageSha256: hex(index + 1),
  promptSha256: hex(index + 5),
  requestSha256: hex(index + 9),
  cacheHit: false,
});
const cleanup = () => ({
  fixtureExited: true,
  residualFixtureWindows: 0,
  backendStopped: true,
  fetchRestored: true,
  tempRemoved: true,
});
const row = (arm: 'baseline' | 'stage-aware', ok: boolean): LongHorizonRow => ({
  caseId: 'dynamic-name-amendment',
  family: 'win32-long-horizon-dynamic',
  run: 1,
  arm,
  ok,
  stepCount: ok ? 7 : 5,
  requestFailures: 0,
  actions: Array.from({ length: ok ? 7 : 5 }, (_, index) => ({
    kind: index % 2 === 0 ? 'type' : 'click',
    label: index % 2 === 0 ? 'NAME' : 'NEXT STEP',
    outcome: 'progress',
  })),
  requests: [request(1), request(2)],
  semanticUpdate: { applied: true, observedAtStep: 4 },
  staleStageRecovered: ok,
  repeatedCompletedStage: !ok,
  finalState: { status: ok ? 'pass' : 'fail', partialScore: { passed: ok ? 3 : 2, total: 3, score: ok ? 1 : 2 / 3 } },
  fixture: {
    stage: 3,
    name: ok ? 'BETA' : 'ALPHA',
    amount: '100',
    saved: ok,
    resultSha256: ok ? longHorizonResultSha256() : hex(99),
  },
  cleanup: cleanup(),
});

test('long-horizon wizard core: plan, semantic update and exact result are deterministic', () => {
  assert.deepEqual([...LONG_HORIZON_ARMS], ['baseline', 'stage-aware']);
  assert.equal(LONG_HORIZON_STAGE_PLAN.stages.length, 3);
  assert.deepEqual(LONG_HORIZON_STAGE_PLAN.stages.map(stage => stage.id), ['name', 'amount', 'save']);
  const update = makeLongHorizonSemanticUpdate(1234);
  assert.equal(update.goal, LONG_HORIZON_GOAL);
  assert.deepEqual(update.amendments, [{ index: 0, from: LONG_HORIZON_CRITERIA[0], to: LONG_HORIZON_UPDATED_CRITERIA[0] }]);
  assert.deepEqual(update.invalidate, [1]);
  assert.throws(() => makeLongHorizonSemanticUpdate(-1), /timestamp/);
  const exact = { stage: 3 as const, name: 'BETA', amount: '100', saved: true, resultSha256: longHorizonResultSha256() };
  assert.equal(longHorizonResultIsExact(exact), true);
  assert.equal(longHorizonResultIsExact({ ...exact, name: 'ALPHA' }), false);
  assert.equal(longHorizonResultBytes().toString('utf8'), JSON.stringify({ name: 'BETA', amount: '100', saved: true }, null, 2) + '\n');
});

test('long-horizon wizard core: rows are validated, summarized and digest-bound', () => {
  const rows = [row('baseline', false), row('stage-aware', true)];
  assert.equal(validateLongHorizonRows(rows), true);
  assert.equal(longHorizonEvidenceDigest(rows), longHorizonEvidenceDigest([row('baseline', false), row('stage-aware', true)]));
  const changed = [row('baseline', false), row('stage-aware', true)];
  changed[1]!.staleStageRecovered = false;
  assert.notEqual(longHorizonEvidenceDigest(changed), longHorizonEvidenceDigest(rows));
  assert.throws(() => validateLongHorizonRows([{ ...row('baseline', false), arm: 'bad' } as never]), /unique/);
  assert.throws(() => validateLongHorizonRows([{ ...row('baseline', false), stepCount: 99 } as never]), /actions/);
  const badTruth = row('stage-aware', true);
  badTruth.fixture.name = 'ALPHA';
  assert.throws(() => validateLongHorizonRows([badTruth]), /exact fixture truth/);
  const baseline = summarizeLongHorizonArm(rows, 'baseline');
  const candidate = summarizeLongHorizonArm(rows, 'stage-aware');
  assert.equal(baseline.successes, 0);
  assert.equal(candidate.successes, 1);
  assert.equal(candidate.staleStageRecoveries, 1);
  assert.equal(candidate.averageSteps, 7);
  assert.equal(candidate.averageRequests, 2);
});

test('long-horizon wizard core: assessment requires candidate success and clean teardown', () => {
  const rows = [row('baseline', false), row('stage-aware', true)];
  const summaries = Object.fromEntries(LONG_HORIZON_ARMS.map(arm => [arm, summarizeLongHorizonArm(rows, arm)]));
  const pass = assessLongHorizonEvidence(summaries, rows);
  assert.equal(pass.status, 'PASS');
  assert.equal(pass.benefit, 'long-horizon-dynamic-update');
  assert.equal(pass.topLevelGoalComplete, false);
  const bothPass = [row('baseline', true), row('stage-aware', true)];
  const bothSummaries = Object.fromEntries(LONG_HORIZON_ARMS.map(arm => [arm, summarizeLongHorizonArm(bothPass, arm)]));
  assert.equal(assessLongHorizonEvidence(bothSummaries, bothPass).status, 'INCONCLUSIVE');
  const candidateFail = [row('baseline', true), row('stage-aware', false)];
  const failSummaries = Object.fromEntries(LONG_HORIZON_ARMS.map(arm => [arm, summarizeLongHorizonArm(candidateFail, arm)]));
  const fail = assessLongHorizonEvidence(failSummaries, candidateFail);
  assert.equal(fail.status, 'FAIL');
  assert.ok(fail.reasonCodes.includes('candidate-regression'));
  const dirty = [row('baseline', false), row('stage-aware', true)];
  dirty[1]!.cleanup.tempRemoved = false;
  assert.throws(() => validateLongHorizonRows(dirty), /cleanup/);
});

test('long-horizon wizard fixture: native Win32 process starts, resets and exits cleanly', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('native-long-horizon-wizard.py is a Win32 fixture and is unavailable on this runner');
    return;
  }
  const venvPython = resolve(import.meta.dirname, '..', 'python_service', '.venv', 'Scripts', 'python.exe');
  const python = [venvPython, process.platform === 'win32' ? 'python' : 'python3', 'python']
    .find(candidate => candidate === venvPython
      ? existsSync(candidate)
      : spawnSync(candidate, ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0);
  assert.ok(python, 'Python 3 is required for the native wizard fixture');
  const fixture = resolve(import.meta.dirname, '..', 'bench', 'native-long-horizon-wizard.py');
  const temp = mkdtempSync(join(tmpdir(), 'dsh-long-horizon-fixture-test-'));
  const meta = join(temp, 'meta.json');
  const state = join(temp, 'state.json');
  const command = join(temp, 'command.json');
  const stop = join(temp, 'stop');
  const result = join(temp, 'result.json');
  const child = spawn(python, ['-u', fixture, meta, state, command, stop, result], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(meta) && Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error(`fixture exited early: ${child.exitCode}; ${stderr}`);
      await sleep(50);
    }
    assert.ok(existsSync(meta), `fixture readiness timeout: ${stderr}`);
    const metaValue = JSON.parse(readFileSync(meta, 'utf8'));
    assert.match(metaValue.target_id, /^win32:[1-9][0-9]*$/);
    const initial = JSON.parse(readFileSync(state, 'utf8'));
    assert.equal(initial.stage, 1);
    assert.equal(initial.saved, false);
    writeFileSync(command, JSON.stringify({ command: 'reset', seq: 1 }));
    const resetDeadline = Date.now() + 5_000;
    while (Date.now() < resetDeadline) {
      const current = JSON.parse(readFileSync(state, 'utf8'));
      if (current.command_seq === 1) break;
      await sleep(50);
    }
    assert.equal(JSON.parse(readFileSync(state, 'utf8')).command_seq, 1);
    assert.equal(existsSync(result), false);
    await execFileAsync(python, ['-m', 'py_compile', fixture], { timeout: 30_000, env: { ...process.env, NODE_V8_COVERAGE: '' } });
  } finally {
    writeFileSync(stop, 'stop');
    await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(3000)]);
    if (child.exitCode === null) child.kill();
    rmSync(temp, { recursive: true, force: true });
  }
});
