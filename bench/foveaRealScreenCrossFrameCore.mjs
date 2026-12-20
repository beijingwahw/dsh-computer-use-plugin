// Geometry, argument and saved-fixture validation for the real-screen FoveaFocus
// probe. No network, clock, credentials, screen capture or model calls.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

const ROOT = resolve(import.meta.dirname, '..');
const DEFAULT_OUT_DIR = resolve(ROOT, 'bench/evidence/fovea-focus-real-screen-cross-frame-no-local-real-ab');
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function parseArgs(argv) {
  const out = {
    outDir: DEFAULT_OUT_DIR,
    outDirExplicit: false,
    runs: 3,
    model: 'glm-4v-flash',
    timeoutMs: 60_000,
    replayOnly: false,
    offlineOnly: false,
    ocrAnchors: false,
    replayFrom: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--out-dir') { out.outDir = resolve(argv[++i]); out.outDirExplicit = true; }
    else if (arg === '--runs') out.runs = Number(argv[++i]);
    else if (arg === '--model') out.model = argv[++i];
    else if (arg === '--timeout-ms') out.timeoutMs = Number(argv[++i]);
    else if (arg === '--replay-only') out.replayOnly = true;
    else if (arg === '--offline-only') out.offlineOnly = true;
    else if (arg === '--ocr-anchors') out.ocrAnchors = true;
    else if (arg === '--replay-from') out.replayFrom = resolve(argv[++i]);
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (out.replayOnly && out.offlineOnly) throw new Error('--replay-only and --offline-only are mutually exclusive');
  if (out.replayFrom !== null && !out.replayOnly) throw new Error('--replay-from requires --replay-only');
  if (!Number.isInteger(out.runs) || out.runs < 1 || out.runs > 10) throw new Error('--runs must be 1..10');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000 || out.timeoutMs > 180_000) throw new Error('--timeout-ms must be 1000..180000');
  if (typeof out.model !== 'string' || out.model.trim() === '') throw new Error('--model must be nonempty');
  out.model = out.model.trim();
  return out;
}

function validRect(rect) {
  return Boolean(rect) && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(rect[key]))
    && rect.width > 0 && rect.height > 0;
}

export function validBox(box) {
  return Boolean(box) && ['x0', 'y0', 'x1', 'y1'].every(key => Number.isFinite(box[key]))
    && box.x1 > box.x0 && box.y1 > box.y0;
}

export async function visibleInkBox(image, controlBox) {
  if (!validBox(controlBox)) return null;
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  if (!info.width || !info.height || !info.channels) return null;
  const x0 = Math.max(0, Math.floor(controlBox.x0));
  const y0 = Math.max(0, Math.floor(controlBox.y0));
  const x1 = Math.min(info.width, Math.ceil(controlBox.x1));
  const y1 = Math.min(info.height, Math.ceil(controlBox.y1));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const offset = (y * info.width + x) * info.channels;
      const darkest = Math.max(data[offset] ?? 255, data[offset + 1] ?? 255, data[offset + 2] ?? 255);
      if (darkest >= 128) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + 1);
      maxY = Math.max(maxY, y + 1);
    }
  }
  return Number.isFinite(minX) && Number.isFinite(minY) && maxX > minX && maxY > minY
    ? { x0: minX, y0: minY, x1: maxX, y1: maxY }
    : null;
}

