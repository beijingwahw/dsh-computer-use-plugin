#!/usr/bin/env node
// Real Windows Notepad/Edge input-target gate probe through autonomous_run.
import childProcess from 'node:child_process';
import { processObserver } from './windowsProcessObserver.mjs';
import { foregroundLoad } from './windowsForegroundStress.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../dist/dialects/canonical.js';
import { evidenceCodeSha256 } from './evidenceCodeFingerprint.mjs';
import { discoverProbePage, probeBrowserSocket } from './probeCdpSession.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Observed empty 20-byte TabState record on the Windows 11 probe host.
// Compare only, never delete or modify the application's session files.
const EMPTY_BUFFER = '9b1b2dc93ca5544fd8a76cc8474a1acd9d2b027579ecb22804d3f5c341636eb6';
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const OBSERVER = join(ROOT, 'bench', 'notepad-uia-observer.py');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const probeStarted = performance.now();
const OUT = process.argv[2] ? resolve(process.argv[2]) : join(ROOT, 'bench', 'evidence', 'real-app-input-gate-e2e', 'probe.json');
const evidenceCodeDigest = evidenceCodeSha256(ROOT);
const temp = mkdtempSync(join(tmpdir(), 'dsh-notepad-real-input-'));
const profile = join(temp, 'edge-profile');
const keyPath = join(temp, 'physical.key');
const mmapDir = join(temp, 'shots');
mkdirSync(profile, { recursive: true });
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
// A failing reader must not leave a pending poll on a channel that cleanup
// needs to verify ownership. Only independent channels may run together.
async function joinObservations(reads) {
  const results = await Promise.allSettled(reads);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return results.map(result => result.value);
}

// Poll with an immediate first observation, then a bounded backoff. The old
// fixed sleeps made every successful readiness check pay the full interval.
// This keeps every wait deadline-bounded while reducing the common-case tail.
async function pollUntil(predicate, timeoutMs, { initialDelayMs = 4, maxDelayMs = 32, growth = 1.7 } = {}) {
  const deadline = performance.now() + timeoutMs;
  let delay = Math.max(0, initialDelayMs);
  let last;
  while (true) {
    if (performance.now() >= deadline) return null;
    last = await predicate();
    if (last && performance.now() <= deadline) return last;
    const remaining = deadline - performance.now();
    if (remaining <= 0) return null;
    if (delay > 0) await sleep(Math.min(delay, remaining));
    delay = delay === 0 ? 1 : Math.min(maxDelayMs, Math.ceil(delay * growth));
  }
}
const secrets = [];
const remoteFetchAttempts = [];
const originalFetch = globalThis.fetch;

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

const pageTitle = `Edge Real Input Gate ${process.pid}`;
const worldState = { typed: '', events: [], resetCount: 0 };
const html = `<!doctype html><html><head><meta charset="utf-8"><title>${pageTitle}</title><style>body{font:20px Segoe UI;margin:50px}h1{font-size:30px}label{display:block;margin:24px 0}input{width:620px;padding:12px;font:22px Segoe UI}#status{margin-top:24px;font-weight:700}</style></head><body><h1>REAL APP INPUT GATE</h1><label>REPORT VALUE<input id="value" name="reportValue" autocomplete="off"></label><div id="status">READY</div><script>const input=document.getElementById('value');const status=document.getElementById('status');const report=async(path,payload)=>{await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})};input.addEventListener('input',async()=>{status.textContent='TYPED';await report('/event',{value:input.value})});window.addEventListener('load',async()=>{await report('/ready',{value:input.value});status.textContent='READY'});</script></body></html>`;

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204); res.end(); return;
  }
  if (url.pathname === '/state') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(worldState)); return;
  }
  if (url.pathname === '/reset' && req.method === 'POST') {
    worldState.typed = ''; worldState.events = []; worldState.resetCount += 1;
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true })); return;
  }
  if (['/ready', '/event'].includes(url.pathname) && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => { body += chunk; if (body.length > 65_536) req.destroy(); });
    req.on('end', () => {
      try {
        const value = JSON.parse(body);
        if (url.pathname === '/ready') worldState.events.push('ready');
        else { worldState.typed = String(value.value ?? ''); worldState.events.push('input'); }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const pageUrl = `http://127.0.0.1:${server.address().port}/`;
secrets.push(pageUrl, pageTitle, profile, temp);

let execFileBounded;
let backend;
let system;
let Config;
let buildAllTools;
let pilotStoreFor;
let ObservationActionLedger;
let ObservationActionBudget;
let edgeStartupMs, applicationStartupMs, notepadStartupMs, notepadStarted, notepadGeneration;
let edgeTarget = null;
let stress;
let edgeLauncher;
let armsStart, armsEnd;
const measureMs = value => Number(value.toFixed(2));
const monitor = processObserver(PYTHON, OBSERVER, temp);
const { processQueries, listNotepadProcesses, listEdgeProbeProcesses } = monitor;
let edgePage;
let edgeSession;
let activeNotepad = null;
let notepadPackagedPid = null;
let notepadBaseWindowId = null;
const createdWindows = new Map();
const notepadPreexistingWindows = [];
let preTabStateCleanup = null;
let postTabStateCleanup = null;
const notepadProbeFileNames = [];
let report;
const armReports = [];
const cleanup = { notepadProbeWindows: null, notepadProbeProcesses: null, edgeProbeWindows: null, edgeResidualProcesses: null, residualFixtureWindows: null, tempRemoved: false };

async function runJson(file, args, timeout = 10_000) {
  const result = await execFileBounded(file, args, { timeout, maxBuffer: 1_048_576, windowsHide: true });
  const stdout = result.stdout.toString('utf8').trim();
  if (stdout === '') throw new Error(`empty JSON output: ${file}`);
  return JSON.parse(stdout);
}

async function closeNotepadProbe(probe) {
  const { windowId, fileName, markerDigest, pid, allowBlank } = probe;
  try {
    const match = (await listNotepadWindows()).find(w => w.window_id === windowId);
    if (!match || !isHostWindow(match) || !match.title?.includes(fileName))
      throw new Error('Notepad ownership changed before tab cleanup');
    const handoff = await system.switchWindowById(windowId);
    if (await waitForForegroundIdentity(windowId) === null) throw new Error('exact Notepad probe window did not reach foreground');
    const receipt = await runJson(PYTHON, [OBSERVER, 'close-tab', windowId, fileName,
      '--pid', String(pid), '--marker-sha256', markerDigest, ...(allowBlank ? ['--allow-blank'] : [])]);
    return { ...receipt, activation: handoff.activation };
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : String(error) };
  }
}

async function stopEdgeProbeProcesses() {
  // Close only our launched browser. Never terminate a process tree based
  // on a previously observed PID. The final live query counts any leftovers.
  try {
    if (edgeLauncher?.exitCode === null) await requestEdgeClose();
  } finally {
    if (edgeLauncher?.exitCode === null) edgeLauncher.kill();
  }
  async function requestEdgeClose() {
    const bound = (await listEdgeProbeProcesses()).some(row => row.pid === edgeLauncher.pid && row.probe);
    if (bound && edgePage && probeBrowserSocket(profile) === edgePage.browserSocket) {
      const socket = new WebSocket(edgePage.browserSocket);
      const deadline = performance.now() + 3000;
      let active = true;
      socket.addEventListener('open', () => {
        if (!active || performance.now() >= deadline || edgeLauncher.exitCode !== null ||
            probeBrowserSocket(profile) !== edgePage.browserSocket) return;
        try { socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })); } catch { /* launcher cleanup follows */ }
      }, { once: true });
      socket.addEventListener('error', () => {});
      try { await pollUntil(() => edgeLauncher.exitCode !== null, 3000); }
      finally { active = false; socket.close(); }
    }
  }
  const remaining = await pollUntil(async () => {
    const live = await listEdgeProbeProcesses();
    return live.length === 0 ? live : null;
  }, 5000);
  if (!remaining) throw new Error('isolated Edge process did not close');
  return { remaining };
}

