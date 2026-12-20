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

export interface FrameCrop {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface ImageSize {
  width: number;
  height: number;
}

export const MOVING_WINDOW_TARGETS: Readonly<{
  initial: Readonly<NormalizedRect>;
  moved: Readonly<NormalizedRect>;
}>;

export { windowTargetPixels } from './windowedGeometryCore.mjs';

export function normalizedRectToFrameCrop(rect: NormalizedRect, frameWidth: number, frameHeight: number): FrameCrop;
export function movingWindowGeometryMatches(actualInitial: NormalizedRect, actualMoved: NormalizedRect, frameSize: ImageSize): boolean;
export function clicksWithinWindow(clicks: readonly { x: number; y: number }[], windowPixels: PixelRect, tolerance?: number): boolean;
export function vlmImageFitsWindowEnvelope(image: ImageSize, windowPixels: ImageSize, upscale?: number, tolerance?: number): boolean;
