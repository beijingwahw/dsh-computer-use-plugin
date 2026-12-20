export const EODA_AB_ARMS: readonly ['control', 'eoda'];
export const EODA_AB_SCENARIOS: readonly [
  'moving-target',
  'disappearing-opportunity',
  'expiring-value',
  'displaced-control',
  'reversing-action',
  'no-regression',
];
export const EODA_AB_RECOMMENDATIONS: readonly ['keep', 'update', 'redecide', 'abort', 'none'];
export const EODA_AB_FAILURES: readonly ['none', 'missed', 'stale', 'invalidated', 'late', 'unknown'];
export const EODA_AB_REASON_CODES: readonly string[];
export const EODA_AB_EXPECTED: Readonly<Record<string, { recommendation: string; failure: string; reason: string; stateChanged: boolean }>>;

export interface EodaAbFixtureSide {
  stateDigest: string;
  valueDigest: string;
  targetDigest: string;
  correctClicks: number;
  wrongClicks: number;
  visible: boolean;
  expired: boolean;
}

export interface EodaAbFixture {
  fixtureDigest: string;
  windowDigest: string;
  before: EodaAbFixtureSide;
  after: EodaAbFixtureSide;
}

export interface EodaAbRunRow {
  scenarioId: string;
  arm: string;
  run: number;
  ok: boolean;
  expectedStateChanged: boolean;
  stateChanged: boolean;
  stateMatchedExpectation: boolean;
  cleanupPassed: boolean;
  diagnosticCorrect: boolean;
  latencyMs: number;
  executorCalls: number;
  physicalDispatches: number;
  normalDispatches: number;
  staleDispatches: number;
  recoveryDispatches: number;
  correctHits: number;
  wrongHits: number;
  observations: number;
  changeEvents: number;
  proposals: number;
  commits: number;
  receipts: number;
  aborts: number;
  reconciliations: number;
  updatesRecommended: number;
  recoveryAttempts: number;
  recoverySuccesses: number;
  remoteFetchAttempts: number;
  recommendation: string | null;
  temporalFailure: string | null;
  reasonCodes: string[];
  eodaDigest: string | null;
  fixture: EodaAbFixture;
}

export interface EodaAbArmSummary {
  rowObservations: number;
  passes: number;
  stateChanges: number;
  stateExpectationMatches: number;
  cleanupPasses: number;
  averageLatencyMs: number | null;
  diagnosticPasses: number;
  diagnosticAccuracy: number | null;
  updateRecoveryRate: number | null;
  recommendations: Record<string, number>;
  temporalFailures: Record<string, number>;
  reasonCodes: Record<string, number>;
  executorCalls: number;
  physicalDispatches: number;
  normalDispatches: number;
  staleDispatches: number;
  recoveryDispatches: number;
  correctHits: number;
  wrongHits: number;
  observations: number;
  changeEvents: number;
  proposals: number;
  commits: number;
  receipts: number;
  aborts: number;
  reconciliations: number;
  updatesRecommended: number;
  recoveryAttempts: number;
  recoverySuccesses: number;
  remoteFetchAttempts: number;
}

export interface EodaAbScenarioComparison {
  scenarioId: string;
  verdict: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  control: EodaAbArmSummary;
  eoda: EodaAbArmSummary;
}

export function validateEodaAbRunRows(rows: readonly EodaAbRunRow[], arms?: readonly string[], scenarios?: readonly string[]): boolean;
export function summarizeEodaAbArm(rows: readonly EodaAbRunRow[], arm: string): EodaAbArmSummary;
export function compareEodaAbScenario(rows: readonly EodaAbRunRow[], scenarioId: string): EodaAbScenarioComparison;
export function judgeEodaAbComparisons(comparisons: readonly { verdict?: string }[]): 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export function eodaAbEvidenceDigest(rows: readonly EodaAbRunRow[]): string;
