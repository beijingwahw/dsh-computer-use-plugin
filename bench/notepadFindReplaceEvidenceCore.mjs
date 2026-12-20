function normalizeDocument(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function validExpected(expected) {
  return expected !== null && typeof expected === 'object' &&
    typeof expected.initialText === 'string' && Number.isInteger(expected.initialBytes) && expected.initialBytes > 0 &&
    typeof expected.initialSha256 === 'string' && /^[a-f0-9]{64}$/i.test(expected.initialSha256) &&
    Number.isInteger(expected.bytes) && expected.bytes > 0 &&
    typeof expected.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(expected.sha256) &&
    typeof expected.text === 'string';
}

function exactRead(read, text) {
  return read !== null && typeof read === 'object' && read.status === 'ok' &&
    read.document_name === '文本编辑器' && normalizeDocument(read.text) === normalizeDocument(text);
}

function exactFileState(state, bytes, sha256, text) {
  return state !== null && typeof state === 'object' &&
    Number.isInteger(state.size) && state.size === bytes &&
    typeof state.sha256 === 'string' && state.sha256.toLowerCase() === sha256.toLowerCase() &&
    normalizeDocument(state.text) === normalizeDocument(text);
}

/** Validate independent UIA TextPattern and persistent file truth before and after replace-all. */
export function findReplaceFileEvidenceMatches(initialRead, finalRead, initialFileState, finalFileState, expected) {
  if (!validExpected(expected)) return false;
  return exactRead(initialRead, expected.initialText) &&
    exactFileState(initialFileState, expected.initialBytes, expected.initialSha256, expected.initialText) &&
    exactRead(finalRead, expected.text) &&
    exactFileState(finalFileState, expected.bytes, expected.sha256, expected.text) &&
    Number.isFinite(initialFileState?.mtimeMs) && Number.isFinite(finalFileState?.mtimeMs) &&
    finalFileState.mtimeMs > initialFileState.mtimeMs;
}

/** Locate the ordered policy actions required for Notepad find/replace. */
export function findReplaceActionTimeline(actions) {
  const empty = {
    openReplaceIndex: -1,
    findClickIndex: -1,
    findTypeIndex: -1,
    replaceClickIndex: -1,
    replaceTypeIndex: -1,
    tabIndex: -1,
    openMenuIndex: -1,
    replaceAllIndex: -1,
    closeIndex: -1,
    saveIndex: -1,
  };
  if (!Array.isArray(actions)) return empty;
  const findAfter = (predicate, start) => {
    for (let index = start; index < actions.length; index++) {
      if (typeof actions[index] === 'string' && predicate(actions[index])) return index;
    }
    return -1;
  };
  const openReplaceIndex = findAfter(action => /^hotkey:ctrl\+h$/i.test(action), 0);
  const findClickIndex = findAfter(action => /^click:查找$/i.test(action), openReplaceIndex + 1);
  const findTypeIndex = findAfter(action => /^type:ALPHA$/i.test(action), findClickIndex + 1);
  const replaceClickIndex = findAfter(action => /^click:替换$/i.test(action), findTypeIndex + 1);
  const replaceTypeIndex = findAfter(action => /^type:OMEGA$/i.test(action), replaceClickIndex + 1);
  const tabIndex = findAfter(action => /^hotkey:tab$/i.test(action), replaceTypeIndex + 1);
  const openMenuIndex = findAfter(action => /^hotkey:alt\+down$/i.test(action), tabIndex + 1);
  const replaceAllIndex = findAfter(action => /^hotkey:enter$/i.test(action), openMenuIndex + 1);
  const closeIndex = findAfter(action => /^click:退出查找和替换$/i.test(action), replaceAllIndex + 1);
  const saveIndex = findAfter(action => /^hotkey:ctrl\+s$/i.test(action), closeIndex + 1);
  return { openReplaceIndex, findClickIndex, findTypeIndex, replaceClickIndex, replaceTypeIndex, tabIndex, openMenuIndex, replaceAllIndex, closeIndex, saveIndex };
}

function validNormalizedRect(rect) {
  return rect !== null && typeof rect === 'object' &&
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= 1 && rect.y + rect.height <= 1;
}

function rectInside(inner, outer, tolerance = 0.000001) {
  return validNormalizedRect(inner) && validNormalizedRect(outer) &&
    inner.x >= outer.x - tolerance && inner.y >= outer.y - tolerance &&
    inner.x + inner.width <= outer.x + outer.width + tolerance &&
    inner.y + inner.height <= outer.y + outer.height + tolerance;
}

/** Extract unique UIA controls, preserving the distinction between the replace edit and split button. */
export function findReplaceControls(tree) {
  if (tree === null || typeof tree !== 'object' || tree.fault !== null || !Array.isArray(tree.elements)) return null;
  const elements = tree.elements;
  const one = predicate => {
    const matches = elements.filter(element => element && predicate(element));
    return matches.length === 1 ? matches[0] : null;
  };
  const window = one(element => element.role === 'window' && validNormalizedRect(element.rect));
  const findEdit = one(element => element.role === 'edit' && element.name === '查找' && validNormalizedRect(element.rect));
  const replaceEdit = one(element => element.role === 'edit' && element.name === '替换' && validNormalizedRect(element.rect));
  const replaceSplit = one(element => element.role === 'splitbutton' && element.name === '替换' && validNormalizedRect(element.rect));
  const closeButton = one(element => element.role === 'button' && element.name === '退出查找和替换' && validNormalizedRect(element.rect));
  if (!window || !findEdit || !replaceEdit || !replaceSplit || !closeButton) return null;
  if (![findEdit, replaceEdit, replaceSplit, closeButton].every(element => rectInside(element.rect, window.rect))) return null;
  return { window, findEdit, replaceEdit, replaceSplit, closeButton };
}

function pointInsidePixelRect(point, rect, screenSize, tolerance = 4) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || !validNormalizedRect(rect) ||
      !screenSize || !Number.isInteger(screenSize.width) || !Number.isInteger(screenSize.height) ||
      screenSize.width < 1 || screenSize.height < 1 || !Number.isFinite(tolerance) || tolerance < 0) return false;
  const x0 = Math.floor(rect.x * screenSize.width);
  const y0 = Math.floor(rect.y * screenSize.height);
  const x1 = Math.ceil((rect.x + rect.width) * screenSize.width);
  const y1 = Math.ceil((rect.y + rect.height) * screenSize.height);
  return point.x >= x0 - tolerance && point.x <= x1 + tolerance &&
    point.y >= y0 - tolerance && point.y <= y1 + tolerance;
}

