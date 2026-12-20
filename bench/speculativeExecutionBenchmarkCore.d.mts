export const SPECULATIVE_LATENCY_MODES: readonly ['committed', 'timeout-fallback', 'budget-fallback', 'disabled'];

export interface SpeculativeLatencyInput {
  prefixMs?: number;
  authorizationMs?: number;
  eodaMs?: number;
  reservationMs?: number;
  recheckMs?: number;
  shadowMs?: number;
  liveExecutionMs?: number;
  commitMs?: number;
  maxReadyMs?: number;
  maxExposedWaitMs?: number;
  liveCommitBoundary?: boolean;
}

export interface SpeculativeLatencyModel {
  mode: typeof SPECULATIVE_LATENCY_MODES[number];
  serialCriticalPathMs: number;
  overlappedCriticalPathMs: number;
  savedMs: number;
  speedup: number;
  gateMs: number;
  shadowWaitMs: number;
  postGateMs: number;
  maxReadyMs: number;
}

export function modelSpeculativeLatency(input: SpeculativeLatencyInput): SpeculativeLatencyModel;
export function summarizeSpeculativeLatency(rows: readonly SpeculativeLatencyInput[]): {
  observations: number;
  committed: number;
  timeouts: number;
  budgetMisses: number;
  disabled: number;
  meanSerialCriticalPathMs: number;
  meanOverlappedCriticalPathMs: number;
  meanSavedMs: number;
  meanSpeedup: number;
};
