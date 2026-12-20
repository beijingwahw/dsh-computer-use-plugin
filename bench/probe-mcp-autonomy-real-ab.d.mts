export interface McpAutonomyRealProbeOptions {
  outDir: string;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): McpAutonomyRealProbeOptions;
