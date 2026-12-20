export type MacTextEditProbeReport = import('../scripts/verify_macos_textedit_report.mjs').MacTextEditReport;
export function runMacTextEditProbe(output: string, preflightPath?: string): MacTextEditProbeReport;
