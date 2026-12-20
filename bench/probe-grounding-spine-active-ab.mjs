#!/usr/bin/env node
// Real VLM A/B for the Grounding Spine: single pass, legacy active ROI, planned ROI, and residual-prior ROI.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import { runGroundingSpine } from '../dist/vlm/groundingSpine.js';
import { parseCandidateAliasGroupsJson, resolveCandidateAliases } from '../dist/vlm/candidateAlias.js';
import { estimateVlmTokens } from '../dist/vlm/codec.js';
import {
  SEMANTIC_FOVEA_CASES,
  benchmarkTargetCenter,
  compareBenchmarkArmSummaries,
  scoreBenchmarkTarget,
  summarizeBenchmarkScores,
} from './semanticFoveaBenchmarkCore.mjs';
import {
  ACTIVE_ROI_ARMS,
  FOVEA_FOCUS_ARMS,
  activeRoiEvidenceDigest,
  compareActiveRoiArms,
  judgeActiveRoiComparisons,
  summarizeActiveRoiArm,
  summarizeActiveRoiPlan,
  summarizeFoveaFocusReport,
  validateActiveRoiRunRows,
} from './activeRoiBenchmarkCore.mjs';
import {
  SHARED_ROI_ARMS,
  SHARED_ROI_ALIAS_CASES,
  SHARED_ROI_CASES,
  benchmarkSharedRoiCenter,
  compareSharedRoiArms,
  filterSharedRoiExactCandidateElements,
  judgeSharedRoiAliasComparisons,
  judgeSharedRoiComparisons,
  judgeSharedRoiRepairComparisons,
  scoreSharedRoiTargets,
  selectSharedRoiTargets,
  sharedRoiEvidenceDigest,
  summarizeSharedRoiArm,
  validateSharedRoiCasePlan,
  validateSharedRoiRunRows,
} from './sharedRoiBenchmarkCore.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/grounding-spine-active-ab');
const DEFAULT_RESIDUAL_PRIOR = resolve(ROOT, 'bench/evidence/grounding-spine-active-ab/runs.json');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const LEGACY_ARMS = ['single', 'active'];

