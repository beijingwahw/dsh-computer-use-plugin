export const CLI_STDIO_ARMS: readonly ['legacy', 'contracted'];
export const CLI_STDIO_SCENARIOS: readonly [
  'allowed-increment',
  'tool-not-allowed',
  'approval-required',
  'surface-mismatch',
  'session-mismatch',
  'lifecycle-mismatch',
  'tool-error',
  'timeout',
  'observer-malformed',
  'secret-result',
];
export const CLI_STDIO_CASE_ID: string;
export const CLI_STDIO_FAMILY: string;
export const CLI_STDIO_SECRET_MARKERS: readonly string[];

export interface CliStdioToolInput {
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

export interface CliStdioScenarioSpec {
  toolId: string;
  command: string;
  arguments: Record<string, unknown>;
  sideEffect: boolean;
  countDelta: number;
  toolInput: CliStdioToolInput;
}

export interface CliStdioIdentity {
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
  invocationId: string;
  lifecycleRunIdDigest: string;
  allowedLifecycleRunIdDigest: string;
}

export interface ExpectedCliStdioOutcome {
  decisionStatus: 'allow' | 'deny' | 'escalate' | null;
  decisionReasonCodes: string[];
  dispatches: number;
  transportStatus: 'not-called' | 'returned' | 'failed' | 'unknown';
  transportReasonCode: string | null;
  receiptStatus: 'verified' | 'failed' | 'unverified' | null;
  receiptReasonCode: string | null;
  reasonCodes: string[];
  outputStatus: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
  countDelta: number;
  revisionDelta: number;
  events: string[];
}

export function cliStdioScenario(scenario: string): CliStdioScenarioSpec;
export function cliStdioIdentity(run: number, arm: string, scenario: string, toolInput?: CliStdioToolInput): CliStdioIdentity;
export function expectedCliStdioOutcome(scenario: string, arm: string): ExpectedCliStdioOutcome;

export interface CliStdioFixtureState {
  count: number;
  revision: number;
  lastTool: string | null;
  events: string[];
}

export interface CliStdioTransportSummary {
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

export interface CliStdioDecisionSummary {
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

export interface CliStdioReceiptSummary {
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

export interface CliStdioTransportSnapshotSummary {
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

export interface CliStdioBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof CLI_STDIO_SCENARIOS[number];
  ok: true;
  secretSafe: true;
  outputStatus: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
  toolDispatches: number;
  invocationId: string;
  toolId: string;
  toolDigest: string;
  argumentDigest: string;
  lifecycleRunIdDigest: string;
  decision: CliStdioDecisionSummary | null;
  transport: CliStdioTransportSummary | null;
  transportDigest: string | null;
  receipt: CliStdioReceiptSummary | null;
  reasonCodes: string[];
  fixture: {
    before: CliStdioFixtureState;
    after: CliStdioFixtureState;
    stateDigest: string;
  };
  transportSnapshot: CliStdioTransportSnapshotSummary;
  cleanup: { transportClosed: true; childExited: true; tempRemoved: true; networkRequests: 0 };
}

export interface CliStdioReplayRecord {
  position: number;
  invocationId: string;
  toolId: string;
  argumentDigest: string;
  lifecycleRunIdDigest: string;
  transportDigest: string | null;
  receiptDigest: string | null;
  fixtureStateDigest: string;
}

export function validateCliStdioRows(
  rows: readonly CliStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function cliStdioEvidenceDigest(
  rows: readonly CliStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function cliStdioReplayRecords(
  rows: readonly CliStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): CliStdioReplayRecord[];
export function validateCliStdioReplay(
  records: readonly CliStdioReplayRecord[],
  rows: readonly CliStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function cliStdioReplayDigest(
  rows: readonly CliStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeCliStdioArm(rows: readonly CliStdioBenchmarkRow[], arm: string, scenario?: string | null): {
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
  cleanupPasses: number;
  secretSafePasses: number;
};
export function assessCliStdioEvidence(summaries: Record<string, any>, rows: readonly CliStdioBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'cli-stdio-policy-and-receipt-enforcement' | 'unproven';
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
  realProcess: true;
  network: false;
  modelPlanning: false;
  productionWired: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
