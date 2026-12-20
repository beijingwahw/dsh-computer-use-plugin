import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-explorer-organize-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-explorer-organize-'));
const tempToken = temp.split(String.fromCharCode(92)).pop();
const moveSourcePath = join(temp, 'A-move.txt');
const moveDestPath = join(temp, 'MOVED', 'A-move.txt');
const renameSourcePath = join(temp, 'B-rename.txt');
const renameDestPath = join(temp, 'B-renamed.txt');
const copySourcePath = join(temp, 'C-copy.txt');
const copyDestPath = join(temp, 'COPIED', 'C-copy.txt');
const expectedMoveText = 'EXPLORER ORGANIZE MOVE\n';
const expectedRenameText = 'EXPLORER ORGANIZE RENAME\n';
const expectedCopyText = 'EXPLORER ORGANIZE COPY\n';
const expectedMoveBytes = Buffer.from(expectedMoveText, 'utf8');
const expectedRenameBytes = Buffer.from(expectedRenameText, 'utf8');
const expectedCopyBytes = Buffer.from(expectedCopyText, 'utf8');
const expectedMoveSha256 = createHash('sha256').update(expectedMoveBytes).digest('hex');
const expectedRenameSha256 = createHash('sha256').update(expectedRenameBytes).digest('hex');
const expectedCopySha256 = createHash('sha256').update(expectedCopyBytes).digest('hex');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(join(temp, 'MOVED'), { recursive: true });
mkdirSync(join(temp, 'COPIED'), { recursive: true });
mkdirSync(mmapDir, { recursive: true });
writeFileSync(moveSourcePath, expectedMoveBytes);
writeFileSync(renameSourcePath, expectedRenameBytes);
writeFileSync(copySourcePath, expectedCopyBytes);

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

const goal = 'Organize "A-move", "B-rename", and "C-copy"';
const successCriteria = [
  'CLICK "A-move"', 'HOTKEY Ctrl+X', 'CLICK "MOVED"', 'HOTKEY Enter', 'HOTKEY Ctrl+V',
  'HOTKEY Alt+Left', 'CLICK "B-rename"', 'HOTKEY F2', 'TYPE "B-renamed"', 'HOTKEY Enter',
  'CLICK "C-copy"', 'HOTKEY Ctrl+C', 'CLICK "COPIED"', 'HOTKEY Enter', 'HOTKEY Ctrl+V',
];
const snapshotSlot = { current: null };
const observerCalls = [];
const recheckCalls = [];
const hotkeyDispatches = [];
const hotkeyReceipts = [];
const typeDispatches = [];
const typeReceipts = [];
const setup = {};
const diagnostics = {};
let backend;
let textReader;
let system;
let listWindowsTool;
let switchWindowTool;
let restoreSystem = () => {};
let explorer;
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity = null;
let initialTree = null;
let finalTree = null;
let initialTruth = null;
let vlmConfigured = false;

function fileTruth(path) {
  if (!existsSync(path)) return { exists: false, size: 0, sha256: '', text: '' };
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    exists: true,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    text: bytes.toString('utf8'),
    mtimeMs: stat.mtimeMs,
  };
}

function organizeTruth() {
  const moveSource = fileTruth(moveSourcePath);
  const moveDestination = fileTruth(moveDestPath);
  const renameSource = fileTruth(renameSourcePath);
  const renameDestination = fileTruth(renameDestPath);
  const copySource = fileTruth(copySourcePath);
  const copyDestination = fileTruth(copyDestPath);
  const moveSourceAbsent = moveSource.exists === false;
  const moveDestinationExact = moveDestination.exists === true && moveDestination.size === expectedMoveBytes.length &&
    moveDestination.sha256 === expectedMoveSha256 && moveDestination.text === expectedMoveText;
  const renameSourceAbsent = renameSource.exists === false;
  const renameDestinationExact = renameDestination.exists === true && renameDestination.size === expectedRenameBytes.length &&
    renameDestination.sha256 === expectedRenameSha256 && renameDestination.text === expectedRenameText;
  const copySourceExact = copySource.exists === true && copySource.size === expectedCopyBytes.length &&
    copySource.sha256 === expectedCopySha256 && copySource.text === expectedCopyText;
  const copyDestinationExact = copyDestination.exists === true && copyDestination.size === expectedCopyBytes.length &&
    copyDestination.sha256 === expectedCopySha256 && copyDestination.text === expectedCopyText;
  return {
    moveSource, moveDestination, renameSource, renameDestination, copySource, copyDestination,
    moveSourceAbsent, moveDestinationExact, renameSourceAbsent, renameDestinationExact,
    copySourceExact, copyDestinationExact,
    organized: moveSourceAbsent && moveDestinationExact && renameSourceAbsent && renameDestinationExact &&
      copySourceExact && copyDestinationExact,
  };
}

