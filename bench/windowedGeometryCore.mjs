export const WINDOWED_TARGETS = Object.freeze({
  source: Object.freeze({ x: 0.08, y: 0.08, width: 0.52, height: 0.68 }),
  edge: Object.freeze({ x: 0.22, y: 0.14, width: 0.62, height: 0.70 }),
  result: Object.freeze({ x: 0.12, y: 0.10, width: 0.55, height: 0.70 }),
});

export function isValidNormalizedRect(rect) {
  return rect !== null && typeof rect === 'object' &&
    Number.isFinite(rect.x) && Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) && Number.isFinite(rect.height) &&
    rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= 1 && rect.y + rect.height <= 1;
}

export function windowTargetPixels(target, screenWidth, screenHeight) {
  if (!isValidNormalizedRect(target) || !Number.isInteger(screenWidth) || !Number.isInteger(screenHeight) ||
      screenWidth < 1 || screenHeight < 1) {
    throw new TypeError('invalid window target or screen size');
  }
  return {
    x: Math.round(target.x * screenWidth),
    y: Math.round(target.y * screenHeight),
    width: Math.round(target.width * screenWidth),
    height: Math.round(target.height * screenHeight),
  };
}

export function windowRectMatchesTarget(actual, target, tolerance = 0.02) {
  if (!isValidNormalizedRect(actual) || !isValidNormalizedRect(target) ||
      !Number.isFinite(tolerance) || tolerance < 0) return false;
  return actual.x > 0 && actual.y > 0 && actual.width < 1 && actual.height < 1 &&
    Math.abs(actual.x - target.x) <= tolerance &&
    Math.abs(actual.y - target.y) <= tolerance &&
    Math.abs(actual.width - target.width) <= tolerance &&
    Math.abs(actual.height - target.height) <= tolerance;
}

export function isSmallerThanFrame(size, frameSize) {
  return size !== null && typeof size === 'object' && frameSize !== null && typeof frameSize === 'object' &&
    Number.isInteger(size.width) && Number.isInteger(size.height) &&
    Number.isInteger(frameSize.width) && Number.isInteger(frameSize.height) &&
    size.width > 0 && size.height > 0 && frameSize.width > 0 && frameSize.height > 0 &&
    size.width < frameSize.width && size.height < frameSize.height;
}

export function imagesContainFullFrame(images, frameSize) {
  if (!Array.isArray(images) || frameSize === null || typeof frameSize !== 'object') return false;
  return images.some(image => image?.width === frameSize.width && image?.height === frameSize.height);
}
