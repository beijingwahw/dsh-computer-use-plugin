export interface FileFact {
  exists: boolean;
  size: number;
  sha256: string;
  text: string;
}

export interface CopyTruth {
  source: FileFact;
  destination: FileFact;
}

export interface CopyExpectation {
  bytes: number;
  sha256: string;
  text: string;
}

export interface CopyActionTimeline {
  sourceClickIndex: number;
  copyIndex: number;
  destinationClickIndex: number;
  enterIndex: number;
  pasteIndex: number;
}

export function copyActionTimeline(actions: readonly string[] | null | undefined): CopyActionTimeline;
export function copyFileEvidenceMatches(
  initialTruth: CopyTruth | null | undefined,
  finalTruth: CopyTruth | null | undefined,
  expected: CopyExpectation | null | undefined,
): boolean;
export function copyEvidenceMatches(input: {
  initialTruth?: CopyTruth | null;
  finalTruth?: CopyTruth | null;
  expected?: CopyExpectation | null;
  actions?: readonly string[] | null;
} | null | undefined): boolean;
