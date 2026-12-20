import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  MEMORY_ATTESTATION_LOG_SCENARIOS,
  assessMemoryAttestationLogEvidence,
  expectedMemoryAttestationLogOutcome,
  memoryAttestationLogEvidenceDigest,
  validateMemoryAttestationLogRows,
  type MemoryAttestationLogBenchmarkRow,
} from '../bench/memoryProvenanceAttestationLogBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

function row(scenario: string): MemoryAttestationLogBenchmarkRow {
  const expected = expectedMemoryAttestationLogOutcome(scenario);
  return {
    caseId: 'memory-provenance-attestation-log',
    family: 'deterministic-ed25519-rfc6962-append-only',
    run: 1,
    scenario: scenario as MemoryAttestationLogBenchmarkRow['scenario'],
    ok: true,
    expected,
    actual: expected,
    networkRequests: 0,
    secretSafe: true,
    logDigest: 'a'.repeat(64),
    headHash: 'b'.repeat(64),
    merkleRoot: 'c'.repeat(64),
  };
}

function allRows(): MemoryAttestationLogBenchmarkRow[] {
  return MEMORY_ATTESTATION_LOG_SCENARIOS.map(row);
}

test('memory attestation log benchmark: eight scenarios validate and digest deterministically', () => {
  const rows = allRows();
  assert.equal(validateMemoryAttestationLogRows(rows), true);
  const assessment = assessMemoryAttestationLogEvidence(rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.observations, 8);
  assert.equal(assessment.verified, 5);
  assert.equal(assessment.rejected, 3);
  const digest = memoryAttestationLogEvidenceDigest(rows);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, memoryAttestationLogEvidenceDigest(allRows()));
});

test('memory attestation log benchmark: tampered evidence cannot be laundered', () => {
  const rows = allRows();
  const tampered = structuredClone(rows);
  tampered.find(item => item.scenario === 'tampered-entry')!.actual = true;
  assert.throws(() => validateMemoryAttestationLogRows(tampered), /invalid memory-attestation-log row/);
  const network = structuredClone(rows);
  network[0]!.networkRequests = 1;
  assert.throws(() => validateMemoryAttestationLogRows(network), /invalid memory-attestation-log row/);
  const secret = structuredClone(rows);
  secret[0]!.secretSafe = false;
  assert.throws(() => validateMemoryAttestationLogRows(secret), /invalid memory-attestation-log row/);
});

test('memory attestation log probe: real dist chain, revocation, rotation and replay pass offline', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-memory-provenance-attestation-log.mjs');
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-memory-attestation-log-probe-'));
  try {
    const first = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const summary = JSON.parse(first.stdout.trim());
    assert.equal(summary.status, 'PASS');
    assert.equal(summary.requestCount, 0);
    assert.equal(summary.entryCount, 1);
    assert.equal(summary.assessment.observations, 8);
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
