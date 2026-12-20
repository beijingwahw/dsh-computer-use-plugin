#!/usr/bin/env node
// Real Windows screen-capture A/B for production cross-frame FoveaFocus.
// A native fixture moves TARGET and hides OCCLUDED; its Win32 geometry is the
// independent scoring truth and is never injected as structured local evidence.
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  candidatePayload,
  frameCropBox,
  loadCases,
  parseArgs,
  relativeTargetBox,
  validBox,
  visibleInkBox,
} from './foveaRealScreenCrossFrameCore.mjs';
import {
  PRODUCTION_CROSS_FRAME_ARMS,
  assessProductionCrossFrameEvidence,
  compareProductionCrossFrameArms,
  productionCrossFrameEvidenceDigest,
  summarizeProductionCrossFrameArm,
  validateProductionCrossFrameRows,
} from './foveaProductionCrossFrameBenchmarkCore.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = join(ROOT, 'python_service', '.venv', 'Scripts', 'python.exe');
const FIXTURE = join(ROOT, 'bench', 'native-fovea-dynamic-fixture.py');
const DEFAULT_MODEL = 'glm-4v-flash';
const CANONICAL_ORIGIN = 'https://open.bigmodel.cn';
const CANONICAL_PATH = '/api/paas/v4/chat/completions';
const CASE_DELTAS = Object.freeze([0, 10, 20]);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function safeError(error, secret) {
  let text = String(error ?? 'unknown error');
  const secrets = Array.isArray(secret) ? secret : [secret];
  for (const value of secrets) {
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

async function captureWindowCrop(backend, system, state, outputPath) {
  const frame = await backend.captureCleanPng();
  const meta = await sharp(frame).metadata();
  if (!Number.isInteger(meta.width) || !Number.isInteger(meta.height) || meta.width < 1 || meta.height < 1) {
    throw new Error('captured frame has invalid dimensions');
  }
  const screen = await system.getScreenSize(true);
  const crop = frameCropBox(state.window_rect, meta.width, meta.height, screen.width, screen.height);
  if (!crop) throw new Error('fixture window crop is unavailable');
  const buffer = await sharp(frame).extract({
    left: crop.x0,
    top: crop.y0,
    width: crop.x1 - crop.x0,
    height: crop.y1 - crop.y0,
  }).png().toBuffer();
  writeFileSync(outputPath, buffer);
  const target = relativeTargetBox(
    state.target_rect, state.window_rect, crop,
    meta.width, meta.height, screen.width, screen.height,
  );
  if (!target || !validBox(target)
      || target.x0 < -1 || target.y0 < -1 || target.x1 > crop.x1 - crop.x0 + 1 || target.y1 > crop.y1 - crop.y0 + 1) {
    throw new Error('fixture target geometry is unavailable or outside the window crop');
  }
  return {
    buffer,
    width: crop.x1 - crop.x0,
    height: crop.y1 - crop.y0,
    target,
    crop,
    frameSize: { width: meta.width, height: meta.height },
    screenSize: { width: screen.width, height: screen.height },
  };
}

function spawnFixture(temp) {
  const metaPath = join(temp, 'fixture-meta.json');
  const statePath = join(temp, 'fixture-state.json');
  const commandPath = join(temp, 'fixture-command.json');
  const stopPath = join(temp, 'fixture-stop');
  const child = childProcess.spawn(PYTHON, ['-u', FIXTURE, metaPath, statePath, commandPath, stopPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-4000); });
  const exited = new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal })));
  return { metaPath, statePath, commandPath, stopPath, child, exited, stderr: () => stderr };
}

