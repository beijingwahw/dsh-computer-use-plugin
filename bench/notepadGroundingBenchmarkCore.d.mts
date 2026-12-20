export interface NotepadTarget {
  id: string;
  label: string;
  role: 'input' | 'menu';
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence: number;
  source: 'uia';
}

export const NOTEPAD_TARGETS: readonly NotepadTarget[];

export function notepadWindowCrop(
  tree: { elements?: unknown[] } | null | undefined,
  width: number,
  height: number,
): { x0: number; y0: number; x1: number; y1: number };

export function notepadTargetsFromTree(
  tree: { elements?: unknown[] } | null | undefined,
  width: number,
  height: number,
  crop: { x0: number; y0: number; x1: number; y1: number },
): NotepadTarget[];

export function validateNotepadGroundTruth(
  targets: readonly NotepadTarget[],
  width: number,
  height: number,
): boolean;
