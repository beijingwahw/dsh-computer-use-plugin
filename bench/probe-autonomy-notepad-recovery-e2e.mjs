import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const DISTRACTION_FIXTURE = join(ROOT, 'bench', 'native-uia-form.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-notepad-recovery-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-recovery-'));
const fileName = `notepad-recovery-${process.pid}-${Date.now()}.txt`;
const textFile = join(temp, fileName);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
const distractionMetaPath = join(temp, 'distraction-meta.json');
const distractionStatePath = join(temp, 'distraction-state.json');
const distractionStopPath = join(temp, 'distraction-stop');
mkdirSync(mmapDir, { recursive: true });
writeFileSync(textFile, 'REPORT NAME\n', 'utf8');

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

const { execFileBounded } = await import('../dist/processExec.js');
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

const goal = 'Enter "Q4 REPORT" into the Notepad document, open the File menu, and press Ctrl+S to save the temporary file';
const successCriteria = ['ENTER "Q4 REPORT" 文本编辑器', 'CLICK 文件', 'CLICK Ctrl+S'];
const expectedText = 'Q4 REPORT';
const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, '');

async function runJson(file, args, timeout = 10_000) {
  const result = await execFileBounded(file, args, { timeout, maxBuffer: 1_048_576, windowsHide: true });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') throw new Error(`empty JSON output: ${file}`);
  return JSON.parse(stdout);
}

async function listNotepadProcesses() {
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'notepad.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 1_048_576, windowsHide: true,
  });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') return [];
  const parsed = JSON.parse(stdout);
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows.map(row => ({
    pid: Number(row.ProcessId),
    parentPid: Number(row.ParentProcessId),
    commandLine: String(row.CommandLine ?? ''),
  })).filter(row => Number.isInteger(row.pid) && row.pid > 0);
}

async function readNotepadText(windowId) {
  try {
    const result = await runJson(PYTHON, [OBSERVER, 'read', windowId], 10_000);
    return result;
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function closeNotepadTab(windowId) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'close-tab', windowId, fileName], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function cleanNotepadProbeTabs(apply) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : [])], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function waitForDistractionMeta() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(distractionMetaPath)) {
      try { return JSON.parse(readFileSync(distractionMetaPath, 'utf8')); } catch { /* partial write */ }
    }
    if (distractionFixture.exitCode !== null) {
      throw new Error(`distraction fixture exited before readiness: ${distractionFixture.exitCode}; ${distractionStderr}`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`distraction fixture readiness timeout; ${distractionStderr}`);
}

async function isPidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  const script = `Get-Process -Id ${pid} -ErrorAction SilentlyContinue | Select-Object Id | ConvertTo-Json -Compress`;
  try {
    const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
      timeout: 5_000, windowsHide: true,
    });
    return result.stdout.toString('utf8').trim() !== '';
  } catch (error) {
    if (error?.code === 1 && (!error?.stdout || error.stdout.length === 0)) return false;
    return true;
  }
}

