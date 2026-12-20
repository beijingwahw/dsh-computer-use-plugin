export const WEAK_ENVIRONMENT_SCHEMA: 1;
export function classifyWeakEnvironment(facts?: Record<string, unknown>): {
  schema: 1;
  status: 'READY' | 'DEGRADED' | 'BLOCKED';
  required: string[];
  missing: string[];
  degradations: string[];
  facts: Record<string, boolean>;
};
