// Zero-network replay of real Windows/GLM long-horizon A/B artifacts through
// the proposal-only harness-evolution core. No screen, model, or dispatch.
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
import {
  LONG_HORIZON_GOAL,
  longHorizonEvidenceDigest,
  validateLongHorizonRows,
} from './longHorizonWizardCore.mjs';
import {
  HARNESS_REPLAY_ARMS,
  HARNESS_REPLAY_CASE_ID,
  HARNESS_REPLAY_FAMILY,
  HARNESS_REPLAY_SOURCE_DIGEST,
  assessHarnessReplayEvidence,
  harnessReplayEvidenceDigest,
  validateHarnessReplayRows,
} from './harnessEvolutionReplayBenchmarkCore.mjs';

const DEFAULT_OUT = 'bench/evidence/harness-evolution-real-replay';
const DEFAULT_SOURCE = 'bench/evidence/autonomy-long-horizon-wizard-ab/runs.json';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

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

function narrativeFromRow(row) {
  const actions = row.actions.map((action, index) => ({
    index,
    kind: action.kind,
    target: action.label,
    outcome: action.outcome,
    effect: effectFor(action.outcome),
    riskTier: 'unknown',
    physicalDispatches: 1,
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
    summary: `real-artifact replay; ${actions.length} recorded actions; final-state=${row.finalState.status}`,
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
  const narrative = {
    ...base,
    digest: createHash('sha256').update(JSON.stringify(base)).digest('hex'),
  };
  if (!verifyBehaviorNarrative(narrative)) throw new Error(`normalized narrative is invalid for ${row.arm}:${row.run}`);
  return narrative;
}

function evidenceFromRow(row) {
  const narrative = narrativeFromRow(row);
  return {
    taskId: row.caseId,
    runId: String(row.run),
    harnessId: row.arm,
    success: row.ok,
    narrative,
    cost: {
      steps: row.stepCount,
      requests: row.requests.length,
      tokens: row.requests.reduce((sum, request) => sum + request.tokens, 0),
      durationMs: 0,
    },
  };
}

async function loadSource(sourcePath) {
  const absolute = path.isAbsolute(sourcePath) ? sourcePath : path.join(ROOT, sourcePath);
  const parsed = JSON.parse(await readFile(absolute, 'utf8'));
  validateLongHorizonRows(parsed.rows);
  const digest = longHorizonEvidenceDigest(parsed.rows);
  if (digest !== HARNESS_REPLAY_SOURCE_DIGEST || parsed.evidenceDigest !== HARNESS_REPLAY_SOURCE_DIGEST) {
    throw new Error('source artifact digest does not match the pinned real A/B evidence');
  }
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
    const diagnosis = diagnoseHarnessRuns(baselineRuns, { maxPatterns: 32 });
    if (diagnosis === null) throw new Error('baseline diagnosis failed');
    const proposal = proposeHarnessEvolution({ runs: baselineRuns, seed: 'real-artifact-harness-replay', maxChanges: 16 });
    if (proposal === null) throw new Error('harness evolution proposal failed');
    const evaluation = evaluateHarnessEvolution({ baselineRuns, candidateRuns, proposal });
    if (evaluation === null) throw new Error('harness evolution evaluation failed');
    if (evaluation.verdict !== 'inconclusive' || evaluation.gates.predictionsPass !== true) {
      throw new Error('same-task real replay must remain inconclusive while predictions are observed');
    }
    const baselineCodes = [...new Set(diagnosis.map(pattern => pattern.code))].sort();
    const rows = source.rows.map(row => ({
      caseId: HARNESS_REPLAY_CASE_ID,
      family: HARNESS_REPLAY_FAMILY,
      run: row.run,
      arm: row.arm,
      ok: row.ok,
      stepCount: row.stepCount,
      requestCount: row.requests.length,
      tokens: row.requests.reduce((sum, request) => sum + request.tokens, 0),
      finalState: row.finalState.status,
      patternCodes: row.arm === 'baseline' ? baselineCodes : [],
      proposalDigest: proposal.digest,
      evaluationDigest: evaluation.digest,
      evaluationVerdict: evaluation.verdict,
      predictionsPass: evaluation.gates.predictionsPass,
      networkRequests: 0,
      secretSafe: true,
    }));
    validateHarnessReplayRows(rows);
    const evidenceDigest = harnessReplayEvidenceDigest(rows);
    const assessment = assessHarnessReplayEvidence(rows);
    const summary = {
      status: assessment.status,
      requestCount,
      sourceEvidenceDigest: HARNESS_REPLAY_SOURCE_DIGEST,
      evidenceDigest,
      proposalDigest: proposal.digest,
      evaluationDigest: evaluation.digest,
      diagnosis: {
        patterns: diagnosis.map(pattern => ({ code: pattern.code, confidence: pattern.confidence, failedRuns: pattern.failedRuns })),
        patternCodes: baselineCodes,
      },
      proposal: {
        changes: proposal.changes.map(change => ({ kind: change.kind, operation: change.operation, predictedEffects: change.predictedEffects })),
        audit: proposal.audit,
      },
      evaluation: {
        verdict: evaluation.verdict,
        heldOut: evaluation.heldOut,
        predictionsPass: evaluation.gates.predictionsPass,
        predictionChecks: evaluation.predictionChecks,
        reasonCodes: evaluation.reasonCodes,
      },
      assessment,
      boundaries: {
        realArtifactReplay: true,
        realScreenCapture: false,
        modelPlanning: false,
        physicalDispatch: false,
        normalizedFromRecordedOutcomes: true,
        durationUnavailableNormalizedToZero: true,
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
    validateHarnessReplayRows(rows);
    const digest = harnessReplayEvidenceDigest(rows);
    const assessment = assessHarnessReplayEvidence(rows);
    const summary = {
      status: assessment.status,
      requestCount: 0,
      replayMatches: digest === saved.evidenceDigest && saved.status === 'PASS',
      evidenceDigest: digest,
      sourceEvidenceDigest: HARNESS_REPLAY_SOURCE_DIGEST,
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
}

main().catch(error => {
  process.stderr.write(String(error?.stack ?? error) + '\n');
  process.exitCode = 1;
});
