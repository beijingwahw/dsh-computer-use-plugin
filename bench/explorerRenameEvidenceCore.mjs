/** Locate the ordered policy actions required for an Explorer rename. */
export function renameActionTimeline(actions) {
  if (!Array.isArray(actions)) {
    return { clickIndex: -1, f2Index: -1, typeIndex: -1, enterIndex: -1 };
  }
  const find = predicate => actions.findIndex(action => typeof action === 'string' && predicate(action));
  return {
    clickIndex: find(action => /^click:a-proof(?:\.txt)?$/i.test(action)),
    f2Index: find(action => /^hotkey:f2$/i.test(action)),
    typeIndex: find(action => /^type:b-proof(?:\.txt)?$/i.test(action)),
    enterIndex: find(action => /^hotkey:enter$/i.test(action)),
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

/** Validate independent filesystem truth before and after the rename. */
export function renameFileEvidenceMatches(initialTruth, finalTruth, expected) {
  if (!expected || !Number.isInteger(expected.bytes) || expected.bytes <= 0 ||
      typeof expected.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(expected.sha256) ||
      typeof expected.text !== 'string') return false;
  return exactFile(initialTruth?.source, expected) && absentFile(initialTruth?.destination) &&
    absentFile(finalTruth?.source) && exactFile(finalTruth?.destination, expected);
}

/** Validate both independent file truth and the causal policy action sequence. */
export function renameEvidenceMatches({ initialTruth, finalTruth, expected, actions } = {}) {
  if (!renameFileEvidenceMatches(initialTruth, finalTruth, expected)) return false;
  const timeline = renameActionTimeline(actions);
  return timeline.clickIndex >= 0 && timeline.f2Index > timeline.clickIndex &&
    timeline.typeIndex > timeline.f2Index && timeline.enterIndex > timeline.typeIndex;
}
