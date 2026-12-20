export type MacPreflightReport = {
  schema: 1;
  runId?: string;
  distManifestSha256: string;
  evidenceCodeSha256: string;
  macPreflightCodeSha256: string;
  status: 'PASS' | 'FAIL' | 'SKIP';
  platform: 'darwin';
  reason?: string;
  appDigest?: string;
  checks: {
    kernel: boolean;
    textEditor: boolean;
    osascript: boolean;
    automationPermission: boolean;
    graphicalSession: boolean;
    browser: boolean;
  };
  capabilities?: { textEditor: boolean; browser: boolean; gui: boolean };
};
export function collectMacPreflight(options?: {
  platform?: string;
  exists?: (path: string) => boolean;
  run?: (command: string, args: string[]) => { status: number | null; stdout: string; denied?: boolean };
  uid?: number | null;
  consoleOwner?: string | null;
}): MacPreflightReport;
export function writeMacPreflightReport(path: string, report: MacPreflightReport): void;