async function listWindows() {
  const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows failed: ${listed.state_anchor?.error}`);
  return listed.state_anchor?.windows ?? [];
}

async function closeExplorerWindow(windowId) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('Explorer cleanup requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);' -ErrorAction Stop; [DshProbe.User32]::PostMessage([IntPtr]${hwnd},16,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  ({ listWindowsTool } = await import('../dist/tools/listWindows.js'));
  ({ switchWindowTool } = await import('../dist/tools/switchWindow.js'));
  const { buildAllTools } = await import('../dist/tools/index.js');
  const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');
  const { makeDefaultReadWords } = await import('../dist/autonomy/runtime.perceive.js');
  textReader = await import('../dist/textReader.js');
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const originalPressHotkey = system.pressHotkey;
  const originalTypeText = system.typeText;
  system.pressHotkey = async (keys, ...rest) => {
    const startedAt = Date.now();
    hotkeyDispatches.push([...keys]);
    const result = await originalPressHotkey(keys, ...rest);
    hotkeyReceipts.push({ keys: [...keys], startedAt, finishedAt: Date.now() });
    return result;
  };
  system.typeText = async (text, ...rest) => {
    typeDispatches.push(text);
    const receipt = await originalTypeText(text, ...rest);
    typeReceipts.push({ text, receipt });
    return receipt;
  };
  restoreSystem = () => {
    system.pressHotkey = originalPressHotkey;
    system.typeText = originalTypeText;
  };

  await backend.ensureBackend();
  diagnostics.uia_value_verification_available = system.uiaValueVerificationAvailable();
  const before = await listWindows();
  const preexistingExplorer = before.filter(item => typeof item.title === 'string' && item.title.trim() !== '' &&
    !/^Program Manager$/i.test(item.title.trim()) && /explorer/i.test(item.process_name ?? ''));
  if (preexistingExplorer.length !== 0) {
    throw new Error(`probe refuses to run while Explorer file windows already exist: ${JSON.stringify(preexistingExplorer)}`);
  }
  setup.preexisting_explorer_file_windows = preexistingExplorer;

  explorer = childProcess.spawn('explorer.exe', [temp], { stdio: 'ignore', windowsHide: false });
  explorer.unref();
  const readyDeadline = Date.now() + 15_000;
  while (Date.now() < readyDeadline) {
    const windows = await listWindows();
    target = windows.find(item => /explorer/i.test(item.process_name ?? '') &&
      String(item.title ?? '').startsWith(tempToken)) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('unique temporary Explorer window was not enumerated');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.target_title = target.title;
  setup.target_process_path = target.process_path;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  await new Promise(resolve => setTimeout(resolve, 400));
  setup.foreground_after_ready = await system.getForegroundWindowIdentity();

  const uiaStarted = Date.now();
  const uiaDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    if ((initialTree.elements ?? []).some(element => element.role === 'listitem' && /^A-move$/i.test(element.name)) &&
        (initialTree.elements ?? []).some(element => element.role === 'listitem' && /^B-rename$/i.test(element.name)) &&
        (initialTree.elements ?? []).some(element => element.role === 'listitem' && /^C-copy$/i.test(element.name))) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < uiaDeadline);
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.initial_uia_tree = initialTree;
  const frame = await backend.captureCleanPng();
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(frame);
  diagnostics.initial_ocr_words = words.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  initialTruth = organizeTruth();

  const criteriaRecheck = async () => {
    const tree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    const elements = Array.isArray(tree.elements) ? tree.elements : [];
    const selectedNames = elements
      .filter(element => element.role === 'listitem' && element.selected === true && typeof element.name === 'string')
      .map(element => element.name);
    const truth = organizeTruth();
    const focusedElement = await system.getFocusedElementRect();
    const editElements = elements
      .filter(element => element.role === 'edit' && typeof element.name === 'string')
      .map(element => ({ name: element.name, rect: element.rect, selected: element.selected }));
    recheckCalls.push({ observedAt: Date.now(), selectedNames, editElements, focusedElement, ...truth });
    return [
      selectedNames.some(name => /^A-move$/i.test(name)) ? successCriteria[0] : '',
      selectedNames.some(name => /^MOVED$/i.test(name)) ? successCriteria[2] : '',
      selectedNames.some(name => /^B-rename$/i.test(name)) ? successCriteria[6] : '',
      selectedNames.some(name => /^C-copy$/i.test(name)) ? successCriteria[10] : '',
      selectedNames.some(name => /^COPIED$/i.test(name)) ? successCriteria[12] : '',
    ].filter(Boolean).join(' ') || null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound Explorer goal/criteria request' };
    }
    const deadline = Date.now() + 15_000;
    let truth = organizeTruth();
    while (Date.now() < deadline && !truth.organized) {
      await new Promise(resolve => setTimeout(resolve, 50));
      truth = organizeTruth();
    }
    const checkpoints = [
      { index: 0, kind: 'file.move-source-absent', status: truth.moveSourceAbsent ? 'pass' : 'fail', evidence: `moveSource=${JSON.stringify(truth.moveSource)}` },
      { index: 1, kind: 'file.move-destination-exact', status: truth.moveDestinationExact ? 'pass' : 'fail', evidence: `moveDestination=${JSON.stringify(truth.moveDestination)}` },
      { index: 2, kind: 'file.rename-source-absent', status: truth.renameSourceAbsent ? 'pass' : 'fail', evidence: `renameSource=${JSON.stringify(truth.renameSource)}` },
      { index: 3, kind: 'file.rename-destination-exact', status: truth.renameDestinationExact ? 'pass' : 'fail', evidence: `renameDestination=${JSON.stringify(truth.renameDestination)}` },
      { index: 4, kind: 'file.copy-source-exact', status: truth.copySourceExact ? 'pass' : 'fail', evidence: `copySource=${JSON.stringify(truth.copySource)}` },
      { index: 5, kind: 'file.copy-destination-exact', status: truth.copyDestinationExact ? 'pass' : 'fail', evidence: `copyDestination=${JSON.stringify(truth.copyDestination)}` },
    ];
    const passed = checkpoints.filter(checkpoint => checkpoint.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent filesystem organize checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const config = {
    autonomyEnabled: true,
    autonomyMaxSteps: 20,
    autonomyTimeBudgetSec: 120,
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
  const tools = buildAllTools(config, {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 20_000,
    lastSnapshotRef: snapshotSlot,
  });
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 20,
    time_budget_sec: 120,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const organizeDeadline = Date.now() + 15_000;
  let finalTruth = organizeTruth();
  while (Date.now() < organizeDeadline && !finalTruth.organized) {
    await new Promise(resolve => setTimeout(resolve, 50));
    finalTruth = organizeTruth();
  }
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalTree;
  diagnostics.final_directory_entries = readdirSync(temp);
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const clickedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'click')
    .map(step => String(step.label ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const finalState = toolOutput?.state_anchor?.final_state;
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const finalElements = Array.isArray(finalTree?.elements) ? finalTree.elements : [];
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const initialMoveSource = initialTruth.moveSource;
  const initialMoveDestination = initialTruth.moveDestination;
  const initialRenameSource = initialTruth.renameSource;
  const initialRenameDestination = initialTruth.renameDestination;
  const initialCopySource = initialTruth.copySource;
  const initialCopyDestination = initialTruth.copyDestination;
  const checks = {
    no_preexisting_explorer_file_window: setup.preexisting_explorer_file_windows?.length === 0,
    target_enumerated: target !== null,
    target_process_is_explorer: /explorer/i.test(target?.process_name ?? ''),
    switch_handoff_verified: setup.switch_output?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target?.window_id,
    target_foreground_after_ready: setup.foreground_after_ready?.windowId === target?.window_id,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_move_source_present: initialElements.some(element => element.role === 'listitem' && /^A-move$/i.test(element.name)),
    initial_uia_rename_source_present: initialElements.some(element => element.role === 'listitem' && /^B-rename$/i.test(element.name)),
    initial_uia_copy_source_present: initialElements.some(element => element.role === 'listitem' && /^C-copy$/i.test(element.name)),
    initial_uia_move_destination_present: initialElements.some(element => element.role === 'listitem' && /^MOVED$/i.test(element.name)),
    initial_uia_copy_destination_present: initialElements.some(element => element.role === 'listitem' && /^COPIED$/i.test(element.name)),
    initial_move_source_exact: initialMoveSource.exists === true && initialMoveSource.size === expectedMoveBytes.length &&
      initialMoveSource.sha256 === expectedMoveSha256 && initialMoveSource.text === expectedMoveText,
    initial_rename_source_exact: initialRenameSource.exists === true && initialRenameSource.size === expectedRenameBytes.length &&
      initialRenameSource.sha256 === expectedRenameSha256 && initialRenameSource.text === expectedRenameText,
    initial_copy_source_exact: initialCopySource.exists === true && initialCopySource.size === expectedCopyBytes.length &&
      initialCopySource.sha256 === expectedCopySha256 && initialCopySource.text === expectedCopyText,
    initial_move_destination_absent: initialMoveDestination.exists === false,
    initial_rename_destination_absent: initialRenameDestination.exists === false,
    initial_copy_destination_absent: initialCopyDestination.exists === false,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 15 && toolOutput?.state_anchor?.criteria?.total === 15,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 6 && finalState?.partialScore?.total === 6,
    observer_called_once: observerCalls.length === 1,
    criteria_recheck_called: recheckCalls.length > 0,
    policy_clicked_move_source: clickedLabels.includes('AMOVE'),
    policy_hotkey_cut: hotkeyDispatches.some(keys => keys.join('+') === 'ctrl+x'),
    policy_clicked_move_destination: clickedLabels.includes('MOVED'),
    policy_hotkey_back: hotkeyDispatches.some(keys => keys.join('+') === 'alt+left'),
    policy_clicked_rename_source: clickedLabels.includes('BRENAME'),
    policy_hotkey_f2: hotkeyDispatches.some(keys => keys.join('+') === 'f2'),
    policy_typed_new_name: typeDispatches.includes('B-renamed'),
    policy_clicked_copy_source: clickedLabels.includes('CCOPY'),
    policy_hotkey_copy: hotkeyDispatches.some(keys => keys.join('+') === 'ctrl+c'),
    policy_clicked_copy_destination: clickedLabels.includes('COPIED'),
    policy_hotkey_paste_count: hotkeyDispatches.filter(keys => keys.join('+') === 'ctrl+v').length === 2,
    final_move_source_absent: finalTruth.moveSourceAbsent,
    final_move_destination_exact: finalTruth.moveDestinationExact,
    final_rename_source_absent: finalTruth.renameSourceAbsent,
    final_rename_destination_exact: finalTruth.renameDestinationExact,
    final_copy_source_exact: finalTruth.copySourceExact,
    final_copy_destination_exact: finalTruth.copyDestinationExact,
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_destination_context: /COPIED/i.test(finalIdentity?.title ?? '') &&
      finalElements.some(element => element.role === 'listitem' && /^C-copy(?:\.txt)?$/i.test(element.name)),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_scope_complete: finalSnapshot?.notes?.includes('ocr-window-scoped') === true ||
      (finalElements.find(element => element.role === 'window')?.rect?.x === 0 &&
       finalElements.find(element => element.role === 'window')?.rect?.y === 0 &&
       finalElements.find(element => element.role === 'window')?.rect?.width === 1 &&
       finalElements.find(element => element.role === 'window')?.rect?.height === 1),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_snapshot_destination_context: /COPIED/i.test(snapshotText) &&
      snapshotElements.some(element => /^COPIED$/i.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !/Step\s*Code|VMware|Desktop|新建文件夹|回收站/i.test(snapshotText),
    foreground_identity_matched: finalIdentity?.windowId === target?.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real Windows Explorer, exact-window UIA listitem selected state, ordered CLICK/HOTKEY/TYPE criteria, policy-generated multi-file organize and independent filesystem organize truth',
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    checks,
    setup,
    actions,
    hotkey_dispatches: hotkeyDispatches,
    hotkey_receipts: hotkeyReceipts,
    type_dispatches: typeDispatches,
    type_receipts: typeReceipts,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_file_truth: initialTruth,
    final_file_truth: finalTruth,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    diagnostics,
    boundary: {
      temporary_directory_only: true,
      user_windows_targeted: false,
      explorer_process_killed: false,
      production_tool_entry: true,
      exact_window_uia: true,
      uia_listitem_treeitem_selected: true,
      ordered_click_hotkey_type_criteria: true,
      policy_generated_organize: true,
      trusted_final_state_observer: true,
      independent_filesystem_truth: true,
      scripted_organize: false,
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
    scope: 'production buildAllTools/autonomous_run with real Windows Explorer multi-file organize',
    error: error?.stack ?? String(error),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    hotkey_dispatches: hotkeyDispatches,
    hotkey_receipts: hotkeyReceipts,
    type_dispatches: typeDispatches,
    type_receipts: typeReceipts,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  restoreSystem();
  if (target?.window_id && listWindowsTool) {
    try {
      await closeExplorerWindow(target.window_id);
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const windows = await listWindows();
        if (!windows.some(item => item.window_id === target.window_id)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } catch { /* best effort; never kill explorer */ }
  }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (report?.checks) {
    let residualExplorer = [];
    try { residualExplorer = (await listWindows()).filter(item => item.window_id === target?.window_id); } catch { /* best effort */ }
    report.checks.cleanup_no_residual_explorer_window = residualExplorer.length === 0;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = {
    target_window_id: target?.window_id ?? null,
    method: 'PostMessage(WM_CLOSE) on exact probe HWND; explorer.exe is never killed',
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
process.exit(report.status === 'PASS' ? 0 : 1);