import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  navigationActionTimeline,
  navigationCleanupMatches,
  navigationEvidenceMatches,
  navigationObservationMatches,
  navigationServerEvidenceMatches,
  navigationVlmScopeMatches,
} from './edgeNavigationEvidenceCore.mjs';
import { candidateLabelsFromPrompt } from './vlmProbeCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-edge-navigation-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const temp = mkdtempSync(join(tmpdir(), 'dsh-edge-navigation-vlm-'));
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

let oneUrl = `http://127.0.0.1:${0}/one`;
let twoUrl = `http://127.0.0.1:${0}/two`;
let threeUrl = `http://127.0.0.1:${0}/three`;
const goal = 'Open a new tab, navigate to the second and third local pages, go back and forward, then reload the third page';
const successCriteria = [
  'HOTKEY Ctrl+T',
  'HOTKEY Ctrl+L',
  'TYPE "<two-url>"',
  'HOTKEY Enter',
  'HOTKEY Ctrl+L',
  'TYPE "<three-url>"',
  'HOTKEY Enter',
  'HOTKEY Alt+Left',
  'HOTKEY Alt+Right',
  'HOTKEY Ctrl+R',
];
const requestCounts = { '/one': 0, '/two': 0, '/three': 0 };
const serverState = { ready: false, events: [], maxHistoryLength: 0, requestCounts };
let eventSeq = 0;

const pageHtml = (path, label) => `<!doctype html><html><head><meta charset="utf-8"><title>Edge Navigation ${label} ${process.pid}</title><style>body{font:24px Segoe UI;margin:64px}h1{font-size:40px}#marker{margin-top:24px;padding:18px;background:#eef;font-weight:700}</style></head><body data-page="${path}"><h1>${label} PAGE</h1><div id="marker">${label} DOM MARKER</div><script>const marker=document.getElementById('marker');marker.dataset.ready='${path}';window.addEventListener('pageshow',()=>{const nav=performance.getEntriesByType('navigation')[0];fetch('/page-event',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({path:location.pathname,historyLength:history.length,navigationType:nav?.type??''})})});</script></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname === '/state') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(serverState));
    return;
  }
  if (url.pathname === '/page-event' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 65_536) req.destroy();
    });
    req.on('end', () => {
      try {
        const value = JSON.parse(body);
        const path = String(value.path ?? '');
        if (!['/one', '/two', '/three'].includes(path)) throw new Error('unexpected page path');
        const historyLength = Number(value.historyLength);
        serverState.maxHistoryLength = Math.max(serverState.maxHistoryLength, Number.isFinite(historyLength) ? historyLength : 0);
        serverState.events.push({
          seq: ++eventSeq,
          event: 'pageshow',
          path,
          historyLength: Number.isFinite(historyLength) ? historyLength : 0,
          navigationType: String(value.navigationType ?? ''),
          requestCounts: { ...requestCounts },
          at: Date.now(),
        });
        serverState.ready = true;
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  const labels = { '/one': 'ONE', '/two': 'TWO', '/three': 'THREE' };
  const label = labels[url.pathname];
  if (!label) {
    res.writeHead(404);
    res.end();
    return;
  }
  requestCounts[url.pathname] += 1;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' });
  res.end(pageHtml(url.pathname, label));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
oneUrl = `http://127.0.0.1:${port}/one`;
twoUrl = `http://127.0.0.1:${port}/two`;
threeUrl = `http://127.0.0.1:${port}/three`;
successCriteria[2] = `TYPE "${twoUrl}"`;
successCriteria[5] = `TYPE "${threeUrl}"`;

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

