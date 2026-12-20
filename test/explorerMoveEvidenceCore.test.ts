import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  moveActionTimeline,
  moveEvidenceMatches,
  moveFileEvidenceMatches,
} from '../bench/explorerMoveEvidenceCore.mjs';

const expected = {
  bytes: 20,
  sha256: 'ada6b72b9e8b3b41a3657799558a2175c7c95831d58267742049338a637868e3',
  text: 'EXPLORER MOVE PROOF\n',
};
const initialTruth = {
  source: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
  destination: { exists: false, size: 0, sha256: '', text: '' },
};
const finalTruth = {
  source: { exists: false, size: 0, sha256: '', text: '' },
  destination: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
};
const actions = ['click:A-proof', 'hotkey:ctrl+x', 'click:Z-DEST', 'hotkey:enter', 'hotkey:ctrl+v'];

test('explorer move: valid filesystem truth and ordered policy actions pass', () => {
  assert.deepEqual(moveActionTimeline(actions), {
    sourceClickIndex: 0,
    cutIndex: 1,
    destinationClickIndex: 2,
    enterIndex: 3,
    pasteIndex: 4,
  });
  assert.equal(moveFileEvidenceMatches(initialTruth, finalTruth, expected), true);
  assert.equal(moveEvidenceMatches({ initialTruth, finalTruth, expected, actions }), true);
});

test('explorer move: source absence and exact destination bytes are mandatory', () => {
  assert.equal(moveFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    source: initialTruth.source,
  }, expected), false);
  assert.equal(moveFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    destination: { ...finalTruth.destination, sha256: '0'.repeat(64) },
  }, expected), false);
  assert.equal(moveFileEvidenceMatches({
    ...initialTruth,
    destination: finalTruth.destination,
  }, finalTruth, expected), false);
});

test('explorer move: missing or reordered actions fail closed', () => {
  assert.equal(moveEvidenceMatches({ initialTruth, finalTruth, expected, actions: actions.slice(0, 4) }), false);
  assert.equal(moveEvidenceMatches({
    initialTruth,
    finalTruth,
    expected,
    actions: ['click:A-proof', 'click:Z-DEST', 'hotkey:ctrl+x', 'hotkey:enter', 'hotkey:ctrl+v'],
  }), false);
  assert.equal(moveEvidenceMatches({ initialTruth, finalTruth, expected, actions: [] }), false);
});

test('explorer move: malformed truth and expectations fail closed', () => {
  assert.equal(moveFileEvidenceMatches(initialTruth, finalTruth, { ...expected, bytes: 0 }), false);
  assert.equal(moveFileEvidenceMatches(initialTruth, finalTruth, { ...expected, sha256: 'bad' }), false);
  assert.equal(moveFileEvidenceMatches(null, finalTruth, expected), false);
  assert.equal(moveEvidenceMatches({ initialTruth, finalTruth, expected, actions: null }), false);
});
