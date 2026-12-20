#!/usr/bin/env node
// Real Windows probe for zero-dispatch ROI observation and exact-ID foreground handoff.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../dist/dialects/canonical.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OUT = join(ROOT, 'bench', 'evidence', 'observation-extension-real-probe', 'probe.json');
const temp = mkdtempSync(join(tmpdir(), 'dsh-observation-extension-'));
const metaPath = join(temp, 'meta.json');
const stopPath = join(temp, 'stop');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
mkdirSync(mmapDir, { recursive: true });

process.env.DSH_PYTHON = PYTHON;
process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
delete process.env.DSH_FORCE_LEGACY_SYSTEM;

const fixtureCode = [
  'import ctypes, json, os, pathlib, time, tkinter as tk',
  'from ctypes import wintypes',
  `meta = pathlib.Path(${JSON.stringify(metaPath)})`,
  `stop = pathlib.Path(${JSON.stringify(stopPath)})`,
  'root = tk.Tk(); second = tk.Toplevel(root)',
  'title = f"D-Observation Extension {os.getpid()}"',
  'root.title(title); second.title(title)',
  'root.geometry("640x360+80+80"); second.geometry("640x360+80+80")',
  'root.configure(bg="#dbeafe"); second.configure(bg="#fed7aa")',
  'tk.Label(root, text="FIRST WINDOW", font=("Segoe UI", 28, "bold"), bg="#dbeafe").pack(pady=120)',
  'tk.Label(second, text="SECOND WINDOW", font=("Segoe UI", 28, "bold"), bg="#fed7aa").pack(pady=120)',
  'root.update(); second.update(); second.lower()',
  'u = ctypes.WinDLL("user32", use_last_error=True)',
  'u.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]; u.GetAncestor.restype = wintypes.HWND',
  'def hwnd(w): return int(u.GetAncestor(w.winfo_id(), 2) or w.winfo_id())',
  'first_id = f"win32:{hwnd(root)}"; second_id = f"win32:{hwnd(second)}"',
  'root.lift(); root.focus_force(); root.update()',
  'meta.write_text(json.dumps({"pid": os.getpid(), "first_id": first_id, "second_id": second_id}))',
  'deadline = time.time() + 120',
  'while time.time() < deadline and not stop.exists(): root.update(); time.sleep(0.01)',
  'root.destroy()',
].join('\n');

const fixture = childProcess.spawn(PYTHON, ['-u', '-c', fixtureCode], { stdio: ['ignore', 'pipe', 'pipe'] });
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

const sha256 = value => createHash('sha256').update(value).digest('hex');
const windowDigest = value => typeof value === 'string' && value !== '' ? sha256(value) : null;
const identitySummary = identity => ({
  available: identity !== null,
  canonical: typeof identity?.windowId === 'string' && /^(win32|x11|macos):([1-9][0-9]{0,9})$/.test(identity.windowId),
  windowDigest: windowDigest(identity?.windowId),
  surface: identity?.surface ?? null,
});
const safeError = (error, secrets) => {
  let text = error instanceof Error ? error.message : String(error);
  for (const secret of secrets) if (secret) text = text.split(secret).join('[WINDOW]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').slice(0, 500);
};

let backend;
let system;
let report;
let originalFetch;
let windowSecrets = [];
const remoteFetchAttempts = [];
const checks = {};
const observations = {};
const cleanup = { fixtureExited: false, residualFixtureWindows: null };

