#!/usr/bin/env node
// One invocation owns one new, unsaved document. No input retry.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';
import { macPreflightCodeSha256 } from './macPreflightFingerprint.mjs';
import { textEditGate } from './nativeEditorGates.mjs';
import { collectMacPreflight } from './probe-macos-preflight.mjs';
import { sha256, readPreflightSnapshot, textEditBundles, textEditScope } from './textEditIdentity.mjs';
import { validateMacPreflightReport } from '../scripts/verify_macos_preflight_report.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_DIR = resolve(ROOT, 'bench/evidence/cross-platform-real-apps');
const failed = reason => ({ status: 'FAIL', reason, inputGateExecuted: false });

function measure(identity, file) {
  if (process.platform !== 'darwin')
    return { status: 'SKIP', reason: 'non-darwin-host', inputGateExecuted: false };
  if (!identity.runId?.trim()) return failed('missing-run-id');
  if (!existsSync(file)) return failed('mac-preflight-missing');
  let snapshot;
  try { snapshot = readPreflightSnapshot(file); }
  catch { return failed('mac-preflight-invalid'); }
  const { report, digest } = snapshot;
  if (validateMacPreflightReport(report).length || report.status !== 'PASS' ||
      report.runId !== identity.runId || report.distManifestSha256 !== identity.distManifestSha256 ||
      report.evidenceCodeSha256 !== identity.evidenceCodeSha256 ||
      report.macPreflightCodeSha256 !== identity.macPreflightCodeSha256)
    return failed('mac-preflight-invalid-or-stale');

  // Recheck the current console and Automation permission for every sample.
  // The gate also checks realpath and the bundle selected by Apple Events.
  const live = collectMacPreflight();
  const editor = textEditBundles.find(path => sha256(path) === report.appDigest);
  if (live.status !== 'PASS' || live.appDigest !== report.appDigest ||
      live.distManifestSha256 !== report.distManifestSha256 ||
      live.evidenceCodeSha256 !== report.evidenceCodeSha256 ||
      live.macPreflightCodeSha256 !== report.macPreflightCodeSha256 || !editor)
    return failed('mac-preflight-changed');
  const native = textEditGate(editor, live.capabilities.gui);
  return { sourcePreflightDigest: digest, ...native, status: native.status === 'PASS' ? 'PASS' : 'FAIL' };
}

export function runMacTextEditProbe(output, preflightPath = resolve(DEFAULT_DIR, 'mac-preflight.json')) {
  if (existsSync(output)) throw new Error('refusing to replace an existing TextEdit receipt');
  mkdirSync(dirname(output), { recursive: true });
  const identity = {
    schema: 1, platform: 'darwin', scope: textEditScope,
    ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
    distManifestSha256: sha256(readFileSync(resolve(ROOT, 'dist/.manifest.json'))),
    evidenceCodeSha256: evidenceCodeSha256(), macPreflightCodeSha256: macPreflightCodeSha256(),
  };
  const result = measure(identity, preflightPath);
  const receipt = {
    ...identity, ...result,
    boundary: { realTextEdit: result.status === 'PASS', userProfileTouched: false,
      unsavedDocumentOnly: true, windowSetRestored: result.checks?.windowSetRestored === true },
  };
  const report = { ...receipt, evidenceDigest: sha256(JSON.stringify(receipt)) };
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = runMacTextEditProbe(process.argv[2] ?? resolve(DEFAULT_DIR, 'macos-textedit.json'), process.argv[3]);
  console.log(JSON.stringify(report));
  if (report.status !== 'PASS') process.exitCode = 1;
}
