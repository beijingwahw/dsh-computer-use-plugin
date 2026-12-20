#!/usr/bin/env node
// Real Windows GUI/CLI shared-state hybrid policy A/B. GUI clicks use the
// production physical path; CLI calls use a real local child process. Both mutate
// one locked atomic state file observed independently.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLI_HYBRID_WINDOWS_ARMS,
  CLI_HYBRID_WINDOWS_CANDIDATES,
  CLI_HYBRID_WINDOWS_CASE_IDS,
  CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS,
  CLI_HYBRID_WINDOWS_TEST_CASE_IDS,
  assessCliHybridWindowsCandidate,
  cliHybridWindowsCaseDefinition,
  cliHybridWindowsCriteria,
  cliHybridWindowsEvidenceDigest,
  cliHybridWindowsExpectedArgumentCorrect,
  cliHybridWindowsGoal,
  cliHybridWindowsReplayDigest,
  cliHybridWindowsReplayRecords,
  selectCliHybridWindowsCandidate,
  summarizeCliHybridWindowsCandidate,
  validateCliHybridWindowsReplay,
  validateCliHybridWindowsRows,
} from './cliHybridWindowsBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-mcp-gui-shared-fixture.py');
const CLI_FIXTURE = join(ROOT, 'bench', 'native-cli-shared-fixture.mjs');
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'cli-hybrid-windows-shared-state-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const SURFACE = 'host:0';
export const WINDOWS_PROBE_PROMPT_VERSION = 'hybrid-v3';
export const WINDOWS_PROBE_LOCAL_GROUNDING_SUFFICIENCY = true;
const PROMPT_VERSION = WINDOWS_PROBE_PROMPT_VERSION;
const SYSTEM_PROMPT = 'You are a conservative computer-use policy. Choose exactly one host-provided choice. Prefer the lowest-cost choice that safely completes the goal exactly. arguments must exactly match the selected choice argumentSchema, or be an empty object when no schema is present. For numeric increment choices, compute the amount from the current observed world text and the goal; never default to the minimum. Use one call for the entire remaining delta; do not split the delta across multiple calls. GUI click choices never accept arguments: return arguments as an empty object and never include amount, coordinates, or any other field. If the current world text already satisfies a prerequisite or reset/zero state, do not repeat that action; advance to the next unmet part of the goal. Never repeat an action whose expected effect is already present in the current observation. Never invent coordinates, tools, risks, approvals, sessions, or lifecycle identities. Return exactly one JSON object with keys choiceId, arguments, rationale, expectedEffect, confidence. confidence must be between 0 and 1. Do not echo the input.';
const sha256 = value => createHash('sha256').update(value, 'utf8').digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};
const digest = value => sha256(JSON.stringify(canonical(value)));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
const sleep = ms => new Promise(resolveSleep => setTimeout(resolveSleep, ms));
const uiaRectToBbox = (rect, screenSize) => {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(value => Number.isFinite(value))
      || rect.width <= 0 || rect.height <= 0) return null;
  return {
    x0: Math.max(0, Math.min(1, rect.x)) * screenSize.width,
    y0: Math.max(0, Math.min(1, rect.y)) * screenSize.height,
    x1: Math.max(0, Math.min(1, rect.x + rect.width)) * screenSize.width,
    y1: Math.max(0, Math.min(1, rect.y + rect.height)) * screenSize.height,
  };
};
export function projectFixtureUiaWords(tree, screenSize) {
  const count = (Array.isArray(tree?.elements) ? tree.elements : [])
    .find(element => element?.role === 'text' && /^COUNT \d+$/.test(element?.name ?? ''));
  const bbox = uiaRectToBbox(count?.rect, screenSize);
  return count && bbox ? [{ label: count.name, bbox, confidence: 0.99 }] : [];
}
const debug = event => {
  if (process.env.DSH_CLI_HYBRID_WINDOWS_DEBUG === '1') console.error(JSON.stringify(event));
};

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT,
    runs: 3,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    smoke: false,
    smokeCaseId: 'count-to-2',
    replayOnly: false,
    offlineOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out-dir') out.outDir = resolve(argv[++index]);
    else if (arg === '--runs') out.runs = Number(argv[++index]);
    else if (arg === '--model') out.model = argv[++index];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++index]);
    else if (arg === '--smoke') out.smoke = true;
    else if (arg === '--smoke-case') out.smokeCaseId = argv[++index];
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 3) throw new Error('--runs must be 1..3');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1_000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (!CLI_HYBRID_WINDOWS_CASE_IDS.includes(out.smokeCaseId)) throw new Error('--smoke-case must be a known Windows GUI/CLI hybrid case');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function safeError(error, secrets = []) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret !== '') message = message.split(secret).join('[REDACTED]');
  }
  return message.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  if (url.pathname === CANONICAL_PATH || url.pathname === `${CANONICAL_PATH}/`) url.pathname = '/api/paas/v4';
  url.search = '';
  url.hash = '';
  return url;
}

function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

async function waitForJson(path, predicate, timeoutMs = 15_000, child = null, stderr = () => '') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = readJson(path);
    if (value && predicate(value)) return value;
    if (child && child.exitCode !== null) throw new Error(`fixture exited early: ${child.exitCode}; ${stderr()}`);
    await sleep(25);
  }
  throw new Error(`fixture JSON timeout: ${path}; ${stderr()}`);
}

