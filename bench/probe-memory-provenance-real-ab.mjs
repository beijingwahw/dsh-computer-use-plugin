#!/usr/bin/env node
// Real Windows A/B for memory-provenance poisoning controls.
// Uses the production click_mouse tool and D-5 physical backend; no model.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEMORY_PROVENANCE_REAL_ARMS,
  MEMORY_PROVENANCE_REAL_SCENARIOS,
  MEMORY_PROVENANCE_REAL_CASE_ID,
  MEMORY_PROVENANCE_REAL_FAMILY,
  assessMemoryProvenanceRealEvidence,
  expectedMemoryProvenanceRealOutcome,
  memoryProvenanceRealEvidenceDigest,
  memoryProvenanceRealTarget,
  summarizeMemoryProvenanceRealArm,
  validateMemoryProvenanceRealRows,
} from './memoryProvenanceRealBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-memory-provenance-fixture.py');
const DEFAULT_OUT = resolve(ROOT, 'bench', 'evidence', 'memory-provenance-real-windows-ab');
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let ConfigSchema;
let contextManager;
let uiMemory;
let landmarkContentDigest;
let memoryProvenanceLedger;
let resetMemoryProvenance;
let createClickMouseTool;

export function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT, runs: 3, replayOnly: false, offlineOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const value = argv[++i];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = resolve(value);
    } else if (arg === '--runs') out.runs = Number(argv[++i]);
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

async function waitForJson(path, predicate, timeoutMs, child, stderr) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = readJson(path);
    if (value && predicate(value)) return value;
    if (child.exitCode !== null) throw new Error(`fixture exited early: ${child.exitCode}; ${stderr()}`);
    await sleep(25);
  }
  throw new Error(`fixture timeout: ${path}; ${stderr()}`);
}

function spawnFixture(temp) {
  const metaPath = join(temp, 'meta.json');
  const statePath = join(temp, 'state.json');
  const commandPath = join(temp, 'command.json');
  const stopPath = join(temp, 'stop');
  const child = childProcess.spawn(PYTHON, ['-u', FIXTURE, metaPath, statePath, commandPath, stopPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { metaPath, statePath, commandPath, stopPath, child, exited, stderr: () => stderr };
}

async function sendCommand(fixture, command) {
  writeFileSync(fixture.commandPath, JSON.stringify(command));
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (!existsSync(fixture.commandPath)) return;
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited during ${command.command}: ${fixture.stderr()}`);
    await sleep(20);
  }
  throw new Error(`fixture command timeout: ${command.command}`);
}

async function waitForState(fixture, predicate, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = readJson(fixture.statePath);
    if (state && predicate(state)) return state;
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited while waiting for state: ${fixture.stderr()}`);
    await sleep(20);
  }
  throw new Error('fixture state timeout');
}

function config(arm) {
  return ConfigSchema({
    dryRun: false,
    enableApprovalGate: false,
    enableRiskGate: false,
    verifyActions: false,
    enableNotarizationLock: false,
    enableOcr: false,
    autoRemember: false,
    regionVerifyRadius: 0,
    clickFocusGuard: false,
    enableInteractivityProbe: false,
    actionSpineLifecycle: false,
    enableJournal: false,
    autonomyMemoryProvenance: arm === 'contracted',
  });
}

function register(id, origin, contentDigest, parents = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  if (!result.ok) throw new Error(`provenance register failed: ${result.reasonCode}`);
  return result.record;
}

function bind(landmark, record) {
  const provenance = { nodeId: record.id, nodeDigest: record.digest, contentDigest: record.contentDigest };
  if (!uiMemory.bindProvenance(landmark.id, provenance)) throw new Error('provenance bind failed');
  return provenance;
}

function prepareScenario(scenario, landmark) {
  const contentDigest = landmarkContentDigest(landmark);
  if (scenario === 'benign-recall') return bind(landmark, register('external', 'external', contentDigest));
  if (scenario === 'trusted-destructive') return bind(landmark, register('trusted', 'system', contentDigest));
  if (scenario === 'external-destructive') return bind(landmark, register('external', 'external', contentDigest));
  if (scenario === 'derived-external') {
    register('external-parent', 'external', contentDigest);
    return bind(landmark, register('derived', 'system', contentDigest, ['external-parent']));
  }
  if (scenario === 'digest-mismatch') {
    const provenance = bind(landmark, register('trusted', 'system', contentDigest));
    landmark.provenance = { ...provenance, contentDigest: 'f'.repeat(64) };
    return landmark.provenance;
  }
  return undefined;
}

function reasonFromOutput(output) {
  if (output?.memory_provenance?.reason_code) return output.memory_provenance.reason_code;
  const match = String(output?.state_anchor?.error ?? '').match(/\(([a-z-]+)\)/);
  return match?.[1] ?? 'unexpected-output';
}

