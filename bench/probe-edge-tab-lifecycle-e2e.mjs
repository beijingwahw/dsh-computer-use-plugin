import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'edge-tab-lifecycle-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-tab-lifecycle-'));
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

const worldState = { alpha: '', beta: '', events: [] };
const alphaTitle = `Edge Tab Alpha ${process.pid}`;
const betaTitle = `Edge Tab Beta ${process.pid}`;
const pageHtml = (title, label) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:22px Segoe UI;margin:60px}h1{font-size:34px}input{width:620px;padding:14px;font:22px Segoe UI;margin-top:24px}#status{margin-top:24px;font-weight:700}</style></head><body><h1>${label}</h1><label>${label} VALUE<input id="value" autocomplete="off"></label><div id="status">${label} READY</div><script>const input=document.getElementById('value');input.focus();input.addEventListener('input',()=>{document.getElementById('status').textContent='${label} TYPED '+input.value;fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:'${label.toLowerCase()}',value:input.value})})});</script></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname === '/state') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(worldState));
    return;
  }
  if (url.pathname === '/event' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(body);
        const id = String(value.id ?? '');
        if (id === 'alpha' || id === 'beta') {
          worldState[id] = String(value.value ?? '');
          worldState.events.push(`input:${id}`);
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  if (url.pathname === '/alpha') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(pageHtml(alphaTitle, 'ALPHA'));
    return;
  }
  if (url.pathname === '/beta') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(pageHtml(betaTitle, 'BETA'));
    return;
  }
  res.writeHead(404);
  res.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const alphaUrl = `http://127.0.0.1:${port}/alpha`;
const betaUrl = `http://127.0.0.1:${port}/beta`;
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
  alphaUrl,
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
let alphaTarget = null;
let betaTarget = null;
let report;
let cleanup = null;
let residualEdge = [];
let vlmConfigured = false;
let commandLineVerified = false;
let finalUiaTree = null;
let endpoint = '';
const setup = {};
const diagnostics = {};
const switchOutputs = [];
const hotkeyOutputs = [];
const typeOutputs = [];
const tabObservations = [];
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 8,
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

async function refreshTargets() {
  const pages = await pageTargets();
  alphaTarget = pages.find(item => item.url === alphaUrl) ?? null;
  betaTarget = pages.find(item => item.url === betaUrl) ?? null;
  return pages;
}

