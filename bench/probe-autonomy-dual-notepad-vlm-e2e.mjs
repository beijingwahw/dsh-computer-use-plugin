import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import {
  DUAL_NOTEPAD_TARGETS,
  decoyExceedsTargetRoiEnvelope,
  dualWindowGeometryMatches,
  normalizedRectToFramePixels,
  selectDualNotepadWindows,
} from './dualNotepadGeometryCore.mjs';
import { candidateLabelsFromPrompt } from './vlmProbeCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-dual-notepad-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const PROBE_BUFFER_SHA256 = '9b1b2dc93ca5544fd8a76cc8474a1acd9d2b027579ecb22804d3f5c341636eb6';
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-dual-vlm-'));
const fileName = 'report.txt';
const targetDir = join(temp, 'target');
const decoyDir = join(temp, 'decoy');
const textFile = join(targetDir, fileName);
const decoyFile = join(decoyDir, fileName);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(targetDir, { recursive: true });
mkdirSync(decoyDir, { recursive: true });
mkdirSync(mmapDir, { recursive: true });
writeFileSync(textFile, 'REPORT NAME\n', 'utf8');
writeFileSync(decoyFile, 'REPORT NAME\n', 'utf8');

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
  return text.replace(/(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]')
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
    vlmCropRequests.push({ kind, ...image });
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

const goal = 'Enter "Q4 REPORT" into the Notepad document, open the File menu, and press Ctrl+S to save the temporary file';
const successCriteria = ['ENTER "Q4 REPORT" 文本编辑器', 'CLICK 文件', 'HOTKEY Ctrl+S'];
const expectedText = 'Q4 REPORT';
const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, '');

async function runJson(file, args, timeout = 10_000) {
  const result = await execFileBounded(file, args, { timeout, maxBuffer: 1_048_576, windowsHide: true });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') throw new Error(`empty JSON output: ${file}`);
  return JSON.parse(stdout);
}

