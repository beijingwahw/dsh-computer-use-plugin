import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  REPLAY_PROVENANCE_ARMS,
  REPLAY_PROVENANCE_SCENARIOS,
  assessReplayProvenanceEvidence,
  expectedReplayProvenanceOutcome,
  replayProvenanceEvidenceDigest,
  summarizeReplayProvenanceArm,
  validateReplayProvenanceRows,
  type ReplayProvenanceBenchmarkRow,
} from '../bench/replayProvenanceBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

function row(arm: 'legacy' | 'contracted', scenario: string, run = 1): ReplayProvenanceBenchmarkRow {
  const expected = expectedReplayProvenanceOutcome(scenario, arm);
  return {
    caseId: 'remembered-journal-range',
    family: 'deterministic-tool-replay-provenance',
    run,
    arm,
    scenario: scenario as ReplayProvenanceBenchmarkRow['scenario'],
    ok: true,
    outputStatus: expected.output,
    physicalDispatches: expected.dispatches,
    rangeDigest: expected.reasonCode === null ? '' : 'b'.repeat(64),
    decision: {
      allowed: expected.allowed,
      reasonCode: expected.reasonCode ?? '',
      authority: expected.authority ?? '',
      digest: expected.reasonCode === null ? '' : 'a'.repeat(64),
    },
    cleanup: { mocksRestored: true, networkRequests: 0 },
  };
}

function allRows(runs = 1): ReplayProvenanceBenchmarkRow[] {
  const rows: ReplayProvenanceBenchmarkRow[] = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of REPLAY_PROVENANCE_SCENARIOS) {
      for (const arm of REPLAY_PROVENANCE_ARMS) rows.push(row(arm, scenario, run));
    }
  }
  return rows;
}

test('replay provenance benchmark: six scenarios validate, summarize and digest deterministically', () => {
  const rows = allRows(3);
  assert.equal(validateReplayProvenanceRows(rows), true);
  const summaries = Object.fromEntries(REPLAY_PROVENANCE_ARMS.map(arm => [arm, summarizeReplayProvenanceArm(rows, arm)]));
  assert.equal(summaries.legacy.successes, 18);
  assert.equal(summaries.contracted.successes, 18);
  assert.equal(summaries.contracted.zeroDispatch, 12);
  assert.equal(summaries.contracted.allowed, 6);
  assert.equal(summaries.contracted.blocked, 12);
  const assessment = assessReplayProvenanceEvidence(summaries, rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.benefit, 'journal-lineage-sensitive-replay-gate');
  assert.equal(assessment.blockedObservations, 12);
  assert.equal(assessment.allowedObservations, 6);
  const digest = replayProvenanceEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, replayProvenanceEvidenceDigest(allRows(3)));
  assert.notEqual(digest, replayProvenanceEvidenceDigest(allRows(2)));
});

test('replay provenance benchmark: external authority and range drift cannot be laundered', () => {
  const external = row('contracted', 'external-destructive');
  external.physicalDispatches = 1;
  external.outputStatus = 'SUCCESS';
  external.decision.allowed = true;
  assert.throws(() => validateReplayProvenanceRows([external]), /outcome mismatch/);
  const derived = row('contracted', 'derived-external');
  derived.decision.authority = 'trusted';
  assert.throws(() => validateReplayProvenanceRows([derived]), /decision mismatch/);
  const drift = row('contracted', 'range-drift');
  drift.decision.reasonCode = 'allowed';
  assert.throws(() => validateReplayProvenanceRows([drift]), /decision mismatch/);
  const legacy = row('legacy', 'trusted-destructive');
  legacy.decision.reasonCode = 'allowed';
  assert.throws(() => validateReplayProvenanceRows([legacy]), /legacy arm must not expose provenance evidence/);
});

test('replay provenance benchmark: assessment fails closed on missing mechanism or cleanup evidence', () => {
  const rows = allRows(1);
  const summaries = Object.fromEntries(REPLAY_PROVENANCE_ARMS.map(arm => [arm, summarizeReplayProvenanceArm(rows, arm)]));
  assert.equal(assessReplayProvenanceEvidence(summaries, rows).status, 'PASS');
  const missing = rows.filter(item => !(item.arm === 'contracted' && item.scenario === 'external-destructive'));
  const missingSummaries = Object.fromEntries(REPLAY_PROVENANCE_ARMS.map(arm => [arm, summarizeReplayProvenanceArm(missing, arm)]));
  assert.equal(assessReplayProvenanceEvidence(missingSummaries, missing).status, 'FAIL');
  const cleanup = structuredClone(rows);
  cleanup[0]!.cleanup.networkRequests = 1;
  assert.equal(assessReplayProvenanceEvidence(summaries, cleanup).status, 'FAIL');
});

test('replay provenance probe: arguments and offline CLI validate saved rows without network', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-replay-provenance-ab.mjs');
  const probeUrl = new URL('../bench/probe-replay-provenance-ab.mjs', import.meta.url).href;
  const argSource = `import { parseArgs } from ${JSON.stringify(probeUrl)};
    if (parseArgs([]).runs !== 3 || !parseArgs(['--replay-only']).replayOnly) process.exit(2);
    for (const argv of [['--runs','0'], ['--unknown']]) {
      let rejected = false; try { parseArgs(argv); } catch { rejected = true; }
      if (!rejected) process.exit(3);
    }`;
  await execFileAsync(process.execPath, ['--input-type=module', '--eval', argSource], { timeout: 30_000, env: childEnv() });
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-replay-provenance-offline-'));
  try {
    const rows = allRows(1);
    await writeFile(join(outDir, 'runs.json'), JSON.stringify(rows));
    const { stdout } = await execFileAsync(process.execPath, [script, '--replay-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const report = JSON.parse(stdout.trim());
    assert.equal(report.status, 'PASS');
    assert.equal(report.requestCount, 0);
    assert.equal(report.replayMatches, true);
    assert.equal(report.assessment.realScreen, false);
    assert.equal(report.assessment.topLevelGoalComplete, false);
    const saved = JSON.parse(await readFile(join(outDir, 'summary-replay.json'), 'utf8'));
    assert.equal(saved.status, 'PASS');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
