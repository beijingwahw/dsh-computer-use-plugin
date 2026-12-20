import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvidenceSession, finalizeEvidenceSession, readEvidenceSession, recordEvidenceGate, sessionStatus } from '../scripts/evidence_session.mjs';

test('evidence session resumes from a hash-chained gate log and finalizes only when complete', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-evidence-session-'));
  try {
    createEvidenceSession({ directory, runId: 'unit-run', platforms: ['win32'] });
    recordEvidenceGate(directory, { platform: 'win32', gate: 'native-input', status: 'PASS', receiptSha256: 'a'.repeat(64) });
    recordEvidenceGate(directory, { platform: 'win32', gate: 'restart-security', status: 'PASS' });
    recordEvidenceGate(directory, { platform: 'win32', gate: 'long-horizon-recovery', status: 'PASS' });
    const resumed = readEvidenceSession(directory);
    assert.equal(resumed.events.length, 3);
    assert.equal(sessionStatus(directory).resumable, true);
    const final = finalizeEvidenceSession(directory);
    assert.equal(final.status, 'FINAL');
    assert.match(final.finalDigest ?? '', /^[0-9a-f]{64}$/);
    assert.throws(() => recordEvidenceGate(directory, { platform: 'win32', gate: 'native-input', status: 'PASS' }), /already finalized/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
