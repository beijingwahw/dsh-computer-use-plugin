#!/usr/bin/env node
// Deterministic FoveaFocus depth-refinement A/B with digest-bound zero-network replay.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { runGroundingSpine } from '../dist/vlm/groundingSpine.js';
import { estimateVlmTokens } from '../dist/vlm/codec.js';
import { scoreBenchmarkTarget } from './semanticFoveaBenchmarkCore.mjs';
import {
  FOVEA_FOCUS_ARMS,
  compareActiveRoiArms,
  summarizeActiveRoiArm,
  summarizeActiveRoiPlan,
  summarizeFoveaFocusReport,
} from './activeRoiBenchmarkCore.mjs';
import {
  FOVEA_DEPTH_MAX_PASSES,
  assessFoveaDepthEvidence,
  foveaDepthEvidenceDigest,
  validateFoveaDepthRows,
} from './foveaDepthBenchmarkCore.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/fovea-focus-depth-ab');
const CASE_ID = 'fovea-depth-consistency';
const MODEL = 'scripted-fovea-depth-v1';
const TARGET = Object.freeze({ id: 'depth-target', label: 'Target', bbox: Object.freeze({ x0: 390, y0: 290, x1: 410, y1: 310 }) });

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT_DIR, outDirExplicit: false, runs: 3, replayOnly: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++index]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++index]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  return out;
}

async function makeFixture() {
  const width = 800;
  const height = 600;
  const image = await sharp({ create: { width, height, channels: 3, background: '#303030' } }).png().toBuffer();
  return { width, height, image, imageSha256: sha256(image), target: TARGET };
}

function element(label, bbox, confidence) {
  return {
    id: label,
    label,
    role: 'button',
    bbox,
    center: { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 },
    confidence,
    source: 'vlm',
  };
}

function cluster(cx, cy, confidence) {
  return Array.from({ length: 40 }, (_, index) => element('Target', {
    x0: cx - 5 + (index % 10),
    y0: cy - 5 + Math.floor(index / 10),
    x1: cx - 1 + (index % 10),
    y1: cy + 1 + Math.floor(index / 10),
  }, confidence));
}

function clampBox(box, width, height) {
  const x0 = Math.max(0, Math.min(width - 1, Math.floor(box.x0)));
  const y0 = Math.max(0, Math.min(height - 1, Math.floor(box.y0)));
  const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil(box.x1)));
  const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil(box.y1)));
  return { x0, y0, x1, y1 };
}

async function captureRequest(req) {
  const base64 = req?.images?.[0]?.base64;
  if (typeof base64 !== 'string' || base64 === '') throw new Error('scripted VLM request has no image');
  const image = Buffer.from(base64, 'base64');
  const meta = await sharp(image).metadata();
  if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error('scripted VLM image dimensions unavailable');
  const imageSha256 = sha256(image);
  const promptSha256 = sha256(Buffer.from(String(req?.prompt ?? '')));
  const requestSha256 = sha256(Buffer.from(JSON.stringify({
    imageSha256,
    promptSha256,
    systemSha256: sha256(Buffer.from(String(req?.system ?? ''))),
    temperature: Number.isFinite(req?.temperature) ? req.temperature : null,
    maxTokens: Number.isInteger(req?.maxTokens) ? req.maxTokens : null,
    jsonMode: req?.jsonMode === true,
    imageCount: Array.isArray(req?.images) ? req.images.length : 0,
    mimes: Array.isArray(req?.images) ? req.images.map(item => String(item?.mime ?? 'image/jpeg')) : [],
  })));
  return {
    width: meta.width,
    height: meta.height,
    tokens: estimateVlmTokens(meta.width, meta.height),
    imageSha256,
    promptSha256,
    requestSha256,
    cacheHit: false,
  };
}

function scriptedReply(request, origin, stage) {
  if (stage === 0) return { elements: cluster(400 - origin.x0, 300 - origin.y0, 0.4) };
  if (stage === 1) return { elements: cluster(request.width / 2 + 8.5, request.height / 2, 0.5) };
  const relative = clampBox({
    x0: TARGET.bbox.x0 - origin.x0,
    y0: TARGET.bbox.y0 - origin.y0,
    x1: TARGET.bbox.x1 - origin.x0,
    y1: TARGET.bbox.y1 - origin.y0,
  }, request.width, request.height);
  return { elements: [element('Target', relative, 0.97)] };
}

