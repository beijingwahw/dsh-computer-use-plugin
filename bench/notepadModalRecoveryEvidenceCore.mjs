import { overwriteEvidenceMatches } from './notepadOverwriteEvidenceCore.mjs';

const TIMELINE_FIELDS = [
  'confirmObservedAt',
  'distractionInjectedAt',
  'distractionForegroundAt',
  'recoverySwitchAt',
  'confirmationRestoredAt',
  'yesClickAt',
];

/** Validate strict confirm → distraction → recovery → click ordering. */
export function modalRecoveryActionTimeline(timeline) {
  if (timeline === null || typeof timeline !== 'object' || Array.isArray(timeline)) return null;
  const normalized = {};
  for (const field of TIMELINE_FIELDS) {
    const value = timeline[field];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    normalized[field] = value;
  }
  for (let index = 1; index < TIMELINE_FIELDS.length; index++) {
    if (normalized[TIMELINE_FIELDS[index]] <= normalized[TIMELINE_FIELDS[index - 1]]) return null;
  }
  return normalized;
}

/** The distractor must be a genuine unrelated, non-modal foreground window. */
export function modalRecoveryDistractionMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { distractorIdentity, targetPid, mainWindowId, saveAsWindowId, confirmWindowId } = input;
  if (!Number.isInteger(targetPid) || targetPid <= 0 ||
      typeof mainWindowId !== 'string' || typeof saveAsWindowId !== 'string' || typeof confirmWindowId !== 'string') return false;
  const identity = distractorIdentity;
  return identity !== null && typeof identity === 'object' && identity.status === 'ok' &&
    typeof identity.window_id === 'string' && /^win32:[1-9][0-9]{0,9}$/.test(identity.window_id) &&
    identity.window_id !== mainWindowId && identity.window_id !== saveAsWindowId && identity.window_id !== confirmWindowId &&
    Number.isInteger(identity.pid) && identity.pid > 0 && identity.pid !== targetPid &&
    typeof identity.title === 'string' && identity.title.trim() !== '' &&
    identity.owner_window_id === null && identity.is_modal === false && identity.foreground === true;
}

/** Require one exact recovery switch and zero physical actions in the closed distraction interval. */
export function modalRecoveryPhysicalMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { timeline, recoverySwitches, actionsDuringDistraction, confirmWindowId } = input;
  const ordered = modalRecoveryActionTimeline(timeline);
  if (!ordered || typeof confirmWindowId !== 'string' || !Array.isArray(recoverySwitches) ||
      recoverySwitches.length !== 1 || !Array.isArray(actionsDuringDistraction)) return false;
  const recovery = recoverySwitches[0];
  if (recovery?.at !== ordered.recoverySwitchAt || recovery?.windowId !== confirmWindowId) return false;
  return actionsDuringDistraction.every(action => {
    if (action === null || typeof action !== 'object' || typeof action.kind !== 'string' ||
        typeof action.at !== 'number' || !Number.isFinite(action.at)) return false;
    return action.at < ordered.distractionInjectedAt || action.at > ordered.confirmationRestoredAt;
  });
}

/** VLM must never see the distractor; production must fully re-perceive the confirmation after recovery. */
export function modalRecoveryVlmMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { requests, distractorWindowId, confirmWindowId, recoverySwitchAt, recoverySnapshots } = input;
  if (!Array.isArray(requests) || requests.length === 0 || typeof distractorWindowId !== 'string' ||
      typeof confirmWindowId !== 'string' || typeof recoverySwitchAt !== 'number' || !Number.isFinite(recoverySwitchAt) ||
      !Array.isArray(recoverySnapshots)) return false;
  if (requests.some(request => request?.windowId === distractorWindowId)) return false;
  return requests.some(request => request?.windowId === confirmWindowId) &&
    recoverySnapshots.some(snapshot => snapshot?.takenAt > recoverySwitchAt &&
      Array.isArray(snapshot.labels) && snapshot.labels.includes('是(Y)') && snapshot.labels.includes('否(N)') &&
      Array.isArray(snapshot.notes) && snapshot.notes.includes('vlm-window-scoped'));
}

/** Combine the proven overwrite result with independent distraction and recovery evidence. */
export function modalRecoveryEvidenceMatches(input = {}) {
  if (input === null || typeof input !== 'object') return false;
  const { baseEvidence, distractorIdentity, targetPid, timeline, recoverySwitches,
    actionsDuringDistraction, requests, recoverySnapshots } = input;
  const confirmWindowId = baseEvidence?.confirmIdentity?.dialogWindowId;
  return overwriteEvidenceMatches(baseEvidence) &&
    modalRecoveryDistractionMatches({
      distractorIdentity,
      targetPid,
      mainWindowId: baseEvidence?.saveAsIdentity?.mainWindowId,
      saveAsWindowId: baseEvidence?.saveAsIdentity?.dialogWindowId,
      confirmWindowId,
    }) &&
    modalRecoveryPhysicalMatches({ timeline, recoverySwitches, actionsDuringDistraction, confirmWindowId }) &&
    modalRecoveryVlmMatches({
      requests,
      distractorWindowId: distractorIdentity?.window_id,
      confirmWindowId,
      recoverySwitchAt: timeline?.recoverySwitchAt,
      recoverySnapshots,
    });
}
