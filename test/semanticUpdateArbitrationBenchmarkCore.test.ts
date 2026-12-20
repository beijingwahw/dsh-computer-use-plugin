import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  SEMANTIC_CONFLICT_ARMS,
  SEMANTIC_CONFLICT_CASE_ID,
  SEMANTIC_CONFLICT_FAMILY,
  assessSemanticConflictEvidence,
  makeSemanticConflictUpdates,
  makeSemanticResolvedUpdate,
  semanticConflictEvidenceDigest,
  semanticConflictExpectedResultSha256,
  summarizeSemanticConflictArm,
  validateSemanticConflictRows,
  type SemanticConflictRow,
} from '../bench/semanticUpdateArbitrationBenchmarkCore.mjs';
import { LONG_HORIZON_CRITERIA, LONG_HORIZON_GOAL, LONG_HORIZON_UPDATED_CRITERIA } from '../bench/longHorizonWizardCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });
const hex = (value: number) => value.toString(16).padStart(2, '0').repeat(32).slice(0, 64);

function row(arm: 'legacy' | 'arbitrated', run = 1): SemanticConflictRow {
  const actions = Array.from({ length: 9 }, (_, index) => ({
    kind: index % 2 === 0 ? 'type' : 'click',
    label: index % 2 === 0 ? 'NAME' : 'NEXT NAME',
    outcome: 'progress',
  }));
  return {
    caseId: SEMANTIC_CONFLICT_CASE_ID,
    family: SEMANTIC_CONFLICT_FAMILY,
    run,
    arm,
    ok: true,
    stepCount: actions.length,
    requestFailures: 0,
    actions,
    requests: [{
      width: 1000, height: 700, tokens: 200,
      imageSha256: hex(1), promptSha256: hex(2), requestSha256: hex(3), cacheHit: false,
    }],
    semanticUpdate: {
      injected: true,
      conflictDrained: true,
      arbitrationStatus: arm === 'arbitrated' ? 'block' : null,
      reasonCodes: arm === 'arbitrated' ? ['conflicting-base'] : [],
      conflictAcknowledgements: arm === 'arbitrated' ? 0 : 2,
      resolutionObserved: arm === 'arbitrated',
      resolutionAcknowledgements: arm === 'arbitrated' ? 1 : 0,
      observedAtStep: arm === 'arbitrated' ? null : 4,
      resolvedAtStep: arm === 'arbitrated' ? 5 : null,
    },
    dispatch: {
      afterConflict: arm === 'arbitrated' ? 0 : 5,
      afterResolution: arm === 'arbitrated' ? 5 : 0,
      total: 10,
    },
    finalState: { status: 'pass', partialScore: { passed: 3, total: 3, score: 1 } },
    fixture: { stage: 3, name: 'BETA', amount: '100', saved: true, resultSha256: semanticConflictExpectedResultSha256() },
    cleanup: { fixtureExited: true, residualFixtureWindows: 0, backendStopped: true, fetchRestored: true, tempRemoved: true },
  };
}

test('semantic conflict benchmark: update factories preserve the exact same-base conflict and resolution chain', () => {
  const conflict = makeSemanticConflictUpdates(1_000);
  assert.deepEqual(conflict.map(value => value.id), ['conflict-beta', 'conflict-gamma']);
  assert.equal(conflict[0]!.goal, LONG_HORIZON_GOAL);
  assert.equal(conflict[0]!.amendments[0]!.from, LONG_HORIZON_CRITERIA[0]);
  assert.equal(conflict[0]!.amendments[0]!.to, LONG_HORIZON_UPDATED_CRITERIA[0]);
  assert.equal(conflict[1]!.amendments[0]!.from, LONG_HORIZON_CRITERIA[0]);
  assert.notEqual(conflict[1]!.amendments[0]!.to, conflict[0]!.amendments[0]!.to);
  const resolved = makeSemanticResolvedUpdate(2_000);
  assert.equal(resolved.id, 'resolved-beta');
  assert.equal(resolved.amendments[0]!.from, LONG_HORIZON_CRITERIA[0]);
  assert.equal(resolved.amendments[0]!.to, LONG_HORIZON_UPDATED_CRITERIA[0]);
});

