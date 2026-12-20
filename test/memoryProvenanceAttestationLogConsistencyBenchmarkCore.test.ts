import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  MEMORY_CONSISTENCY_SCENARIOS,
  assessMemoryConsistencyEvidence,
  expectedMemoryConsistencyOutcome,
  memoryConsistencyEvidenceDigest,
  validateMemoryConsistencyRows,
  type MemoryConsistencyBenchmarkRow,
} from '../bench/memoryProvenanceAttestationLogConsistencyBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

function row(scenario: string): MemoryConsistencyBenchmarkRow {
  const expected = expectedMemoryConsistencyOutcome(scenario);
  return {
    caseId: 'memory-provenance-attestation-log-consistency',
    family: 'deterministic-rfc6962-consistency',
    run: 1,
    scenario: scenario as MemoryConsistencyBenchmarkRow['scenario'],
    ok: true,
    expected,
    actual: expected,
    networkRequests: 0,
    secretSafe: true,
    proofDigest: 'a'.repeat(64),
    fromRoot: 'b'.repeat(64),
    toRoot: 'c'.repeat(64),
  };
}

function allRows(): MemoryConsistencyBenchmarkRow[] {
  return MEMORY_CONSISTENCY_SCENARIOS.map(row);
}

test('memory consistency benchmark: seven scenarios validate and digest deterministically', () => {
  const rows = allRows();
  assert.equal(validateMemoryConsistencyRows(rows), true);
  const assessment = assessMemoryConsistencyEvidence(rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.observations, 7);
  assert.equal(assessment.verified, 2);
  assert.equal(assessment.rejected, 5);
  const digest = memoryConsistencyEvidenceDigest(rows);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, memoryConsistencyEvidenceDigest(allRows()));
});

test('memory consistency benchmark: tampered evidence cannot be laundered', () => {
  const rows = allRows();
  const tampered = structuredClone(rows);
  tampered.find(item => item.scenario === 'tampered-path')!.actual = true;
  assert.throws(() => validateMemoryConsistencyRows(tampered), /invalid memory-consistency row/);
  const network = structuredClone(rows);
  network[0]!.networkRequests = 1;
  assert.throws(() => validateMemoryConsistencyRows(network), /invalid memory-consistency row/);
  const secret = structuredClone(rows);
  secret[0]!.secretSafe = false;
  assert.throws(() => validateMemoryConsistencyRows(secret), /invalid memory-consistency row/);
});

test('memory consistency probe: real dist proof, tamper, fork and replay pass offline', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-memory-provenance-attestation-log-consistency.mjs');
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-memory-consistency-probe-'));
  try {
    const first = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const summary = JSON.parse(first.stdout.trim());
    assert.equal(summary.status, 'PASS');
    assert.equal(summary.requestCount, 0);
    assert.equal(summary.fromSize, 3);
    assert.equal(summary.toSize, 8);
    assert.equal(summary.assessment.observations, 7);
    assert.equal(summary.assessment.realScreen, false);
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
    assert.equal(saved.status, 'PASS');
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
