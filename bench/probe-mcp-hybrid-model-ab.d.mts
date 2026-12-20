export interface McpHybridModelProbeOptions {
  outDir: string;
  runs: number;
  model: string;
  timeoutMs: number;
  schemaVersion: 'v1' | 'v2';
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): McpHybridModelProbeOptions;
