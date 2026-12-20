import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'gui-task-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-gui-task-'));
const metaPath = join(temp, 'meta.json');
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
  'state = {"clicks": [], "typed": "", "saved": False, "done": False}',
  'def persist():',
  '    tmp = meta.with_suffix(".tmp")',
  '    tmp.write_text(json.dumps(state))',
  '    os.replace(tmp, meta)',
  'def click_entry():',
  '    state["clicks"].append("entry")',
  '    entry.focus_set()',
  '    persist()',
  'def save():',
  '    state["clicks"].append("save")',
  '    state["typed"] = entry.get()',
  '    state["saved"] = True',
  '    state["done"] = state["typed"] == "Q4 REPORT"',
  '    persist()',
  'root = tk.Tk(); distraction = tk.Toplevel(root)',
  'title = f"D-GUI Task {os.getpid()}"',
  'root.title(title); distraction.title(f"Distraction {os.getpid()}")',
  'root.geometry("620x360+60+60"); distraction.geometry("420x220+720+80")',
  'root.attributes("-topmost", True); distraction.attributes("-topmost", True)',
  'tk.Label(root, text="REPORT NAME", font=("Segoe UI", 16, "bold")).place(x=50, y=70)',
  'entry = tk.Entry(root, font=("Segoe UI", 16), width=34)',
  'entry.place(x=50, y=110, width=420, height=44)',
  'tk.Button(root, text="SAVE REPORT", font=("Segoe UI", 16, "bold"), command=save).place(x=50, y=190, width=220, height=64)',
  'tk.Label(distraction, text="UNRELATED WINDOW", font=("Segoe UI", 18, "bold")).pack(pady=80)',
  'root.update()',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
  'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
  'target_id = f"win32:{hwnd(root)}"; distraction_id = f"win32:{hwnd(distraction)}"',
  'root.lift(); root.focus_force(); root.update()',
  'persist(); meta.write_text(json.dumps({"pid": os.getpid(), "title": title, "target_id": target_id, "distraction_id": distraction_id}))',
  'deadline = time.time() + 120',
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
    if (existsSync(metaPath)) {
      try { return JSON.parse(readFileSync(metaPath, 'utf8')); } catch { /* partial write */ }
    }
    if (fixture.exitCode !== null) throw new Error(`fixture exited before readiness: ${fixture.exitCode}; ${fixtureStderr}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`fixture readiness timeout; ${fixtureStderr}`);
}

function parseToolOutput(value, label) {
  const out = JSON.parse(String(value));
  if (out.status !== 'SUCCESS') throw new Error(`${label}: ${out.state_anchor?.error ?? out.error ?? 'tool failed'}`);
  return out;
}

function firstCoordinate(locations) {
  for (const line of locations ?? []) {
    const match = String(line).match(/center=\(([-+0-9.]+),\s*([-+0-9.]+)\)/);
    if (match) return { x: Number(match[1]), y: Number(match[2]) };
  }
  throw new Error('find_text returned no parseable center coordinate');
}

let backend;
let textReader;
let report;
try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const meta = await waitForMeta();
    backend = await import('../dist/physicalBackend.js');
  const { system } = await import('../dist/system.js');
  const { Config } = await import('../dist/config.js');
  const { listWindowsTool } = await import('../dist/tools/listWindows.js');
  const { switchWindowTool } = await import('../dist/tools/switchWindow.js');
  const { createTakeScreenshotTool } = await import('../dist/tools/takeScreenshot.js');
  const { createFindTextTool } = await import('../dist/tools/textTools.js');
  const { createClickMouseTool } = await import('../dist/tools/clickMouse.js');
  const { createTypeTextTool } = await import('../dist/tools/typeText.js');
  textReader = await import('../dist/textReader.js');

  const config = Config({
    ocrLang: 'eng',
    enableInteractivityProbe: false,
    enableJournal: false,
    enableUIMemory: false,
    autoRemember: false,
    enableActionDynamics: false,
    enableProbeMemory: false,
    enableNotarizationLock: false,
    enableApprovalGate: false,
    enableRiskGate: false,
    dangerPatterns: '',
    riskPatterns: '',
    verifyActions: false,
    adaptiveSettle: false,
    actionSettleMs: 1,
    regionVerifyRadius: 0,
  });

  const listed = parseToolOutput(await listWindowsTool.execute({}), 'list_windows');
  const windows = listed.state_anchor.windows;
  const target = windows.find(item => item.window_id === meta.target_id);
  if (!target) throw new Error('list_windows did not enumerate the target fixture window');

  const switched = parseToolOutput(await switchWindowTool.execute({ windowId: meta.target_id }), 'switch_window');
  const afterSwitch = await system.getForegroundWindowIdentity();
  if (afterSwitch?.windowId !== meta.target_id) throw new Error('exact window switch did not prove target foreground identity');

  const screenshot = parseToolOutput(await createTakeScreenshotTool(config).execute({ force: true }), 'take_screenshot');
  const saveFound = parseToolOutput(await createFindTextTool(config).execute({ keyword: 'SAVE REPORT' }), 'find_text SAVE REPORT');
  if (!saveFound.state_anchor?.matches) throw new Error('OCR did not find SAVE REPORT');
  const savePoint = firstCoordinate(saveFound.state_anchor.locations);

  const entryFound = parseToolOutput(await createFindTextTool(config).execute({ keyword: 'REPORT NAME' }), 'find_text REPORT NAME');
  if (!entryFound.state_anchor?.matches) throw new Error('OCR did not find REPORT NAME');
  const labelPoint = firstCoordinate(entryFound.state_anchor.locations);
  const entryPoint = { x: labelPoint.x, y: Math.min(1, labelPoint.y + 0.02) };

  const entryClick = parseToolOutput(await createClickMouseTool(config).execute({
    x: entryPoint.x, y: entryPoint.y, target_description: 'REPORT NAME input field',
  }), 'click input');
  const typed = parseToolOutput(await createTypeTextTool(config).execute({ text: 'Q4 REPORT', clearFirst: true }), 'type_text');
  const beforeSave = await system.getForegroundWindowIdentity();
  const saveClick = parseToolOutput(await createClickMouseTool(config).execute({
    x: savePoint.x, y: savePoint.y, target_description: 'SAVE REPORT button',
  }), 'click save');

  const deadline = Date.now() + 5_000;
  let state;
  while (Date.now() < deadline) {
    try { state = JSON.parse(readFileSync(metaPath, 'utf8')); } catch { /* partial write */ }
    if (state?.done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const finalIdentity = await system.getForegroundWindowIdentity();
  const passed = switched.state_anchor.focus_handoff?.verified === true
    && screenshot.status === 'SUCCESS'
    && saveFound.state_anchor.matches >= 1
    && entryFound.state_anchor.matches >= 1
    && entryClick.status === 'SUCCESS'
    && typed.status === 'SUCCESS'
    && beforeSave?.windowId === meta.target_id
    && saveClick.status === 'SUCCESS'
    && state?.done === true
    && state?.typed === 'Q4 REPORT'
    && finalIdentity?.windowId === meta.target_id;

  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production dist tools through physicalBackend HTTP to a temporary native Windows GUI task',
    fixture_pid: meta.pid,
    target_window_id: meta.target_id,
    inventory_count: windows.length,
    switch: switched.state_anchor,
    foreground_after_switch: afterSwitch,
    screenshot: { status: screenshot.status, screenshot_id: screenshot.state_anchor?.screenshot_id },
    find_save: { matches: saveFound.state_anchor?.matches, point: savePoint },
    find_label: { matches: entryFound.state_anchor?.matches, point: labelPoint, derived_entry_point: entryPoint },
    click_input: entryClick.state_anchor,
    type_text: typed.state_anchor,
    foreground_before_save: beforeSave,
    click_save: saveClick.state_anchor,
    world_state: state,
    final_identity: finalIdentity,
    boundary: {
      temporary_fixture_window_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      desktop_host_model_e2e: false,
      cross_platform: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production dist tools through physicalBackend HTTP to a temporary native Windows GUI task',
    error: error?.stack ?? String(error),
    fixture_stderr: fixtureStderr,
  };
} finally {
  try { writeFileSync(stopPath, 'stop'); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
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
