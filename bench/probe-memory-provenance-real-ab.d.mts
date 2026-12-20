export interface MemoryProvenanceRealProbeArgs {
  outDir: string;
  runs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): MemoryProvenanceRealProbeArgs;