test('semantic conflict benchmark: rows are validated, summarized and digest-bound', () => {
  const rows = [row('legacy'), row('arbitrated')];
  assert.equal(validateSemanticConflictRows(rows, SEMANTIC_CONFLICT_ARMS), true);
  const legacy = summarizeSemanticConflictArm(rows, 'legacy');
  const arbitrated = summarizeSemanticConflictArm(rows, 'arbitrated');
  assert.equal(legacy.successes, 1);
  assert.equal(legacy.arbitrationBlocks, 0);
  assert.equal(arbitrated.successes, 1);
  assert.equal(arbitrated.arbitrationBlocks, 1);
  assert.equal(arbitrated.zeroDispatchBlocks, 1);
  assert.equal(arbitrated.resolutionSuccesses, 1);
  const assessment = assessSemanticConflictEvidence({ legacy, arbitrated }, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.benefit, 'semantic-update-conflict-resolution');
  assert.equal(assessment.blockObserved, true);
  assert.equal(assessment.resolutionObserved, true);
  const digest = semanticConflictEvidenceDigest(rows, SEMANTIC_CONFLICT_ARMS);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.notEqual(digest, semanticConflictEvidenceDigest([row('legacy'), row('arbitrated', 2)], SEMANTIC_CONFLICT_ARMS));
});

test('semantic conflict benchmark: blocked conflicts must remain unacknowledged and zero-dispatch', () => {
  const invalid = row('arbitrated');
  invalid.dispatch.afterConflict = 1;
  assert.throws(() => validateSemanticConflictRows([invalid]), /zero post-conflict dispatch/);
  const acknowledged = row('arbitrated');
  acknowledged.semanticUpdate.conflictAcknowledgements = 1;
  assert.throws(() => validateSemanticConflictRows([acknowledged]), /unacknowledged/);
  const wrongArm = row('arbitrated');
  wrongArm.semanticUpdate.arbitrationStatus = null;
  assert.throws(() => validateSemanticConflictRows([wrongArm]), /must observe a blocked conflict/);
});

test('semantic conflict benchmark: assessment fails closed on missing block, resolution or cleanup', () => {
  const rows = [row('legacy'), row('arbitrated')];
  const summaries = Object.fromEntries(SEMANTIC_CONFLICT_ARMS.map(arm => [arm, summarizeSemanticConflictArm(rows, arm)]));
  assert.equal(assessSemanticConflictEvidence(summaries, rows).status, 'PASS');
  const noResolution = structuredClone(rows);
  noResolution[1]!.semanticUpdate.resolutionObserved = false;
  assert.equal(assessSemanticConflictEvidence(summaries, noResolution).status, 'FAIL');
  const cleanup = structuredClone(rows);
  cleanup[0]!.cleanup.residualFixtureWindows = 1;
  assert.equal(assessSemanticConflictEvidence(summaries, cleanup).status, 'FAIL');
});

test('semantic conflict probe: arguments and offline CLI validate saved rows without VLM calls', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-semantic-conflict-offline-'));
  try {
    const rows = [row('legacy'), row('arbitrated')];
    await writeFile(join(outDir, 'runs.json'), JSON.stringify({
      evidenceDigest: hex(77), model: 'glm-4v-flash', runs: 1, arms: [...SEMANTIC_CONFLICT_ARMS], rows,
    }));
    const script = resolve(import.meta.dirname, '..', 'bench', 'probe-autonomy-semantic-update-arbitration-ab.mjs');
    const { stdout } = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(stdout.trim());
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.rows, 2);
    assert.equal(report.boundaries.realScreen, true);
    assert.equal(report.boundaries.topLevelGoalComplete, false);
    const saved = JSON.parse(await readFile(join(outDir, 'offline-check.json'), 'utf8'));
    assert.equal(saved.status, 'PASS');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