function scriptedClient({ originRef, capture, saved }) {
  let index = 0;
  return {
    configured: true,
    async chatJson(req) {
      const request = await captureRequest(req);
      capture.requests.push(request);
      if (saved !== undefined) {
        if (index >= saved.requests.length || saved.requests[index] !== request.requestSha256) {
          throw new Error(`saved request identity mismatch at pass ${index + 1}`);
        }
        if (index >= saved.replies.length) throw new Error('saved reply sequence exhausted');
        const reply = saved.replies[index++];
        capture.replies.push(reply);
        return { ok: true, value: reply, raw: JSON.stringify(reply) };
      }
      const reply = scriptedReply(request, originRef.current, index++);
      capture.replies.push(reply);
      return { ok: true, value: reply, raw: JSON.stringify(reply) };
    },
  };
}

function makeCrop(originRef) {
  return async (currentImage, roi) => {
    const absolute = { x0: originRef.current.x0 + roi.x0, y0: originRef.current.y0 + roi.y0 };
    const cropped = await sharp(currentImage)
      .extract({ left: roi.x0, top: roi.y0, width: roi.x1 - roi.x0, height: roi.y1 - roi.y0 })
      .png()
      .toBuffer();
    originRef.current = absolute;
    return cropped;
  };
}

async function runArm(fixture, run, arm, saved) {
  const key = `${CASE_ID}:${run}:${arm}`;
  const capture = { requests: [], replies: [], error: null };
  const originRef = { current: { x0: 0, y0: 0 } };
  const client = scriptedClient({ originRef, capture, saved });
  const result = await runGroundingSpine({
    image: fixture.image,
    width: fixture.width,
    height: fixture.height,
    question: 'Find the Target control and return its bounding box.',
    candidateLabels: ['Target'],
    client,
    verifyGate: false,
    declareSize: false,
    activePerception: arm !== 'single',
    activeRoiPlanner: arm === 'planned',
    foveaFocus: arm === 'fovea',
    maxPasses: arm === 'single' ? 1 : FOVEA_DEPTH_MAX_PASSES,
    crop: makeCrop(originRef),
  });
  return {
    key,
    ok: result.ok,
    degraded: result.degraded,
    error: result.error ?? capture.error ?? null,
    strategy: result.strategy,
    passCount: result.passes.length,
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
    notes: result.notes,
    unresolvedLabels: result.unresolvedLabels,
    latencyMs: result.latencyMs,
    requests: capture.requests,
    cacheHits: 0,
    replies: capture.replies,
    requestIdentities: capture.requests.map(request => request.requestSha256),
    rawElements: result.rawElements,
    elements: result.elements,
    ...(result.foveaFocus ? { foveaFocus: result.foveaFocus } : {}),
    rawScore: { ...scoreBenchmarkTarget(fixture.target, result.rawElements), ok: result.ok },
    score: { ...scoreBenchmarkTarget(fixture.target, result.elements), ok: result.ok },
  };
}

async function loadReplies(outDir) {
  const saved = JSON.parse(await readFile(resolve(outDir, 'raw-replies.json'), 'utf8'));
  if (saved?.model !== MODEL || !Array.isArray(saved?.runs)) throw new Error('raw-replies.json model or runs are invalid');
  const map = new Map();
  for (const row of saved.runs) {
    if (typeof row?.key !== 'string' || map.has(row.key) || !Array.isArray(row.requests) || !Array.isArray(row.replies)) {
      throw new Error('raw reply keys must be unique and carry request/reply arrays');
    }
    map.set(row.key, { requests: row.requests, replies: row.replies });
  }
  return map;
}

