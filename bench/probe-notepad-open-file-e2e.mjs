import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-notepad-open-file-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-open-file-'));
const fileNameA = `notepad-open-a-${process.pid}-${Date.now()}.txt`;
const fileNameB = `notepad-open-b-${process.pid}-${Date.now()}.txt`;
const fileA = join(temp, fileNameA);
const fileB = join(temp, fileNameB);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
const initialText = 'ALPHA DOCUMENT\n';
const expectedText = 'BETA DOCUMENT\n';
mkdirSync(mmapDir, { recursive: true });
writeFileSync(fileA, initialText, 'utf8');
writeFileSync(fileB, expectedText, 'utf8');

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

const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const center = element => ({
  x: element.rect.x + element.rect.width / 2,
  y: element.rect.y + element.rect.height / 2,
});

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
    return await runJson(PYTHON, [OBSERVER, 'read', windowId], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function closeNotepadTab(windowId, titleFragment) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'close-tab', windowId, titleFragment], 10_000);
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

let notepad;
let backend;
let tools;
let target = null;
let dialogTarget = null;
let report;
let toolOutputs = {};
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let initialRead = null;
let finalRead = null;
let initialFileAState = null;
let initialFileBState = null;
let finalFileAState = null;
let finalFileBState = null;
let vlmConfigured = false;
let preexistingNotepad = [];
let commandLineVerified = false;
let dialogCommandLineVerified = false;
let cleanup = null;
let preTabStateCleanup = null;
let postTabStateCleanup = null;
const setup = {};
const diagnostics = {};
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 10,
  autonomyTimeBudgetSec: 90,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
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

