import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  saveAsActionTimeline,
  saveAsCleanupMatches,
  saveAsControls,
  saveAsEvidenceMatches,
  saveAsFileEvidenceMatches,
  saveAsPhysicalEvidenceMatches,
  saveAsVlmScopeMatches,
} from '../bench/notepadSaveAsEvidenceCore.mjs';

const expectedText = 'SAVE AS SOURCE\n';
const expected = {
  text: expectedText,
  bytes: 15,
  sha256: '14e3aee45e0f9c9fb6bbbd194641e8721150fe4cc4cabb736ad48214ce54b6b4',
};
const initialRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const finalRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const initialFileA = { text: expectedText, size: 15, sha256: expected.sha256, mtimeMs: 100 };
const finalFileA = { ...initialFileA };
const finalFileB = { text: expectedText, size: 15, sha256: expected.sha256, mtimeMs: 200 };
const mainWindowId = 'win32:100';
const dialogWindowId = 'win32:200';
const dialogIdentity = {
  mainWindowId,
  dialogWindowId,
  mainPid: 1234,
  dialogPid: 1234,
  ownerWindowId: mainWindowId,
  isModal: true,
};
const controls = {
  window: { role: 'window', name: '另存为', rect: { x: 0.2, y: 0.2, width: 0.6, height: 0.5 } },
  fileNameEdit: { role: 'edit', name: '文件名:', rect: { x: 0.28, y: 0.3, width: 0.4, height: 0.06 } },
  saveButton: { role: 'button', name: '保存(S)', rect: { x: 0.7, y: 0.3, width: 0.08, height: 0.06 } },
};
const tree = { fault: null, elements: Object.values(controls) };
const mainForeground = { windowId: mainWindowId };
const dialogForeground = { windowId: dialogWindowId };
const fileBPath = 'C:\\temp\\notepad-saveas-b.txt';
const hotkeys = [
  { keys: ['ctrl', 'shift', 's'], foreground: mainForeground },
  { keys: ['enter'], foreground: dialogForeground },
];
const types = [{
  text: fileBPath,
  foreground: dialogForeground,
  expectedWindowId: dialogWindowId,
  value_match: { available: true, matched: true },
}];
const actions = ['hotkey:ctrl+shift+s', `type:${fileBPath}`, 'hotkey:enter'];
const requests = [
  { windowId: mainWindowId, image: { width: 832, height: 680 } },
  { windowId: dialogWindowId, image: { width: 900, height: 700 } },
];
const windowSizes = {
  [mainWindowId]: { width: 832, height: 680 },
  [dialogWindowId]: { width: 900, height: 700 },
};
const frameSize = { width: 1600, height: 1000 };
const cleanup = {
  close: { status: 'ok' },
  residualNotepad: [],
  preTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
  postTabStateCleanup: { status: 'ok', user_tabs: [], remaining_probe_state_files: [] },
};

function evidence(overrides = {}) {
  return {
    initialRead, finalRead, initialFileA, finalFileA, finalFileB, expected,
    targetInitiallyAbsent: true,
    actions, fileBPath, dialogIdentity, tree, hotkeys, types,
    requests, windowSizes, frameSize, cleanup,
    finalSelectedTab: 'notepad-saveas-b.txt',
    finalTitle: 'notepad-saveas-b.txt - Notepad',
    ...overrides,
  };
}

test('notepad save-as: valid source/new-file truth and ordered actions pass', () => {
  assert.deepEqual(saveAsActionTimeline(actions, fileBPath), {
    openSaveAsIndex: 0, typeIndex: 1, enterIndex: 2,
  });
  assert.equal(saveAsFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, finalFileB, expected, true), true);
  assert.equal(saveAsEvidenceMatches(evidence()), true);
});

test('notepad save-as: dialog requires distinct HWND, same PID, owner and modal evidence', () => {
  assert.deepEqual(saveAsControls(tree), controls);
  assert.equal(saveAsEvidenceMatches(evidence({ dialogIdentity: { ...dialogIdentity, dialogWindowId: mainWindowId } })), false);
  assert.equal(saveAsEvidenceMatches(evidence({ dialogIdentity: { ...dialogIdentity, ownerWindowId: 'win32:999' } })), false);
  assert.equal(saveAsEvidenceMatches(evidence({ dialogIdentity: { ...dialogIdentity, isModal: false } })), false);
  assert.equal(saveAsControls({ fault: null, elements: tree.elements.filter(element => element.role !== 'edit') }), null);
  assert.deepEqual(saveAsControls({ fault: null, elements: [...tree.elements, controls.saveButton] }), controls);
});

test('notepad save-as: physical actions must be bound to the exact main/dialog windows', () => {
  const input = { actions, fileBPath, tree, hotkeys, types, dialogIdentity };
  assert.equal(saveAsPhysicalEvidenceMatches(input), true);
  assert.equal(saveAsPhysicalEvidenceMatches({ ...input, types: [{ ...types[0], expectedWindowId: mainWindowId }] }), false);
  assert.equal(saveAsPhysicalEvidenceMatches({ ...input, hotkeys: [{ keys: ['ctrl', 'shift', 's'], foreground: dialogForeground }, hotkeys[1]] }), false);
});

test('notepad save-as: target must be initially absent and source must remain unchanged', () => {
  assert.equal(saveAsFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, finalFileB, expected, false), false);
  assert.equal(saveAsFileEvidenceMatches(initialRead, finalRead, initialFileA, { ...finalFileA, mtimeMs: 101 }, finalFileB, expected, true), false);
  assert.equal(saveAsFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, { ...finalFileB, sha256: 'bad' }, expected, true), false);
});

test('notepad save-as: missing or reordered actions fail closed', () => {
  assert.equal(saveAsEvidenceMatches(evidence({ actions: actions.slice(0, 2) })), false);
  assert.equal(saveAsEvidenceMatches(evidence({ actions: [actions[1], actions[0], actions[2]] })), false);
  assert.equal(saveAsEvidenceMatches(evidence({ actions: [] })), false);
});

test('notepad save-as: VLM requests must be scoped to the active main or dialog window', () => {
  assert.equal(saveAsVlmScopeMatches(requests, windowSizes, frameSize), true);
  assert.equal(saveAsVlmScopeMatches(requests.slice(0, 1), windowSizes, frameSize), false);
  assert.equal(saveAsVlmScopeMatches([...requests, { windowId: dialogWindowId, image: frameSize }], windowSizes, frameSize), false);
  assert.equal(saveAsVlmScopeMatches([{ windowId: 'win32:999', image: { width: 100, height: 100 } }], windowSizes, frameSize), false);
});

test('notepad save-as: cleanup must preserve user tabs and remove probe state', () => {
  assert.equal(saveAsCleanupMatches(cleanup), true);
  assert.equal(saveAsCleanupMatches({ ...cleanup, residualNotepad: [{ pid: 1234 }] }), false);
  assert.equal(saveAsCleanupMatches({ ...cleanup, postTabStateCleanup: { ...cleanup.postTabStateCleanup, user_tabs: ['changed'] } }), false);
});

test('notepad save-as: malformed truth and expectations fail closed', () => {
  assert.equal(saveAsFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, finalFileB, { ...expected, bytes: 0 }, true), false);
  assert.equal(saveAsFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, finalFileB, { ...expected, sha256: 'bad' }, true), false);
  assert.equal(saveAsEvidenceMatches({}), false);
});