function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT_DIR,
    outDirExplicit: false,
    runs: 3,
    model: DEFAULT_MODEL,
    timeoutMs: 60_000,
    replayOnly: false,
    offlineOnly: false,
    roiPlanner: false,
    foveaFocus: false,
    foveaDepth: false,
    foveaDepthUnanchored: false,
    noLocalEvidence: false,
    sharedRoi: false,
    candidateScope: false,
    candidateAliasesFile: null,
    candidateAliasDuplicateConsolidation: false,
    candidateAliasRepairBaseline: null,
    localSufficiency: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++i]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else if (arg === '--roi-planner') out.roiPlanner = true;
    else if (arg === '--fovea-focus') out.foveaFocus = true;
    else if (arg === '--fovea-depth') out.foveaDepth = true;
    else if (arg === '--fovea-depth-unanchored') out.foveaDepthUnanchored = true;
    else if (arg === '--no-local-evidence') out.noLocalEvidence = true;
    else if (arg === '--shared-roi') out.sharedRoi = true;
    else if (arg === '--candidate-scope') out.candidateScope = true;
    else if (arg === '--candidate-aliases-file') out.candidateAliasesFile = resolve(argv[++i]);
    else if (arg === '--candidate-alias-duplicate-consolidation') out.candidateAliasDuplicateConsolidation = true;
    else if (arg === '--candidate-alias-repair-baseline') out.candidateAliasRepairBaseline = resolve(argv[++i]);
    else if (arg === '--local-sufficiency') out.localSufficiency = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.sharedRoi) out.roiPlanner = true;
  if (out.foveaDepthUnanchored) {
    out.foveaDepth = true;
    out.noLocalEvidence = true;
  }
  if (out.foveaDepth) out.foveaFocus = true;
  if (out.foveaFocus) {
    out.roiPlanner = true;
    if (out.sharedRoi) throw new Error('--fovea-focus cannot be combined with --shared-roi');
    if (out.noLocalEvidence && !out.foveaDepthUnanchored) {
      throw new Error('--fovea-focus cannot be combined with --no-local-evidence');
    }
  }
  if (out.localSufficiency && !out.sharedRoi) throw new Error('--local-sufficiency requires --shared-roi');
  if (out.candidateScope && !out.sharedRoi) throw new Error('--candidate-scope requires --shared-roi');
  if (out.candidateAliasesFile && (!out.sharedRoi || !out.candidateScope)) {
    throw new Error('--candidate-aliases-file requires --shared-roi --candidate-scope');
  }
  if (out.candidateAliasesFile && out.localSufficiency) {
    throw new Error('--candidate-aliases-file cannot be combined with --local-sufficiency');
  }
  if (out.candidateAliasDuplicateConsolidation && !out.candidateAliasesFile) {
    throw new Error('--candidate-alias-duplicate-consolidation requires --candidate-aliases-file');
  }
  if (out.candidateAliasRepairBaseline && !out.candidateAliasesFile) {
    throw new Error('--candidate-alias-repair-baseline requires --candidate-aliases-file');
  }
  if (out.sharedRoi && out.noLocalEvidence) throw new Error('--shared-roi cannot be combined with --no-local-evidence');
  if (out.noLocalEvidence && !out.roiPlanner) throw new Error('--no-local-evidence requires --roi-planner');
  if (out.roiPlanner && !out.outDirExplicit) {
    out.outDir = resolve(ROOT, out.foveaFocus
      ? out.foveaDepthUnanchored
        ? 'bench/evidence/fovea-focus-depth-unanchored-real-ab'
        : out.foveaDepth
          ? 'bench/evidence/fovea-focus-depth-real-ab'
          : 'bench/evidence/fovea-focus-grounding-ab'
      : out.sharedRoi
        ? out.localSufficiency
          ? 'bench/evidence/shared-roi-planner-ab-local-sufficiency'
          : out.candidateAliasesFile
            ? out.candidateAliasDuplicateConsolidation
              ? 'bench/evidence/shared-roi-planner-ab-candidate-aliases-consolidated'
              : out.candidateAliasRepairBaseline
                ? 'bench/evidence/shared-roi-planner-ab-candidate-aliases-local-key-fix'
                : 'bench/evidence/shared-roi-planner-ab-candidate-aliases'
            : out.candidateScope
              ? 'bench/evidence/shared-roi-planner-ab-candidate-scope'
              : 'bench/evidence/shared-roi-planner-ab'
        : out.noLocalEvidence
          ? 'bench/evidence/active-roi-planner-ab-no-local'
          : 'bench/evidence/active-roi-planner-ab');
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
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

function validBox(box) {
  return Boolean(box)
    && ['x0', 'y0', 'x1', 'y1'].every(key => Number.isFinite(box[key]))
    && box.x1 > box.x0 && box.y1 > box.y0;
}

async function loadCases(outDir, noLocalEvidence = false) {
  await mkdir(resolve(outDir, 'fixtures'), { recursive: true });
  const rows = [];
  for (const item of SEMANTIC_FOVEA_CASES) {
    const imagePath = resolve(ROOT, item.image);
    const truthPath = resolve(ROOT, item.groundTruth);
    const image = await readFile(imagePath);
    const truth = JSON.parse(await readFile(truthPath, 'utf8'));
    const matches = truth.filter(target => target?.id === item.targetId);
    if (matches.length !== 1) throw new Error(`${item.id}: expected one ground-truth target`);
    const target = matches[0];
    const meta = await sharp(image).metadata();
    if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error(`${item.id}: image dimensions unavailable`);
    let localElements = [];
    if (!noLocalEvidence) {
      const localPath = item.family === 'edge'
        ? resolve(ROOT, `bench/evidence/edge-grounding-real-screen/run-${item.sourceRun}-local-evidence.json`)
        : resolve(ROOT, `bench/evidence/notepad-grounding-real-screen/run-${item.sourceRun}-local-evidence.json`);
      const evidence = JSON.parse(await readFile(localPath, 'utf8'));
      localElements = (Array.isArray(evidence?.uia) ? evidence.uia : [])
        .filter(element => validBox(element?.bbox) && typeof element.role === 'string' && element.role !== '')
        .map(element => ({ ...element, source: 'uia' }));
      if (!localElements.some(element => element.label === target.label)) {
        throw new Error(`${item.id}: local UIA evidence is missing the target label`);
      }
    }
    const center = noLocalEvidence ? null : benchmarkTargetCenter(target, meta.width, meta.height);
    await writeFile(resolve(outDir, 'fixtures', `${item.id}.png`), image);
    await writeJson(resolve(outDir, 'fixtures', `${item.id}-ground-truth.json`), target);
    rows.push({
      ...item,
      image,
      target,
      localElements,
      center,
      width: meta.width,
      height: meta.height,
      imageSha256: sha256(image),
      groundTruthSha256: sha256(Buffer.from(JSON.stringify(target))),
      localSha256: sha256(Buffer.from(JSON.stringify(localElements))),
      ...(noLocalEvidence ? { localEvidenceMode: 'none' } : {}),
    });
  }
  return rows;
}

async function loadSharedCases(outDir, aliasMode = false) {
  await mkdir(resolve(outDir, 'fixtures'), { recursive: true });
  const rows = [];
  const casePlan = aliasMode ? SHARED_ROI_ALIAS_CASES : SHARED_ROI_CASES;
  for (const item of casePlan) {
    const imagePath = resolve(ROOT, item.image);
    const truthPath = resolve(ROOT, item.groundTruth);
    const localPath = resolve(ROOT, item.localEvidence);
    const image = await readFile(imagePath);
    const truth = JSON.parse(await readFile(truthPath, 'utf8'));
    const localEvidence = JSON.parse(await readFile(localPath, 'utf8'));
    const targets = selectSharedRoiTargets(item, truth);
    validateSharedRoiCasePlan([item]);
    const meta = await sharp(image).metadata();
    if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error(`${item.id}: image dimensions unavailable`);
    const localElements = (Array.isArray(localEvidence?.uia) ? localEvidence.uia : [])
      .filter(element => validBox(element?.bbox) && typeof element.role === 'string' && element.role !== '')
      .map(element => ({ ...element, source: 'uia' }));
    for (const target of targets) {
      if (!localElements.some(element => element.label === target.label)) {
        throw new Error(`${item.id}: local UIA evidence is missing target ${target.id}`);
      }
    }
    const center = benchmarkSharedRoiCenter(targets, meta.width, meta.height);
    await writeFile(resolve(outDir, 'fixtures', `${item.id}.png`), image);
    await writeJson(resolve(outDir, 'fixtures', `${item.id}-ground-truth.json`), targets);
    rows.push({
      ...item,
      image,
      targets,
      localElements,
      center,
      width: meta.width,
      height: meta.height,
      imageSha256: sha256(image),
      groundTruthSha256: sha256(Buffer.from(JSON.stringify(targets))),
      localSha256: sha256(Buffer.from(JSON.stringify(localElements))),
    });
  }
  return rows;
}

async function loadCandidateAliases(file, cases) {
  const source = await readFile(file);
  const parsed = parseCandidateAliasGroupsJson(source.toString('utf8'));
  if (!parsed.ok) throw new Error(`candidate alias file is invalid: ${parsed.error}`);
  for (const item of cases) {
    if (!Array.isArray(item.candidateLabels)) throw new Error(`${item.id}: alias mode requires candidate labels`);
    const resolution = resolveCandidateAliases(item.candidateLabels, parsed.groups);
    if (!resolution.report.applied || resolution.report.resolvedCandidateCount !== item.candidateLabels.length) {
      throw new Error(`${item.id}: candidate alias file must resolve every canonical candidate label`);
    }
  }
  return { groups: parsed.groups, sourceSha256: sha256(source) };
}

async function loadRepairBaseline(file) {
  const source = await readFile(file);
  const summary = JSON.parse(source.toString('utf8'));
  if (summary?.sharedRoi !== true || summary?.candidateAliases !== true
      || !summary?.summaries || typeof summary.summaries !== 'object') {
    throw new Error('candidate alias repair baseline must be a shared-ROI alias summary');
  }
  return { summary, sourceSha256: sha256(source) };
}

async function loadResidualPriors(cases) {
  const source = await readFile(DEFAULT_RESIDUAL_PRIOR);
  const saved = JSON.parse(source.toString('utf8'));
  if (!Array.isArray(saved?.rows)) throw new Error('residual prior source has no rows array');
  const byCase = new Map();
  for (const row of [...saved.rows].sort((a, b) => a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : a.run - b.run)) {
    if (byCase.has(row.caseId)) continue;
    const prediction = (Array.isArray(row?.arms?.single?.rawElements) ? row.arms.single.rawElements : [])
      .find(element => validBox(element?.bbox));
    if (!prediction) continue;
    const confidence = Number.isFinite(prediction.confidence) ? Math.max(0, Math.min(1, prediction.confidence)) : 0.5;
    byCase.set(row.caseId, {
      caseId: row.caseId,
      sourceKey: typeof row.arms.single.key === 'string' ? row.arms.single.key : `${row.caseId}:${row.run}:single`,
      bbox: { ...prediction.bbox },
      confidence,
      weight: Math.round((0.65 + confidence * 0.25) * 1_000_000) / 1_000_000,
    });
  }
  const rows = cases.map(item => {
    const prior = byCase.get(item.id);
    if (!prior) throw new Error(`${item.id}: no prior VLM raw prediction for residual arm`);
    return prior;
  });
  if (rows.length !== cases.length) throw new Error('residual prior case set is incomplete');
  return {
    sourcePath: 'bench/evidence/grounding-spine-active-ab/runs.json',
    sourceSha256: sha256(source),
    sourceKind: 'prior-vlm-raw-prediction',
    groundTruthUsed: false,
    rows,
  };
}

async function captureRequest(req, auditRequestIdentity = false) {
  const base64 = req?.images?.[0]?.base64;
  if (typeof base64 !== 'string' || base64 === '') throw new Error('VLM request has no image');
  const image = Buffer.from(base64, 'base64');
  const meta = await sharp(image).metadata();
  if (!Number.isFinite(meta.width) || !Number.isFinite(meta.height)) throw new Error('VLM request image dimensions unavailable');
  const imageSha256 = sha256(image);
  const promptSha256 = sha256(Buffer.from(String(req?.prompt ?? '')));
  const request = {
    width: meta.width,
    height: meta.height,
    tokens: estimateVlmTokens(meta.width, meta.height),
    imageSha256,
    promptSha256,
  };
  if (!auditRequestIdentity) return request;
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
  return { ...request, requestSha256 };
}

function recordingClient(client, capture, requestCache = null) {
  return {
    get configured() { return client.configured; },
    chatJson: async req => {
      const request = await captureRequest(req, requestCache !== null);
      if (requestCache !== null && requestCache.has(request.requestSha256)) {
        capture.requests.push({ ...request, cacheHit: true });
        const value = requestCache.get(request.requestSha256);
        capture.replies.push(value);
        capture.cacheHits++;
        return { ok: true, value, raw: JSON.stringify(value) };
      }
      capture.requests.push({ ...request, ...(requestCache !== null ? { cacheHit: false } : {}) });
      const reply = await client.chatJson({ ...req, timeoutMs: capture.timeoutMs, maxRetries: 0 });
      capture.replies.push(reply.value ?? null);
      capture.error = reply.error ?? null;
      if (requestCache !== null && reply.ok) requestCache.set(request.requestSha256, reply.value ?? null);
      return reply;
    },
  };
}

function replayClient(replies, capture, requestCache = null) {
  let index = 0;
  return {
    configured: true,
    chatJson: async req => {
      const request = await captureRequest(req, requestCache !== null);
      if (index >= replies.length) throw new Error('saved reply sequence exhausted');
      const reply = replies[index++];
      if (requestCache !== null) {
        if (requestCache.has(request.requestSha256)) {
          capture.requests.push({ ...request, cacheHit: true });
          capture.cacheHits++;
          if (!isDeepStrictEqual(requestCache.get(request.requestSha256), reply)) {
            const error = `saved reply mismatch for reused request ${request.requestSha256}`;
            capture.error = error;
            capture.replies.push(reply);
            return { ok: false, error, raw: '' };
          }
        } else {
          capture.requests.push({ ...request, cacheHit: false });
          requestCache.set(request.requestSha256, reply);
        }
      } else {
        capture.requests.push(request);
      }
      capture.replies.push(reply);
      return { ok: true, value: reply, raw: JSON.stringify(reply) };
    },
  };
}

async function runArm(item, run, arm, mode, replyMap, realClient, timeoutMs, requestCache = null, candidateScope = false, localSufficiency = false, candidateAliases = [], aliasMode = false, candidateAliasDuplicateConsolidation = false, foveaDepth = false) {
  const key = `${item.id}:${run}:${arm}`;
  const saved = replyMap.get(key);
  if (mode === 'replay' && !Array.isArray(saved)) throw new Error(`no saved reply sequence for ${key}`);
  const capture = { timeoutMs, requests: [], replies: [], error: null, cacheHits: 0 };
  const client = mode === 'replay'
    ? replayClient(saved, capture, requestCache)
    : recordingClient(realClient, capture, requestCache);
  const planned = arm === 'planned' || arm === 'residual';
  const fovea = arm === 'fovea';
  const candidateLabels = Array.isArray(item.candidateLabels)
    ? item.candidateLabels
    : Array.isArray(item.targets) ? item.targets.map(target => target.label) : [item.target.label];
  const result = await runGroundingSpine({
    image: item.image,
    width: item.width,
    height: item.height,
    question: item.question,
    candidateLabels,
    localElements: item.localElements,
    ...(item.center ? { foveaCenter: item.center } : {}),
    client,
    verifyGate: false,
    declareSize: false,
    activePerception: arm !== 'single',
    activeRoiPlanner: planned,
    foveaFocus: fovea,
    candidateScoped: candidateScope,
    ...(aliasMode ? { candidateAliases } : {}),
    candidateAliasDuplicateConsolidation,
    localRefinementSufficiency: localSufficiency,
    maxPasses: arm === 'single' ? 1 : Array.isArray(item.targets) ? 3 : foveaDepth ? 3 : 2,
    ...(arm === 'residual' && Array.isArray(item.residualTargets) ? { activeRoiResidualTargets: item.residualTargets } : {}),
  });
  const exactCandidate = aliasMode
    ? filterSharedRoiExactCandidateElements(result.rawElements, candidateLabels)
    : null;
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
    cacheHits: capture.cacheHits,
    replies: capture.replies,
    rawElements: result.rawElements,
    elements: result.elements,
    ...(result.localSufficiency ? { localSufficiency: result.localSufficiency } : {}),
    ...(result.foveaFocus ? { foveaFocus: result.foveaFocus } : {}),
    ...(result.localRefine ? { localRefine: result.localRefine } : {}),
    ...(Array.isArray(result.candidateElements) ? {
      candidateElements: result.candidateElements,
      candidateFilter: result.candidateFilter,
      candidateScore: {
        ...scoreSharedRoiTargets(item.targets, result.candidateElements),
        ok: result.ok,
      },
    } : {}),
    ...(exactCandidate ? {
      exactCandidateElements: exactCandidate.elements,
      exactCandidateFilter: exactCandidate.filter,
      exactCandidateScore: {
        ...scoreSharedRoiTargets(item.targets, exactCandidate.elements),
        ok: result.ok,
      },
    } : {}),
    ...(result.candidateAlias ? { candidateAlias: result.candidateAlias } : {}),
    rawScore: {
      ...(Array.isArray(item.targets)
        ? scoreSharedRoiTargets(item.targets, result.rawElements)
        : scoreBenchmarkTarget(item.target, result.rawElements)),
      ok: result.ok,
    },
    score: {
      ...(Array.isArray(item.targets)
        ? scoreSharedRoiTargets(item.targets, result.elements)
        : scoreBenchmarkTarget(item.target, result.elements)),
      ok: result.ok,
    },
  };
}