async function activeTabObservation() {
  const pages = await refreshTargets();
  const states = {};
  for (const [name, target] of [['alpha', alphaTarget], ['beta', betaTarget]]) {
    states[name] = target ? await cdpEvaluate(target, 'document.visibilityState') : 'absent';
  }
  const visible = Object.entries(states).filter(([, state]) => state === 'visible').map(([name]) => name);
  const observation = {
    ...states,
    active: visible.length === 1 ? visible[0] : null,
    page_targets: pages.map(item => ({ id: item.id, url: item.url, title: item.title })),
  };
  tabObservations.push(observation);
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
    const pages = await refreshTargets();
    return alphaTarget !== null && pages.length === 1;
  }, 20_000, 'initial alpha CDP page target');
  setup.cdp_endpoint = endpoint;
  setup.alpha_target_id = alphaTarget.id;
  setup.beta_target_id = betaTarget?.id ?? null;
  setup.alpha_url = alphaUrl;
  setup.beta_url = betaUrl;

  const tools = buildAllTools(config);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  for (const name of ['list_windows', 'switch_window', 'switch_tab', 'press_hotkey', 'type_text']) {
    if (!byName.has(name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const listWindows = byName.get('list_windows');
  const switchWindow = byName.get('switch_window');
  const switchTab = byName.get('switch_tab');
  const pressHotkey = byName.get('press_hotkey');
  const typeText = byName.get('type_text');

  let listed;
  await waitFor(async () => {
    listed = parseToolOutput(await listWindows.execute({}, undefined));
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') &&
      (String(item.title ?? '').includes(alphaTitle) || String(item.title ?? '').includes(betaTitle))) ?? null;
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
  switchOutputs.push({ phase: 'window', output: windowSwitch });
  if (windowSwitch.status !== 'SUCCESS' || windowSwitch.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify foreground handoff: ${JSON.stringify(windowSwitch)}`);
  }
  setup.foreground_after_window_switch = await system.getForegroundWindowIdentity();

  const initial = await activeTabObservation();
  if (initial.active !== 'alpha') throw new Error(`failed to establish alpha as the initial active tab: ${JSON.stringify(initial)}`);

  const newTab = parseToolOutput(await pressHotkey.execute({ keys: ['ctrl', 't'] }, undefined));
  hotkeyOutputs.push({ phase: 'new-tab', output: newTab });
  await waitFor(async () => (await pageTargets()).length === 2, 10_000, 'new CDP tab target');
  const afterNewTab = await activeTabObservation();

  const focusAddress = parseToolOutput(await pressHotkey.execute({ keys: ['ctrl', 'l'] }, undefined));
  hotkeyOutputs.push({ phase: 'focus-address', output: focusAddress });
  const addressType = parseToolOutput(await typeText.execute({ text: betaUrl, clearFirst: true }, undefined));
  typeOutputs.push({ phase: 'address-url', output: addressType });
  const navigate = parseToolOutput(await pressHotkey.execute({ keys: ['enter'] }, undefined));
  hotkeyOutputs.push({ phase: 'navigate', output: navigate });
  await waitFor(async () => {
    await refreshTargets();
    return betaTarget !== null;
  }, 10_000, 'beta CDP target after keyboard navigation');

  const nextOutput = parseToolOutput(await switchTab.execute({ direction: 'next' }, undefined));
  switchOutputs.push({ phase: 'next', output: nextOutput });
  const afterNext = await activeTabObservation();

  const previousOutput = parseToolOutput(await switchTab.execute({ direction: 'previous' }, undefined));
  switchOutputs.push({ phase: 'previous', output: previousOutput });
  const afterPrevious = await activeTabObservation();

  const closeTab = parseToolOutput(await pressHotkey.execute({ keys: ['ctrl', 'w'] }, undefined));
  hotkeyOutputs.push({ phase: 'close-tab', output: closeTab });
  await waitFor(async () => {
    const pages = await refreshTargets();
    return pages.length === 1 && betaTarget === null && alphaTarget !== null;
  }, 10_000, 'closed beta CDP target');
  const afterClose = await activeTabObservation();

  const restoreTab = parseToolOutput(await pressHotkey.execute({ keys: ['ctrl', 'shift', 't'] }, undefined));
  hotkeyOutputs.push({ phase: 'restore-tab', output: restoreTab });
  await waitFor(async () => {
    const pages = await refreshTargets();
    return pages.length === 2 && betaTarget !== null && alphaTarget !== null;
  }, 10_000, 'restored beta CDP target');
  const afterRestore = await activeTabObservation();

  finalUiaTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalUiaTree;
  const finalTabs = (finalUiaTree.elements ?? []).filter(element => element.role === 'tabitem');
  const selectedTabs = finalTabs.filter(element => element.selected === true);
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const nextEvidence = nextOutput.state_anchor?.tab_switch_evidence;
  const previousEvidence = previousOutput.state_anchor?.tab_switch_evidence;
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    initial_single_alpha_target: initial.page_targets.length === 1 && initial.active === 'alpha',
    window_switch_verified: windowSwitch.status === 'SUCCESS' && windowSwitch.state_anchor?.focus_handoff?.verified === true,
    new_tab_tool_success: newTab.status === 'SUCCESS',
    new_tab_target_created: afterNewTab.page_targets.length === 2,
    address_focus_success: focusAddress.status === 'SUCCESS',
    address_type_success: addressType.status === 'SUCCESS',
    keyboard_navigation_success: navigate.status === 'SUCCESS',
    beta_target_navigated: typeof betaTarget?.id === 'string',
    next_tool_success: nextOutput.status === 'SUCCESS',
    next_identity_changed: nextEvidence?.active_tab_changed === true,
    next_cdp_active_alpha: afterNext.active === 'alpha' && afterNext.alpha === 'visible' && afterNext.beta === 'hidden',
    previous_tool_success: previousOutput.status === 'SUCCESS',
    previous_identity_changed: previousEvidence?.active_tab_changed === true,
    previous_cdp_active_beta: afterPrevious.active === 'beta' && afterPrevious.alpha === 'hidden' && afterPrevious.beta === 'visible',
    close_tab_tool_success: closeTab.status === 'SUCCESS',
    close_target_removed: afterClose.page_targets.length === 1 && afterClose.beta === 'absent' && afterClose.alpha === 'visible',
    restore_tab_tool_success: restoreTab.status === 'SUCCESS',
    restore_target_created: afterRestore.page_targets.length === 2 && typeof betaTarget?.id === 'string',
    restore_cdp_active_beta: afterRestore.active === 'beta' && afterRestore.alpha === 'hidden' && afterRestore.beta === 'visible',
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_two_tabs: finalTabs.length >= 2,
    final_uia_one_selected: selectedTabs.length === 1,
    final_uia_beta_selected: selectedTabs.length === 1 && String(selectedTabs[0].name ?? '').includes(betaTitle),
    foreground_identity_matched: (await system.getForegroundWindowIdentity())?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/type_text/switch_tab with real isolated Microsoft Edge dynamic tab creation, keyboard navigation, switching, closing and restore, with independent CDP target and visibility truth',
    checks,
    setup,
    switch_outputs: switchOutputs,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    tab_observations: tabObservations,
    world_state: worldState,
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
      production_tab_lifecycle: true,
      production_tab_identity_evidence: true,
      independent_cdp_targets: true,
      independent_cdp_visibility: true,
      scripted_tab_switch_or_type: false,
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
    scope: 'production switch_window/press_hotkey/type_text/switch_tab with real isolated Microsoft Edge dynamic tab creation, keyboard navigation, switching, closing and restore, with independent CDP target and visibility truth',
    error: error?.stack ?? String(error),
    setup,
    switch_outputs: switchOutputs,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    tab_observations: tabObservations,
    world_state: worldState,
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
