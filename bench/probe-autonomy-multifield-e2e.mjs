import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'autonomy-multifield-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-autonomy-multifield-'));
const metaPath = join(temp, 'meta.json');
const statePath = join(temp, 'state.json');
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
  `state_path = pathlib.Path(${JSON.stringify(statePath)})`,
  `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
  'state = {"report": "", "owner": "", "note": "", "saved": False, "done": False, "events": []}',
  'def persist():',
  '    tmp = state_path.with_suffix(".tmp")',
  '    tmp.write_text(json.dumps(state))',
  '    os.replace(tmp, state_path)',
  'root = tk.Tk()',
  'root.title(f"D-Autonomy Multi {os.getpid()}")',
  'root.geometry("1000x600+60+60")',
  'root.attributes("-topmost", True)',
  'tk.Label(root, text="REPORT NAME", font=("Segoe UI", 22)).place(x=50, y=55)',
  'report_entry = tk.Entry(root, font=("Segoe UI", 20))',
  'report_entry.place(x=50, y=100, width=360, height=48)',
  'tk.Label(root, text="OWNER", font=("Consolas", 24, "bold")).place(x=470, y=55)',
  'owner_entry = tk.Entry(root, font=("Segoe UI", 20))',
  'owner_entry.place(x=470, y=100, width=360, height=48)',
  'tk.Label(root, text="NOTE", font=("Segoe UI", 22)).place(x=50, y=210)',
  'note_entry = tk.Entry(root, font=("Segoe UI", 20))',
  'note_entry.place(x=170, y=200, width=660, height=50)',
  'saved_status = tk.Label(root, text="", font=("Segoe UI", 12))',
  'saved_status.place(x=50, y=375)',
  'def on_key(event, field, entry):',
  '    state[field] = entry.get()',
  '    state["events"].append(field + ":key")',
  '    persist()',
  'def save():',
  '    state["saved"] = True',
  '    state["done"] = state["report"] == "Q4 REPORT" and state["owner"] == "Alice" and state["note"] == "Ready"',
  '    state["events"].append("save")',
  '    saved_status.config(text="SAVED")',
  '    persist()',
  'report_entry.bind("<KeyRelease>", lambda event: on_key(event, "report", report_entry))',
  'owner_entry.bind("<KeyRelease>", lambda event: on_key(event, "owner", owner_entry))',
  'note_entry.bind("<KeyRelease>", lambda event: on_key(event, "note", note_entry))',
  'save_button = tk.Button(root, text="SAVE REPORT", font=("Segoe UI", 22, "bold"), command=save)',
  'save_button.place(x=50, y=330, width=300, height=72)',
  'root.update()',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
  'target_id = f"win32:{int(u.GetAncestor(root.winfo_id(), 2) or root.winfo_id())}"',
  'root.lift(); root.focus_force(); save_button.focus_set(); root.update()',
  'persist(); meta.write_text(json.dumps({"pid": os.getpid(), "target_id": target_id}))',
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

let backend;
let textReader;
let report;
try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const meta = await waitForMeta();
  backend = await import('../dist/physicalBackend.js');
  const { system } = await import('../dist/system.js');
  const { PolicyEngine } = await import('../dist/autonomy/policyEngine.js');
  const { createExecute, createPerceive } = await import('../dist/autonomy/runtime.js');
  const { makeDefaultReadWords } = await import('../dist/autonomy/runtime.perceive.js');
  const { runAutonomousLoop } = await import('../dist/autonomy/autoPilot.js');
  const { GoalStateMachine } = await import('../dist/autonomy/goalState.js');
  const { listWindowsTool } = await import('../dist/tools/listWindows.js');
  const { switchWindowTool } = await import('../dist/tools/switchWindow.js');
  const { dhash } = await import('../dist/perceptualHash.js');
  const { createExecWorldProbe } = await import('../dist/physicalExecution/execProbe.js');
  textReader = await import('../dist/textReader.js');
  const { default: sharp } = await import('sharp');

  const listed = JSON.parse(String(await listWindowsTool.execute({})));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows setup failed: ${listed.state_anchor?.error}`);
  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: meta.target_id })));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);

  const spec = {
    goal: '填写多字段报告并保存',
    successCriteria: [
      '输入 "Q4 REPORT" 到 REPORT NAME',
      '输入 "Alice" 到 OWNER',
      '输入 "Ready" 到 NOTE',
      '点击 SAVE REPORT',
    ],
    maxSteps: 8,
    timeBudgetSec: 60,
  };
  const lastSnapshotRef = { current: null };
  const diagnostics = { snapshots: [], ocrSamples: [], ocrWordSamples: [], executions: [], probes: [] };
  const capture = async () => backend.captureCleanPng();
  const imageSize = async (buf) => {
    const m = await sharp(buf).metadata();
    return { width: m.width ?? 0, height: m.height ?? 0 };
  };
  const baseReadWords = makeDefaultReadWords('eng', { serverFirst: true });
  const readWords = async (buf) => {
    const words = await baseReadWords(buf);
    if (diagnostics.ocrWordSamples.length === 0) {
      diagnostics.ocrWordSamples.push(words.filter(w => /REPORT|OWNER|NOTE|SAVE|RFPORT|OWNFR/i.test(w.label)));
    }
    return words;
  };
  const rawPerceive = createPerceive({
    capture,
    imageSize,
    dhashOf: async (buf) => dhash(buf),
    readWords,
    groundVlm: async () => [],
    lastSnapshotRef,
    now: () => Date.now(),
  });
  const perceive = async () => {
    const snap = await rawPerceive();
    diagnostics.snapshots.push(snap);
    if (diagnostics.ocrSamples.length < 4) diagnostics.ocrSamples.push(snap.textDigest.split(/\s+/).filter(Boolean));
    return snap;
  };

  const baseProbe = createExecWorldProbe(await backend.ensureBackend());
  const probe = {
    ...baseProbe,
    hitTestPoint: async (x, y) => {
      const r = await baseProbe.hitTestPoint?.(x, y) ?? null;
      diagnostics.probes.push({ kind: 'hitTest', x, y, result: r });
      return r;
    },
    cursorKind: async () => {
      const r = await baseProbe.cursorKind?.() ?? null;
      diagnostics.probes.push({ kind: 'cursor', result: r });
      return r;
    },
  };
  const rawExecute = createExecute({
    capture,
    imageSize,
    dhashOf: async (buf) => dhash(buf),
    readWords,
    lastSnapshotRef,
    focusedElementRect: async () => {
      const r = await system.getFocusedElementRect();
      diagnostics.probes.push({ kind: 'focusRect', result: r });
      return r;
    },
    probe,
    now: () => Date.now(),
    sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    spec,
  });
  const readWorldState = () => {
    try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { return null; }
  };
  const execute = Object.assign(async (action) => {
    const outcome = await rawExecute(action);
    const state = readWorldState();
    const criteriaEvidence = [];
    if (state?.report === 'Q4 REPORT') criteriaEvidence.push({ index: 0, status: 'met' });
    if (state?.owner === 'Alice') criteriaEvidence.push({ index: 1, status: 'met' });
    if (state?.note === 'Ready') criteriaEvidence.push({ index: 2, status: 'met' });
    if (state?.saved === true) criteriaEvidence.push({ index: 3, status: 'met' });
    const verifiedOutcome = { ...outcome, criteriaEvidence };
    diagnostics.executions.push({ action, outcome: verifiedOutcome });
    return verifiedOutcome;
  }, { releaseInputHolds: rawExecute.releaseInputHolds });
  const policy = new PolicyEngine({ useVlmWhenUncertain: false });
  const goal = new GoalStateMachine(spec, () => Date.now());
  const result = await runAutonomousLoop({
    perceive,
    policy,
    execute,
    goal,
    releaseInputHolds: execute.releaseInputHolds,
    criteriaRecheck: async () => {
      const state = readWorldState();
      const met = [];
      if (state?.report === 'Q4 REPORT') met.push(spec.successCriteria[0]);
      if (state?.owner === 'Alice') met.push(spec.successCriteria[1]);
      if (state?.note === 'Ready') met.push(spec.successCriteria[2]);
      if (state?.saved === true) met.push(spec.successCriteria[3]);
      return met.length > 0 ? met.join('\n') : null;
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  }, { maxSteps: 8, settleMs: 50 });

  const deadline = Date.now() + 5000;
  let state;
  while (Date.now() < deadline) {
    try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* partial write */ }
    if (state?.done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const finalIdentity = await system.getForegroundWindowIdentity();
  const compact = (value) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const typedLabels = result.trajectory.filter(step => step.action.kind === 'type').map(step => compact(step.action.target?.label));
  const clickedLabels = result.trajectory.filter(step => step.action.kind === 'click').map(step => compact(step.action.target?.label));
  const passed = result.phase === 'achieved' && state?.done === true
    && state?.report === 'Q4 REPORT' && state?.owner === 'Alice' && state?.note === 'Ready'
    && finalIdentity?.windowId === meta.target_id
    && ['REPORTNAME', 'OWNER', 'NOTE'].every(label => typedLabels.includes(label))
    && clickedLabels.includes('SAVEREPORT');

  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production createPerceive/PolicyEngine/createExecute/runAutonomousLoop with real OCR and native multi-field Windows GUI',
    fixture_pid: meta.pid,
    target_window_id: meta.target_id,
    result,
    diagnostics,
    world_state: state,
    final_identity: finalIdentity,
    boundary: {
      temporary_fixture_window_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      vlm_used: false,
      desktop_host_model_e2e: false,
      cross_platform: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production createPerceive/PolicyEngine/createExecute/runAutonomousLoop with real OCR and native multi-field Windows GUI',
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
