import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  overwriteCancelActionTimeline,
  overwriteCancelCleanupMatches,
  overwriteCancelDialogStateMatches,
  overwriteCancelEvidenceMatches,
  overwriteCancelFileEvidenceMatches,
  overwriteCancelPhysicalEvidenceMatches,
  overwriteCancelVlmScopeMatches,
} from '../bench/notepadOverwriteCancelEvidenceCore.mjs';

const expectedText = 'OVERWRITE SOURCE\n';
const expected = { text: expectedText, bytes: 17, sha256: '7c3651b7e6f142938983d8e8d229bffe930786fbcd8bd1a92d30d5e8dfdbcc1e' };
const initialTarget = { text: 'OLD TARGET\n', size: 11, sha256: 'd2516ac27a7eb0ff3c23c11d321912b22256a448f5dac9de328cdded638d7701', mtimeMs: 100 };
const initialRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const finalRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const initialFileA = { text: expectedText, size: 17, sha256: expected.sha256, mtimeMs: 100 };
const finalFileA = { ...initialFileA };
const finalFileB = { ...initialTarget };
const mainWindowId = 'win32:100';
const saveAsWindowId = 'win32:200';
const confirmWindowId = 'win32:300';
const saveAsIdentity = {
  mainWindowId, dialogWindowId: saveAsWindowId, mainPid: 1234, dialogPid: 1234,
  ownerWindowId: mainWindowId, isModal: true,
};
const confirmIdentity = {
  mainWindowId, dialogWindowId: confirmWindowId, mainPid: 1234, dialogPid: 1234,
  ownerWindowId: saveAsWindowId, isModal: true,
};
const saveAsControls = {
  window: { role: 'window', name: '另存为', rect: { x: 0.2, y: 0.2, width: 0.6, height: 0.5 } },
  fileNameEdit: { role: 'edit', name: '文件名:', rect: { x: 0.28, y: 0.3, width: 0.4, height: 0.06 } },
  saveButton: { role: 'button', name: '保存(S)', rect: { x: 0.7, y: 0.3, width: 0.08, height: 0.06 } },
};
const confirmControls = {
  window: { role: 'window', name: '确认另存为', rect: { x: 0.36, y: 0.4, width: 0.27, height: 0.14 } },
  yesButton: { role: 'button', name: '是(Y)', rect: { x: 0.53, y: 0.5, width: 0.04, height: 0.023 } },
  noButton: { role: 'button', name: '否(N)', rect: { x: 0.57, y: 0.5, width: 0.04, height: 0.023 } },
};
const saveAsTree = { fault: null, elements: Object.values(saveAsControls) };
const confirmTree = { fault: null, elements: Object.values(confirmControls) };
const fileBPath = 'C:\\temp\\notepad-cancel-b.txt';
const hotkeys = [
  { keys: ['ctrl', 'shift', 's'], foreground: { windowId: mainWindowId } },
  { keys: ['enter'], foreground: { windowId: saveAsWindowId } },
];
const types = [{
  text: fileBPath, foreground: { windowId: saveAsWindowId }, expectedWindowId: saveAsWindowId,
  value_match: { available: true, matched: true },
}];
const clicks = [{ x: 0.59, y: 0.5115, foreground: { windowId: confirmWindowId } }];
const actions = ['hotkey:ctrl+shift+s', `type:${fileBPath}`, 'hotkey:enter', 'click:否(N)'];
const requests = [
  { windowId: mainWindowId, image: { width: 385, height: 300 } },
  { windowId: saveAsWindowId, image: { width: 801, height: 501 } },
  { windowId: confirmWindowId, image: { width: 377, height: 134 } },
];
const windowSizes = {
  [mainWindowId]: { width: 385, height: 300 },
  [saveAsWindowId]: { width: 801, height: 501 },
  [confirmWindowId]: { width: 377, height: 134 },
};
const frameSize = { width: 1600, height: 1000 };
const cleanup = {
  close: { status: 'ok' }, residualNotepad: [],
  preTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
  postTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
};
const finalWindows = [
  { window_id: mainWindowId, process_id: 1234, title: 'source.txt - Notepad' },
  { window_id: saveAsWindowId, process_id: 1234, title: '另存为' },
];

function evidence(overrides = {}) {
  return {
    initialRead, finalRead, initialFileA, finalFileA, initialFileB: initialTarget, finalFileB,
    expected, initialTarget, targetInitiallyExists: true,
    actions, fileBPath, saveAsIdentity, confirmIdentity, saveAsTree, confirmTree,
    hotkeys, types, clicks, requests, windowSizes, frameSize, cleanup,
    finalForeground: { windowId: saveAsWindowId, title: '另存为' },
    finalWindows, targetPid: 1234,
    finalSelectedTab: 'source.txt', finalMainTitle: 'source.txt - Notepad',
    ...overrides,
  };
}