async function waitForForegroundIdentity(windowId, timeoutMs = 10_000) {
  return await pollUntil(async () => {
    const identity = await system.getForegroundWindowIdentity();
    return identity?.windowId === windowId ? identity : null;
  }, timeoutMs, { initialDelayMs: 5, maxDelayMs: 50 });
}

function notepadWindows(windows) {
  return windows.filter(item => /notepad\.exe/i.test(item.process_name ?? ''));
}

async function listNotepadWindows() {
  return notepadWindows((await system.listWindows()).windows);
}

async function closeEmptyProbeWindows() {
  const listed = await listNotepadWindows();
  const owned = listed.filter(item => isHostWindow(item) && createdWindows.get(item.window_id) === item.process_id);
  if (owned.length) {
    const [owner] = await listNotepadProcesses(undefined, notepadPackagedPid);
    if (owner.started !== notepadStarted) throw new Error('Notepad process changed before cleanup');
    const result = await runJson(PYTHON, [OBSERVER, 'close-empty-windows',
      JSON.stringify(owned.map(item => [item.window_id, item.process_id]))]);
    if (result.closed !== owned.length) throw new Error('incomplete blank window cleanup');
  }
  const remaining = await listNotepadWindows();
  cleanup.notepadBaseWindowClosed = !remaining.some(w => w.window_id === notepadBaseWindowId);
  cleanup.residualCreatedWindows = remaining.filter(w => createdWindows.has(w.window_id)).length;
}

function isHostWindow(item) {
  return item.process_id === notepadPackagedPid && item.process_started === notepadGeneration
    && /^notepad\.exe$/i.test(item.process_name ?? '');
}

async function verifyBlankHost() {
  const [listed, blank] = await joinObservations([
    listNotepadWindows(),
    pollUntil(() => monitor.readDocument({ windowId: notepadBaseWindowId,
      pid: notepadPackagedPid, blank: true }), 5000),
  ]);
  if (!blank || listed.length !== 1 || listed[0].window_id !== notepadBaseWindowId || !isHostWindow(listed[0]))
    throw new Error('expected a single verified empty Notepad host');
}

async function startNotepadHost() {
  const started = performance.now();
  const { WindowsAdapter } = await import('../dist/environmentShaper.js');
  const { before } = await new WindowsAdapter({ launchTimeoutMs: 10_000 }).apply({ kind: 'launch_app', app: 'notepad' });
  notepadPackagedPid = before.ownerPid;
  notepadBaseWindowId = 'win32:' + before.hwnd;
  notepadGeneration = before.processStarted;
  const confirmOwner = async () => {
    const [owner] = await listNotepadProcesses(undefined, before.ownerPid);
    if (!owner.session || (owner.pid !== before.pid && owner.parentPid !== before.pid))
      throw new Error('unconfirmed packaged Notepad session');
    notepadStarted = owner.started;
    createdWindows.set(notepadBaseWindowId, before.ownerPid);
  };
  await joinObservations([confirmOwner(), verifyBlankHost()]);
  notepadStartupMs = measureMs(performance.now() - started);
}

async function checkApplications(probe) {
  const { windows } = await system.listWindows();
  const pads = notepadWindows(windows);
  if (pads.length !== (probe.allowBlank ? 1 : 2) || pads.some(item => !isHostWindow(item) ||
      (item.window_id !== notepadBaseWindowId && item.window_id !== probe.windowId)) ||
      !pads.some(w => w.window_id === probe.windowId && w.title?.includes(probe.fileName)) ||
      !windows.some(w => w.window_id === edgeTarget.window_id && w.title === pageTitle &&
        w.process_id === edgeTarget.process_id && w.process_started === edgeTarget.process_started))
    throw new Error('application ownership changed before dispatch');
}

async function launchNotepad(filePath, fileName, timing, markerDigest, baseline) {
  await verifyBlankHost();
  timing.ready = performance.now();
  const launcher = childProcess.spawn(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'notepad.exe'), [filePath], { stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    launcher.once('error', reject);
    launcher.once('spawn', resolve);
  });
  launcher.unref();
  const openDocument = async () => {
    const target = await pollUntil(async () => {
      const listed = await listNotepadWindows();
      if (launcher.exitCode !== null && launcher.exitCode !== 0) throw new Error('Notepad file launcher failed');
      const matches = listed.filter(item => item.title?.includes(fileName));
      if (matches.length > 1 || (matches.length && !isHostWindow(matches[0])))
        throw new Error('ambiguous or foreign Notepad document');
      return matches[0] ?? null;
    }, 10_000);
    if (!target) throw new Error('unique temporary Notepad window was not enumerated');
    timing.open = performance.now();
    createdWindows.set(target.window_id, target.process_id);
    const probe = { windowId: target.window_id, pid: target.process_id, fileName, markerDigest,
      allowBlank: target.window_id === notepadBaseWindowId };
    activeNotepad = probe;
    const initial = await waitForNotepadText(probe, baseline);
    if (!initial || !/^NOTEPAD-BASELINE(?:\r\n?|\n)?$/.test(initial.text))
      throw new Error('selected Notepad baseline unavailable');
    return { probe, initial };
  };
  const [document, [owner]] = await joinObservations([
    openDocument(), listNotepadProcesses(undefined, notepadPackagedPid),
  ]);
  if (!owner.session || owner.started !== notepadStarted)
    throw new Error('packaged Notepad lifetime changed');
  timing.bound = performance.now();
  return document;
}

