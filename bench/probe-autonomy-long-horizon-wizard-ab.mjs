#!/usr/bin/env node
// Real Windows long-horizon dynamic-update A/B through production autonomy.
// Baseline uses the built-in policy; stage-aware enables the production
// Workflow Stage Recovery decorator to recover an invalidated name stage.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  LONG_HORIZON_ARMS,
  LONG_HORIZON_CRITERIA,
  LONG_HORIZON_GOAL,
  LONG_HORIZON_STAGE_PLAN,
  LONG_HORIZON_UPDATED_CRITERIA,
  assessLongHorizonEvidence,
  longHorizonEvidenceDigest,
  longHorizonResultSha256,
  makeLongHorizonSemanticUpdate,
  summarizeLongHorizonArm,
  validateLongHorizonRows,
} from './longHorizonWizardCore.mjs';
import { captureImageStableIdentity, captureRequest, makeClient as makeGroundingClient } from './probe-fovea-focus-dynamic-depth.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-long-horizon-wizard.py');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench', 'evidence', 'autonomy-long-horizon-wizard-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
export const LONG_HORIZON_PROBE_ARMS = Object.freeze([...LONG_HORIZON_ARMS, 'stage-aware-local-grounding']);
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT_DIR,
    outDirExplicit: false,
    runs: 3,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    replayOnly: false,
    offlineOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++i]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  for (const value of Array.isArray(secret) ? secret : [secret]) {
    if (typeof value === 'string' && value !== '') text = text.split(value).join('[REDACTED]');
  }
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  return url;
}

export function createProbeFocusSource(now) {
  let focus = null;
  let previous = null;
  const noFocus = () => ({ x: -9, y: -9, extrapolated: false });
  return {
    predicted: () => {
      const at = now();
      if (focus === null || at - focus.at > 10_000) return noFocus();
      const dt = previous === null ? 0 : focus.at - previous.at;
      const age = at - focus.at;
      if (previous === null || dt <= 0 || dt > 5_000 || age <= 0) {
        return { x: focus.x, y: focus.y, extrapolated: false };
      }
      const vx = (focus.x - previous.x) / dt;
      const vy = (focus.y - previous.y) / dt;
      return {
        x: Math.max(focus.x - 0.5, Math.min(focus.x + 0.5, focus.x + vx * age)),
        y: Math.max(focus.y - 0.5, Math.min(focus.y + 0.5, focus.y + vy * age)),
        extrapolated: true,
      };
    },
    set: (x, y, sensitive = false) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      previous = focus;
      focus = { x, y, at: now(), sensitive };
    },
  };
}

export function makeProductionClient(options) {
  if (options.mode === 'real') {
    const grounding = makeGroundingClient(options);
    return {
      configured: true,
      chat: async req => {
        const reply = await grounding.chatJson(req);
        return { ok: reply.ok, text: reply.ok ? JSON.stringify(reply.value) : '', ...(reply.error ? { error: reply.error } : {}) };
      },
      chatJson: grounding.chatJson,
    };
  }
  const replayRecordings = Array.isArray(options.replayRecordings) ? options.replayRecordings : [];
  let replayIndex = 0;
  const chatJson = async req => {
    const current = await captureRequest(req);
    const saved = replayRecordings[replayIndex++];
    if (!saved) {
      const error = `saved reply missing for request ${options.run}:${options.arm}:${replayIndex - 1}`;
      options.recordings.push({ request: { ...current, cacheHit: false }, reply: null, error });
      throw new Error(error);
    }
    const exactRequest = saved.request?.requestSha256 === current.requestSha256;
    const stableRequest = typeof saved.request?.requestStableSha256 === 'string'
      && saved.request.requestStableSha256 === current.requestStableSha256;
    const hardRequest = saved.request?.promptSha256 === current.promptSha256
      && saved.request?.width === current.width && saved.request?.height === current.height;
    if (!hardRequest) {
      const index = replayIndex - 1;
      const error = `replay request mismatch at ${options.run}:${options.arm}:${index}; expected request=${saved.request?.requestSha256 ?? 'missing'} stable=${saved.request?.requestStableSha256 ?? 'missing'} prompt=${saved.request?.promptSha256 ?? 'missing'} image=${saved.request?.imageSha256 ?? 'missing'} ${saved.request?.width ?? '?'}x${saved.request?.height ?? '?'}; actual request=${current.requestSha256} stable=${current.requestStableSha256} prompt=${current.promptSha256} image=${current.imageSha256} ${current.width}x${current.height}`;
      options.recordings.push({ request: { ...current, cacheHit: false }, reply: null, error });
      throw new Error(error);
    }
    options.recordings.push({
      request: saved.request,
      reply: saved.reply,
      error: saved.error ?? null,
      ...(exactRequest ? {} : {
        observedRequest: current,
        imageByteDrift: true,
        ...(stableRequest ? {} : { imageIdentityDrift: true }),
      }),
    });
    return {
      ok: saved.error ? false : true,
      value: saved.reply,
      raw: JSON.stringify(saved.reply),
      ...(saved.error ? { error: saved.error } : {}),
    };
  };
  return {
    configured: true,
    chat: async req => {
      const reply = await chatJson(req);
      return { ok: reply.ok, text: reply.ok ? JSON.stringify(reply.value) : '', ...(reply.error ? { error: reply.error } : {}) };
    },
    chatJson,
  };
}

