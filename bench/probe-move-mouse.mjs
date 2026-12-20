import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as backend from '../dist/physicalBackend.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PYTHON_SERVICE = join(ROOT, 'python_service');
const VENV_PYTHON = join(PYTHON_SERVICE, '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'live-move-mouse');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

if (existsSync(VENV_PYTHON)) process.env.DSH_PYTHON = VENV_PYTHON;
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

function taskbarState() {
  if (process.platform !== 'win32' || !existsSync(VENV_PYTHON)) return null;
  const raw = execFileSync(VENV_PYTHON, [
    '-c', 'import json; from dsh_physical.taskbar import taskbar_state; print(json.dumps(taskbar_state()))',
  ], { cwd: PYTHON_SERVICE, env: { ...process.env, PYTHONPATH: PYTHON_SERVICE }, encoding: 'utf8' });
  return JSON.parse(raw.trim());
}

async function capture(label) {
  const frame = await backend.captureProcessed({ format: 'jpeg', quality: 75, maxWidth: 1280, wantHashes: true });
  if (!frame.buffer) throw new Error(`${label} capture returned no image`);
  writeFileSync(join(OUT, `${label}.jpg`), frame.buffer);
  return {
    width: frame.width,
    height: frame.height,
    dhash: frame.dhash,
    taskbar_capture: frame.taskbar ?? null,
  };
}

let originalCursor = null;
let screenSize = null;
let report = null;
try {
  mkdirSync(OUT, { recursive: true });
  await backend.ensureBackend();
  screenSize = await backend.getScreenSize(true);
  originalCursor = await backend.getCursor();

  await backend.moveMouse(0.5, 0.05, 0);
  await sleep(2500);
  const beforeFrame = await capture('before');
  const before = {
    ...beforeFrame,
    taskbar_probe: taskbarState(),
    cursor: await backend.getCursor(),
    foreground: await backend.getActiveWindow(),
  };

  await backend.moveMouse(0.5, 1.0, 0);
  await sleep(900);
  const afterFrame = await capture('after');
  const after = {
    ...afterFrame,
    taskbar_probe: taskbarState(),
    cursor: await backend.getCursor(),
    foreground: await backend.getActiveWindow(),
  };

  report = {
    screen: screenSize,
    originalCursor,
    before,
    after,
    noClick: true,
    restoredCursor: false,
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (originalCursor && screenSize) {
    await backend.moveMouse(originalCursor.x / screenSize.width, originalCursor.y / screenSize.height, 0).catch(() => {});
    if (report) report.restoredCursor = true;
  }
  if (report) writeFileSync(join(OUT, 'probe.json'), JSON.stringify(report, null, 2));
  await backend.stopBackend();
}