export function frameCropBox(windowRect, frameWidth, frameHeight, screenWidth, screenHeight) {
  if (!validRect(windowRect) || ![frameWidth, frameHeight, screenWidth, screenHeight].every(Number.isFinite)
      || frameWidth < 1 || frameHeight < 1 || screenWidth < 1 || screenHeight < 1) return null;
  const sx = frameWidth / screenWidth;
  const sy = frameHeight / screenHeight;
  const x0 = Math.max(0, Math.floor(windowRect.x * sx));
  const y0 = Math.max(0, Math.floor(windowRect.y * sy));
  const x1 = Math.min(frameWidth, Math.ceil((windowRect.x + windowRect.width) * sx));
  const y1 = Math.min(frameHeight, Math.ceil((windowRect.y + windowRect.height) * sy));
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

export function relativeTargetBox(targetRect, windowRect, crop, frameWidth, frameHeight, screenWidth, screenHeight) {
  if (!validRect(targetRect) || !validRect(windowRect) || !validBox(crop)
      || ![frameWidth, frameHeight, screenWidth, screenHeight].every(Number.isFinite)
      || frameWidth < 1 || frameHeight < 1 || screenWidth < 1 || screenHeight < 1) return null;
  const sx = frameWidth / screenWidth;
  const sy = frameHeight / screenHeight;
  const x0 = targetRect.x * sx - crop.x0;
  const y0 = targetRect.y * sy - crop.y0;
  const x1 = (targetRect.x + targetRect.width) * sx - crop.x0;
  const y1 = (targetRect.y + targetRect.height) * sy - crop.y0;
  return x1 > x0 && y1 > y0 ? { x0, y0, x1, y1 } : null;
}

export function candidatePayload() {
  return [
    { label: 'TARGET', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 0.98, role: '', source: 'uia' },
    { label: 'OCCLUDED', bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 0.98, role: '', source: 'uia' },
  ];
}

function fixtureFile(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]+$/.test(value) && !value.startsWith('.');
}

export async function loadCases(outDir) {
  const manifest = JSON.parse(readFileSync(join(outDir, 'fixture-manifest.json'), 'utf8'));
  if (!Array.isArray(manifest) || manifest.length === 0) throw new Error('real-screen fixture manifest is empty');
  const cases = [];
  for (const item of manifest) {
    if (item.family !== 'real-screen-dynamic' || !Number.isInteger(item.targetDeltaPx) || item.targetDeltaPx < 0) {
      throw new Error(`invalid real-screen fixture case: ${String(item.caseId)}`);
    }
    if (!fixtureFile(item.priorFile) || !fixtureFile(item.currentFile) || !fixtureFile(item.groundTruthFile)) {
      throw new Error(`invalid real-screen fixture file name: ${item.caseId}`);
    }
    const priorImage = readFileSync(join(outDir, 'fixtures', item.priorFile));
    const currentImage = readFileSync(join(outDir, 'fixtures', item.currentFile));
    const truthPath = join(outDir, 'fixtures', item.groundTruthFile);
    const truth = JSON.parse(readFileSync(truthPath, 'utf8'));
    if (sha256(priorImage) !== item.priorFrameSha256 || sha256(currentImage) !== item.currentFrameSha256
        || sha256(readFileSync(truthPath)) !== item.groundTruthSha256) {
      throw new Error(`real-screen fixture hash mismatch: ${item.caseId}`);
    }
    if (!validBox(truth.priorTarget) || !validBox(truth.target)
        || !Number.isInteger(truth.width) || !Number.isInteger(truth.height)
        || truth.width < 1 || truth.height < 1) {
      throw new Error(`real-screen fixture truth is invalid: ${item.caseId}`);
    }
    const priorVisibleTarget = validBox(truth.priorVisibleTarget)
      ? truth.priorVisibleTarget
      : await visibleInkBox(priorImage, truth.priorTarget);
    const visibleTarget = validBox(truth.visibleTarget)
      ? truth.visibleTarget
      : await visibleInkBox(currentImage, truth.target);
    if (!priorVisibleTarget || !visibleTarget) {
      throw new Error(`real-screen visible-text truth is unavailable: ${item.caseId}`);
    }
    cases.push({
      id: item.caseId,
      family: item.family,
      delta: item.targetDeltaPx,
      priorImage,
      currentImage,
      priorTarget: { id: 'target', label: 'TARGET', bbox: truth.priorTarget },
      target: { id: 'target', label: 'TARGET', bbox: truth.target },
      priorVisibleTarget: { id: 'target-visible', label: 'TARGET', bbox: priorVisibleTarget },
      visibleTarget: { id: 'target-visible', label: 'TARGET', bbox: visibleTarget },
      width: truth.width,
      height: truth.height,
      sceneLabel: 'real screen dynamic fixture',
      uiaPayload: candidatePayload,
      priorFrameSha256: item.priorFrameSha256,
      currentFrameSha256: item.currentFrameSha256,
      groundTruthSha256: item.groundTruthSha256,
    });
  }
  return cases;
}
