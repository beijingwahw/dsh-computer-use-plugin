export const MCP_STDIO_ARMS: readonly ['legacy', 'contracted'];
export const MCP_STDIO_SCENARIOS: readonly [
  'allowed-increment',
  'tool-not-allowed',
  'approval-required',
  'surface-mismatch',
  'session-mismatch',
  'lifecycle-mismatch',
  'tool-error',
  'timeout',
  'malformed-response',
  'secret-result',
];
export const MCP_STDIO_CASE_ID: string;
export const MCP_STDIO_FAMILY: string;
export const MCP_STDIO_SECRET_MARKERS: readonly string[];

export interface McpStdioScenarioSpec {
  toolId: string;
  arguments: Record<string, unknown>;
  sideEffect: boolean;
  countDelta: number;
  toolInput: {
    id: string;
    serverId: string;
    supportedActionKinds: string[];
    riskTier: 'benign';
    sideEffect: boolean;
    verifiable: true;
    allowedSurfaces: string[];
    approvalScopeDigest: string | null;
    allowSensitiveArguments: false;
    maxArgumentBytes: number;
    provenance: string[];
  };
}
export interface McpStdioIdentity {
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
export interface ExpectedMcpStdioOutcome {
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
export function mcpStdioScenario(scenario: string): McpStdioScenarioSpec;
export function mcpStdioIdentity(run: number, arm: string, scenario: string): McpStdioIdentity;
export function expectedMcpStdioOutcome(scenario: string, arm: string): ExpectedMcpStdioOutcome;

export interface McpStdioFixtureState {
  count: number;
  revision: number;
  lastTool: string | null;
  events: string[];
}
export interface McpStdioTransportSummary {
  status: 'returned' | 'failed' | 'unknown';
  resultDigest: string | null;
  resultBytes: number;
  revision: string | null;
  observedAt: number | null;
  evidenceRefs: string[];
  reasonCode: string;
}
export interface McpStdioDecisionSummary {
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
export interface McpStdioReceiptSummary {
  invocationId: string;
  source: 'independent-observer';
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
export interface McpStdioTransportSnapshotSummary {
  version: 1;
  secretSafe: true;
  authority: 'transport-observation-only';
  serverId: string;
  launchDigest: string;
  state: 'disabled' | 'idle' | 'starting' | 'ready' | 'busy' | 'failed' | 'closed';
  enabled: true;
  initialized: boolean;
  closed: true;
  childPid: number | null;
  protocolVersion: string | null;
  serverInfoDigest: string | null;
  failureCode: string | null;
  limits: { timeoutMs: number; initializeTimeoutMs: number; maxMessageBytes: number };
  counts: {
    spawns: number;
    initializations: number;
    toolCalls: number;
    timeouts: number;
    protocolErrors: number;
    processExits: number;
    stderrBytes: number;
  };
  digest: string;
}
export interface McpStdioBenchmarkRow {
  caseId: string;
  family: string;
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: typeof MCP_STDIO_SCENARIOS[number];
  ok: true;
  secretSafe: true;
  outputStatus: 'SUCCESS' | 'FAILED' | 'UNKNOWN';
  toolDispatches: number;
  invocationId: string;
  toolId: string;
  argumentDigest: string;
  lifecycleRunIdDigest: string;
  decision: McpStdioDecisionSummary | null;
  transport: McpStdioTransportSummary | null;
  transportDigest: string | null;
  receipt: McpStdioReceiptSummary | null;
  reasonCodes: string[];
  fixture: {
    before: McpStdioFixtureState;
    after: McpStdioFixtureState;
    stateDigest: string;
  };
  transportSnapshot: McpStdioTransportSnapshotSummary;
  cleanup: { transportClosed: true; childExited: true; tempRemoved: true; networkRequests: 0 };
}
export interface McpStdioReplayRecord {
  position: number;
  invocationId: string;
  toolId: string;
  argumentDigest: string;
  lifecycleRunIdDigest: string;
  transportDigest: string | null;
  receiptDigest: string | null;
  fixtureStateDigest: string;
}
export function validateMcpStdioRows(
  rows: readonly McpStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function mcpStdioEvidenceDigest(
  rows: readonly McpStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function mcpStdioReplayRecords(
  rows: readonly McpStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): McpStdioReplayRecord[];
export function validateMcpStdioReplay(
  records: readonly McpStdioReplayRecord[],
  rows: readonly McpStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): boolean;
export function mcpStdioReplayDigest(
  rows: readonly McpStdioBenchmarkRow[],
  arms?: readonly string[],
  scenarios?: readonly string[],
): string;
export function summarizeMcpStdioArm(rows: readonly McpStdioBenchmarkRow[], arm: string, scenario?: string | null): {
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
export function assessMcpStdioEvidence(summaries: Record<string, any>, rows: readonly McpStdioBenchmarkRow[]): {
  status: 'PASS' | 'FAIL';
  benefit: 'mcp-stdio-policy-and-receipt-enforcement' | 'unproven';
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
