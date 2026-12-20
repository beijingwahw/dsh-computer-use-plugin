#!/usr/bin/env node
// Run the same native application gate against multiple Linux editors in separate
// private X11 environments. Every editor owns its own disposable XDG profile.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import childProcess from 'node:child_process';
import { linuxEditorGate } from './nativeEditorGates.mjs';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ? resolve(process.argv[2]) : resolve(ROOT, 'bench/evidence/cross-platform-real-apps/linux/editor-matrix.json');
const manifestPath = resolve(ROOT, 'dist/.manifest.json');
const digest = value => createHash('sha256').update(String(value), 'utf8').digest('hex');
const payloadDigest = value => digest(JSON.stringify(value));
const available = command => childProcess.spawnSync('sh', ['-lc', `command -v ${JSON.stringify(command)}`], { stdio: 'ignore' }).status === 0;
const editors = ['gedit', 'gnome-text-editor'];
const report = {
  schema: 1,
  ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
  platform: 'linux',
  scope: 'independent native Linux editor input gates in private X11 sessions',
  distManifestSha256: digest(readFileSync(manifestPath)),
  evidenceCodeSha256: evidenceCodeSha256(ROOT),
  editors: [],
  status: 'FAIL',
  evidenceDigest: null,
};
for (const editor of editors) {
  const result = linuxEditorGate(editor, available);
  report.editors.push({ editor, ...result });
}
report.status = report.editors.every(item => item.status === 'PASS' && item.inputGateExecuted === true) ? 'PASS' : 'FAIL';
const { evidenceDigest: _unused, ...unsignedReport } = report;
report.evidenceDigest = payloadDigest(unsignedReport);
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', 'utf8');
console.log(JSON.stringify(report));
if (report.status !== 'PASS') process.exitCode = 1;
