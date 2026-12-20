export interface TaintPersistenceRestartReport {
  [key: string]: any;
}

export function readTaintPersistenceRestartReport(path?: string): TaintPersistenceRestartReport;
export function validateTaintPersistenceRestartReport(report: unknown): string[];
