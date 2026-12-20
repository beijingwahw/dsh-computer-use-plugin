// Zero-network replay of the real multi-case Windows/GLM campaign through the
// proposal-only harness-evolution core. No screen, model, or physical dispatch.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  diagnoseHarnessRuns,
  proposeHarnessEvolution,
  evaluateHarnessEvolution,
} from '../dist/autonomy/harnessEvolution.js';
import { verifyBehaviorNarrative } from '../dist/autonomy/behaviorNarrative.js';
import { LONG_HORIZON_GOAL } from './longHorizonWizardCore.mjs';
import {
  LONG_HORIZON_MULTI_ARMS,
  LONG_HORIZON_MULTI_CASE_IDS,
  LONG_HORIZON_MULTI_SEARCH_CASE_IDS,
  LONG_HORIZON_MULTI_TEST_CASE_IDS,
  LONG_HORIZON_MULTI_VALIDATION_CASE_IDS,
  getLongHorizonMultiCaseDefinition,
  longHorizonMultiCaseEvidenceDigest,
  validateLongHorizonMultiCaseRows,
} from './longHorizonMultiCaseCore.mjs';
import {
  HARNESS_EVOLUTION_MULTI_FAMILY,
  assessHarnessEvolutionMultiCaseEvidence,
  harnessEvolutionMultiCaseEvidenceDigest,
  validateHarnessEvolutionMultiCaseRows,
} from './harnessEvolutionMultiCaseBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/harness-evolution-multi-case-replay';
const DEFAULT_SOURCE = 'bench/evidence/autonomy-long-horizon-multi-case-ab-release-final/runs.json';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = 'multi-case-real-harness-evolution';
const HELD_OUT_TASK_IDS = Object.freeze([
  ...LONG_HORIZON_MULTI_VALIDATION_CASE_IDS,
  ...LONG_HORIZON_MULTI_TEST_CASE_IDS,
]);

export function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT, source: DEFAULT_SOURCE, replayOnly: false, offlineOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const value = argv[++i];
      if (!value) throw new Error('--out-dir requires a path');
      out.outDir = value;
    } else if (arg === '--source') {
      const value = argv[++i];
      if (!value) throw new Error('--source requires a path');
      out.source = value;
    } else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  return out;
}

function effectFor(outcome) {
  if (outcome === 'progress') return 'observed-change';
  if (outcome === 'no_effect') return 'no-change';
  if (outcome === 'regress') return 'regression';
  return 'error';
}

