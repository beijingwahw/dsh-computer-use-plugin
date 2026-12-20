export interface RecoveryPhase { id: string; report: string; probe: string; }
export const RECOVERY_PHASES: readonly RecoveryPhase[];
export function planRecoveryPhases(manifest: { phases?: Array<{ id: string; status: string }> }): string[];
export function validateRecoverySession(manifest: unknown, options?: { expectedRunId?: string; expectedPlatform?: string; expectedBuild?: string; expectedCode?: string }): string[];
export function runRecoverySession(options?: { outputDir?: string; platform?: NodeJS.Platform; runId?: string; resume?: boolean }): Promise<Record<string, unknown>>;
