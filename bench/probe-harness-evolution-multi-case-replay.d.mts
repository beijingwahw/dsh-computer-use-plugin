import type { LongHorizonMultiCaseRow } from './longHorizonMultiCaseCore.mjs';
import type { BehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import type { HarnessRunEvidence } from '../src/autonomy/harnessEvolution.ts';

export interface HarnessEvolutionMultiCaseReplayArgs {
  outDir: string;
  source: string;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): HarnessEvolutionMultiCaseReplayArgs;
export function narrativeFromRow(row: LongHorizonMultiCaseRow): BehaviorNarrative;
export function evidenceFromRow(row: LongHorizonMultiCaseRow): HarnessRunEvidence;
