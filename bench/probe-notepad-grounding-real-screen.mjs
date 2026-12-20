#!/usr/bin/env node
// Real-screen VLM grounding benchmark on accepted Notepad window evidence.
// The source PNG is already the exact 312x282 Notepad window crop.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { createWorker } from 'tesseract.js';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import { groundElements, _resetGroundingCache_forTest } from '../dist/vlm/grounding.js';
import { kernelRegistry } from '../dist/kernel/registry.js';
import { readTextWithControlRegions, inferOcrRoleHints } from '../dist/autonomy/ocrLayout.js';
import { uiaElementsFromTree, mergeUiaAndOcrElements } from '../dist/autonomy/uiaPerception.js';
import { _setWorkerFactory_forTest, disposeOcr } from '../dist/textReader.js';
import {
  notepadWindowCrop,
  notepadTargetsFromTree,
  validateNotepadGroundTruth,
} from './notepadGroundingBenchmarkCore.mjs';
import {
  scorePredictions,
  summarizeScores,
  compareArmSummaries,
} from './groundingBenchmarkCore.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const SOURCE_DIR = resolve(ROOT, 'bench/evidence/autonomy-notepad-vlm-e2e');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/notepad-grounding-real-screen');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const QUESTION = 'Find the Notepad text input and these visible File menu items: 文件, 编辑, 查看, 新建标签页, 新建窗口, 打开, 最近使用, 保存, 另存为.';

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

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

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

function shiftLocalElements(elements, crop, width, height) {
  return elements.map(element => {
    const box = element.bbox;
    const local = {
      x0: Math.max(crop.x0, box.x0) - crop.x0,
      y0: Math.max(crop.y0, box.y0) - crop.y0,
      x1: Math.min(crop.x1, box.x1) - crop.x0,
      y1: Math.min(crop.y1, box.y1) - crop.y0,
    };
    return { ...element, bbox: local };
  }).filter(element => element.bbox.x1 > element.bbox.x0 && element.bbox.y1 > element.bbox.y0
    && element.bbox.x0 >= 0 && element.bbox.y0 >= 0
    && element.bbox.x1 <= width && element.bbox.y1 <= height);
}

async function buildLocalEvidence(crop, tree, fullWidth, fullHeight, cropBox) {
  const width = cropBox.x1 - cropBox.x0;
  const height = cropBox.y1 - cropBox.y0;
  const uia = shiftLocalElements(uiaElementsFromTree(tree.elements, fullWidth, fullHeight), cropBox, width, height);
  const ocr = await readTextWithControlRegions(crop, 'eng');
  const runtimeWords = ocr.words.map(word => ({
    label: word.text,
    bbox: {
      x0: Math.round(word.bbox_normalized.x0 * width),
      y0: Math.round(word.bbox_normalized.y0 * height),
      x1: Math.round(word.bbox_normalized.x1 * width),
      y1: Math.round(word.bbox_normalized.y1 * height),
    },
    confidence: word.confidence / 100,
    ...(word.control_bbox_normalized ? {
      controlBbox: {
        x0: Math.round(word.control_bbox_normalized.x0 * width),
        y0: Math.round(word.control_bbox_normalized.y0 * height),
        x1: Math.round(word.control_bbox_normalized.x1 * width),
        y1: Math.round(word.control_bbox_normalized.y1 * height),
      },
    } : {}),
  }));
  const ocrHints = await inferOcrRoleHints(crop, runtimeWords, width, height);
  const merged = mergeUiaAndOcrElements(uia, ocrHints);
  return { uia, ocr: ocrHints, merged, ocrText: ocr.text, runtimeWords };
}