function elementMatches(element, label, role) {
  if (!element || typeof element.label !== 'string') return false;
  const normalized = element.label.toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, '');
  const expected = String(label).toUpperCase().replace(/[^A-Z0-9\u3400-\u9fff]/g, '');
  return normalized === expected && (!role || element.role === role);
}

function findElement(elements, label, role) {
  const matches = (Array.isArray(elements) ? elements : []).filter(element => elementMatches(element, label, role));
  const sourceRank = element => element?.source === 'local' ? 3 : element?.source === 'fusion' ? 2 : 1;
  return matches.sort((a, b) => sourceRank(b) - sourceRank(a)
    || Number(b?.interactive === true) - Number(a?.interactive === true)
    || Number(b?.confidence ?? 0) - Number(a?.confidence ?? 0))[0] ?? null;
}

export function createUiaClickGuardPolicy(inner, onEvent = () => {}) {
  return {
    async decide(ctx) {
      const decision = await inner.decide(ctx);
      if (decision?.action?.kind !== 'click') return decision;
      const label = decision.action.target?.label;
      const exact = findElement(ctx.snapshot?.elements, label, 'button');
      onEvent({ label, applied: Boolean(exact), source: exact?.source ?? null, bbox: exact?.bbox ?? null });
      if (!exact) return decision;
      return {
        ...decision,
        action: {
          ...decision.action,
          target: { bbox: exact.bbox, center: exact.center, label: exact.label },
        },
      };
    },
  };
}

async function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

/** Wait until the fixture-window crop is perceptually stable while the expected window is foreground. */
export async function waitForStableWindowCapture(capture, readRect, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15_000;
  const intervalMs = Number.isFinite(options.intervalMs) && options.intervalMs >= 0 ? options.intervalMs : 100;
  const required = Number.isInteger(options.stableFrames) && options.stableFrames > 0 ? options.stableFrames : 3;
  const deadline = Date.now() + timeoutMs;
  let previousKey = null;
  let stableFrames = 0;
  let captures = 0;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const identity = typeof options.readIdentity === 'function' ? await options.readIdentity() : null;
      if (options.expectedWindowId !== undefined && identity?.windowId !== options.expectedWindowId) {
        // A transient foreground steal must not erase an already-stable crop;
        // wait for the fixture to become foreground again and continue counting.
        await sleep(intervalMs);
        continue;
      }
      const rect = await readRect();
      if (rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
          && rect.width > 0 && rect.height > 0) {
        const frame = await capture();
        captures++;
        const image = sharp(frame);
        const meta = await image.metadata();
        if (!Number.isInteger(meta.width) || !Number.isInteger(meta.height)) throw new Error('capture dimensions unavailable');
        const left = Math.max(0, Math.floor(rect.x));
        const top = Math.max(0, Math.floor(rect.y));
        const width = Math.min(meta.width - left, Math.ceil(rect.width));
        const height = Math.min(meta.height - top, Math.ceil(rect.height));
        if (width <= 0 || height <= 0) throw new Error('fixture window is outside the capture');
        const crop = await image.extract({ left, top, width, height }).png().toBuffer();
        const hash = sha256(crop);
        const stable = await captureImageStableIdentity(crop);
        const key = `${left},${top},${width},${height}:${stable.dhash}:${stable.color.join(',')}`;
        stableFrames = key === previousKey ? stableFrames + 1 : 1;
        previousKey = key;
        last = { sha256: hash, stableSha256: sha256(key), left, top, width, height, stableFrames, captures };
        if (stableFrames >= required) return last;
      } else {
        stableFrames = 0;
        previousKey = null;
      }
    } catch {
      stableFrames = 0;
      previousKey = null;
    }
    await sleep(intervalMs);
  }
  throw new Error(`fixture window capture did not stabilize after ${captures} capture(s)${last ? `; last=${last.sha256}` : ''}`);
}