const fileState = path => {
  const stat = statSync(path);
  return {
    text: normalizeDocument(readFileSync(path, 'utf8')),
    mtimeMs: stat.mtimeMs,
    size: stat.size,
  };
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

  notepad = childProcess.spawn('notepad.exe', [fileA], { stdio: 'ignore' });
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/vlm/glmClient.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  const { buildAllTools } = modules[2];
  const { isGlmConfigured, resetGlmClient } = modules[3];
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const waitFor = async (predicate, timeoutMs, label) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await predicate();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await buildAllTools(config).find(tool => tool.name === 'list_windows').execute({}, undefined)));
    const windows = listed?.state_anchor?.windows ?? [];
    target = windows.find(item => /Notepad/i.test(item.process_name ?? '') && item.title?.includes(fileNameA)) ?? null;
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
    && launcherProcess?.commandLine.includes(fileA) === true;
  if (!commandLineVerified) {
    throw new Error('target Notepad window is not bound to this launcher and its unique temporary file');
  }
  setup.launcher_pid = notepad.pid;
  setup.target_pid = target.process_id;

  tools = buildAllTools(config, { targetWindowId: target.window_id });
  const callTool = async (name, args = {}) => {
    const tool = tools.find(item => item.name === name);
    if (!tool) throw new Error(`production tool is not mounted: ${name}`);
    const output = JSON.parse(String(await tool.execute(args, undefined)));
    toolOutputs[name] = output;
    return output;
  };
  const listWindows = async () => JSON.parse(String(await tools.find(item => item.name === 'list_windows').execute({}, undefined)));
  const getTree = async windowId => backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId,
  });

  const switched = await callTool('switch_window', { windowId: target.window_id });
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();

  initialTree = await waitFor(async () => {
    const tree = await getTree(target.window_id);
    return tree.elements.some(element => element.role === 'document') ? tree : null;
  }, 10_000, 'initial Notepad UIA document');
  diagnostics.initial_uia_tree = initialTree;
  initialRead = await readNotepadText(target.window_id);
  diagnostics.initial_text_read = initialRead;
  initialFileAState = fileState(fileA);
  initialFileBState = fileState(fileB);
  diagnostics.initial_file_a_state = initialFileAState;
  diagnostics.initial_file_b_state = initialFileBState;

  const openDialog = await callTool('press_hotkey', { keys: ['ctrl', 'o'] });
  await waitFor(async () => {
    const listed = await listWindows();
    dialogTarget = (listed.state_anchor?.windows ?? []).find(item =>
      /Notepad/i.test(item.process_name ?? '') && item.title === '打开' && item.process_id === target.process_id) ?? null;
    return dialogTarget !== null;
  }, 10_000, 'Notepad open-file dialog');
  const dialogProcess = (await listNotepadProcesses()).find(item => item.pid === dialogTarget.process_id);
  dialogCommandLineVerified = dialogProcess?.parentPid === notepad.pid
    && dialogProcess.commandLine.includes('/SESSION:') === true;
  if (!dialogCommandLineVerified) throw new Error('open-file dialog is not bound to the probe Notepad process');
  setup.dialog_window_id = dialogTarget.window_id;
  setup.dialog_command_line_verified = dialogCommandLineVerified;

  const dialogSwitch = await callTool('switch_window', { windowId: dialogTarget.window_id });
  if (dialogSwitch.status !== 'SUCCESS' || dialogSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`switch_window to open-file dialog failed: ${JSON.stringify(dialogSwitch)}`);
  }
  setup.dialog_switch_output = dialogSwitch;
  const dialogTree = await getTree(dialogTarget.window_id);
  diagnostics.dialog_uia_tree = dialogTree;
  const fileNameEdit = (dialogTree.elements ?? []).find(element => element.role === 'edit' && element.name === '文件名(N):');
  if (!fileNameEdit) throw new Error('production UIA did not expose the file-name edit');
  const clickFileName = await callTool('click_mouse', { ...center(fileNameEdit), target_description: '文件名输入框' });
  const typePath = await callTool('type_text', { text: fileB, clearFirst: true });
  const openFile = await callTool('press_hotkey', { keys: ['enter'] });
  await waitFor(async () => {
    const listed = await listWindows();
    return !(listed.state_anchor?.windows ?? []).some(item => item.window_id === dialogTarget.window_id && item.title === '打开');
  }, 10_000, 'open-file dialog close');
  await waitFor(async () => (await system.getForegroundWindowIdentity())?.windowId === target.window_id, 5_000, 'main Notepad foreground');
  await waitFor(async () => {
    const read = await readNotepadText(target.window_id);
    return normalizeDocument(read?.text) === normalizeDocument(expectedText);
  }, 10_000, 'BETA document text');

  finalRead = await readNotepadText(target.window_id);
  finalFileAState = fileState(fileA);
  finalFileBState = fileState(fileB);
  finalSnapshot = await getTree(target.window_id);
  finalIdentity = await system.getForegroundWindowIdentity();
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const finalElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const selectedTabs = finalElements.filter(element => element.role === 'tabitem' && element.selected === true);
  const checks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    target_enumerated: target !== null,
    command_line_verified: commandLineVerified,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target.window_id,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_document_present: initialElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    initial_text_seed: normalizeDocument(initialRead?.text) === normalizeDocument(initialText),
    initial_file_a_seed: initialFileAState?.text === normalizeDocument(initialText),
    initial_file_b_seed: initialFileBState?.text === normalizeDocument(expectedText),
    open_dialog_success: openDialog?.status === 'SUCCESS',
    dialog_enumerated: dialogTarget !== null,
    dialog_profile_binding: dialogCommandLineVerified === true,
    dialog_switch_verified: dialogSwitch?.status === 'SUCCESS' && dialogSwitch?.state_anchor?.focus_handoff?.verified === true,
    dialog_file_name_edit_present: Boolean(fileNameEdit),
    file_name_click_success: clickFileName?.status === 'SUCCESS',
    file_path_type_success: typePath?.status === 'SUCCESS',
    file_path_uia_value_matched: typePath?.state_anchor?.uia_value_match?.matched === true,
    open_file_success: openFile?.status === 'SUCCESS',
    final_uia_text_exact: normalizeDocument(finalRead?.text) === normalizeDocument(expectedText),
    final_file_b_unchanged: finalFileBState?.text === normalizeDocument(expectedText)
      && finalFileBState?.mtimeMs === initialFileBState?.mtimeMs,
    final_file_a_unchanged: finalFileAState?.text === normalizeDocument(initialText)
      && finalFileAState?.mtimeMs === initialFileAState?.mtimeMs,
    final_uia_fault_free: finalSnapshot?.fault === null,
    final_selected_tab_b: selectedTabs.length === 1 && String(selectedTabs[0].name ?? '').includes(fileNameB.slice(0, 18)),
    final_title_b: typeof finalIdentity?.title === 'string' && finalIdentity.title.includes(fileNameB),
    final_title_clean: typeof finalIdentity?.title === 'string' && !finalIdentity.title.startsWith('*'),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  toolOutputs = {
    switch_window: switched,
    open_dialog: openDialog,
    dialog_switch: dialogSwitch,
    click_file_name: clickFileName,
    type_file_path: typePath,
    open_file: openFile,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/click_mouse/type_text with real Notepad Ctrl+O dialog, exact-dialog UIA file-name grounding, UIA TextPattern document proof, and unchanged temporary-file truth',
    fixture_pid: target.process_id,
    target_window_id: target.window_id,
    checks,
    setup,
    tool_outputs: toolOutputs,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_a_state: initialFileAState,
    initial_file_b_state: initialFileBState,
    final_file_a_state: finalFileAState,
    final_file_b_state: finalFileBState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    boundary: {
      temporary_notepad_tabs_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      production_open_file_dialog: true,
      uia_textpattern_document_proof: true,
      persistent_file_state_proof: true,
      scripted_dialog_or_type: false,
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
    scope: 'production Notepad open-file closure with exact-dialog UIA and document/file truth',
    error: error?.stack ?? String(error),
    preexisting_notepad: preexistingNotepad,
    command_line_verified: commandLineVerified,
    setup,
    tool_outputs: toolOutputs,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_a_state: initialFileAState,
    initial_file_b_state: initialFileBState,
    final_file_a_state: finalFileAState,
    final_file_b_state: finalFileBState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
  };
} finally {
  globalThis.fetch = originalFetch;
  if (target) {
    try {
      await tools?.find(tool => tool.name === 'switch_window')?.execute({ windowId: target.window_id }, undefined);
    } catch { /* best effort */ }
    cleanup = await closeNotepadTab(target.window_id, fileNameB);
    const afterB = await listNotepadProcesses();
    if (afterB.some(item => item.pid === target.process_id)) {
      const closeA = await closeNotepadTab(target.window_id, fileNameA);
      cleanup = { ...cleanup, close_a: closeA };
    }
  }
  if (target) {
    try {
      const processes = await listNotepadProcesses();
      const targetProcess = processes.find(item => item.pid === target.process_id);
      const launcherProcess = processes.find(item => item.pid === notepad.pid);
      const boundTarget = targetProcess?.parentPid === notepad.pid && targetProcess.commandLine.includes('/SESSION:');
      const boundLauncher = launcherProcess?.commandLine.includes(fileA) === true;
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
  postTabStateCleanup = await cleanNotepadProbeTabs(true);
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.residual_notepad = residualNotepad;
    report.post_tab_state_cleanup = postTabStateCleanup;
    if (report.checks) {
      report.checks.cleanup_closed = cleanup?.status === 'ok';
      report.checks.cleanup_no_residual_notepad = residualNotepad.length === 0;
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