async function centerPointerForProbe(x, y) {
  const script = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class DshProbeCursor { [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y); }'; if (-not [DshProbeCursor]::SetCursorPos(${x}, ${y})) { throw 'SetCursorPos failed' }`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
  return { x, y, method: 'win32-set-cursor-pos-probe-setup' };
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
let finalPerceiveStartedAt = null;
let finalPerceiveFinishedAt = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let cleanup = null;
let restoreSystem = () => {};
let finalPerceive = null;
let cdpEndpoint = '';
let initialTargetId = null;
const observerCalls = [];
const recheckCalls = [];
const hotkeyDispatches = [];
const typeDispatches = [];
const clickDispatches = [];
const scrollDispatches = [];
const observations = [];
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
  autonomyMaxSteps: 12,
  autonomyTimeBudgetSec: 180,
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

async function pageTargets() {
  const rows = await (await originalFetch(`${cdpEndpoint}/json/list`)).json();
  return rows.filter(item => item.type === 'page');
}

async function observePages(record = true) {
  const pages = await pageTargets();
  const observedPages = [];
  for (const page of pages) {
    const state = await cdpEvaluate(page, `(() => ({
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
    observedPages.push({ targetId: page.id, ...state });
  }
  const active = observedPages.find(page => page.visibility === 'visible') ?? null;
  if (!active) throw new Error('CDP did not expose a visible page target');
  const observation = {
    at: Date.now(),
    activeTargetId: active.targetId,
    activePath: active.path,
    activeTitle: active.title,
    activeNavigationType: active.navigationType,
    targetCount: observedPages.length,
    pages: observedPages,
  };
  if (record) observations.push(observation);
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

async function readStableWindowTree(windowId, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId });
    if ((last?.elements ?? []).some(element => element?.role === 'window')) return last;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return last;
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
    import('../dist/autonomy/uiaPerception.js'),
    import('../dist/textReader.js'),
    import('../dist/tools/listWindows.js'),
    import('../dist/tools/switchWindow.js'),
    import('../dist/vlm/connection.js'),
    import('../dist/vlm/index.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  probeSystem = system;
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  const { makeDefaultReadWords, createPerceive } = modules[5];
  const { uiaElementsFromTree, uiaWindowRectFromTree } = modules[6];
  textReader = modules[7];
  const { listWindowsTool } = modules[8];
  const { switchWindowTool } = modules[9];
  const { ConnectionStore } = modules[10];
  const { configureVlm } = modules[11];

  const originalPressHotkey = system.pressHotkey.bind(system);
  const originalTypeText = system.typeText.bind(system);
  const originalClickMouse = system.clickMouse.bind(system);
  const originalScroll = system.scroll.bind(system);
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
  system.clickMouse = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    const at = Date.now();
    try {
      const result = await originalClickMouse(...args);
      clickDispatches.push({ at, x: args[0], y: args[1], foreground });
      return result;
    } catch (error) {
      clickDispatches.push({ at, x: args[0], y: args[1], foreground, error: safeError(error) });
      throw error;
    }
  };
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
  restoreSystem = () => {
    system.pressHotkey = originalPressHotkey;
    system.typeText = originalTypeText;
    system.clickMouse = originalClickMouse;
    system.scroll = originalScroll;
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

  cdpEndpoint = await readCdpEndpoint();
  setup.cdp_endpoint = cdpEndpoint;
  await waitFor(async () => {
    const pages = await pageTargets();
    return pages.length === 1 && pages[0].url === oneUrl;
  }, 20_000, 'initial CDP page target');
  initialTargetId = (await pageTargets())[0].id;
  setup.initial_target_id = initialTargetId;
  setup.one_url = oneUrl;
  setup.two_url = twoUrl;
  setup.three_url = threeUrl;
  await waitFor(() => serverState.ready === true, 10_000, 'initial pageshow event');
  const initialObservation = await observePages(true);
  if (initialObservation.activePath !== '/one' || initialObservation.targetCount !== 1) {
    throw new Error('initial CDP observation was not the single /one page');
  }

  const inventoryDeadline = Date.now() + 20_000;
  while (Date.now() < inventoryDeadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    target = (listed.state_anchor?.windows ?? []).find(item =>
      /msedge\.exe/i.test(item.process_name ?? '') && String(item.title ?? '').includes(`Edge Navigation ONE ${process.pid}`)) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('isolated Edge navigation window was not enumerated');
  const edgeProcesses = await listEdgeProbeProcesses();
  const targetProcess = edgeProcesses.find(item => item.pid === target.process_id);
  const commandLineVerified = targetProcess?.commandLine.includes(profile) === true;
  if (!commandLineVerified) throw new Error('enumerated Edge window is not bound to this probe profile');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.profile = profile;
  setup.edge_process_count = edgeProcesses.length;
  setup.command_line_verified = commandLineVerified;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS' || switched.state_anchor?.focus_handoff?.verified !== true) {
    throw new Error(`production switch_window did not verify foreground handoff: ${JSON.stringify(switched)}`);
  }
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  diagnostics.window_switch = switched;

  initialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const windowRect = initialElements.find(element => element.role === 'window')?.rect;
  if (!windowRect) throw new Error('exact-window UIA tree has no window rectangle');
  setup.initial_window_rect = windowRect;
  const screen = await system.getScreenSize(true);
  setup.screen_size = { width: screen.width, height: screen.height };
  const pointer = {
    x: Math.floor((windowRect.x + windowRect.width / 2) * screen.width),
    y: Math.floor((windowRect.y + windowRect.height / 2) * screen.height),
  };
  setup.pointer_centered = await centerPointerForProbe(pointer.x, pointer.y);
  const initialPngPath = OUT.replace(/\.json$/i, '') + '.initial.png';
  diagnostics.initial_png = await captureWindowPng(initialTree, initialPngPath);
  const initialWords = await makeDefaultReadWords('eng', { serverFirst: true })(readFileSync(initialPngPath));
  diagnostics.initial_ocr_words = initialWords.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  let lastObservedActionCount = 0;
  const criteriaRecheck = async () => {
    const actionCount = hotkeyDispatches.length + typeDispatches.length + clickDispatches.length + scrollDispatches.length;
    if (actionCount > lastObservedActionCount) {
      lastObservedActionCount = actionCount;
      const observation = await observePages(true);
      recheckCalls.push({ actionCount, observedAt: observation.at, activeTargetId: observation.activeTargetId, activePath: observation.activePath, targetCount: observation.targetCount });
    }
    return null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const finalObservation = await observePages(false);
    const finalObserverTree = await readStableWindowTree(target.window_id);
    const finalObserverIdentity = await system.getForegroundWindowIdentity();
    finalPerceiveStartedAt = Date.now();
    const finalPerceived = await finalPerceive();
    finalPerceiveFinishedAt = Date.now();
    diagnostics.final_observer_snapshot = {
      takenAt: finalPerceived.takenAt,
      notes: finalPerceived.notes,
      degraded: finalPerceived.degraded,
      labels: finalPerceived.elements.map(element => element.label),
    };
    diagnostics.final_perceive_started_at = finalPerceiveStartedAt;
    diagnostics.final_perceive_finished_at = finalPerceiveFinishedAt;
    diagnostics.final_observer_uia_tree = finalObserverTree;
    const serverOk = navigationServerEvidenceMatches(serverState);
    const observationOk = navigationObservationMatches(observations, initialTargetId);
    const reloadOk = finalObservation.activeNavigationType === 'reload';
    const initialTabOk = Array.isArray(finalObservation.pages) &&
      finalObservation.pages.some(page => page.targetId === initialTargetId && page.path === '/one');
    const titleOk = (finalObserverTree?.elements ?? []).some(element => element.role === 'window') &&
      finalObserverIdentity?.windowId === target.window_id &&
      String(finalObserverIdentity?.title ?? '').includes('Edge Navigation THREE');
    const checkpoints = [
      { index: 0, kind: 'server.ready', status: serverState.ready === true ? 'pass' : 'fail', evidence: `ready=${serverState.ready}` },
      { index: 1, kind: 'server.navigation_history_reload', status: serverOk ? 'pass' : 'fail', evidence: `events=${JSON.stringify(serverState.events)}` },
      { index: 2, kind: 'cdp.final_two_tabs', status: observationOk ? 'pass' : 'fail', evidence: `active=${finalObservation.activeTargetId}/${finalObservation.activePath} targets=${finalObservation.targetCount}` },
      { index: 3, kind: 'cdp.reload_navigation_type', status: reloadOk ? 'pass' : 'fail', evidence: `navigationType=${finalObservation.activeNavigationType}` },
      { index: 4, kind: 'cdp.initial_tab_preserved', status: initialTabOk ? 'pass' : 'fail', evidence: `initialTargetId=${initialTargetId}` },
      { index: 5, kind: 'uia.final_title_three', status: titleOk ? 'pass' : 'fail', evidence: `titleThree=${titleOk}` },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent Edge navigation checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  phase = 'autonomy';
  const autonomyDeps = {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 30_000,
    lastSnapshotRef: snapshotSlot,
  };
  finalPerceive = createPerceive({
    targetWindowId: target.window_id,
    lastSnapshotRef: snapshotSlot,
    ocrLang: 'eng',
    ocrServerFirst: true,
    uiaElements: async size => {
      const tree = await readStableWindowTree(target.window_id);
      return {
        elements: uiaElementsFromTree(tree?.elements, size.width, size.height),
        windowRect: uiaWindowRectFromTree(tree?.elements, size.width, size.height),
      };
    },
  });
  const tools = buildAllTools(config, autonomyDeps);
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');
  const defaultPath = Object.hasOwn(autonomyDeps, 'groundVlm') === false && Object.hasOwn(autonomyDeps, 'client') === false && Object.hasOwn(autonomyDeps, 'beforePerceive') === false;
  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 12,
    time_budget_sec: 180,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  await waitFor(() => serverState.events.length >= 6, 10_000, 'final navigation pageshow event');
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalTree = await readStableWindowTree(target.window_id);
  diagnostics.final_uia_tree = finalTree;
  const finalPngPath = OUT.replace(/\.json$/i, '') + '.final.png';
  diagnostics.final_png = await captureWindowPng(finalTree, finalPngPath);
  const finalWords = await makeDefaultReadWords('eng', { serverFirst: true })(readFileSync(finalPngPath));
  diagnostics.final_ocr_words = finalWords.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));
  const finalObservation = await observePages(false);

  const timeline = navigationActionTimeline({
    hotkeyDispatches,
    typeDispatches,
    clickDispatches,
    scrollDispatches,
    targetWindowId: target.window_id,
    twoUrl,
    threeUrl,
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
  const vlmScopeOk = navigationVlmScopeMatches({
    requests,
    targetWindowId: target.window_id,
    frameSize,
    firstActionAt: timeline?.firstActionAt,
    lastActionAt: timeline?.lastActionAt,
  });
  const serverOk = navigationServerEvidenceMatches(serverState);
  const observationOk = navigationObservationMatches(observations, initialTargetId);
  const initialOcrText = diagnostics.initial_ocr_words.map(word => word.label).join(' ');
  const finalOcrText = diagnostics.final_ocr_words.map(word => word.label).join(' ');
  const finalSnapshotLabels = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements.map(element => element.label) : [];
  const finalState = toolOutput?.state_anchor?.final_state;
  const finalGroundingRequest = vlmRecordings.some(record => record.kind === 'grounding' && record.ok === true &&
    record.contentLength > 0 && Number.isFinite(record.at) &&
    record.at >= (finalPerceiveStartedAt ?? Number.POSITIVE_INFINITY) &&
    record.at <= (finalPerceiveFinishedAt ?? Number.NEGATIVE_INFINITY));
  const checks = {
    edge_profile_binding: commandLineVerified === true,
    cdp_target_discovered: typeof initialTargetId === 'string' && initialTargetId.length > 0,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_window_rect_present: windowRect !== null,
    initial_http_ready: serverState.ready === true,
    initial_ocr_one_present: /ONE PAGE/i.test(initialOcrText),
    window_switch_verified: switched.status === 'SUCCESS' && switched.state_anchor?.focus_handoff?.verified === true,
    pointer_centered: setup.pointer_centered?.method === 'win32-set-cursor-pos-probe-setup',
    default_vlm_path: defaultPath,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 10 && toolOutput?.state_anchor?.criteria?.total === 10,
    audit_healthy: toolOutput?.state_anchor?.verdict === 'healthy',
    audit_score_100: toolOutput?.state_anchor?.score === 100,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 6 && finalState?.partialScore?.total === 6,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    server_evidence_core_matches: serverOk,
    cdp_observation_core_matches: observationOk,
    action_timeline_ordered: timeline !== null,
    physical_hotkey_exact_count: hotkeyDispatches.length === 8,
    physical_type_exact_count: typeDispatches.length === 2,
    physical_click_zero: clickDispatches.length === 0,
    physical_scroll_zero: scrollDispatches.length === 0,
    final_active_page_three: finalObservation.activePath === '/three',
    final_target_count_two: finalObservation.targetCount === 2,
    final_target_distinct: finalObservation.activeTargetId !== initialTargetId,
    initial_tab_preserved: finalObservation.pages.some(page => page.targetId === initialTargetId && page.path === '/one'),
    final_navigation_type_reload: finalObservation.activeNavigationType === 'reload',
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_title_three: (finalTree?.elements ?? []).some(element => element.role === 'window') &&
      finalIdentity?.windowId === target.window_id && String(finalIdentity?.title ?? '').includes('Edge Navigation THREE'),
    final_ocr_three_present: /THREE PAGE/i.test(finalOcrText),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_has_three: finalSnapshotLabels.some(label => /THREE PAGE/i.test(label)),
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_vlm_window_scoped: finalSnapshot?.notes?.includes('vlm-window-scoped') === true,
    final_snapshot_vlm_lineage: finalGroundingRequest === true && finalSnapshot?.takenAt > timeline?.lastActionAt &&
      finalSnapshot?.notes?.includes('vlm-window-scoped') === true,
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_grounding_replies: vlmRecordings.some(record => record.kind === 'grounding' && record.ok === true && record.contentLength > 0),
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 96,
    vlm_scope_core_matches: vlmScopeOk,
    vlm_candidate_labels_observed: vlmRecordings.some(record => Array.isArray(record.candidateLabels) && record.candidateLabels.length > 0),
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  report = {
    status: Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL',
    scope: 'production configureVlm/buildAllTools/autonomous_run default VLM path with real canonical GLM on isolated Edge, exact Ctrl+T→Ctrl+L→TYPE→Enter→Ctrl+L→TYPE→Enter→Alt+Left→Alt+Right→Ctrl+R navigation/history/reload chain, exact-window UIA/OCR/VLM scope, physical dispatch evidence, loopback HTTP pageshow/request truth and independent CDP tab identity',
    target_window_id: target.window_id,
    target_pid: target.process_id,
    page_url: oneUrl,
    checks,
    setup,
    actions: timeline === null ? [] : timeline.actions.map(action => action.kind === 'hotkey' ? `hotkey:${action.keys.join('+')}` : `type:${action.text}`),
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    hotkey_dispatches: hotkeyDispatches,
    type_dispatches: typeDispatches,
    click_dispatches: clickDispatches,
    scroll_dispatches: scrollDispatches,
    server_state: serverState,
    observations,
    final_observation: finalObservation,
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
      independent_http_pageshow_and_request_truth: true,
      independent_cdp_tab_identity: true,
      scripted_navigation_or_reload: false,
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
    scope: 'production default-VLM Edge navigation, history and reload E2E',
    error: safeError(error, vlmConnection?.apiKey),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    page_url: oneUrl,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    hotkey_dispatches: hotkeyDispatches,
    type_dispatches: typeDispatches,
    click_dispatches: clickDispatches,
    scroll_dispatches: scrollDispatches,
    server_state: serverState,
    observations,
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
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  cleanup = await stopEdgeProbeProcesses();
  try { await new Promise(resolve => server.close(resolve)); } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.cleanup_edge_residual_zero = navigationCleanupMatches(cleanup);
    report.checks.navigation_evidence_core_matches = navigationEvidenceMatches({
      hotkeyDispatches,
      typeDispatches,
      clickDispatches,
      scrollDispatches,
      targetWindowId: report.target_window_id,
      twoUrl,
      threeUrl,
      serverState,
      observations,
      initialTargetId,
      requests: report.vlm?.requests ?? [],
      frameSize: diagnostics.initial_png?.frameSize,
      cleanup,
    }) === true;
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

