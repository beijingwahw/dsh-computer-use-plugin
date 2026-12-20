import assert from 'node:assert/strict';
import test from 'node:test';
import { collectMacPreflight } from '../bench/probe-macos-preflight.mjs';
import { validateMacPreflightReport } from '../scripts/verify_macos_preflight_report.mjs';
import { macPreflightCodeSha256 } from '../bench/macPreflightFingerprint.mjs';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';

test('macOS preflight receipt is source-bound and explicit on non-macOS hosts', () => {
  const report: any = collectMacPreflight({ platform: 'linux' });
  report.runId = 'test-preflight';
  assert.equal(report.status, 'SKIP');
  assert.equal(report.evidenceCodeSha256, evidenceCodeSha256());
  assert.equal(report.macPreflightCodeSha256, macPreflightCodeSha256());
  assert.match(report.distManifestSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(validateMacPreflightReport(report), []);
});

test('macOS preflight verifier rejects source drift and malformed capability claims', () => {
  const report: any = collectMacPreflight({ platform: 'linux' });
  report.runId = 'test-preflight';
  report.evidenceCodeSha256 = '0'.repeat(64);
  assert.match(validateMacPreflightReport(report).join('|'), /evidenceCodeSha256/);
  const malformed = { ...collectMacPreflight({ platform: 'linux' }), runId: 'test-preflight', evidenceCodeSha256: evidenceCodeSha256(), macPreflightCodeSha256: macPreflightCodeSha256(), checks: { kernel: true } };
  assert.match(validateMacPreflightReport(malformed).join('|'), /checks/);
});

test('macOS preflight rejects contradictory skip, pass and failure records', () => {
  const skipped = collectMacPreflight({ platform: 'win32' });
  const passed = collectMacPreflight({
    platform: 'darwin', uid: 501, consoleOwner: '501', exists: () => true,
    run: () => ({ status: 0, stdout: 'TextEdit\n' }),
  });
  const failed = {
    ...passed, status: 'FAIL', reason: 'no-graphical-session',
    checks: { ...passed.checks, graphicalSession: false, automationPermission: false },
    capabilities: { ...passed.capabilities, gui: false },
  };
  assert.deepEqual(validateMacPreflightReport(failed), []);
  const contradictions = [
    { ...skipped, checks: { ...skipped.checks, kernel: true } },
    { ...skipped, capabilities: passed.capabilities },
    { ...skipped, reason: 'no-graphical-session' },
    { ...skipped, status: 'FAIL', reason: 'no-textedit' },
    { ...passed, reason: 'textedit-automation-denied' },
    { ...passed, status: 'FAIL', reason: 'no-graphical-session' },
    { ...passed, capabilities: undefined },
    { ...passed, capabilities: { ...passed.capabilities, gui: false } },
    { ...passed, capabilities: { ...passed.capabilities, systemEvents: true } },
    { ...passed, checks: { ...passed.checks, automationPermission: false } },
    { ...failed, reason: 'textedit-automation-denied' },
    { ...failed, reason: 'arbitrary user-controlled text' },
    { ...failed, checks: { ...failed.checks, automationPermission: true } },
  ];
  for (const [index, report] of contradictions.entries())
    assert.ok(validateMacPreflightReport(report).length > 0, 'accepted contradictory preflight ' + index);
});
