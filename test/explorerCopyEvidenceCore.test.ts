import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyActionTimeline,
  copyEvidenceMatches,
  copyFileEvidenceMatches,
} from '../bench/explorerCopyEvidenceCore.mjs';

const expected = {
  bytes: 20,
  sha256: '1c326eb0d5690807b03f95fc5c64eb9da360896054efb5a580d0070accf52751',
  text: 'EXPLORER COPY PROOF\n',
};
const initialTruth = {
  source: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
  destination: { exists: false, size: 0, sha256: '', text: '' },
};
const finalTruth = {
  source: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
  destination: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
};
const actions = ['click:A-proof', 'hotkey:ctrl+c', 'click:Z-DEST', 'hotkey:enter', 'hotkey:ctrl+v'];

test('explorer copy: valid filesystem truth and ordered policy actions pass', () => {
  assert.deepEqual(copyActionTimeline(actions), {
    sourceClickIndex: 0,
    copyIndex: 1,
    destinationClickIndex: 2,
    enterIndex: 3,
    pasteIndex: 4,
  });
  assert.equal(copyFileEvidenceMatches(initialTruth, finalTruth, expected), true);
  assert.equal(copyEvidenceMatches({ initialTruth, finalTruth, expected, actions }), true);
});

test('explorer copy: source preservation and exact destination bytes are mandatory', () => {
  assert.equal(copyFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    source: { exists: false, size: 0, sha256: '', text: '' },
  }, expected), false);
  assert.equal(copyFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    destination: { ...finalTruth.destination, text: 'tampered' },
  }, expected), false);
  assert.equal(copyFileEvidenceMatches({
    ...initialTruth,
    destination: finalTruth.destination,
  }, finalTruth, expected), false);
});

test('explorer copy: missing or reordered actions fail closed', () => {
  assert.equal(copyEvidenceMatches({ initialTruth, finalTruth, expected, actions: actions.slice(0, 4) }), false);
  assert.equal(copyEvidenceMatches({
    initialTruth,
    finalTruth,
    expected,
    actions: ['click:A-proof', 'click:Z-DEST', 'hotkey:ctrl+c', 'hotkey:enter', 'hotkey:ctrl+v'],
  }), false);
  assert.equal(copyEvidenceMatches({ initialTruth, finalTruth, expected, actions: [] }), false);
});

test('explorer copy: malformed truth and expectations fail closed', () => {
  assert.equal(copyFileEvidenceMatches(initialTruth, finalTruth, { ...expected, bytes: 0 }), false);
  assert.equal(copyFileEvidenceMatches(initialTruth, finalTruth, { ...expected, sha256: 'bad' }), false);
  assert.equal(copyFileEvidenceMatches(null, finalTruth, expected), false);
  assert.equal(copyEvidenceMatches({ initialTruth, finalTruth, expected, actions: null }), false);
});
