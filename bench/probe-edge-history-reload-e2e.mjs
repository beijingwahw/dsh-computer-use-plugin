import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'edge-history-reload-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-history-reload-'));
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
const pageHtml = (path, label) => `<!doctype html><html><head><meta charset="utf-8"><title>Edge History ${label} ${process.pid}</title><style>body{font:24px Segoe UI;margin:64px}h1{font-size:40px}#marker{margin-top:24px;padding:18px;background:#eef;font-weight:700}</style></head><body data-page="${path}"><h1>${label} PAGE</h1><div id="marker">${label} DOM MARKER</div><script>document.getElementById('marker').dataset.ready='${path}';</script></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  requests.push({ path: url.pathname, at: Date.now(), method: req.method ?? 'GET' });
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  const labels = { '/one': 'ONE', '/two': 'TWO', '/three': 'THREE' };
  const label = labels[url.pathname];
  if (!label) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store, max-age=0',
  });
  res.end(pageHtml(url.pathname, label));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const oneUrl = `http://127.0.0.1:${port}/one`;
const twoUrl = `http://127.0.0.1:${port}/two`;
const threeUrl = `http://127.0.0.1:${port}/three`;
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
  oneUrl,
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
let pageTarget = null;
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

async function refreshPageTarget() {
  const pages = await pageTargets();
  pageTarget = pages.find(item => item.url === oneUrl || item.url === twoUrl || item.url === threeUrl) ?? null;
  return pages;
}

