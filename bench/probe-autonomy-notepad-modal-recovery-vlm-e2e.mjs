import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { candidateLabelsFromPrompt } from './vlmProbeCore.mjs';
import {
  modalRecoveryActionTimeline,
  modalRecoveryDistractionMatches,
  modalRecoveryEvidenceMatches,
  modalRecoveryPhysicalMatches,
  modalRecoveryVlmMatches,
} from './notepadModalRecoveryEvidenceCore.mjs';
import {
  overwriteActionTimeline,
  overwriteCleanupMatches,
  overwriteControls,
  overwriteEvidenceMatches,
  overwritePhysicalEvidenceMatches,
  overwriteVlmScopeMatches,
} from './notepadOverwriteEvidenceCore.mjs';
import { saveAsControls } from './notepadSaveAsEvidenceCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-notepad-modal-recovery-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-mr-vlm-'));
const fileNameA = `notepad-source-a-${process.pid}-${Date.now()}.txt`;
const fileNameB = `notepad-target-b-${process.pid}-${Date.now()}.txt`;
const fileA = join(temp, fileNameA);
const fileB = join(temp, fileNameB);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
const expectedText = 'OVERWRITE SOURCE\n';
const expectedBytes = Buffer.from(expectedText, 'utf8');
const expectedSha256 = createHash('sha256').update(expectedBytes).digest('hex');
const initialTargetText = 'OLD TARGET\n';
const initialTargetBytes = Buffer.from(initialTargetText, 'utf8');
const initialTargetSha256 = createHash('sha256').update(initialTargetBytes).digest('hex');
const targetInitiallyExists = !existsSync(fileB);
mkdirSync(mmapDir, { recursive: true });
writeFileSync(fileA, expectedBytes);
writeFileSync(fileB, initialTargetBytes);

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
  let foreground = null;
  try { foreground = await probeSystem?.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
  const record = {
    at: Date.now(),
    kind,
    foreground,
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
      windowId: foreground?.windowId ?? null,
    };
    record.images.push(image);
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

const goal = `Save the temporary Notepad document to ${fileB} with Ctrl+Shift+S, type its exact path into the file-name field, press Enter, press Tab, then choose 是(Y)`;
const successCriteria = [
  'HOTKEY Ctrl+Shift+S',
  `TYPE "${fileB}"`,
  'HOTKEY Enter',
  'HOTKEY Tab',
  'CLICK "是(Y)"',
];
const normalizeDocument = value => typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';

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

async function readNotepadText(windowId) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'read', windowId], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function readWindowIdentity(windowId) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'identity', windowId], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function closeNotepadTab(windowId, titleFragment) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'close-tab', windowId, titleFragment], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function cleanNotepadProbeTabs(apply) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : [])], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

let notepad;
let distractor;
let backend;
let textReader;
let listWindowsTool;
let switchWindowTool;
let restoreSystem = () => {};
let target = null;
let dialogTarget = null;
let confirmTarget = null;
let distractorTarget = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let dialogTree = null;
let confirmTree = null;
let latestUiaTree = null;
let initialRead = null;
let finalRead = null;
let initialFileAState = null;
let finalFileAState = null;
let initialFileBState = null;
let finalFileBState = null;
let dialogIdentityIndependent = null;
let confirmIdentityIndependent = null;
let distractorIdentityIndependent = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let preexistingNotepad = [];
let commandLineVerified = false;
let dialogCommandLineVerified = false;
let confirmCommandLineVerified = false;
let cleanup = null;
let preTabStateCleanup = null;
let postTabStateCleanup = null;
const observerCalls = [];
const recheckCalls = [];
const physicalClicks = [];
const hotkeyDispatches = [];
const typeDispatches = [];
const switchDispatches = [];
const recoverySwitches = [];
const distractionTimeline = {
  confirmObservedAt: null,
  distractionInjectedAt: null,
  distractionForegroundAt: null,
  recoverySwitchAt: null,
  confirmationRestoredAt: null,
  yesClickAt: null,
};
let distractionInjected = false;
let confirmObservationCount = 0;
let orderedRecoveryTimeline = null;
let actionsDuringDistraction = [];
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
  autonomyMaxSteps: 10,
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

