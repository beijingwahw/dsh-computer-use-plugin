import type {
  LongHorizonMultiCaseId,
  LongHorizonMultiSplit,
} from './longHorizonMultiCaseCore.mjs';

export const HARNESS_EVOLUTION_MULTI_ARMS: readonly ['baseline', 'stage-aware'];
export const HARNESS_EVOLUTION_MULTI_CASE_IDS: readonly LongHorizonMultiCaseId[];
export const HARNESS_EVOLUTION_MULTI_FAMILY: string;
export const HARNESS_EVOLUTION_MULTI_MAX_RUNS: number;

export interface HarnessEvolutionMultiCaseRow {
  caseId: LongHorizonMultiCaseId;
  family: typeof HARNESS_EVOLUTION_MULTI_FAMILY;
  split: LongHorizonMultiSplit;
  run: number;
  arm: 'baseline' | 'stage-aware';
  ok: boolean;
  stepCount: number;
  requestCount: number;
  tokens: number;
  finalState: 'pass' | 'fail' | 'unavailable' | 'error';
  proposalDigest: string;
  evaluationDigest: string;
  evaluationVerdict: 'pass' | 'warn' | 'fail' | 'inconclusive';
  evaluationReasonCodes: string[];
  predictionsPass: boolean;
  heldOut: boolean;
  networkRequests: number;
  secretSafe: boolean;
}

export function validateHarnessEvolutionMultiCaseRows(
  rows: readonly HarnessEvolutionMultiCaseRow[],
  runs?: number,
  arms?: readonly string[],
  caseIds?: readonly string[],
): boolean;

export function harnessEvolutionMultiCaseEvidenceDigest(
  rows: readonly HarnessEvolutionMultiCaseRow[],
  runs?: number,
  arms?: readonly string[],
  caseIds?: readonly string[],
): string;

export function assessHarnessEvolutionMultiCaseEvidence(
  rows: readonly HarnessEvolutionMultiCaseRow[],
  runs?: number,
): {
  status: 'PASS' | 'FAIL';
  reasonCodes: string[];
  observations: number;
  runs: number;
  tasks: number;
  baselineFailures: number;
  candidateSuccesses: number;
  networkRequests: number;
  evaluationVerdicts: string[];
  evaluationReasonCodes: string[];
  promotionReady: boolean;
  realArtifactReplay: true;
  sourceRealCampaign: true;
  heldOut: boolean;
  newTaskSuccessEvidence: false;
  comparativeBestInWorldEvidence: false;
  topLevelGoalComplete: false;
};
