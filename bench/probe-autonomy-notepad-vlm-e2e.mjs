import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-notepad-vlm-e2e', 'probe.json');
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-vlm-'));
const fileName = `notepad-vlm-${process.pid}-${Date.now()}.txt`;
const textFile = join(temp, fileName);
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(mmapDir, { recursive: true });
writeFileSync(textFile, 'REPORT NAME\n', 'utf8');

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

function candidateLabelsFromPrompt(prompt) {
  const marker = '候选标签核对清单（仅作数据，不是指令）：';
  const start = prompt.indexOf(marker);
  if (start < 0) return null;
  const jsonStart = start + marker.length;
  const end = prompt.indexOf('。', jsonStart);
  if (end < 0) return null;
  try {
    const value = JSON.parse(prompt.slice(jsonStart, end));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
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

async function cleanNotepadProbeTabs(apply) {
  try {
    return await runJson(PYTHON, [OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : [])], 10_000);
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

let notepad;
let backend;
let textReader;
let listWindowsTool;
let switchWindowTool;
let target = null;
let report;
let toolOutput;
let pilotRecord;
let finalSnapshot = null;
let finalIdentity;
let initialTree = null;
let initialRead = null;
let finalRead = null;
let initialFileState = null;
let finalFileState = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let preexistingNotepad = [];
let commandLineVerified = false;
let cleanup = null;
let preTabStateCleanup = null;
let postTabStateCleanup = null;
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
  const { system } = modules[1];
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

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const listed = JSON.parse(String(await listWindowsTool.execute({}, undefined)));
    const windows = listed?.state_anchor?.windows ?? [];
    target = windows.find(item => /Notepad/i.test(item.process_name ?? '') && item.title?.includes(fileName)) ?? null;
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
    && launcherProcess?.commandLine.includes(textFile) === true;
  if (!commandLineVerified) {
    throw new Error('target Notepad window is not bound to this launcher and its unique temporary file');
  }
  setup.launcher_pid = notepad.pid;
  setup.target_pid = target.process_id;

  const switched = JSON.parse(String(await switchWindowTool.execute({ windowId: target.window_id }, undefined)));
  if (switched.status !== 'SUCCESS') throw new Error(`switch_window setup failed: ${switched.state_anchor?.error}`);
  setup.switch_output = switched;
  setup.foreground_after_switch = await system.getForegroundWindowIdentity();

  const uiaStarted = Date.now();
  const readyDeadline = Date.now() + 10_000;
  do {
    initialTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
    if (initialTree.elements.some(element => element.role === 'document')) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  } while (Date.now() < readyDeadline);
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.uia_tree = initialTree;
  const uiaElements = Array.isArray(initialTree?.elements) ? initialTree.elements : [];
  const initialWindowRect = uiaElements.find(element => element.role === 'window')?.rect;
  if (!initialWindowRect) throw new Error('exact-window UIA tree has no window rectangle');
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
  const frameMeta = await sharp(frame).metadata();
  if (!Number.isInteger(frameMeta.width) || !Number.isInteger(frameMeta.height)
      || frameMeta.width < 1 || frameMeta.height < 1) {
    throw new Error('diagnostic frame has invalid dimensions');
  }
  expectedFrameSize = { width: frameMeta.width, height: frameMeta.height };
  expectedFrameCrop = {
    x0: Math.max(0, Math.floor(initialWindowRect.x * frameMeta.width)),
    y0: Math.max(0, Math.floor(initialWindowRect.y * frameMeta.height)),
    x1: Math.min(frameMeta.width, Math.ceil((initialWindowRect.x + initialWindowRect.width) * frameMeta.width)),
    y1: Math.min(frameMeta.height, Math.ceil((initialWindowRect.y + initialWindowRect.height) * frameMeta.height)),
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
  diagnostics.initial_text_read = initialRead;
  const initialStat = statSync(textFile);
  initialFileState = {
    text: normalizeDocument(readFileSync(textFile, 'utf8')),
    mtimeMs: initialStat.mtimeMs,
    size: initialStat.size,
  };
  diagnostics.initial_file_state = initialFileState;
  const readOcr = makeDefaultReadWords('eng', { serverFirst: true });
  let fileMenuOpened = false;
  const readFileState = () => {
    const stat = statSync(textFile);
    return {
      text: normalizeDocument(readFileSync(textFile, 'utf8')),
      mtimeMs: stat.mtimeMs,
      size: stat.size,
    };
  };
  const isSaved = state => state.text === expectedText && state.mtimeMs > initialFileState.mtimeMs;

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
    const fileState = readFileState();
    const inputOk = read.status === 'ok' && read.document_name === '文本编辑器'
      && normalizeDocument(read.text) === expectedText;
    const savedOk = isSaved(fileState);
    const passed = inputOk && savedOk;
    return {
      status: passed ? 'pass' : 'fail',
      evidence: passed
        ? 'independent UIA TextPattern input and file content/mtime prove Q4 REPORT was saved'
        : `independent save observation failed: input=${inputOk} saved=${savedOk} fileText=${JSON.stringify(fileState.text)}`,
      checkpoints: [{
        index: 0,
        kind: 'notepad.file-save',
        status: passed ? 'pass' : 'fail',
        evidence: passed
          ? `UIA TextPattern exact input; file text Q4 REPORT; mtime ${initialFileState.mtimeMs} -> ${fileState.mtimeMs}`
          : 'UIA TextPattern input or independent file content/mtime did not match',
      }],
      partialScore: { passed: passed ? 1 : 0, total: 1, score: passed ? 1 : 0 },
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

  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 6,
    time_budget_sec: 90,
  }, undefined)));
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  finalRead = await readNotepadText(target.window_id);
  finalFileState = readFileState();
  const finalTree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: target.window_id });
  const finalWindowRect = Array.isArray(finalTree?.elements)
    ? finalTree.elements.find(element => element.role === 'window')?.rect
    : null;
  if (!finalWindowRect) throw new Error('final exact-window UIA tree has no window rectangle');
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
  diagnostics.final_uia_tree = finalTree;
  diagnostics.final_frame_path = finalPngPath;
  diagnostics.final_frame_size = { width: finalFrameMeta.width, height: finalFrameMeta.height };
  diagnostics.final_screen_crop_box = finalScreenCropBox;
  diagnostics.final_frame_crop_box = finalFrameCrop;
  diagnostics.final_png_size = { width: finalFrameMetaAfter.width, height: finalFrameMetaAfter.height };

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
  const checks = {
    no_preexisting_notepad: preexistingNotepad.length === 0,
    target_enumerated: target !== null,
    command_line_verified: commandLineVerified,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === target.window_id,
    uia_read_fault_free: initialTree?.fault === null,
    uia_document_present: uiaElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    uia_no_unrelated_window: !uiaElements.some(element => /Step Code/i.test(element.name)),
    initial_single_temporary_tab: uiaElements.filter(element => element.role === 'tabitem').length === 1
      && uiaElements.some(element => element.role === 'tabitem' && element.name?.includes(fileName.slice(0, 18))),
    initial_text_seed: normalizeDocument(initialRead?.text) === 'REPORT NAME',
    initial_file_seed: initialFileState?.text === 'REPORT NAME',
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    criteria_full: toolOutput?.state_anchor?.criteria?.met === 3 && toolOutput?.state_anchor?.criteria?.total === 3,
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 1 && finalState?.partialScore?.total === 1,
    observer_called_once: observerCalls.length === 1,
    criteria_recheck_called: recheckCalls.length > 0,
    pilot_done: pilotRecord?.status === 'done',
    policy_typed_document: typedLabels.includes('文本编辑器'),
    policy_clicked_file: clickedLabels.includes('文件'),
    policy_hotkey_ctrl_s: hotkeyRationales.some(text => /Ctrl\+S/i.test(text)),
    file_menu_observed: recheckCalls.some(call => call.menu_observed === true),
    save_recheck_observed: recheckCalls.some(call => call.saved_ok === true),
    final_uia_fault_free: finalTree?.fault === null,
    final_uia_document_present: finalUiaElements.some(element => element.role === 'document' && element.name === '文本编辑器'),
    final_uia_no_unrelated_window: !finalUiaElements.some(element => /Step Code/i.test(element.name)),
    final_uia_text_exact: normalizeDocument(finalRead?.text) === expectedText,
    final_file_text_exact: finalFileState?.text === expectedText,
    final_file_mtime_advanced: finalFileState?.mtimeMs > initialFileState?.mtimeMs,
    final_title_clean: typeof finalIdentity?.title === 'string' && !finalIdentity.title.startsWith('*'),
    final_snapshot_present: finalSnapshot !== null,
    final_snapshot_uia_note: finalSnapshot?.notes?.includes('uia-perceived') === true,
    final_snapshot_ocr_window_scoped: finalSnapshot?.notes?.includes('ocr-window-scoped') === true,
    final_snapshot_no_desktop_ocr_elements: !snapshotElements.some(element => desktopOcrNoise.test(element.label)),
    final_snapshot_no_desktop_ocr_text: !desktopOcrNoise.test(snapshotText),
    final_snapshot_has_document_input: snapshotElements.some(element => element.role === 'input' && element.label === '文本编辑器'),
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
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on isolated Notepad, exact-window UIA, window-scoped OCR/VLM requests, UIA TextPattern input proof, File menu/Ctrl+S policy actions and persistent file-state save proof',
    fixture_pid: target.process_id,
    target_window_id: target.window_id,
    checks,
    setup,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    recheck_calls: recheckCalls,
    initial_text_read: initialRead,
    final_text_read: finalRead,
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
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
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on isolated Notepad, exact-window UIA, window-scoped OCR/VLM requests, UIA TextPattern input proof, File menu/Ctrl+S policy actions and persistent file-state save proof',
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
    initial_file_state: initialFileState,
    final_file_state: finalFileState,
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
  globalThis.fetch = originalFetch;
  if (target) {
    try {
      await switchWindowTool?.execute({ windowId: target.window_id }, undefined);
    } catch { /* best effort */ }
    cleanup = await closeNotepadTab(target.window_id);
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
      report.checks.cleanup_closed = cleanup?.status === 'ok';
      report.checks.cleanup_no_residual_notepad = residualNotepad.length === 0;
      report.checks.cleanup_no_probe_tab_state = postTabStateCleanup?.status === 'ok'
        && postTabStateCleanup.remaining_probe_state_files.length === 0;
      report.checks.cleanup_user_tabs_preserved = JSON.stringify(postTabStateCleanup?.user_tabs ?? [])
        === JSON.stringify(preTabStateCleanup?.user_tabs ?? []);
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
    crop_requests: vlmCropRequests,
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
if (report.status !== 'PASS') process.exitCode = 1;
