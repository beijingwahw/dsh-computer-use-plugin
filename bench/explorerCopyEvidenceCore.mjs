/** Locate the ordered policy actions required for an Explorer copy. */
export function copyActionTimeline(actions) {
  if (!Array.isArray(actions)) {
    return { sourceClickIndex: -1, copyIndex: -1, destinationClickIndex: -1, enterIndex: -1, pasteIndex: -1 };
  }
  const find = predicate => actions.findIndex(action => typeof action === 'string' && predicate(action));
  return {
    sourceClickIndex: find(action => /^click:a-proof(?:\.txt)?$/i.test(action)),
    copyIndex: find(action => /^hotkey:ctrl\+c$/i.test(action)),
    destinationClickIndex: find(action => /^click:z-dest$/i.test(action)),
    enterIndex: find(action => /^hotkey:enter$/i.test(action)),
    pasteIndex: find(action => /^hotkey:ctrl\+v$/i.test(action)),
  };
}

function exactFile(file, expected) {
  return file !== null && typeof file === 'object' && file.exists === true &&
    Number.isInteger(file.size) && file.size === expected.bytes &&
    typeof file.sha256 === 'string' && file.sha256.toLowerCase() === expected.sha256.toLowerCase() &&
    file.text === expected.text;
}

function absentFile(file) {
  return file !== null && typeof file === 'object' && file.exists === false;
}

/** Validate independent filesystem truth before and after the copy. */
export function copyFileEvidenceMatches(initialTruth, finalTruth, expected) {
  if (!expected || !Number.isInteger(expected.bytes) || expected.bytes <= 0 ||
      typeof expected.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(expected.sha256) ||
      typeof expected.text !== 'string') return false;
  return exactFile(initialTruth?.source, expected) && absentFile(initialTruth?.destination) &&
    exactFile(finalTruth?.source, expected) && exactFile(finalTruth?.destination, expected);
}

/** Validate both independent file truth and the causal policy action sequence. */
export function copyEvidenceMatches({ initialTruth, finalTruth, expected, actions } = {}) {
  if (!copyFileEvidenceMatches(initialTruth, finalTruth, expected)) return false;
  const timeline = copyActionTimeline(actions);
  return timeline.sourceClickIndex >= 0 && timeline.copyIndex > timeline.sourceClickIndex &&
    timeline.destinationClickIndex > timeline.copyIndex && timeline.enterIndex > timeline.destinationClickIndex &&
    timeline.pasteIndex > timeline.enterIndex;
}