function timelineOrdered(timeline) {
  const indexes = [
    timeline.openReplaceIndex,
    timeline.findClickIndex,
    timeline.findTypeIndex,
    timeline.replaceClickIndex,
    timeline.replaceTypeIndex,
    timeline.tabIndex,
    timeline.openMenuIndex,
    timeline.replaceAllIndex,
    timeline.closeIndex,
    timeline.saveIndex,
  ];
  return indexes.every((value, index) => Number.isInteger(value) && value >= 0 &&
    (index === 0 || value > indexes[index - 1]));
}

/** Validate physical clicks, hotkeys and UIA value receipts against the exact target window. */
export function findReplacePhysicalEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { actions, tree, clicks, hotkeys, types, screenSize, targetWindowId } = input;
  if (!timelineOrdered(findReplaceActionTimeline(actions))) return false;
  const controls = findReplaceControls(tree);
  if (!controls || typeof targetWindowId !== 'string' || !/^win32:[1-9][0-9]{0,9}$/.test(targetWindowId)) return false;
  if (!Array.isArray(clicks) || clicks.length !== 3 || !Array.isArray(hotkeys) || hotkeys.length !== 5 ||
      !Array.isArray(types) || types.length !== 2) return false;
  const expectedClicks = [controls.findEdit, controls.replaceEdit, controls.closeButton];
  if (!clicks.every((click, index) => click?.foreground?.windowId === targetWindowId &&
      pointInsidePixelRect(click, expectedClicks[index].rect, screenSize))) return false;
  const expectedHotkeys = ['ctrl+h', 'tab', 'alt+down', 'enter', 'ctrl+s'];
  if (!hotkeys.every((dispatch, index) => dispatch?.foreground?.windowId === targetWindowId &&
      Array.isArray(dispatch.keys) && dispatch.keys.map(key => String(key).toLowerCase()).join('+') === expectedHotkeys[index])) return false;
  if (hotkeys[1]?.focusAfter?.control_type !== 'SplitButtonControl' ||
      hotkeys[2]?.focusAfter?.control_type !== 'MenuItemControl') return false;
  const expectedTypes = ['ALPHA', 'OMEGA'];
  return types.every((dispatch, index) => dispatch?.foreground?.windowId === targetWindowId &&
    dispatch.expectedWindowId === targetWindowId && dispatch.text === expectedTypes[index] &&
    dispatch.value_match?.available === true && dispatch.value_match?.matched === true);
}