function evidenceDigest(rows, arms) {
  if (arms === SHARED_ROI_ARMS) return sharedRoiEvidenceDigest(rows, arms);
  if (arms === ACTIVE_ROI_ARMS || arms === FOVEA_FOCUS_ARMS) return activeRoiEvidenceDigest(rows, arms);
  const stable = rows.map(row => ({
    caseId: row.caseId,
    run: row.run,
    arms: Object.fromEntries(arms.map(arm => [arm, {
      ok: row.arms[arm].ok,
      passCount: row.arms[arm].passCount,
      requests: row.arms[arm].requests,
      rawScore: row.arms[arm].rawScore,
      score: row.arms[arm].score,
      rawElements: row.arms[arm].rawElements,
      elements: row.arms[arm].elements,
    }])),
  }));
  return sha256(Buffer.from(JSON.stringify(stable)));
}

async function loadReplies(outDir) {
  const saved = JSON.parse(await readFile(resolve(outDir, 'raw-replies.json'), 'utf8'));
  if (!Array.isArray(saved?.runs)) throw new Error('raw-replies.json has no runs array');
  const map = new Map();
  for (const row of saved.runs) {
    if (typeof row?.key !== 'string' || map.has(row.key) || !Array.isArray(row.replies)) {
      throw new Error('raw reply keys must be unique and carry reply arrays');
    }
    map.set(row.key, row.replies);
  }
  return map;
}

