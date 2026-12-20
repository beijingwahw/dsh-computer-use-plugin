export interface FileFact {
  exists: boolean;
  size: number;
  sha256: string;
  text: string;
}

export interface DragTruth {
  source: FileFact;
  destination: FileFact;
}

export interface DragExpectation {
  bytes: number;
  sha256: string;
  text: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

export interface PhysicalDrag {
  start: Point;
  end: Point;
  foreground?: { windowId?: string } | null;
}

export interface DragCleanup {
  targetWindowId: string;
  residualWindows: readonly unknown[];
  method: string;
  killedExplorer: boolean;
}

export function dragFileEvidenceMatches(
  initialTruth: DragTruth | null | undefined,
  finalTruth: DragTruth | null | undefined,
  expected: DragExpectation | null | undefined,
): boolean;
export function dragPathWithinWindow(
  drags: readonly PhysicalDrag[] | null | undefined,
  windowPixels: PixelRect | null | undefined,
  tolerance?: number,
): boolean;
export function dragEndpointsMatchElements(
  drags: readonly PhysicalDrag[] | null | undefined,
  sourceRect: NormalizedRect | null | undefined,
  destinationRect: NormalizedRect | null | undefined,
  screenSize: ImageSize | null | undefined,
  tolerance?: number,
): boolean;
export function dragVlmScopeMatches(
  images: readonly ImageSize[] | null | undefined,
  windowPixels: ImageSize | null | undefined,
  frameSize: ImageSize | null | undefined,
): boolean;
export function dragCleanupMatches(cleanup: DragCleanup | null | undefined): boolean;
export function dragEvidenceMatches(input: {
  initialTruth?: DragTruth | null;
  finalTruth?: DragTruth | null;
  expected?: DragExpectation | null;
  actions?: readonly string[] | null;
  drags?: readonly PhysicalDrag[] | null;
  windowPixels?: PixelRect | null;
  vlmWindowPixels?: ImageSize | null;
  sourceRect?: NormalizedRect | null;
  destinationRect?: NormalizedRect | null;
  screenSize?: ImageSize | null;
  images?: readonly ImageSize[] | null;
  frameSize?: ImageSize | null;
  cleanup?: DragCleanup | null;
} | null | undefined): boolean;
