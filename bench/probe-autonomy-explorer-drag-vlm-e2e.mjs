import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { candidateLabelsFromPrompt } from './vlmProbeCore.mjs';
import { clicksWithinWindow, vlmImageFitsWindowEnvelope } from './movingWindowGeometryCore.mjs';
import { windowRectMatchesTarget, windowTargetPixels } from './windowedGeometryCore.mjs';
import { dragCleanupMatches, dragEndpointsMatchElements, dragEvidenceMatches, dragPathWithinWindow, dragVlmScopeMatches } from './explorerDragEvidenceCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-explorer-drag-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const VLM_MAX_DIMENSION = 1568;
const EXPLORER_DRAG_TARGET = Object.freeze({ x: 0.08, y: 0.08, width: 0.52, height: 0.68 });
const temp = mkdtempSync(join(tmpdir(), 'dsh-explorer-drag-vlm-'));
const tempToken = temp.split(String.fromCharCode(92)).pop();
const sourcePath = join(temp, 'proof.txt');
const destDir = join(temp, 'DEST');
const destPath = join(destDir, 'proof.txt');
const expectedText = 'EXPLORER DRAG PROOF\n';
const expectedBytes = Buffer.from(expectedText, 'utf8');
const expectedSha256 = createHash('sha256').update(expectedBytes).digest('hex');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(destDir, { recursive: true });
mkdirSync(mmapDir, { recursive: true });
writeFileSync(sourcePath, expectedBytes);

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
const vlmCropRequests = [];
let vlmRequestCount = 0;
let expectedFrameCrop = null;
let expectedFrameSize = null;

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  if (typeof secret === 'string' && secret !== '') text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}\b/gi, '[REDACTED]')
    .replace(/\s+/g, ' ').trim().slice(0, 500);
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