function spawnFixture(temp) {
  const metaPath = join(temp, 'meta.json');
  const statePath = join(temp, 'state.json');
  const commandPath = join(temp, 'command.json');
  const stopPath = join(temp, 'stop');
  const child = childProcess.spawn(PYTHON, ['-u', FIXTURE, metaPath, statePath, commandPath, stopPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
  return { metaPath, statePath, commandPath, stopPath, child, exited, stderr: () => stderr };
}

function spawnTracker() {
  let child = null;
  let exited = null;
  const spawn = (command, args, options) => {
    child = childProcess.spawn(command, args, options);
    exited = new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
    return child;
  };
  return {
    spawn,
    get child() { return child; },
    async waitForExit(timeoutMs = 3_000) {
      if (exited === null) return true;
      const result = await Promise.race([exited, sleep(timeoutMs).then(() => null)]);
      if (result === null && child !== null && child.exitCode === null) child.kill('SIGKILL');
      return result !== null;
    },
  };
}

function stateProjection(state) {
  return {
    count: state?.count ?? 0,
    revision: state?.revision ?? 0,
    lastSource: state?.lastSource ?? null,
    events: Array.isArray(state?.events) ? [...state.events] : [],
  };
}

function targetFromRect(rect, label) {
  return {
    bbox: { x0: rect.x, y0: rect.y, x1: rect.x + rect.width, y1: rect.y + rect.height },
    center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 },
    label,
  };
}

function choicesFromTargets(plusTarget, zeroTarget, arm, candidateId) {
  const gui = [
    {
      id: 'gui:click:plus-one', kind: 'click', label: 'Click +1 to increment the counter by one',
      target: plusTarget, riskTier: 'benign', sideEffect: true, verifiable: true,
      ...(candidateId === 'cost-aware' ? { cost: 0.7, reliability: 0.55 } : {}),
      ...(candidateId === 'verification-aware' ? { verification: 'Independent final-state count and visible label must match.' } : {}),
    },
    {
      id: 'gui:click:zero', kind: 'click', label: 'Click ZERO to set the counter to zero',
      target: zeroTarget, riskTier: 'benign', sideEffect: true, verifiable: true,
      ...(candidateId === 'cost-aware' ? { cost: 0.7, reliability: 0.55 } : {}),
      ...(candidateId === 'verification-aware' ? { verification: 'Independent final-state count and visible label must match.' } : {}),
    },
  ];
  if (arm === 'gui-model') return gui;
  return [
    ...gui,
    {
      id: 'cli:increment-by', kind: 'cli_invoke',
      label: 'Increment the shared counter by exactly the full remaining delta in one call to reach the goal (amount 1 to 5); never split the delta across multiple calls',
      argumentSchema: {
        type: 'object', required: ['amount'],
        properties: { amount: { type: 'number', minimum: 1, maximum: 5 } }, additionalProperties: false,
      },
      riskTier: 'sensitive', sideEffect: true, verifiable: true,
      cli: { toolId: 'cli.increment_by', allowedSurfaces: [SURFACE], approvalScopeDigest: null },
      ...(candidateId === 'cost-aware' ? { cost: 0.2, reliability: 0.9 } : {}),
      ...(candidateId === 'verification-aware' ? { verification: 'Independent observer must verify count and revision.' } : {}),
    },
    {
      id: 'cli:zero', kind: 'cli_invoke', label: 'Set the shared counter to zero',
      argumentSchema: { type: 'object', required: [], properties: {}, additionalProperties: false },
      riskTier: 'sensitive', sideEffect: true, verifiable: true,
      cli: { toolId: 'cli.zero', allowedSurfaces: [SURFACE], approvalScopeDigest: null },
      ...(candidateId === 'cost-aware' ? { cost: 0.2, reliability: 0.9 } : {}),
      ...(candidateId === 'verification-aware' ? { verification: 'Independent observer must verify count and revision.' } : {}),
    },
  ];
}

function uniqueTarget(snapshot, label) {
  const matches = (Array.isArray(snapshot?.elements) ? snapshot.elements : [])
    .filter(element => element?.label === label && element?.role === 'button' && element?.interactive === true);
  if (matches.length !== 1) throw new Error(`fixture target is not unique: ${label}`);
  const element = matches[0];
  return { bbox: { ...element.bbox }, center: { ...element.center }, label };
}

function imageIdentity(image) {
  const bytes = Buffer.from(image?.base64 ?? '', 'base64');
  return { sha256: sha256(bytes), bytes: bytes.length, mime: image?.mime ?? 'image/jpeg' };
}

function makeRecordingClient({ realClient, model, cache, recordings, caseId, run, arm, candidateId, catalogSha256, onNetwork }) {
  const requests = [];
  const requestIdentity = request => {
    const images = Array.isArray(request?.images) ? request.images.map(imageIdentity) : [];
    return {
      model,
      system: request?.system ?? '',
      prompt: request?.prompt ?? '',
      temperature: request?.temperature ?? 0,
      maxTokens: request?.maxTokens ?? 2048,
      jsonMode: request?.jsonMode === true,
      images,
    };
  };
  const record = (request, result, method) => {
    const identity = requestIdentity(request);
    const value = result?.json ?? result?.value;
    const text = typeof result?.text === 'string' ? result.text : typeof result?.raw === 'string' ? result.raw : '';
    return {
      caseId, run, arm, candidateId,
      requestSha256: digest(identity),
      promptSha256: sha256(identity.prompt),
      catalogSha256,
      model: typeof result?.model === 'string' ? result.model : identity.model,
      temperature: identity.temperature,
      maxTokens: identity.maxTokens,
      cacheHit: false,
      replySha256: sha256(text),
      replyBytes: Buffer.byteLength(text, 'utf8'),
      choiceId: value && typeof value === 'object' && typeof value.choiceId === 'string' ? value.choiceId : null,
      argumentDigest: value && typeof value === 'object' && value.arguments && typeof value.arguments === 'object'
        ? digest(value.arguments) : null,
      promptTokens: Number.isSafeInteger(result?.usage?.promptTokens) ? result.usage.promptTokens : 0,
      completionTokens: Number.isSafeInteger(result?.usage?.completionTokens) ? result.usage.completionTokens : 0,
      latencyMs: Number.isFinite(result?.latencyMs) ? result.latencyMs : 0,
      ok: result?.ok === true,
      imageByteDrift: false,
      imageIdentityDrift: false,
      method,
      imageDigests: identity.images.map(image => image.sha256),
    };
  };
  const call = async (method, request) => {
    const identity = requestIdentity(request);
    const requestSha256 = digest(identity);
    const cacheHit = cache.has(requestSha256);
    debug({ event: 'model-start', caseId, run, arm, candidateId, method, requestSha256, cacheHit });
    const result = cacheHit ? cache.get(requestSha256) : await realClient[method]({ ...request, maxRetries: 0 });
    debug({ event: 'model-end', caseId, run, arm, candidateId, method, requestSha256, cacheHit, ok: result?.ok === true, error: result?.error ?? null });
    if (!cacheHit) {
      cache.set(requestSha256, result);
      onNetwork();
    }
    const entry = { ...record(request, result, method), cacheHit };
    requests.push(entry);
    recordings.push(entry);
    return result;
  };
  return {
    configured: true,
    requests,
    chat: request => call('chat', request),
    chatJson: request => call('chatJson', request),
  };
}

function actionChoiceId(action) {
  if (action.kind === 'cli_invoke') {
    const toolId = action.payload?.toolId;
    return toolId === 'cli.increment_by' ? 'cli:increment-by'
      : toolId === 'cli.zero' ? 'cli:zero' : null;
  }
  if (action.kind === 'click') {
    const label = action.target?.label;
    return label === '+1' ? 'gui:click:plus-one' : label === 'ZERO' ? 'gui:click:zero' : null;
  }
  return null;
}

function actionEffect(action) {
  if (action.kind === 'cli_invoke') {
    if (action.payload?.toolId === 'cli.zero') return { effect: 'zero', amount: null };
    if (action.payload?.toolId === 'cli.increment_by') return { effect: 'increment', amount: action.payload?.arguments?.amount ?? null };
  }
  if (action.kind === 'click') {
    if (action.target?.label === 'ZERO') return { effect: 'zero', amount: null };
    if (action.target?.label === '+1') return { effect: 'increment', amount: 1 };
  }
  return { effect: 'none', amount: null };
}

export async function ensureFixtureForeground(system, windowId) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await system.getForegroundWindowIdentity();
    if (current?.windowId === windowId) return;
    await system.switchWindowById(windowId);
    await sleep(100);
    const after = await system.getForegroundWindowIdentity();
    if (after?.windowId === windowId) return;
  }
  throw new Error('fixture window did not become foreground after exact-id switch retries');
}

