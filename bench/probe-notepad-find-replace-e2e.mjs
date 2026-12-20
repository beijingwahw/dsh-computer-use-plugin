import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-notepad-find-replace-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-find-replace-'));
const fileName = `notepad-replace-${process.pid}-${Date.now()}.txt`;
const textFile = join(temp, fileName);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
const initialText = 'ALPHA one\nALPHA two\n';
const expectedText = 'OMEGA one\nOMEGA two\n';
mkdirSync(mmapDir, { recursive: true });
writeFileSync(textFile, initialText, 'utf8');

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
const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, '');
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

let notepad;
let backend;
let tools;
let target = null;
let report;
let toolOutputs = {};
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
const setup = {};
const diagnostics = {};
const timings = {};
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 12,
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

const readFileState = () => {
  const stat = statSync(textFile);
  return {
    text: normalizeDocument(readFileSync(textFile, 'utf8')),
    mtimeMs: stat.mtimeMs,
    size: stat.size,
  };
};

try {
  const startedAt = Date.now();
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

  notepad = childProcess.spawn('notepad.exe', [textFile], { stdio: 'ignore' });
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

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await buildAllTools(config).find(tool => tool.name === 'list_windows').execute({}, undefined)));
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

  tools = buildAllTools(config, { targetWindowId: target.window_id });
  const callTool = async (name, args = {}) => {
    const tool = tools.find(item => item.name === name);
    if (!tool) throw new Error(`production tool is not mounted: ${name}`);
    const output = JSON.parse(String(await tool.execute(args, undefined)));
    toolOutputs[name] = output;
    return output;
  };
  const getTree = async () => backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  const waitForTree = async (predicate, timeoutMs = 5_000) => {
    const waitStarted = Date.now();
    let latest = null;
    do {
      latest = await getTree();
      if (predicate(latest)) return latest;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() - waitStarted < timeoutMs);
    return latest;
  };

  const switched = await callTool('switch_window', { windowId: target.window_id });
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();

  initialTree = await waitForTree(tree => tree.elements.some(element => element.role === 'document'));
  diagnostics.initial_uia_tree = initialTree;
  initialRead = await readNotepadText(target.window_id);
  diagnostics.initial_text_read = initialRead;
  initialFileState = readFileState();
  diagnostics.initial_file_state = initialFileState;

  const openReplace = await callTool('press_hotkey', { keys: ['ctrl', 'h'] });
  const replaceTree = await waitForTree(tree => tree.elements.some(element => element.role === 'edit' && element.name === '查找')
    && tree.elements.some(element => element.role === 'edit' && element.name === '替换')
    && tree.elements.some(element => element.role === 'splitbutton' && element.name === '替换')
    && tree.elements.some(element => element.role === 'button' && element.name === '退出查找和替换'));
  diagnostics.replace_bar_uia_tree = replaceTree;
  const findEdit = replaceTree.elements.find(element => element.role === 'edit' && element.name === '查找');
  const replaceEdit = replaceTree.elements.find(element => element.role === 'edit' && element.name === '替换');
  const replaceSplit = replaceTree.elements.find(element => element.role === 'splitbutton' && element.name === '替换');
  if (!findEdit || !replaceEdit || !replaceSplit) throw new Error('production UIA did not expose unique find/replace controls');

  const clickFind = await callTool('click_mouse', { ...center(findEdit), target_description: '查找输入框' });
  const typeFind = await callTool('type_text', { text: 'ALPHA', clearFirst: true });
  const clickReplace = await callTool('click_mouse', { ...center(replaceEdit), target_description: '替换输入框' });
  const typeReplace = await callTool('type_text', { text: 'OMEGA', clearFirst: true });
  const openReplaceMenu = await callTool('click_mouse', {
    x: replaceSplit.rect.x + replaceSplit.rect.width * 0.85,
    y: replaceSplit.rect.y + replaceSplit.rect.height / 2,
    target_description: '替换按钮下拉菜单',
  });
  const menuTree = await waitForTree(tree => tree.elements.some(element => element.role === 'menuitem' && element.name === '全部替换'));
  diagnostics.replace_menu_uia_tree = menuTree;
  const replaceAll = menuTree.elements.find(element => element.role === 'menuitem' && element.name === '全部替换');
  if (!replaceAll) throw new Error('production UIA did not expose the 全部替换 menu item');
  const clickReplaceAll = await callTool('click_mouse', { ...center(replaceAll), target_description: '全部替换' });

  const replaceDeadline = Date.now() + 5_000;
  let replacedRead = await readNotepadText(target.window_id);
  while (Date.now() < replaceDeadline && normalizeDocument(replacedRead?.text) !== normalizeDocument(expectedText)) {
    await new Promise(resolve => setTimeout(resolve, 100));
    replacedRead = await readNotepadText(target.window_id);
  }
  diagnostics.replaced_text_read = replacedRead;

  const closeBarTree = await waitForTree(tree => tree.elements.some(element => element.role === 'button' && element.name === '退出查找和替换'));
  const closeReplaceBar = closeBarTree.elements.find(element => element.role === 'button' && element.name === '退出查找和替换');
  if (!closeReplaceBar) throw new Error('production UIA did not expose the close find/replace button');
  const closeBar = await callTool('click_mouse', { ...center(closeReplaceBar), target_description: '退出查找和替换' });
  const closedTree = await waitForTree(tree => !tree.elements.some(element => element.role === 'edit' && ['查找', '替换'].includes(element.name)));
  diagnostics.closed_bar_uia_tree = closedTree;
  const save = await callTool('press_hotkey', { keys: ['ctrl', 's'] });
  const saveDeadline = Date.now() + 5_000;
  finalFileState = readFileState();
  while (Date.now() < saveDeadline && !(finalFileState.text === normalizeDocument(expectedText) && finalFileState.mtimeMs > initialFileState.mtimeMs)) {
    await new Promise(resolve => setTimeout(resolve, 100));
    finalFileState = readFileState();
  }
  finalRead = await readNotepadText(target.window_id);
  finalSnapshot = await getTree();
  finalIdentity = await system.getForegroundWindowIdentity();
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;
  timings.total_ms = Date.now() - startedAt;

  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const replaceElements = Array.isArray(replaceTree?.elements) ? replaceTree.elements : [];
  const finalElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const checks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    target_enumerated: target !== null,
    command_line_verified: commandLineVerified,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target.window_id,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_document_present: initialElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    initial_single_temporary_tab: initialElements.filter(element => element.role === 'tabitem').length === 1
      && initialElements.some(element => element.role === 'tabitem' && element.name?.includes(fileName.slice(0, 18))),
    initial_text_seed: normalizeDocument(initialRead?.text) === normalizeDocument(initialText),
    initial_file_seed: initialFileState?.text === normalizeDocument(initialText),
    open_replace_success: openReplace?.status === 'SUCCESS',
    replace_bar_uia_controls: replaceElements.some(element => element.role === 'edit' && element.name === '查找')
      && replaceElements.some(element => element.role === 'edit' && element.name === '替换')
      && replaceElements.some(element => element.role === 'splitbutton' && element.name === '替换')
      && replaceElements.some(element => element.role === 'button' && element.name === '退出查找和替换'),
    uia_internal_marker_not_leaked: !JSON.stringify(replaceTree).includes('_traverse_offscreen_subtree'),
    find_click_success: clickFind?.status === 'SUCCESS',
    find_type_success: typeFind?.status === 'SUCCESS',
    find_type_uia_value_matched: typeFind?.state_anchor?.uia_value_match?.matched === true,
    replace_click_success: clickReplace?.status === 'SUCCESS',
    replace_type_success: typeReplace?.status === 'SUCCESS',
    replace_type_uia_value_matched: typeReplace?.state_anchor?.uia_value_match?.matched === true,
    replace_menu_opened: openReplaceMenu?.status === 'SUCCESS'
      && menuTree.elements.some(element => element.role === 'menuitem' && element.name === '全部替换'),
    replace_all_click_success: clickReplaceAll?.status === 'SUCCESS',
    replaced_uia_text_exact: normalizeDocument(replacedRead?.text) === normalizeDocument(expectedText),
    replace_bar_closed: !finalElements.some(element => element.role === 'edit' && ['查找', '替换'].includes(element.name)),
    close_bar_success: closeBar?.status === 'SUCCESS',
    save_success: save?.status === 'SUCCESS',
    final_uia_text_exact: normalizeDocument(finalRead?.text) === normalizeDocument(expectedText),
    final_file_text_exact: finalFileState?.text === normalizeDocument(expectedText),
    final_file_mtime_advanced: finalFileState?.mtimeMs > initialFileState?.mtimeMs,
    final_title_clean: typeof finalIdentity?.title === 'string' && !finalIdentity.title.startsWith('*'),
    final_uia_fault_free: finalSnapshot?.fault === null,
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  toolOutputs = {
    switch_window: switched,
    open_replace: openReplace,
    click_find: clickFind,
    type_find: typeFind,
    click_replace: clickReplace,
    type_replace: typeReplace,
    open_replace_menu: openReplaceMenu,
    click_replace_all: clickReplaceAll,
    close_bar: closeBar,
    save,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/click_mouse/type_text against real Notepad with exact-window UIA Popup traversal, find/replace field UIA value proof, Replace All menu grounding, UIA TextPattern document proof, and persistent file-state save proof',
    fixture_pid: target.process_id,
    target_window_id: target.window_id,
    checks,
    setup,
    tool_outputs: toolOutputs,
    initial_text_read: initialRead,
    replaced_text_read: replacedRead,
    final_text_read: finalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    timings,
    safety_notes: [
      'click_mouse may report no pixel change for focus-only clicks; UIA ValuePattern receipts independently prove ALPHA and OMEGA reached the intended edit controls.',
      'The Replace All action is grounded from the production UIA menuitem 全部替换, not from a guessed shortcut.',
    ],
    boundary: {
      temporary_notepad_tab_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      production_uia_popup_traversal: true,
      uia_textpattern_criteria_recheck: true,
      persistent_file_state_criteria_recheck: true,
      notepad_find_replace_closure: true,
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
    scope: 'production Notepad find/replace closure with exact-window UIA and filesystem truth',
    error: error?.stack ?? String(error),
    preexisting_notepad: preexistingNotepad,
    command_line_verified: commandLineVerified,
    setup,
    tool_outputs: toolOutputs,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    timings,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
  };
} finally {
  globalThis.fetch = originalFetch;
  if (target) {
    try {
      await tools?.find(tool => tool.name === 'switch_window')?.execute({ windowId: target.window_id }, undefined);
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
