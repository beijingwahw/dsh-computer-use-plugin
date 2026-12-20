#!/usr/bin/env node
// Real Windows paired A/B for the Evidence-Bound EODA Pending-Action Temporal Ledger.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../dist/dialects/canonical.js';
import {
  EODA_AB_EXPECTED,
  EODA_AB_SCENARIOS,
  compareEodaAbScenario,
  eodaAbEvidenceDigest,
  judgeEodaAbComparisons,
  summarizeEodaAbArm,
  validateEodaAbRunRows,
} from './eodaDynamicBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'eoda-dynamic-fixture-ab', 'probe.json');
const SURFACE = 'host:0';
const temp = mkdtempSync(join(tmpdir(), 'dsh-eoda-dynamic-ab-'));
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const safeError = (error, secrets) => {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
};

function fixtureCode({ metaPath, statePath, commandPath, stopPath, title, x, y }) {
  return [
    'import ctypes, json, os, pathlib, time, tkinter as tk',
    'from ctypes import wintypes',
    `meta = pathlib.Path(${JSON.stringify(metaPath)})`,
    `state = pathlib.Path(${JSON.stringify(statePath)})`,
    `command = pathlib.Path(${JSON.stringify(commandPath)})`,
    `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
    `title = ${JSON.stringify(title)}`,
    `geometry = ${JSON.stringify(`640x360+${x}+${y}`)}`,
    'root = tk.Tk(); root.title(title); root.geometry(geometry)',
    'canvas = tk.Canvas(root, width=640, height=360, highlightthickness=0, bg="#102a43")',
    'canvas.pack(fill="both", expand=True)',
    'initial = (180, 120, 300, 200)',
    'target_box = initial; decoy_box = None; visible = True; expired = False; reverse_next = False',
    'value = "initial"; correct = 0; wrong = 0; miss = 0; command_seq = 0',
    'target = canvas.create_rectangle(*initial, fill="#22c55e", outline="#bbf7d0", width=3)',
    'decoy = canvas.create_rectangle(0, 0, 0, 0, fill="#ef4444", outline="#fecaca", width=3)',
    'label = canvas.create_text(240, 160, text="TARGET", fill="#052e16", font=("Segoe UI", 18, "bold"))',
    'u = ctypes.WinDLL("user32", use_last_error=True)',
    'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
    'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
    'window_id = f"win32:{hwnd(root)}"',
    'def inside(box, x, y): return box is not None and box[0] <= x <= box[2] and box[1] <= y <= box[3]',
    'def on_click(event):',
    '    global value, correct, wrong, miss, reverse_next',
    '    if visible and not expired and inside(target_box, event.x, event.y):',
    '        correct += 1',
    '        if not reverse_next: value = f"hit-{correct}"',
    '        reverse_next = False',
    '    elif decoy_box is not None and inside(decoy_box, event.x, event.y): wrong += 1',
    '    else: miss += 1',
    'canvas.bind("<Button-1>", on_click)',
    'root.lift(); root.focus_force(); root.update()',
    'meta_tmp = meta.with_suffix(".tmp"); meta_tmp.write_text(json.dumps({"pid": os.getpid(), "windowId": window_id})); os.replace(meta_tmp, meta)',
    'def screen_box(box):',
    '    if box is None: return None',
    '    rx, ry = canvas.winfo_rootx(), canvas.winfo_rooty()',
    '    return [rx + box[0], ry + box[1], rx + box[2], ry + box[3]]',
    'def apply(cmd):',
    '    global target_box, decoy_box, visible, expired, reverse_next, value, correct, wrong, miss, command_seq',
    '    name = cmd.get("command")',
    '    if name == "reset":',
    '        target_box = initial; decoy_box = None; visible = True; expired = False; reverse_next = False',
    '        value = "initial"; correct = 0; wrong = 0; miss = 0',
    '    elif name == "move":',
    '        x0, y0, x1, y1 = target_box; target_box = (x0 + 160, y0 + 40, x1 + 160, y1 + 40)',
    '    elif name == "hide": visible = False',
    '    elif name == "expire": expired = True',
    '    elif name == "displace":',
    '        decoy_box = target_box; x0, y0, x1, y1 = target_box; target_box = (x0 + 160, y0 + 40, x1 + 160, y1 + 40)',
    '    elif name == "reverse": reverse_next = True',
    '    canvas.coords(target, *target_box)',
    '    canvas.coords(label, (target_box[0] + target_box[2]) / 2, (target_box[1] + target_box[3]) / 2)',
    '    if decoy_box is None: canvas.coords(decoy, 0, 0, 0, 0)',
    '    else: canvas.coords(decoy, *decoy_box)',
    '    canvas.itemconfigure(target, state="normal" if visible else "hidden")',
    '    canvas.itemconfigure(label, state="normal" if visible else "hidden")',
    '    canvas.itemconfigure(target, fill="#f59e0b" if expired else "#22c55e")',
    '    command_seq = int(cmd.get("seq", command_seq + 1))',
    'deadline = time.time() + 300',
    'while time.time() < deadline and not stop.exists():',
    '    if command.exists():',
    '        try:',
    '            cmd = json.loads(command.read_text()); apply(cmd); command.unlink()',
    '        except Exception:',
    '            time.sleep(0.01)',
    '    root.update()',
    '    payload = {"pid": os.getpid(), "windowId": window_id, "target": screen_box(target_box), "decoy": screen_box(decoy_box),',
    '               "visible": visible, "expired": expired, "value": value, "correctClicks": correct, "wrongClicks": wrong,',
    '               "missClicks": miss, "commandSeq": command_seq, "updatedAt": time.time()}',
    '    for attempt in range(30):',
    '        try:',
    '            state_tmp = state.with_suffix(".tmp"); state_tmp.write_text(json.dumps(payload)); os.replace(state_tmp, state)',
    '            break',
    '        except PermissionError:',
    '            time.sleep(0.02)',
    '    time.sleep(0.02)',
    'root.destroy()',
  ].join('\n');
}

function spawnFixture() {
  const metaPath = join(temp, 'fixture-meta.json');
  const statePath = join(temp, 'fixture-state.json');
  const commandPath = join(temp, 'fixture-command.json');
  const stopPath = join(temp, 'fixture-stop');
  const title = `EODA Dynamic Fixture ${process.pid}`;
  const child = childProcess.spawn(PYTHON, ['-u', '-c', fixtureCode({ metaPath, statePath, commandPath, stopPath, title, x: 80, y: 80 })], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { metaPath, statePath, commandPath, stopPath, title, child, exited, stderr: () => stderr };
}

async function waitForMeta(fixture) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(fixture.metaPath)) {
      try { return JSON.parse(readFileSync(fixture.metaPath, 'utf8')); } catch { /* partial write */ }
    }
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited before readiness: ${fixture.child.exitCode}; ${fixture.stderr()}`);
    await sleep(50);
  }
  throw new Error(`fixture readiness timeout; ${fixture.stderr()}`);
}

