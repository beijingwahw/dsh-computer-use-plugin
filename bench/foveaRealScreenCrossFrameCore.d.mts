export interface RealScreenCrossFrameProbeArgs {
  outDir: string;
  outDirExplicit: boolean;
  runs: number;
  model: string;
  timeoutMs: number;
  replayOnly: boolean;
  offlineOnly: boolean;
  ocrAnchors: boolean;
  replayFrom: string | null;
}

export interface RealScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RealScreenBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RealScreenCase {
  id: string;
  family: 'real-screen-dynamic';
  delta: number;
  priorImage: Buffer;
  currentImage: Buffer;
  priorTarget: { id: string; label: string; bbox: RealScreenBox };
  target: { id: string; label: string; bbox: RealScreenBox };
  priorVisibleTarget: { id: string; label: string; bbox: RealScreenBox };
  visibleTarget: { id: string; label: string; bbox: RealScreenBox };
  width: number;
  height: number;
  sceneLabel: string;
  uiaPayload: () => Array<{
    label: string;
    bbox: RealScreenBox;
    confidence: number;
    role: string;
    source: 'uia';
  }>;
  priorFrameSha256: string;
  currentFrameSha256: string;
  groundTruthSha256: string;
}

export function parseArgs(argv: readonly string[]): RealScreenCrossFrameProbeArgs;
export function frameCropBox(
  windowRect: RealScreenRect,
  frameWidth: number,
  frameHeight: number,
  screenWidth: number,
  screenHeight: number,
): RealScreenBox | null;
export function relativeTargetBox(
  targetRect: RealScreenRect,
  windowRect: RealScreenRect,
  crop: RealScreenBox,
  frameWidth: number,
  frameHeight: number,
  screenWidth: number,
  screenHeight: number,
): RealScreenBox | null;
export function visibleInkBox(image: Buffer, controlBox: RealScreenBox): Promise<RealScreenBox | null>;
export function candidatePayload(): Array<{
  label: string;
  bbox: RealScreenBox;
  confidence: number;
  role: string;
  source: 'uia';
}>;
export function loadCases(outDir: string): Promise<RealScreenCase[]>;
