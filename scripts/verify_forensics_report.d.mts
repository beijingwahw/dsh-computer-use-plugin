export interface ForensicsReport {
  [key: string]: any;
}

export function validateForensicsReport(report: unknown): string[];
export function readForensicsReport(path?: string): ForensicsReport;
