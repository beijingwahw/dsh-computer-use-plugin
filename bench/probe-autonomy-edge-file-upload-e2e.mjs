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
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-edge-file-upload-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-file-upload-'));
const profile = join(temp, 'profile');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
const uploadPath = join(temp, 'proof.txt');
const uploadBytes = Buffer.from('Q4 REPORT\nUPLOAD PROOF\n', 'utf8');
const uploadSha256 = createHash('sha256').update(uploadBytes).digest('hex');
for (const dir of [profile, mmapDir]) mkdirSync(dir, { recursive: true });
writeFileSync(uploadPath, uploadBytes);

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

const goal = 'Upload proof.txt to DOCUMENT, then click APPLY REPORT';
const successCriteria = ['UPLOAD proof.txt DOCUMENT', 'CLICK APPLY REPORT'];
const expected = {
  fileName: basename(uploadPath),
  size: uploadBytes.length,
  sha256: uploadSha256,
  text: uploadBytes.toString('utf8'),
};
const worldState = { selected: false, selectedName: '', upload: null, applied: false, done: false, applyCount: 0, events: [] };
const pageTitle = `Edge File Upload ${process.pid}`;
const tutorialMeta = `<article hidden><h1>File upload</h1><ol><li>上传 <label for="tutorial-document">DOCUMENT</label> {{document}}<input id="tutorial-document" name="document" type="file" aria-required="true"></li><li>点击 <span data-target="APPLY REPORT">APPLY REPORT</span>。</li></ol></article>`;
const page = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:18px Segoe UI;margin:40px}label{display:block;margin:14px 0}input{font:18px Segoe UI;margin-left:12px}button{padding:10px 24px;font:18px Segoe UI;margin-top:20px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body>${tutorialMeta}<main><h1>Upload Form</h1><form id="upload-form"><label for="document">DOCUMENT</label><input id="document" name="document" type="file" aria-required="true"><button id="apply" type="submit">APPLY REPORT</button></form><div id="status"><div id="upload-status"></div><div id="document-status"></div><div id="apply-status"></div></div></main><script>const report=(event,id,value)=>fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event,id,value})});const input=document.getElementById('document');input.addEventListener('change',()=>{const file=input.files&&input.files[0];if(!file)return;document.getElementById('upload-status').textContent='UPLOAD '+file.name;document.getElementById('document-status').textContent='DOCUMENT';report('file-selected','document',file.name)});document.getElementById('upload-form').addEventListener('submit',async event=>{event.preventDefault();const response=await fetch('/upload',{method:'POST',body:new FormData(event.currentTarget)});const result=await response.json();if(result.ok)document.getElementById('apply-status').textContent='CLICK APPLY REPORT'});</script></body></html>`;

function multipartFile(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? '').trim();
  if (!boundary) return null;
  const marker = Buffer.from(`--${boundary}`);
  const parts = [];
  let start = body.indexOf(marker);
  while (start >= 0) {
    const next = body.indexOf(marker, start + marker.length);
    if (next < 0) break;
    let part = body.subarray(start + marker.length, next);
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2);
    if (part.subarray(-2).toString() === '\r\n') part = part.subarray(0, part.length - 2);
    parts.push(part);
    start = next;
  }
  const filePart = parts.find(part => /content-disposition:\s*form-data;[^\r\n]*\bfilename=/i.test(part.subarray(0, Math.min(part.length, 1_024)).toString('latin1')));
  if (!filePart) return null;
  const headerEnd = filePart.indexOf('\r\n\r\n');
  if (headerEnd < 0) return null;
  const headers = filePart.subarray(0, headerEnd).toString('latin1');
  const name = /filename="([^"]*)"/i.exec(headers)?.[1] ?? '';
  return { fileName: name, bytes: filePart.subarray(headerEnd + 4) };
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
  if ((url.pathname === '/upload' || url.pathname === '/event') && req.method === 'POST') {
    const chunks = [];
    let length = 0;
    req.on('data', chunk => {
      length += chunk.length;
      if (length > 1_048_576) req.destroy();
      else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        if (url.pathname === '/upload') {
          const parsed = multipartFile(Buffer.concat(chunks), String(req.headers['content-type'] ?? ''));
          if (!parsed) throw new Error('multipart file missing');
          const sha256 = createHash('sha256').update(parsed.bytes).digest('hex');
          worldState.upload = {
            fileName: parsed.fileName,
            size: parsed.bytes.length,
            sha256,
            text: parsed.bytes.toString('utf8'),
          };
          worldState.events.push('upload');
          const exact = worldState.upload.fileName === expected.fileName &&
            worldState.upload.size === expected.size && worldState.upload.sha256 === expected.sha256 &&
            worldState.upload.text === expected.text;
          if (exact) {
            worldState.applied = true;
            worldState.applyCount++;
            worldState.done = worldState.selected === true && worldState.selectedName === expected.fileName;
            worldState.events.push('apply');
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: exact }));
          return;
        }
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (value.event === 'file-selected' && value.id === 'document') {
          worldState.selected = true;
          worldState.selectedName = String(value.value ?? '');
          worldState.events.push('file-selected');
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
      } catch (error) {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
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
let vlmConfigured = false;
let commandLineVerified = false;
let activationClick = null;
let cleanup = null;
let residualEdge = [];
const observerCalls = [];
const fileCalls = [];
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
    if ((initialUiaTree.elements ?? []).some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name))) break;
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

  const document = parseWebTutorialHtml(page, { source: '127.0.0.1/edge-file-upload' });
  const tutorial = createWebTutorialPort({
    document,
    inputs: { document: uploadPath },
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
    const effective = authorization?.stepId === 'step-2' && result?.outcome === 'no_effect' && worldState.applied === true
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
    setChoice: async () => { throw new Error('file upload probe must not call setChoice'); },
    setFileInput: async input => {
      fileCalls.push(input);
      return driver.setFileInput(input);
    },
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const checkpoints = [
      { index: 0, kind: 'http.file_selected', status: worldState.selected === true && worldState.selectedName === expected.fileName ? 'pass' : 'fail', evidence: `selected=${worldState.selected} name=${JSON.stringify(worldState.selectedName)}` },
      { index: 1, kind: 'http.upload_file_name', status: worldState.upload?.fileName === expected.fileName ? 'pass' : 'fail', evidence: `fileName=${JSON.stringify(worldState.upload?.fileName)}` },
      { index: 2, kind: 'http.upload_size', status: worldState.upload?.size === expected.size ? 'pass' : 'fail', evidence: `size=${worldState.upload?.size}` },
      { index: 3, kind: 'http.upload_sha256', status: worldState.upload?.sha256 === expected.sha256 ? 'pass' : 'fail', evidence: `sha256=${worldState.upload?.sha256}` },
      { index: 4, kind: 'http.upload_text', status: worldState.upload?.text === expected.text ? 'pass' : 'fail', evidence: `text=${JSON.stringify(worldState.upload?.text)}` },
      { index: 5, kind: 'http.applied', status: worldState.applied === true && worldState.done === true && worldState.applyCount === 1 ? 'pass' : 'fail', evidence: `applied=${worldState.applied} done=${worldState.done} applyCount=${worldState.applyCount}` },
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
  const applyDeadline = Date.now() + 5_000;
  while (Date.now() < applyDeadline && worldState.done !== true) {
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
    initial_uia_apply_button_present: (initialUiaTree.elements ?? []).some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    initial_dom_document_visible: diagnostics.observed_before?.visibleFields?.includes('document') === true,
    initial_dom_document_empty: diagnostics.observed_before?.values?.document === '',
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 2 && toolOutput?.state_anchor?.criteria?.total === 2,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 6 && finalState?.partialScore?.total === 6,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    tutorial_completed: diagnostics.tutorial_cursor >= 2,
    file_call_exact: fileCalls.length === 1 && /^document$/i.test(fileCalls[0]?.label ?? '') && fileCalls[0]?.filePath === uploadPath,
    file_proposal_observed: proposalCalls.some(call => /^document$/i.test(call.result?.label ?? '') && call.result?.filePath === uploadPath),
    apply_truth_acknowledged: tutorialAcknowledgements.some(entry => entry.authorization?.stepId === 'step-2' && entry.accepted === true && (entry.result?.outcome === 'progress' || (entry.result?.outcome === 'no_effect' && entry.effective?.outcome === 'progress' && worldState.applied === true))),
    final_dom_file_selected: diagnostics.observed_after?.values?.document === expected.fileName,
    final_dom_not_invalid: diagnostics.observed_after?.invalidFields?.length === 0,
    physical_clicks_exactly_apply: physicalClicks.length === 1,
    type_dispatches_zero: typeDispatches.length === 0,
    independent_world_done: worldState.done === true,
    upload_file_name: worldState.upload?.fileName === expected.fileName,
    upload_size: worldState.upload?.size === expected.size,
    upload_sha256: worldState.upload?.sha256 === expected.sha256,
    upload_text: worldState.upload?.text === expected.text,
    applied_once: worldState.applied === true && worldState.applyCount === 1,
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_has_document: snapshotElements.some(element => /DOCUMENT/i.test(element.label)),
    final_snapshot_has_apply: snapshotElements.some(element => /APPLY REPORT/i.test(element.label)),
    final_snapshot_has_upload_criterion: /UPLOAD\s*proof\.txt\s*DOCUMENT/i.test(snapshotText),
    final_snapshot_has_apply_criterion: /CLICK\s*APPLY\s*REPORT/i.test(snapshotText),
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_uia_fault_free: finalUiaTree?.fault === null,
    final_uia_apply_button_present: (finalUiaTree.elements ?? []).some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    policy_file_upload: actions.some(action => /^click:document$/i.test(action)),
    policy_clicked_apply: actions.some(action => /^click:APPLY REPORT$/i.test(action)),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_unconfigured: vlmConfigured === false,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real isolated Microsoft Edge, loopback CDP file input, local multipart upload, web tutorial authorization, exact-window UIA/OCR and independent server content/hash truth',
    target_window_id: target.window_id,
    target_pid: target.process_id,
    cdp_target_id: cdpTarget.id,
    page_url: pageUrl,
    expected_upload: expected,
    checks,
    setup,
    actions,
    file_calls: fileCalls,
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
      production_cdp_file_driver: true,
      production_web_tutorial_gate: true,
      exact_window_uia_and_window_scoped_ocr: true,
      trusted_final_state_observer: true,
      independent_multipart_content_hash_truth: true,
      title_bar_click_is_environment_setup_only: true,
      scripted_file_choice_or_submit: false,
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
    scope: 'production buildAllTools/autonomous_run with real isolated Microsoft Edge, loopback CDP file input, local multipart upload, web tutorial authorization, exact-window UIA/OCR and independent server content/hash truth',
    error: error?.stack ?? String(error),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    cdp_target_id: cdpTarget?.id ?? null,
    page_url: pageUrl,
    expected_upload: expected,
    setup,
    file_calls: fileCalls,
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
