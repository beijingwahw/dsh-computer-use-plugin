import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findReplaceActionTimeline,
  findReplaceCleanupMatches,
  findReplaceControls,
  findReplaceEvidenceMatches,
  findReplaceFileEvidenceMatches,
  findReplacePhysicalEvidenceMatches,
  findReplaceVlmScopeMatches,
} from '../bench/notepadFindReplaceEvidenceCore.mjs';

const initialText = 'ALPHA one\nALPHA two\n';
const expected = {
  initialText,
  initialBytes: 20,
  initialSha256: '27b2682ec0aa29549d3721481b93db9eec73a1bd79c725cdbf6c93bb070fe31a',
  bytes: 20,
  sha256: '03024d35220ce977a97e67ef8ae16f9ea412561481c02e030dbef942a5fce77b',
  text: 'OMEGA one\nOMEGA two\n',
};
const initialRead = { status: 'ok', document_name: '文本编辑器', text: initialText };
const finalRead = { status: 'ok', document_name: '文本编辑器', text: expected.text };
const initialFileState = { text: initialText, size: expected.initialBytes, sha256: expected.initialSha256, mtimeMs: 100 };
const finalFileState = { text: expected.text, size: expected.bytes, sha256: expected.sha256, mtimeMs: 200 };
const screenSize = { width: 2560, height: 1600 };
const windowRect = { x: 0.1, y: 0.1, width: 0.6, height: 0.6 };
const controls = {
  window: { role: 'window', name: 'Notepad', rect: windowRect },
  findEdit: { role: 'edit', name: '查找', rect: { x: 0.259375, y: 0.445625, width: 0.09765625, height: 0.03 } },
  replaceEdit: { role: 'edit', name: '替换', rect: { x: 0.26015625, y: 0.48375, width: 0.087109375, height: 0.03 } },
  replaceSplit: { role: 'splitbutton', name: '替换', rect: { x: 0.353125, y: 0.48375, width: 0.05078125, height: 0.03 } },
  closeButton: { role: 'button', name: '退出查找和替换', rect: { x: 0.386328125, y: 0.4475, width: 0.017578125, height: 0.028125 } },
};
const tree = { fault: null, elements: Object.values(controls) };
const targetWindowId = 'win32:123';
const foreground = { windowId: targetWindowId };
const pixelCenter = (rect: { x: number; y: number; width: number; height: number }) => ({
  x: (rect.x + rect.width / 2) * screenSize.width,
  y: (rect.y + rect.height / 2) * screenSize.height,
});
const clicks = [
  { ...pixelCenter(controls.findEdit.rect), foreground },
  { ...pixelCenter(controls.replaceEdit.rect), foreground },
  { ...pixelCenter(controls.closeButton.rect), foreground },
];
const hotkeys = [
  { keys: ['ctrl', 'h'], foreground },
  { keys: ['tab'], foreground, focusAfter: { control_type: 'SplitButtonControl' } },
  { keys: ['alt', 'down'], foreground, focusAfter: { control_type: 'MenuItemControl' } },
  { keys: ['enter'], foreground },
  { keys: ['ctrl', 's'], foreground },
];
const types = [
  { text: 'ALPHA', foreground, expectedWindowId: targetWindowId, value_match: { available: true, matched: true } },
  { text: 'OMEGA', foreground, expectedWindowId: targetWindowId, value_match: { available: true, matched: true } },
];
const actions = ['hotkey:ctrl+h', 'click:查找', 'type:ALPHA', 'click:替换', 'type:OMEGA', 'hotkey:tab', 'hotkey:alt+down', 'hotkey:enter', 'click:退出查找和替换', 'hotkey:ctrl+s'];
const images = [{ width: 832, height: 680 }, { width: 400, height: 200 }];
const frameSize = { width: 1600, height: 1000 };
const cleanup = {
  close: { status: 'ok' },
  residualNotepad: [],
  preTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
  postTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
};

function evidence(overrides = {}) {
  return {
    initialRead,
    finalRead,
    initialFileState,
    finalFileState,
    expected,
    actions,
    tree,
    clicks,
    hotkeys,
    types,
    screenSize,
    targetWindowId,
    images,
    windowSize: { width: 832, height: 680 },
    frameSize,
    cleanup,
    ...overrides,
  };
}

