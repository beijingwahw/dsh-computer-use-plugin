import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'gui-task-suite', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-gui-suite-'));
const metaPath = join(temp, 'meta.json');
const controlPath = join(temp, 'control.json');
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
  `control = pathlib.Path(${JSON.stringify(controlPath)})`,
  `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
  'state = {"tasks": {}, "control_seq": 0}',
  'def persist():',
  '    tmp = meta.with_suffix(".tmp")',
  '    tmp.write_text(json.dumps(state))',
  '    os.replace(tmp, meta)',
  'root = tk.Tk(); root.withdraw()',
  'specs = [',
  '    ("report", "REPORT NAME", "SAVE REPORT", "Q4 REPORT", 60),',
  '    ("invoice", "INVOICE NUMBER", "SAVE INVOICE", "INV-2048", 700),',
  '    ("note", "NOTE TITLE", "SAVE NOTE", "READY", 1340),',
  ']',
  'forms = {}',
  'for key, label, button, expected, x in specs:',
  '    win = tk.Toplevel(root)',
  '    win.title(f"D-GUI {key} {os.getpid()}")',
  '    win.geometry(f"620x360+{x}+60")',
  '    win.attributes("-topmost", True)',
  '    tk.Label(win, text=label, font=("Segoe UI", 16, "bold")).place(x=50, y=70)',
  '    entry = tk.Entry(win, font=("Segoe UI", 16), width=34)',
  '    entry.place(x=50, y=110, width=420, height=44)',
  '    def save(k=key, e=entry, exp=expected):',
  '        state["tasks"][k] = {"typed": e.get(), "saved": True, "done": e.get() == exp}',
  '        persist()',
  '    tk.Button(win, text=button, font=("Segoe UI", 16, "bold"), command=save).place(x=50, y=190, width=240, height=64)',
  '    forms[key] = {"window": win, "entry": entry, "label": label, "button": button, "expected": expected}',
  'distraction = tk.Toplevel(root)',
  'distraction.title(f"D-GUI distraction {os.getpid()}")',
  'distraction.geometry("420x220+1980+80")',
  'distraction.attributes("-topmost", True)',
  'tk.Label(distraction, text="UNRELATED WINDOW", font=("Segoe UI", 18, "bold")).pack(pady=80)',
  'root.update()',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
  'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
  'ids = {k: f"win32:{hwnd(v[\"window\"])}" for k, v in forms.items()}',
  'distraction_id = f"win32:{hwnd(distraction)}"',
  'last_control = 0',
  'def apply_control():',
  '    global last_control',
  '    try:',
  '        cmd = json.loads(control.read_text())',
  '    except Exception:',
  '        return',
  '    seq = cmd.get("seq", 0)',
  '    if seq == last_control: return',
  '    last_control = seq',
  '    key = cmd.get("minimize")',
  '    if key in forms: forms[key]["window"].iconify()',
  '    focus = cmd.get("focus")',
  '    if focus == "distraction": distraction.lift(); distraction.focus_force()',
  '    elif focus in forms: forms[focus]["window"].lift(); forms[focus]["window"].focus_force()',
  '    state["control_seq"] = seq',
  '    persist()',
  'persist()',
  'meta.write_text(json.dumps({"pid": os.getpid(), "ids": ids, "distraction_id": distraction_id, "specs": {k: {"label":v["label"], "button":v["button"], "expected":v["expected"]} for k,v in forms.items()}}))',
  'deadline = time.time() + 180',
  'while time.time() < deadline and not stop.exists():',
  '    apply_control(); root.update(); time.sleep(0.01)',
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
    ocrLang: 'eng', enableInteractivityProbe: false, enableJournal: false,
    enableUIMemory: false, autoRemember: false, enableActionDynamics: false,
    enableProbeMemory: false, enableNotarizationLock: false, enableApprovalGate: false,
    enableRiskGate: false, dangerPatterns: '', riskPatterns: '', verifyActions: false,
    adaptiveSettle: false, actionSettleMs: 1, regionVerifyRadius: 0,
  });

  const listed = parseToolOutput(await listWindowsTool.execute({}), 'list_windows');
  const windows = listed.state_anchor.windows;
  for (const [key, id] of Object.entries(meta.ids)) {
    if (!windows.some(item => item.window_id === id)) throw new Error(`list_windows missed ${key}: ${id}`);
  }

  const results = [];
  let controlSeq = 0;
  for (const key of ['report', 'invoice', 'note']) {
    const spec = meta.specs[key];
    if (!spec || typeof spec.button !== 'string' || typeof spec.label !== 'string' || typeof spec.expected !== 'string') {
      throw new Error(`invalid fixture spec for ${key}: ${JSON.stringify(spec)}; meta=${JSON.stringify(meta)}`);
    }
    const targetId = meta.ids[key];
    writeFileSync(controlPath, JSON.stringify({ seq: ++controlSeq, minimize: key, focus: 'distraction' }));
    const controlDeadline = Date.now() + 3000;
    while (Date.now() < controlDeadline) {
      try { if (JSON.parse(readFileSync(metaPath, 'utf8')).control_seq >= controlSeq) break; } catch { /* partial */ }
      await new Promise(resolve => setTimeout(resolve, 20));
    }

    const steps = [];
    const switched = parseToolOutput(await switchWindowTool.execute({ windowId: targetId }), `${key} switch`);
    steps.push('switch_window');
    const afterSwitch = await system.getForegroundWindowIdentity();
    const screenshot = parseToolOutput(await createTakeScreenshotTool(config).execute({ force: true }), `${key} screenshot`);
    steps.push('take_screenshot');
    const saveFound = parseToolOutput(await createFindTextTool(config).execute({ keyword: spec.button }), `${key} find button`);
    const labelFound = parseToolOutput(await createFindTextTool(config).execute({ keyword: spec.label }), `${key} find label`);
    steps.push('find_text');
    const savePoint = firstCoordinate(saveFound.state_anchor.locations);
    const labelPoint = firstCoordinate(labelFound.state_anchor.locations);
    const entryPoint = { x: labelPoint.x, y: Math.min(1, labelPoint.y + 0.02) };
    const entryClick = parseToolOutput(await createClickMouseTool(config).execute({
      x: entryPoint.x, y: entryPoint.y, target_description: `${spec.label} input field`,
    }), `${key} click input`);
    steps.push('click_mouse');
    const typed = parseToolOutput(await createTypeTextTool(config).execute({ text: spec.expected, clearFirst: true }), `${key} type`);
    steps.push('type_text');
    const beforeSave = await system.getForegroundWindowIdentity();
    const saveClick = parseToolOutput(await createClickMouseTool(config).execute({
      x: savePoint.x, y: savePoint.y, target_description: `${spec.button} button`,
    }), `${key} click save`);
    steps.push('click_mouse');

    const deadline = Date.now() + 5000;
    let state;
    while (Date.now() < deadline) {
      try { state = JSON.parse(readFileSync(metaPath, 'utf8')); } catch { /* partial */ }
      if (state?.tasks?.[key]?.done) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const finalIdentity = await system.getForegroundWindowIdentity();
    const taskState = state?.tasks?.[key];
    const passed = switched.state_anchor.focus_handoff?.verified === true
      && afterSwitch?.windowId === targetId
      && screenshot.status === 'SUCCESS'
      && saveFound.state_anchor.matches >= 1 && labelFound.state_anchor.matches >= 1
      && entryClick.status === 'SUCCESS' && typed.status === 'SUCCESS'
      && beforeSave?.windowId === targetId && saveClick.status === 'SUCCESS'
      && taskState?.done === true && taskState?.typed === spec.expected
      && finalIdentity?.windowId === targetId;
    results.push({
      key, target_window_id: targetId, passed, steps,
      foreground_after_switch: afterSwitch,
      save_point: savePoint, label_point: labelPoint, entry_point: entryPoint,
      typed: typed.state_anchor?.typed_content,
      world_state: taskState,
      final_identity: finalIdentity,
    });
    if (!passed) throw new Error(`${key} task failed: ${JSON.stringify(results.at(-1))}`);
  }

  const finalState = JSON.parse(readFileSync(metaPath, 'utf8'));
  report = {
    status: 'PASS',
    scope: 'production dist tools through physicalBackend HTTP to three temporary native Windows GUI tasks',
    fixture_pid: meta.pid,
    inventory_count: windows.length,
    task_count: results.length,
    passed_count: results.filter(r => r.passed).length,
    results,
    final_world_state: finalState.tasks,
    boundary: {
      temporary_fixture_windows_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      desktop_host_model_e2e: false,
      vlm_used: false,
      cross_platform: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production dist tools through physicalBackend HTTP to three temporary native Windows GUI tasks',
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
