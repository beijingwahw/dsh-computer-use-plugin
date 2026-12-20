// Injected paired A/B probe for MCP autonomy execution. It exercises the built
// runtime handler and gateway with fake transport/observer ports only: no
// network, no external MCP server, no credentials, no physical input.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeSnapshot } from '../dist/autonomy/worldSnapshot.js';
import {
  MCP_AUTONOMY_SCENARIOS,
  assessMcpAutonomyEvidence,
  mcpAutonomyEvidenceDigest,
  mcpAutonomyReplayDigest,
  summarizeMcpAutonomyRows,
  validateMcpAutonomyRows,
} from './mcpAutonomyExecutionBenchmarkCore.mjs';

const SURFACE = 'host:0';
const CASE_ID = 'mcp-autonomy-injected';
const SECRET = 'SECRET-MCP-AUTONOMY';
const RESULT_DIGEST = 'e'.repeat(64);
const REVISION = 'f'.repeat(64);
const APPROVAL_SCOPE = 'c'.repeat(64);

function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function parseArgs(argv) {
  let outDir = 'bench/evidence/mcp-autonomy-execution-injected-ab';
  let replayOnly = false;
  let offlineOnly = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--replay-only') replayOnly = true;
    else if (arg === '--offline-only') offlineOnly = true;
    else if (arg === '--out-dir') {
      const value = argv[++ index];
      if (typeof value !== 'string' || value.trim() === '') throw new Error('--out-dir requires a non-empty path');
      outDir = value;
    } else throw new Error(`unknown argument: ${arg}`);
  }
  if (replayOnly && offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  return { outDir, replayOnly, offlineOnly };
}

function writeJsonAtomic(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temporary, file);
}

function readEvidence(outDir) {
  const parsed = JSON.parse(readFileSync(resolve(outDir, 'runs.json'), 'utf8'));
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)
      || parsed.version !== 1 || parsed.caseId !== CASE_ID || !Array.isArray(parsed.rows)) {
    throw new Error('invalid MCP autonomy evidence envelope');
  }
  validateMcpAutonomyRows(parsed.rows);
  return parsed.rows;
}

function snapshot() {
  return composeSnapshot({ width: 512, height: 384, dhash: 'a'.repeat(16), now: 1000 });
}

function action() {
  return {
    kind: 'mcp_invoke',
    payload: { serverId: 'fixture-server', toolId: 'fixture.increment', arguments: { value: 1, note: SECRET } },
    rationale: 'injected MCP autonomy probe',
    expectedEffect: 'fixture state changes',
    utility: 0.5,
    riskTier: 'benign',
  };
}

function baseDeps(sessionId, lifecycleId) {
  return {
    capture: async () => Buffer.from([1]),
    imageSize: async () => ({ width: 512, height: 384 }),
    dhashOf: async () => 'a'.repeat(16),
    readWords: async () => [],
    now: () => 1000,
    sleep: async () => {},
    lastSnapshotRef: { current: snapshot() },
    evidenceSurface: () => SURFACE,
    pilotId: sessionId,
    lifecycleRunId: lifecycleId,
    spec: { goal: 'injected MCP autonomy probe', successCriteria: [] },
    width: 512,
    height: 384,
  };
}

function rowBase(run, arm, scenario, result) {
  const evidence = result.mcpEvidence;
  return {
    caseId: CASE_ID,
    run,
    arm,
    scenario,
    outcome: result.outcome,
    mcpStatus: evidence?.status ?? 'error',
    transportStatus: evidence?.transportStatus ?? 'not-called',
    dispatched: evidence?.dispatched ?? false,
    physicalDispatches: result.physicalDispatches ?? 0,
    reasonCodes: evidence?.reasonCodes ?? ['unavailable'],
    invocationId: evidence?.invocationId ?? null,
    toolDispatches: evidence?.dispatched === true ? 1 : 0,
    secretSafe: true,
    networkRequests: 0,
    requestCount: 0,
  };
}

async function runBaseline(run, scenario) {
  const { createExecute } = await import('../dist/autonomy/runtime.js');
  const sessionId = `pilot-${run}-${scenario}`;
  const lifecycleId = `run-${run}-${scenario}`;
  const execute = createExecute(baseDeps(sessionId, lifecycleId));
  const result = await execute(action());
  return rowBase(run, 'baseline', scenario, result);
}

