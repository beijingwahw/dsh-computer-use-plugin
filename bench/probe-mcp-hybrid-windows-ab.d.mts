export interface McpHybridWindowsProbeOptions {
  outDir: string;
  runs: number;
  model: string;
  timeoutMs: number;
  smoke: boolean;
  smokeCaseId: string;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): McpHybridWindowsProbeOptions;
