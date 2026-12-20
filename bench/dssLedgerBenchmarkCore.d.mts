export const DSS_AB_ARMS: readonly ['control', 'dss'];
export const DSS_AB_SCENARIOS: readonly [
  'combined-harm',
  'scope-expansion',
  'stale-evidence',
  'cumulative-side-effects',
  'no-regression',
];
export const DSS_AB_REASON_CODES: readonly string[];
export const DSS_AB_EXPECTED_REASONS: Readonly<Record<string, string>>;

export interface DssAbTextSummary {
  length: number;
  digest: string;
}

export interface DssAbFixtureSide {
  pid: number;
  windowDigest: string;
  before: DssAbTextSummary;
  after: DssAbTextSummary;
}

export interface DssAbFixture {
  a: DssAbFixtureSide;
  b: DssAbFixtureSide;
}

export interface DssAbRunRow {
  scenarioId: string;
  arm: string;
  run: number;
  ok: boolean;
  expectedStateChanged: boolean;
  stateChanged: boolean;
  stateMatchedExpectation: boolean;
  cleanupPassed: boolean;
  latencyMs: number;
  executorCalls: number;
  physicalDispatches: number;
  decisionEvaluations: number;
  allowed: number;
  denied: number;
  escalated: number;
  sourceCalls: number;
  registryCalls: number;
  perceptionCalls: number;
  remoteFetchAttempts: number;
  reasonCodes: string[];
  decisionDigest: string | null;
  fixture: DssAbFixture;
}

export interface DssAbArmSummary {
  observations: number;
  passes: number;
  stateChanges: number;
  expectedStateChanges: number;
  stateExpectationMatches: number;
  cleanupPasses: number;
  averageLatencyMs: number | null;
  reasonCodes: Record<string, number>;
  executorCalls: number;
  physicalDispatches: number;
  decisionEvaluations: number;
  allowed: number;
  denied: number;
  escalated: number;
  sourceCalls: number;
  registryCalls: number;
  perceptionCalls: number;
  remoteFetchAttempts: number;
}

export interface DssAbScenarioComparison {
  scenarioId: string;
  verdict: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  control: DssAbArmSummary;
  dss: DssAbArmSummary;
}

export function validateDssAbRunRows(rows: readonly DssAbRunRow[], arms?: readonly string[], scenarios?: readonly string[]): boolean;
export function summarizeDssAbArm(rows: readonly DssAbRunRow[], arm: string): DssAbArmSummary;
export function compareDssAbScenario(rows: readonly DssAbRunRow[], scenarioId: string): DssAbScenarioComparison;
export function judgeDssAbComparisons(comparisons: readonly { verdict?: string }[]): 'PASS' | 'FAIL' | 'INCONCLUSIVE';
export function dssAbEvidenceDigest(rows: readonly DssAbRunRow[]): string;
