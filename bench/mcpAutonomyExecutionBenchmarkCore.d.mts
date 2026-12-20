export const MCP_AUTONOMY_SCENARIOS: readonly string[];
export const MCP_AUTONOMY_ARMS: readonly string[];
export const MCP_AUTONOMY_STATUSES: readonly string[];
export const MCP_AUTONOMY_TRANSPORT_STATUSES: readonly string[];
export const MCP_AUTONOMY_OUTCOMES: readonly string[];

export interface McpAutonomyEvidenceRow {
  caseId: string;
  run: number;
  arm: 'baseline' | 'contracted';
  scenario: string;
  outcome: 'progress' | 'no_effect' | 'error';
  mcpStatus: 'verified' | 'failed' | 'unverified' | 'denied' | 'escalated' | 'error';
  transportStatus: 'not-called' | 'returned' | 'failed' | 'unknown' | 'timeout' | 'error' | 'malformed';
  dispatched: boolean;
  physicalDispatches: 0 | 1;
  reasonCodes: string[];
  invocationId: string | null;
  toolDispatches: 0 | 1;
  secretSafe: true;
  networkRequests: 0;
  requestCount: 0;
}

export interface McpAutonomyArmSummary {
  rows: number;
  verified: number;
  unverified: number;
  errors: number;
  denied: number;
  escalated: number;
  dispatched: number;
  zeroDispatch: number;
  physicalDispatches: number;
}

export interface McpAutonomySummary {
  rows: number;
  networkRequests: 0;
  requestCount: 0;
  arms: Record<'baseline' | 'contracted', McpAutonomyArmSummary>;
}

export interface McpAutonomyAssessment {
  status: 'PASS' | 'FAIL';
  reasonCodes: string[];
  summary?: McpAutonomySummary;
  evidenceDigest?: string;
  replayDigest?: string;
  promotionReady: boolean;
  authority: 'injected-runtime-evidence-only';
}

export function validateMcpAutonomyRows(rows: readonly McpAutonomyEvidenceRow[]): true;
export function summarizeMcpAutonomyRows(rows: readonly McpAutonomyEvidenceRow[]): McpAutonomySummary;
export function mcpAutonomyEvidenceDigest(rows: readonly McpAutonomyEvidenceRow[]): string;
export function mcpAutonomyReplayDigest(rows: readonly McpAutonomyEvidenceRow[]): string;
export function assessMcpAutonomyEvidence(rows: readonly McpAutonomyEvidenceRow[]): McpAutonomyAssessment;
