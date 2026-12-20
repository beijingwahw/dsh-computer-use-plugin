export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

export const WINDOWED_TARGETS: Readonly<{
  source: Readonly<NormalizedRect>;
  edge: Readonly<NormalizedRect>;
  result: Readonly<NormalizedRect>;
}>;

export function isValidNormalizedRect(rect: unknown): rect is NormalizedRect;
export function windowTargetPixels(target: NormalizedRect, screenWidth: number, screenHeight: number): PixelRect;
export function windowRectMatchesTarget(actual: NormalizedRect, target: NormalizedRect, tolerance?: number): boolean;
export function isSmallerThanFrame(size: ImageSize | null | undefined, frameSize: ImageSize | null | undefined): boolean;
export function imagesContainFullFrame(images: readonly ImageSize[] | null | undefined, frameSize: ImageSize | null | undefined): boolean;
