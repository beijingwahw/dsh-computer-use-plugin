#!/usr/bin/env node
// Real two-frame VLM A/B for FoveaFocus depth refinement without local anchors.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import { groundElements } from '../dist/vlm/grounding.js';
import { planFoveaFocus } from '../dist/vlm/foveaFocus.js';
import { runGroundingSpine } from '../dist/vlm/groundingSpine.js';
import { estimateVlmTokens } from '../dist/vlm/codec.js';
import {
  FOVEA_FOCUS_ARMS,
  compareActiveRoiArms,
  judgeActiveRoiComparisons,
  summarizeActiveRoiArm,
  summarizeActiveRoiPlan,
  summarizeFoveaFocusReport,
} from './activeRoiBenchmarkCore.mjs';
import {
  assessFoveaDynamicDepthEvidence,
  foveaDynamicDepthEvidenceDigest,
  validateFoveaDynamicDepthRows,
} from './foveaDynamicDepthBenchmarkCore.mjs';
import { scoreBenchmarkTarget } from './semanticFoveaBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/fovea-focus-dynamic-depth-real-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const WIDTH = 1000;
const HEIGHT = 700;
const CASE_DELTAS = Object.freeze([0, 10, 20]);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

export function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT_DIR, outDirExplicit: false, runs: 3, model: DEFAULT_MODEL, timeoutMs: 60_000, replayOnly: false, offlineOnly: false, conservativeActiveMerge: false, replayFrom: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++i]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else if (arg === '--conservative-active-merge') out.conservativeActiveMerge = true;
    else if (arg === '--replay-from') out.replayFrom = resolve(argv[++i]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (out.replayFrom && !out.replayOnly) throw new Error('--replay-from requires --replay-only');
  if (!out.outDirExplicit && out.conservativeActiveMerge) {
    out.outDir = resolve(ROOT, 'bench/evidence/fovea-focus-dynamic-depth-conservative-real-ab');
  }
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
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  return url;
}