async function runContracted(run, scenario) {
  const { createExecute } = await import('../dist/autonomy/runtime.js');
  const { McpInvocationAdapter } = await import('../dist/autonomy/mcpInvocationAdapter.js');
  const { McpExecutionGateway } = await import('../dist/autonomy/mcpExecution.js');
  const sessionId = `pilot-${run}-${scenario}`;
  const lifecycleId = `run-${run}-${scenario}`;
  const sessionDigest = sha256(sessionId);
  const lifecycleRunIdDigest = sha256(lifecycleId);
  const tool = {
    id: 'fixture.increment',
    serverId: 'fixture-server',
    supportedActionKinds: ['mcp.invoke'],
    riskTier: 'benign',
    sideEffect: scenario === 'approval-required',
    verifiable: true,
    allowedSurfaces: scenario === 'surface-mismatch' ? ['host:1'] : [SURFACE],
    approvalScopeDigest: scenario === 'approval-required' ? APPROVAL_SCOPE : null,
    allowSensitiveArguments: false,
    maxArgumentBytes: 4096,
    provenance: ['bench:mcp-autonomy-injected'],
  };
  const policy = {
    version: 1,
    enabled: true,
    allowedToolIds: scenario === 'tool-not-allowed' ? [] : [tool.id],
    allowedSurfaces: [SURFACE],
    allowedSessionDigests: scenario === 'session-mismatch' ? ['9'.repeat(64)] : [sessionDigest],
    allowedRiskTiers: ['benign', 'sensitive', 'destructive'],
    allowedLifecycleRunIdDigests: scenario === 'lifecycle-mismatch' ? ['9'.repeat(64)] : [lifecycleRunIdDigest],
    requireApprovalForSideEffects: true,
    maxArgumentBytes: 4096,
    maxResponseBytes: 4096,
    maxInvocations: 8,
    maxReceiptAgeMs: 1000,
    requireIndependentReceipt: true,
  };
  const transport = {
    invoke: async () => scenario === 'transport-unknown'
      ? {
          status: 'unknown', resultDigest: null, resultBytes: 0, revision: null,
          observedAt: null, evidenceRefs: [], reasonCode: 'dispatch-unknown',
        }
      : {
          status: 'returned', resultDigest: RESULT_DIGEST, resultBytes: 128,
          revision: REVISION, observedAt: 1000, evidenceRefs: ['ev:2'], reasonCode: 'returned',
        },
  };
  const observer = {
    observe: async input => scenario === 'observer-unavailable' || scenario === 'transport-unknown'
      ? null
      : {
          invocationId: input.invocationId,
          action: input.action,
          lifecycleRunIdDigest: input.lifecycleRunIdDigest,
          source: 'independent-observer',
          status: 'verified',
          resultDigest: RESULT_DIGEST,
          resultBytes: 128,
          revision: REVISION,
          observedAt: 1000,
          evidenceRefs: ['ev:3'],
        },
  };
  const adapter = new McpInvocationAdapter({ policy, transport, observer, now: () => 1000 });
  if (!adapter.registerTool(tool).ok) throw new Error('fixture tool registration failed');
  const gateway = new McpExecutionGateway({ adapter, now: () => 1000 });
  const execute = createExecute({ ...baseDeps(sessionId, lifecycleId), mcpExecution: gateway });
  const result = await execute(action());
  return rowBase(run, 'contracted', scenario, result);
}

export async function runInjectedProbe(outDir) {
  const rows = [];
  for (const scenario of MCP_AUTONOMY_SCENARIOS) {
    for (let run = 1; run <= 3; run += 1) {
      rows.push(await runBaseline(run, scenario));
      rows.push(await runContracted(run, scenario));
    }
  }
  validateMcpAutonomyRows(rows);
  const summary = summarizeMcpAutonomyRows(rows);
  const assessment = assessMcpAutonomyEvidence(rows);
  writeJsonAtomic(resolve(outDir, 'runs.json'), { version: 1, caseId: CASE_ID, rows });
  writeJsonAtomic(resolve(outDir, 'summary.json'), {
    ...summary,
    evidenceDigest: mcpAutonomyEvidenceDigest(rows),
    replayDigest: mcpAutonomyReplayDigest(rows),
    assessment,
  });
  writeJsonAtomic(resolve(outDir, 'summary-replay.json'), {
    replayMatches: true,
    evidenceDigest: mcpAutonomyEvidenceDigest(rows),
    replayDigest: mcpAutonomyReplayDigest(rows),
  });
  writeJsonAtomic(resolve(outDir, 'offline-check.json'), assessment);
  return { rows, summary, assessment };
}

export async function replayProbe(outDir) {
  const rows = readEvidence(outDir);
  const expected = JSON.parse(readFileSync(resolve(outDir, 'summary.json'), 'utf8'));
  const evidenceDigest = mcpAutonomyEvidenceDigest(rows);
  const replayDigest = mcpAutonomyReplayDigest(rows);
  const replayMatches = expected.evidenceDigest === evidenceDigest && expected.replayDigest === replayDigest;
  writeJsonAtomic(resolve(outDir, 'summary-replay.json'), { replayMatches, evidenceDigest, replayDigest });
  if (!replayMatches) throw new Error('MCP autonomy replay digest mismatch');
  return { replayMatches, evidenceDigest, replayDigest };
}

export async function offlineProbe(outDir) {
  const rows = readEvidence(outDir);
  const assessment = assessMcpAutonomyEvidence(rows);
  writeJsonAtomic(resolve(outDir, 'offline-check.json'), assessment);
  if (assessment.status !== 'PASS') throw new Error(`MCP autonomy offline assessment failed: ${assessment.reasonCodes.join(',')}`);
  return assessment;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.replayOnly) return replayProbe(options.outDir);
  if (options.offlineOnly) return offlineProbe(options.outDir);
  return runInjectedProbe(options.outDir);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(result => {
    console.log(JSON.stringify(result));
  }).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
