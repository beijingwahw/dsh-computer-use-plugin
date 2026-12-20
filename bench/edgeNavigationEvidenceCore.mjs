const EXPECTED_ACTIONS = Object.freeze([
  { kind: 'hotkey', keys: ['ctrl', 't'] },
  { kind: 'hotkey', keys: ['ctrl', 'l'] },
  { kind: 'type' },
  { kind: 'hotkey', keys: ['enter'] },
  { kind: 'hotkey', keys: ['ctrl', 'l'] },
  { kind: 'type' },
  { kind: 'hotkey', keys: ['enter'] },
  { kind: 'hotkey', keys: ['alt', 'left'] },
  { kind: 'hotkey', keys: ['alt', 'right'] },
  { kind: 'hotkey', keys: ['ctrl', 'r'] },
]);

function validWindowId(value) {
  return typeof value === 'string' && /^win32:[1-9][0-9]{0,9}$/.test(value);
}

function sameKeys(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    actual.every((key, index) => String(key).toLowerCase() === expected[index]);
}

/** Require the exact production action chain for new-tab navigation, history traversal and reload. */
export function navigationActionTimeline(input = {}) {
  if (input === null || typeof input !== 'object') return null;
  const { hotkeyDispatches, typeDispatches, clickDispatches, scrollDispatches, targetWindowId, twoUrl, threeUrl } = input;
  if (!validWindowId(targetWindowId) || typeof twoUrl !== 'string' || typeof threeUrl !== 'string' ||
      !Array.isArray(hotkeyDispatches) || !Array.isArray(typeDispatches) ||
      !Array.isArray(clickDispatches) || !Array.isArray(scrollDispatches) ||
      clickDispatches.length !== 0 || scrollDispatches.length !== 0) return null;
  const actions = [
    ...hotkeyDispatches.map(item => ({ at: item?.at, kind: 'hotkey', keys: item?.keys, foreground: item?.foreground })),
    ...typeDispatches.map(item => ({ at: item?.at, kind: 'type', text: item?.text, foreground: item?.foreground })),
  ].sort((a, b) => a.at - b.at);
  if (actions.length !== EXPECTED_ACTIONS.length) return null;
  let typeIndex = 0;
  for (let index = 0; index < EXPECTED_ACTIONS.length; index++) {
    const actual = actions[index];
    const expected = EXPECTED_ACTIONS[index];
    if (typeof actual.at !== 'number' || !Number.isFinite(actual.at) || actual.kind !== expected.kind ||
        actual.foreground?.windowId !== targetWindowId) return null;
    if (index > 0 && actual.at <= actions[index - 1].at) return null;
    if (expected.kind === 'hotkey' && !sameKeys(actual.keys, expected.keys)) return null;
    if (expected.kind === 'type') {
      const expectedText = typeIndex++ === 0 ? twoUrl : threeUrl;
      if (actual.text !== expectedText) return null;
    }
  }
  return {
    firstActionAt: actions[0].at,
    lastActionAt: actions[actions.length - 1].at,
    actions: actions.map(action => action.kind === 'hotkey'
      ? { kind: 'hotkey', keys: action.keys.map(key => String(key).toLowerCase()) }
      : { kind: 'type', text: action.text }),
  };
}

/** Independent server truth: initial page, two navigations, back, forward and a real reload. */
export function navigationServerEvidenceMatches(state) {
  if (state === null || typeof state !== 'object' || state.ready !== true || !Array.isArray(state.events)) return false;
  const shown = state.events.filter(event => event?.event === 'pageshow' &&
    ['/one', '/two', '/three'].includes(event.path));
  const paths = shown.map(event => event.path);
  const expected = ['/one', '/two', '/three', '/two', '/three', '/three'];
  if (paths.length !== expected.length || paths.some((path, index) => path !== expected[index])) return false;
  if (shown.some((event, index) => !Number.isInteger(event.seq) || event.seq <= 0 ||
      (index > 0 && event.seq <= shown[index - 1].seq))) return false;
  if (shown[shown.length - 1]?.navigationType !== 'reload') return false;
  if (!Number.isInteger(state.maxHistoryLength) || state.maxHistoryLength < 2) return false;
  const counts = state.requestCounts;
  if (counts === null || typeof counts !== 'object' ||
      !Number.isInteger(counts['/one']) || counts['/one'] < 1 ||
      !Number.isInteger(counts['/two']) || counts['/two'] < 1 ||
      !Number.isInteger(counts['/three']) || counts['/three'] < 2) return false;
  const threeEvents = shown.filter(event => event.path === '/three');
  const beforeReload = threeEvents[threeEvents.length - 2]?.requestCounts?.['/three'];
  const afterReload = threeEvents[threeEvents.length - 1]?.requestCounts?.['/three'];
  return Number.isInteger(beforeReload) && Number.isInteger(afterReload) && afterReload > beforeReload;
}

