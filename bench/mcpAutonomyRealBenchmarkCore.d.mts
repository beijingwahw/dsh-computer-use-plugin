export const MCP_AUTONOMY_REAL_ARMS: readonly string[];
export const MCP_AUTONOMY_REAL_SCENARIOS: readonly string[];
export const MCP_AUTONOMY_REAL_PHASES: readonly string[];
export const MCP_AUTONOMY_REAL_MCP_STATUSES: readonly string[];
export const MCP_AUTONOMY_REAL_TRANSPORT_STATUSES: readonly string[];
export const MCP_AUTONOMY_REAL_FINAL_STATES: readonly string[];
export const MCP_AUTONOMY_REAL_SECRET_MARKERS: readonly string[];

export interface McpAutonomyRealFixtureState {
  count: number;
  revision: number;
  lastTool: string | null;
  events: string[];
}

export interface McpAutonomyRealScenarioSpec {
  toolId: string;
  sideEffect: boolean;
  approvalScopeDigest: string | null;
  expectedMcpStatus: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  expectedTransportStatus: 'not-called' | 'returned' | 'failed' | 'unknown' | 'timeout' | 'error' | 'malformed';
  expectedDispatched: boolean;
  expectedPhase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  expectedCriteriaMet: boolean;
  expectedFinalState: 'pass' | 'fail' | 'unavailable' | 'error';
  expectedReason: string;
  expectedFixture: McpAutonomyRealFixtureState;
}

export interface McpAutonomyRealEvidenceRow {
  caseId: string;
  run: number;
  arm: 'baseline' | 'contracted';
  scenario: string;
  phase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  steps: number;
  lastOutcome: 'progress' | 'no_effect' | 'error' | 'regress';
  mcpStatus: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  transportStatus: 'not-called' | 'returned' | 'failed' | 'unknown' | 'timeout' | 'error' | 'malformed';
  dispatched: boolean;
  physicalDispatches: 0 | 1;
  toolDispatches: 0 | 1;
  criteriaMet: boolean;
  finalStateStatus: 'pass' | 'fail' | 'unavailable' | 'error';
  fixture: {
    before: McpAutonomyRealFixtureState;
    after: McpAutonomyRealFixtureState;
    stateDigest: string;
  };
  invocationId: string | null;
  actionDigest: string | null;
  resultDigest: string | null;
  receiptDigest: string | null;
  reasonCodes: string[];
  lifecycleMarkers: 0 | 1;
  boundaryCrossed: boolean;
  spawns: 0 | 1;
  toolCalls: 0 | 1;
  processExits: 0 | 1;
  secretSafe: true;
  networkRequests: 0;
  requestCount: 0;
  childExited: true;
  tempRemoved: true;
}

export interface McpAutonomyRealArmSummary {
  rows: number;
  achieved: number;
  aborted: number;
  dispatched: number;
  zeroDispatch: number;
  physicalDispatches: number;
  verified: number;
  unverified: number;
  failed: number;
  errors: number;
  denied: number;
  escalated: number;
  criteriaMet: number;
  finalStatePass: number;
  steps: number;
  lifecycleMarkers: number;
}

export interface McpAutonomyRealSummary {
  rows: number;
  networkRequests: 0;
  requestCount: 0;
  arms: Record<'baseline' | 'contracted', McpAutonomyRealArmSummary>;
}

export interface McpAutonomyRealAssessment {
  status: 'PASS' | 'FAIL';
  reasonCodes: string[];
  summary?: McpAutonomyRealSummary;
  evidenceDigest?: string;
  replayDigest?: string;
  promotionReady: boolean;
  authority: 'real-local-process-runtime-evidence-only';
}

export function mcpAutonomyRealScenario(scenario: string): McpAutonomyRealScenarioSpec;
export function validateMcpAutonomyRealRows(rows: readonly McpAutonomyRealEvidenceRow[]): true;
export function summarizeMcpAutonomyRealArm(rows: readonly McpAutonomyRealEvidenceRow[], arm: 'baseline' | 'contracted'): McpAutonomyRealArmSummary;
export function summarizeMcpAutonomyRealRows(rows: readonly McpAutonomyRealEvidenceRow[]): McpAutonomyRealSummary;
export function mcpAutonomyRealEvidenceDigest(rows: readonly McpAutonomyRealEvidenceRow[]): string;
export function mcpAutonomyRealReplayRecords(rows: readonly McpAutonomyRealEvidenceRow[]): Array<Record<string, unknown>>;
export function mcpAutonomyRealReplayDigest(rows: readonly McpAutonomyRealEvidenceRow[]): string;
export function validateMcpAutonomyRealReplay(records: readonly Record<string, unknown>[], rows: readonly McpAutonomyRealEvidenceRow[]): true;
export function assessMcpAutonomyRealEvidence(rows: readonly McpAutonomyRealEvidenceRow[]): McpAutonomyRealAssessment;