function expectedVlmImageSize(size) {
  const width = size?.width;
  const height = size?.height;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return null;
  const longEdge = Math.max(width, height);
  if (longEdge <= VLM_MAX_DIMENSION) return { width, height };
  return {
    width: width >= height ? VLM_MAX_DIMENSION : Math.max(1, Math.round((width * VLM_MAX_DIMENSION) / longEdge)),
    height: height > width ? VLM_MAX_DIMENSION : Math.max(1, Math.round((height * VLM_MAX_DIMENSION) / longEdge)),
  };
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
  const kind = vlmRequestKind(system, prompt);
  const candidateLabels = candidateLabelsFromPrompt(prompt);
  const record = {
    at: Date.now(),
    kind,
    candidateLabels,
    candidateLabelCount: Array.isArray(candidateLabels) ? candidateLabels.length : 0,
    ok: false,
    httpStatus: null,
    model: payload.model ?? null,
    promptLength: prompt.length,
    promptSha256: createHash('sha256').update(prompt).digest('hex'),
    imageCount: imageUrls.length,
    images: [],
    rawLength: 0,
    contentLength: 0,
    usage: { promptTokens: 0, completionTokens: 0 },
    error: null,
  };
  for (const imageUrl of imageUrls) {
    const comma = String(imageUrl).indexOf(',');
    if (comma < 0) continue;
    const bytes = Buffer.from(String(imageUrl).slice(comma + 1), 'base64');
    const meta = await sharp(bytes).metadata();
    const image = {
      width: meta.width ?? 0,
      height: meta.height ?? 0,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    record.images.push(image);
    vlmCropRequests.push({ at: record.at, kind, ...image });
  }
  try {
    const response = await originalFetch(input, init);
    record.httpStatus = response.status;
    let responseText = '';
    try { responseText = await response.clone().text(); } catch { /* response body remains owned by caller */ }
    record.rawLength = responseText.length;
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

const goal = '拖动 "proof" 到 "DEST"';
const successCriteria = [goal];
const observerCalls = [];
const recheckCalls = [];
const physicalClicks = [];
const physicalDrags = [];
const hotkeyDispatches = [];
const typeDispatches = [];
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
let backend;
let textReader;
let system;
let listWindowsTool;
let switchWindowTool;
let restoreSystem = () => {};
let explorer;
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity = null;
let initialTree = null;
let finalTree = null;
let initialTruth = null;
let finalTruth = null;
let initialSourceRect = null;
let initialDestinationRect = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;

function fileTruth(path) {
  if (!existsSync(path)) return { exists: false, size: 0, sha256: '', text: '' };
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    exists: true,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    text: bytes.toString('utf8'),
    mtimeMs: stat.mtimeMs,
  };
}

function dragTruth() {
  const source = fileTruth(sourcePath);
  const destination = fileTruth(destPath);
  const sourceAbsent = source.exists === false;
  const destinationExact = destination.exists === true && destination.size === expectedBytes.length &&
    destination.sha256 === expectedSha256 && destination.text === expectedText;
  return { source, destination, sourceAbsent, destinationExact, moved: sourceAbsent && destinationExact };
}

async function listWindows() {
  const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows failed: ${listed.state_anchor?.error}`);
  return listed.state_anchor?.windows ?? [];
}

async function closeExplorerWindow(windowId) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('Explorer cleanup requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);' -ErrorAction Stop; [DshProbe.User32]::PostMessage([IntPtr]${hwnd},16,[IntPtr]::Zero,[IntPtr]::Zero) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
}

async function placeExplorerWindow(windowId, targetRect) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('placeExplorerWindow requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  if (!Number.isSafeInteger(hwnd) || hwnd > 0xFFFFFFFF) throw new Error('placeExplorerWindow HWND is out of range');
  const screen = await system.getScreenSize(true);
  const pixels = windowTargetPixels(targetRect, screen.width, screen.height);
  const script = `Add-Type -Namespace DshProbe -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);' -ErrorAction Stop; [DshProbe.User32]::SetProcessDPIAware() | Out-Null; [DshProbe.User32]::ShowWindow([IntPtr]${hwnd},9) | Out-Null; [DshProbe.User32]::SetWindowPos([IntPtr]${hwnd},[IntPtr]::Zero,${pixels.x},${pixels.y},${pixels.width},${pixels.height},20) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
  return { window_id: windowId, target: targetRect, screen, pixels };
}

async function writeWindowCrop(frame, rect, outPath) {
  const meta = await sharp(frame).metadata();
  if (!Number.isInteger(meta.width) || !Number.isInteger(meta.height) || meta.width < 1 || meta.height < 1) {
    throw new Error('Explorer evidence frame has invalid dimensions');
  }
  const crop = {
    x0: Math.max(0, Math.floor(rect.x * meta.width)),
    y0: Math.max(0, Math.floor(rect.y * meta.height)),
    x1: Math.min(meta.width, Math.ceil((rect.x + rect.width) * meta.width)),
    y1: Math.min(meta.height, Math.ceil((rect.y + rect.height) * meta.height)),
  };
  if (crop.x1 <= crop.x0 || crop.y1 <= crop.y0) throw new Error('Explorer evidence crop is empty');
  const png = await sharp(frame)
    .extract({ left: crop.x0, top: crop.y0, width: crop.x1 - crop.x0, height: crop.y1 - crop.y0 })
    .png()
    .toBuffer();
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, png);
  const pngMeta = await sharp(png).metadata();
  return {
    path: outPath,
    frameSize: { width: meta.width, height: meta.height },
    crop,
    pngSize: { width: pngMeta.width, height: pngMeta.height },
  };
}

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  ({ listWindowsTool } = await import('../dist/tools/listWindows.js'));
  ({ switchWindowTool } = await import('../dist/tools/switchWindow.js'));
  const { buildAllTools } = await import('../dist/tools/index.js');
  const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');
  const { configureVlm } = await import('../dist/vlm/index.js');
  const { ConnectionStore } = await import('../dist/vlm/connection.js');
  const { makeDefaultReadWords } = await import('../dist/autonomy/runtime.perceive.js');
  textReader = await import('../dist/textReader.js');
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

  const originalClickMouse = system.clickMouse.bind(system);
  const originalDragMouse = system.dragMouse.bind(system);
  const originalPressHotkey = system.pressHotkey.bind(system);
  const originalTypeText = system.typeText.bind(system);
  system.clickMouse = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    physicalClicks.push({ at: Date.now(), x: args[0], y: args[1], button: args[2], clickCount: args[3], foreground });
    return originalClickMouse(...args);
  };
  system.dragMouse = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    physicalDrags.push({
      at: Date.now(),
      start: { x: args[0]?.x, y: args[0]?.y },
      end: { x: args[1]?.x, y: args[1]?.y },
      expectedSize: args[3] ?? null,
      foreground,
    });
    return originalDragMouse(...args);
  };
  system.pressHotkey = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    hotkeyDispatches.push({ at: Date.now(), keys: [...args[0]], foreground });
    return originalPressHotkey(...args);
  };
  system.typeText = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    typeDispatches.push({ at: Date.now(), text: args[0], clearFirst: args[1], expectedWindowId: args[4], foreground });
    return originalTypeText(...args);
  };
  restoreSystem = () => {
    system.clickMouse = originalClickMouse;
    system.dragMouse = originalDragMouse;
    system.pressHotkey = originalPressHotkey;
    system.typeText = originalTypeText;
  };

  await backend.ensureBackend();
  const before = await listWindows();
  const preexistingExplorer = before.filter(item => typeof item.title === 'string' && item.title.trim() !== '' &&
    !/^Program Manager$/i.test(item.title.trim()) && /explorer/i.test(item.process_name ?? ''));
  if (preexistingExplorer.length !== 0) {
    throw new Error(`probe refuses to run while Explorer file windows already exist: ${JSON.stringify(preexistingExplorer)}`);
  }
  setup.preexisting_explorer_file_windows = preexistingExplorer;

  explorer = childProcess.spawn('explorer.exe', [temp], { stdio: 'ignore', windowsHide: false });
  explorer.unref();
  const readyDeadline = Date.now() + 15_000;
  while (Date.now() < readyDeadline) {
    const windows = await listWindows();
    target = windows.find(item => /explorer/i.test(item.process_name ?? '') &&
      String(item.title ?? '').startsWith(tempToken)) ?? null;
    if (target) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('unique temporary Explorer window was not enumerated');
  setup.target_window_id = target.window_id;
  setup.target_pid = target.process_id;
  setup.target_title = target.title;
  setup.target_process_path = target.process_path;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  setup.window_placement = await placeExplorerWindow(target.window_id, EXPLORER_DRAG_TARGET);
  await new Promise(resolve => setTimeout(resolve, 400));
  setup.foreground_after_ready = await system.getForegroundWindowIdentity();

  const uiaStarted = Date.now();
  const uiaDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
    });
    if ((initialTree.elements ?? []).some(element => element.role === 'listitem' && /^proof$/i.test(element.name)) &&
        (initialTree.elements ?? []).some(element =>
          (element.role === 'listitem' || element.role === 'treeitem') && /^DEST$/i.test(element.name))) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < uiaDeadline);
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.initial_uia_tree = initialTree;
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const initialWindowRect = initialElements.find(element => element.role === 'window')?.rect;
  if (!initialWindowRect) throw new Error('exact-window Explorer UIA tree has no window rectangle');
  if (!windowRectMatchesTarget(initialWindowRect, EXPLORER_DRAG_TARGET)) {
    throw new Error(`Explorer window geometry missed the drag target: ${JSON.stringify(initialWindowRect)}`);
  }
  const initialSourceElement = initialElements.find(element => element.role === 'listitem' && /^proof$/i.test(element.name));
  const initialDestinationElement = initialElements.find(element =>
    (element.role === 'listitem' || element.role === 'treeitem') && /^DEST$/i.test(element.name));
  if (!initialSourceElement?.rect || !initialDestinationElement?.rect) {
    throw new Error('exact-window Explorer UIA tree lacks source or destination rectangle');
  }
  initialSourceRect = initialSourceElement.rect;
  initialDestinationRect = initialDestinationElement.rect;
  setup.initial_source_rect = initialSourceRect;
  setup.initial_destination_rect = initialDestinationRect;
  const screen = await system.getScreenSize(true);
  setup.screen_size = { width: screen.width, height: screen.height };
  const screenCropBox = {
    x0: Math.max(0, Math.floor(initialWindowRect.x * screen.width)),
    y0: Math.max(0, Math.floor(initialWindowRect.y * screen.height)),
    x1: Math.min(screen.width, Math.ceil((initialWindowRect.x + initialWindowRect.width) * screen.width)),
    y1: Math.min(screen.height, Math.ceil((initialWindowRect.y + initialWindowRect.height) * screen.height)),
  };
  setup.vlm_crop_box = screenCropBox;
  const frame = await backend.captureCleanPng();
  const initialCrop = await writeWindowCrop(frame, initialWindowRect, OUT.replace(/\.json$/i, '') + '-initial.png');
  expectedFrameSize = initialCrop.frameSize;
  expectedFrameCrop = initialCrop.crop;
  const diagnosticCrop = await sharp(frame)
    .extract({
      left: expectedFrameCrop.x0,
      top: expectedFrameCrop.y0,
      width: expectedFrameCrop.x1 - expectedFrameCrop.x0,
      height: expectedFrameCrop.y1 - expectedFrameCrop.y0,
    })
    .png()
    .toBuffer();
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(diagnosticCrop);
  diagnostics.initial_frame_path = initialCrop.path;
  diagnostics.ocr_screen_crop_box = screenCropBox;
  diagnostics.ocr_frame_size = expectedFrameSize;
  diagnostics.ocr_frame_crop_box = expectedFrameCrop;
  diagnostics.ocr_words = words.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  initialTruth = dragTruth();

  const criteriaRecheck = async () => {
    const truth = dragTruth();
    recheckCalls.push({ observedAt: Date.now(), ...truth });
    return truth.moved ? successCriteria[0] : null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound Explorer goal/criteria request' };
    }
    const deadline = Date.now() + 15_000;
    let truth = dragTruth();
    while (Date.now() < deadline && !truth.moved) {
      await new Promise(resolve => setTimeout(resolve, 50));
      truth = dragTruth();
    }
    const checkpoints = [
      { index: 0, kind: 'file.source-absent', status: truth.sourceAbsent ? 'pass' : 'fail', evidence: `source=${JSON.stringify(truth.source)}` },
      { index: 1, kind: 'file.destination-exact', status: truth.destinationExact ? 'pass' : 'fail', evidence: `destination=${JSON.stringify(truth.destination)}` },
    ];
    const passed = checkpoints.filter(checkpoint => checkpoint.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent filesystem move checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const config = {
    autonomyEnabled: true,
    autonomyMaxSteps: 10,
    autonomyTimeBudgetSec: 240,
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
  const autonomyDeps = {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 20_000,
    lastSnapshotRef: snapshotSlot,
  };
  const tools = buildAllTools(config, autonomyDeps);
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 10,
    time_budget_sec: 240,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const dragDeadline = Date.now() + 15_000;
  finalTruth = dragTruth();
  while (Date.now() < dragDeadline && !finalTruth.moved) {
    await new Promise(resolve => setTimeout(resolve, 50));
    finalTruth = dragTruth();
  }
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id,
  });
  diagnostics.final_uia_tree = finalTree;
  diagnostics.final_directory_entries = readdirSync(temp);
  const finalElements = Array.isArray(finalTree?.elements) ? finalTree.elements : [];
  const finalWindowRect = finalElements.find(element => element.role === 'window')?.rect;
  if (!finalWindowRect) throw new Error('final exact-window Explorer UIA tree has no window rectangle');
  if (!windowRectMatchesTarget(finalWindowRect, EXPLORER_DRAG_TARGET)) {
    throw new Error(`final Explorer window geometry missed the drag target: ${JSON.stringify(finalWindowRect)}`);
  }
  const finalScreenCropBox = {
    x0: Math.max(0, Math.floor(finalWindowRect.x * screen.width)),
    y0: Math.max(0, Math.floor(finalWindowRect.y * screen.height)),
    x1: Math.min(screen.width, Math.ceil((finalWindowRect.x + finalWindowRect.width) * screen.width)),
    y1: Math.min(screen.height, Math.ceil((finalWindowRect.y + finalWindowRect.height) * screen.height)),
  };
  const finalFrameBuffer = await backend.captureCleanPng();
  const finalCrop = await writeWindowCrop(finalFrameBuffer, finalWindowRect, OUT.replace(/\.json$/i, '') + '.png');
  diagnostics.final_frame_path = finalCrop.path;
  diagnostics.final_screen_crop_box = finalScreenCropBox;
  diagnostics.final_source_frame_size = finalCrop.frameSize;
  diagnostics.final_frame_crop_box = finalCrop.crop;
  diagnostics.final_png_size = finalCrop.pngSize;

  const trajectoryActions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const dispatchQueues = {
    click: [...physicalClicks],
    hotkey: [...hotkeyDispatches],
    type: [...typeDispatches],
  };
  const actions = (pilotRecord?.trajectory ?? []).map(step => {
    if (step.kind === 'hotkey') {
      const dispatch = dispatchQueues.hotkey.shift();
      return `hotkey:${dispatch?.keys?.join('+') ?? step.label ?? ''}`.toLowerCase();
    }
    if (step.kind === 'type') {
      const dispatch = dispatchQueues.type.shift();
      return `type:${dispatch?.text ?? step.label ?? ''}`;
    }
    return `${step.kind}:${step.label ?? ''}`;
  });
  const dragLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'drag')
    .map(step => String(step.label ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  const finalState = toolOutput?.state_anchor?.final_state;
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const initialSource = initialTruth.source;
  const initialDestination = initialTruth.destination;
  const groundingReplies = vlmRecordings.filter(record => record.kind === 'grounding');
  const sceneReplies = vlmRecordings.filter(record => record.kind === 'scene');
  const targetWidth = expectedFrameCrop.x1 - expectedFrameCrop.x0;
  const targetHeight = expectedFrameCrop.y1 - expectedFrameCrop.y0;
  const targetPixels = { width: targetWidth, height: targetHeight };
  const expectedVlmSize = expectedVlmImageSize(targetPixels);
  const targetScreenPixels = setup.window_placement?.pixels ?? windowTargetPixels(EXPLORER_DRAG_TARGET, screen.width, screen.height);
  const hasWindowSizedRequest = expectedVlmSize !== null && vlmRecordings.some(record =>
    record.ok === true && record.images.some(image =>
      image.width === expectedVlmSize.width && image.height === expectedVlmSize.height));
  const vlmImagesMatchTargetWindow = vlmRecordings.length > 0 && vlmRecordings.every(record =>
    record.images.every(image => vlmImageFitsWindowEnvelope(image, targetPixels)));
  const noFullFrameVlmRequest = vlmCropRequests.every(image =>
    !(image.width === expectedFrameSize.width && image.height === expectedFrameSize.height));
  const allClicksTargetForeground = physicalClicks.every(click =>
    click.foreground?.windowId === target?.window_id);
  const allClicksWithinTargetWindow = physicalClicks.length === 0 ||
    clicksWithinWindow(physicalClicks, targetScreenPixels);
  const noTypeDispatches = typeDispatches.length === 0;
  const noHotkeyDispatches = hotkeyDispatches.length === 0;
  const allDragsTargetForeground = physicalDrags.length > 0 && physicalDrags.every(drag =>
    drag.foreground?.windowId === target?.window_id);
  const allDragsWithinTargetWindow = dragPathWithinWindow(physicalDrags, targetScreenPixels);
  const dragEndpointsMatchUia = dragEndpointsMatchElements(
    physicalDrags, initialSourceRect, initialDestinationRect, screen);
  const allVlmImages = vlmRecordings.flatMap(record => record.images);
  const dragVlmScopeOk = dragVlmScopeMatches(allVlmImages, targetPixels, expectedFrameSize);
  const snapshotElementsWithinTargetWindow = snapshotElements.length > 0 && snapshotElements.every(element => {
    const center = element?.center;
    return Number.isFinite(center?.x) && Number.isFinite(center?.y) &&
      center.x >= finalCrop.crop.x0 - 2 && center.x <= finalCrop.crop.x1 + 2 &&
      center.y >= finalCrop.crop.y0 - 2 && center.y <= finalCrop.crop.y1 + 2;
  });
  const sameBox = (a, b) => a?.x0 === b?.x0 && a?.y0 === b?.y0 &&
    a?.x1 === b?.x1 && a?.y1 === b?.y1;
  const diagnosticWords = Array.isArray(diagnostics.ocr_words) ? diagnostics.ocr_words : [];
  const checks = {
    no_preexisting_explorer_file_window: setup.preexisting_explorer_file_windows?.length === 0,
    target_enumerated: target !== null,
    target_process_is_explorer: /explorer/i.test(target?.process_name ?? ''),
    switch_handoff_verified: setup.switch_output?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target?.window_id,
    target_foreground_after_ready: setup.foreground_after_ready?.windowId === target?.window_id,
    initial_window_geometry: windowRectMatchesTarget(initialWindowRect, EXPLORER_DRAG_TARGET),
    final_window_geometry: windowRectMatchesTarget(finalWindowRect, EXPLORER_DRAG_TARGET),
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_source_present: initialElements.some(element => element.role === 'listitem' && /^proof$/i.test(element.name)),
    initial_uia_destination_present: initialElements.some(element =>
      (element.role === 'listitem' || element.role === 'treeitem') && /^DEST$/i.test(element.name)),
    initial_source_exact: initialSource.exists === true && initialSource.size === expectedBytes.length &&
      initialSource.sha256 === expectedSha256 && initialSource.text === expectedText,
    initial_destination_absent: initialDestination.exists === false,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 1 && toolOutput?.state_anchor?.criteria?.total === 1,
    audit_healthy: toolOutput?.state_anchor?.verdict === 'healthy',
    audit_score_100: toolOutput?.state_anchor?.score === 100,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 2 && finalState?.partialScore?.total === 2,
    observer_called_once: observerCalls.length === 1,
    criteria_recheck_called: recheckCalls.length > 0,
    policy_dragged_source: dragLabels.includes('PROOF'),
    policy_no_hotkey_dispatch: noHotkeyDispatches,
    policy_no_type_dispatch: noTypeDispatches,
    final_source_absent: finalTruth.sourceAbsent,
    final_destination_exact: finalTruth.destinationExact,
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_source_absent: !finalElements.some(element => element.role === 'listitem' && /^proof$/i.test(element.name)),
    final_uia_destination_present: finalElements.some(element =>
      (element.role === 'listitem' || element.role === 'treeitem') && /^DEST$/i.test(element.name)),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_snapshot_destination_context: /DEST/i.test(snapshotText) &&
      snapshotElements.some(element => /DEST/i.test(element.label)),
    final_snapshot_elements_within_target_window: snapshotElementsWithinTargetWindow,
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element =>
      /Step\s*Code|VMware|Desktop|新建文件夹|回收站/i.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !/Step\s*Code|VMware|Desktop|新建文件夹|回收站/i.test(snapshotText),
    final_snapshot_vlm_window_scoped: finalSnapshot?.notes?.includes('vlm-window-scoped') === true,
    final_snapshot_vlm_path_lineage: finalSnapshot?.notes?.includes('vlm-window-scoped') === true &&
      finalSnapshot?.notes?.some(note => note === 'vlm-reused-unchanged'
        || note.startsWith('vlm-local-refined:')
        || /^vlm-candidate-labels:[1-9]\d*$/.test(note)) === true,
    vlm_candidate_labels_observed: perceptionSnapshots.some(snapshot =>
      snapshot.notes.some(note => /^vlm-candidate-labels:[1-9]\d*$/.test(note))),
    vlm_candidate_labels_in_requests: groundingReplies.some(record =>
      Array.isArray(record.candidateLabels)
      && record.candidateLabels.some(label => /^proof(?:\.txt)?$/i.test(label))
      && record.candidateLabels.some(label => /^DEST$/i.test(label))),
    vlm_candidate_labels_bounded: groundingReplies.every(record =>
      !Array.isArray(record.candidateLabels)
      || (record.candidateLabels.length <= 64
        && record.candidateLabels.every(label => typeof label === 'string' && label.length <= 160)
        && record.candidateLabels.reduce((sum, label) => sum + label.length, 0) <= 6_000)),
    physical_clicks_target_foreground: allClicksTargetForeground,
    physical_clicks_within_target_window: allClicksWithinTargetWindow,
    physical_drags_target_foreground: allDragsTargetForeground,
    physical_drags_within_target_window: allDragsWithinTargetWindow,
    physical_drag_endpoints_match_uia: dragEndpointsMatchUia,
    drag_vlm_scope_matches: dragVlmScopeOk,
    foreground_identity_matched: finalIdentity?.windowId === target?.window_id,
    default_vlm_path: Object.hasOwn(autonomyDeps, 'groundVlm') === false
      && Object.hasOwn(autonomyDeps, 'client') === false,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_grounding_replies: groundingReplies.some(record => record.ok === true && record.contentLength > 0),
    vlm_scene_replies: sceneReplies.some(record => record.ok === true && record.contentLength > 0),
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 32,
    vlm_target_window_request: hasWindowSizedRequest,
    vlm_images_match_target_window: vlmImagesMatchTargetWindow,
    vlm_no_full_frame_request: noFullFrameVlmRequest,
    vlm_crop_excludes_desktop: vlmCropRequests.length > 0 && vlmCropRequests.every(image =>
      image.width * image.height < expectedFrameSize.width * expectedFrameSize.height),
    evidence_window_scoped: sameBox(diagnostics.ocr_screen_crop_box, setup.vlm_crop_box)
      && sameBox(diagnostics.ocr_frame_crop_box, expectedFrameCrop)
      && sameBox(diagnostics.final_screen_crop_box, finalScreenCropBox)
      && sameBox(diagnostics.final_frame_crop_box, finalCrop.crop),
    diagnostic_ocr_within_window: diagnosticWords.length > 0 && diagnosticWords.every(word => {
      const box = word?.bbox;
      return box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
        && box.x0 >= 0 && box.y0 >= 0
        && box.x1 <= targetWidth && box.y1 <= targetHeight
        && box.x1 > box.x0 && box.y1 > box.y0;
    }),
    diagnostic_ocr_no_desktop_text: !/Step\s*Code|VMware|Desktop|新建文件夹|回收站/i.test(
      diagnosticWords.map(word => word.label).join(' ')),
    final_png_window_scoped: diagnostics.final_png_size?.width === finalCrop.crop.x1 - finalCrop.crop.x0
      && diagnostics.final_png_size?.height === finalCrop.crop.y1 - finalCrop.crop.y0,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);
  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run default VLM path with real Windows Explorer, DPI-aware non-maximized window geometry, exact-window UIA/OCR/VLM requests, policy-generated drag move, physical drag trajectory and independent filesystem truth',
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    checks,
    setup,
    actions,
    trajectory_actions: trajectoryActions,
    physical_clicks: physicalClicks,
    physical_drags: physicalDrags,
    hotkey_dispatches: hotkeyDispatches,
    type_dispatches: typeDispatches,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_file_truth: initialTruth,
    final_file_truth: finalTruth,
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
      expected_frame_size: expectedFrameSize,
      expected_frame_crop: expectedFrameCrop,
      expected_final_frame_crop: finalCrop.crop,
      target_primary_size: targetPixels,
      expected_vlm_size: expectedVlmSize,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      temporary_directory_only: true,
      user_windows_targeted: false,
      explorer_process_killed: false,
      production_tool_entry: true,
      default_capture_ocr_uia_and_vlm: true,
      custom_ground_vlm_injected: false,
      exact_window_uia: true,
      uia_source_destination_rects: true,
      policy_generated_drag: true,
      physical_drag_trajectory: true,
      trusted_final_state_observer: true,
      independent_filesystem_truth: true,
      scripted_drag: false,
      vlm_used: true,
      vlm_driven_autonomy: true,
      desktop_host_model_e2e: passed,
      cross_platform: false,
      broad_real_task_determinism: false,
      comparative_best_in_world_evidence: false,
      top_level_goal_complete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production buildAllTools/autonomous_run default VLM path with real Windows Explorer drag move',
    error: safeError(error, vlmConnection?.apiKey),
    target_window_id: target?.window_id ?? null,
    target_pid: target?.process_id ?? null,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    physical_clicks: physicalClicks,
    physical_drags: physicalDrags,
    hotkey_dispatches: hotkeyDispatches,
    type_dispatches: typeDispatches,
    perception_snapshots: perceptionSnapshots,
    final_snapshot: finalSnapshot,
    final_identity: finalIdentity,
    vlm_configured: vlmConfigured,
    vlm: {
      model: vlmConnection?.model ?? DEFAULT_MODEL,
      endpoint_origin: vlmEndpoint?.origin ?? null,
      request_count: vlmRequestCount,
      blocked_requests: blockedVlmRequests,
      usage: sumUsage(vlmRecordings),
      recordings: vlmRecordings,
      expected_frame_size: expectedFrameSize,
      expected_frame_crop: expectedFrameCrop,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  const passedBeforeCleanup = report?.status === 'PASS';
  globalThis.fetch = originalFetch;
  restoreSystem();
  if (target?.window_id && listWindowsTool) {
    try {
      await closeExplorerWindow(target.window_id);
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const windows = await listWindows();
        if (!windows.some(item => item.window_id === target.window_id)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } catch { /* best effort; never kill explorer */ }
  }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  let residualExplorer = [];
  let cleanupEnumerationOk = false;
  try {
    residualExplorer = (await listWindows()).filter(item => item.window_id === target?.window_id);
    cleanupEnumerationOk = true;
  } catch { /* unavailable cleanup evidence fails closed */ }
  const cleanupEvidence = {
    targetWindowId: target?.window_id ?? '',
    residualWindows: cleanupEnumerationOk ? residualExplorer : [{ unavailable: true }],
    method: 'post-message-wm-close',
    killedExplorer: false,
  };
  if (report?.checks) {
    report.checks.cleanup_no_residual_explorer_window = cleanupEnumerationOk && residualExplorer.length === 0;
    report.checks.cleanup_evidence_core_matches = dragCleanupMatches(cleanupEvidence);
    report.checks.drag_evidence_core_matches = dragEvidenceMatches({
      initialTruth,
      finalTruth,
      expected: { bytes: expectedBytes.length, sha256: expectedSha256, text: expectedText },
      actions: report.actions,
      drags: physicalDrags,
      windowPixels: setup.window_placement?.pixels ?? null,
      vlmWindowPixels: expectedFrameCrop ? {
        width: expectedFrameCrop.x1 - expectedFrameCrop.x0,
        height: expectedFrameCrop.y1 - expectedFrameCrop.y0,
      } : null,
      sourceRect: initialSourceRect,
      destinationRect: initialDestinationRect,
      screenSize: setup.screen_size,
      images: vlmRecordings.flatMap(record => record.images),
      frameSize: expectedFrameSize,
      cleanup: cleanupEvidence,
    });
    report.status = passedBeforeCleanup && Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = {
    target_window_id: target?.window_id ?? null,
    method: 'post-message-wm-close',
    method_detail: 'PostMessage(WM_CLOSE) on exact probe HWND; explorer.exe is never killed',
    killed_explorer: false,
    residual_windows: residualExplorer,
    enumeration_ok: cleanupEnumerationOk,
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  writeFileSync(OUT.replace(/\.json$/i, '') + '.vlm.json', JSON.stringify({
    model: vlmConnection?.model ?? DEFAULT_MODEL,
    endpoint_origin: vlmEndpoint?.origin ?? null,
    request_count: vlmRequestCount,
    blocked_requests: blockedVlmRequests,
    usage: sumUsage(vlmRecordings),
    recordings: vlmRecordings,
    expected_frame_size: expectedFrameSize,
    expected_frame_crop: expectedFrameCrop,
    expected_final_frame_crop: diagnostics.final_frame_crop_box ?? null,
    target_primary_size: expectedFrameCrop ? {
      width: expectedFrameCrop.x1 - expectedFrameCrop.x0,
      height: expectedFrameCrop.y1 - expectedFrameCrop.y0,
    } : null,
    crop_requests: vlmCropRequests,
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
process.exit(report.status === 'PASS' ? 0 : 1);