test('notepad overwrite-cancel: valid unchanged source/target truth and ordered actions pass', () => {
  assert.deepEqual(overwriteCancelActionTimeline(actions, fileBPath), {
    openSaveAsIndex: 0, typeIndex: 1, enterIndex: 2, cancelIndex: 3,
  });
  assert.equal(overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, finalFileB, expected, initialTarget, true), true);
  assert.equal(overwriteCancelEvidenceMatches(evidence()), true);
});

test('notepad overwrite-cancel: cancellation returns to Save As and closes only the confirmation', () => {
  assert.equal(overwriteCancelDialogStateMatches({ finalForeground: { windowId: saveAsWindowId }, finalWindows, targetPid: 1234, saveAsIdentity, confirmIdentity }), true);
  assert.equal(overwriteCancelEvidenceMatches(evidence({ finalForeground: { windowId: confirmWindowId } })), false);
  assert.equal(overwriteCancelEvidenceMatches(evidence({ finalWindows: [finalWindows[0]] })), false);
  assert.equal(overwriteCancelEvidenceMatches(evidence({ finalWindows: [...finalWindows, { window_id: confirmWindowId, process_id: 1234, title: '确认另存为' }] })), false);
});

test('notepad overwrite-cancel: physical actions must hit 否(N) in the exact confirmation window', () => {
  const input = { actions, fileBPath, saveAsTree, confirmTree, saveAsIdentity, confirmIdentity, hotkeys, types, clicks };
  assert.equal(overwriteCancelPhysicalEvidenceMatches(input), true);
  assert.equal(overwriteCancelPhysicalEvidenceMatches({ ...input, clicks: [{ ...clicks[0], foreground: { windowId: saveAsWindowId } }] }), false);
  assert.equal(overwriteCancelPhysicalEvidenceMatches({ ...input, clicks: [{ x: 0.55, y: 0.5115, foreground: { windowId: confirmWindowId } }] }), false);
  assert.equal(overwriteCancelPhysicalEvidenceMatches({ ...input, types: [{ ...types[0], expectedWindowId: mainWindowId }] }), false);
});

test('notepad overwrite-cancel: source and old target must remain byte- and mtime-identical', () => {
  assert.equal(overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, finalFileB, expected, initialTarget, false), false);
  assert.equal(overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, { ...finalFileA, mtimeMs: 101 }, initialTarget, finalFileB, expected, initialTarget, true), false);
  assert.equal(overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, { ...finalFileB, mtimeMs: 101 }, expected, initialTarget, true), false);
  assert.equal(overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, { ...finalFileB, sha256: 'bad' }, expected, initialTarget, true), false);
});

test('notepad overwrite-cancel: missing or reordered actions fail closed', () => {
  assert.equal(overwriteCancelEvidenceMatches(evidence({ actions: actions.slice(0, 3) })), false);
  assert.equal(overwriteCancelEvidenceMatches(evidence({ actions: [actions[1], actions[0], actions[2], actions[3]] })), false);
  assert.equal(overwriteCancelEvidenceMatches(evidence({ actions: [] })), false);
});

test('notepad overwrite-cancel: VLM requests must observe all three exact windows', () => {
  assert.equal(overwriteCancelVlmScopeMatches(requests, windowSizes, frameSize), true);
  assert.equal(overwriteCancelVlmScopeMatches(requests.slice(0, 2), windowSizes, frameSize), false);
  assert.equal(overwriteCancelVlmScopeMatches([...requests, { windowId: confirmWindowId, image: frameSize }], windowSizes, frameSize), false);
  assert.equal(overwriteCancelVlmScopeMatches([{ windowId: 'win32:999', image: { width: 100, height: 100 } }], windowSizes, frameSize), false);
});

test('notepad overwrite-cancel: cleanup must preserve user tabs and remove probe state', () => {
  assert.equal(overwriteCancelCleanupMatches(cleanup), true);
  assert.equal(overwriteCancelCleanupMatches({ ...cleanup, residualNotepad: [{ pid: 1234 }] }), false);
  assert.equal(overwriteCancelCleanupMatches({ ...cleanup, postTabStateCleanup: { ...cleanup.postTabStateCleanup, user_tabs: ['changed'] } }), false);
});

test('notepad overwrite-cancel: malformed truth and expectations fail closed', () => {
  assert.equal(overwriteCancelFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, finalFileB, { ...expected, bytes: 0 }, initialTarget, true), false);
  assert.equal(overwriteCancelEvidenceMatches({}), false);
});