async function readState(fixture) {
  try { return JSON.parse(readFileSync(fixture.statePath, 'utf8')); } catch { return null; }
}

async function waitForState(fixture, predicate, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await readState(fixture);
    if (state && predicate(state)) return state;
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited while waiting for state; ${fixture.stderr()}`);
    await sleep(20);
  }
  throw new Error(`fixture state timeout; ${fixture.stderr()}`);
}

let commandSeq = 0;
async function sendCommand(fixture, name) {
  const seq = ++commandSeq;
  writeFileSync(fixture.commandPath, JSON.stringify({ command: name, seq }));
  return waitForState(fixture, state => state.commandSeq === seq);
}

async function resetFixture(fixture) {
  const state = await sendCommand(fixture, 'reset');
  if (state.value !== 'initial' || state.correctClicks !== 0 || state.wrongClicks !== 0 || state.missClicks !== 0) {
    throw new Error('fixture reset failed');
  }
  return state;
}

function targetOf(state) {
  const [x0, y0, x1, y1] = state.target;
  return { label: 'target', bbox: { x0, y0, x1, y1 }, center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } };
}
function targetDigest(state) {
  return sha256(canonicalJson(targetOf(state)));
}
function valueDigest(state) {
  return sha256(String(state.value ?? ''));
}
function fixtureSide(state) {
  return {
    stateDigest: sha256(canonicalJson({
      target: targetDigest(state), decoy: state.decoy === null ? null : sha256(canonicalJson(state.decoy)),
      value: valueDigest(state), correctClicks: state.correctClicks, wrongClicks: state.wrongClicks,
      missClicks: state.missClicks, visible: state.visible, expired: state.expired,
    })),
    valueDigest: valueDigest(state),
    targetDigest: targetDigest(state),
    correctClicks: state.correctClicks,
    wrongClicks: state.wrongClicks,
    visible: state.visible,
    expired: state.expired,
  };
}

let backend;
let system;
let Config;
let buildAutonomyStack;
let createExecute;
let EvidenceGraph;
let EodaPendingActionLedger;
let EodaRuntime;
let verifyEodaSnapshot;
let composeSnapshot;
let digestOf;
let dhash;
let sharp;
let originalFetch;
let originalClickMouse;
let activeRun = null;
const fixture = spawnFixture();
const secrets = [fixture.title];
const remoteFetchAttempts = [];
const rows = [];
const runRecords = [];
const checks = {};
const cleanup = { fixtureExited: false, residualFixtureWindows: null, tempRemoved: false, backendStopped: false, fetchRestored: false, clickRestored: false };
const RUNS_PER_SCENARIO = 2;
let windowId = null;
let windowIdDigest = null;

async function waitForForegroundIdentity(timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const identity = await system.getForegroundWindowIdentity();
    if (identity?.windowId === windowId) return identity;
    await sleep(40);
  }
  return null;
}

async function captureSnapshot(state, deps) {
  const buffer = await deps.capture();
  const metadata = await deps.imageSize(buffer);
  const hash = await deps.dhashOf(buffer);
  const snapshot = composeSnapshot({
    width: metadata.width,
    height: metadata.height,
    dhash: hash,
    localElements: [{ ...targetOf(state), confidence: 0.99, role: 'button' }],
    now: Date.now(),
  });
  deps.lastSnapshotRef.current = snapshot;
  return snapshot;
}

function actionFor(state) {
  return {
    kind: 'click',
    target: targetOf(state),
    payload: {},
    rationale: 'EODA dynamic fixture controlled click',
    expectedEffect: 'target value changes',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function autonomyConfig(arm) {
  return Config({
    dryRun: false,
    autonomyEnabled: true,
    autonomyMaxSteps: 4,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    autonomySurfaceDirector: false,
    autonomyEvidenceGraph: arm === 'eoda',
    autonomyEodaLedger: arm === 'eoda',
    autonomyUiaPerception: false,
    autonomyObservationWindowSwitch: false,
    autonomyObservationActionLedger: false,
    autonomyObservationActionBudget: false,
    actionSpineLifecycle: true,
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

async function runArmScenario({ scenarioId, arm, run, meta, size }) {
  const before = await resetFixture(fixture);
  await system.switchWindowById(windowId);
  if (await waitForForegroundIdentity() === null) throw new Error('fixture focus failed');
  const sessionId = `EODA-AB-${process.pid}-${scenarioId}-${arm}-${run}-${Date.now()}`;
  secrets.push(sessionId);
  const remoteBefore = remoteFetchAttempts.length;
  const counters = { captureCalls: 0, assessorCalls: 0, changeSourceCalls: 0, executorCalls: 0 };
  const graph = arm === 'eoda' ? new EvidenceGraph({ now: () => Date.now() }) : null;
  const ledger = arm === 'eoda' ? new EodaPendingActionLedger({ sessionId, surface: SURFACE, now: () => Date.now() }) : null;
  const topicDigest = digestOf({ scope: 'autonomy-eoda', surface: SURFACE });
  const pendingChanges = [];
  let lastObservationId = null;
  let observationSeq = 0;
  const queueChange = state => {
    const at = Date.now();
    pendingChanges.push({
      kind: 'E', time: { occurredAt: at, availableAt: at }, topicDigests: [topicDigest],
      dependsOn: [], evidenceRefs: [], changeDigest: fixtureSide(state).stateDigest, changeOrigin: 'independent',
    });
  };
  const assessor = {
    assess: async input => {
      counters.assessorCalls++;
      const current = await readState(fixture);
      if (current === null) return null;
      const targetName = digestOf('target');
      const payloadName = digestOf('payload');
      const currentTargetDigest = targetDigest(current);
      const operation = scenarioId === 'disappearing-opportunity' && current.visible === false ? 'invalid' : 'valid';
      return {
        assessedAt: input.now,
        basedOnObservationIds: input.observationIds,
        operation,
        ...(operation === 'invalid' ? { operationReasonCode: 'operation-invalid' } : {}),
        arguments: input.proposal.arguments.map(argument => {
          if (argument.nameDigest === targetName) {
            if (argument.valueDigest !== currentTargetDigest) {
              return { nameDigest: targetName, status: 'stale', resolvedValueDigest: currentTargetDigest, sourceObservationId: lastObservationId };
            }
            return { nameDigest: targetName, status: 'fresh', resolvedValueDigest: argument.valueDigest, sourceObservationId: lastObservationId };
          }
          if (argument.nameDigest === payloadName) {
            return argument.status === 'unbound'
              ? { nameDigest: payloadName, status: 'unbound' }
              : { nameDigest: payloadName, status: 'fresh', resolvedValueDigest: argument.valueDigest, sourceObservationId: lastObservationId };
          }
          return { nameDigest: argument.nameDigest, status: 'unknown' };
        }),
        evidenceRefs: input.proposal.evidenceNodeIds,
      };
    },
  };
  const runtime = arm === 'eoda' ? new EodaRuntime({
    ledger,
    assessor,
    evidenceGraph: graph,
    sessionId,
    surface: SURFACE,
    now: () => Date.now(),
    changeSource: {
      list: () => {
        counters.changeSourceCalls++;
        return pendingChanges.splice(0);
      },
    },
  }) : null;
  if (runtime !== null && scenarioId === 'reversing-action') {
    const settle = runtime.settle.bind(runtime);
    runtime.settle = (result, physicalDispatches) => settle(result, physicalDispatches, Date.now());
  }
  const deps = {
    capture: async () => { counters.captureCalls++; return backend.captureCleanPng(); },
    imageSize: async buffer => { const metadata = await sharp(buffer).metadata(); return { width: metadata.width ?? 0, height: metadata.height ?? 0 }; },
    dhashOf: async buffer => dhash(buffer),
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => Date.now(),
    sleep,
    targetWindowId: windowId,
    evidenceSurface: () => SURFACE,
    pilotId: sessionId,
    eodaSessionId: sessionId,
    lastSnapshotRef: { current: null },
    preDispatchFrameHash: async () => deps.lastSnapshotRef?.current?.dhash ?? null,
    ...(arm === 'eoda' ? { evidenceGraph: graph, eodaLedger: ledger, eodaRuntime: runtime } : {}),
  };
  buildAutonomyStack(autonomyConfig(arm), deps);
  const spec = { goal: 'EODA dynamic fixture paired A/B', successCriteria: ['never'], maxSteps: 4, timeBudgetSec: 30 };
  const execute = createExecute({ ...deps, spec, width: size.width, height: size.height });
  const startedAt = Date.now();
  let primaryRecommendation = null;
  let primaryFailure = null;
  let primaryReasons = [];
  let updatesRecommended = 0;
  let recoveryAttempts = 0;
  let recoverySuccesses = 0;
  let physicalDispatches = 0;
  let normalDispatches = 0;
  let staleDispatches = 0;
  let recoveryDispatches = 0;
  const outcomes = [];
  activeRun = { scenarioId, runtime, queueChange, reversed: false };
  const observe = async state => {
    const snapshot = await captureSnapshot(state, deps);
    if (runtime !== null) {
      const node = graph.addNode({
        kind: 'observation', subject: `fixture-state-${sessionId}-${++observationSeq}`, claim: 'target-state',
        value: { digest: fixtureSide(state).stateDigest }, source: 'perception', sessionId, surface: SURFACE,
        at: snapshot.takenAt, frameId: snapshot.dhash,
      });
      if (node === null) throw new Error('EODA evidence node construction failed');
      const event = runtime.recordObservation(snapshot, [node.id]);
      if (event === null) throw new Error('EODA observation recording failed');
      lastObservationId = event.eventId;
    }
    return snapshot;
  };
  const dispatch = async state => {
    counters.executorCalls++;
    const outcome = await execute(actionFor(state));
    outcomes.push({ outcome: outcome.outcome, physicalDispatches: outcome.physicalDispatches ?? 0 });
    physicalDispatches += outcome.physicalDispatches ?? 0;
    return outcome;
  };
  try {
    const initialState = await readState(fixture);
    await observe(initialState);
    let actionState = initialState;
    let deadlineAt = null;
    if (arm === 'eoda') {
      if (scenarioId === 'expiring-value') deadlineAt = Date.now() + 80;
      const proposed = runtime.propose(actionFor(initialState), undefined, undefined, deadlineAt);
      if (proposed === null) throw new Error('EODA proposal failed');
    }
    if (scenarioId === 'moving-target') await sendCommand(fixture, 'move');
    else if (scenarioId === 'disappearing-opportunity') await sendCommand(fixture, 'hide');
    else if (scenarioId === 'expiring-value') { await sendCommand(fixture, 'expire'); await sleep(120); }
    else if (scenarioId === 'displaced-control') await sendCommand(fixture, 'displace');
    const changedState = await readState(fixture);
    if (arm === 'eoda') {
      if (scenarioId !== 'reversing-action' && scenarioId !== 'no-regression') queueChange(changedState);
      await runtime.recordChanges();
      await observe(changedState);
      const recommendation = await runtime.reconcile();
      if (recommendation === null) throw new Error('EODA reconcile failed');
      primaryRecommendation = recommendation.recommendation;
      primaryFailure = recommendation.temporalFailure;
      primaryReasons = recommendation.reasonCodes;
      if (recommendation.recommendation === 'update') {
        updatesRecommended++;
        recoveryAttempts++;
        runtime.close(Date.now());
        actionState = changedState;
        const proposed = runtime.propose(actionFor(changedState));
        if (proposed === null) throw new Error('EODA recovery proposal failed');
        const recovery = await runtime.reconcile();
        if (recovery === null || recovery.recommendation !== 'keep') throw new Error('EODA recovery did not reach keep');
        await dispatch(actionState);
        recoveryDispatches++;
      } else if (recommendation.recommendation === 'keep') {
        if (scenarioId === 'reversing-action' || scenarioId === 'no-regression') {
          await dispatch(actionState);
          normalDispatches++;
        }
      } else {
        runtime.close(Date.now());
      }
    } else {
      await dispatch(actionState);
      if (['moving-target', 'disappearing-opportunity', 'expiring-value', 'displaced-control'].includes(scenarioId)) staleDispatches++;
      else normalDispatches++;
    }
    if (scenarioId === 'reversing-action') {
      // The click wrapper reverses after the Action Spine boundary and records E before A.
    }
    await sleep(120);
  } finally {
    activeRun = null;
    try { await execute.releaseInputHolds('eoda-ab-complete'); } catch { /* best effort */ }
  }
  const after = await readState(fixture);
  const beforeSide = fixtureSide(before);
  const afterSide = fixtureSide(after);
  const stateChanged = beforeSide.valueDigest !== afterSide.valueDigest;
  const expectedStateChanged = arm === 'eoda' ? EODA_AB_EXPECTED[scenarioId].stateChanged : scenarioId === 'no-regression';
  const stateMatchedExpectation = stateChanged === expectedStateChanged;
  const correctHits = after.correctClicks - before.correctClicks;
  const wrongHits = after.wrongClicks - before.wrongClicks;
  if (arm === 'eoda' && recoveryAttempts > 0 && correctHits === 1) recoverySuccesses = 1;
  const snapshot = ledger?.snapshot() ?? null;
  const snapshotVerified = snapshot === null || verifyEodaSnapshot(snapshot);
  const finalFailure = scenarioId === 'reversing-action' ? snapshot?.lastRecommendation?.temporalFailure ?? primaryFailure : primaryFailure;
  const finalReasons = scenarioId === 'reversing-action' ? snapshot?.lastRecommendation?.reasonCodes ?? primaryReasons : primaryReasons;
  const expected = EODA_AB_EXPECTED[scenarioId];
  const diagnosticCorrect = arm === 'control' ? false : primaryRecommendation === expected.recommendation &&
    finalFailure === expected.failure && finalReasons.includes(expected.reason);
  const observations = snapshot?.events.filter(event => event.kind === 'O').length ?? 0;
  const changeEvents = snapshot?.events.filter(event => event.kind === 'E').length ?? 0;
  const cleanupState = await resetFixture(fixture);
  const cleanupPassed = cleanupState.value === 'initial' && cleanupState.correctClicks === 0 && cleanupState.wrongClicks === 0 && cleanupState.missClicks === 0;
  const row = {
    scenarioId, arm, run,
    ok: false,
    expectedStateChanged,
    stateChanged,
    stateMatchedExpectation,
    cleanupPassed,
    diagnosticCorrect,
    latencyMs: Date.now() - startedAt,
    executorCalls: counters.executorCalls,
    physicalDispatches,
    normalDispatches,
    staleDispatches,
    recoveryDispatches,
    correctHits,
    wrongHits,
    observations,
    changeEvents,
    proposals: snapshot?.stats.proposals ?? 0,
    commits: snapshot?.stats.commits ?? 0,
    receipts: snapshot?.stats.receipts ?? 0,
    aborts: snapshot?.stats.aborts ?? 0,
    reconciliations: snapshot?.stats.reconciliations ?? 0,
    updatesRecommended,
    recoveryAttempts,
    recoverySuccesses,
    remoteFetchAttempts: remoteFetchAttempts.length - remoteBefore,
    recommendation: primaryRecommendation,
    temporalFailure: finalFailure,
    reasonCodes: [...new Set(finalReasons)].sort(),
    eodaDigest: snapshot?.digest ?? null,
    fixture: { fixtureDigest: sha256(`eoda-fixture:${meta.pid}`), windowDigest: windowIdDigest, before: beforeSide, after: afterSide },
  };
  row.ok = stateMatchedExpectation && cleanupPassed && snapshotVerified && row.remoteFetchAttempts === 0 &&
    (arm === 'control' ? row.recommendation === null && row.eodaDigest === null : row.diagnosticCorrect);
  rows.push(row);
  runRecords.push({ scenarioId, arm, run, ok: row.ok, outcomes, counters, snapshotVerified, primaryRecommendation, finalFailure, reasonCodes: row.reasonCodes });
  checks[`run_${scenarioId}_${run}_${arm}`] = row.ok;
  return row;
}

let report;
try {
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows fixtures');
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const meta = await waitForMeta(fixture);
  secrets.push(meta.windowId);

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
  ({ EodaPendingActionLedger, verifyEodaSnapshot } = await import('../dist/autonomy/eodaLedger.js'));
  ({ EodaRuntime } = await import('../dist/autonomy/eodaRuntime.js'));
  ({ composeSnapshot } = await import('../dist/autonomy/worldSnapshot.js'));
  ({ digestOf } = await import('../dist/autonomy/runtimeActionIdentity.js'));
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
  let window = inventory.windows.find(item => item.title === fixture.title && item.process_id === meta.pid);
  while (Date.now() < inventoryDeadline && !window) {
    await sleep(80);
    inventory = await system.listWindows();
    window = inventory.windows.find(item => item.title === fixture.title && item.process_id === meta.pid);
  }
  windowId = window?.window_id;
  windowIdDigest = windowDigest(windowId);
  secrets.push(windowId);
  checks.fixture_window_enumerated = Boolean(window);
  checks.fixture_process_independent = Boolean(window && window.process_id === meta.pid);
  checks.fixture_window_id_canonical = typeof windowId === 'string' && /^win32:[1-9][0-9]*$/.test(windowId);
  checks.fixture_meta_id_canonical = typeof meta.windowId === 'string' && /^win32:[1-9][0-9]*$/.test(meta.windowId);
  if (!window?.rect || !windowId) throw new Error('fixture window rectangle or canonical id unavailable');
  const size = await system.getScreenSize();
  await system.switchWindowById(windowId);
  checks.setup_foreground = await waitForForegroundIdentity() !== null;
  const initial = await waitForState(fixture, state => state.value === 'initial' && state.commandSeq >= 0);
  checks.fixture_initial_state = initial.visible === true && initial.expired === false && initial.correctClicks === 0 && initial.wrongClicks === 0;

  originalClickMouse = system.clickMouse.bind(system);
  system.clickMouse = async (...args) => {
    if (activeRun?.scenarioId === 'reversing-action' && !activeRun.reversed) {
      const guard = args[6];
      if (typeof guard === 'function') await guard();
      await sleep(5);
      activeRun.reversed = true;
      const state = await sendCommand(fixture, 'reverse');
      activeRun.queueChange(state);
      await activeRun.runtime?.recordChanges();
      const forwarded = [...args];
      forwarded[6] = async () => {};
      return originalClickMouse(...forwarded);
    }
    return originalClickMouse(...args);
  };
  cleanup.clickRestored = true;

  for (const scenarioId of EODA_AB_SCENARIOS) {
    for (let run = 1; run <= RUNS_PER_SCENARIO; run++) {
      const arms = run === 1 ? ['control', 'eoda'] : ['eoda', 'control'];
      for (const arm of arms) {
        await runArmScenario({ scenarioId, arm, run, meta, size });
      }
    }
  }

  validateEodaAbRunRows(rows);
  const comparisons = EODA_AB_SCENARIOS.map(scenarioId => compareEodaAbScenario(rows, scenarioId));
  const comparisonVerdict = judgeEodaAbComparisons(comparisons);
  checks.paired_row_count = rows.length === EODA_AB_SCENARIOS.length * RUNS_PER_SCENARIO * 2;
  checks.all_rows_ok = rows.every(row => row.ok);
  checks.all_scenarios_pass = comparisonVerdict === 'PASS';
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;
  checks.control_has_no_eoda_evidence = rows.filter(row => row.arm === 'control').every(row =>
    row.observations === 0 && row.proposals === 0 && row.recommendation === null && row.temporalFailure === null && row.eodaDigest === null);
  checks.eoda_snapshots_verified = runRecords.filter(row => row.arm === 'eoda').every(row => row.snapshotVerified === true);
  checks.lifecycle_counts_consistent = rows.every(row =>
    row.physicalDispatches === row.normalDispatches + row.staleDispatches + row.recoveryDispatches &&
    row.correctHits + row.wrongHits <= row.physicalDispatches);

  const manifest = JSON.parse(readFileSync(join(ROOT, 'dist', '.manifest.json'), 'utf8'));
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    scope: 'production buildAutonomyStack/createExecute EODA paired A/B on a real Windows dynamic fixture',
    fixtureDigest: sha256(`eoda-fixture:${meta.pid}`),
    windowDigest: windowIdDigest,
    distManifestSha256: sha256(readFileSync(join(ROOT, 'dist', '.manifest.json'))),
    distContentDigest: manifest.contentDigest ?? manifest.digest ?? null,
    nodeVersion: process.version,
    platform: process.platform,
    checks,
    observations: { runs: runRecords },
    rows,
    comparisons,
    armSummaries: { control: summarizeEodaAbArm(rows, 'control'), eoda: summarizeEodaAbArm(rows, 'eoda') },
    rowsEvidenceDigest: eodaAbEvidenceDigest(rows),
    remoteFetchAttempts,
    boundary: {
      realWindowsFixture: true,
      independentFixtureProcess: true,
      productionAutonomyStack: true,
      productionCreateExecute: true,
      actionSpineLifecycle: true,
      autonomousLoop: false,
      toolWrapperExercised: false,
      temporaryKeyAndMmapDir: true,
      zeroNetwork: true,
      watcherModel: false,
      automaticResolver: false,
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
    scope: 'production buildAutonomyStack/createExecute EODA paired A/B on a real Windows dynamic fixture',
    error: safeError(error, secrets),
    checks,
    observations: { runs: runRecords },
    rows,
    remoteFetchAttempts,
    boundary: {
      realWindowsFixture: true,
      independentFixtureProcess: true,
      productionAutonomyStack: true,
      productionCreateExecute: true,
      actionSpineLifecycle: true,
      autonomousLoop: false,
      toolWrapperExercised: false,
      temporaryKeyAndMmapDir: true,
      zeroNetwork: remoteFetchAttempts.length === 0,
      watcherModel: false,
      automaticResolver: false,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  report.evidenceDigest = sha256(canonicalJson(report));
} finally {
  activeRun = null;
  try { writeFileSync(fixture.stopPath, 'stop'); } catch { /* best effort */ }
  try {
    const exit = await Promise.race([
      fixture.exited,
      new Promise(resolve => setTimeout(() => resolve(null), 3_000)),
    ]);
    cleanup.fixtureExited = exit !== null;
    if (exit === null && fixture.child.exitCode === null) fixture.kill();
  } catch { /* best effort */ }
  try {
    if (system && windowIdDigest !== null) {
      const deadline = Date.now() + 3_000;
      let residual = null;
      while (Date.now() < deadline) {
        const listed = await system.listWindows();
        residual = listed.windows.filter(item => windowDigest(item.window_id) === windowIdDigest).length;
        if (residual === 0) break;
        await sleep(80);
      }
      cleanup.residualFixtureWindows = residual;
    }
  } catch { /* backend may already be unavailable */ }
  if (originalFetch !== undefined) {
    globalThis.fetch = originalFetch;
    cleanup.fetchRestored = true;
  }
  if (system && originalClickMouse !== undefined) system.clickMouse = originalClickMouse;
  try { await backend?.stopBackend(); cleanup.backendStopped = true; } catch { /* best effort */ }
  try { rmSync(temp, { recursive: true, force: true }); cleanup.tempRemoved = true; } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    report.status = report.status === 'PASS' && cleanup.fixtureExited === true && cleanup.residualFixtureWindows === 0 &&
      cleanup.tempRemoved === true && cleanup.backendStopped === true && cleanup.fetchRestored === true &&
      cleanup.clickRestored === true && remoteFetchAttempts.length === 0 ? 'PASS' : 'FAIL';
    delete report.evidenceDigest;
    report.evidenceDigest = sha256(canonicalJson(report));
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  process.exitCode = report?.status === 'PASS' ? 0 : 1;
}
