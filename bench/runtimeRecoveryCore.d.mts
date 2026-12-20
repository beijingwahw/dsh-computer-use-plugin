export interface RecoveryTimeline {
  reportIndex: number;
  distractionIndex: number;
  observedIndex: number;
  recoveryIndex: number;
  ownerIndex: number;
  noteIndex: number;
  applyIndex: number;
}

export interface TimedAction {
  at: number;
}

export interface RecoveryState {
  events?: string[];
  distraction_injected?: boolean;
  target_minimized?: boolean;
  distraction_observed?: boolean;
  target_recovered_after_distraction?: boolean;
  distraction_injected_at_ms?: number | null;
  distraction_observed_at_ms?: number | null;
  target_recovered_at_ms?: number | null;
}

export function recoveryTimeline(state: RecoveryState | null | undefined): RecoveryTimeline;
export function actionsDuringDistraction<T extends TimedAction>(actions: readonly T[] | null | undefined, state: RecoveryState | null | undefined): T[] | null;
export function recoveryEvidenceMatches(state: RecoveryState | null | undefined, actions: readonly TimedAction[] | null | undefined): boolean;
