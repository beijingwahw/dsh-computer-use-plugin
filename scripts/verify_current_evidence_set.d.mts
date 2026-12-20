export const DEFAULT_ROOT: string;
export function validateCurrentEvidenceSet(baseDir?: string, expectedRunId?: string): string[];
/** Offline contract check for an archive containing Windows, Linux and macOS batches. */
export function validateThreePlatformEvidenceSet(baseDir?: string, expectedRunId?: string): string[];
