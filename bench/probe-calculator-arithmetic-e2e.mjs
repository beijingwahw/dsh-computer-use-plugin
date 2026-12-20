import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-calculator-arithmetic-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-calculator-arith-'));
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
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
  enableEnvironmentShaper: true,
  autonomyEnabled: true,
  autonomyMaxSteps: 12,
  autonomyTimeBudgetSec: 60,
  autonomyAllowTiers: 'benign',
  autonomyVlmWhenUncertain: false,
  autonomyForbiddenKeywords: '',
  enableOcr: true,
  ocrLang: 'eng',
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
let tools;
let shaper;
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
const clickOutputs = [];
const checks = {};
const outDir = dirname(OUT);
const capturePrefix = basename(OUT, '.json');
mkdirSync(outDir, { recursive: true });

function parseToolOutput(value) {
  return JSON.parse(String(value));
}

function isCalculatorWindow(item) {
  return /计算器|Calculator/i.test([item?.title, item?.process_name, item?.process_path].join(' '));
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

async function listCalculatorProcesses() {
  const script = "Get-Process | Where-Object { $_.ProcessName -in @('CalculatorApp','Calculator','calc') } | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress";
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') return [];
  const parsed = JSON.parse(stdout);
  const rows = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  return rows.map(row => ({ pid: Number(row.Id), process: String(row.ProcessName ?? ''), title: String(row.MainWindowTitle ?? '') }));
}

async function getTree() {
  return backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
}

async function waitForTree(timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const tree = await getTree();
      if (tree.fault === null && (tree.elements ?? []).some(element => element.role === 'window' && element.name === '计算器')) {
        return tree;
      }
    } catch { /* UIA busy ⇒ retry */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function readDisplay(label) {
  const tree = await waitForTree(10_000, `${label} UIA tree`);
  const display = (tree.elements ?? []).find(element => element.role === 'text' && /^显示为/.test(element.name ?? ''));
  const observation = { label, display: display?.name ?? null, fault: tree.fault };
  observations.push(observation);
  return observation;
}

async function waitForDisplay(expected, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const observation = await readDisplay(label);
    if (observation.display === `显示为 ${expected}`) return observation;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`timed out waiting for Calculator display ${expected}`);
}

async function clickButton(name) {
  const tree = await waitForTree(10_000, `button ${name} UIA tree`);
  const element = (tree.elements ?? []).find(item => item.role === 'button' && item.name === name);
  if (!element) throw new Error(`Calculator button not found: ${name}`);
  const x = element.rect.x + element.rect.width / 2;
  const y = element.rect.y + element.rect.height / 2;
  const output = await callTool('click_mouse', { x, y, target_description: name });
  clickOutputs.push({ button: name, x, y, output });
  if (output.status !== 'SUCCESS') throw new Error(`Calculator click failed for ${name}: ${JSON.stringify(output)}`);
  return output;
}

async function capture(label) {
  const frame = await backend.captureProcessed({ format: 'png', wantHashes: true });
  if (!frame.buffer) throw new Error(`${label} capture returned no image`);
  const path = join(outDir, `${capturePrefix}-${label}.png`);
  writeFileSync(path, frame.buffer);
  return { path, width: frame.width, height: frame.height, dhash: frame.dhash ?? null };
}

async function closeCalculatorWindow(windowId) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('Calculator cleanup requires a canonical win32 window id');
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);' -ErrorAction Stop; [DshProbe.User32]::PostMessage([IntPtr]${match[1]},16,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const preexistingProcesses = await listCalculatorProcesses();
  checks.no_preexisting_calculator_processes = preexistingProcesses.length === 0;
  setup.preexisting_calculator_processes = preexistingProcesses;
  if (preexistingProcesses.length !== 0) {
    throw new Error(`probe refuses to run while Calculator processes already exist: ${JSON.stringify(preexistingProcesses)}`);
  }

  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/environmentShaper.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  const { buildAllTools } = modules[2];
  const { isGlmConfigured, resetGlmClient } = modules[3];
  ({ shaper } = modules[4]);
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  checks.vlm_unconfigured = vlmConfigured === false;
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');
  await backend.ensureBackend();
  shaper.configure(false, false);
  await shaper.initialize();
  tools = buildAllTools(config);
  for (const name of ['shape_environment', 'list_windows', 'switch_window', 'click_mouse']) {
    if (!tools.some(tool => tool.name === name)) throw new Error(`production tool is not assembled: ${name}`);
  }

  const before = await listWindows();
  const preexistingWindows = before.filter(isCalculatorWindow);
  checks.no_preexisting_calculator_windows = preexistingWindows.length === 0;
  if (preexistingWindows.length !== 0) {
    throw new Error(`probe refuses to run while Calculator windows already exist: ${JSON.stringify(preexistingWindows)}`);
  }

  const launched = await callTool('shape_environment', { action: 'apply', kind: 'launch_app', app: 'calc' });
  checks.calculator_launch_success = launched.status === 'SUCCESS';
  checks.calculator_launch_has_hwnd = Number.isInteger(launched.state_anchor?.hwnd) && launched.state_anchor.hwnd > 0;
  if (!checks.calculator_launch_success || !checks.calculator_launch_has_hwnd) {
    throw new Error(`production Calculator launch failed: ${JSON.stringify(launched)}`);
  }
  setup.launched_pid = launched.state_anchor.pid;
  setup.launched_hwnd = launched.state_anchor.hwnd;
  setup.undo_token = launched.state_anchor.undo_token;

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const windows = await listWindows();
    target = windows.find(item => item.window_id === `win32:${launched.state_anchor.hwnd}` && isCalculatorWindow(item)) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('launched Calculator HWND was not enumerated');
  checks.target_hwnd_bound = target.window_id === `win32:${setup.launched_hwnd}`;
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.target_title = target.title;
  setup.target_process_name = target.process_name;
  setup.target_process_path = target.process_path;

  const switched = await callTool('switch_window', { windowId: target.window_id });
  checks.switch_window_verified = switched.status === 'SUCCESS'
    && switched.state_anchor?.focus_handoff?.verified === true
    && switched.state_anchor?.focus_handoff?.foreground_window_id === target.window_id;
  if (!checks.switch_window_verified) throw new Error(`production switch_window did not verify Calculator foreground handoff: ${JSON.stringify(switched)}`);

  await waitForDisplay(0, 'initial-display');
  checks.initial_display_zero = true;
  diagnostics.initial_capture = await capture('initial');

  for (const name of ['一', '二', '加', '三', '零', '等于']) await clickButton(name);
  await waitForDisplay(42, 'sum-result');
  checks.sum_result_42 = true;
  diagnostics.sum_capture = await capture('sum-42');

  for (const name of ['乘以', '二', '等于']) await clickButton(name);
  await waitForDisplay(84, 'product-result');
  checks.product_result_84 = true;
  diagnostics.final_capture = await capture('product-84');

  finalIdentity = await system.getForegroundWindowIdentity();
  checks.foreground_identity_matched = finalIdentity?.windowId === target.window_id && finalIdentity?.title === '计算器';
  finalTree = await waitForTree(10_000, 'final Calculator UIA tree');
  checks.final_uia_fault_free = finalTree.fault === null;
  checks.final_display_84 = (finalTree.elements ?? []).some(element => element.role === 'text' && element.name === '显示为 84');
  checks.only_expected_button_clicks = clickOutputs.map(item => item.button).join(',') === '一,二,加,三,零,等于,乘以,二,等于';
  diagnostics.final_tree = finalTree;
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    checks,
    setup,
    observations,
    clickOutputs,
    diagnostics,
    toolOutputs,
    boundaries: {
      realWindowsCalculator: true,
      arithmeticOnly: true,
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
      realWindowsCalculator: true,
      arithmeticOnly: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  process.exitCode = 1;
} finally {
  cleanup = { method: 'shape_environment restore → exact HWND WM_CLOSE; never kill ApplicationFrameHost', restored: false, closed: false, residualWindows: [], residualProcesses: [] };
  if (target?.window_id) {
    try {
      const restored = await callTool('shape_environment', { action: 'restore' });
      cleanup.restored = restored.status === 'SUCCESS' && restored.state_anchor?.failures?.length === 0;
    } catch (error) {
      cleanup.restore_error = error instanceof Error ? error.message : String(error);
    }
    if (!cleanup.restored) {
      try { await closeCalculatorWindow(target.window_id); cleanup.closed = true; }
      catch (error) { cleanup.close_error = error instanceof Error ? error.message : String(error); }
    }
    await new Promise(resolve => setTimeout(resolve, 300));
    try { cleanup.residualWindows = (await listWindows()).filter(isCalculatorWindow); }
    catch (error) { cleanup.residual_windows_error = error instanceof Error ? error.message : String(error); }
    try { cleanup.residualProcesses = await listCalculatorProcesses(); }
    catch (error) { cleanup.residual_processes_error = error instanceof Error ? error.message : String(error); }
  }
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;
  checks.cleanup_calculator_residual_zero = cleanup.restored === true
    && cleanup.residualWindows.length === 0
    && cleanup.residualProcesses.length === 0;
  if (report) {
    report.cleanup = cleanup;
    report.remote_fetch_attempts = remoteFetchAttempts;
    report.status = report.status === 'FAIL' || Object.values(checks).some(value => value !== true) ? 'FAIL' : 'PASS';
    writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  }
  globalThis.fetch = originalFetch;
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { rmSync(temp, { recursive: true, force: true }); } catch { /* best effort */ }
  if (report?.status !== 'PASS') process.exitCode = 1;
}