export async function framePng(targetX, withOccluded) {
  const items = [{ x: targetX, y: 370, label: 'TARGET' }];
  if (withOccluded) items.push({ x: 720, y: 370, label: 'OCCLUDED' });
  const svg = `<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f8fafc"/>${items.map(item => `<text x="${item.x}" y="${item.y}" text-anchor="middle" font-family="Segoe UI" font-size="28" font-weight="700" fill="#111827">${item.label}</text>`).join('')}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function loadCases(outDir) {
  await mkdir(resolve(outDir, 'fixtures'), { recursive: true });
  const cases = [];
  for (const delta of CASE_DELTAS) {
    const id = `dynamic-delta-${delta}`;
    const priorImage = await framePng(500, true);
    const currentImage = await framePng(500 + delta, false);
    const target = { id: 'target', label: 'TARGET', bbox: { x0: 470 + delta, y0: 350, x1: 530 + delta, y1: 390 } };
    await writeFile(resolve(outDir, 'fixtures', `${id}-prior.png`), priorImage);
    await writeFile(resolve(outDir, 'fixtures', `${id}-current.png`), currentImage);
    await writeJson(resolve(outDir, 'fixtures', `${id}-ground-truth.json`), target);
    cases.push({
      id, family: 'synthetic-dynamic', delta, priorImage, currentImage, target,
      priorFrameSha256: sha256(priorImage), currentFrameSha256: sha256(currentImage),
      groundTruthSha256: sha256(Buffer.from(JSON.stringify(target))),
    });
  }
  return cases;
}

export async function captureImageStableIdentity(image) {
  const [{ data }, average] = await Promise.all([
    sharp(image).resize(16, 16, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true }),
    sharp(image).resize(1, 1, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
  ]);
  const values = [...data].sort((a, b) => a - b);
  const median = (values[127] + values[128]) / 2;
  let bits = '';
  for (const value of data) bits += value > median ? '1' : '0';
  return {
    dhash: parseInt(bits, 2).toString(16).padStart(4, '0'),
    color: [0, 1, 2].map(channel => Math.min(15, Math.floor(average.data[channel] * 16 / 256))),
  };
}

export async function captureRequest(req) {
  const base64 = req?.images?.[0]?.base64;
  if (typeof base64 !== 'string' || base64 === '') throw new Error('VLM request has no image');
  const image = Buffer.from(base64, 'base64');
  const meta = await sharp(image).metadata();
  if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error('VLM request image dimensions unavailable');
  const imageSha256 = sha256(image);
  const imageStable = await captureImageStableIdentity(image);
  const promptSha256 = sha256(Buffer.from(String(req?.prompt ?? '')));
  const systemSha256 = sha256(Buffer.from(String(req?.system ?? '')));
  const temperature = Number.isFinite(req?.temperature) ? req.temperature : null;
  const maxTokens = Number.isInteger(req?.maxTokens) ? req.maxTokens : null;
  const jsonMode = req?.jsonMode === true;
  const imageCount = Array.isArray(req?.images) ? req.images.length : 0;
  const mimes = Array.isArray(req?.images) ? req.images.map(item => String(item?.mime ?? 'image/jpeg')) : [];
  const requestSha256 = sha256(Buffer.from(JSON.stringify({
    imageSha256,
    promptSha256,
    systemSha256,
    temperature,
    maxTokens,
    jsonMode,
    imageCount,
    mimes,
  })));
  // Real-screen text rasterization can differ by a few anti-aliased pixels while
  // the perceived frame is unchanged. Keep byte identity for evidence and add a
  // deterministic perceptual identity for replay drift checks.
  const requestStableSha256 = sha256(Buffer.from(JSON.stringify({
    imageDhash: imageStable.dhash,
    imageColor: imageStable.color,
    promptSha256,
    systemSha256,
    temperature,
    maxTokens,
    jsonMode,
    imageCount,
    mimes,
    width: meta.width,
    height: meta.height,
  })));
  return {
    width: meta.width,
    height: meta.height,
    tokens: estimateVlmTokens(meta.width, meta.height),
    imageSha256,
    imageDhash: imageStable.dhash,
    imageColor: imageStable.color,
    promptSha256,
    requestSha256,
    requestStableSha256,
  };
}

export function makeClient({ realClient, mode, replyMap, run, cache, seenRequests, recordings, onNetwork, timeoutMs }) {
  return {
    configured: true,
    chatJson: async req => {
      const request = await captureRequest(req);
      const replyKey = `${run}\u0000${request.requestSha256}`;
      const cacheHit = mode === 'real' ? cache.has(request.requestSha256) : seenRequests.has(request.requestSha256);
      if (mode === 'replay') {
        if (!replyMap.has(replyKey)) throw new Error(`saved reply missing for request ${replyKey}`);
        const reply = replyMap.get(replyKey);
        seenRequests.add(request.requestSha256);
        recordings.push({ request: { ...request, cacheHit }, reply });
        return { ok: true, value: reply, raw: JSON.stringify(reply) };
      }
      if (cacheHit) {
        const reply = cache.get(request.requestSha256);
        recordings.push({ request: { ...request, cacheHit: true }, reply });
        return { ok: true, value: reply, raw: JSON.stringify(reply) };
      }
      const reply = await realClient.chatJson({ ...req, timeoutMs, maxRetries: 0 });
      onNetwork();
      recordings.push({ request: { ...request, cacheHit: false }, reply: reply.value ?? null, error: reply.error ?? null });
      if (reply.ok) cache.set(request.requestSha256, reply.value ?? null);
      return reply;
    },
  };
}

export function priorMetadata(item, selection, priorRequest) {
  return {
    sourceKind: 'vlm-frame-1',
    groundTruthUsedForPrior: false,
    priorFrameSha256: item.priorFrameSha256,
    currentFrameSha256: item.currentFrameSha256,
    priorRequestSha256: priorRequest.requestSha256,
    priorRequestCacheHit: priorRequest.cacheHit,
    targetDeltaPx: item.delta,
    state: { plan: selection.plan },
    report: selection.report,
  };
}

export async function runArm({ item, run, arm, prior, realClient, mode, replyMap, cache, seenRequests, recordings, onNetwork, timeoutMs, conservativeActiveMerge = false }) {
  const startedAt = Date.now();
  const armRecordings = [];
  const client = makeClient({
    realClient,
    mode,
    replyMap,
    run,
    cache,
    seenRequests,
    recordings: armRecordings,
    onNetwork,
    timeoutMs,
  });
  const result = await runGroundingSpine({
    image: item.currentImage,
    width: WIDTH,
    height: HEIGHT,
    question: 'Find every visible text label TARGET or OCCLUDED and return its bounding box.',
    candidateLabels: ['TARGET', 'OCCLUDED'],
    foveaCenter: { x: prior.state.plan.center.x / WIDTH, y: prior.state.plan.center.y / HEIGHT },
    ...(arm === 'fovea' ? { foveaState: prior.state } : {}),
    client,
    verifyGate: false,
    declareSize: false,
    activePerception: arm !== 'single',
    activeRoiPlanner: arm === 'planned' || arm === 'fovea',
    foveaFocus: arm === 'fovea',
    conservativeActiveMerge: arm !== 'single' && conservativeActiveMerge,
    maxPasses: arm === 'single' ? 1 : 3,
  });
  recordings.push(...armRecordings.map(record => ({ ...record, caseId: item.id, run, stage: 'arm', arm })));
  return {
    ok: result.ok,
    passCount: result.passes.length,
    requests: armRecordings.map(record => record.request),
    cacheHits: armRecordings.filter(record => record.request.cacheHit).length,
    passes: result.passes.map(pass => ({
      index: pass.index,
      reason: pass.reason,
      roi: pass.roi,
      ok: pass.result.ok,
      strategy: pass.result.strategy,
      elementCount: pass.result.elements.length,
      result: { ok: pass.result.ok },
      ...(pass.plan ? { plan: summarizeActiveRoiPlan(pass.plan) } : {}),
      ...(pass.fovea ? { fovea: summarizeFoveaFocusReport(pass.fovea) } : {}),
    })),
    unresolvedLabels: result.unresolvedLabels,
    latencyMs: result.latencyMs,
    rawScore: { ...scoreBenchmarkTarget(item.target, result.rawElements), ok: result.ok },
    score: { ...scoreBenchmarkTarget(item.target, result.elements), ok: result.ok },
    rawElements: result.rawElements,
    elements: result.elements,
    ...(result.foveaFocus ? { foveaFocus: result.foveaFocus } : {}),
    ...(result.activeMerge ? { activeMerge: result.activeMerge } : {}),
    error: result.error ?? null,
    elapsedMs: Date.now() - startedAt,
  };
}

export async function loadReplay(outDir, replayFromDir = outDir) {
  const savedRaw = JSON.parse(await readFile(resolve(replayFromDir, 'raw-replies.json'), 'utf8'));
  const savedRuns = JSON.parse(await readFile(resolve(replayFromDir, 'runs.json'), 'utf8'));
  if (!Array.isArray(savedRaw?.recordings)) throw new Error('dynamic replay has no recordings array');
  const replyMap = new Map();
  for (const record of savedRaw.recordings) {
    const requestSha256 = record?.request?.requestSha256;
    if (!Number.isInteger(record?.run) || record.run < 1
        || typeof requestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(requestSha256)) {
      throw new Error('dynamic replay request identity is invalid');
    }
    const key = `${record.run}\u0000${requestSha256}`;
    if (replyMap.has(key) && JSON.stringify(replyMap.get(key)) !== JSON.stringify(record.reply)) {
      throw new Error(`dynamic replay has conflicting replies for ${key}`);
    }
    replyMap.set(key, record.reply);
  }
  return { replyMap, savedRuns, model: savedRaw.model, sourceDir: replayFromDir };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cases = await loadCases(opts.outDir);
  await writeJson(resolve(opts.outDir, 'fixture-manifest.json'), cases.map(item => ({
    caseId: item.id,
    family: item.family,
    targetDeltaPx: item.delta,
    priorFrameSha256: item.priorFrameSha256,
    currentFrameSha256: item.currentFrameSha256,
    groundTruthSha256: item.groundTruthSha256,
    localEvidenceMode: 'none',
    priorSourceKind: 'vlm-frame-1',
    groundTruthUsedForPrior: false,
    maxPasses: 3,
  })));
  if (opts.offlineOnly) {
    const report = {
      status: 'PASS', model: null, replayOnly: false, offlineOnly: true, requestCount: 0,
      runs: opts.runs, cases: cases.length, arms: [...FOVEA_FOCUS_ARMS], maxPasses: 3,
      localEvidenceMode: 'none', priorSourceKind: 'vlm-frame-1', groundTruthUsedForPrior: false,
      conservativeActiveMerge: opts.conservativeActiveMerge,
      boundaries: { vlmCalled: false, realScreen: false, syntheticDynamicFrames: true, conservativeActiveMerge: opts.conservativeActiveMerge, topLevelGoalComplete: false },
    };
    await writeJson(resolve(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const replay = opts.replayOnly ? await loadReplay(opts.outDir, opts.replayFrom ?? opts.outDir) : null;
  if (replay && replay.model !== opts.model) throw new Error(`dynamic replay model mismatch: ${replay.model} != ${opts.model}`);
  let realClient = null;
  let connection = null;
  let requestCount = 0;
  const blockedRequests = [];
  const meter = [];
  if (!opts.replayOnly) {
    connection = new ConnectionStore().load();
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
      const priorRecordings = [];
      const priorClient = makeClient({
        realClient,
        mode: opts.replayOnly ? 'replay' : 'real',
        replyMap: replay?.replyMap,
        run,
        cache,
        seenRequests,
        recordings: priorRecordings,
        onNetwork,
        timeoutMs: opts.timeoutMs,
      });
      const priorResult = await groundElements(item.priorImage, {
        width: WIDTH,
        height: HEIGHT,
        question: 'Find every visible text label TARGET or OCCLUDED and return its bounding box.',
        candidateLabels: ['TARGET', 'OCCLUDED'],
        client: priorClient,
        verifyGate: false,
        declareSize: false,
      });
      recordings.push(...priorRecordings.map(record => ({ ...record, caseId: item.id, run, stage: 'prior' })));
      const priorRequest = priorRecordings[0]?.request;
      if (!priorResult.ok || !priorRequest) throw new Error(`${item.id}: prior-frame grounding failed`);
      const selection = planFoveaFocus({
        width: WIDTH,
        height: HEIGHT,
        candidateLabels: ['TARGET', 'OCCLUDED'],
        elements: priorResult.elements,
        maxDepth: 3,
      });
      if (!selection) throw new Error(`${item.id}: prior-frame FoveaFocus state is unavailable`);
      const prior = priorMetadata(item, selection, priorRequest);
      const arms = {};
      for (const arm of FOVEA_FOCUS_ARMS) {
        arms[arm] = await runArm({
          item, run, arm, prior, realClient,
          mode: opts.replayOnly ? 'replay' : 'real',
          replyMap: replay?.replyMap,
          cache,
          seenRequests,
          recordings,
          onNetwork,
          timeoutMs: opts.timeoutMs,
          conservativeActiveMerge: opts.conservativeActiveMerge,
        });
      }
      rows.push({ caseId: item.id, family: item.family, run, localEvidenceMode: 'none', prior, arms });
    }
  }

  validateFoveaDynamicDepthRows(rows, FOVEA_FOCUS_ARMS);
  const digest = foveaDynamicDepthEvidenceDigest(rows, FOVEA_FOCUS_ARMS);
  const summaries = Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, summarizeActiveRoiArm(rows, arm)]));
  const comparisons = {
    singleVsFovea: compareActiveRoiArms(summaries.single, summaries.fovea),
    activeVsFovea: compareActiveRoiArms(summaries.active, summaries.fovea),
    plannedVsFovea: compareActiveRoiArms(summaries.planned, summaries.fovea),
  };
  const rawRows = rows.map(row => ({
    ...row,
    arms: Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, { ...row.arms[arm], score: row.arms[arm].rawScore }])),
  }));
  const rawSummaries = Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, summarizeActiveRoiArm(rawRows, arm)]));
  const rawComparisons = {
    singleVsFovea: compareActiveRoiArms(rawSummaries.single, rawSummaries.fovea),
    activeVsFovea: compareActiveRoiArms(rawSummaries.active, rawSummaries.fovea),
    plannedVsFovea: compareActiveRoiArms(rawSummaries.planned, rawSummaries.fovea),
  };
  const assessment = assessFoveaDynamicDepthEvidence({
    summaries,
    comparisons: [...Object.values(comparisons), ...Object.values(rawComparisons)],
    rows,
  });
  const replayMatches = opts.replayOnly
    ? opts.replayFrom ? true : digest === replay.savedRuns?.evidenceDigest
    : null;
  const status = replayMatches === false || assessment.status === 'FAIL' ? 'FAIL' : assessment.status;
  const logicalRequests = recordings.length;
  const uncachedRequests = recordings.filter(record => record.request.cacheHit === false).length;
  const cacheHits = logicalRequests - uncachedRequests;
  let baselineComparison = null;
  if (opts.replayFrom) {
    const baselineSummary = JSON.parse(await readFile(resolve(opts.replayFrom, 'summary.json'), 'utf8'));
    const baselineFovea = baselineSummary?.summaries?.fovea ?? null;
    baselineComparison = {
      sourceEvidenceDigest: baselineSummary?.evidenceDigest ?? null,
      sourceStatus: baselineSummary?.status ?? null,
      baselineFovea,
      conservativeFovea: summaries.fovea,
      delta: {
        hitRate: Number.isFinite(baselineFovea?.hitRate) && Number.isFinite(summaries.fovea.hitRate)
          ? summaries.fovea.hitRate - baselineFovea.hitRate : null,
        meanTargetIou: Number.isFinite(baselineFovea?.meanTargetIou) && Number.isFinite(summaries.fovea.meanTargetIou)
          ? summaries.fovea.meanTargetIou - baselineFovea.meanTargetIou : null,
        meanCenterErrorPx: Number.isFinite(baselineFovea?.meanCenterErrorPx) && Number.isFinite(summaries.fovea.meanCenterErrorPx)
          ? summaries.fovea.meanCenterErrorPx - baselineFovea.meanCenterErrorPx : null,
      },
    };
  }
  const report = {
    status,
    model: opts.model,
    replayOnly: opts.replayOnly,
    conservativeActiveMerge: opts.conservativeActiveMerge,
    replaySource: opts.replayFrom ? { dir: opts.replayFrom, evidenceDigest: replay.savedRuns?.evidenceDigest ?? null } : null,
    baselineComparison,
    requestCount: opts.replayOnly ? 0 : requestCount,
    blockedRequests,
    totalUsage: meter.reduce((acc, record) => ({
      promptTokens: acc.promptTokens + (Number(record?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(record?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 }),
    runs: opts.runs,
    cases: cases.length,
    observationsPerArm: rows.length,
    arms: [...FOVEA_FOCUS_ARMS],
    maxPasses: 3,
    localEvidenceMode: 'none',
    priorSourceKind: 'vlm-frame-1',
    groundTruthUsedForPrior: false,
    foveaDepthObserved: summaries.fovea.foveaMaxDepth >= 2 && summaries.fovea.foveaRefinements >= 1,
    averageRequestsPerObservation: Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, summaries[arm].averageRequests])),
    averagePassesPerObservation: Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, summaries[arm].averagePasses])),
    averageEstimatedTokensPerObservation: Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, summaries[arm].averageEstimatedTokens])),
    requestReuse: { enabled: true, scope: 'per-run', logicalRequests, uncachedRequests, cacheHits, accountingValid: logicalRequests === uncachedRequests + cacheHits },
    allRequestsOk: rows.every(row => FOVEA_FOCUS_ARMS.every(arm => row.arms[arm].ok)),
    replayMatches,
    evidenceDigest: digest,
    assessment,
    summaries,
    rawSummaries,
    comparisons,
    rawComparisons,
    boundaries: {
      realVlm: !opts.replayOnly && !opts.offlineOnly,
      syntheticDynamicFrames: true,
      realScreen: false,
      desktopHostModelE2E: false,
      localEvidenceInjected: false,
      groundTruthUsedForPrior: false,
      conservativeActiveMerge: opts.conservativeActiveMerge,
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
    conservativeActiveMerge: opts.conservativeActiveMerge,
    ...(opts.replayFrom ? { replaySourceEvidenceDigest: replay.savedRuns?.evidenceDigest ?? null } : {}),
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
