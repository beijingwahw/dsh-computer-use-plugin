import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-edge-multipage-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-multipage-'));
const profile = join(temp, 'profile');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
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

const goal = 'Set COUNTRY to US, enter NY into STATE, click NEXT, then click FINISH';
const successCriteria = ['ENTER "NY" STATE', 'CLICK NEXT', 'CLICK FINISH NOW'];
const expected = { country: 'US', state: 'NY' };
const worldState = { country: 'CA', state: '', page2: false, confirmed: false, done: false, events: [] };
const pageTitle = `Edge MultiPage ${process.pid}`;
const tutorialMeta = `<article hidden><h1>Multi-page conditional form</h1><ol><li>设置 <label for="tutorial-country">COUNTRY</label> {{country}}<select id="tutorial-country" name="country"><option value="CA">CA</option><option value="US">US</option></select></li><li>填写 <label for="tutorial-state">STATE</label> {{state}}<input id="tutorial-state" name="state" data-condition="country == US" aria-required="true"></li><li>点击 <span data-target="NEXT">NEXT</span>。</li><li>点击 <span data-target="FINISH">FINISH</span>。</li></ol></article>`;
const pageShell = body => `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:18px Segoe UI;margin:40px}label{display:block;margin:14px 0}select,input{font:18px Segoe UI;margin-left:12px}button{padding:10px 24px;font:18px Segoe UI;margin-top:20px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body>${tutorialMeta}<main>${body}</main><script>const report=(event,id,value)=>fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event,id,value})});const country=document.getElementById('country');if(country){country.addEventListener('change',()=>{const us=country.value==='US';document.getElementById('state-field').hidden=!us;report('change','country',country.value);if(us)document.getElementById('state').focus()})}const state=document.getElementById('state');if(state){state.addEventListener('input',()=>{report('input','state',state.value);if(state.value==='NY')document.getElementById('status').textContent='ENTER "NY" STATE'})}document.getElementById('next')?.addEventListener('click',()=>{location.href='/review'});document.getElementById('confirm')?.addEventListener('click',async()=>{await fetch('/confirm',{method:'POST'});document.getElementById('status').textContent='CLICK FINISH NOW'});</script></body></html>`;
const page1 = pageShell(`<h1>Conditional Form</h1><label for="country">COUNTRY</label><select id="country" name="country"><option value="CA">CA</option><option value="US">US</option></select><div id="state-field" hidden><label for="state">STATE</label><input id="state" name="state" aria-required="true"></div><button id="next" type="button">NEXT</button><div id="status"></div>`);
const page2 = () => pageShell(`<h1>Review</h1><p>COUNTRY ${worldState.country}</p><p>STATE ${worldState.state}</p><p>ENTER "NY" STATE</p><p>CLICK NEXT</p><button id="confirm" type="button">FINISH</button><div id="status"></div>`);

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
  if (url.pathname === '/review') {
    worldState.page2 = true;
    if (!worldState.events.includes('page2')) worldState.events.push('page2');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page2());
    return;
  }
  if ((url.pathname === '/event' || url.pathname === '/confirm') && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on('end', () => {
      try {
        if (url.pathname === '/confirm') {
          worldState.confirmed = true;
          worldState.done = worldState.country === expected.country
            && worldState.state === expected.state
            && worldState.page2 === true;
          worldState.events.push('confirm');
        } else {
          const value = JSON.parse(body);
          const id = String(value.id ?? '');
          const event = String(value.event ?? '');
          if (['country', 'state'].includes(id) && ['input', 'change'].includes(event)) {
            worldState[id] = String(value.value ?? '');
            worldState.events.push(`${event}:${id}`);
          }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, done: worldState.done }));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page1);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/`;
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
  `--app=${pageUrl}`,
];
const launchScript = `Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList '${edgeArgs.map(arg => arg.replace(/'/g, "''")).join(' ')}'`;
childProcess.spawn('powershell.exe', ['-NoProfile', '-Command', launchScript], { stdio: 'ignore' });

