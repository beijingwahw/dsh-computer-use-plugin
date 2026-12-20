#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { textEditBundles, sha256 } from '../bench/textEditIdentity.mjs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { macPreflightCodeSha256 } from '../bench/macPreflightFingerprint.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_REPORT = resolve(ROOT, 'bench/evidence/cross-platform-real-apps/mac-preflight.json');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function readMacPreflightReport(path = DEFAULT_REPORT) { return JSON.parse(readFileSync(path, 'utf8')); }
export function validateMacPreflightReport(report, root = ROOT) {
  const errors = [];
  const fail = (path, message) => errors.push(`${path} ${message}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.schema !== 1) fail('schema', 'must be 1');
  if (report.platform !== 'darwin') fail('platform', 'must be darwin');
  if (!['PASS', 'FAIL', 'SKIP'].includes(report.status)) fail('status', 'must be PASS, FAIL or SKIP');
  if (report.runId !== undefined && (typeof report.runId !== 'string' || !report.runId.trim())) fail('runId', 'invalid run identity');
  if (!digest(report.evidenceCodeSha256) || report.evidenceCodeSha256 !== evidenceCodeSha256(root)) fail('evidenceCodeSha256', 'missing or source mismatch');
  if (!digest(report.distManifestSha256)) fail('distManifestSha256', 'missing build identity');
  if (!digest(report.macPreflightCodeSha256) || report.macPreflightCodeSha256 !== macPreflightCodeSha256(root)) fail('macPreflightCodeSha256', 'missing or source mismatch');
  const names = ['kernel', 'textEditor', 'osascript', 'automationPermission', 'graphicalSession', 'browser'];
  const checks = report.checks;
  if (!checks || typeof checks !== 'object' || Array.isArray(checks) ||
      Object.keys(checks).length !== names.length ||
      names.some(name => !Object.hasOwn(checks, name) || typeof checks[name] !== 'boolean'))
    return [...errors, 'checks must contain exactly six boolean prerequisites'];
  const capabilities = report.capabilities;
  if (report.status === 'SKIP') {
    if (report.reason !== 'non-darwin-host') fail('reason', 'SKIP requires non-darwin-host');
    if (names.some(name => checks[name]) || capabilities !== undefined || report.appDigest !== undefined)
      fail('checks', 'SKIP must not claim any observed prerequisites or capabilities');
    return errors;
  }
  if (!checks.kernel) fail('checks.kernel', 'must indicate a Darwin host');
  if (checks.textEditor ? !textEditBundles.some(path =>
    sha256(path) === report.appDigest) : report.appDigest !== undefined)
    fail('appDigest', 'must match the observed TextEdit bundle');
  const expected = { textEditor: checks.textEditor, browser: checks.browser, gui: checks.graphicalSession };
  if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities) ||
      Object.keys(capabilities).length !== Object.keys(expected).length ||
      Object.entries(expected).some(([key, value]) => !Object.hasOwn(capabilities, key) || capabilities[key] !== value))
    fail('capabilities', 'must match the observed editor, browser and graphical session');
  const missing = [
    ['textEditor', 'no-textedit'], ['osascript', 'no-osascript'],
    ['graphicalSession', 'no-graphical-session'],
  ].find(([key]) => !checks[key]);
  if (missing && checks.automationPermission)
    fail('checks.automationPermission', 'unavailable prerequisites must prevent automation');
  if (report.status === 'PASS') {
    if (['kernel', 'textEditor', 'osascript', 'automationPermission', 'graphicalSession']
      .some(name => !checks[name])) fail('status', 'PASS requires TextEdit prerequisites');
    if (report.reason !== undefined) fail('reason', 'PASS cannot carry a failure reason');
  }
  if (report.status === 'FAIL') {
    const allowed = missing ? [missing[1]] : ['textedit-automation-denied', 'textedit-automation-timeout', 'textedit-identity-mismatch', 'textedit-automation-failed'];
    if (checks.automationPermission || !allowed.includes(report.reason))
      fail('reason', 'FAIL must identify the first unavailable prerequisite');
  }
  return errors;
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_REPORT;
  const report = existsSync(path) ? readMacPreflightReport(path) : null;
  const errors = report ? validateMacPreflightReport(report) : ['report is missing'];
  if (process.env.DSH_EVIDENCE_RUN && report?.runId !== process.env.DSH_EVIDENCE_RUN) errors.push('run identity mismatch');
  if (errors.length) { errors.forEach(error => console.error(`✖ ${error}`)); process.exitCode = 1; }
  else console.log(`✔ macOS preflight report verified: ${path}`);
}
