#!/usr/bin/env node
// Candidate-label-conditioned grounding A/B on accepted Edge and Notepad evidence.
// Raw arms replay saved replies; only candidate-conditioned arms make real requests.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import { groundElements, _resetGroundingCache_forTest } from '../dist/vlm/grounding.js';
import { normalizeGroundingCandidateLabels } from '../dist/vlm/som.js';
import { kernelRegistry } from '../dist/kernel/registry.js';
import {
  scorePredictions,
  summarizeScores,
  compareArmSummaries,
} from './groundingBenchmarkCore.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/candidate-label-grounding-ab');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const DATASETS = [
  {
    name: 'edge',
    sourceDir: resolve(ROOT, 'bench/evidence/edge-grounding-real-screen'),
    runs: [6, 7, 8],
    pngName: run => `run-${run}-crop.png`,
    question: 'Find the REPORT NAME, OWNER, and NOTE input fields and the APPLY REPORT button.',
  },
  {
    name: 'notepad',
    sourceDir: resolve(ROOT, 'bench/evidence/notepad-grounding-real-screen'),
    runs: [1, 2, 3],
    pngName: run => `run-${run}.png`,
    question: 'Find the Notepad text input and these visible File menu items: 文件, 编辑, 查看, 新建标签页, 新建窗口, 打开, 最近使用, 保存, 另存为.',
  },
];

