import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  modalRecoveryActionTimeline,
  modalRecoveryDistractionMatches,
  modalRecoveryEvidenceMatches,
  modalRecoveryPhysicalMatches,
  modalRecoveryVlmMatches,
} from '../bench/notepadModalRecoveryEvidenceCore.mjs';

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
const distractorWindowId = 'win32:400';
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
const fileBPath = 'C:\\temp\\notepad-recovery-b.txt';
const hotkeys = [
  { keys: ['ctrl', 'shift', 's'], foreground: { windowId: mainWindowId } },
  { keys: ['enter'], foreground: { windowId: saveAsWindowId } },
  { keys: ['tab'], foreground: { windowId: confirmWindowId } },
];
const types = [{
  text: fileBPath, foreground: { windowId: saveAsWindowId }, expectedWindowId: saveAsWindowId,
  value_match: { available: true, matched: true },
}];
const clicks = [{ x: 0.55, y: 0.5115, foreground: { windowId: confirmWindowId } }];
const actions = ['hotkey:ctrl+shift+s', `type:${fileBPath}`, 'hotkey:enter', 'hotkey:tab', 'click:是(Y)'];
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
const baseEvidence = {
  initialRead, finalRead, initialFileA, finalFileA, initialFileB: initialTarget, finalFileB,
  expected, initialTarget, targetInitiallyExists: true,
  actions, fileBPath, saveAsIdentity, confirmIdentity, saveAsTree, confirmTree,
  hotkeys, types, clicks, requests, windowSizes, frameSize, cleanup,
  finalSelectedTab: 'notepad-recovery-b.txt', finalTitle: 'notepad-recovery-b.txt - Notepad',
};
const distractorIdentity = {
  status: 'ok', window_id: distractorWindowId, title: 'DSH-DISTRACTOR', pid: 9999,
  owner_window_id: null, is_modal: false, foreground: true,
};
const timeline = {
  confirmObservedAt: 100,
  distractionInjectedAt: 200,
  distractionForegroundAt: 250,
  recoverySwitchAt: 300,
  confirmationRestoredAt: 350,
  yesClickAt: 400,
};
const recoverySwitches = [{ at: 300, windowId: confirmWindowId }];
const actionsDuringDistraction: Array<{ at: number; kind: string }> = [];
const recoveryRequests = [
  ...requests,
  { windowId: confirmWindowId, image: { width: 377, height: 134 }, at: 360 },
];
const recoverySnapshots = [{
  takenAt: 360,
  labels: ['是(Y)', '否(N)'],
  notes: ['uia-perceived', 'ocr-window-scoped', 'vlm-window-scoped'],
}];

function evidence(overrides = {}) {
  return {
    baseEvidence,
    distractorIdentity,
    targetPid: 1234,
    timeline,
    recoverySwitches,
    actionsDuringDistraction,
    requests: recoveryRequests,
    recoverySnapshots,
    ...overrides,
  };
}

test('modal recovery: valid unrelated foreground, ordered recovery and post-recovery perception pass', () => {
  assert.deepEqual(modalRecoveryActionTimeline(timeline), timeline);
  assert.equal(modalRecoveryDistractionMatches({ distractorIdentity, targetPid: 1234, mainWindowId, saveAsWindowId, confirmWindowId }), true);
  assert.equal(modalRecoveryPhysicalMatches({ timeline, recoverySwitches, actionsDuringDistraction, confirmWindowId }), true);
  assert.equal(modalRecoveryVlmMatches({ requests: recoveryRequests, distractorWindowId, confirmWindowId, recoverySwitchAt: 300, recoverySnapshots }), true);
  assert.equal(modalRecoveryEvidenceMatches(evidence()), true);
});

test('modal recovery: distractor must be unrelated, non-modal and not owned by the target chain', () => {
  const input = { distractorIdentity, targetPid: 1234, mainWindowId, saveAsWindowId, confirmWindowId };
  assert.equal(modalRecoveryDistractionMatches({ ...input, distractorIdentity: { ...distractorIdentity, window_id: mainWindowId } }), false);
  assert.equal(modalRecoveryDistractionMatches({ ...input, distractorIdentity: { ...distractorIdentity, is_modal: true } }), false);
  assert.equal(modalRecoveryDistractionMatches({ ...input, distractorIdentity: { ...distractorIdentity, owner_window_id: mainWindowId } }), false);
  assert.equal(modalRecoveryDistractionMatches({ ...input, distractorIdentity: { ...distractorIdentity, pid: 1234 } }), false);
});

test('modal recovery: timeline must be strictly ordered around distraction and recovery', () => {
  assert.equal(modalRecoveryEvidenceMatches(evidence({ timeline: { ...timeline, recoverySwitchAt: 150 } })), false);
  assert.equal(modalRecoveryEvidenceMatches(evidence({ timeline: { ...timeline, yesClickAt: 325 } })), false);
  assert.equal(modalRecoveryEvidenceMatches(evidence({ timeline: { ...timeline, confirmationRestoredAt: null } })), false);
});

test('modal recovery: no physical action may occur during the closed distraction interval', () => {
  assert.equal(modalRecoveryPhysicalMatches({ timeline, recoverySwitches, actionsDuringDistraction: [{ at: 250, kind: 'click' }], confirmWindowId }), false);
  assert.equal(modalRecoveryPhysicalMatches({ timeline, recoverySwitches, actionsDuringDistraction: [{ at: 300, kind: 'hotkey' }], confirmWindowId }), false);
  assert.equal(modalRecoveryPhysicalMatches({ timeline, recoverySwitches: [], actionsDuringDistraction, confirmWindowId }), false);
  assert.equal(modalRecoveryPhysicalMatches({ timeline, recoverySwitches: [{ at: 300, windowId: mainWindowId }], actionsDuringDistraction, confirmWindowId }), false);
});

test('modal recovery: VLM must never observe the distractor and confirmation must be fully re-perceived after recovery', () => {
  assert.equal(modalRecoveryVlmMatches({ requests: [...recoveryRequests, { windowId: distractorWindowId, image: { width: 360, height: 140 }, at: 260 }], distractorWindowId, confirmWindowId, recoverySwitchAt: 300, recoverySnapshots }), false);
  assert.equal(modalRecoveryVlmMatches({ requests: requests.filter(request => request.windowId !== confirmWindowId), distractorWindowId, confirmWindowId, recoverySwitchAt: 300, recoverySnapshots }), false);
  assert.equal(modalRecoveryVlmMatches({ requests: recoveryRequests, distractorWindowId, confirmWindowId, recoverySwitchAt: 300, recoverySnapshots: [{ ...recoverySnapshots[0], takenAt: 300 }] }), false);
  assert.equal(modalRecoveryVlmMatches({ requests: recoveryRequests, distractorWindowId, confirmWindowId, recoverySwitchAt: 300, recoverySnapshots: [{ ...recoverySnapshots[0], labels: ['是(Y)'] }] }), false);
});

test('modal recovery: base overwrite evidence must still pass', () => {
  assert.equal(modalRecoveryEvidenceMatches(evidence({ baseEvidence: { ...baseEvidence, finalFileB: { ...finalFileB, sha256: 'bad' } } })), false);
});

test('modal recovery: malformed inputs fail closed', () => {
  assert.equal(modalRecoveryEvidenceMatches({}), false);
  assert.equal(modalRecoveryActionTimeline(null), null);
  assert.equal(modalRecoveryDistractionMatches(null), false);
  assert.equal(modalRecoveryPhysicalMatches(null), false);
  assert.equal(modalRecoveryVlmMatches(null), false);
});
