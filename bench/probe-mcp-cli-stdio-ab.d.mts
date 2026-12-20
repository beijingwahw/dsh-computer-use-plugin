export interface CliStdioProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): CliStdioProbeArgs;