function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT_DIR, model: DEFAULT_MODEL, timeoutMs: 60_000, replayOnly: false, offlineOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') out.outDir = resolve(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  if (typeof secret === 'string' && secret !== '') text = text.split(secret).join('[REDACTED]');
  return text.replace(/\b(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  return url;
}

function replayClient(reply) {
  return {
    configured: true,
    chatJson: async () => ({ ok: true, value: reply, raw: JSON.stringify(reply) }),
  };
}

function candidateLabelsFromLocal(localEvidence) {
  return normalizeGroundingCandidateLabels(
    Array.isArray(localEvidence?.uia) ? localEvidence.uia.map(element => element?.label) : [],
  );
}

function armView(result) {
  return {
    ok: result.ok,
    degraded: result.degraded,
    error: result.error ?? null,
    strategy: result.strategy,
    coordinateSpace: result.coordinateSpace ?? null,
    note: result.note ?? null,
    candidateLabels: result.candidateLabels ?? null,
    candidateLabelCount: result.candidateLabelCount ?? null,
    localRefine: result.localRefine ?? null,
    elements: result.elements,
  };
}

function qualityOf(baseline, candidate) {
  const comparison = compareArmSummaries(baseline, candidate);
  return {
    hitRateNonDecreasing: comparison.quality.hitRateNonDecreasing === true,
    falsePositiveRateNonIncreasing: comparison.quality.falsePositiveRateNonIncreasing === true,
    highConfidenceFalsePositiveRateNonIncreasing: comparison.quality.highConfidenceFalsePositiveRateNonIncreasing === true,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  kernelRegistry.register({
    key: 'grounding.semanticCache', organ: 'perception', defaultValue: 0, min: 0, max: 1,
    note: 'candidate-label A/B: disable semantic replay',
  });
  kernelRegistry.set('grounding.semanticCache', 0);
  _resetGroundingCacheForTestSafe();

  let connection = null;
  let endpoint = null;
  let client = null;
  let requestCount = 0;
  const blockedRequests = [];
  const meter = [];
  if (!opts.replayOnly && !opts.offlineOnly) {
    connection = new ConnectionStore().load();
    if (!connection?.apiKey) {
      const report = { status: 'SKIP_NO_CREDENTIAL', reason: 'no saved VLM API key', topLevelGoalComplete: false };
      await writeJson(resolve(opts.outDir, 'probe.json'), report);
      console.log(JSON.stringify(report));
      return;
    }
    endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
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

  let lastReply = null;
  const recordingClient = client ? {
    get configured() { return client.configured; },
    chatJson: async req => {
      const reply = await client.chatJson({ ...req, timeoutMs: opts.timeoutMs, maxRetries: 0 });
      lastReply = reply;
      return reply;
    },
  } : null;

  let savedCandidates = null;
  if (opts.replayOnly) {
    savedCandidates = JSON.parse(await readFile(resolve(opts.outDir, 'candidate-replies.json'), 'utf8'));
  }

  const rows = [];
  for (const dataset of DATASETS) {
    for (const run of dataset.runs) {
      const png = await readFile(resolve(dataset.sourceDir, dataset.pngName(run)));
      const targets = JSON.parse(await readFile(resolve(dataset.sourceDir, `run-${run}-ground-truth.json`), 'utf8'));
      const localEvidence = JSON.parse(await readFile(resolve(dataset.sourceDir, `run-${run}-local-evidence.json`), 'utf8'));
      const rawSaved = JSON.parse(await readFile(resolve(dataset.sourceDir, 'raw-replies.json'), 'utf8'));
      const rawReply = rawSaved.runs.find(item => item.run === run)?.reply;
      if (!Array.isArray(rawReply) && !Array.isArray(rawReply?.elements)) throw new Error(`${dataset.name} run-${run}: missing saved raw reply`);
      const meta = await sharp(png).metadata();
      if (!Number.isInteger(meta.width) || !Number.isInteger(meta.height) || meta.width < 1 || meta.height < 1) {
        throw new Error(`${dataset.name} run-${run}: invalid PNG dimensions`);
      }
      const width = meta.width;
      const height = meta.height;
      const candidateLabels = candidateLabelsFromLocal(localEvidence);
      const base = { verifyGate: false, width, height, question: dataset.question };
      const raw = await groundElements(png, { ...base, client: replayClient(rawReply) });
      const rawMerged = await groundElements(png, {
        ...base,
        client: replayClient(rawReply),
        localElements: localEvidence.merged,
      });

      let candidateReply = null;
      let candidate = null;
      let candidateMerged = null;
      if (!opts.offlineOnly) {
        if (opts.replayOnly) {
          candidateReply = savedCandidates.runs.find(item => item.dataset === dataset.name && item.run === run)?.reply;
          if (!Array.isArray(candidateReply) && !Array.isArray(candidateReply?.elements)) {
            throw new Error(`${dataset.name} run-${run}: missing saved candidate reply`);
          }
          candidate = await groundElements(png, { ...base, client: replayClient(candidateReply), candidateLabels });
        } else {
          candidate = await groundElements(png, { ...base, client: recordingClient, candidateLabels });
          candidateReply = candidate.ok ? lastReply?.value ?? null : null;
        }
        if (Array.isArray(candidateReply) || Array.isArray(candidateReply?.elements)) {
          candidateMerged = await groundElements(png, {
            ...base,
            client: replayClient(candidateReply),
            candidateLabels,
            localElements: localEvidence.merged,
          });
        }
      }

      const arms = { raw, rawMerged, ...(candidate ? { candidate } : {}), ...(candidateMerged ? { candidateMerged } : {}) };
      const scores = Object.fromEntries(Object.entries(arms).map(([name, result]) => [name, scorePredictions(targets, result.elements)]));
      rows.push({
        dataset: dataset.name,
        run,
        width,
        height,
        pngSha256: sha256(png),
        groundTruthSha256: sha256(Buffer.from(JSON.stringify(targets))),
        candidateLabels,
        localEvidenceCounts: {
          uia: localEvidence.uia.length,
          ocr: localEvidence.ocr.length,
          merged: localEvidence.merged.length,
        },
        rawReply,
        candidateReply,
        arms: Object.fromEntries(Object.entries(arms).map(([name, result]) => [name, armView(result)])),
        scores,
      });
    }
  }

  if (opts.offlineOnly) {
    const report = {
      status: 'PASS',
      offlineOnly: true,
      datasets: DATASETS.map(dataset => ({
        name: dataset.name,
        runs: rows.filter(row => row.dataset === dataset.name).map(row => ({
          run: row.run,
          candidateLabelCount: row.candidateLabels.length,
          localEvidenceCounts: row.localEvidenceCounts,
        })),
      })),
      requestCount: 0,
      boundaries: { realScreen: true, candidateLabelsFromUiaOnly: true, vlmCalled: false },
    };
    await writeJson(resolve(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const armNames = ['raw', 'rawMerged', 'candidate', 'candidateMerged'];
  const summarize = selected => Object.fromEntries(armNames.map(name => [
    name,
    summarizeScores(selected.map(row => row.scores[name]).filter(Boolean)),
  ]));
  const perDataset = Object.fromEntries(DATASETS.map(dataset => {
    const selected = rows.filter(row => row.dataset === dataset.name);
    const summaries = summarize(selected);
    return [dataset.name, {
      summaries,
      quality: {
        candidateVsRaw: qualityOf(summaries.raw, summaries.candidate),
        candidateMergedVsCandidate: qualityOf(summaries.candidate, summaries.candidateMerged),
        candidateMergedVsRawMerged: qualityOf(summaries.rawMerged, summaries.candidateMerged),
      },
    }];
  }));
  const overallSummaries = summarize(rows);
  const quality = Object.fromEntries(DATASETS.map(dataset => [dataset.name, perDataset[dataset.name].quality]));
  const status = Object.values(quality).every(dataset => Object.values(dataset).every(arm => Object.values(arm).every(Boolean)))
    && qualityOf(overallSummaries.raw, overallSummaries.candidate).hitRateNonDecreasing
    && qualityOf(overallSummaries.raw, overallSummaries.candidate).falsePositiveRateNonIncreasing;
  const report = {
    status: status ? 'PASS' : 'FAIL',
    model: opts.model,
    replayOnly: opts.replayOnly,
    requestCount,
    blockedRequests,
    totalUsage: meter.reduce((acc, rec) => ({
      promptTokens: acc.promptTokens + (Number(rec?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(rec?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 }),
    runs: rows.length,
    perDataset,
    overallSummaries,
    boundaries: {
      realScreen: true,
      acceptedEdgeAndNotepadEvidenceOnly: true,
      rawArmsReplaySavedReplies: true,
      candidateLabelsFromUiaOnly: true,
      candidateChecklistNeverCreatesPredictions: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), rows);
  if (!opts.replayOnly) await writeJson(resolve(opts.outDir, 'candidate-replies.json'), {
    model: opts.model,
    runs: rows.map(row => ({ dataset: row.dataset, run: row.run, reply: row.candidateReply })),
  });
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'PASS') process.exitCode = 1;
}

function _resetGroundingCacheForTestSafe() {
  try { _resetGroundingCache_forTest(); } catch { /* cache reset is best effort in this probe */ }
}

main().catch(error => {
  console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
  process.exitCode = 1;
});
