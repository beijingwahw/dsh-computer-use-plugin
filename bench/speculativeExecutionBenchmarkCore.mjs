// Deterministic critical-path model for host-owned speculative execution.
// This models overlap mechanics only. It does not claim a desktop benchmark,
// task-success gain, or a particular host implementation.

export const SPECULATIVE_LATENCY_MODES = Object.freeze([
  'committed',
  'timeout-fallback',
  'budget-fallback',
  'disabled',
]);

const MAX_MS = 60 * 60 * 1000;

function ms(value, name) {
  if (!Number.isFinite(value) || value < 0 || value > MAX_MS) {
    throw new Error(`${name} must be a finite duration between 0 and ${MAX_MS}`);
  }
  return value;
}

function readyDeadline(value) {
  if (!Number.isFinite(value) || value < 1 || value > 30_000) {
    throw new Error('maxReadyMs must be between 1 and 30000');
  }
  return Math.floor(value);
}

/**
 * Model one action after the policy/freshness prefix has completed.
 * The loop awaits authorization, EODA and the first run reservation in
 * order. Only shadow work overlaps them. Models the no-trace, known-effect
 * paths. A lost publication receipt never enters the fallback arm.
 */
export function modelSpeculativeLatency(input) {
  if (!input || typeof input !== 'object') throw new Error('latency input must be an object');
  const prefixMs = ms(input.prefixMs ?? 0, 'prefixMs');
  const authorizationMs = ms(input.authorizationMs ?? 0, 'authorizationMs');
  const eodaMs = ms(input.eodaMs ?? 0, 'eodaMs');
  const shadowMs = ms(input.shadowMs ?? 0, 'shadowMs');
  const liveExecutionMs = ms(input.liveExecutionMs ?? 0, 'liveExecutionMs');
  const commitMs = ms(input.commitMs ?? 0, 'commitMs');
  const reservationMs = ms(input.reservationMs ?? 0, 'reservationMs');
  const recheckMs = ms(input.recheckMs ?? 0, 'recheckMs');
  const maxReadyMs = readyDeadline(input.maxReadyMs ?? 500);
  const budgetMs = Math.min(maxReadyMs, Math.floor(ms(input.maxExposedWaitMs ?? maxReadyMs, 'maxExposedWaitMs')));
  const serialGateMs = authorizationMs + eodaMs;
  const serialCriticalPathMs = prefixMs + serialGateMs + liveExecutionMs;

  if (input.liveCommitBoundary !== true) {
    return {
      mode: 'disabled',
      serialCriticalPathMs,
      overlappedCriticalPathMs: serialCriticalPathMs,
      savedMs: 0,
      speedup: 1,
      gateMs: serialGateMs,
      shadowWaitMs: 0,
      postGateMs: liveExecutionMs,
      maxReadyMs,
    };
  }

  const gateMs = serialGateMs + reservationMs;
  const remainingMs = Math.max(0, maxReadyMs - gateMs);
  const exposedMs = Math.max(0, shadowMs - gateMs);
  const shadowWaitMs = Math.min(exposedMs, remainingMs, budgetMs);
  const ready = remainingMs > 0 && (exposedMs === 0 || exposedMs < Math.min(remainingMs, budgetMs));
  const gateAndShadowMs = gateMs + shadowWaitMs;
  const postGateMs = recheckMs + (ready ? commitMs : liveExecutionMs);
  const overlappedCriticalPathMs = prefixMs + gateAndShadowMs + postGateMs;
  const savedMs = serialCriticalPathMs - overlappedCriticalPathMs;
  return {
    mode: ready ? 'committed' : budgetMs < remainingMs ? 'budget-fallback' : 'timeout-fallback',
    serialCriticalPathMs,
    overlappedCriticalPathMs,
    savedMs,
    speedup: overlappedCriticalPathMs === 0 && serialCriticalPathMs === 0 ? 1 : serialCriticalPathMs / overlappedCriticalPathMs,
    gateMs,
    shadowWaitMs,
    postGateMs,
    maxReadyMs,
  };
}

export function summarizeSpeculativeLatency(rows) {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('latency rows are empty');
  const modeled = rows.map(modelSpeculativeLatency);
  const mean = key => modeled.reduce((sum, row) => sum + row[key], 0) / modeled.length;
  return {
    observations: modeled.length,
    committed: modeled.filter(row => row.mode === 'committed').length,
    timeouts: modeled.filter(row => row.mode === 'timeout-fallback').length,
    budgetMisses: modeled.filter(row => row.mode === 'budget-fallback').length,
    disabled: modeled.filter(row => row.mode === 'disabled').length,
    meanSerialCriticalPathMs: mean('serialCriticalPathMs'),
    meanOverlappedCriticalPathMs: mean('overlappedCriticalPathMs'),
    meanSavedMs: mean('savedMs'),
    meanSpeedup: mean('speedup'),
  };
}
