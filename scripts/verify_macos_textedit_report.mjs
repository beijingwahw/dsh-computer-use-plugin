#!/usr/bin/env node
import { preflightBytes, readPreflightSnapshot, sha256, textEditBundles, textEditFields, textEditScope } from '../bench/textEditIdentity.mjs';
import { validateMacPreflightReport } from './verify_macos_preflight_report.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { evidenceCodeSha256 } from '../bench/evidenceCodeFingerprint.mjs';
import { macPreflightCodeSha256 } from '../bench/macPreflightFingerprint.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DEFAULT_REPORT = resolve(ROOT, 'bench/evidence/cross-platform-real-apps/macos-textedit.json');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const candidateAppDigests = new Set(textEditBundles.map(sha256));
const passKeys = new Set(['schema', 'platform', 'runId', 'scope', 'distManifestSha256',
  'evidenceCodeSha256', 'macPreflightCodeSha256', 'sourcePreflightDigest', 'evidenceDigest', 'boundary', ...textEditFields]);
const checkNames = [
  'applicationOpened', 'automationPermissionVerified', 'textWritten', 'readbackVerified',
  'markerWrittenAtCreation', 'markerVerifiedBeforeClose', 'editorIdentityVerified',
  'windowIdentityVerified', 'windowSetRestored', 'unsavedDocumentClosed', 'closeVerified',
  'documentCountRestored',
];
const finiteNonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const finitePositive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

export function readMacTextEditReport(path = DEFAULT_REPORT) { return JSON.parse(readFileSync(path, 'utf8')); }

export function validateMacTextEditReport(report, options = {}) {
  const root = options.root ?? ROOT;
  const errors = [];
  const fail = (path, message) => errors.push(`${path} ${message}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.scope !== textEditScope) fail('scope', 'invalid TextEdit measurement');
  if (report.schema !== 1) fail('schema', 'must be 1');
  if (report.platform !== 'darwin') fail('platform', 'must be darwin');
  if (!['PASS', 'FAIL', 'SKIP'].includes(report.status)) fail('status', 'must be PASS, FAIL or SKIP');
  if (options.expectedRunId && report.runId !== options.expectedRunId) fail('runId', 'does not match expected run identity');
  if (report.runId !== undefined && (typeof report.runId !== 'string' || !report.runId.trim())) fail('runId', 'invalid run identity');
  if (!digest(report.distManifestSha256)) fail('distManifestSha256', 'missing build identity');
  if (!digest(report.evidenceCodeSha256) || report.evidenceCodeSha256 !== evidenceCodeSha256(root)) fail('evidenceCodeSha256', 'missing or source mismatch');
  if (!digest(report.macPreflightCodeSha256) || report.macPreflightCodeSha256 !== macPreflightCodeSha256(root)) fail('macPreflightCodeSha256', 'missing or source mismatch');
  if (report.status === 'SKIP') {
    if (report.reason !== 'non-darwin-host') fail('reason', 'SKIP requires non-darwin-host');
    if (report.inputGateExecuted !== false || report.boundary?.realTextEdit !== false || report.mode || report.checks) fail('inputGateExecuted', 'SKIP cannot execute the gate');
  }
  if (report.status !== 'PASS') {
    if (report.evidenceDigest !== unsignedDigest(report)) fail('evidenceDigest', 'payload mismatch');
    return errors;
  }
  if (!report.runId || report.reason !== undefined || Object.keys(report).some(k => !passKeys.has(k)))
    fail('receipt', 'PASS requires one identified sample with only measurement fields');
  if (!digest(report.sourcePreflightDigest)) fail('sourcePreflightDigest', 'preflight digest required');
  if (options.preflight !== undefined) {
    const preflight = options.preflight;
    if (validateMacPreflightReport(preflight, root).length || preflight.status !== 'PASS' ||
        ['runId', 'distManifestSha256', 'evidenceCodeSha256', 'macPreflightCodeSha256', 'appDigest']
          .some(key => report[key] !== preflight[key]) ||
        report.sourcePreflightDigest !== sha256(preflightBytes(preflight)))
      fail('sourcePreflightDigest', 'preflight bytes, bundle or identity mismatch');
  }
  if (report.mode !== 'native-textedit-applescript-input-gate' || report.inputGateExecuted !== true)
    fail('mode', 'must identify the native TextEdit gate');
  if (!finitePositive(report.latencyMs) || report.latencyMs > 30_000 || !candidateAppDigests.has(report.appDigest)) fail('native identity', 'invalid TextEdit identity or latency');
  if (!digest(report.observedTextDigest) || report.observedTextDigest !== report.expectedTextDigest) fail('readback', 'marker readback mismatch');
  if (report.documentCountBefore < 0 || ![report.documentCountBefore, report.documentCountDuring, report.documentCountAfter].every(Number.isSafeInteger) ||
      report.documentCountDuring !== report.documentCountBefore + 1 || report.documentCountAfter !== report.documentCountBefore)
    fail('documentCount', 'must restore the original document count');
  if (report.unsavedDocumentClosed !== true) fail('unsavedDocumentClosed', 'must be true');
  const phase = report.phaseLatency;
  if (!phase || phase.scope !== 'textedit-process-through-close' ||
      phase.definition !== 'TextEdit process startup through verified close' ||
      ![phase.groundingMs, phase.dispatchMs, phase.verificationMs, phase.cleanupMs, phase.totalMs].every(finitePositive) ||
      phase.totalMs !== report.latencyMs || !finiteNonnegative(phase.hostOverheadMs) ||
      Math.abs(phase.totalMs - phase.groundingMs - phase.dispatchMs - phase.verificationMs - phase.cleanupMs - phase.hostOverheadMs) > 0.01 || Object.keys(phase).length !== 8)
    fail('phaseLatency', 'must reconcile TextEdit startup, dispatch, readback, close and host overhead');
  if (!checkNames.every(key => report.checks?.[key] === true) ||
      Object.keys(report.checks).length !== checkNames.length ||
      !report.boundary || Object.keys(report.boundary).length !== 4 || report.boundary.realTextEdit !== true || report.boundary.userProfileTouched !== false ||
      report.boundary.unsavedDocumentOnly !== true || report.boundary.windowSetRestored !== true)
    fail('checks', 'must prove marker ownership, readback and cleanup');
  if (report.evidenceDigest !== unsignedDigest(report)) fail('evidenceDigest', 'payload mismatch');
  return errors;
}

function unsignedDigest(report) {
  const { evidenceDigest: _ignored, ...unsigned } = report;
  return sha256(JSON.stringify(unsigned));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_REPORT;
  try {
    const report = readMacTextEditReport(path);
    const { report: preflight } = readPreflightSnapshot(process.argv[3] ?? resolve(dirname(path), 'mac-preflight.json'));
    const errors = validateMacTextEditReport(report, { expectedRunId: process.env.DSH_EVIDENCE_RUN, preflight });
    if (report?.status !== 'PASS') errors.push('status must be PASS for native TextEdit acceptance');
    if (report?.distManifestSha256 !== sha256(readFileSync(resolve(ROOT, 'dist/.manifest.json'))))
      errors.push('build manifest mismatch');
    if (errors.length) throw new Error(errors.join(', '));
    console.log('TextEdit receipt verified:', path);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
