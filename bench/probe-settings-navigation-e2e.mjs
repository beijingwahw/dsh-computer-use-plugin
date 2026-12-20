import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-settings-navigation-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-settings-nav-'));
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

const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 8,
  autonomyTimeBudgetSec: 60,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
  enableOcr: true,
  ocrLang: 'chi_sim+eng',
  autonomyUiaPerception: true,
  autonomyW1Exec: true,
  autonomyW1FrameGate: true,
  actionSettleMs: 50,
  verifyActions: false,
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

let backend;
let textReader;
let tools;
let launcher;
let target = null;
let report;
let cleanup = null;
let finalTree = null;
let finalIdentity = null;
let vlmConfigured = false;
const setup = {};
const diagnostics = {};
const toolOutputs = {};
const observations = [];
const checks = {};
const outDir = dirname(OUT);
const capturePrefix = basename(OUT, '.json');
mkdirSync(outDir, { recursive: true });

function parseToolOutput(value) {
  return JSON.parse(String(value));
}

function compactText(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, '') : '';
}

function isSettingsWindow(item) {
  return /SystemSettings|设置|Settings/i.test([item?.title, item?.process_name, item?.process_path].join(' '));
}

async function listWindows() {
  const output = parseToolOutput(await tools.find(tool => tool.name === 'list_windows').execute({}, undefined));
  if (output.status !== 'SUCCESS') throw new Error(`list_windows failed: ${output.state_anchor?.error}`);
  return output.state_anchor?.windows ?? [];
}

async function callTool(name, args = {}) {
  const tool = tools.find(item => item.name === name);
  if (!tool) throw new Error(`production tool is not mounted: ${name}`);
  const output = parseToolOutput(await tool.execute(args, undefined));
  toolOutputs[name] = output;
  return output;
}

async function readScreen(label) {
  const output = await callTool('read_text', {});
  const text = output?.state_anchor?.text ?? '';
  const observation = {
    label,
    status: output?.status ?? null,
    textFound: output?.state_anchor?.text_found === true,
    charCount: output?.state_anchor?.char_count ?? text.length,
    text,
    compact: compactText(text),
  };
  observations.push(observation);
  return observation;
}

async function getTree() {
  return backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
}

