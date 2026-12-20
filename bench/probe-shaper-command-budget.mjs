import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { shaperExecOptions, shaperProbeOptions } from '../dist/environmentShaper.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'bench/evidence/shaper-command-budget/probe.json');
const CHILD = "console.log(process.pid); setTimeout(() => {}, 30000);";

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function cleanup(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (!alive(pid)) return true;
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  return !alive(pid);
}

function runExec() {
  return new Promise((resolveRun) => {
    const started = Date.now();
    execFile(process.execPath, ['-e', CHILD], shaperExecOptions(), (error, stdout) => {
      const elapsedMs = Date.now() - started;
      const pid = Number(String(stdout ?? '').trim());
      const cleaned = cleanup(pid);
      resolveRun({
        elapsed_ms: elapsedMs,
        timed_out: Boolean(error && error.killed),
        signal: error?.signal ?? null,
        code: error?.code ?? null,
        child_pid_observed: Number.isInteger(pid) && pid > 0,
        child_alive_after_return: alive(pid),
        child_cleaned: cleaned,
      });
    });
  });
}

function runSpawnSync() {
  const started = Date.now();
  const result = spawnSync(process.execPath, ['-e', CHILD], shaperProbeOptions('where'));
  const elapsedMs = Date.now() - started;
  const pid = Number(String(result.stdout ?? '').trim());
  const cleaned = cleanup(pid);
  return {
    elapsed_ms: elapsedMs,
    timed_out: result.error?.code === 'ETIMEDOUT',
    signal: result.signal ?? null,
    status: result.status,
    child_pid_observed: Number.isInteger(pid) && pid > 0,
    child_alive_after_return: alive(pid),
    child_cleaned: cleaned,
  };
}

const exec = await runExec();
const probe = runSpawnSync();
const pass = exec.timed_out && !exec.child_alive_after_return && exec.child_cleaned
  && probe.timed_out && !probe.child_alive_after_return && probe.child_cleaned
  && exec.elapsed_ms < 15_000 && probe.elapsed_ms < 5_000;
const report = {
  status: pass ? 'PASS' : 'FAIL',
  scope: 'production shaper exec/probe options bound local direct child processes',
  exec,
  probe,
  options: { exec: shaperExecOptions(), probe: shaperProbeOptions('where') },
  boundary: {
    descendant_process_tree_cleanup: false,
    native_thread_cancellation: false,
    live_pathological_external_command: false,
  },
};
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report));
if (!pass) process.exitCode = 1;
