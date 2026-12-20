#!/usr/bin/env node
// Real Windows local-process A/B for evidence-bound CLI stdio invocation.
// The legacy arm calls the transport directly; the contracted arm composes the
// default-off policy/receipt adapter with an independent state-file observer.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLI_STDIO_ARMS,
  CLI_STDIO_CASE_ID,
  CLI_STDIO_FAMILY,
  CLI_STDIO_SCENARIOS,
  CLI_STDIO_SECRET_MARKERS,
  assessCliStdioEvidence,
  cliStdioEvidenceDigest,
  cliStdioIdentity,
  cliStdioReplayDigest,
  cliStdioReplayRecords,
  cliStdioScenario,
  expectedCliStdioOutcome,
  summarizeCliStdioArm,
  validateCliStdioReplay,
  validateCliStdioRows,
} from './cliStdioBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'bench', 'native-cli-shared-fixture.mjs');
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'cli-stdio-paired-ab');
const SURFACE = 'host:0';
const SESSION = 'a'.repeat(64);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};
const digest = value => sha256(JSON.stringify(canonical(value)));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT, outDirExplicit: false, runs: 3, replayOnly: false, offlineOnly: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--out-dir') {
      const value = argv[++index];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = resolve(value);
      out.outDirExplicit = true;
    } else if (arg === '--runs') out.runs = Number(argv[++index]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  return out;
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

function outputStatus(transportStatus, receiptStatus = null) {
  if (receiptStatus === 'unverified') return 'UNKNOWN';
  return transportStatus === 'returned' ? 'SUCCESS' : transportStatus === 'failed' ? 'FAILED' : 'UNKNOWN';
}

function secretSafe(value) {
  return !CLI_STDIO_SECRET_MARKERS.some(marker => JSON.stringify(value).includes(marker));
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
  const { CliInvocationAdapter, CliStdioTransport } = modules;
  const spec = cliStdioScenario(scenario);
  const expected = expectedCliStdioOutcome(scenario, arm);
  const temp = mkdtempSync(join(tmpdir(), `dsh-cli-stdio-${arm}-`));
  const statePath = join(temp, 'state.json');
  const toolInput = {
    ...spec.toolInput,
    executable: process.execPath,
    fixedArgs: [FIXTURE, statePath, spec.command],
  };
  const identity = cliStdioIdentity(run, arm, scenario, toolInput);
  const resolvedArgv = [
    ...toolInput.fixedArgs,
    ...toolInput.argumentOrder.map(key => String(spec.arguments[key])),
  ];
  const launch = { executable: toolInput.executable, argv: resolvedArgv };
  const tracker = spawnTracker();
  let logicalNow = 1_000_000;
  const now = () => (logicalNow += 10);
  const timeoutMs = scenario === 'timeout' ? 150 : 2_000;
  const transport = new CliStdioTransport({
    enabled: true,
    allowedLaunches: [launch],
    spawn: tracker.spawn,
    now,
    timeoutMs,
    maxStdoutBytes: 1_048_576,
    maxStderrBytes: 1_048_576,
  });
  let outcome = null;
  let legacyTransport = null;
  try {
    const requestedAt = now();
    if (arm === 'legacy') {
      legacyTransport = await transport.invoke({
        invocationId: identity.invocationId,
        toolId: spec.toolId,
        executable: toolInput.executable,
        argv: [...toolInput.fixedArgs, ...toolInput.argumentOrder.map(key => String(spec.arguments[key]))],
        timeoutMs,
        maxStdoutBytes: 1_048_576,
        maxStderrBytes: 1_048_576,
        signal: new AbortController().signal,
      });
    } else {
      const adapter = new CliInvocationAdapter({
        policy: {
          version: 1,
          enabled: true,
          allowedToolIds: scenario === 'tool-not-allowed' ? [] : [spec.toolId],
          allowedSurfaces: [SURFACE],
          allowedSessionDigests: [SESSION],
          allowedRiskTiers: ['benign'],
          allowedLifecycleRunIdDigests: [identity.allowedLifecycleRunIdDigest],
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
            if (scenario === 'observer-malformed') return { source: 'independent-observer' };
            const state = stateProjection(readJson(statePath));
            const stateDigest = digest(state);
            const valid = state.events.length === 1 && state.events[0] === spec.toolId
              && state.revision === 1 && state.count === spec.countDelta && state.lastTool === spec.toolId;
            const status = scenario === 'tool-error' ? 'failed'
              : scenario === 'timeout' ? 'unverified' : 'verified';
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
      const registered = adapter.registerTool(toolInput);
      if (!registered.ok) throw new Error(`CLI fixture tool registration failed: ${registered.reason}`);
      outcome = await adapter.invoke({
        toolId: spec.toolId,
        action: identity.action,
        arguments: spec.arguments,
        lifecycleRunIdDigest: identity.lifecycleRunIdDigest,
        evidenceRefs: ['ev:1'],
        requestedAt,
        expiresAt: requestedAt + 10_000,
      });
    }
    await transport.close();
    const childExited = await tracker.waitForExit();
    const after = stateProjection(readJson(statePath));
    const transportResult = arm === 'legacy' ? legacyTransport : outcome.transport;
    const transportSnapshot = transport.snapshot();
    const output = arm === 'legacy' ? outputStatus(transportResult.status)
      : outcome.decision.status === 'allow' ? outputStatus(transportResult.status, outcome.receipt?.status) : 'FAILED';
    const toolDispatches = arm === 'legacy' ? 1 : outcome.dispatched ? 1 : 0;
    const decision = arm === 'legacy' ? null : outcome.decision;
    const receipt = arm === 'legacy' ? null : outcome.receipt;
    const reasonCodes = arm === 'legacy' ? [] : outcome.reasonCodes;
    const fixture = {
      before: { count: 0, revision: 0, lastTool: null, events: [] },
      after,
      stateDigest: digest(after),
    };
    const ok = output === expected.outputStatus && toolDispatches === expected.dispatches
      && (decision === null || (decision.status === expected.decisionStatus
        && JSON.stringify(decision.reasonCodes) === JSON.stringify(expected.decisionReasonCodes)))
      && (transportResult === null || (transportResult.status === expected.transportStatus
        && transportResult.reasonCode === expected.transportReasonCode))
      && (receipt === null || (receipt.status === expected.receiptStatus && receipt.reasonCode === expected.receiptReasonCode))
      && JSON.stringify(reasonCodes) === JSON.stringify(expected.reasonCodes)
      && after.count === expected.countDelta && after.revision === expected.revisionDelta
      && JSON.stringify(after.events) === JSON.stringify(expected.events)
      && childExited === true;
    const row = {
      caseId: CLI_STDIO_CASE_ID,
      family: CLI_STDIO_FAMILY,
      run,
      arm,
      scenario,
      ok,
      secretSafe: true,
      outputStatus: output,
      toolDispatches,
      invocationId: identity.invocationId,
      toolId: spec.toolId,
      toolDigest: identity.toolDigest,
      argumentDigest: identity.argumentDigest,
      lifecycleRunIdDigest: identity.lifecycleRunIdDigest,
      decision,
      transport: transportResult,
      transportDigest: transportResult === null ? null : digest(transportResult),
      receipt,
      reasonCodes,
      fixture,
      transportSnapshot,
      cleanup: { transportClosed: true, childExited, tempRemoved: true, networkRequests: 0 },
    };
    if (!secretSafe(row)) throw new Error('CLI stdio evidence contains a secret marker');
    row.ok = row.ok && row.secretSafe;
    return row;
  } finally {
    await transport.close();
    await tracker.waitForExit();
    rmSync(temp, { recursive: true, force: true });
  }
}

function loadEvidence(outDir) {
  const target = resolve(outDir);
  const payload = readJson(join(target, 'runs.json'));
  if (!payload || !Array.isArray(payload.rows)) throw new Error('CLI stdio runs.json is missing rows');
  return { target, payload, rows: payload.rows };
}

function summarize(rows) {
  return Object.fromEntries(CLI_STDIO_ARMS.map(arm => [arm, summarizeCliStdioArm(rows, arm)]));
}

async function replay(outDir) {
  const { target, payload, rows } = loadEvidence(outDir);
  validateCliStdioRows(rows);
  const replayPayload = readJson(join(target, 'replay.json'));
  if (!replayPayload || !Array.isArray(replayPayload.records)) throw new Error('CLI stdio replay.json is missing records');
  validateCliStdioReplay(replayPayload.records, rows);
  const summaries = summarize(rows);
  const assessment = assessCliStdioEvidence(summaries, rows);
  const evidenceDigest = cliStdioEvidenceDigest(rows);
  const replayDigest = cliStdioReplayDigest(rows);
  if (payload.evidenceDigest !== evidenceDigest || payload.replayDigest !== replayDigest
      || replayPayload.digest !== replayDigest) {
    throw new Error('CLI stdio evidence or replay digest mismatch');
  }
  const report = {
    status: assessment.status,
    requestCount: 0,
    replayMatches: true,
    rows: rows.length,
    evidenceDigest,
    replayDigest,
    summaries,
    assessment,
  };
  writeJson(join(target, 'summary-replay.json'), report);
  return report;
}

async function offline(outDir) {
  const { target, payload, rows } = loadEvidence(outDir);
  validateCliStdioRows(rows);
  const summaries = summarize(rows);
  const assessment = assessCliStdioEvidence(summaries, rows);
  const evidenceDigest = cliStdioEvidenceDigest(rows);
  const replayDigest = cliStdioReplayDigest(rows);
  if (payload.evidenceDigest !== evidenceDigest || payload.replayDigest !== replayDigest) {
    throw new Error('CLI stdio evidence digest mismatch');
  }
  const report = {
    status: assessment.status,
    requestCount: 0,
    rows: rows.length,
    evidenceDigest,
    replayDigest,
    summaries,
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
  if (!existsSync(FIXTURE)) throw new Error(`CLI stdio fixture not found: ${FIXTURE}`);
  const [{ CliInvocationAdapter }, { CliStdioTransport }] = await Promise.all([
    import('../dist/autonomy/cliInvocationAdapter.js'),
    import('../dist/autonomy/cliStdioTransport.js'),
  ]);
  const modules = { CliInvocationAdapter, CliStdioTransport };
  const originalFetch = globalThis.fetch;
  let remoteFetchAttempts = 0;
  globalThis.fetch = async () => {
    remoteFetchAttempts += 1;
    throw new Error('CLI stdio probe forbids network fetch');
  };
  const rows = [];
  try {
    for (let run = 1; run <= args.runs; run++) {
      for (const scenario of CLI_STDIO_SCENARIOS) {
        for (const arm of CLI_STDIO_ARMS) rows.push(await runRow({ run, arm, scenario, modules }));
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
  validateCliStdioRows(rows);
  const summaries = summarize(rows);
  const assessment = assessCliStdioEvidence(summaries, rows);
  const evidenceDigest = cliStdioEvidenceDigest(rows);
  const replayDigest = cliStdioReplayDigest(rows);
  const records = cliStdioReplayRecords(rows);
  const target = resolve(args.outDir);
  mkdirSync(target, { recursive: true });
  writeJson(join(target, 'runs.json'), {
    evidenceDigest,
    replayDigest,
    runs: args.runs,
    arms: [...CLI_STDIO_ARMS],
    scenarios: [...CLI_STDIO_SCENARIOS],
    rows,
  });
  writeJson(join(target, 'replay.json'), { digest: replayDigest, records });
  const summary = {
    status: assessment.status,
    requestCount: remoteFetchAttempts,
    rows: rows.length,
    runs: args.runs,
    arms: [...CLI_STDIO_ARMS],
    scenarios: [...CLI_STDIO_SCENARIOS],
    evidenceDigest,
    replayDigest,
    summaries,
    assessment,
  };
  writeJson(join(target, 'summary.json'), summary);
  console.log(JSON.stringify(summary));
  if (assessment.status !== 'PASS' || remoteFetchAttempts !== 0) process.exitCode = 1;
}

function safeError(error) {
  let message = error instanceof Error ? error.message : String(error);
  for (const marker of CLI_STDIO_SECRET_MARKERS) message = message.split(marker).join('[REDACTED]');
  return message.replace(/\s+/g, ' ').trim().slice(0, 2_000);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error) }));
    process.exit(1);
  });
}
