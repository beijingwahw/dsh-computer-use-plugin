export function parseArgs(argv: readonly string[]): {
  runs: number;
  outDir: string;
  replayOnly: boolean;
  offlineOnly: boolean;
};
export function runArm(input: { arm: string; runs: number; outDir: string }): Promise<any[]>;
