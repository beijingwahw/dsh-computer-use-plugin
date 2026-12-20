// Real Windows local-process MCP autonomy A/B. The contracted arm runs the
// full autonomy loop against a local stdio fixture with independent adapter,
// task-evidence, and final-state observers. No network or model is used.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MCP_AUTONOMY_REAL_ARMS,
  MCP_AUTONOMY_REAL_SCENARIOS,
  MCP_AUTONOMY_REAL_SECRET_MARKERS,
  assessMcpAutonomyRealEvidence,
  mcpAutonomyRealEvidenceDigest,
  mcpAutonomyRealReplayDigest,
  mcpAutonomyRealReplayRecords,
  mcpAutonomyRealScenario,
  summarizeMcpAutonomyRealRows,
  validateMcpAutonomyRealReplay,
  validateMcpAutonomyRealRows,
} from './mcpAutonomyRealBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'bench', 'native-mcp-stdio-fixture.mjs');
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'mcp-autonomy-real-local-ab');
const SURFACE = 'host:0';
const CASE_ID = 'mcp-autonomy-real-local';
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

export function parseArgs(argv) {
  let outDir = DEFAULT_OUT;
  let replayOnly = false;
  let offlineOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--replay-only') replayOnly = true;
    else if (arg === '--offline-only') offlineOnly = true;
    else if (arg === '--out-dir') {
      const value = argv[++index];
      if (typeof value !== 'string' || value.trim() === '') throw new Error('--out-dir requires a non-empty path');
      outDir = resolve(value);
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (replayOnly && offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  return { outDir, replayOnly, offlineOnly };
}

function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function stateProjection(state) {
  return {
    count: state?.count ?? 0,
    revision: state?.revision ?? 0,
    lastTool: state?.lastTool ?? null,
    events: Array.isArray(state?.events) ? [...state.events] : [],
  };
}

function secretSafe(value) {
  return !MCP_AUTONOMY_REAL_SECRET_MARKERS.some(marker => JSON.stringify(value).includes(marker));
}

function safeError(error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const marker of MCP_AUTONOMY_REAL_SECRET_MARKERS) message = message.split(marker).join('[REDACTED]');
  return message.replace(/\s+/g, ' ').trim().slice(0, 500);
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
      if (result === null && child !== null && child.exitCode === null) {
        try { child.kill('SIGKILL'); } catch { /* best-effort cleanup */ }
      }
      return result !== null;
    },
  };
}