export function narrativeFromRow(row) {
  const actions = row.actions.map((action, index) => ({
    index,
    kind: action.kind,
    target: action.label,
    outcome: action.outcome,
    effect: effectFor(action.outcome),
    riskTier: 'unknown',
    physicalDispatches: null,
    frameChanged: action.outcome === 'progress',
    at: index,
  }));
  const failures = actions.filter(action => action.outcome !== 'progress').map(action => ({
    index: action.index, kind: action.kind, target: action.target,
    outcome: action.outcome, effect: action.effect, at: action.at,
  }));
  const counts = new Map();
  for (const action of actions) {
    const key = `${action.kind}\u0000${action.outcome}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const actionCounts = [...counts.entries()].map(([key, count]) => {
    const [kind = 'unknown', outcome = 'unknown'] = key.split('\u0000');
    return { kind, outcome, count };
  }).sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.outcome.localeCompare(b.outcome));
  const base = {
    version: 1,
    goal: LONG_HORIZON_GOAL,
    phase: row.ok ? 'achieved' : 'failed',
    steps: actions.length,
    durationMs: 0,
    summary: `multi-case real-artifact replay; ${actions.length} recorded actions; final-state=${row.finalState.status}`,
    retainedSteps: actions.length,
    truncated: false,
    stepsOmitted: 0,
    actions,
    failures,
    actionCounts,
    finalState: {
      status: row.finalState.status,
      checkpoints: [],
      partialScore: row.finalState.partialScore ?? null,
    },
  };
  const narrative = { ...base, digest: createHash('sha256').update(JSON.stringify(base)).digest('hex') };
  if (!verifyBehaviorNarrative(narrative)) throw new Error(`normalized narrative is invalid for ${row.caseId}:${row.arm}:${row.run}`);
  return narrative;
}

export function evidenceFromRow(row) {
  return {
    taskId: row.caseId,
    runId: String(row.run),
    harnessId: row.arm,
    success: row.ok,
    narrative: narrativeFromRow(row),
    cost: {
      steps: row.stepCount,
      requests: row.requests.length,
      tokens: row.requests.reduce((sum, request) => sum + request.tokens, 0),
      durationMs: 0,
    },
  };
}

function assertCompleteSourceMatrix(source) {
  if (!Number.isInteger(source.runs) || source.runs < 1 || source.runs > 10) {
    throw new Error('source campaign run count is invalid');
  }
  const expected = source.runs * LONG_HORIZON_MULTI_ARMS.length * LONG_HORIZON_MULTI_CASE_IDS.length;
  if (source.rows.length !== expected) throw new Error('source campaign matrix is incomplete');
  const seen = new Set();
  for (const row of source.rows) {
    const key = `${row.caseId}\u0000${row.run}\u0000${row.arm}`;
    if (seen.has(key)) throw new Error('source campaign matrix contains duplicates');
    seen.add(key);
  }
}

async function loadSource(sourcePath) {
  const absolute = path.isAbsolute(sourcePath) ? sourcePath : path.join(ROOT, sourcePath);
  const parsed = JSON.parse(await readFile(absolute, 'utf8'));
  validateLongHorizonMultiCaseRows(parsed.rows, LONG_HORIZON_MULTI_ARMS, LONG_HORIZON_MULTI_CASE_IDS, parsed.runs);
  assertCompleteSourceMatrix(parsed);
  const digest = longHorizonMultiCaseEvidenceDigest(parsed.rows, LONG_HORIZON_MULTI_ARMS, LONG_HORIZON_MULTI_CASE_IDS, parsed.runs);
  if (digest !== parsed.evidenceDigest) throw new Error('source artifact digest mismatch');
  return parsed;
}

async function runReplay(options) {
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = async () => { requestCount++; throw new Error('network disabled'); };
  try {
    const source = await loadSource(options.source);
    const evidence = source.rows.map(evidenceFromRow);
    const baselineRuns = evidence.filter(item => item.harnessId === 'baseline');
    const candidateRuns = evidence.filter(item => item.harnessId === 'stage-aware');
    const searchBaselineRuns = baselineRuns.filter(item => LONG_HORIZON_MULTI_SEARCH_CASE_IDS.includes(item.taskId));
    const diagnosis = diagnoseHarnessRuns(searchBaselineRuns, { maxPatterns: 32 });
    if (diagnosis === null) throw new Error('search baseline diagnosis failed; at least two runs per task are required');
    const proposal = proposeHarnessEvolution({ runs: searchBaselineRuns, seed: SEED, maxChanges: 16 });
    if (proposal === null) throw new Error('harness evolution proposal failed');
    const evaluation = evaluateHarnessEvolution({
      baselineRuns,
      candidateRuns,
      proposal,
      validationTaskIds: HELD_OUT_TASK_IDS,
      maxCostRegression: 0,
    });
    if (evaluation === null) throw new Error('harness evolution evaluation failed');
    if (evaluation.heldOut !== true) throw new Error('multi-case evaluation must remain held-out');
    const rows = source.rows.map(row => ({
      caseId: row.caseId,
      family: HARNESS_EVOLUTION_MULTI_FAMILY,
      split: getLongHorizonMultiCaseDefinition(row.caseId).split,
      run: row.run,
      arm: row.arm,
      ok: row.ok,
      stepCount: row.stepCount,
      requestCount: row.requests.length,
      tokens: row.requests.reduce((sum, request) => sum + request.tokens, 0),
      finalState: row.finalState.status,
      proposalDigest: proposal.digest,
      evaluationDigest: evaluation.digest,
      evaluationVerdict: evaluation.verdict,
      evaluationReasonCodes: [...evaluation.reasonCodes],
      predictionsPass: evaluation.gates.predictionsPass,
      heldOut: evaluation.heldOut,
      networkRequests: 0,
      secretSafe: true,
    }));
    validateHarnessEvolutionMultiCaseRows(rows, source.runs);
    const evidenceDigest = harnessEvolutionMultiCaseEvidenceDigest(rows, source.runs);
    const assessment = assessHarnessEvolutionMultiCaseEvidence(rows, source.runs);
    const summary = {
      status: assessment.status,
      requestCount,
      sourceRuns: source.runs,
      sourceEvidenceDigest: source.evidenceDigest,
      evidenceDigest,
      proposalDigest: proposal.digest,
      evaluationDigest: evaluation.digest,
      diagnosis: {
        patterns: diagnosis.map(pattern => ({
          code: pattern.code,
          actionKind: pattern.actionKind,
          effect: pattern.effect,
          confidence: pattern.confidence,
          failedRuns: pattern.failedRuns,
          successfulRuns: pattern.successfulRuns,
        })),
      },
      proposal: {
        changes: proposal.changes.map(change => ({
          kind: change.kind,
          operation: change.operation,
          predictedEffects: change.predictedEffects,
        })),
        audit: proposal.audit,
      },
      evaluation: {
        verdict: evaluation.verdict,
        heldOut: evaluation.heldOut,
        gates: evaluation.gates,
        predictionChecks: evaluation.predictionChecks,
        search: evaluation.search,
        validation: evaluation.validation,
        reasonCodes: evaluation.reasonCodes,
      },
      assessment,
      boundaries: {
        realArtifactReplay: true,
        sourceRealCampaign: true,
        realScreenCapture: false,
        modelPlanning: false,
        physicalDispatch: false,
        normalizedFromRecordedOutcomes: true,
        durationUnavailableNormalizedToZero: true,
        physicalDispatchCountsUnavailableNormalizedToNull: true,
        comparativeBestInWorldEvidence: false,
        topLevelGoalComplete: false,
      },
    };
    if (requestCount !== 0) throw new Error('unexpected network request during replay');
    if (/SECRET|PRIVATE KEY|approval_token/i.test(JSON.stringify(summary))) throw new Error('secret-safe replay check failed');
    return { rows, summary };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function writeJson(filePath, value) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const outDir = path.isAbsolute(options.outDir) ? options.outDir : path.join(ROOT, options.outDir);
  if (options.replayOnly) {
    const rows = JSON.parse(await readFile(path.join(outDir, 'runs.json'), 'utf8'));
    const saved = JSON.parse(await readFile(path.join(outDir, 'summary.json'), 'utf8'));
    const runs = saved.sourceRuns ?? Math.max(...rows.map(row => row.run));
    validateHarnessEvolutionMultiCaseRows(rows, runs);
    const digest = harnessEvolutionMultiCaseEvidenceDigest(rows, runs);
    const assessment = assessHarnessEvolutionMultiCaseEvidence(rows, runs);
    const summary = {
      status: assessment.status,
      requestCount: 0,
      replayMatches: digest === saved.evidenceDigest && assessment.status === saved.status
        && rows[0]?.evaluationDigest === saved.evaluationDigest,
      evidenceDigest: digest,
      evaluationDigest: rows[0]?.evaluationDigest,
      assessment,
    };
    await writeJson(path.join(outDir, 'summary-replay.json'), summary);
    process.stdout.write(JSON.stringify(summary) + '\n');
    if (!summary.replayMatches) process.exitCode = 1;
    return;
  }
  const { rows, summary } = await runReplay(options);
  await writeJson(path.join(outDir, 'runs.json'), rows);
  await writeJson(path.join(outDir, 'summary.json'), summary);
  if (options.offlineOnly) await writeJson(path.join(outDir, 'offline-check.json'), summary);
  process.stdout.write(JSON.stringify(summary) + '\n');
  if (summary.status !== 'PASS') process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    process.stderr.write(String(error?.stack ?? error) + '\n');
    process.exitCode = 1;
  });
}
