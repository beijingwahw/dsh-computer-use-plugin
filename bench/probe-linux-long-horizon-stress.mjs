#!/usr/bin/env node
// Cross-platform long-horizon stress for native Linux editor gates. Each
// sample launches a fresh private X11 pair while bounded CPU workers keep the
// host under load. A failed sample is retained in the report and never retried.
import { availableParallelism, cpus } from 'node:os';
import { once } from 'node:events';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { linuxEditorGate } from './nativeEditorGates.mjs';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';

if (!isMainThread && workerData?.linuxStressLoad === true) {
  const state = new Int32Array(workerData.stop);
  const deadline = performance.now() + 300_000;
  let value = 1;
  parentPort.postMessage('ready');
  while (!Atomics.load(state, 0) && performance.now() < deadline) {
    for (let j = 0; j < 32768; j++) value = Math.imul(value + j, 1664525) + 1013904223;
  }
  Atomics.store(state, 1, value);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ? resolve(process.argv[2]) : resolve(ROOT, 'bench/evidence/cross-platform-real-apps/linux/long-stress.json');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const available = command => childProcess.spawnSync('sh', ['-lc', `command -v ${JSON.stringify(command)}`], { stdio: 'ignore' }).status === 0;
const cpu = () => {
  let total = 0, idle = 0;
  for (const { times } of cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.irq + times.idle;
  }
  return { total, idle };
};
const count = Number(process.env.DSH_LINUX_STRESS_COUNT ?? 30);
const capacity = availableParallelism();
const workers = Number(process.env.DSH_LINUX_STRESS_WORKERS ?? Math.max(1, Math.min(8, Math.floor(capacity * 0.8))));

export function checkLinuxLongStress(report, long = false) {
  const s = report?.stress;
  const errors = [];
  if (!s || report.status !== 'PASS' || report.platform !== 'linux' || !Number.isSafeInteger(s.count) ||
      s.count < (long ? 20 : 1) || s.count > 200 || !Number.isSafeInteger(s.workers) || s.workers < 1 ||
      !Number.isSafeInteger(s.capacity) || s.capacity < s.workers || s.workers > Math.min(24, Math.floor(s.capacity * 0.8)) ||
      s.stopped !== true || !Array.isArray(s.rows) || s.rows.length !== s.count || !Array.isArray(s.samples) ||
      s.samples.length !== Math.ceil(s.count / 5) || !Number.isFinite(s.durationMs) || s.durationMs <= 0) {
    return ['linux stress shape or lifetime'];
  }
  for (const [index, row] of s.rows.entries()) {
    if (row?.seq !== index + 1 || !['gedit', 'gnome-text-editor'].includes(row.editor) || row.status !== 'PASS' ||
        !Number.isFinite(row.sessionMs) || row.sessionMs <= 0 || !Number.isFinite(row.latencyMs) || row.latencyMs <= 0 ||
        row.cleanup?.residualWindows !== 0 || row.cleanup?.residualProcesses !== 0) {
      errors.push('linux stress sample ' + (index + 1));
    }
  }
  for (const [index, sample] of s.samples.entries()) {
    if (sample?.through !== Math.min(s.count, (index + 1) * 5) || !Number.isSafeInteger(sample.total) || sample.total <= 0 ||
        !Number.isSafeInteger(sample.idle) || sample.idle < 0 || sample.idle > sample.total) errors.push('linux stress CPU sample');
  }
  return errors;
}

async function main() {
  if (process.platform !== 'linux') throw new Error('linux host required');
  if (!Number.isSafeInteger(count) || count < 20 || count > 200 || !Number.isSafeInteger(workers) || workers < 1 ||
      workers > Math.min(24, Math.floor(capacity * 0.8))) throw new Error('invalid Linux stress size or worker count');
  const stop = new SharedArrayBuffer(8);
  const state = new Int32Array(stop);
  const threads = [];
  let lost = false;
  const stress = { count, workers, capacity, logical: cpus().length, stopped: false, rows: [], samples: [], durationMs: 0 };
  const report = {
    schema: 1,
    ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
    platform: 'linux',
    scope: 'independent native Linux editor input gates under bounded CPU load',
    distManifestSha256: sha256(readFileSync(resolve(ROOT, 'dist/.manifest.json'))),
    evidenceCodeSha256: evidenceCodeSha256(ROOT),
    stress,
    status: 'FAIL',
    evidenceDigest: null,
  };
  const started = performance.now();
  try {
    const ready = [];
    for (let i = 0; i < workers; i++) {
      const worker = new Worker(new URL(import.meta.url), { workerData: { linuxStressLoad: true, stop } });
      threads.push(worker);
      worker.on('error', () => { lost = true; });
      worker.on('exit', () => { if (!Atomics.load(state, 0)) lost = true; });
      ready.push(once(worker, 'message'));
    }
    await Promise.all(ready);
    await sleep(500);
    let before = cpu();
    for (let i = 0; i < count; i++) {
      if (lost) throw new Error('Linux stress worker lost');
      const editor = i % 2 === 0 ? 'gedit' : 'gnome-text-editor';
      const sampleStarted = performance.now();
      const receipt = linuxEditorGate(editor, available);
      const row = { seq: i + 1, editor, status: receipt.status, sessionMs: receipt.sessionMs ?? null,
        latencyMs: receipt.latencyMs ?? null, cleanup: receipt.cleanup ?? null };
      stress.rows.push(row);
      if (receipt.status !== 'PASS') throw new Error(`Linux editor sample ${i + 1} failed`);
      if ((i + 1) % 5 === 0 || i + 1 === count) {
        const after = cpu();
        stress.samples.push({ through: i + 1, total: after.total - before.total, idle: after.idle - before.idle,
          wallMs: Number((performance.now() - sampleStarted).toFixed(2)) });
        before = after;
      }
    }
    stress.durationMs = Number((performance.now() - started).toFixed(2));
    report.status = 'PASS';
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    stress.durationMs = Number((performance.now() - started).toFixed(2));
  } finally {
    Atomics.store(state, 0, 1);
    const exits = await Promise.allSettled(threads.map(thread => thread.terminate()));
    stress.stopped = !lost && exits.length === workers && exits.every(item => item.status === 'fulfilled');
    const { evidenceDigest: _unused, ...unsigned } = report;
    report.evidenceDigest = sha256(JSON.stringify(unsigned));
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(JSON.stringify(report));
  if (report.status !== 'PASS') process.exitCode = 1;
}

if (isMainThread && process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) await main();
