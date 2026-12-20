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

/** Validate independent UIA TextPattern and persistent file truth before and after opening B. */
export function openFileFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected) {
  if (!validExpected(expected)) return false;
  return exactRead(initialRead, expected.initialText) &&
    exactFileState(initialFileA, expected.initialBytes, expected.initialSha256, expected.initialText) &&
    exactFileState(initialFileB, expected.bytes, expected.sha256, expected.text) &&
    exactRead(finalRead, expected.text) &&
    exactFileState(finalFileA, expected.initialBytes, expected.initialSha256, expected.initialText) &&
    exactFileState(finalFileB, expected.bytes, expected.sha256, expected.text) &&
    Number.isFinite(initialFileA?.mtimeMs) && Number.isFinite(finalFileA?.mtimeMs) &&
    Number.isFinite(initialFileB?.mtimeMs) && Number.isFinite(finalFileB?.mtimeMs) &&
    finalFileA.mtimeMs === initialFileA.mtimeMs && finalFileB.mtimeMs === initialFileB.mtimeMs;
}

/** Locate the ordered policy actions required for Notepad Ctrl+O open-file. */
export function openFileActionTimeline(actions, fileBPath) {
  const empty = { openIndex: -1, typeIndex: -1, enterIndex: -1 };
  if (!Array.isArray(actions) || typeof fileBPath !== 'string' || fileBPath.trim() === '') return empty;
  const findAfter = (predicate, start) => {
    for (let index = start; index < actions.length; index++) {
      if (typeof actions[index] === 'string' && predicate(actions[index])) return index;
    }
    return -1;
  };
  const openIndex = findAfter(action => /^hotkey:ctrl\+o$/i.test(action), 0);
  const typeIndex = findAfter(action => action === `type:${fileBPath}`, openIndex + 1);
  const enterIndex = findAfter(action => /^hotkey:enter$/i.test(action), typeIndex + 1);
  return { openIndex, typeIndex, enterIndex };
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

/** Extract unique UIA controls from the real open-file dialog. */
export function openFileControls(tree) {
  if (tree === null || typeof tree !== 'object' || tree.fault !== null || !Array.isArray(tree.elements)) return null;
  const one = predicate => {
    const matches = tree.elements.filter(element => element && predicate(element));
    return matches.length === 1 ? matches[0] : null;
  };
  const window = one(element => element.role === 'window' && validNormalizedRect(element.rect));
  const fileNameEdit = one(element => element.role === 'edit' && element.name === '文件名(N):' && validNormalizedRect(element.rect));
  const openButtons = tree.elements.filter(element => element && element.role === 'button' && element.name === '打开' && validNormalizedRect(element.rect));
  if (!window || !fileNameEdit || openButtons.length === 0) return null;
  if (!rectInside(fileNameEdit.rect, window.rect) || !openButtons.every(element => rectInside(element.rect, window.rect))) return null;
  return { window, fileNameEdit, openButton: openButtons[0] };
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
  const indexes = [timeline.openIndex, timeline.typeIndex, timeline.enterIndex];
  return indexes.every((value, index) => Number.isInteger(value) && value >= 0 &&
    (index === 0 || value > indexes[index - 1]));
}

function validDialogIdentity(identity) {
  return identity !== null && typeof identity === 'object' &&
    typeof identity.mainWindowId === 'string' && /^win32:[1-9][0-9]{0,9}$/.test(identity.mainWindowId) &&
    typeof identity.dialogWindowId === 'string' && /^win32:[1-9][0-9]{0,9}$/.test(identity.dialogWindowId) &&
    identity.dialogWindowId !== identity.mainWindowId &&
    Number.isInteger(identity.mainPid) && identity.mainPid > 0 &&
    Number.isInteger(identity.dialogPid) && identity.dialogPid > 0 &&
    identity.dialogPid === identity.mainPid && identity.ownerWindowId === identity.mainWindowId &&
    identity.isModal === true;
}

/** Validate hotkeys and UIA value receipts against the exact main/dialog windows. */
export function openFilePhysicalEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { actions, fileBPath, tree, hotkeys, types, dialogIdentity } = input;
  if (!timelineOrdered(openFileActionTimeline(actions, fileBPath)) || !validDialogIdentity(dialogIdentity)) return false;
  const controls = openFileControls(tree);
  if (!controls || !Array.isArray(hotkeys) || hotkeys.length !== 2 || !Array.isArray(types) || types.length !== 1) return false;
  const expectedHotkeys = [['ctrl', 'o'], ['enter']];
  const expectedForegrounds = [dialogIdentity.mainWindowId, dialogIdentity.dialogWindowId];
  if (!hotkeys.every((dispatch, index) => dispatch?.foreground?.windowId === expectedForegrounds[index] &&
      Array.isArray(dispatch.keys) && dispatch.keys.map(key => String(key).toLowerCase()).join('+') === expectedHotkeys[index].join('+'))) return false;
  const typed = types[0];
  return typed?.foreground?.windowId === dialogIdentity.dialogWindowId &&
    typed.expectedWindowId === dialogIdentity.dialogWindowId && typed.text === fileBPath &&
    typed.value_match?.available === true && typed.value_match?.matched === true;
}

/** All VLM images must fit the active window's 2x envelope and have less area than the frame. */
export function openFileVlmScopeMatches(requests, windowSizes, frameSize) {
  if (!Array.isArray(requests) || requests.length === 0 || !windowSizes || !frameSize ||
      !Number.isInteger(frameSize.width) || !Number.isInteger(frameSize.height) ||
      frameSize.width < 1 || frameSize.height < 1) return false;
  const seen = new Set();
  for (const request of requests) {
    const windowId = request?.windowId;
    const size = windowSizes[windowId];
    const image = request?.image;
    if (typeof windowId !== 'string' || !size || !Number.isInteger(size.width) || !Number.isInteger(size.height) ||
        size.width < 1 || size.height < 1 || !image || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
        image.width < 1 || image.height < 1) return false;
    if (image.width > size.width * 2 + 2 || image.height > size.height * 2 + 2 ||
        image.width * image.height >= frameSize.width * frameSize.height) return false;
    seen.add(windowId);
  }
  return seen.size >= 2;
}

/** Cleanup must close the probe tab, remove probe TabState and preserve user tabs. */
export function openFileCleanupMatches(cleanup) {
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

/** Validate document truth, dialog identity, ordered actions, physical evidence, VLM scope and cleanup together. */
export function openFileEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected,
    actions, fileBPath, dialogIdentity, tree, clicks, hotkeys, types, screenSize,
    requests, windowSizes, frameSize, cleanup, finalSelectedTab, finalTitle } = input;
  return openFileFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected) &&
    timelineOrdered(openFileActionTimeline(actions, fileBPath)) &&
    openFilePhysicalEvidenceMatches({ actions, fileBPath, tree, clicks, hotkeys, types, screenSize, dialogIdentity }) &&
    openFileVlmScopeMatches(requests, windowSizes, frameSize) &&
    openFileCleanupMatches(cleanup) &&
    typeof finalSelectedTab === 'string' && finalSelectedTab.trim() !== '' &&
    typeof finalTitle === 'string' && finalTitle.includes(finalSelectedTab) && !finalTitle.startsWith('*');
}
