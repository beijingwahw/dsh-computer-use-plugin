import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-edge-file-download-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-file-download-'));
const profile = join(temp, 'profile');
const downloadDir = join(temp, 'downloads');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
const downloadPath = join(downloadDir, 'downloaded-report.txt');
const downloadBytes = Buffer.from('Q4 REPORT\nDOWNLOAD PROOF\n', 'utf8');
const downloadSha256 = createHash('sha256').update(downloadBytes).digest('hex');
for (const dir of [profile, downloadDir, mmapDir]) mkdirSync(dir, { recursive: true });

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

const goal = 'Click GET REPORT and save the report file';
const successCriteria = ['CLICK GET REPORT'];
const expected = {
  fileName: basename(downloadPath),
  size: downloadBytes.length,
  sha256: downloadSha256,
  text: downloadBytes.toString('utf8'),
};
const worldState = { clicked: false, done: false, events: [] };
const pageTitle = `Edge File Download ${process.pid}`;
const tutorialMeta = `<article hidden><h1>File download</h1><ol><li>点击 <span data-target="GET REPORT">GET REPORT</span>。</li></ol></article>`;
const page = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:18px Segoe UI;margin:40px}button{padding:10px 24px;font:18px Segoe UI;margin-top:20px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body>${tutorialMeta}<main><h1>Download Form</h1><button id="download" type="button">GET REPORT</button><div id="status"></div></main><script>const report=(event,id,value)=>fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event,id,value})});document.getElementById('download').addEventListener('click',()=>{const anchor=document.createElement('a');anchor.href='/download';anchor.download='downloaded-report.txt';document.body.appendChild(anchor);anchor.click();anchor.remove();document.getElementById('status').textContent='CLICK GET REPORT';report('download-clicked','download','downloaded-report.txt')});</script></body></html>`;

function readDownloadTruth() {
  if (!existsSync(downloadPath)) return { exists: false, fileName: expected.fileName, size: 0, sha256: '', text: '', exact: false };
  const bytes = readFileSync(downloadPath);
  const truth = {
    exists: true,
    fileName: basename(downloadPath),
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    text: bytes.toString('utf8'),
  };
  return {
    ...truth,
    exact: truth.fileName === expected.fileName && truth.size === expected.size &&
      truth.sha256 === expected.sha256 && truth.text === expected.text,
  };
}

async function waitForDownloadTruth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const truth = readDownloadTruth();
    if (truth.exact) return truth;
    if (Date.now() >= deadline) return truth;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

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
  if (url.pathname === '/download') {
    res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': 'attachment; filename="downloaded-report.txt"',
      'cache-control': 'no-store',
    });
    res.end(downloadBytes);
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
        if (value.event === 'download-clicked' && value.id === 'download') {
          worldState.clicked = true;
          worldState.events.push('download-clicked');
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
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page);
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
let downloadTruth = null;
let vlmConfigured = false;
let commandLineVerified = false;
let activationClick = null;
let cleanup = null;
let residualEdge = [];
const observerCalls = [];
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
  await driver.configureDownload(downloadDir);
  setup.download_directory = downloadDir;
  setup.download_configured = true;
  diagnostics.observed_before = await driver.observeForm();
  diagnostics.download_truth_before = readDownloadTruth();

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
    if ((initialUiaTree.elements ?? []).some(element => element.role === 'button' && /GET REPORT/i.test(element.name))) break;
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

  const document = parseWebTutorialHtml(page, { source: '127.0.0.1/edge-file-download' });
  const tutorial = createWebTutorialPort({
    document,
    inputs: {},
    goal,
    successCriteria,
    observeForm: async () => driver.observeForm(),
  });
  diagnostics.tutorial_steps = tutorial.steps;
  const baseAcknowledge = tutorial.acknowledge.bind(tutorial);
  tutorial.acknowledge = async (authorization, result, pilotId) => {
    const truth = authorization?.stepId === 'step-1' && result?.outcome === 'no_effect'
      ? await waitForDownloadTruth(3_000)
      : null;
    const effective = truth?.exact === true ? { outcome: 'progress' } : result;
    const accepted = await baseAcknowledge(authorization, effective, pilotId);
    tutorialAcknowledgements.push({ authorization, result, truth, effective, accepted });
    return accepted;
  };

  const finalStateObserver = async request => {
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const truth = await waitForDownloadTruth(4_000);
    observerCalls.push({ request, observedAt: Date.now(), truth });
    const checkpoints = [
      { index: 0, kind: 'http.download_clicked', status: worldState.clicked === true ? 'pass' : 'fail', evidence: `clicked=${worldState.clicked}` },
      { index: 1, kind: 'file.exists', status: truth.exists === true ? 'pass' : 'fail', evidence: `exists=${truth.exists}` },
      { index: 2, kind: 'file.size', status: truth.size === expected.size ? 'pass' : 'fail', evidence: `size=${truth.size}` },
      { index: 3, kind: 'file.sha256', status: truth.sha256 === expected.sha256 ? 'pass' : 'fail', evidence: `sha256=${truth.sha256}` },
      { index: 4, kind: 'file.text', status: truth.text === expected.text ? 'pass' : 'fail', evidence: `text=${JSON.stringify(truth.text)}` },
      { index: 5, kind: 'file.name', status: truth.fileName === expected.fileName ? 'pass' : 'fail', evidence: `fileName=${JSON.stringify(truth.fileName)}` },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent downloaded-file checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const tools = buildAllTools(config, {
    targetWindowId: target.window_id,
    tutorialSteps: tutorial,
    finalStateObserver,
    finalStateObserverTimeoutMs: 5_000,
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
  downloadTruth = await waitForDownloadTruth(5_000);
  worldState.done = downloadTruth.exact;
  diagnostics.loop_final_snapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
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
    download_directory_configured: setup.download_configured === true && setup.download_directory === downloadDir,
    activation_foreground_matched: setup.foreground_after_activation?.windowId === target.window_id,
    initial_uia_fault_free: initialUiaTree?.fault === null,
    initial_uia_download_button_present: (initialUiaTree.elements ?? []).some(element => element.role === 'button' && /GET REPORT/i.test(element.name)),
    initial_download_absent: diagnostics.download_truth_before?.exists === false,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 1 && toolOutput?.state_anchor?.criteria?.total === 1,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 6 && finalState?.partialScore?.total === 6,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    tutorial_completed: diagnostics.tutorial_cursor >= 1,
    download_truth_acknowledged: tutorialAcknowledgements.some(entry => entry.authorization?.stepId === 'step-1' && entry.accepted === true && (entry.result?.outcome === 'progress' || (entry.result?.outcome === 'no_effect' && entry.truth?.exact === true && entry.effective?.outcome === 'progress'))),
    physical_clicks_exactly_download: physicalClicks.length === 1,
    type_dispatches_zero: typeDispatches.length === 0,
    http_download_clicked: worldState.clicked === true,
    file_exists: downloadTruth?.exists === true,
    file_name: downloadTruth?.fileName === expected.fileName,
    file_size: downloadTruth?.size === expected.size,
    file_sha256: downloadTruth?.sha256 === expected.sha256,
    file_text: downloadTruth?.text === expected.text,
    independent_world_done: worldState.done === true && downloadTruth?.exact === true,
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_has_download: snapshotElements.some(element => /GET REPORT/i.test(element.label)),
    final_snapshot_has_criterion: /CLICK\s*GET\s*REPORT/i.test(snapshotText),
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_download_button_present: (finalUiaTree.elements ?? []).some(element => element.role === 'button' && /GET REPORT/i.test(element.name)),
    policy_clicked_download: actions.some(action => /^click:GET REPORT$/i.test(action)),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real isolated Microsoft Edge, loopback CDP download configuration, local HTTP attachment, web tutorial authorization, exact-window UIA/OCR and independent downloaded-file content/hash truth',
    target_window_id: target.window_id,
    target_pid: target.process_id,
    cdp_target_id: cdpTarget.id,
    page_url: pageUrl,
    expected_download: expected,
    checks,
    setup,
    actions,
    tutorial_acknowledgements: tutorialAcknowledgements,
    physical_clicks: physicalClicks,
    type_dispatches: typeDispatches,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    download_truth: downloadTruth,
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
      production_cdp_download_configuration: true,
      production_web_tutorial_gate: true,
      exact_window_uia_and_window_scoped_ocr: true,
      trusted_final_state_observer: true,
      independent_downloaded_file_content_hash_truth: true,
      title_bar_click_is_environment_setup_only: true,
      scripted_download_click: false,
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
    scope: 'production buildAllTools/autonomous_run with real isolated Microsoft Edge, loopback CDP download configuration, local HTTP attachment, web tutorial authorization, exact-window UIA/OCR and independent downloaded-file content/hash truth',
    error: error?.stack ?? String(error),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    cdp_target_id: cdpTarget?.id ?? null,
    page_url: pageUrl,
    expected_download: expected,
    setup,
    tutorial_acknowledgements: tutorialAcknowledgements,
    physical_clicks: physicalClicks,
    type_dispatches: typeDispatches,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
    download_truth: downloadTruth,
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