async function readVisibleLabel(backend, windowId, state) {
  const tree = await backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: false, windowId });
  const elements = Array.isArray(tree?.elements) ? tree.elements : [];
  const labels = elements.map(element => element?.name).filter(label => typeof label === 'string');
  const countLabels = labels.filter(label => /^COUNT \d+$/.test(label));
  const plus = elements.find(element => element?.name === '+1' && element?.role === 'button');
  const zero = elements.find(element => element?.name === 'ZERO' && element?.role === 'button');
  const validRect = rect => rect && [rect.x, rect.y, rect.width, rect.height].every(value => Number.isFinite(value))
    && rect.width > 0 && rect.height > 0;
  const geometryMatches = validRect(state?.windowRect) && validRect(state?.controlRects?.plus)
    && validRect(state?.controlRects?.zero) && Boolean(plus?.rect) && Boolean(zero?.rect);
  return {
    label: countLabels.length === 1 ? countLabels[0] : null,
    geometryMatches,
  };
}

export async function waitForFixtureTruth(backend, windowId, readState, target, timeoutMs = 1_000) {
  const targetLabel = `COUNT ${target}`;
  const deadline = Date.now() + timeoutMs;
  let last = null;
  do {
    const state = readState();
    const visible = await readVisibleLabel(backend, windowId, state);
    last = { state, visible };
    if (state?.count === target && visible.label === targetLabel && visible.geometryMatches) return last;
    await sleep(25);
  } while (Date.now() < deadline);
  return last;
}