async function capture(label) {
  const frame = await backend.captureProcessed({ format: 'png', wantHashes: true });
  if (!frame.buffer) throw new Error(`${label} capture returned no image`);
  const path = join(outDir, `${capturePrefix}-${label}.png`);
  writeFileSync(path, frame.buffer);
  return { path, width: frame.width, height: frame.height, dhash: frame.dhash ?? null };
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

async function closeSettingsWindow(windowId) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('Settings cleanup requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);' -ErrorAction Stop; [DshProbe.User32]::PostMessage([IntPtr]${hwnd},16,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
}

const clickOutputs = [];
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
  const { system } = modules[1];
  const { buildAllTools } = modules[2];
  const { isGlmConfigured, resetGlmClient } = modules[3];
  textReader = modules[4];
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  checks.vlm_unconfigured = vlmConfigured === false;
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');
  await backend.ensureBackend();
  tools = buildAllTools(config);
  for (const name of ['list_windows', 'switch_window', 'click_mouse', 'read_text']) {
    if (!tools.some(tool => tool.name === name)) throw new Error(`production tool is not assembled: ${name}`);
  }

  const before = await listWindows();
  const preexistingSettings = before.filter(isSettingsWindow);
  checks.no_preexisting_settings = preexistingSettings.length === 0;
  setup.preexisting_settings = preexistingSettings;
  if (preexistingSettings.length !== 0) {
    throw new Error(`probe refuses to run while Settings windows already exist: ${JSON.stringify(preexistingSettings)}`);
  }

  launcher = childProcess.spawn('explorer.exe', ['ms-settings:'], { stdio: 'ignore', windowsHide: false });
  launcher.unref();
  checks.launcher_started = Number.isInteger(launcher.pid) && launcher.pid > 0;
  target = await waitFor(async () => {
    const windows = await listWindows();
    return windows.find(isSettingsWindow) ?? null;
  }, 20_000, 'Settings window');
  checks.target_window_found = target?.window_id?.startsWith('win32:') === true;
  checks.target_title_settings = target?.title === '设置';
  setup.launcher_pid = launcher.pid;
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.target_title = target.title;
  setup.target_process_name = target.process_name;
  setup.target_process_path = target.process_path;

  const switched = await callTool('switch_window', { windowId: target.window_id });
  checks.switch_window_verified = switched.status === 'SUCCESS'
    && switched.state_anchor?.focus_handoff?.verified === true
    && switched.state_anchor?.focus_handoff?.foreground_window_id === target.window_id;
  if (!checks.switch_window_verified) throw new Error(`production switch_window did not verify exact foreground handoff: ${JSON.stringify(switched)}`);

  const initial = await waitFor(async () => {
    const observation = await readScreen('initial-home');
    return observation.compact.includes('主页') && observation.compact.includes('蓝牙和其他设备') ? observation : null;
  }, 10_000, 'Settings home text');
  checks.initial_home_text = true;
  const initialTree = await getTree();
  checks.initial_uia_titlebar = initialTree.fault === null
    && (initialTree.elements ?? []).some(element => element.role === 'window' && element.name === '设置');
  diagnostics.initial_tree = initialTree;
  diagnostics.initial_capture = await capture('initial-home');

  const bluetoothClick = await callTool('click_mouse', {
    x: 0.075, y: 0.24, target_description: '蓝牙和其他设备',
  });
  clickOutputs.push({ phase: 'bluetooth', description: '蓝牙和其他设备', output: bluetoothClick });
  checks.bluetooth_click_success = bluetoothClick.status === 'SUCCESS';
  if (!checks.bluetooth_click_success) throw new Error(`Bluetooth navigation click failed: ${JSON.stringify(bluetoothClick)}`);
  const bluetooth = await waitFor(async () => {
    const observation = await readScreen('bluetooth-page');
    return observation.compact.includes('蓝牙和其他设备') && observation.compact.includes('添加设备') ? observation : null;
  }, 10_000, 'Bluetooth page text');
  checks.bluetooth_page_text = true;
  diagnostics.bluetooth_capture = await capture('bluetooth-page');

  const systemClick = await callTool('click_mouse', {
    x: 0.075, y: 0.20, target_description: '系统',
  });
  clickOutputs.push({ phase: 'system', description: '系统', output: systemClick });
  checks.system_click_success = systemClick.status === 'SUCCESS';
  if (!checks.system_click_success) throw new Error(`System navigation click failed: ${JSON.stringify(systemClick)}`);
  const systemPage = await waitFor(async () => {
    const observation = await readScreen('system-page');
    return observation.compact.includes('显示器') && observation.compact.includes('电源和电池') ? observation : null;
  }, 10_000, 'System page text');
  checks.system_page_text = true;
  diagnostics.system_capture = await capture('system-page');

  finalIdentity = await system.getForegroundWindowIdentity();
  checks.foreground_identity_matched = finalIdentity?.windowId === target.window_id && finalIdentity?.title === '设置';
  finalTree = await getTree();
  checks.final_uia_fault_free = finalTree.fault === null
    && (finalTree.elements ?? []).some(element => element.role === 'window' && element.name === '设置');
  diagnostics.final_tree = finalTree;
  diagnostics.final_capture = await capture('final-system');
  checks.final_screenshot_captured = diagnostics.final_capture?.width > 0 && diagnostics.final_capture?.height > 0;
  checks.only_navigation_clicks = clickOutputs.length === 2
    && clickOutputs.every(item => ['蓝牙和其他设备', '系统'].includes(item.description));
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    checks,
    setup,
    observations,
    clickOutputs,
    diagnostics,
    toolOutputs,
    boundaries: {
      realWindowsSettings: true,
      readOnlyNavigation: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    error: error instanceof Error ? error.message : String(error),
    checks,
    setup,
    observations,
    clickOutputs,
    diagnostics,
    toolOutputs,
    boundaries: {
      realWindowsSettings: true,
      readOnlyNavigation: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  process.exitCode = 1;
} finally {
  cleanup = { method: 'PostMessage(WM_CLOSE) on exact probe HWND; never kill ApplicationFrameHost/SystemSettings', closed: false, residual: [] };
  if (target?.window_id) {
    try {
      await closeSettingsWindow(target.window_id);
      cleanup.closed = true;
      await waitFor(async () => !(await listWindows()).some(item => item.window_id === target.window_id), 5_000, 'Settings window close');
    } catch (error) {
      cleanup.close_error = error instanceof Error ? error.message : String(error);
    }
    try {
      cleanup.residual = (await listWindows()).filter(isSettingsWindow);
    } catch (error) {
      cleanup.residual_error = error instanceof Error ? error.message : String(error);
    }
  }
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;
  checks.cleanup_settings_residual_zero = cleanup.closed === true && cleanup.residual.length === 0;
  if (report) {
    report.cleanup = cleanup;
    report.remote_fetch_attempts = remoteFetchAttempts;
    report.status = report.status === 'FAIL' || Object.values(checks).some(value => value !== true) ? 'FAIL' : 'PASS';
    writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  }
  globalThis.fetch = originalFetch;
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { rmSync(temp, { recursive: true, force: true }); } catch { /* best effort */ }
  if (report?.status !== 'PASS') process.exitCode = 1;
}