function replayClient(reply) {
  return {
    configured: true,
    chatJson: async () => ({ ok: true, value: reply, raw: JSON.stringify(reply) }),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  await mkdir(opts.outDir, { recursive: true });
  kernelRegistry.register({
    key: 'grounding.semanticCache', organ: 'perception', defaultValue: 0, min: 0, max: 1,
    note: 'real Notepad benchmark: disable semantic replay',
  });
  kernelRegistry.set('grounding.semanticCache', 0);
  _resetGroundingCache_forTest();
  _setWorkerFactory_forTest(async () => createWorker('eng', 1, {
    langPath: ROOT,
    gzip: false,
    cacheMethod: 'none',
    logger: () => {},
  }));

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

  const rows = [];
  try {
    for (const run of [1, 2, 3]) {
      const recorded = JSON.parse(await readFile(resolve(SOURCE_DIR, `run-${run}.json`), 'utf8'));
      const png = await readFile(resolve(SOURCE_DIR, `run-${run}.png`));
      const meta = await sharp(png).metadata();
      const fullWidth = recorded.final_snapshot?.width;
      const fullHeight = recorded.final_snapshot?.height;
      if (recorded.status !== 'PASS' || fullWidth !== 1600 || fullHeight !== 1000) {
        throw new Error(`run-${run}: source Notepad E2E evidence is not accepted 1600x1000 output`);
      }
      if (recorded.final_text_read?.text?.replace(/\r\n?/g, '\n').trim() !== 'Q4 REPORT'
          || recorded.final_file_state?.text !== 'Q4 REPORT'
          || recorded.cleanup?.status !== 'ok'
          || recorded.residual_notepad?.length !== 0) {
        throw new Error(`run-${run}: source Notepad E2E truth or cleanup is invalid`);
      }
      const tree = recorded.diagnostics?.final_uia_tree;
      const cropBox = notepadWindowCrop(tree, fullWidth, fullHeight);
      const width = cropBox.x1 - cropBox.x0;
      const height = cropBox.y1 - cropBox.y0;
      if (meta.width !== width || meta.height !== height) {
        throw new Error(`run-${run}: source PNG is not the exact UIA window crop`);
      }
      const targets = notepadTargetsFromTree(tree, fullWidth, fullHeight, cropBox);
      validateNotepadGroundTruth(targets, width, height);
      await writeFile(resolve(opts.outDir, `run-${run}.png`), png);
      await writeJson(resolve(opts.outDir, `run-${run}-ground-truth.json`), targets);
      const evidence = await buildLocalEvidence(png, tree, fullWidth, fullHeight, cropBox);
      await writeJson(resolve(opts.outDir, `run-${run}-local-evidence.json`), evidence);

      let reply;
      let rawResult;
      if (opts.offlineOnly) {
        reply = null;
        rawResult = null;
      } else if (opts.replayOnly) {
        const saved = JSON.parse(await readFile(resolve(opts.outDir, 'raw-replies.json'), 'utf8'));
        reply = saved.runs.find(item => item.run === run)?.reply;
        if (!Array.isArray(reply) && !Array.isArray(reply?.elements)) throw new Error(`run-${run}: no saved raw VLM reply`);
        rawResult = await groundElements(png, {
          client: replayClient(reply), verifyGate: false, width, height, question: QUESTION,
        });
      } else {
        rawResult = await groundElements(png, {
          client: recordingClient, verifyGate: false, width, height, question: QUESTION,
        });
        reply = rawResult.ok ? lastReply?.value ?? null : null;
      }

      const arms = {};
      if (rawResult) arms.raw = rawResult;
      if (Array.isArray(reply) || Array.isArray(reply?.elements)) {
        for (const [name, localElements] of [['uiaRefined', evidence.uia], ['ocrRefined', evidence.ocr], ['mergedRefined', evidence.merged]]) {
          arms[name] = await groundElements(png, {
            client: replayClient(reply), verifyGate: false, width, height, question: QUESTION, localElements,
          });
        }
      }
      const scores = Object.fromEntries(Object.entries(arms).map(([name, result]) => [name, scorePredictions(targets, result.elements)]));
      rows.push({
        run,
        cropBox,
        width,
        height,
        pngSha256: sha256(png),
        groundTruthSha256: sha256(Buffer.from(JSON.stringify(targets))),
        localEvidenceCounts: { uia: evidence.uia.length, ocr: evidence.ocr.length, merged: evidence.merged.length },
        reply,
        arms: Object.fromEntries(Object.entries(arms).map(([name, result]) => [name, {
          ok: result.ok,
          degraded: result.degraded,
          error: result.error ?? null,
          strategy: result.strategy,
          coordinateSpace: result.coordinateSpace ?? null,
          note: result.note ?? null,
          localRefine: result.localRefine ?? null,
          elements: result.elements,
        }])),
        scores,
      });
      if (opts.offlineOnly) {
        await writeJson(resolve(opts.outDir, `run-${run}-offline-check.json`), {
          run,
          cropBox,
          width,
          height,
          targets,
          localEvidenceCounts: { uia: evidence.uia.length, ocr: evidence.ocr.length, merged: evidence.merged.length },
          ocrText: evidence.ocrText,
        });
      }
    }
  } finally {
    _setWorkerFactory_forTest(null);
    await disposeOcr();
  }

  if (opts.offlineOnly) {
    const report = {
      status: 'PASS',
      offlineOnly: true,
      runs: rows.length,
      requestCount: 0,
      checks: rows.map(row => ({
        run: row.run,
        crop: row.cropBox,
        targetCount: 10,
        localEvidenceCounts: row.localEvidenceCounts,
      })),
      boundaries: {
        realScreen: true,
        acceptedNotepadWindowOnly: true,
        desktopBackgroundSent: false,
        vlmCalled: false,
        containerTruthLeakage: false,
      },
    };
    await writeJson(resolve(opts.outDir, 'offline-check.json'), report);
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const armNames = ['raw', 'uiaRefined', 'ocrRefined', 'mergedRefined'];
  const summaries = Object.fromEntries(armNames.map(name => [name, summarizeScores(rows.map(row => row.scores[name]).filter(Boolean))]));
  const comparisons = Object.fromEntries(armNames.filter(name => name !== 'raw').map(name => [name, compareArmSummaries(summaries.raw, summaries[name])]));
  const quality = Object.fromEntries(armNames.filter(name => name !== 'raw').map(name => [name, {
    hitRateNonDecreasing: comparisons[name].quality.hitRateNonDecreasing === true,
    falsePositiveRateNonIncreasing: comparisons[name].quality.falsePositiveRateNonIncreasing === true,
    highConfidenceFalsePositiveRateNonIncreasing: comparisons[name].quality.highConfidenceFalsePositiveRateNonIncreasing === true,
  }]));
  const report = {
    status: Object.values(quality).every(arm => Object.values(arm).every(Boolean)) ? 'PASS' : 'FAIL',
    quality,
    model: opts.model,
    replayOnly: opts.replayOnly,
    requestCount,
    blockedRequests,
    totalUsage: meter.reduce((acc, rec) => ({
      promptTokens: acc.promptTokens + (Number(rec?.promptTokens) || 0),
      completionTokens: acc.completionTokens + (Number(rec?.completionTokens) || 0),
    }), { promptTokens: 0, completionTokens: 0 }),
    runs: rows.length,
    summaries,
    comparisons,
    boundaries: {
      realScreen: true,
      acceptedNotepadWindowOnly: true,
      desktopBackgroundSent: false,
      containerTruthLeakage: false,
      savedRealVlmReplies: opts.replayOnly,
      secondApplicationFamily: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), rows);
  if (!opts.replayOnly) await writeJson(resolve(opts.outDir, 'raw-replies.json'), {
    model: opts.model,
    runs: rows.map(row => ({ run: row.run, reply: row.reply })),
  });
  await writeJson(resolve(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'PASS') process.exitCode = 1;
}

main().catch(error => {
  console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
  process.exitCode = 1;
});