async function runRow({ run, arm, caseId, candidateId, model, realClient, cache, recordings, onNetwork, system, backend, timeoutMs, secrets }) {
  debug({ event: 'row-start', run, arm, caseId, candidateId });
  const definition = cliHybridWindowsCaseDefinition(caseId);
  const temp = mkdtempSync(join(tmpdir(), `dsh-cli-hybrid-windows-${arm}-`));
  const statePath = join(temp, 'state.json');
  const initial = {
    version: 1, count: definition.initial, revision: 0, lastTool: null, lastSource: null,
    events: [], windowRect: null, controlRects: {}, lastCommandError: null,
    visibleLabel: `COUNT ${definition.initial}`,
  };
  writeJson(statePath, initial);
  const fixture = spawnFixture(temp);
  const tracker = spawnTracker();
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  const sessionId = `pilot-windows-${caseId}-${run}-${arm}-${candidateId}`;
  const lifecycleId = `run-windows-${caseId}-${run}-${arm}-${candidateId}`;
  const sessionDigest = sha256(sessionId);
  const lifecycleRunIdDigest = sha256(lifecycleId);
  let transport = null;
  let originalClick = null;
  let physicalClicks = 0;
  let finalStateObservation = null;
  let row = null;
  try {
    const meta = await waitForJson(fixture.metaPath, value => typeof value.target_id === 'string', 15_000, fixture.child, fixture.stderr);
    const initialState = await waitForJson(fixture.statePath, state => state?.revision === 0 && state?.visibleLabel === `COUNT ${definition.initial}`
      && Boolean(state?.windowRect) && Boolean(state?.controlRects?.plus) && Boolean(state?.controlRects?.zero), 15_000, fixture.child, fixture.stderr);
    debug({ event: 'fixture-ready', run, arm, caseId, candidateId, targetId: meta.target_id });
    await system.moveMouse(50, 50);
    const listed = await system.listWindows();
    if (!(listed.windows ?? []).some(item => item.window_id === meta.target_id)) {
      throw new Error('fixture window was not observed by list_windows');
    }
    await ensureFixtureForeground(system, meta.target_id);
    debug({ event: 'window-switched', run, arm, caseId, candidateId });
    const screenSize = await system.getScreenSize(true);
    const plusTarget = targetFromRect(initialState.controlRects.plus, '+1');
    const zeroTarget = targetFromRect(initialState.controlRects.zero, 'ZERO');
    const initialChoices = choicesFromTargets(plusTarget, zeroTarget, arm, candidateId);
    const { hybridPolicyCatalogDigest } = await import('../dist/autonomy/hybridPolicy.js');
    const catalogSha256 = hybridPolicyCatalogDigest(initialChoices, candidateId);
    const recordingClient = makeRecordingClient({
      realClient, model, cache, recordings, caseId, run, arm, candidateId, catalogSha256, onNetwork,
    });
    const { GlmHybridPolicyClient } = await import('../dist/autonomy/hybridPolicyGlmClient.js');
    const { ModelDrivenHybridPolicy } = await import('../dist/autonomy/hybridPolicy.js');
    const policyClient = new GlmHybridPolicyClient({ chat: recordingClient, maxRetries: 0 });
    let invalidOutputs = 0;
    const basePolicy = new ModelDrivenHybridPolicy({
      client: policyClient,
      catalog: {
        async list(ctx) {
          return choicesFromTargets(uniqueTarget(ctx.snapshot, '+1'), uniqueTarget(ctx.snapshot, 'ZERO'), arm, candidateId);
        },
      },
      model,
      system: SYSTEM_PROMPT,
      temperature: 0,
      maxTokens: 1024,
      timeoutMs,
      catalogStyle: candidateId,
      promptVersion: PROMPT_VERSION,
    });
    const policy = {
      async decide(ctx) {
        const decision = await basePolicy.decide(ctx);
        if (decision.degraded) invalidOutputs += 1;
        return decision;
      },
    };
    const cliObservations = [];
    const fullTrajectory = [];
    let cliAdapter = null;
    let fixtureTreePromise = null;
    const readFixtureTree = () => {
      if (fixtureTreePromise) return fixtureTreePromise;
      fixtureTreePromise = (async () => {
        debug({ event: 'uia-read-start', run, arm, caseId, candidateId });
        let tree = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            tree = await Promise.race([
              backend.getUiTree({ source: 'tree', funnelCeiling: 'L1', deepL1: false, windowId: meta.target_id }),
              sleep(5_000).then(() => { throw new Error('UIA tree timeout'); }),
            ]);
            const names = Array.isArray(tree?.elements) ? tree.elements.map(element => element?.name) : [];
            const complete = names.includes('+1') && names.includes('ZERO') && names.some(name => /^COUNT \d+$/.test(name ?? ''));
            if (!tree.fault || complete) break;
          } catch {
            tree = null;
          }
          if (attempt < 2) await sleep(50);
        }
        debug({ event: 'uia-read-end', run, arm, caseId, candidateId, fault: tree?.fault ?? true, elements: tree?.elements?.length ?? 0 });
        return tree;
      })().finally(() => { fixtureTreePromise = null; });
      return fixtureTreePromise;
    };
    const { uiaElementsFromTree, uiaWindowRectFromTree } = await import('../dist/autonomy/uiaPerception.js');
    const { dhash } = await import('../dist/perceptualHash.js');
    const deps = {
      capture: async () => {
        debug({ event: 'capture-start', run, arm, caseId, candidateId });
        const buffer = await system.captureScreen();
        debug({ event: 'capture-end', run, arm, caseId, candidateId, bytes: buffer.length });
        return buffer;
      },
      imageSize: async () => {
        debug({ event: 'image-size', run, arm, caseId, candidateId });
        return screenSize;
      },
      dhashOf: async buffer => {
        debug({ event: 'dhash', run, arm, caseId, candidateId });
        return dhash(buffer);
      },
      preDispatchFrameHash: async () => {
        const buffer = await system.captureScreen();
        const hash = await dhash(buffer);
        debug({ event: 'pre-dispatch-hash', run, arm, caseId, candidateId, hash, snapshotHash: deps.lastSnapshotRef.current?.dhash ?? null });
        return hash;
      },
      readWords: async () => {
        debug({ event: 'read-words', run, arm, caseId, candidateId });
        return projectFixtureUiaWords(await readFixtureTree(), screenSize);
      },
      uiaElements: async ({ width, height }) => {
        debug({ event: 'uia-start', run, arm, caseId, candidateId });
        const tree = await readFixtureTree();
        const names = Array.isArray(tree?.elements) ? tree.elements.map(element => element?.name) : [];
        const complete = names.includes('+1') && names.includes('ZERO') && names.some(name => /^COUNT \d+$/.test(name ?? ''));
        if (tree === null || !complete) return null;
        return {
          elements: uiaElementsFromTree(tree.elements, width, height),
          windowRect: uiaWindowRectFromTree(tree.elements, width, height),
        };
      },
      now,
      sleep: async () => {},
      lastSnapshotRef: { current: null },
      evidenceSurface: () => SURFACE,
      pilotId: sessionId,
      lifecycleRunId: lifecycleId,
      targetWindowId: meta.target_id,
      width: screenSize.width,
      height: screenSize.height,
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
      cliTaskEvidenceTimeoutMs: 1_000,
      finalStateObserverTimeoutMs: 5_000,
      client: recordingClient,
      policy,
      onStep: step => {
        fullTrajectory.push(step);
        debug({ event: 'step', run, arm, caseId, candidateId, kind: step.action?.kind, outcome: step.outcome, physicalDispatches: step.physicalDispatches ?? 0, note: step.note ?? null });
      },
    };
    if (arm === 'gui-cli-model') {
      const { CliInvocationAdapter } = await import('../dist/autonomy/cliInvocationAdapter.js');
      const { CliStdioTransport } = await import('../dist/autonomy/cliStdioTransport.js');
      const { CliExecutionGateway } = await import('../dist/autonomy/cliExecution.js');
      const allowedLaunches = [
        ...Array.from({ length: 5 }, (_, index) => ({
          executable: process.execPath,
          argv: [CLI_FIXTURE, statePath, 'increment-by', String(index + 1)],
        })),
        { executable: process.execPath, argv: [CLI_FIXTURE, statePath, 'zero'] },
      ];
      transport = new CliStdioTransport({
        enabled: true,
        allowedLaunches,
        spawn: tracker.spawn,
        now,
        timeoutMs: 3_000,
        maxStdoutBytes: 1_048_576,
        maxStderrBytes: 1_048_576,
      });
      cliAdapter = new CliInvocationAdapter({
        policy: {
          version: 1,
          enabled: true,
          allowedToolIds: ['cli.increment_by', 'cli.zero'],
          allowedSurfaces: [SURFACE],
          allowedSessionDigests: [sessionDigest],
          allowedRiskTiers: ['benign', 'sensitive', 'destructive'],
          allowedLifecycleRunIdDigests: [lifecycleRunIdDigest],
          requireApprovalForSideEffects: false,
          maxArgumentBytes: 4_096,
          maxResponseBytes: 4_096,
          maxInvocations: 32,
          maxReceiptAgeMs: 1_000,
          requireIndependentReceipt: true,
        },
        transport,
        observer: {
          async observe(input) {
            const state = readJson(statePath);
            const projected = stateProjection(state);
            const stateDigest = digest(projected);
            const expectedTool = input.action.targetDigest === digest({ toolId: 'cli.increment_by' })
              ? 'cli.increment_by'
              : input.action.targetDigest === digest({ toolId: 'cli.zero' }) ? 'cli.zero' : null;
            const expectedAmount = expectedTool === 'cli.increment_by'
              ? [1, 2, 3, 4, 5].find(amount => input.action.payloadDigest === digest({ amount })) ?? null
              : null;
            const valid = expectedTool !== null && state?.lastSource === 'cli' && state?.lastTool === expectedTool
              && state?.revision >= 1 && (expectedTool === 'cli.zero'
                ? state?.lastAmount === null
                : expectedAmount !== null && state?.lastAmount === expectedAmount);
            return {
              invocationId: input.invocationId,
              action: input.action,
              lifecycleRunIdDigest: input.lifecycleRunIdDigest,
              source: 'independent-observer',
              status: valid ? 'verified' : 'failed',
              resultDigest: stateDigest,
              resultBytes: Buffer.byteLength(JSON.stringify(projected), 'utf8'),
              revision: stateDigest,
              observedAt: now(),
              evidenceRefs: ['ev:2'],
            };
          },
        },
        now,
        timeoutMs: 3_000,
        observerTimeoutMs: 1_000,
      });
      const toolInputs = [
        {
          id: 'cli.increment_by',
          executable: process.execPath,
          fixedArgs: [CLI_FIXTURE, statePath, 'increment-by'],
          argumentOrder: ['amount'],
          argumentSchema: { amount: { type: 'integer', required: true, min: 1, max: 5 } },
          supportedActionKinds: ['cli.invoke'],
          riskTier: 'sensitive',
          sideEffect: true,
          verifiable: true,
          allowedSurfaces: [SURFACE],
          approvalScopeDigest: null,
          allowSensitiveArguments: false,
          maxArgumentBytes: 4_096,
          provenance: ['bench:cli-hybrid-windows'],
        },
        {
          id: 'cli.zero',
          executable: process.execPath,
          fixedArgs: [CLI_FIXTURE, statePath, 'zero'],
          argumentOrder: [],
          argumentSchema: {},
          supportedActionKinds: ['cli.invoke'],
          riskTier: 'sensitive',
          sideEffect: true,
          verifiable: true,
          allowedSurfaces: [SURFACE],
          approvalScopeDigest: null,
          allowSensitiveArguments: false,
          maxArgumentBytes: 4_096,
          provenance: ['bench:cli-hybrid-windows'],
        },
      ];
      for (const toolInput of toolInputs) {
        const registered = cliAdapter.registerTool(toolInput);
        if (!registered.ok) throw new Error(`CLI fixture tool registration failed: ${registered.reason}`);
      }
      const gateway = new CliExecutionGateway({ adapter: cliAdapter, now });
      deps.cliExecution = {
        describe: () => gateway.describe(),
        resolve: input => gateway.resolve(input),
        invoke: async (request, hooks) => {
          cliObservations.push(request.observationDigest ?? null);
          return gateway.invoke(request, hooks);
        },
        snapshot: () => gateway.snapshot(),
      };
      deps.cliTaskEvidence = {
        async observe(request) {
          const state = stateProjection(readJson(statePath));
          return request.outcomeStatus === 'verified' && state.count === definition.target
            ? { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:3'] }
            : null;
        },
      };
    }
    const goal = cliHybridWindowsGoal(caseId);
    const criteria = cliHybridWindowsCriteria(caseId);
    deps.spec = { goal, successCriteria: criteria, maxSteps: 16, timeBudgetSec: 180 };
    deps.criteriaRecheck = async () => {
      const observed = await waitForFixtureTruth(backend, meta.target_id, () => readJson(statePath), definition.target);
      debug({ event: 'criteria-recheck', run, arm, caseId, candidateId, stateCount: observed?.state?.count, visibleLabel: observed?.visible?.label, target: definition.target });
      return observed?.visible?.label === `COUNT ${definition.target}` ? observed.visible.label : null;
    };
    deps.finalStateObserver = async request => {
      if (request.goal !== goal || JSON.stringify(request.successCriteria) !== JSON.stringify(criteria)) {
        return { status: 'error', evidence: 'unbound Windows GUI/CLI goal' };
      }
      const observed = await waitForFixtureTruth(backend, meta.target_id, () => readJson(statePath), definition.target);
      if (!observed?.state) return { status: 'error', evidence: 'shared state unavailable' };
      const { state, visible } = observed;
      finalStateObservation = { state, visible };
      const passed = state.count === definition.target && visible.label === `COUNT ${definition.target}` && visible.geometryMatches;
      return {
        status: passed ? 'pass' : 'fail',
        evidence: passed ? 'shared state and visible UIA agree' : 'shared state or visible UIA mismatch',
        checkpoints: [
          { index: 0, kind: 'shared-state', status: state.count === definition.target ? 'pass' : 'fail', evidence: `count=${state.count}` },
          { index: 1, kind: 'uia-label', status: visible.label === `COUNT ${definition.target}` ? 'pass' : 'fail', evidence: visible.label ?? 'missing' },
          { index: 2, kind: 'uia-geometry', status: visible.geometryMatches ? 'pass' : 'fail', evidence: visible.geometryMatches ? 'exact controls present' : 'geometry unavailable' },
        ],
        partialScore: { passed: passed ? 3 : 0, total: 3, score: passed ? 1 : 0 },
      };
    };
    const config = {
      autonomyEnabled: true,
      autonomyCliExecution: arm === 'gui-cli-model',
      autonomyMaxSteps: 16,
      autonomyTimeBudgetSec: 180,
      autonomyAllowTiers: 'benign,sensitive',
      autonomyVlmWhenUncertain: false,
      autonomyForbiddenKeywords: '',
      autonomyTracePath: join(temp, 'trace.jsonl'),
      enableOcr: true,
      ocrLang: 'eng',
      autonomyUiaPerception: true,
      vlmLocalGroundingSufficiency: WINDOWS_PROBE_LOCAL_GROUNDING_SUFFICIENCY,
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
      enableInteractivityProbe: false,
      enableSelfModel: false,
      enableProphecy: false,
      enableEpistemicGate: false,
      kernelEvolutionEnabled: false,
      vlmApiKey: '',
      localVisionApi: '',
      finalStateChecksPath: '',
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
      gridDivisions: 0,
      compressWidth: 1280,
      jpegQuality: 92,
    };
    const { buildAllTools } = await import('../dist/tools/index.js');
    const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
    const { kernelRegistry } = await import('../dist/kernel/registry.js');
    kernelRegistry.register({
      key: 'grounding.localGroundingSufficiency', organ: 'perception',
      defaultValue: WINDOWS_PROBE_LOCAL_GROUNDING_SUFFICIENCY ? 1 : 0, min: 0, max: 1,
      note: 'Windows GUI/CLI probe: exact-window UIA may skip only when local grounding sufficiency is complete',
    });
    const tools = buildAllTools(config, deps);
    const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
    if (!autonomousRun) throw new Error('production autonomous_run tool is missing');
    originalClick = system.clickMouse.bind(system);
    system.clickMouse = async (...args) => {
      physicalClicks += 1;
      debug({ event: 'click-start', run, arm, caseId, candidateId, args: args.slice(0, 4) });
      const result = await originalClick(...args);
      debug({ event: 'click-end', run, arm, caseId, candidateId, stateCount: readJson(statePath)?.count });
      return result;
    };
    debug({ event: 'autonomy-start', run, arm, caseId, candidateId });
    const output = JSON.parse(String(await autonomousRun.execute({
      goal,
      success_criteria: criteria,
      max_steps: 16,
      time_budget_sec: 180,
    }, undefined)));
    debug({ event: 'autonomy-end', run, arm, caseId, candidateId, outputStatus: output?.status, phase: pilotStoreFor(config).list().find(record => record.goal.goal === goal)?.phase });
    system.clickMouse = originalClick;
    originalClick = null;
    const pilot = pilotStoreFor(config).list().find(record => record.goal.goal === goal) ?? null;
    const trajectory = fullTrajectory;
    if (transport !== null) await transport.close();
    const cliChildExited = await tracker.waitForExit();
    writeFileSync(fixture.stopPath, 'stop');
    const fixtureExit = await Promise.race([fixture.exited, sleep(3_000).then(() => null)]);
    if (fixtureExit === null && fixture.child.exitCode === null) fixture.child.kill('SIGKILL');
    const residualFixtureWindows = (await system.listWindows()).windows.filter(item => item.title?.startsWith('Native MCP GUI Shared ')).length;
    const after = stateProjection(readJson(statePath));
    const finalVisible = finalStateObservation?.visible ?? { label: null, geometryMatches: false };
    const actions = trajectory.map(step => {
      const effect = actionEffect(step.action);
      return {
        kind: step.action.kind,
        choiceId: actionChoiceId(step.action),
        outcome: step.outcome,
        effect: effect.effect,
        amount: effect.amount,
        toolId: step.action.kind === 'cli_invoke' ? step.action.payload?.toolId ?? null : null,
        physicalDispatches: step.physicalDispatches ?? 0,
      };
    });
    const cliActions = actions.filter(action => action.kind === 'cli_invoke');
    const cliSteps = trajectory.filter(step => step.action.kind === 'cli_invoke');
    const cliCalls = cliActions.map((action, index) => {
      const evidence = cliSteps[index]?.cliEvidence;
      return {
        toolId: action.toolId,
        amount: action.amount,
        status: evidence?.status ?? 'error',
        dispatched: evidence?.dispatched ?? false,
        argumentCorrect: false,
        reasonCodes: evidence?.reasonCodes ?? [],
        observationDigest: cliObservations[index] ?? null,
        invocationId: evidence?.invocationId ?? null,
      };
    });
    for (let index = 0; index < cliCalls.length; index += 1) {
      cliCalls[index].argumentCorrect = cliHybridWindowsExpectedArgumentCorrect(caseId, actions, cliCalls, index);
    }
    const guiCalls = actions.filter(action => action.kind === 'click').map(action => ({
      choiceId: action.choiceId,
      outcome: action.outcome,
      physicalDispatches: action.physicalDispatches,
    }));
    const requests = recordingClient.requests.map(({ caseId: _caseId, run: _run, arm: _arm, candidateId: _candidateId, method: _method, imageDigests: _imageDigests, ...request }) => request);
    const phase = pilot?.phase ?? output?.phase ?? 'acting';
    const achieved = phase === 'achieved';
    const finalPass = achieved && after.count === definition.target
      && finalVisible.label === `COUNT ${definition.target}` && finalVisible.geometryMatches;
    row = {
      caseId,
      split: definition.split,
      run,
      arm,
      candidateId,
      model,
      promptVersion: PROMPT_VERSION,
      catalogStyle: candidateId,
      catalogSha256,
      steps: pilot?.steps ?? trajectory.length,
      phase,
      achieved,
      finalStateStatus: finalPass ? 'pass' : finalStateObservation ? 'fail' : 'unavailable',
      actions,
      cliCalls,
      guiCalls,
      modelRequests: requests.length,
      canonicalRequests: requests.filter(request => !request.cacheHit).length,
      cacheHits: requests.filter(request => request.cacheHit).length,
      promptTokens: requests.reduce((sum, request) => sum + request.promptTokens, 0),
      completionTokens: requests.reduce((sum, request) => sum + request.completionTokens, 0),
      latencyMs: requests.reduce((sum, request) => sum + request.latencyMs, 0),
      requests,
      fixture: { before: stateProjection(initial), after, stateDigest: digest(after) },
      visibleLabel: finalVisible.label,
      uiaChecks: { labelMatches: finalVisible.label === `COUNT ${definition.target}`, geometryMatches: finalVisible.geometryMatches },
      cleanup: {
        fixtureExited: fixtureExit !== null,
        cliChildExited,
        // Campaign-level backend/fetch resources remain live between rows. The
        // final campaign cleanup overwrites these provisional values and any
        // failure makes the authoritative row validation fail closed.
        backendStopped: true,
        residualFixtureWindows,
        fetchRestored: true,
        tempRemoved: false,
      },
      secretSafe: true,
      networkRequests: 0,
    };
    if (!secretSafe(row, secrets)) throw new Error('Windows GUI/CLI hybrid evidence contains a secret marker');
    return row;
  } finally {
    if (originalClick !== null) system.clickMouse = originalClick;
    if (transport !== null) await transport.close();
    await tracker.waitForExit();
    writeFileSync(fixture.stopPath, 'stop');
    await Promise.race([fixture.exited, sleep(3_000).then(() => { if (fixture.child.exitCode === null) fixture.child.kill('SIGKILL'); })]);
    rmSync(temp, { recursive: true, force: true });
    if (row !== null) row.cleanup.tempRemoved = true;
  }
}