function readFileState(path) {
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    text: normalizeDocument(bytes.toString('utf8')),
    mtimeMs: stat.mtimeMs,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

function frameCrop(rect, frameSize) {
  if (!rect || !frameSize) return null;
  return {
    x0: Math.max(0, Math.floor(rect.x * frameSize.width)),
    y0: Math.max(0, Math.floor(rect.y * frameSize.height)),
    x1: Math.min(frameSize.width, Math.ceil((rect.x + rect.width) * frameSize.width)),
    y1: Math.min(frameSize.height, Math.ceil((rect.y + rect.height) * frameSize.height)),
  };
}

function windowPixels(tree, frameSize) {
  const rect = Array.isArray(tree?.elements) ? tree.elements.find(element => element.role === 'window')?.rect : null;
  const crop = frameCrop(rect, frameSize);
  return crop ? { width: crop.x1 - crop.x0, height: crop.y1 - crop.y0 } : null;
}

async function captureWindowPng(tree, path) {
  const pixels = windowPixels(tree, expectedFrameSize);
  if (!pixels) throw new Error('window-scoped evidence tree has no pixel rectangle');
  const rect = Array.isArray(tree?.elements) ? tree.elements.find(element => element.role === 'window')?.rect : null;
  const crop = frameCrop(rect, expectedFrameSize);
  const frame = await backend.captureCleanPng();
  const png = await sharp(frame).extract({
    left: crop.x0,
    top: crop.y0,
    width: crop.x1 - crop.x0,
    height: crop.y1 - crop.y0,
  }).png().toBuffer();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png);
  return pixels;
}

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

  notepad = childProcess.spawn('notepad.exe', [fileA], { stdio: 'ignore' });
  const modules = await Promise.all([
    import('../dist/physicalBackend.js'),
    import('../dist/system.js'),
    import('../dist/tools/index.js'),
    import('../dist/tools/autonomousRun.js'),
    import('../dist/vlm/glmClient.js'),
    import('../dist/textReader.js'),
    import('../dist/tools/listWindows.js'),
    import('../dist/tools/switchWindow.js'),
    import('../dist/vlm/index.js'),
    import('../dist/vlm/connection.js'),
  ]);
  backend = modules[0];
  const { system } = modules[1];
  probeSystem = system;
  const { buildAllTools } = modules[2];
  const { pilotStoreFor } = modules[3];
  const { isGlmConfigured, resetGlmClient } = modules[4];
  textReader = modules[5];
  listWindowsTool = modules[6].listWindowsTool;
  switchWindowTool = modules[7].switchWindowTool;
  const { configureVlm } = modules[8];
  const { ConnectionStore } = modules[9];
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
  const originalPressHotkey = system.pressHotkey.bind(system);
  const originalTypeText = system.typeText.bind(system);
  const originalSwitchWindowById = system.switchWindowById.bind(system);
  system.clickMouse = async (...args) => {
    let foreground = null;
    let normalized = null;
    try {
      const size = await system.getScreenSize(true);
      normalized = { x: args[0] / size.width, y: args[1] / size.height };
    } catch { /* recorded as unavailable */ }
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    physicalClicks.push({ at: Date.now(), x: args[0], y: args[1], normalized, button: args[2], clickCount: args[3], foreground });
    return originalClickMouse(...args);
  };
  system.pressHotkey = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    const result = await originalPressHotkey(...args);
    hotkeyDispatches.push({ at: Date.now(), keys: [...args[0]], foreground });
    return result;
  };
  system.typeText = async (...args) => {
    let foreground = null;
    try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
    const result = await originalTypeText(...args);
    typeDispatches.push({
      at: Date.now(),
      text: args[0],
      clearFirst: args[1],
      expectedWindowId: args[4] ?? null,
      foreground,
      value_match: result?.value_match ?? null,
    });
    return result;
  };
  system.switchWindowById = async (...args) => {
    const result = await originalSwitchWindowById(...args);
    const at = Date.now();
    switchDispatches.push({ at, windowId: args[0], result });
    if (distractionInjected && args[0] === confirmTarget?.window_id) {
      recoverySwitches.push({ at, windowId: args[0] });
      distractionTimeline.recoverySwitchAt = at;
      const restored = await system.getForegroundWindowIdentity();
      if (restored?.windowId === confirmTarget.window_id) {
        distractionTimeline.confirmationRestoredAt = Date.now();
      }
    }
    return result;
  };
  restoreSystem = () => {
    system.clickMouse = originalClickMouse;
    system.pressHotkey = originalPressHotkey;
    system.typeText = originalTypeText;
    system.switchWindowById = originalSwitchWindowById;
  };

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    const windows = listed?.state_anchor?.windows ?? [];
    target = windows.find(item => /Notepad/i.test(item.process_name ?? '') && item.title?.includes(fileNameA)) ?? null;
    if (target) break;
    if (notepad.exitCode !== null) throw new Error(`Notepad launcher exited early: ${notepad.exitCode}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!target) throw new Error('unique temporary Notepad window was not enumerated');

  const processes = await listNotepadProcesses();
  const targetProcess = processes.find(item => item.pid === target.process_id);
  const launcherProcess = processes.find(item => item.pid === notepad.pid);
  commandLineVerified = targetProcess?.parentPid === notepad.pid
    && targetProcess.commandLine.includes('/SESSION:')
    && launcherProcess?.commandLine.includes(fileA) === true;
  if (!commandLineVerified) {
    throw new Error('target Notepad window is not bound to this launcher and its unique temporary file');
  }
  setup.launcher_pid = notepad.pid;
  setup.target_pid = target.process_id;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();
  switchDispatches.length = 0;

  const readyDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
    if (initialTree.elements.some(element => element.role === 'document')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < readyDeadline);
  const initialElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  if (!initialElements.some(element => element.role === 'document' && element.name === '文本编辑器')) {
    throw new Error('initial exact-window UIA document is unavailable');
  }
  const frame = await backend.captureCleanPng();
  const frameMeta = await sharp(frame).metadata();
  if (!Number.isInteger(frameMeta.width) || !Number.isInteger(frameMeta.height)
      || frameMeta.width < 1 || frameMeta.height < 1) {
    throw new Error('diagnostic frame has invalid dimensions');
  }
  expectedFrameSize = { width: frameMeta.width, height: frameMeta.height };
  const mainWindowPixels = windowPixels(initialTree, expectedFrameSize);
  if (!mainWindowPixels) throw new Error('initial exact-window UIA tree has no window rectangle');
  setup.screen_size = await system.getScreenSize(true);
  setup.main_window_pixels = mainWindowPixels;
  setup.frame_size = expectedFrameSize;
  initialRead = await readNotepadText(target.window_id);
  initialFileAState = readFileState(fileA);
  initialFileBState = readFileState(fileB);
  if (!targetInitiallyExists) throw new Error('overwrite target unexpectedly absent before the probe');
  if (initialFileBState.size !== initialTargetBytes.length || initialFileBState.sha256 !== initialTargetSha256 ||
      normalizeDocument(initialFileBState.text) !== normalizeDocument(initialTargetText)) {
    throw new Error('overwrite target did not contain the exact old fixture bytes');
  }
  diagnostics.initial_text_read = initialRead;
  diagnostics.initial_file_a_state = initialFileAState;
  diagnostics.initial_file_b_state = initialFileBState;
  diagnostics.target_initially_exists = targetInitiallyExists;

  const injectDistraction = async () => {
    if (distractionInjected) return;
    distractionInjected = true;
    distractionTimeline.distractionInjectedAt = Date.now();
    const distractorTitle = `DSH-MODAL-DISTRACTOR-${process.pid}`;
    const tkScript = `import tkinter as tk\nr=tk.Tk()\nr.title(${JSON.stringify(distractorTitle)})\nr.geometry('360x140')\ntk.Label(r,text='UNRELATED FOREGROUND').pack(expand=True)\nr.mainloop()\n`;
    const tkPath = join(temp, 'distractor.py');
    writeFileSync(tkPath, tkScript);
    distractor = childProcess.spawn(PYTHON, [tkPath], { stdio: 'ignore' });
    const deadline = Date.now() + 10_000;
    let listed = null;
    while (Date.now() < deadline) {
      listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
      distractorTarget = (listed.state_anchor?.windows ?? []).find(item => item.title === distractorTitle) ?? null;
      if (distractorTarget) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!distractorTarget) throw new Error('unrelated distractor window was not enumerated');
    await system.switchWindowById(distractorTarget.window_id);
    const foreground = await system.getForegroundWindowIdentity();
    if (foreground?.windowId !== distractorTarget.window_id) throw new Error('distractor did not become foreground');
    distractionTimeline.distractionForegroundAt = Date.now();
    distractorIdentityIndependent = await readWindowIdentity(distractorTarget.window_id);
    diagnostics.distractor_injected = {
      at: distractionTimeline.distractionInjectedAt,
      window_id: distractorTarget.window_id,
      identity: distractorIdentityIndependent,
    };
  };

  const criteriaRecheck = async () => {
    const foreground = await system.getForegroundWindowIdentity();
    const tree = foreground?.windowId && foreground.windowId !== target.window_id
      ? await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: foreground.windowId })
      : latestUiaTree;
    const read = foreground?.windowId === target.window_id ? await readNotepadText(target.window_id) : null;
    const saveControls = saveAsControls(tree);
    const confirmControls = dialogTree ? overwriteControls(dialogTree, tree) : null;
    latestUiaTree = tree;
    if (saveControls !== null) {
      dialogTree = tree;
      if (dialogTarget === null && foreground?.windowId) {
        const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
        dialogTarget = (listed.state_anchor?.windows ?? []).find(item => item.window_id === foreground.windowId)
          ?? { window_id: foreground.windowId, process_id: target.process_id, title: foreground.title };
        dialogIdentityIndependent = await readWindowIdentity(foreground.windowId);
        const dialogProcess = (await listNotepadProcesses()).find(item => item.pid === dialogTarget.process_id);
        dialogCommandLineVerified = dialogProcess?.parentPid === notepad.pid
          && dialogProcess.commandLine.includes('/SESSION:') === true;
      }
    }
    if (confirmControls !== null) {
      if (confirmObservationCount === 0) distractionTimeline.confirmObservedAt = Date.now();
      confirmObservationCount++;
      confirmTree = tree;
      if (confirmTarget === null && foreground?.windowId) {
        const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
        confirmTarget = (listed.state_anchor?.windows ?? []).find(item => item.window_id === foreground.windowId)
          ?? { window_id: foreground.windowId, process_id: target.process_id, title: foreground.title };
        confirmIdentityIndependent = await readWindowIdentity(foreground.windowId);
        const confirmProcess = (await listNotepadProcesses()).find(item => item.pid === confirmTarget.process_id);
        confirmCommandLineVerified = confirmProcess?.parentPid === notepad.pid
          && confirmProcess.commandLine.includes('/SESSION:') === true;
      }
      if (!distractionInjected && confirmObservationCount >= 2) await injectDistraction();
    }
    recheckCalls.push({
      observedAt: Date.now(),
      foreground,
      dialog_controls_observed: saveControls !== null,
      confirm_controls_observed: confirmControls !== null,
      document_text: read?.text ?? null,
    });
    return null;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const read = await readNotepadText(target.window_id);
    const fileAState = readFileState(fileA);
    const fileBState = existsSync(fileB) ? readFileState(fileB) : null;
    const tree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
    const elements = Array.isArray(tree?.elements) ? tree.elements : [];
    const selectedTabs = elements.filter(element => element.role === 'tabitem' && element.selected === true);
    const documentOk = read.status === 'ok' && read.document_name === '文本编辑器'
      && normalizeDocument(read.text) === normalizeDocument(expectedText);
    const sourceOk = fileAState.size === expectedBytes.length && fileAState.sha256 === expectedSha256
      && fileAState.mtimeMs === initialFileAState.mtimeMs;
    const targetOk = fileBState?.size === expectedBytes.length && fileBState?.sha256 === expectedSha256
      && Number.isFinite(fileBState?.mtimeMs) && fileBState.mtimeMs > initialFileBState.mtimeMs;
    const tabOk = selectedTabs.length === 1 && String(selectedTabs[0].name ?? '').includes(fileNameB.slice(0, 18));
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    const dialogClosed = !(listed.state_anchor?.windows ?? []).some(item =>
      item.process_id === target.process_id && item.title === '另存为');
    const confirmClosed = !(listed.state_anchor?.windows ?? []).some(item =>
      item.process_id === target.process_id && item.title === '确认另存为');
    const checkpoints = [
      { index: 0, kind: 'notepad.document-exact', status: documentOk ? 'pass' : 'fail', evidence: `UIA TextPattern=${JSON.stringify(normalizeDocument(read.text))}` },
      { index: 1, kind: 'notepad.source-file-unchanged', status: sourceOk ? 'pass' : 'fail', evidence: `A=${JSON.stringify(fileAState)}` },
      { index: 2, kind: 'notepad.overwrite-target-exact', status: targetOk ? 'pass' : 'fail', evidence: `B=${JSON.stringify(fileBState)}` },
      { index: 3, kind: 'notepad.selected-tab-b', status: tabOk ? 'pass' : 'fail', evidence: `selectedTabs=${JSON.stringify(selectedTabs.map(item => item.name))}` },
      { index: 4, kind: 'notepad.save-as-dialog-closed', status: dialogClosed ? 'pass' : 'fail', evidence: `dialogClosed=${dialogClosed}` },
      { index: 5, kind: 'notepad.overwrite-confirmation-closed', status: confirmClosed ? 'pass' : 'fail', evidence: `confirmClosed=${confirmClosed}` },
    ];
    const passed = checkpoints.filter(checkpoint => checkpoint.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent overwrite checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const autonomyDeps = {
    targetWindowId: target.window_id,
    criteriaRecheck,
    finalStateObserver,
    finalStateObserverTimeoutMs: 10_000,
    lastSnapshotRef: snapshotSlot,
  };
  const tools = buildAllTools(config, autonomyDeps);
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!autonomousRun) throw new Error('production autonomous_run tool is not mounted');

  const autonomyStartedAt = Date.now();
  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 10,
    time_budget_sec: 180,
  }, undefined)));
  setup.autonomy_duration_ms = Date.now() - autonomyStartedAt;
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalRead = await readNotepadText(target.window_id);
  finalFileAState = readFileState(fileA);
  finalFileBState = existsSync(fileB) ? readFileState(fileB) : null;
  const finalTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
  const finalWindowPixels = windowPixels(finalTree, expectedFrameSize);
  if (!finalWindowPixels) throw new Error('final exact-window UIA tree has no window rectangle');
  diagnostics.final_png_size = await captureWindowPng(finalTree, OUT.replace(/\.json$/i, '') + '.png');
  diagnostics.final_uia_tree = finalTree;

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
  const actionTimeline = overwriteActionTimeline(actions, fileB);
  const actionTimelineOrdered = Object.values(actionTimeline).every((value, index, values) =>
    value >= 0 && (index === 0 || value > values[index - 1]));
  const saveAsIdentity = dialogTarget?.window_id ? {
    mainWindowId: target.window_id,
    dialogWindowId: dialogTarget.window_id,
    mainPid: target.process_id,
    dialogPid: dialogTarget.process_id ?? dialogIdentityIndependent?.pid,
    ownerWindowId: dialogIdentityIndependent?.owner_window_id ?? null,
    isModal: dialogIdentityIndependent?.is_modal ?? null,
  } : null;
  const confirmIdentity = confirmTarget?.window_id ? {
    mainWindowId: target.window_id,
    dialogWindowId: confirmTarget.window_id,
    mainPid: target.process_id,
    dialogPid: confirmTarget.process_id ?? confirmIdentityIndependent?.pid,
    ownerWindowId: confirmIdentityIndependent?.owner_window_id ?? null,
    isModal: confirmIdentityIndependent?.is_modal ?? null,
  } : null;
  const windowSizes = {
    [target.window_id]: mainWindowPixels,
    ...(dialogTree ? { [dialogTarget?.window_id ?? saveAsIdentity?.dialogWindowId]: windowPixels(dialogTree, expectedFrameSize) } : {}),
    ...(confirmTree ? { [confirmTarget?.window_id ?? confirmIdentity?.dialogWindowId]: windowPixels(confirmTree, expectedFrameSize) } : {}),
  };
  const requests = vlmRecordings.flatMap(record => record.images.map(image => ({
    at: record.at,
    windowId: image.windowId ?? record.foreground?.windowId ?? null,
    image,
  })));
  const finalState = toolOutput?.state_anchor?.final_state;
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const finalUiaElements = Array.isArray(finalTree?.elements) ? finalTree.elements : [];
  const selectedTabs = finalUiaElements.filter(element => element.role === 'tabitem' && element.selected === true);
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const desktopOcrNoise = /Step\s*Code|VMware|Desktop|回收站/i;
  const groundingReplies = vlmRecordings.filter(record => record.kind === 'grounding');
  const sceneReplies = vlmRecordings.filter(record => record.kind === 'scene');
  const physicalEvidenceOk = overwritePhysicalEvidenceMatches({
    actions,
    fileBPath: fileB,
    saveAsTree: dialogTree,
    confirmTree,
    saveAsIdentity,
    confirmIdentity,
    hotkeys: hotkeyDispatches,
    types: typeDispatches,
    clicks: physicalClicks,
  });
  const vlmScopeOk = overwriteVlmScopeMatches(requests, windowSizes, expectedFrameSize,
    [target.window_id, saveAsIdentity?.dialogWindowId, confirmIdentity?.dialogWindowId]);
  const dialogGrounding = groundingReplies.some(record => record.ok === true && record.contentLength > 0
    && record.foreground?.windowId === saveAsIdentity?.dialogWindowId
    && record.images.length > 0);
  const dialogScene = sceneReplies.some(record => record.ok === true && record.contentLength > 0
    && record.foreground?.windowId === saveAsIdentity?.dialogWindowId
    && record.images.length > 0);
  const confirmGrounding = groundingReplies.some(record => record.ok === true && record.contentLength > 0
    && record.foreground?.windowId === confirmIdentity?.dialogWindowId
    && record.images.length > 0);
  const confirmScene = sceneReplies.some(record => record.ok === true && record.contentLength > 0
    && record.foreground?.windowId === confirmIdentity?.dialogWindowId
    && record.images.length > 0);
  const yesClick = physicalClicks.find(click => click.foreground?.windowId === confirmIdentity?.dialogWindowId);
  if (yesClick) distractionTimeline.yesClickAt = yesClick.at;
  actionsDuringDistraction = [
    ...physicalClicks.map(action => ({ at: action.at, kind: 'click' })),
    ...hotkeyDispatches.map(action => ({ at: action.at, kind: 'hotkey' })),
    ...typeDispatches.map(action => ({ at: action.at, kind: 'type' })),
  ].filter(action => action.at >= distractionTimeline.distractionInjectedAt &&
    action.at <= distractionTimeline.confirmationRestoredAt);
  orderedRecoveryTimeline = modalRecoveryActionTimeline(distractionTimeline);
  const distractionMatches = modalRecoveryDistractionMatches({
    distractorIdentity: distractorIdentityIndependent,
    targetPid: target.process_id,
    mainWindowId: target.window_id,
    saveAsWindowId: saveAsIdentity?.dialogWindowId,
    confirmWindowId: confirmIdentity?.dialogWindowId,
  });
  const recoveryPhysicalMatches = modalRecoveryPhysicalMatches({
    timeline: orderedRecoveryTimeline,
    recoverySwitches,
    actionsDuringDistraction,
    confirmWindowId: confirmIdentity?.dialogWindowId,
  });
  const recoveryVlmMatches = modalRecoveryVlmMatches({
    requests,
    distractorWindowId: distractorTarget?.window_id,
    confirmWindowId: confirmIdentity?.dialogWindowId,
    recoverySwitchAt: distractionTimeline.recoverySwitchAt,
    recoverySnapshots: perceptionSnapshots,
  });
  const finalListed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
  const finalDialogClosed = !(finalListed.state_anchor?.windows ?? []).some(item =>
    item.process_id === target.process_id && item.title === '另存为');
  const finalConfirmClosed = !(finalListed.state_anchor?.windows ?? []).some(item =>
    item.process_id === target.process_id && item.title === '确认另存为');
  const checks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    target_enumerated: target !== null,
    command_line_verified: commandLineVerified,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target.window_id,
    initial_uia_fault_free: initialTree?.fault === null,
    initial_uia_document_present: initialElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    initial_text_seed: normalizeDocument(initialRead?.text) === normalizeDocument(expectedText),
    initial_file_a_seed: initialFileAState?.size === expectedBytes.length && initialFileAState?.sha256 === expectedSha256,
    target_b_initially_exists_exact: targetInitiallyExists === true
      && initialFileBState?.size === initialTargetBytes.length
      && initialFileBState?.sha256 === initialTargetSha256
      && normalizeDocument(initialFileBState?.text) === normalizeDocument(initialTargetText),
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 5 && toolOutput?.state_anchor?.criteria?.total === 5,
    audit_healthy: toolOutput?.state_anchor?.verdict === 'healthy',
    audit_score_100: toolOutput?.state_anchor?.score === 100,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 6 && finalState?.partialScore?.total === 6,
    observer_called_once: observerCalls.length === 1,
    criteria_recheck_called: recheckCalls.length > 0,
    pilot_done: pilotRecord?.status === 'done',
    action_timeline_ordered: actionTimelineOrdered,
    dialog_enumerated: dialogTarget !== null,
    dialog_profile_binding: dialogCommandLineVerified === true,
    dialog_identity_independent: dialogIdentityIndependent?.status === 'ok'
      && dialogIdentityIndependent?.pid === target.process_id
      && dialogIdentityIndependent?.owner_window_id === target.window_id
      && dialogIdentityIndependent?.is_modal === true,
    dialog_controls_observed: saveAsControls(dialogTree) !== null,
    dialog_recheck_observed: recheckCalls.some(call => call.dialog_controls_observed === true),
    confirm_enumerated: confirmTarget !== null,
    confirm_profile_binding: confirmCommandLineVerified === true,
    confirm_identity_independent: confirmIdentityIndependent?.status === 'ok'
      && confirmIdentityIndependent?.pid === target.process_id
      && confirmIdentityIndependent?.owner_window_id === saveAsIdentity?.dialogWindowId
      && confirmIdentityIndependent?.is_modal === true,
    confirm_controls_observed: overwriteControls(dialogTree, confirmTree) !== null,
    confirm_recheck_observed: recheckCalls.some(call => call.confirm_controls_observed === true),
    physical_evidence_core_matches: physicalEvidenceOk,
    distractor_enumerated: distractorTarget !== null,
    distractor_identity_independent: distractionMatches,
    distraction_timeline_ordered: orderedRecoveryTimeline !== null,
    recovery_switch_exact: recoveryPhysicalMatches,
    no_physical_actions_during_distraction: actionsDuringDistraction.length === 0,
    vlm_never_observed_distractor: requests.every(request => request.windowId !== distractorTarget?.window_id),
    confirmation_reperceived_after_recovery: recoveryVlmMatches,
    runtime_switches_match_recovery: switchDispatches.length === 2
      && switchDispatches[0]?.windowId === distractorTarget?.window_id
      && switchDispatches[1]?.windowId === confirmIdentity?.dialogWindowId,
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_document_present: finalUiaElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    final_uia_text_exact: normalizeDocument(finalRead?.text) === normalizeDocument(expectedText),
    final_file_a_unchanged: finalFileAState?.size === expectedBytes.length
      && finalFileAState?.sha256 === expectedSha256
      && finalFileAState?.mtimeMs === initialFileAState?.mtimeMs,
    final_file_b_overwritten_exact: finalFileBState?.size === expectedBytes.length
      && finalFileBState?.sha256 === expectedSha256
      && Number.isFinite(finalFileBState?.mtimeMs) && finalFileBState.mtimeMs > initialFileBState?.mtimeMs,
    final_selected_tab_b: selectedTabs.length === 1 && String(selectedTabs[0].name ?? '').includes(fileNameB.slice(0, 18)),
    final_title_b: typeof finalIdentity?.title === 'string' && finalIdentity.title.includes(fileNameB),
    final_title_clean: typeof finalIdentity?.title === 'string' && !finalIdentity.title.startsWith('*'),
    final_dialog_closed: finalDialogClosed,
    final_confirm_closed: finalConfirmClosed,
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_no_uia_degradation: finalSnapshot?.degraded?.includes('uia') !== true,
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
      && record.candidateLabels.includes('文件名:')
      && record.candidateLabels.includes('保存(S)'),
    ),
    vlm_confirm_candidate_labels_in_requests: groundingReplies.some(record =>
      Array.isArray(record.candidateLabels)
      && record.candidateLabels.includes('是(Y)')
      && record.candidateLabels.includes('否(N)'),
    ),
    vlm_candidate_labels_bounded: groundingReplies.every(record =>
      !Array.isArray(record.candidateLabels)
      || (record.candidateLabels.length <= 64
        && record.candidateLabels.every(label => typeof label === 'string' && label.length <= 160)
        && record.candidateLabels.reduce((sum, label) => sum + label.length, 0) <= 6_000),
    ),
    foreground_identity_matched: finalIdentity?.windowId === target.window_id,
    default_vlm_path: Object.hasOwn(autonomyDeps, 'groundVlm') === false
      && Object.hasOwn(autonomyDeps, 'client') === false
      && Object.hasOwn(autonomyDeps, 'beforePerceive') === false,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_dialog_grounding_replies: dialogGrounding,
    vlm_dialog_scene_replies: dialogScene,
    vlm_confirm_grounding_replies: confirmGrounding,
    vlm_confirm_scene_replies: confirmScene,
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 64,
    vlm_scope_core_matches: vlmScopeOk,
    vlm_crop_excludes_desktop: requests.length > 0 && requests.every(request =>
      request.image.width * request.image.height < expectedFrameSize.width * expectedFrameSize.height
      && !(request.image.width === expectedFrameSize.width && request.image.height === expectedFrameSize.height),
    ),
    final_png_window_scoped: diagnostics.final_png_size?.width === finalWindowPixels.width
      && diagnostics.final_png_size?.height === finalWindowPixels.height,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);
  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on isolated Notepad, exact main→Save As→overwrite-confirmation modal chain, unrelated foreground injection, production recovery to the active confirmation, unchanged source file and exact replacement of an existing target file proof',
    fixture_pid: target.process_id,
    target_window_id: target.window_id,
    dialog_window_id: dialogTarget?.window_id ?? null,
    confirm_window_id: confirmTarget?.window_id ?? null,
    distractor_window_id: distractorTarget?.window_id ?? null,
    save_as_identity: saveAsIdentity,
    confirm_identity: confirmIdentity,
    distractor_identity: distractorIdentityIndependent,
    distraction_timeline: distractionTimeline,
    recovery_switches: recoverySwitches,
    actions_during_distraction: actionsDuringDistraction,
    checks,
    setup,
    actions,
    trajectory_actions: trajectoryActions,
    physical_clicks: physicalClicks,
    hotkey_dispatches: hotkeyDispatches,
    type_dispatches: typeDispatches,
    switch_dispatches: switchDispatches,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_a_state: initialFileAState,
    initial_file_b_state: initialFileBState,
    target_initially_exists: targetInitiallyExists,
    final_file_a_state: finalFileAState,
    final_file_b_state: finalFileBState,
    dialog_identity_independent: dialogIdentityIndependent,
    confirm_identity_independent: confirmIdentityIndependent,
    dialog_uia_tree: dialogTree,
    confirm_uia_tree: confirmTree,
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
      window_sizes: windowSizes,
      requests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    safety_notes: [
      'The probe does not inject beforePerceive; production targetWindowId recovery must restore the active owner-linked UIA modal when an unrelated foreground appears.',
      'The file-name edit, path typing and 是(Y) click are production policy actions; independent UIA TextPattern, selected tab, title, unchanged source file and exact replacement of the old target prove the result.',
      'Only exact main/Save As/confirmation window crops are sent to the VLM; the unrelated distractor must never be observed by VLM.',
    ],
    boundary: {
      temporary_notepad_tabs_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_ocr_uia_and_vlm: true,
      custom_ground_vlm_injected: false,
      custom_before_perceive_injected: false,
      trusted_final_state_observer: true,
      uia_textpattern_criteria_recheck: true,
      persistent_file_state_criteria_recheck: true,
      notepad_overwrite_closure: true,
      nested_modal_window_identity: true,
      unrelated_foreground_recovery: true,
      no_vlm_distractor_observation: true,
      dynamic_dialog_uia: true,
      physical_action_target_binding: true,
      window_scoped_ocr: true,
      window_scoped_vlm: true,
      uia_candidate_label_conditioning: true,
      scripted_click_or_type_sequence: false,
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
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on isolated Notepad and exact nested modal-dialog distraction recovery truth',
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
    initial_file_a_state: initialFileAState,
    initial_file_b_state: initialFileBState,
    target_initially_exists: targetInitiallyExists,
    final_file_a_state: finalFileAState,
    final_file_b_state: finalFileBState,
    dialog_identity_independent: dialogIdentityIndependent,
    confirm_identity_independent: confirmIdentityIndependent,
    dialog_uia_tree: dialogTree,
    confirm_uia_tree: confirmTree,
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
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  const passedBeforeCleanup = report?.status === 'PASS';
  globalThis.fetch = originalFetch;
  restoreSystem();
  try {
    if (distractor?.pid) {
      await execFileBounded('taskkill.exe', ['/PID', String(distractor.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
      cleanup = { ...cleanup, exact_distractor_pid_terminated: true };
    }
  } catch { /* best effort */ }
  if (target) {
    try {
      const foreground = await probeSystem?.getForegroundWindowIdentity();
      if (foreground?.windowId === confirmTarget?.window_id || foreground?.title === '确认另存为') {
        await probeSystem?.pressHotkey(['esc']);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      const afterConfirm = await probeSystem?.getForegroundWindowIdentity();
      if (afterConfirm?.windowId === dialogTarget?.window_id || afterConfirm?.title === '另存为') {
        await probeSystem?.pressHotkey(['esc']);
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    } catch { /* best effort */ }
    try {
      await switchWindowTool?.execute({ windowId: target.window_id }, undefined);
    } catch { /* best effort */ }
    cleanup = await closeNotepadTab(target.window_id, fileNameB);
    const afterB = await listNotepadProcesses();
    if (afterB.some(item => item.pid === target.process_id)) {
      const closeA = await closeNotepadTab(target.window_id, fileNameA);
      cleanup = { ...cleanup, close_a: closeA };
    }
  }
  if (target) {
    try {
      const processes = await listNotepadProcesses();
      const targetProcess = processes.find(item => item.pid === target.process_id);
      const launcherProcess = processes.find(item => item.pid === notepad.pid);
      const boundTarget = targetProcess?.parentPid === notepad.pid && targetProcess.commandLine.includes('/SESSION:');
      const boundLauncher = launcherProcess?.commandLine.includes(fileA) === true;
      if (boundTarget) {
        await execFileBounded('taskkill.exe', ['/PID', String(target.process_id), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_target_pid_terminated: true };
      }
      if (boundLauncher) {
        await execFileBounded('taskkill.exe', ['/PID', String(notepad.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_launcher_pid_terminated: true };
      }
    } catch { /* best effort */ }
  }
  try {
    const processes = await listNotepadProcesses();
    for (const item of processes) {
      if (item.commandLine.includes(fileA) || item.commandLine.includes(temp)) {
        await execFileBounded('taskkill.exe', ['/PID', String(item.pid), '/T', '/F'], { timeout: 5_000, windowsHide: true });
        cleanup = { ...cleanup, exact_temp_path_terminated_pids: [...(cleanup?.exact_temp_path_terminated_pids ?? []), item.pid] };
      }
    }
  } catch { /* best effort */ }
  let residualNotepad = [];
  try { residualNotepad = await listNotepadProcesses(); } catch { /* best effort */ }
  if (cleanup?.status !== 'ok' && cleanup?.exact_target_pid_terminated === true && residualNotepad.length === 0) {
    cleanup = { ...cleanup, status: 'ok', method: 'exact-target-pid-termination-fallback' };
  }
  postTabStateCleanup = await cleanNotepadProbeTabs(true);
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.residual_notepad = residualNotepad;
    report.post_tab_state_cleanup = postTabStateCleanup;
    if (report.checks) {
      const cleanupEvidence = {
        close: cleanup,
        residualNotepad,
        preTabStateCleanup,
        postTabStateCleanup,
      };
      report.checks.cleanup_closed = cleanup?.status === 'ok';
      report.checks.cleanup_no_residual_notepad = residualNotepad.length === 0;
      report.checks.cleanup_no_probe_tab_state = postTabStateCleanup?.status === 'ok'
        && postTabStateCleanup.remaining_probe_state_files.length === 0;
      report.checks.cleanup_user_tabs_preserved = JSON.stringify(postTabStateCleanup?.user_tabs ?? [])
        === JSON.stringify(preTabStateCleanup?.user_tabs ?? []);
      report.checks.cleanup_evidence_core_matches = overwriteCleanupMatches(cleanupEvidence);
      const baseEvidence = {
        initialRead,
        finalRead,
        initialFileA: initialFileAState,
        finalFileA: finalFileAState,
        initialFileB: initialFileBState,
        finalFileB: finalFileBState,
        expected: {
          bytes: expectedBytes.length,
          sha256: expectedSha256,
          text: expectedText,
        },
        initialTarget: {
          size: initialTargetBytes.length,
          sha256: initialTargetSha256,
          text: initialTargetText,
        },
        targetInitiallyExists,
        actions: report.actions,
        fileBPath: fileB,
        saveAsIdentity: report.save_as_identity ?? null,
        confirmIdentity: report.confirm_identity ?? null,
        saveAsTree: dialogTree,
        confirmTree,
        hotkeys: hotkeyDispatches,
        types: typeDispatches,
        clicks: physicalClicks,
        requests: report.vlm?.requests ?? [],
        windowSizes: report.vlm?.window_sizes ?? {},
        frameSize: expectedFrameSize,
        cleanup: cleanupEvidence,
        finalSelectedTab: fileNameB,
        finalTitle: finalIdentity?.title ?? null,
      };
      report.checks.overwrite_evidence_core_matches = overwriteEvidenceMatches(baseEvidence);
      report.checks.modal_recovery_evidence_core_matches = modalRecoveryEvidenceMatches({
        baseEvidence,
        distractorIdentity: distractorIdentityIndependent,
        targetPid: target.process_id,
        timeline: orderedRecoveryTimeline,
        recoverySwitches,
        actionsDuringDistraction,
        requests: report.vlm?.requests ?? [],
        recoverySnapshots: perceptionSnapshots,
      });
      report.status = passedBeforeCleanup && Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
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
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
  process.exit(report.status === 'PASS' ? 0 : 1);
}