async function observePage(label) {
  const pages = await refreshPageTarget();
  if (!pageTarget) throw new Error(`CDP page target missing at ${label}`);
  const state = await cdpEvaluate(pageTarget, `(() => ({
    href: location.href,
    path: location.pathname,
    title: document.title,
    marker: document.getElementById('marker')?.textContent ?? '',
    ready: document.getElementById('marker')?.dataset.ready ?? '',
    bodyPage: document.body?.dataset.page ?? '',
    visibility: document.visibilityState,
    historyLength: history.length,
    navigationType: performance.getEntriesByType('navigation')[0]?.type ?? ''
  }))()`);
  const requestCounts = {};
  for (const path of ['/one', '/two', '/three']) {
    requestCounts[path] = requests.filter(item => item.path === path && item.method === 'GET').length;
  }
  const observation = { label, targetId: pageTarget.id, pageTargets: pages.length, requestCounts, ...state };
  observations.push(observation);
  return observation;
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function waitForPage(path, label) {
  await waitFor(async () => {
    await refreshPageTarget();
    if (!pageTarget) return false;
    const current = await cdpEvaluate(pageTarget, 'location.pathname');
    return current === path;
  }, 10_000, label);
  return observePage(label);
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
  await waitFor(async () => {
    await refreshPageTarget();
    return pageTarget !== null && (await pageTargets()).length === 1;
  }, 20_000, 'initial CDP page target');
  setup.cdp_endpoint = endpoint;
  setup.initial_target_id = pageTarget.id;
  setup.one_url = oneUrl;
  setup.two_url = twoUrl;
  setup.three_url = threeUrl;

  const tools = buildAllTools(config);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  for (const name of ['list_windows', 'switch_window', 'press_hotkey', 'type_text']) {
    if (!byName.has(name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const listWindows = byName.get('list_windows');
  const switchWindow = byName.get('switch_window');
  const pressHotkey = byName.get('press_hotkey');
  const typeText = byName.get('type_text');

  let listed;
  await waitFor(async () => {
    listed = parseToolOutput(await listWindows.execute({}, undefined));
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && String(item.title ?? '').includes(`Edge History ONE ${process.pid}`)) ?? null;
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

  const windowSwitch = parseToolOutput(await switchWindow.execute({ windowId: target.window_id }, undefined));
  if (windowSwitch.status !== 'SUCCESS' || windowSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify foreground handoff: ${JSON.stringify(windowSwitch)}`);
  }
  setup.foreground_after_window_switch = await system.getForegroundWindowIdentity();
  diagnostics.window_switch = windowSwitch;

  const initial = await waitForPage('/one', 'initial-one');
  const navigateTo = async (url, path, label) => {
    const focusAddress = parseToolOutput(await pressHotkey.execute({ keys: ['ctrl', 'l'] }, undefined));
    hotkeyOutputs.push({ phase: `${label}-focus-address`, output: focusAddress });
    const addressType = parseToolOutput(await typeText.execute({ text: url, clearFirst: true }, undefined));
    typeOutputs.push({ phase: `${label}-address-url`, output: addressType });
    const navigate = parseToolOutput(await pressHotkey.execute({ keys: ['enter'] }, undefined));
    hotkeyOutputs.push({ phase: `${label}-navigate`, output: navigate });
    const observation = await waitForPage(path, label);
    return { focusAddress, addressType, navigate, observation };
  };
  const press = async (keys, phase) => {
    const output = parseToolOutput(await pressHotkey.execute({ keys }, undefined));
    hotkeyOutputs.push({ phase, output });
    return output;
  };

  const toTwo = await navigateTo(twoUrl, '/two', 'navigate-two');
  const toThree = await navigateTo(threeUrl, '/three', 'navigate-three');
  const backOne = await press(['alt', 'left'], 'back-to-two');
  const afterBackOne = await waitForPage('/two', 'back-to-two');
  const backTwo = await press(['alt', 'left'], 'back-to-one');
  const afterBackTwo = await waitForPage('/one', 'back-to-one');
  const forwardOne = await press(['alt', 'right'], 'forward-to-two');
  const afterForwardOne = await waitForPage('/two', 'forward-to-two');
  const forwardTwo = await press(['alt', 'right'], 'forward-to-three');
  const afterForwardTwo = await waitForPage('/three', 'forward-to-three');
  const threeRequestsBeforeReload = requests.filter(item => item.path === '/three' && item.method === 'GET').length;
  const reload = await press(['ctrl', 'r'], 'reload-three');
  await waitFor(async () => requests.filter(item => item.path === '/three' && item.method === 'GET').length > threeRequestsBeforeReload, 10_000, 'reload HTTP request');
  const afterReload = await observePage('reload-three');

  finalUiaTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalUiaTree;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const sameTarget = [initial, toTwo.observation, toThree.observation, afterBackOne, afterBackTwo, afterForwardOne, afterForwardTwo, afterReload]
    .every(item => item.targetId === initial.targetId);
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    initial_one_page: initial.path === '/one' && initial.bodyPage === '/one' && initial.ready === '/one',
    window_switch_verified: windowSwitch.status === 'SUCCESS' && windowSwitch.state_anchor?.focus_handoff?.verified === true,
    navigate_two_success: toTwo.focusAddress.status === 'SUCCESS' && toTwo.addressType.status === 'SUCCESS' && toTwo.navigate.status === 'SUCCESS',
    navigate_two_page: toTwo.observation.path === '/two' && toTwo.observation.bodyPage === '/two' && toTwo.observation.ready === '/two',
    navigate_three_success: toThree.focusAddress.status === 'SUCCESS' && toThree.addressType.status === 'SUCCESS' && toThree.navigate.status === 'SUCCESS',
    navigate_three_page: toThree.observation.path === '/three' && toThree.observation.bodyPage === '/three' && toThree.observation.ready === '/three',
    history_three_entries: toThree.observation.historyLength >= 3,
    back_to_two_success: backOne.status === 'SUCCESS',
    back_to_two_page: afterBackOne.path === '/two' && afterBackOne.bodyPage === '/two' && afterBackOne.visibility === 'visible',
    back_to_one_success: backTwo.status === 'SUCCESS',
    back_to_one_page: afterBackTwo.path === '/one' && afterBackTwo.bodyPage === '/one' && afterBackTwo.visibility === 'visible',
    forward_to_two_success: forwardOne.status === 'SUCCESS',
    forward_to_two_page: afterForwardOne.path === '/two' && afterForwardOne.bodyPage === '/two' && afterForwardOne.visibility === 'visible',
    forward_to_three_success: forwardTwo.status === 'SUCCESS',
    forward_to_three_page: afterForwardTwo.path === '/three' && afterForwardTwo.bodyPage === '/three' && afterForwardTwo.visibility === 'visible',
    reload_success: reload.status === 'SUCCESS',
    reload_same_page: afterReload.path === '/three' && afterReload.bodyPage === '/three' && afterReload.ready === '/three',
    reload_navigation_type: afterReload.navigationType === 'reload',
    reload_http_request_advanced: afterReload.requestCounts['/three'] > threeRequestsBeforeReload,
    history_length_preserved: afterBackOne.historyLength === toThree.observation.historyLength
      && afterBackTwo.historyLength === toThree.observation.historyLength
      && afterForwardOne.historyLength === toThree.observation.historyLength
      && afterForwardTwo.historyLength === toThree.observation.historyLength,
    single_cdp_target_identity: sameTarget && afterReload.pageTargets === 1,
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_title_three: (finalUiaTree?.elements ?? []).some(element => element.role === 'window' && String(element.name ?? '').includes('Edge History THREE')),
    foreground_identity_matched: (await system.getForegroundWindowIdentity())?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/type_text with real isolated Microsoft Edge three-page history navigation, back/forward traversal and reload, with independent CDP URL/DOM/navigation history and loopback HTTP request truth',
    checks,
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    observations,
    requests,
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
      production_history_navigation: true,
      production_reload: true,
      independent_cdp_url_dom_history: true,
      independent_http_request_counts: true,
      scripted_navigation_or_reload: false,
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
    scope: 'production Edge history navigation and reload with independent CDP/HTTP truth',
    error: error?.stack ?? String(error),
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    observations,
    requests,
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