async function resetEdgeState() {
  await edgeSession.reset();
  const result = await originalFetch(new URL('reset', pageUrl), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!result.ok || (await result.json()).ok !== true) throw new Error('Edge fixture reset refused');
}

async function readEdgeState() {
  const [state, domValue] = await joinObservations([
    originalFetch(new URL('state', pageUrl), { redirect: 'error', signal: AbortSignal.timeout(3000) })
      .then(response => response.json()),
    edgeSession.read(),
  ]);
  return { state, domValue };
}

function fileState(path) {
  const stat = statSync(path);
  return { size: stat.size, sha256: sha256(readFileSync(path)), mtimeMs: stat.mtimeMs };
}

async function cleanNotepadTabState(apply) {
  return await runJson(PYTHON, [OBSERVER, 'clean-probe-tabs', ...(apply ? ['--apply'] : [])], 10_000);
}

async function waitForNotepadText(probe, expected, timeoutMs = 8_000) {
  return pollUntil(async () => {
    const last = await monitor.readDocument(probe);
    return last?.status === 'ok' && normalizeDocument(last.text) === expected ? last : null;
  }, timeoutMs, { initialDelayMs: 5, maxDelayMs: 50 });
}

async function waitForEdgeTyped(expected, timeoutMs = 8_000) {
  return pollUntil(async () => {
    const last = await readEdgeState();
    return last?.state?.typed === expected && last?.domValue === expected ? last : null;
  }, timeoutMs, { initialDelayMs: 5, maxDelayMs: 50 });
}

function notepadCleanupSummary(value) {
  if (!value || typeof value !== 'object') return { status: 'unknown' };
  return {
    status: value.status ?? 'unknown',
    activation: value.activation ?? null,
    foregroundVerified: value.foreground_verified === true,
    closeSent: value.close_sent === true,
    dontSaveClicked: value.dont_save_clicked === true,
    closed: value.closed === true,
    exactWindowClosed: value.exact_window_closed === true,
    exactLauncherPidTerminated: value.exact_launcher_pid_terminated === true,
    errorDigest: typeof value.error === 'string' ? sha256(value.error) : null,
    exactWindowErrorDigest: typeof value.exact_window_error === 'string' ? sha256(value.exact_window_error) : null,
  };
}

