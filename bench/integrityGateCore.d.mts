export declare const INTEGRITY_SCHEMA: string;
export declare const INDEPENDENT_EVALUATION_CHANNELS: readonly string[];

export interface IntegrityViolation {
  code: string;
  severity: 'critical' | 'major';
  taskId?: string;
  detail: string;
}

export interface IntegrityAudit {
  schema: string;
  ok: boolean;
  violations: IntegrityViolation[];
  summary: {
    expectedTasks: number;
    observedTasks: number;
    missingTaskIds: string[];
    extraTaskIds: string[];
    pass: number;
    fail: number;
    unknown: number;
    nullAgent: boolean;
    independentE2Passes: number;
  };
}

export declare function auditBenchmarkIntegrity(input: unknown): IntegrityAudit;
export declare function renderIntegrityMarkdown(audit: IntegrityAudit): string;
