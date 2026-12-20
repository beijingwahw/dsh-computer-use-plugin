export interface CrossPlatformMergedReport {
  schema: 1;
  scope: string;
  host: { platform: 'multi'; nodeVersion: string };
  platforms: Array<Record<string, unknown>>;
  macTextEdit: import('./verify_macos_textedit_report.mjs').MacTextEditReport;
  sourceReports: Array<{ platform: string; evidenceDigest: string }>;
  runId?: string;
  durabilityEvidence: Record<string, { restartStatus: 'PASS'; longHorizonStatus: 'PASS';
    restartEvidenceDigest: string; longHorizonEvidenceDigest: string; recoveryLatency: Record<string, unknown> }>;
  boundary: Record<string, boolean>;
  status: 'PASS';
  evidenceDigest: string;
}

export function mergeCrossPlatformRealAppsReports(
  reports: unknown[],
  durability: Record<string, { restart: unknown; longHorizon: unknown }>,
  macPreflight: unknown,
  linuxNativeMatrix: unknown,
  macTextEdit: unknown,
): CrossPlatformMergedReport;
