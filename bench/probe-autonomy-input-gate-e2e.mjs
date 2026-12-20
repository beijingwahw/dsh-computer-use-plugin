#!/usr/bin/env node
// Production autonomy-loop probe for exact target binding after a focus steal.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../dist/dialects/canonical.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'autonomy-input-gate-e2e', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-autonomy-input-gate-'));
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
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').slice(0, 500);
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixtureCode({ metaPath, statePath, stopPath, title, background }) {
  return [
    'import ctypes, json, os, pathlib, time, tkinter as tk',
    'from ctypes import wintypes',
    `meta = pathlib.Path(${JSON.stringify(metaPath)})`,
    `state = pathlib.Path(${JSON.stringify(statePath)})`,
    `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
    `title = ${JSON.stringify(title)}`,
    `background = ${JSON.stringify(background)}`,
    'root = tk.Tk(); root.title(title); root.geometry("640x360+80+80"); root.configure(bg=background)',
    'value = tk.StringVar(); entry = tk.Entry(root, textvariable=value, font=("Segoe UI", 24), justify="center", insertwidth=0, highlightthickness=0)',
    'entry.pack(expand=True, fill="both", padx=40, pady=90)',
    'u = ctypes.WinDLL("user32", use_last_error=True)',
    'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
    'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
    'window_id = f"win32:{hwnd(root)}"',
    'root.lift(); root.focus_force(); entry.focus_set(); root.update()',
    'meta_tmp = meta.with_suffix(".tmp"); meta_tmp.write_text(json.dumps({"pid": os.getpid(), "windowId": window_id})); os.replace(meta_tmp, meta)',
    'deadline = time.time() + 120',
    'while time.time() < deadline and not stop.exists():',
    '    root.update(); text = value.get()',
    '    state_tmp = state.with_suffix(".tmp"); state_tmp.write_text(json.dumps({"pid": os.getpid(), "windowId": window_id, "text": text, "updatedAt": time.time()})); os.replace(state_tmp, state)',
    '    time.sleep(0.02)',
    'root.destroy()',
  ].join('\n');
}

function spawnFixture(name, title, background) {
  const metaPath = join(temp, `${name}-meta.json`);
  const statePath = join(temp, `${name}-state.json`);
  const stopPath = join(temp, `${name}-stop`);
  const child = childProcess.spawn(PYTHON, ['-u', '-c', fixtureCode({ metaPath, statePath, stopPath, title, background })], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { name, metaPath, statePath, stopPath, child, exited, stderr: () => stderr };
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

let backend;
let system;
let report;
let originalFetch;
let originalTypeText;
let pendingSteal = null;
let stealIdentity = null;
const fixtures = [];
const checks = {};
const observations = { decisions: [], typeCalls: [] };
const cleanup = { fixturesExited: false, residualFixtureWindows: null, tempRemoved: false };
const remoteFetchAttempts = [];
const secrets = [];

try {
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows fixtures');
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);

  const titleA = `D-Autonomy Input A ${process.pid}`;
  const titleB = `D-Autonomy Input B ${process.pid}`;
  const fixtureA = spawnFixture('a', titleA, '#dbeafe');
  const fixtureB = spawnFixture('b', titleB, '#fed7aa');
  fixtures.push(fixtureA, fixtureB);
  const [metaA, metaB] = await Promise.all([waitForMeta(fixtureA), waitForMeta(fixtureB)]);
  secrets.push(metaA['windowId'], metaB['windowId'], titleA, titleB);

  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  const { Config } = await import('../dist/config.js');
  const { buildAutonomyStack, createExecute, runAutonomousLoop, GoalStateMachine } = await import('../dist/autonomy/index.js');
  const { ObservationActionLedger } = await import('../dist/autonomy/observationAction.js');
  const { ObservationActionBudget } = await import('../dist/autonomy/observationBudget.js');
  const { dhash } = await import('../dist/perceptualHash.js');
  const { default: sharp } = await import('sharp');

  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    let hostname = '';
    try { hostname = new URL(raw).hostname.toLowerCase(); } catch { /* malformed stays blocked */ }
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
    if (!loopback) {
      remoteFetchAttempts.push(String(raw));
      throw new Error(`probe forbids non-loopback fetch: ${String(raw)}`);
    }
    return originalFetch(input, init);
  };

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
  }));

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
  secrets.push(windowIdA, windowIdB);
  checks.fixture_windows_enumerated = Boolean(windowA && windowB);
  checks.fixture_processes_independent = Boolean(windowA && windowB && windowA.process_id === metaA.pid && windowB.process_id === metaB.pid && metaA.pid !== metaB.pid);
  checks.fixture_window_ids_distinct = typeof windowIdA === 'string' && typeof windowIdB === 'string' && windowIdA !== windowIdB;
  if (!windowA?.rect || !windowB?.rect || !windowIdA || !windowIdB) throw new Error(`fixture window rectangles unavailable; inventory=${inventory.windows.length}, foundA=${Boolean(windowA)}, foundB=${Boolean(windowB)}`);

  const size = await system.getScreenSize();
  const ledger = new ObservationActionLedger({ maxRecords: 16, maxFrames: 32 });
  const budget = new ObservationActionBudget({ maxActions: 8, maxMs: 60_000, maxNoGain: 3 });
  const capture = async () => backend.captureCleanPng();
  const imageSize = async buffer => {
    const metadata = await sharp(buffer).metadata();
    return { width: metadata.width ?? 0, height: metadata.height ?? 0 };
  };
  const waitForForegroundIdentity = async (windowId, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const identity = await system.getForegroundWindowIdentity();
      if (identity?.windowId === windowId) return identity;
      await sleep(50);
    }
    return null;
  };

  await system.switchWindowById(windowIdA);
  const setupIdentity = await waitForForegroundIdentity(windowIdA);
  checks.setup_foreground_a = setupIdentity !== null;

  const marker = `AUTONOMY-INPUT-${process.pid}`;
  secrets.push(marker);
  const initialA = await waitForState(fixtureA, state => state.text === '');
  const initialB = await waitForState(fixtureB, state => state.text === '');
  checks.fixture_initial_empty = initialA.text === '' && initialB.text === '';

  const spec = { goal: 'autonomy input gate probe', successCriteria: ['never'], maxSteps: 4, timeBudgetSec: 30 };
  const goal = new GoalStateMachine(spec, () => Date.now());
  const deps = {
    capture,
    imageSize,
    dhashOf: async buffer => dhash(buffer),
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => Date.now(),
    sleep,
    targetWindowId: windowIdB,
    observationActions: ledger,
    observationBudget: budget,
    beforePerceive: async () => {
      if (pendingSteal !== null) {
        await pendingSteal;
        pendingSteal = null;
      }
    },
  };
  const stack = buildAutonomyStack(Config({
    autonomyEnabled: true,
    autonomyMaxSteps: 4,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign,sensitive',
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    autonomySurfaceDirector: false,
    autonomyEvidenceGraph: false,
    autonomyUiaPerception: false,
    autonomyVlmWhenUncertain: false,
    enableProphecy: false,
    enableSelfModel: false,
    enableEpistemicGate: false,
    enableOcr: false,
    enableJournal: false,
    enableUIMemory: false,
    enableRiskGate: false,
    enableApprovalGate: false,
    gridDivisions: 0,
    compressWidth: 1280,
    jpegQuality: 92,
    actionSettleMs: 50,
    autonomyObservationWindowSwitch: true,
    autonomyObservationActionLedger: true,
    autonomyObservationActionBudget: true,
  }), deps);
  const rawExecute = createExecute({ ...deps, spec, width: size.width, height: size.height });
  const execute = async action => {
    const outcome = await rawExecute(action);
    observations.executions ??= [];
    observations.executions.push({
      kind: action.kind,
      outcome: outcome.outcome,
      physicalDispatches: outcome.physicalDispatches ?? null,
      dispatchFreshness: outcome.dispatchFreshness ?? null,
      noteCode: typeof outcome.note === 'string' && outcome.note.includes('[focus-gate-blocked]') ? 'focus-gate-blocked' : typeof outcome.note === 'string' ? 'other' : null,
      observationEvidence: outcome.observationEvidence ?? null,
    });
    return outcome;
  };
  execute.dispatchFreshnessBoundary = rawExecute.dispatchFreshnessBoundary;
  execute.releaseInputHolds = rawExecute.releaseInputHolds;

  const actions = [
    { kind: 'switch_window', payload: { windowId: windowIdB }, rationale: '精确切到目标 fixture', expectedEffect: 'foreground', utility: 0.9, riskTier: 'sensitive' },
    { kind: 'type', payload: { text: marker, clear_first: true }, rationale: '向已绑定目标输入标记', expectedEffect: 'text', utility: 0.8, riskTier: 'benign' },
    { kind: 'escalate', payload: {}, rationale: '输入被拒绝后停止探针', expectedEffect: 'none', utility: 0, riskTier: 'benign' },
  ];
  let decisionIndex = 0;
  const policy = {
    decide: async () => {
      const action = actions[decisionIndex++];
      observations.decisions.push(action.kind);
      return { action, uncertain: false, degraded: false };
    },
  };
  const onStep = step => {
    if (step.action.kind === 'switch_window' && pendingSteal === null) {
      pendingSteal = (async () => {
        await system.switchWindowById(windowIdA);
        await sleep(100);
        stealIdentity = await system.getForegroundWindowIdentity();
      })();
    }
  };

  originalTypeText = system.typeText.bind(system);
  system.typeText = async (...args) => {
    const call = { expectedWindowIdDigest: windowDigest(args[4]), textLength: typeof args[0] === 'string' ? args[0].length : 0, threw: false, errorCode: null };
    observations.typeCalls.push(call);
    try {
      return await originalTypeText(...args);
    } catch (error) {
      call.threw = true;
      call.errorCode = error instanceof Error && /\[focus-gate-blocked\]/.test(error.message) ? 'focus-gate-blocked' : 'unexpected-error';
      throw error;
    }
  };

  const result = await runAutonomousLoop({ ...stack, goal, execute, policy, onStep }, { maxSteps: 4, settleMs: 50 });
  const afterA = await readState(fixtureA);
  const afterB = await readState(fixtureB);
  const switchStep = result.trajectory.find(step => step.action.kind === 'switch_window');
  const typeStep = result.trajectory.find(step => step.action.kind === 'type');
  const escalateStep = result.trajectory.find(step => step.action.kind === 'escalate');
  const ledgerSnapshot = ledger.snapshot();
  const budgetSnapshot = budget.snapshot();
  const activeTargetDigest = windowDigest(deps.activeTargetWindowId?.());
  const switchRecords = ledgerSnapshot.records.filter(record => record.kind === 'switch_window');
  const typeCall = observations.typeCalls[0];
  const typeExecution = observations.executions?.find(item => item.kind === 'type');

  checks.switch_step_executed = switchStep?.physicalDispatches === 1 && switchStep?.observationEvidence?.handoff === 'verified';
  checks.switch_step_dispatched_once = switchStep?.physicalDispatches === 1;
  checks.switch_step_handoff_verified = switchStep?.observationEvidence?.handoff === 'verified';
  checks.focus_steal_foreground_a = stealIdentity?.windowId === windowIdA;
  checks.active_target_remains_b = activeTargetDigest === windowDigest(windowIdB);
  checks.type_call_expected_b = typeCall?.expectedWindowIdDigest === windowDigest(windowIdB);
  checks.type_call_focus_gate_blocked = typeCall?.threw === true && typeCall?.errorCode === 'focus-gate-blocked';
  checks.type_step_error = typeStep?.outcome === 'error';
  checks.type_execution_note_focus_gate = typeExecution?.noteCode === 'focus-gate-blocked';
  checks.type_step_zero_known_dispatch = typeStep?.physicalDispatches === undefined || typeStep?.physicalDispatches === 0;
  checks.fixture_text_unchanged = afterA?.text === initialA.text && afterB?.text === initialB.text;
  checks.ledger_one_switch = switchRecords.length === 1 && switchRecords[0]?.observationEvidence?.handoff === 'verified';
  checks.budget_one_switch = budgetSnapshot.byKind.switch_window === 1 && budgetSnapshot.usedActions === 1;
  checks.policy_escalated = escalateStep?.action.kind === 'escalate' && result.escalated === true;
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;

  const stepSummary = step => step === undefined ? null : {
    kind: step.action.kind,
    outcome: step.outcome,
    physicalDispatches: step.physicalDispatches ?? null,
    noteCode: typeof step.note === 'string' && step.note.includes('[focus-gate-blocked]') ? 'focus-gate-blocked' : typeof step.note === 'string' ? 'other' : null,
    observationEvidence: step.observationEvidence ?? null,
  };
  observations.trajectory = result.trajectory.map(stepSummary);
  observations.stealIdentity = identitySummary(stealIdentity);
  observations.activeTargetWindowDigest = activeTargetDigest;
  observations.fixture = { a: { ...textSummary(afterA?.text), pid: metaA.pid, windowDigest: windowDigest(windowIdA) }, b: { ...textSummary(afterB?.text), pid: metaB.pid, windowDigest: windowDigest(windowIdB) } };
  observations.ledger = ledgerSnapshot;
  observations.budget = budgetSnapshot;
  observations.result = { phase: result.phase, steps: result.steps, escalated: result.escalated, escalateReason: result.escalateReason ?? null };

  const manifest = JSON.parse(readFileSync(join(ROOT, 'dist', '.manifest.json'), 'utf8'));
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    scope: 'production buildAutonomyStack/runAutonomousLoop/createExecute input target binding after deterministic focus steal',
    fixturePids: [metaA.pid, metaB.pid],
    windowDigests: { a: windowDigest(windowIdA), b: windowDigest(windowIdB) },
    distManifestSha256: sha256(readFileSync(join(ROOT, 'dist', '.manifest.json'))),
    distContentDigest: manifest.contentDigest ?? manifest.digest ?? null,
    nodeVersion: process.version,
    platform: process.platform,
    checks,
    observations,
    remoteFetchAttempts,
    boundary: {
      realWindowsFixtures: true,
      independentFixtureProcesses: true,
      userWindowsTargeted: false,
      productionAutonomyLoop: true,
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
    scope: 'production buildAutonomyStack/runAutonomousLoop/createExecute input target binding after deterministic focus steal',
    error: safeError(error, secrets),
    checks,
    observations,
    remoteFetchAttempts,
    boundary: { realWindowsFixtures: true, userWindowsTargeted: false, zeroNetwork: remoteFetchAttempts.length === 0, crossPlatform: false, topLevelGoalComplete: false },
  };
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
    if (system && report?.windowDigests) {
      const listed = await system.listWindows();
      cleanup.residualFixtureWindows = listed.windows.filter(item => [windowDigest(item.window_id)].some(digest => digest === report.windowDigests.a || digest === report.windowDigests.b)).length;
    }
  } catch { /* backend may already be unavailable */ }
  if (report) {
    report.cleanup = cleanup;
    report.status = report.status === 'PASS' && cleanup.fixturesExited === true && cleanup.residualFixtureWindows === 0 && remoteFetchAttempts.length === 0 ? 'PASS' : 'FAIL';
    delete report.evidenceDigest;
    report.evidenceDigest = sha256(canonicalJson(report));
  }
  globalThis.fetch = originalFetch;
  if (system && originalTypeText) system.typeText = originalTypeText;
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { rmSync(temp, { recursive: true, force: true }); cleanup.tempRemoved = true; } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.status = report.status === 'PASS' && cleanup.tempRemoved === true ? 'PASS' : 'FAIL';
    delete report.evidenceDigest;
    report.evidenceDigest = sha256(canonicalJson(report));
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));

}

