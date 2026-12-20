export interface SemanticConflictProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): SemanticConflictProbeArgs;
export function runArm(options: {
  run: number;
  arm: 'legacy' | 'arbitrated';
  realClient: any;
  mode: 'real' | 'replay';
  replyMap?: Map<string, any>;
  replayRecordings?: any[];
  cache: Map<string, any>;
  seenRequests: Set<string>;
  recordings: any[];
  onNetwork: () => void;
  timeoutMs: number;
  system: any;
}): Promise<{
  row: import('./semanticUpdateArbitrationBenchmarkCore.mjs').SemanticConflictRow;
  details: Record<string, any>;
}>;