let notepad;
let distractionFixture;
let distractionMeta = null;
let distractionExit = null;
let distractionStderr = '';
let cleanupDistraction = null;
let residualDistraction = false;
let perturbationError = null;
let distractionTriggered = false;
let targetRecovered = false;
let fileSavedObserved = false;
const recoveryEvents = [];
let backend;
let textReader;
let listWindowsTool;
let switchWindowTool;
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let initialRead = null;
let finalRead = null;
let initialFileState = null;
let finalFileState = null;
let vlmConfigured = false;
let preexistingNotepad = [];
let commandLineVerified = false;
let cleanup = null;
let preTabStateCleanup = null;
let postTabStateCleanup = null;
const observerCalls = [];
const recheckCalls = [];
const setup = {};
const diagnostics = {};
const snapshotSlot = { current: null };
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 6,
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
  if (!existsSync(OBSERVER)) throw new Error(`Notepad UIA observer not found: ${OBSERVER}`);
  preexistingNotepad = await listNotepadProcesses();
  if (preexistingNotepad.length > 0) {
    throw new Error(`probe requires no pre-existing Notepad processes; found ${preexistingNotepad.length}`);
  }
  preTabStateCleanup = await cleanNotepadProbeTabs(true);
  if (preTabStateCleanup.status !== 'ok'
      || preTabStateCleanup.user_tabs.length !== 0
      || preTabStateCleanup.remaining_probe_state_files.length !== 0) {
    throw new Error(`probe TabState cleanup was not isolated: ${JSON.stringify(preTabStateCleanup)}`);
  }
  setup.tab_state_cleanup_before = preTabStateCleanup;
  if (!existsSync(DISTRACTION_FIXTURE)) throw new Error(`distraction fixture not found: ${DISTRACTION_FIXTURE}`);
  distractionFixture = childProcess.spawn(PYTHON, [
    '-u', DISTRACTION_FIXTURE, distractionMetaPath, distractionStatePath, distractionStopPath,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  distractionFixture.stderr.on('data', chunk => {
    distractionStderr = (distractionStderr + chunk.toString()).slice(-4000);
  });
  distractionExit = new Promise(resolve => distractionFixture.once('exit', (code, signal) => resolve({ code, signal })));
  distractionMeta = await waitForDistractionMeta();
  setup.distraction = {
    pid: distractionMeta.pid,
    window_id: distractionMeta.target_id,
    title: distractionMeta.title,
  };

  notepad = childProcess.spawn('notepad.exe', [textFile], { stdio: 'ignore' });
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/tools/autonomousRun.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/autonomy/runtime.perceive.js'),
    import('../dist/textReader.js'),
    import('../dist/tools/listWindows.js'),
    import('../dist/tools/switchWindow.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  const { makeDefaultReadWords } = modules[5];
  textReader = modules[6];
  listWindowsTool = modules[7].listWindowsTool;
  switchWindowTool = modules[8].switchWindowTool;
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    const windows = listed?.state_anchor?.windows ?? [];
    target = windows.find(item => /Notepad/i.test(item.process_name ?? '') && item.title?.includes(fileName)) ?? null;
    if (target) break;
    if (notepad.exitCode !== null) throw new Error(`Notepad launcher exited early: ${notepad.exitCode}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('unique temporary Notepad window was not enumerated');

  const processes = await listNotepadProcesses();
  const targetProcess = processes.find(item => item.pid === target.process_id);
  const launcherProcess = processes.find(item => item.pid === notepad.pid);
  commandLineVerified = targetProcess?.parentPid === notepad.pid
    && targetProcess.commandLine.includes('/SESSION:')
    && launcherProcess?.commandLine.includes(textFile) === true;
  if (!commandLineVerified) {
    throw new Error('target Notepad window is not bound to this launcher and its unique temporary file');
  }
  setup.launcher_pid = notepad.pid;
  setup.target_pid = target.process_id;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();

  const uiaStarted = Date.now();
  const readyDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
    if (initialTree.elements.some(element => element.role === 'document')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < readyDeadline);
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.uia_tree = initialTree;
  initialRead = await readNotepadText(target.window_id);
  diagnostics.initial_text_read = initialRead;
  const initialStat = statSync(textFile);
  initialFileState = {
    text: normalizeDocument(readFileSync(textFile, 'utf8')),
    mtimeMs: initialStat.mtimeMs,
    size: initialStat.size,
  };
  diagnostics.initial_file_state = initialFileState;
  const readOcr = makeDefaultReadWords('eng', { serverFirst: true });
  let fileMenuOpened = false;
  const readFileState = () => {
    const stat = statSync(textFile);
    return {
      text: normalizeDocument(readFileSync(textFile, 'utf8')),
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  };
  const isSaved = state => state.text === expectedText && state.mtimeMs > initialFileState.mtimeMs;

  const criteriaRecheck = async () => {
    const read = await readNotepadText(target.window_id);
    const frame = await backend.captureCleanPng();
    const words = await readOcr(frame);
    const ocr = words.map(word => word.label).join(' ');
    const foreground = await system.getForegroundWindowIdentity();
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器'
      && normalizeDocument(read.text) === expectedText;
    const menuOk = /保存|Ctrl\+S/i.test(ocr);
    if (menuOk) fileMenuOpened = true;
    const fileState = readFileState();
    const savedOk = isSaved(fileState);

    if (inputOk && !distractionTriggered && perturbationError === null) {
      recoveryEvents.push({
        type: 'input-observed',
        at: Date.now(),
        foreground_window_id: foreground?.windowId,
      });
      try {
        const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: distractionMeta.target_id }, undefined)));
        await new Promise(resolve => setTimeout(resolve, 150));
        const distractionForeground = await system.getForegroundWindowIdentity();
        if (switched.status !== 'SUCCESS' || distractionForeground?.windowId !== distractionMeta.target_id) {
          perturbationError = `distraction switch failed: ${JSON.stringify(switched)}; foreground=${JSON.stringify(distractionForeground)}`;
          recoveryEvents.push({ type: 'distraction-error', at: Date.now(), error: perturbationError });
        } else {
          distractionTriggered = true;
          recoveryEvents.push({
            type: 'distraction-foregrounded',
            at: Date.now(),
            foreground_window_id: distractionForeground.windowId,
          });
        }
      } catch (error) {
        perturbationError = error instanceof Error ? error.message : String(error);
        recoveryEvents.push({ type: 'distraction-error', at: Date.now(), error: perturbationError });
      }
    } else if (distractionTriggered && !targetRecovered && foreground?.windowId === target.window_id) {
      targetRecovered = true;
      recoveryEvents.push({
        type: 'target-recovered',
        at: Date.now(),
        foreground_window_id: foreground.windowId,
      });
    }

    if (savedOk && !fileSavedObserved) {
      fileSavedObserved = true;
      recoveryEvents.push({
        type: 'file-saved',
        at: Date.now(),
        file_mtime_ms: fileState.mtimeMs,
      });
    }

    recheckCalls.push({
      status: read.status,
      source: read.source,
      input_ok: inputOk,
      menu_observed: menuOk,
      file_menu_opened: fileMenuOpened,
      saved_ok: savedOk,
      file_text: fileState.text,
      file_mtime_ms: fileState.mtimeMs,
      foreground_window_id: foreground?.windowId,
      distraction_triggered: distractionTriggered,
      target_recovered: targetRecovered,
      menu_labels: words.map(word => word.label).filter(label => /保存|Ctrl\+S|文件/i.test(label)),
    });
    return [
      inputOk ? successCriteria[0] : '',
      fileMenuOpened ? successCriteria[1] : '',
      savedOk ? successCriteria[2] : '',
    ].filter(Boolean).join(' ') || null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const read = await readNotepadText(target.window_id);
    const fileState = readFileState();
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器'
      && normalizeDocument(read.text) === expectedText;
    const savedOk = isSaved(fileState);
    const passed = inputOk && savedOk;
    return {
      status: passed ? 'pass' : 'fail',
      evidence: passed
        ? 'independent UIA TextPattern input and file content/mtime prove Q4 REPORT was saved'
        : `independent save observation failed: input=${inputOk} saved=${savedOk} fileText=${JSON.stringify(fileState.text)}`,
      checkpoints: [{
        index: 0,
        kind: 'notepad.file-save',
        status: passed ? 'pass' : 'fail',
        evidence: passed
          ? `UIA TextPattern exact input; file text Q4 REPORT; mtime ${initialFileState.mtimeMs} -> ${fileState.mtimeMs}`
          : 'UIA TextPattern input or independent file content/mtime did not match',
      }],
      partialScore: { passed: passed ? 1 : 0, total: 1, score: passed ? 1 : 0 },
    };
  };

  const tools = buildAllTools(config, {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 5_000,
    lastSnapshotRef: snapshotSlot,
  });
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 6,
    time_budget_sec: 90,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalRead = await readNotepadText(target.window_id);
  finalFileState = readFileState();

  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const typedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'type')
    .map(step => compact(step.label));
  const clickedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'click')
    .map(step => compact(step.label));
  const finalState = toolOutput?.state_anchor?.final_state;
  const uiaElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const checks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    target_enumerated: target !== null,
    command_line_verified: commandLineVerified,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target.window_id,
    uia_read_fault_free: initialTree?.fault === null,
    uia_document_present: uiaElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    initial_single_temporary_tab: uiaElements.filter(element => element.role === 'tabitem').length === 1
      && uiaElements.some(element => element.role === 'tabitem' && element.name?.includes(fileName.slice(0, 18))),
    initial_text_seed: normalizeDocument(initialRead?.text) === 'REPORT NAME',
    initial_file_seed: initialFileState?.text === 'REPORT NAME',
    distraction_fixture_ready: distractionMeta !== null,
    distraction_triggered: distractionTriggered === true,
    distraction_foregrounded: recoveryEvents.some(event => event.type === 'distraction-foregrounded'),
    target_recovered: targetRecovered === true,
    recovery_event_order: JSON.stringify(recoveryEvents.map(event => event.type))
      === JSON.stringify(['input-observed', 'distraction-foregrounded', 'target-recovered', 'file-saved']),
    no_perturbation_error: perturbationError === null,
    recheck_after_recovery: recheckCalls.some(call => call.target_recovered === true
      && call.foreground_window_id === target.window_id),
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 3 && toolOutput?.state_anchor?.criteria?.total === 3,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 1 && finalState?.partialScore?.total === 1,
    observer_called_once: observerCalls.length === 1,
    criteria_recheck_called: recheckCalls.length > 0,
    policy_typed_document: typedLabels.includes('文本编辑器'),
    policy_clicked_file: clickedLabels.includes('文件'),
    policy_clicked_ctrl_s: clickedLabels.includes('CTRLS'),
    file_menu_observed: recheckCalls.some(call => call.menu_observed === true),
    save_recheck_observed: recheckCalls.some(call => call.saved_ok === true),
    final_uia_text_exact: normalizeDocument(finalRead?.text) === expectedText,
    final_file_text_exact: finalFileState?.text === expectedText,
    final_file_mtime_advanced: finalFileState?.mtimeMs > initialFileState?.mtimeMs,
    final_title_clean: typeof finalIdentity?.title === 'string' && !finalIdentity.title.startsWith('*'),
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_has_document_input: snapshotElements.some(element => element.role === 'input' && element.label === '文本编辑器'),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run against real Notepad with mid-run native distraction, exact-window recovery, UIA TextPattern input proof, File menu/Ctrl+S policy actions and persistent file-state save proof',
    fixture_pid: target.process_id,
    target_window_id: target.window_id,
    checks,
    setup,
    actions,
    recovery_events: recoveryEvents,
    perturbation_error: perturbationError,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    safety_notes: [
      'The host only foregrounds the native distraction after UIA TextPattern proves input; it does not perform task clicks or typing.',
      'CLICK 文件 may be recorded as no_effect by the instant verifier even when the File menu is observed; the host recheck latches only an actually observed menu state.',
      'CLICK Ctrl+S uses the benign shortcut label for a temporary-file save; the independent file content/mtime observer, not the label, proves the save.',
    ],
    boundary: {
      temporary_notepad_tab_only: true,
      native_distraction_fixture_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_ocr_and_uia: true,
      trusted_final_state_observer: true,
      uia_textpattern_criteria_recheck: true,
      persistent_file_state_criteria_recheck: true,
      notepad_save_closure: true,
      runtime_exact_window_recovery: true,
      scripted_click_or_type_sequence: false,
      save_claimed: true,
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
    scope: 'production buildAllTools/autonomous_run against real Notepad with mid-run native distraction, exact-window recovery, UIA TextPattern input proof, File menu/Ctrl+S policy actions and persistent file-state save proof',
    error: error?.stack ?? String(error),
    preexisting_notepad: preexistingNotepad,
    command_line_verified: commandLineVerified,
    setup,
    recovery_events: recoveryEvents,
    perturbation_error: perturbationError,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  if (target) {
    try {
      await switchWindowTool?.execute({ windowId: target.window_id }, undefined);
    } catch { /* best effort */ }
    cleanup = await closeNotepadTab(target.window_id);
  }
  if (target) {
    try {
      const processes = await listNotepadProcesses();
      const targetProcess = processes.find(item => item.pid === target.process_id);
      const launcherProcess = processes.find(item => item.pid === notepad.pid);
      const boundTarget = targetProcess?.parentPid === notepad.pid && targetProcess.commandLine.includes('/SESSION:');
      const boundLauncher = launcherProcess?.commandLine.includes(textFile) === true;
      if (boundTarget) {
        await execFileBounded('taskkill.exe', ['/PID', String(target.process_id), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_target_pid_terminated: true };
      }
      if (boundLauncher) {
        await execFileBounded('taskkill.exe', ['/PID', String(notepad.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_launcher_pid_terminated: true };
      }
    } catch { /* best effort */ }
  }
  let residualNotepad = [];
  try { residualNotepad = await listNotepadProcesses(); } catch { /* best effort */ }
  if (distractionFixture) {
    try { writeFileSync(distractionStopPath, 'stop'); } catch { /* best effort */ }
    const exited = await Promise.race([
      distractionExit ?? Promise.resolve(null),
      new Promise(resolve => setTimeout(() => resolve(null), 3_000)),
    ]);
    const pid = distractionMeta?.pid ?? distractionFixture.pid;
    for (let attempt = 0; attempt < 30 && await isPidRunning(pid); attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (await isPidRunning(pid)) {
      try {
        await execFileBounded('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanupDistraction = { ...cleanupDistraction, exact_pid_terminated: true };
      } catch { /* best effort */ }
      for (let attempt = 0; attempt < 30 && await isPidRunning(pid); attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (exited === null && distractionFixture.exitCode === null && !await isPidRunning(pid)) {
      cleanupDistraction = { ...cleanupDistraction, exited_after_stop: true };
    }
  }
  try { residualDistraction = distractionMeta ? await isPidRunning(distractionMeta.pid) : false; }
  catch { residualDistraction = true; }
  cleanupDistraction = {
    ...cleanupDistraction,
    status: residualDistraction ? 'error' : 'ok',
    stop_sent: true,
    residual: residualDistraction,
  };
  postTabStateCleanup = await cleanNotepadProbeTabs(true);
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.residual_notepad = residualNotepad;
    report.cleanup_distraction = cleanupDistraction;
    report.residual_distraction = residualDistraction;
    report.post_tab_state_cleanup = postTabStateCleanup;
    if (report.checks) {
      report.checks.cleanup_closed = cleanup?.status === 'ok';
      report.checks.cleanup_no_residual_notepad = residualNotepad.length === 0;
      report.checks.cleanup_distraction_closed = cleanupDistraction?.status === 'ok';
      report.checks.cleanup_no_residual_distraction = residualDistraction === false;
      report.checks.cleanup_no_probe_tab_state = postTabStateCleanup?.status === 'ok'
        && postTabStateCleanup.remaining_probe_state_files.length === 0;
      report.checks.cleanup_user_tabs_preserved = JSON.stringify(postTabStateCleanup?.user_tabs ?? [])
        === JSON.stringify(preTabStateCleanup?.user_tabs ?? []);
      report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
    }
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
