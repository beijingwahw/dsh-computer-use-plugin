import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'edge-duplicate-tab-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-duplicate-tab-'));
const profile = join(temp, 'profile');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
for (const dir of [profile, mmapDir]) mkdirSync(dir, { recursive: true });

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

const requests = [];
const pageTitle = `Edge Duplicate Tab ${process.pid}`;
const pageHtml = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:26px Segoe UI;margin:64px}h1{font-size:42px}</style></head><body><h1>DUPLICATE TAB PAGE</h1></body></html>`;
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  requests.push({ path: url.pathname, at: Date.now(), method: req.method ?? 'GET' });
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname !== '/duplicate') {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, max-age=0',
  });
  res.end(pageHtml);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/duplicate`;
const edgeArgs = [
  `--user-data-dir=${profile}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-extensions',
  '--disable-features=msEdgeSidebarV2,msEdgeStartupBoost',
  '--proxy-server=http://127.0.0.1:9',
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  '--remote-allow-origins=*',
  '--window-size=1200,800',
  '--force-device-scale-factor=1',
  pageUrl,
];
const launchScript = `Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList '${edgeArgs.map(arg => arg.replace(/'/g, "''")).join(' ')}'`;
childProcess.spawn('powershell.exe', ['-NoProfile', '-Command', launchScript], { stdio: 'ignore' });

async function cdpEvaluate(target, expression) {
  const Socket = globalThis.WebSocket;
  if (typeof Socket !== 'function') throw new Error('global WebSocket is unavailable');
  const socket = new Socket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', () => reject(new Error('CDP WebSocket open failed')), { once: true });
  });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP Runtime.evaluate timed out')), 3_000);
      socket.addEventListener('message', event => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.id !== 1) return;
          clearTimeout(timer);
          if (message.error) reject(new Error(JSON.stringify(message.error)));
          else resolve(message.result?.result?.value);
        } catch (error) {
          clearTimeout(timer);
          reject(error);
        }
      });
      socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
    });
  } finally {
    try { socket.close(); } catch { /* best effort */ }
  }
}

