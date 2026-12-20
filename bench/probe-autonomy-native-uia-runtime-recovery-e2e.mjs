import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-uia-runtime-recovery-form.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-native-uia-runtime-recovery', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-autonomy-native-uia-runtime-recovery-'));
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

const fixture = childProcess.spawn(PYTHON, ['-u', FIXTURE, metaPath, statePath, stopPath], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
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
let finalSnapshot = null;
let vlmConfigured = false;
const observerCalls = [];
const setup = {};
const diagnostics = {};
const snapshotSlot = { current: null };
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 8,
  autonomyTimeBudgetSec: 90,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
  autonomyTracePath: tracePath,
  enableOcr: true,
  ocrLang: 'eng',
  autonomyUiaPerception: true,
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
  if (!existsSync(FIXTURE)) throw new Error(`native fixture not found: ${FIXTURE}`);
  const meta = await waitForMeta();
  backend = await import('../dist/physicalBackend.js');
  const { system } = await import('../dist/system.js');
  const { buildAllTools } = await import('../dist/tools/index.js');
  const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');
  const { makeDefaultReadWords } = await import('../dist/autonomy/runtime.perceive.js');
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
    if (state === null) return { status: 'error', evidence: 'independent Win32 state is unavailable' };
    const checkpoints = [
      {
        index: 0,
        kind: 'win32.report',
        status: state.report === 'Q4 REPORT' ? 'pass' : 'fail',
        evidence: `Win32 REPORT NAME Edit value: ${JSON.stringify(state.report)}`,
      },
      {
        index: 1,
        kind: 'win32.owner',
        status: state.owner === 'Alice' ? 'pass' : 'fail',
        evidence: `Win32 OWNER Edit value: ${JSON.stringify(state.owner)}`,
      },
      {
        index: 2,
        kind: 'win32.note',
        status: state.note === 'Ready' ? 'pass' : 'fail',
        evidence: `Win32 NOTE Edit value: ${JSON.stringify(state.note)}`,
      },
      {
        index: 3,
        kind: 'win32.apply',
        status: state.applied === true ? 'pass' : 'fail',
        evidence: `Win32 APPLY activation: ${JSON.stringify(state.applied)}`,
      },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent Win32 state checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const tools = buildAllTools(config, {
    targetWindowId: meta.target_id,
    finalStateObserver,
    finalStateObserverTimeoutMs: 2_000,
    lastSnapshotRef: snapshotSlot,
  });
  const listWindows = tools.find(tool => tool.name === 'list_windows');
  const switchWindow = tools.find(tool => tool.name === 'switch_window');
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!listWindows || !switchWindow || !autonomousRun) throw new Error('production tool assembly is incomplete');

  const listed = JSON.parse(String(await listWindows.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows setup failed: ${listed.state_anchor?.error}`);
  const windows = listed.state_anchor?.windows ?? [];
  setup.inventory_count = windows.length;
  setup.inventory_contains_target = windows.some(item => item.window_id === meta.target_id);
  setup.inventory_contains_distraction = windows.some(item => item.window_id === meta.distraction_id);
  if (!setup.inventory_contains_target || !setup.inventory_contains_distraction) {
    throw new Error('window inventory missed native fixture target or distraction');
  }

  setup.initial_identity = await system.getForegroundWindowIdentity();
  if (setup.initial_identity?.windowId !== meta.target_id) {
    const switched = JSON.parse(String(await switchWindow.execute({ windowId: meta.target_id }, undefined)));
    if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
    setup.initial_identity = await system.getForegroundWindowIdentity();
  }

  const uiaStarted = Date.now();
  const uiaTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: meta.target_id,
  });
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.uia_tree = uiaTree;
  const frame = await backend.captureCleanPng();
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(frame);
  diagnostics.ocr_words = words.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 8,
    time_budget_sec: 90,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    worldState = readWorldState();
    if (worldState?.done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  finalSnapshot = snapshotSlot.current;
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
  const uiaElements = Array.isArray(uiaTree?.elements) ? uiaTree.elements : [];
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const events = Array.isArray(worldState?.events) ? worldState.events : [];
  const distractionIndex = events.indexOf('distraction-observed');
  const recoveryIndex = events.indexOf('target-recovered');
  const applyIndex = events.indexOf('apply');
  const checks = {
    inventory_contains_target: setup.inventory_contains_target === true,
    inventory_contains_distraction: setup.inventory_contains_distraction === true,
    initial_target_foreground: setup.initial_identity?.windowId === meta.target_id,
    uia_read_fault_free: uiaTree?.fault === null,
    uia_report_edit_present: uiaElements.some(element => element.role === 'edit' && /REPORT NAME/i.test(element.name)),
    uia_owner_edit_present: uiaElements.some(element => element.role === 'edit' && /OWNER/i.test(element.name)),
    uia_note_edit_present: uiaElements.some(element => element.role === 'edit' && /NOTE/i.test(element.name)),
    uia_button_present: uiaElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    uia_no_unrelated_window: !uiaElements.some(element => /Step Code/i.test(element.name)),
    distraction_injected: worldState?.distraction_injected === true,
    target_minimized: worldState?.target_minimized === true,
    distraction_observed: worldState?.distraction_observed === true,
    target_recovered_after_distraction: worldState?.target_recovered_after_distraction === true,
    recovery_before_apply: distractionIndex >= 0 && recoveryIndex > distractionIndex && applyIndex > recoveryIndex,
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_has_report_input: snapshotElements.some(element => element.role === 'input' && /REPORT NAME/i.test(element.label)),
    final_snapshot_has_owner_input: snapshotElements.some(element => element.role === 'input' && /OWNER/i.test(element.label)),
    final_snapshot_has_note_input: snapshotElements.some(element => element.role === 'input' && /NOTE/i.test(element.label)),
    final_snapshot_has_button: snapshotElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.label)),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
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
    scope: 'production autonomous_run native Win32 runtime exact-window recovery after mid-run minimization and native distraction foreground',
    fixture_pid: meta.pid,
    target_window_id: meta.target_id,
    distraction_window_id: meta.distraction_id,
    checks,
    setup,
    actions,
    event_order: { distractionIndex, recoveryIndex, applyIndex },
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    boundary: {
      temporary_native_win32_fixture_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_ocr_and_uia: true,
      trusted_final_state_observer: true,
      runtime_exact_window_recovery: true,
      native_static_edit_button_controls: true,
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
    scope: 'production autonomous_run native Win32 runtime exact-window recovery after mid-run minimization and native distraction foreground',
    error: error?.stack ?? String(error),
    fixture_stderr: fixtureStderr,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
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

