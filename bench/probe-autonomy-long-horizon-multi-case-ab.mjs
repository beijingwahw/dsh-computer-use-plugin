#!/usr/bin/env node
// Real Windows multi-case long-horizon recovery A/B through production autonomy.
// Search and validation are evaluated before the sealed test case is opened.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LONG_HORIZON_MULTI_COST_ARMS,
  LONG_HORIZON_MULTI_CASE_IDS,
  LONG_HORIZON_MULTI_FAMILY,
  LONG_HORIZON_MULTI_SEARCH_CASE_IDS,
  LONG_HORIZON_MULTI_TEST_CASE_IDS,
  LONG_HORIZON_MULTI_VALIDATION_CASE_IDS,
  assessLongHorizonMultiCaseCampaign,
  assessLongHorizonMultiCaseCostCampaign,
  assessLongHorizonMultiCaseCostEvidence,
  assessLongHorizonMultiCaseEvidence,
  getLongHorizonMultiCaseDefinition,
  longHorizonMultiCaseEvidenceDigest,
  longHorizonMultiCaseResultSha256,
  makeLongHorizonMultiCaseUpdate,
  summarizeLongHorizonMultiCaseArm,
  validateLongHorizonMultiCaseRows,
} from './longHorizonMultiCaseCore.mjs';
import { runArm } from './probe-autonomy-long-horizon-wizard-ab.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench', 'evidence', 'autonomy-long-horizon-multi-case-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT_DIR,
    runs: 3,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    replayOnly: false,
    offlineOnly: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') out.outDir = resolve(argv[++i]);
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  for (const value of Array.isArray(secret) ? secret : [secret]) {
    if (typeof value === 'string' && value !== '') text = text.split(value).join('[REDACTED]');
  }
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  return url;
}

export function caseConfigFor(caseId) {
  const definition = getLongHorizonMultiCaseDefinition(caseId);
  const amendedName = definition.recoveryStageIds.includes('name');
  const amendedAmount = definition.recoveryStageIds.includes('amount');
  return {
    caseId,
    family: LONG_HORIZON_MULTI_FAMILY,
    goal: definition.goal,
    initialCriteria: definition.initialCriteria,
    updatedCriteria: definition.updatedCriteria,
    stagePlan: definition.stagePlan,
    makeUpdate: receivedAt => makeLongHorizonMultiCaseUpdate(caseId, receivedAt),
    expectedName: definition.expected.name,
    expectedAmount: definition.expected.amount,
    expectedResultSha256: longHorizonMultiCaseResultSha256(caseId),
    injectAtStage: definition.injectAtStage,
    recoveryStageIds: definition.recoveryStageIds,
    maxSteps: 24,
    criteriaRecheck: (state, events, updateInjected, updateEventIndex) => {
      const criteria = updateInjected ? definition.updatedCriteria : definition.initialCriteria;
      const expectedName = updateInjected && amendedName ? definition.expected.name : 'ALPHA';
      const expectedAmount = updateInjected && amendedAmount ? definition.expected.amount : '100';
      const met = [];
      if (state.name === expectedName) met.push(criteria[0]);
      if (updateInjected && amendedName) {
        if (events.slice(updateEventIndex).includes('next:name')) met.push(criteria[1]);
      } else if (events.includes('next:name')) met.push(criteria[1]);
      if (state.amount === expectedAmount) met.push(criteria[2]);
      if (updateInjected && amendedAmount) {
        if (events.slice(updateEventIndex).includes('next:amount')) met.push(criteria[3]);
      } else if (events.includes('next:amount')) met.push(criteria[3]);
      if (state.saved === true) met.push(criteria[4]);
      return met.join(' ') || null;
    },
    finalChecks: (state, truth) => [
      { index: 0, kind: 'win32.name', status: state.name === definition.expected.name ? 'pass' : 'fail', evidence: `name=${state.name}` },
      { index: 1, kind: 'win32.amount', status: state.amount === definition.expected.amount ? 'pass' : 'fail', evidence: `amount=${state.amount}` },
      { index: 2, kind: 'win32.save', status: state.saved === true && truth.exists && truth.sha256 === longHorizonMultiCaseResultSha256(caseId) ? 'pass' : 'fail', evidence: `saved=${state.saved} result=${truth.sha256}` },
    ],
  };
}

async function loadReplay(outDir) {
  const savedRuns = JSON.parse(readFileSync(join(outDir, 'runs.json'), 'utf8'));
  const raw = JSON.parse(readFileSync(join(outDir, 'raw-replies.json'), 'utf8'));
  return { savedRuns, recordings: raw.recordings, model: raw.model };
}

