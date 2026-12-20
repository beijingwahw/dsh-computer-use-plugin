import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  scrollActionTimeline,
  scrollCleanupMatches,
  scrollEvidenceMatches,
  scrollVlmScopeMatches,
  scrollWorldEvidenceMatches,
} from './edgeScrollEvidenceCore.mjs';
import { candidateLabelsFromPrompt } from './vlmProbeCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-edge-scroll-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-scroll-vlm-'));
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
const blockedVlmRequests = [];
const vlmRecordings = [];
let vlmRequestCount = 0;
let probeSystem = null;
let phase = 'setup';

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  if (typeof secret === 'string' && secret !== '') text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function sumUsage(records) {
  return records.reduce((acc, rec) => ({
    promptTokens: acc.promptTokens + (Number(rec?.usage?.promptTokens ?? rec?.promptTokens) || 0),
    completionTokens: acc.completionTokens + (Number(rec?.usage?.completionTokens ?? rec?.completionTokens) || 0),
  }), { promptTokens: 0, completionTokens: 0 });
}

function vlmRequestKind(system, prompt) {
  if (system.includes('场景语义理解中枢')) return 'scene';
  if (system.includes('屏幕元素定位器') || prompt.includes('列出图中所有可交互元素')) return 'grounding';
  return 'other';
}

