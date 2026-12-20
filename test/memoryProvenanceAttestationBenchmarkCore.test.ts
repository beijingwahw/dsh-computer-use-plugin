import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  MEMORY_ATTESTATION_SCENARIOS,
  assessMemoryAttestationEvidence,
  expectedMemoryAttestationOutcome,
  memoryAttestationEvidenceDigest,
  validateMemoryAttestationRows,
  type MemoryAttestationBenchmarkRow,
} from '../bench/memoryProvenanceAttestationBenchmarkCore.mjs';

const execFileAsync = promisify(execFile);
const childEnv = (): NodeJS.ProcessEnv => ({ ...process.env, NODE_V8_COVERAGE: '' });

function row(scenario: string): MemoryAttestationBenchmarkRow {
  const expected = expectedMemoryAttestationOutcome(scenario);
  return {
    caseId: 'memory-provenance-attestation',
    family: 'deterministic-ed25519-rfc6962',
    run: 1,
    scenario: scenario as MemoryAttestationBenchmarkRow['scenario'],
    ok: true,
    expected,
    actual: expected,
    networkRequests: 0,
    secretSafe: true,
    envelopeDigest: 'a'.repeat(64),
    merkleRoot: 'b'.repeat(64),
  };
}

function allRows(): MemoryAttestationBenchmarkRow[] {
  return MEMORY_ATTESTATION_SCENARIOS.map(row);
}

test('memory attestation benchmark: seven scenarios validate and digest deterministically', () => {
  const rows = allRows();
  assert.equal(validateMemoryAttestationRows(rows), true);
  const assessment = assessMemoryAttestationEvidence(rows);
  assert.equal(assessment.status, 'PASS');
  assert.equal(assessment.observations, 7);
  assert.equal(assessment.verified, 3);
  assert.equal(assessment.rejected, 4);
  const digest = memoryAttestationEvidenceDigest(rows);
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.equal(digest, memoryAttestationEvidenceDigest(allRows()));
});

test('memory attestation benchmark: tampered evidence cannot be laundered', () => {
  const rows = allRows();
  const tampered = structuredClone(rows);
  tampered.find(item => item.scenario === 'tampered-signature')!.actual = true;
  assert.throws(() => validateMemoryAttestationRows(tampered), /invalid memory-attestation row/);
  const network = structuredClone(rows);
  network[0]!.networkRequests = 1;
  assert.throws(() => validateMemoryAttestationRows(network), /invalid memory-attestation row/);
  const secret = structuredClone(rows);
  secret[0]!.secretSafe = false;
  assert.throws(() => validateMemoryAttestationRows(secret), /invalid memory-attestation row/);
});

test('memory attestation probe: real dist signature, Merkle, store and replay evidence pass offline', async () => {
  const script = resolve(import.meta.dirname, '..', 'bench', 'probe-memory-provenance-attestation.mjs');
  const outDir = await mkdtemp(join(tmpdir(), 'dsh-memory-attestation-probe-'));
  try {
    const first = await execFileAsync(process.execPath, [script, '--offline-only', '--out-dir', outDir], {
      timeout: 30_000,
      env: childEnv(),
    });
    const summary = JSON.parse(first.stdout.trim());
    assert.equal(summary.status, 'PASS');
    assert.equal(summary.requestCount, 0);
    assert.equal(summary.recordCount, 5);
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