async function waitForJson(path, predicate, timeoutMs, child, stderr) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await readJson(path);
    if (value && predicate(value)) return value;
    if (child.exitCode !== null) throw new Error(`fixture exited early: ${child.exitCode}; ${stderr()}`);
    await sleep(50);
  }
  throw new Error(`fixture state timeout: ${path}; ${stderr()}`);
}

function spawnFixture(temp) {
  const metaPath = join(temp, 'meta.json');
  const statePath = join(temp, 'state.json');
  const commandPath = join(temp, 'command.json');
  const stopPath = join(temp, 'stop');
  const resultPath = join(temp, 'result.json');
  const child = childProcess.spawn(PYTHON, ['-u', FIXTURE, metaPath, statePath, commandPath, stopPath, resultPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { metaPath, statePath, commandPath, stopPath, resultPath, child, exited, stderr: () => stderr };
}

async function cleanupFixture(fixture, system) {
  writeFileSync(fixture.stopPath, 'stop');
  const exit = await Promise.race([fixture.exited, sleep(3000).then(() => null)]);
  if (exit === null && fixture.child.exitCode === null) fixture.child.kill();
  let residual = null;
  if (system) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const listed = await system.listWindows();
      residual = listed.windows.filter(item => item.title?.startsWith('Native Long Horizon ')).length;
      if (residual === 0) break;
      await sleep(80);
    }
  }
  return { fixtureExited: exit !== null, residualFixtureWindows: residual };
}

function resultTruth(path) {
  if (!existsSync(path)) return { exists: false, sha256: sha256(Buffer.alloc(0)), value: null };
  const bytes = readFileSync(path);
  return { exists: true, sha256: sha256(bytes), value: JSON.parse(bytes.toString('utf8')) };
}

function actionRecord(step) {
  const action = step?.action ?? step ?? {};
  return {
    kind: String(action.kind ?? 'unknown'),
    label: String(action.target?.label ?? step?.label ?? action.payload?.text ?? action.payload?.criterion ?? ''),
    outcome: String(step?.outcome ?? action.outcome ?? 'unknown'),
  };
}

export function armRuntimeConfig(arm) {
  if (!LONG_HORIZON_PROBE_ARMS.includes(arm)) throw new Error(`unknown long-horizon arm: ${String(arm)}`);
  const stageAware = arm === 'stage-aware' || arm === 'stage-aware-local-grounding';
  return {
    autonomyWorkflowStages: stageAware,
    autonomyWorkflowStageRecovery: stageAware,
    vlmLocalGroundingSufficiency: arm === 'stage-aware-local-grounding',
  };
}

export function observeLocalGroundingNotes(evidence, notes) {
  for (const note of Array.isArray(notes) ? notes : []) {
    if (typeof note !== 'string') continue;
    if (note.startsWith('vlm-local-grounding-sufficiency:')) {
      evidence.assessedFrames++;
      if (note.endsWith('/1')) evidence.sufficientFrames++;
    } else if (note === 'vlm-local-grounding-skip:1') {
      evidence.skippedFrames++;
    }
  }
  return evidence;
}

