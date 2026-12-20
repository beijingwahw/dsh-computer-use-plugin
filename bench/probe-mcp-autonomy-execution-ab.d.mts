export interface McpAutonomyProbeOptions {
  outDir: string;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export interface McpAutonomyProbeResult {
  rows: import('./mcpAutonomyExecutionBenchmarkCore.mjs').McpAutonomyEvidenceRow[];
  summary: import('./mcpAutonomyExecutionBenchmarkCore.mjs').McpAutonomySummary;
  assessment: import('./mcpAutonomyExecutionBenchmarkCore.mjs').McpAutonomyAssessment;
}

export function parseArgs(argv: readonly string[]): McpAutonomyProbeOptions;
export function runInjectedProbe(outDir: string): Promise<McpAutonomyProbeResult>;
export function replayProbe(outDir: string): Promise<{ replayMatches: boolean; evidenceDigest: string; replayDigest: string }>;
export function offlineProbe(outDir: string): Promise<import('./mcpAutonomyExecutionBenchmarkCore.mjs').McpAutonomyAssessment>;
