import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'autonomy-tool-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-autonomy-tool-'));
const metaPath = join(temp, 'meta.json');
const statePath = join(temp, 'state.json');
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
  `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
  'state = {"typed": "", "saved": False, "done": False, "events": []}',
  'def persist():',
  '    tmp = state_path.with_suffix(".tmp")',
  '    tmp.write_text(json.dumps(state))',
  '    os.replace(tmp, state_path)',
  'root = tk.Tk()',
  'root.title(f"D-Autonomy Tool {os.getpid()}")',
  'root.geometry("1000x520+60+60")',
  'root.attributes("-topmost", True)',
  'tk.Label(root, text="REPORT NAME", font=("Segoe UI", 24, "bold")).place(x=50, y=55)',
  'entry = tk.Entry(root, font=("Segoe UI", 22))',
  'entry.place(x=50, y=105, width=560, height=52)',
  'typed_status = tk.Label(root, text="", font=("Consolas", 20, "bold"))',
  'typed_status.place(x=50, y=185)',
  'saved_status = tk.Label(root, text="", font=("Consolas", 20, "bold"))',
  'saved_status.place(x=50, y=405)',
  'def on_key(event):',
  '    state["typed"] = entry.get()',
  '    state["events"].append("key")',
  '    if entry.get() == "Q4 REPORT":',
  '        typed_status.config(text=\'ENTER "Q4 REPORT"\\nREPORT NAME\')',
  '    persist()',
  'def save():',
  '    state["typed"] = entry.get()',
  '    state["saved"] = True',
  '    state["done"] = state["typed"] == "Q4 REPORT"',
  '    state["events"].append("save")',
  '    saved_status.config(text="CLICK APPLY REPORT")',
  '    persist()',
  'entry.bind("<KeyRelease>", on_key)',
  'save_button = tk.Button(root, text="APPLY REPORT", font=("Segoe UI", 24, "bold"), command=save)',
  'save_button.place(x=50, y=265, width=320, height=82)',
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

const goal = 'Enter "Q4 REPORT" into REPORT NAME then click APPLY REPORT';
const successCriteria = ['ENTER "Q4 REPORT" REPORT NAME', 'CLICK APPLY REPORT'];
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
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 6,
  autonomyTimeBudgetSec: 60,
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
      {
        index: 0,
        kind: 'tk.report',
        status: state.typed === 'Q4 REPORT' ? 'pass' : 'fail',
        evidence: `Tk entry value: ${JSON.stringify(state.typed)}`,
      },
      {
        index: 1,
        kind: 'tk.saved',
        status: state.saved === true ? 'pass' : 'fail',
        evidence: `Tk saved flag: ${JSON.stringify(state.saved)}`,
      },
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

  const listed = JSON.parse(String(await listWindows.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows setup failed: ${listed.state_anchor?.error}`);
  const switched = JSON.parse(String(await switchWindow.execute({ windowId: meta.target_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 6,
    time_budget_sec: 60,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    worldState = readWorldState();
    if (worldState?.done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  finalIdentity = await system.getForegroundWindowIdentity();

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
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 2 && finalState?.partialScore?.total === 2,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    independent_world_done: worldState?.done === true,
    typed_value: worldState?.typed === 'Q4 REPORT',
    saved_flag: worldState?.saved === true,
    policy_typed_report: typedLabels.includes('REPORTNAME'),
    policy_clicked_apply: clickedLabels.includes('APPLYREPORT'),
    foreground_identity_matched: finalIdentity?.windowId === meta.target_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);
  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run entry with default real capture+OCR and trusted finalStateObserver on native Windows GUI',
    fixture_pid: meta.pid,
    target_window_id: meta.target_id,
    checks,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_identity: finalIdentity,
    boundary: {
      temporary_fixture_window_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_and_ocr: true,
      trusted_final_state_observer: true,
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
    scope: 'production buildAllTools/autonomous_run entry with default real capture+OCR and trusted finalStateObserver on native Windows GUI',
    error: error?.stack ?? String(error),
    fixture_stderr: fixtureStderr,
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
