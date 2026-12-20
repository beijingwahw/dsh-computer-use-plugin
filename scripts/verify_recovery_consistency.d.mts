export function validateRecoveryConsistency(batches: readonly {
  platform: string;
  restart: unknown;
  long: unknown;
  repeats: readonly unknown[];
}[]): string[];
