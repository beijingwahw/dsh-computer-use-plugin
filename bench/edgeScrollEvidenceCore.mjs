const SCROLL_DIRECTION = 'down';
const SCROLL_AMOUNT = 1000;

function validWindowId(value) {
  return typeof value === 'string' && /^win32:[1-9][0-9]{0,9}$/.test(value);
}

function pointWithinRect(point, rect) {
  if (!point || !rect) return false;
  const values = [point.x, point.y, rect.x, rect.y, rect.width, rect.height];
  if (!values.every(value => typeof value === 'number' && Number.isFinite(value))) return false;
  return rect.width > 0 && rect.height > 0 &&
    point.x >= rect.x && point.x <= rect.x + rect.width &&
    point.y >= rect.y && point.y <= rect.y + rect.height;
}

/** Require exactly one production scroll followed by one production click on the target window. */
export function scrollActionTimeline(input = {}) {
  if (input === null || typeof input !== 'object') return null;
  const { scrollDispatches, clickDispatches, typeDispatches, hotkeyDispatches, targetWindowId, windowRect } = input;
  if (!validWindowId(targetWindowId) || !Array.isArray(scrollDispatches) || !Array.isArray(clickDispatches) ||
      !Array.isArray(typeDispatches) || !Array.isArray(hotkeyDispatches)) return null;
  if (typeDispatches.length !== 0 || hotkeyDispatches.length !== 0) return null;
  const scrolls = scrollDispatches.filter(item => item?.direction === SCROLL_DIRECTION && item?.amount === SCROLL_AMOUNT &&
    item?.foreground?.windowId === targetWindowId);
  const clicks = clickDispatches.filter(item => item?.foreground?.windowId === targetWindowId &&
    pointWithinRect(item?.normalized, windowRect));
  if (scrolls.length !== 1 || clicks.length !== 1) return null;
  const scroll = scrolls[0];
  const click = clicks[0];
  if (typeof scroll.at !== 'number' || !Number.isFinite(scroll.at) ||
      typeof click.at !== 'number' || !Number.isFinite(click.at) || scroll.at >= click.at) return null;
  return { scrollAt: scroll.at, clickAt: click.at, direction: SCROLL_DIRECTION, amount: SCROLL_AMOUNT };
}

/** Independent loopback HTTP truth: the button was hidden initially, revealed by scrolling, then clicked once. */
export function scrollWorldEvidenceMatches(state) {
  if (state === null || typeof state !== 'object') return false;
  const events = Array.isArray(state.events) ? state.events : [];
  const readyIndex = events.indexOf('ready');
  const scrollIndex = events.indexOf('scroll');
  const applyIndex = events.indexOf('apply');
  return state.ready === true && state.initialButtonVisible === false &&
    Number.isInteger(state.scrollCount) && state.scrollCount > 0 &&
    typeof state.maxScrollY === 'number' && Number.isFinite(state.maxScrollY) && state.maxScrollY > 0 &&
    state.buttonVisible === true && state.applied === true && state.done === true && state.applyCount === 1 &&
    typeof state.applyScrollY === 'number' && Number.isFinite(state.applyScrollY) && state.applyScrollY > 0 &&
    state.applyButtonVisible === true && readyIndex >= 0 && scrollIndex > readyIndex && applyIndex > scrollIndex;
}

/** VLM may only see the exact Edge window, never the full frame, and must observe both sides of the scroll. */
export function scrollVlmScopeMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { requests, targetWindowId, frameSize, scrollAt } = input;
  if (!validWindowId(targetWindowId) || !Array.isArray(requests) || requests.length === 0 ||
      typeof scrollAt !== 'number' || !Number.isFinite(scrollAt) ||
      !frameSize || !Number.isFinite(frameSize.width) || !Number.isFinite(frameSize.height) ||
      frameSize.width <= 0 || frameSize.height <= 0) return false;
  const frameArea = frameSize.width * frameSize.height;
  return requests.every(request => request?.windowId === targetWindowId &&
    request?.image && Number.isFinite(request.image.width) && Number.isFinite(request.image.height) &&
    request.image.width > 0 && request.image.height > 0 && request.image.width * request.image.height < frameArea &&
    typeof request.at === 'number' && Number.isFinite(request.at)) &&
    requests.some(request => request.at < scrollAt) && requests.some(request => request.at > scrollAt);
}

export function scrollCleanupMatches(cleanup) {
  return cleanup !== null && typeof cleanup === 'object' && Array.isArray(cleanup.remaining) && cleanup.remaining.length === 0;
}

export function scrollEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const timeline = scrollActionTimeline(input);
  return timeline !== null && scrollWorldEvidenceMatches(input.worldState) &&
    scrollVlmScopeMatches({ ...input, scrollAt: timeline.scrollAt }) && scrollCleanupMatches(input.cleanup);
}
