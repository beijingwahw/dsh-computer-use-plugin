import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-edge-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-vlm-'));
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

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  return url;
}

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  if (typeof secret === 'string' && secret !== '') text = text.split(secret).join('[REDACTED]');
  return text.replace(/(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]')
    .replace(/\s+/g, ' ').trim().slice(0, 500);
}

function sumUsage(records) {
  return records.reduce((acc, rec) => ({
    promptTokens: acc.promptTokens + (Number(rec?.promptTokens) || 0),
    completionTokens: acc.completionTokens + (Number(rec?.completionTokens) || 0),
  }), { promptTokens: 0, completionTokens: 0 });
}

const goal = 'Enter "Q4 REPORT" into REPORT NAME, "Alice" into OWNER, and "Ready" into NOTE then click APPLY REPORT';
const successCriteria = [
  'ENTER "Q4 REPORT" REPORT NAME',
  'ENTER "Alice" OWNER',
  'ENTER "Ready" NOTE',
  'CLICK APPLY REPORT',
];
const expected = { report: 'Q4 REPORT', owner: 'Alice', note: 'Ready' };
const worldState = { report: '', owner: '', note: '', applied: false, done: false, applyCount: 0, events: [] };
const pageTitle = `Edge Autonomy Form ${process.pid}`;
const html = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:18px Segoe UI;margin:40px}label{display:block;margin:18px 0 6px}input,textarea{width:520px;padding:10px;font:18px Segoe UI}button{padding:12px 28px;font:18px Segoe UI;margin-top:24px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body><h1>Local Autonomy Form</h1><label>REPORT NAME<input id="report"></label><label>OWNER<input id="owner"></label><label>NOTE<textarea id="note"></textarea></label><button id="apply">APPLY REPORT</button><div id="status"></div><script>const status=document.getElementById('status');const mark=t=>{if(!status.textContent.includes(t))status.textContent+=(status.textContent?'\\n':'')+t};const reportEvent=(event,id,value)=>fetch('/event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({event,id,value})});for(const id of ['report','owner','note']){const el=document.getElementById(id);el.addEventListener('focus',()=>reportEvent('focus',id,el.value));el.addEventListener('input',()=>reportEvent('input',id,el.value))}document.getElementById('report').oninput=e=>{if(e.target.value==='Q4 REPORT')mark('ENTER "Q4 REPORT"\\nREPORT NAME')};document.getElementById('owner').oninput=e=>{if(e.target.value==='Alice')mark('ENTER "Alice"\\nOWNER')};document.getElementById('note').oninput=e=>{if(e.target.value==='Ready')mark('ENTER "Ready"\\nNOTE')};document.getElementById('apply').onclick=async()=>{const payload={report:document.getElementById('report').value,owner:document.getElementById('owner').value,note:document.getElementById('note').value};const response=await fetch('/apply',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});if(response.ok)mark('CLICK APPLY REPORT')};</script></body></html>`;

const server = createServer((req, res) => {
  if (req.url === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.url === '/state') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(worldState));
    return;
  }
  if (req.url === '/event' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(body);
        const id = String(value.id ?? '');
        const event = String(value.event ?? '');
        if (['report', 'owner', 'note'].includes(id) && ['focus', 'input'].includes(event)) {
          if (event === 'input' && ['report', 'owner', 'note'].includes(id)) worldState[id] = String(value.value ?? '');
          worldState.events.push(`${event}:${id}`);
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
  if (req.url === '/apply' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(body);
        worldState.report = String(value.report ?? '');
        worldState.owner = String(value.owner ?? '');
        worldState.note = String(value.note ?? '');
        worldState.applied = true;
        worldState.done = worldState.report === expected.report
          && worldState.owner === expected.owner
          && worldState.note === expected.note;
        worldState.applyCount += 1;
        worldState.events.push('apply');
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
  res.end(html);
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
  '--window-size=1200,800',
  '--force-device-scale-factor=1',
  `--app=${pageUrl}`,
];
const launchScript = `Start-Process -FilePath '${EDGE.replace(/'/g, "''")}' -ArgumentList '${edgeArgs.map(arg => arg.replace(/'/g, "''")).join(' ')}'`;
const edgeLauncher = childProcess.spawn('powershell.exe', ['-NoProfile', '-Command', launchScript], { stdio: 'ignore' });

let backend;
let textReader;
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let vlmClient = null;
let vlmCropBox = null;
let vlmRequestCount = 0;
const blockedVlmRequests = [];
const vlmMeter = [];
const vlmRecordings = [];
const vlmCropRequests = [];
let commandLineVerified = false;
let activationClick = null;
let cleanup = null;
let residualEdge = [];
const observerCalls = [];
const typeDispatches = [];
const clickDispatches = [];
const setup = {};
const diagnostics = {};
const perceptionSnapshots = [];
let latestSnapshot = null;
const snapshotSlot = {};
Object.defineProperty(snapshotSlot, 'current', {
  configurable: true,
  enumerable: true,
  get: () => latestSnapshot,
  set: value => {
    latestSnapshot = value ?? null;
    if (value === null) return;
    perceptionSnapshots.push({
      takenAt: value.takenAt ?? null,
      dhash: value.dhash ?? null,
      notes: Array.isArray(value.notes) ? [...value.notes] : [],
      elementCount: Array.isArray(value.elements) ? value.elements.length : 0,
    });
  },
});
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 8,
  autonomyTimeBudgetSec: 90,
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

async function centerPointerForProbe(width, height) {
  const x = Math.floor(width / 2);
  const y = Math.floor(height / 2);
  const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class DshProbeCursor { [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); }'; if (-not [DshProbeCursor]::SetCursorPos(${x}, ${y})) { throw 'SetCursorPos failed' }`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
  return { x, y, method: 'win32-set-cursor-pos-probe-setup' };
}

async function stopEdgeProbeProcesses() {
  const killed = [];
  const processes = await listEdgeProbeProcesses();
  for (const row of processes) {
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
    import('../dist/autonomy/runtime.perceive.js'),
    import('../dist/textReader.js'),
    import('../dist/tools/listWindows.js'),
    import('../dist/vlm/connection.js'),
    import('../dist/vlm/grounding.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { GlmClient, resetGlmClient } = modules[4];
  const { makeDefaultReadWords } = modules[5];
  textReader = modules[6];
  const { listWindowsTool } = modules[7];
  const { ConnectionStore } = modules[8];
  const { groundElements } = modules[9];
  const originalTypeText = system.typeText.bind(system);
  system.typeText = async (...args) => {
    const entry = { text: args[0], clearFirst: args[1], surface: args[2], expectedWindowId: args[4] };
    try {
      const result = await originalTypeText(...args);
      typeDispatches.push({ ...entry, result });
      return result;
    } catch (error) {
      typeDispatches.push({ ...entry, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
  const originalClickMouse = system.clickMouse.bind(system);
  system.clickMouse = async (...args) => {
    const entry = { x: args[0], y: args[1], button: args[2], clickCount: args[3], expectedWindowId: args[6] };
    try {
      const result = await originalClickMouse(...args);
      clickDispatches.push({ ...entry, result });
      return result;
    } catch (error) {
      clickDispatches.push({ ...entry, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  };
  resetGlmClient();
  vlmConnection = new ConnectionStore().load();
  if (!vlmConnection?.apiKey) throw new Error('no saved VLM API key');
  vlmEndpoint = canonicalEndpoint(vlmConnection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
  const vlmFetchImpl = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    if (url.origin !== vlmEndpoint.origin || url.pathname !== CANONICAL_PATH) {
      blockedVlmRequests.push({ origin: url.origin, path: url.pathname });
      throw new Error('blocked non-canonical VLM endpoint');
    }
    vlmRequestCount++;
    return originalFetch(input, init);
  };
  const rawVlmClient = new GlmClient({
    platform: 'glm',
    apiKey: vlmConnection.apiKey,
    baseUrl: vlmEndpoint.toString(),
    model: vlmConnection.model ?? DEFAULT_MODEL,
    fetchImpl: vlmFetchImpl,
    meter: rec => vlmMeter.push(rec),
  });
  const recordVlmReply = (kind, req, reply) => {
    vlmRecordings.push({
      kind,
      ok: reply.ok === true,
      value: reply.value ?? null,
      textLength: typeof reply.text === 'string' ? reply.text.length : 0,
      error: reply.error ?? null,
      rawLength: typeof reply.raw === 'string' ? reply.raw.length : 0,
      promptLength: typeof req.prompt === 'string' ? req.prompt.length : 0,
      promptSha256: createHash('sha256').update(String(req.prompt ?? '')).digest('hex'),
      imageCount: Array.isArray(req.images) ? req.images.length : 0,
    });
  };
  vlmClient = {
    get configured() { return rawVlmClient.configured; },
    chat: async req => {
      const reply = await rawVlmClient.chat({ ...req, timeoutMs: 60_000, maxRetries: 0 });
      recordVlmReply('chat', req, reply);
      return reply;
    },
    chatJson: async req => {
      const reply = await rawVlmClient.chatJson({ ...req, timeoutMs: 60_000, maxRetries: 0 });
      recordVlmReply('chatJson', req, reply);
      return reply;
    },
  };
  vlmConfigured = vlmClient.configured === true;
  if (!vlmConfigured) throw new Error('saved VLM client is not configured');

  const inventoryDeadline = Date.now() + 20_000;
  while (Date.now() < inventoryDeadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    if (listed.status === 'SUCCESS') {
      target = (listed.state_anchor?.windows ?? []).find(item =>
        /msedge\.exe/i.test(item.process_name ?? '') && item.title === pageTitle) ?? null;
      if (target) break;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('isolated Edge form window was not enumerated');
  const edgeProcesses = await listEdgeProbeProcesses();
  const targetProcess = edgeProcesses.find(item => item.pid === target.process_id);
  commandLineVerified = targetProcess?.commandLine.includes(profile) === true;
  if (!commandLineVerified) {
    throw new Error('enumerated Edge window is not bound to this probe profile');
  }
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.profile = profile;
  setup.page_url = pageUrl;
  setup.edge_process_count = edgeProcesses.length;
  setup.command_line_verified = commandLineVerified;

  const uiaStarted = Date.now();
  initialTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.uia_tree = initialTree;
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const initialWindowRect = initialElements.find(element => element.role === 'window')?.rect;
  if (!initialWindowRect) throw new Error('exact-window UIA tree has no window rectangle');
  const screen = await system.getScreenSize(true);
  setup.screen_size = { width: screen.width, height: screen.height };
  setup.pointer_centered = await centerPointerForProbe(screen.width, screen.height);
  vlmCropBox = {
    x0: Math.max(0, Math.floor(initialWindowRect.x * screen.width)),
    y0: Math.max(0, Math.floor(initialWindowRect.y * screen.height)),
    x1: Math.min(screen.width, Math.ceil((initialWindowRect.x + initialWindowRect.width) * screen.width)),
    y1: Math.min(screen.height, Math.ceil((initialWindowRect.y + initialWindowRect.height) * screen.height)),
  };
  if (vlmCropBox.x1 <= vlmCropBox.x0 || vlmCropBox.y1 <= vlmCropBox.y0) {
    throw new Error('isolated Edge window crop is empty');
  }
  setup.vlm_crop_box = vlmCropBox;
  const frameCropBox = (frameWidth, frameHeight) => ({
    x0: Math.max(0, Math.floor(initialWindowRect.x * frameWidth)),
    y0: Math.max(0, Math.floor(initialWindowRect.y * frameHeight)),
    x1: Math.min(frameWidth, Math.ceil((initialWindowRect.x + initialWindowRect.width) * frameWidth)),
    y1: Math.min(frameHeight, Math.ceil((initialWindowRect.y + initialWindowRect.height) * frameHeight)),
  });
  const cropExtract = box => ({
    left: box.x0,
    top: box.y0,
    width: box.x1 - box.x0,
    height: box.y1 - box.y0,
  });
  activationClick = {
    x: Math.round((initialWindowRect.x + initialWindowRect.width / 2) * screen.width),
    y: Math.round((initialWindowRect.y + 0.012) * screen.height),
  };
  await system.clickMouse(activationClick.x, activationClick.y, 'left');
  await new Promise(resolve => setTimeout(resolve, 450));
  const activatedIdentity = await system.getForegroundWindowIdentity();
  setup.foreground_after_activation = activatedIdentity;
  if (activatedIdentity?.windowId !== target.window_id) {
    throw new Error(`isolated Edge title-bar activation did not foreground target: ${JSON.stringify(activatedIdentity)}`);
  }
  setup.activation_click = activationClick;
  setup.activation_method = 'exact-window UIA title-bar click; environment setup only';

  const frame = await backend.captureCleanPng();
  const frameMeta = await sharp(frame).metadata();
  if (!Number.isInteger(frameMeta.width) || !Number.isInteger(frameMeta.height)
      || frameMeta.width < 1 || frameMeta.height < 1) {
    throw new Error('diagnostic frame has invalid dimensions');
  }
  const diagnosticFrameCrop = frameCropBox(frameMeta.width, frameMeta.height);
  const diagnosticCrop = await sharp(frame)
    .extract(cropExtract(diagnosticFrameCrop))
    .png()
    .toBuffer();
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(diagnosticCrop);
  diagnostics.ocr_screen_crop_box = { ...vlmCropBox };
  diagnostics.ocr_frame_size = { width: frameMeta.width, height: frameMeta.height };
  diagnostics.ocr_frame_crop_box = diagnosticFrameCrop;
  diagnostics.ocr_words = words.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const checkpoints = [
      {
        index: 0,
        kind: 'http.report',
        status: worldState.report === expected.report ? 'pass' : 'fail',
        evidence: `local HTTP REPORT NAME value: ${JSON.stringify(worldState.report)}`,
      },
      {
        index: 1,
        kind: 'http.owner',
        status: worldState.owner === expected.owner ? 'pass' : 'fail',
        evidence: `local HTTP OWNER value: ${JSON.stringify(worldState.owner)}`,
      },
      {
        index: 2,
        kind: 'http.note',
        status: worldState.note === expected.note ? 'pass' : 'fail',
        evidence: `local HTTP NOTE value: ${JSON.stringify(worldState.note)}`,
      },
      {
        index: 3,
        kind: 'http.apply',
        status: worldState.applied === true ? 'pass' : 'fail',
        evidence: `local HTTP apply count: ${worldState.applyCount}`,
      },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent local HTTP state checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const groundVlm = async (buf, question) => {
    if (!vlmCropBox) return [];
    const meta = await sharp(buf).metadata();
    if (!Number.isInteger(meta.width) || !Number.isInteger(meta.height)
        || meta.width < 1 || meta.height < 1) {
      throw new Error('VLM perception frame has invalid dimensions');
    }
    const frameCrop = frameCropBox(meta.width, meta.height);
    const width = frameCrop.x1 - frameCrop.x0;
    const height = frameCrop.y1 - frameCrop.y0;
    if (width <= 0 || height <= 0) throw new Error('VLM window crop is empty');
    const crop = await sharp(buf)
      .extract(cropExtract(frameCrop))
      .png()
      .toBuffer();
    vlmCropRequests.push({
      frameWidth: meta.width,
      frameHeight: meta.height,
      screenCropBox: { ...vlmCropBox },
      frameCropBox: { ...frameCrop },
      width,
      height,
      sha256: createHash('sha256').update(crop).digest('hex'),
    });
    const result = await groundElements(crop, {
      client: vlmClient,
      verifyGate: false,
      width,
      height,
      ...(typeof question === 'string' && question.trim() !== '' ? { question } : {}),
    });
    if (!result.ok) return [];
    return result.elements.map(element => ({
      ...element,
      bbox: {
        x0: element.bbox.x0 + frameCrop.x0,
        y0: element.bbox.y0 + frameCrop.y0,
        x1: element.bbox.x1 + frameCrop.x0,
        y1: element.bbox.y1 + frameCrop.y0,
      },
      center: {
        x: element.center.x + frameCrop.x0,
        y: element.center.y + frameCrop.y0,
      },
    }));
  };

  const tools = buildAllTools(config, {
    targetWindowId: target.window_id,
    finalStateObserver,
    finalStateObserverTimeoutMs: 2_000,
    lastSnapshotRef: snapshotSlot,
    groundVlm,
  });
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not assembled');

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 8,
    time_budget_sec: 90,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const applyDeadline = Date.now() + 5_000;
  while (Date.now() < applyDeadline && worldState.done !== true) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  const finalFrameBuffer = await backend.captureCleanPng();
  const finalFrameMeta = await sharp(finalFrameBuffer).metadata();
  if (!Number.isInteger(finalFrameMeta.width) || !Number.isInteger(finalFrameMeta.height)
      || finalFrameMeta.width < 1 || finalFrameMeta.height < 1) {
    throw new Error('final frame has invalid dimensions');
  }
  const finalFrameCrop = frameCropBox(finalFrameMeta.width, finalFrameMeta.height);
  const finalFrame = await sharp(finalFrameBuffer)
    .extract(cropExtract(finalFrameCrop))
    .png()
    .toBuffer();
  writeFileSync(finalFramePath, finalFrame);
  diagnostics.final_frame_path = finalFramePath;
  diagnostics.final_screen_crop_box = { ...vlmCropBox };
  diagnostics.final_frame_size = { width: finalFrameMeta.width, height: finalFrameMeta.height };
  diagnostics.final_frame_crop_box = finalFrameCrop;
  diagnostics.final_uia_read_ms = await (async () => {
    const started = Date.now();
    diagnostics.final_uia_tree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    return Date.now() - started;
  })();

  const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const typedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'type')
    .map(step => compact(step.label));
  const clickedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'click')
    .map(step => compact(step.label));
  const finalState = toolOutput?.state_anchor?.final_state;
  const finalTreeElements = Array.isArray(diagnostics.final_uia_tree?.elements) ? diagnostics.final_uia_tree.elements : [];
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const desktopOcrNoise = /Step\s*Code|VMware|Desktop|新建文件夹|回收站/i;
  const sameBox = (a, b) => a?.x0 === b?.x0 && a?.y0 === b?.y0
    && a?.x1 === b?.x1 && a?.y1 === b?.y1;
  const diagnosticFrameSize = diagnostics.ocr_frame_size;
  const finalFrameSize = diagnostics.final_frame_size;
  const expectedDiagnosticCrop = Number.isInteger(diagnosticFrameSize?.width)
    && Number.isInteger(diagnosticFrameSize?.height)
    ? frameCropBox(diagnosticFrameSize.width, diagnosticFrameSize.height)
    : null;
  const expectedFinalCrop = Number.isInteger(finalFrameSize?.width)
    && Number.isInteger(finalFrameSize?.height)
    ? frameCropBox(finalFrameSize.width, finalFrameSize.height)
    : null;
  const diagnosticWords = Array.isArray(diagnostics.ocr_words) ? diagnostics.ocr_words : [];
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    pointer_centered: setup.pointer_centered?.method === 'win32-set-cursor-pos-probe-setup',
    activation_foreground_matched: setup.foreground_after_activation?.windowId === target.window_id,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_report_edit_present: initialElements.some(element => element.role === 'edit' && /REPORT NAME/i.test(element.name)),
    initial_uia_owner_edit_present: initialElements.some(element => element.role === 'edit' && /OWNER/i.test(element.name)),
    initial_uia_note_edit_present: initialElements.some(element => element.role === 'edit' && /NOTE/i.test(element.name)),
    initial_uia_button_present: initialElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    initial_uia_no_unrelated_window: !initialElements.some(element => /Step Code/i.test(element.name)),
    final_uia_fault_free: diagnostics.final_uia_tree?.fault === null,
    final_uia_report_edit_present: finalTreeElements.some(element => element.role === 'edit' && /REPORT NAME/i.test(element.name)),
    final_uia_owner_edit_present: finalTreeElements.some(element => element.role === 'edit' && /OWNER/i.test(element.name)),
    final_uia_note_edit_present: finalTreeElements.some(element => element.role === 'edit' && /NOTE/i.test(element.name)),
    final_uia_button_present: finalTreeElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_has_report_input: snapshotElements.some(element => element.role === 'input' && /REPORT NAME/i.test(element.label)),
    final_snapshot_has_owner_input: snapshotElements.some(element => element.role === 'input' && /OWNER/i.test(element.label)),
    final_snapshot_has_note_input: snapshotElements.some(element => element.role === 'input' && /NOTE/i.test(element.label)),
    final_snapshot_has_button: snapshotElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.label)),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 4 && finalState?.partialScore?.total === 4,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    independent_world_done: worldState.done === true,
    report_value: worldState.report === expected.report,
    owner_value: worldState.owner === expected.owner,
    note_value: worldState.note === expected.note,
    applied_once: worldState.applied === true && worldState.applyCount === 1,
    policy_typed_report: typedLabels.includes('REPORTNAME'),
    policy_typed_owner: typedLabels.includes('OWNER'),
    policy_typed_note: typedLabels.includes('NOTE'),
    policy_clicked_apply: clickedLabels.includes('APPLYREPORT'),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_grounding_replies: vlmRecordings.some(rec => rec.kind === 'chatJson' && rec.ok === true && rec.value !== null),
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 16,
    vlm_crop_excludes_desktop: vlmCropRequests.length > 0 && vlmCropRequests.every(request => {
      const expected = frameCropBox(request.frameWidth, request.frameHeight);
      return sameBox(request.screenCropBox, vlmCropBox)
        && sameBox(request.frameCropBox, expected)
        && request.width === expected.x1 - expected.x0
        && request.height === expected.y1 - expected.y0
        && request.width * request.height < request.frameWidth * request.frameHeight;
    }),
    evidence_window_scoped: sameBox(diagnostics.ocr_screen_crop_box, vlmCropBox)
      && sameBox(diagnostics.final_screen_crop_box, vlmCropBox)
      && expectedDiagnosticCrop !== null
      && expectedFinalCrop !== null
      && sameBox(diagnostics.ocr_frame_crop_box, expectedDiagnosticCrop)
      && sameBox(diagnostics.final_frame_crop_box, expectedFinalCrop),
    diagnostic_ocr_within_window: diagnosticWords.length > 0 && diagnosticWords.every(word => {
      const box = word?.bbox;
      return box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
        && box.x0 >= 0 && box.y0 >= 0
        && box.x1 <= diagnosticFrameSize.width && box.y1 <= diagnosticFrameSize.height
        && box.x1 > box.x0 && box.y1 > box.y0;
    }),
    diagnostic_ocr_no_desktop_text: !desktopOcrNoise.test(diagnosticWords.map(word => word.label).join(' ')),
    vlm_local_refinement_observed: perceptionSnapshots.some(snapshot =>
      snapshot.notes.some(note => /^vlm-local-refined:[1-9]\d*$/.test(note)),
    ),
    final_snapshot_vlm_lineage: finalSnapshot?.notes?.some(note =>
      note.startsWith('vlm-local-refined:') || note === 'vlm-reused-unchanged',
    ) === true,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run with real canonical GLM grounding on an isolated Microsoft Edge window crop, loopback-only multi-field HTML form, exact-window UIA, window-scoped OCR, host-owned finalStateObserver and independent local HTTP submission truth',
    target_window_id: target.window_id,
    target_pid: target.process_id,
    page_url: pageUrl,
    checks,
    setup,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    type_dispatches: typeDispatches,
    click_dispatches: clickDispatches,
    world_state: worldState,
    perception_snapshots: perceptionSnapshots,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    vlm: {
      model: vlmConnection?.model ?? DEFAULT_MODEL,
      endpoint_origin: vlmEndpoint?.origin ?? null,
      request_count: vlmRequestCount,
      blocked_requests: blockedVlmRequests,
      usage: sumUsage(vlmMeter),
      recordings: vlmRecordings,
      crop_box: vlmCropBox,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      isolated_edge_profile: true,
      loopback_http_fixture: true,
      user_browser_profile_touched: false,
      user_tabs_touched: false,
      production_tool_entry: true,
      exact_window_uia_and_window_scoped_ocr: true,
      desktop_background_excluded_from_evidence: true,
      trusted_final_state_observer: true,
      title_bar_click_is_environment_setup_only: true,
      scripted_form_fill_or_submit: false,
      vlm_used: true,
      vlm_driven_autonomy: true,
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
    scope: 'production buildAllTools/autonomous_run with real canonical GLM grounding on an isolated Microsoft Edge window crop, loopback-only multi-field HTML form, exact-window UIA, window-scoped OCR, host-owned finalStateObserver and independent local HTTP submission truth',
    error: safeError(error, vlmConnection?.apiKey),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    page_url: pageUrl,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    type_dispatches: typeDispatches,
    click_dispatches: clickDispatches,
    world_state: worldState,
    perception_snapshots: perceptionSnapshots,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    vlm: {
      model: vlmConnection?.model ?? DEFAULT_MODEL,
      endpoint_origin: vlmEndpoint?.origin ?? null,
      request_count: vlmRequestCount,
      blocked_requests: blockedVlmRequests,
      usage: sumUsage(vlmMeter),
      recordings: vlmRecordings,
      crop_box: vlmCropBox,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  cleanup = await stopEdgeProbeProcesses();
  try { await new Promise(resolve => server.close(resolve)); } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.cleanup_edge_residual_zero = cleanup.remaining.length === 0;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.cleanup = cleanup;
    report.status = 'FAIL';
  }
  report.cleanup = cleanup;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(OUT.replace(/\.json$/i, '') + '.vlm.json', JSON.stringify({
    model: vlmConnection?.model ?? DEFAULT_MODEL,
    endpoint_origin: vlmEndpoint?.origin ?? null,
    request_count: vlmRequestCount,
    blocked_requests: blockedVlmRequests,
    usage: sumUsage(vlmMeter),
    recordings: vlmRecordings,
    crop_box: vlmCropBox,
    crop_requests: vlmCropRequests,
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
