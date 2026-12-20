#!/usr/bin/env node
// Same build, same worker imports, fresh Node for every arm. The control
// additionally imports the general click handlers that used to load eagerly.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';

const output = process.argv[2];
if (!output || !process.env.DSH_EVIDENCE_RUN?.trim()) throw new Error('expected output path and DSH_EVIDENCE_RUN');
const cwd = fileURLToPath(new URL('.', import.meta.url));
const src = file => readFileSync(new URL(file, import.meta.url));
const digest = data => createHash('sha256').update(data).digest('hex');
const code = evidenceCodeSha256();
const manifest = digest(src('../dist/.manifest.json'));
const imports = src('longHorizonWorker.mjs').toString().split(/\r?\n/).filter(line => /^import /.test(line));
if (!imports.some(line => line.includes('createBrowserFormReader')) ||
    !imports.some(line => line.includes('recoverDurableActionLifecycleJournal')) ||
    imports.some(line => line.includes('browserTarget'))) throw new Error('unexpected worker dependencies');

function measure(eager) {
  const script = [...imports, ...(eager ? ["import { prepareBrowserClick } from '../dist/autonomy/browserTarget.js';",
    "if (typeof prepareBrowserClick !== 'function') throw new Error('missing click handlers');"] : []),
    "if (typeof createBrowserFormReader !== 'function') throw new Error('missing reader');",
    "process.stdout.write('ready');"].join('\n');
  const start = performance.now();
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd, encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: '1', NODE_OPTIONS: '' },
  });
  const elapsed = performance.now() - start;
  if (result.error || result.status !== 0 || result.stdout !== 'ready') throw new Error('module load failed: ' +
    (result.error?.message ?? result.stderr.slice(0, 300)));
  return Number(elapsed.toFixed(3));
}
const samples = [];
for (let i = -2; i < 12; i++) {
  const row = i % 2 === 0 ? { eagerMs: measure(true), readerMs: measure(false) }
    : { readerMs: measure(false), eagerMs: measure(true) };
  if (i >= 0) samples.push(row);
}
if (manifest !== digest(src('../dist/.manifest.json')) || code !== evidenceCodeSha256())
  throw new Error('build or probe changed during comparison');
const median = values => {
  values.sort((a, b) => a - b);
  return Number(((values[5] + values[6]) / 2).toFixed(3));
};
const p50 = { eagerMs: median(samples.map(row => row.eagerMs)), readerMs: median(samples.map(row => row.readerMs)),
  pairedSavingsMs: median(samples.map(row => row.eagerMs - row.readerMs)) };
const report = { scope: 'Node launch through exit, worker imports only, no browser or controller execution',
  platform: process.platform, node: process.version, runId: process.env.DSH_EVIDENCE_RUN,
  distManifestSha256: manifest, evidenceCodeSha256: code, comparisonSha256: digest(readFileSync(fileURLToPath(import.meta.url))),
  warmupPairs: 2, order: 'alternating eager / reader first', compileCache: false,
  readerFaster: samples.filter(row => row.eagerMs > row.readerMs).length, p50, samples };
writeFileSync(resolve(output), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(report.platform, report.readerFaster, p50);
