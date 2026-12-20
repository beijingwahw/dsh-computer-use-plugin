import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-explorer-column-sort-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-explorer-column-sort-'));
const tempToken = temp.split(/[\\/]/).pop();
const rootName = `SORT-${tempToken}`;
const rootDir = join(temp, rootName);
const files = [
  { name: 'ALPHA.txt', stem: 'ALPHA', text: 'ALPHA-'.padEnd(30, 'A') },
  { name: 'BETA.txt', stem: 'BETA', text: 'BETA-'.padEnd(10, 'B') },
  { name: 'GAMMA.txt', stem: 'GAMMA', text: 'GAMMA-'.padEnd(20, 'G') },
];
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(rootDir, { recursive: true });
mkdirSync(mmapDir, { recursive: true });
for (const file of files) writeFileSync(join(rootDir, file.name), file.text, 'utf8');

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

function filesTruth() {
  return files.map(file => {
    const path = join(rootDir, file.name);
    const bytes = readFileSync(path);
    const stat = statSync(path);
    return { name: file.name, text: bytes.toString('utf8'), size: bytes.length, mtimeMs: stat.mtimeMs };
  });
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
let initialFilesTruth = null;
let finalFilesTruth = null;
const setup = {};
const diagnostics = {};
const clickOutputs = [];
const observations = [];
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

async function observeOrder(label) {
  const tree = await getTree();
  const elements = Array.isArray(tree.elements) ? tree.elements : [];
  const items = elements.filter(element => element.role === 'listitem').map(element => ({
    name: element.name,
    selected: element.selected === true,
  }));
  const headers = elements.filter(element => element.role === 'header' || element.role === 'splitbutton')
    .map(element => ({ role: element.role, name: element.name, rect: element.rect }));
  const identity = await system.getForegroundWindowIdentity();
  const observation = {
    label,
    items,
    order: items.map(item => String(item.name).toUpperCase()),
    headers,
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
  for (const name of ['list_windows', 'switch_window', 'click_mouse']) {
    if (!tools.some(tool => tool.name === name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const callTool = async (name, args = {}) => {
    const output = parseToolOutput(await tools.find(tool => tool.name === name).execute(args, undefined));
    if (name === 'click_mouse') clickOutputs.push({ args, output });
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
  setup.expected_name_asc = ['ALPHA', 'BETA', 'GAMMA'];
  setup.expected_name_desc = ['GAMMA', 'BETA', 'ALPHA'];
  setup.expected_size_asc = ['BETA', 'GAMMA', 'ALPHA'];
  setup.expected_size_desc = ['ALPHA', 'GAMMA', 'BETA'];

  explorer = childProcess.spawn('explorer.exe', [rootDir], { stdio: 'ignore', windowsHide: false });
  explorer.unref();
  await waitFor(async () => {
    const windows = await listWindows();
    target = windows.find(item => /explorer/i.test(item.process_name ?? '') && String(item.title ?? '').startsWith(rootName)) ?? null;
    return target !== null;
  }, 20_000, 'temporary SORT Explorer window');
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
  await waitFor(async () => {
    const observation = await observeOrder('initial');
    return JSON.stringify(observation.order) === JSON.stringify(setup.expected_name_asc);
  }, 10_000, 'initial name-ascending order');
  const initial = await observeOrder('initial');
  initialFilesTruth = filesTruth();
  const nameHeader = initial.headers.find(header => header.role === 'splitbutton' && header.name === '名称');
  const sizeHeader = initial.headers.find(header => header.role === 'splitbutton' && header.name === '大小');
  if (!nameHeader?.rect || !sizeHeader?.rect) throw new Error('production UIA did not expose unique Name and Size column headers');
  const clickHeader = async (header, phase) => callTool('click_mouse', {
    x: header.rect.x + header.rect.width / 2,
    y: header.rect.y + header.rect.height / 2,
    target_description: `${header.name}列头`,
  }).then(output => {
    clickOutputs.push({ phase, output });
    return output;
  });

  const nameDescClick = await clickHeader(nameHeader, 'name-desc');
  await waitFor(async () => JSON.stringify((await observeOrder('name-desc')).order) === JSON.stringify(setup.expected_name_desc), 10_000, 'name descending order');
  const nameDesc = await observeOrder('name-desc');
  const nameAscClick = await clickHeader(nameHeader, 'name-asc');
  await waitFor(async () => JSON.stringify((await observeOrder('name-asc')).order) === JSON.stringify(setup.expected_name_asc), 10_000, 'name ascending order');
  const nameAsc = await observeOrder('name-asc');

  const sizeDescClick = await clickHeader(sizeHeader, 'size-desc');
  await waitFor(async () => JSON.stringify((await observeOrder('size-desc')).order) === JSON.stringify(setup.expected_size_desc), 10_000, 'size descending order');
  const sizeDesc = await observeOrder('size-desc');
  const sizeAscClick = await clickHeader(sizeHeader, 'size-asc');
  await waitFor(async () => JSON.stringify((await observeOrder('size-asc')).order) === JSON.stringify(setup.expected_size_asc), 10_000, 'size ascending order');
  const sizeAsc = await observeOrder('size-asc');

  finalFilesTruth = filesTruth();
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
    initial_name_asc: JSON.stringify(initial.order) === JSON.stringify(setup.expected_name_asc),
    initial_uia_fault_free: initial.fault === null,
    name_header_present: Boolean(nameHeader),
    size_header_present: Boolean(sizeHeader),
    name_desc_click_success: nameDescClick.status === 'SUCCESS',
    name_desc_order: JSON.stringify(nameDesc.order) === JSON.stringify(setup.expected_name_desc),
    name_asc_click_success: nameAscClick.status === 'SUCCESS',
    name_asc_order: JSON.stringify(nameAsc.order) === JSON.stringify(setup.expected_name_asc),
    size_asc_click_success: sizeAscClick.status === 'SUCCESS',
    size_asc_order: JSON.stringify(sizeAsc.order) === JSON.stringify(setup.expected_size_asc),
    size_desc_click_success: sizeDescClick.status === 'SUCCESS',
    size_desc_order: JSON.stringify(sizeDesc.order) === JSON.stringify(setup.expected_size_desc),
    stable_window_identity: [initial, nameDesc, nameAsc, sizeAsc, sizeDesc].every(item => item.foregroundWindowId === target.window_id),
    final_uia_fault_free: finalTree?.fault === null,
    files_unchanged: JSON.stringify(finalFilesTruth) === JSON.stringify(initialFilesTruth),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production list_windows/switch_window/click_mouse with real isolated Windows Explorer Name and Size column sorting in both directions, UIA-derived header geometry, exact listitem order proof, stable HWND, and unchanged file truth',
    checks,
    setup,
    click_outputs: clickOutputs,
    observations,
    initial_files: initialFilesTruth,
    final_files: finalFilesTruth,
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
      production_column_sort: true,
      uia_grounded_header_geometry: true,
      independent_uia_item_order: true,
      independent_file_state: true,
      scripted_sort: false,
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
    scope: 'production Explorer column sorting with independent UIA/file truth',
    error: error?.stack ?? String(error),
    setup,
    click_outputs: clickOutputs,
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