globalThis.fetch = async (input, init) => {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
  let url;
  try { url = new URL(raw); } catch { throw new Error(`probe forbids malformed fetch URL: ${String(raw)}`); }
  const hostname = url.hostname.toLowerCase();
  const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  const canonicalVlm = url.origin === CANONICAL_ORIGIN && url.pathname === CANONICAL_PATH;
  if (!loopback && !canonicalVlm) {
    remoteFetchAttempts.push(String(raw));
    if (url.origin === CANONICAL_ORIGIN) blockedVlmRequests.push({ origin: url.origin, path: url.pathname });
    throw new Error(`probe forbids non-allowlisted fetch: ${String(raw)}`);
  }
  if (!canonicalVlm) return originalFetch(input, init);

  vlmRequestCount++;
  const at = Date.now();
  const bodyText = typeof init?.body === 'string'
    ? init.body
    : init?.body instanceof Uint8Array ? Buffer.from(init.body).toString('utf8') : '';
  let payload = {};
  try { payload = JSON.parse(bodyText); } catch { /* malformed VLM request remains recorded */ }
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const systemMessage = messages.find(message => message?.role === 'system');
  const userMessage = messages.find(message => message?.role === 'user');
  const system = typeof systemMessage?.content === 'string' ? systemMessage.content : '';
  const userContent = Array.isArray(userMessage?.content) ? userMessage.content : [];
  const prompt = userContent.filter(part => part?.type === 'text').map(part => String(part.text ?? '')).join('');
  const imageUrls = userContent.filter(part => part?.type === 'image_url').map(part => part?.image_url?.url).filter(Boolean);
  const record = {
    at,
    phase,
    kind: vlmRequestKind(system, prompt),
    candidateLabels: candidateLabelsFromPrompt(prompt),
    candidateLabelCount: 0,
    foreground: null,
    ok: false,
    httpStatus: null,
    model: payload.model ?? null,
    promptLength: prompt.length,
    promptSha256: createHash('sha256').update(prompt).digest('hex'),
    imageCount: imageUrls.length,
    images: [],
    contentLength: 0,
    usage: { promptTokens: 0, completionTokens: 0 },
    error: null,
  };
  record.candidateLabelCount = Array.isArray(record.candidateLabels) ? record.candidateLabels.length : 0;
  try { record.foreground = await probeSystem?.getForegroundWindowIdentity() ?? null; } catch { /* recorded as unavailable */ }
  for (const imageUrl of imageUrls) {
    const comma = String(imageUrl).indexOf(',');
    if (comma < 0) continue;
    const bytes = Buffer.from(String(imageUrl).slice(comma + 1), 'base64');
    const meta = await sharp(bytes).metadata();
    record.images.push({ width: meta.width ?? 0, height: meta.height ?? 0, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  try {
    const response = await originalFetch(input, init);
    record.httpStatus = response.status;
    let responseText = '';
    try { responseText = await response.clone().text(); } catch { /* response body remains owned by caller */ }
    let parsed = null;
    try { parsed = JSON.parse(responseText); } catch { /* non-JSON response is recorded by raw length */ }
    if (parsed && typeof parsed === 'object') {
      record.value = parsed;
      const content = parsed.choices?.[0]?.message?.content;
      if (typeof content === 'string') record.contentLength = content.length;
      if (parsed.content && typeof parsed.content === 'string') record.contentLength = parsed.content.length;
      record.usage = {
        promptTokens: Number(parsed.usage?.prompt_tokens ?? parsed.usage?.promptTokens ?? 0) || 0,
        completionTokens: Number(parsed.usage?.completion_tokens ?? parsed.usage?.completionTokens ?? 0) || 0,
      };
    }
    record.ok = response.ok;
    vlmRecordings.push(record);
    return response;
  } catch (error) {
    record.error = safeError(error);
    vlmRecordings.push(record);
    throw error;
  }
};

const goal = 'Scroll down 1000 lines to reveal APPLY REPORT, then click APPLY REPORT';
const successCriteria = ['SCROLL down 1000', 'CLICK APPLY REPORT'];
const pageTitle = `Edge Scroll Proof ${process.pid}`;
const worldState = {
  ready: false,
  initialButtonVisible: false,
  scrollY: 0,
  maxScrollY: 0,
  scrollCount: 0,
  buttonVisible: false,
  applied: false,
  done: false,
  applyCount: 0,
  applyScrollY: 0,
  applyButtonVisible: false,
  events: [],
};
const html = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:18px Segoe UI;margin:40px}h1{font-size:28px}label{display:block;margin:18px 0}input{width:360px;padding:8px;font:18px Segoe UI}.spacer{height:1000px}button{padding:14px 30px;font:20px Segoe UI;margin-top:24px}#status{white-space:pre-line;margin-top:18px;font-weight:600}</style></head><body><h1>SCROLL START</h1><label>SCROLL PROOF<input id="scroll-proof" name="scrollProof" readonly value="scrollY=0"></label><div class="spacer"></div><button id="apply">APPLY REPORT</button><div id="status"></div><script>const button=document.getElementById('apply');const proof=document.getElementById('scroll-proof');const status=document.getElementById('status');const report=async(path,payload)=>{await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})};const geometry=()=>{const rect=button.getBoundingClientRect();return {scrollY:window.scrollY,buttonTop:rect.top,buttonBottom:rect.bottom,viewportHeight:innerHeight,documentHeight:document.documentElement.scrollHeight,buttonVisible:rect.top>=0&&rect.top<innerHeight}};window.addEventListener('load',()=>report('/ready',geometry()));window.addEventListener('scroll',()=>{proof.value='scrollY='+Math.round(window.scrollY);report('/scroll',geometry())},{passive:true});button.onclick=async()=>{const value=geometry();await report('/apply',value);status.textContent='CLICK APPLY REPORT'};</script></body></html>`;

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
  if (['/ready', '/scroll', '/apply'].includes(url.pathname) && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(body);
        const scrollY = Number(value.scrollY);
        const buttonVisible = value.buttonVisible === true;
        if (url.pathname === '/ready') {
          worldState.ready = true;
          worldState.initialButtonVisible = buttonVisible;
          worldState.scrollY = Number.isFinite(scrollY) ? scrollY : 0;
          worldState.maxScrollY = worldState.scrollY;
          worldState.buttonVisible = buttonVisible;
          worldState.events.push('ready');
        } else if (url.pathname === '/scroll') {
          worldState.scrollCount += 1;
          worldState.scrollY = Number.isFinite(scrollY) ? scrollY : worldState.scrollY;
          worldState.maxScrollY = Math.max(worldState.maxScrollY, worldState.scrollY);
          worldState.buttonVisible = buttonVisible;
          worldState.events.push('scroll');
        } else {
          worldState.applyCount += 1;
          worldState.applyScrollY = Number.isFinite(scrollY) ? scrollY : 0;
          worldState.applyButtonVisible = buttonVisible;
          worldState.applied = true;
          worldState.done = worldState.scrollCount > 0 && worldState.maxScrollY > 0 && buttonVisible && worldState.applyCount === 1;
          worldState.events.push('apply');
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
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let finalTree = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let driver = null;
let cdpTarget = null;
let cleanup = null;
let restoreSystem = () => {};
const observerCalls = [];
const scrollDispatches = [];
const clickDispatches = [];
const typeDispatches = [];
const hotkeyDispatches = [];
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
      labels: Array.isArray(value.elements) ? value.elements.map(element => element.label) : [],
    });
  },
});
const config = {
  autonomyEnabled: true,
  autonomyMaxSteps: 6,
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

async function readCdpEndpoint() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const activePort = join(profile, 'DevToolsActivePort');
    if (existsSync(activePort)) {
      const lines = readFileSync(activePort, 'utf8').split(/\r?\n/);
      const portNumber = Number(lines[0]);
      if (Number.isInteger(portNumber) && portNumber > 0 && portNumber <= 65_535) {
        return `http://127.0.0.1:${portNumber}`;
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Edge DevToolsActivePort was not created');
}

function frameCropBox(rect, frameWidth, frameHeight) {
  if (!rect || !Number.isFinite(frameWidth) || !Number.isFinite(frameHeight)) return null;
  return {
    x0: Math.max(0, Math.floor(rect.x * frameWidth)),
    y0: Math.max(0, Math.floor(rect.y * frameHeight)),
    x1: Math.min(frameWidth, Math.ceil((rect.x + rect.width) * frameWidth)),
    y1: Math.min(frameHeight, Math.ceil((rect.y + rect.height) * frameHeight)),
  };
}

function cropExtract(box) {
  return { left: box.x0, top: box.y0, width: box.x1 - box.x0, height: box.y1 - box.y0 };
}

async function captureWindowPng(tree, outputPath) {
  const rect = (tree?.elements ?? []).find(element => element.role === 'window')?.rect;
  if (!rect) throw new Error('exact-window UIA tree has no window rectangle');
  const frame = await backend.captureCleanPng();
  const meta = await sharp(frame).metadata();
  if (!Number.isInteger(meta.width) || !Number.isInteger(meta.height) || meta.width < 1 || meta.height < 1) {
    throw new Error('captured frame has invalid dimensions');
  }
  const box = frameCropBox(rect, meta.width, meta.height);
  if (!box || box.x1 <= box.x0 || box.y1 <= box.y0) throw new Error('exact-window crop is empty');
  const png = await sharp(frame).extract(cropExtract(box)).png().toBuffer();
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, png);
  return { frameSize: { width: meta.width, height: meta.height }, cropBox: box, pngSize: { width: box.x1 - box.x0, height: box.y1 - box.y0 }, path: outputPath };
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
    import('../dist/tools/switchWindow.js'),
    import('../dist/autonomy/webBrowser.js'),
    import('../dist/vlm/connection.js'),
    import('../dist/vlm/index.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  probeSystem = system;
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  const { makeDefaultReadWords } = modules[5];
  textReader = modules[6];
  const { listWindowsTool } = modules[7];
  const { switchWindowTool } = modules[8];
  const { createWebBrowserDriver } = modules[9];
  const { ConnectionStore } = modules[10];
  const { configureVlm } = modules[11];

  const originalScroll = system.scroll.bind(system);
  const originalClickMouse = system.clickMouse.bind(system);
  const originalTypeText = system.typeText.bind(system);
  const originalPressHotkey = system.pressHotkey.bind(system);
  system.scroll = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    const at = Date.now();
    try {
      const result = await originalScroll(...args);
      scrollDispatches.push({ at, direction: args[0], amount: args[1], foreground });
      return result;
    } catch (error) {
      scrollDispatches.push({ at, direction: args[0], amount: args[1], foreground, error: safeError(error) });
      throw error;
    }
  };
  system.clickMouse = async (...args) => {
    let foreground = null;
    let normalized = null;
    try {
      const size = await system.getScreenSize(true);
      normalized = { x: args[0] / size.width, y: args[1] / size.height };
      foreground = await system.getForegroundWindowIdentity();
    } catch { /* recorded as unavailable */ }
    const at = Date.now();
    try {
      const result = await originalClickMouse(...args);
      clickDispatches.push({ at, x: args[0], y: args[1], normalized, button: args[2], clickCount: args[3], foreground });
      return result;
    } catch (error) {
      clickDispatches.push({ at, x: args[0], y: args[1], normalized, button: args[2], clickCount: args[3], foreground, error: safeError(error) });
      throw error;
    }
  };
  system.typeText = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    const at = Date.now();
    try {
      const result = await originalTypeText(...args);
      typeDispatches.push({ at, text: args[0], clearFirst: args[1], expectedWindowId: args[4] ?? null, foreground });
      return result;
    } catch (error) {
      typeDispatches.push({ at, text: args[0], clearFirst: args[1], expectedWindowId: args[4] ?? null, foreground, error: safeError(error) });
      throw error;
    }
  };
  system.pressHotkey = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    const at = Date.now();
    try {
      const result = await originalPressHotkey(...args);
      hotkeyDispatches.push({ at, keys: [...args[0]], foreground });
      return result;
    } catch (error) {
      hotkeyDispatches.push({ at, keys: [...args[0]], foreground, error: safeError(error) });
      throw error;
    }
  };
  restoreSystem = () => {
    system.scroll = originalScroll;
    system.clickMouse = originalClickMouse;
    system.typeText = originalTypeText;
    system.pressHotkey = originalPressHotkey;
  };

  resetGlmClient();
  vlmConnection = new ConnectionStore().load();
  if (!vlmConnection?.apiKey) throw new Error('no saved VLM API key');
  vlmEndpoint = new URL(vlmConnection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
  if (vlmEndpoint.origin !== CANONICAL_ORIGIN || vlmEndpoint.username || vlmEndpoint.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  configureVlm({
    vlmProvider: 'glm',
    vlmApiKey: vlmConnection.apiKey,
    vlmBaseUrl: vlmEndpoint.toString(),
    vlmModel: vlmConnection.model ?? DEFAULT_MODEL,
  });
  vlmConfigured = isGlmConfigured();
  if (!vlmConfigured) throw new Error('saved VLM client is not configured');
  setup.vlm_model = vlmConnection.model ?? DEFAULT_MODEL;
  setup.vlm_endpoint_origin = vlmEndpoint.origin;

  const inventoryDeadline = Date.now() + 20_000;
  while (Date.now() < inventoryDeadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && item.title === pageTitle) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('isolated Edge scroll window was not enumerated');
  const edgeProcesses = await listEdgeProbeProcesses();
  const targetProcess = edgeProcesses.find(item => item.pid === target.process_id);
  const commandLineVerified = targetProcess?.commandLine.includes(profile) === true;
  if (!commandLineVerified) throw new Error('enumerated Edge window is not bound to this probe profile');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.profile = profile;
  setup.page_url = pageUrl;
  setup.edge_process_count = edgeProcesses.length;
  setup.command_line_verified = commandLineVerified;

  const readyDeadline = Date.now() + 10_000;
  while (Date.now() < readyDeadline && worldState.ready !== true) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (worldState.ready !== true) throw new Error('Edge long page did not report ready');

  initialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const windowRect = initialElements.find(element => element.role === 'window')?.rect;
  if (!windowRect) throw new Error('exact-window UIA tree has no window rectangle');
  setup.initial_window_rect = windowRect;
  const screen = await system.getScreenSize(true);
  setup.screen_size = { width: screen.width, height: screen.height };
  setup.pointer_centered = await centerPointerForProbe(screen.width, screen.height);
  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  if (setup.foreground_after_switch?.windowId !== target.window_id) throw new Error('target Edge window was not foreground after setup');
  const pointer = {
    x: Math.round((windowRect.x + windowRect.width / 2) * screen.width),
    y: Math.round((windowRect.y + windowRect.height * 0.55) * screen.height),
  };
  await system.moveMouse(pointer.x, pointer.y);
  setup.pointer = { ...pointer, method: 'production moveMouse; environment setup only' };

  const cdpEndpoint = await readCdpEndpoint();
  const targets = await (await originalFetch(`${cdpEndpoint}/json/list`)).json();
  cdpTarget = targets.find(item => item.type === 'page' && item.url === pageUrl) ?? null;
  if (!cdpTarget) throw new Error('CDP page target was not discovered');
  driver = await createWebBrowserDriver({ endpoint: cdpEndpoint, targetId: cdpTarget.id, timeoutMs: 3_000 });
  setup.cdp_endpoint = cdpEndpoint;
  setup.cdp_target_id = cdpTarget.id;
  const cdpDeadline = Date.now() + 5_000;
  do {
    diagnostics.cdp_observed_before = await driver.observeForm();
    if (diagnostics.cdp_observed_before?.values?.scrollProof === 'scrollY=0') break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < cdpDeadline);

  const initialPngPath = OUT.replace(/\.json$/i, '') + '.initial.png';
  diagnostics.initial_png = await captureWindowPng(initialTree, initialPngPath);
  const initialWords = await makeDefaultReadWords('eng', { serverFirst: true })(readFileSync(initialPngPath));
  diagnostics.initial_ocr_words = initialWords.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const checkpoints = [
      { index: 0, kind: 'http.ready_hidden', status: worldState.ready === true && worldState.initialButtonVisible === false ? 'pass' : 'fail', evidence: `ready=${worldState.ready} initialButtonVisible=${worldState.initialButtonVisible}` },
      { index: 1, kind: 'http.scrolled', status: worldState.scrollCount > 0 && worldState.maxScrollY > 0 ? 'pass' : 'fail', evidence: `scrollCount=${worldState.scrollCount} maxScrollY=${worldState.maxScrollY}` },
      { index: 2, kind: 'http.button_visible', status: worldState.buttonVisible === true ? 'pass' : 'fail', evidence: `buttonVisible=${worldState.buttonVisible}` },
      { index: 3, kind: 'http.applied_once', status: worldState.applied === true && worldState.applyCount === 1 ? 'pass' : 'fail', evidence: `applied=${worldState.applied} applyCount=${worldState.applyCount}` },
      { index: 4, kind: 'http.event_order', status: worldState.events.indexOf('ready') >= 0 && worldState.events.indexOf('scroll') > worldState.events.indexOf('ready') && worldState.events.indexOf('apply') > worldState.events.indexOf('scroll') ? 'pass' : 'fail', evidence: `events=${JSON.stringify(worldState.events)}` },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent loopback HTTP scroll checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  phase = 'autonomy';
  const autonomyDeps = {
    targetWindowId: target.window_id,
    finalStateObserver,
    finalStateObserverTimeoutMs: 5_000,
    lastSnapshotRef: snapshotSlot,
  };
  const tools = buildAllTools(config, autonomyDeps);
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');
  const defaultPath = Object.hasOwn(autonomyDeps, 'groundVlm') === false && Object.hasOwn(autonomyDeps, 'client') === false && Object.hasOwn(autonomyDeps, 'beforePerceive') === false;
  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 6,
    time_budget_sec: 120,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const doneDeadline = Date.now() + 5_000;
  while (Date.now() < doneDeadline && worldState.done !== true) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
  const finalPngPath = OUT.replace(/\.json$/i, '') + '.final.png';
  diagnostics.final_png = await captureWindowPng(finalTree, finalPngPath);
  const finalWords = await makeDefaultReadWords('eng', { serverFirst: true })(readFileSync(finalPngPath));
  diagnostics.final_ocr_words = finalWords.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));
  diagnostics.cdp_observed_after = await driver.observeForm();

  const timeline = scrollActionTimeline({
    scrollDispatches,
    clickDispatches,
    typeDispatches,
    hotkeyDispatches,
    targetWindowId: target.window_id,
    windowRect,
  });
  const requests = vlmRecordings.map(record => ({
    at: record.at,
    phase: record.phase,
    kind: record.kind,
    windowId: record.foreground?.windowId ?? null,
    image: record.images?.[0] ?? null,
    candidateLabels: record.candidateLabels,
  }));
  const frameSize = diagnostics.initial_png.frameSize;
  const vlmScopeOk = scrollVlmScopeMatches({ requests, targetWindowId: target.window_id, frameSize, scrollAt: timeline?.scrollAt });
  const worldOk = scrollWorldEvidenceMatches(worldState);
  const initialOcrText = diagnostics.initial_ocr_words.map(word => word.label).join(' ');
  const finalOcrText = diagnostics.final_ocr_words.map(word => word.label).join(' ');
  const compactOcr = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const finalSnapshotLabels = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements.map(element => element.label) : [];
  const trajectoryKinds = (pilotRecord?.trajectory ?? []).map(step => step.kind);
  const finalState = toolOutput?.state_anchor?.final_state;
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    cdp_target_discovered: typeof cdpTarget?.id === 'string' && cdpTarget.id.length > 0,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_window_rect_present: windowRect !== null,
    initial_http_ready_hidden: worldState.ready === true && worldState.initialButtonVisible === false,
    initial_ocr_scroll_start: /SCROLL START/i.test(initialOcrText),
    initial_ocr_no_apply: !/APPLY REPORT/i.test(initialOcrText),
    initial_cdp_scroll_zero: diagnostics.cdp_observed_before?.values?.scrollProof === 'scrollY=0',
    pointer_inside_window: pointer.x >= windowRect.x * screen.width && pointer.x <= (windowRect.x + windowRect.width) * screen.width &&
      pointer.y >= windowRect.y * screen.height && pointer.y <= (windowRect.y + windowRect.height) * screen.height,
    pointer_centered: setup.pointer_centered?.method === 'win32-set-cursor-pos-probe-setup',
    switch_foreground_matched: setup.foreground_after_switch?.windowId === target.window_id,
    default_vlm_path: defaultPath,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 2 && toolOutput?.state_anchor?.criteria?.total === 2,
    audit_healthy: toolOutput?.state_anchor?.verdict === 'healthy',
    audit_score_100: toolOutput?.state_anchor?.score === 100,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 5 && finalState?.partialScore?.total === 5,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    independent_world_done: worldState.done === true,
    world_scrolled: worldState.scrollCount > 0 && worldState.maxScrollY > 0,
    world_button_visible: worldState.buttonVisible === true,
    world_applied_once: worldState.applied === true && worldState.applyCount === 1,
    world_apply_after_scroll: worldState.applyScrollY > 0 && worldState.applyButtonVisible === true,
    world_evidence_core_matches: worldOk,
    policy_scroll_then_click: trajectoryKinds.length === 2 && trajectoryKinds[0] === 'scroll' && trajectoryKinds[1] === 'click',
    policy_clicked_apply: pilotRecord?.trajectory?.some(step => step.kind === 'click' && /APPLY REPORT/i.test(step.label ?? '')),
    scroll_criterion_final_met: pilotRecord?.criteriaStatus?.[0]?.status === 'met',
    click_criterion_final_met: pilotRecord?.criteriaStatus?.[1]?.status === 'met',
    physical_scroll_exact: scrollDispatches.length === 1 && scrollDispatches[0]?.direction === 'down' && scrollDispatches[0]?.amount === 1000,
    physical_click_once: clickDispatches.length === 1,
    physical_type_zero: typeDispatches.length === 0,
    physical_hotkey_zero: hotkeyDispatches.length === 0,
    action_timeline_ordered: timeline !== null,
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_button_present: (finalTree?.elements ?? []).some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    final_ocr_apply_present: compactOcr(finalOcrText).includes('APPLYREPORT'),
    final_cdp_scroll_positive: /^scrollY=[1-9]\d*$/.test(String(diagnostics.cdp_observed_after?.values?.scrollProof ?? '')),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_has_apply: finalSnapshotLabels.some(label => /APPLY REPORT/i.test(label)),
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_vlm_window_scoped: finalSnapshot?.notes?.includes('vlm-window-scoped') === true,
    final_snapshot_vlm_lineage: finalSnapshot?.notes?.some(note => note === 'vlm-reused-unchanged' || note.startsWith('vlm-local-refined:')) === true,
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_grounding_replies: vlmRecordings.some(record => record.kind === 'grounding' && record.ok === true && record.contentLength > 0),
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 32,
    vlm_scope_core_matches: vlmScopeOk,
    vlm_candidate_apply_observed: requests.some(request => request.at > (timeline?.scrollAt ?? Infinity) &&
      Array.isArray(request.candidateLabels) && request.candidateLabels.some(label => /APPLY REPORT/i.test(label))),
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production configureVlm/buildAllTools/autonomous_run default VLM path with real canonical GLM on an isolated Edge long page, explicit SCROLL down 1000 followed by CLICK APPLY REPORT, exact-window UIA/OCR/VLM scope, physical dispatch evidence, loopback HTTP truth and CDP scroll proof',
    target_window_id: target.window_id,
    target_pid: target.process_id,
    page_url: pageUrl,
    checks,
    setup,
    actions: timeline === null ? [] : [`scroll:${timeline.direction}:${timeline.amount}`, 'click:APPLY REPORT'],
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    scroll_dispatches: scrollDispatches,
    click_dispatches: clickDispatches,
    type_dispatches: typeDispatches,
    hotkey_dispatches: hotkeyDispatches,
    world_state: worldState,
    perception_snapshots: perceptionSnapshots,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm: {
      model: vlmConnection?.model ?? DEFAULT_MODEL,
      endpoint_origin: vlmEndpoint?.origin ?? null,
      request_count: vlmRequestCount,
      blocked_requests: blockedVlmRequests,
      usage: sumUsage(vlmRecordings),
      recordings: vlmRecordings,
      requests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      isolated_edge_profile: true,
      loopback_http_and_cdp: true,
      user_browser_profile_touched: false,
      user_tabs_touched: false,
      production_tool_entry: true,
      default_vlm_path: true,
      custom_client_injected: false,
      custom_ground_vlm_injected: false,
      custom_before_perceive_injected: false,
      exact_window_uia_and_window_scoped_ocr: true,
      trusted_final_state_observer: true,
      independent_http_scroll_and_apply_truth: true,
      independent_cdp_scroll_proof: true,
      scripted_scroll_or_click: false,
      vlm_used: true,
      vlm_driven_autonomy: true,
      desktop_host_model_e2e: true,
      cross_platform: false,
      broad_real_task_determinism: false,
      comparative_best_in_world_evidence: false,
      top_level_goal_complete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production default-VLM Edge explicit scroll and bottom-button click E2E',
    error: safeError(error, vlmConnection?.apiKey),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    page_url: pageUrl,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    scroll_dispatches: scrollDispatches,
    click_dispatches: clickDispatches,
    type_dispatches: typeDispatches,
    hotkey_dispatches: hotkeyDispatches,
    world_state: worldState,
    vlm: {
      model: vlmConnection?.model ?? DEFAULT_MODEL,
      endpoint_origin: vlmEndpoint?.origin ?? null,
      request_count: vlmRequestCount,
      blocked_requests: blockedVlmRequests,
      usage: sumUsage(vlmRecordings),
      recordings: vlmRecordings,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  const passedBeforeCleanup = report?.status === 'PASS';
  globalThis.fetch = originalFetch;
  restoreSystem();
  try { await driver?.close(); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  cleanup = await stopEdgeProbeProcesses();
  try { await new Promise(resolve => server.close(resolve)); } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.cleanup_edge_residual_zero = scrollCleanupMatches(cleanup);
    report.checks.scroll_evidence_core_matches = scrollEvidenceMatches({
      scrollDispatches,
      clickDispatches,
      typeDispatches,
      hotkeyDispatches,
      targetWindowId: report.target_window_id,
      windowRect: setup.initial_window_rect,
      worldState,
      requests: report.vlm?.requests ?? [],
      frameSize: diagnostics.initial_png?.frameSize,
      cleanup,
    });
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.cleanup = cleanup;
    report.status = 'FAIL';
  }
  report.cleanup = cleanup;
  report.passed_before_cleanup = passedBeforeCleanup;
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(OUT.replace(/\.json$/i, '') + '.vlm.json', JSON.stringify({
    model: vlmConnection?.model ?? DEFAULT_MODEL,
    endpoint_origin: vlmEndpoint?.origin ?? null,
    request_count: vlmRequestCount,
    blocked_requests: blockedVlmRequests,
    usage: sumUsage(vlmRecordings),
    recordings: vlmRecordings,
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
process.exit(report.status === 'PASS' ? 0 : 1);

