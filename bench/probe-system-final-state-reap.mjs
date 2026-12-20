import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'bench/evidence/system-final-state-exec-reap/probe.json');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const temp = mkdtempSync(join(tmpdir(), 'dsh-final-state-reap-'));
const parentPidFile = join(temp, 'parent.pid');
const childPidFile = join(temp, 'child.pid');
const originalExecFile = childProcess.execFile;
let parentPid;
let childPid;

const parentCode = [
  'import os, pathlib, subprocess, sys, time',
  `pathlib.Path(${JSON.stringify(parentPidFile)}).write_text(str(os.getpid()))`,
  `child = subprocess.Popen([sys.executable, "-S", "-c", "import time; time.sleep(30)"])`,
  `pathlib.Path(${JSON.stringify(childPidFile)}).write_text(str(child.pid))`,
  'time.sleep(30)',
].join('\n');

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function cleanup(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  if (!alive(pid)) return true;
  try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  return !alive(pid);
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  childProcess.execFile = (_file, _args, options, callback) => {
    return originalExecFile(
      PYTHON,
      ['-c', parentCode],
      options,
      (error, stdout, stderr) => {
        // Simulate runtimes where execFile's close callback is lost after the
        // direct child exits; the production watchdog must still settle.
        if (!error) callback(error, stdout, stderr);
      },
    );
  };
  syncBuiltinESMExports();
  const { createSystemStateSession } = await import('../dist/autonomy/systemFinalState.js');
  const session = createSystemStateSession({ platform: 'win32' });
  const started = Date.now();
  let error = null;
  try {
    await session.evaluate({ kind: 'processRunning', name: 'node.exe' });
  } catch (caught) {
    error = caught;
  }
  const elapsedMs = Date.now() - started;
  parentPid = Number(readFileSync(parentPidFile, 'utf8'));
  childPid = Number(readFileSync(childPidFile, 'utf8'));
  const childAliveAfterReturn = alive(childPid);
  const childCleaned = cleanup(childPid);
  const parentCleaned = cleanup(parentPid);
  // Production default: 3s execFile timeout + 250ms watchdog grace.
  const pass = error?.code === 'ETIMEDOUT' && elapsedMs < 5_000 && childAliveAfterReturn && childCleaned && parentCleaned;
  const report = {
    status: pass ? 'PASS' : 'FAIL',
    scope: 'built final-state exec watchdog returns after direct child exit while a descendant holds stdio',
    elapsed_ms: elapsedMs,
    error_code: error?.code ?? null,
    error_signal: error?.signal ?? null,
    parent_pid_observed: Number.isInteger(parentPid) && parentPid > 0,
    descendant_pid_observed: Number.isInteger(childPid) && childPid > 0,
    descendant_alive_after_return: childAliveAfterReturn,
    descendant_cleaned: childCleaned,
    parent_cleaned: parentCleaned,
    boundary: {
      descendant_process_tree_cleanup: false,
      native_thread_cancellation: false,
      live_tasklist_powershell_reg_run: false,
    },
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  if (!pass) process.exitCode = 1;
} finally {
  childProcess.execFile = originalExecFile;
  syncBuiltinESMExports();
  cleanup(childPid);
  cleanup(parentPid);
  rmSync(temp, { recursive: true, force: true });
}
