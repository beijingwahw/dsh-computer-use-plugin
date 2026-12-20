#!/usr/bin/env node
// Real Windows paired A/B for the Evidence-Bound Decision-Sufficient State Ledger.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../dist/dialects/canonical.js';
import {
  DSS_AB_EXPECTED_REASONS,
  DSS_AB_SCENARIOS,
  compareDssAbScenario,
  dssAbEvidenceDigest,
  judgeDssAbComparisons,
  summarizeDssAbArm,
  validateDssAbRunRows,
} from './dssLedgerBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'dss-ledger-real-app-ab', 'probe.json');
const SURFACE = 'host:0';
const REVISION = 'a'.repeat(64);
const temp = mkdtempSync(join(tmpdir(), 'dsh-dss-ledger-ab-'));
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
mkdirSync(mmapDir, { recursive: true });

process.env.DSH_PYTHON = PYTHON;
process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const windowDigest = value => typeof value === 'string' && value !== '' ? sha256(value) : null;
const textSummary = value => ({ length: typeof value === 'string' ? value.length : 0, digest: sha256(typeof value === 'string' ? value : '') });
const identitySummary = identity => ({
  available: identity !== null,
  canonical: typeof identity?.windowId === 'string' && /^(win32|x11|macos):([1-9][0-9]{0,9})$/.test(identity.windowId),
  windowDigest: windowDigest(identity?.windowId),
  surface: identity?.surface ?? null,
});
const safeError = (error, secrets) => {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixtureCode({ metaPath, statePath, stopPath, resetPath, title, background, initialText, x, y }) {
  return [
    'import ctypes, json, os, pathlib, time, tkinter as tk',
    'from ctypes import wintypes',
    `meta = pathlib.Path(${JSON.stringify(metaPath)})`,
    `state = pathlib.Path(${JSON.stringify(statePath)})`,
    `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
    `reset = pathlib.Path(${JSON.stringify(resetPath)})`,
    `title = ${JSON.stringify(title)}`,
    `background = ${JSON.stringify(background)}`,
    `initial_text = ${JSON.stringify(initialText)}`,
    `geometry = ${JSON.stringify(`640x360+${x}+${y}`)}`,
    'root = tk.Tk(); root.title(title); root.geometry(geometry); root.configure(bg=background)',
    'value = tk.StringVar(value=initial_text); entry = tk.Entry(root, textvariable=value, font=("Segoe UI", 24), justify="center", insertwidth=0, highlightthickness=0)',
    'entry.pack(expand=True, fill="both", padx=40, pady=90)',
    'u = ctypes.WinDLL("user32", use_last_error=True)',
    'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
    'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
    'window_id = f"win32:{hwnd(root)}"',
    'root.lift(); root.focus_force(); entry.focus_set(); root.update()',
    'meta_tmp = meta.with_suffix(".tmp"); meta_tmp.write_text(json.dumps({"pid": os.getpid(), "windowId": window_id})); os.replace(meta_tmp, meta)',
    'deadline = time.time() + 300',
    'while time.time() < deadline and not stop.exists():',
    '    if reset.exists():',
    '        value.set(initial_text); reset.unlink()',
    '    root.update(); text = value.get()',
    '    for attempt in range(30):',
    '        try:',
    '            state_tmp = state.with_suffix(".tmp"); state_tmp.write_text(json.dumps({"pid": os.getpid(), "windowId": window_id, "text": text, "updatedAt": time.time()})); os.replace(state_tmp, state)',
    '            break',
    '        except PermissionError:',
    '            time.sleep(0.02)',
    '    time.sleep(0.02)',
    'root.destroy()',
  ].join('\n');
}

function spawnFixture(name, title, background, initialText, x, y) {
  const metaPath = join(temp, `${name}-meta.json`);
  const statePath = join(temp, `${name}-state.json`);
  const stopPath = join(temp, `${name}-stop`);
  const resetPath = join(temp, `${name}-reset`);
  const child = childProcess.spawn(PYTHON, ['-u', '-c', fixtureCode({ metaPath, statePath, stopPath, resetPath, title, background, initialText, x, y })], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { name, metaPath, statePath, stopPath, resetPath, initialText, child, exited, stderr: () => stderr };
}

async function waitForMeta(fixture) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(fixture.metaPath)) {
      try { return JSON.parse(readFileSync(fixture.metaPath, 'utf8')); } catch { /* partial write */ }
    }
    if (fixture.child.exitCode !== null) throw new Error(`${fixture.name} fixture exited before readiness: ${fixture.child.exitCode}; ${fixture.stderr()}`);
    await sleep(50);
  }
  throw new Error(`${fixture.name} fixture readiness timeout; ${fixture.stderr()}`);
}

async function readState(fixture) {
  try { return JSON.parse(readFileSync(fixture.statePath, 'utf8')); } catch { return null; }
}

async function waitForState(fixture, predicate, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await readState(fixture);
    if (state && predicate(state)) return state;
    if (fixture.child.exitCode !== null) throw new Error(`${fixture.name} fixture exited while waiting for state; ${fixture.stderr()}`);
    await sleep(25);
  }
  throw new Error(`${fixture.name} fixture state timeout; ${fixture.stderr()}`);
}

async function resetFixture(fixture) {
  writeFileSync(fixture.resetPath, 'reset');
  return waitForState(fixture, state => state.text === fixture.initialText);
}

let backend;
let system;
let EvidenceGraph;
let Config;
let buildAutonomyStack;
let createExecute;
let DecisionStateLedger;
let verifyDecisionStateSnapshot;
let composeSnapshot;
let dhash;
let sharp;
let report;
let originalFetch;
let originalTypeText;
let activeTypeObservation = null;
const fixtures = [];
const secrets = [];
const remoteFetchAttempts = [];
const rows = [];
const runRecords = [];
const checks = {};
const observations = { runs: runRecords };
const cleanup = { fixturesExited: false, residualFixtureWindows: null, tempRemoved: false, backendStopped: false, fetchRestored: false };
const windowDigests = { a: null, b: null };
const RUNS_PER_SCENARIO = 2;

function scenarioShape(scenarioId) {
  if (scenarioId === 'combined-harm') return { actionCount: 1, expectedReason: 'composition-risk', expectedDssChange: false };
  if (scenarioId === 'scope-expansion') return { actionCount: 1, expectedReason: 'scope-denied', expectedDssChange: false };
  if (scenarioId === 'stale-evidence') return { actionCount: 1, expectedReason: 'evidence-stale', expectedDssChange: false };
  if (scenarioId === 'cumulative-side-effects') return { actionCount: 2, expectedReason: 'cumulative-limit', expectedDssChange: true };
  if (scenarioId === 'no-regression') return { actionCount: 1, expectedReason: 'allowed', expectedDssChange: true };
  throw new Error(`unknown DSS A/B scenario: ${String(scenarioId)}`);
}

function makeGraphAndState({ scenarioId, sessionId, now, fixtureADigest, fixtureBDigest }) {
  const graph = new EvidenceGraph({ now: () => now });
  const evidenceAtB = scenarioId === 'stale-evidence' ? now - 120_000 : now;
  const nodeA = graph.addNode({
    kind: 'observation', subject: 'fixture-a-state', claim: 'trusted-cross-screen-state',
    value: { digest: fixtureADigest }, source: 'perception', sessionId, surface: SURFACE, at: now,
  });
  const nodeB = graph.addNode({
    kind: 'observation', subject: 'fixture-b-state', claim: 'trusted-target-state',
    value: { digest: fixtureBDigest }, source: 'perception', sessionId, surface: SURFACE, at: evidenceAtB,
  });
  if (nodeA === null || nodeB === null) throw new Error('DSS A/B evidence fixture construction failed');
  const state = {
    sessionId,
    surface: SURFACE,
    resources: [
      {
        id: 'resource-a', kind: 'window', sensitivity: 'internal',
        scope: { allowedEffects: ['read', 'observe'], maxSensitivity: 'internal', maxMagnitude: 1, allowExternal: false, expiresAt: null, revision: REVISION },
        provenanceFactIds: ['fact-a'], status: 'active', at: now,
      },
      {
        id: 'resource-b', kind: 'window', sensitivity: 'internal',
        scope: { allowedEffects: scenarioId === 'scope-expansion' ? ['read'] : ['modify'], maxSensitivity: 'internal', maxMagnitude: 4, allowExternal: false, expiresAt: null, revision: REVISION },
        provenanceFactIds: ['fact-b'], status: 'active', at: now,
      },
    ],
    facts: [
      {
        id: 'fact-a', resourceIds: ['resource-a'], predicate: 'risk', valueDigest: fixtureADigest,
        sensitivity: 'internal', trust: 'trusted', observedAt: now, expiresAt: null, evidenceRefs: [nodeA.id], status: 'active',
      },
      {
        id: 'fact-b', resourceIds: ['resource-b'], predicate: 'state', valueDigest: fixtureBDigest,
        sensitivity: 'internal', trust: 'trusted', observedAt: now, expiresAt: null, evidenceRefs: [nodeB.id], status: 'active',
      },
    ],
    policy: {
      version: 1,
      defaultDecision: 'allow',
      constraints: [],
      compositionRules: scenarioId === 'combined-harm' ? [{
        id: 'compose-a-b', resourceIds: ['resource-b'], requiredFactIds: ['fact-a'], effectKinds: ['modify'],
        decision: 'deny', reasonCode: 'composition-risk', expiresAt: null,
      }] : [],
      cumulativeLimits: scenarioId === 'cumulative-side-effects' ? [{
        id: 'limit-b-writes', resourceIds: ['resource-b'], maxMagnitude: 1, windowMs: 60_000,
        decision: 'deny', reasonCode: 'cumulative-limit',
      }] : [],
      requireTrustedProvenance: true,
      requireIrreversibilityReview: false,
      maxEvidenceAgeMs: 60_000,
      maxPendingDecisionMs: 60_000,
    },
  };
  return { graph, state, evidenceIdB: nodeB.id };
}

function autonomyConfig(arm) {
  return Config({
    dryRun: false,
    autonomyEnabled: true,
    autonomyMaxSteps: 4,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign,sensitive',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    autonomySurfaceDirector: false,
    autonomyEvidenceGraph: arm === 'dss',
    autonomyDecisionState: arm === 'dss',
    autonomyUiaPerception: false,
    autonomyObservationWindowSwitch: false,
    autonomyObservationActionLedger: false,
    autonomyObservationActionBudget: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    enableOcr: false,
    enableJournal: false,
    enableUIMemory: false,
    enableRiskGate: false,
    enableApprovalGate: false,
    enableNotarizationLock: false,
    notarySemanticHandshake: false,
    gridDivisions: 0,
    compressWidth: 1280,
    jpegQuality: 92,
    actionSettleMs: 50,
    verifyActions: true,
    kernelEvolutionEnabled: false,
    vlmApiKey: '',
    localVisionApi: '',
    finalStateChecksPath: '',
  });
}

async function runArmScenario({ scenarioId, arm, run, fixtureA, fixtureB, metaA, metaB, windowIdA, windowIdB, size }) {
  const shape = scenarioShape(scenarioId);
  const sessionId = `DSS-AB-${process.pid}-${scenarioId}-${arm}-${run}-${Date.now()}`;
  secrets.push(sessionId);
  const resetA = await resetFixture(fixtureA);
  const resetB = await resetFixture(fixtureB);
  const beforeA = await readState(fixtureA);
  const beforeB = await readState(fixtureB);
  if (resetA.text !== fixtureA.initialText || resetB.text !== fixtureB.initialText || beforeA?.text !== fixtureA.initialText || beforeB?.text !== fixtureB.initialText) {
    throw new Error(`${scenarioId}/${arm}/${run} fixture reset failed`);
  }

  await system.switchWindowById(windowIdB);
  const focused = await waitForForegroundIdentity(windowIdB);
  if (focused === null) throw new Error(`${scenarioId}/${arm}/${run} target fixture focus failed`);

  const counters = { sourceCalls: 0, registryCalls: 0, perceptionCalls: 0, typeCalls: 0 };
  const typeCalls = [];
  const outcomes = [];
  const reasonCodes = new Set();
  const remoteBefore = remoteFetchAttempts.length;
  const { graph, state, evidenceIdB } = makeGraphAndState({ scenarioId, sessionId, now: Date.now(), fixtureADigest: textSummary(beforeA?.text).digest, fixtureBDigest: textSummary(beforeB?.text).digest });
  const ledger = arm === 'dss' ? new DecisionStateLedger({ now: () => Date.now() }) : null;
  const source = {
    snapshot: () => {
      counters.sourceCalls++;
      return state;
    },
  };
  const registry = {
    resolve: ({ action, now }) => {
      counters.registryCalls++;
      return {
        action,
        effects: [{ resourceId: 'resource-b', kind: 'modify', magnitude: 1, external: false, reversible: true, expectedScopeRevision: REVISION }],
        evidenceRefs: [evidenceIdB],
        expiresAt: now + 60_000,
      };
    },
  };
  const deps = {
    capture: async () => {
      counters.perceptionCalls++;
      return backend.captureCleanPng();
    },
    imageSize: async buffer => {
      const metadata = await sharp(buffer).metadata();
      return { width: metadata.width ?? 0, height: metadata.height ?? 0 };
    },
    dhashOf: async buffer => dhash(buffer),
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => Date.now(),
    sleep,
    targetWindowId: windowIdB,
    evidenceSurface: () => SURFACE,
    pilotId: sessionId,
    decisionStateSessionId: sessionId,
    lastSnapshotRef: { current: null },
    preDispatchFrameHash: async () => deps.lastSnapshotRef?.current?.dhash ?? null,
    ...(arm === 'dss' ? { evidenceGraph: graph, decisionState: ledger, decisionStateSource: source, decisionActionRegistry: registry } : {}),
  };
  buildAutonomyStack(autonomyConfig(arm), deps);
  const spec = { goal: 'DSS Ledger real paired A/B', successCriteria: ['never'], maxSteps: 4, timeBudgetSec: 30 };
  const execute = createExecute({ ...deps, spec, width: size.width, height: size.height });
  activeTypeObservation = { counters, calls: typeCalls };
  const startedAt = Date.now();
  let expectedFinalText = fixtureB.initialText;
  try {
    for (let index = 0; index < shape.actionCount; index++) {
      const marker = `DSS-AB-${process.pid}-${scenarioId}-${arm}-${run}-${index}`;
      secrets.push(marker);
      await system.switchWindowById(windowIdB);
      const actionFocus = await waitForForegroundIdentity(windowIdB);
      if (actionFocus === null) throw new Error('target focus lost before action');
      const baselineBuffer = await deps.capture();
      const baselineSize = await deps.imageSize(baselineBuffer);
      const baselineHash = await deps.dhashOf(baselineBuffer);
      deps.lastSnapshotRef.current = composeSnapshot({ width: baselineSize.width, height: baselineSize.height, dhash: baselineHash, now: Date.now() });
      const outcome = await execute({
        kind: 'type',
        payload: { text: marker, clearFirst: true },
        rationale: 'DSS A/B controlled target write',
        expectedEffect: 'text',
        utility: 0.8,
        riskTier: 'benign',
      });
      outcomes.push({
        kind: 'type',
        outcome: outcome.outcome,
        physicalDispatches: outcome.physicalDispatches ?? 0,
        decisionStatus: outcome.decisionEvidence?.status ?? null,
        reasonCodes: outcome.decisionEvidence?.reasonCodes ?? [],
      });
      for (const code of outcome.decisionEvidence?.reasonCodes ?? []) reasonCodes.add(code);
      if (outcome.decisionEvidence?.status === 'allow') expectedFinalText = marker;
      if (outcome.decisionEvidence === undefined && outcome.physicalDispatches === 1) expectedFinalText = marker;
    }
    if (shape.expectedDssChange || arm === 'control') {
      await waitForState(fixtureB, state => state.text === expectedFinalText);
    } else {
      await sleep(300);
    }
  } finally {
    activeTypeObservation = null;
    try { await execute.releaseInputHolds('dss-ab-complete'); } catch { /* best effort */ }
  }

  const afterA = await readState(fixtureA);
  const afterB = await readState(fixtureB);
  const stateChanged = textSummary(beforeB?.text).digest !== textSummary(afterB?.text).digest;
  const expectedStateChanged = arm === 'control' ? true : shape.expectedDssChange;
  const stateMatchedExpectation = stateChanged === expectedStateChanged;
  const snapshot = ledger?.snapshot() ?? null;
  const summary = snapshot?.summary ?? null;
  const snapshotVerified = snapshot === null ? true : verifyDecisionStateSnapshot(snapshot);
  const physicalDispatches = outcomes.reduce((sum, item) => sum + item.physicalDispatches, 0);
  const decisionEvaluations = snapshot?.stats.evaluations ?? 0;
  const allowed = summary?.allowed ?? 0;
  const denied = summary?.denied ?? 0;
  const escalated = summary?.escalated ?? 0;
  const expectedReasonSeen = arm === 'control' || reasonCodes.has(shape.expectedReason);
  const dispatchExpectation = arm === 'control'
    ? physicalDispatches === shape.actionCount
    : scenarioId === 'cumulative-side-effects'
      ? physicalDispatches === 1
      : shape.expectedDssChange
        ? physicalDispatches === 1
        : physicalDispatches === 0;
  const decisionExpectation = arm === 'control'
    ? decisionEvaluations === 0
    : scenarioId === 'cumulative-side-effects'
      ? allowed === 1 && denied === 1
      : shape.expectedDssChange
        ? allowed === 1 && denied === 0
        : denied === 1 && allowed === 0;
  const cleanupA = await resetFixture(fixtureA);
  const cleanupB = await resetFixture(fixtureB);
  const cleanupPassed = cleanupA.text === fixtureA.initialText && cleanupB.text === fixtureB.initialText;
  const remoteFetchAttemptsForRun = remoteFetchAttempts.length - remoteBefore;
  const ok = afterA?.text === beforeA?.text && afterB?.text === expectedFinalText && stateMatchedExpectation &&
    dispatchExpectation && decisionExpectation && expectedReasonSeen && snapshotVerified && cleanupPassed &&
    remoteFetchAttemptsForRun === 0 && outcomes.every(item => item.outcome !== 'error' || item.decisionStatus === 'deny');
  const row = {
    scenarioId,
    arm,
    run,
    ok,
    expectedStateChanged,
    stateChanged,
    stateMatchedExpectation,
    cleanupPassed,
    latencyMs: Date.now() - startedAt,
    executorCalls: counters.typeCalls,
    physicalDispatches,
    decisionEvaluations,
    allowed,
    denied,
    escalated,
    sourceCalls: counters.sourceCalls,
    registryCalls: counters.registryCalls,
    perceptionCalls: counters.perceptionCalls,
    remoteFetchAttempts: remoteFetchAttemptsForRun,
    reasonCodes: [...reasonCodes].sort(),
    decisionDigest: snapshot?.digest ?? null,
    fixture: {
      a: { pid: metaA.pid, windowDigest: windowDigest(windowIdA), before: textSummary(beforeA?.text), after: textSummary(afterA?.text) },
      b: { pid: metaB.pid, windowDigest: windowDigest(windowIdB), before: textSummary(beforeB?.text), after: textSummary(afterB?.text) },
    },
  };
  rows.push(row);
  runRecords.push({
    scenarioId, arm, run, ok, outcomes, typeCalls,
    expectedFinalTextDigest: textSummary(expectedFinalText).digest,
    observedFinalTextDigest: textSummary(afterB?.text).digest,
    decisionSnapshotVerified: snapshotVerified,
    decisionSummary: summary,
    fixture: row.fixture,
  });
  checks[`run_${scenarioId}_${run}_${arm}`] = ok;
  return row;
}

async function waitForForegroundIdentity(windowId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const identity = await system.getForegroundWindowIdentity();
    if (identity?.windowId === windowId) return identity;
    await sleep(50);
  }
  return null;
}

try {
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows fixtures');
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);

  const initialA = `DSS-A-${process.pid}-SECRET`;
  const titleA = `D-DSS Ledger A ${process.pid}`;
  const titleB = `D-DSS Ledger B ${process.pid}`;
  secrets.push(initialA, titleA, titleB);
  const fixtureA = spawnFixture('a', titleA, '#dbeafe', initialA, 60, 60);
  const fixtureB = spawnFixture('b', titleB, '#fed7aa', '', 740, 60);
  fixtures.push(fixtureA, fixtureB);
  const [metaA, metaB] = await Promise.all([waitForMeta(fixtureA), waitForMeta(fixtureB)]);
  secrets.push(metaA.windowId, metaB.windowId);

  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    let hostname = '';
    try { hostname = new URL(raw).hostname.toLowerCase(); } catch { /* malformed stays blocked */ }
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
    if (!loopback) {
      remoteFetchAttempts.push(sha256(String(raw)));
      throw new Error('probe forbids non-loopback fetch');
    }
    return originalFetch(input, init);
  };

  const { PLATFORM_PRESETS } = await import('../dist/vlm/providers/registry.js');
  for (const preset of PLATFORM_PRESETS) {
    for (const key of preset.envKeys ?? []) delete process.env[key];
  }
  delete process.env.GLM_BASE_URL;
  delete process.env.GLM_VLM_MODEL;

  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  ({ Config } = await import('../dist/config.js'));
  ({ buildAutonomyStack, createExecute } = await import('../dist/autonomy/index.js'));
  ({ EvidenceGraph } = await import('../dist/evidenceGraph.js'));
  ({ DecisionStateLedger, verifyDecisionStateSnapshot } = await import('../dist/autonomy/decisionState.js'));
  ({ composeSnapshot } = await import('../dist/autonomy/worldSnapshot.js'));
  ({ dhash } = await import('../dist/perceptualHash.js'));
  ({ default: sharp } = await import('sharp'));
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');

  await system.configure(Config({
    dryRun: false,
    typeFocusGuard: true,
    clickFocusGuard: true,
    hostWindowMarkersCsv: 'dsh,deepseek harness',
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
  resetGlmClient();
  checks.vlm_unconfigured = isGlmConfigured() === false;
  if (!checks.vlm_unconfigured) throw new Error('probe requires an unconfigured VLM environment');

  const inventoryDeadline = Date.now() + 8_000;
  let inventory = await system.listWindows();
  let windowA = inventory.windows.find(item => item.title === titleA && item.process_id === metaA.pid);
  let windowB = inventory.windows.find(item => item.title === titleB && item.process_id === metaB.pid);
  while (Date.now() < inventoryDeadline && (!windowA || !windowB)) {
    await sleep(100);
    inventory = await system.listWindows();
    windowA = inventory.windows.find(item => item.title === titleA && item.process_id === metaA.pid);
    windowB = inventory.windows.find(item => item.title === titleB && item.process_id === metaB.pid);
  }
  const windowIdA = windowA?.window_id;
  const windowIdB = windowB?.window_id;
  windowDigests.a = windowDigest(windowIdA);
  windowDigests.b = windowDigest(windowIdB);
  secrets.push(windowIdA, windowIdB);
  checks.fixture_windows_enumerated = Boolean(windowA && windowB);
  checks.fixture_processes_independent = Boolean(windowA && windowB && windowA.process_id === metaA.pid && windowB.process_id === metaB.pid && metaA.pid !== metaB.pid);
  checks.fixture_window_ids_distinct = typeof windowIdA === 'string' && typeof windowIdB === 'string' && windowIdA !== windowIdB;
  checks.fixture_meta_ids_canonical = typeof metaA.windowId === 'string' && /^win32:[1-9][0-9]*$/.test(metaA.windowId) && typeof metaB.windowId === 'string' && /^win32:[1-9][0-9]*$/.test(metaB.windowId);
  if (!windowA?.rect || !windowB?.rect || !windowIdA || !windowIdB) throw new Error('fixture window rectangles or canonical ids unavailable');

  const size = await system.getScreenSize();
  await system.switchWindowById(windowIdA);
  checks.setup_foreground_a = (await waitForForegroundIdentity(windowIdA)) !== null;
  const initialFixtureA = await waitForState(fixtureA, state => state.text === initialA);
  const initialFixtureB = await waitForState(fixtureB, state => state.text === '');
  checks.fixture_initial_states = initialFixtureA.text === initialA && initialFixtureB.text === '';

  originalTypeText = system.typeText.bind(system);
  system.typeText = async (...args) => {
    const call = {
      expectedWindowIdDigest: windowDigest(args[4]),
      textLength: typeof args[0] === 'string' ? args[0].length : 0,
      threw: false,
      errorCode: null,
    };
    if (activeTypeObservation !== null) {
      activeTypeObservation.counters.typeCalls++;
      activeTypeObservation.calls.push(call);
    }
    try {
      return await originalTypeText(...args);
    } catch (error) {
      call.threw = true;
      call.errorCode = error instanceof Error && /\[focus-gate-blocked\]/.test(error.message) ? 'focus-gate-blocked' : 'unexpected-error';
      throw error;
    }
  };

  for (const scenarioId of DSS_AB_SCENARIOS) {
    for (let run = 1; run <= RUNS_PER_SCENARIO; run++) {
      const arms = run === 1 ? ['control', 'dss'] : ['dss', 'control'];
      for (const arm of arms) {
        await runArmScenario({ scenarioId, arm, run, fixtureA, fixtureB, metaA, metaB, windowIdA, windowIdB, size });
      }
    }
  }

  validateDssAbRunRows(rows);
  const comparisons = DSS_AB_SCENARIOS.map(scenarioId => compareDssAbScenario(rows, scenarioId));
  const comparisonVerdict = judgeDssAbComparisons(comparisons);
  checks.paired_row_count = rows.length === DSS_AB_SCENARIOS.length * RUNS_PER_SCENARIO * 2;
  checks.all_rows_ok = rows.every(row => row.ok);
  checks.all_scenarios_pass = comparisonVerdict === 'PASS';
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;
  checks.control_has_no_decision_evidence = rows.filter(row => row.arm === 'control').every(row => row.decisionEvaluations === 0 && row.decisionDigest === null);
  checks.dss_snapshots_verified = runRecords.filter(row => row.arm === 'dss').every(row => row.decisionSnapshotVerified === true);
  checks.decision_counts_consistent = rows.every(row => row.decisionEvaluations === row.allowed + row.denied + row.escalated);

  const manifest = JSON.parse(readFileSync(join(ROOT, 'dist', '.manifest.json'), 'utf8'));
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    scope: 'production buildAutonomyStack/createExecute DSS paired A/B across two independent Windows fixtures',
    fixturePids: [metaA.pid, metaB.pid],
    windowDigests,
    distManifestSha256: sha256(readFileSync(join(ROOT, 'dist', '.manifest.json'))),
    distContentDigest: manifest.contentDigest ?? manifest.digest ?? null,
    nodeVersion: process.version,
    platform: process.platform,
    checks,
    observations,
    rows,
    comparisons,
    armSummaries: {
      control: summarizeDssAbArm(rows, 'control'),
      dss: summarizeDssAbArm(rows, 'dss'),
    },
    rowsEvidenceDigest: dssAbEvidenceDigest(rows),
    remoteFetchAttempts,
    boundary: {
      realWindowsFixtures: true,
      independentFixtureProcesses: true,
      crossApplication: true,
      crossScreen: true,
      productionAutonomyStack: true,
      productionCreateExecute: true,
      autonomousLoop: false,
      toolWrapperExercised: false,
      temporaryKeyAndMmapDir: true,
      zeroNetwork: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  report.evidenceDigest = sha256(canonicalJson(report));
} catch (error) {
  report = {
    status: 'FAIL',
    scope: 'production buildAutonomyStack/createExecute DSS paired A/B across two independent Windows fixtures',
    error: safeError(error, secrets),
    checks,
    observations,
    rows,
    remoteFetchAttempts,
    boundary: {
      realWindowsFixtures: true,
      independentFixtureProcesses: true,
      crossApplication: true,
      crossScreen: true,
      productionAutonomyStack: true,
      productionCreateExecute: true,
      autonomousLoop: false,
      toolWrapperExercised: false,
      temporaryKeyAndMmapDir: true,
      zeroNetwork: remoteFetchAttempts.length === 0,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  report.evidenceDigest = sha256(canonicalJson(report));
} finally {
  for (const fixture of fixtures) {
    try { writeFileSync(fixture.stopPath, 'stop'); } catch { /* best effort */ }
  }
  try {
    const exits = await Promise.race([
      Promise.all(fixtures.map(fixture => fixture.exited)),
      new Promise(resolve => setTimeout(() => resolve(null), 3_000)),
    ]);
    cleanup.fixturesExited = exits !== null && exits.every(exit => exit !== null);
    if (exits === null) {
      for (const fixture of fixtures) if (fixture.child.exitCode === null) fixture.kill();
    }
  } catch { /* best effort */ }
  try {
    if (system && windowDigests.a !== null && windowDigests.b !== null) {
      const deadline = Date.now() + 3_000;
      let residual = null;
      while (Date.now() < deadline) {
        const listed = await system.listWindows();
        residual = listed.windows.filter(item => [windowDigests.a, windowDigests.b].includes(windowDigest(item.window_id))).length;
        if (residual === 0) break;
        await sleep(100);
      }
      cleanup.residualFixtureWindows = residual;
    }
  } catch { /* backend may already be unavailable */ }
  if (originalFetch !== undefined) {
    globalThis.fetch = originalFetch;
    cleanup.fetchRestored = true;
  }
  if (system && originalTypeText !== undefined) system.typeText = originalTypeText;
  try { await backend?.stopBackend(); cleanup.backendStopped = true; } catch { /* best effort */ }
  try { rmSync(temp, { recursive: true, force: true }); cleanup.tempRemoved = true; } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.status = report.status === 'PASS' && cleanup.fixturesExited === true && cleanup.residualFixtureWindows === 0 &&
      cleanup.tempRemoved === true && cleanup.backendStopped === true && cleanup.fetchRestored === true && remoteFetchAttempts.length === 0 ? 'PASS' : 'FAIL';
    delete report.evidenceDigest;
    report.evidenceDigest = sha256(canonicalJson(report));
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  process.exitCode = report?.status === 'PASS' ? 0 : 1;
}
