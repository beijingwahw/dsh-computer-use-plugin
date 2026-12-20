#!/usr/bin/env node
// Real Windows probe for post-switch input allow/deny and cross-app paired evidence.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../dist/dialects/canonical.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'observation-input-gate-real-probe', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-observation-input-gate-'));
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
const fixtures = [];
const checks = {};
const observations = { arms: {} };
const cleanup = { fixturesExited: false, residualFixtureWindows: null, tempRemoved: false };
const remoteFetchAttempts = [];
const secrets = [];

try {
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows fixtures');
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);

  const titleA = `D-Observation Input A ${process.pid}`;
  const titleB = `D-Observation Input B ${process.pid}`;
  const fixtureA = spawnFixture('a', titleA, '#dbeafe');
  const fixtureB = spawnFixture('b', titleB, '#fed7aa');
  fixtures.push(fixtureA, fixtureB);
  const [metaA, metaB] = await Promise.all([waitForMeta(fixtureA), waitForMeta(fixtureB)]);
  secrets.push(metaA['windowId'], metaB['windowId'], titleA, titleB);

  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  const { Config } = await import('../dist/config.js');
  const { ObservationActionLedger } = await import('../dist/autonomy/observationAction.js');
  const { ObservationActionBudget } = await import('../dist/autonomy/observationBudget.js');
  const { dhash } = await import('../dist/perceptualHash.js');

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

  const ledger = new ObservationActionLedger({ maxRecords: 16, maxFrames: 32 });
  const budget = new ObservationActionBudget({ maxActions: 8, maxMs: 60_000, maxNoGain: 3 });
  const fingerprint = async () => {
    const buffer = await backend.captureCleanPng();
    return { dhash: await dhash(buffer) };
  };
  const stateSummary = state => state === null ? null : {
    pid: state.pid,
    windowDigest: windowDigest(state.pid === metaA.pid ? windowIdA : state.pid === metaB.pid ? windowIdB : state.windowId),
    ...textSummary(state.text),
  };
  const captureStates = async () => ({ a: await readState(fixtureA), b: await readState(fixtureB) });
  const waitForForegroundIdentity = async (windowId, timeoutMs = 10_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const identity = await system.getForegroundWindowIdentity();
      if (identity?.windowId === windowId) return identity;
      await sleep(50);
    }
    return null;
  };
  const recordExactSwitch = async (windowId, label) => {
    const beforeIdentity = await system.getForegroundWindowIdentity();
    const beforeFrame = await fingerprint();
    const at = Date.now();
    const decision = budget.check({ kind: 'switch_window' }, at);
    if (!decision.allowed) throw new Error(`observation budget denied ${label}: ${decision.reason}`);
    await system.switchWindowById(windowId);
    const verifiedIdentity = await waitForForegroundIdentity(windowId);
    const afterIdentity = verifiedIdentity ?? await system.getForegroundWindowIdentity();
    const afterFrame = await fingerprint();
    const handoff = verifiedIdentity !== null ? 'verified' : afterIdentity === null ? 'unavailable' : 'mismatch';
    const frameChanged = beforeFrame.dhash !== afterFrame.dhash;
    const outcome = handoff === 'verified' && frameChanged ? 'progress' : 'no_effect';
    const observationEvidence = { domain: 'full-screen', handoff };
    const beforeWindowDigest = windowDigest(beforeIdentity?.windowId);
    const afterWindowDigest = windowDigest(afterIdentity?.windowId);
    if (beforeWindowDigest !== null) observationEvidence.beforeWindowDigest = beforeWindowDigest;
    if (afterWindowDigest !== null) observationEvidence.afterWindowDigest = afterWindowDigest;
    const input = { action: { kind: 'switch_window', payload: { windowId } }, outcome, snapshotDhash: afterFrame.dhash, at, physicalDispatches: 1, observationEvidence };
    ledger.record(input);
    budget.record(input);
    return {
      outcome,
      handoff,
      frameChanged,
      beforeIdentity: identitySummary(beforeIdentity),
      afterIdentity: identitySummary(afterIdentity),
      beforeFrame,
      afterFrame,
      budget: decision,
    };
  };

  const recordInspect = async label => {
    const at = Date.now();
    const decision = budget.check({ kind: 'inspect' }, at);
    if (!decision.allowed) throw new Error(`observation budget denied ${label}: ${decision.reason}`);
    const frame = await fingerprint();
    const input = { action: { kind: 'inspect' }, outcome: 'progress', snapshotDhash: frame.dhash, at, physicalDispatches: 0 };
    ledger.record(input);
    budget.record(input);
    return { frame, budget: decision };
  };

  const setupSwitch = await recordExactSwitch(windowIdA, 'setup-to-a');
  observations.setupSwitch = setupSwitch;

  const initialA = await waitForState(fixtureA, state => state.text === '');
  const initialB = await waitForState(fixtureB, state => state.text === '');
  checks.fixture_initial_empty = initialA.text === '' && initialB.text === '';

  const markerE = `OBS-INPUT-E-${process.pid}`;
  const markerD1 = `OBS-INPUT-D1-${process.pid}`;
  const markerD2 = `OBS-INPUT-D2-${process.pid}`;
  const markerC = `OBS-INPUT-C-${process.pid}`;
  secrets.push(markerE, markerD1, markerD2, markerC);

  const switchE = await recordExactSwitch(windowIdB, 'arm-e-to-b');
  const beforeE = await captureStates();
  await system.typeText(markerE, true, undefined, undefined, windowIdB);
  const afterEStateB = await waitForState(fixtureB, state => state.text === markerE);
  const afterEStateA = await readState(fixtureA);
  checks.arm_e_handoff_verified = switchE.handoff === 'verified';
  checks.arm_e_correct_target = afterEStateB.text === markerE && afterEStateA?.text === beforeE.a?.text;
  observations.arms.e = {
    switch: switchE,
    before: { a: stateSummary(beforeE.a), b: stateSummary(beforeE.b) },
    after: { a: stateSummary(afterEStateA), b: stateSummary(afterEStateB) },
  };

  const switchD1StealToA = await recordExactSwitch(windowIdA, 'arm-d1-steal-to-a');
  const beforeD1 = await captureStates();
  const beforeD1Frame = await fingerprint();
  let hostGateError = null;
  try {
    await system.typeText(markerD1, false, undefined, undefined, windowIdB);
  } catch (error) {
    hostGateError = error;
  }
  const afterD1 = await captureStates();
  const afterD1Frame = await fingerprint();
  const hostGateBlocked = hostGateError instanceof Error && /\[focus-gate-blocked\]/.test(hostGateError.message);
  checks.arm_d1_host_gate_blocked = hostGateBlocked;
  checks.arm_d1_zero_input_effect = afterD1.a?.text === beforeD1.a?.text && afterD1.b?.text === beforeD1.b?.text;
  observations.arms.d1 = {
    switches: [switchD1StealToA],
    errorCode: hostGateBlocked ? 'focus-gate-blocked' : hostGateError ? 'unexpected-error' : null,
    frameChangedDiagnostic: beforeD1Frame.dhash !== afterD1Frame.dhash,
    before: { a: stateSummary(beforeD1.a), b: stateSummary(beforeD1.b), frame: beforeD1Frame },
    after: { a: stateSummary(afterD1.a), b: stateSummary(afterD1.b), frame: afterD1Frame },
  };

  const beforeD2 = await captureStates();
  const beforeD2Frame = await fingerprint();
  let serviceGateError = null;
  try {
    await backend.typeTextResult(markerD2, false, false, undefined, undefined, windowIdB);
  } catch (error) {
    serviceGateError = error;
  }
  const afterD2 = await captureStates();
  const afterD2Frame = await fingerprint();
  const serviceNotSent = serviceGateError?.kind === 'invalid_state' && serviceGateError?.delivery === 'not_sent';
  checks.arm_d2_service_not_sent = serviceNotSent;
  checks.arm_d2_zero_input_effect = afterD2.a?.text === beforeD2.a?.text && afterD2.b?.text === beforeD2.b?.text;
  observations.arms.d2 = {
    errorKind: typeof serviceGateError?.kind === 'string' ? serviceGateError.kind : null,
    delivery: serviceGateError?.delivery === 'not_sent' ? 'not_sent' : null,
    frameChangedDiagnostic: beforeD2Frame.dhash !== afterD2Frame.dhash,
    before: { a: stateSummary(beforeD2.a), b: stateSummary(beforeD2.b), frame: beforeD2Frame },
    after: { a: stateSummary(afterD2.a), b: stateSummary(afterD2.b), frame: afterD2Frame },
  };

  await system.switchWindowByTitle(titleB);
  const titleSwitchForegroundB = (await waitForForegroundIdentity(windowIdB)) !== null;
  const controlInspect = await recordInspect('arm-c-observe-title-target');
  const switchCStealToA = await recordExactSwitch(windowIdA, 'arm-c-steal-to-a');
  const beforeC = await captureStates();
  await system.typeText(markerC, true);
  const afterCStateA = await waitForState(fixtureA, state => state.text === markerC);
  const afterCStateB = await readState(fixtureB);
  checks.arm_c_title_switch_verified = titleSwitchForegroundB;
  checks.arm_c_wrong_target_delivery = afterCStateA.text === markerC && afterCStateB?.text === beforeC.b?.text;
  observations.arms.c = {
    titleSwitchForegroundB,
    controlInspect,
    exactSteal: switchCStealToA,
    before: { a: stateSummary(beforeC.a), b: stateSummary(beforeC.b) },
    after: { a: stateSummary(afterCStateA), b: stateSummary(afterCStateB) },
  };

  const ledgerSnapshot = ledger.snapshot();
  const budgetSnapshot = budget.snapshot();
  const switchRecords = ledgerSnapshot.records.filter(record => record.kind === 'switch_window');
  checks.ledger_exact_switch_count = switchRecords.length === 4;
  checks.ledger_handoffs_verified = switchRecords.length === 4 && switchRecords.every(record => record.observationEvidence?.handoff === 'verified');
  checks.ledger_frames_changed = switchRecords.length === 4 && switchRecords.every((record, index) => record.outcome === 'progress' && (index === 0 ? record.evidenceGain === 'unknown' : record.evidenceGain === 'new-frame' || record.evidenceGain === 'changed-frame'));
  checks.budget_exact_switch_count = budgetSnapshot.byKind.switch_window === 4;
  checks.budget_no_unresolved_no_gain = budgetSnapshot.consecutiveNoGain === 0;
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;
  observations.ledger = ledgerSnapshot;
  observations.budget = budgetSnapshot;
  observations.metrics = {
    exactSwitchRecords: switchRecords.length,
    experimentalExactSwitchRecords: Math.max(0, switchRecords.length - 1),
    correctTargetDeliveries: checks.arm_e_correct_target ? 1 : 0,
    wrongTargetDeliveries: checks.arm_c_wrong_target_delivery ? 1 : 0,
    blockedAttempts: (checks.arm_d1_host_gate_blocked ? 1 : 0) + (checks.arm_d2_service_not_sent ? 1 : 0),
    serviceNotSent: checks.arm_d2_service_not_sent ? 1 : 0,
  };

  const manifest = JSON.parse(readFileSync(join(ROOT, 'dist', '.manifest.json'), 'utf8'));
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    scope: 'production dist input gates with two independent real Windows fixture applications',
    fixturePids: [metaA.pid, metaB.pid],
    fixtureProcessCount: 2,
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
    scope: 'production dist input gates with two independent real Windows fixture applications',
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

