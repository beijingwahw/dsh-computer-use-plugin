#!/usr/bin/env node
// PG-5 real VLM grounding A/B on accepted Edge/Notepad window crops.
// Compares geometric and semantic fovea at equal actual request token budgets.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import { groundElements, resetVerifyGateBudget, _resetGroundingCache_forTest } from '../dist/vlm/grounding.js';
import { encodeForVlmMeta, estimateVlmTokens, gazeRouter } from '../dist/vlm/codec.js';
import { semanticFoveaRouter, worldModelAttentionEnvelope } from '../dist/vlm/semanticFovea.js';
import { kernelRegistry } from '../dist/kernel/registry.js';
import {
  SEMANTIC_FOVEA_CASES,
  benchmarkEnvelopeAt,
  benchmarkPairBudgetMatches,
  benchmarkTargetCenter,
  compareBenchmarkArmSummaries,
  scoreBenchmarkTarget,
  summarizeBenchmarkScores,
  validateSemanticFoveaCasePlan,
} from './semanticFoveaBenchmarkCore.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/semantic-fovea-vlm-ab');
const DEFAULT_BLUR_OUT_DIR = resolve(ROOT, 'bench/evidence/semantic-fovea-vlm-ab-blur');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const ARMS = ['geometric', 'semantic'];

