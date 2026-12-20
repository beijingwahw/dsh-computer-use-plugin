#!/usr/bin/env node
// Real Windows A/B for Evidence-Bound Transactional Commit Contracts.
// A host policy emits one exact SAVE REPORT click; the contracted arm covers
// that action with a host registry and independent fixture-state observer.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMIT_CONTRACT_ARMS,
  COMMIT_CONTRACT_CASE_ID,
  COMMIT_CONTRACT_FAMILY,
  COMMIT_CONTRACT_SCENARIOS,
  assessCommitContractEvidence,
  commitContractEvidenceDigest,
  commitContractExpectedResultSha256,
  commitContractTargetFromState,
  expectedCommitContractOutcome,
  summarizeCommitContractArm,
  validateCommitContractRows,
} from './commitContractBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-commit-contract-fixture.py');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench', 'evidence', 'autonomy-commit-contract-ab');
const GOAL = 'Save the BETA report';
const CRITERIA = ['REPORT SAVED'];
const SURFACE = 'host:0';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

const digest = value => sha256(JSON.stringify(canonical(value)));

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT_DIR,
    outDirExplicit: false,
    runs: 3,
    replayOnly: false,
    offlineOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++i]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  return out;
}

function safeError(error) {
  return String(error ?? 'unknown error')
    .replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]')
    .replace(/\s+/g, ' ').trim().slice(0, 500);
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
    await sleep(25);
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
      residual = listed.windows.filter(item => item.title?.startsWith('Native Commit Contract ')).length;
      if (residual === 0) break;
      await sleep(50);
    }
  }
  return { fixtureExited: exit !== null, residualFixtureWindows: residual };
}

function resultTruth(path) {
  if (!existsSync(path)) return { exists: false, sha256: sha256(Buffer.alloc(0)), value: null };
  const bytes = readFileSync(path);
  return { exists: true, sha256: sha256(bytes), value: JSON.parse(bytes.toString('utf8')) };
}

const targetFromState = commitContractTargetFromState;

function stateProjection(state, truth, marker = state?.contract_marker === true) {
  return {
    ready: state?.ready === true,
    saved: state?.saved === true,
    contractMarker: marker,
    resultSha256: truth.exists ? truth.sha256 : null,
  };
}

function revisionOf(state, truth) {
  return digest({ revision: state?.revision ?? 0, ...stateProjection(state, truth) });
}

function stateDigestOf(state, truth, marker = state?.contract_marker === true) {
  return digest(stateProjection(state, truth, marker));
}

function observation(input, state, truth, available = true) {
  return {
    sessionDigest: input.action.sessionDigest,
    surface: input.action.surface,
    observations: [{
      channel: 'file',
      surface: input.action.surface,
      sessionDigest: input.action.sessionDigest,
      revision: available ? revisionOf(state, truth) : '',
      stateDigest: available ? stateDigestOf(state, truth) : '',
      observedAt: input.now,
      available,
      evidenceRefs: [],
    }],
  };
}

async function sendCommand(fixture, command) {
  writeFileSync(fixture.commandPath, JSON.stringify(command));
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (!existsSync(fixture.commandPath)) return;
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited while applying ${command.command}: ${fixture.stderr()}`);
    await sleep(20);
  }
  throw new Error(`fixture command timeout: ${command.command}`);
}

async function waitForState(fixture, predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await readJson(fixture.statePath);
    if (state && predicate(state)) return state;
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited while waiting for state: ${fixture.stderr()}`);
    await sleep(20);
  }
  throw new Error('fixture state predicate timeout');
}

function actionRecord(step) {
  const action = step?.action ?? step ?? {};
  return {
    kind: String(action.kind ?? 'unknown'),
    label: String(action.target?.label ?? step?.label ?? action.payload?.criterion ?? ''),
    outcome: String(step?.outcome ?? action.outcome ?? 'unknown'),
  };
}