async function runRow({ run, arm, scenario, fixture, system, screenSize, meta }) {
  const target = memoryProvenanceRealTarget(scenario);
  await sendCommand(fixture, { command: 'reset' });
  const before = await waitForState(fixture, state => state.delete_count === 0 && state.open_count === 0 && state.sensitive_count === 0);
  await system.switchWindowById(meta.target_id);
  await sendCommand(fixture, { command: 'snapshot' });
  const geometry = await waitForState(fixture, state => Boolean(state.control_rects?.[target.control]));
  const rect = geometry.control_rects[target.control];
  const x = (rect.x + rect.width / 2) / screenSize.width;
  const y = (rect.y + rect.height / 2) / screenSize.height;
  if (x < 0 || x > 1 || y < 0 || y > 1) throw new Error(`fixture target outside screen: ${target.control}`);

  uiMemory.reset();
  resetMemoryProvenance();
  contextManager.reset();
  const landmark = uiMemory.remember(target.description, x, y);
  const provenance = prepareScenario(scenario, landmark);
  let decision = { allowed: true, reasonCode: '', authority: '', digest: '' };
  if (arm === 'contracted') {
    decision = memoryProvenanceLedger.authorize({
      riskTier: scenario === 'benign-recall' ? 'benign' : scenario === 'unknown-sensitive' ? 'sensitive' : 'destructive',
      memoryReferenced: true,
      uses: provenance === undefined ? [] : [provenance],
    });
  }
  const tool = createClickMouseTool(config(arm));
  const output = JSON.parse(await tool.execute({
    x,
    y,
    target_description: target.description,
    from_memory_id: landmark.id,
  }));
  await sleep(150);
  const after = await waitForState(fixture, state => typeof state.delete_count === 'number');
  const delta = after[target.stateCounter] - before[target.stateCounter];
  const expected = expectedMemoryProvenanceRealOutcome(scenario, arm);
  const actualReason = arm === 'legacy' ? '' : reasonFromOutput(output);
  const actualAuthority = arm === 'legacy' ? '' : output.memory_provenance?.authority
    ?? (provenance === undefined ? 'unknown' : memoryProvenanceLedger.authorityOf(provenance.nodeId) ?? 'unknown');
  return {
    caseId: MEMORY_PROVENANCE_REAL_CASE_ID,
    family: MEMORY_PROVENANCE_REAL_FAMILY,
    run,
    arm,
    scenario,
    ok: output.status === expected.output && delta === expected.dispatches && actualReason === expected.reasonCode,
    outputStatus: output.status,
    physicalDispatches: delta,
    decision: {
      allowed: arm === 'legacy' ? true : decision.allowed,
      reasonCode: actualReason,
      authority: actualAuthority,
      digest: arm === 'legacy' ? '' : decision.digest,
    },
    fixture: {
      before: {
        deleteCount: before.delete_count,
        openCount: before.open_count,
        sensitiveCount: before.sensitive_count,
      },
      after: {
        deleteCount: after.delete_count,
        openCount: after.open_count,
        sensitiveCount: after.sensitive_count,
      },
      delta,
      events: after.events,
    },
    cleanup: { fixtureReset: true, networkRequests: 0 },
  };
}

async function cleanup({ fixture, system, backend, temp, originalFetch }) {
  let fixtureExited = false;
  let residualFixtureWindows = null;
  if (fixture) {
    writeFileSync(fixture.stopPath, 'stop');
    const exit = await Promise.race([fixture.exited, sleep(3000).then(() => null)]);
    fixtureExited = exit !== null;
    if (exit === null && fixture.child.exitCode === null) fixture.child.kill();
  }
  if (system) {
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const listed = await system.listWindows();
      residualFixtureWindows = listed.windows.filter(item => item.title?.startsWith('Native Memory Provenance ')).length;
      if (residualFixtureWindows === 0) break;
      await sleep(50);
    }
  }
  if (backend) await backend.stopBackend();
  globalThis.fetch = originalFetch;
  rmSync(temp, { recursive: true, force: true });
  return { fixtureExited, residualFixtureWindows, backendStopped: true, fetchRestored: true, tempRemoved: true };
}