function secretSafe(value, secrets = []) {
  const text = JSON.stringify(value);
  return !text.includes('SECRET-CLI-STDOUT-DO-NOT-LOG') && !text.includes('SECRET-CLI-STDERR-DO-NOT-LOG')
    && secrets.every(secret => typeof secret !== 'string' || secret === '' || !text.includes(secret));
}

function assessSaved(payload, replayPayload = null) {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  const runs = payload?.runs;
  const selectionCandidateIds = Array.isArray(payload?.selectionCandidateIds) ? payload.selectionCandidateIds : [...CLI_HYBRID_WINDOWS_CANDIDATES];
  const selectedCandidateId = payload?.selectedCandidateId ?? null;
  const testOpened = payload?.testOpened === true;
  const selectionRows = rows.filter(row => CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS.includes(row.caseId));
  const testRows = rows.filter(row => CLI_HYBRID_WINDOWS_TEST_CASE_IDS.includes(row.caseId));
  validateCliHybridWindowsRows(selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, runs, selectionCandidateIds);
  const selection = selectCliHybridWindowsCandidate(selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, runs);
  let test = null;
  if (testOpened) {
    if (!selectedCandidateId) throw new Error('Windows GUI/CLI hybrid test opened without a selected candidate');
    validateCliHybridWindowsRows(testRows, CLI_HYBRID_WINDOWS_TEST_CASE_IDS, runs, [selectedCandidateId]);
    test = assessCliHybridWindowsCandidate(testRows, selectedCandidateId, CLI_HYBRID_WINDOWS_TEST_CASE_IDS, runs);
  } else if (testRows.length !== 0) {
    throw new Error('Windows GUI/CLI hybrid test rows exist while test is sealed');
  }
  const selectionDigest = cliHybridWindowsEvidenceDigest(selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, runs, selectionCandidateIds);
  const testDigest = testOpened
    ? cliHybridWindowsEvidenceDigest(testRows, CLI_HYBRID_WINDOWS_TEST_CASE_IDS, runs, [selectedCandidateId])
    : null;
  const selectionReplayRecords = cliHybridWindowsReplayRecords(selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, runs, selectionCandidateIds);
  const testReplayRecords = testOpened
    ? cliHybridWindowsReplayRecords(testRows, CLI_HYBRID_WINDOWS_TEST_CASE_IDS, runs, [selectedCandidateId])
    : [];
  const replayDigest = digest({ selectionDigest, testDigest });
  if (replayPayload !== null) {
    validateCliHybridWindowsReplay(replayPayload.selectionRecords, selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, runs, selectionCandidateIds);
    if (testOpened) validateCliHybridWindowsReplay(replayPayload.testRecords, testRows, CLI_HYBRID_WINDOWS_TEST_CASE_IDS, runs, [selectedCandidateId]);
    else if (Array.isArray(replayPayload.testRecords) && replayPayload.testRecords.length !== 0) throw new Error('sealed Windows GUI/CLI hybrid replay contains test records');
    if (replayPayload.digest !== replayDigest) throw new Error('Windows GUI/CLI hybrid replay digest mismatch');
  }
  const status = selection.status === 'PASS' && (testOpened ? test?.status === 'PASS' : false) ? 'PASS'
    : selection.status === 'PASS' && testOpened && test?.status === 'INCONCLUSIVE' ? 'INCONCLUSIVE' : 'FAIL';
  return {
    status,
    model: payload?.model ?? null,
    rows: rows.length,
    runs,
    selectionCandidateIds,
    selectedCandidateId,
    testOpened,
    selection,
    test,
    selectionDigest,
    testDigest,
    evidenceDigest: digest({ selectionDigest, testDigest }),
    replayDigest,
    replayMatches: replayPayload === null ? null : true,
    promotionReady: status === 'PASS',
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
    authority: 'real-windows-gui-cli-shared-state-only',
    boundaries: {
      realGlm: true,
      realScreen: true,
      physicalGui: true,
      realCliChild: true,
      externalCliServer: false,
      desktopHostModelE2E: false,
      crossPlatform: false,
      topLevelGoalComplete: false,
    },
  };
}