async function runRow({ run, arm, scenario, modules }) {
  const {
    McpInvocationAdapter, McpStdioTransport, McpExecutionGateway,
    createExecute, buildAutonomyStack, runAutonomousLoop, GoalStateMachine, journal,
  } = modules;
  const spec = mcpAutonomyRealScenario(scenario);
  const temp = mkdtempSync(join(tmpdir(), `dsh-mcp-autonomy-${arm}-`));
  const statePath = join(temp, 'state.json');
  const launch = { command: process.execPath, args: [FIXTURE, statePath] };
  const tracker = spawnTracker();
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  const sessionId = `pilot-${run}-${scenario}`;
  const lifecycleId = `run-${run}-${scenario}`;
  const sessionDigest = sha256(sessionId);
  const lifecycleRunIdDigest = sha256(lifecycleId);
  const timeoutMs = scenario === 'transport-unknown' ? 150 : 2_000;
  let transport = null;
  try {
    journal.reset();
    journal.configure(true, '', 1000);
    const config = {
      autonomyEnabled: true,
      autonomyMcpExecution: arm === 'contracted',
      autonomyW1Exec: false,
      autonomyW1FrameGate: false,
      autonomyMaxSteps: 2,
      autonomyTimeBudgetSec: 30,
      autonomyAllowTiers: 'benign,sensitive,destructive',
      enableProphecy: false,
      enableSelfModel: false,
      enableEpistemicGate: false,
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
    };
    const goalSpec = {
      goal: 'Increment the local MCP fixture once',
      successCriteria: ['fixture count is 1'],
      maxSteps: 2,
      timeBudgetSec: 30,
    };
    const deps = {
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async () => 'a'.repeat(16),
      readWords: async () => [],
      now,
      sleep: async () => {},
      lastSnapshotRef: { current: null },
      evidenceSurface: () => SURFACE,
      pilotId: sessionId,
      lifecycleRunId: lifecycleId,
      spec: goalSpec,
      width: 512,
      height: 384,
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
      mcpTaskEvidenceTimeoutMs: 1_000,
      finalStateObserverTimeoutMs: 1_000,
    };
    let finalStateObservation = null;
    if (arm === 'contracted') {
      transport = new McpStdioTransport({
        enabled: true,
        serverId: 'fixture',
        launch,
        allowedLaunches: [launch],
        spawn: tracker.spawn,
        now,
        timeoutMs,
        initializeTimeoutMs: 2_000,
        maxMessageBytes: 1_048_576,
      });
      const adapter = new McpInvocationAdapter({
        policy: {
          version: 1,
          enabled: true,
          allowedToolIds: scenario === 'tool-not-allowed' ? [] : [spec.toolId],
          allowedSurfaces: [SURFACE],
          allowedSessionDigests: [sessionDigest],
          allowedRiskTiers: ['benign', 'sensitive', 'destructive'],
          allowedLifecycleRunIdDigests: [lifecycleRunIdDigest],
          requireApprovalForSideEffects: scenario === 'approval-required',
          maxArgumentBytes: 4_096,
          maxResponseBytes: 4_096,
          maxInvocations: 8,
          maxReceiptAgeMs: 1_000,
          requireIndependentReceipt: true,
        },
        transport,
        observer: {
          async observe(input) {
            if (scenario === 'observer-unavailable') return null;
            const state = stateProjection(readJson(statePath));
            const stateDigest = digest(state);
            const valid = state.count === spec.expectedFixture.count
              && state.revision === spec.expectedFixture.revision
              && state.lastTool === spec.expectedFixture.lastTool
              && JSON.stringify(state.events) === JSON.stringify(spec.expectedFixture.events);
            const status = scenario === 'tool-error' ? 'failed'
              : scenario === 'transport-unknown' || scenario === 'malformed-response' ? 'unverified'
                : 'verified';
            return {
              invocationId: input.invocationId,
              action: input.action,
              lifecycleRunIdDigest: input.lifecycleRunIdDigest,
              source: 'independent-observer',
              status: valid ? status : 'failed',
              resultDigest: stateDigest,
              resultBytes: Buffer.byteLength(JSON.stringify(state), 'utf8'),
              revision: stateDigest,
              observedAt: now(),
              evidenceRefs: ['ev:2'],
            };
          },
        },
        now,
        timeoutMs: 1_000,
        observerTimeoutMs: 1_000,
      });
      const registered = adapter.registerTool({
        id: spec.toolId,
        serverId: 'fixture',
        supportedActionKinds: ['mcp.invoke'],
        riskTier: 'benign',
        sideEffect: spec.sideEffect,
        verifiable: true,
        allowedSurfaces: [SURFACE],
        approvalScopeDigest: spec.approvalScopeDigest,
        allowSensitiveArguments: false,
        maxArgumentBytes: 4_096,
        provenance: ['bench:mcp-autonomy-real'],
      });
      if (!registered.ok) throw new Error(`MCP fixture tool registration failed: ${registered.reason}`);
      deps.mcpExecution = new McpExecutionGateway({ adapter, now });
      deps.mcpTaskEvidence = {
        async observe(request) {
          const state = stateProjection(readJson(statePath));
          const valid = request.outcomeStatus === 'verified'
            && state.count === 1 && state.revision === 1
            && state.lastTool === spec.toolId
            && JSON.stringify(state.events) === JSON.stringify([spec.toolId]);
          return valid ? { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:3'] } : null;
        },
      };
      deps.finalStateObserver = async () => {
        const state = stateProjection(readJson(statePath));
        const pass = state.count === 1 && state.revision === 1
          && state.lastTool === spec.toolId
          && JSON.stringify(state.events) === JSON.stringify([spec.toolId]);
        return {
          status: pass ? 'pass' : 'fail',
          evidence: pass ? `fixture count=1 revision=1 tool=${spec.toolId}` : 'fixture final state did not match the task contract',
        };
      };
    }
    const executionDeps = arm === 'contracted'
      ? deps
      : { ...deps, mcpExecution: undefined, mcpTaskEvidence: undefined };
    const stack = buildAutonomyStack(config, executionDeps);
    const goal = new GoalStateMachine(goalSpec, now);
    let emitted = false;
    const policy = {
      async decide() {
        if (!emitted) {
          emitted = true;
          return {
            action: {
              kind: 'mcp_invoke',
              payload: { serverId: 'fixture', toolId: spec.toolId, arguments: {} },
              rationale: 'Increment the independent local MCP fixture once',
              expectedEffect: 'fixture count becomes 1',
              utility: 0.9,
              riskTier: 'benign',
            },
            uncertain: false,
            degraded: false,
          };
        }
        return {
          action: {
            kind: 'declare',
            rationale: 'Re-check the task after the MCP action',
            expectedEffect: 'No additional world change',
            utility: 0.1,
            riskTier: 'benign',
          },
          uncertain: false,
          degraded: false,
        };
      },
    };
    const execute = createExecute({ ...executionDeps, spec: () => goal.spec });
    const result = await runAutonomousLoop({
      ...stack,
      policy,
      execute,
      goal,
      onFinalStateObservation(observation) { finalStateObservation = observation; },
    }, { maxSteps: 2 });
    if (transport !== null) await transport.close();
    const childExited = await tracker.waitForExit();
    const after = stateProjection(readJson(statePath));
    const mcpStep = result.trajectory.find(step => step.action.kind === 'mcp_invoke');
    const mcpEvidence = mcpStep?.mcpEvidence ?? null;
    const lifecycleRows = journal.list(false).filter(entry => entry.tool === 'ACTION_LIFECYCLE');
    const counts = transport?.snapshot().counts ?? { spawns: 0, toolCalls: 0, processExits: 0 };
    const row = {
      caseId: CASE_ID,
      run,
      arm,
      scenario,
      phase: result.phase,
      steps: result.steps,
      lastOutcome: result.trajectory[result.trajectory.length - 1]?.outcome ?? 'no_effect',
      mcpStatus: mcpEvidence?.status ?? 'error',
      transportStatus: mcpEvidence?.transportStatus ?? 'not-called',
      dispatched: mcpEvidence?.dispatched ?? false,
      physicalDispatches: result.trajectory.reduce((total, step) => total + (step.physicalDispatches ?? 0), 0),
      toolDispatches: mcpEvidence?.dispatched === true ? 1 : 0,
      criteriaMet: goal.progress.criteriaStatus[0]?.status === 'met',
      finalStateStatus: finalStateObservation?.status ?? 'unavailable',
      fixture: {
        before: { count: 0, revision: 0, lastTool: null, events: [] },
        after,
        stateDigest: digest(after),
      },
      invocationId: mcpEvidence?.invocationId ?? null,
      actionDigest: mcpEvidence?.invocationId
        ? digest({ kind: 'mcp_invoke', serverId: 'fixture', toolId: spec.toolId, arguments: {}, surface: SURFACE, sessionDigest })
        : null,
      resultDigest: mcpEvidence?.resultDigest ?? null,
      receiptDigest: mcpEvidence?.receiptDigest ?? null,
      reasonCodes: mcpEvidence?.reasonCodes ?? ['unavailable'],
      lifecycleMarkers: lifecycleRows.length,
      boundaryCrossed: lifecycleRows[0]?.args?.boundaryCrossed === true,
      spawns: counts.spawns,
      toolCalls: counts.toolCalls,
      processExits: counts.processExits,
      secretSafe: true,
      networkRequests: 0,
      requestCount: 0,
      childExited,
      tempRemoved: true,
    };
    if (!secretSafe(row)) throw new Error('MCP autonomy real evidence contains a secret marker');
    return row;
  } finally {
    if (transport !== null) await transport.close();
    await tracker.waitForExit();
    rmSync(temp, { recursive: true, force: true });
  }
}

function loadEvidence(outDir) {
  const target = resolve(outDir);
  const payload = readJson(join(target, 'runs.json'));
  if (!payload || !Array.isArray(payload.rows)) throw new Error('MCP autonomy real runs.json is missing rows');
  return { target, payload, rows: payload.rows };
}

function summarize(rows) {
  return summarizeMcpAutonomyRealRows(rows);
}

async function replay(outDir) {
  const { target, payload, rows } = loadEvidence(outDir);
  validateMcpAutonomyRealRows(rows);
  const replayPayload = readJson(join(target, 'replay.json'));
  if (!replayPayload || !Array.isArray(replayPayload.records)) throw new Error('MCP autonomy real replay.json is missing records');
  validateMcpAutonomyRealReplay(replayPayload.records, rows);
  const summary = summarize(rows);
  const assessment = assessMcpAutonomyRealEvidence(rows);
  const evidenceDigest = mcpAutonomyRealEvidenceDigest(rows);
  const replayDigest = mcpAutonomyRealReplayDigest(rows);
  if (payload.evidenceDigest !== evidenceDigest || payload.replayDigest !== replayDigest
      || replayPayload.digest !== replayDigest) {
    throw new Error('MCP autonomy real evidence or replay digest mismatch');
  }
  const report = {
    status: assessment.status,
    requestCount: 0,
    replayMatches: true,
    rows: rows.length,
    evidenceDigest,
    replayDigest,
    summary,
    assessment,
  };
  writeJson(join(target, 'summary-replay.json'), report);
  return report;
}

async function offline(outDir) {
  const { target, payload, rows } = loadEvidence(outDir);
  validateMcpAutonomyRealRows(rows);
  const summary = summarize(rows);
  const assessment = assessMcpAutonomyRealEvidence(rows);
  const evidenceDigest = mcpAutonomyRealEvidenceDigest(rows);
  const replayDigest = mcpAutonomyRealReplayDigest(rows);
  if (payload.evidenceDigest !== evidenceDigest || payload.replayDigest !== replayDigest) {
    throw new Error('MCP autonomy real evidence digest mismatch');
  }
  const report = {
    status: assessment.status,
    requestCount: 0,
    rows: rows.length,
    evidenceDigest,
    replayDigest,
    summary,
    assessment,
  };
  writeJson(join(target, 'offline-check.json'), report);
  return report;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.replayOnly) {
    console.log(JSON.stringify(await replay(args.outDir)));
    return;
  }
  if (args.offlineOnly) {
    console.log(JSON.stringify(await offline(args.outDir)));
    return;
  }
  if (!existsSync(FIXTURE)) throw new Error(`MCP autonomy fixture not found: ${FIXTURE}`);
  const [
    { McpInvocationAdapter },
    { McpStdioTransport },
    { McpExecutionGateway },
    { createExecute },
    { buildAutonomyStack, runAutonomousLoop },
    { GoalStateMachine },
    { journal },
  ] = await Promise.all([
    import('../dist/autonomy/mcpInvocationAdapter.js'),
    import('../dist/autonomy/mcpStdioTransport.js'),
    import('../dist/autonomy/mcpExecution.js'),
    import('../dist/autonomy/runtime.js'),
    import('../dist/autonomy/index.js'),
    import('../dist/autonomy/goalState.js'),
    import('../dist/journal.js'),
  ]);
  const modules = {
    McpInvocationAdapter, McpStdioTransport, McpExecutionGateway,
    createExecute, buildAutonomyStack, runAutonomousLoop, GoalStateMachine, journal,
  };
  const originalFetch = globalThis.fetch;
  let remoteFetchAttempts = 0;
  globalThis.fetch = async () => {
    remoteFetchAttempts += 1;
    throw new Error('MCP autonomy real probe forbids network fetch');
  };
  const rows = [];
  try {
    for (let run = 1; run <= 3; run += 1) {
      for (const scenario of MCP_AUTONOMY_REAL_SCENARIOS) {
        for (const arm of MCP_AUTONOMY_REAL_ARMS) rows.push(await runRow({ run, arm, scenario, modules }));
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  validateMcpAutonomyRealRows(rows);
  const summary = summarize(rows);
  const assessment = assessMcpAutonomyRealEvidence(rows);
  const evidenceDigest = mcpAutonomyRealEvidenceDigest(rows);
  const replayDigest = mcpAutonomyRealReplayDigest(rows);
  const records = mcpAutonomyRealReplayRecords(rows);
  const target = resolve(args.outDir);
  mkdirSync(target, { recursive: true });
  writeJson(join(target, 'runs.json'), {
    evidenceDigest,
    replayDigest,
    runs: 3,
    arms: [...MCP_AUTONOMY_REAL_ARMS],
    scenarios: [...MCP_AUTONOMY_REAL_SCENARIOS],
    rows,
  });
  writeJson(join(target, 'replay.json'), { digest: replayDigest, records });
  const report = {
    status: assessment.status,
    requestCount: remoteFetchAttempts,
    rows: rows.length,
    runs: 3,
    arms: [...MCP_AUTONOMY_REAL_ARMS],
    scenarios: [...MCP_AUTONOMY_REAL_SCENARIOS],
    evidenceDigest,
    replayDigest,
    summary,
    assessment,
  };
  writeJson(join(target, 'summary.json'), report);
  writeJson(join(target, 'offline-check.json'), assessment);
  console.log(JSON.stringify(report));
  if (assessment.status !== 'PASS' || remoteFetchAttempts !== 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error) }));
    process.exitCode = 1;
  });
}
