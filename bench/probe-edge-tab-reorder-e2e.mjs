import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'edge-tab-reorder-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-tab-reorder-'));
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
const titles = {
  alpha: `Edge Reorder Alpha ${process.pid}`,
  beta: `Edge Reorder Beta ${process.pid}`,
  gamma: `Edge Reorder Gamma ${process.pid}`,
};
const pageHtml = (label, title) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{font:26px Segoe UI;margin:64px}h1{font-size:42px}#marker{margin-top:24px;padding:18px;background:#eef;font-weight:700}</style></head><body data-page="${label}"><h1>${label.toUpperCase()} TAB</h1><div id="marker">${label.toUpperCase()} TAB MARKER</div></body></html>`;
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  requests.push({ path: url.pathname, at: Date.now(), method: req.method ?? 'GET' });
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  const labels = { '/alpha': 'alpha', '/beta': 'beta', '/gamma': 'gamma' };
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
  res.end(pageHtml(label, titles[label]));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const urls = {
  alpha: `http://127.0.0.1:${port}/alpha`,
  beta: `http://127.0.0.1:${port}/beta`,
  gamma: `http://127.0.0.1:${port}/gamma`,
};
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
  urls.alpha,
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
let gammaTarget = null;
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
const dragOutputs = [];
const clickOutputs = [];
const tabObservations = [];
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 16,
  autonomyTimeBudgetSec: 120,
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
  alphaTarget = pages.find(item => item.url === urls.alpha) ?? null;
  betaTarget = pages.find(item => item.url === urls.beta) ?? null;
  gammaTarget = pages.find(item => item.url === urls.gamma) ?? null;
  return pages;
}

async function activeTabObservation(label) {
  const pages = await refreshTargets();
  const states = {};
  for (const [name, page] of [['alpha', alphaTarget], ['beta', betaTarget], ['gamma', gammaTarget]]) {
    states[name] = page ? await cdpEvaluate(page, 'document.visibilityState') : 'absent';
  }
  const visible = Object.entries(states).filter(([, state]) => state === 'visible').map(([name]) => name);
  const observation = {
    label,
    ...states,
    active: visible.length === 1 ? visible[0] : null,
    page_targets: pages.map(item => ({ id: item.id, url: item.url, title: item.title })),
  };
  tabObservations.push(observation);
  return observation;
}

async function getUiaTree() {
  return backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
}

