import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  renameActionTimeline,
  renameEvidenceMatches,
  renameFileEvidenceMatches,
} from '../bench/explorerRenameEvidenceCore.mjs';

const expected = {
  bytes: 22,
  sha256: 'b433ac25ae80a4a06cf83ad117227ba12e27b264b643103079a0c7bf4bddb232',
  text: 'EXPLORER RENAME PROOF\n',
};
const initialTruth = {
  source: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
  destination: { exists: false, size: 0, sha256: '', text: '' },
};
const finalTruth = {
  source: { exists: false, size: 0, sha256: '', text: '' },
  destination: { exists: true, size: expected.bytes, sha256: expected.sha256, text: expected.text },
};
const actions = ['click:A-proof', 'hotkey:f2', 'type:B-proof', 'hotkey:enter'];

test('explorer rename: valid filesystem truth and ordered policy actions pass', () => {
  assert.deepEqual(renameActionTimeline(actions), {
    clickIndex: 0,
    f2Index: 1,
    typeIndex: 2,
    enterIndex: 3,
  });
  assert.equal(renameFileEvidenceMatches(initialTruth, finalTruth, expected), true);
  assert.equal(renameEvidenceMatches({ initialTruth, finalTruth, expected, actions }), true);
});

test('explorer rename: source absence and exact destination bytes are mandatory', () => {
  assert.equal(renameFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    source: initialTruth.source,
  }, expected), false);
  assert.equal(renameFileEvidenceMatches(initialTruth, {
    ...finalTruth,
    destination: { ...finalTruth.destination, sha256: '0'.repeat(64) },
  }, expected), false);
  assert.equal(renameFileEvidenceMatches({
    ...initialTruth,
    destination: finalTruth.destination,
  }, finalTruth, expected), false);
});

test('explorer rename: missing or reordered actions fail closed', () => {
  assert.equal(renameEvidenceMatches({ initialTruth, finalTruth, expected, actions: actions.slice(0, 3) }), false);
  assert.equal(renameEvidenceMatches({
    initialTruth,
    finalTruth,
    expected,
    actions: ['click:A-proof', 'type:B-proof', 'hotkey:f2', 'hotkey:enter'],
  }), false);
  assert.equal(renameEvidenceMatches({ initialTruth, finalTruth, expected, actions: [] }), false);
});

test('explorer rename: malformed truth and expectations fail closed', () => {
  assert.equal(renameFileEvidenceMatches(initialTruth, finalTruth, { ...expected, bytes: 0 }), false);
  assert.equal(renameFileEvidenceMatches(initialTruth, finalTruth, { ...expected, sha256: 'bad' }), false);
  assert.equal(renameFileEvidenceMatches(null, finalTruth, expected), false);
  assert.equal(renameEvidenceMatches({ initialTruth, finalTruth, expected, actions: null }), false);
});