async function writeReplies(outDir, replyMap) {
  const runs = [...replyMap.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, value]) => ({ key, requests: value.requests, replies: value.replies }));
  await writeJson(resolve(outDir, 'raw-replies.json'), { model: MODEL, runs });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  const fixture = await makeFixture();
  await writeFile(resolve(opts.outDir, 'fixture.png'), fixture.image);
  await writeJson(resolve(opts.outDir, 'ground-truth.json'), fixture.target);
  await writeJson(resolve(opts.outDir, 'fixture-manifest.json'), {
    caseId: CASE_ID,
    family: 'synthetic',
    width: fixture.width,
    height: fixture.height,
    imageSha256: fixture.imageSha256,
    target: fixture.target,
    candidateLabels: ['Target'],
    localEvidenceMode: 'none',
    scriptedModel: MODEL,
    realVlm: false,
    groundTruthUsedForScriptedReplies: true,
    qualityEvidence: 'mechanism-only',
    maxPasses: FOVEA_DEPTH_MAX_PASSES,
    replyPolicy: ['low-confidence-cluster', 'shifted-low-confidence-cluster', 'high-confidence-target'],
  });

  const replyMap = opts.replayOnly ? await loadReplies(opts.outDir) : new Map();
  const rows = [];
  for (let run = 1; run <= opts.runs; run++) {
    const offset = (run - 1) % FOVEA_FOCUS_ARMS.length;
    const order = [...FOVEA_FOCUS_ARMS.slice(offset), ...FOVEA_FOCUS_ARMS.slice(0, offset)];
    const row = { caseId: CASE_ID, family: 'synthetic', run, localEvidenceMode: 'none', arms: {} };
    for (const arm of order) {
      const key = `${CASE_ID}:${run}:${arm}`;
      const saved = replyMap.get(key);
      if (opts.replayOnly && saved === undefined) throw new Error(`no saved reply sequence for ${key}`);
      row.arms[arm] = await runArm(fixture, run, arm, saved);
      if (!opts.replayOnly) replyMap.set(key, {
        requests: row.arms[arm].requestIdentities,
        replies: row.arms[arm].replies,
      });
    }
    rows.push(row);
    if (!opts.replayOnly) await writeReplies(opts.outDir, replyMap);
  }

  validateFoveaDepthRows(rows, FOVEA_FOCUS_ARMS);
  const evidenceDigest = foveaDepthEvidenceDigest(rows, FOVEA_FOCUS_ARMS);
  const summaries = Object.fromEntries(FOVEA_FOCUS_ARMS.map(arm => [arm, summarizeActiveRoiArm(rows, arm)]));
  const comparisons = {
    singleVsFovea: compareActiveRoiArms(summaries.single, summaries.fovea),
    activeVsFovea: compareActiveRoiArms(summaries.active, summaries.fovea),
    plannedVsFovea: compareActiveRoiArms(summaries.planned, summaries.fovea),
  };
  const assessment = assessFoveaDepthEvidence({ summaries, comparisons: Object.values(comparisons), rows });
  let replayMatches = null;
  if (opts.replayOnly) {
    const original = JSON.parse(await readFile(resolve(opts.outDir, 'runs.json'), 'utf8'));
    replayMatches = original?.evidenceDigest === evidenceDigest
      && original?.scriptedModel === MODEL
      && original?.maxPasses === FOVEA_DEPTH_MAX_PASSES
      && original?.requestCount === 0;
  }
  const status = assessment.status;
  const summary = {
    status,
    benefit: assessment.benefit,
    scriptedModel: MODEL,
    realVlm: false,
    requestCount: 0,
    blockedRequests: [],
    replayOnly: opts.replayOnly,
    replayMatches,
    runs: opts.runs,
    cases: 1,
    observationsPerArm: rows.length,
    arms: [...FOVEA_FOCUS_ARMS],
    maxPasses: FOVEA_DEPTH_MAX_PASSES,
    localEvidenceMode: 'none',
    foveaFocus: true,
    evidenceDigest,
    summaries,
    comparisons,
    assessment,
    boundaries: {
      syntheticFixture: true,
      scriptedReplies: true,
      groundTruthUsedForScriptedReplies: true,
      qualityEvidence: 'mechanism-only',
      realModelQualityClaim: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), { ...summary, rows });
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), summary);
  console.log(JSON.stringify(summary, null, 2));
  if (status === 'FAIL') process.exitCode = 1;
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
