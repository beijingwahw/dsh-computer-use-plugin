export interface EdgeTarget {
  id: string;
  label: string;
  role: 'input' | 'button';
  bbox: { x0: number; y0: number; x1: number; y1: number };
  confidence: number;
  source: 'uia';
}

export const EDGE_TARGETS: readonly EdgeTarget[];

export function edgeWindowCrop(
  tree: { elements?: unknown[] } | null | undefined,
  width: number,
  height: number,
): { x0: number; y0: number; x1: number; y1: number };

export function edgeTargetsFromTree(
  tree: { elements?: unknown[] } | null | undefined,
  width: number,
  height: number,
  crop: { x0: number; y0: number; x1: number; y1: number },
): EdgeTarget[];

export function validateEdgeGroundTruth(
  targets: readonly EdgeTarget[],
  width: number,
  height: number,
): boolean;