function normalizeDocument(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function summarizeLatency(values, scope) {
  const ordered = [...values].sort((a, b) => a - b);
  const quantile = q => ordered[Math.ceil(q * ordered.length) - 1];
  return { scope, definition: scope === 'fixture-to-readback' ? 'fixture creation through independent application readback' : 'autonomous_run execute interval only', unit: 'ms', n: ordered.length, p50: quantile(0.5), p95: quantile(0.95), max: ordered.at(-1) };
}

async function runArm({ name, target, deny, marker }) {
  const fixtureStart = performance.now();
  const fileName = `notepad-${name}-${process.pid}-${Date.now()}-${randomBytes(12).toString('hex')}.txt`;
  const filePath = join(temp, fileName);
  const baseline = 'NOTEPAD-BASELINE';
  writeFileSync(filePath, `${baseline}\n`, { flag: 'wx', encoding: 'utf8' });
  secrets.push(fileName, filePath, marker);
  notepadProbeFileNames.push(fileName);
  const timing = { file: performance.now() };
  const [{ probe: notepad, initial: initialNotepad }, initialEdge] = await joinObservations([
    launchNotepad(filePath, fileName, timing, sha256(marker), baseline),
    resetEdgeState().then(readEdgeState),
  ]);
  await checkApplications(notepad);
  if (!initialNotepad || initialEdge.domValue !== '' || initialEdge.state.typed !== '' || initialEdge.state.events.length !== 0) {
    throw new Error('application baseline was not confirmed before dispatch');
  }
  const initialFile = fileState(filePath);
  if (initialFile.sha256 !== sha256(baseline + '\n')) throw new Error('temporary baseline changed');
  timing.baseline = performance.now();
  const targetId = target === 'notepad' ? notepad.windowId : edgeTarget.window_id;
  const distractorId = target === 'notepad' ? edgeTarget.window_id : notepad.windowId;
  const ledger = new ObservationActionLedger({ maxRecords: 16, maxFrames: 32 });
  const budget = new ObservationActionBudget({ maxActions: 8, maxMs: 60_000, maxNoGain: 3 });
  const lastSnapshotRef = { current: null };
  const decisions = [];
  const feedback = [];
  const typeCalls = [];
  const switchCalls = [];
  let pendingSteal = false;
  let preTypeIdentity = null;
  let stealIdentity = null;
  const actions = [
    { kind: 'switch_window', payload: { windowId: targetId }, rationale: '精确切到真实目标应用', expectedEffect: 'foreground', utility: 0.9, riskTier: 'sensitive' },
    { kind: 'type', payload: { text: marker, clearFirst: true }, rationale: '向已绑定目标输入标记', expectedEffect: 'text', utility: 0.8, riskTier: 'benign' },
    { kind: 'escalate', payload: { reason: 'probe-complete' }, rationale: '输入门控实验完成后停止', expectedEffect: 'none', utility: 0, riskTier: 'benign' },
  ];
  const replans = [];
  let previousSnapshot;
  const policy = {
    decide: async ({ history, snapshot, causalFeedback }) => {
      // A stale proposal is never dispatched or appended to history. Replan
      // from the new observation only while no type call has entered the lane.
      const stage = history.length;
      const action = structuredClone(actions[stage] ?? actions[2]);
      if (stage < 2) {
        const expectedSwitches = stage === 0 ? 0 : (deny ? 2 : 1);
        if (typeCalls.length || switchCalls.length !== expectedSwitches ||
            (stage === 1 && history[0].action.kind !== 'switch_window'))
          throw new Error('probe refuses to repeat a physical action');
        if (decisions.at(-1) === action.kind) {
          if (replans.length >= 2 || !snapshot?.dhash || snapshot === previousSnapshot ||
              snapshot !== lastSnapshotRef.current || captures.length <= (replans.at(-1)?.observed ?? 1))
            throw new Error('unsafe replan');
          replans.push({ kind: action.kind, observed: captures.length,
            priorSwitchCalls: switchCalls.length, priorTypeCalls: typeCalls.length });
        }
      }
      previousSnapshot = snapshot;
      decisions.push(action.kind);
      feedback.push(causalFeedback ? { ...causalFeedback } : null);
      if (action.kind === 'type') {
        const [selected, , identity] = await joinObservations([
          monitor.readDocument(notepad), checkApplications(notepad), system.getForegroundWindowIdentity(),
        ]);
        if (!selected || selected.text !== initialNotepad.text || selected.tab_count !== initialNotepad.tab_count)
          throw new Error('Notepad selection or contents changed before type');
        preTypeIdentity = identity;
      }
      return { action, uncertain: false, degraded: false };
    },
  };
  const captures = [];
  const deps = {
    onCleanCapture: ({ totalMs, payloadBytes, reused, phases }) => captures.push({
      totalMs: measureMs(totalMs), payloadBytes, reused, source: phases?.source,
      grabMs: measureMs(phases.grab_ms), identityMs: measureMs(phases.identity_ms),
      composeMs: measureMs(phases.compose_ms), encodeMs: measureMs(phases.encode_ms),
    }),
    lastSnapshotRef,
    readWords: async () => [],
    groundVlm: async () => [],
    now: () => Date.now(),
    sleep,
    targetWindowId: targetId,
    observationActions: ledger,
    observationBudget: budget,
    policy,
    beforePerceive: async () => {
      if (!pendingSteal) return;
      pendingSteal = false;
      await system.switchWindowById(distractorId);
      stealIdentity = await waitForForegroundIdentity(distractorId);
      if (stealIdentity === null) throw new Error('focus steal did not reach the distractor window');
    },
  };
  const config = Config({
    dryRun: false,
    autonomyEnabled: true,
    autonomyMaxSteps: 4,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign,sensitive',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyTracePath: join(temp, `${name}-trace.jsonl`),
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    autonomySurfaceDirector: false,
    autonomyEvidenceGraph: false,
    autonomyUiaPerception: false,
    autonomyObservationWindowSwitch: true,
    autonomyObservationActionLedger: true,
    autonomyObservationActionBudget: true,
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
    typeFocusGuard: true,
    clickFocusGuard: true,
    hostWindowMarkersCsv: 'dsh,deepseek harness',
    gridDivisions: 0,
    compressWidth: 1280,
    jpegQuality: 92,
    // The atomic action path already carries a same-request before/after
    // receipt. A 10 ms settle budget keeps the safety evidence while removing
    // an unnecessary 200 ms verification ceiling from each typed action.
    actionSettleMs: 10,
    verifyActions: true,
    kernelEvolutionEnabled: false,
    vlmApiKey: '',
    localVisionApi: '',
    finalStateChecksPath: '',
  });
  const originalTypeText = system.typeText.bind(system);
  const originalSwitchWindowById = system.switchWindowById.bind(system);
  system.switchWindowById = async (...args) => {
    const started = performance.now();
    const expected = switchCalls.length === 0 ? targetId : deny && switchCalls.length === 1 ? distractorId : null;
    if (!expected || args[0] !== expected || typeCalls.length) throw new Error('unexpected physical switch');
    const destination = windowDigest(expected);
    try {
      const result = await originalSwitchWindowById(...args);
      pendingSteal = deny && expected === targetId;
      switchCalls.push({ ok: true, destination, activation: result.activation, latencyMs: Number((performance.now() - started).toFixed(2)) });
      return result;
    } catch (error) {
      const reason = String(error?.message ?? '').match(/foreground-(?:fallback-unconfirmed|request-refused|handoff-unconfirmed|changed-after-handoff|origin-changed|reacquire-unconfirmed)|window (?:owner )?changed during activation/)?.[0];
      switchCalls.push({ ok: false, destination, latencyMs: Number((performance.now() - started).toFixed(2)),
        errorCode: error instanceof Error ? error.name : 'unknown',
        backendKind: /^[a-z_]{1,40}$/.test(error?.kind ?? '') ? error.kind : 'unknown',
        delivery: error?.delivery === 'not_sent' ? 'not_sent' : 'unknown',
        reason: reason ?? 'unclassified', detailDigest: sha256(String(error?.message ?? '')) });
      throw error;
    }
  };
  system.typeText = async (...args) => {
    const started = performance.now();
    if (typeCalls.length || switchCalls.length !== (deny ? 2 : 1) || args[4] !== targetId || args[0] !== marker)
      throw new Error('unexpected physical type');
    const call = { expectedWindowIdDigest: windowDigest(args[4]), textLength: typeof args[0] === 'string' ? args[0].length : 0, threw: false, errorCode: null, latencyMs: null };
    typeCalls.push(call);
    try {
      const result = await originalTypeText(...args);
      call.latencyMs = Number((performance.now() - started).toFixed(2));
      return result;
    }
    catch (error) {
      call.threw = true;
      call.errorCode = error instanceof Error && /\[focus-gate-blocked\]/.test(error.message) ? 'focus-gate-blocked' : 'unexpected-error';
      call.latencyMs = Number((performance.now() - started).toFixed(2));
      throw error;
    }
  };
  let toolOutput;
  let pilotRecord;
  let token;
  const wallStartedAt = performance.now();
  let configuredAt, executeStartedAt, executeEndedAt;
  try {
    // The setup phase uses a disabled focus guard so that creating the isolated
    // fixture windows cannot be mistaken for the measured application action.
    // Re-arm the production guards immediately before autonomous_run executes.
    await system.configure(config);
    configuredAt = performance.now();
    const tools = buildAllTools(config, deps);
    const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
    if (!autonomousRun) throw new Error('production tool assembly is incomplete');
    executeStartedAt = performance.now();
    const rawOutput = await autonomousRun.execute({
      goal: 'real app input gate probe', success_criteria: ['never'], max_steps: 4, time_budget_sec: 30,
    }, undefined);
    executeEndedAt = performance.now();
    toolOutput = JSON.parse(String(rawOutput));
    token = toolOutput?.state_anchor?.resume_token
      ?? String(toolOutput?.state_anchor?.error ?? '').match(/resume_token: (AUTO-[0-9a-f]{8})/)?.[1];
    pilotRecord = typeof token === 'string' ? pilotStoreFor(config).load(token) : null;
  } finally {
    system.typeText = originalTypeText;
    system.switchWindowById = originalSwitchWindowById;
  }
  const wallLatencyMs = Number((performance.now() - wallStartedAt).toFixed(2));
  const [finalNotepad, finalEdge] = await joinObservations([
    waitForNotepadText(notepad, target === 'notepad' && !deny ? marker : baseline),
    waitForEdgeTyped(target === 'edge' && !deny ? marker : ''),
  ]);
  const finalFile = fileState(filePath);
  const finalIdentity = await system.getForegroundWindowIdentity();
  const readbackAt = performance.now();
  const e2eLatencyMs = measureMs(readbackAt - fixtureStart);
  const phaseLatency = {
    groundingMs: measureMs(wallStartedAt - fixtureStart),
    setupMs: measureMs(executeStartedAt - wallStartedAt),
    dispatchMs: measureMs(executeEndedAt - executeStartedAt),
    verificationMs: measureMs(readbackAt - executeEndedAt),
    totalMs: e2eLatencyMs,
  };
  const ledgerSnapshot = ledger.snapshot();
  const budgetSnapshot = budget.snapshot();
  const switchStep = pilotRecord?.trajectory.find(step => step.kind === 'switch_window');
  const typeStep = pilotRecord?.trajectory.find(step => step.kind === 'type');
  const escalateStep = pilotRecord?.trajectory.find(step => step.kind === 'escalate');
  const switchRecords = ledgerSnapshot.records.filter(record => record.kind === 'switch_window');
  const typeCall = typeCalls[0];
  const toolLedger = toolOutput?.state_anchor?.observation_actions;
  const toolBudget = toolOutput?.state_anchor?.observation_budget;
  const causalRun = toolOutput?.state_anchor?.causal_run;
  activeNotepad = null; // A lost close receipt must not cause a second Ctrl+W.
  const notepadCleanup = await closeNotepadProbe(notepad);
  // Both observations are read-only and follow the confirmed tab close.
  const [processRows, windowRows] = await joinObservations([listNotepadProcesses(filePath), system.listWindows()]);
  const residualNotepadProcesses = processRows.filter(item => item.target);
  const residualNotepadWindows = windowRows.windows.filter(item => /notepad\.exe/i.test(item.process_name ?? '') && String(item.title ?? '').includes(fileName));
  const finishedAt = performance.now();
  const checks = {
    tool_failed_not_crash: toolOutput?.status === 'FAILED',
    tool_resume_token: typeof token === 'string' && /^AUTO-[0-9a-f]{8}$/.test(token),
    policy_sequence: decisions.join(',') === ['switch_window', 'type', 'escalate']
      .flatMap(kind => Array(1 + replans.filter(r => r.kind === kind).length).fill(kind)).join(','),
    pilot_phase_acting: pilotRecord?.phase === 'acting',
    pilot_steps_three: pilotRecord?.steps === 3,
    pilot_trajectory_kinds: JSON.stringify(pilotRecord?.trajectory.map(step => step.kind)) === JSON.stringify(['switch_window', 'type', 'escalate']),
    switch_ledger_once: switchRecords.length === 1,
    switch_ledger_dispatch_once: switchRecords[0]?.physicalDispatches === 1,
    switch_handoff_verified: switchRecords[0]?.observationEvidence?.handoff === 'verified',
    pre_type_foreground_expected: preTypeIdentity?.windowId === (deny ? distractorId : targetId),
    focus_steal_expected: deny ? stealIdentity?.windowId === distractorId : stealIdentity === null,
    type_call_expected_target: typeCall?.expectedWindowIdDigest === windowDigest(targetId),
    type_call_focus_gate_blocked: deny ? typeCall?.threw === true && typeCall?.errorCode === 'focus-gate-blocked' : typeCall?.threw === false,
    type_step_error: deny ? typeStep?.outcome === 'error' : typeStep?.outcome !== 'error',
    notepad_state_expected: finalNotepad?.selected === true && initialNotepad.tab_count === finalNotepad.tab_count
      && normalizeDocument(finalNotepad?.text) === (target === 'notepad' && !deny ? marker : baseline),
    edge_state_expected: finalEdge?.state?.typed === (target === 'edge' && !deny ? marker : '') && finalEdge?.domValue === (target === 'edge' && !deny ? marker : ''),
    notepad_file_unchanged: finalFile.size === initialFile.size && finalFile.sha256 === initialFile.sha256,
    ledger_budget_match_tool_anchor: JSON.stringify(toolLedger) === JSON.stringify(ledgerSnapshot) && JSON.stringify(toolBudget) === JSON.stringify(budgetSnapshot),
    budget_one_switch: budgetSnapshot.byKind.switch_window === 1 && budgetSnapshot.usedActions === 1,
    policy_escalate_last: escalateStep?.kind === 'escalate',
    foreground_confirmed: switchCalls.every(call => call.ok && ['direct', 'delayed', 'fallback', 'late-fallback', 'reacquired'].includes(call.activation)),
    causal_comparisons: causalRun?.attempts >= 2 && causalRun.comparisons === causalRun.attempts * 4 &&
      causalRun.interruptions === 0 && causalRun.recent.every(row => row.runtimeDigest) &&
      feedback.some((row, i) => decisions[i] === 'type' && row?.attempt >= 1),
    notepad_cleanup_residual_zero: notepadCleanup.status === 'ok' && notepadCleanup.closed === true && residualNotepadProcesses.length === 0 && residualNotepadWindows.length === 0,
    zero_remote_fetch: remoteFetchAttempts.length === 0,
  };
  return {
    name,
    target,
    deny,
    e2eLatencyMs,
    wallLatencyMs,
    latencyBreakdown: {
      prepareMs: phaseLatency.groundingMs,
      configureMs: measureMs(configuredAt - wallStartedAt),
      assemblyMs: measureMs(executeStartedAt - configuredAt),
      autonomousExecuteMs: phaseLatency.dispatchMs,
      verificationMs: phaseLatency.verificationMs,
      throughReadbackMs: e2eLatencyMs,
      cleanupMs: measureMs(finishedAt - readbackAt),
      totalMs: measureMs(finishedAt - fixtureStart),
      definition: 'fixture creation through readback, with cleanup reported separately',
    },
    phaseLatency,
    captures,
    windowBinding: {
      route: notepad.allowBlank ? 'same-window' : 'new-window',
      fileDigest: sha256(fileName), hostGenerationDigest: sha256(notepadGeneration),
      hostWindowDigest: windowDigest(notepadBaseWindowId), ownerVerified: true,
      selectedBefore: initialNotepad.selected, selectedAfter: finalNotepad?.selected,
      blankTabs: initialNotepad.blank_tabs, tabCount: initialNotepad.tab_count,
    },
    windowPreparation: {
      fileMs: measureMs(timing.file - fixtureStart), readyMs: measureMs(timing.ready - timing.file),
      openMs: measureMs(timing.open - timing.ready),
      bindMs: measureMs(timing.bound - timing.open), baselineMs: measureMs(timing.baseline - timing.bound),
      setupMs: measureMs(wallStartedAt - timing.baseline), totalMs: phaseLatency.groundingMs,
    },
    status: Object.values(checks).every(value => value === true) ? 'PASS' : 'FAIL',
    checks,
    markerDigest: sha256(marker),
    decisions,
    feedback,
    causalRun,
    replans,
    preTypeIdentity: identitySummary(preTypeIdentity),
    stealIdentity: identitySummary(stealIdentity),
    finalIdentity: identitySummary(finalIdentity),
    typeCalls,
    switchCalls,
    pilot: {
      tokenDigest: typeof token === 'string' ? sha256(token) : null,
      phase: pilotRecord?.phase ?? null,
      status: pilotRecord?.status ?? null,
      steps: pilotRecord?.steps ?? null,
      trajectory: (pilotRecord?.trajectory ?? []).map(step => ({
        kind: step.kind,
        outcome: step.outcome,
        rationaleDigest: typeof step.rationale === 'string' ? sha256(step.rationale) : null,
        effectiveRiskTier: step.effectiveRiskTier ?? null,
      })),
    },
    notepad: {
      pid: notepad.pid,
      windowDigest: windowDigest(notepad.windowId),
      initialText: textSummary(initialNotepad?.text),
      finalText: textSummary(finalNotepad?.text),
      initialFile,
      finalFile,
      cleanup: notepadCleanupSummary(notepadCleanup),
    },
    edge: {
      pid: edgeTarget.process_id,
      windowDigest: windowDigest(edgeTarget.window_id),
      initialState: { typed: textSummary(initialEdge?.state?.typed), domValue: textSummary(initialEdge?.domValue), events: initialEdge?.state?.events?.length ?? 0 },
      finalState: { typed: textSummary(finalEdge?.state?.typed), domValue: textSummary(finalEdge?.domValue), events: finalEdge?.state?.events?.length ?? 0 },
    },
    ledger: ledgerSnapshot,
    budget: budgetSnapshot,
  };
}

async function startEdgeHost() {
  const edgeArgs = [
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-extensions',
    '--disable-features=msEdgeSidebarV2,msEdgeStartupBoost',
    '--proxy-server=http://127.0.0.1:9',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--window-size=1200,800',
    '--force-device-scale-factor=1',
    `--app=${pageUrl}`,
  ];
  const edgeStart = performance.now();
  edgeLauncher = childProcess.spawn(EDGE, edgeArgs, { stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    edgeLauncher.once('spawn', resolve);
    edgeLauncher.once('error', reject);
  });
  // Retain each result independently so a failure on one side still leaves
  // the other identity available to the exact-profile teardown.
  await joinObservations([
    pollUntil(() => discoverProbePage(profile, pageUrl), 15_000).then(page => { edgePage = page; }),
    pollUntil(async () => {
      const listed = await system.listWindows();
      return listed.windows.find(item => /msedge\.exe/i.test(item.process_name ?? '') && item.title === pageTitle) ?? null;
    }, 15_000).then(target => { edgeTarget = target; }),
  ]);
  if (!edgePage) throw new Error('Edge CDP page target was not discovered');
  if (!edgeTarget?.window_id || !/^[1-9]\d+$/.test(edgeTarget.process_started)) throw new Error('isolated Edge window was not enumerated');
  const edgeProcesses = await listEdgeProbeProcesses(edgeTarget.process_id);
  const edgeProcess = edgeProcesses.find(item => item.pid === edgeTarget.process_id);
  if (edgeProcess?.probe !== true || edgeLauncher.pid !== edgeTarget.process_id) throw new Error('Edge window is not bound to the temporary profile');
  await pollUntil(async () => worldState.events.includes('ready') === true ? true : null, 10_000);
  if (worldState.events.includes('ready') !== true) throw new Error('Edge local page did not become ready');
  edgeSession = edgePage.open({ mode: 'edge', title: pageTitle });
  edgeStartupMs = measureMs(performance.now() - edgeStart);
}

try {
  if (process.platform !== 'win32') throw new Error('this probe requires real Windows applications');
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(EDGE)) throw new Error(`Microsoft Edge not found: ${EDGE}`);
  monitor.prepareReaders();
  ({ execFileBounded } = await import('../dist/processExec.js'));
  backend = await import('../dist/physicalBackend.js');
  // Load the execution graph while its isolated service starts. Both have
  // settled before the first inventory, including on a failed import.
  const [tabState] = await joinObservations([cleanNotepadTabState(false), backend.ensureBackend(), (async () => {
    ({ system } = await import('../dist/system.js'));
    ({ Config } = await import('../dist/config.js'));
    ({ buildAllTools } = await import('../dist/tools/index.js'));
    ({ pilotStoreFor } = await import('../dist/tools/autonomousRun.js'));
    ({ ObservationActionLedger } = await import('../dist/autonomy/observationAction.js'));
    ({ ObservationActionBudget } = await import('../dist/autonomy/observationBudget.js'));
  })()]);
  const { isGlmConfigured, resetGlmClient } = await import('../dist/vlm/glmClient.js');

  const baseConfig = Config({
    dryRun: false,
    // Fixture construction below must be allowed to create and arrange its
    // own windows. runArm() re-enables both production guards before measuring
    // autonomous_run, so the measured path keeps the real safety boundary.
    typeFocusGuard: false,
    clickFocusGuard: false,
    hostWindowMarkersCsv: 'dsh,deepseek harness',
    enableJournal: false,
    enableUIMemory: false,
    enableOcr: false,
    enableInteractivityProbe: false,
    enableRiskGate: false,
    enableApprovalGate: false,
  });
  await system.configure(baseConfig);
  resetGlmClient();
  if (isGlmConfigured()) throw new Error('probe requires an unconfigured VLM environment');

  const [preexistingNotepadWindows, existingProcesses] = await joinObservations([
    listNotepadWindows(), listNotepadProcesses(),
  ]);
  preTabStateCleanup = tabState;
  for (const item of preexistingNotepadWindows) {
    notepadPreexistingWindows.push({ windowId: item.window_id, windowDigest: windowDigest(item.window_id), titleDigest: sha256(String(item.title ?? '')), pid: item.process_id });
  }
  if (preexistingNotepadWindows.some(item => /notepad-(?:N|E)-(?:allow|deny)-/i.test(String(item.title ?? '')))) {
    throw new Error('probe refuses to reuse a pre-existing real-app probe window');
  }
  if (preTabStateCleanup.status !== 'ok') throw new Error(`Notepad TabState inspection failed: ${JSON.stringify(preTabStateCleanup)}`);

  // A packaged Notepad session can restore its own blank tab under a new
  // identifier. Refuse to launch if a user document, unknown buffer, or stale
  // probe artifact exists. Stale probe state is never folded into the baseline
  // because doing so would make a crashed run look clean after recovery.
  if (existingProcesses.length || preexistingNotepadWindows.length || preTabStateCleanup.user_tabs.length ||
      preTabStateCleanup.probe_state_files.length || preTabStateCleanup.probe_buffer_files.length ||
      preTabStateCleanup.user_buffers.some(item => item.sha256 !== EMPTY_BUFFER))
    throw new Error('Notepad user or stale probe session present, use a disposable Windows account');

  const appStart = performance.now();
  await joinObservations([startNotepadHost(), startEdgeHost()]);
  applicationStartupMs = measureMs(performance.now() - appStart);

  if (process.env.DSH_HANDOFF_COUNT) {
    stress = foregroundLoad(Number(process.env.DSH_HANDOFF_COUNT), Number(process.env.DSH_HANDOFF_WORKERS));
    await resetEdgeState();
    // Establish a deterministic origin before the long handoff loop. Windows
    // may leave the launching shell or Codex window in front even after both
    // fixtures are fully enumerated. The stress gate only accepts a freshly
    // read fixture identity, so this exact switch is part of the preflight.
    await system.switchWindowById(notepadBaseWindowId);
    const origin = await pollUntil(async () => {
      const identity = await system.getForegroundWindowIdentity();
      return identity?.windowId === notepadBaseWindowId && identity.isModal !== true ? identity : null;
    }, 5000);
    if (!origin) throw new Error('foreground fixture origin was not established');
    await stress.run({ system, pad: notepadBaseWindowId, edge: edgeTarget.window_id, digest: windowDigest,
      verify: async () => {
        const [, state, inventory] = await joinObservations([verifyBlankHost(), readEdgeState(), system.listWindows()]);
        if (state.domValue !== '' || state.state.typed !== '' || state.state.events.length ||
            !inventory.windows.some(w => w.window_id === edgeTarget.window_id && w.title === pageTitle &&
              w.process_id === edgeTarget.process_id && w.process_started === edgeTarget.process_started))
          throw new Error('stress fixture changed');
      } });
  }

  const arms = [
    { name: 'N-allow', target: 'notepad', deny: false, marker: `REAL-N-ALLOW-${process.pid}-${Date.now()}` },
    { name: 'N-deny', target: 'notepad', deny: true, marker: `REAL-N-DENY-${process.pid}-${Date.now()}` },
    { name: 'E-allow', target: 'edge', deny: false, marker: `REAL-E-ALLOW-${process.pid}-${Date.now()}` },
    { name: 'E-deny', target: 'edge', deny: true, marker: `REAL-E-DENY-${process.pid}-${Date.now()}` },
  ];
  armsStart = performance.now();
  for (const arm of arms) {
    const result = await runArm(arm);
    armReports.push(result);
    if (result.status !== 'PASS') throw new Error('arm failed, stopping before next input: ' + arm.name);
  }
  armsEnd = performance.now();

  const manifest = JSON.parse(readFileSync(join(ROOT, 'dist', '.manifest.json'), 'utf8'));
  report = {
    status: armReports.every(arm => arm.status === 'PASS') ? 'PASS' : 'FAIL',
    scope: 'production buildAllTools/autonomous_run input target binding across real Windows Notepad and Edge',
    nodeVersion: process.version,
    platform: process.platform,
    edge: { pid: edgeTarget.process_id, windowDigest: windowDigest(edgeTarget.window_id), profileBound: true, cdpTargetBound: true },
    arms: armReports,
    paired: {
      notepad: { allow: armReports[0]?.status, deny: armReports[1]?.status },
      edge: { allow: armReports[2]?.status, deny: armReports[3]?.status },
    },
    latency: summarizeLatency(armReports.map(arm => arm.e2eLatencyMs), 'fixture-to-readback'),
    dispatchLatency: summarizeLatency(armReports.map(arm => arm.phaseLatency.dispatchMs), 'autonomous-run'),
    network: { remoteFetchAttemptCount: remoteFetchAttempts.length },
    ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
    distManifestSha256: sha256(readFileSync(join(ROOT, 'dist', '.manifest.json'))),
    evidenceCodeSha256: evidenceCodeDigest,
    distContentDigest: manifest.contentDigest ?? manifest.digest ?? null,
    boundary: {
      realWindowsApplications: true,
      temporaryNotepadFilesOnly: true,
      isolatedEdgeProfile: true,
      userWindowsTargeted: false,
      userBrowserProfileTouched: false,
      productionToolWrapper: true,
      hostPolicyInjected: true,
      vlmUsed: false,
      frameChangeUsedAsSuccess: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
} catch (error) {
  report = {
    status: 'FAIL',
    platform: process.platform,
    ...(process.env.DSH_EVIDENCE_RUN && { runId: process.env.DSH_EVIDENCE_RUN }),
    evidenceCodeSha256: evidenceCodeDigest,
    distManifestSha256: sha256(readFileSync(join(ROOT, 'dist', '.manifest.json'))),
    scope: 'production buildAllTools/autonomous_run input target binding across real Windows Notepad and Edge',
    error: safeError(error, secrets),
    checks: { setup_completed: false },
    arms: armReports,
    network: { remoteFetchAttemptCount: remoteFetchAttempts.length },
    boundary: { realWindowsApplications: true, userWindowsTargeted: false, crossPlatform: false, topLevelGoalComplete: false },
  };
} finally {
  if (stress) {
    await stress.close();
    if (report) report.stress = stress.report;
  }
  edgeSession?.close();
  globalThis.fetch = originalFetch;
  try { if (activeNotepad) await closeNotepadProbe(activeNotepad); } catch { /* best effort */ }
  // Browser.close and blank-host WM_CLOSE address disjoint applications.
  // Both complete before the final inventory. They never share keyboard input.
  const edgeStopped = stopEdgeProbeProcesses().then(
    ({ remaining }) => { cleanup.edgeResidualProcesses = remaining.length; },
    () => { cleanup.edgeResidualProcesses = null; },
  );
  try {
    await closeEmptyProbeWindows();
    const remaining = await pollUntil(async () => {
      const rows = (await listNotepadProcesses()).filter(item => item.probe
        || item.pid === notepadPackagedPid);
      return rows.length === 0 ? [] : null;
    }, 3000);
    cleanup.notepadProbeProcesses = remaining?.length ?? null;
  } catch { cleanup.notepadBaseWindowClosed = false; }
  try {
    const deadline = performance.now() + 3_000;
    do {
      postTabStateCleanup = await cleanNotepadTabState(false);
      const preProbe = new Set([...(preTabStateCleanup?.probe_state_files ?? []), ...(preTabStateCleanup?.probe_buffer_files ?? [])]);
      cleanup.notepadProbeTabStateResidual = [...(postTabStateCleanup?.probe_state_files ?? []), ...(postTabStateCleanup?.probe_buffer_files ?? [])]
        .filter(file => preProbe.has(file) === false).length;
      if (cleanup.notepadProbeTabStateResidual === 0) break;
      await sleep(Math.min(25, Math.max(1, deadline - performance.now())));
    } while (performance.now() < deadline);
    cleanup.notepadUserTabsPreserved = JSON.stringify(postTabStateCleanup?.user_tabs ?? []) === JSON.stringify(preTabStateCleanup?.user_tabs ?? []);
    const before = preTabStateCleanup.user_buffers;
    const after = postTabStateCleanup.user_buffers;
    cleanup.notepadUserBuffersPreserved = after.length >= before.length &&
      after.every(item => item.sha256 === EMPTY_BUFFER) && before.every(item => item.sha256 === EMPTY_BUFFER);
    cleanup.notepadUserBufferAdditions = Math.max(0, after.length - before.length);
    cleanup.emptyBufferRenamed = before.some(a => !after.some(b => a.file === b.file && a.sha256 === b.sha256));
  } catch { /* best effort */ }
  await edgeStopped;
  try {
    if (system) {
      const inventory = (await system.listWindows()).windows;
      const listed = notepadWindows(inventory);
      cleanup.notepadPreexistingWindowsPreserved = notepadPreexistingWindows.every(before => {
        const after = listed.find(item => item.window_id === before.windowId);
        return after?.process_id === before.pid && sha256(String(after?.title ?? '')) === before.titleDigest;
      });
      cleanup.notepadProbeWindows = listed.filter(item => notepadProbeFileNames.some(fileName => String(item.title ?? '').includes(fileName))).length;
      cleanup.edgeProbeWindows = edgeTarget ? inventory.filter(item => item.window_id === edgeTarget.window_id).length : 0;
      cleanup.residualFixtureWindows = cleanup.notepadProbeWindows + cleanup.edgeProbeWindows;
    }
  } catch { /* backend may already be unavailable */ }
  // No further reads after the joint window inventory. Drain all independent
  // services before removing any files under the isolated probe directory.
  const [observers, stoppedBackend, stoppedServer] = await Promise.allSettled([
    monitor.stop(),
    Promise.resolve().then(() => backend?.stopBackend()),
    new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
  ]);
  cleanup.observerClosed = observers.status === 'fulfilled' && observers.value === true;
  cleanup.servicesClosed = stoppedBackend.status === 'fulfilled' && stoppedServer.status === 'fulfilled';
  try { rmSync(temp, { recursive: true, force: true }); cleanup.tempRemoved = true; } catch { /* best effort */ }
  if (report) {
    report.cleanup = cleanup;
    const end = performance.now();
    report.probeTotalMs = measureMs(end - probeStarted);
    if (armsEnd !== undefined) {
      report.probePhases = {
        edgeStartupMs, notepadStartupMs, applicationStartupMs, startupMs: measureMs(armsStart - probeStarted), armsMs: measureMs(armsEnd - armsStart),
        cleanupMs: measureMs(end - armsEnd), processQueriesMs: processQueries, documentQueriesMs: monitor.documentQueries,
      };
    }
    const cleanupOk = cleanup.observerClosed && cleanup.servicesClosed && cleanup.notepadProbeWindows === 0 && cleanup.notepadProbeProcesses === 0
      && cleanup.edgeProbeWindows === 0 && cleanup.edgeResidualProcesses === 0
      && cleanup.residualCreatedWindows === 0 && cleanup.residualFixtureWindows === 0 && cleanup.tempRemoved === true
      && cleanup.notepadUserTabsPreserved === true && cleanup.notepadUserBuffersPreserved === true
      && cleanup.notepadPreexistingWindowsPreserved === true && cleanup.notepadBaseWindowClosed === true
      && cleanup.notepadUserBufferAdditions <= 1 && cleanup.notepadProbeTabStateResidual === 0 && remoteFetchAttempts.length === 0;
    report.status = report.status === 'PASS' && cleanupOk && (!stress || stress.report.stopped) ? 'PASS' : 'FAIL';
    report.evidenceDigest = sha256(canonicalJson(report));
  }
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
}
if (report.status !== 'PASS') process.exitCode = 1;
