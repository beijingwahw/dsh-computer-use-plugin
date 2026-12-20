#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const checks = ['applicationOpened', 'windowFocused', 'textWritten', 'fileReadbackVerified', 'isolatedXdgProfile',
  'privateDisplay', 'windowManagerReady', 'exactWindowClosed', 'pidBound', 'focusMismatchRefused', 'decoyUnchanged',
  'unauthorizedDisplayRefused', 'postCloseReadbackVerified', 'windowInventoryVerified'];
const finite = value => Number.isFinite(value) && value >= 0;

export function validateLinuxEditorReceipt(item, editor) {
  const errors = [];
  if (!item || typeof item !== 'object') return ['missing editor receipt'];
  if (item.status !== 'PASS' || item.inputGateExecuted !== true || item.mode !== 'native-linux-editor-input-gate')
    errors.push('native gate did not pass');
  if (!['gedit', 'gnome-text-editor', 'mousepad', 'kate', 'xed'].includes(editor) ||
      item.appDigest !== createHash('sha256').update(editor).digest('hex')) errors.push('editor identity mismatch');
  if (!digest(item.observedTextDigest) || item.observedTextDigest !== item.expectedTextDigest) errors.push('marker readback mismatch');
  if (!Number.isSafeInteger(item.windowPid) || item.windowPid <= 0 || !finite(item.latencyMs) ||
      !finite(item.cleanupMs) || item.cleanupMs <= 0 || !finite(item.sessionMs) ||
      item.sessionMs + 0.02 < item.latencyMs + item.cleanupMs) errors.push('invalid PID or session latency');
  const t = item.phaseLatency;
  if (!t || t.scope !== 'editor-activation-to-readback' ||
      t.definition !== 'private editor activation through file readback; cleanup is separate' ||
      ![t.groundingMs, t.dispatchMs, t.verificationMs, t.totalMs].every(ms => finite(ms) && ms > 0) || t.totalMs !== item.latencyMs ||
      Math.abs(t.totalMs - t.groundingMs - t.dispatchMs - t.verificationMs) > 0.01) errors.push('phaseLatency inconsistent');
  if (!Number.isSafeInteger(item.activationRetries) || item.activationRetries < 0 || item.activationRetries > 3)
    errors.push('invalid activation retry count');
  if (!checks.every(key => item.checks?.[key] === true) || Object.values(item.checks).some(value => value !== true))
    errors.push('checks incomplete');
  if (item.cleanup?.closeSent !== true || item.cleanup.closed !== true ||
      item.cleanup.residualWindows !== 0 || item.cleanup.residualProcesses !== 0) errors.push('cleanup failed');
  return errors;
}

export function readLinuxNativeEditorMatrixReport(path) { return JSON.parse(readFileSync(path, 'utf8')); }
export function validateLinuxNativeEditorMatrixReport(report) {
  const errors = [];
  const fail = (p, m) => errors.push(`${p} ${m}`);
  if (!report || typeof report !== 'object' || Array.isArray(report)) return ['report must be an object'];
  if (report.schema !== 1 || report.platform !== 'linux' || report.status !== 'PASS') fail('report', 'must be a passing Linux matrix');
  if (!digest(report.distManifestSha256)) fail('distManifestSha256', 'missing build identity');
  if (!digest(report.evidenceCodeSha256)) fail('evidenceCodeSha256', 'missing evidence source identity');
  if (!Array.isArray(report.editors) || report.editors.length !== 2 || JSON.stringify(report.editors.map(item => item?.editor)) !== JSON.stringify(['gedit', 'gnome-text-editor']))
    fail('editors', 'must contain the ordered native editor pair');
  if (Array.isArray(report.editors)) {
    const markers = new Set();
    for (const [i, item] of report.editors.entries()) {
      for (const error of validateLinuxEditorReceipt(item, item?.editor)) fail('editors[' + i + ']', error);
      if (markers.has(item?.expectedTextDigest)) fail('editors', 'reused marker');
      markers.add(item?.expectedTextDigest);
    }
  }
  const { evidenceDigest, ...payload } = report;
  if (createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex') !== evidenceDigest) fail('evidenceDigest', 'payload mismatch');
  return errors;
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = resolve(process.argv[2] ?? 'bench/evidence/cross-platform-real-apps/linux/editor-matrix.json');
  const report = existsSync(path) ? readLinuxNativeEditorMatrixReport(path) : null;
  const errors = report ? validateLinuxNativeEditorMatrixReport(report) : ['report is missing'];
  if (process.env.DSH_EVIDENCE_RUN && report?.runId !== process.env.DSH_EVIDENCE_RUN) errors.push('run identity mismatch');
  if (errors.length) { errors.forEach(error => console.error(`✖ ${error}`)); process.exitCode = 1; }
  else console.log(`✔ Linux native editor matrix verified: ${path}`);
}
