export interface LongHorizonMultiCaseProbeArgs {
  outDir: string;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): LongHorizonMultiCaseProbeArgs;
export function caseConfigFor(caseId: string): {
  caseId: string;
  family: string;
  goal: string;
  initialCriteria: string[];
  updatedCriteria: string[];
  stagePlan: import('./longHorizonMultiCaseCore.mjs').LongHorizonMultiCaseDefinition['stagePlan'];
  makeUpdate: (receivedAt: number) => import('./longHorizonMultiCaseCore.mjs').LongHorizonMultiCaseUpdate;
  expectedName: string;
  expectedAmount: string;
  expectedResultSha256: string;
  injectAtStage: 2 | 3;
  recoveryStageIds: Array<'name' | 'amount'>;
  maxSteps: number;
  criteriaRecheck: (
    state: { name: string; amount: string; saved: boolean },
    events: readonly string[],
    updateInjected: boolean,
    updateEventIndex: number,
  ) => string | null;
  finalChecks: (
    state: { name: string; amount: string; saved: boolean },
    truth: { exists: boolean; sha256: string; value: unknown },
  ) => Array<{ index: number; kind: string; status: string; evidence: string }>;
};
