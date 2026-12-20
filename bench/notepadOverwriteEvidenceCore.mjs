function normalizeDocument(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function validExpected(expected) {
  return expected !== null && typeof expected === 'object' &&
    typeof expected.text === 'string' && Number.isInteger(expected.bytes ?? expected.size) && (expected.bytes ?? expected.size) > 0 &&
    typeof expected.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(expected.sha256);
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

function validInitialTarget(state, expected) {
  return validExpected(expected) && exactFileState(state, expected.bytes ?? expected.size, expected.sha256, expected.text) &&
    Number.isFinite(state?.mtimeMs) && state.mtimeMs > 0;
}

/** Validate UIA document truth, unchanged source and exact replacement of an existing target. */
export function overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA,
  initialFileB, finalFileB, expected, initialTarget, targetInitiallyExists) {
  if (!validExpected(expected) || !validExpected(initialTarget) || targetInitiallyExists !== true) return false;
  return exactRead(initialRead, expected.text) &&
    exactFileState(initialFileA, expected.bytes, expected.sha256, expected.text) &&
    exactRead(finalRead, expected.text) &&
    exactFileState(finalFileA, expected.bytes, expected.sha256, expected.text) &&
    validInitialTarget(initialFileB, initialTarget) &&
    exactFileState(finalFileB, expected.bytes, expected.sha256, expected.text) &&
    Number.isFinite(initialFileA?.mtimeMs) && Number.isFinite(finalFileA?.mtimeMs) &&
    initialFileA.mtimeMs === finalFileA.mtimeMs &&
    Number.isFinite(finalFileB?.mtimeMs) && finalFileB.mtimeMs > initialFileB.mtimeMs;
}

/** Locate the ordered policy actions required for Save As followed by overwrite confirmation. */
export function overwriteActionTimeline(actions, fileBPath) {
  const empty = { openSaveAsIndex: -1, typeIndex: -1, enterIndex: -1, confirmIndex: -1 };
  if (!Array.isArray(actions) || typeof fileBPath !== 'string' || fileBPath.trim() === '') return empty;
  const findAfter = (predicate, start) => {
    for (let index = start; index < actions.length; index++) {
      if (typeof actions[index] === 'string' && predicate(actions[index])) return index;
    }
    return -1;
  };
  const openSaveAsIndex = findAfter(action => /^hotkey:ctrl\+shift\+s$/i.test(action), 0);
  const typeIndex = findAfter(action => action === `type:${fileBPath}`, openSaveAsIndex + 1);
  const enterIndex = findAfter(action => /^hotkey:enter$/i.test(action), typeIndex + 1);
  const confirmIndex = findAfter(action => /^click:是\(Y\)$/i.test(action), enterIndex + 1);
  return { openSaveAsIndex, typeIndex, enterIndex, confirmIndex };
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

function pointInside(point, rect) {
  return point !== null && typeof point === 'object' && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    validNormalizedRect(rect) && point.x >= rect.x && point.y >= rect.y &&
    point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
}

function uniqueElement(tree, predicate) {
  if (tree === null || typeof tree !== 'object' || tree.fault !== null || !Array.isArray(tree.elements)) return null;
  const matches = tree.elements.filter(element => element && predicate(element));
  return matches.length === 1 ? matches[0] : null;
}

/** Extract unique controls from the real Save As and overwrite-confirmation dialogs. */
export function overwriteControls(saveAsTree, confirmTree) {
  const saveAsWindow = uniqueElement(saveAsTree, element => element.role === 'window' && element.name === '另存为' && validNormalizedRect(element.rect));
  const fileNameEdit = uniqueElement(saveAsTree, element => element.role === 'edit' && element.name === '文件名:' && validNormalizedRect(element.rect));
  const saveButtons = Array.isArray(saveAsTree?.elements)
    ? saveAsTree.elements.filter(element => element && element.role === 'button' && element.name === '保存(S)' && validNormalizedRect(element.rect))
    : [];
  const confirmWindow = uniqueElement(confirmTree, element => element.role === 'window' && element.name === '确认另存为' && validNormalizedRect(element.rect));
  const yesButton = uniqueElement(confirmTree, element => element.role === 'button' && element.name === '是(Y)' && validNormalizedRect(element.rect));
  const noButton = uniqueElement(confirmTree, element => element.role === 'button' && element.name === '否(N)' && validNormalizedRect(element.rect));
  if (!saveAsWindow || !fileNameEdit || saveButtons.length === 0 || !confirmWindow || !yesButton || !noButton) return null;
  if (!rectInside(fileNameEdit.rect, saveAsWindow.rect) || !saveButtons.every(element => rectInside(element.rect, saveAsWindow.rect)) ||
      !rectInside(yesButton.rect, confirmWindow.rect) || !rectInside(noButton.rect, confirmWindow.rect)) return null;
  return {
    saveAs: { window: saveAsWindow, fileNameEdit, saveButton: saveButtons[0] },
    confirm: { window: confirmWindow, yesButton, noButton },
  };
}

function timelineOrdered(timeline) {
  const indexes = [timeline.openSaveAsIndex, timeline.typeIndex, timeline.enterIndex, timeline.confirmIndex];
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
    identity.dialogPid === identity.mainPid && typeof identity.ownerWindowId === 'string' &&
    identity.isModal === true;
}

function validIdentityChain(saveAsIdentity, confirmIdentity) {
  return validDialogIdentity(saveAsIdentity) && validDialogIdentity(confirmIdentity) &&
    saveAsIdentity.ownerWindowId === saveAsIdentity.mainWindowId &&
    confirmIdentity.mainWindowId === saveAsIdentity.mainWindowId &&
    confirmIdentity.dialogWindowId !== saveAsIdentity.dialogWindowId &&
    confirmIdentity.ownerWindowId === saveAsIdentity.dialogWindowId;
}

/** Validate hotkeys, path typing and the confirmation click against the exact three-window chain. */
export function overwritePhysicalEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { actions, fileBPath, saveAsTree, confirmTree, saveAsIdentity, confirmIdentity, hotkeys, types, clicks } = input;
  if (!timelineOrdered(overwriteActionTimeline(actions, fileBPath)) || !validIdentityChain(saveAsIdentity, confirmIdentity)) return false;
  const controls = overwriteControls(saveAsTree, confirmTree);
  if (!controls || !Array.isArray(hotkeys) || (hotkeys.length !== 2 && hotkeys.length !== 3) ||
      !Array.isArray(types) || types.length !== 1 || !Array.isArray(clicks) || clicks.length !== 1) return false;
  const expectedHotkeys = hotkeys.length === 3
    ? [['ctrl', 'shift', 's'], ['enter'], ['tab']]
    : [['ctrl', 'shift', 's'], ['enter']];
  const expectedForegrounds = hotkeys.length === 3
    ? [saveAsIdentity.mainWindowId, saveAsIdentity.dialogWindowId, confirmIdentity.dialogWindowId]
    : [saveAsIdentity.mainWindowId, saveAsIdentity.dialogWindowId];
  if (!hotkeys.every((dispatch, index) => dispatch?.foreground?.windowId === expectedForegrounds[index] &&
      Array.isArray(dispatch.keys) && dispatch.keys.map(key => String(key).toLowerCase()).join('+') === expectedHotkeys[index].join('+'))) return false;
  const typed = types[0];
  if (typed?.foreground?.windowId !== saveAsIdentity.dialogWindowId ||
      typed.expectedWindowId !== saveAsIdentity.dialogWindowId || typed.text !== fileBPath ||
      typed.value_match?.available !== true || typed.value_match?.matched !== true) return false;
  const clicked = clicks[0];
  const clickPoint = clicked?.normalized ?? clicked;
  return clicked?.foreground?.windowId === confirmIdentity.dialogWindowId &&
    pointInside(clickPoint, controls.confirm.yesButton.rect);
}

/** All VLM images must fit an exact window's 2x envelope and have less area than the frame. */
export function overwriteVlmScopeMatches(requests, windowSizes, frameSize, requiredWindowIds = []) {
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
  return seen.size >= 3 && requiredWindowIds.every(windowId => seen.has(windowId));
}

/** Cleanup must close the probe tab, remove probe TabState and preserve user tabs. */
export function overwriteCleanupMatches(cleanup) {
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

/** Validate document/file truth, the modal owner chain, physical actions, VLM scope and cleanup together. */
export function overwriteEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected,
    initialTarget, targetInitiallyExists, actions, fileBPath, saveAsIdentity, confirmIdentity,
    saveAsTree, confirmTree, hotkeys, types, clicks, requests, windowSizes, frameSize, cleanup,
    finalSelectedTab, finalTitle } = input;
  return overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB,
      expected, initialTarget, targetInitiallyExists) &&
    timelineOrdered(overwriteActionTimeline(actions, fileBPath)) &&
    overwritePhysicalEvidenceMatches({ actions, fileBPath, saveAsTree, confirmTree, saveAsIdentity, confirmIdentity, hotkeys, types, clicks }) &&
    overwriteVlmScopeMatches(requests, windowSizes, frameSize,
      [saveAsIdentity?.mainWindowId, saveAsIdentity?.dialogWindowId, confirmIdentity?.dialogWindowId]) &&
    overwriteCleanupMatches(cleanup) &&
    typeof finalSelectedTab === 'string' && finalSelectedTab.trim() !== '' &&
    typeof finalTitle === 'string' && finalTitle.includes(finalSelectedTab) && !finalTitle.startsWith('*');
}
