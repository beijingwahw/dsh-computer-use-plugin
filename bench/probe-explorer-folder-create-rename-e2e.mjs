import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-explorer-folder-create-rename-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-explorer-folder-create-'));
const tempToken = temp.split(/[\\/]/).pop();
const rootName = `ROOT-${tempToken}`;
const rootDir = join(temp, rootName);
const createdName = `C-${process.pid}-${tempToken.slice(-4)}`;
const renamedName = `R-${process.pid}-${tempToken.slice(-4)}`;
const createdPath = join(rootDir, createdName);
const renamedPath = join(rootDir, renamedName);
const markerPath = join(rootDir, 'KEEP-MARKER.txt');
const markerText = 'EXPLORER FOLDER PROOF\n';
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(rootDir, { recursive: true });
mkdirSync(mmapDir, { recursive: true });
writeFileSync(markerPath, markerText, 'utf8');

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

function directoryTruth(path) {
  if (!existsSync(path)) return { exists: false, isDirectory: false };
  const stat = statSync(path);
  return { exists: true, isDirectory: stat.isDirectory(), mtimeMs: stat.mtimeMs };
}

function markerTruth() {
  const bytes = readFileSync(markerPath);
  const stat = statSync(markerPath);
  return { text: bytes.toString('utf8'), size: bytes.length, mtimeMs: stat.mtimeMs };
}

let backend;
let textReader;
let system;
let tools;
let explorer;
let target = null;
let report;
let cleanup = null;
let residualWindow = false;
let vlmConfigured = false;
let finalTree = null;
let finalIdentity = null;
let initialMarkerTruth = null;
let finalMarkerTruth = null;
const setup = {};
const diagnostics = {};
const hotkeyOutputs = [];
const typeOutputs = [];
const observations = [];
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

function parseToolOutput(value) {
  return JSON.parse(String(value));
}

async function listWindows() {
  const output = parseToolOutput(await tools.find(tool => tool.name === 'list_windows').execute({}, undefined));
  if (output.status !== 'SUCCESS') throw new Error(`list_windows failed: ${output.state_anchor?.error}`);
  return output.state_anchor?.windows ?? [];
}