async function waitForMeta(fixture) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (existsSync(fixture.metaPath)) {
      try { return JSON.parse(readFileSync(fixture.metaPath, 'utf8')); } catch { /* partial write */ }
    }
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited before readiness: ${fixture.child.exitCode}; ${fixture.stderr()}`);
    await sleep(50);
  }
  throw new Error(`fixture readiness timeout; ${fixture.stderr()}`);
}

async function waitForWindow(system, windowId, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const inventory = await system.listWindows();
    if (inventory.windows.some(item => item.window_id === windowId)) return inventory;
    await sleep(80);
  }
  throw new Error(`fixture window was not enumerated: ${windowId}`);
}

async function readState(fixture) {
  try { return JSON.parse(readFileSync(fixture.statePath, 'utf8')); } catch { return null; }
}

async function waitForState(fixture, predicate, timeoutMs = 8_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await readState(fixture);
    if (state && predicate(state)) return state;
    if (fixture.child.exitCode !== null) throw new Error(`fixture exited while waiting for state; ${fixture.stderr()}`);
    await sleep(20);
  }
  throw new Error(`fixture state timeout; ${fixture.stderr()}`);
}

let commandSeq = 0;
async function sendCommand(fixture, command) {
  const seq = ++commandSeq;
  writeFileSync(fixture.commandPath, JSON.stringify({ ...command, seq }));
  return waitForState(fixture, state => state.command_seq === seq);
}

async function captureCases(fixture, backend, system, outDir, localEvidenceMode) {
  const fixturesDir = join(outDir, 'fixtures');
  mkdirSync(fixturesDir, { recursive: true });
  const manifest = [];
  const captureDetails = [];
  for (const delta of CASE_DELTAS) {
    const id = `real-screen-delta-${delta}`;
    await sendCommand(fixture, { command: 'reset' });
    await sleep(80);
    const priorState = await readState(fixture);
    if (!priorState || priorState.target_visible !== true || priorState.occluded_visible !== true) {
      throw new Error(`fixture reset failed for ${id}`);
    }
    const priorPath = join(fixturesDir, `${id}-prior.png`);
    const prior = await captureWindowCrop(backend, system, priorState, priorPath);
    const currentState = await sendCommand(fixture, { command: 'dynamic', delta });
    await sleep(80);
    if (currentState.target_visible !== true || currentState.occluded_visible !== false || currentState.delta !== delta) {
      throw new Error(`fixture dynamic transition failed for ${id}`);
    }
    const currentPath = join(fixturesDir, `${id}-current.png`);
    const current = await captureWindowCrop(backend, system, currentState, currentPath);
    const expectedShift = delta * prior.frameSize.width / prior.screenSize.width;
    const actualShift = current.target.x0 - prior.target.x0;
    if (Math.abs(actualShift - expectedShift) > 1.5) {
      throw new Error(`fixture target shift mismatch for ${id}: ${actualShift} vs ${expectedShift}`);
    }
    const priorVisibleTarget = await visibleInkBox(prior.buffer, prior.target);
    const visibleTarget = await visibleInkBox(current.buffer, current.target);
    if (!priorVisibleTarget || !visibleTarget) throw new Error(`visible-text truth is unavailable for ${id}`);
    const truth = {
      priorTarget: prior.target,
      target: current.target,
      priorVisibleTarget,
      visibleTarget,
      width: prior.width,
      height: prior.height,
    };
    const truthPath = join(fixturesDir, `${id}-ground-truth.json`);
    writeJson(truthPath, truth);
    manifest.push({
      caseId: id,
      family: 'real-screen-dynamic',
      targetDeltaPx: delta,
      priorFile: `${id}-prior.png`,
      currentFile: `${id}-current.png`,
      groundTruthFile: `${id}-ground-truth.json`,
      priorFrameSha256: sha256(prior.buffer),
      currentFrameSha256: sha256(current.buffer),
      groundTruthSha256: sha256(readFileSync(truthPath)),
      width: prior.width,
      height: prior.height,
      productionPath: true,
      priorSourceKind: 'real-screen-frame-1',
      groundTruthUsedForPrior: false,
      sceneSemanticsScripted: true,
      localEvidenceMode,
      localEvidenceInjected: localEvidenceMode !== 'none',
      visibleTruthSource: 'independent-dark-pixel-bbox-within-native-control',
      maxPasses: 3,
    });
    captureDetails.push({
      caseId: id,
      targetDeltaPx: delta,
      expectedShiftPx: expectedShift,
      actualShiftPx: actualShift,
      priorCrop: prior.crop,
      currentCrop: current.crop,
      frameSize: prior.frameSize,
      screenSize: prior.screenSize,
    });
  }
  writeJson(join(outDir, 'fixture-manifest.json'), manifest);
  writeJson(join(outDir, 'capture-manifest.json'), captureDetails);
  return manifest;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const localEvidenceMode = opts.ocrAnchors ? 'ocr' : 'none';
  if (opts.ocrAnchors && !opts.outDirExplicit) {
    opts.outDir = resolve(ROOT, 'bench/evidence/fovea-focus-real-screen-cross-frame-ocr-real-ab');
  }
  mkdirSync(opts.outDir, { recursive: true });
  const offlineReport = {
    status: 'PASS',
    model: null,
    replayOnly: false,
    offlineOnly: true,
    realScreenCapture: true,
    productionPath: true,
    requestCount: 0,
    runs: opts.runs,
    cases: CASE_DELTAS.length,
    arms: [...PRODUCTION_CROSS_FRAME_ARMS],
    maxPasses: 3,
    priorSourceKind: 'real-screen-frame-1',
    groundTruthUsedForPrior: false,
    sceneSemanticsScripted: true,
    localEvidenceMode,
    localEvidenceInjected: localEvidenceMode !== 'none',
    boundaries: {
      vlmCalled: false,
      realScreen: true,
      syntheticDynamicFrames: false,
      productionPerceivePath: true,
      sceneSemanticsScripted: true,
      localEvidenceInjected: localEvidenceMode !== 'none',
      ocrAnchorRefinement: localEvidenceMode === 'ocr',
      topLevelGoalComplete: false,
    },
  };
  if (opts.offlineOnly) {
    const cases = await loadCases(opts.outDir);
    offlineReport.cases = cases.length;
    writeJson(join(opts.outDir, 'offline-check.json'), offlineReport);
    console.log(JSON.stringify(offlineReport, null, 2));
    return;
  }

  const replay = opts.replayOnly
    ? await (await import('./probe-fovea-focus-dynamic-depth.mjs')).loadReplay(opts.replayFrom ?? opts.outDir)
    : null;
  if (replay && replay.model !== opts.model) throw new Error(`real-screen replay model mismatch: ${replay.model} != ${opts.model}`);
  let cases;
  let fixture = null;
  let backend = null;
  let system = null;
  let originalFetch = null;
  let requestCount = 0;
  let connection = null;
  let disposeOcr = null;
  let readWords = null;
  const blockedRequests = [];
  const remoteFetchAttempts = [];
  const meter = [];
  const cleanup = { fixtureExited: false, residualFixtureWindows: null, backendStopped: false, fetchRestored: false, tempRemoved: false };
  const secrets = [];
  const temp = mkdtempSync(join(tmpdir(), 'dsh-fovea-real-screen-'));
  const keyPath = join(temp, 'physical.key');
  const mmapDir = join(temp, 'shots');
  mkdirSync(mmapDir, { recursive: true });
  process.env.DSH_PYTHON = PYTHON;
  process.env.DSH_PHYSICAL_KEY_PATH = keyPath;
  process.env.DSH_PHYSICAL_MMAP_DIR = mmapDir;
  process.env.DSH_PHYSICAL_PID_ATTESTATION = 'false';
  delete process.env.DSH_FORCE_LEGACY_SYSTEM;

  try {
    if (process.platform !== 'win32') throw new Error('this probe requires real Windows screen capture');
    if (!existsSync(PYTHON)) throw new Error(`probe Python not found: ${PYTHON}`);
    if (!existsSync(FIXTURE)) throw new Error(`native fixture not found: ${FIXTURE}`);
    if (opts.ocrAnchors) {
      const textReader = await import('../dist/textReader.js');
      disposeOcr = textReader.disposeOcr;
      readWords = async buffer => {
        const result = await textReader.readText(buffer, 'eng');
        const meta = await sharp(buffer).metadata();
        const width = Number(meta.width);
        const height = Number(meta.height);
        if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) return [];
        return result.words.filter(word => {
          const box = word.bbox_normalized;
          return typeof word.text === 'string' && word.text.trim() !== ''
            && word.confidenceAssumed !== true
            && Number.isFinite(word.confidence) && word.confidence >= 0 && word.confidence <= 100
            && box && [box.x0, box.y0, box.x1, box.y1].every(Number.isFinite)
            && box.x0 >= 0 && box.y0 >= 0 && box.x1 <= 1 && box.y1 <= 1 && box.x1 > box.x0 && box.y1 > box.y0;
        }).map(word => ({
          label: word.text,
          bbox: {
            x0: Math.round(word.bbox_normalized.x0 * width),
            y0: Math.round(word.bbox_normalized.y0 * height),
            x1: Math.round(word.bbox_normalized.x1 * width),
            y1: Math.round(word.bbox_normalized.y1 * height),
          },
          confidence: word.confidence / 100,
        }));
      };
    }
    if (!opts.replayOnly) {
      fixture = spawnFixture(temp);
      const meta = await waitForMeta(fixture);
      secrets.push(meta.target_id);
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
      await waitForWindow(system, meta.target_id);
      await system.switchWindowById(meta.target_id);
      const identity = await system.getForegroundWindowIdentity();
      if (identity?.windowId !== meta.target_id) throw new Error('fixture did not reach foreground');
      await captureCases(fixture, backend, system, opts.outDir, localEvidenceMode);
    } else if (opts.replayFrom && resolve(opts.replayFrom) !== resolve(opts.outDir)) {
      const sourceDir = resolve(opts.replayFrom);
      cpSync(join(sourceDir, 'fixtures'), join(opts.outDir, 'fixtures'), { recursive: true });
      cpSync(join(sourceDir, 'fixture-manifest.json'), join(opts.outDir, 'fixture-manifest.json'));
      const copiedManifestPath = join(opts.outDir, 'fixture-manifest.json');
      const copiedManifest = JSON.parse(readFileSync(copiedManifestPath, 'utf8'));
      writeJson(copiedManifestPath, copiedManifest.map(item => ({
        ...item,
        localEvidenceMode,
        localEvidenceInjected: localEvidenceMode !== 'none',
      })));
      if (existsSync(join(sourceDir, 'capture-manifest.json'))) {
        cpSync(join(sourceDir, 'capture-manifest.json'), join(opts.outDir, 'capture-manifest.json'));
      }
      writeJson(join(opts.outDir, 'replay-source.json'), {
        sourceDir,
        sourceEvidenceDigest: replay.savedRuns?.evidenceDigest ?? null,
        mode: 'same-reply-cross-mode',
      });
    }
    cases = await loadCases(opts.outDir);

    originalFetch = globalThis.fetch;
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

    let realClient = null;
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

    const { runProductionArm } = await import('./probe-fovea-focus-production-cross-frame.mjs');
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
            ...(readWords ? { readWords } : {}),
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
    const replayRequestMatches = opts.replayOnly
      ? recordings.length > 0 && recordings.every(record => replay.replyMap.has(`${record.run}\u0000${record.request.requestSha256}`))
      : null;
    const replayMatches = opts.replayOnly
      ? (opts.replayFrom && resolve(opts.replayFrom) !== resolve(opts.outDir)
          ? replayRequestMatches
          : digest === replay.savedRuns?.evidenceDigest)
      : null;
    const status = replayMatches === false || assessment.status === 'FAIL'
      || blockedRequests.length > 0 || remoteFetchAttempts.length > 0
      ? 'FAIL' : assessment.status;
    const logicalRequests = recordings.length;
    const uncachedRequests = recordings.filter(record => record.request.cacheHit === false).length;
    const cacheHits = logicalRequests - uncachedRequests;
    const report = {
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
      cases: cases.length,
      observationsPerArm: rows.length,
      arms: [...PRODUCTION_CROSS_FRAME_ARMS],
      maxPasses: 3,
      priorSourceKind: 'real-screen-frame-1',
      groundTruthUsedForPrior: false,
      sceneSemanticsScripted: true,
      localEvidenceMode,
      localEvidenceInjected: localEvidenceMode !== 'none',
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
      replayMode: opts.replayOnly ? (opts.replayFrom ? 'same-reply-cross-mode' : 'exact') : null,
      replaySourceEvidenceDigest: opts.replayOnly ? replay.savedRuns?.evidenceDigest ?? null : null,
      evidenceDigest: digest,
      assessment,
      summaries,
      comparisons,
      boundaries: {
        realVlm: !opts.replayOnly,
        realScreen: true,
        syntheticDynamicFrames: false,
        desktopHostModelE2E: false,
        productionPerceivePath: true,
        sceneSemanticsScripted: true,
        localEvidenceInjected: localEvidenceMode !== 'none',
        ocrAnchorRefinement: localEvidenceMode === 'ocr',
        groundTruthUsedForPrior: false,
        crossPlatform: false,
        broadRealTaskDeterminism: false,
        comparativeBestInWorldEvidence: false,
        topLevelGoalComplete: false,
      },
    };
    await writeJson(join(opts.outDir, opts.replayOnly ? 'runs-replay.json' : 'runs.json'), {
      evidenceDigest: digest,
      model: opts.model,
      runs: opts.runs,
      productionPath: true,
      realScreenCapture: true,
      localEvidenceMode,
      localEvidenceInjected: localEvidenceMode !== 'none',
      requestReuse: report.requestReuse,
      rows,
    });
    if (!opts.replayOnly) writeJson(join(opts.outDir, 'raw-replies.json'), { model: opts.model, recordings });
    writeJson(join(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
    console.log(JSON.stringify(report, null, 2));
    if (status === 'FAIL') process.exitCode = 1;
  } catch (error) {
    const report = {
      status: 'FAIL',
      model: opts.model,
      replayOnly: opts.replayOnly,
      realScreenCapture: true,
      productionPath: true,
      localEvidenceMode,
      localEvidenceInjected: localEvidenceMode !== 'none',
      requestCount: opts.replayOnly ? 0 : requestCount,
      blockedRequests,
      remoteFetchAttempts,
      error: safeError(error, secrets),
      boundaries: {
        realVlm: !opts.replayOnly,
        realScreen: true,
        syntheticDynamicFrames: false,
        desktopHostModelE2E: false,
        productionPerceivePath: true,
        sceneSemanticsScripted: true,
        localEvidenceInjected: localEvidenceMode !== 'none',
        ocrAnchorRefinement: localEvidenceMode === 'ocr',
        groundTruthUsedForPrior: false,
        crossPlatform: false,
        broadRealTaskDeterminism: false,
        comparativeBestInWorldEvidence: false,
        topLevelGoalComplete: false,
      },
    };
    writeJson(join(opts.outDir, opts.replayOnly ? 'summary-replay.json' : 'summary.json'), report);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = 1;
  } finally {
    if (disposeOcr !== null) {
      try { await disposeOcr(); } catch { /* best effort */ }
    }
    if (originalFetch !== null) {
      globalThis.fetch = originalFetch;
      cleanup.fetchRestored = true;
    }
    if (fixture !== null) {
      try { writeFileSync(fixture.stopPath, 'stop'); } catch { /* best effort */ }
      try {
        const exit = await Promise.race([
          fixture.exited,
          new Promise(resolve => setTimeout(() => resolve(null), 3_000)),
        ]);
        cleanup.fixtureExited = exit !== null;
        if (exit === null && fixture.child.exitCode === null) fixture.kill();
      } catch { /* best effort */ }
    }
    if (system !== null && secrets.length > 0) {
      try {
        const deadline = Date.now() + 3_000;
        let residual = null;
        while (Date.now() < deadline) {
          const listed = await system.listWindows();
          residual = listed.windows.filter(item => item.title?.startsWith('Native Fovea Dynamic ')).length;
          if (residual === 0) break;
          await sleep(80);
        }
        cleanup.residualFixtureWindows = residual;
      } catch { /* backend may already be unavailable */ }
    }
    try { await backend?.stopBackend(); cleanup.backendStopped = true; } catch { /* best effort */ }
    try { rmSync(temp, { recursive: true, force: true }); cleanup.tempRemoved = true; } catch { /* best effort */ }
    if (!opts.replayOnly && !opts.offlineOnly) {
      try {
        const path = join(opts.outDir, 'cleanup.json');
        writeJson(path, cleanup);
        const summaryPath = join(opts.outDir, 'summary.json');
        const summary = JSON.parse(readFileSync(summaryPath, 'utf8'));
        summary.cleanup = cleanup;
        const cleanupOk = cleanup.fixtureExited === true && cleanup.residualFixtureWindows === 0
          && cleanup.backendStopped === true && cleanup.fetchRestored === true && cleanup.tempRemoved === true;
        if (summary.status !== 'FAIL' && !cleanupOk) summary.status = 'FAIL';
        writeJson(summaryPath, summary);
        if (summary.status === 'FAIL') process.exitCode = 1;
      } catch { /* best effort */ }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ status: 'FAIL', error: safeError(error, process.env?.GLM_API_KEY) }));
    process.exitCode = 1;
  });
}
