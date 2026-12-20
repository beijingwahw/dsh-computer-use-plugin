#!/usr/bin/env node
// Separate from the timed input gate. Real GUI, only for an idle test account.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { processObserver } from './windowsProcessObserver.mjs';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';

const runId = process.env.DSH_EVIDENCE_RUN;
if (process.platform !== 'win32' || !runId?.trim() || !process.argv[2])
  throw new Error('Windows, DSH_EVIDENCE_RUN and a new output file required');
const out = resolve(process.argv[2]);
if (existsSync(out)) throw new Error('refusing to replace evidence');
mkdirSync(dirname(out), { recursive: true });
const root = fileURLToPath(new URL('../', import.meta.url));
const python = join(root, 'python_service/.venv/Scripts/python.exe');
const observer = join(root, 'bench/notepad-uia-observer.py');
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const report = { runId, status: 'FAIL', evidenceCodeSha256: evidenceCodeSha256(),
  probeSha256: digest(fileURLToPath(import.meta.url)), distManifestSha256: digest(join(root, 'dist/.manifest.json')) };
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-real-input-'));
const readers = processObserver(python, observer, temp);
const elapsed = start => Number((performance.now() - start).toFixed(2));
let backend;

function requireEmptySession() {
  const state = JSON.parse(execFileSync(python, [observer, 'clean-probe-tabs'], {
    windowsHide: true, encoding: 'utf8', timeout: 10_000,
  }));
  assert.ok(state.status === 'ok' && !state.user_tabs.length && !state.probe_state_files.length &&
    !state.probe_buffer_files.length && state.user_buffers.every(b =>
      b.sha256 === '9b1b2dc93ca5544fd8a76cc8474a1acd9d2b027579ecb22804d3f5c341636eb6'));
}

try {
  process.env.DSH_PYTHON = python;
  process.env.DSH_PHYSICAL_KEY_PATH = join(temp, 'physical.key');
  process.env.DSH_PHYSICAL_MMAP_DIR = join(temp, 'shots');
  mkdirSync(process.env.DSH_PHYSICAL_MMAP_DIR);
  process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;
  backend = await import('../dist/physicalBackend.js');
  const { Config } = await import('../dist/config.js');
  const { system } = await import('../dist/system.js');
  const { shaper } = await import('../dist/environmentShaper.js');
  const { createShapeEnvironmentTool } = await import('../dist/tools/shapeEnvironment.js');
  readers.prepareReaders();
  await backend.ensureBackend();
  await system.configure(Config({ dryRun: false, enableJournal: false, enableUIMemory: false }));
  shaper.configure(false, false);
  await shaper.initialize();
  assert.equal(shaper.undoDepth(), 0);
  requireEmptySession();
  assert.equal((await readers.listNotepadProcesses()).length, 0);
  const tool = createShapeEnvironmentTool();
  const start = performance.now();
  const applied = JSON.parse(await tool.execute({ action: 'apply', kind: 'launch_app', app: 'notepad' }));
  report.launchMs = elapsed(start);
  assert.equal(applied.status, 'SUCCESS');
  assert.equal(shaper.undoDepth(), 1);
  const { owner_pid: pid, window_id: windowId } = applied.state_anchor;
  const before = shaper.dumpUndoLog()[0].recipe.before;
  const windows = (await system.listWindows()).windows.filter(w => w.process_name?.toLowerCase() === 'notepad.exe');
  assert.ok(windows.length === 1 && windows[0].window_id === windowId && windows[0].process_id === pid &&
    windows[0].process_started === before.processStarted && windows[0].title === before.windowTitle);
  while (!(await readers.readDocument({ windowId, pid, blank: true }))) {
    if (elapsed(start) > 10_000) throw new Error('missing blank document, inspect the window');
    await sleep(30);
  }
  report.verifiedBlankMs = elapsed(start);
  const closing = performance.now();
  const result = JSON.parse(await tool.execute({ action: 'restore' }));
  report.restoreMs = elapsed(closing);
  report.pending = shaper.undoDepth();
  assert.ok(result.state_anchor.restored === 1 && report.pending === 0, 'unconfirmed restore, inspect the window');
  assert.ok(!(await system.listWindows()).windows.some(w => w.window_id === windowId));
  while (elapsed(closing) < 6000 && (await readers.listNotepadProcesses()).length) await sleep(45);
  report.residualProcesses = (await readers.listNotepadProcesses()).length;
  assert.equal(report.residualProcesses, 0);
  requireEmptySession();
  report.status = 'PASS';
} finally {
  const [observed, stopped] = await Promise.allSettled([readers.stop(), backend?.stopBackend()]);
  rmSync(temp, { recursive: true, force: true });
  if (observed.status !== 'fulfilled' || !observed.value || stopped.status !== 'fulfilled') report.status = 'FAIL';
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  if (report.status !== 'PASS') process.exitCode = 1;
}
