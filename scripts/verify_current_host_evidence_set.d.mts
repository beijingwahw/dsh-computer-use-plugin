/** Verify one native Linux or Darwin workflow job, requiring a current local build. */
export function validateCurrentJobEvidenceSet(baseDir: string, expectedRunId?: string, actualPlatform?: NodeJS.Platform): string[];
/** Two workflow directories with one run, build, source and lifecycle identity. */
export function validateCurrentPairEvidenceSet(windows: string, linux: string, expectedRunId?: string): string[];
/** Three workflow directories with one run, including the real macOS TextEdit gate. */
export function validateCurrentTripleEvidenceSet(windows: string, linux: string, darwin: string, expectedRunId?: string): string[];
/** Offline contract check for a Darwin job directory against this checkout and dist manifest. */
export function validateDarwinCurrentEvidenceSet(baseDir?: string, expectedRunId?: string): string[];
/** The CLI uses the running platform. Tests may inject the host to exercise both layouts. */
export function validateCurrentHostEvidenceSet(baseDir?: string, expectedRunId?: string, actualPlatform?: NodeJS.Platform): string[];