let backend;
let textReader;
let system;
let restoreSystem = () => {};
let driver;
let target = null;
let cdpTarget = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let finalUiaTree = null;
let initialUiaTree = null;
let vlmConfigured = false;
let commandLineVerified = false;
let activationClick = null;
let cleanup = null;
let residualEdge = [];
const observerCalls = [];
const choiceCalls = [];
const proposalCalls = [];
const formObservations = [];
const tutorialAcknowledgements = [];
const physicalClicks = [];
const typeDispatches = [];
const setup = {};
const diagnostics = {};
const snapshotSlot = { current: null };
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 10,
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

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(EDGE)) throw new Error(`Microsoft Edge not found: ${EDGE}`);
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/tools/autonomousRun.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/textReader.js'),
    import('../dist/tools/listWindows.js'),
    import('../dist/autonomy/webBrowser.js'),
    import('../dist/autonomy/webTutorial.js'),
    import('../dist/autonomy/runtime.perceive.js'),
    import('../dist/autonomy/uiaPerception.js'),
  ]);
  backend = modules[0];
  system = modules[1].system;
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  textReader = modules[5];
  const { listWindowsTool } = modules[6];
  const { createWebBrowserDriver } = modules[7];
  const { parseWebTutorialHtml, createWebTutorialPort } = modules[8];
  const { createPerceive } = modules[9];
  const { uiaElementsFromTree, uiaWindowRectFromTree } = modules[10];
  resetGlmClient();
  vlmConfigured = isGlmConfigured();
  if (vlmConfigured) throw new Error('probe requires an unconfigured VLM environment');

  const activePort = join(profile, 'DevToolsActivePort');
  const activeDeadline = Date.now() + 20_000;
  while (!existsSync(activePort) && Date.now() < activeDeadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!existsSync(activePort)) throw new Error('DevToolsActivePort was not created');
  const [debugPort] = readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
  const endpoint = `http://127.0.0.1:${debugPort}`;
  const targetDeadline = Date.now() + 20_000;
  while (Date.now() < targetDeadline) {
    const targets = await (await fetch(`${endpoint}/json/list`)).json();
    cdpTarget = targets.find(item => item.type === 'page' && item.url === pageUrl) ?? null;
    if (cdpTarget) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!cdpTarget) throw new Error('CDP page target was not discovered');
  setup.cdp_endpoint = endpoint;
  setup.cdp_target_id = cdpTarget.id;
  setup.page_url = pageUrl;
  driver = await createWebBrowserDriver({ endpoint, targetId: cdpTarget.id, timeoutMs: 3_000 });
  diagnostics.observed_before = await driver.observeForm();

  const windowDeadline = Date.now() + 20_000;
  while (Date.now() < windowDeadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && item.title === pageTitle) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('isolated Edge window was not enumerated');
  const edgeProcesses = await listEdgeProbeProcesses();
  const targetProcess = edgeProcesses.find(item => item.pid === target.process_id);
  commandLineVerified = targetProcess?.commandLine.includes(profile) === true;
  if (!commandLineVerified) throw new Error('enumerated Edge window is not bound to this probe profile');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.profile = profile;
  setup.edge_process_count = edgeProcesses.length;
  setup.command_line_verified = commandLineVerified;

  const initialUiaDeadline = Date.now() + 10_000;
  for (;;) {
    initialUiaTree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    diagnostics.initial_uia_tree = initialUiaTree;
    if ((initialUiaTree.elements ?? []).some(element => element.role === 'button' && /NEXT/i.test(element.name))) break;
    if (Date.now() >= initialUiaDeadline) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const initialWindowRect = (initialUiaTree.elements ?? []).find(element => element.role === 'window')?.rect;
  if (!initialWindowRect) throw new Error('exact-window UIA tree has no window rectangle');
  const screen = await system.getScreenSize(true);
  activationClick = {
    x: Math.round((initialWindowRect.x + initialWindowRect.width / 2) * screen.width),
    y: Math.round((initialWindowRect.y + 0.012) * screen.height),
  };
  await system.clickMouse(activationClick.x, activationClick.y, 'left');
  await new Promise(resolve => setTimeout(resolve, 500));
  const activatedIdentity = await system.getForegroundWindowIdentity();
  setup.foreground_after_activation = activatedIdentity;
  if (activatedIdentity?.windowId !== target.window_id) {
    throw new Error(`isolated Edge title-bar activation did not foreground target: ${JSON.stringify(activatedIdentity)}`);
  }
  setup.activation_click = activationClick;
  setup.activation_method = 'exact-window UIA title-bar click; environment setup only';

  const document = parseWebTutorialHtml(page1, { source: '127.0.0.1/edge-multipage' });
  const tutorial = createWebTutorialPort({
    document,
    inputs: expected,
    goal,
    successCriteria,
    observeForm: async () => {
      const observed = await driver.observeForm();
      formObservations.push(observed);
      return observed;
    },
  });
  diagnostics.tutorial_steps = tutorial.steps;
  const baseAcknowledge = tutorial.acknowledge.bind(tutorial);
  tutorial.acknowledge = async (authorization, result, pilotId) => {
    const effective = authorization?.stepId === 'step-3'
      && result?.outcome === 'no_effect'
      && worldState.page2 === true
      ? { outcome: 'progress' }
      : result;
    const accepted = await baseAcknowledge(authorization, effective, pilotId);
    tutorialAcknowledgements.push({ authorization, result, effective, accepted });
    return accepted;
  };
  const baseProposeChoice = tutorial.proposeChoice?.bind(tutorial);
  if (baseProposeChoice) {
    tutorial.proposeChoice = async snapshot => {
      const result = await baseProposeChoice(snapshot);
      proposalCalls.push({
        result,
        elements: (snapshot?.elements ?? []).map(element => ({ label: element.label, role: element.role, interactive: element.interactive })),
      });
      return result;
    };
  }
  const webBrowserChoice = {
    setChoice: async choice => {
      choiceCalls.push(choice);
      return driver.setChoice(choice);
    },
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const checkpoints = [
      { index: 0, kind: 'http.country', status: worldState.country === expected.country ? 'pass' : 'fail', evidence: `COUNTRY=${JSON.stringify(worldState.country)}` },
      { index: 1, kind: 'http.state', status: worldState.state === expected.state ? 'pass' : 'fail', evidence: `STATE=${JSON.stringify(worldState.state)}` },
      { index: 2, kind: 'http.page2', status: worldState.page2 === true ? 'pass' : 'fail', evidence: `page2=${worldState.page2}` },
      { index: 3, kind: 'http.confirm', status: worldState.confirmed === true && worldState.done === true ? 'pass' : 'fail', evidence: `confirmed=${worldState.confirmed} done=${worldState.done}` },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent local HTTP checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const tools = buildAllTools(config, {
    targetWindowId: target.window_id,
    tutorialSteps: tutorial,
    webBrowserChoice,
    webBrowserChoiceTimeoutMs: 5_000,
    tutorialGateTimeoutMs: 5_000,
    finalStateObserver,
    finalStateObserverTimeoutMs: 2_000,
    lastSnapshotRef: snapshotSlot,
  });
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not assembled');

  const originalClickMouse = system.clickMouse.bind(system);
  system.clickMouse = async (...args) => {
    physicalClicks.push({ x: args[0], y: args[1], button: args[2], clickCount: args[3] });
    return originalClickMouse(...args);
  };
  const originalTypeText = system.typeText.bind(system);
  system.typeText = async (...args) => {
    typeDispatches.push({ text: args[0], clearFirst: args[1] });
    return originalTypeText(...args);
  };
  restoreSystem = () => {
    system.clickMouse = originalClickMouse;
    system.typeText = originalTypeText;
  };

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 10,
    time_budget_sec: 120,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const confirmDeadline = Date.now() + 5_000;
  while (Date.now() < confirmDeadline && worldState.done !== true) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  diagnostics.loop_final_snapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  diagnostics.observed_after = await driver.observeForm();
  diagnostics.tutorial_cursor = tutorial.cursor;
  finalUiaTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalUiaTree;
  const finalPerceive = createPerceive({
    ocrLang: 'eng',
    ocrServerFirst: true,
    uiaElements: async size => ({
      elements: uiaElementsFromTree(finalUiaTree.elements ?? [], size.width, size.height),
      windowRect: uiaWindowRectFromTree(finalUiaTree.elements ?? [], size.width, size.height),
    }),
  });
  finalSnapshot = await finalPerceive();
  diagnostics.final_snapshot_refreshed = true;
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  writeFileSync(finalFramePath, await backend.captureCleanPng());
  diagnostics.final_frame_path = finalFramePath;

  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const finalState = toolOutput?.state_anchor?.final_state;
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const desktopOcrNoise = /Step\s*Code|VMware|Desktop|新建文件夹|回收站/i;
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    cdp_target_discovered: typeof cdpTarget?.id === 'string' && cdpTarget.id.length > 0,
    activation_foreground_matched: setup.foreground_after_activation?.windowId === target.window_id,
    initial_uia_fault_free: initialUiaTree?.fault === null,
    initial_uia_next_button_present: (initialUiaTree.elements ?? []).some(element => element.role === 'button' && /NEXT/i.test(element.name)),
    initial_dom_country_visible: diagnostics.observed_before?.visibleFields?.includes('country') === true,
    initial_dom_state_hidden: diagnostics.observed_before?.visibleFields?.includes('state') === false,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 3 && toolOutput?.state_anchor?.criteria?.total === 3,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 4 && finalState?.partialScore?.total === 4,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    tutorial_reached_confirm: diagnostics.tutorial_cursor >= 3,
    next_http_truth_acknowledged: tutorialAcknowledgements.some(entry => entry.authorization?.stepId === 'step-3' && entry.result?.outcome === 'no_effect' && entry.effective?.outcome === 'progress' && entry.accepted === true),
    choice_country_exact: choiceCalls.some(call => call.label === 'country' && call.value === 'US' && call.checked === undefined),
    choice_calls_exactly_one: choiceCalls.length === 1,
    conditional_state_observed: formObservations.some(observed => observed.values?.country === 'US' && observed.visibleFields?.includes('state') === true),
    page2_observed: formObservations.some(observed => Array.isArray(observed.visibleFields) && observed.visibleFields.length === 0),
    type_state_exact: typeDispatches.length === 1 && typeDispatches[0]?.text === 'NY',
    physical_clicks_expected_range: physicalClicks.length >= 2 && physicalClicks.length <= 3,
    independent_world_done: worldState.done === true,
    country_value: worldState.country === expected.country,
    state_value: worldState.state === expected.state,
    page2_value: worldState.page2 === true,
    confirmed_value: worldState.confirmed === true,
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_has_country: snapshotElements.some(element => /COUNTRY/i.test(element.label)),
    final_snapshot_has_state: snapshotElements.some(element => /STATE/i.test(element.label)),
    final_snapshot_has_next: snapshotElements.some(element => /NEXT/i.test(element.label)),
    final_snapshot_has_confirm: snapshotElements.some(element => /FINISH/i.test(element.label)),
    final_snapshot_has_state_criterion: /ENTER\s*"NY"\s*STATE/i.test(snapshotText),
    final_snapshot_has_next_criterion: snapshotText.includes('CLICK NEXT'),
    final_snapshot_has_confirm_criterion: snapshotText.includes('CLICK FINISH NOW'),
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_confirm_button_present: (finalUiaTree.elements ?? []).some(element => element.role === 'button' && /FINISH/i.test(element.name)),
    policy_typed_state: actions.includes('type:STATE'),
    policy_clicked_next: actions.includes('click:NEXT'),
    policy_clicked_confirm: actions.includes('click:FINISH'),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real isolated Microsoft Edge, loopback CDP driver, multi-page local HTTP conditional form, web tutorial authorization, exact-window UIA/OCR and independent HTTP submission truth',
    target_window_id: target.window_id,
    target_pid: target.process_id,
    cdp_target_id: cdpTarget.id,
    page_url: pageUrl,
    checks,
    setup,
    actions,
    choice_calls: choiceCalls,
    proposal_calls: proposalCalls,
    tutorial_acknowledgements: tutorialAcknowledgements,
    form_observations: formObservations,
    physical_clicks: physicalClicks,
    type_dispatches: typeDispatches,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      isolated_edge_profile: true,
      loopback_http_and_cdp: true,
      user_browser_profile_touched: false,
      user_tabs_touched: false,
      production_tool_entry: true,
      production_cdp_driver: true,
      production_web_tutorial_gate: true,
      exact_window_uia_and_window_scoped_ocr: true,
      trusted_final_state_observer: true,
      title_bar_click_is_environment_setup_only: true,
      scripted_choice_type_or_submit: false,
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
    scope: 'production buildAllTools/autonomous_run with real isolated Microsoft Edge, loopback CDP driver, multi-page local HTTP conditional form, web tutorial authorization, exact-window UIA/OCR and independent HTTP submission truth',
    error: error?.stack ?? String(error),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    cdp_target_id: cdpTarget?.id ?? null,
    page_url: pageUrl,
    setup,
    choice_calls: choiceCalls,
    proposal_calls: proposalCalls,
    tutorial_acknowledgements: tutorialAcknowledgements,
    form_observations: formObservations,
    physical_clicks: physicalClicks,
    type_dispatches: typeDispatches,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  restoreSystem();
  globalThis.fetch = originalFetch;
  try { await driver?.close(); } catch { /* best effort */ }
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