try {
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  const meta = await waitForMeta();
  windowSecrets = [meta.first_id, meta.second_id];
  backend = await import('../dist/physicalBackend.js');
  ({ system } = await import('../dist/system.js'));
  const { Config } = await import('../dist/config.js');
  const { buildAutonomyStack, createExecute } = await import('../dist/autonomy/index.js');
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

  const size = await system.getScreenSize();
  const inventory = await system.listWindows();
  const firstWindow = inventory.windows.find(item => item.window_id === meta.first_id);
  const secondWindow = inventory.windows.find(item => item.window_id === meta.second_id);
  checks.fixture_windows_enumerated = Boolean(firstWindow && secondWindow);
  checks.fixture_same_process = Boolean(firstWindow && secondWindow && firstWindow.process_id === meta.pid && secondWindow.process_id === meta.pid);
  if (!firstWindow?.rect || !secondWindow?.rect) throw new Error('fixture window rectangles unavailable');

  const baseConfig = {
    autonomyEnabled: true,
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
    gridDivisions: 0,
    compressWidth: 1280,
    jpegQuality: 92,
  };
  const offDeps = {};
  buildAutonomyStack(Config(baseConfig), offDeps);
  checks.default_off_no_ports = offDeps.zoomInspect === undefined && offDeps.switchWindow === undefined;

  const ledger = new ObservationActionLedger();
  const budget = new ObservationActionBudget({ maxActions: 8, maxMs: 60_000, maxNoGain: 3 });
  const capture = async () => backend.captureCleanPng();
  const imageSize = async buffer => {
    const metadata = await sharp(buffer).metadata();
    return { width: metadata.width ?? 0, height: metadata.height ?? 0 };
  };
  const makeRuntime = targetWindowId => {
    const deps = {
      capture,
      imageSize,
      dhashOf: async buffer => dhash(buffer),
      readWords: async () => [],
      groundVlm: async () => [],
      now: () => Date.now(),
      sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
      targetWindowId,
      observationActions: ledger,
      observationBudget: budget,
    };
    const stack = buildAutonomyStack(Config({
      ...baseConfig,
      autonomyObservationZoomInspect: true,
      autonomyObservationWindowSwitch: true,
      autonomyObservationActionLedger: true,
      autonomyObservationActionBudget: true,
    }), deps);
    const execute = createExecute({ ...deps, spec: { goal: 'observation extension probe', successCriteria: [] }, width: size.width, height: size.height });
    return { deps, stack, execute };
  };
  const fingerprint = async surface => {
    const buffer = await backend.captureCleanPng();
    return { dhash: await dhash(buffer), frameId: null, surface: surface ?? null };
  };
  const record = (action, outcome, snapshotDhash, at) => {
    ledger.record({ action, outcome: outcome.outcome, snapshotDhash, at, physicalDispatches: outcome.physicalDispatches, observationEvidence: outcome.observationEvidence });
    budget.record({ action, outcome: outcome.outcome, snapshotDhash, at, physicalDispatches: outcome.physicalDispatches, observationEvidence: outcome.observationEvidence });
  };

  const firstIdentityBefore = await system.getForegroundWindowIdentity();
  const firstFingerprintBefore = await fingerprint(firstIdentityBefore?.surface);
  observations.before = { identity: identitySummary(firstIdentityBefore), frame: firstFingerprintBefore };

  const firstRect = firstWindow.rect;
  const zoomAction = {
    kind: 'zoom_inspect',
    payload: {
      x: (firstRect.x + firstRect.width / 2) / size.width,
      y: (firstRect.y + firstRect.height / 2) / size.height,
      half_size: Math.min(firstRect.width / size.width, firstRect.height / size.height) * 0.35,
      auto_descend: false,
    },
    rationale: 'observe fixture ROI', expectedEffect: 'roi evidence', utility: 0.4, riskTier: 'benign',
  };
  const zoomRuntime = makeRuntime(meta.first_id);
  const zoomAt1 = Date.now();
  checks.zoom_first_budget_allowed = budget.check(zoomAction, zoomAt1).allowed;
  const zoom1 = await zoomRuntime.execute(zoomAction);
  record(zoomAction, zoom1, null, zoomAt1);
  const zoomAt2 = Date.now();
  checks.zoom_duplicate_budget_allowed = budget.check(zoomAction, zoomAt2).allowed;
  const zoom2 = await zoomRuntime.execute(zoomAction);
  record(zoomAction, zoom2, null, zoomAt2);
  observations.zoom = [zoom1, zoom2].map(outcome => ({ outcome: outcome.outcome, physicalDispatches: outcome.physicalDispatches, note: outcome.note, observationEvidence: outcome.observationEvidence }));
  checks.zoom_zero_dispatch = zoom1.physicalDispatches === 0 && zoom2.physicalDispatches === 0;
  checks.zoom_same_roi_digest = Boolean(zoom1.observationEvidence?.observationDigest) && zoom1.observationEvidence?.observationDigest === zoom2.observationEvidence?.observationDigest;

  const switchToSecond = { kind: 'switch_window', payload: { windowId: meta.second_id }, rationale: 'exact fixture handoff', expectedEffect: 'foreground', utility: 0.4, riskTier: 'sensitive' };
  const secondRuntime = makeRuntime(meta.second_id);
  const firstFingerprintPreSwitch = await fingerprint(firstIdentityBefore?.surface);
  const switchAt1 = Date.now();
  checks.switch_forward_budget_allowed = budget.check(switchToSecond, switchAt1).allowed;
  const switch1 = await secondRuntime.execute(switchToSecond);
  const secondIdentityAfter = await system.getForegroundWindowIdentity();
  const secondFingerprintAfter = await fingerprint(secondIdentityAfter?.surface);
  record(switchToSecond, switch1, secondFingerprintAfter.dhash, switchAt1);
  observations.forwardSwitch = {
    outcome: switch1.outcome, physicalDispatches: switch1.physicalDispatches, note: switch1.note,
    observationEvidence: switch1.observationEvidence, verification: switch1.verification,
    identity: identitySummary(secondIdentityAfter), frameBefore: firstFingerprintPreSwitch, frame: secondFingerprintAfter,
  };
  checks.switch_forward_dispatched_once = switch1.physicalDispatches === 1;
  checks.switch_forward_handoff_verified = switch1.observationEvidence?.handoff === 'verified' && secondIdentityAfter?.windowId === meta.second_id;
  checks.switch_forward_fullscreen_changed = switch1.verification?.fullscreenChanged === true && firstFingerprintPreSwitch.dhash !== secondFingerprintAfter.dhash;

  const switchToFirst = { kind: 'switch_window', payload: { windowId: meta.first_id }, rationale: 'restore fixture foreground', expectedEffect: 'foreground', utility: 0.4, riskTier: 'sensitive' };
  const firstRuntime = makeRuntime(meta.first_id);
  const switchAt2 = Date.now();
  checks.switch_restore_budget_allowed = budget.check(switchToFirst, switchAt2).allowed;
  const switch2 = await firstRuntime.execute(switchToFirst);
  const firstIdentityAfter = await system.getForegroundWindowIdentity();
  const firstFingerprintAfter = await fingerprint(firstIdentityAfter?.surface);
  record(switchToFirst, switch2, firstFingerprintAfter.dhash, switchAt2);
  observations.restoreSwitch = {
    outcome: switch2.outcome, physicalDispatches: switch2.physicalDispatches, note: switch2.note,
    observationEvidence: switch2.observationEvidence, verification: switch2.verification,
    identity: identitySummary(firstIdentityAfter), frame: firstFingerprintAfter,
  };
  checks.switch_restore_dispatched_once = switch2.physicalDispatches === 1;
  checks.switch_restore_handoff_verified = switch2.observationEvidence?.handoff === 'verified' && firstIdentityAfter?.windowId === meta.first_id;
  checks.switch_restore_fullscreen_changed = switch2.verification?.fullscreenChanged === true && secondFingerprintAfter.dhash !== firstFingerprintAfter.dhash;

  const ledgerSnapshot = ledger.snapshot();
  const budgetSnapshot = budget.snapshot();
  const zoomRecords = ledgerSnapshot.records.filter(item => item.kind === 'zoom_inspect');
  checks.ledger_zoom_first_new_frame = zoomRecords[0]?.evidenceGain === 'new-frame';
  checks.ledger_zoom_duplicate_unchanged = zoomRecords[1]?.evidenceGain === 'unchanged';
  checks.ledger_roi_fullscreen_isolated = ledgerSnapshot.observations.includes(zoom1.observationEvidence?.observationDigest) && !ledgerSnapshot.frames.includes(zoom1.observationEvidence?.observationDigest);
  checks.budget_duplicate_no_gain = budgetSnapshot.byKind.zoom_inspect === 2 && budgetSnapshot.consecutiveNoGain === 0;
  checks.zero_remote_fetch = remoteFetchAttempts.length === 0;
  observations.ledger = ledgerSnapshot;
  observations.budget = budgetSnapshot;

  const manifest = JSON.parse(readFileSync(join(ROOT, 'dist', '.manifest.json'), 'utf8'));
  report = {
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    scope: 'production dist autonomy stack with real Windows fixture windows and native foreground handoff',
    fixturePid: meta.pid,
    inventoryCount: inventory.windows.length,
    windowDigests: { first: windowDigest(meta.first_id), second: windowDigest(meta.second_id) },
    distManifestSha256: sha256(readFileSync(join(ROOT, 'dist', '.manifest.json'))),
    distContentDigest: manifest.contentDigest ?? manifest.digest ?? null,
    nodeVersion: process.version,
    platform: process.platform,
    checks,
    observations,
    remoteFetchAttempts,
    boundary: {
      realWindowsFixture: true,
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
    scope: 'production dist autonomy stack with real Windows fixture windows and native foreground handoff',
    error: safeError(error, windowSecrets),
    fixtureStderr: safeError(fixtureStderr, windowSecrets),
    checks,
    observations,
    remoteFetchAttempts,
    boundary: { realWindowsFixture: true, userWindowsTargeted: false, zeroNetwork: remoteFetchAttempts.length === 0, crossPlatform: false, topLevelGoalComplete: false },
  };
} finally {
  try { writeFileSync(stopPath, 'stop'); } catch { /* best effort */ }
  try {
    const exited = await Promise.race([fixtureExit, new Promise(resolve => setTimeout(() => resolve(null), 3000))]);
    cleanup.fixtureExited = exited !== null;
    if (exited === null && fixture.exitCode === null) fixture.kill();
  } catch { /* best effort */ }
  try {
    if (system && report?.windowDigests) {
      const listed = await system.listWindows();
      cleanup.residualFixtureWindows = listed.windows.filter(item => [windowDigest(item.window_id)].some(digest => digest === report.windowDigests.first || digest === report.windowDigests.second)).length;
    }
  } catch { /* backend may already be unavailable */ }
  if (report) {
    report.cleanup = cleanup;
    report.status = report.status === 'PASS' && cleanup.fixtureExited === true && cleanup.residualFixtureWindows === 0 && remoteFetchAttempts.length === 0 ? 'PASS' : 'FAIL';
    delete report.evidenceDigest;
    report.evidenceDigest = sha256(canonicalJson(report));
  }
  globalThis.fetch = originalFetch;
  try { await backend?.stopBackend(); } catch { /* best effort */ }
  try { rmSync(temp, { recursive: true, force: true }); } catch { /* best effort */ }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}
if (report?.status !== 'PASS') process.exitCode = 1;
