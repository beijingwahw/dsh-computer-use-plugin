export interface ReportCliHybridWindowsProbeOptions {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export const REPORT_CLI_HYBRID_PROMPT_VERSION: 'hybrid-v3';

export interface ReportCliHybridChoiceInput {
  definition: { caseId: string };
  arm: 'gui-model' | 'gui-cli-model';
  history?: readonly { action: { kind: string; payload?: Record<string, unknown> }; outcome: string }[];
  reloadSkillId?: number | null;
  typeSkillId?: number | null;
}

export function choicesFor(input: ReportCliHybridChoiceInput): Array<Record<string, unknown>>;
export function parseArgs(argv: readonly string[]): ReportCliHybridWindowsProbeOptions;
