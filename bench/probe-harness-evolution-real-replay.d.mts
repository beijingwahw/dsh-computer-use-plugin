export interface HarnessReplayProbeArgs {
  outDir: string;
  source: string;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export function parseArgs(argv: readonly string[]): HarnessReplayProbeArgs;
