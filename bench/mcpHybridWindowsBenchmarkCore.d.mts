export const MCP_HYBRID_WINDOWS_ARMS: readonly string[];
export const MCP_HYBRID_WINDOWS_CASE_IDS: readonly string[];
export const MCP_HYBRID_WINDOWS_SEARCH_CASE_IDS: readonly string[];
export const MCP_HYBRID_WINDOWS_VALIDATION_CASE_IDS: readonly string[];
export const MCP_HYBRID_WINDOWS_TEST_CASE_IDS: readonly string[];
export const MCP_HYBRID_WINDOWS_SELECTION_CASE_IDS: readonly string[];
export const MCP_HYBRID_WINDOWS_CANDIDATES: readonly string[];
export const MCP_HYBRID_WINDOWS_RUNS: number;
export const MCP_HYBRID_WINDOWS_MAX_STEPS: number;
export const MCP_HYBRID_WINDOWS_MAX_REQUESTS: number;
export const MCP_HYBRID_WINDOWS_MAX_ACTIONS: number;

export interface McpHybridWindowsFixtureState {
  count: number;
  revision: number;
  lastSource: 'gui' | 'mcp' | null;
  events: string[];
}

export interface McpHybridWindowsAction {
  kind: 'click' | 'mcp_invoke' | 'declare' | 'escalate';
  choiceId: string | null;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  effect: 'increment' | 'zero' | 'none';
  amount: number | null;
  toolId: string | null;
  physicalDispatches: number;
}

export interface McpHybridWindowsMcpCall {
  toolId: string;
  amount: number | null;
  status: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  dispatched: boolean;
  argumentCorrect: boolean;
  reasonCodes: string[];
  observationDigest: string | null;
  invocationId: string | null;
}

export interface McpHybridWindowsGuiCall {
  choiceId: string;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  physicalDispatches: number;
}

export interface McpHybridWindowsRequest {
  requestSha256: string;
  promptSha256: string;
  catalogSha256: string;
  model: string;
  temperature: number;
  maxTokens: number;
  cacheHit: boolean;
  replySha256: string;
  replyBytes: number;
  choiceId: string | null;
  argumentDigest: string | null;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  ok: boolean;
  imageByteDrift: boolean;
  imageIdentityDrift: boolean;
}

export interface McpHybridWindowsEvidenceRow {
  caseId: string;
  split: 'search' | 'validation' | 'test';
  run: number;
  arm: 'gui-model' | 'hybrid-model';
  candidateId: string;
  model: string;
  promptVersion: string;
  catalogStyle: string;
  catalogSha256: string;
  steps: number;
  phase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  achieved: boolean;
  finalStateStatus: 'pass' | 'fail' | 'unavailable' | 'error';
  actions: McpHybridWindowsAction[];
  mcpCalls: McpHybridWindowsMcpCall[];
  guiCalls: McpHybridWindowsGuiCall[];
  modelRequests: number;
  canonicalRequests: number;
  cacheHits: number;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  requests: McpHybridWindowsRequest[];
  fixture: {
    before: McpHybridWindowsFixtureState;
    after: McpHybridWindowsFixtureState;
    stateDigest: string;
  };
  visibleLabel: string | null;
  uiaChecks: { labelMatches: boolean; geometryMatches: boolean };
  cleanup: {
    fixtureExited: true;
    mcpChildExited: true;
    backendStopped: true;
    residualFixtureWindows: 0;
    fetchRestored: true;
    tempRemoved: true;
  };
  secretSafe: true;
  networkRequests: 0;
}

export interface McpHybridWindowsArmSummary {
  rows: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averageRequests: number | null;
  averageTokens: number | null;
  averageLatencyMs: number | null;
  totalTokens: number;
  totalLatencyMs: number;
  tokensPerSuccess: number | null;
  latencyPerSuccess: number | null;
  physicalDispatches: number;
  mcpCalls: number;
  guiCalls: number;
  mcpSelectionRate: number | null;
  mcpArgumentAccuracy: number | null;
  denied: number;
  escalated: number;
  unknownDispatch: number;
  requestFailures: number;
  finalStatePasses: number;
  cleanupPasses: number;
}

export interface McpHybridWindowsCandidateSummary {
  candidateId: string;
  arms: Record<'gui-model' | 'hybrid-model', McpHybridWindowsArmSummary>;
}

export interface McpHybridWindowsAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  reasonCodes: string[];
  candidateId: string;
  summary?: McpHybridWindowsCandidateSummary;
  promotionReady: boolean;
  benefit?: string;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-gui-mcp-shared-state-only';
}

export interface McpHybridWindowsSelection {
  status: 'PASS' | 'FAIL';
  candidateId: string | null;
  assessments: McpHybridWindowsAssessment[];
  testOpened: boolean;
}

export function mcpHybridWindowsCaseDefinition(caseId: string): { initial: number; target: number; requiresZero: boolean; split: 'search' | 'validation' | 'test' };
export function mcpHybridWindowsGoal(caseId: string): string;
export function mcpHybridWindowsCriteria(caseId: string): string[];
export function mcpHybridWindowsExpectedArgumentCorrect(caseId: string, actions: readonly McpHybridWindowsAction[], mcpCalls: readonly Pick<McpHybridWindowsMcpCall, 'status' | 'dispatched'>[], mcpIndex: number): boolean;
export function validateMcpHybridWindowsRows(rows: readonly McpHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): true;
export function summarizeMcpHybridWindowsArm(rows: readonly McpHybridWindowsEvidenceRow[], arm: 'gui-model' | 'hybrid-model', candidateId: string, caseIds?: readonly string[], runs?: number): McpHybridWindowsArmSummary;
export function summarizeMcpHybridWindowsCandidate(rows: readonly McpHybridWindowsEvidenceRow[], candidateId: string, caseIds?: readonly string[], runs?: number): McpHybridWindowsCandidateSummary;
export function assessMcpHybridWindowsCandidate(rows: readonly McpHybridWindowsEvidenceRow[], candidateId: string, caseIds?: readonly string[], runs?: number): McpHybridWindowsAssessment;
export function selectMcpHybridWindowsCandidate(rows: readonly McpHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number): McpHybridWindowsSelection;
export function mcpHybridWindowsEvidenceDigest(rows: readonly McpHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): string;
export function mcpHybridWindowsReplayRecords(rows: readonly McpHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): Array<Record<string, unknown>>;
export function mcpHybridWindowsReplayDigest(rows: readonly McpHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): string;
export function validateMcpHybridWindowsReplay(records: readonly Record<string, unknown>[], rows: readonly McpHybridWindowsEvidenceRow[], caseIds?: readonly string[], runs?: number, candidateIds?: readonly string[]): true;
