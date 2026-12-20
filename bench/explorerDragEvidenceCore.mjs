function validExpected(expected) {
  return expected !== null && typeof expected === 'object' &&
    Number.isInteger(expected.bytes) && expected.bytes > 0 &&
    typeof expected.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(expected.sha256) &&
    typeof expected.text === 'string';
}

function exactFile(file, expected) {
  return file !== null && typeof file === 'object' && file.exists === true &&
    Number.isInteger(file.size) && file.size === expected.bytes &&
    typeof file.sha256 === 'string' && file.sha256.toLowerCase() === expected.sha256.toLowerCase() &&
    file.text === expected.text;
}

function absentFile(file) {
  return file !== null && typeof file === 'object' && file.exists === false;
}

/** Validate independent filesystem truth before and after an Explorer drag move. */
export function dragFileEvidenceMatches(initialTruth, finalTruth, expected) {
  if (!validExpected(expected)) return false;
  return exactFile(initialTruth?.source, expected) && absentFile(initialTruth?.destination) &&
    absentFile(finalTruth?.source) && exactFile(finalTruth?.destination, expected);
}

function validPixels(rect) {
  return rect !== null && typeof rect === 'object' &&
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.width > 0 && rect.height > 0;
}

function pointInside(point, rect, tolerance) {
  return point !== null && typeof point === 'object' &&
    Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance &&
    point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance;
}

function validSize(size) {
  return size !== null && typeof size === 'object' &&
    Number.isFinite(size.width) && Number.isFinite(size.height) &&
    size.width > 0 && size.height > 0;
}

/** Every physical drag must move between two points inside the active window. */
export function dragPathWithinWindow(drags, windowPixels, tolerance = 2) {
  if (!Array.isArray(drags) || drags.length === 0 || !validPixels(windowPixels) ||
      !Number.isFinite(tolerance) || tolerance < 0) return false;
  return drags.every(drag => {
    if (!drag || !pointInside(drag.start, windowPixels, tolerance) ||
        !pointInside(drag.end, windowPixels, tolerance)) return false;
    return Math.hypot(drag.end.x - drag.start.x, drag.end.y - drag.start.y) > tolerance;
  });
}

function normalizedRectPixels(rect, screenSize) {
  if (rect === null || typeof rect !== 'object' ||
      ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
      rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0 ||
      rect.x + rect.width > 1 || rect.y + rect.height > 1 ||
      !screenSize || !Number.isInteger(screenSize.width) || !Number.isInteger(screenSize.height) ||
      screenSize.width < 1 || screenSize.height < 1) return null;
  const x0 = Math.floor(rect.x * screenSize.width);
  const y0 = Math.floor(rect.y * screenSize.height);
  const x1 = Math.ceil((rect.x + rect.width) * screenSize.width);
  const y1 = Math.ceil((rect.y + rect.height) * screenSize.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** At least one physical drag must start on the UIA source and end on the UIA destination. */
export function dragEndpointsMatchElements(drags, sourceRect, destinationRect, screenSize, tolerance = 4) {
  if (!Array.isArray(drags) || drags.length === 0 || !Number.isFinite(tolerance) || tolerance < 0) return false;
  const source = normalizedRectPixels(sourceRect, screenSize);
  const destination = normalizedRectPixels(destinationRect, screenSize);
  if (!source || !destination) return false;
  return drags.some(drag => drag && pointInside(drag.start, source, tolerance) &&
    pointInside(drag.end, destination, tolerance));
}

/** All VLM images must fit the window's 2x envelope and have less area than the frame. */
export function dragVlmScopeMatches(images, windowPixels, frameSize) {
  if (!Array.isArray(images) || images.length === 0 || !validSize(windowPixels) ||
      !frameSize || !Number.isInteger(frameSize.width) || !Number.isInteger(frameSize.height) ||
      frameSize.width < 1 || frameSize.height < 1) return false;
  return images.every(image => image && Number.isInteger(image.width) && Number.isInteger(image.height) &&
    image.width > 0 && image.height > 0 &&
    image.width <= windowPixels.width * 2 + 2 && image.height <= windowPixels.height * 2 + 2 &&
    image.width * image.height < frameSize.width * frameSize.height);
}

/** Cleanup evidence must name the exact probe HWND and forbid process killing. */
export function dragCleanupMatches(cleanup) {
  return cleanup !== null && typeof cleanup === 'object' &&
    typeof cleanup.targetWindowId === 'string' && /^win32:[1-9][0-9]{0,9}$/.test(cleanup.targetWindowId) &&
    Array.isArray(cleanup.residualWindows) && cleanup.residualWindows.length === 0 &&
    cleanup.method === 'post-message-wm-close' && cleanup.killedExplorer === false;
}

/** Validate file truth, policy drag, physical geometry, VLM scope, foreground and cleanup together. */
export function dragEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { initialTruth, finalTruth, expected, actions, drags, windowPixels, sourceRect,
    destinationRect, screenSize, images, frameSize, cleanup } = input;
  if (!dragFileEvidenceMatches(initialTruth, finalTruth, expected) ||
      !Array.isArray(actions) || !actions.some(action => typeof action === 'string' &&
        /^drag:proof(?:\.txt)?$/i.test(action)) ||
      actions.some(action => typeof action === 'string' && /^hotkey:ctrl\+[xv]$/i.test(action)) ||
      !dragPathWithinWindow(drags, windowPixels) ||
      !dragEndpointsMatchElements(drags, sourceRect, destinationRect, screenSize) ||
      !dragVlmScopeMatches(images, input.vlmWindowPixels ?? windowPixels, frameSize) ||
      !dragCleanupMatches(cleanup)) return false;
  return drags.every(drag => drag?.foreground?.windowId === cleanup.targetWindowId);
}