test('notepad find/replace: valid document truth and ordered actions pass', () => {
  assert.deepEqual(findReplaceActionTimeline(actions), {
    openReplaceIndex: 0,
    findClickIndex: 1,
    findTypeIndex: 2,
    replaceClickIndex: 3,
    replaceTypeIndex: 4,
    tabIndex: 5,
    openMenuIndex: 6,
    replaceAllIndex: 7,
    closeIndex: 8,
    saveIndex: 9,
  });
  assert.equal(findReplaceFileEvidenceMatches(initialRead, finalRead, initialFileState, finalFileState, expected), true);
  assert.equal(findReplaceEvidenceMatches(evidence()), true);
});

test('notepad find/replace: UIA controls require distinct edit and splitbutton roles', () => {
  assert.deepEqual(findReplaceControls(tree), controls);
  assert.equal(findReplaceControls({ fault: null, elements: tree.elements.filter(element => element.role !== 'splitbutton') }), null);
  assert.equal(findReplaceControls({ fault: null, elements: [...tree.elements, controls.findEdit] }), null);
});

test('notepad find/replace: physical clicks must hit the two edit fields and close button', () => {
  assert.equal(findReplacePhysicalEvidenceMatches({ actions, tree, clicks, hotkeys, types, screenSize, targetWindowId }), true);
  assert.equal(findReplacePhysicalEvidenceMatches({ actions, tree, clicks: [clicks[0], clicks[2]], hotkeys, types, screenSize, targetWindowId }), false);
  assert.equal(findReplacePhysicalEvidenceMatches({ actions, tree, clicks: [{ x: 0, y: 0, foreground }, ...clicks.slice(1)], hotkeys, types, screenSize, targetWindowId }), false);
  assert.equal(findReplacePhysicalEvidenceMatches({ actions, tree, clicks, hotkeys, types: [{ ...types[0], value_match: { available: true, matched: false } }, types[1]], screenSize, targetWindowId }), false);
});

test('notepad find/replace: missing or reordered actions fail closed', () => {
  assert.equal(findReplaceEvidenceMatches(evidence({ actions: actions.slice(0, 9) })), false);
  assert.equal(findReplaceEvidenceMatches(evidence({ actions: [...actions.slice(0, 4), 'type:ALPHA', ...actions.slice(5)] })), false);
  assert.equal(findReplaceEvidenceMatches(evidence({ actions: [] })), false);
});

test('notepad find/replace: VLM images must fit the window envelope and exclude the full frame', () => {
  assert.equal(findReplaceVlmScopeMatches(images, { width: 832, height: 680 }, frameSize), true);
  assert.equal(findReplaceVlmScopeMatches([], { width: 832, height: 680 }, frameSize), false);
  assert.equal(findReplaceVlmScopeMatches([{ width: frameSize.width, height: frameSize.height }], { width: 832, height: 680 }, frameSize), false);
});

test('notepad find/replace: cleanup must preserve user tabs and remove probe state', () => {
  assert.equal(findReplaceCleanupMatches(cleanup), true);
  assert.equal(findReplaceCleanupMatches({ ...cleanup, residualNotepad: [{ pid: 123 }] }), false);
  assert.equal(findReplaceCleanupMatches({ ...cleanup, postTabStateCleanup: { ...cleanup.postTabStateCleanup, remaining_probe_state_files: ['x'] } }), false);
  assert.equal(findReplaceCleanupMatches({ ...cleanup, postTabStateCleanup: { ...cleanup.postTabStateCleanup, user_tabs: ['changed'] } }), false);
});

test('notepad find/replace: malformed truth and expectations fail closed', () => {
  assert.equal(findReplaceFileEvidenceMatches(initialRead, finalRead, initialFileState, finalFileState, { ...expected, bytes: 0 }), false);
  assert.equal(findReplaceFileEvidenceMatches(initialRead, finalRead, initialFileState, finalFileState, { ...expected, sha256: 'bad' }), false);
  assert.equal(findReplaceEvidenceMatches({}), false);
});
