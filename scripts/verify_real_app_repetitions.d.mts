export function readRepetitionRows(path: string, canonical?: boolean): Record<string, any>[];
export function validateRepetitionRows(rows: unknown, options: {
  kind: string;
  platform: string;
  expectedCount: number;
  anchor: unknown;
  expectedRunId?: string;
}): string[];

export function validateRepetitionAnchor(options: Parameters<typeof validateRepetitionRows>[1]): string[];
