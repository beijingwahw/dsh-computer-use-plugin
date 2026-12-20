/** Extract the causal runtime-recovery event indexes from fixture state. */
export function recoveryTimeline(state) {
  const events = Array.isArray(state?.events) ? state.events : [];
  return {
    reportIndex: events.indexOf('report:key'),
    distractionIndex: events.indexOf('distraction'),
    observedIndex: events.indexOf('distraction-observed'),
    recoveryIndex: events.indexOf('target-recovered'),
    ownerIndex: events.indexOf('owner:key'),
    noteIndex: events.indexOf('note:key'),
    applyIndex: events.indexOf('apply'),
  };
}

/** Return physical actions in the inclusive distraction interval, or null when time evidence is invalid. */
export function actionsDuringDistraction(actions, state) {
  const start = state?.distraction_injected_at_ms;
  const end = state?.target_recovered_at_ms;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || !Array.isArray(actions)) return null;
  return actions.filter(action => Number.isFinite(action?.at) && action.at >= start && action.at <= end);
}

/** Validate distraction/recovery causality and require zero physical actions while distracted. */
export function recoveryEvidenceMatches(state, actions) {
  if (!state || state.distraction_injected !== true || state.target_minimized !== true ||
      state.distraction_observed !== true || state.target_recovered_after_distraction !== true) return false;
  const start = state.distraction_injected_at_ms;
  const observed = state.distraction_observed_at_ms;
  const end = state.target_recovered_at_ms;
  if (![start, observed, end].every(Number.isFinite) || !(start <= observed && observed <= end)) return false;
  const timeline = recoveryTimeline(state);
  if (!(timeline.reportIndex >= 0 && timeline.distractionIndex > timeline.reportIndex &&
        timeline.observedIndex > timeline.distractionIndex && timeline.recoveryIndex > timeline.observedIndex &&
        timeline.ownerIndex >= 0 && timeline.noteIndex >= 0 &&
        timeline.applyIndex > timeline.recoveryIndex &&
        timeline.applyIndex > timeline.ownerIndex && timeline.applyIndex > timeline.noteIndex)) return false;
  const during = actionsDuringDistraction(actions, state);
  return during !== null && during.length === 0;
}
