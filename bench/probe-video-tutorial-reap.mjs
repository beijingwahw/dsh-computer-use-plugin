/** Probe video-tutorial timeout cleanup when a descendant inherits stdio. */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { analyzeVideoTutorial } from '../dist/autonomy/videoTutorial.js';

const root = await mkdtemp(join(tmpdir(), 'dsh-video-reap-probe-'));
const site = join(root, 'site');
const parentPidFile = join(root, 'parent.pid');
const childPidFile = join(root, 'child.pid');
const previousPath = process.env.PYTHONPATH;
const previousTemp = Object.fromEntries(['TMPDIR', 'TEMP', 'TMP'].map(key => [key, process.env[key]]));
let descendantPid;
let hungAfterGuard = false;
let finishedAfterDescendantCleanup = false;
let errorKind;
let elapsedSeconds;
const started = performance.now();

try {
  const { mkdir } = await import('node:fs/promises');
  await mkdir(site);
  await writeFile(join(site, 'sitecustomize.py'), [
    'import os, pathlib, subprocess, sys, time',
    `pathlib.Path(${JSON.stringify(parentPidFile)}).write_text(str(os.getpid()))`,
    `child = subprocess.Popen([sys.executable, '-S', '-c', 'import time; time.sleep(30)'])`,
    `pathlib.Path(${JSON.stringify(childPidFile)}).write_text(str(child.pid))`,
    'time.sleep(30)',
  ].join('\n'));
  process.env.PYTHONPATH = previousPath ? `${site}${delimiter}${previousPath}` : site;
  for (const key of ['TMPDIR', 'TEMP', 'TMP']) process.env[key] = root;

  const analysis = analyzeVideoTutorial(Buffer.from('probe'), { source: 'probe.avi', timeoutMs: 500 });
  const guard = new Promise((_, reject) => {
    setTimeout(() => reject(new Error('probe guard exceeded')), 1_500);
  });
  try {
    await Promise.race([analysis, guard]);
  } catch (error) {
    errorKind = error && typeof error === 'object' ? error.kind : undefined;
  }
  hungAfterGuard = errorKind === undefined;
  descendantPid = await readFile(childPidFile, 'utf8').then(value => Number(value)).catch(() => undefined);
  if (descendantPid !== undefined) {
    try { process.kill(descendantPid); } catch { /* already exited */ }
  }
  try {
    await analysis;
  } catch (error) {
    errorKind = error && typeof error === 'object' ? error.kind : error?.name;
  }
  finishedAfterDescendantCleanup = errorKind !== undefined;
  const entries = await readdir(root);
  const temporaryRootsRemaining = entries.filter(name => name.startsWith('dsh-video-analysis-'));
  console.log(JSON.stringify({
    hung_after_guard: hungAfterGuard,
    finished_after_descendant_cleanup: finishedAfterDescendantCleanup,
    elapsed_seconds: Number(((performance.now() - started) / 1000).toFixed(3)),
    parent_pid_observed: await readFile(parentPidFile, 'utf8').then(() => true).catch(() => false),
    descendant_pid_observed: descendantPid !== undefined,
    error_kind: errorKind,
    temporary_roots_remaining: temporaryRootsRemaining,
  }));
} finally {
  if (descendantPid !== undefined) {
    try { process.kill(descendantPid); } catch { /* already exited */ }
  }
  if (previousPath === undefined) delete process.env.PYTHONPATH;
  else process.env.PYTHONPATH = previousPath;
  for (const [key, value] of Object.entries(previousTemp)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
}