async function listEdgeProbeProcesses() {
  const escaped = profile.replace(/'/g, "''");
  const script = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'msedge.exe' -and $_.CommandLine -like '*${escaped}*' } | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress`;
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 8_000, maxBuffer: 1_048_576, windowsHide: true,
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

async function stopEdgeProbeProcesses() {
  const killed = [];
  for (const row of await listEdgeProbeProcesses()) {
    try {
      await execFileBounded('taskkill.exe', ['/PID', String(row.pid), '/T', '/F'], {
        timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
      });
      killed.push(row.pid);
    } catch { /* process may already have exited */ }
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const remaining = await listEdgeProbeProcesses();
    if (remaining.length === 0) return { killed, remaining: [] };
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return { killed, remaining: await listEdgeProbeProcesses() };
}

let backend;
let textReader;
let system;
let target = null;
let report;
let cleanup = null;
let residualEdge = [];
let vlmConfigured = false;
let commandLineVerified = false;
let finalUiaTree = null;
let endpoint = '';
const setup = {};
const diagnostics = {};
const hotkeyOutputs = [];
const switchOutputs = [];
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

async function pageTargets() {
  const rows = await (await fetch(`${endpoint}/json/list`)).json();
  return rows.filter(item => item.type === 'page');
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function observeTabs(label) {
  const pages = await pageTargets();
  const states = {};
  for (const page of pages) {
    states[page.id] = await cdpEvaluate(page, `({href:location.href,title:document.title,visibility:document.visibilityState})`);
  }
  const tree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  const tabs = (tree.elements ?? []).filter(element => element.role === 'tabitem').map(element => ({
    name: element.name,
    selected: element.selected === true,
    rect: element.rect,
  }));
  const selectedIndexes = tabs.flatMap((tab, index) => tab.selected ? [index] : []);
  const visibleTargets = Object.entries(states).filter(([, state]) => state.visibility === 'visible').map(([id]) => id);
  const identity = await system.getForegroundWindowIdentity();
  const observation = {
    label,
    pageTargets: pages.map(page => ({ id: page.id, url: page.url, title: page.title })),
    states,
    visibleTargets,
    tabs,
    selectedIndexes,
    activeIndex: selectedIndexes.length === 1 ? selectedIndexes[0] : null,
    foregroundTitle: identity?.title ?? null,
    foregroundWindowId: identity?.windowId ?? null,
    fault: tree.fault,
  };
  observations.push(observation);
  return observation;
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(EDGE)) throw new Error(`Microsoft Edge not found: ${EDGE}`);
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/textReader.js'),
  ]);
  backend = modules[0];
  system = modules[1].system;
  const { buildAllTools } = modules[2];
  const { isGlmConfigured, resetGlmClient } = modules[3];
  textReader = modules[4];
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const activePort = join(profile, 'DevToolsActivePort');
  await waitFor(() => existsSync(activePort), 20_000, 'DevToolsActivePort');
  const [debugPort] = readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
  endpoint = `http://127.0.0.1:${debugPort}`;
  await waitFor(async () => (await pageTargets()).length === 1, 20_000, 'initial CDP page target');
  setup.cdp_endpoint = endpoint;
  setup.page_url = pageUrl;
  setup.page_title = pageTitle;

  const tools = buildAllTools(config);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  for (const name of ['list_windows', 'switch_window', 'press_hotkey', 'switch_tab']) {
    if (!byName.has(name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const listWindows = byName.get('list_windows');
  const switchWindow = byName.get('switch_window');
  const pressHotkey = byName.get('press_hotkey');
  const switchTab = byName.get('switch_tab');
  const listWindowsOutput = async () => parseToolOutput(await listWindows.execute({}, undefined));
  const call = async (tool, args, phase, outputList) => {
    const output = parseToolOutput(await tool.execute(args, undefined));
    outputList.push({ phase, output });
    return output;
  };

  await waitFor(async () => {
    const listed = await listWindowsOutput();
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && String(item.title ?? '').includes(pageTitle)) ?? null;
    return target !== null;
  }, 20_000, 'isolated Edge window enumeration');
  const edgeProcesses = await listEdgeProbeProcesses();
  const targetProcess = edgeProcesses.find(item => item.pid === target.process_id);
  commandLineVerified = targetProcess?.commandLine.includes(profile) === true;
  if (!commandLineVerified) throw new Error('enumerated Edge window is not bound to this probe profile');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.profile = profile;
  setup.edge_process_count = edgeProcesses.length;
  setup.command_line_verified = commandLineVerified;

  const windowSwitch = await call(switchWindow, { windowId: target.window_id }, 'window', []);
  diagnostics.window_switch = windowSwitch;
  if (windowSwitch.status !== 'SUCCESS' || windowSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify foreground handoff: ${JSON.stringify(windowSwitch)}`);
  }
  setup.foreground_after_window_switch = await system.getForegroundWindowIdentity();
  const initial = await observeTabs('initial');
  if (initial.pageTargets.length !== 1 || initial.tabs.length !== 1 || initial.activeIndex !== 0) {
    throw new Error(`unexpected initial tab state: ${JSON.stringify(initial)}`);
  }

  const duplicate = await call(pressHotkey, { keys: ['ctrl', 'shift', 'k'] }, 'duplicate-tab', hotkeyOutputs);
  await waitFor(async () => (await pageTargets()).length === 2, 10_000, 'duplicate CDP target');
  const afterDuplicate = await observeTabs('after-duplicate');
  const targetIds = afterDuplicate.pageTargets.map(item => item.id).sort();
  if (targetIds.length !== 2 || targetIds[0] === targetIds[1]) {
    throw new Error(`duplicate did not create two distinct CDP targets: ${JSON.stringify(afterDuplicate)}`);
  }
  if (afterDuplicate.tabs.length !== 2 || afterDuplicate.activeIndex === null) {
    throw new Error(`duplicate did not create two selectable UIA tabs: ${JSON.stringify(afterDuplicate)}`);
  }

  const next = await call(switchTab, { direction: 'next' }, 'next', switchOutputs);
  await waitFor(async () => {
    const observation = await observeTabs('after-next');
    return observation.activeIndex !== afterDuplicate.activeIndex && observation.visibleTargets.length === 1;
  }, 10_000, 'next tab visibility change');
  const afterNext = await observeTabs('after-next');

  const previous = await call(switchTab, { direction: 'previous' }, 'previous', switchOutputs);
  await waitFor(async () => {
    const observation = await observeTabs('after-previous');
    return observation.activeIndex === afterDuplicate.activeIndex && observation.visibleTargets.length === 1;
  }, 10_000, 'previous tab visibility change');
  const afterPrevious = await observeTabs('after-previous');

  finalUiaTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalUiaTree;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const nextEvidence = next.state_anchor?.tab_switch_evidence;
  const previousEvidence = previous.state_anchor?.tab_switch_evidence;
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    initial_single_target: initial.pageTargets.length === 1,
    initial_single_uia_tab: initial.tabs.length === 1 && initial.activeIndex === 0,
    window_switch_verified: windowSwitch.status === 'SUCCESS' && windowSwitch.state_anchor?.focus_handoff?.verified === true,
    duplicate_tool_success: duplicate.status === 'SUCCESS',
    duplicate_two_cdp_targets: afterDuplicate.pageTargets.length === 2,
    duplicate_target_ids_distinct: targetIds[0] !== targetIds[1],
    duplicate_same_url: afterDuplicate.pageTargets.every(item => item.url === pageUrl),
    duplicate_two_uia_tabs: afterDuplicate.tabs.length === 2,
    duplicate_one_selected: afterDuplicate.selectedIndexes.length === 1,
    next_tool_success: next.status === 'SUCCESS',
    next_identity_changed: nextEvidence?.active_tab_changed === true,
    next_evidence_indices: nextEvidence?.active_tab_index_before === afterDuplicate.activeIndex
      && nextEvidence?.active_tab_index_after === afterNext.activeIndex
      && nextEvidence?.tab_count_before === 2 && nextEvidence?.tab_count_after === 2,
    next_uia_index_changed: afterNext.activeIndex !== afterDuplicate.activeIndex,
    next_cdp_visibility_changed: afterNext.visibleTargets.length === 1
      && JSON.stringify(afterNext.visibleTargets) !== JSON.stringify(afterDuplicate.visibleTargets),
    previous_tool_success: previous.status === 'SUCCESS',
    previous_identity_changed: previousEvidence?.active_tab_changed === true,
    previous_evidence_indices: previousEvidence?.active_tab_index_before === afterNext.activeIndex
      && previousEvidence?.active_tab_index_after === afterPrevious.activeIndex
      && previousEvidence?.tab_count_before === 2 && previousEvidence?.tab_count_after === 2,
    previous_uia_index_restored: afterPrevious.activeIndex === afterDuplicate.activeIndex,
    previous_cdp_visibility_restored: afterPrevious.visibleTargets.length === 1
      && JSON.stringify(afterPrevious.visibleTargets) === JSON.stringify(afterDuplicate.visibleTargets),
    stable_target_identities: JSON.stringify(afterNext.pageTargets.map(item => item.id).sort()) === JSON.stringify(targetIds)
      && JSON.stringify(afterPrevious.pageTargets.map(item => item.id).sort()) === JSON.stringify(targetIds),
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_two_tabs: (finalUiaTree.elements ?? []).filter(element => element.role === 'tabitem').length === 2,
    foreground_identity_matched: (await system.getForegroundWindowIdentity())?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/switch_tab with real isolated Microsoft Edge duplicate-tab creation, distinct same-URL CDP target identity, UIA active-index changes, and per-target CDP visibility proof',
    checks,
    setup,
    hotkey_outputs: hotkeyOutputs,
    switch_outputs: switchOutputs,
    observations,
    final_uia_tree: finalUiaTree,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      isolated_edge_profile: true,
      loopback_http_and_cdp: true,
      user_browser_profile_touched: false,
      user_tabs_touched: false,
      production_tool_entry: true,
      production_tab_duplicate: true,
      production_tab_switch: true,
      independent_cdp_target_identity: true,
      independent_cdp_visibility: true,
      independent_uia_active_index: true,
      scripted_tab_duplicate_or_switch: false,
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
    scope: 'production Edge duplicate-tab identity with independent CDP/UIA truth',
    error: error?.stack ?? String(error),
    setup,
    hotkey_outputs: hotkeyOutputs,
    switch_outputs: switchOutputs,
    observations,
    final_uia_tree: finalUiaTree,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  cleanup = await stopEdgeProbeProcesses();
  residualEdge = cleanup.remaining;
  try { await new Promise(resolve => server.close(resolve)); } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.cleanup_edge_residual_zero = residualEdge.length === 0;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = cleanup;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
