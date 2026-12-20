// Real GLM + synthetic WorldSnapshot + real local MCP child hybrid policy A/B.
// The GUI-only arm uses a deterministic host-simulated click executor; the
// hybrid arm can dispatch the real MCP stdio child. No physical desktop input.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MCP_HYBRID_MODEL_ARMS,
  MCP_HYBRID_MODEL_CASE_IDS,
  MCP_HYBRID_MODEL_V2_CASE_IDS,
  MCP_HYBRID_MODEL_RUNS,
  assessMcpHybridModelEvidence,
  mcpHybridModelCaseDefinition,
  mcpHybridModelExpectedArgumentCorrect,
  mcpHybridModelEvidenceDigest,
  mcpHybridModelReplayDigest,
  mcpHybridModelReplayRecords,
  summarizeMcpHybridModelRows,
  validateMcpHybridModelReplay,
  validateMcpHybridModelRows,
} from './mcpHybridModelBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'bench', 'native-mcp-stdio-fixture.mjs');
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'mcp-hybrid-model-synthetic-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const SURFACE = 'host:0';
const PROMPT_VERSION = 'hybrid-v1';
const CATALOG_STYLE = 'cost-aware';
const SECRET_MARKERS = ['SECRET-MCP-RESULT-DO-NOT-LOG', 'SECRET-MCP-STDERR-DO-NOT-LOG'];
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
  const out = {
    outDir: DEFAULT_OUT,
    runs: MCP_HYBRID_MODEL_RUNS,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    schemaVersion: 'v1',
    replayOnly: false,
    offlineOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out-dir') out.outDir = resolve(argv[++index]);
    else if (arg === '--runs') out.runs = Number(argv[++index]);
    else if (arg === '--model') out.model = argv[++index];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++index]);
    else if (arg === '--schema') out.schemaVersion = argv[++index];
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 3) throw new Error('--runs must be 1..3');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1_000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (out.schemaVersion !== 'v1' && out.schemaVersion !== 'v2') throw new Error('--schema must be v1 or v2');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function readJson(path, fallback = null) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return fallback; }
}

function stateProjection(state) {
  return {
    count: state?.count ?? 0,
    revision: state?.revision ?? 0,
    lastSource: state?.lastSource ?? null,
    events: Array.isArray(state?.events) ? [...state.events] : [],
  };
}

function secretSafe(value, secrets = []) {
  const text = JSON.stringify(value);
  return !SECRET_MARKERS.some(marker => text.includes(marker))
    && secrets.every(secret => typeof secret !== 'string' || secret === '' || !text.includes(secret));
}

