import {
  overwriteCleanupMatches,
  overwriteControls,
  overwriteVlmScopeMatches,
} from './notepadOverwriteEvidenceCore.mjs';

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

/** Validate UIA document truth and byte/mtime-identical source and old target after cancellation. */
export function overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA,
  initialFileB, finalFileB, expected, initialTarget, targetInitiallyExists) {
  if (!validExpected(expected) || !validExpected(initialTarget) || targetInitiallyExists !== true) return false;
  return exactRead(initialRead, expected.text) &&
    exactFileState(initialFileA, expected.bytes, expected.sha256, expected.text) &&
    exactRead(finalRead, expected.text) &&
    exactFileState(finalFileA, expected.bytes, expected.sha256, expected.text) &&
    exactFileState(initialFileB, initialTarget.bytes ?? initialTarget.size, initialTarget.sha256, initialTarget.text) &&
    exactFileState(finalFileB, initialTarget.bytes ?? initialTarget.size, initialTarget.sha256, initialTarget.text) &&
    Number.isFinite(initialFileA?.mtimeMs) && Number.isFinite(finalFileA?.mtimeMs) &&
    initialFileA.mtimeMs === finalFileA.mtimeMs &&
    Number.isFinite(initialFileB?.mtimeMs) && Number.isFinite(finalFileB?.mtimeMs) &&
    initialFileB.mtimeMs === finalFileB.mtimeMs;
}

/** Locate the ordered policy actions required for Save As followed by overwrite cancellation. */
export function overwriteCancelActionTimeline(actions, fileBPath) {
  const empty = { openSaveAsIndex: -1, typeIndex: -1, enterIndex: -1, cancelIndex: -1 };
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
  const cancelIndex = findAfter(action => /^click:否\(N\)$/i.test(action), enterIndex + 1);
  return { openSaveAsIndex, typeIndex, enterIndex, cancelIndex };
}

function timelineOrdered(timeline) {
  const indexes = [timeline.openSaveAsIndex, timeline.typeIndex, timeline.enterIndex, timeline.cancelIndex];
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

function pointInside(point, rect) {
  return point !== null && typeof point === 'object' && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    rect !== null && typeof rect === 'object' && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.width > 0 && rect.height > 0 && point.x >= rect.x && point.y >= rect.y &&
    point.x <= rect.x + rect.width && point.y <= rect.y + rect.height;
}

/** Validate hotkeys, path typing and the 否(N) click against the exact three-window chain. */
export function overwriteCancelPhysicalEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { actions, fileBPath, saveAsTree, confirmTree, saveAsIdentity, confirmIdentity, hotkeys, types, clicks } = input;
  if (!timelineOrdered(overwriteCancelActionTimeline(actions, fileBPath)) || !validIdentityChain(saveAsIdentity, confirmIdentity)) return false;
  const controls = overwriteControls(saveAsTree, confirmTree);
  if (!controls || !Array.isArray(hotkeys) || hotkeys.length !== 2 || !Array.isArray(types) || types.length !== 1 ||
      !Array.isArray(clicks) || clicks.length !== 1) return false;
  const expectedHotkeys = [['ctrl', 'shift', 's'], ['enter']];
  const expectedForegrounds = [saveAsIdentity.mainWindowId, saveAsIdentity.dialogWindowId];
  if (!hotkeys.every((dispatch, index) => dispatch?.foreground?.windowId === expectedForegrounds[index] &&
      Array.isArray(dispatch.keys) && dispatch.keys.map(key => String(key).toLowerCase()).join('+') === expectedHotkeys[index].join('+'))) return false;
  const typed = types[0];
  if (typed?.foreground?.windowId !== saveAsIdentity.dialogWindowId ||
      typed.expectedWindowId !== saveAsIdentity.dialogWindowId || typed.text !== fileBPath ||
      typed.value_match?.available !== true || typed.value_match?.matched !== true) return false;
  const clicked = clicks[0];
  const clickPoint = clicked?.normalized ?? clicked;
  return clicked?.foreground?.windowId === confirmIdentity.dialogWindowId &&
    pointInside(clickPoint, controls.confirm.noButton.rect);
}

/** Cancellation must close the confirmation and return to the still-open Save As dialog. */
export function overwriteCancelDialogStateMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { finalForeground, finalWindows, targetPid, saveAsIdentity, confirmIdentity } = input;
  if (!validIdentityChain(saveAsIdentity, confirmIdentity) || !Number.isInteger(targetPid) || targetPid <= 0 ||
      finalForeground?.windowId !== saveAsIdentity.dialogWindowId || !Array.isArray(finalWindows)) return false;
  const main = finalWindows.find(row => row?.window_id === saveAsIdentity.mainWindowId);
  const saveAs = finalWindows.find(row => row?.window_id === saveAsIdentity.dialogWindowId);
  const confirmById = finalWindows.some(row => row?.window_id === confirmIdentity.dialogWindowId);
  const confirmByTitle = finalWindows.some(row => row?.process_id === targetPid && row?.title === '确认另存为');
  return main?.process_id === targetPid && saveAs?.process_id === targetPid && saveAs?.title === '另存为' &&
    !confirmById && !confirmByTitle;
}

/** All VLM images must fit an exact window's 2x envelope and have less area than the frame. */
export function overwriteCancelVlmScopeMatches(requests, windowSizes, frameSize, requiredWindowIds = []) {
  return overwriteVlmScopeMatches(requests, windowSizes, frameSize, requiredWindowIds);
}

/** Cleanup must close the probe tab, remove probe TabState and preserve user tabs. */
export function overwriteCancelCleanupMatches(cleanup) {
  return overwriteCleanupMatches(cleanup);
}

/** Validate unchanged file truth, cancellation actions, returned dialog state, VLM scope and cleanup together. */
export function overwriteCancelEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected,
    initialTarget, targetInitiallyExists, actions, fileBPath, saveAsIdentity, confirmIdentity,
    saveAsTree, confirmTree, hotkeys, types, clicks, requests, windowSizes, frameSize, cleanup,
    finalForeground, finalWindows, targetPid, finalSelectedTab, finalMainTitle } = input;
  return overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB,
      expected, initialTarget, targetInitiallyExists) &&
    timelineOrdered(overwriteCancelActionTimeline(actions, fileBPath)) &&
    overwriteCancelPhysicalEvidenceMatches({ actions, fileBPath, saveAsTree, confirmTree, saveAsIdentity, confirmIdentity, hotkeys, types, clicks }) &&
    overwriteCancelDialogStateMatches({ finalForeground, finalWindows, targetPid, saveAsIdentity, confirmIdentity }) &&
    overwriteCancelVlmScopeMatches(requests, windowSizes, frameSize,
      [saveAsIdentity?.mainWindowId, saveAsIdentity?.dialogWindowId, confirmIdentity?.dialogWindowId]) &&
    overwriteCancelCleanupMatches(cleanup) &&
    typeof finalSelectedTab === 'string' && finalSelectedTab.trim() !== '' &&
    typeof finalMainTitle === 'string' && finalMainTitle.includes(finalSelectedTab) && !finalMainTitle.startsWith('*');
}
