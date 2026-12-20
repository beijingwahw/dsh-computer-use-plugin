import childProcess from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { clicksWithinWindow, vlmImageFitsWindowEnvelope } from './movingWindowGeometryCore.mjs';
import { windowRectMatchesTarget, windowTargetPixels } from './windowedGeometryCore.mjs';
import { actionsDuringDistraction, recoveryEvidenceMatches, recoveryTimeline } from './runtimeRecoveryCore.mjs';
import { candidateLabelsFromPrompt } from './vlmProbeCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-uia-runtime-recovery-form.py');
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'autonomy-native-uia-vlm-recovery-e2e', 'probe.json');
const RECOVERY_WINDOW_TARGET = Object.freeze({ x: 60 / 2560, y: 60 / 1600, width: 1100 / 2560, height: 720 / 1600 });
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DEFAULT_MODEL = 'glm-4v-flash';
const temp = mkdtempSync(join(tmpdir(), 'dsh-autonomy-native-uia-vlm-recovery-'));
const metaPath = join(temp, 'meta.json');
const statePath = join(temp, 'state.json');
const stopPath = join(temp, 'stop');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
const tracePath = join(temp, 'trace.jsonl');
mkdirSync(mmapDir, { recursive: true });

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

const fixture = childProcess.spawn(PYTHON, ['-u', FIXTURE, metaPath, statePath, stopPath], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
let fixtureStderr = '';
fixture.stderr.on('data', chunk => { fixtureStderr = (fixtureStderr + chunk.toString()).slice(-4000); });
const fixtureExit = new Promise(resolve => fixture.once('exit', (code, signal) => resolve({ code, signal })));

async function waitForMeta() {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(metaPath)) {
      try { return JSON.parse(readFileSync(metaPath, 'utf8')); } catch { /* partial write */ }
    }
    if (fixture.exitCode !== null) throw new Error(`fixture exited before readiness: ${fixture.exitCode}; ${fixtureStderr}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`fixture readiness timeout; ${fixtureStderr}`);
}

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

const goal = 'Enter "Q4 REPORT" into REPORT NAME, "Alice" into OWNER, and "Ready" into NOTE then click APPLY REPORT';
const successCriteria = [
  'ENTER "Q4 REPORT" REPORT NAME',
  'ENTER "Alice" OWNER',
  'ENTER "Ready" NOTE',
  'CLICK APPLY REPORT',
];
const readWorldState = () => {
  try { return JSON.parse(readFileSync(statePath, 'utf8')); } catch { return null; }
};

let backend;
let textReader;
let report;
let toolOutput;
let pilotRecord;
let finalIdentity;
let worldState;
let finalSnapshot = null;
let vlmConfigured = false;
let vlmConnection = null;
let vlmEndpoint = null;
let phase = 'setup';
let restoreSystem = () => {};
const physicalClicks = [];
const typeDispatches = [];
const hotkeyDispatches = [];
const observerCalls = [];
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

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(FIXTURE)) throw new Error(`native fixture not found: ${FIXTURE}`);
  const meta = await waitForMeta();
  backend = await import('../dist/physicalBackend.js');
  const { system } = await import('../dist/system.js');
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
  const originalTypeText = system.typeText.bind(system);
  const originalPressHotkey = system.pressHotkey.bind(system);
  system.clickMouse = async (...args) => {
    if (phase === 'autonomy') {
      let foreground = null;
      try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
      physicalClicks.push({ at: Date.now(), x: args[0], y: args[1], button: args[2], clickCount: args[3], foreground });
    }
    return originalClickMouse(...args);
  };
  system.typeText = async (...args) => {
    if (phase === 'autonomy') {
      let foreground = null;
      try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
      typeDispatches.push({ at: Date.now(), text: args[0], clearFirst: args[1], expectedWindowId: args[4], foreground });
    }
    return originalTypeText(...args);
  };
  system.pressHotkey = async (...args) => {
    if (phase === 'autonomy') {
      let foreground = null;
      try { foreground = await system.getForegroundWindowIdentity(); } catch { /* recorded as unavailable */ }
      hotkeyDispatches.push({ at: Date.now(), keys: args[0], foreground });
    }
    return originalPressHotkey(...args);
  };
  restoreSystem = () => {
    system.clickMouse = originalClickMouse;
    system.typeText = originalTypeText;
    system.pressHotkey = originalPressHotkey;
  };

  const finalStateObserver = async request => {
    observerCalls.push({ request, observedAt: Date.now() });
    if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(successCriteria)) {
      return { status: 'error', evidence: 'trusted observer received an unbound goal/criteria request' };
    }
    const state = readWorldState();
    if (state === null) return { status: 'error', evidence: 'independent Win32 state is unavailable' };
    const checkpoints = [
      {
        index: 0,
        kind: 'win32.report',
        status: state.report === 'Q4 REPORT' ? 'pass' : 'fail',
        evidence: `Win32 REPORT NAME Edit value: ${JSON.stringify(state.report)}`,
      },
      {
        index: 1,
        kind: 'win32.owner',
        status: state.owner === 'Alice' ? 'pass' : 'fail',
        evidence: `Win32 OWNER Edit value: ${JSON.stringify(state.owner)}`,
      },
      {
        index: 2,
        kind: 'win32.note',
        status: state.note === 'Ready' ? 'pass' : 'fail',
        evidence: `Win32 NOTE Edit value: ${JSON.stringify(state.note)}`,
      },
      {
        index: 3,
        kind: 'win32.apply',
        status: state.applied === true ? 'pass' : 'fail',
        evidence: `Win32 APPLY activation: ${JSON.stringify(state.applied)}`,
      },
    ];
    const passed = checkpoints.filter(check => check.status === 'pass').length;
    return {
      status: passed === checkpoints.length ? 'pass' : 'fail',
      evidence: `independent Win32 state checkpoints: ${passed}/${checkpoints.length} passed`,
      checkpoints,
      partialScore: { passed, total: checkpoints.length, score: passed / checkpoints.length },
    };
  };

  const autonomyDeps = {
    targetWindowId: meta.target_id,
    finalStateObserver,
    finalStateObserverTimeoutMs: 2_000,
    lastSnapshotRef: snapshotSlot,
  };
  const tools = buildAllTools(config, autonomyDeps);
  const listWindows = tools.find(tool => tool.name === 'list_windows');
  const switchWindow = tools.find(tool => tool.name === 'switch_window');
  const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
  if (!listWindows || !switchWindow || !autonomousRun) throw new Error('production tool assembly is incomplete');

  const listed = JSON.parse(String(await listWindows.execute({}, undefined)));
  if (listed.status !== 'SUCCESS') throw new Error(`list_windows setup failed: ${listed.state_anchor?.error}`);
  const windows = listed.state_anchor?.windows ?? [];
  setup.inventory_count = windows.length;
  setup.inventory_contains_target = windows.some(item => item.window_id === meta.target_id);
  setup.inventory_contains_distraction = windows.some(item => item.window_id === meta.distraction_id);
  if (!setup.inventory_contains_target) throw new Error('window inventory missed native fixture target');
  if (!setup.inventory_contains_distraction) throw new Error('window inventory missed native fixture distraction window');

  setup.initial_identity = await system.getForegroundWindowIdentity();
  let switched = null;
  if (setup.initial_identity?.windowId !== meta.target_id) {
    setup.switch_attempts = [];
    let lastSwitchError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const candidate = JSON.parse(String(await switchWindow.execute({ windowId: meta.target_id }, undefined)));
      setup.switch_attempts.push(candidate);
      const identity = await system.getForegroundWindowIdentity();
      if (identity?.windowId === meta.target_id) {
        switched = candidate;
        setup.foreground_after_switch = identity;
        break;
      }
      lastSwitchError = candidate.state_anchor?.error ?? candidate.action ?? 'foreground identity did not match';
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (setup.foreground_after_switch?.windowId !== meta.target_id) {
      throw new Error(`switch_window setup failed after retries: ${lastSwitchError}`);
    }
  } else {
    setup.foreground_after_switch = setup.initial_identity;
  }
  setup.switch_output = switched;

  const uiaStarted = Date.now();
  const uiaTree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: meta.target_id,
  });
  diagnostics.uia_read_ms = Date.now() - uiaStarted;
  diagnostics.uia_tree = uiaTree;
  const uiaElements = Array.isArray(uiaTree?.elements) ? uiaTree.elements : [];
  const initialWindowRect = uiaElements.find(element => element.role === 'window')?.rect;
  if (!initialWindowRect) throw new Error('exact-window UIA tree has no window rectangle');
  if (!windowRectMatchesTarget(initialWindowRect, RECOVERY_WINDOW_TARGET)) {
    throw new Error(`native recovery fixture initial window missed target: ${JSON.stringify(initialWindowRect)}`);
  }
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
  const words = await makeDefaultReadWords('eng', { serverFirst: true })(diagnosticCrop);
  const initialFramePath = OUT.replace(/\.json$/i, '') + '-initial.png';
  mkdirSync(dirname(initialFramePath), { recursive: true });
  writeFileSync(initialFramePath, diagnosticCrop);
  diagnostics.initial_frame_path = initialFramePath;
  diagnostics.ocr_screen_crop_box = screenCropBox;
  diagnostics.ocr_frame_size = expectedFrameSize;
  diagnostics.ocr_frame_crop_box = expectedFrameCrop;
  diagnostics.ocr_words = words.map(word => ({ label: word.label, confidence: word.confidence, bbox: word.bbox }));

  phase = 'autonomy';
  toolOutput = JSON.parse(String(await autonomousRun.execute({
    goal,
    success_criteria: successCriteria,
    max_steps: 10,
    time_budget_sec: 180,
  }, undefined)));
  phase = 'verify';
  pilotRecord = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    worldState = readWorldState();
    if (worldState?.done) break;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  finalSnapshot = snapshotSlot.current;
  finalIdentity = await system.getForegroundWindowIdentity();
  const finalUiaStarted = Date.now();
  diagnostics.final_uia_tree = await backend.getUiTree({
    source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: meta.target_id,
  });
  diagnostics.final_uia_read_ms = Date.now() - finalUiaStarted;
  const finalUiaElements = Array.isArray(diagnostics.final_uia_tree?.elements) ? diagnostics.final_uia_tree.elements : [];
  const finalWindowRect = finalUiaElements.find(element => element.role === 'window')?.rect;
  if (!finalWindowRect) throw new Error('final exact-window UIA tree has no window rectangle');
  if (!windowRectMatchesTarget(finalWindowRect, RECOVERY_WINDOW_TARGET)) {
    throw new Error(`native recovery fixture final window missed target: ${JSON.stringify(finalWindowRect)}`);
  }
  diagnostics.initial_window_rect = initialWindowRect;
  diagnostics.final_window_rect = finalWindowRect;
  diagnostics.distraction_injected_at_ms = worldState?.distraction_injected_at_ms ?? null;
  diagnostics.distraction_observed_at_ms = worldState?.distraction_observed_at_ms ?? null;
  diagnostics.target_recovered_at_ms = worldState?.target_recovered_at_ms ?? null;
  diagnostics.recovery_timeline = recoveryTimeline(worldState);
  const finalScreenCropBox = {
    x0: Math.max(0, Math.floor(finalWindowRect.x * screen.width)),
    y0: Math.max(0, Math.floor(finalWindowRect.y * screen.height)),
    x1: Math.min(screen.width, Math.ceil((finalWindowRect.x + finalWindowRect.width) * screen.width)),
    y1: Math.min(screen.height, Math.ceil((finalWindowRect.y + finalWindowRect.height) * screen.height)),
  };
  const finalFrameBuffer = await backend.captureCleanPng();
  const finalFrameMeta = await sharp(finalFrameBuffer).metadata();
  if (!Number.isInteger(finalFrameMeta.width) || !Number.isInteger(finalFrameMeta.height)
      || finalFrameMeta.width < 1 || finalFrameMeta.height < 1) {
    throw new Error('final frame has invalid dimensions');
  }
  const finalExpectedFrameCrop = {
    x0: Math.max(0, Math.floor(finalWindowRect.x * finalFrameMeta.width)),
    y0: Math.max(0, Math.floor(finalWindowRect.y * finalFrameMeta.height)),
    x1: Math.min(finalFrameMeta.width, Math.ceil((finalWindowRect.x + finalWindowRect.width) * finalFrameMeta.width)),
    y1: Math.min(finalFrameMeta.height, Math.ceil((finalWindowRect.y + finalWindowRect.height) * finalFrameMeta.height)),
  };
  const finalFramePath = OUT.replace(/\.json$/i, '') + '.png';
  mkdirSync(dirname(finalFramePath), { recursive: true });
  const finalPng = await sharp(finalFrameBuffer)
    .extract({
      left: finalExpectedFrameCrop.x0,
      top: finalExpectedFrameCrop.y0,
      width: finalExpectedFrameCrop.x1 - finalExpectedFrameCrop.x0,
      height: finalExpectedFrameCrop.y1 - finalExpectedFrameCrop.y0,
    })
    .png()
    .toBuffer();
  writeFileSync(finalFramePath, finalPng);
  diagnostics.final_frame_path = finalFramePath;
  diagnostics.final_screen_crop_box = finalScreenCropBox;
  diagnostics.final_source_frame_size = { width: finalFrameMeta.width, height: finalFrameMeta.height };
  diagnostics.final_frame_crop_box = finalExpectedFrameCrop;
  diagnostics.final_png_size = {
    width: finalExpectedFrameCrop.x1 - finalExpectedFrameCrop.x0,
    height: finalExpectedFrameCrop.y1 - finalExpectedFrameCrop.y0,
  };

  const compact = value => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const actions = (pilotRecord?.trajectory ?? []).map(step => `${step.kind}:${step.label ?? ''}`);
  const typedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'type')
    .map(step => compact(step.label));
  const clickedLabels = (pilotRecord?.trajectory ?? [])
    .filter(step => step.kind === 'click')
    .map(step => compact(step.label));
  const finalState = toolOutput?.state_anchor?.final_state;
  const snapshotElements = Array.isArray(finalSnapshot?.elements) ? finalSnapshot.elements : [];
  const snapshotText = typeof finalSnapshot?.textDigest === 'string' ? finalSnapshot.textDigest : '';
  const desktopOcrNoise = /Step\s*Code|VMware|Desktop|新建文件夹|回收站/i;
  const sameBox = (a, b) => a?.x0 === b?.x0 && a?.y0 === b?.y0
    && a?.x1 === b?.x1 && a?.y1 === b?.y1;
  const diagnosticWords = Array.isArray(diagnostics.ocr_words) ? diagnostics.ocr_words : [];
  const groundingReplies = vlmRecordings.filter(record => record.kind === 'grounding');
  const sceneReplies = vlmRecordings.filter(record => record.kind === 'scene');
  const distractionInjectedAtMs = worldState?.distraction_injected_at_ms;
  const distractionObservedAtMs = worldState?.distraction_observed_at_ms;
  const targetRecoveredAtMs = worldState?.target_recovered_at_ms;
  const targetWidth = expectedFrameCrop.x1 - expectedFrameCrop.x0;
  const targetHeight = expectedFrameCrop.y1 - expectedFrameCrop.y0;
  const targetPixels = { width: targetWidth, height: targetHeight };
  const targetScreenPixels = windowTargetPixels(RECOVERY_WINDOW_TARGET, screen.width, screen.height);
  const allPhysicalActions = [...physicalClicks, ...typeDispatches, ...hotkeyDispatches];
  const duringDistraction = actionsDuringDistraction(allPhysicalActions, worldState);
  const recoveryEvidenceOk = recoveryEvidenceMatches(worldState, allPhysicalActions);
  const hasSizedRequestBeforeDistraction = Number.isFinite(distractionInjectedAtMs) && vlmRecordings.some(record =>
    record.at < distractionInjectedAtMs && record.images.some(image =>
      image.width === targetWidth && image.height === targetHeight));
  const hasSizedRequestAfterRecovery = Number.isFinite(targetRecoveredAtMs) && vlmRecordings.some(record =>
    record.at >= targetRecoveredAtMs && record.images.some(image =>
      image.width === targetWidth && image.height === targetHeight));
  const vlmImagesMatchTargetWindow = Number.isFinite(targetRecoveredAtMs) && vlmRecordings.every(record =>
    record.images.every(image => vlmImageFitsWindowEnvelope(image, targetPixels)));
  const noVlmRequestDuringDistraction = Number.isFinite(distractionInjectedAtMs) && Number.isFinite(targetRecoveredAtMs) &&
    vlmRecordings.every(record => !(record.at >= distractionInjectedAtMs && record.at <= targetRecoveredAtMs));
  const noFullFrameVlmRequest = vlmCropRequests.every(image =>
    !(image.width === expectedFrameSize.width && image.height === expectedFrameSize.height));
  const postRecoveryClicks = physicalClicks.filter(click => Number.isFinite(targetRecoveredAtMs) && click.at > targetRecoveredAtMs);
  const postRecoveryClicksWithinTarget = postRecoveryClicks.length > 0 && clicksWithinWindow(postRecoveryClicks, targetScreenPixels);
  const allClicksTargetForeground = physicalClicks.length > 0 && physicalClicks.every(click => click.foreground?.windowId === meta.target_id);
  const allTypeDispatchesTargetOnly = typeDispatches.length > 0 && typeDispatches.every(dispatch =>
    dispatch.foreground?.windowId === meta.target_id &&
    (dispatch.expectedWindowId === undefined || dispatch.expectedWindowId === meta.target_id));
  const snapshotElementsWithinTargetWindow = snapshotElements.length > 0 && snapshotElements.every(element => {
    const center = element?.center;
    return Number.isFinite(center?.x) && Number.isFinite(center?.y) &&
      center.x >= finalExpectedFrameCrop.x0 - 2 && center.x <= finalExpectedFrameCrop.x1 + 2 &&
      center.y >= finalExpectedFrameCrop.y0 - 2 && center.y <= finalExpectedFrameCrop.y1 + 2;
  });
  const recoveryTimestampsValid = Number.isFinite(distractionInjectedAtMs) &&
    Number.isFinite(distractionObservedAtMs) && Number.isFinite(targetRecoveredAtMs) &&
    distractionInjectedAtMs <= distractionObservedAtMs && distractionObservedAtMs <= targetRecoveredAtMs;
  diagnostics.physical_actions_during_distraction = duringDistraction;
  diagnostics.recovery_evidence_matches = recoveryEvidenceOk;
  const checks = {
    inventory_contains_target: setup.inventory_contains_target === true,
    inventory_contains_distraction: setup.inventory_contains_distraction === true,
    fixture_distraction_injected: worldState?.distraction_injected === true,
    fixture_target_minimized: worldState?.target_minimized === true,
    fixture_distraction_observed: worldState?.distraction_observed === true,
    fixture_target_recovered: worldState?.target_recovered_after_distraction === true,
    fixture_recovery_timestamps_valid: recoveryTimestampsValid,
    fixture_recovery_event_order: recoveryEvidenceOk,
    no_physical_actions_during_distraction: duringDistraction !== null && duringDistraction.length === 0,
    initial_and_final_uia_geometry_match: windowRectMatchesTarget(initialWindowRect, RECOVERY_WINDOW_TARGET) &&
      windowRectMatchesTarget(finalWindowRect, RECOVERY_WINDOW_TARGET),
    same_hwnd_after_recovery: finalIdentity?.windowId === meta.target_id,
    switch_handoff_verified: switched?.state_anchor?.focus_handoff?.verified === true ||
      setup.foreground_after_switch?.windowId === meta.target_id,
    target_foreground_after_switch: setup.foreground_after_switch?.windowId === meta.target_id,
    uia_read_fault_free: uiaTree?.fault === null,
    uia_report_edit_present: uiaElements.some(element => element.role === 'edit' && /REPORT NAME/i.test(element.name)),
    uia_owner_edit_present: uiaElements.some(element => element.role === 'edit' && /OWNER/i.test(element.name)),
    uia_note_edit_present: uiaElements.some(element => element.role === 'edit' && /NOTE/i.test(element.name)),
    uia_button_present: uiaElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
    uia_no_unrelated_window: !uiaElements.some(element => /Step Code/i.test(element.name)),
    final_uia_fault_free: diagnostics.final_uia_tree?.fault === null,
    final_uia_report_edit_present: finalUiaElements.some(element => element.role === 'edit' && /REPORT NAME/i.test(element.name)),
    final_uia_owner_edit_present: finalUiaElements.some(element => element.role === 'edit' && /OWNER/i.test(element.name)),
    final_uia_note_edit_present: finalUiaElements.some(element => element.role === 'edit' && /NOTE/i.test(element.name)),
    final_uia_button_present: finalUiaElements.some(element => element.role === 'button' && /APPLY REPORT/i.test(element.name)),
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
    final_snapshot_elements_within_target_window: snapshotElementsWithinTargetWindow,
    final_snapshot_vlm_window_scoped: finalSnapshot?.notes?.includes('vlm-window-scoped') === true,
    final_snapshot_vlm_path_lineage: finalSnapshot?.notes?.includes('vlm-window-scoped') === true
      && finalSnapshot?.notes?.some(note => note === 'vlm-reused-unchanged'
        || note.startsWith('vlm-local-refined:')
        || /^vlm-candidate-labels:[1-9]\d*$/.test(note)) === true,
    vlm_local_refinement_observed: perceptionSnapshots.some(snapshot =>
      snapshot.notes.some(note => /^vlm-local-refined:[1-9]\d*$/.test(note)),
    ),
    vlm_candidate_labels_observed: perceptionSnapshots.some(snapshot =>
      snapshot.notes.some(note => /^vlm-candidate-labels:[1-9]\d*$/.test(note)),
    ),
    vlm_candidate_labels_in_requests: groundingReplies.some(record =>
      Array.isArray(record.candidateLabels)
      && ['REPORT NAME', 'OWNER', 'NOTE', 'APPLY REPORT'].every(label => record.candidateLabels.includes(label)),
    ),
    vlm_candidate_labels_bounded: groundingReplies.every(record =>
      !Array.isArray(record.candidateLabels)
      || (record.candidateLabels.length <= 64
        && record.candidateLabels.every(label => typeof label === 'string' && label.length <= 160)
        && record.candidateLabels.reduce((sum, label) => sum + label.length, 0) <= 6_000),
    ),
    tool_success: toolOutput?.status === 'SUCCESS',
    phase_achieved: toolOutput?.state_anchor?.phase === 'achieved',
    trusted_observer_passed: finalState?.status === 'pass',
    trusted_observer_full_score: finalState?.partialScore?.passed === 4 && finalState?.partialScore?.total === 4,
    observer_called_once: observerCalls.length === 1,
    pilot_done: pilotRecord?.status === 'done',
    independent_world_done: worldState?.done === true,
    report_value: worldState?.report === 'Q4 REPORT',
    owner_value: worldState?.owner === 'Alice',
    note_value: worldState?.note === 'Ready',
    applied_flag: worldState?.applied === true,
    applied_once: worldState?.events?.filter(event => event === 'apply').length === 1,
    policy_typed_report: typedLabels.includes('REPORTNAME'),
    policy_typed_owner: typedLabels.includes('OWNER'),
    policy_typed_note: typedLabels.includes('NOTE'),
    policy_clicked_apply: clickedLabels.includes('APPLYREPORT'),
    physical_clicks_target_foreground: allClicksTargetForeground,
    post_recovery_clicks_within_target_window: postRecoveryClicksWithinTarget,
    type_dispatches_target_only: allTypeDispatchesTargetOnly,
    foreground_identity_matched: finalIdentity?.windowId === meta.target_id,
    default_vlm_path: Object.hasOwn(autonomyDeps, 'groundVlm') === false
      && Object.hasOwn(autonomyDeps, 'client') === false,
    vlm_configured: vlmConfigured === true,
    vlm_real_requests: vlmRequestCount >= 1,
    vlm_grounding_replies: groundingReplies.some(record => record.ok === true && record.contentLength > 0),
    vlm_scene_replies: sceneReplies.some(record => record.ok === true && record.contentLength > 0),
    vlm_zero_blocked_requests: blockedVlmRequests.length === 0,
    vlm_requests_within_budget: vlmRequestCount <= 24,
    vlm_target_window_request_before_distraction: hasSizedRequestBeforeDistraction,
    vlm_target_window_request_after_recovery: hasSizedRequestAfterRecovery,
    vlm_images_match_target_window: vlmImagesMatchTargetWindow,
    vlm_no_request_during_distraction: noVlmRequestDuringDistraction,
    vlm_no_full_frame_request: noFullFrameVlmRequest,
    vlm_crop_excludes_desktop: vlmCropRequests.length > 0 && vlmCropRequests.every(image =>
      image.width * image.height < expectedFrameSize.width * expectedFrameSize.height),
    evidence_window_scoped: sameBox(diagnostics.ocr_screen_crop_box, setup.vlm_crop_box)
      && sameBox(diagnostics.ocr_frame_crop_box, expectedFrameCrop)
      && sameBox(diagnostics.final_screen_crop_box, finalScreenCropBox)
      && sameBox(diagnostics.final_frame_crop_box, finalExpectedFrameCrop),
    diagnostic_ocr_within_window: diagnosticWords.length > 0 && diagnosticWords.every(word => {
      const box = word?.bbox;
      return box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
        && box.x0 >= 0 && box.y0 >= 0
        && box.x1 <= expectedFrameCrop.x1 - expectedFrameCrop.x0
        && box.y1 <= expectedFrameCrop.y1 - expectedFrameCrop.y0
        && box.x1 > box.x0 && box.y1 > box.y0;
    }),
    diagnostic_ocr_no_desktop_text: !desktopOcrNoise.test(diagnosticWords.map(word => word.label).join(' ')),
    final_png_window_scoped: diagnostics.final_png_size?.width === finalExpectedFrameCrop.x1 - finalExpectedFrameCrop.x0
      && diagnostics.final_png_size?.height === finalExpectedFrameCrop.y1 - finalExpectedFrameCrop.y0,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  const passed = Object.values(checks).every(Boolean);
  report = {
    status: passed ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on a native Win32 multi-field STATIC/EDIT/BUTTON fixture that minimizes the target and foregrounds a native distraction window during autonomy, requiring exact-window recovery before further physical actions and trusted finalStateObserver',
    fixture_pid: meta.pid,
    target_window_id: meta.target_id,
    distraction_window_id: meta.distraction_id,
    checks,
    setup,
    actions,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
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
      expected_recovered_frame_crop: finalExpectedFrameCrop,
      target_primary_size: targetPixels,
      distraction_injected_at_ms: distractionInjectedAtMs,
      distraction_observed_at_ms: distractionObservedAtMs,
      target_recovered_at_ms: targetRecoveredAtMs,
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
    boundary: {
      temporary_native_win32_fixture_only: true,
      user_windows_targeted: false,
      temporary_key_and_mmap_dir: true,
      production_tool_entry: true,
      default_capture_ocr_uia_and_vlm: true,
      custom_ground_vlm_injected: false,
      trusted_final_state_observer: true,
      native_static_edit_button_controls: true,
      window_scoped_ocr: true,
      window_scoped_vlm: true,
      target_minimized_and_distraction_injected: true,
      exact_window_recovery_before_further_actions: true,
      uia_candidate_label_conditioning: true,
      fixture_side_role_normalization: false,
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
    scope: 'production buildAllTools/autonomous_run default VLM path with real canonical GLM on a native Win32 multi-field STATIC/EDIT/BUTTON fixture that minimizes the target and foregrounds a native distraction window during autonomy, requiring exact-window recovery before further physical actions and trusted finalStateObserver',
    error: safeError(error, vlmConnection?.apiKey),
    fixture_stderr: fixtureStderr,
    setup,
    tool_output: toolOutput,
    pilot_record: pilotRecord,
    observer_calls: observerCalls,
    world_state: worldState,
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
      crop_requests: vlmCropRequests,
    },
    remote_fetch_attempts: remoteFetchAttempts,
    diagnostics,
  };
} finally {
  globalThis.fetch = originalFetch;
  restoreSystem();
  try { writeFileSync(stopPath, 'stop'); } catch { /* best effort */ }
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { await textReader?.disposeOcr(); } catch { /* best effort */ }
  let fixtureExited = false;
  try {
    const exited = await Promise.race([fixtureExit, new Promise(resolve => setTimeout(() => resolve(null), 3000))]);
    fixtureExited = exited !== null;
    if (!fixtureExited && fixture.exitCode === null) fixture.kill();
  } catch { /* best effort */ }
  if (report?.checks) {
    report.checks.fixture_cleanup = fixtureExited;
    report.status = Object.values(report.checks).every(Boolean) ? 'PASS' : 'FAIL';
  } else {
    report.status = 'FAIL';
  }
  report.cleanup = { fixture_exited: fixtureExited };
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
    expected_recovered_frame_crop: diagnostics.final_frame_crop_box ?? null,
    target_primary_size: expectedFrameCrop ? {
      width: expectedFrameCrop.x1 - expectedFrameCrop.x0,
      height: expectedFrameCrop.y1 - expectedFrameCrop.y0,
    } : null,
    distraction_injected_at_ms: diagnostics.distraction_injected_at_ms ?? null,
    distraction_observed_at_ms: diagnostics.distraction_observed_at_ms ?? null,
    target_recovered_at_ms: diagnostics.target_recovered_at_ms ?? null,
    crop_requests: vlmCropRequests,
  }, null, 2) + '\n');
  console.log(JSON.stringify(report));
  rmSync(temp, { recursive: true, force: true });
}
process.exit(report.status === 'PASS' ? 0 : 1);

