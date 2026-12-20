import type {
  ReportWorkflowArm,
  ReportWorkflowCandidateId,
  ReportWorkflowEvidenceRow,
  ReportWorkflowSelection,
} from './reportWorkflowBenchmarkCore.mjs';

export interface ReportWorkflowProbeArgs {
  outDir: string;
  runs: number;
  model: string;
  timeoutMs: number;
  smoke: boolean;
  smokeCaseId: string;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export interface ReportWorkflowSmokePayload {
  model: string;
  runs: number;
  caseId: string;
  rows: ReportWorkflowEvidenceRow[];
  requestCount: number;
  recordedRequestCount: number;
  remoteFetchAttempts: string[];
  evidenceDigest?: string;
  replayDigest?: string;
}

export interface ReportWorkflowCampaignPayload {
  model: string;
  runs: number;
  rows: ReportWorkflowEvidenceRow[];
  modelRequestCount?: number;
  selectionCandidateIds?: string[];
  selectedCandidateId?: ReportWorkflowCandidateId | null;
  testOpened?: boolean;
  evidenceDigest?: string;
  replayDigest?: string;
}

export interface ReportWorkflowReplayPayload {
  digest: string;
  records?: Array<Record<string, unknown>>;
  selectionRecords?: Array<Record<string, unknown>>;
  testRecords?: Array<Record<string, unknown>>;
}

export interface ReportWorkflowChoiceInput {
  definition: ReturnType<typeof import('./reportWorkflowBenchmarkCore.mjs').reportWorkflowCaseDefinition>;
  arm: ReportWorkflowArm;
  candidateId?: ReportWorkflowCandidateId;
  history?: Array<{ action: Record<string, unknown>; outcome: string }>;
  skills?: Record<string, number | undefined>;
}

export interface ReportWorkflowEdgeChoiceInput {
  snapshot: {
    elements?: Array<{
      label?: string;
      role?: string;
      bbox?: { x0: number; y0: number; x1: number; y1: number };
      center?: { x: number; y: number };
    }>;
  };
  cursor: number;
  candidateId?: ReportWorkflowCandidateId;
  filePath: string;
}

export interface ReportWorkflowHostChoice {
  id: string;
  kind: 'click' | 'hotkey' | 'cli_invoke';
  label: string;
  riskTier: 'benign' | 'sensitive' | 'destructive';
  sideEffect: boolean;
  verifiable: boolean;
  argumentSchema?: {
    type: 'object';
    required: string[];
    properties: Record<string, unknown>;
    additionalProperties: false;
  };
  fixedPayload?: Record<string, unknown>;
  cli?: { toolId: string; allowedSurfaces: string[]; approvalScopeDigest: string | null };
  target?: { bbox: { x0: number; y0: number; x1: number; y1: number }; center: { x: number; y: number }; label: string };
  cost?: number;
  reliability?: number;
  verification?: string;
}

export interface ReportWorkflowSmokeAssessment {
  status: 'PASS' | 'FAIL';
  model: string | null;
  caseId: string;
  rows: number;
  runs: number;
  requestCount: number;
  recordedRequestCount: number;
  remoteFetchAttempts: string[];
  summary: unknown;
  evidenceDigest: string;
  replayDigest: string;
  replayMatches: boolean | null;
  promotionReady: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-notepad-edge-report-cli-smoke-only';
}

export interface ReportWorkflowCampaignAssessment {
  status: 'PASS' | 'FAIL' | 'INCONCLUSIVE';
  model: string | null;
  rows: number;
  runs: number;
  selectedCandidateId: ReportWorkflowCandidateId | null;
  testOpened: boolean;
  selection: ReportWorkflowSelection;
  test: unknown;
  selectionDigest: string;
  testDigest: string | null;
  evidenceDigest: string;
  replayDigest: string;
  replayMatches: boolean | null;
  promotionReady: boolean;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
  authority: 'real-windows-notepad-edge-report-cli-only';
}

export const REPORT_WORKFLOW_PROMPT_VERSION: 'hybrid-v3';
export function parseArgs(argv: readonly string[]): ReportWorkflowProbeArgs;
export function choicesFor(input: ReportWorkflowChoiceInput): ReportWorkflowHostChoice[];
export function actionChoiceId(action: Record<string, unknown> | null | undefined, skills?: Record<string, number | undefined>): string | null;
export function actionEffect(action: Record<string, unknown> | null | undefined, skills?: Record<string, number | undefined>): string;
export function edgeChoicesFor(input: ReportWorkflowEdgeChoiceInput): ReportWorkflowHostChoice[];
export function assessSmokeSaved(payload: ReportWorkflowSmokePayload, replayPayload?: ReportWorkflowReplayPayload | null): ReportWorkflowSmokeAssessment;
export function assessSaved(payload: ReportWorkflowCampaignPayload, replayPayload?: ReportWorkflowReplayPayload | null): ReportWorkflowCampaignAssessment;
export function runRow(input: {
  run: number;
  caseId: string;
  arm: ReportWorkflowArm;
  candidateId: ReportWorkflowCandidateId;
  model: string;
  realClient: unknown;
  cache: Map<string, unknown>;
  recordings: unknown[];
  onNetwork: () => void;
  system: unknown;
  backend: unknown;
  listWindowsTool: unknown;
  switchWindowTool: unknown;
  timeoutMs: number;
  secrets: string[];
}): Promise<ReportWorkflowEvidenceRow>;
