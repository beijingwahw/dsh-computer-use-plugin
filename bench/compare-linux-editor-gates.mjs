#!/usr/bin/env node
// Alternate the execution order inside each pair. Keep failures in the raw
// output and refuse to report a speedup for an incomplete experiment.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateLinuxEditorReceipt } from '../scripts/verify_linux_native_editor_matrix_report.mjs';
import { linuxEditorGate } from './nativeEditorGates.mjs';

const [baselinePath, output, count = '10'] = process.argv.slice(2);
const n = Number(count);
if (process.platform !== 'linux' || !baselinePath || !output || !Number.isSafeInteger(n) || n < 2 || n % 2)
  throw new Error('Expected Linux, a trusted prior nativeEditorGates.mjs, an output file and an even pair count');
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const candidatePath = new URL('./nativeEditorGates.mjs', import.meta.url);
const baseline = hash(baselinePath), candidate = hash(candidatePath);
if (baseline === candidate) throw new Error('identical implementations');
const gates = { baseline: (await import(pathToFileURL(resolve(baselinePath)))).linuxEditorGate, candidate: linuxEditorGate };
const editors = ['gedit', 'gnome-text-editor'];
const pairs = [];
for (let index = 0; index < n; index++) {
  for (const editor of editors) {
    const order = index % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
    const pair = { index, editor, order };
    for (const arm of order) pair[arm] = gates[arm](editor, () => true);
    pairs.push(pair);
  }
}
if (baseline !== hash(baselinePath) || candidate !== hash(candidatePath)) throw new Error('source changed');
const markers = new Set();
const passed = pairs.every(pair => pair.order.every(arm => {
  const item = pair[arm];
  if (arm === 'candidate' && validateLinuxEditorReceipt(item, pair.editor).length) return false;
  if (item.status !== 'PASS' || item.checks?.focusMismatchRefused !== true || item.checks.decoyUnchanged !== true ||
      !item.expectedTextDigest || item.expectedTextDigest !== item.observedTextDigest ||
      item.cleanup?.residualProcesses !== 0 || item.cleanup.residualWindows !== 0 ||
      !Number.isFinite(item.latencyMs) || !(item.sessionMs >= item.latencyMs) || markers.has(item.expectedTextDigest)) return false;
  markers.add(item.expectedTextDigest);
  return true;
}));
function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return Number(((sorted[n / 2] + sorted[n / 2 - 1]) / 2).toFixed(3));
}
const summary = passed ? editors.map(editor => {
  const rows = pairs.filter(pair => pair.editor === editor);
  const metric = key => ({
    baseline: median(rows.map(pair => pair.baseline[key])),
    candidate: median(rows.map(pair => pair.candidate[key])),
    pairedSavings: median(rows.map(pair => pair.baseline[key] - pair.candidate[key])),
    faster: rows.filter(pair => pair.baseline[key] > pair.candidate[key]).length,
  });
  return { editor, latencyMs: metric('latencyMs'), sessionMs: metric('sessionMs') };
}) : null;
writeFileSync(output, JSON.stringify({ baseline, candidate, n, passed, summary, pairs }, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(summary ?? pairs.flatMap(pair => pair.order.filter(arm => pair[arm].status !== 'PASS')
  .map(arm => [pair.index, pair.editor, arm, pair[arm].reason]))));
if (!passed) process.exitCode = 1;