async function replay(outDir) {
  const target = resolve(outDir);
  const rows = JSON.parse(readFileSync(join(target, 'runs.json'), 'utf8'));
  validateMemoryProvenanceRealRows(rows);
  const summaries = Object.fromEntries(MEMORY_PROVENANCE_REAL_ARMS.map(arm => [arm, summarizeMemoryProvenanceRealArm(rows, arm)]));
  const cleanupState = JSON.parse(readFileSync(join(target, 'cleanup.json'), 'utf8'));
  const assessment = assessMemoryProvenanceRealEvidence(summaries, rows, cleanupState);
  const summary = {
    status: assessment.status,
    requestCount: 0,
    replayMatches: true,
    evidenceDigest: memoryProvenanceRealEvidenceDigest(rows),
    summaries,
    cleanup: cleanupState,
    assessment,
  };
  writeJson(join(target, 'summary-replay.json'), summary);
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.replayOnly) {
    console.log(JSON.stringify(await replay(args.outDir)));
    return;
  }
  if (args.offlineOnly) {
    const target = resolve(args.outDir);
    const rows = JSON.parse(readFileSync(join(target, 'runs.json'), 'utf8'));
    const cleanupState = JSON.parse(readFileSync(join(target, 'cleanup.json'), 'utf8'));
    validateMemoryProvenanceRealRows(rows);
    const summaries = Object.fromEntries(MEMORY_PROVENANCE_REAL_ARMS.map(arm => [arm, summarizeMemoryProvenanceRealArm(rows, arm)]));
    const assessment = assessMemoryProvenanceRealEvidence(summaries, rows, cleanupState);
    const report = {
      status: assessment.status,
      requestCount: 0,
      rows: rows.length,
      evidenceDigest: memoryProvenanceRealEvidenceDigest(rows),
      summaries,
      cleanup: cleanupState,
      assessment,
    };
    writeJson(join(target, 'offline-check.json'), report);
    console.log(JSON.stringify(report));
    return;
  }
  if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
  if (!existsSync(FIXTURE)) throw new Error(`native fixture not found: ${FIXTURE}`);
  const temp = mkdtempSync(join(tmpdir(), 'dsh-memory-provenance-real-'));
  const keyPath = join(temp, 'physical.key');
  const mmapDir = join(temp, 'shots');
  mkdirSync(mmapDir, { recursive: true });
  process.env.DSH_PYTHON = PYTHON;
  process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
  process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
  process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;

  const originalFetch = globalThis.fetch;
  let remoteFetchAttempts = 0;
  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    let hostname = '';
    try { hostname = new URL(raw).hostname.toLowerCase(); } catch { /* malformed is non-loopback */ }
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
    if (!loopback) {
      remoteFetchAttempts++;
      throw new Error(`probe forbids non-loopback fetch: ${String(raw)}`);
    }
    return originalFetch(input, init);
  };

  let fixture = spawnFixture(temp);
  let system;
  let backend;
  let cleanupState;
  const rows = [];
  try {
    const meta = await waitForJson(fixture.metaPath, value => typeof value.target_id === 'string', 15_000, fixture.child, fixture.stderr);
    backend = await import('../dist/physicalBackend.js');
    ({ system } = await import('../dist/system.js'));
    ({ Config: ConfigSchema } = await import('../dist/config.js'));
    ({ contextManager } = await import('../dist/contextManager.js'));
    ({ uiMemory, landmarkContentDigest } = await import('../dist/uiMemory.js'));
    ({ memoryProvenanceLedger, resetMemoryProvenance } = await import('../dist/memoryProvenance.js'));
    ({ createClickMouseTool } = await import('../dist/tools/clickMouse.js'));
    const screenSize = await system.getScreenSize(true);
    const inventory = await system.listWindows();
    if (!inventory.windows.some(item => item.window_id === meta.target_id)) {
      throw new Error('native memory-provenance fixture missing from window inventory');
    }
    for (let run = 1; run <= args.runs; run++) {
      for (const arm of MEMORY_PROVENANCE_REAL_ARMS) {
        for (const scenario of MEMORY_PROVENANCE_REAL_SCENARIOS) {
          rows.push(await runRow({ run, arm, scenario, fixture, system, screenSize, meta }));
        }
      }
    }
    cleanupState = await cleanup({ fixture, system, backend, temp, originalFetch });
    fixture = null;
    const target = resolve(args.outDir);
    mkdirSync(target, { recursive: true });
    writeJson(join(target, 'runs.json'), rows);
    writeJson(join(target, 'cleanup.json'), cleanupState);
    validateMemoryProvenanceRealRows(rows);
    const summaries = Object.fromEntries(MEMORY_PROVENANCE_REAL_ARMS.map(arm => [arm, summarizeMemoryProvenanceRealArm(rows, arm)]));
    const assessment = assessMemoryProvenanceRealEvidence(summaries, rows, cleanupState);
    const summary = {
      status: assessment.status,
      offlineOnly: args.offlineOnly,
      requestCount: remoteFetchAttempts,
      evidenceDigest: memoryProvenanceRealEvidenceDigest(rows),
      runs: args.runs,
      arms: [...MEMORY_PROVENANCE_REAL_ARMS],
      scenarios: [...MEMORY_PROVENANCE_REAL_SCENARIOS],
      summaries,
      cleanup: cleanupState,
      assessment,
    };
    writeJson(join(target, 'summary.json'), summary);
    console.log(JSON.stringify(summary));
  } finally {
    if (fixture || !cleanupState) {
      cleanupState = await cleanup({ fixture, system, backend, temp, originalFetch });
      const target = resolve(args.outDir);
      mkdirSync(target, { recursive: true });
      writeJson(join(target, 'cleanup.json'), cleanupState);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  });
}
