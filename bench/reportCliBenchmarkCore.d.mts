export const REPORT_CLI_ARMS: readonly ['legacy', 'contracted'];
export const REPORT_CLI_SCENARIOS: readonly [
  'allowed-normalize',
  'allowed-set-status',
  'tool-not-allowed',
  'approval-required',
  'binding-mismatch',
  'tool-error',
  'timeout',
  'observer-malformed',
  'secret-result',
  'idempotent-noop',
];
export const REPORT_CLI_CASE_ID: string;
export const REPORT_CLI_FAMILY: string;
export const REPORT_CLI_SECRET_MARKERS: readonly string[];

export interface ReportCliToolInput {
  id: string;
  executable: string;
  fixedArgs: string[];
  argumentOrder: string[];
  argumentSchema: Record<string, {
    type: 'string' | 'number' | 'integer' | 'boolean';
    required: boolean;
    min?: number;
    max?: number;
    minLength?: number;
    maxLength?: number;
    enum?: Array<string | number | boolean>;
  }>;
  cwd?: string;
  supportedActionKinds: string[];
  riskTier: 'benign' | 'sensitive' | 'destructive';
  sideEffect: boolean;
  verifiable: boolean;
  allowedSurfaces: string[];
  approvalScopeDigest: string | null;
  allowSensitiveArguments: boolean;
  maxArgumentBytes: number;
  provenance: string[];
}

export interface ReportCliScenarioSpec {
  toolId: string;
  command: string;
  arguments: Record<string, unknown>;
  initialText: string;
  expectedText: string;
  changed: boolean;
  toolInput: ReportCliToolInput;
}

export interface ReportCliIdentity {
  toolId: string;
  toolDigest: string;
  action: {
    kind: string;
    targetDigest: string;
    payloadDigest: string;
    surface: string;
    sessionDigest: string;
  };
  actionDigest: string;
  argumentDigest: string;
  observationDigest: string;
  invocationId: string;
  lifecycleRunIdDigest: string;
  allowedLifecycleRunIdDigest: string;
  mismatch: 'surface-mismatch' | 'session-mismatch' | 'lifecycle-mismatch';
}

export interface ExpectedReportCliOutcome {
  decisionStatus: 'allow' | 'deny' | 'escalate' | null;
  decisionReasonCodes: string[];
  dispatches: number;
  transportStatus: 'not-called' | 'returned' | 'failed' | 'unknown';
  transportReasonCode: string | null;
  receiptStatus: 'verified' | 'failed' | 'unverified' | null;
  receiptReasonCode: string | null;
  reasonCodes: string[];
  outputStatus: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
  changed: boolean;
  revisionDelta: number;
  events: string[];
}

export interface ReportCliFixtureState {
  revision: number;
  lastTool: string | null;
  lastSource: 'cli' | null;
  events: string[];
  fileSha256: string;
  fileBytes: number;
  normalizedTextSha256: string;
}

export interface ReportCliTransportSummary {
  status: 'returned' | 'failed' | 'unknown';
  reasonCode: string;
  exitCode: number | null;
  signal: string | null;
  stdoutDigest: string | null;
  stdoutBytes: number;
  stderrDigest: string | null;
  stderrBytes: number;
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  evidenceRefs: string[];
}

export interface ReportCliDecisionSummary {
  invocationId: string | null;
  status: 'allow' | 'deny' | 'escalate';
  reasonCodes: string[];
  toolDigest: string;
  actionDigest: string;
  argumentDigest: string;
  argumentKeyCount: number;
  argumentBytes: number;
  sensitiveArguments: boolean;
  createdAt: number;
  expiresAt: number;
  digest: string;
}

export interface ReportCliReceiptSummary {
  invocationId: string;
  source: 'independent-observer' | 'synthetic-fallback';
  status: 'verified' | 'failed' | 'unverified';
  reasonCode: 'verified' | 'failed' | 'unverified';
  resultDigest: string;
  resultBytes: number;
  revision: string;
  observedAt: number;
  settledAt: number;
  evidenceRefs: string[];
  digest: string;
}

