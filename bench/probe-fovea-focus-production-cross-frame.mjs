#!/usr/bin/env node
// Real two-frame VLM A/B through the production createPerceive path. The only
// experimental difference is opt-in cross-frame FoveaFocus state.
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import { createPerceive } from '../dist/autonomy/runtime.perceive.js';
import { kernelRegistry } from '../dist/kernel/registry.js';
import {
  loadCases,
  loadReplay,
  makeClient,
} from './probe-fovea-focus-dynamic-depth.mjs';
import { scoreBenchmarkTarget } from './semanticFoveaBenchmarkCore.mjs';
import {
  PRODUCTION_CROSS_FRAME_ARMS,
  PRODUCTION_CROSS_FRAME_MAX_REQUESTS,
  assessProductionCrossFrameEvidence,
  compareProductionCrossFrameArms,
  productionCrossFrameEvidenceDigest,
  summarizeProductionCrossFrameArm,
  validateProductionCrossFrameRows,
} from './foveaProductionCrossFrameBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/fovea-focus-production-cross-frame-no-local-real-ab');
const LOCAL_EVIDENCE_OUT_DIR = resolve(ROOT, 'bench/evidence/fovea-focus-production-cross-frame-local-evidence-real-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const WIDTH = 1000;
const HEIGHT = 700;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

const KERNEL_KEYS = Object.freeze([
  'grounding.activePerception',
  'grounding.activeMaxPasses',
  'grounding.activeRoiPlanner',
  'grounding.foveaFocus',
  'grounding.foveaFocusCrossFrame',
  'grounding.conservativeActiveMerge',
  'grounding.candidateScoped',
  'grounding.candidateAliasDuplicateConsolidation',
  'grounding.localRefinementSufficiency',
  'grounding.ocrAnchorRefinement',
  'grounding.verifyZoom',
]);

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT_DIR,
    outDirExplicit: false,
    runs: 3,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    replayOnly: false,
    offlineOnly: false,
    localEvidence: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++i]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else if (arg === '--local-evidence') out.localEvidence = true;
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
  if (typeof secret === 'string' && secret !== '') text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 500);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  return url;
}

export function makeProductionClient({ sceneLabel = 'synthetic dynamic fixture', ...options }) {
  const grounding = makeClient(options);
  return {
    configured: true,
    chat: async () => ({
      ok: true,
      text: JSON.stringify({
        sceneLabel,
        appGuess: 'desktop app',
        pageState: 'ready',
        affordances: [],
        confidence: 0.9,
      }),
    }),
    chatJson: grounding.chatJson,
  };
}

function configureKernel(arm, localEvidenceMode = 'none') {
  const previous = Object.fromEntries(KERNEL_KEYS.map(key => [key, kernelRegistry.getOrDefault(key, 0)]));
  const values = {
    'grounding.activePerception': arm === 'single' ? 0 : 1,
    'grounding.activeMaxPasses': arm === 'single' ? 1 : 3,
    'grounding.activeRoiPlanner': arm === 'fovea' || arm === 'fovea-cross-frame' ? 1 : 0,
    'grounding.foveaFocus': arm === 'fovea' || arm === 'fovea-cross-frame' ? 1 : 0,
    'grounding.foveaFocusCrossFrame': arm === 'fovea-cross-frame' ? 1 : 0,
    'grounding.conservativeActiveMerge': arm === 'single' ? 0 : 1,
    'grounding.candidateScoped': 0,
    'grounding.candidateAliasDuplicateConsolidation': 0,
    'grounding.localRefinementSufficiency': 0,
    'grounding.ocrAnchorRefinement': localEvidenceMode === 'ocr' ? 1 : 0,
    'grounding.verifyZoom': 0,
  };
  for (const key of KERNEL_KEYS) {
    kernelRegistry.register({ key, organ: 'perception', defaultValue: 0, min: 0, max: key.endsWith('MaxPasses') ? 3 : 1, note: 'production cross-frame probe' });
    kernelRegistry.set(key, values[key]);
  }
  return previous;
}