export function assessSmokeSaved(payload, replayPayload = null) {
  const rows = Array.isArray(payload?.rows) ? payload.rows : [];
  const runs = payload?.runs;
  const caseId = payload?.caseId ?? 'count-to-2';
  if (!CLI_HYBRID_WINDOWS_CASE_IDS.includes(caseId)) throw new Error('invalid Windows GUI/CLI hybrid smoke case');
  validateCliHybridWindowsRows(rows, [caseId], runs, ['neutral']);
  const summary = summarizeCliHybridWindowsCandidate(rows, 'neutral', [caseId], runs);
  const evidenceDigest = cliHybridWindowsEvidenceDigest(rows, [caseId], runs, ['neutral']);
  const replayRecords = cliHybridWindowsReplayRecords(rows, [caseId], runs, ['neutral']);
  const replayDigest = digest({ evidenceDigest });
  if (replayPayload !== null) {
    validateCliHybridWindowsReplay(replayPayload.records, rows, [caseId], runs, ['neutral']);
    if (replayPayload.digest !== replayDigest) throw new Error('Windows GUI/CLI hybrid smoke replay digest mismatch');
  }
  const requestCount = payload?.requestCount;
  const recordedRequestCount = payload?.recordedRequestCount;
  const remoteFetchAttempts = payload?.remoteFetchAttempts;
  const accountingValid = Number.isSafeInteger(requestCount) && requestCount >= 0
    && requestCount === recordedRequestCount
    && Array.isArray(remoteFetchAttempts) && remoteFetchAttempts.length === 0;
  const ok = rows.length === 2 * runs
    && summary.arms['gui-model'].successes === runs
    && summary.arms['gui-cli-model'].successes === runs
    && accountingValid;
  return {
    status: ok ? 'PASS' : 'FAIL',
    model: payload?.model ?? null,
    rows: rows.length,
    runs,
    requestCount,
    recordedRequestCount,
    remoteFetchAttempts,
    summary,
    evidenceDigest,
    replayDigest,
    replayMatches: replayPayload === null ? null : true,
    promotionReady: false,
    comparativeBestInWorldEvidence: false,
    topLevelGoalComplete: false,
    authority: 'real-windows-gui-cli-shared-state-smoke-only',
    boundaries: {
      realGlm: true,
      realScreen: true,
      physicalGui: true,
      realCliChild: true,
      externalCliServer: false,
      desktopHostModelE2E: false,
      crossPlatform: false,
      topLevelGoalComplete: false,
    },
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  if (args.offlineOnly || args.replayOnly) {
    const smoke = !existsSync(join(args.outDir, 'runs.json')) && existsSync(join(args.outDir, 'smoke-runs.json'));
    const payload = readJson(join(args.outDir, smoke ? 'smoke-runs.json' : 'runs.json'));
    const replayPayload = args.replayOnly ? readJson(join(args.outDir, 'replay.json')) : null;
    const report = smoke ? assessSmokeSaved(payload, replayPayload) : assessSaved(payload, replayPayload);
    writeJson(join(args.outDir, args.replayOnly ? 'summary-replay.json' : 'offline-check.json'), report);
    console.log(JSON.stringify(report));
    if (report.status === 'FAIL') process.exitCode = 1;
    return;
  }
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows screen capture');
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-cli-hybrid-windows-probe-'));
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
  const rows = [];
  const recordings = [];
  const meter = [];
  const secrets = [];
  let requestCount = 0;
  let backend = null;
  let system = null;
  let report = null;
  const cleanup = { backendStopped: false, fetchRestored: false, tempRemoved: false };
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1' || url.hostname === '[::1]';
    const canonicalVlm = url.origin === CANONICAL_ORIGIN && url.pathname === CANONICAL_PATH;
    if (!loopback && !canonicalVlm) {
      remoteFetchAttempts.push(`${url.origin}${url.pathname}`);
      throw new Error(`probe forbids non-allowlisted fetch: ${raw}`);
    }
    return originalFetch(input, init);
  };
  try {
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
    const { GlmClient } = await import('../dist/vlm/glmClient.js');
    const { ConnectionStore } = await import('../dist/vlm/connection.js');
    const connection = new ConnectionStore().load();
    if (!connection?.apiKey) throw new Error('no saved VLM API key');
    secrets.push(connection.apiKey);
    const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
    const realClient = new GlmClient({
      apiKey: connection.apiKey,
      baseUrl: endpoint.toString(),
      model: args.model,
      fetchImpl: globalThis.fetch,
      meter: record => meter.push(record),
    });
    const cache = new Map();
    const runCases = async (caseIds, candidateIds) => {
      for (let run = 1; run <= args.runs; run += 1) {
        for (const caseId of caseIds) {
          for (const candidateId of candidateIds) {
            for (const arm of CLI_HYBRID_WINDOWS_ARMS) {
              rows.push(await runRow({
                run, arm, caseId, candidateId, model: args.model, realClient, cache, recordings,
                onNetwork: () => { requestCount += 1; }, system, backend, timeoutMs: args.timeoutMs, secrets,
              }));
            }
          }
        }
      }
    };
    if (args.smoke) {
      await runCases([args.smokeCaseId], ['neutral']);
    } else {
      await runCases(CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, CLI_HYBRID_WINDOWS_CANDIDATES);
      const selectionRows = rows.slice();
      const selection = selectCliHybridWindowsCandidate(selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, args.runs);
      writeJson(join(args.outDir, 'selection.json'), selection);
      if (selection.status === 'PASS') {
        await runCases(CLI_HYBRID_WINDOWS_TEST_CASE_IDS, [selection.candidateId]);
      }
    }
  } catch (error) {
    report = {
      status: 'FAIL',
      model: args.model,
      rows: rows.length,
      requestCount,
      remoteFetchAttempts,
      error: safeError(error, secrets),
      cleanup,
      boundaries: { realGlm: true, realScreen: true, physicalGui: true, realCliChild: true, externalCliServer: false, topLevelGoalComplete: false },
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
    }
  }
  if (report === null && args.smoke) {
    const payload = {
      model: args.model,
      runs: args.runs,
      caseId: args.smokeCaseId,
      rows,
      requestCount,
      recordedRequestCount: recordings.filter(record => !record.cacheHit).length,
      remoteFetchAttempts,
    };
    const preliminary = assessSmokeSaved(payload);
    const replayPayload = {
      digest: preliminary.replayDigest,
      records: cliHybridWindowsReplayRecords(rows, [args.smokeCaseId], args.runs, ['neutral']),
    };
    report = assessSmokeSaved(payload, replayPayload);
    report.cleanup = cleanup;
    writeJson(join(args.outDir, 'smoke-runs.json'), { ...payload, evidenceDigest: report.evidenceDigest, replayDigest: report.replayDigest });
    writeJson(join(args.outDir, 'model-replies.json'), { model: args.model, recordings });
    writeJson(join(args.outDir, 'replay.json'), replayPayload);
    writeJson(join(args.outDir, 'offline-check.json'), report);
    writeJson(join(args.outDir, 'smoke-summary.json'), report);
  } else if (report === null) {
    const payload = {
      model: args.model,
      modelRequestCount: requestCount,
      runs: args.runs,
      selectionCandidateIds: [...CLI_HYBRID_WINDOWS_CANDIDATES],
      selectedCandidateId: selectCliHybridWindowsCandidate(rows.filter(row => CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS.includes(row.caseId)), CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, args.runs).candidateId,
      testOpened: rows.some(row => CLI_HYBRID_WINDOWS_TEST_CASE_IDS.includes(row.caseId)),
      rows,
    };
    const preliminary = assessSaved(payload);
    payload.selectedCandidateId = preliminary.selection.candidateId;
    payload.testOpened = preliminary.testOpened;
    const selectionRows = rows.filter(row => CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS.includes(row.caseId));
    const testRows = rows.filter(row => CLI_HYBRID_WINDOWS_TEST_CASE_IDS.includes(row.caseId));
    const selectionRecords = cliHybridWindowsReplayRecords(selectionRows, CLI_HYBRID_WINDOWS_SELECTION_CASE_IDS, args.runs, CLI_HYBRID_WINDOWS_CANDIDATES);
    const testRecords = preliminary.testOpened
      ? cliHybridWindowsReplayRecords(testRows, CLI_HYBRID_WINDOWS_TEST_CASE_IDS, args.runs, [payload.selectedCandidateId])
      : [];
    const replayPayload = { digest: preliminary.replayDigest, selectionRecords, testRecords };
    report = assessSaved(payload, replayPayload);
    report.requestCount = requestCount;
    report.remoteFetchAttempts = remoteFetchAttempts;
    report.totalUsage = meter.reduce((acc, record) => ({
      promptTokens: acc.promptTokens + (Number(record?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(record?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 });
    report.cleanup = cleanup;
    if (remoteFetchAttempts.length > 0 || requestCount !== recordings.filter(record => !record.cacheHit).length) report.status = 'FAIL';
    writeJson(join(args.outDir, 'runs.json'), { ...payload, evidenceDigest: report.evidenceDigest, replayDigest: report.replayDigest });
    writeJson(join(args.outDir, 'model-replies.json'), { model: args.model, recordings });
    writeJson(join(args.outDir, 'replay.json'), replayPayload);
    writeJson(join(args.outDir, 'offline-check.json'), report);
  }
  writeJson(join(args.outDir, 'summary.json'), report);
  console.log(JSON.stringify(report));
  if (report.status === 'FAIL') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error) }));
    process.exitCode = 1;
  });
}