function parseArgs(argv) {
  const out = { outDir: null, runs: 3, model: DEFAULT_MODEL, timeoutMs: 60_000, replayOnly: false, offlineOnly: false, foveaMode: 'inset', coordinateSpace: 'original' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') out.outDir = resolve(argv[++i]);
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else if (arg === '--fovea-mode') out.foveaMode = argv[++i];
    else if (arg === '--coordinate-space') out.coordinateSpace = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  if (!['inset', 'blur'].includes(out.foveaMode)) throw new Error('--fovea-mode must be inset or blur');
  if (!['original', 'encoded', 'normalized'].includes(out.coordinateSpace)) throw new Error('--coordinate-space must be original, encoded, or normalized');
  out.model = out.model.trim();
  if (out.coordinateSpace !== 'original') {
    out.outDir ??= resolve(ROOT, `bench/evidence/semantic-fovea-vlm-ab-${out.foveaMode}-${out.coordinateSpace}`);
  } else {
    out.outDir ??= out.foveaMode === 'blur' ? DEFAULT_BLUR_OUT_DIR : DEFAULT_OUT_DIR;
  }
  return out;
}

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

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

function registerKernel(foveaMode) {
  const entries = [
    ['grounding.semanticCache', 0, 0, 1, 'disable replay so every arm performs a real request'],
    ['codec.foveated', 1, 0, 1, 'semantic-fovea A/B explicitly enables foveation'],
    ['codec.foveaMode', foveaMode === 'inset' ? 1 : 0, 0, 1, `use ${foveaMode} mode for both arms`],
    ['codec.foveaSize', 0.5, 0.01, 1, 'fixed fovea window for both arms'],
    ['codec.foveaPeripheryScale', 2, 1.01, 8, 'fixed periphery scale for both arms'],
  ];
  for (const [key, defaultValue, min, max, note] of entries) {
    kernelRegistry.register({ key, organ: 'perception', defaultValue, min, max, note });
    kernelRegistry.set(key, defaultValue);
  }
  _resetGroundingCache_forTest();
}

async function loadCases(outDir) {
  validateSemanticFoveaCasePlan();
  await mkdir(resolve(outDir, 'fixtures'), { recursive: true });
  const loaded = [];
  for (const item of SEMANTIC_FOVEA_CASES) {
    const imagePath = resolve(ROOT, item.image);
    const groundTruthPath = resolve(ROOT, item.groundTruth);
    const png = await readFile(imagePath);
    const targets = JSON.parse(await readFile(groundTruthPath, 'utf8'));
    if (!Array.isArray(targets)) throw new Error(`${item.id}: ground truth must be an array`);
    const matches = targets.filter(target => target?.id === item.targetId);
    if (matches.length !== 1) throw new Error(`${item.id}: expected one target ${item.targetId}, got ${matches.length}`);
    const target = matches[0];
    const meta = await sharp(png).metadata();
    if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error(`${item.id}: image dimensions unavailable`);
    benchmarkTargetCenter(target, meta.width, meta.height);
    await writeFile(resolve(outDir, 'fixtures', `${item.id}.png`), png);
    await writeJson(resolve(outDir, 'fixtures', `${item.id}-ground-truth.json`), target);
    loaded.push({
      ...item,
      png,
      target,
      width: meta.width,
      height: meta.height,
      imageSha256: sha256(png),
      groundTruthSha256: sha256(Buffer.from(JSON.stringify(target))),
    });
  }
  return loaded;
}

function decisionsFor(item) {
  const center = benchmarkTargetCenter(item.target, item.width, item.height);
  const cell = benchmarkEnvelopeAt(center)[0];
  const model = {
    predict(_fromType, actionKey) {
      const match = /^click@([0-3])([0-3])$/.exec(actionKey);
      if (!match) return { top: null };
      const x = (Number(match[1]) + 0.5) / 4;
      const y = (Number(match[2]) + 0.5) / 4;
      return x === cell.x && y === cell.y ? { top: { typeId: 'target', prob: 1 } } : { top: null };
    },
  };
  const envelope = worldModelAttentionEnvelope(model, 'accepted-real-screen');
  const base = gazeRouter([]);
  const semantic = semanticFoveaRouter({
    intent: item.target.label,
    landmarks: [{ description: item.target.label, normalized: center, score: 1 }],
    envelope,
    base,
  });
  if (semantic.route !== 'semantic' || semantic.center.x !== center.x || semantic.center.y !== center.y) {
    throw new Error(`${item.id}: production semantic router did not select the target center`);
  }
  return { geometric: base.center, semantic: semantic.center, semanticScore: semantic.score };
}

async function captureRequest(req) {
  const base64 = req?.images?.[0]?.base64;
  if (typeof base64 !== 'string' || base64 === '') throw new Error('VLM request has no image');
  const image = Buffer.from(base64, 'base64');
  const meta = await sharp(image).metadata();
  if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error('VLM request image dimensions unavailable');
  return {
    width: meta.width,
    height: meta.height,
    tokens: estimateVlmTokens(meta.width, meta.height),
    imageSha256: sha256(image),
    promptSha256: sha256(Buffer.from(String(req?.prompt ?? ''))),
    candidateLabels: Array.isArray(req?.candidateLabels) ? req.candidateLabels.length : null,
  };
}

function replayClient(reply, capture) {
  return {
    configured: true,
    chatJson: async req => {
      capture.request = await captureRequest(req);
      return { ok: true, value: reply, raw: JSON.stringify(reply) };
    },
  };
}

function recordingClient(client, capture) {
  return {
    get configured() { return client.configured; },
    chatJson: async req => {
      capture.request = await captureRequest(req);
      const reply = await client.chatJson({ ...req, timeoutMs: capture.timeoutMs, maxRetries: 0 });
      capture.reply = reply.value ?? null;
      capture.error = reply.error ?? null;
      return reply;
    },
  };
}

async function encodeArm(item, center, foveaMode) {
  const encoded = await encodeForVlmMeta(item.png, {
    foveated: true,
    foveaMode,
    foveaSize: 0.5,
    foveaPeripheryScale: 2,
    foveaCenter: center,
  });
  if (!encoded.ok || !encoded.value) throw new Error(`${item.id}: foveated encoding failed: ${encoded.error ?? 'unknown'}`);
  const value = encoded.value;
  if (!value.foveated || value.foveaMode !== foveaMode) throw new Error(`${item.id}: ${foveaMode} foveation was not actually applied`);
  return {
    width: value.width,
    height: value.height,
    tokens: estimateVlmTokens(value.width, value.height),
    imageSha256: sha256(Buffer.from(value.base64, 'base64')),
    strategy: value.strategy,
    insetRect: value.insetRect ?? null,
    insetExtract: value.insetExtract ?? null,
  };
}

async function runOffline(cases, outDir, foveaMode, coordinateSpace) {
  const rows = [];
  for (const item of cases) {
    const decisions = decisionsFor(item);
    const geometric = await encodeArm(item, decisions.geometric, foveaMode);
    const semantic = await encodeArm(item, decisions.semantic, foveaMode);
    const budgetMatch = benchmarkPairBudgetMatches(geometric, semantic);
    const distinctImages = geometric.imageSha256 !== semantic.imageSha256;
    rows.push({
      caseId: item.id,
      family: item.family,
      targetId: item.targetId,
      width: item.width,
      height: item.height,
      imageSha256: item.imageSha256,
      groundTruthSha256: item.groundTruthSha256,
      decisions,
      geometric,
      semantic,
      budgetMatch,
      distinctImages,
    });
  }
  const report = {
    status: rows.every(row => row.budgetMatch && row.distinctImages) ? 'PASS' : 'FAIL',
    offlineOnly: true,
    foveaMode,
    coordinateSpace,
    requestCount: 0,
    cases: rows.length,
    rows,
    boundaries: {
      realScreen: true,
      acceptedWindowCropsOnly: true,
      desktopBackgroundSent: false,
      vlmCalled: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(outDir, 'offline-check.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'PASS') process.exitCode = 1;
}

async function runArm(item, decision, run, arm, mode, replyMap, realClient, timeoutMs, coordinateSpace) {
  const key = `${item.id}:${run}:${arm}`;
  const savedReply = replyMap.get(key);
  if (mode === 'replay' && savedReply === undefined) throw new Error(`no saved raw reply for ${key}`);
  const capture = { timeoutMs, request: null, reply: savedReply ?? null, error: null };
  const client = mode === 'replay' ? replayClient(savedReply, capture) : recordingClient(realClient, capture);
  resetVerifyGateBudget(`semantic-fovea-${key}`);
  _resetGroundingCache_forTest();
  const result = await groundElements(item.png, {
    client,
    verifyGate: false,
    width: item.width,
    height: item.height,
    question: item.question,
    candidateLabels: [item.target.label],
    foveaCenter: decision,
    coordinateSpace,
  });
  return {
    key,
    ok: result.ok === true,
    degraded: result.degraded === true,
    error: result.error ?? capture.error ?? null,
    strategy: result.strategy ?? null,
    coordinateSpace: result.coordinateSpace ?? null,
    promptCoordinateSpace: result.promptCoordinateSpace ?? null,
    note: result.note ?? null,
    request: capture.request,
    reply: capture.reply,
    elements: result.elements,
    score: { ...scoreBenchmarkTarget(item.target, result.elements), ok: result.ok === true },
  };
}

function evidenceDigest(pairs) {
  const stable = pairs.map(pair => ({
    caseId: pair.caseId,
    run: pair.run,
    budgetMatch: pair.budgetMatch,
    arms: Object.fromEntries(ARMS.map(arm => [arm, {
      ok: pair.arms[arm].ok,
      request: pair.arms[arm].request,
      score: pair.arms[arm].score,
      elements: pair.arms[arm].elements,
    }])),
  }));
  return sha256(Buffer.from(JSON.stringify(stable)));
}

async function loadReplies(outDir, expectedFoveaMode, expectedCoordinateSpace) {
  const saved = JSON.parse(await readFile(resolve(outDir, 'raw-replies.json'), 'utf8'));
  if (!Array.isArray(saved?.runs)) throw new Error('raw-replies.json has no runs array');
  if (saved.foveaMode !== undefined && saved.foveaMode !== expectedFoveaMode) {
    throw new Error(`saved replies use ${saved.foveaMode} fovea mode, not ${expectedFoveaMode}`);
  }
  if (saved.coordinateSpace !== undefined && saved.coordinateSpace !== expectedCoordinateSpace) {
    throw new Error(`saved replies use ${saved.coordinateSpace} coordinate space, not ${expectedCoordinateSpace}`);
  }
  const map = new Map();
  for (const row of saved.runs) {
    if (typeof row?.key !== 'string' || map.has(row.key)) throw new Error('raw reply keys must be nonempty and unique');
    map.set(row.key, row.reply);
  }
  return map;
}

async function writeReplies(outDir, model, foveaMode, coordinateSpace, replyMap) {
  const runs = [...replyMap.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, reply]) => ({ key, reply }));
  await writeJson(resolve(outDir, 'raw-replies.json'), { model, foveaMode, coordinateSpace, runs });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  registerKernel(opts.foveaMode);
  const cases = await loadCases(opts.outDir);
  await writeJson(resolve(opts.outDir, 'fixture-manifest.json'), cases.map(item => ({
    id: item.id,
    family: item.family,
    sourceRun: item.sourceRun,
    targetId: item.targetId,
    width: item.width,
    height: item.height,
    imageSha256: item.imageSha256,
    groundTruthSha256: item.groundTruthSha256,
  })));
  if (opts.offlineOnly) return runOffline(cases, opts.outDir, opts.foveaMode, opts.coordinateSpace);

  let connection = null;
  let client = null;
  let requestCount = 0;
  const blockedRequests = [];
  const meter = [];
  if (!opts.replayOnly) {
    connection = new ConnectionStore().load();
    if (!connection?.apiKey) {
      const report = { status: 'SKIP_NO_CREDENTIAL', reason: 'no saved VLM API key', topLevelGoalComplete: false };
      await writeJson(resolve(opts.outDir, 'probe.json'), report);
      console.log(JSON.stringify(report));
      return;
    }
    const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
    const fetchImpl = async (input, init) => {
      const raw = typeof input === 'string' ? input : input?.url;
      const url = new URL(raw);
      if (url.origin !== endpoint.origin || url.pathname !== CANONICAL_PATH) {
        blockedRequests.push({ origin: url.origin, path: url.pathname });
        throw new Error('blocked non-canonical VLM endpoint');
      }
      requestCount++;
      return fetch(input, init);
    };
    client = new GlmClient({
      apiKey: connection.apiKey,
      baseUrl: endpoint.toString(),
      model: opts.model,
      fetchImpl,
      meter: rec => meter.push(rec),
    });
  }

  const replyMap = opts.replayOnly ? await loadReplies(opts.outDir, opts.foveaMode, opts.coordinateSpace) : new Map();
  const pairs = [];
  for (let run = 1; run <= opts.runs; run++) {
    for (const item of cases) {
      const order = run % 2 === 0 ? ['semantic', 'geometric'] : ARMS;
      const pair = { caseId: item.id, family: item.family, run, arms: {}, budgetMatch: false };
      for (const arm of order) {
        const decision = decisionsFor(item)[arm];
        pair.arms[arm] = await runArm(item, decision, run, arm, opts.replayOnly ? 'replay' : 'real', replyMap, client, opts.timeoutMs, opts.coordinateSpace);
        if (!opts.replayOnly) replyMap.set(`${item.id}:${run}:${arm}`, pair.arms[arm].reply);
      }
      pair.budgetMatch = benchmarkPairBudgetMatches(pair.arms.geometric.request, pair.arms.semantic.request);
      pairs.push(pair);
      if (!opts.replayOnly) await writeReplies(opts.outDir, opts.model, opts.foveaMode, opts.coordinateSpace, replyMap);
    }
  }

  const summaries = Object.fromEntries(ARMS.map(arm => [arm, summarizeBenchmarkScores(
    pairs.map(pair => pair.arms[arm].score),
  )]));
  const comparison = compareBenchmarkArmSummaries(summaries.geometric, summaries.semantic);
  const digest = evidenceDigest(pairs);
  let replayMatches = null;
  if (opts.replayOnly) {
    const original = JSON.parse(await readFile(resolve(opts.outDir, 'runs.json'), 'utf8'));
    replayMatches = original?.evidenceDigest === digest;
  }
  const allPairsBudget = pairs.every(pair => pair.budgetMatch === true);
  const allRequestsOk = pairs.every(pair => ARMS.every(arm => pair.arms[arm].ok === true));
  const noBlockedRequests = blockedRequests.length === 0;
  let status;
  if (!allPairsBudget || !allRequestsOk || !noBlockedRequests || replayMatches === false) status = 'FAIL';
  else if (comparison.quality.verdict === 'improved') status = 'PASS';
  else if (comparison.quality.verdict === 'degraded') status = 'FAIL';
  else status = 'INCONCLUSIVE';
  const report = {
    status,
    model: opts.model,
    foveaMode: opts.foveaMode,
    coordinateSpace: opts.coordinateSpace,
    replayOnly: opts.replayOnly,
    requestCount,
    blockedRequests,
    totalUsage: meter.reduce((acc, rec) => ({
      promptTokens: acc.promptTokens + (Number(rec?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(rec?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 }),
    runs: opts.runs,
    cases: cases.length,
    observationsPerArm: pairs.length,
    allPairsBudget,
    allRequestsOk,
    replayMatches,
    evidenceDigest: digest,
    summaries,
    comparison,
    boundaries: {
      realScreen: true,
      acceptedEdgeAndNotepadWindowCropsOnly: true,
      desktopBackgroundSent: false,
      equalActualRequestTokenBudget: allPairsBudget,
      savedRealVlmReplies: opts.replayOnly,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), { evidenceDigest: digest, pairs });
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (status === 'FAIL') process.exitCode = 1;
}

main().catch(error => {
  console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
  process.exitCode = 1;
});
