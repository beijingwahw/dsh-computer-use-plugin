import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { RECOVERY_PHASES, planRecoveryPhases, runRecoverySession, validateRecoverySession } from '../scripts/recovery_orchestrator.mjs';
const digest = 'a'.repeat(64);
function session(status = 'FAILED') {
  const base = { schema: 1, kind: 'desktop-recovery-session', runId: 'run-1', platform: 'win32', distManifestSha256: digest, evidenceCodeSha256: digest, attempt: 2, sessionStatus: status, retryAllowed: status !== 'PASS', failedPhase: status === 'FAILED' ? 'long-horizon-recovery' : null, phases: RECOVERY_PHASES.map((phase, index) => ({ id: phase.id, status: status === 'PASS' ? 'PASS' : index === 0 ? 'PASS' : index === 1 ? 'FAILED' : 'PENDING', reportSha256: status === 'PASS' || index === 0 ? digest : null })), history: [] };
  return { ...base, manifestSha256: createHash('sha256').update(JSON.stringify(base)).digest('hex') };
}
test('recovery session rejects an incomplete PASS', () => {
  const value = session('PASS');
  value.phases[2].status = 'PENDING';
  assert.match(validateRecoverySession(value).join(','), /PASS session has incomplete phases/);
});
test('resume plan keeps durable phases and schedules only unfinished phases', () => {
  assert.deepEqual(planRecoveryPhases(session()), ['long-horizon-recovery', 'long-horizon-repetitions']);
});
test('failed session is resumable and identity-bound', () => {
  const value = session();
  assert.deepEqual(validateRecoverySession(value, { expectedRunId: 'run-1', expectedPlatform: 'win32' }), []);
  assert.match(validateRecoverySession(value, { expectedRunId: 'other' }).join(','), /runId mismatch/);
});

test('resume durably records a changed receipt without running subsequent probes', async t => {
  const outputDir = mkdtempSync(join(tmpdir(), 'recovery-resume-'));
  t.after(() => rmSync(outputDir, { recursive: true, force: true }));
  const { manifestSha256, ...value } = session();
  value.platform = process.platform;
  value.evidenceCodeSha256 = evidenceCodeSha256();
  value.distManifestSha256 = createHash('sha256').update(readFileSync(new URL('../dist/.manifest.json', import.meta.url))).digest('hex');
  const path = join(outputDir, 'recovery-session.json');
  writeFileSync(path, JSON.stringify({
    ...value, manifestSha256: createHash('sha256').update(JSON.stringify(value)).digest('hex'),
  }));
  const previousReceipt = join(outputDir, RECOVERY_PHASES[0].report);
  mkdirSync(dirname(previousReceipt));
  writeFileSync(previousReceipt, '{}');
  await assert.rejects(runRecoverySession({ outputDir, runId: value.runId, resume: true }),
    /restart-security:previous report changed/);
  const current = JSON.parse(readFileSync(path, 'utf8'));
  assert.deepEqual(validateRecoverySession(current), []);
  assert.equal(current.attempt, 3);
  assert.equal(current.sessionStatus, 'FAILED');
  assert.equal(current.failedPhase, 'restart-security');
  assert.equal(readdirSync(outputDir).some(name => name.includes('.tmp-')), false);
});
