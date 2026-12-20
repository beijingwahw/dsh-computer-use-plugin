// Host input-hold final-state check. This module is pure: callers inject the
// physical active-hold port, and no raw lease id or target is retained.
import type { ActiveInputHold } from '../physicalExecution/contracts';

export type InputHoldStateCheck = { kind: 'inputHoldsEmpty'; surface?: 'host:0' };

export interface FinalStateInputHoldDeps {
  getInputHolds?: () => Promise<ActiveInputHold[]>;
}

export interface InputHoldStateSession {
  evaluate(check: InputHoldStateCheck): Promise<{ pass: boolean; evidence: string }>;
}

function fail(message: string): never {
  throw new Error(message);
}

export function isInputHoldCheckKind(kind: string): boolean {
  return kind === 'inputHoldsEmpty';
}

export function parseInputHoldCheck(value: Record<string, unknown>, where: string): InputHoldStateCheck {
  if (value.kind !== 'inputHoldsEmpty') fail(`${where} has an unknown input-hold check kind`);
  if (Object.keys(value).some(key => key !== 'kind' && key !== 'surface')) {
    fail(`${where} does not support additional fields`);
  }
  if (value.surface !== undefined && value.surface !== 'host:0') {
    fail(`${where}.surface must be host:0`);
  }
  return { kind: 'inputHoldsEmpty', ...(value.surface === 'host:0' ? { surface: 'host:0' as const } : {}) };
}

export function createInputHoldStateSession(
  deps: FinalStateInputHoldDeps = {},
  requestSurface?: string | null,
): InputHoldStateSession {
  return {
    async evaluate(check) {
      const surface = check.surface ?? 'host:0';
      if (requestSurface !== undefined && requestSurface !== null && requestSurface !== '' && requestSurface !== surface) {
        fail(`inputHoldsEmpty requires ${surface} surface`);
      }
      const getInputHolds = deps.getInputHolds;
      if (typeof getInputHolds !== 'function') fail('input hold observation unavailable');
      let active: ActiveInputHold[];
      try {
        active = await getInputHolds();
      } catch {
        fail('input hold observation failed');
      }
      if (!Array.isArray(active)) fail('input hold observation returned malformed state');
      if (active.length > 0) {
        return { pass: false, evidence: `inputHoldsEmpty failed: ${active.length} active input lease(s)` };
      }
      return { pass: true, evidence: 'inputHoldsEmpty passed: no active input leases' };
    },
  };
}
