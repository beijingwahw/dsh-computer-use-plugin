import {
  isSmallerThanFrame,
  isValidNormalizedRect,
  windowRectMatchesTarget,
  windowTargetPixels,
} from './windowedGeometryCore.mjs';

export const DUAL_NOTEPAD_TARGETS = Object.freeze({
  target: Object.freeze({ x: 0.04, y: 0.08, width: 0.24, height: 0.30 }),
  decoy: Object.freeze({ x: 0.42, y: 0.10, width: 0.50, height: 0.62 }),
});

/** Convert a validated normalized rectangle into integer frame pixels. */
export function normalizedRectToFramePixels(rect, frameWidth, frameHeight) {
  return windowTargetPixels(rect, frameWidth, frameHeight);
}

/** True only when two valid normalized rectangles have no positive-area intersection. */
export function rectsAreDisjoint(a, b) {
  if (!isValidNormalizedRect(a) || !isValidNormalizedRect(b)) return false;
  return a.x + a.width <= b.x || b.x + b.width <= a.x ||
    a.y + a.height <= b.y || b.y + b.height <= a.y;
}

/**
 * The decoy full-window image must be larger than the target's production
 * 2x ROI envelope in both dimensions, so accepting it as a target request
 * would violate the probe's window-scope evidence gate.
 */
export function decoyExceedsTargetRoiEnvelope(targetPixels, decoyPixels, upscale = 2, tolerance = 2) {
  if (!targetPixels || !decoyPixels || !Number.isFinite(upscale) || upscale < 1 ||
      !Number.isFinite(tolerance) || tolerance < 0) return false;
  const tw = targetPixels.width;
  const th = targetPixels.height;
  const dw = decoyPixels.width;
  const dh = decoyPixels.height;
  if (![tw, th, dw, dh].every(Number.isInteger) || tw < 1 || th < 1 || dw < 1 || dh < 1) return false;
  return dw > tw * upscale + tolerance && dh > th * upscale + tolerance;
}

/** Select the original target HWND and the sole same-process, same-title peer. */
export function selectDualNotepadWindows(windows, targetWindowId, fileName) {
  if (!Array.isArray(windows) || typeof targetWindowId !== 'string' || targetWindowId === '' ||
      typeof fileName !== 'string' || fileName === '') return null;
  const target = windows.find(item => item?.window_id === targetWindowId &&
    typeof item.title === 'string' && item.title.includes(fileName));
  if (!target) return null;
  const peers = windows.filter(item => item?.window_id !== targetWindowId &&
    item?.process_id === target.process_id && typeof item.title === 'string' && item.title.includes(fileName));
  if (windows.length !== 2 || peers.length !== 1) return null;
  return { target, decoy: peers[0] };
}

/** Validate both actual UIA rectangles against the dual-window fixture contract. */
export function dualWindowGeometryMatches(actualTarget, actualDecoy, frameSize) {
  if (!frameSize || !Number.isInteger(frameSize.width) || !Number.isInteger(frameSize.height) ||
      frameSize.width < 1 || frameSize.height < 1) return false;
  if (!windowRectMatchesTarget(actualTarget, DUAL_NOTEPAD_TARGETS.target) ||
      !windowRectMatchesTarget(actualDecoy, DUAL_NOTEPAD_TARGETS.decoy) ||
      !rectsAreDisjoint(actualTarget, actualDecoy)) return false;
  const targetPixels = normalizedRectToFramePixels(actualTarget, frameSize.width, frameSize.height);
  const decoyPixels = normalizedRectToFramePixels(actualDecoy, frameSize.width, frameSize.height);
  return isSmallerThanFrame(targetPixels, frameSize) &&
    isSmallerThanFrame(decoyPixels, frameSize) &&
    decoyExceedsTargetRoiEnvelope(targetPixels, decoyPixels);
}