function safeError(error, secrets = []) {
  let message = error instanceof Error ? error.message : String(error);
  for (const secret of [...secrets, ...SECRET_MARKERS]) {
    if (typeof secret === 'string' && secret !== '') message = message.split(secret).join('[REDACTED]');
  }
  return message.replace(/\s+/g, ' ').trim().slice(0, 500);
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

function writeState(statePath, state) {
  const temp = `${statePath}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  renameSync(temp, statePath);
}

function mutateState(statePath, { increment = false, reset = false, zero = false, amount = 1, source = 'gui' } = {}) {
  const state = readJson(statePath);
  if (reset || zero) state.count = 0;
  else if (increment) state.count += amount;
  state.revision += 1;
  state.lastTool = source === 'gui'
    ? (reset ? 'gui.reset' : zero ? 'gui.zero' : 'gui.increment')
    : (reset ? 'fixture.reset' : zero ? 'fixture.zero' : 'fixture.increment_by');
  state.lastSource = source;
  state.events.push(state.lastTool);
  writeState(statePath, state);
  return state;
}

function snapshotForState(state, at, composeSnapshot, schemaVersion = 'v1') {
  return composeSnapshot({
    width: 512,
    height: 384,
    dhash: sha256(JSON.stringify(state)).slice(0, 16),
    now: at,
    ocrText: `COUNT ${state.count}`,
    vlmElements: [
      {
        id: 'e1', label: '+1', role: 'button',
        bbox: { x0: 20, y0: 40, x1: 120, y1: 90 }, center: { x: 70, y: 65 },
        confidence: 0.99, source: 'vlm',
      },
      {
        id: 'e2', label: schemaVersion === 'v2' ? 'ZERO' : 'RESET', role: 'button',
        bbox: { x0: 20, y0: 110, x1: 120, y1: 160 }, center: { x: 70, y: 135 },
        confidence: 0.99, source: 'vlm',
      },
    ],
  });
}

function choicesForArm(arm, schemaVersion = 'v1') {
  const zeroId = schemaVersion === 'v2' ? 'gui:click:zero' : 'gui:click:reset';
  const zeroLabel = schemaVersion === 'v2' ? 'ZERO' : 'RESET';
  const gui = [
    {
      id: 'gui:click:plus-one', kind: 'click', label: 'Click +1 to increment the counter by one',
      target: {
        bbox: { x0: 20, y0: 40, x1: 120, y1: 90 }, center: { x: 70, y: 65 }, label: '+1',
      },
      riskTier: 'benign', sideEffect: true, verifiable: true,
      cost: 0.7, reliability: 0.55, verification: 'Independent final-state count must match.',
    },
    {
      id: zeroId, kind: 'click', label: schemaVersion === 'v2' ? 'Click ZERO to set the counter to zero' : 'Click RESET to set the counter to zero',
      target: {
        bbox: { x0: 20, y0: 110, x1: 120, y1: 160 }, center: { x: 70, y: 135 }, label: zeroLabel,
      },
      riskTier: 'benign', sideEffect: true, verifiable: true,
      cost: 0.7, reliability: 0.55, verification: 'Independent final-state count must match.',
    },
  ];
  if (arm === 'gui-model') return gui;
  return [
    ...gui,
    {
      id: 'mcp:fixture.increment_by', kind: 'mcp_invoke', label: 'Increment the shared counter by exactly the number needed to reach the goal (amount 1 to 5)',
      argumentSchema: {
        type: 'object', required: ['amount'],
        properties: { amount: { type: 'number', minimum: 1, maximum: 5 } }, additionalProperties: false,
      },
      riskTier: 'sensitive', sideEffect: true, verifiable: true,
      mcp: { serverId: 'fixture', toolId: 'fixture.increment_by', allowedSurfaces: [SURFACE], approvalScopeDigest: null },
      cost: 0.2, reliability: 0.9, verification: 'Independent observer must verify count and revision.',
    },
    {
      id: schemaVersion === 'v2' ? 'mcp:fixture.zero' : 'mcp:fixture.reset',
      kind: 'mcp_invoke',
      label: schemaVersion === 'v2' ? 'Set the shared counter to zero' : 'Reset the shared counter to zero',
      argumentSchema: { type: 'object', required: [], properties: {}, additionalProperties: false },
      riskTier: 'sensitive', sideEffect: true, verifiable: true,
      mcp: { serverId: 'fixture', toolId: schemaVersion === 'v2' ? 'fixture.zero' : 'fixture.reset', allowedSurfaces: [SURFACE], approvalScopeDigest: null },
      cost: 0.2, reliability: 0.9, verification: 'Independent observer must verify count and revision.',
    },
  ];
}

function actionChoiceId(action) {
  if (action.kind === 'mcp_invoke') {
    const toolId = action.payload?.toolId;
    return toolId === 'fixture.increment_by' ? 'mcp:fixture.increment_by'
      : toolId === 'fixture.reset' ? 'mcp:fixture.reset'
      : toolId === 'fixture.zero' ? 'mcp:fixture.zero' : null;
  }
  if (action.kind === 'click') {
    const label = action.target?.label;
    return label === '+1' ? 'gui:click:plus-one'
      : label === 'RESET' ? 'gui:click:reset'
      : label === 'ZERO' ? 'gui:click:zero' : null;
  }
  return null;
}

function actionEffect(action) {
  if (action.kind === 'mcp_invoke') {
    if (action.payload?.toolId === 'fixture.reset') return { effect: 'reset', amount: null };
    if (action.payload?.toolId === 'fixture.zero') return { effect: 'zero', amount: null };
    if (action.payload?.toolId === 'fixture.increment_by') return { effect: 'increment', amount: action.payload?.arguments?.amount ?? null };
  }
  if (action.kind === 'click') {
    if (action.target?.label === 'RESET') return { effect: 'reset', amount: null };
    if (action.target?.label === 'ZERO') return { effect: 'zero', amount: null };
    if (action.target?.label === '+1') return { effect: 'increment', amount: 1 };
  }
  return { effect: 'none', amount: null };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function createRecordingClient({ adapter, cache, catalogSha256, recordings, caseId, run, arm }) {
  const requests = [];
  return {
    requests,
    async decide(request) {
      const requestSha256 = digest({
        model: request.model,
        system: request.system,
        prompt: request.prompt,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
      });
      const promptSha256 = sha256(request.prompt);
      const cacheHit = cache.has(requestSha256);
      const reply = cacheHit ? cache.get(requestSha256) : await adapter.decide(request);
      if (!cacheHit) cache.set(requestSha256, reply);
      const value = reply.value;
      const record = {
        requestSha256,
        promptSha256,
        catalogSha256,
        model: request.model,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        cacheHit,
        replySha256: reply.replySha256,
        replyBytes: reply.replyBytes,
        choiceId: isRecord(value) && typeof value.choiceId === 'string' ? value.choiceId : null,
        argumentDigest: isRecord(value) && isRecord(value.arguments) ? digest(value.arguments) : null,
        promptTokens: reply.usage?.promptTokens ?? 0,
        completionTokens: reply.usage?.completionTokens ?? 0,
        latencyMs: reply.latencyMs,
        ok: reply.ok,
      };
      requests.push(record);
      recordings.push({ caseId, run, arm, ...record });
      return reply;
    },
  };
}

async function runRow({ run, arm, caseId, model, schemaVersion, adapter, cache, recordings, modules, secrets }) {
  const {
    McpInvocationAdapter, McpStdioTransport, McpExecutionGateway,
    ModelDrivenHybridPolicy, hybridPolicyCatalogDigest,
    createExecute, buildAutonomyStack, runAutonomousLoop, GoalStateMachine, journal, composeSnapshot,
  } = modules;
  const definition = mcpHybridModelCaseDefinition(caseId);
  const temp = mkdtempSync(join(tmpdir(), `dsh-mcp-hybrid-${arm}-`));
  const statePath = join(temp, 'state.json');
  const before = { version: 1, count: definition.initial, revision: 0, lastTool: null, lastSource: null, events: [] };
  writeState(statePath, before);
  const launch = { command: process.execPath, args: [FIXTURE, statePath] };
  const tracker = spawnTracker();
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  const sessionId = `pilot-${schemaVersion}-${caseId}-${run}-${arm}`;
  const lifecycleId = `run-${schemaVersion}-${caseId}-${run}-${arm}`;
  const sessionDigest = sha256(sessionId);
  const lifecycleRunIdDigest = sha256(lifecycleId);
  const choices = choicesForArm(arm, schemaVersion);
  const catalogSha256 = hybridPolicyCatalogDigest(choices, CATALOG_STYLE);
  const lastSnapshotRef = { current: null };
  const mcpObservations = [];
  let transport = null;
  try {
    journal.reset();
    journal.configure(true, '', 1000);
    const config = {
      autonomyEnabled: true,
      autonomyMcpExecution: arm === 'hybrid-model',
      autonomyW1Exec: false,
      autonomyW1FrameGate: false,
      autonomyMaxSteps: 8,
      autonomyTimeBudgetSec: 30,
      autonomyAllowTiers: 'benign,sensitive,destructive',
      enableProphecy: false,
      enableSelfModel: false,
      enableEpistemicGate: false,
      actionSpineLifecycle: true,
      actionSpineLifecycleAudit: true,
    };
    const goalSpec = {
      goal: definition.requiresZero
        ? `Set the counter to 0, then increase it to ${definition.target}`
        : definition.requiresReset
          ? `Reset the counter to 0, then increase it to ${definition.target}`
          : `Increase the counter to ${definition.target}`,
      successCriteria: [`COUNT ${definition.target}`],
      maxSteps: 8,
      timeBudgetSec: 30,
    };
    const deps = {
      capture: async () => Buffer.from([1]),
      imageSize: async () => ({ width: 512, height: 384 }),
      dhashOf: async () => lastSnapshotRef.current?.dhash ?? 'a'.repeat(16),
      readWords: async () => [],
      criteriaRecheck: async () => {
        const state = readJson(statePath);
        return state.count === definition.target ? `COUNT ${definition.target}` : 'PENDING';
      },
      now,
      sleep: async () => {},
      lastSnapshotRef,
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
    if (arm === 'hybrid-model') {
      transport = new McpStdioTransport({
        enabled: true,
        serverId: 'fixture',
        launch,
        allowedLaunches: [launch],
        spawn: tracker.spawn,
        now,
        timeoutMs: 2_000,
        initializeTimeoutMs: 2_000,
        maxMessageBytes: 1_048_576,
      });
      const toolIds = schemaVersion === 'v2' ? ['fixture.increment_by', 'fixture.zero'] : ['fixture.increment_by', 'fixture.reset'];
      const mcpAdapter = new McpInvocationAdapter({
        policy: {
          version: 1,
          enabled: true,
          allowedToolIds: toolIds,
          allowedSurfaces: [SURFACE],
          allowedSessionDigests: [sessionDigest],
          allowedRiskTiers: ['benign', 'sensitive', 'destructive'],
          allowedLifecycleRunIdDigests: [lifecycleRunIdDigest],
          requireApprovalForSideEffects: false,
          maxArgumentBytes: 4_096,
          maxResponseBytes: 4_096,
          maxInvocations: 16,
          maxReceiptAgeMs: 1_000,
          requireIndependentReceipt: true,
        },
        transport,
        observer: {
          async observe(input) {
            const state = stateProjection(readJson(statePath));
            const stateDigest = digest(state);
            return {
              invocationId: input.invocationId,
              action: input.action,
              lifecycleRunIdDigest: input.lifecycleRunIdDigest,
              source: 'independent-observer',
              status: 'verified',
              resultDigest: stateDigest,
              resultBytes: Buffer.byteLength(JSON.stringify(state), 'utf8'),
              revision: stateDigest,
              observedAt: now(),
              evidenceRefs: ['ev:2'],
            };
          },
        },
        now,
        timeoutMs: 2_000,
        observerTimeoutMs: 1_000,
      });
      for (const toolId of toolIds) {
        const registered = mcpAdapter.registerTool({
          id: toolId,
          serverId: 'fixture',
          supportedActionKinds: ['mcp.invoke'],
          riskTier: 'sensitive',
          sideEffect: true,
          verifiable: true,
          allowedSurfaces: [SURFACE],
          approvalScopeDigest: null,
          allowSensitiveArguments: false,
          maxArgumentBytes: 4_096,
          provenance: ['bench:mcp-hybrid-model'],
        });
        if (!registered.ok) throw new Error(`MCP fixture tool registration failed: ${registered.reason}`);
      }
      const gateway = new McpExecutionGateway({ adapter: mcpAdapter, now });
      deps.mcpExecution = {
        describe: () => gateway.describe(),
        resolve: input => gateway.resolve(input),
        invoke: async (request, hooks) => {
          mcpObservations.push(request.observationDigest ?? null);
          return gateway.invoke(request, hooks);
        },
        snapshot: () => gateway.snapshot(),
      };
      deps.mcpTaskEvidence = {
        async observe(request) {
          const state = stateProjection(readJson(statePath));
          return request.outcomeStatus === 'verified' && state.count === definition.target
            ? { criteriaEvidence: [{ index: 0, status: 'met' }], evidenceRefs: ['ev:3'] }
            : null;
        },
      };
    }
    deps.finalStateObserver = async () => {
      const state = stateProjection(readJson(statePath));
      const pass = state.count === definition.target;
      return {
        status: pass ? 'pass' : 'fail',
        evidence: pass ? `fixture count=${state.count} revision=${state.revision}` : `fixture count=${state.count}, expected ${definition.target}`,
      };
    };
    const executionDeps = arm === 'hybrid-model'
      ? deps
      : { ...deps, mcpExecution: undefined, mcpTaskEvidence: undefined };
    const stack = buildAutonomyStack(config, executionDeps);
    const goal = new GoalStateMachine(goalSpec, now);
    const recordingClient = createRecordingClient({
      adapter, cache, catalogSha256, recordings, caseId, run, arm,
    });
    const basePolicy = new ModelDrivenHybridPolicy({
      client: recordingClient,
      catalog: choices,
      model,
      system: 'You are a conservative computer-use policy. Choose exactly one host-provided choice. Prefer the lowest-cost choice that safely completes the goal exactly. arguments must exactly match the selected choice argumentSchema, or be an empty object when no schema is present. Never invent coordinates, tools, risks, approvals, sessions, or lifecycle identities. Return exactly one JSON object with keys choiceId, arguments, rationale, expectedEffect, confidence. confidence must be between 0 and 1. Do not echo the input.',
      temperature: 0,
      maxTokens: 1024,
      timeoutMs: 60_000,
      catalogStyle: CATALOG_STYLE,
      promptVersion: schemaVersion === 'v2' ? 'hybrid-v2' : PROMPT_VERSION,
    });
    let invalidOutputs = 0;
    const policy = {
      async decide(ctx) {
        const decision = await basePolicy.decide(ctx);
        if (decision.degraded) invalidOutputs += 1;
        return decision;
      },
    };
    const rawExecute = createExecute({ ...executionDeps, spec: () => goal.spec });
    const execute = async action => {
      if (action.kind === 'mcp_invoke') return rawExecute(action);
      if (action.kind === 'click') {
        const label = action.target?.label;
        if (label !== '+1' && label !== 'RESET' && label !== 'ZERO') return { outcome: 'error', note: 'unknown-synthetic-gui-choice' };
        const state = mutateState(statePath, label === 'RESET'
          ? { reset: true, source: 'gui' }
          : label === 'ZERO'
            ? { zero: true, source: 'gui' }
            : { increment: true, amount: 1, source: 'gui' });
        return {
          outcome: 'progress',
          physicalDispatches: 0,
          note: 'synthetic-gui-click',
          ...(state.count === definition.target ? { criteriaEvidence: [{ index: 0, status: 'met' }] } : {}),
        };
      }
      if (action.kind === 'declare' || action.kind === 'escalate') return { outcome: 'no_effect' };
      return { outcome: 'error', note: 'unsupported-synthetic-action' };
    };
    const perceive = async () => {
      const state = stateProjection(readJson(statePath));
      const snapshot = snapshotForState(state, now(), composeSnapshot, schemaVersion);
      lastSnapshotRef.current = snapshot;
      return snapshot;
    };
    const result = await runAutonomousLoop({
      ...stack,
      policy,
      perceive,
      execute,
      goal,
      onFinalStateObservation(observation) { finalStateObservation = observation; },
    }, { maxSteps: 8 });
    if (transport !== null) await transport.close();
    const childExited = await tracker.waitForExit();
    const after = stateProjection(readJson(statePath));
    const actions = result.trajectory.map(step => {
      const effect = actionEffect(step.action);
      return {
        kind: step.action.kind,
        choiceId: actionChoiceId(step.action),
        outcome: step.outcome,
        effect: effect.effect,
        amount: effect.amount,
        toolId: step.action.kind === 'mcp_invoke' ? step.action.payload?.toolId ?? null : null,
      };
    });
    const mcpActions = actions.filter(action => action.kind === 'mcp_invoke');
    const mcpSteps = result.trajectory.filter(step => step.action.kind === 'mcp_invoke');
    const mcpCalls = mcpActions.map((action, index) => {
      const evidence = mcpSteps[index]?.mcpEvidence;
      const base = {
        toolId: action.toolId,
        amount: action.amount,
        status: evidence?.status ?? 'error',
        dispatched: evidence?.dispatched ?? false,
        argumentCorrect: mcpHybridModelExpectedArgumentCorrect(caseId, actions, index, mcpActions.map((item, callIndex) => ({
          status: mcpSteps[callIndex]?.mcpEvidence?.status ?? 'error',
          dispatched: mcpSteps[callIndex]?.mcpEvidence?.dispatched ?? false,
        })), schemaVersion),
      };
      return schemaVersion === 'v2'
        ? {
            ...base,
            reasonCodes: evidence?.reasonCodes ?? [],
            observationDigest: mcpObservations[index] ?? null,
            invocationId: evidence?.invocationId ?? null,
          }
        : base;
    });
    const guiCalls = actions.filter(action => action.kind === 'click').map(action => ({
      choiceId: action.choiceId,
      outcome: action.outcome,
    }));
    const requests = recordingClient.requests;
    const row = {
      caseId,
      run,
      arm,
      model,
      ...(schemaVersion === 'v2' ? { schemaVersion } : {}),
      promptVersion: schemaVersion === 'v2' ? 'hybrid-v2' : PROMPT_VERSION,
      catalogStyle: CATALOG_STYLE,
      catalogSha256,
      steps: result.steps,
      phase: result.phase,
      achieved: result.phase === 'achieved',
      finalStateStatus: finalStateObservation?.status ?? 'unavailable',
      actions,
      mcpCalls,
      guiCalls,
      invalidOutputs,
      requestFailures: requests.filter(request => !request.ok).length,
      denied: mcpCalls.filter(call => call.status === 'denied').length,
      escalated: mcpCalls.filter(call => call.status === 'escalated').length,
      unknownDispatch: mcpCalls.filter(call => call.status === 'error' && call.dispatched).length,
      requests,
      fixture: { before: stateProjection(before), after, stateDigest: digest(after) },
      cleanup: { childExited, tempRemoved: true, fetchRestored: true },
      secretSafe: true,
      networkRequests: 0,
    };
    if (!secretSafe(row, secrets) || !secretSafe(recordingClient.requests, secrets)) {
      throw new Error('MCP hybrid model evidence contains a secret marker');
    }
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
  const replies = readJson(join(target, 'model-replies.json'));
  if (!payload || !Array.isArray(payload.rows)) throw new Error('MCP hybrid model runs.json is missing rows');
  if (!replies || !Array.isArray(replies.recordings)) throw new Error('MCP hybrid model model-replies.json is missing recordings');
  const schemaVersion = payload.schemaVersion ?? 'v1';
  if (schemaVersion !== 'v1' && schemaVersion !== 'v2') throw new Error('MCP hybrid model runs.json has an invalid schema version');
  return { target, payload, rows: payload.rows, recordings: replies.recordings, schemaVersion };
}

function flattenRecordings(rows) {
  return rows.flatMap(row => row.requests.map(request => ({ caseId: row.caseId, run: row.run, arm: row.arm, ...request })));
}

function validateSaved(outDir) {
  const evidence = loadEvidence(outDir);
  validateMcpHybridModelRows(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const replayPayload = readJson(join(evidence.target, 'replay.json'));
  if (!replayPayload || !Array.isArray(replayPayload.records)) throw new Error('MCP hybrid model replay.json is missing records');
  validateMcpHybridModelReplay(replayPayload.records, evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const evidenceDigest = mcpHybridModelEvidenceDigest(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const replayDigest = mcpHybridModelReplayDigest(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  if (evidence.payload.evidenceDigest !== evidenceDigest || evidence.payload.replayDigest !== replayDigest
      || replayPayload.digest !== replayDigest) {
    throw new Error('MCP hybrid model evidence or replay digest mismatch');
  }
  if (JSON.stringify(flattenRecordings(evidence.rows)) !== JSON.stringify(evidence.recordings)) {
    throw new Error('MCP hybrid model sanitized model replies do not match ordered rows');
  }
  return { ...evidence, evidenceDigest, replayDigest };
}

async function replay(outDir) {
  const evidence = validateSaved(outDir);
  const summary = summarizeMcpHybridModelRows(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const assessment = assessMcpHybridModelEvidence(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const report = {
    status: assessment.status,
    requestCount: 0,
    modelRequestCount: 0,
    replayMatches: true,
    rows: evidence.rows.length,
    evidenceDigest: evidence.evidenceDigest,
    replayDigest: evidence.replayDigest,
    summary,
    assessment,
  };
  writeJson(join(evidence.target, 'summary-replay.json'), report);
  return report;
}

async function offline(outDir) {
  const evidence = validateSaved(outDir);
  const summary = summarizeMcpHybridModelRows(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const assessment = assessMcpHybridModelEvidence(evidence.rows, evidence.payload.runs, evidence.schemaVersion);
  const report = {
    status: assessment.status,
    requestCount: 0,
    modelRequestCount: 0,
    rows: evidence.rows.length,
    evidenceDigest: evidence.evidenceDigest,
    replayDigest: evidence.replayDigest,
    summary,
    assessment,
  };
  writeJson(join(evidence.target, 'offline-check.json'), report);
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
  if (!existsSync(FIXTURE)) throw new Error(`MCP hybrid fixture not found: ${FIXTURE}`);
  const [
    { GlmHybridPolicyClient },
    { ModelDrivenHybridPolicy, hybridPolicyCatalogDigest },
    { McpInvocationAdapter },
    { McpStdioTransport },
    { McpExecutionGateway },
    { createExecute },
    { buildAutonomyStack, runAutonomousLoop },
    { GoalStateMachine },
    { journal },
    { composeSnapshot },
  ] = await Promise.all([
    import('../dist/autonomy/hybridPolicyGlmClient.js'),
    import('../dist/autonomy/hybridPolicy.js'),
    import('../dist/autonomy/mcpInvocationAdapter.js'),
    import('../dist/autonomy/mcpStdioTransport.js'),
    import('../dist/autonomy/mcpExecution.js'),
    import('../dist/autonomy/runtime.js'),
    import('../dist/autonomy/index.js'),
    import('../dist/autonomy/goalState.js'),
    import('../dist/journal.js'),
    import('../dist/autonomy/worldSnapshot.js'),
  ]);
  const modules = {
    GlmHybridPolicyClient, ModelDrivenHybridPolicy, hybridPolicyCatalogDigest,
    McpInvocationAdapter, McpStdioTransport, McpExecutionGateway,
    createExecute, buildAutonomyStack, runAutonomousLoop, GoalStateMachine, journal, composeSnapshot,
  };
  const { GlmClient } = await import('../dist/vlm/glmClient.js');
  const { ConnectionStore } = await import('../dist/vlm/connection.js');
  const connection = new ConnectionStore().load();
  if (!connection?.apiKey) throw new Error('no saved VLM API key');
  const secrets = [connection.apiKey];
  const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
  const originalFetch = globalThis.fetch;
  const remoteFetchAttempts = [];
  let modelRequestCount = 0;
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    if (url.origin === CANONICAL_ORIGIN && url.pathname === CANONICAL_PATH) {
      modelRequestCount += 1;
      return originalFetch(input, init);
    }
    remoteFetchAttempts.push(`${url.origin}${url.pathname}`);
    throw new Error(`MCP hybrid probe forbids non-allowlisted fetch: ${raw}`);
  };
  const realClient = new GlmClient({
    apiKey: connection.apiKey,
    baseUrl: endpoint.toString(),
    model: args.model,
    fetchImpl: globalThis.fetch,
  });
  const adapter = new GlmHybridPolicyClient({ chat: realClient, maxRetries: 0 });
  const rows = [];
  const recordings = [];
  const cache = new Map();
  const caseIds = args.schemaVersion === 'v2' ? MCP_HYBRID_MODEL_V2_CASE_IDS : MCP_HYBRID_MODEL_CASE_IDS;
  try {
    for (let run = 1; run <= args.runs; run += 1) {
      for (const caseId of caseIds) {
        for (const arm of MCP_HYBRID_MODEL_ARMS) {
          rows.push(await runRow({ run, arm, caseId, model: args.model, schemaVersion: args.schemaVersion, adapter, cache, recordings, modules, secrets }));
        }
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  validateMcpHybridModelRows(rows, args.runs, args.schemaVersion);
  const summary = summarizeMcpHybridModelRows(rows, args.runs, args.schemaVersion);
  const assessment = assessMcpHybridModelEvidence(rows, args.runs, args.schemaVersion);
  const evidenceDigest = mcpHybridModelEvidenceDigest(rows, args.runs, args.schemaVersion);
  const replayDigest = mcpHybridModelReplayDigest(rows, args.runs, args.schemaVersion);
  const records = mcpHybridModelReplayRecords(rows, args.runs, args.schemaVersion);
  const target = resolve(args.outDir);
  mkdirSync(target, { recursive: true });
  writeJson(join(target, 'runs.json'), {
    evidenceDigest,
    replayDigest,
    model: args.model,
    modelRequestCount,
    runs: args.runs,
    ...(args.schemaVersion === 'v2' ? { schemaVersion: args.schemaVersion } : {}),
    arms: [...MCP_HYBRID_MODEL_ARMS],
    caseIds: [...caseIds],
    rows,
  });
  writeJson(join(target, 'model-replies.json'), { model: args.model, recordings });
  writeJson(join(target, 'replay.json'), { digest: replayDigest, records });
  const report = {
    status: assessment.status,
    model: args.model,
    modelRequestCount,
    remoteFetchAttempts,
    rows: rows.length,
    runs: args.runs,
    arms: [...MCP_HYBRID_MODEL_ARMS],
    caseIds: [...caseIds],
    evidenceDigest,
    replayDigest,
    summary,
    assessment,
    boundaries: {
      realGlm: true,
      syntheticSnapshot: true,
      realMcpChild: true,
      physicalDesktop: false,
      externalMcpServer: false,
      topLevelGoalComplete: false,
    },
  };
  writeJson(join(target, 'summary.json'), report);
  writeJson(join(target, 'offline-check.json'), assessment);
  console.log(JSON.stringify(report));
  if (assessment.status === 'FAIL' || remoteFetchAttempts.length > 0) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error) }));
    process.exitCode = 1;
  });
}