/** All VLM images must fit the window's 2x envelope and have less area than the frame. */
export function findReplaceVlmScopeMatches(images, windowSize, frameSize) {
  if (!Array.isArray(images) || images.length === 0 || !windowSize || !frameSize ||
      !Number.isInteger(windowSize.width) || !Number.isInteger(windowSize.height) ||
      windowSize.width < 1 || windowSize.height < 1 ||
      !Number.isInteger(frameSize.width) || !Number.isInteger(frameSize.height) ||
      frameSize.width < 1 || frameSize.height < 1) return false;
  return images.every(image => image && Number.isInteger(image.width) && Number.isInteger(image.height) &&
    image.width > 0 && image.height > 0 &&
    image.width <= windowSize.width * 2 + 2 && image.height <= windowSize.height * 2 + 2 &&
    image.width * image.height < frameSize.width * frameSize.height);
}

/** Cleanup must close the probe tab, remove probe TabState and preserve user tabs. */
export function findReplaceCleanupMatches(cleanup) {
  if (cleanup === null || typeof cleanup !== 'object' || cleanup.close?.status !== 'ok' ||
      !Array.isArray(cleanup.residualNotepad) || cleanup.residualNotepad.length !== 0) return false;
  const pre = cleanup.preTabStateCleanup;
  const post = cleanup.postTabStateCleanup;
  return pre !== null && typeof pre === 'object' && pre.status === 'ok' &&
    post !== null && typeof post === 'object' && post.status === 'ok' &&
    Array.isArray(pre.user_tabs) && Array.isArray(post.user_tabs) &&
    JSON.stringify(pre.user_tabs) === JSON.stringify(post.user_tabs) &&
    Array.isArray(pre.remaining_probe_state_files) && pre.remaining_probe_state_files.length === 0 &&
    Array.isArray(post.remaining_probe_state_files) && post.remaining_probe_state_files.length === 0;
}

/** Validate document truth, ordered policy actions, physical evidence, VLM scope and cleanup together. */
export function findReplaceEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { initialRead, finalRead, initialFileState, finalFileState, expected, actions, tree,
    clicks, hotkeys, types, screenSize, targetWindowId, images, windowSize, frameSize, cleanup } = input;
  return findReplaceFileEvidenceMatches(initialRead, finalRead, initialFileState, finalFileState, expected) &&
    timelineOrdered(findReplaceActionTimeline(actions)) &&
    findReplacePhysicalEvidenceMatches({ actions, tree, clicks, hotkeys, types, screenSize, targetWindowId }) &&
    findReplaceVlmScopeMatches(images, windowSize, frameSize) &&
    findReplaceCleanupMatches(cleanup);
}
