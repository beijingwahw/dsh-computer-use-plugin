import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  overwriteActionTimeline,
  overwriteCleanupMatches,
  overwriteControls,
  overwriteEvidenceMatches,
  overwriteFileEvidenceMatches,
  overwritePhysicalEvidenceMatches,
  overwriteVlmScopeMatches,
} from '../bench/notepadOverwriteEvidenceCore.mjs';

const expectedText = 'OVERWRITE SOURCE\n';
const expected = { text: expectedText, bytes: 17, sha256: '7c3651b7e6f142938983d8e8d229bffe930786fbcd8bd1a92d30d5e8dfdbcc1e' };
const initialTarget = { text: 'OLD TARGET\n', size: 11, sha256: 'd2516ac27a7eb0ff3c23c11d321912b22256a448f5dac9de328cdded638d7701', mtimeMs: 100 };
const initialRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const finalRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const initialFileA = { text: expectedText, size: 17, sha256: expected.sha256, mtimeMs: 100 };
const finalFileA = { ...initialFileA };
const finalFileB = { text: expectedText, size: 17, sha256: expected.sha256, mtimeMs: 200 };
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
const fileBPath = 'C:\\temp\\notepad-overwrite-b.txt';
const hotkeys = [
  { keys: ['ctrl', 'shift', 's'], foreground: { windowId: mainWindowId } },
  { keys: ['enter'], foreground: { windowId: saveAsWindowId } },
];
const types = [{
  text: fileBPath, foreground: { windowId: saveAsWindowId }, expectedWindowId: saveAsWindowId,
  value_match: { available: true, matched: true },
}];
const clicks = [{ x: 0.55, y: 0.5115, foreground: { windowId: confirmWindowId } }];
const actions = ['hotkey:ctrl+shift+s', `type:${fileBPath}`, 'hotkey:enter', 'click:是(Y)'];
const requests = [
  { windowId: mainWindowId, image: { width: 385, height: 300 } },
  { windowId: saveAsWindowId, image: { width: 801, height: 501 } },
  { windowId: confirmWindowId, image: { width: 409, height: 134 } },
];
const windowSizes = {
  [mainWindowId]: { width: 385, height: 300 },
  [saveAsWindowId]: { width: 801, height: 501 },
  [confirmWindowId]: { width: 409, height: 134 },
};
const frameSize = { width: 1600, height: 1000 };
const cleanup = {
  close: { status: 'ok' }, residualNotepad: [],
  preTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
  postTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
};

function evidence(overrides = {}) {
  return {
    initialRead, finalRead, initialFileA, finalFileA, initialFileB: initialTarget, finalFileB,
    expected, initialTarget, targetInitiallyExists: true,
    actions, fileBPath, saveAsIdentity, confirmIdentity, saveAsTree, confirmTree,
    hotkeys, types, clicks, requests, windowSizes, frameSize, cleanup,
    finalSelectedTab: 'notepad-overwrite-b.txt', finalTitle: 'notepad-overwrite-b.txt - Notepad',
    ...overrides,
  };
}

test('notepad overwrite: valid source/old-target/final-target truth and ordered actions pass', () => {
  assert.deepEqual(overwriteActionTimeline(actions, fileBPath), {
    openSaveAsIndex: 0, typeIndex: 1, enterIndex: 2, confirmIndex: 3,
  });
  assert.equal(overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, finalFileB, expected, initialTarget, true), true);
  assert.equal(overwriteEvidenceMatches(evidence()), true);
});

test('notepad overwrite: Save As and confirmation require distinct HWNDs and an owner/modal chain', () => {
  assert.deepEqual(overwriteControls(saveAsTree, confirmTree), { saveAs: saveAsControls, confirm: confirmControls });
  assert.equal(overwriteEvidenceMatches(evidence({ confirmIdentity: { ...confirmIdentity, ownerWindowId: mainWindowId } })), false);
  assert.equal(overwriteEvidenceMatches(evidence({ confirmIdentity: { ...confirmIdentity, isModal: false } })), false);
  assert.equal(overwriteEvidenceMatches(evidence({ confirmIdentity: { ...confirmIdentity, dialogWindowId: saveAsWindowId } })), false);
  assert.equal(overwriteControls(saveAsTree, { fault: null, elements: confirmTree.elements.filter(element => element.role !== 'button') }), null);
});

test('notepad overwrite: physical actions must be bound to main, Save As and confirmation windows', () => {
  const input = { actions, fileBPath, saveAsTree, confirmTree, saveAsIdentity, confirmIdentity, hotkeys, types, clicks };
  assert.equal(overwritePhysicalEvidenceMatches(input), true);
  assert.equal(overwritePhysicalEvidenceMatches({ ...input, clicks: [{ ...clicks[0], foreground: { windowId: saveAsWindowId } }] }), false);
  assert.equal(overwritePhysicalEvidenceMatches({ ...input, clicks: [{ x: 0.1, y: 0.1, foreground: { windowId: confirmWindowId } }] }), false);
  assert.equal(overwritePhysicalEvidenceMatches({ ...input, types: [{ ...types[0], expectedWindowId: mainWindowId }] }), false);
});

test('notepad overwrite: source stays unchanged while the existing target is replaced exactly', () => {
  assert.equal(overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, finalFileB, expected, initialTarget, false), false);
  assert.equal(overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, { ...finalFileA, mtimeMs: 101 }, initialTarget, finalFileB, expected, initialTarget, true), false);
  assert.equal(overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, { ...finalFileB, sha256: 'bad' }, expected, initialTarget, true), false);
  assert.equal(overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, { ...finalFileB, mtimeMs: 100 }, expected, initialTarget, true), false);
});

test('notepad overwrite: missing or reordered actions fail closed', () => {
  assert.equal(overwriteEvidenceMatches(evidence({ actions: actions.slice(0, 3) })), false);
  assert.equal(overwriteEvidenceMatches(evidence({ actions: [actions[1], actions[0], actions[2], actions[3]] })), false);
  assert.equal(overwriteEvidenceMatches(evidence({ actions: [] })), false);
});

test('notepad overwrite: VLM requests must observe all three exact windows', () => {
  assert.equal(overwriteVlmScopeMatches(requests, windowSizes, frameSize), true);
  assert.equal(overwriteVlmScopeMatches(requests.slice(0, 2), windowSizes, frameSize), false);
  assert.equal(overwriteVlmScopeMatches([...requests, { windowId: confirmWindowId, image: frameSize }], windowSizes, frameSize), false);
  assert.equal(overwriteVlmScopeMatches([{ windowId: 'win32:999', image: { width: 100, height: 100 } }], windowSizes, frameSize), false);
});

test('notepad overwrite: cleanup must preserve user tabs and remove probe state', () => {
  assert.equal(overwriteCleanupMatches(cleanup), true);
  assert.equal(overwriteCleanupMatches({ ...cleanup, residualNotepad: [{ pid: 1234 }] }), false);
  assert.equal(overwriteCleanupMatches({ ...cleanup, postTabStateCleanup: { ...cleanup.postTabStateCleanup, user_tabs: ['changed'] } }), false);
});

test('notepad overwrite: malformed truth and expectations fail closed', () => {
  assert.equal(overwriteFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialTarget, finalFileB, { ...expected, bytes: 0 }, initialTarget, true), false);
  assert.equal(overwriteEvidenceMatches({}), false);
});
