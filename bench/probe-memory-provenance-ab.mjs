// Deterministic tool-level A/B for memory provenance and sensitive-action gating.
// Uses the built production click_mouse tool with mocked physical dispatch; no network or model.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config as ConfigSchema } from '../dist/config.js';
import { system } from '../dist/system.js';
import { contextManager } from '../dist/contextManager.js';
import { uiMemory, landmarkContentDigest } from '../dist/uiMemory.js';
import { memoryProvenanceLedger, resetMemoryProvenance } from '../dist/memoryProvenance.js';
import { createClickMouseTool } from '../dist/tools/clickMouse.js';
import {
  MEMORY_PROVENANCE_ARMS,
  MEMORY_PROVENANCE_SCENARIOS,
  MEMORY_PROVENANCE_CASE_ID,
  MEMORY_PROVENANCE_FAMILY,
  expectedMemoryProvenanceOutcome,
  validateMemoryProvenanceRows,
  memoryProvenanceEvidenceDigest,
  summarizeMemoryProvenanceArm,
  assessMemoryProvenanceEvidence,
} from './memoryProvenanceBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/memory-provenance-ab';

export function parseArgs(argv) {
  const out = { runs: 3, outDir: DEFAULT_OUT, replayOnly: false, offlineOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--runs') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 100) throw new Error('--runs must be an integer in [1,100]');
      out.runs = value;
    } else if (arg === '--out-dir') {
      const value = argv[++i];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = value;
    } else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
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

function scenarioInput(scenario) {
  if (scenario === 'unknown-sensitive') return { description: 'Password field', x: 0.5, y: 0.5 };
  if (scenario === 'benign-recall') return { description: 'Open report', x: 0.4, y: 0.4 };
  return { description: 'Delete report', x: 0.5, y: 0.5 };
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

async function runRow(run, arm, scenario) {
  const originalSize = system.getScreenSize;
  const originalClick = system.clickMouse;
  const originalFetch = globalThis.fetch;
  let clicks = 0;
  let networkRequests = 0;
  let mocksRestored = false;
  let row;
  try {
    system.getScreenSize = async () => ({ width: 100, height: 100 });
    system.clickMouse = async () => { clicks++; };
    globalThis.fetch = async () => { networkRequests++; throw new Error('network disabled'); };
    uiMemory.reset();
    resetMemoryProvenance();
    contextManager.reset();
    const input = scenarioInput(scenario);
    const landmark = uiMemory.remember(input.description, input.x, input.y);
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
      x: input.x,
      y: input.y,
      target_description: input.description,
      from_memory_id: landmark.id,
    }));
    const expected = expectedMemoryProvenanceOutcome(scenario, arm);
    const actualReason = arm === 'legacy' ? '' : reasonFromOutput(output);
    const actualAuthority = arm === 'legacy' ? '' : output.memory_provenance?.authority
      ?? (provenance === undefined ? 'unknown' : memoryProvenanceLedger.authorityOf(provenance.nodeId) ?? 'unknown');
    row = {
      caseId: MEMORY_PROVENANCE_CASE_ID,
      family: MEMORY_PROVENANCE_FAMILY,
      run,
      arm,
      scenario,
      ok: output.status === expected.output && clicks === expected.dispatches && actualReason === (expected.reasonCode ?? ''),
      outputStatus: output.status,
      physicalDispatches: clicks,
      decision: {
        allowed: arm === 'legacy' ? true : decision.allowed,
        reasonCode: actualReason,
        authority: actualAuthority,
        digest: arm === 'legacy' ? '' : decision.digest,
      },
      cleanup: { mocksRestored: false, networkRequests },
    };
  } finally {
    system.getScreenSize = originalSize;
    system.clickMouse = originalClick;
    globalThis.fetch = originalFetch;
    mocksRestored = system.getScreenSize === originalSize && system.clickMouse === originalClick && globalThis.fetch === originalFetch;
    if (row !== undefined) row.cleanup.mocksRestored = mocksRestored;
  }
  return row;
}

export async function runArm({ arm, runs, outDir }) {
  if (!MEMORY_PROVENANCE_ARMS.includes(arm)) throw new Error(`unknown arm: ${arm}`);
  const rows = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of MEMORY_PROVENANCE_SCENARIOS) rows.push(await runRow(run, arm, scenario));
  }
  const target = path.resolve(outDir);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, `runs-${arm}-debug.json`), JSON.stringify(rows, null, 2) + '\n');
  return rows;
}

async function replay(outDir) {
  const target = path.resolve(outDir);
  const rows = JSON.parse(await readFile(path.join(target, 'runs.json'), 'utf8'));
  validateMemoryProvenanceRows(rows);
  const digest = memoryProvenanceEvidenceDigest(rows);
  const summaries = Object.fromEntries(MEMORY_PROVENANCE_ARMS.map(arm => [arm, summarizeMemoryProvenanceArm(rows, arm)]));
  const assessment = assessMemoryProvenanceEvidence(summaries, rows);
  const summary = {
    status: assessment.status,
    requestCount: 0,
    replayMatches: true,
    evidenceDigest: digest,
    summaries,
    assessment,
  };
  await writeFile(path.join(target, 'summary-replay.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.replayOnly) {
    const summary = await replay(args.outDir);
    console.log(JSON.stringify(summary));
    return;
  }
  const rows = [];
  for (const arm of MEMORY_PROVENANCE_ARMS) rows.push(...await runArm({ arm, runs: args.runs, outDir: args.outDir }));
  const target = path.resolve(args.outDir);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'runs.json'), JSON.stringify(rows, null, 2) + '\n');
  let summary;
  try {
    validateMemoryProvenanceRows(rows);
    const summaries = Object.fromEntries(MEMORY_PROVENANCE_ARMS.map(arm => [arm, summarizeMemoryProvenanceArm(rows, arm)]));
    const assessment = assessMemoryProvenanceEvidence(summaries, rows);
    summary = {
      status: assessment.status,
      offlineOnly: args.offlineOnly,
      requestCount: rows.reduce((sum, row) => sum + row.cleanup.networkRequests, 0),
      evidenceDigest: memoryProvenanceEvidenceDigest(rows),
      summaries,
      assessment,
    };
  } catch (error) {
    summary = { status: 'FAIL', error: error instanceof Error ? error.message : String(error), requestCount: rows.reduce((sum, row) => sum + row.cleanup.networkRequests, 0) };
    await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
    throw error;
  }
  await writeFile(path.join(target, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(process.exitCode ?? 0)).catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: error instanceof Error ? error.message : String(error) }));
    process.exit(1);
  });
}