async function listNotepadProcesses() {
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'notepad.exe\'" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress';
  const result = await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 1_048_576, windowsHide: true,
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

async function listNotepadWindows() {
  const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
  return (listed?.state_anchor?.windows ?? []).filter(item => /Notepad/i.test(item.process_name ?? ''));
}

async function waitForNotepadWindows(predicate, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let windows = [];
  while (Date.now() < deadline) {
    windows = await listNotepadWindows();
    const matched = predicate(windows);
    if (matched) return matched;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Notepad window condition was not met: ${JSON.stringify(windows)}`);
}

async function readNotepadText(windowId) {
  try {
    const result = await runJson(PYTHON, [OBSERVER, 'read', windowId], 10_000);
    return result;
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function closeNotepadTab(windowId) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'close-tab', windowId, fileName], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function placeWindow(windowId, normalizedRect) {
  const match = /^win32:([1-9][0-9]{0,9})$/.exec(windowId);
  if (!match) throw new Error('placeWindow requires a canonical win32 window id');
  const hwnd = Number(match[1]);
  if (!Number.isSafeInteger(hwnd) || hwnd > 0xFFFFFFFF) throw new Error('placeWindow HWND is out of range');
  const screen = await system.getScreenSize(true);
  const pixels = normalizedRectToFramePixels(normalizedRect, screen.width, screen.height);
  const script = `Add-Type -Namespace DshDual -Name User32 -MemberDefinition '[DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow); [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);' -ErrorAction Stop; [DshDual.User32]::SetProcessDPIAware() | Out-Null; [DshDual.User32]::ShowWindow([IntPtr]${hwnd},9) | Out-Null; [DshDual.User32]::SetWindowPos([IntPtr]${hwnd},[IntPtr]::Zero,${pixels.x},${pixels.y},${pixels.width},${pixels.height},20) | Out-Null`;
  await execFileBounded('powershell.exe', ['-NoProfile', '-Command', script], {
    timeout: 5_000, maxBuffer: 131_072, windowsHide: true,
  });
  return { window_id: windowId, target: normalizedRect, screen, pixels };
}

function fileTruth(path) {
  if (!existsSync(path)) return { exists: false, text: '', normalizedText: '', size: 0, mtimeMs: 0, sha256: '' };
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    exists: true,
    text: bytes.toString('utf8'),
    normalizedText: normalizeDocument(bytes.toString('utf8')),
    size: bytes.length,
    mtimeMs: stat.mtimeMs,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

async function cleanNotepadProbeTabs(apply) {
  try {
    return await runJson(PYTHON, [
      OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : []),
      '--probe-buffer-sha256', PROBE_BUFFER_SHA256,
    ], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

let notepad;
let backend;
let system;
let textReader;
let listWindowsTool;
let switchWindowTool;
let target = null;
let decoy = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let decoyInitialTree = null;
let decoyFinalTree = null;
let initialRead = null;
let decoyInitialRead = null;
let finalRead = null;
let decoyFinalRead = null;
let initialFileState = null;
let finalFileState = null;
let decoyInitialFileState = null;
let decoyFinalFileState = null;
let initialWindowRect = null;
let decoyInitialWindowRect = null;
let expectedDecoyFrameCrop = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let preexistingNotepad = [];
let commandLineVerified = false;
let cleanup = null;
let preTabStateCleanup = null;
let postTabStateCleanup = null;
let phase = 'setup';
let restoreSystem = () => {};
const physicalClicks = [];
const typeDispatches = [];
const hotkeyDispatches = [];
const observerCalls = [];
const recheckCalls = [];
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
  autonomyMaxSteps: 6,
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

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(OBSERVER)) throw new Error(`Notepad UIA observer not found: ${OBSERVER}`);
  preexistingNotepad = await listNotepadProcesses();
  if (preexistingNotepad.length > 0) {
    throw new Error(`probe requires no pre-existing Notepad processes; found ${preexistingNotepad.length}`);
  }
  preTabStateCleanup = await cleanNotepadProbeTabs(true);
  if (preTabStateCleanup.status !== 'ok'
      || preTabStateCleanup.user_tabs.length !== 0
      || preTabStateCleanup.remaining_probe_state_files.length !== 0) {
    throw new Error(`probe TabState cleanup was not isolated: ${JSON.stringify(preTabStateCleanup)}`);
  }
  setup.tab_state_cleanup_before = preTabStateCleanup;

  notepad = childProcess.spawn('notepad.exe', [textFile], { stdio: 'ignore' });
  setup.launcher_pid = notepad.pid;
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
    import('../dist/vlm/index.js'),
    import('../dist/vlm/connection.js'),
  ]);
  backend = modules[0];
  system = modules[1].system;
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  const { makeDefaultReadWords } = modules[5];
  textReader = modules[6];
  listWindowsTool = modules[7].listWindowsTool;
  switchWindowTool = modules[8].switchWindowTool;
  const { configureVlm } = modules[9];
  const { ConnectionStore } = modules[10];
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
  const originalTypeText = system.typeText.bind(system);
  const originalPressHotkey = system.pressHotkey.bind(system);
  system.clickMouse = async (...args) => {
    if (phase === 'autonomy') {
      let foreground = null;
      try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
      physicalClicks.push({ x: args[0], y: args[1], button: args[2], clickCount: args[3], expectedSize: args[5], foreground });
    }
    return originalClickMouse(...args);
  };
  system.typeText = async (...args) => {
    if (phase === 'autonomy') {
      let foreground = null;
      try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
      typeDispatches.push({ text: args[0], clearFirst: args[1], expectedWindowId: args[4], foreground });
    }
    return originalTypeText(...args);
  };
  system.pressHotkey = async (...args) => {
    if (phase === 'autonomy') {
      let foreground = null;
      try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
      hotkeyDispatches.push({ keys: args[0], foreground });
    }
    return originalPressHotkey(...args);
  };
  restoreSystem = () => {
    system.clickMouse = originalClickMouse;
    system.typeText = originalTypeText;
    system.pressHotkey = originalPressHotkey;
  };

  try {
    target = await waitForNotepadWindows(windows =>
      windows.find(item => item.title?.includes(fileName)) ?? null, 30_000);
  } catch (error) {
    setup.initial_window_enumeration_error = safeError(error);
    const processes = await listNotepadProcesses();
    setup.initial_window_processes = processes;
    const launcherProcess = processes.find(item => item.pid === notepad.pid);
    if (launcherProcess?.commandLine.includes(textFile)) {
      await execFileBounded('taskkill.exe', ['/PID', String(notepad.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    notepad = childProcess.spawn('notepad.exe', [textFile], { stdio: 'ignore' });
    setup.retry_launcher_pid = notepad.pid;
    target = await waitForNotepadWindows(windows =>
      windows.find(item => item.title?.includes(fileName)) ?? null, 30_000);
  }
  if (!target) throw new Error('temporary target Notepad window was not enumerated after retry');

  const processes = await listNotepadProcesses();
  const targetProcess = processes.find(item => item.pid === target.process_id);
  const launcherProcess = processes.find(item => item.pid === notepad.pid);
  commandLineVerified = targetProcess?.parentPid === notepad.pid
    && targetProcess.commandLine.includes('/SESSION:')
    && launcherProcess?.commandLine.includes(textFile) === true;
  if (!commandLineVerified) {
    throw new Error('target Notepad window is not bound to this launcher and its unique temporary file');
  }
  setup.launcher_pid = notepad.pid;
  setup.target_pid = target.process_id;
  setup.target_path = textFile;
  setup.decoy_path = decoyFile;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();

  await system.pressHotkey(['ctrl', 'shift', 'n']);
  decoy = await waitForNotepadWindows(windows =>
    windows.find(item => item.window_id !== target.window_id && /无标题|Untitled/i.test(item.title ?? '')) ?? null);
  setup.decoy_created = { window_id: decoy.window_id, process_id: decoy.process_id, title: decoy.title };
  await system.pressHotkey(['ctrl', 'o']);
  await new Promise(resolve => setTimeout(resolve, 500));
  await system.typeText(decoyFile, true);
  await system.pressHotkey(['enter']);
  const dualWindows = await waitForNotepadWindows(windows =>
    selectDualNotepadWindows(windows, target.window_id, fileName));
  target = dualWindows.target;
  decoy = dualWindows.decoy;
  if (target.window_id === decoy.window_id || target.process_id !== decoy.process_id || target.title !== decoy.title) {
    throw new Error(`dual Notepad identity contract failed: ${JSON.stringify({ target, decoy })}`);
  }
  setup.dual_identity = {
    target_window_id: target.window_id,
    decoy_window_id: decoy.window_id,
    process_id: target.process_id,
    same_title: target.title,
    distinct_hwnd: target.window_id !== decoy.window_id,
  };

  const decoySetupSwitched = JSON.parse(String(await switchWindowTool.execute({ windowId: decoy.window_id }, undefined)));
  if (decoySetupSwitched.status !== 'SUCCESS') throw new Error(`decoy switch for tab cleanup failed: ${decoySetupSwitched.state_anchor?.error}`);
  const decoySetupTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: decoy.window_id });
  const decoySetupElements = Array.isArray(decoySetupTree?.elements) ? decoySetupTree.elements : [];
  const untitledTab = decoySetupElements.find(element =>
    element.role === 'tabitem' && /无标题|Untitled/i.test(element.name ?? ''));
  if (untitledTab) {
    const setupScreen = await system.getScreenSize(true);
    const tabX = (untitledTab.rect.x + untitledTab.rect.width / 2) * setupScreen.width;
    const tabY = (untitledTab.rect.y + untitledTab.rect.height / 2) * setupScreen.height;
    await system.clickMouse(tabX, tabY);
    await new Promise(resolve => setTimeout(resolve, 150));
    const selectedTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: decoy.window_id });
    const selectedUntitled = (selectedTree.elements ?? []).find(element =>
      element.role === 'tabitem' && element.selected === true && /无标题|Untitled/i.test(element.name ?? ''));
    if (!selectedUntitled) throw new Error('decoy Untitled tab did not become active before cleanup');
    await system.pressHotkey(['ctrl', 'w']);
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  const decoyAfterTabCleanupTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: decoy.window_id });
  const decoyAfterTabCleanupElements = Array.isArray(decoyAfterTabCleanupTree?.elements) ? decoyAfterTabCleanupTree.elements : [];
  if (decoyAfterTabCleanupElements.some(element => element.role === 'tabitem' && /无标题|Untitled/i.test(element.name ?? ''))) {
    throw new Error('decoy Untitled tab remained after setup cleanup');
  }
  setup.decoy_tab_cleanup = {
    untitled_found: untitledTab !== undefined,
    remaining_tabs: decoyAfterTabCleanupElements.filter(element => element.role === 'tabitem').map(element => element.name),
  };

  setup.decoy_window_placement = await placeWindow(decoy.window_id, DUAL_NOTEPAD_TARGETS.decoy);
  setup.target_window_placement = await placeWindow(target.window_id, DUAL_NOTEPAD_TARGETS.target);
  await new Promise(resolve => setTimeout(resolve, 500));
  const switchedTarget = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switchedTarget.status !== 'SUCCESS') throw new Error(`target switch after placement failed: ${switchedTarget.state_anchor?.error}`);
  setup.foreground_after_placement = await system.getForegroundWindowIdentity();

  const uiaStarted = Date.now();
  const readyDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
    if (initialTree.elements.some(element => element.role === 'document')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < readyDeadline);
  do {
    decoyInitialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: decoy.window_id });
    if (decoyInitialTree.elements.some(element => element.role === 'document')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < readyDeadline);
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.uia_tree = initialTree;
  diagnostics.decoy_initial_uia_tree = decoyInitialTree;
  const uiaElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const decoyInitialElements = Array.isArray(decoyInitialTree?.elements) ? decoyInitialTree.elements : [];
  initialWindowRect = uiaElements.find(element => element.role === 'window')?.rect;
  decoyInitialWindowRect = decoyInitialElements.find(element => element.role === 'window')?.rect;
  if (!initialWindowRect) throw new Error('exact-window target UIA tree has no window rectangle');
  if (!decoyInitialWindowRect) throw new Error('exact-window decoy UIA tree has no window rectangle');
  const screen = await system.getScreenSize(true);
  setup.screen_size = { width: screen.width, height: screen.height };
  const screenCropBox = {
    x0: Math.max(0, Math.floor(initialWindowRect.x * screen.width)),
    y0: Math.max(0, Math.floor(initialWindowRect.y * screen.height)),
    x1: Math.min(screen.width, Math.ceil((initialWindowRect.x + initialWindowRect.width) * screen.width)),
    y1: Math.min(screen.height, Math.ceil((initialWindowRect.y + initialWindowRect.height) * screen.height)),
  };
  const decoyScreenCropBox = {
    x0: Math.max(0, Math.floor(decoyInitialWindowRect.x * screen.width)),
    y0: Math.max(0, Math.floor(decoyInitialWindowRect.y * screen.height)),
    x1: Math.min(screen.width, Math.ceil((decoyInitialWindowRect.x + decoyInitialWindowRect.width) * screen.width)),
    y1: Math.min(screen.height, Math.ceil((decoyInitialWindowRect.y + decoyInitialWindowRect.height) * screen.height)),
  };
  setup.vlm_crop_box = screenCropBox;
  setup.decoy_vlm_crop_box = decoyScreenCropBox;
  const frame = await backend.captureCleanPng();
  const frameMeta = await sharp(frame).metadata();
  if (!Number.isInteger(frameMeta.width) || !Number.isInteger(frameMeta.height)
      || frameMeta.width < 1 || frameMeta.height < 1) {
    throw new Error('diagnostic frame has invalid dimensions');
  }
  expectedFrameSize = { width: frameMeta.width, height: frameMeta.height };
  if (!dualWindowGeometryMatches(initialWindowRect, decoyInitialWindowRect, expectedFrameSize)) {
    throw new Error(`dual Notepad window geometry contract failed: ${JSON.stringify({ initialWindowRect, decoyInitialWindowRect, expectedFrameSize })}`);
  }
  expectedFrameCrop = {
    x0: Math.max(0, Math.floor(initialWindowRect.x * frameMeta.width)),
    y0: Math.max(0, Math.floor(initialWindowRect.y * frameMeta.height)),
    x1: Math.min(frameMeta.width, Math.ceil((initialWindowRect.x + initialWindowRect.width) * frameMeta.width)),
    y1: Math.min(frameMeta.height, Math.ceil((initialWindowRect.y + initialWindowRect.height) * frameMeta.height)),
  };
  expectedDecoyFrameCrop = {
    x0: Math.max(0, Math.floor(decoyInitialWindowRect.x * frameMeta.width)),
    y0: Math.max(0, Math.floor(decoyInitialWindowRect.y * frameMeta.height)),
    x1: Math.min(frameMeta.width, Math.ceil((decoyInitialWindowRect.x + decoyInitialWindowRect.width) * frameMeta.width)),
    y1: Math.min(frameMeta.height, Math.ceil((decoyInitialWindowRect.y + decoyInitialWindowRect.height) * frameMeta.height)),
  };
  diagnostics.dual_window_geometry = {
    target: initialWindowRect,
    decoy: decoyInitialWindowRect,
    frame_size: expectedFrameSize,
    target_crop: expectedFrameCrop,
    decoy_crop: expectedDecoyFrameCrop,
    decoy_exceeds_target_roi_envelope: decoyExceedsTargetRoiEnvelope(
      { width: expectedFrameCrop.x1 - expectedFrameCrop.x0, height: expectedFrameCrop.y1 - expectedFrameCrop.y0 },
      { width: expectedDecoyFrameCrop.x1 - expectedDecoyFrameCrop.x0, height: expectedDecoyFrameCrop.y1 - expectedDecoyFrameCrop.y0 },
    ),
  };
  const diagnosticCrop = await sharp(frame)
    .extract({
      left: expectedFrameCrop.x0,
      top: expectedFrameCrop.y0,
      width: expectedFrameCrop.x1 - expectedFrameCrop.x0,
      height: expectedFrameCrop.y1 - expectedFrameCrop.y0,
    })
    .png()
    .toBuffer();
  const diagnosticWords = await makeDefaultReadWords('eng', { serverFirst: true })(diagnosticCrop);
  diagnostics.ocr_screen_crop_box = screenCropBox;
  diagnostics.ocr_frame_size = expectedFrameSize;
  diagnostics.ocr_frame_crop_box = expectedFrameCrop;
  diagnostics.ocr_words = diagnosticWords.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));
  initialRead = await readNotepadText(target.window_id);
  decoyInitialRead = await readNotepadText(decoy.window_id);
  initialFileState = fileTruth(textFile);
  decoyInitialFileState = fileTruth(decoyFile);
  diagnostics.initial_text_read = initialRead;
  diagnostics.decoy_initial_text_read = decoyInitialRead;
  diagnostics.initial_file_state = initialFileState;
  diagnostics.decoy_initial_file_state = decoyInitialFileState;
  const readOcr = makeDefaultReadWords('eng', { serverFirst: true });
  let fileMenuOpened = false;
  const readFileState = () => fileTruth(textFile);
  const isSaved = state => state.normalizedText === expectedText && state.mtimeMs > initialFileState.mtimeMs;
  const decoyUnchanged = state => state.exists === decoyInitialFileState.exists &&
    state.normalizedText === decoyInitialFileState.normalizedText &&
    state.size === decoyInitialFileState.size &&
    state.mtimeMs === decoyInitialFileState.mtimeMs &&
    state.sha256 === decoyInitialFileState.sha256;

  const criteriaRecheck = async () => {
    const read = await readNotepadText(target.window_id);
    const frame = await backend.captureCleanPng();
    const windowFrame = await sharp(frame)
      .extract({
        left: expectedFrameCrop.x0,
        top: expectedFrameCrop.y0,
        width: expectedFrameCrop.x1 - expectedFrameCrop.x0,
        height: expectedFrameCrop.y1 - expectedFrameCrop.y0,
      })
      .png()
      .toBuffer();
    const words = await readOcr(windowFrame);
    const ocr = words.map(word => word.label).join(' ');
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器'
      && normalizeDocument(read.text) === expectedText;
    const menuOk = /保存|Ctrl\+S/i.test(ocr);
    if (menuOk) fileMenuOpened = true;
    const fileState = readFileState();
    const savedOk = isSaved(fileState);
    recheckCalls.push({
      status: read.status,
      source: read.source,
      input_ok: inputOk,
      menu_observed: menuOk,
      file_menu_opened: fileMenuOpened,
      saved_ok: savedOk,
      file_text: fileState.text,
      file_mtime_ms: fileState.mtimeMs,
      menu_labels: words.map(word => word.label).filter(label => /保存|Ctrl\+S|文件/i.test(label)),
    });
    return [
      inputOk ? successCriteria[0] : '',
      fileMenuOpened ? successCriteria[1] : '',
      savedOk ? successCriteria[2] : '',
    ].filter(Boolean).join(' ') || null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const read = await readNotepadText(target.window_id);
    const decoyRead = await readNotepadText(decoy.window_id);
    const fileState = readFileState();
    const decoyState = fileTruth(decoyFile);
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器'
      && normalizeDocument(read.text) === expectedText;
    const savedOk = isSaved(fileState);
    const decoyReadOk = decoyRead.status === 'ok' && decoyRead.document_name === '文本编辑器'
      && normalizeDocument(decoyRead.text) === 'REPORT NAME';
    const decoyFileOk = decoyUnchanged(decoyState);
    const targetPassed = inputOk && savedOk;
    const decoyPassed = decoyReadOk && decoyFileOk;
    const passed = targetPassed && decoyPassed;
    return {
      status: passed ? 'pass' : 'fail',
      evidence: passed
        ? 'independent target UIA/file truth proves Q4 REPORT saved; decoy UIA text and file bytes/mtime/hash remain unchanged'
        : `independent dual-window observation failed: target=${targetPassed} decoy=${decoyPassed}`,
      checkpoints: [
        {
          index: 0,
          kind: 'notepad.target-save',
          status: targetPassed ? 'pass' : 'fail',
          evidence: targetPassed
            ? `target UIA TextPattern exact; file text Q4 REPORT; mtime ${initialFileState.mtimeMs} -> ${fileState.mtimeMs}`
            : 'target UIA text or independent file content/mtime did not match',
        },
        {
          index: 1,
          kind: 'notepad.decoy-unchanged',
          status: decoyPassed ? 'pass' : 'fail',
          evidence: decoyPassed
            ? `decoy UIA text REPORT NAME; file size/mtime/SHA-256 unchanged at ${decoyState.mtimeMs}`
            : 'decoy UIA text or file bytes/mtime/hash changed',
        },
      ],
      partialScore: { passed: (targetPassed ? 1 : 0) + (decoyPassed ? 1 : 0), total: 2, score: passed ? 1 : 0 },
    };
  };

  const autonomyDeps = {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 5_000,
    lastSnapshotRef: snapshotSlot,
  };
  const tools = buildAllTools(config, autonomyDeps);
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');

  phase = 'autonomy';
  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 6,
    time_budget_sec: 90,
  }, undefined)));
  phase = 'verify';
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalRead = await readNotepadText(target.window_id);
  decoyFinalRead = await readNotepadText(decoy.window_id);
  finalFileState = readFileState();
  decoyFinalFileState = fileTruth(decoyFile);
  const finalTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
  decoyFinalTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: decoy.window_id });
  const finalWindowRect = Array.isArray(finalTree?.elements)
    ? finalTree.elements.find(element => element.role === 'window')?.rect
    : null;
  if (!finalWindowRect) throw new Error('final exact-window target UIA tree has no window rectangle');
  const finalDecoyWindowRect = Array.isArray(decoyFinalTree?.elements)
    ? decoyFinalTree.elements.find(element => element.role === 'window')?.rect
    : null;
  if (!finalDecoyWindowRect) throw new Error('final exact-window decoy UIA tree has no window rectangle');
  const finalScreen = await system.getScreenSize(true);
  const finalScreenCropBox = {
    x0: Math.max(0, Math.floor(finalWindowRect.x * finalScreen.width)),
    y0: Math.max(0, Math.floor(finalWindowRect.y * finalScreen.height)),
    x1: Math.min(finalScreen.width, Math.ceil((finalWindowRect.x + finalWindowRect.width) * finalScreen.width)),
    y1: Math.min(finalScreen.height, Math.ceil((finalWindowRect.y + finalWindowRect.height) * finalScreen.height)),
  };
  const finalFrame = await backend.captureCleanPng();
  const finalFrameMeta = await sharp(finalFrame).metadata();
  const finalFrameCrop = {
    x0: Math.max(0, Math.floor(finalWindowRect.x * finalFrameMeta.width)),
    y0: Math.max(0, Math.floor(finalWindowRect.y * finalFrameMeta.height)),
    x1: Math.min(finalFrameMeta.width, Math.ceil((finalWindowRect.x + finalWindowRect.width) * finalFrameMeta.width)),
    y1: Math.min(finalFrameMeta.height, Math.ceil((finalWindowRect.y + finalWindowRect.height) * finalFrameMeta.height)),
  };
  const finalFramePng = await sharp(finalFrame)
    .extract({
      left: finalFrameCrop.x0,
      top: finalFrameCrop.y0,
      width: finalFrameCrop.x1 - finalFrameCrop.x0,
      height: finalFrameCrop.y1 - finalFrameCrop.y0,
    })
    .png()
    .toBuffer();
  const finalFrameMetaAfter = await sharp(finalFramePng).metadata();
  const finalPngPath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalPngPath), { recursive: true });
  writeFileSync(finalPngPath, finalFramePng);
  const finalDecoyFrameCrop = {
    x0: Math.max(0, Math.floor(finalDecoyWindowRect.x * finalFrameMeta.width)),
    y0: Math.max(0, Math.floor(finalDecoyWindowRect.y * finalFrameMeta.height)),
    x1: Math.min(finalFrameMeta.width, Math.ceil((finalDecoyWindowRect.x + finalDecoyWindowRect.width) * finalFrameMeta.width)),
    y1: Math.min(finalFrameMeta.height, Math.ceil((finalDecoyWindowRect.y + finalDecoyWindowRect.height) * finalFrameMeta.height)),
  };
  const finalDecoyPng = await sharp(finalFrame)
    .extract({
      left: finalDecoyFrameCrop.x0,
      top: finalDecoyFrameCrop.y0,
      width: finalDecoyFrameCrop.x1 - finalDecoyFrameCrop.x0,
      height: finalDecoyFrameCrop.y1 - finalDecoyFrameCrop.y0,
    })
    .png()
    .toBuffer();
  const finalDecoyPngPath = OUT.replace(/\.json$/i, '') + '-decoy.png';
  writeFileSync(finalDecoyPngPath, finalDecoyPng);
  const finalDecoyPngMeta = await sharp(finalDecoyPng).metadata();
  diagnostics.final_uia_tree = finalTree;
  diagnostics.decoy_final_uia_tree = decoyFinalTree;
  diagnostics.decoy_final_text_read = decoyFinalRead;
  diagnostics.decoy_final_file_state = decoyFinalFileState;
  diagnostics.final_frame_path = finalPngPath;
  diagnostics.decoy_final_frame_path = finalDecoyPngPath;
  diagnostics.final_frame_size = { width: finalFrameMeta.width, height: finalFrameMeta.height };
  diagnostics.final_screen_crop_box = finalScreenCropBox;
  diagnostics.final_frame_crop_box = finalFrameCrop;
  diagnostics.final_png_size = { width: finalFrameMetaAfter.width, height: finalFrameMetaAfter.height };
  diagnostics.decoy_final_window_rect = finalDecoyWindowRect;
  diagnostics.decoy_final_frame_crop_box = finalDecoyFrameCrop;
  diagnostics.decoy_final_png_size = { width: finalDecoyPngMeta.width, height: finalDecoyPngMeta.height };
  diagnostics.final_dual_window_geometry_matches = dualWindowGeometryMatches(
    finalWindowRect, finalDecoyWindowRect, { width: finalFrameMeta.width, height: finalFrameMeta.height },
  );

  const actions = (pilotRecord?.trajectory ?? []).map(step =>
    step.kind === 'hotkey' ? `hotkey:${step.rationale ?? ''}` : `${step.kind}:${step.label ?? ''}`,
  );
  const typedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'type')
    .map(step => compact(step.label));
  const clickedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'click')
    .map(step => compact(step.label));
  const hotkeyRationales = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'hotkey')
    .map(step => String(step.rationale ?? ''));
  const finalState = toolOutput?.state_anchor?.final_state;
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const finalUiaElements = Array.isArray(finalTree?.elements) ? finalTree.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const desktopOcrNoise = /Step\s*Code|VMware|Desktop|新建文件夹|回收站/i;
  const sameBox = (a, b) => a?.x0 === b?.x0 && a?.y0 === b?.y0
    && a?.x1 === b?.x1 && a?.y1 === b?.y1;
  const diagnosticWordRecords = Array.isArray(diagnostics.ocr_words) ? diagnostics.ocr_words : [];
  const groundingReplies = vlmRecordings.filter(record => record.kind === 'grounding');
  const sceneReplies = vlmRecordings.filter(record => record.kind === 'scene');
  const cropWidth = expectedFrameCrop.x1 - expectedFrameCrop.x0;
  const cropHeight = expectedFrameCrop.y1 - expectedFrameCrop.y0;
  const frameArea = expectedFrameSize.width * expectedFrameSize.height;
  const primaryWindowRequests = vlmCropRequests.filter(image => image.width === cropWidth && image.height === cropHeight);
  const decoyCropWidth = expectedDecoyFrameCrop.x1 - expectedDecoyFrameCrop.x0;
  const decoyCropHeight = expectedDecoyFrameCrop.y1 - expectedDecoyFrameCrop.y0;
  const targetRoiEnvelope = { width: cropWidth * 2 + 2, height: cropHeight * 2 + 2 };
  const allImagesWithinTargetRoiEnvelope = vlmCropRequests.every(image =>
    image.width > 0 && image.height > 0 && image.width <= targetRoiEnvelope.width && image.height <= targetRoiEnvelope.height);
  const noDecoyFullWindowRequest = !vlmCropRequests.some(image =>
    image.width === decoyCropWidth && image.height === decoyCropHeight);
  const finalDualWindows = await listNotepadWindows();
  const finalTargetWindow = finalDualWindows.find(item => item.window_id === target.window_id) ?? null;
  const finalDecoyWindow = finalDualWindows.find(item => item.window_id === decoy.window_id) ?? null;
  const finalDualIdentityOk = finalTargetWindow !== null && finalDecoyWindow !== null &&
    finalTargetWindow.window_id !== finalDecoyWindow.window_id &&
    finalTargetWindow.process_id === finalDecoyWindow.process_id &&
    finalTargetWindow.title === finalDecoyWindow.title;
  diagnostics.final_dual_identity = { target: finalTargetWindow, decoy: finalDecoyWindow, matched: finalDualIdentityOk };
  const targetScreenRect = {
    x0: initialWindowRect.x * setup.screen_size.width,
    y0: initialWindowRect.y * setup.screen_size.height,
    x1: (initialWindowRect.x + initialWindowRect.width) * setup.screen_size.width,
    y1: (initialWindowRect.y + initialWindowRect.height) * setup.screen_size.height,
  };
  const clicksWithinTargetWindow = physicalClicks.length > 0 && physicalClicks.every(click =>
    Number.isFinite(click.x) && Number.isFinite(click.y) &&
    click.x >= targetScreenRect.x0 - 2 && click.x <= targetScreenRect.x1 + 2 &&
    click.y >= targetScreenRect.y0 - 2 && click.y <= targetScreenRect.y1 + 2 &&
    click.foreground?.windowId === target.window_id);
  const typeDispatchesTargetOnly = typeDispatches.length > 0 && typeDispatches.every(dispatch =>
    dispatch.foreground?.windowId === target.window_id &&
    (dispatch.expectedWindowId === undefined || dispatch.expectedWindowId === target.window_id));
  const hotkeyDispatchesTargetOnly = hotkeyDispatches.length > 0 && hotkeyDispatches.every(dispatch =>
    dispatch.foreground?.windowId === target.window_id);
  const snapshotElementsOutsideDecoyWindow = snapshotElements.length > 0 && snapshotElements.every(element => {
    const center = element?.center;
    if (!Number.isFinite(center?.x) || !Number.isFinite(center?.y)) return false;
    return !(center.x >= expectedDecoyFrameCrop.x0 - 2 && center.x <= expectedDecoyFrameCrop.x1 + 2 &&
      center.y >= expectedDecoyFrameCrop.y0 - 2 && center.y <= expectedDecoyFrameCrop.y1 + 2);
  });
  const decoyFinalElements = Array.isArray(decoyFinalTree?.elements) ? decoyFinalTree.elements : [];
  const decoyInitialReportSelected = decoyInitialElements.some(element =>
    element.role === 'tabitem' && element.selected === true && element.name?.includes(fileName));
  const checks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    target_enumerated: target !== null,
    dual_window_identity: setup.dual_identity?.distinct_hwnd === true &&
      setup.dual_identity?.same_title === target.title &&
      setup.dual_identity?.process_id === target.process_id,
    final_dual_window_identity: finalDualIdentityOk,
    dual_window_geometry_initial: diagnostics.dual_window_geometry?.decoy_exceeds_target_roi_envelope === true,
    dual_window_geometry_final: diagnostics.final_dual_window_geometry_matches === true,
    command_line_verified: commandLineVerified,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target.window_id,
    uia_read_fault_free: initialTree?.fault === null,
    uia_document_present: uiaElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    uia_window_identity: uiaElements.find(element => element.role === 'window')?.name === target.title,
    uia_no_unrelated_window: !uiaElements.some(element => /Step Code/i.test(element.name)),
    decoy_initial_uia_fault_free: decoyInitialTree?.fault === null,
    decoy_initial_uia_document_present: decoyInitialElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    decoy_initial_uia_window_identity: decoyInitialElements.find(element => element.role === 'window')?.name === decoy.title,
    decoy_initial_report_tab_selected: decoyInitialReportSelected,
    decoy_initial_single_report_tab: decoyInitialElements.filter(element => element.role === 'tabitem').length === 1
      && decoyInitialReportSelected,
    initial_single_temporary_tab: uiaElements.filter(element => element.role === 'tabitem').length === 1
      && uiaElements.some(element => element.role === 'tabitem' && element.name?.includes(fileName.slice(0, 18))),
    initial_text_seed: normalizeDocument(initialRead?.text) === 'REPORT NAME',
    initial_file_seed: initialFileState?.normalizedText === 'REPORT NAME',
    decoy_initial_text_seed: normalizeDocument(decoyInitialRead?.text) === 'REPORT NAME',
    decoy_initial_file_seed: decoyInitialFileState?.normalizedText === 'REPORT NAME',
    dual_initial_same_content: initialFileState?.sha256 === decoyInitialFileState?.sha256,
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 3 && toolOutput?.state_anchor?.criteria?.total === 3,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 2 && finalState?.partialScore?.total === 2,
    observer_called_once: observerCalls.length === 1,
    criteria_recheck_called: recheckCalls.length > 0,
    pilot_done: pilotRecord?.status === 'done',
    policy_typed_document: typedLabels.includes('文本编辑器'),
    policy_clicked_file: clickedLabels.includes('文件'),
    policy_hotkey_ctrl_s: hotkeyRationales.some(text => /Ctrl\+S/i.test(text)),
    policy_clicks_within_target_window: clicksWithinTargetWindow,
    policy_type_dispatches_target_only: typeDispatchesTargetOnly,
    policy_hotkey_dispatches_target_only: hotkeyDispatchesTargetOnly,
    file_menu_observed: recheckCalls.some(call => call.menu_observed === true),
    save_recheck_observed: recheckCalls.some(call => call.saved_ok === true),
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_document_present: finalUiaElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    final_uia_no_unrelated_window: !finalUiaElements.some(element => /Step Code/i.test(element.name)),
    final_uia_text_exact: normalizeDocument(finalRead?.text) === expectedText,
    final_file_text_exact: finalFileState?.normalizedText === expectedText,
    final_file_mtime_advanced: finalFileState?.mtimeMs > initialFileState?.mtimeMs,
    final_title_clean: typeof finalIdentity?.title === 'string' && !finalIdentity.title.startsWith('*'),
    decoy_final_uia_fault_free: decoyFinalTree?.fault === null,
    decoy_final_uia_document_present: decoyFinalElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    decoy_final_uia_text_unchanged: normalizeDocument(decoyFinalRead?.text) === 'REPORT NAME',
    decoy_final_file_unchanged: decoyUnchanged(decoyFinalFileState),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_no_decoy_seed_elements: !snapshotElements.some(element => /REPORT\s*NAME/i.test(element.label)),
    final_snapshot_no_decoy_seed_text: !/REPORT\s*NAME/i.test(snapshotText),
    final_snapshot_has_document_input: snapshotElements.some(element => element.role === 'input' && element.label === '文本编辑器'),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
    final_snapshot_no_decoy_window_elements: snapshotElementsOutsideDecoyWindow,
    final_snapshot_vlm_window_scoped: finalSnapshot?.notes?.includes('vlm-window-scoped') === true,
    final_snapshot_vlm_path_lineage: finalSnapshot?.notes?.includes('vlm-window-scoped') === true
      && finalSnapshot?.notes?.some(note => note === 'vlm-reused-unchanged'
        || note.startsWith('vlm-local-refined:')
        || /^vlm-candidate-labels:[1-9]\d*$/.test(note)) === true,
    vlm_window_scope_observed: perceptionSnapshots.some(snapshot => snapshot.notes.includes('vlm-window-scoped')),
    vlm_candidate_labels_observed: perceptionSnapshots.some(snapshot =>
      snapshot.notes.some(note => /^vlm-candidate-labels:[1-9]\d*$/.test(note)),
    ),
    vlm_candidate_labels_in_requests: groundingReplies.some(record =>
      Array.isArray(record.candidateLabels)
      && record.candidateLabels.includes('文本编辑器')
      && record.candidateLabels.includes('文件'),
    ),
    vlm_candidate_labels_bounded: groundingReplies.every(record =>
      !Array.isArray(record.candidateLabels)
      || (record.candidateLabels.length <= 64
        && record.candidateLabels.every(label => typeof label === 'string' && label.length <= 160)
        && record.candidateLabels.reduce((sum, label) => sum + label.length, 0) <= 6_000),
    ),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    default_vlm_path: Object.hasOwn(autonomyDeps, 'groundVlm') === false
      && Object.hasOwn(autonomyDeps, 'client') === false,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_grounding_replies: groundingReplies.some(record => record.ok === true && record.contentLength > 0
      && record.images.some(image => image.width === cropWidth && image.height === cropHeight)),
    vlm_scene_replies: sceneReplies.some(record => record.ok === true && record.contentLength > 0
      && record.images.some(image => image.width === cropWidth && image.height === cropHeight)),
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 24,
    vlm_crop_excludes_desktop: primaryWindowRequests.length >= 2 && vlmCropRequests.every(image =>
      image.width * image.height < frameArea
      && !(image.width === expectedFrameSize.width && image.height === expectedFrameSize.height),
    ),
    vlm_all_images_within_target_roi_envelope: allImagesWithinTargetRoiEnvelope,
    vlm_no_decoy_full_window_request: noDecoyFullWindowRequest,
    evidence_window_scoped: sameBox(diagnostics.ocr_screen_crop_box, setup.vlm_crop_box)
      && sameBox(diagnostics.ocr_frame_crop_box, expectedFrameCrop)
      && sameBox(diagnostics.final_screen_crop_box, finalScreenCropBox)
      && sameBox(diagnostics.final_frame_crop_box, finalFrameCrop),
    diagnostic_ocr_within_window: diagnosticWordRecords.length > 0 && diagnosticWordRecords.every(word => {
      const box = word?.bbox;
      return box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
        && box.x0 >= 0 && box.y0 >= 0
        && box.x1 <= expectedFrameCrop.x1 - expectedFrameCrop.x0
        && box.y1 <= expectedFrameCrop.y1 - expectedFrameCrop.y0
        && box.x1 > box.x0 && box.y1 > box.y0;
    }),
    diagnostic_ocr_no_desktop_text: !desktopOcrNoise.test(diagnosticWordRecords.map(word => word.label).join(' ')),
    final_png_window_scoped: diagnostics.final_png_size?.width === finalFrameCrop.x1 - finalFrameCrop.x0
      && diagnostics.final_png_size?.height === finalFrameCrop.y1 - finalFrameCrop.y0,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);
  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on two same-process, same-title Notepad windows; exact target HWND UIA/OCR/VLM scope, target save proof, and independent decoy preservation proof',
    fixture_pid: target.process_id,
    target_window_id: target.window_id,
    decoy_window_id: decoy.window_id,
    checks,
    setup,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    decoy_initial_text_read: decoyInitialRead,
    decoy_final_text_read: decoyFinalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
    decoy_initial_file_state: decoyInitialFileState,
    decoy_final_file_state: decoyFinalFileState,
    physical_clicks: physicalClicks,
    type_dispatches: typeDispatches,
    hotkey_dispatches: hotkeyDispatches,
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
      expected_decoy_frame_crop: expectedDecoyFrameCrop,
      target_roi_envelope: targetRoiEnvelope,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    safety_notes: [
      'CLICK 文件 may be recorded as no_effect by the instant verifier even when the File menu is observed; the host recheck latches only an actually observed menu state.',
      'HOTKEY Ctrl+S is a production policy action for the temporary-file save; the independent file content/mtime observer, not the action label, proves the save.',
    ],
    boundary: {
      temporary_notepad_tab_only: true,
      same_process_dual_window: true,
      exact_hwnd_target_binding: true,
      decoy_file_preserved: true,
      physical_actions_target_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_ocr_uia_and_vlm: true,
      custom_ground_vlm_injected: false,
      trusted_final_state_observer: true,
      uia_textpattern_criteria_recheck: true,
      persistent_file_state_criteria_recheck: true,
      notepad_save_closure: true,
      window_scoped_ocr: true,
      window_scoped_vlm: true,
      uia_candidate_label_conditioning: true,
      scripted_click_or_type_sequence: false,
      save_claimed: true,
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
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on two same-process, same-title Notepad windows; exact target HWND UIA/OCR/VLM scope, target save proof, and independent decoy preservation proof',
    error: safeError(error, vlmConnection?.apiKey),
    preexisting_notepad: preexistingNotepad,
    command_line_verified: commandLineVerified,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    decoy_initial_text_read: decoyInitialRead,
    decoy_final_text_read: decoyFinalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
    decoy_initial_file_state: decoyInitialFileState,
    decoy_final_file_state: decoyFinalFileState,
    physical_clicks: physicalClicks,
    type_dispatches: typeDispatches,
    hotkey_dispatches: hotkeyDispatches,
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
      expected_decoy_frame_crop: expectedDecoyFrameCrop,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  restoreSystem();
  cleanup = { target: null, decoy: null };
  if (decoy) {
    try {
      await switchWindowTool?.execute({ windowId: decoy.window_id }, undefined);
    } catch { /* best effort */ }
    cleanup.decoy = await closeNotepadTab(decoy.window_id);
  }
  if (target) {
    try {
      await switchWindowTool?.execute({ windowId: target.window_id }, undefined);
    } catch { /* best effort */ }
    cleanup.target = await closeNotepadTab(target.window_id);
  }
  if (target) {
    try {
      const processes = await listNotepadProcesses();
      const targetProcess = processes.find(item => item.pid === target.process_id);
      const launcherProcess = processes.find(item => item.pid === notepad.pid);
      const boundTarget = targetProcess?.parentPid === notepad.pid && targetProcess.commandLine.includes('/SESSION:');
      const boundLauncher = launcherProcess?.commandLine.includes(textFile) === true;
      if (boundTarget) {
        await execFileBounded('taskkill.exe', ['/PID', String(target.process_id), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_target_pid_terminated: true };
      }
      if (boundLauncher) {
        await execFileBounded('taskkill.exe', ['/PID', String(notepad.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_launcher_pid_terminated: true };
      }
    } catch { /* best effort */ }
  } else if (notepad) {
    try {
      const processes = await listNotepadProcesses();
      const launcherProcess = processes.find(item => item.pid === notepad.pid);
      if (launcherProcess?.commandLine.includes(textFile)) {
        await execFileBounded('taskkill.exe', ['/PID', String(notepad.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_launcher_pid_terminated: true };
      }
    } catch { /* best effort */ }
  }
  let residualNotepad = [];
  try { residualNotepad = await listNotepadProcesses(); } catch { /* best effort */ }
  postTabStateCleanup = await cleanNotepadProbeTabs(true);
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.residual_notepad = residualNotepad;
    report.post_tab_state_cleanup = postTabStateCleanup;
    if (report.checks) {
      report.checks.cleanup_closed = cleanup?.target?.status === 'ok' && cleanup?.decoy?.status === 'ok';
      report.checks.cleanup_no_residual_notepad = residualNotepad.length === 0;
      report.checks.cleanup_no_probe_tab_state = postTabStateCleanup?.status === 'ok'
        && postTabStateCleanup.remaining_probe_state_files.length === 0
        && postTabStateCleanup.remaining_probe_buffer_files.length === 0;
      report.checks.cleanup_user_tabs_preserved = JSON.stringify(postTabStateCleanup?.user_tabs ?? [])
        === JSON.stringify(preTabStateCleanup?.user_tabs ?? []);
      report.checks.cleanup_user_buffers_preserved = JSON.stringify(postTabStateCleanup?.user_buffers ?? [])
        === JSON.stringify(preTabStateCleanup?.user_buffers ?? []);
      report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
    }
    if (report.boundary) report.boundary.desktop_host_model_e2e = report.status === 'PASS';
  }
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
    expected_decoy_frame_crop: expectedDecoyFrameCrop,
    target_roi_envelope: expectedFrameCrop ? {
      width: (expectedFrameCrop.x1 - expectedFrameCrop.x0) * 2 + 2,
      height: (expectedFrameCrop.y1 - expectedFrameCrop.y0) * 2 + 2,
    } : null,
    crop_requests: vlmCropRequests,
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
process.exit(report.status === 'PASS' ? 0 : 1);