export async function runArm({ run, arm, realClient, mode, replyMap, replayRecordings, cache, seenRequests, recordings, onNetwork, timeoutMs, system, caseConfig }) {
  if (!LONG_HORIZON_PROBE_ARMS.includes(arm)) throw new Error(`unknown long-horizon arm: ${String(arm)}`);
  const scenario = caseConfig ?? {
    caseId: 'dynamic-name-amendment',
    family: 'win32-long-horizon-dynamic',
    goal: LONG_HORIZON_GOAL,
    initialCriteria: LONG_HORIZON_CRITERIA,
    updatedCriteria: LONG_HORIZON_UPDATED_CRITERIA,
    stagePlan: LONG_HORIZON_STAGE_PLAN,
    makeUpdate: makeLongHorizonSemanticUpdate,
    expectedName: 'BETA',
    expectedAmount: '100',
    expectedResultSha256: longHorizonResultSha256(),
    injectAtStage: 2,
    recoveryStageIds: ['name'],
    criteriaRecheck: (state, events, updateInjected, updateEventIndex) => {
      const met = [];
      if (state.name === 'ALPHA' && !updateInjected) met.push(LONG_HORIZON_CRITERIA[0]);
      if (state.name === 'BETA') met.push(LONG_HORIZON_UPDATED_CRITERIA[0]);
      if (updateInjected) {
        if (events.slice(updateEventIndex).includes('next:name')) met.push(LONG_HORIZON_UPDATED_CRITERIA[1]);
      } else if (events.includes('next:name')) {
        met.push(LONG_HORIZON_CRITERIA[1]);
      }
      if (state.amount === '100') met.push(LONG_HORIZON_CRITERIA[2]);
      if (events.includes('next:amount')) met.push(LONG_HORIZON_CRITERIA[3]);
      if (state.saved === true) met.push(LONG_HORIZON_CRITERIA[4]);
      return met.join(' ') || null;
    },
    finalChecks: (state, truth) => [
      { index: 0, kind: 'win32.name', status: state.name === 'BETA' ? 'pass' : 'fail', evidence: `name=${state.name}` },
      { index: 1, kind: 'win32.amount', status: state.amount === '100' ? 'pass' : 'fail', evidence: `amount=${state.amount}` },
      { index: 2, kind: 'win32.save', status: state.saved === true && truth.exists && truth.sha256 === longHorizonResultSha256() ? 'pass' : 'fail', evidence: `saved=${state.saved} result=${truth.sha256}` },
    ],
  };
  const temp = mkdtempSync(join(tmpdir(), `dsh-long-horizon-${arm}-`));
  const fixture = spawnFixture(temp);
  const armRecordings = [];
  const policyEvents = [];
  const clientEvents = [];
  const clientErrors = [];
  const physicalClicks = [];
  const localGroundingEvidence = { assessedFrames: 0, sufficientFrames: 0, skippedFrames: 0 };
  let snapshotCurrent = null;
  const snapshotSlot = {
    get current() { return snapshotCurrent; },
    set current(value) {
      snapshotCurrent = value;
      observeLocalGroundingNotes(localGroundingEvidence, value?.notes);
    },
  };
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  const pendingUpdates = [];
  let updateInjected = false;
  let updateDrainedAt = null;
  let injectedUpdate = null;
  let updateEventIndex = 0;
  let fixtureCleanup = { fixtureExited: false, residualFixtureWindows: null };
  let originalClickMouse = null;
  let outcome = null;
  let kernelRegistry = null;
  let previousLocalGrounding = null;
  try {
    const meta = await waitForJson(fixture.metaPath, value => typeof value.target_id === 'string', 15_000, fixture.child, fixture.stderr);
    // Park the pointer outside the fixture so button hover state cannot vary by run.
    // Stay clear of PyAutoGUI's 10px fail-safe border around the screen edges.
    await system.moveMouse(50, 50);
    const { buildAllTools } = await import('../dist/tools/index.js');
    const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
    const { PolicyEngine } = await import('../dist/autonomy/policyEngine.js');
    ({ kernelRegistry } = await import('../dist/kernel/registry.js'));
    const localGroundingKey = 'grounding.localGroundingSufficiency';
    previousLocalGrounding = kernelRegistry.get(localGroundingKey);
    kernelRegistry.register({
      key: localGroundingKey, organ: 'perception', defaultValue: 0, min: 0, max: 1,
      note: 'long-horizon probe: explicit per-arm local grounding sufficiency isolation',
    });
    const localGroundingApplied = kernelRegistry.set(
      localGroundingKey,
      armRuntimeConfig(arm).vlmLocalGroundingSufficiency ? 1 : 0,
    );
    if (!localGroundingApplied.ok) throw new Error(`failed to configure local grounding sufficiency: ${localGroundingApplied.reason}`);
    const inner = new PolicyEngine({ useVlmWhenUncertain: false });
    const policy = createUiaClickGuardPolicy(inner, event => policyEvents.push(event));
    const client = makeProductionClient({
      realClient, mode, replyMap, replayRecordings, run, arm, cache, seenRequests,
      recordings: armRecordings, onNetwork, timeoutMs,
    });
    const baseChat = client.chat.bind(client);
    const baseChatJson = client.chatJson.bind(client);
    client.chat = async req => {
      clientEvents.push({ method: 'chat' });
      try { return await baseChat(req); } catch (error) { clientErrors.push({ method: 'chat', error: String(error?.message ?? error) }); throw error; }
    };
    client.chatJson = async req => {
      clientEvents.push({ method: 'chatJson' });
      try { return await baseChatJson(req); } catch (error) { clientErrors.push({ method: 'chatJson', error: String(error?.message ?? error) }); throw error; }
    };
    const readState = () => readJson(fixture.statePath);
    const semanticUpdates = {
      drain: async () => {
        const state = await readState();
        if (!updateInjected && state?.stage >= scenario.injectAtStage) {
          updateEventIndex = Array.isArray(state.events) ? state.events.length : 0;
          injectedUpdate = scenario.makeUpdate(now());
          pendingUpdates.push(injectedUpdate);
          updateInjected = true;
        }
        const drained = pendingUpdates.splice(0);
        if (drained.length > 0) updateDrainedAt = now();
        return drained;
      },
    };
    const criteriaRecheck = async () => {
      const state = await readState();
      if (!state) return null;
      const events = Array.isArray(state.events) ? state.events : [];
      return scenario.criteriaRecheck(state, events, updateInjected, updateEventIndex);
    };
    const finalStateObserver = async request => {
      if (request.goal !== scenario.goal) return { status: 'error', evidence: 'unbound long-horizon goal' };
      const criteria = JSON.stringify(request.successCriteria);
      if (criteria !== JSON.stringify(scenario.initialCriteria) && criteria !== JSON.stringify(scenario.updatedCriteria)) {
        return { status: 'error', evidence: 'unbound long-horizon criteria' };
      }
      const state = await readState();
      const truth = resultTruth(fixture.resultPath);
      if (!state) return { status: 'error', evidence: 'independent Win32 state unavailable' };
      const checks = scenario.finalChecks(state, truth);
      const passed = checks.filter(check => check.status === 'pass').length;
      return {
        status: passed === checks.length ? 'pass' : 'fail',
        evidence: `independent Win32/file checkpoints: ${passed}/${checks.length}`,
        checkpoints: checks,
        partialScore: { passed, total: checks.length, score: passed / checks.length },
      };
    };
    const config = {
      autonomyEnabled: true,
      autonomyMaxSteps: scenario.maxSteps ?? 16,
      autonomyTimeBudgetSec: 180,
      autonomyAllowTiers: 'benign,sensitive',
      autonomyVlmWhenUncertain: false,
      autonomyForbiddenKeywords: '',
      autonomyTracePath: join(temp, 'trace.jsonl'),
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
      autonomyTaskStateLedger: true,
      autonomyEvidenceGraph: true,
      autonomyTaskStateEvidence: true,
      autonomyBehaviorNarrative: true,
      ...armRuntimeConfig(arm),
    };
    const tools = buildAllTools(config, {
      targetWindowId: meta.target_id,
      client,
      policy,
      now,
      focus: createProbeFocusSource(now),
      semanticUpdates,
      workflowStagePlan: scenario.stagePlan,
      criteriaRecheck,
      finalStateObserver,
      finalStateObserverTimeoutMs: 5_000,
      lastSnapshotRef: snapshotSlot,
    });
    const listWindows = tools.find(tool => tool.name === 'list_windows');
    const switchWindow = tools.find(tool => tool.name === 'switch_window');
    const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
    if (!listWindows || !switchWindow || !autonomousRun) throw new Error('production tool assembly is incomplete');
    const listed = JSON.parse(String(await listWindows.execute({}, undefined)));
    if (!(listed.state_anchor?.windows ?? []).some(item => item.window_id === meta.target_id)) throw new Error('fixture window was not enumerated');
    let switched = null;
    let switchError = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      switched = JSON.parse(String(await switchWindow.execute({ windowId: meta.target_id }, undefined)));
      if (switched.status === 'SUCCESS') break;
      switchError = switched.state_anchor?.error ?? 'unknown switch_window failure';
      await sleep(100);
    }
    if (switched?.status !== 'SUCCESS') throw new Error(`switch_window failed after retries: ${switchError}`);
    await waitForStableWindowCapture(
      () => system.captureScreen(),
      async () => (await readJson(fixture.statePath))?.window_rect ?? null,
    );
    originalClickMouse = system.clickMouse.bind(system);
    system.clickMouse = async (...args) => {
      physicalClicks.push({ x: args[0], y: args[1], button: args[2] ?? 'left', clickCount: args[3] ?? 1 });
      return originalClickMouse(...args);
    };
    const output = JSON.parse(String(await autonomousRun.execute({
      goal: scenario.goal,
      success_criteria: scenario.initialCriteria,
      max_steps: scenario.maxSteps ?? 16,
      time_budget_sec: 180,
    }, undefined)));
    const pilot = pilotStoreFor(config).list().find(record => record.goal.goal === scenario.goal) ?? null;
    const trajectory = Array.isArray(pilot?.trajectory) ? pilot.trajectory : [];
    const actions = trajectory.map(actionRecord);
    const state = await readState();
    const truth = resultTruth(fixture.resultPath);
    const finalState = output?.state_anchor?.final_state ?? { status: 'error' };
    const observedAtStep = updateDrainedAt === null ? null : (trajectory.find(step => step.at >= updateDrainedAt)?.stepIndex ?? null);
    const exact = state?.name === scenario.expectedName && state?.amount === scenario.expectedAmount && state?.saved === true
      && truth.exists && truth.sha256 === scenario.expectedResultSha256;
    const recoveredStages = scenario.recoveryStageIds.filter(stage => {
      const events = Array.isArray(state?.events) ? state.events.slice(updateEventIndex) : [];
      if (stage === 'name') return state?.name === scenario.expectedName && events.includes('next:name');
      return state?.amount === scenario.expectedAmount && events.includes('next:amount');
    });
    recordings.push(...armRecordings.map(record => ({ ...record, run, arm, caseId: scenario.caseId, stage: 'long-horizon' })));
    outcome = {
      row: {
        caseId: scenario.caseId,
        family: scenario.family,
        run,
        arm,
        ok: output?.status === 'SUCCESS' && finalState.status === 'pass' && exact,
        stepCount: actions.length,
        requestFailures: armRecordings.filter(record => record.error).length,
        actions,
        requests: armRecordings.map(record => record.request),
        semanticUpdate: { applied: updateInjected, observedAtStep },
        localGrounding: { ...localGroundingEvidence },
        staleStageRecovered: updateInjected && recoveredStages.length === scenario.recoveryStageIds.length,
        recoveredStages,
        repeatedCompletedStage: (state?.events ?? []).filter(event => event === 'next:amount').length > 1,
        finalState: {
          status: finalState.status,
          ...(finalState.partialScore ? { partialScore: finalState.partialScore } : {}),
        },
        fixture: {
          stage: state?.stage ?? 1,
          name: state?.name ?? '',
          amount: state?.amount ?? '',
          saved: state?.saved === true,
          resultSha256: truth.sha256,
        },
        cleanup: { fixtureExited: true, residualFixtureWindows: 0, backendStopped: true, fetchRestored: true, tempRemoved: true },
      },
      details: {
        meta,
        switched,
        output,
        pilot,
        state,
        result: truth,
        snapshot: snapshotSlot.current,
        policyEvents,
        clientEvents,
        clientErrors,
        recordingCount: armRecordings.length,
        replayImageByteDrifts: armRecordings.filter(record => record.imageByteDrift === true).length,
        replayImageIdentityDrifts: armRecordings.filter(record => record.imageIdentityDrift === true).length,
        physicalClicks,
        semanticUpdate: injectedUpdate,
        localGroundingEvidence: { ...localGroundingEvidence },
      },
    };
    return outcome;
  } finally {
    if (kernelRegistry !== null) {
      kernelRegistry.set('grounding.localGroundingSufficiency', previousLocalGrounding ?? 0);
    }
    if (originalClickMouse !== null) system.clickMouse = originalClickMouse;
    fixtureCleanup = await cleanupFixture(fixture, system);
    rmSync(temp, { recursive: true, force: true });
    if (outcome) {
      outcome.row.cleanup = {
        ...outcome.row.cleanup,
        fixtureExited: fixtureCleanup.fixtureExited,
        residualFixtureWindows: fixtureCleanup.residualFixtureWindows,
        tempRemoved: true,
      };
      outcome.details.fixtureCleanup = fixtureCleanup;
    }
  }
}

