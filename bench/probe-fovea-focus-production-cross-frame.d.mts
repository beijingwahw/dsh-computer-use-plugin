export interface ProductionCrossFrameProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
  localEvidence: boolean;
}

export function parseArgs(argv: readonly string[]): ProductionCrossFrameProbeArgs;
export function candidatePayload(): Array<{
  label: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence: number;
  role: string;
  source: 'uia';
}>;
export function structuredUiaPayload(): Array<{
  label: string;
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence: number;
  role: string;
  source: 'uia';
}>;
export function makeProductionClient(options: {
  realClient: any;
  mode: 'real' | 'replay';
  replyMap?: Map<string, any>;
  run: number;
  cache: Map<string, any>;
  seenRequests: Set<string>;
  recordings: any[];
  onNetwork: () => void;
  timeoutMs: number;
  sceneLabel?: string;
}): {
  configured: true;
  chat: () => Promise<{ ok: true; text: string }>;
  chatJson: <T>(req: any) => Promise<any>;
};
export function runProductionArm(options: {
  item: {
    id?: string;
    priorImage: Buffer;
    currentImage: Buffer;
    target: { id: string; label: string; bbox: { x0: number; y0: number; x1: number; y1: number } };
    priorTarget?: { id: string; label: string; bbox: { x0: number; y0: number; x1: number; y1: number } };
    width?: number;
    height?: number;
    sceneLabel?: string;
    uiaPayload?: () => unknown;
    [key: string]: unknown;
  };
  run: number;
  arm: string;
  realClient: any;
  mode: 'real' | 'replay';
  replyMap?: Map<string, any>;
  cache: Map<string, any>;
  seenRequests: Set<string>;
  recordings: any[];
  onNetwork: () => void;
  timeoutMs: number;
  localEvidenceMode?: 'none' | 'uia' | 'ocr';
  readWords?: (image: Buffer) => Promise<Array<{
    label: string;
    bbox: { x0: number; y0: number; x1: number; y1: number };
    confidence: number;
  }>>;
}): Promise<{
  ok: boolean;
  localEvidenceMode: 'none' | 'uia' | 'ocr';
  localEvidenceInjected: boolean;
  firstFrame: {
    ok: boolean;
    dhash: string | null;
    notes: string[];
    elements: readonly unknown[];
    score: any;
    visibleScore?: any;
    requests: any[];
  };
  secondFrame: {
    ok: boolean;
    dhash: string | null;
    notes: string[];
    elements: readonly unknown[];
    score: any;
    visibleScore?: any;
    requests: any[];
  };
}>;
