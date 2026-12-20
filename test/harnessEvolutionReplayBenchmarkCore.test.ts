import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  HARNESS_REPLAY_ARMS,
  HARNESS_REPLAY_CASE_ID,
  HARNESS_REPLAY_FAMILY,
  HARNESS_REPLAY_SOURCE_DIGEST,
  assessHarnessReplayEvidence,
  harnessReplayEvidenceDigest,
  validateHarnessReplayRows,
  type HarnessReplayRow,
} from '../bench/harnessEvolutionReplayBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

function row(arm: 'baseline' | 'stage-aware', run: number): HarnessReplayRow {
  const baseline = arm === 'baseline';
  return {
    caseId: HARNESS_REPLAY_CASE_ID,
    family: HARNESS_REPLAY_FAMILY,
    run,
    arm,
    ok: !baseline,
    stepCount: 8,
    requestCount: baseline ? 5 : 8,
    tokens: baseline ? 1110 : 2710,
    finalState: baseline ? 'error' : 'pass',
    patternCodes: baseline ? ['final-state-failure', 'ineffective-action-loop', 'repeated-failure'] : [],
    proposalDigest: 'a'.repeat(64),
    evaluationDigest: 'b'.repeat(64),
    evaluationVerdict: 'inconclusive',
    predictionsPass: true,
    networkRequests: 0,
    secretSafe: true,
  };
}

function allRows(): HarnessReplayRow[] {
  const rows: HarnessReplayRow[] = [];
  for (let run = 1; run <= 3; run++) {
    for (const arm of HARNESS_REPLAY_ARMS) rows.push(row(arm, run));
  }
  return rows;
}

test('harness real replay benchmark: six real-artifact rows validate and digest deterministically', () => {
  const rows = allRows();
  assert.equal(validateHarnessReplayRows(rows), true);
  const assessment = assessHarnessReplayEvidence(rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.observations, 6);
  assert.equal(assessment.baselineFailures, 3);
  assert.equal(assessment.candidateSuccesses, 3);
  assert.equal(assessment.heldOut, false);
  assert.equal(assessment.newTaskSuccessEvidence, false);
  assert.equal(HARNESS_REPLAY_SOURCE_DIGEST, '928e5d4c48d7b6eaf54fa15b5fbc7601069d5889768c19c403060d20962aebb7');
  const digest = harnessReplayEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, harnessReplayEvidenceDigest(allRows()));
});

test('harness real replay benchmark: expected failures and replay boundaries cannot be laundered', () => {
  const rows = allRows();
  const wrongBaseline = structuredClone(rows);
  wrongBaseline.find(item => item.arm === 'baseline')!.ok = true;
  assert.throws(() => validateHarnessReplayRows(wrongBaseline), /baseline replay/);
  const wrongCandidate = structuredClone(rows);
  wrongCandidate.find(item => item.arm === 'stage-aware')!.patternCodes = ['final-state-failure'];
  assert.throws(() => validateHarnessReplayRows(wrongCandidate), /stage-aware replay/);
  const network = structuredClone(rows);
  network[0]!.networkRequests = 1;
  assert.throws(() => validateHarnessReplayRows(network), /invalid harness replay row/);
  const heldOut = structuredClone(rows);
  heldOut[0]!.evaluationVerdict = 'pass';
  assert.throws(() => validateHarnessReplayRows(heldOut), /same-task real replay/);
});

test('harness real replay probe: pinned artifact diagnoses, predicts and replays offline', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-harness-evolution-real-replay.mjs');
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-harness-evolution-replay-'));
  try {
    const first = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const summary = JSON.parse(first.stdout.trim());
    assert.equal(summary.status, 'PASS');
    assert.equal(summary.requestCount, 0);
    assert.equal(summary.sourceEvidenceDigest, HARNESS_REPLAY_SOURCE_DIGEST);
    assert.equal(summary.evaluation.verdict, 'inconclusive');
    assert.equal(summary.evaluation.heldOut, false);
    assert.equal(summary.evaluation.predictionsPass, true);
    assert.ok(summary.diagnosis.patternCodes.includes('ineffective-action-loop'));
    assert.ok(summary.proposal.changes.some((change: { operation: string }) => change.operation === 'bound-recovery-retry'));
    assert.equal(summary.assessment.newTaskSuccessEvidence, false);
    assert.equal(summary.assessment.topLevelGoalComplete, false);
    const replay = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const replaySummary = JSON.parse(replay.stdout.trim());
    assert.equal(replaySummary.status, 'PASS');
    assert.equal(replaySummary.requestCount, 0);
    assert.equal(replaySummary.replayMatches, true);
    assert.equal(replaySummary.evidenceDigest, summary.evidenceDigest);
    const saved = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(saved.replayMatches, true);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
