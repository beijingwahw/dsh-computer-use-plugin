export interface DynamicDepthProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
  conservativeActiveMerge: boolean;
  replayFrom: string | null;
}

export interface DynamicDepthCase {
  id: string;
  family: string;
  delta: number;
  priorImage: Buffer;
  currentImage: Buffer;
  target: { id: string; label: string; bbox: { x0: number; y0: number; x1: number; y1: number } };
  priorFrameSha256: string;
  currentFrameSha256: string;
  groundTruthSha256: string;
}

export interface DynamicDepthPriorState {
  plan: {
    reason: 'fovea-width' | 'fovea-depth' | 'fovea-consistency';
    roi: { x0: number; y0: number; x1: number; y1: number };
    clusterId: string;
    center: { x: number; y: number };
    densityWarp: number;
    depth: number;
    consistency: number;
    score: number;
    notes: string[];
  };
}

export function parseArgs(argv: readonly string[]): DynamicDepthProbeArgs;
export function framePng(targetX: number, withOccluded: boolean): Promise<Buffer>;
export function loadCases(outDir: string): Promise<DynamicDepthCase[]>;
export function captureRequest(req: any): Promise<{
  width: number; height: number; tokens: number; imageSha256: string; promptSha256: string; requestSha256: string;
}>;
export function makeClient(options: {
  realClient: any; mode: 'real' | 'replay'; replyMap?: Map<string, any>; run: number;
  cache: Map<string, any>; seenRequests: Set<string>; recordings: any[]; onNetwork: () => void; timeoutMs: number;
}): { configured: boolean; chatJson: <T>(req: any) => Promise<any> };
export function priorMetadata(item: DynamicDepthCase, selection: { plan: any; report?: any }, priorRequest: { requestSha256: string; cacheHit: boolean }): any;
export function runArm(options: {
  item: DynamicDepthCase; run: number; arm: string; prior: any; realClient: any; mode: 'real' | 'replay';
  replyMap?: Map<string, any>; cache: Map<string, any>; seenRequests: Set<string>; recordings: any[];
  onNetwork: () => void; timeoutMs: number; conservativeActiveMerge?: boolean;
}): Promise<any>;
export function loadReplay(outDir: string, replayFromDir?: string): Promise<{ replyMap: Map<string, any>; savedRuns: any; model: string; sourceDir: string }>;