async function writeReplies(outDir, model, replyMap) {
  const runs = [...replyMap.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, replies]) => ({ key, replies }));
  await writeJson(resolve(outDir, 'raw-replies.json'), { model, runs });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  const aliasMode = Boolean(opts.candidateAliasesFile);
  const cases = opts.sharedRoi ? await loadSharedCases(opts.outDir, aliasMode) : await loadCases(opts.outDir, opts.noLocalEvidence);
  const candidateAliases = aliasMode ? await loadCandidateAliases(opts.candidateAliasesFile, cases) : null;
  const repairBaseline = opts.candidateAliasRepairBaseline ? await loadRepairBaseline(opts.candidateAliasRepairBaseline) : null;
  const arms = opts.sharedRoi
    ? SHARED_ROI_ARMS
    : opts.foveaFocus
      ? FOVEA_FOCUS_ARMS
      : opts.roiPlanner ? ACTIVE_ROI_ARMS : LEGACY_ARMS;
  let residualPrior = null;
  if (opts.roiPlanner && !opts.sharedRoi && !opts.foveaFocus) {
    residualPrior = await loadResidualPriors(cases);
    const byCase = new Map(residualPrior.rows.map(row => [row.caseId, row]));
    for (const item of cases) {
      const prior = byCase.get(item.id);
      item.residualTargets = [{ label: 'predictive-residual', bbox: { ...prior.bbox }, weight: prior.weight }];
    }
    await writeJson(resolve(opts.outDir, 'residual-priors.json'), residualPrior);
  }
  await writeJson(resolve(opts.outDir, 'fixture-manifest.json'), cases.map(item => ({
    id: item.id,
    family: item.family,
    sourceRun: item.sourceRun,
    targetId: item.targetId,
    ...(Array.isArray(item.targets) ? { targetIds: item.targets.map(target => target.id), targetCount: item.targets.length } : {}),
    width: item.width,
    height: item.height,
    imageSha256: item.imageSha256,
    groundTruthSha256: item.groundTruthSha256,
    localSha256: item.localSha256,
    localEvidenceMode: opts.noLocalEvidence ? 'none' : 'uia',
    foveaPriorUsed: !opts.noLocalEvidence,
    candidateScoped: opts.candidateScope,
    candidateAliases: aliasMode,
    candidateAliasDuplicateConsolidation: opts.candidateAliasDuplicateConsolidation,
    ...(candidateAliases ? { candidateAliasSourceSha256: candidateAliases.sourceSha256 } : {}),
    ...(repairBaseline ? { candidateAliasRepairBaselineSha256: repairBaseline.sourceSha256 } : {}),
    ...(aliasMode ? { candidateLabels: item.candidateLabels } : {}),
    localSufficiency: opts.localSufficiency,
    foveaFocus: opts.foveaFocus,
    foveaDepth: opts.foveaDepth,
    foveaDepthUnanchored: opts.foveaDepthUnanchored,
    maxPasses: opts.foveaDepth ? 3 : Array.isArray(item.targets) ? 3 : 2,
    ...(residualPrior ? { residualPriorSha256: residualPrior.sourceSha256 } : {}),
  })));
  if (opts.offlineOnly) {
    const report = {
      status: 'PASS',
      offlineOnly: true,
      requestCount: 0,
      cases: cases.length,
      arms: [...arms],
      roiPlanner: opts.roiPlanner,
      foveaFocus: opts.foveaFocus,
      foveaDepth: opts.foveaDepth,
      foveaDepthUnanchored: opts.foveaDepthUnanchored,
      maxPasses: opts.sharedRoi ? 3 : opts.foveaDepth ? 3 : 2,
      sharedRoi: opts.sharedRoi,
      candidateScoped: opts.candidateScope,
      candidateAliases: aliasMode,
      candidateAliasDuplicateConsolidation: opts.candidateAliasDuplicateConsolidation,
      ...(candidateAliases ? {
        candidateAliasSourceSha256: candidateAliases.sourceSha256,
        candidateAliasGroupCount: candidateAliases.groups.length,
        candidateAliasCount: candidateAliases.groups.reduce((sum, group) => sum + group.aliases.length, 0),
        groundTruthUsedForAliases: false,
      } : {}),
      ...(repairBaseline ? { candidateAliasRepairBaselineSha256: repairBaseline.sourceSha256 } : {}),
      localSufficiency: opts.localSufficiency,
      targetCount: opts.sharedRoi ? cases.reduce((sum, item) => sum + item.targets.length, 0) : null,
      localEvidenceMode: opts.noLocalEvidence ? 'none' : 'uia',
      foveaPriorUsed: !opts.noLocalEvidence,
      residualPrior: residualPrior ? {
        sourceKind: residualPrior.sourceKind,
        sourceSha256: residualPrior.sourceSha256,
        groundTruthUsed: false,
        cases: residualPrior.rows.length,
      } : null,
      boundaries: {
        realScreen: true,
        acceptedWindowCropsOnly: true,
        localEvidenceInjected: !opts.noLocalEvidence,
        foveaPriorUsed: !opts.noLocalEvidence,
        candidateScoped: opts.candidateScope,
        candidateAliases: aliasMode,
        candidateAliasDuplicateConsolidation: opts.candidateAliasDuplicateConsolidation,
        localSufficiency: opts.localSufficiency,
        foveaFocus: opts.foveaFocus,
        foveaDepth: opts.foveaDepth,
        foveaDepthUnanchored: opts.foveaDepthUnanchored,
        vlmCalled: false,
        topLevelGoalComplete: false,
      },
    };
    await writeJson(resolve(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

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

  const replyMap = opts.replayOnly ? await loadReplies(opts.outDir) : new Map();
  const rows = [];
  for (let run = 1; run <= opts.runs; run++) {
    const requestCache = opts.roiPlanner ? new Map() : null;
    for (const item of cases) {
      const offset = (run - 1) % arms.length;
      const order = [...arms.slice(offset), ...arms.slice(0, offset)];
      const row = {
        caseId: item.id,
        family: item.family,
        run,
        ...(opts.noLocalEvidence ? { localEvidenceMode: 'none' } : {}),
        ...(aliasMode ? {
          candidateLabels: [...item.candidateLabels],
          candidateAliasSourceSha256: candidateAliases.sourceSha256,
        } : {}),
        arms: {},
      };
      for (const arm of order) {
        row.arms[arm] = await runArm(
          item, run, arm, opts.replayOnly ? 'replay' : 'real', replyMap, client, opts.timeoutMs, requestCache, opts.candidateScope, opts.localSufficiency,
          candidateAliases?.groups ?? [], aliasMode, opts.candidateAliasDuplicateConsolidation, opts.foveaDepth,
        );
        if (!opts.replayOnly) replyMap.set(`${item.id}:${run}:${arm}`, row.arms[arm].replies);
      }
      rows.push(row);
      if (!opts.replayOnly) await writeReplies(opts.outDir, opts.model, replyMap);
    }
  }

  const digest = evidenceDigest(rows, arms);
  const allRequestsOk = rows.every(row => arms.every(arm => row.arms[arm].ok === true));
  const noBlockedRequests = blockedRequests.length === 0;
  const averageRequestsPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].requests.length, 0) / rows.length,
  ]));
  const averagePassesPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].passCount, 0) / rows.length,
  ]));
  const averageEstimatedTokensPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].requests.reduce((sub, request) => sub + request.tokens, 0), 0) / rows.length,
  ]));
  const averageUncachedEstimatedTokensPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].requests
      .filter(request => request.cacheHit === false)
      .reduce((sub, request) => sub + request.tokens, 0), 0) / rows.length,
  ]));
  const averageUncachedRequestsPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].requests.filter(request => request.cacheHit === false).length, 0) / rows.length,
  ]));
  const averageCacheHitsPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].cacheHits, 0) / rows.length,
  ]));
  const averageLatencyMsPerObservation = Object.fromEntries(arms.map(arm => [arm,
    rows.reduce((sum, row) => sum + row.arms[arm].latencyMs, 0) / rows.length,
  ]));
  const logicalRequestCount = rows.reduce((sum, row) => sum + arms.reduce((sub, arm) => sub + row.arms[arm].requests.length, 0), 0);
  const uncachedRequestCount = rows.reduce((sum, row) => sum + arms
    .reduce((sub, arm) => sub + row.arms[arm].requests.filter(request => request.cacheHit === false).length, 0), 0);
  const cacheHitCount = rows.reduce((sum, row) => sum + arms.reduce((sub, arm) => sub + row.arms[arm].cacheHits, 0), 0);
  const requestAccountingValid = !opts.roiPlanner || (
    logicalRequestCount === uncachedRequestCount + cacheHitCount
    && (opts.replayOnly || requestCount === uncachedRequestCount)
  );
  const requestReuse = {
    enabled: opts.roiPlanner,
    scope: 'per-run',
    logicalRequests: logicalRequestCount,
    uncachedRequests: uncachedRequestCount,
    cacheHits: cacheHitCount,
    accountingValid: requestAccountingValid,
  };
  let replayMatches = null;
  if (opts.replayOnly) {
    const original = JSON.parse(await readFile(resolve(opts.outDir, 'runs.json'), 'utf8'));
    const modeMatches = opts.sharedRoi
      ? original?.sharedRoi === true && original?.localEvidenceMode === 'uia'
        && Boolean(original?.candidateScoped) === opts.candidateScope
        && Boolean(original?.candidateAliases) === aliasMode
        && (!aliasMode || original?.candidateAliasSourceSha256 === candidateAliases.sourceSha256)
        && Boolean(original?.candidateAliasDuplicateConsolidation) === opts.candidateAliasDuplicateConsolidation
        && (!repairBaseline || original?.candidateAliasRepairBaselineSha256 === repairBaseline.sourceSha256)
        && Boolean(original?.localSufficiency) === opts.localSufficiency
      : !opts.roiPlanner || (Boolean(original?.foveaFocus) === opts.foveaFocus
        && Boolean(original?.foveaDepth) === opts.foveaDepth
        && Boolean(original?.foveaDepthUnanchored) === opts.foveaDepthUnanchored
        && (opts.foveaFocus
          ? original?.localEvidenceMode === (opts.foveaDepthUnanchored ? 'none' : 'uia')
            && (original?.maxPasses ?? 2) === (opts.foveaDepth ? 3 : 2)
          : original?.residualPriorSha256 === residualPrior.sourceSha256
            && original?.localEvidenceMode === (opts.noLocalEvidence ? 'none' : undefined)));
    replayMatches = original?.evidenceDigest === digest
      && modeMatches
      && (!opts.roiPlanner || isDeepStrictEqual(original?.requestReuse, requestReuse));
  }

  let status;
  let summaries;
  let rawSummaries;
  let candidateSummaries;
  let comparisons;
  let rawComparisons;
  let candidateComparisons;
  let exactCandidateSummaries;
  let exactToAliasComparisons;
  let aliasToFinalComparisons;
  let candidateAliasSummary;
  let repairComparisons;
  let candidateAliasRepairSummary;
  let comparison;
  let rawComparison;
  if (opts.sharedRoi) {
    validateSharedRoiRunRows(rows, arms);
    summaries = Object.fromEntries(arms.map(arm => [arm, summarizeSharedRoiArm(rows, arm)]));
    const rawRows = rows.map(row => ({
      ...row,
      arms: Object.fromEntries(arms.map(arm => [arm, { ...row.arms[arm], score: row.arms[arm].rawScore }])),
    }));
    rawSummaries = Object.fromEntries(arms.map(arm => [arm, summarizeSharedRoiArm(rawRows, arm, 'rawScore')]));
    comparisons = {
      singleVsActive: compareSharedRoiArms(summaries.single, summaries.active),
      singleVsPlanned: compareSharedRoiArms(summaries.single, summaries.planned),
      activeVsPlanned: compareSharedRoiArms(summaries.active, summaries.planned),
    };
    rawComparisons = {
      singleVsActive: compareSharedRoiArms(rawSummaries.single, rawSummaries.active),
      singleVsPlanned: compareSharedRoiArms(rawSummaries.single, rawSummaries.planned),
      activeVsPlanned: compareSharedRoiArms(rawSummaries.active, rawSummaries.planned),
    };
    if (opts.candidateScope) {
      candidateSummaries = Object.fromEntries(arms.map(arm => [arm, summarizeSharedRoiArm(rows, arm, 'candidateScore')]));
      candidateComparisons = {
        singleVsActive: compareSharedRoiArms(candidateSummaries.single, candidateSummaries.active),
        singleVsPlanned: compareSharedRoiArms(candidateSummaries.single, candidateSummaries.planned),
        activeVsPlanned: compareSharedRoiArms(candidateSummaries.active, candidateSummaries.planned),
      };
    }
    if (aliasMode) {
      exactCandidateSummaries = Object.fromEntries(arms.map(arm => [arm, summarizeSharedRoiArm(rows, arm, 'exactCandidateScore')]));
      exactToAliasComparisons = Object.fromEntries(arms.map(arm => [arm,
        compareSharedRoiArms(exactCandidateSummaries[arm], candidateSummaries[arm]),
      ]));
      aliasToFinalComparisons = Object.fromEntries(arms.map(arm => [arm,
        compareSharedRoiArms(candidateSummaries[arm], summaries[arm]),
      ]));
      candidateAliasSummary = {
        observations: arms.reduce((sum, arm) => sum + summaries[arm].candidateAliasObservations, 0),
        applied: arms.reduce((sum, arm) => sum + summaries[arm].candidateAliasApplied, 0),
        groups: arms.reduce((sum, arm) => sum + summaries[arm].candidateAliasGroups, 0),
        aliases: arms.reduce((sum, arm) => sum + summaries[arm].candidateAliasAliases, 0),
        resolvedCandidates: arms.reduce((sum, arm) => sum + summaries[arm].candidateAliasResolvedCandidates, 0),
        ambiguousCandidates: arms.reduce((sum, arm) => sum + summaries[arm].candidateAliasAmbiguousCandidates, 0),
      };
      candidateAliasRepairSummary = {
        observations: arms.reduce((sum, arm) => sum + summaries[arm].localRefineObservations, 0),
        refined: arms.reduce((sum, arm) => sum + summaries[arm].localRefineRefined, 0),
        duplicateGroups: arms.reduce((sum, arm) => sum + summaries[arm].localRefineDuplicateGroups, 0),
        consolidatedGroups: arms.reduce((sum, arm) => sum + summaries[arm].localRefineConsolidatedGroups, 0),
        consolidatedElements: arms.reduce((sum, arm) => sum + summaries[arm].localRefineConsolidatedElements, 0),
        ambiguousDuplicateGroups: arms.reduce((sum, arm) => sum + summaries[arm].localRefineAmbiguousDuplicateGroups, 0),
        ambiguous: arms.reduce((sum, arm) => sum + summaries[arm].localRefineAmbiguous, 0),
      };
    }
    if (repairBaseline) {
      repairComparisons = Object.fromEntries(arms.map(arm => [arm,
        compareSharedRoiArms(repairBaseline.summary.summaries[arm], summaries[arm]),
      ]));
    }
    if (!allRequestsOk || !noBlockedRequests || !requestAccountingValid || replayMatches === false) status = 'FAIL';
    else if (repairBaseline) {
      status = judgeSharedRoiRepairComparisons(Object.values(repairComparisons));
    } else if (aliasMode) {
      status = judgeSharedRoiAliasComparisons(
        Object.values(exactToAliasComparisons),
        Object.values(aliasToFinalComparisons),
        candidateAliasSummary.applied,
        rows.length * arms.length,
      );
    } else status = judgeSharedRoiComparisons(
      opts.candidateScope
        ? [...Object.values(candidateComparisons), ...Object.values(comparisons)]
        : [...Object.values(comparisons), ...Object.values(rawComparisons)],
      summaries.planned.sharedRoiPasses,
    );
  } else if (opts.roiPlanner) {
    validateActiveRoiRunRows(rows, arms);
    summaries = Object.fromEntries(arms.map(arm => [arm, summarizeActiveRoiArm(rows, arm)]));
    const rawRows = rows.map(row => ({
      ...row,
      arms: Object.fromEntries(arms.map(arm => [arm, { ...row.arms[arm], score: row.arms[arm].rawScore }])),
    }));
    rawSummaries = Object.fromEntries(arms.map(arm => [arm, summarizeActiveRoiArm(rawRows, arm)]));
    comparisons = {
      singleVsActive: compareActiveRoiArms(summaries.single, summaries.active),
      singleVsPlanned: compareActiveRoiArms(summaries.single, summaries.planned),
      activeVsPlanned: compareActiveRoiArms(summaries.active, summaries.planned),
      ...(opts.foveaFocus
        ? {
            activeVsFovea: compareActiveRoiArms(summaries.active, summaries.fovea),
            plannedVsFovea: compareActiveRoiArms(summaries.planned, summaries.fovea),
          }
        : { plannedVsResidual: compareActiveRoiArms(summaries.planned, summaries.residual) }),
    };
    rawComparisons = {
      singleVsActive: compareActiveRoiArms(rawSummaries.single, rawSummaries.active),
      singleVsPlanned: compareActiveRoiArms(rawSummaries.single, rawSummaries.planned),
      activeVsPlanned: compareActiveRoiArms(rawSummaries.active, rawSummaries.planned),
      ...(opts.foveaFocus
        ? {
            activeVsFovea: compareActiveRoiArms(rawSummaries.active, rawSummaries.fovea),
            plannedVsFovea: compareActiveRoiArms(rawSummaries.planned, rawSummaries.fovea),
          }
        : { plannedVsResidual: compareActiveRoiArms(rawSummaries.planned, rawSummaries.residual) }),
    };
    if (!allRequestsOk || !noBlockedRequests || !requestAccountingValid || replayMatches === false) status = 'FAIL';
    else if (opts.foveaFocus) {
      const qualityStatus = judgeActiveRoiComparisons([
        comparisons.plannedVsFovea,
        rawComparisons.plannedVsFovea,
      ]);
      const depthObserved = summaries.fovea.foveaMaxDepth >= 2 && summaries.fovea.foveaRefinements >= 1;
      status = opts.foveaDepth && !depthObserved
        ? qualityStatus === 'FAIL' ? 'FAIL' : 'INCONCLUSIVE'
        : qualityStatus;
    } else status = judgeActiveRoiComparisons([...Object.values(comparisons), ...Object.values(rawComparisons)]);
  } else {
    summaries = {
      single: summarizeBenchmarkScores(rows.map(row => row.arms.single.score)),
      active: summarizeBenchmarkScores(rows.map(row => row.arms.active.score)),
      rawSingle: summarizeBenchmarkScores(rows.map(row => row.arms.single.rawScore)),
      rawActive: summarizeBenchmarkScores(rows.map(row => row.arms.active.rawScore)),
    };
    comparison = compareBenchmarkArmSummaries(summaries.single, summaries.active);
    rawComparison = compareBenchmarkArmSummaries(summaries.rawSingle, summaries.rawActive);
    if (!allRequestsOk || !noBlockedRequests || replayMatches === false) status = 'FAIL';
    else if (comparison.quality.verdict === 'degraded') status = 'FAIL';
    else if (comparison.quality.verdict === 'improved' || rawComparison.quality.verdict === 'improved') status = 'PASS';
    else if (rawComparison.quality.verdict === 'degraded') status = 'FAIL';
    else status = 'INCONCLUSIVE';
  }
  const foveaDepthObserved = opts.foveaFocus === true
    && summaries?.fovea?.foveaMaxDepth >= 2
    && summaries?.fovea?.foveaRefinements >= 1;
  const report = {
    status,
    model: opts.model,
    replayOnly: opts.replayOnly,
    requestCount,
    blockedRequests,
    totalUsage: meter.reduce((acc, rec) => ({
      promptTokens: acc.promptTokens + (Number(rec?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(rec?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 }),
    runs: opts.runs,
    cases: cases.length,
    observationsPerArm: rows.length,
    arms: [...arms],
    roiPlanner: opts.roiPlanner,
    foveaFocus: opts.foveaFocus,
    foveaDepth: opts.foveaDepth,
    foveaDepthUnanchored: opts.foveaDepthUnanchored,
    maxPasses: opts.sharedRoi ? 3 : opts.foveaDepth ? 3 : 2,
    foveaDepthObserved,
    sharedRoi: opts.sharedRoi,
    candidateScoped: opts.candidateScope,
    candidateAliases: aliasMode,
    candidateAliasDuplicateConsolidation: opts.candidateAliasDuplicateConsolidation,
    ...(candidateAliases ? {
      candidateAliasSourceSha256: candidateAliases.sourceSha256,
      candidateAliasGroupCount: candidateAliases.groups.length,
      candidateAliasCount: candidateAliases.groups.reduce((sum, group) => sum + group.aliases.length, 0),
      groundTruthUsedForAliases: false,
    } : {}),
    ...(repairBaseline ? { candidateAliasRepairBaselineSha256: repairBaseline.sourceSha256 } : {}),
    localSufficiency: opts.localSufficiency,
    targetCount: opts.sharedRoi ? cases.reduce((sum, item) => sum + item.targets.length, 0) : null,
    localEvidenceMode: opts.noLocalEvidence ? 'none' : 'uia',
    foveaPriorUsed: !opts.noLocalEvidence,
    residualPrior: residualPrior ? {
      sourceKind: residualPrior.sourceKind,
      sourceSha256: residualPrior.sourceSha256,
      groundTruthUsed: false,
      cases: residualPrior.rows.length,
    } : null,
    averageRequestsPerObservation,
    averageUncachedRequestsPerObservation,
    averageCacheHitsPerObservation,
    averagePassesPerObservation,
    averageEstimatedTokensPerObservation,
    averageUncachedEstimatedTokensPerObservation,
    averageLatencyMsPerObservation,
    requestReuse,
    allRequestsOk,
    replayMatches,
    evidenceDigest: digest,
    summaries,
    ...(opts.roiPlanner ? {
      rawSummaries,
      comparisons,
      rawComparisons,
      ...(opts.candidateScope ? { candidateSummaries, candidateComparisons } : {}),
      ...(aliasMode ? {
        exactCandidateSummaries,
        exactToAliasComparisons,
        aliasToFinalComparisons,
        candidateAliasSummary,
        candidateAliasRepairSummary,
        ...(repairBaseline ? { repairComparisons } : {}),
      } : {}),
    } : { comparison, rawComparison }),
    boundaries: {
      realScreen: true,
      acceptedEdgeAndNotepadWindowCropsOnly: true,
      desktopBackgroundSent: false,
      localEvidenceInjected: !opts.noLocalEvidence,
      foveaPriorUsed: !opts.noLocalEvidence,
      desktopHostModelE2E: false,
      crossPlatform: false,
      multiTargetGrounding: opts.sharedRoi,
      candidateScoped: opts.candidateScope,
      candidateAliases: aliasMode,
      candidateAliasDuplicateConsolidation: opts.candidateAliasDuplicateConsolidation,
      groundTruthUsedForAliases: false,
      localSufficiency: opts.localSufficiency,
      foveaFocus: opts.foveaFocus,
      foveaDepth: opts.foveaDepth,
      foveaDepthUnanchored: opts.foveaDepthUnanchored,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), {
    evidenceDigest: digest,
    ...(residualPrior ? { residualPriorSha256: residualPrior.sourceSha256 } : {}),
    ...(opts.sharedRoi ? { sharedRoi: true } : {}),
    ...(opts.foveaFocus ? { foveaFocus: true } : {}),
    ...(opts.foveaDepth ? { foveaDepth: true, maxPasses: 3 } : {}),
    ...(opts.foveaDepthUnanchored ? { foveaDepthUnanchored: true } : {}),
    ...(opts.candidateScope ? { candidateScoped: true } : {}),
    ...(aliasMode ? {
      candidateAliases: true,
      candidateAliasSourceSha256: candidateAliases.sourceSha256,
    } : {}),
    ...(opts.candidateAliasDuplicateConsolidation ? { candidateAliasDuplicateConsolidation: true } : {}),
    ...(repairBaseline ? { candidateAliasRepairBaselineSha256: repairBaseline.sourceSha256 } : {}),
    ...(opts.localSufficiency ? { localSufficiency: true } : {}),
    localEvidenceMode: opts.sharedRoi ? 'uia' : opts.noLocalEvidence ? 'none' : opts.foveaFocus ? 'uia' : undefined,
    requestReuse,
    rows,
  });
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (status === 'FAIL') process.exitCode = 1;
}

main().catch(error => {
  console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
  process.exitCode = 1;
});

