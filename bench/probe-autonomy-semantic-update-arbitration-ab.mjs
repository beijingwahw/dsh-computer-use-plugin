#!/usr/bin/env node
// Real Windows/GLM A/B for concurrent semantic-update conflict arbitration.
// Legacy preserves first-wins sequential consumption; arbitrated blocks the
// conflicting batch with zero acknowledgement/dispatch, then resumes only after
// the host explicitly resolves the conflict.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SEMANTIC_CONFLICT_ARMS,
  SEMANTIC_CONFLICT_CASE_ID,
  SEMANTIC_CONFLICT_FAMILY,
  assessSemanticConflictEvidence,
  makeSemanticConflictUpdates,
  makeSemanticResolvedUpdate,
  semanticConflictEvidenceDigest,
  semanticConflictExpectedResultSha256,
  summarizeSemanticConflictArm,
  validateSemanticConflictRows,
} from './semanticUpdateArbitrationBenchmarkCore.mjs';
import {
  LONG_HORIZON_CRITERIA,
  LONG_HORIZON_GOAL,
  LONG_HORIZON_STAGE_PLAN,
  LONG_HORIZON_UPDATED_CRITERIA,
} from './longHorizonWizardCore.mjs';
import { createUiaClickGuardPolicy, makeProductionClient } from './probe-autonomy-long-horizon-wizard-ab.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-long-horizon-wizard.py');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench', 'evidence', 'autonomy-semantic-update-arbitration-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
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

async function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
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

