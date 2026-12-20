export interface FileFact {
  exists: boolean;
  size: number;
  sha256: string;
  text: string;
}

export interface RenameTruth {
  source: FileFact;
  destination: FileFact;
}

export interface RenameExpectation {
  bytes: number;
  sha256: string;
  text: string;
}

export interface RenameActionTimeline {
  clickIndex: number;
  f2Index: number;
  typeIndex: number;
  enterIndex: number;
}

export function renameActionTimeline(actions: readonly string[] | null | undefined): RenameActionTimeline;
export function renameFileEvidenceMatches(
  initialTruth: RenameTruth | null | undefined,
  finalTruth: RenameTruth | null | undefined,
  expected: RenameExpectation | null | undefined,
): boolean;
export function renameEvidenceMatches(input: {
  initialTruth?: RenameTruth | null;
  finalTruth?: RenameTruth | null;
  expected?: RenameExpectation | null;
  actions?: readonly string[] | null;
} | null | undefined): boolean;
