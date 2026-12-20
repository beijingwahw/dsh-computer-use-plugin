import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'autonomy-tool-multifield-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-autonomy-tool-multifield-'));
const metaPath = join(temp, 'meta.json');
const statePath = join(temp, 'state.json');
const controlPath = join(temp, 'control.json');
const stopPath = join(temp, 'stop');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(mmapDir, { recursive: true });

process.env.DSH_PYTHON = PYTHON;
process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

const { PLATFORM_PRESETS } = await import('../dist/vlm/providers/registry.js');
for (const preset of PLATFORM_PRESETS) {
  for (const key of preset.envKeys ?? []) delete process.env[key];
}
delete process.env.GLM_BASE_URL;
delete process.env.GLM_VLM_MODEL;

const fixtureCode = [
  'import ctypes, json, os, pathlib, time, tkinter as tk',
  'from ctypes import wintypes',
  `meta = pathlib.Path(${JSON.stringify(metaPath)})`,
  `state_path = pathlib.Path(${JSON.stringify(statePath)})`,
  `control = pathlib.Path(${JSON.stringify(controlPath)})`,
  `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
  'state = {"report": "", "owner": "", "note": "", "applied": False, "done": False, "events": [], "control_seq": 0, "target_minimized": False}',
  'def persist():',
  '    state["done"] = state["applied"] and state["report"] == "Q4 REPORT" and state["owner"] == "Alice" and state["note"] == "Ready"',
  '    tmp = state_path.with_suffix(".tmp")',
  '    tmp.write_text(json.dumps(state))',
  '    os.replace(tmp, state_path)',
  'root = tk.Tk()',
  'root.title(f"D-Autonomy Tool Multi {os.getpid()}")',
  'root.geometry("1100x780+60+60")',
  'root.attributes("-topmost", True)',
  'tk.Label(root, text="REPORT NAME", font=("Segoe UI", 24, "bold")).place(x=50, y=40)',
  'report_entry = tk.Entry(root, font=("Segoe UI", 22))',
  'report_entry.place(x=50, y=85, width=440, height=52)',
  'tk.Label(root, text="OWNER", font=("Consolas", 24, "bold")).place(x=600, y=40)',
  'owner_entry = tk.Entry(root, font=("Segoe UI", 22))',
  'owner_entry.place(x=600, y=85, width=440, height=52)',
  'tk.Label(root, text="NOTE", font=("Segoe UI", 24, "bold")).place(x=50, y=305)',
  'note_entry = tk.Entry(root, font=("Segoe UI", 22))',
  'note_entry.place(x=170, y=295, width=870, height=55)',
  'report_status = tk.Label(root, text="", font=("Consolas", 18, "bold"))',
  'report_status.place(x=50, y=150)',
  'owner_status = tk.Label(root, text="", font=("Consolas", 18, "bold"))',
  'owner_status.place(x=600, y=150)',
  'note_status = tk.Label(root, text="", font=("Consolas", 18, "bold"))',
  'note_status.place(x=50, y=255)',
  'applied_status = tk.Label(root, text="", font=("Consolas", 20, "bold"))',
  'applied_status.place(x=50, y=535)',
  'def on_key(event, field, entry, status, criterion):',
  '    state[field] = entry.get()',
  '    state["events"].append(field + ":key")',
  '    if entry.get() == {"report": "Q4 REPORT", "owner": "Alice", "note": "Ready"}[field]:',
  '        status.config(text=criterion)',
  '    persist()',
  'def apply():',
  '    state["applied"] = True',
  '    state["done"] = state["report"] == "Q4 REPORT" and state["owner"] == "Alice" and state["note"] == "Ready"',
  '    state["events"].append("apply")',
  '    applied_status.config(text="CLICK APPLY REPORT")',
  '    persist()',
  'report_entry.bind("<KeyRelease>", lambda event: on_key(event, "report", report_entry, report_status, \'ENTER "Q4 REPORT"\\nREPORT NAME\'))',
  'owner_entry.bind("<KeyRelease>", lambda event: on_key(event, "owner", owner_entry, owner_status, \'ENTER "Alice"\\nOWNER\'))',
  'note_entry.bind("<KeyRelease>", lambda event: on_key(event, "note", note_entry, note_status, \'ENTER "Ready" NOTE\'))',
  'apply_button = tk.Button(root, text="APPLY REPORT", font=("Segoe UI", 24, "bold"), command=apply)',
  'apply_button.place(x=50, y=420, width=320, height=82)',
  'distraction = tk.Toplevel(root)',
  'distraction.title(f"D-Autonomy Distraction {os.getpid()}")',
  'distraction.geometry("500x260+1450+100")',
  'distraction.attributes("-topmost", True)',
  'tk.Label(distraction, text="UNRELATED WINDOW", font=("Segoe UI", 22, "bold")).pack(pady=95)',
  'root.update()',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
  'u.SetForegroundWindow.argtypes = [wintypes.HWND]; u.SetForegroundWindow.restype = wintypes.BOOL',
  'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
  'target_id = f"win32:{hwnd(root)}"',
  'distraction_id = f"win32:{hwnd(distraction)}"',
  'last_control = 0',
  'def apply_control():',
  '    global last_control',
  '    try: cmd = json.loads(control.read_text())',
  '    except Exception: return',
  '    seq = cmd.get("seq", 0)',
  '    if seq == last_control: return',
  '    last_control = seq',
  '    if cmd.get("minimize_target"): root.iconify()',
  '    if cmd.get("focus_distraction"):',
  '        distraction.lift(); distraction.focus_force(); u.SetForegroundWindow(hwnd(distraction))',
  '    state["control_seq"] = seq',
  '    state["target_minimized"] = bool(cmd.get("minimize_target"))',
  '    persist()',
  'root.lift(); root.focus_force(); apply_button.focus_set(); root.update()',
  'persist(); meta.write_text(json.dumps({"pid": os.getpid(), "target_id": target_id, "distraction_id": distraction_id}))',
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

const originalFetch = globalThis.fetch;
const remoteFetchAttempts = [];
globalThis.fetch = async (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  let hostname = '';
  try { hostname = new URL(raw).hostname.toLowerCase(); } catch { /* malformed URLs are not loopback */ }
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  if (!loopback) {
    remoteFetchAttempts.push(String(raw));
    throw new Error(`probe forbids non-loopback fetch: ${String(raw)}`);
  }
  return originalFetch(input, init);
};

const goal = 'Enter "Q4 REPORT" into REPORT NAME, "Alice" into OWNER, and "Ready" into NOTE then click APPLY REPORT';
const successCriteria = [
  'ENTER "Q4 REPORT" REPORT NAME',
  'ENTER "Alice" OWNER',
  'ENTER "Ready" NOTE',
  'CLICK APPLY REPORT',
];
const readWorldState = () => {
  try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { return null; }
};

let backend;
let textReader;
let report;
let toolOutput;
let pilotRecord;
let finalIdentity;
let worldState;
let vlmConfigured = false;
const observerCalls = [];
const setup = {};
const diagnostics = {};
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 10,
  autonomyTimeBudgetSec: 90,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
  autonomyTracePath: tracePath,
  enableOcr: true,
  ocrLang: 'eng',
  autonomyW1Exec: true,
  autonomyW1FrameGate: true,
  actionSettleMs: 50,
  verifyActions: true,
  enableRiskGate: true,
  enableApprovalGate: true,
  enableNotarizationLock: false,
  notarySemanticHandshake: false,
  enableUIMemory: false,
  enableJournal: false,
  kernelEvolutionEnabled: false,
  vlmApiKey: '',
  localVisionApi: '',
  finalStateChecksPath: '',
};

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const meta = await waitForMeta();
  backend = await import('../dist/physicalBackend.js');
  const { system } = await import('../dist/system.js');
  const { buildAllTools } = await import('../dist/tools/index.js');
  const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');
  const { makeDefaultReadWords } = await import('../dist/autonomy/runtime.perceive.js');
  const { inferOcrRoleHints, detectRectangles } = await import('../dist/autonomy/ocrLayout.js');
  const { default: sharp } = await import('sharp');
  textReader = await import('../dist/textReader.js');
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const state = readWorldState();
    if (state === null) return { status: 'error', evidence: 'independent Tk state is unavailable' };
    const checkpoints = [
      { index: 0, kind: 'tk.report', status: state.report === 'Q4 REPORT' ? 'pass' : 'fail', evidence: `Tk report value: ${JSON.stringify(state.report)}` },
      { index: 1, kind: 'tk.owner', status: state.owner === 'Alice' ? 'pass' : 'fail', evidence: `Tk owner value: ${JSON.stringify(state.owner)}` },
      { index: 2, kind: 'tk.note', status: state.note === 'Ready' ? 'pass' : 'fail', evidence: `Tk note value: ${JSON.stringify(state.note)}` },
      { index: 3, kind: 'tk.applied', status: state.applied === true ? 'pass' : 'fail', evidence: `Tk applied flag: ${JSON.stringify(state.applied)}` },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent Tk state checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const tools = buildAllTools(config, { finalStateObserver, finalStateObserverTimeoutMs: 2_000 });
  const listWindows = tools.find(tool => tool.name === 'list_windows');
  const switchWindow = tools.find(tool => tool.name === 'switch_window');
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!listWindows || !switchWindow || !autonomousRun) throw new Error('production tool assembly is incomplete');

  writeFileSync(controlPath, JSON.stringify({ seq: 1, minimize_target: true, focus_distraction: true }));
  const controlDeadline = Date.now() + 5_000;
  while (Date.now() < controlDeadline) {
    const state = readWorldState();
    if (state?.control_seq >= 1 && state?.target_minimized === true) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  setup.control_state = readWorldState();

  const distractionListed = JSON.parse(String(await listWindows.execute({}, undefined)));
  if (distractionListed.status !== 'SUCCESS') throw new Error(`list_windows before distraction failed: ${distractionListed.state_anchor?.error}`);
  const distractionWindows = distractionListed.state_anchor?.windows ?? [];
  if (!distractionWindows.some(item => item.window_id === meta.distraction_id)) throw new Error('window inventory missed distraction');
  const distractionSwitched = JSON.parse(String(await switchWindow.execute({ windowId: meta.distraction_id }, undefined)));
  if (distractionSwitched.status !== 'SUCCESS') throw new Error(`switch_window distraction failed: ${distractionSwitched.state_anchor?.error}`);
  setup.distraction_switch_output = distractionSwitched;
  setup.foreground_before = await system.getForegroundWindowIdentity();

  const listed = JSON.parse(String(await listWindows.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows setup failed: ${listed.state_anchor?.error}`);
  const windows = listed.state_anchor?.windows ?? [];
  setup.inventory_count = windows.length;
  setup.inventory_contains_target = windows.some(item => item.window_id === meta.target_id);
  setup.inventory_contains_distraction = windows.some(item => item.window_id === meta.distraction_id);
  if (!setup.inventory_contains_target || !setup.inventory_contains_distraction) throw new Error('window inventory missed fixture target or distraction');

  const switched = JSON.parse(String(await switchWindow.execute({ windowId: meta.target_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();

  const diagnosticFrame = await backend.captureCleanPng();
  const diagnosticMeta = await sharp(diagnosticFrame).metadata();
  const diagnosticGray = await sharp(diagnosticFrame).grayscale().raw().toBuffer({ resolveWithObject: true });
  diagnostics.rectangles = detectRectangles({
    width: diagnosticGray.info.width,
    height: diagnosticGray.info.height,
    data: diagnosticGray.data,
  });
  const diagnosticWords = await makeDefaultReadWords('eng', { serverFirst: true })(diagnosticFrame);
  diagnostics.ocr_words = diagnosticWords.map(word => ({
    label: word.label,
    confidence: word.confidence,
    bbox: word.bbox,
  }));
  diagnostics.role_hints = await inferOcrRoleHints(
    diagnosticFrame,
    diagnosticWords,
    diagnosticMeta.width ?? 0,
    diagnosticMeta.height ?? 0,
  );

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 10,
    time_budget_sec: 90,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    worldState = readWorldState();
    if (worldState?.done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  finalIdentity = await system.getForegroundWindowIdentity();
  const finalFrame = await backend.captureCleanPng();
  const finalWords = await makeDefaultReadWords('eng', { serverFirst: true })(finalFrame);
  diagnostics.final_ocr_words = finalWords.map(word => ({
    label: word.label,
    confidence: word.confidence,
    bbox: word.bbox,
  }));

  const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const typedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'type')
    .map(step => compact(step.label));
  const clickedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'click')
    .map(step => compact(step.label));
  const finalState = toolOutput?.state_anchor?.final_state;
  const checks = {
    target_minimized_before: setup.control_state?.target_minimized === true,
    distraction_foreground_before: setup.foreground_before?.windowId === meta.distraction_id,
    inventory_contains_target: setup.inventory_contains_target === true,
    inventory_contains_distraction: setup.inventory_contains_distraction === true,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === meta.target_id,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 4 && finalState?.partialScore?.total === 4,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    independent_world_done: worldState?.done === true,
    report_value: worldState?.report === 'Q4 REPORT',
    owner_value: worldState?.owner === 'Alice',
    note_value: worldState?.note === 'Ready',
    applied_flag: worldState?.applied === true,
    policy_typed_report: typedLabels.includes('REPORTNAME'),
    policy_typed_owner: typedLabels.includes('OWNER'),
    policy_typed_note: typedLabels.includes('NOTE'),
    policy_clicked_apply: clickedLabels.includes('APPLYREPORT'),
    foreground_identity_matched: finalIdentity?.windowId === meta.target_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);
  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run multi-field entry after exact minimized-window recovery with default real capture+OCR and trusted finalStateObserver',
    fixture_pid: meta.pid,
    target_window_id: meta.target_id,
    distraction_window_id: meta.distraction_id,
    checks,
    setup,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_identity: finalIdentity,
    diagnostics,
    boundary: {
      temporary_fixture_windows_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_and_ocr: true,
      trusted_final_state_observer: true,
      exact_window_recovery: true,
      fixture_side_role_normalization: false,
      scripted_click_or_type_sequence: false,
      vlm_used: false,
      desktop_host_model_e2e: false,
      cross_platform: false,
      broad_real_task_determinism: false,
      comparative_best_in_world_evidence: false,
      top_level_goal_complete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production buildAllTools/autonomous_run multi-field entry after exact minimized-window recovery with default real capture+OCR and trusted finalStateObserver',
    error: error?.stack ?? String(error),
    fixture_stderr: fixtureStderr,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
  };
} finally {
  globalThis.fetch = originalFetch;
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