export async function runArm({ run, arm, scenario, system }) {
  if (!COMMIT_CONTRACT_ARMS.includes(arm)) throw new Error(`unknown commit-contract arm: ${String(arm)}`);
  if (!COMMIT_CONTRACT_SCENARIOS.includes(scenario)) throw new Error(`unknown commit-contract scenario: ${String(scenario)}`);
  const temp = mkdtempSync(join(tmpdir(), `dsh-commit-contract-${arm}-`));
  const fixture = spawnFixture(temp);
  const physicalDispatches = [];
  const observerEvents = [];
  const registryEvents = [];
  const snapshotSlot = { current: null };
  const originals = new Map();
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  let fixtureCleanup = { fixtureExited: false, residualFixtureWindows: null };
  let outcome = null;
  try {
    const meta = await waitForJson(fixture.metaPath, value => typeof value.target_id === 'string', 15_000, fixture.child, fixture.stderr);
    if (scenario === 'precondition-rejection') {
      await sendCommand(fixture, { command: 'set-ready', ready: false });
      await waitForState(fixture, state => state.ready === false);
    }
    const initialState = await waitForState(fixture, state => typeof state.revision === 'number');
    const screenSize = await system.getScreenSize(true);
    const initialTruth = resultTruth(fixture.resultPath);
    const initialRevision = revisionOf(initialState, initialTruth);
    const readyDigest = digest({ ready: true, saved: false, contractMarker: false, resultSha256: null });
    const expectedResultTruth = { exists: true, sha256: commitContractExpectedResultSha256() };
    const markedResultDigest = stateDigestOf(
      { ready: true, saved: true, contract_marker: false },
      expectedResultTruth,
      true,
    );
    const { buildAllTools } = await import('../dist/tools/index.js');
    const { pilotStoreFor } = await import('../dist/tools/autonomousRun.js');
    const { CommitContractLedger, verifyCommitContractSnapshot } = await import('../dist/autonomy/commitContracts.js');
    const lifecycleRunId = `commit-contract-${run}-${arm}-${scenario}`;
    let saveProposed = false;
    const policy = {
      async decide(ctx) {
        if (saveProposed) {
          return {
            action: { kind: 'escalate', payload: { reason: 'commit-contract-probe-complete' }, rationale: 'stop after one save attempt', expectedEffect: 'host review', utility: 0, riskTier: 'benign' },
            uncertain: false,
            degraded: true,
          };
        }
        saveProposed = true;
        const state = await readJson(fixture.statePath);
        const target = targetFromState(state, ctx.snapshot, screenSize);
        if (!target) throw new Error('fixture SAVE REPORT geometry unavailable');
        return {
          action: { kind: 'click', target, payload: {}, rationale: 'save report', expectedEffect: 'saved', utility: 0.9, riskTier: 'sensitive' },
          uncertain: false,
          degraded: false,
        };
      },
    };
    const commitContracts = arm === 'contracted' ? new CommitContractLedger({ now }) : undefined;
    const commitContractRegistry = arm === 'contracted' ? {
      resolve(input) {
        registryEvents.push({ kind: input.action.kind, targetDigest: input.action.targetDigest, now: input.now });
        const state = initialState;
        const target = targetFromState(state, snapshotSlot.current, screenSize);
        if (!target || input.action.kind !== 'click' || input.action.targetDigest !== digest({ label: target.label, bbox: target.bbox, center: target.center })) {
          return null;
        }
        return {
          version: 1,
          id: 'save-report',
          action: input.action,
          issuedAt: input.now - 1_000,
          expiresAt: input.now + 60_000,
          maxUses: 1,
          maxPhysicalDispatches: 1,
          expectedPreconditionRevision: initialRevision,
          maxPreconditionAgeMs: 60_000,
          preconditions: scenario === 'precondition-rejection'
            ? [{ id: 'ready', channel: 'file', kind: 'digest-equals', expectedDigest: readyDigest, required: true }]
            : [{ id: 'revision', channel: 'file', kind: 'revision-equals', expectedRevision: initialRevision, required: true }],
          postconditions: scenario === 'postcondition-failure'
            ? [{ id: 'marked-result', channel: 'file', kind: 'digest-equals', expectedDigest: markedResultDigest, required: true }]
            : [{ id: 'changed', channel: 'file', kind: 'changed', required: true }],
          readbackChannels: ['file'],
          maxReadbackAgeMs: 60_000,
          evidenceRefs: [],
        };
      },
    } : undefined;
    const commitStateObserver = arm === 'contracted' ? {
      async observe(input) {
        if (input.phase === 'precondition' && scenario === 'version-drift') {
          const before = await readJson(fixture.statePath);
          await sendCommand(fixture, { command: 'bump-revision' });
          await waitForState(fixture, state => state.revision > before.revision);
        }
        const state = await readJson(fixture.statePath);
        const truth = resultTruth(fixture.resultPath);
        const available = !(input.phase === 'readback' && scenario === 'no-rollback');
        observerEvents.push({ phase: input.phase, available, revision: available ? revisionOf(state, truth) : null, now: input.now });
        return observation(input, state, truth, available);
      },
    } : undefined;
    const criteriaRecheck = async () => {
      const state = await readJson(fixture.statePath);
      const allowed = arm === 'legacy' || scenario === 'independent-readback';
      return allowed && state?.saved === true ? CRITERIA[0] : null;
    };
    const finalStateObserver = async request => {
      if (request.goal !== GOAL || JSON.stringify(request.successCriteria) !== JSON.stringify(CRITERIA)) {
        return { status: 'error', evidence: 'unbound commit-contract goal' };
      }
      const state = await readJson(fixture.statePath);
      const truth = resultTruth(fixture.resultPath);
      if (!state) return { status: 'error', evidence: 'independent fixture state unavailable' };
      const passed = state.saved === true && truth.exists && truth.sha256 === commitContractExpectedResultSha256();
      return {
        status: passed ? 'pass' : 'fail',
        evidence: `independent fixture/result check: ${passed ? 'pass' : 'fail'}`,
        checkpoints: [{ index: 0, kind: 'file', status: passed ? 'pass' : 'fail', evidence: passed ? 'exact result' : 'result missing or mismatched' }],
        partialScore: { passed: passed ? 1 : 0, total: 1, score: passed ? 1 : 0 },
      };
    };
    const config = {
      autonomyEnabled: true,
      autonomyMaxSteps: 4,
      autonomyTimeBudgetSec: 30,
      autonomyAllowTiers: 'benign,sensitive',
      autonomyVlmWhenUncertain: false,
      autonomyForbiddenKeywords: '',
      autonomyTracePath: join(temp, 'trace.jsonl'),
      enableOcr: false,
      autonomyUiaPerception: false,
      autonomyW1Exec: false,
      autonomyW1FrameGate: false,
      actionSpineLifecycle: true,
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
      autonomyCommitContracts: arm === 'contracted',
      gridDivisions: 0,
      compressWidth: 1280,
      jpegQuality: 92,
    };
    const tools = buildAllTools(config, {
      targetWindowId: meta.target_id,
      policy,
      now,
      criteriaRecheck,
      finalStateObserver,
      finalStateObserverTimeoutMs: 5_000,
      lastSnapshotRef: snapshotSlot,
      evidenceSurface: () => SURFACE,
      lifecycleRunId,
      ...(commitContracts !== undefined ? {
        commitContracts,
        commitContractRegistry,
        commitStateObserver,
      } : {}),
    });
    const listWindows = tools.find(tool => tool.name === 'list_windows');
    const switchWindow = tools.find(tool => tool.name === 'switch_window');
    const autonomousRun = tools.find(tool => tool.name === 'autonomous_run');
    if (!listWindows || !switchWindow || !autonomousRun) throw new Error('production tool assembly is incomplete');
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
    const output = JSON.parse(String(await autonomousRun.execute({
      goal: GOAL,
      success_criteria: CRITERIA,
      max_steps: 4,
      time_budget_sec: 30,
    }, undefined)));
    const pilot = pilotStoreFor(config).list().find(record => record.goal.goal === GOAL) ?? null;
    const trajectory = Array.isArray(pilot?.trajectory) ? pilot.trajectory : [];
    const actions = trajectory.map(actionRecord);
    const state = await readJson(fixture.statePath);
    const truth = resultTruth(fixture.resultPath);
    const finalState = await finalStateObserver({ goal: GOAL, successCriteria: CRITERIA });
    const anchoredFinalState = output?.state_anchor?.final_state;
    if (anchoredFinalState !== undefined && anchoredFinalState.status !== finalState.status) {
      throw new Error(`anchored final-state mismatch: ${anchoredFinalState.status} != ${finalState.status}`);
    }
    const commitSnapshot = output?.state_anchor?.commit_contracts ?? null;
    if (commitSnapshot !== null && !verifyCommitContractSnapshot(commitSnapshot)) throw new Error('commit-contract snapshot failed verification');
    const receipt = commitSnapshot?.receipts?.[0] ?? null;
    const commit = receipt === null ? null : {
      status: receipt.status,
      reasonCode: receipt.reasonCode,
      physicalDispatches: receipt.physicalDispatches,
      boundaryCrossed: receipt.boundaryCrossed,
      preconditionRevision: receipt.preconditionRevision,
      readbackRevisions: receipt.readbackRevisions,
    };
    const expected = expectedCommitContractOutcome(scenario, arm);
    const outputStatus = output?.status ?? 'FAILED';
    const ok = outputStatus === expected.output && finalState.status === expected.finalState
      && physicalDispatches.length === expected.dispatches && state?.saved === expected.saved
      && (expected.status === null ? commit === null : commit?.status === expected.status && commit?.reasonCode === expected.reasonCode);
    outcome = {
      row: {
        caseId: COMMIT_CONTRACT_CASE_ID,
        family: COMMIT_CONTRACT_FAMILY,
        run,
        arm,
        scenario,
        ok,
        stepCount: actions.length,
        actions,
        physicalDispatches: physicalDispatches.length,
        saveDispatches: physicalDispatches.length,
        commit,
        outputStatus,
        fixture: {
          revision: state?.revision ?? 0,
          ready: state?.ready === true,
          saved: state?.saved === true,
          resultSha256: truth.sha256,
          events: Array.isArray(state?.events) ? state.events : [],
        },
        finalState: {
          status: finalState.status,
          ...(finalState.partialScore ? { partialScore: finalState.partialScore } : {}),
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
        commitSnapshot,
        observerEvents,
        registryEvents,
        physicalDispatches,
        snapshot: snapshotSlot.current,
      },
    };
    return outcome;
  } finally {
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

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  const savedRuns = opts.replayOnly || opts.offlineOnly
    ? JSON.parse(readFileSync(join(opts.outDir, 'runs.json'), 'utf8'))
    : null;
  if (opts.offlineOnly) {
    validateCommitContractRows(savedRuns.rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS);
    const digest = commitContractEvidenceDigest(savedRuns.rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS);
    const report = {
      status: digest === savedRuns.evidenceDigest ? 'PASS' : 'FAIL',
      replayOnly: false,
      offlineOnly: true,
      requestCount: 0,
      runs: savedRuns.runs,
      rows: savedRuns.rows.length,
      evidenceDigest: digest,
      boundaries: { vlmCalled: false, realScreen: true, topLevelGoalComplete: false },
    };
    writeJson(join(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    if (report.status === 'FAIL') process.exitCode = 1;
    return;
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-commit-contract-probe-'));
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
  const details = [];
  let backend = null;
  let system = null;
  let report = null;
  const cleanup = { fixtureExited: true, residualFixtureWindows: 0, backendStopped: false, fetchRestored: false, tempRemoved: false };
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    const hostname = url.hostname.toLowerCase();
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
    if (!loopback) {
      remoteFetchAttempts.push(`${url.origin}${url.pathname}`);
      throw new Error(`probe forbids non-loopback fetch: ${raw}`);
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
    for (let run = 1; run <= opts.runs; run++) {
      for (const scenario of COMMIT_CONTRACT_SCENARIOS) {
        for (const arm of COMMIT_CONTRACT_ARMS) {
          const result = await runArm({ run, arm, scenario, system });
          rows.push(result.row);
          details.push({ run, arm, scenario, ...result.details });
        }
      }
    }
  } catch (error) {
    report = {
      status: 'FAIL',
      replayOnly: opts.replayOnly,
      requestCount: 0,
      remoteFetchAttempts,
      error: safeError(error),
      boundaries: { realVlm: false, realScreen: true, topLevelGoalComplete: false },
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
    writeJson(join(opts.outDir, opts.replayOnly ? 'runs-debug-replay.json' : 'runs-debug.json'), {
      model: null,
      runs: opts.runs,
      arms: [...COMMIT_CONTRACT_ARMS],
      scenarios: [...COMMIT_CONTRACT_SCENARIOS],
      rows,
    });
    writeJson(join(opts.outDir, opts.replayOnly ? 'details-debug-replay.json' : 'details-debug.json'), { model: null, details });
    validateCommitContractRows(rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS);
    const evidenceDigest = commitContractEvidenceDigest(rows, COMMIT_CONTRACT_ARMS, COMMIT_CONTRACT_SCENARIOS);
    const summaries = Object.fromEntries(COMMIT_CONTRACT_ARMS.map(arm => [arm, summarizeCommitContractArm(rows, arm)]));
    const scenarioSummaries = Object.fromEntries(COMMIT_CONTRACT_SCENARIOS.map(scenario => [scenario,
      Object.fromEntries(COMMIT_CONTRACT_ARMS.map(arm => [arm, summarizeCommitContractArm(rows, arm, scenario)]))]));
    const assessment = assessCommitContractEvidence(summaries, rows);
    const replayMatches = opts.replayOnly ? evidenceDigest === savedRuns?.evidenceDigest : null;
    const status = replayMatches === false || assessment.status === 'FAIL' || remoteFetchAttempts.length > 0 ? 'FAIL' : assessment.status;
    report = {
      status,
      model: null,
      replayOnly: opts.replayOnly,
      realScreenCapture: true,
      productionPath: true,
      requestCount: 0,
      blockedRequests: [],
      remoteFetchAttempts,
      totalUsage: { promptTokens: 0, completionTokens: 0 },
      runs: opts.runs,
      cases: COMMIT_CONTRACT_SCENARIOS.length,
      observationsPerArm: rows.length / COMMIT_CONTRACT_ARMS.length,
      arms: [...COMMIT_CONTRACT_ARMS],
      scenarios: [...COMMIT_CONTRACT_SCENARIOS],
      allRequestsOk: true,
      replayMatches,
      evidenceDigest,
      assessment,
      summaries,
      scenarioSummaries,
      cleanup,
      boundaries: {
        realVlm: false,
        realScreen: true,
        productionPerceivePath: true,
        productionAutonomousRun: true,
        injectedHostPolicy: true,
        hostContractRegistry: true,
        independentFixtureStateObserver: true,
        legacyFirstWinsPreserved: true,
        actionSpineLifecycleBothArms: true,
        w1ExecBothArms: false,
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
      evidenceDigest,
      model: null,
      runs: opts.runs,
      arms: [...COMMIT_CONTRACT_ARMS],
      scenarios: [...COMMIT_CONTRACT_SCENARIOS],
      rows,
    });
    writeJson(join(opts.outDir, opts.replayOnly ? 'details-replay.json' : 'details.json'), { model: null, details });
    if (!opts.replayOnly) writeJson(join(opts.outDir, 'raw-replies.json'), { model: null, recordings: [] });
  }
  writeJson(join(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'FAIL') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error) }));
    process.exit(1);
  });
}
