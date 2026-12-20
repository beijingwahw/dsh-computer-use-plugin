export interface FileFact {
  exists: boolean;
  size: number;
  sha256: string;
  text: string;
}

export interface MoveTruth {
  source: FileFact;
  destination: FileFact;
}

export interface MoveExpectation {
  bytes: number;
  sha256: string;
  text: string;
}

export interface MoveActionTimeline {
  sourceClickIndex: number;
  cutIndex: number;
  destinationClickIndex: number;
  enterIndex: number;
  pasteIndex: number;
}

export function moveActionTimeline(actions: readonly string[] | null | undefined): MoveActionTimeline;
export function moveFileEvidenceMatches(
  initialTruth: MoveTruth | null | undefined,
  finalTruth: MoveTruth | null | undefined,
  expected: MoveExpectation | null | undefined,
): boolean;
export function moveEvidenceMatches(input: {
  initialTruth?: MoveTruth | null;
  finalTruth?: MoveTruth | null;
  expected?: MoveExpectation | null;
  actions?: readonly string[] | null;
} | null | undefined): boolean;
