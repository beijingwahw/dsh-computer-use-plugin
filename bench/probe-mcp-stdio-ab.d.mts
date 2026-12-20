export interface McpStdioProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): McpStdioProbeArgs;