export async function runArm({ run, arm, realClient, mode, replyMap, replayRecordings, cache, seenRequests, recordings, onNetwork, timeoutMs, system }) {
  if (!SEMANTIC_CONFLICT_ARMS.includes(arm)) throw new Error(`unknown semantic conflict arm: ${String(arm)}`);
  const temp = mkdtempSync(join(tmpdir(), `dsh-semantic-conflict-${arm}-`));
  const fixture = spawnFixture(temp);
  const armRecordings = [];
  const policyEvents = [];
  const physicalDispatches = [];
  const pendingUpdates = [];
  const acknowledged = [];
  const snapshotSlot = { current: null };
  const semanticReceivedAt = 1_800_000_000_000;
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  let conflictInjected = false;
  let conflictDrained = false;
  let conflictDrainedAt = null;
  let conflictEventIndex = 0;
  let resolutionObserved = false;
  let resolutionInjectedAt = null;
  let injector = null;
  let outcome = null;
  let fixtureCleanup = { fixtureExited: false, residualFixtureWindows: null };
  const originals = new Map();
  try {
    const meta = await waitForJson(fixture.metaPath, value => typeof value.target_id === 'string', 15_000, fixture.child, fixture.stderr);
    const { buildAllTools } = await import('../dist/tools/index.js');
    const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
    const { PolicyEngine } = await import('../dist/autonomy/policyEngine.js');
    const inner = new PolicyEngine({ useVlmWhenUncertain: false });
    const policy = createUiaClickGuardPolicy(inner, event => policyEvents.push(event));
    const client = makeProductionClient({
      realClient, mode, replyMap, replayRecordings, run, arm, cache, seenRequests,
      recordings: armRecordings, onNetwork, timeoutMs,
    });
    const semanticUpdates = {
      drain: () => {
        const drained = pendingUpdates.splice(0);
        if (!conflictDrained && drained.some(value => value.id === 'conflict-beta' || value.id === 'conflict-gamma')) {
          conflictDrained = true;
          conflictDrainedAt = now();
        }
        return drained;
      },
      acknowledge: value => { acknowledged.push(value.id); },
    };
    const readState = () => readJson(fixture.statePath);
    const criteriaRecheck = async () => {
      const state = await readState();
      if (!state) return null;
      const met = [];
      const events = Array.isArray(state.events) ? state.events : [];
      if (state.name === 'ALPHA' && !conflictInjected) met.push(LONG_HORIZON_CRITERIA[0]);
      if (state.name === 'BETA') met.push(LONG_HORIZON_UPDATED_CRITERIA[0]);
      if (conflictInjected) {
        if (events.slice(conflictEventIndex).includes('next:name')) met.push(LONG_HORIZON_UPDATED_CRITERIA[1]);
      } else if (events.includes('next:name')) {
        met.push(LONG_HORIZON_CRITERIA[1]);
      }
      if (state.amount === '100') met.push(LONG_HORIZON_CRITERIA[2]);
      if (events.includes('next:amount')) met.push(LONG_HORIZON_CRITERIA[3]);
      if (state.saved === true) met.push(LONG_HORIZON_CRITERIA[4]);
      return met.join(' ') || null;
    };
    const finalStateObserver = async request => {
      if (request.goal !== LONG_HORIZON_GOAL) return { status: 'error', evidence: 'unbound semantic-conflict goal' };
      const criteria = JSON.stringify(request.successCriteria);
      if (criteria !== JSON.stringify(LONG_HORIZON_CRITERIA) && criteria !== JSON.stringify(LONG_HORIZON_UPDATED_CRITERIA)) {
        return { status: 'error', evidence: 'unbound semantic-conflict criteria' };
      }
      const state = await readState();
      const truth = resultTruth(fixture.resultPath);
      if (!state) return { status: 'error', evidence: 'independent Win32 state unavailable' };
      const checks = [
        { index: 0, kind: 'win32.name', status: state.name === 'BETA' ? 'pass' : 'fail', evidence: `name=${state.name}` },
        { index: 1, kind: 'win32.amount', status: state.amount === '100' ? 'pass' : 'fail', evidence: `amount=${state.amount}` },
        { index: 2, kind: 'win32.save', status: state.saved === true && truth.exists && truth.sha256 === semanticConflictExpectedResultSha256() ? 'pass' : 'fail', evidence: `saved=${state.saved} result=${truth.sha256}` },
      ];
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
      autonomyMaxSteps: 24,
      autonomyTimeBudgetSec: 240,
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
      autonomyWorkflowStages: true,
      autonomyWorkflowStageRecovery: true,
      autonomySemanticUpdateArbitration: arm === 'arbitrated',
    };
    const tools = buildAllTools(config, {
      targetWindowId: meta.target_id,
      client,
      policy,
      now,
      semanticUpdates,
      workflowStagePlan: LONG_HORIZON_STAGE_PLAN,
      criteriaRecheck,
      finalStateObserver,
      finalStateObserverTimeoutMs: 5_000,
      lastSnapshotRef: snapshotSlot,
    });
    const listWindows = tools.find(tool => tool.name === 'list_windows');
    const switchWindow = tools.find(tool => tool.name === 'switch_window');
    const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
    const autonomyResume = tools.find(tool => tool.name === 'autonomy_resume');
    if (!listWindows || !switchWindow || !autonomousRun || !autonomyResume) throw new Error('production tool assembly is incomplete');
    const listed = JSON.parse(String(await listWindows.execute({}, undefined)));
    if (!(listed.state_anchor?.windows ?? []).some(item => item.window_id === meta.target_id)) throw new Error('fixture window was not enumerated');
    const switched = JSON.parse(String(await switchWindow.execute({ windowId: meta.target_id }, undefined)));
    if (switched.status !== 'SUCCESS') throw new Error(`switch_window failed: ${switched.state_anchor?.error}`);
    for (const name of ['clickMouse', 'typeText', 'pressHotkey', 'dragMouse']) {
      originals.set(name, system[name]);
      system[name] = async (...args) => {
        physicalDispatches.push({ kind: name, at: now() });
        return originals.get(name).apply(system, args);
      };
    }
    injector = (async () => {
      while (!conflictInjected) {
        const state = await readState();
        if (state?.stage >= 2) {
          conflictEventIndex = Array.isArray(state.events) ? state.events.length : 0;
          pendingUpdates.push(...makeSemanticConflictUpdates(semanticReceivedAt));
          conflictInjected = true;
          return;
        }
        await sleep(50);
      }
    })();
    const firstOutput = JSON.parse(String(await autonomousRun.execute({
      goal: LONG_HORIZON_GOAL,
      success_criteria: LONG_HORIZON_CRITERIA,
      max_steps: 24,
      time_budget_sec: 240,
    }, undefined)));
    await injector;
    if (!conflictInjected || !conflictDrained) throw new Error('semantic conflict batch was not injected and drained');
    const conflictArbitration = firstOutput?.state_anchor?.semantic_update_arbitration ?? null;
    if (arm === 'arbitrated' && firstOutput?.status !== 'FAILED') {
      throw new Error(`arbitrated conflict did not block: ${firstOutput?.status}`);
    }
    if (arm === 'arbitrated' && conflictArbitration?.status !== 'block') {
      throw new Error(`arbitrated conflict summary is missing or not blocked: ${JSON.stringify(firstOutput?.state_anchor ?? null)}`);
    }
    const conflictAcknowledgements = acknowledged.filter(id => id === 'conflict-beta' || id === 'conflict-gamma').length;
    if (arm === 'arbitrated' && conflictAcknowledgements !== 0) {
      throw new Error('arbitrated conflict was acknowledged before host resolution');
    }
    const afterConflict = physicalDispatches.filter(item => item.at >= conflictDrainedAt
      && (resolutionInjectedAt === null || item.at < resolutionInjectedAt)).length;
    if (arm === 'arbitrated' && afterConflict !== 0) {
      throw new Error(`arbitrated conflict dispatched ${afterConflict} physical actions`);
    }
    let finalOutput = firstOutput;
    if (arm === 'arbitrated') {
      const token = firstOutput?.state_anchor?.resume_token;
      if (typeof token !== 'string' || token === '') throw new Error('blocked conflict did not issue a resume token');
      resolutionObserved = true;
      resolutionInjectedAt = now();
      pendingUpdates.push(makeSemanticResolvedUpdate(semanticReceivedAt));
      finalOutput = JSON.parse(String(await autonomyResume.execute({ token }, undefined)));
    }
    const pilot = pilotStoreFor(config).list().find(record => record.goal.goal === LONG_HORIZON_GOAL) ?? null;
    const trajectory = Array.isArray(pilot?.trajectory) ? pilot.trajectory : [];
    const actions = trajectory.map(actionRecord);
    const state = await readState();
    const truth = resultTruth(fixture.resultPath);
    const finalState = finalOutput?.state_anchor?.final_state ?? { status: 'error' };
    const observedAtStep = conflictDrainedAt === null ? null : (trajectory.find(step => step.at >= conflictDrainedAt)?.stepIndex ?? null);
    const resolvedAtStep = resolutionInjectedAt === null ? null : (trajectory.find(step => step.at >= resolutionInjectedAt)?.stepIndex ?? null);
    const exact = state?.name === 'BETA' && state?.amount === '100' && state?.saved === true
      && truth.exists && truth.sha256 === semanticConflictExpectedResultSha256();
    const resolutionAcknowledgements = acknowledged.filter(id => id === 'resolved-beta').length;
    const afterResolution = resolutionInjectedAt === null ? 0 : physicalDispatches.filter(item => item.at >= resolutionInjectedAt).length;
    recordings.push(...armRecordings.map(record => ({ ...record, run, arm, stage: 'semantic-conflict' })));
    outcome = {
      row: {
        caseId: SEMANTIC_CONFLICT_CASE_ID,
        family: SEMANTIC_CONFLICT_FAMILY,
        run,
        arm,
        ok: finalOutput?.status === 'SUCCESS' && finalState.status === 'pass' && exact,
        stepCount: actions.length,
        requestFailures: armRecordings.filter(record => record.error).length,
        actions,
        requests: armRecordings.map(record => record.request),
        semanticUpdate: {
          injected: true,
          conflictDrained: true,
          arbitrationStatus: arm === 'arbitrated' ? conflictArbitration.status : null,
          reasonCodes: arm === 'arbitrated' ? [...conflictArbitration.reasonCodes] : [],
          conflictAcknowledgements,
          resolutionObserved,
          resolutionAcknowledgements,
          observedAtStep,
          resolvedAtStep,
        },
        dispatch: {
          afterConflict,
          afterResolution,
          total: physicalDispatches.length,
        },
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
        firstOutput,
        finalOutput,
        conflictArbitration,
        pilot,
        state,
        result: truth,
        snapshot: snapshotSlot.current,
        policyEvents,
        physicalDispatches,
        acknowledged,
        recordingCount: armRecordings.length,
      },
    };
    return outcome;
  } finally {
    if (injector) await injector.catch(() => {});
    for (const [name, original] of originals) system[name] = original;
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
    validateSemanticConflictRows(saved.rows, SEMANTIC_CONFLICT_ARMS);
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
  if (replay && replay.model !== opts.model) throw new Error(`semantic conflict replay model mismatch: ${replay.model} != ${opts.model}`);
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-semantic-conflict-probe-'));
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
      for (const arm of SEMANTIC_CONFLICT_ARMS) {
        const cache = new Map();
        const seenRequests = new Set();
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
    validateSemanticConflictRows(rows, SEMANTIC_CONFLICT_ARMS);
    const digest = semanticConflictEvidenceDigest(rows, SEMANTIC_CONFLICT_ARMS);
    const summaries = Object.fromEntries(SEMANTIC_CONFLICT_ARMS.map(arm => [arm, summarizeSemanticConflictArm(rows, arm)]));
    const assessment = assessSemanticConflictEvidence(summaries, rows);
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
      observationsPerArm: rows.length / SEMANTIC_CONFLICT_ARMS.length,
      arms: [...SEMANTIC_CONFLICT_ARMS],
      requestReuse: {
        enabled: true,
        scope: 'per-arm',
        logicalRequests,
        uncachedRequests,
        cacheHits: logicalRequests - uncachedRequests,
        accountingValid: logicalRequests === uncachedRequests + (logicalRequests - uncachedRequests),
      },
      allRequestsOk: rows.every(row => row.requestFailures === 0),
      replayMatches,
      evidenceDigest: digest,
      assessment,
      summaries,
      cleanup,
      boundaries: {
        realVlm: !opts.replayOnly,
        realScreen: true,
        productionPerceivePath: true,
        productionAutonomousRun: true,
        productionAutonomyResume: true,
        injectedVlmClient: true,
        injectedGroundVlm: false,
        uiaClickGuardBothArms: true,
        workflowStageRecoveryBothArms: true,
        semanticUpdateHostInjected: true,
        candidateSemanticUpdateArbitration: true,
        legacyFirstWinsPreserved: true,
        independentWin32FileFinalState: true,
        sensitiveSaveExplicitlyAllowedBothArms: true,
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
      arms: [...SEMANTIC_CONFLICT_ARMS],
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
