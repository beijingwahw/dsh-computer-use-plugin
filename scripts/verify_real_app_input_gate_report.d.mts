export interface RealAppInputGateReport {
  [key: string]: any;
}

export function readRealAppInputGateReport(path?: string): RealAppInputGateReport;
export function validateRealAppInputGateReport(report: unknown): string[];
export function validateWindowsSeries(reports: unknown[]): string[];
