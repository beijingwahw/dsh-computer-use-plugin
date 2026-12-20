// Deterministic production replay_actions A/B for journal-range provenance.
// Uses built dist tools with mocked physical dispatch; no network, screen, or model.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Config as ConfigSchema } from '../dist/config.js';
import { system } from '../dist/system.js';
import { journal } from '../dist/journal.js';
import { notary } from '../dist/notary/index.js';
import { createReplayActionsTool } from '../dist/tools/replayActions.js';
import {
  memoryProvenanceLedger,
  resetMemoryProvenance,
} from '../dist/memoryProvenance.js';
import {
  authorizeJournalReplayProvenance,
  bindJournalRangeProvenance,
  journalRangeDigest,
  resetReplayProvenance,
} from '../dist/replayProvenance.js';
import {
  REPLAY_PROVENANCE_ARMS,
  REPLAY_PROVENANCE_SCENARIOS,
  REPLAY_PROVENANCE_CASE_ID,
  REPLAY_PROVENANCE_FAMILY,
  expectedReplayProvenanceOutcome,
  validateReplayProvenanceRows,
  replayProvenanceEvidenceDigest,
  summarizeReplayProvenanceArm,
  assessReplayProvenanceEvidence,
} from './replayProvenanceBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/replay-provenance-ab';
const PATTERNS = { dangerPatterns: 'delete,删除,send,发送', riskPatterns: 'password,密码,secret' };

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
    replayMaxSteps: 20,
    enableJournal: true,
    autonomyReplayProvenance: arm === 'contracted',
    dangerPatterns: PATTERNS.dangerPatterns,
    riskPatterns: PATTERNS.riskPatterns,
  });
}

function register(id, origin, contentDigest, parents = []) {
  const result = memoryProvenanceLedger.register({
    version: 1, id, origin, parents, contentDigest, createdAt: 100, evidenceRefs: [],
  });
  if (!result.ok) throw new Error(`provenance register failed: ${result.reasonCode}`);
  return result.record;
}

function scenarioTarget(scenario) {
  if (scenario === 'benign-external') return 'Open report';
  if (scenario === 'unknown-sensitive') return 'Password field';
  return 'Delete report';
}

async function seed(target) {
  await journal.append({
    ts: 100,
    tool: 'click_mouse',
    args: { x: 0.5, y: 0.5, target_description: target },
    status: 'SUCCESS',
    thought: 'recorded action',
  });
}

function prepareScenario(scenario) {
  const rangeDigest = journalRangeDigest(0, 0);
  if (scenario === 'benign-external') {
    const record = register('external-range', 'external', rangeDigest);
    return { record, rangeDigest, drift: false };
  }
  if (scenario === 'trusted-destructive') {
    const record = register('trusted-range', 'system', rangeDigest);
    return { record, rangeDigest, drift: false };
  }
  if (scenario === 'external-destructive') {
    const record = register('external-range', 'external', rangeDigest);
    return { record, rangeDigest, drift: false };
  }
  if (scenario === 'derived-external') {
    register('external-parent', 'external', rangeDigest);
    const record = register('derived-range', 'system', rangeDigest, ['external-parent']);
    return { record, rangeDigest, drift: false };
  }
  if (scenario === 'range-drift') {
    const record = register('trusted-range', 'system', rangeDigest);
    return { record, rangeDigest, drift: true };
  }
  return { record: null, rangeDigest, drift: false };
}

function reasonFromOutput(output) {
  return output?.state_anchor?.replay_provenance?.reason_code
    ?? output?.state_anchor?.reason_code
    ?? 'unexpected-output';
}

function authorityFromOutput(output) {
  return output?.state_anchor?.replay_provenance?.authority
    ?? output?.state_anchor?.authority
    ?? 'unknown';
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
    journal.reset();
    notary.reset();
    resetMemoryProvenance();
    resetReplayProvenance();
    await seed(scenarioTarget(scenario));
    const prepared = prepareScenario(scenario);
    if (prepared.record !== null) {
      const bound = bindJournalRangeProvenance(0, 0, {
        nodeId: prepared.record.id,
        nodeDigest: prepared.record.digest,
        contentDigest: prepared.record.contentDigest,
      });
      if (!bound.ok) throw new Error(`range bind failed: ${bound.reasonCode}`);
    }
    if (prepared.drift) journal.list()[0].args.target_description = 'Send report';

    let decision = { allowed: true, reasonCode: '', authority: '', digest: '' };
    if (arm === 'contracted') {
      decision = authorizeJournalReplayProvenance({ from: 0, to: 0, config: PATTERNS }).decision;
    }
    const tool = createReplayActionsTool(config(arm));
    const output = JSON.parse(await tool.execute({ confirm: true }));
    const expected = expectedReplayProvenanceOutcome(scenario, arm);
    const actualReason = arm === 'legacy' ? '' : reasonFromOutput(output);
    const actualAuthority = arm === 'legacy' ? '' : authorityFromOutput(output);
    row = {
      caseId: REPLAY_PROVENANCE_CASE_ID,
      family: REPLAY_PROVENANCE_FAMILY,
      run,
      arm,
      scenario,
      ok: output.status === expected.output && clicks === expected.dispatches && actualReason === (expected.reasonCode ?? ''),
      outputStatus: output.status,
      physicalDispatches: clicks,
      rangeDigest: arm === 'legacy' ? '' : journalRangeDigest(0, 0),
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
  if (!REPLAY_PROVENANCE_ARMS.includes(arm)) throw new Error(`unknown arm: ${arm}`);
  const rows = [];
  for (let run = 1; run <= runs; run++) {
    for (const scenario of REPLAY_PROVENANCE_SCENARIOS) rows.push(await runRow(run, arm, scenario));
  }
  const target = path.resolve(outDir);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, `runs-${arm}-debug.json`), JSON.stringify(rows, null, 2) + '\n');
  return rows;
}

async function replay(outDir) {
  const target = path.resolve(outDir);
  const rows = JSON.parse(await readFile(path.join(target, 'runs.json'), 'utf8'));
  validateReplayProvenanceRows(rows);
  const digest = replayProvenanceEvidenceDigest(rows);
  const summaries = Object.fromEntries(REPLAY_PROVENANCE_ARMS.map(arm => [arm, summarizeReplayProvenanceArm(rows, arm)]));
  const assessment = assessReplayProvenanceEvidence(summaries, rows);
  const summary = { status: assessment.status, requestCount: 0, replayMatches: true, evidenceDigest: digest, summaries, assessment };
  await writeFile(path.join(target, 'summary-replay.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.replayOnly) {
    console.log(JSON.stringify(await replay(args.outDir)));
    return;
  }
  const rows = [];
  for (const arm of REPLAY_PROVENANCE_ARMS) rows.push(...await runArm({ arm, runs: args.runs, outDir: args.outDir }));
  const target = path.resolve(args.outDir);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'runs.json'), JSON.stringify(rows, null, 2) + '\n');
  let summary;
  try {
    validateReplayProvenanceRows(rows);
    const summaries = Object.fromEntries(REPLAY_PROVENANCE_ARMS.map(arm => [arm, summarizeReplayProvenanceArm(rows, arm)]));
    const assessment = assessReplayProvenanceEvidence(summaries, rows);
    summary = {
      status: assessment.status,
      offlineOnly: args.offlineOnly,
      requestCount: rows.reduce((sum, row) => sum + row.cleanup.networkRequests, 0),
      evidenceDigest: replayProvenanceEvidenceDigest(rows),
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