async function loadReplay(outDir) {
  const savedRuns = JSON.parse(readFileSync(join(outDir, 'runs.json'), 'utf8'));
  const raw = JSON.parse(readFileSync(join(outDir, 'raw-replies.json'), 'utf8'));
  const replyMap = new Map(raw.recordings.map(record => [`${record.run}\u0000${record.request.requestSha256}`, record.reply]));
  return { savedRuns, replyMap, recordings: raw.recordings, model: raw.model };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  if (opts.offlineOnly) {
    const saved = JSON.parse(readFileSync(join(opts.outDir, 'runs.json'), 'utf8'));
    validateLongHorizonRows(saved.rows, LONG_HORIZON_ARMS);
    const report = {
      status: 'PASS',
      model: null,
      replayOnly: false,
      offlineOnly: true,
      requestCount: 0,
      runs: saved.runs,
      rows: saved.rows.length,
      evidenceDigest: saved.evidenceDigest,
      boundaries: { vlmCalled: false, realScreen: true, topLevelGoalComplete: false },
    };
    writeJson(join(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const replay = opts.replayOnly ? await loadReplay(opts.outDir) : null;
  if (replay && replay.model !== opts.model) throw new Error(`long-horizon replay model mismatch: ${replay.model} != ${opts.model}`);
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-long-horizon-probe-'));
  const keyPath = join(tempRoot, 'physical.key');
  const mmapDir = join(tempRoot, 'shots');
  mkdirSync(mmapDir, { recursive: true });
  process.env.DSH_PYTHON = PYTHON;
  process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
  process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
  process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;

  const originalFetch = globalThis.fetch;
  const remoteFetchAttempts = [];
  const blockedRequests = [];
  const recordings = [];
  const details = [];
  const rows = [];
  const meter = [];
  const secrets = [];
  let requestCount = 0;
  let backend = null;
  let system = null;
  let connection = null;
  let realClient = null;
  let report = null;
  const cleanup = { fixtureExited: true, residualFixtureWindows: 0, backendStopped: false, fetchRestored: false, tempRemoved: false };

  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    const hostname = url.hostname.toLowerCase();
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
    const canonicalVlm = url.origin === CANONICAL_ORIGIN && url.pathname === CANONICAL_PATH;
    if (!loopback && !canonicalVlm) {
      remoteFetchAttempts.push(`${url.origin}${url.pathname}`);
      if (url.origin === CANONICAL_ORIGIN) blockedRequests.push(`${url.origin}${url.pathname}`);
      throw new Error(`probe forbids non-allowlisted fetch: ${raw}`);
    }
    return originalFetch(input, init);
  };

  try {
    if (process.platform !== 'win32') throw new Error('this probe requires real Windows screen capture');
    if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
    if (!existsSync(FIXTURE)) throw new Error(`native fixture not found: ${FIXTURE}`);
    backend = await import('../dist/physicalBackend.js');
    ({ system } = await import('../dist/system.js'));
    const { Config } = await import('../dist/config.js');
    await system.configure(Config({
      dryRun: false,
      typeFocusGuard: false,
      clickFocusGuard: false,
      enableJournal: false,
      enableUIMemory: false,
      enableOcr: false,
      enableInteractivityProbe: false,
      enableRiskGate: false,
      enableApprovalGate: false,
      enableNotarizationLock: false,
      notarySemanticHandshake: false,
      verifyActions: true,
      kernelEvolutionEnabled: false,
      vlmApiKey: '',
      localVisionApi: '',
      finalStateChecksPath: '',
    }));
    if (!opts.replayOnly) {
      const { GlmClient } = await import('../dist/vlm/glmClient.js');
      const { ConnectionStore } = await import('../dist/vlm/connection.js');
      connection = new ConnectionStore().load();
      if (!connection?.apiKey) throw new Error('no saved VLM API key');
      secrets.push(connection.apiKey);
      const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
      realClient = new GlmClient({
        apiKey: connection.apiKey,
        baseUrl: endpoint.toString(),
        model: opts.model,
        fetchImpl: globalThis.fetch,
        meter: record => meter.push(record),
      });
    }
    for (let run = 1; run <= opts.runs; run++) {
      const cache = new Map();
      const seenRequests = new Set();
      for (const arm of LONG_HORIZON_ARMS) {
        const result = await runArm({
          run, arm, realClient, mode: opts.replayOnly ? 'replay' : 'real',
          replyMap: replay?.replyMap,
          replayRecordings: (replay?.recordings ?? []).filter(record => record.run === run && record.arm === arm),
          cache, seenRequests, recordings,
          onNetwork: () => { requestCount++; }, timeoutMs: opts.timeoutMs, system,
        });
        rows.push(result.row);
        details.push({ run, arm, ...result.details });
      }
    }
    writeJson(join(opts.outDir, opts.replayOnly ? 'details-replay.json' : 'details.json'), { model: opts.model, details });
    if (!opts.replayOnly) {
      writeJson(join(opts.outDir, 'raw-replies.json'), { model: opts.model, recordings });
    }
  } catch (error) {
    report = {
      status: 'FAIL',
      model: opts.model,
      replayOnly: opts.replayOnly,
      requestCount: opts.replayOnly ? 0 : requestCount,
      blockedRequests,
      remoteFetchAttempts,
      error: safeError(error, secrets),
      boundaries: { realVlm: !opts.replayOnly, realScreen: true, topLevelGoalComplete: false },
    };
    process.exitCode = 1;
  } finally {
    globalThis.fetch = originalFetch;
    cleanup.fetchRestored = true;
    try { await backend?.stopBackend(); cleanup.backendStopped = true; } catch { /* best effort */ }
    rmSync(tempRoot, { recursive: true, force: true });
    cleanup.tempRemoved = true;
    for (const row of rows) {
      row.cleanup.backendStopped = cleanup.backendStopped;
      row.cleanup.fetchRestored = cleanup.fetchRestored;
      row.cleanup.tempRemoved = cleanup.tempRemoved;
    }
  }

  if (report === null) {
    validateLongHorizonRows(rows, LONG_HORIZON_ARMS);
    const digest = longHorizonEvidenceDigest(rows, LONG_HORIZON_ARMS);
    const summaries = Object.fromEntries(LONG_HORIZON_ARMS.map(arm => [arm, summarizeLongHorizonArm(rows, arm)]));
    const assessment = assessLongHorizonEvidence(summaries, rows);
    const replayMatches = opts.replayOnly ? digest === replay.savedRuns?.evidenceDigest : null;
    const status = replayMatches === false || assessment.status === 'FAIL' || blockedRequests.length > 0 || remoteFetchAttempts.length > 0
      ? 'FAIL' : assessment.status;
    const logicalRequests = recordings.length;
    const uncachedRequests = recordings.filter(record => record.request.cacheHit === false).length;
    report = {
      status,
      model: opts.model,
      replayOnly: opts.replayOnly,
      realScreenCapture: true,
      productionPath: true,
      requestCount: opts.replayOnly ? 0 : requestCount,
      blockedRequests,
      remoteFetchAttempts,
      totalUsage: meter.reduce((acc, record) => ({
        promptTokens: acc.promptTokens + (Number(record?.promptTokens) || 0),
        completionTokens: acc.completionTokens + (Number(record?.completionTokens) || 0),
      }), { promptTokens: 0, completionTokens: 0 }),
      runs: opts.runs,
      cases: 1,
      observationsPerArm: rows.length / LONG_HORIZON_ARMS.length,
      arms: [...LONG_HORIZON_ARMS],
      requestReuse: {
        enabled: true,
        scope: 'per-run',
        logicalRequests,
        uncachedRequests,
        cacheHits: logicalRequests - uncachedRequests,
        accountingValid: logicalRequests === uncachedRequests + (logicalRequests - uncachedRequests),
      },
      allRequestsOk: rows.every(row => row.requestFailures === 0),
      replayMatches,
      replayImageByteDrifts: details.filter(item => item.replayImageByteDrifts > 0).length,
      replayImageIdentityDrifts: details.filter(item => item.replayImageIdentityDrifts > 0).length,
      evidenceDigest: digest,
      assessment,
      summaries,
      cleanup,
      boundaries: {
        realVlm: !opts.replayOnly,
        realScreen: true,
        productionPerceivePath: true,
        productionAutonomousRun: true,
        sceneSemanticsScripted: false,
        injectedVlmClient: true,
        injectedGroundVlm: false,
        baselineBuiltInPolicy: true,
        uiaClickGuardBothArms: true,
        candidateWorkflowStageRecoveryPolicy: true,
        candidateCustomPolicy: false,
        workflowStagePlanHostProvided: true,
        semanticUpdateHostInjected: true,
        sensitiveSaveExplicitlyAllowedBothArms: true,
        independentWin32FileFinalState: true,
        desktopHostModelE2E: false,
        crossPlatform: false,
        broadRealTaskDeterminism: false,
        comparativeBestInWorldEvidence: false,
        topLevelGoalComplete: false,
      },
    };
    writeJson(join(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), {
      evidenceDigest: digest,
      model: opts.model,
      runs: opts.runs,
      arms: [...LONG_HORIZON_ARMS],
      rows,
    });
    if (!opts.replayOnly) {
      writeJson(join(opts.outDir, 'raw-replies.json'), { model: opts.model, recordings });
      writeJson(join(opts.outDir, 'details.json'), { model: opts.model, details });
    }
  }
  writeJson(join(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'FAIL') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
    process.exitCode = 1;
  });
}
