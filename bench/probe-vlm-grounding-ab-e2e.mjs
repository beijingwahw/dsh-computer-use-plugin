#!/usr/bin/env node
// Real VLM grounding A/B probe. Synthetic GUI only; no user screen or credentials are written.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { GlmClient } from '../dist/vlm/glmClient.js';
import { ConnectionStore } from '../dist/vlm/connection.js';
import {
  groundElements,
  nmsElements,
  resetVerifyGateBudget,
  _resetGroundingCache_forTest,
} from '../dist/vlm/grounding.js';
import { kernelRegistry } from '../dist/kernel/registry.js';
import { applyGroundingGrid } from '../dist/vlm/groundingGrid.js';
import {
  FIXTURE_WIDTH,
  FIXTURE_HEIGHT,
  fixtureGroundTruth,
  fixtureSvg,
  scorePredictions,
  summarizeScores,
  compareArmSummaries,
  appendGridPrompt,
  dedupePredictions,
  GRID_PROMPT_INSTRUCTION,
} from './groundingBenchmarkCore.mjs';

const DEFAULT_OUT_DIR = 'bench/evidence/vlm-grounding-ab-e2e';
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';

function parseArgs(argv) {
  const out = { outDir: DEFAULT_OUT_DIR, runs: 3, model: DEFAULT_MODEL, timeoutMs: 60_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') out.outDir = argv[++i];
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 20) throw new Error('--runs must be 1..20');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  if (typeof secret === 'string' && secret !== '') text = text.split(secret).join('[REDACTED]');
  text = text.replace(/(?:sk|gk)[_-][A-Za-z0-9_-]{8,}/gi, '[REDACTED]');
  return text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function canonicalEndpoint(baseUrl) {
  const url = new URL(baseUrl);
  if (url.origin !== CANONICAL_ORIGIN || url.username || url.password) {
    throw new Error('saved VLM connection must use the canonical GLM endpoint without URL credentials');
  }
  return url;
}

function sumUsage(records) {
  const out = { promptTokens: 0, completionTokens: 0 };
  for (const rec of records) {
    out.promptTokens += Number(rec?.promptTokens) || 0;
    out.completionTokens += Number(rec?.completionTokens) || 0;
  }
  return out;
}

function compactResult(result) {
  return {
    ok: result.ok,
    degraded: result.degraded,
    error: result.error ?? null,
    latencyMs: result.latencyMs,
    strategy: result.strategy,
    coordinateSpace: result.coordinateSpace ?? null,
    note: result.note ?? null,
    elementCount: result.elements.length,
    verifyGate: result.verifyGate ?? null,
    gridOverlay: result.gridOverlay ?? null,
  };
}

async function runTiledGridGrounding(png, client, overlap = 96) {
  const meta = await sharp(png).metadata();
  const width = Number(meta.width);
  const height = Number(meta.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 2 || height < 2) {
    throw new Error('fixture dimensions unavailable for tiled grid grounding');
  }
  const tileWidth = Math.min(width, Math.ceil(width / 2) + overlap);
  const tileHeight = Math.min(height, Math.ceil(height / 2) + overlap);
  const originsX = width > tileWidth ? [0, width - tileWidth] : [0];
  const originsY = height > tileHeight ? [0, height - tileHeight] : [0];
  const tiles = [];
  const shifted = [];
  const errors = [];
  let latencyMs = 0;
  for (const top of originsY) {
    for (const left of originsX) {
      const tile = await sharp(png)
        .extract({ left, top, width: tileWidth, height: tileHeight })
        .png()
        .toBuffer();
      const result = await groundElements(tile, {
        client,
        verifyGate: false,
        gridOverlay: true,
        width: tileWidth,
        height: tileHeight,
      });
      latencyMs += result.latencyMs;
      tiles.push({
        left,
        top,
        width: tileWidth,
        height: tileHeight,
        result: compactResult(result),
      });
      if (!result.ok) errors.push(result.error ?? 'tile grounding failed');
      for (const el of result.elements) {
        shifted.push({
          ...el,
          bbox: {
            x0: el.bbox.x0 + left,
            y0: el.bbox.y0 + top,
            x1: el.bbox.x1 + left,
            y1: el.bbox.y1 + top,
          },
          center: { x: el.center.x + left, y: el.center.y + top },
        });
      }
    }
  }
  const deduped = dedupePredictions(shifted, { iouThreshold: 0.25, centerDistancePx: 24 });
  const elements = nmsElements(deduped, 0.6).map((el, index) => ({ ...el, id: `e${index + 1}` }));
  return {
    result: {
      ok: errors.length === 0,
      degraded: false,
      error: errors.length > 0 ? errors.join('; ').slice(0, 300) : undefined,
      latencyMs,
      strategy: `vlm:tiled-grid-2x2-overlap-${overlap}`,
      coordinateSpace: 'original',
      note: `tiles=${tiles.length};overlap=${overlap};dedup=label-iou0.25-center24`,
      elements,
      gridOverlay: { applied: tiles.every(tile => tile.result.gridOverlay?.applied === true) },
    },
    tiles,
  };
}

async function writeJson(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const outDir = resolve(opts.outDir);
  await mkdir(outDir, { recursive: true });
  const connection = new ConnectionStore().load();
  if (!connection?.apiKey) {
    const report = { status: 'SKIP_NO_CREDENTIAL', reason: 'no saved VLM API key', topLevelGoalComplete: false };
    await writeJson(resolve(outDir, 'probe.json'), report);
    console.log(JSON.stringify(report));
    return;
  }
  const endpoint = canonicalEndpoint(connection.baseUrl ?? `${CANONICAL_ORIGIN}/api/paas/v4`);
  let requestCount = 0;
  const blockedRequests = [];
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
  const meter = [];
  const client = new GlmClient({
    apiKey: connection.apiKey,
    baseUrl: endpoint.toString(),
    model: opts.model,
    fetchImpl,
    meter: rec => meter.push(rec),
  });
  let recordings = [];
  const recordingClient = {
    get configured() { return client.configured; },
    chatJson: async req => {
      const reply = await client.chatJson({ ...req, timeoutMs: opts.timeoutMs, maxRetries: 0 });
      recordings.push({
        ok: reply.ok === true,
        value: reply.value ?? null,
        error: reply.error ?? null,
        rawLength: typeof reply.raw === 'string' ? reply.raw.length : 0,
        promptLength: typeof req.prompt === 'string' ? req.prompt.length : 0,
        promptSha256: sha256(Buffer.from(String(req.prompt ?? ''))),
        gridPromptIncluded: typeof req.prompt === 'string' && req.prompt.includes(GRID_PROMPT_INSTRUCTION),
      });
      return reply;
    },
  };
  const gridPromptClient = {
    get configured() { return recordingClient.configured; },
    chatJson: req => recordingClient.chatJson({ ...req, prompt: appendGridPrompt(req.prompt) }),
  };

  const svg = fixtureSvg();
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const gridFrame = await applyGroundingGrid(png);
  if (!gridFrame.ok || !gridFrame.buffer) throw new Error(gridFrame.error ?? 'production grid overlay failed');
  const gridPng = gridFrame.buffer;
  const gt = fixtureGroundTruth();
  const fixture = {
    width: FIXTURE_WIDTH,
    height: FIXTURE_HEIGHT,
    pngSha256: sha256(png),
    gridPngSha256: sha256(gridPng),
    svgSha256: sha256(Buffer.from(svg)),
    groundTruthSha256: sha256(Buffer.from(JSON.stringify(gt))),
    elementCount: gt.length,
  };
  await writeFile(resolve(outDir, 'fixture.svg'), svg);
  await writeFile(resolve(outDir, 'fixture.png'), png);
  await writeFile(resolve(outDir, 'fixture-grid.png'), gridPng);
  await writeJson(resolve(outDir, 'ground-truth.json'), gt);
  await writeJson(resolve(outDir, 'fixture.json'), fixture);

  kernelRegistry.register({
    key: 'grounding.semanticCache', organ: 'perception', defaultValue: 0, min: 0, max: 1,
    note: 'VLM A/B probe: disable semantic replay so every arm performs real requests',
  });
  kernelRegistry.set('grounding.semanticCache', 0);
  _resetGroundingCache_forTest();

  const runs = [];
  for (let runIndex = 1; runIndex <= opts.runs; runIndex++) {
    const run = { run: runIndex, status: 'FAIL', checks: {}, arms: {} };
    for (const arm of ['baseline', 'grid', 'gridPrompt', 'tiledGrid']) {
      meter.length = 0;
      requestCount = 0;
      blockedRequests.length = 0;
      recordings = [];
      resetVerifyGateBudget(`vlm-ab-${runIndex}-${arm}`);
      _resetGroundingCache_forTest();
      const startedAt = Date.now();
      const armClient = arm === 'gridPrompt' ? gridPromptClient : recordingClient;
      const executed = arm === 'tiledGrid'
        ? await runTiledGridGrounding(png, recordingClient)
        : {
            result: await groundElements(png, {
              client: armClient,
              verifyGate: false,
              ...(arm === 'grid' || arm === 'gridPrompt' ? { gridOverlay: true } : {}),
            }),
          };
      const result = executed.result;
      const score = scorePredictions(gt, result.elements);
      run.arms[arm] = {
        result: compactResult(result),
        elements: result.elements,
        modelReplies: recordings.map(rec => ({ ...rec })),
        ...(executed.tiles ? { tiles: executed.tiles } : {}),
        score,
        usage: sumUsage(meter),
        requestCount,
        blockedRequests: [...blockedRequests],
        wallLatencyMs: Date.now() - startedAt,
      };
      run.checks[`${arm}_grounding_ok`] = result.ok === true;
      run.checks[`${arm}_zero_blocked_requests`] = blockedRequests.length === 0;
      run.checks[`${arm}_real_request_count`] = requestCount >= (arm === 'tiledGrid' ? 4 : 1);
      if (arm === 'grid' || arm === 'gridPrompt') run.checks[`${arm}_overlay_applied`] = result.gridOverlay?.applied === true;
      if (arm === 'gridPrompt') run.checks.grid_prompt_included = recordings.some(rec => rec.gridPromptIncluded === true);
      if (arm === 'tiledGrid') {
        run.checks.tiled_grid_tile_count = executed.tiles?.length === 4;
        run.checks.tiled_grid_all_tiles_grid_applied = executed.tiles?.every(tile => tile.result.gridOverlay?.applied === true) === true;
      }
    }
    run.comparison = compareArmSummaries(
      summarizeScores([run.arms.baseline.score]),
      summarizeScores([run.arms.gridPrompt.score]),
    );
    run.gridOnlyComparison = compareArmSummaries(
      summarizeScores([run.arms.baseline.score]),
      summarizeScores([run.arms.grid.score]),
    );
    run.promptLiftComparison = compareArmSummaries(
      summarizeScores([run.arms.grid.score]),
      summarizeScores([run.arms.gridPrompt.score]),
    );
    run.tiledComparison = compareArmSummaries(
      summarizeScores([run.arms.baseline.score]),
      summarizeScores([run.arms.tiledGrid.score]),
    );
    run.gridToTiledComparison = compareArmSummaries(
      summarizeScores([run.arms.grid.score]),
      summarizeScores([run.arms.tiledGrid.score]),
    );
    run.checks.grid_overlay_changes_frame = fixture.gridPngSha256 !== fixture.pngSha256;
    run.checks.fixture_identity_stable = fixture.pngSha256 === sha256(png)
      && fixture.gridPngSha256 === sha256(gridPng);
    run.status = Object.values(run.checks).every(value => value === true) ? 'PASS' : 'FAIL';
    runs.push(run);
    await writeJson(resolve(outDir, `run-${runIndex}.json`), run);
  }

  const baselineSummary = summarizeScores(runs.map(run => run.arms.baseline.score));
  const gridSummary = summarizeScores(runs.map(run => run.arms.grid.score));
  const gridPromptSummary = summarizeScores(runs.map(run => run.arms.gridPrompt.score));
  const tiledGridSummary = summarizeScores(runs.map(run => run.arms.tiledGrid.score));
  const comparison = compareArmSummaries(baselineSummary, tiledGridSummary);
  const gridOnlyComparison = compareArmSummaries(baselineSummary, gridSummary);
  const promptLiftComparison = compareArmSummaries(gridSummary, gridPromptSummary);
  const tiledComparison = compareArmSummaries(baselineSummary, tiledGridSummary);
  const gridToTiledComparison = compareArmSummaries(gridSummary, tiledGridSummary);
  const hitRateImproved = Number.isFinite(gridSummary.hitRate) && Number.isFinite(tiledGridSummary.hitRate)
    ? tiledGridSummary.hitRate > gridSummary.hitRate
    : false;
  const meanMatchedCenterErrorReduced = Number.isFinite(gridSummary.meanMatchedCenterErrorPx)
    && Number.isFinite(tiledGridSummary.meanMatchedCenterErrorPx)
    ? tiledGridSummary.meanMatchedCenterErrorPx < gridSummary.meanMatchedCenterErrorPx
    : false;
  const qualityGate = {
    geometryImproved: hitRateImproved || meanMatchedCenterErrorReduced,
    hitRateImproved,
    meanMatchedCenterErrorReduced,
    falsePositiveRateNonIncreasing: gridToTiledComparison.quality.falsePositiveRateNonIncreasing === true,
    highConfidenceFalsePositiveRateNonIncreasing: gridToTiledComparison.quality.highConfidenceFalsePositiveRateNonIncreasing === true,
  };
  const summary = {
    status: runs.every(run => run.status === 'PASS') ? 'PASS' : 'FAIL',
    qualityStatus: Object.values(qualityGate).every(value => value === true) ? 'PASS' : 'FAIL',
    qualityGate,
    model: opts.model,
    provider: 'glm',
    endpointOrigin: endpoint.origin,
    runs: runs.length,
    fixture,
    baseline: baselineSummary,
    grid: gridSummary,
    gridPrompt: gridPromptSummary,
    tiledGrid: tiledGridSummary,
    gridPromptInstruction: GRID_PROMPT_INSTRUCTION,
    comparison,
    gridOnlyComparison,
    promptLiftComparison,
    tiledComparison,
    gridToTiledComparison,
    totalRequests: runs.reduce((sum, run) => sum + run.arms.baseline.requestCount + run.arms.grid.requestCount + run.arms.gridPrompt.requestCount + run.arms.tiledGrid.requestCount, 0),
    totalUsage: {
      promptTokens: runs.reduce((sum, run) => sum + run.arms.baseline.usage.promptTokens + run.arms.grid.usage.promptTokens + run.arms.gridPrompt.usage.promptTokens + run.arms.tiledGrid.usage.promptTokens, 0),
      completionTokens: runs.reduce((sum, run) => sum + run.arms.baseline.usage.completionTokens + run.arms.grid.usage.completionTokens + run.arms.gridPrompt.usage.completionTokens + run.arms.tiledGrid.usage.completionTokens, 0),
    },
    checks: Object.fromEntries(runs.flatMap(run => Object.entries(run.checks).map(([key, value]) => [`run-${run.run}:${key}`, value]))),
    boundaries: {
      syntheticFixture: true,
      realVlm: true,
      desktopHostModelE2E: false,
      crossPlatform: false,
      broadRealTaskDeterminism: false,
      comparativeBestInWorldEvidence: false,
      topLevelGoalComplete: false,
    },
  };
  await writeJson(resolve(outDir, 'summary.json'), summary);
  await writeJson(resolve(outDir, 'probe.json'), summary);
  console.log(JSON.stringify(summary));
  if (summary.status !== 'PASS') process.exitCode = 1;
}

main().catch(async error => {
  const safe = safeError(error);
  console.error(JSON.stringify({ status: 'FAIL', error: safe }));
  process.exitCode = 1;
});
