import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  openFileActionTimeline,
  openFileCleanupMatches,
  openFileControls,
  openFileEvidenceMatches,
  openFileFileEvidenceMatches,
  openFilePhysicalEvidenceMatches,
  openFileVlmScopeMatches,
} from '../bench/notepadOpenFileEvidenceCore.mjs';

const initialText = 'ALPHA DOCUMENT\n';
const expectedText = 'BETA DOCUMENT\n';
const expected = {
  initialText,
  initialBytes: 15,
  initialSha256: 'e89560eb34c0f76a2835062c24635264a8b92267be9f2577d8e4769e8c88ef04',
  bytes: 14,
  sha256: '8790ca09512c285bd684e88a8f6d4cf6f3e29ead78aa543845843735e11271bd',
  text: expectedText,
};
const initialRead = { status: 'ok', document_name: '文本编辑器', text: initialText };
const finalRead = { status: 'ok', document_name: '文本编辑器', text: expectedText };
const initialFileA = { text: initialText, size: 15, sha256: expected.initialSha256, mtimeMs: 100 };
const finalFileA = { ...initialFileA };
const initialFileB = { text: expectedText, size: 14, sha256: expected.sha256, mtimeMs: 200 };
const finalFileB = { ...initialFileB };
const screenSize = { width: 1600, height: 1000 };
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
  window: { role: 'window', name: '打开', rect: { x: 0.2, y: 0.2, width: 0.6, height: 0.5 } },
  fileNameEdit: { role: 'edit', name: '文件名(N):', rect: { x: 0.28, y: 0.3, width: 0.4, height: 0.06 } },
  openButton: { role: 'button', name: '打开', rect: { x: 0.7, y: 0.3, width: 0.08, height: 0.06 } },
};
const tree = { fault: null, elements: Object.values(controls) };
const mainForeground = { windowId: mainWindowId };
const dialogForeground = { windowId: dialogWindowId };
const center = (rect: { x: number; y: number; width: number; height: number }) => ({
  x: (rect.x + rect.width / 2) * screenSize.width,
  y: (rect.y + rect.height / 2) * screenSize.height,
});
const fileBPath = 'C:\\temp\\notepad-open-b.txt';
const clicks = [{ ...center(controls.fileNameEdit.rect), foreground: dialogForeground }];
const hotkeys = [
  { keys: ['ctrl', 'o'], foreground: mainForeground },
  { keys: ['enter'], foreground: dialogForeground },
];
const types = [{
  text: fileBPath,
  foreground: dialogForeground,
  expectedWindowId: dialogWindowId,
  value_match: { available: true, matched: true },
}];
const actions = ['hotkey:ctrl+o', `type:${fileBPath}`, 'hotkey:enter'];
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
    initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected,
    actions, fileBPath, dialogIdentity, tree, clicks, hotkeys, types, screenSize,
    requests, windowSizes, frameSize, cleanup,
    finalSelectedTab: 'notepad-open-b.txt',
    finalTitle: 'notepad-open-b.txt - Notepad',
    ...overrides,
  };
}

test('notepad open-file: valid document truth and ordered actions pass', () => {
  assert.deepEqual(openFileActionTimeline(actions, fileBPath), {
    openIndex: 0, typeIndex: 1, enterIndex: 2,
  });
  assert.equal(openFileFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, expected), true);
  assert.equal(openFileEvidenceMatches(evidence()), true);
});

test('notepad open-file: dialog requires distinct HWND, same PID, owner and modal evidence', () => {
  assert.deepEqual(openFileControls(tree), controls);
  assert.equal(openFileEvidenceMatches(evidence({ dialogIdentity: { ...dialogIdentity, dialogWindowId: mainWindowId } })), false);
  assert.equal(openFileEvidenceMatches(evidence({ dialogIdentity: { ...dialogIdentity, ownerWindowId: 'win32:999' } })), false);
  assert.equal(openFileEvidenceMatches(evidence({ dialogIdentity: { ...dialogIdentity, isModal: false } })), false);
  assert.equal(openFileControls({ fault: null, elements: tree.elements.filter(element => element.role !== 'edit') }), null);
  assert.deepEqual(openFileControls({ fault: null, elements: [...tree.elements, controls.openButton] }), controls);
});

test('notepad open-file: physical actions must be bound to the exact main/dialog windows', () => {
  const input = { actions, fileBPath, tree, hotkeys, types, dialogIdentity };
  assert.equal(openFilePhysicalEvidenceMatches(input), true);
  assert.equal(openFilePhysicalEvidenceMatches({ ...input, types: [{ ...types[0], expectedWindowId: mainWindowId }] }), false);
  assert.equal(openFilePhysicalEvidenceMatches({ ...input, hotkeys: [{ keys: ['ctrl', 'o'], foreground: dialogForeground }, hotkeys[1]] }), false);
});

test('notepad open-file: missing or reordered actions fail closed', () => {
  assert.equal(openFileEvidenceMatches(evidence({ actions: actions.slice(0, 2) })), false);
  assert.equal(openFileEvidenceMatches(evidence({ actions: [actions[1], actions[0], actions[2]] })), false);
  assert.equal(openFileEvidenceMatches(evidence({ actions: [] })), false);
});

test('notepad open-file: VLM requests must be scoped to the active main or dialog window', () => {
  assert.equal(openFileVlmScopeMatches(requests, windowSizes, frameSize), true);
  assert.equal(openFileVlmScopeMatches(requests.slice(0, 1), windowSizes, frameSize), false);
  assert.equal(openFileVlmScopeMatches([...requests, { windowId: dialogWindowId, image: frameSize }], windowSizes, frameSize), false);
  assert.equal(openFileVlmScopeMatches([{ windowId: 'win32:999', image: { width: 100, height: 100 } }], windowSizes, frameSize), false);
});

test('notepad open-file: cleanup must preserve user tabs and remove probe state', () => {
  assert.equal(openFileCleanupMatches(cleanup), true);
  assert.equal(openFileCleanupMatches({ ...cleanup, residualNotepad: [{ pid: 1234 }] }), false);
  assert.equal(openFileCleanupMatches({ ...cleanup, postTabStateCleanup: { ...cleanup.postTabStateCleanup, user_tabs: ['changed'] } }), false);
});

test('notepad open-file: malformed truth and expectations fail closed', () => {
  assert.equal(openFileFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, { ...expected, bytes: 0 }), false);
  assert.equal(openFileFileEvidenceMatches(initialRead, finalRead, initialFileA, finalFileA, initialFileB, finalFileB, { ...expected, sha256: 'bad' }), false);
  assert.equal(openFileEvidenceMatches({}), false);
});