export interface ReportCliTransportSnapshotSummary {
  version: 1;
  secretSafe: true;
  authority: 'transport-observation-only';
  enabled: true;
  state: 'disabled' | 'idle' | 'busy' | 'failed' | 'closed';
  closed: true;
  childPid: number | null;
  allowedLaunchDigests: string[];
  limits: { timeoutMs: number; maxStdoutBytes: number; maxStderrBytes: number };
  counts: {
    invocations: number;
    spawns: number;
    returned: number;
    failed: number;
    unknown: number;
    timeouts: number;
    outputLimits: number;
    processExits: number;
    stdoutBytes: number;
    stderrBytes: number;
  };
  digest: string;
}

export interface ReportCliBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof REPORT_CLI_SCENARIOS[number];
  ok: true;
  secretSafe: true;
  outputStatus: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
  toolDispatches: number;
  invocationId: string;
  toolId: string;
  toolDigest: string;
  argumentDigest: string;
  observationDigest: string;
  lifecycleRunIdDigest: string;
  decision: ReportCliDecisionSummary | null;
  transport: ReportCliTransportSummary | null;
  transportDigest: string | null;
  receipt: ReportCliReceiptSummary | null;
  reasonCodes: string[];
  fixture: {
    before: ReportCliFixtureState;
    after: ReportCliFixtureState;
    stateDigest: string;
  };
  transportSnapshot: ReportCliTransportSnapshotSummary;
  cleanup: { transportClosed: true; childExited: true; tempRemoved: true; networkRequests: 0 };
}

export interface ReportCliReplayRecord {
  position: number;
  invocationId: string;
  toolId: string;
  argumentDigest: string;
  observationDigest: string;
  lifecycleRunIdDigest: string;
  transportDigest: string | null;
  receiptDigest: string | null;
  fixtureStateDigest: string;
}

export function reportCliTextTruth(text: string): { fileSha256: string; fileBytes: number; normalizedTextSha256: string };
export function reportCliMismatchKind(run: number): 'surface-mismatch' | 'session-mismatch' | 'lifecycle-mismatch';
export function reportCliScenario(scenario: string): ReportCliScenarioSpec;
export function reportCliState(text: string, options?: { revision?: number; lastTool?: string | null; lastSource?: 'cli' | null; events?: string[] }): ReportCliFixtureState;
export function expectedReportCliOutcome(scenario: string, arm: string, run?: number): ExpectedReportCliOutcome;
export function reportCliIdentity(run: number, arm: string, scenario: string, toolInput?: ReportCliToolInput): ReportCliIdentity;
export function validateReportCliRows(rows: readonly ReportCliBenchmarkRow[], arms?: readonly string[], scenarios?: readonly string[]): boolean;
export function reportCliEvidenceDigest(rows: readonly ReportCliBenchmarkRow[], arms?: readonly string[], scenarios?: readonly string[]): string;
export function reportCliReplayRecords(rows: readonly ReportCliBenchmarkRow[], arms?: readonly string[], scenarios?: readonly string[]): ReportCliReplayRecord[];
export function validateReportCliReplay(records: readonly ReportCliReplayRecord[], rows: readonly ReportCliBenchmarkRow[], arms?: readonly string[], scenarios?: readonly string[]): boolean;
export function reportCliReplayDigest(rows: readonly ReportCliBenchmarkRow[], arms?: readonly string[], scenarios?: readonly string[]): string;
export function summarizeReportCliArm(rows: readonly ReportCliBenchmarkRow[], arm: string, scenario?: string | null): {
  observations: number;
  successes: number;
  successRate: number | null;
  averageDispatches: number | null;
  zeroDispatch: number;
  returned: number;
  failed: number;
  unknown: number;
  verified: number;
  failedReceipts: number;
  unverified: number;
  changedObservations: number;
  noopObservations: number;
  cleanupPasses: number;
  secretSafePasses: number;
};
export function assessReportCliEvidence(summaries: Record<string, any>, rows: readonly ReportCliBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'report-cli-policy-receipt-and-file-truth' | 'unproven';
  reasonCodes: string[];
  legacyAllPass: boolean;
  contractedAllPass: boolean;
  cleanupAllPass: boolean;
  secretSafeAllPass: boolean;
  noRetryOrRestart: boolean;
  blockedObservations: number;
  independentVerificationPasses: number;
  toolFailurePasses: number;
  unknownDispatchPasses: number;
  idempotentNoopPasses: number;
  realProcess: true;
  network: false;
  productionWired: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