/** CDP observations must show the initial tab, a distinct new tab, and the exact visible-page sequence. */
export function navigationObservationMatches(observations, initialTargetId) {
  if (!Array.isArray(observations) || observations.length === 0 || typeof initialTargetId !== 'string') return false;
  const known = [];
  for (const item of observations) {
    const path = item?.activePath;
    if (!['/one', '/two', '/three'].includes(path)) continue;
    const navigationType = item?.activeNavigationType;
    const previous = known[known.length - 1];
    if (!previous || previous.activePath !== path ||
        (navigationType === 'reload' && previous.activeNavigationType !== 'reload')) {
      known.push({ activePath: path, activeNavigationType: navigationType });
    }
  }
  const paths = known.map(item => item.activePath);
  const expected = ['/one', '/two', '/three', '/two', '/three', '/three'];
  if (paths.length !== expected.length || paths.some((path, index) => path !== expected[index])) return false;
  const final = observations[observations.length - 1];
  const initial = observations[0];
  return initial?.activeTargetId === initialTargetId && initial?.targetCount === 1 &&
    final?.activeTargetId !== initialTargetId && final?.targetCount === 2 &&
    final?.activePath === '/three' && final?.activeNavigationType === 'reload' &&
    Array.isArray(final.pages) && final.pages.some(page => page.targetId === initialTargetId && page.path === '/one') &&
    Array.isArray(final.pages) && final.pages.some(page => page.targetId === final.activeTargetId && page.path === '/three');
}

/** VLM may only see the exact Edge window and must observe both sides of the navigation chain. */
export function navigationVlmScopeMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { requests, targetWindowId, frameSize, firstActionAt, lastActionAt } = input;
  if (!validWindowId(targetWindowId) || !Array.isArray(requests) || requests.length === 0 ||
      typeof firstActionAt !== 'number' || !Number.isFinite(firstActionAt) ||
      typeof lastActionAt !== 'number' || !Number.isFinite(lastActionAt) ||
      !frameSize || !Number.isFinite(frameSize.width) || !Number.isFinite(frameSize.height) ||
      frameSize.width <= 0 || frameSize.height <= 0) return false;
  const frameArea = frameSize.width * frameSize.height;
  return requests.every(request => request?.windowId === targetWindowId && request?.image &&
    Number.isFinite(request.image.width) && Number.isFinite(request.image.height) &&
    request.image.width > 0 && request.image.height > 0 && request.image.width * request.image.height < frameArea &&
    typeof request.at === 'number' && Number.isFinite(request.at)) &&
    requests.some(request => request.at < firstActionAt) && requests.some(request => request.at > lastActionAt);
}

export function navigationCleanupMatches(cleanup) {
  return cleanup !== null && typeof cleanup === 'object' && Array.isArray(cleanup.remaining) && cleanup.remaining.length === 0;
}

export function navigationEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return null;
  const timeline = navigationActionTimeline(input);
  return timeline !== null && navigationServerEvidenceMatches(input.serverState) &&
    navigationObservationMatches(input.observations, input.initialTargetId) &&
    navigationVlmScopeMatches({ ...input, firstActionAt: timeline.firstActionAt, lastActionAt: timeline.lastActionAt }) &&
    navigationCleanupMatches(input.cleanup);
}
