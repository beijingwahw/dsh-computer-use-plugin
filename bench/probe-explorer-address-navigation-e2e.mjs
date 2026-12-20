import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-explorer-address-navigation-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-explorer-address-nav-'));
const tempToken = temp.split(/[\\/]/).pop();
const alphaName = `ALPHA-${tempToken}`;
const betaName = `BETA-${tempToken}`;
const alphaDir = join(temp, alphaName);
const betaDir = join(temp, betaName);
const alphaMarker = join(alphaDir, 'ALPHA-MARKER');
const betaMarker = join(betaDir, 'BETA-MARKER');
const alphaText = 'EXPLORER ALPHA MARKER\n';
const betaText = 'EXPLORER BETA MARKER\n';
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(alphaDir, { recursive: true });
mkdirSync(betaDir, { recursive: true });
mkdirSync(mmapDir, { recursive: true });
writeFileSync(alphaMarker, alphaText, 'utf8');
writeFileSync(betaMarker, betaText, 'utf8');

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

function fileTruth(path, expected) {
  if (!existsSync(path)) return { exists: false, exact: false };
  const bytes = readFileSync(path);
  const stat = statSync(path);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const expectedSha256 = createHash('sha256').update(Buffer.from(expected, 'utf8')).digest('hex');
  return {
    exists: true,
    size: bytes.length,
    sha256,
    text: bytes.toString('utf8'),
    mtimeMs: stat.mtimeMs,
    exact: bytes.length === Buffer.byteLength(expected, 'utf8') && sha256 === expectedSha256 && bytes.toString('utf8') === expected,
  };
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
let initialAlphaTruth = null;
let initialBetaTruth = null;
let finalAlphaTruth = null;
let finalBetaTruth = null;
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

async function observeFolder(label, expectedName, expectedMarker) {
  const tree = await getTree();
  const elements = Array.isArray(tree.elements) ? tree.elements : [];
  const window = elements.find(element => element.role === 'window');
  const listItems = elements.filter(element => element.role === 'listitem').map(element => element.name);
  const identity = await system.getForegroundWindowIdentity();
  const observation = {
    label,
    windowName: window?.name ?? null,
    windowRect: window?.rect ?? null,
    listItems,
    expectedName,
    expectedMarker,
    markerPresent: listItems.some(name => String(name).toLowerCase() === expectedMarker.toLowerCase()),
    namePresentInWindow: String(identity?.title ?? '').includes(expectedName),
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
  setup.alpha_dir = alphaDir;
  setup.beta_dir = betaDir;
  setup.alpha_name = alphaName;
  setup.beta_name = betaName;

  explorer = childProcess.spawn('explorer.exe', [alphaDir], { stdio: 'ignore', windowsHide: false });
  explorer.unref();
  await waitFor(async () => {
    const windows = await listWindows();
    target = windows.find(item => /explorer/i.test(item.process_name ?? '') && String(item.title ?? '').startsWith(alphaName)) ?? null;
    return target !== null;
  }, 20_000, 'temporary ALPHA Explorer window');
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
  await waitFor(async () => (await observeFolder('initial-alpha', alphaName, 'ALPHA-MARKER')).markerPresent, 10_000, 'initial ALPHA marker');
  const initialAlpha = await observeFolder('initial-alpha', alphaName, 'ALPHA-MARKER');
  initialAlphaTruth = fileTruth(alphaMarker, alphaText);
  initialBetaTruth = fileTruth(betaMarker, betaText);

  const focusAddress = await callTool('press_hotkey', { keys: ['ctrl', 'l'] });
  const typeBetaPath = await callTool('type_text', { text: betaDir, clearFirst: true });
  const navigateBeta = await callTool('press_hotkey', { keys: ['enter'] });
  await waitFor(async () => (await observeFolder('navigate-beta', betaName, 'BETA-MARKER')).markerPresent, 10_000, 'BETA marker after address navigation');
  const afterBeta = await observeFolder('navigate-beta', betaName, 'BETA-MARKER');

  const backAlpha = await callTool('press_hotkey', { keys: ['alt', 'left'] });
  await waitFor(async () => (await observeFolder('back-alpha', alphaName, 'ALPHA-MARKER')).markerPresent, 10_000, 'ALPHA marker after back');
  const afterBack = await observeFolder('back-alpha', alphaName, 'ALPHA-MARKER');

  const forwardBeta = await callTool('press_hotkey', { keys: ['alt', 'right'] });
  await waitFor(async () => (await observeFolder('forward-beta', betaName, 'BETA-MARKER')).markerPresent, 10_000, 'BETA marker after forward');
  const afterForward = await observeFolder('forward-beta', betaName, 'BETA-MARKER');

  const refreshBeta = await callTool('press_hotkey', { keys: ['f5'] });
  await waitFor(async () => (await observeFolder('refresh-beta', betaName, 'BETA-MARKER')).markerPresent, 10_000, 'BETA marker after refresh');
  const afterRefresh = await observeFolder('refresh-beta', betaName, 'BETA-MARKER');

  finalAlphaTruth = fileTruth(alphaMarker, alphaText);
  finalBetaTruth = fileTruth(betaMarker, betaText);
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
    initial_alpha_marker: initialAlpha.markerPresent && initialAlpha.namePresentInWindow,
    initial_alpha_uia_fault_free: initialAlpha.fault === null,
    address_focus_success: focusAddress.status === 'SUCCESS',
    beta_path_type_success: typeBetaPath.status === 'SUCCESS',
    beta_path_uia_value_matched: typeBetaPath.state_anchor?.uia_value_match?.matched === true,
    navigate_beta_success: navigateBeta.status === 'SUCCESS',
    beta_marker_after_navigation: afterBeta.markerPresent && afterBeta.namePresentInWindow,
    back_success: backAlpha.status === 'SUCCESS',
    alpha_marker_after_back: afterBack.markerPresent && afterBack.namePresentInWindow,
    forward_success: forwardBeta.status === 'SUCCESS',
    beta_marker_after_forward: afterForward.markerPresent && afterForward.namePresentInWindow,
    refresh_success: refreshBeta.status === 'SUCCESS',
    beta_marker_after_refresh: afterRefresh.markerPresent && afterRefresh.namePresentInWindow,
    stable_window_identity: [initialAlpha, afterBeta, afterBack, afterForward, afterRefresh]
      .every(item => item.foregroundWindowId === target.window_id),
    final_uia_fault_free: finalTree?.fault === null,
    final_beta_marker: (finalTree?.elements ?? []).some(element => element.role === 'listitem' && element.name === 'BETA-MARKER'),
    alpha_file_unchanged: initialAlphaTruth?.exact === true && finalAlphaTruth?.exact === true
      && finalAlphaTruth?.mtimeMs === initialAlphaTruth?.mtimeMs,
    beta_file_unchanged: initialBetaTruth?.exact === true && finalBetaTruth?.exact === true
      && finalBetaTruth?.mtimeMs === initialBetaTruth?.mtimeMs,
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production list_windows/switch_window/press_hotkey/type_text with real isolated Windows Explorer address-bar navigation, back/forward/refresh, exact-window UIA folder marker proof, and unchanged marker-file truth',
    checks,
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    observations,
    initial_alpha_file: initialAlphaTruth,
    initial_beta_file: initialBetaTruth,
    final_alpha_file: finalAlphaTruth,
    final_beta_file: finalBetaTruth,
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
      production_address_navigation: true,
      production_back_forward_refresh: true,
      independent_uia_folder_markers: true,
      independent_file_state: true,
      scripted_navigation_or_refresh: false,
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
    scope: 'production Explorer address navigation with independent UIA/file truth',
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
