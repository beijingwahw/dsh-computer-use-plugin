import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'window-identity-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-window-e2e-'));
const metaPath = join(temp, 'windows.json');
const stopPath = join(temp, 'stop');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
mkdirSync(mmapDir, { recursive: true });

process.env.DSH_PYTHON = PYTHON;
process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

const fixtureCode = [
  'import ctypes, json, os, pathlib, time, tkinter as tk',
  'from ctypes import wintypes',
  `meta = pathlib.Path(${JSON.stringify(metaPath)})`,
  `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
  'root = tk.Tk(); second = tk.Toplevel(root)',
  'title = f"D-G59 Node E2E {os.getpid()}"',
  'root.title(title); second.title(title)',
  'root.geometry("360x180+80+80"); second.geometry("360x180+520+80")',
  'tk.Label(root, text="first").pack(pady=40); tk.Label(second, text="second").pack(pady=40)',
  'root.update()',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
  'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
  'first = f"win32:{hwnd(root)}"; second_id = f"win32:{hwnd(second)}"',
  'root.lift(); root.focus_force(); root.update()',
  'meta.write_text(json.dumps({"pid": os.getpid(), "title": title, "first_id": first, "second_id": second_id}))',
  'deadline = time.time() + 90',
  'while time.time() < deadline and not stop.exists(): root.update(); time.sleep(0.01)',
  'root.destroy()',
].join('\n');

const fixture = childProcess.spawn(PYTHON, ['-u', '-c', fixtureCode], { stdio: ['ignore', 'pipe', 'pipe'] });
let fixtureStderr = '';
fixture.stderr.on('data', chunk => { fixtureStderr = (fixtureStderr + chunk.toString()).slice(-4000); });
const fixtureExit = new Promise(resolve => fixture.once('exit', (code, signal) => resolve({ code, signal })));

async function waitForMeta() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(metaPath)) return JSON.parse(readFileSync(metaPath, 'utf8'));
    if (fixture.exitCode !== null) throw new Error(`fixture exited before readiness: ${fixture.exitCode}; ${fixtureStderr}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`fixture readiness timeout; ${fixtureStderr}`);
}

function parseToolOutput(value) {
  const out = JSON.parse(String(value));
  if (out.status !== 'SUCCESS') throw new Error(`${out.action}: ${out.state_anchor?.error ?? 'tool failed'}`);
  return out;
}

let backend;
let report;
try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const meta = await waitForMeta();
  backend = await import('../dist/physicalBackend.js');
  const { system } = await import('../dist/system.js');
  const { listWindowsTool } = await import('../dist/tools/listWindows.js');
  const { switchWindowTool } = await import('../dist/tools/switchWindow.js');

  const listed = parseToolOutput(await listWindowsTool.execute({}));
  const windows = listed.state_anchor.windows;
  const first = windows.find(item => item.window_id === meta.first_id);
  const second = windows.find(item => item.window_id === meta.second_id);
  if (!first || !second) throw new Error('Node list_windows did not enumerate both fixture windows');

  const firstSwitch = parseToolOutput(await switchWindowTool.execute({ windowId: meta.first_id }));
  const firstIdentity = await system.getForegroundWindowIdentity();
  const secondSwitch = parseToolOutput(await switchWindowTool.execute({ windowId: meta.second_id }));
  const secondIdentity = await system.getForegroundWindowIdentity();

  const ambiguous = JSON.parse(String(await switchWindowTool.execute({ titleKeyword: meta.title })));
  const afterAmbiguous = await system.getForegroundWindowIdentity();
  const stale = JSON.parse(String(await switchWindowTool.execute({ windowId: 'win32:4294967295' })));
  const afterStale = await system.getForegroundWindowIdentity();

  const passed = first.process_id === meta.pid && second.process_id === meta.pid
    && first.title === meta.title && second.title === meta.title
    && firstSwitch.state_anchor.focus_handoff.verified === true
    && firstSwitch.state_anchor.focus_handoff.foreground_window_id === meta.first_id
    && firstIdentity?.windowId === meta.first_id
    && secondSwitch.state_anchor.focus_handoff.verified === true
    && secondSwitch.state_anchor.focus_handoff.foreground_window_id === meta.second_id
    && secondIdentity?.windowId === meta.second_id
    && ambiguous.status === 'FAILED' && afterAmbiguous?.windowId === meta.second_id
    && stale.status === 'FAILED' && afterStale?.windowId === meta.second_id;

  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production dist tools through physicalBackend HTTP to native Windows windows',
    fixture_pid: meta.pid,
    first_window_id: meta.first_id,
    second_window_id: meta.second_id,
    inventory_count: windows.length,
    same_process: first.process_id === meta.pid && second.process_id === meta.pid,
    same_title: first.title === meta.title && second.title === meta.title,
    first_switch: firstSwitch.state_anchor,
    first_identity: firstIdentity,
    second_switch: secondSwitch.state_anchor,
    second_identity: secondIdentity,
    ambiguous_title: { status: ambiguous.status, error: ambiguous.state_anchor?.error, foreground_after: afterAmbiguous },
    stale_id: { status: stale.status, error: stale.state_anchor?.error, foreground_after: afterStale },
    boundary: {
      temporary_fixture_windows_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      desktop_host_model_e2e: false,
      cross_platform: false,
    },
  };
} catch (error) {
  report = { status: 'FAIL', scope: 'production dist tools through physicalBackend HTTP to native Windows windows', error: error?.stack ?? String(error), fixture_stderr: fixtureStderr };
} finally {
  try { writeFileSync(stopPath, 'stop'); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try {
    const exited = await Promise.race([fixtureExit, new Promise(resolve => setTimeout(() => resolve(null), 3000))]);
    if (exited === null && fixture.exitCode === null) fixture.kill();
  } catch { /* best effort */ }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
