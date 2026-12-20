export interface CommitContractProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): CommitContractProbeArgs;
export function runArm(options: {
  run: number;
  arm: 'legacy' | 'contracted';
  scenario: 'version-drift' | 'precondition-rejection' | 'independent-readback' | 'postcondition-failure' | 'no-rollback';
  system: any;
}): Promise<{
  row: import('./commitContractBenchmarkCore.mjs').CommitContractBenchmarkRow;
  details: Record<string, any>;
}>;
