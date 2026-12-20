export const MCP_HYBRID_MODEL_ARMS: readonly string[];
export const MCP_HYBRID_MODEL_CASE_IDS: readonly string[];
export const MCP_HYBRID_MODEL_V2_CASE_IDS: readonly string[];
export const MCP_HYBRID_MODEL_SCHEMA_VERSIONS: readonly string[];
export const MCP_HYBRID_MODEL_RUNS: number;
export const MCP_HYBRID_MODEL_MAX_STEPS: number;
export const MCP_HYBRID_MODEL_MAX_REQUESTS: number;
export const MCP_HYBRID_MODEL_MAX_ACTIONS: number;
export const MCP_HYBRID_MODEL_CATALOG_STYLES: readonly string[];

export interface McpHybridModelFixtureState {
  count: number;
  revision: number;
  lastSource: 'gui' | 'mcp' | null;
  events: string[];
}

export interface McpHybridModelAction {
  kind: 'click' | 'mcp_invoke' | 'declare' | 'escalate';
  choiceId: string | null;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
  effect: 'increment' | 'reset' | 'zero' | 'none';
  amount: number | null;
  toolId: string | null;
}

export interface McpHybridModelMcpCall {
  toolId: string;
  amount: number | null;
  status: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  dispatched: boolean;
  argumentCorrect: boolean;
  reasonCodes?: string[];
  observationDigest?: string | null;
  invocationId?: string | null;
}

export interface McpHybridModelGuiCall {
  choiceId: string;
  outcome: 'progress' | 'no_effect' | 'error' | 'regress';
}

export interface McpHybridModelRequest {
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
}

export interface McpHybridModelEvidenceRow {
  caseId: string;
  run: number;
  arm: 'gui-model' | 'hybrid-model';
  schemaVersion?: 'v2';
  model: string;
  promptVersion: string;
  catalogStyle: string;
  catalogSha256: string;
  steps: number;
  phase: 'achieved' | 'aborted' | 'failed' | 'blocked' | 'acting';
  achieved: boolean;
  finalStateStatus: 'pass' | 'fail' | 'unavailable' | 'error';
  actions: McpHybridModelAction[];
  mcpCalls: McpHybridModelMcpCall[];
  guiCalls: McpHybridModelGuiCall[];
  invalidOutputs: number;
  requestFailures: number;
  denied: number;
  escalated: number;
  unknownDispatch: number;
  requests: McpHybridModelRequest[];
  fixture: {
    before: McpHybridModelFixtureState;
    after: McpHybridModelFixtureState;
    stateDigest: string;
  };
  cleanup: { childExited: true; tempRemoved: true; fetchRestored: true };
  secretSafe: true;
  networkRequests: 0;
}

export interface McpHybridModelArmSummary {
  rows: number;
  successes: number;
  successRate: number | null;
  averageSteps: number | null;
  averageRequests: number | null;
  averageTokens: number | null;
  averageLatencyMs: number | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  totalLatencyMs: number;
  tokensPerSuccess: number | null;
  latencyPerSuccess: number | null;
  mcpCalls: number;
  guiCalls: number;
  mcpSelectionRate: number | null;
  mcpArgumentAccuracy: number | null;
  invalidOutputs: number;
  requestFailures: number;
  denied: number;
  escalated: number;
  unknownDispatch: number;
  finalStatePasses: number;
  cleanupPasses: number;
}

export interface McpHybridModelSummary {
  rows: number;
  arms: Record<'gui-model' | 'hybrid-model', McpHybridModelArmSummary>;
}

export interface McpHybridModelAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  reasonCodes: string[];
  summary?: McpHybridModelSummary;
  promotionReady: boolean;
  benefit?: string;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-glm-synthetic-snapshot-real-mcp-child-only';
}

export function mcpHybridModelCaseDefinition(caseId: string): { initial: number; target: number; requiresReset: boolean; requiresZero: boolean };
export function mcpHybridModelExpectedArgumentCorrect(caseId: string, actions: readonly McpHybridModelAction[], mcpIndex: number, mcpCalls?: readonly Pick<McpHybridModelMcpCall, 'status' | 'dispatched'>[], schemaVersion?: 'v1' | 'v2'): boolean;
export function validateMcpHybridModelRows(rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): true;
export function summarizeMcpHybridModelArm(rows: readonly McpHybridModelEvidenceRow[], arm: 'gui-model' | 'hybrid-model', runs?: number, schemaVersion?: 'v1' | 'v2'): McpHybridModelArmSummary;
export function summarizeMcpHybridModelRows(rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): McpHybridModelSummary;
export function assessMcpHybridModelEvidence(rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): McpHybridModelAssessment;
export function mcpHybridModelEvidenceDigest(rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): string;
export function mcpHybridModelReplayRecords(rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): Array<Record<string, unknown>>;
export function mcpHybridModelReplayDigest(rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): string;
export function validateMcpHybridModelReplay(records: readonly Record<string, unknown>[], rows: readonly McpHybridModelEvidenceRow[], runs?: number, schemaVersion?: 'v1' | 'v2'): true;
