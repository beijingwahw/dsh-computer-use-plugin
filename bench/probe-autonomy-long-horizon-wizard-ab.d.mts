export interface LongHorizonProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
}

export const LONG_HORIZON_PROBE_ARMS: readonly ['baseline', 'stage-aware', 'stage-aware-local-grounding'];
export type LongHorizonProbeArm = typeof LONG_HORIZON_PROBE_ARMS[number];
export interface LongHorizonProbeLocalGroundingEvidence {
  assessedFrames: number;
  sufficientFrames: number;
  skippedFrames: number;
}
export interface LongHorizonProbeRow extends Omit<import('./longHorizonWizardCore.mjs').LongHorizonRow, 'arm' | 'family'> {
  arm: LongHorizonProbeArm;
  family: string;
  localGrounding?: LongHorizonProbeLocalGroundingEvidence;
}

export function parseArgs(argv: readonly string[]): LongHorizonProbeArgs;
export function armRuntimeConfig(arm: LongHorizonProbeArm): {
  autonomyWorkflowStages: boolean;
  autonomyWorkflowStageRecovery: boolean;
  vlmLocalGroundingSufficiency: boolean;
};
export function observeLocalGroundingNotes(
  evidence: LongHorizonProbeLocalGroundingEvidence,
  notes: readonly unknown[],
): LongHorizonProbeLocalGroundingEvidence;
export function makeProductionClient(options: {
  realClient: any;
  mode: 'real' | 'replay';
  replyMap?: Map<string, any>;
  replayRecordings?: any[];
  run: number;
  arm: LongHorizonProbeArm;
  cache: Map<string, any>;
  seenRequests: Set<string>;
  recordings: any[];
  onNetwork: () => void;
  timeoutMs: number;
}): {
  configured: true;
  chat: (req: any) => Promise<{ ok: boolean; text: string; error?: string }>;
  chatJson: <T>(req: any) => Promise<any>;
};
export function createUiaClickGuardPolicy(inner: { decide(ctx: any): Promise<any> }, onEvent?: (event: any) => void): {
  decide(ctx: any): Promise<any>;
};
export function runArm(options: {
  run: number;
  arm: LongHorizonProbeArm;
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
  row: LongHorizonProbeRow;
  details: any;
}>;