function restoreKernel(values) {
  for (const key of KERNEL_KEYS) kernelRegistry.set(key, values[key]);
}

export function candidatePayload() {
  return [
    { label: 'TARGET', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 0.98, role: '', source: 'uia' },
    { label: 'OCCLUDED', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 0.98, role: '', source: 'uia' },
  ];
}

export function structuredUiaPayload() {
  return [
    { label: 'TARGET', bbox: { x0: 470, y0: 350, x1: 530, y1: 390 }, confidence: 0.98, role: '', source: 'uia' },
    { label: 'OCCLUDED', bbox: { x0: 690, y0: 350, x1: 750, y1: 390 }, confidence: 0.98, role: '', source: 'uia' },
  ];
}

function frameRecord(recordings, snapshot, score, visibleScore, ok = true) {
  return {
    ok,
    dhash: snapshot?.dhash ?? null,
    notes: [...(snapshot?.notes ?? [])],
    elements: snapshot?.elements ?? [],
    score: { ...score, ok },
    ...(visibleScore ? { visibleScore: { ...visibleScore, ok } } : {}),
    requests: recordings.map(record => record.request),
  };
}

export async function runProductionArm({ item, run, arm, realClient, mode, replyMap, cache, seenRequests, recordings, onNetwork, timeoutMs, localEvidenceMode = 'none', readWords }) {
  if (!PRODUCTION_CROSS_FRAME_ARMS.includes(arm)) throw new Error(`unknown production cross-frame arm: ${String(arm)}`);
  if (!['none', 'uia', 'ocr'].includes(localEvidenceMode)) throw new Error(`unsupported local evidence mode: ${String(localEvidenceMode)}`);
  if (localEvidenceMode === 'ocr' && typeof readWords !== 'function') throw new Error('OCR local evidence mode requires a readWords port');
  const previousKernel = configureKernel(arm, localEvidenceMode);
  const armRecordings = [];
  try {
    const client = makeProductionClient({
      realClient,
      mode,
      replyMap,
      run,
      cache,
      seenRequests,
      recordings: armRecordings,
      onNetwork,
      timeoutMs,
      ...(typeof item.sceneLabel === 'string' ? { sceneLabel: item.sceneLabel } : {}),
    });
    const frames = [item.priorImage, item.currentImage];
    const width = Number.isInteger(item.width) && item.width > 0 ? item.width : WIDTH;
    const height = Number.isInteger(item.height) && item.height > 0 ? item.height : HEIGHT;
    const payload = localEvidenceMode === 'uia'
      ? (typeof item.uiaPayload === 'function' ? item.uiaPayload() : structuredUiaPayload())
      : candidatePayload();
    let frameIndex = 0;
    let now = 1_000;
    const perceive = createPerceive({
      capture: async () => frames[Math.min(frameIndex++, frames.length - 1)],
      imageSize: async () => ({ width, height }),
      dhashOf: async buffer => sha256(buffer).slice(0, 16),
      readWords: readWords ?? (async () => []),
      client,
      uiaElements: async () => payload,
      now: () => now++,
    });
    const firstSnapshot = await perceive();
    const firstRecordings = armRecordings.splice(0);
    const secondSnapshot = await perceive();
    const secondRecordings = armRecordings.splice(0);
    recordings.push(...firstRecordings.map(record => ({ ...record, caseId: item.id, run, stage: 'production-frame-1', arm, frame: 1 })));
    recordings.push(...secondRecordings.map(record => ({ ...record, caseId: item.id, run, stage: 'production-frame-2', arm, frame: 2 })));
    const priorTarget = item.priorTarget ?? { id: 'target', label: 'TARGET', bbox: { x0: 470, y0: 350, x1: 530, y1: 390 } };
    return {
      ok: true,
      localEvidenceMode,
      localEvidenceInjected: localEvidenceMode !== 'none',
      firstFrame: frameRecord(
        firstRecordings,
        firstSnapshot,
        scoreBenchmarkTarget(priorTarget, firstSnapshot.elements),
        item.priorVisibleTarget ? scoreBenchmarkTarget(item.priorVisibleTarget, firstSnapshot.elements) : undefined,
      ),
      secondFrame: frameRecord(
        secondRecordings,
        secondSnapshot,
        scoreBenchmarkTarget(item.target, secondSnapshot.elements),
        item.visibleTarget ? scoreBenchmarkTarget(item.visibleTarget, secondSnapshot.elements) : undefined,
      ),
    };
  } finally {
    restoreKernel(previousKernel);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.localEvidence && !opts.outDirExplicit) opts.outDir = LOCAL_EVIDENCE_OUT_DIR;
  const localEvidenceMode = opts.localEvidence ? 'uia' : 'none';
  const localEvidenceInjected = opts.localEvidence;
  const cases = await loadCases(opts.outDir);
  await writeJson(resolve(opts.outDir, 'fixture-manifest.json'), cases.map(item => ({
    caseId: item.id,
    family: item.family,
    targetDeltaPx: item.delta,
    priorFrameSha256: item.priorFrameSha256,
    currentFrameSha256: item.currentFrameSha256,
    groundTruthSha256: item.groundTruthSha256,
    productionPath: true,
    priorSourceKind: 'production-perceive-frame-1',
    groundTruthUsedForPrior: false,
    sceneSemanticsScripted: true,
    localEvidenceMode,
    localEvidenceInjected,
    maxPasses: 3,
  })));
  if (opts.offlineOnly) {
    const report = {
      status: 'PASS',
      model: null,
      replayOnly: false,
      offlineOnly: true,
      productionPath: true,
      requestCount: 0,
      runs: opts.runs,
      cases: cases.length,
      arms: [...PRODUCTION_CROSS_FRAME_ARMS],
      maxPasses: 3,
      priorSourceKind: 'production-perceive-frame-1',
      groundTruthUsedForPrior: false,
      sceneSemanticsScripted: true,
      localEvidenceMode,
      localEvidenceInjected,
      boundaries: {
        vlmCalled: false,
        realScreen: false,
        syntheticDynamicFrames: true,
        productionPerceivePath: true,
        sceneSemanticsScripted: true,
        localEvidenceInjected,
        topLevelGoalComplete: false,
      },
    };
    await writeJson(resolve(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const replay = opts.replayOnly ? await loadReplay(opts.outDir) : null;
  if (replay && replay.model !== opts.model) throw new Error(`production cross-frame replay model mismatch: ${replay.model} != ${opts.model}`);
  let realClient = null;
  let requestCount = 0;
  const blockedRequests = [];
  const meter = [];
  if (!opts.replayOnly) {
    const connection = new ConnectionStore().load();
    if (!connection?.apiKey) throw new Error('no saved VLM API key');
    const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
      const url = new URL(raw);
      if (url.origin !== CANONICAL_ORIGIN || url.pathname !== CANONICAL_PATH) {
        blockedRequests.push(`${url.origin}${url.pathname}`);
        throw new Error(`probe forbids non-canonical fetch: ${raw}`);
      }
      return originalFetch(input, init);
    };
    realClient = new GlmClient({
      apiKey: connection.apiKey,
      baseUrl: endpoint.toString(),
      model: opts.model,
      fetchImpl: globalThis.fetch,
      meter: record => meter.push(record),
    });
  }

  const rows = [];
  const recordings = [];
  const onNetwork = () => { requestCount++; };
  for (let run = 1; run <= opts.runs; run++) {
    const cache = new Map();
    const seenRequests = new Set();
    for (const item of cases) {
      const arms = {};
      for (const arm of PRODUCTION_CROSS_FRAME_ARMS) {
        arms[arm] = await runProductionArm({
          item,
          run,
          arm,
          realClient,
          mode: opts.replayOnly ? 'replay' : 'real',
          replyMap: replay?.replyMap,
          cache,
          seenRequests,
          recordings,
          onNetwork,
          timeoutMs: opts.timeoutMs,
          localEvidenceMode,
        });
      }
      rows.push({
        caseId: item.id,
        family: item.family,
        run,
        targetDeltaPx: item.delta,
        priorFrameSha256: item.priorFrameSha256,
        currentFrameSha256: item.currentFrameSha256,
        groundTruthSha256: item.groundTruthSha256,
        localEvidenceMode,
        arms,
      });
    }
  }

  validateProductionCrossFrameRows(rows, PRODUCTION_CROSS_FRAME_ARMS);
  const digest = productionCrossFrameEvidenceDigest(rows, PRODUCTION_CROSS_FRAME_ARMS);
  const summaries = Object.fromEntries(PRODUCTION_CROSS_FRAME_ARMS.map(arm => [arm, summarizeProductionCrossFrameArm(rows, arm)]));
  const comparisons = {
    singleVsCrossFrame: compareProductionCrossFrameArms(summaries.single, summaries['fovea-cross-frame']),
    activeVsCrossFrame: compareProductionCrossFrameArms(summaries.active, summaries['fovea-cross-frame']),
    foveaVsCrossFrame: compareProductionCrossFrameArms(summaries.fovea, summaries['fovea-cross-frame']),
  };
  const assessment = assessProductionCrossFrameEvidence({ summaries, comparisons: Object.values(comparisons), rows });
  const replayMatches = opts.replayOnly ? digest === replay.savedRuns?.evidenceDigest : null;
  const status = replayMatches === false || assessment.status === 'FAIL' ? 'FAIL' : assessment.status;
  const logicalRequests = recordings.length;
  const uncachedRequests = recordings.filter(record => record.request.cacheHit === false).length;
  const cacheHits = logicalRequests - uncachedRequests;
  const report = {
    status,
    model: opts.model,
    replayOnly: opts.replayOnly,
    productionPath: true,
    requestCount: opts.replayOnly ? 0 : requestCount,
    blockedRequests,
    totalUsage: meter.reduce((acc, record) => ({
      promptTokens: acc.promptTokens + (Number(record?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(record?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 }),
    runs: opts.runs,
    cases: cases.length,
    observationsPerArm: rows.length,
    arms: [...PRODUCTION_CROSS_FRAME_ARMS],
    maxPasses: 3,
    priorSourceKind: 'production-perceive-frame-1',
    groundTruthUsedForPrior: false,
    sceneSemanticsScripted: true,
    localEvidenceMode,
    localEvidenceInjected,
    requestReuse: {
      enabled: true,
      scope: 'per-run',
      logicalRequests,
      uncachedRequests,
      cacheHits,
      accountingValid: logicalRequests === uncachedRequests + cacheHits,
    },
    allRequestsOk: rows.every(row => PRODUCTION_CROSS_FRAME_ARMS.every(arm => row.arms[arm].ok)),
    replayMatches,
    evidenceDigest: digest,
    assessment,
    summaries,
    comparisons,
    boundaries: {
      realVlm: !opts.replayOnly && !opts.offlineOnly,
      syntheticDynamicFrames: true,
      realScreen: false,
      desktopHostModelE2E: false,
      productionPerceivePath: true,
      sceneSemanticsScripted: true,
      localEvidenceInjected,
      groundTruthUsedForPrior: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), {
    evidenceDigest: digest,
    model: opts.model,
    runs: opts.runs,
    productionPath: true,
    localEvidenceMode,
    localEvidenceInjected,
    requestReuse: report.requestReuse,
    rows,
  });
  if (!opts.replayOnly) await writeJson(resolve(opts.outDir, 'raw-replies.json'), { model: opts.model, recordings });
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (status === 'FAIL') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
    process.exitCode = 1;
  });
}