async function uiaTabObservation(label) {
  const tree = await getUiaTree();
  const tabs = (tree.elements ?? []).filter(element => element.role === 'tabitem').map(element => ({
    name: element.name,
    selected: element.selected === true,
    rect: element.rect,
  }));
  const order = tabs.map(tab => {
    if (String(tab.name).includes('Alpha')) return 'alpha';
    if (String(tab.name).includes('Beta')) return 'beta';
    if (String(tab.name).includes('Gamma')) return 'gamma';
    return 'unknown';
  });
  const observation = {
    label,
    order,
    selected: tabs.map((tab, index) => tab.selected ? order[index] : null).filter(Boolean),
    tabs,
    fault: tree.fault,
  };
  diagnostics[`uia_${label}`] = observation;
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

const center = element => ({
  x: element.rect.x + element.rect.width / 2,
  y: element.rect.y + element.rect.height / 2,
});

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
    await refreshTargets();
    return alphaTarget !== null && (await pageTargets()).length === 1;
  }, 20_000, 'initial alpha CDP page target');
  setup.cdp_endpoint = endpoint;
  setup.alpha_url = urls.alpha;
  setup.beta_url = urls.beta;
  setup.gamma_url = urls.gamma;

  const tools = buildAllTools(config);
  const byName = new Map(tools.map(tool => [tool.name, tool]));
  for (const name of ['list_windows', 'switch_window', 'press_hotkey', 'type_text', 'click_mouse', 'drag_mouse']) {
    if (!byName.has(name)) throw new Error(`production tool is not assembled: ${name}`);
  }
  const listWindows = byName.get('list_windows');
  const switchWindow = byName.get('switch_window');
  const pressHotkey = byName.get('press_hotkey');
  const typeText = byName.get('type_text');
  const clickMouse = byName.get('click_mouse');
  const dragMouse = byName.get('drag_mouse');
  const call = async (tool, args, phase, outputList) => {
    const output = parseToolOutput(await tool.execute(args, undefined));
    outputList.push({ phase, output });
    return output;
  };

  let listed;
  await waitFor(async () => {
    listed = parseToolOutput(await listWindows.execute({}, undefined));
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && String(item.title ?? '').includes(titles.alpha)) ?? null;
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
  const initialActive = await activeTabObservation('initial');

  const createTab = async (url, path, label) => {
    const newTab = await call(pressHotkey, { keys: ['ctrl', 't'] }, `${label}-new-tab`, hotkeyOutputs);
    await waitFor(async () => (await pageTargets()).length === (path === '/beta' ? 2 : 3), 10_000, `${label} new tab target`);
    const focusAddress = await call(pressHotkey, { keys: ['ctrl', 'l'] }, `${label}-focus-address`, hotkeyOutputs);
    const addressType = await call(typeText, { text: url, clearFirst: true }, `${label}-address-url`, typeOutputs);
    const navigate = await call(pressHotkey, { keys: ['enter'] }, `${label}-navigate`, hotkeyOutputs);
    await waitFor(async () => {
      await refreshTargets();
      return path === '/beta' ? betaTarget !== null : gammaTarget !== null;
    }, 10_000, `${label} CDP target after keyboard navigation`);
    return { newTab, focusAddress, addressType, navigate };
  };

  const betaSetup = await createTab(urls.beta, '/beta', 'beta');
  const gammaSetup = await createTab(urls.gamma, '/gamma', 'gamma');
  const beforeReorder = await activeTabObservation('three-tabs-created');
  const initialOrder = await uiaTabObservation('initial-order');
  if (initialOrder.order.join(',') !== 'alpha,beta,gamma') {
    throw new Error(`unexpected initial UIA tab order: ${JSON.stringify(initialOrder)}`);
  }
  const alphaTab = initialOrder.tabs[0];
  const selectAlpha = await call(clickMouse, { ...center(alphaTab), target_description: 'Alpha browser tab' }, 'select-alpha', clickOutputs);
  await waitFor(async () => (await uiaTabObservation('alpha-selected')).selected.join(',') === 'alpha', 5_000, 'alpha selected');
  const beforeFirstDrag = await uiaTabObservation('before-first-drag');
  const beforeFirstActive = await activeTabObservation('before-first-drag');
  const firstDrag = await call(dragMouse, {
    startX: center(beforeFirstDrag.tabs[0]).x,
    startY: center(beforeFirstDrag.tabs[0]).y,
    endX: beforeFirstDrag.tabs[2].rect.x + beforeFirstDrag.tabs[2].rect.width * 0.9,
    endY: beforeFirstDrag.tabs[2].rect.y + beforeFirstDrag.tabs[2].rect.height / 2,
    target_description: 'reorder Alpha tab to the end of the isolated Edge tab strip',
  }, 'alpha-to-end', dragOutputs);
  await waitFor(async () => (await uiaTabObservation('after-first-drag')).order.join(',') === 'beta,gamma,alpha', 10_000, 'first tab reorder');
  const afterFirstDrag = await uiaTabObservation('after-first-drag');
  const afterFirstActive = await activeTabObservation('after-first-drag');

  const alphaLast = afterFirstDrag.tabs[2];
  const betaFirst = afterFirstDrag.tabs[0];
  const secondDrag = await call(dragMouse, {
    startX: center(alphaLast).x,
    startY: center(alphaLast).y,
    endX: betaFirst.rect.x + betaFirst.rect.width * 0.1,
    endY: betaFirst.rect.y + betaFirst.rect.height / 2,
    target_description: 'reorder Alpha tab back to the start of the isolated Edge tab strip',
  }, 'alpha-to-start', dragOutputs);
  await waitFor(async () => (await uiaTabObservation('after-second-drag')).order.join(',') === 'alpha,beta,gamma', 10_000, 'second tab reorder');
  const afterSecondDrag = await uiaTabObservation('after-second-drag');
  const afterSecondActive = await activeTabObservation('after-second-drag');

  finalUiaTree = await getUiaTree();
  diagnostics.final_uia_tree = finalUiaTree;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const idsBefore = beforeFirstActive.page_targets.map(item => item.id).sort();
  const idsAfter = afterSecondActive.page_targets.map(item => item.id).sort();
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    initial_alpha_active: initialActive.alpha === 'visible' && initialActive.beta === 'absent' && initialActive.gamma === 'absent',
    beta_created: betaSetup.newTab.status === 'SUCCESS' && betaSetup.focusAddress.status === 'SUCCESS'
      && betaSetup.addressType.status === 'SUCCESS' && betaSetup.navigate.status === 'SUCCESS' && beforeReorder.beta !== 'absent',
    gamma_created: gammaSetup.newTab.status === 'SUCCESS' && gammaSetup.focusAddress.status === 'SUCCESS'
      && gammaSetup.addressType.status === 'SUCCESS' && gammaSetup.navigate.status === 'SUCCESS' && beforeReorder.gamma !== 'absent',
    initial_uia_order: initialOrder.order.join(',') === 'alpha,beta,gamma',
    select_alpha_success: selectAlpha.status === 'SUCCESS',
    alpha_selected_before_drag: beforeFirstDrag.selected.join(',') === 'alpha' && beforeFirstActive.active === 'alpha',
    first_drag_success: firstDrag.status === 'SUCCESS',
    first_drag_order: afterFirstDrag.order.join(',') === 'beta,gamma,alpha',
    first_drag_selected_alpha: afterFirstDrag.selected.join(',') === 'alpha' && afterFirstActive.active === 'alpha',
    second_drag_success: secondDrag.status === 'SUCCESS',
    second_drag_order: afterSecondDrag.order.join(',') === 'alpha,beta,gamma',
    second_drag_selected_alpha: afterSecondDrag.selected.join(',') === 'alpha' && afterSecondActive.active === 'alpha',
    three_cdp_targets: beforeReorder.page_targets.length === 3 && afterSecondActive.page_targets.length === 3,
    cdp_target_identities_stable: JSON.stringify(idsBefore) === JSON.stringify(idsAfter),
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_order: (finalUiaTree.elements ?? []).filter(element => element.role === 'tabitem')
      .map(element => String(element.name).includes('Alpha') ? 'alpha' : String(element.name).includes('Beta') ? 'beta' : String(element.name).includes('Gamma') ? 'gamma' : 'unknown')
      .join(',') === 'alpha,beta,gamma',
    foreground_identity_matched: (await system.getForegroundWindowIdentity())?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production switch_window/press_hotkey/type_text/click_mouse/drag_mouse with real isolated Microsoft Edge three-tab creation, UIA-grounded tab reorder in both directions, selected-tab and stable CDP target identity proof',
    checks,
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    click_outputs: clickOutputs,
    drag_outputs: dragOutputs,
    tab_observations: tabObservations,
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
      production_tab_reorder: true,
      uia_grounded_drag_geometry: true,
      independent_uia_tab_order: true,
      independent_cdp_target_identity: true,
      scripted_tab_reorder: false,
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
    scope: 'production Edge tab reorder with independent UIA/CDP truth',
    error: error?.stack ?? String(error),
    setup,
    hotkey_outputs: hotkeyOutputs,
    type_outputs: typeOutputs,
    click_outputs: clickOutputs,
    drag_outputs: dragOutputs,
    tab_observations: tabObservations,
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
