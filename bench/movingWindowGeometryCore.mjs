import {
  isSmallerThanFrame,
  windowRectMatchesTarget,
  windowTargetPixels,
} from './windowedGeometryCore.mjs';

export { windowTargetPixels };

export const MOVING_WINDOW_TARGETS = Object.freeze({
  initial: Object.freeze({ x: 60 / 2560, y: 60 / 1600, width: 1100 / 2560, height: 720 / 1600 }),
  moved: Object.freeze({ x: 400 / 2560, y: 180 / 1600, width: 1280 / 2560, height: 800 / 1600 }),
});

/** Convert a normalized UIA window rectangle into the production frame crop envelope. */
export function normalizedRectToFrameCrop(rect, frameWidth, frameHeight) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
      !Number.isInteger(frameWidth) || !Number.isInteger(frameHeight) ||
      frameWidth < 1 || frameHeight < 1 || rect.width <= 0 || rect.height <= 0) {
    throw new TypeError('invalid normalized window rectangle or frame size');
  }
  return {
    x0: Math.max(0, Math.floor(rect.x * frameWidth)),
    y0: Math.max(0, Math.floor(rect.y * frameHeight)),
    x1: Math.min(frameWidth, Math.ceil((rect.x + rect.width) * frameWidth)),
    y1: Math.min(frameHeight, Math.ceil((rect.y + rect.height) * frameHeight)),
  };
}

/** Both actual UIA rectangles must match their targets and represent a real move/resize. */
export function movingWindowGeometryMatches(actualInitial, actualMoved, frameSize) {
  if (!frameSize || !Number.isInteger(frameSize.width) || !Number.isInteger(frameSize.height) ||
      frameSize.width < 1 || frameSize.height < 1) return false;
  if (!windowRectMatchesTarget(actualInitial, MOVING_WINDOW_TARGETS.initial) ||
      !windowRectMatchesTarget(actualMoved, MOVING_WINDOW_TARGETS.moved)) return false;
  const initialCrop = normalizedRectToFrameCrop(actualInitial, frameSize.width, frameSize.height);
  const movedCrop = normalizedRectToFrameCrop(actualMoved, frameSize.width, frameSize.height);
  return isSmallerThanFrame({ width: initialCrop.x1 - initialCrop.x0, height: initialCrop.y1 - initialCrop.y0 }, frameSize) &&
    isSmallerThanFrame({ width: movedCrop.x1 - movedCrop.x0, height: movedCrop.y1 - movedCrop.y0 }, frameSize) &&
    (initialCrop.x0 !== movedCrop.x0 || initialCrop.y0 !== movedCrop.y0 ||
      initialCrop.x1 !== movedCrop.x1 || initialCrop.y1 !== movedCrop.y1);
}

/** Physical screen-pixel clicks must all fall inside the active window rectangle. */
export function clicksWithinWindow(clicks, windowPixels, tolerance = 2) {
  if (!Array.isArray(clicks) || clicks.length === 0 || !windowPixels ||
      !Number.isFinite(tolerance) || tolerance < 0) return false;
  return clicks.every(click => click && Number.isFinite(click.x) && Number.isFinite(click.y) &&
    click.x >= windowPixels.x - tolerance && click.x <= windowPixels.x + windowPixels.width + tolerance &&
    click.y >= windowPixels.y - tolerance && click.y <= windowPixels.y + windowPixels.height + tolerance);
}

/** Production grounding/OCR ROI requests may upscale a window by 2x with 2px rounding tolerance. */
export function vlmImageFitsWindowEnvelope(image, windowPixels, upscale = 2, tolerance = 2) {
  if (!image || !windowPixels || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
      image.width < 1 || image.height < 1 || !Number.isFinite(upscale) || upscale < 1 ||
      !Number.isFinite(tolerance) || tolerance < 0) return false;
  return image.width <= windowPixels.width * upscale + tolerance &&
    image.height <= windowPixels.height * upscale + tolerance;
}
