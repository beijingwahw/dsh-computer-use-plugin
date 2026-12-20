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

export const DUAL_NOTEPAD_TARGETS: Readonly<{
  target: Readonly<NormalizedRect>;
  decoy: Readonly<NormalizedRect>;
}>;

export function normalizedRectToFramePixels(rect: NormalizedRect, frameWidth: number, frameHeight: number): PixelRect;
export function rectsAreDisjoint(a: NormalizedRect, b: NormalizedRect): boolean;
export function decoyExceedsTargetRoiEnvelope(targetPixels: PixelRect, decoyPixels: PixelRect, upscale?: number, tolerance?: number): boolean;
export interface NotepadWindowIdentity {
  window_id: string;
  process_id: number;
  title: string;
}

export function selectDualNotepadWindows(windows: readonly NotepadWindowIdentity[], targetWindowId: string, fileName: string): { target: NotepadWindowIdentity; decoy: NotepadWindowIdentity } | null;
export function dualWindowGeometryMatches(actualTarget: NormalizedRect, actualDecoy: NormalizedRect, frameSize: ImageSize): boolean;