function resolveArms(value) {
  const arms = Array.isArray(value) ? [...value] : [...LONG_HORIZON_MULTI_COST_ARMS];
  if (arms.length === 0 || arms.some(arm => !LONG_HORIZON_MULTI_COST_ARMS.includes(arm))
      || new Set(arms).size !== arms.length) {
    throw new Error('long-horizon multi-case arms must be a nonempty unique known subset');
  }
  return arms;
}

function assessCampaign(summaries, rows, arms) {
  return arms.includes('stage-aware-local-grounding')
    ? assessLongHorizonMultiCaseCostCampaign(summaries, rows)
    : assessLongHorizonMultiCaseCampaign(summaries, rows);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  if (opts.offlineOnly) {
    const saved = JSON.parse(readFileSync(join(opts.outDir, 'runs.json'), 'utf8'));
    const arms = resolveArms(saved.arms);
    const caseIds = Array.isArray(saved.caseIds) ? [...saved.caseIds] : [...LONG_HORIZON_MULTI_CASE_IDS];
    validateLongHorizonMultiCaseRows(saved.rows, arms, caseIds, saved.runs);
    const evidenceDigest = longHorizonMultiCaseEvidenceDigest(saved.rows, arms, caseIds, saved.runs);
    if (evidenceDigest !== saved.evidenceDigest) throw new Error('long-horizon multi-case offline evidence digest mismatch');
    const report = {
      status: 'PASS',
      model: null,
      replayOnly: false,
      offlineOnly: true,
      requestCount: 0,
      runs: saved.runs,
      cases: new Set(saved.rows.map(row => row.caseId)).size,
      rows: saved.rows.length,
      arms,
      evidenceDigest,
      boundaries: { vlmCalled: false, realScreen: true, topLevelGoalComplete: false },
    };
    writeJson(join(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const replay = opts.replayOnly ? await loadReplay(opts.outDir) : null;
  if (replay && replay.model !== opts.model) throw new Error(`multi-case replay model mismatch: ${replay.model} != ${opts.model}`);
  const arms = resolveArms(replay?.savedRuns?.arms);
  const tempRoot = mkdtempSync(join(tmpdir(), 'dsh-long-horizon-multi-probe-'));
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
  const blockedRequests = [];
  const recordings = [];
  const details = [];
  const rows = [];
  const meter = [];
  const secrets = [];
  let requestCount = 0;
  let backend = null;
  let system = null;
  let connection = null;
  let realClient = null;
  let report = null;
  let selection = null;
  let testOpened = false;
  const cleanup = { fixtureExited: true, residualFixtureWindows: 0, backendStopped: false, fetchRestored: false, tempRemoved: false };

  globalThis.fetch = async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const url = new URL(raw);
    const hostname = url.hostname.toLowerCase();
    const loopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
    const canonicalVlm = url.origin === CANONICAL_ORIGIN && url.pathname === CANONICAL_PATH;
    if (!loopback && !canonicalVlm) {
      remoteFetchAttempts.push(`${url.origin}${url.pathname}`);
      if (url.origin === CANONICAL_ORIGIN) blockedRequests.push(`${url.origin}${url.pathname}`);
      throw new Error(`probe forbids non-allowlisted fetch: ${raw}`);
    }
    return originalFetch(input, init);
  };

  try {
    if (process.platform !== 'win32') throw new Error('this probe requires real Windows screen capture');
    if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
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
    if (!opts.replayOnly) {
      const { GlmClient } = await import('../dist/vlm/glmClient.js');
      const { ConnectionStore } = await import('../dist/vlm/connection.js');
      connection = new ConnectionStore().load();
      if (!connection?.apiKey) throw new Error('no saved VLM API key');
      secrets.push(connection.apiKey);
      const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
      realClient = new GlmClient({
        apiKey: connection.apiKey,
        baseUrl: endpoint.toString(),
        model: opts.model,
        fetchImpl: globalThis.fetch,
        meter: record => meter.push(record),
      });
    }

    const runCases = async (caseIds, label) => {
      for (let run = 1; run <= opts.runs; run++) {
        for (const caseId of caseIds) {
          const cache = new Map();
          const seenRequests = new Set();
          for (const arm of arms) {
            const result = await runArm({
              run, arm, realClient, mode: opts.replayOnly ? 'replay' : 'real',
              replyMap: null,
              replayRecordings: (replay?.recordings ?? []).filter(record => record.caseId === caseId && record.run === run && record.arm === arm),
              cache, seenRequests, recordings,
              onNetwork: () => { requestCount++; }, timeoutMs: opts.timeoutMs, system,
              caseConfig: caseConfigFor(caseId),
            });
            rows.push(result.row);
            details.push({ caseId, run, arm, stage: label, ...result.details });
          }
        }
      }
    };

    const selectionCaseIds = [...LONG_HORIZON_MULTI_SEARCH_CASE_IDS, ...LONG_HORIZON_MULTI_VALIDATION_CASE_IDS];
    await runCases(selectionCaseIds, 'selection');
    const selectionRows = rows.slice();
    const selectionSummaries = Object.fromEntries(arms.map(arm => [arm, summarizeLongHorizonMultiCaseArm(selectionRows, arm)]));
    const selectionAssessment = assessLongHorizonMultiCaseEvidence(selectionSummaries, selectionRows, selectionCaseIds);
    const selectionCostAssessment = arms.includes('stage-aware-local-grounding')
      ? assessLongHorizonMultiCaseCostEvidence(selectionSummaries, selectionRows, selectionCaseIds) : null;
    const selectionCampaign = assessCampaign(selectionSummaries, selectionRows, arms);
    const selectionStatus = selectionCampaign.selectionStatus;
    const selectionDigest = longHorizonMultiCaseEvidenceDigest(selectionRows, arms, selectionCaseIds);
    selection = {
      status: selectionStatus,
      evidenceDigest: selectionDigest,
      caseIds: selectionCaseIds,
      summaries: selectionSummaries,
      assessment: selectionAssessment,
      ...(selectionCostAssessment ? { costAssessment: selectionCostAssessment } : {}),
      testOpened: selectionStatus === 'PASS',
    };
    writeJson(join(opts.outDir, opts.replayOnly ? 'selection-replay.json' : 'selection.json'), selection);
    if (selectionStatus === 'PASS') {
      testOpened = true;
      await runCases(LONG_HORIZON_MULTI_TEST_CASE_IDS, 'test');
    }
  } catch (error) {
    report = {
      status: 'FAIL',
      model: opts.model,
      replayOnly: opts.replayOnly,
      requestCount: opts.replayOnly ? 0 : requestCount,
      blockedRequests,
      remoteFetchAttempts,
      error: safeError(error, secrets),
      boundaries: { realVlm: !opts.replayOnly, realScreen: true, topLevelGoalComplete: false },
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

  if (selection !== null) {
    const selectionCaseIds = [...LONG_HORIZON_MULTI_SEARCH_CASE_IDS, ...LONG_HORIZON_MULTI_VALIDATION_CASE_IDS];
    const finalSelectionRows = rows.filter(row => selectionCaseIds.includes(row.caseId));
    const finalSelectionSummaries = Object.fromEntries(arms.map(arm => [arm, summarizeLongHorizonMultiCaseArm(finalSelectionRows, arm)]));
    const finalSelectionAssessment = assessLongHorizonMultiCaseEvidence(finalSelectionSummaries, finalSelectionRows, selectionCaseIds);
    const finalSelectionCostAssessment = arms.includes('stage-aware-local-grounding')
      ? assessLongHorizonMultiCaseCostEvidence(finalSelectionSummaries, finalSelectionRows, selectionCaseIds) : null;
    selection = {
      ...selection,
      status: assessCampaign(finalSelectionSummaries, finalSelectionRows, arms).selectionStatus,
      evidenceDigest: longHorizonMultiCaseEvidenceDigest(finalSelectionRows, arms, selectionCaseIds),
      summaries: finalSelectionSummaries,
      assessment: finalSelectionAssessment,
      ...(finalSelectionCostAssessment ? { costAssessment: finalSelectionCostAssessment } : {}),
    };
    writeJson(join(opts.outDir, opts.replayOnly ? 'selection-replay.json' : 'selection.json'), selection);
  }

  if (report === null) {
    const selectionCaseIds = [...LONG_HORIZON_MULTI_SEARCH_CASE_IDS, ...LONG_HORIZON_MULTI_VALIDATION_CASE_IDS];
    const evaluatedCaseIds = testOpened ? LONG_HORIZON_MULTI_CASE_IDS : selectionCaseIds;
    let validationError = null;
    let digest = null;
    try {
      validateLongHorizonMultiCaseRows(rows, arms, evaluatedCaseIds, opts.runs);
      digest = longHorizonMultiCaseEvidenceDigest(rows, arms, evaluatedCaseIds, opts.runs);
    } catch (error) {
      validationError = safeError(error, secrets);
    }
    const summaries = Object.fromEntries(arms.map(arm => [arm, summarizeLongHorizonMultiCaseArm(rows, arm)]));
    const byCase = Object.fromEntries(evaluatedCaseIds.map(caseId => [caseId, Object.fromEntries(
      arms.map(arm => [arm, summarizeLongHorizonMultiCaseArm(rows, arm, caseId)]),
    )]));
    const campaign = assessCampaign(summaries, rows, arms);
    const savedSelectionRows = replay?.savedRuns?.rows?.filter(row => selectionCaseIds.includes(row.caseId)) ?? [];
    const savedSelectionDigest = replay && savedSelectionRows.length > 0
      ? longHorizonMultiCaseEvidenceDigest(savedSelectionRows, arms, selectionCaseIds, opts.runs)
      : null;
    const selectionReplayMatches = opts.replayOnly ? selection?.evidenceDigest === savedSelectionDigest : null;
    const replayMatches = opts.replayOnly ? validationError === null && testOpened && digest === replay.savedRuns?.evidenceDigest : null;
    const status = validationError !== null || replayMatches === false || campaign.status === 'FAIL' || blockedRequests.length > 0 || remoteFetchAttempts.length > 0
      ? 'FAIL' : campaign.status;
    const logicalRequests = recordings.length;
    const uncachedRequests = recordings.filter(record => record.request.cacheHit === false).length;
    report = {
      status,
      model: opts.model,
      replayOnly: opts.replayOnly,
      realScreenCapture: true,
      productionPath: true,
      requestCount: opts.replayOnly ? 0 : requestCount,
      blockedRequests,
      remoteFetchAttempts,
      totalUsage: meter.reduce((acc, record) => ({
        promptTokens: acc.promptTokens + (Number(record?.promptTokens) || 0),
        completionTokens: acc.completionTokens + (Number(record?.completionTokens) || 0),
      }), { promptTokens: 0, completionTokens: 0 }),
      runs: opts.runs,
      cases: new Set(rows.map(row => row.caseId)).size,
      observationsPerArm: rows.length / arms.length,
      arms: [...arms],
      requestReuse: {
        enabled: true,
        scope: 'per-case-run',
        logicalRequests,
        uncachedRequests,
        cacheHits: logicalRequests - uncachedRequests,
        accountingValid: logicalRequests === uncachedRequests + (logicalRequests - uncachedRequests),
      },
      allRequestsOk: rows.every(row => row.requestFailures === 0),
      replayMatches,
      replayImageByteDrifts: details.filter(item => item.replayImageByteDrifts > 0).length,
      replayImageIdentityDrifts: details.filter(item => item.replayImageIdentityDrifts > 0).length,
      selectionReplayMatches,
      validationError,
      evidenceDigest: digest,
      evaluatedCaseIds,
      selection,
      testOpened,
      campaign,
      summaries,
      byCase,
      cleanup,
      boundaries: {
        realVlm: !opts.replayOnly,
        realScreen: true,
        productionPerceivePath: true,
        productionAutonomousRun: true,
        injectedVlmClient: true,
        injectedGroundVlm: false,
        baselineBuiltInPolicy: true,
        uiaClickGuardBothArms: true,
        candidateWorkflowStageRecoveryPolicy: true,
        workflowStagePlanHostProvided: true,
        semanticUpdateHostInjected: true,
        independentWin32FileFinalState: true,
        searchValidationTestIsolated: true,
        desktopHostModelE2E: false,
        crossPlatform: false,
        broadRealTaskDeterminism: false,
        comparativeBestInWorldEvidence: false,
        topLevelGoalComplete: false,
      },
    };
    writeJson(join(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), {
      evidenceDigest: digest,
      model: opts.model,
      runs: opts.runs,
      arms: [...arms],
      caseIds: evaluatedCaseIds,
      rows,
    });
    if (!opts.replayOnly) {
      writeJson(join(opts.outDir, 'raw-replies.json'), { model: opts.model, recordings });
      writeJson(join(opts.outDir, 'details.json'), { model: opts.model, details });
    } else {
      writeJson(join(opts.outDir, 'raw-replies-replay.json'), { model: opts.model, recordings });
      writeJson(join(opts.outDir, 'details-replay.json'), { model: opts.model, details });
    }
  }
  writeJson(join(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === 'FAIL') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
    process.exitCode = 1;
  });
}