async function getTree() {
  return backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function observeFolder(label, expectedItem) {
  const tree = await getTree();
  const elements = Array.isArray(tree.elements) ? tree.elements : [];
  const items = elements.filter(element => element.role === 'listitem').map(element => ({
    name: element.name,
    selected: element.selected === true,
  }));
  const identity = await system.getForegroundWindowIdentity();
  const observation = {
    label,
    items,
    expectedItem,
    expectedPresent: items.some(item => String(item.name).toLowerCase() === expectedItem.toLowerCase()),
    expectedSelected: items.some(item => String(item.name).toLowerCase() === expectedItem.toLowerCase() && item.selected),
    foregroundTitle: identity?.title ?? null,
    foregroundWindowId: identity?.windowId ?? null,
    fault: tree.fault,
  };
  observations.push(observation);
  return observation;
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
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/textReader.js'),
  ]);
  backend = modules[0];
  ({ system } = modules[1]);
  const { buildAllTools } = modules[2];
  const { isGlmConfigured, resetGlmClient } = modules[3];
  textReader = modules[4];
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');
  await backend.ensureBackend();
  tools = buildAllTools(config, { targetWindowId: '' });
  for (const name of ['list_windows', 'switch_window', 'press_hotkey', 'type_text']) {
    if (!tools.some(tool => tool.name === name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const callTool = async (name, args = {}) => {
    const output = parseToolOutput(await tools.find(tool => tool.name === name).execute(args, undefined));
    if (name === 'press_hotkey') hotkeyOutputs.push({ args, output });
    if (name === 'type_text') typeOutputs.push({ args, output });
    return output;
  };

  const before = await listWindows();
  const preexistingExplorer = before.filter(item => typeof item.title === 'string' && item.title.trim() !== '' &&
    !/^Program Manager$/i.test(item.title.trim()) && /explorer/i.test(item.process_name ?? ''));
  if (preexistingExplorer.length !== 0) {
    throw new Error(`probe refuses to run while Explorer file windows already exist: ${JSON.stringify(preexistingExplorer)}`);
  }
  setup.preexisting_explorer_file_windows = preexistingExplorer;
  setup.root_dir = rootDir;
  setup.root_name = rootName;
  setup.created_name = createdName;
  setup.renamed_name = renamedName;
  setup.created_path = createdPath;
  setup.renamed_path = renamedPath;

  explorer = childProcess.spawn('explorer.exe', [rootDir], { stdio: 'ignore', windowsHide: false });
  explorer.unref();
  await waitFor(async () => {
    const windows = await listWindows();
    target = windows.find(item => /explorer/i.test(item.process_name ?? '') && String(item.title ?? '').startsWith(rootName)) ?? null;
    return target !== null;
  }, 20_000, 'temporary ROOT Explorer window');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.target_title = target.title;
  setup.target_process_path = target.process_path;

  const windowSwitch = await callTool('switch_window', { windowId: target.window_id });
  diagnostics.window_switch = windowSwitch;
  if (windowSwitch.status !== 'SUCCESS' || windowSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify foreground handoff: ${JSON.stringify(windowSwitch)}`);
  }
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  await waitFor(async () => (await observeFolder('initial-root', 'KEEP-MARKER')).expectedPresent, 10_000, 'initial marker item');
  const initial = await observeFolder('initial-root', 'KEEP-MARKER');
  initialMarkerTruth = markerTruth();

  const createFolder = await callTool('press_hotkey', { keys: ['ctrl', 'shift', 'n'] });
  const typeCreatedName = await callTool('type_text', { text: createdName, clearFirst: true });
  const commitCreate = await callTool('press_hotkey', { keys: ['enter'] });
  await waitFor(() => directoryTruth(createdPath).isDirectory, 10_000, 'created directory');
  await waitFor(async () => (await observeFolder('created', createdName)).expectedPresent, 10_000, 'created UIA item');
  const afterCreate = await observeFolder('created', createdName);
  const createdTruth = directoryTruth(createdPath);

  const startRename = await callTool('press_hotkey', { keys: ['f2'] });
  const typeRenamedName = await callTool('type_text', { text: renamedName, clearFirst: true });
  const commitRename = await callTool('press_hotkey', { keys: ['enter'] });
  await waitFor(() => !existsSync(createdPath) && directoryTruth(renamedPath).isDirectory, 10_000, 'renamed directory');
  await waitFor(async () => {
    const observation = await observeFolder('renamed', renamedName);
    return observation.expectedPresent && !observation.items.some(item => String(item.name).toLowerCase() === createdName.toLowerCase());
  }, 10_000, 'renamed UIA item');
  const afterRename = await observeFolder('renamed', renamedName);
  const renamedTruth = directoryTruth(renamedPath);
  const oldCreatedTruth = directoryTruth(createdPath);

  finalMarkerTruth = markerTruth();
  finalTree = await getTree();
  finalIdentity = await system.getForegroundWindowIdentity();
  diagnostics.final_uia_tree = finalTree;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const checks = {
    no_preexisting_explorer_file_windows: preexistingExplorer.length === 0,
    target_enumerated: target !== null,
    window_switch_verified: windowSwitch.status === 'SUCCESS' && windowSwitch.state_anchor?.focus_handoff?.verified === true,
    initial_marker_present: initial.expectedPresent,
    initial_uia_fault_free: initial.fault === null,
    create_folder_success: createFolder.status === 'SUCCESS',
    created_name_type_success: typeCreatedName.status === 'SUCCESS',
    created_name_uia_value_matched: typeCreatedName.state_anchor?.uia_value_match?.matched === true,
    commit_create_success: commitCreate.status === 'SUCCESS',
    created_directory_exists: createdTruth.isDirectory,
    created_uia_item_present: afterCreate.expectedPresent,
    rename_start_success: startRename.status === 'SUCCESS',
    renamed_name_type_success: typeRenamedName.status === 'SUCCESS',
    renamed_name_uia_value_matched: typeRenamedName.state_anchor?.uia_value_match?.matched === true,
    commit_rename_success: commitRename.status === 'SUCCESS',
    old_directory_absent: oldCreatedTruth.exists === false,
    renamed_directory_exists: renamedTruth.isDirectory,
    renamed_uia_item_present: afterRename.expectedPresent,
    renamed_uia_item_selected: afterRename.expectedSelected,
    old_uia_item_absent: !afterRename.items.some(item => String(item.name).toLowerCase() === createdName.toLowerCase()),
    stable_window_identity: [initial, afterCreate, afterRename].every(item => item.foregroundWindowId === target.window_id),
    final_uia_fault_free: finalTree?.fault === null,
    final_renamed_item: (finalTree?.elements ?? []).some(element => element.role === 'listitem' && element.name === renamedName),
    marker_file_unchanged: initialMarkerTruth?.text === markerText && finalMarkerTruth?.text === markerText
      && finalMarkerTruth?.size === initialMarkerTruth?.size && finalMarkerTruth?.mtimeMs === initialMarkerTruth?.mtimeMs,
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production list_windows/switch_window/press_hotkey/type_text with real isolated Windows Explorer folder creation and rename, exact filesystem directory proof, exact-window UIA item/selection proof, and unchanged marker-file truth',
    checks,
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    observations,
    created_directory: createdTruth,
    old_created_directory: oldCreatedTruth,
    renamed_directory: renamedTruth,
    initial_marker_file: initialMarkerTruth,
    final_marker_file: finalMarkerTruth,
    final_uia_tree: finalTree,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      temporary_explorer_window_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      production_folder_create: true,
      production_folder_rename: true,
      independent_filesystem_directories: true,
      independent_uia_items: true,
      scripted_create_or_rename: false,
      explorer_process_killed: false,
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
    scope: 'production Explorer folder create/rename with independent filesystem/UIA truth',
    error: error?.stack ?? String(error),
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    observations,
    final_uia_tree: finalTree,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  if (target) {
    try {
      await closeExplorerWindow(target.window_id);
      cleanup = { window_id: target.window_id, wm_close_sent: true };
    } catch (error) {
      cleanup = { window_id: target.window_id, wm_close_sent: false, error: String(error) };
    }
    residualWindow = await waitFor(async () => {
      const windows = await listWindows().catch(() => []);
      return !windows.some(item => item.window_id === target.window_id);
    }, 5_000, 'Explorer probe window close').then(() => false).catch(() => true);
  }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.cleanup_window_closed = residualWindow === false;
    report.checks.cleanup_exact_hwnd_only = cleanup?.wm_close_sent === true;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = cleanup;
  report.residual_window = residualWindow;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
