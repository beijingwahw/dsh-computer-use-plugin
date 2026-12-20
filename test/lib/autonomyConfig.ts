import type { Config } from '../../src/config.ts';

// One benign step per loop. Build a fresh object so each test owns its overrides.
export function autonomyConfig(overrides: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 1,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1Exec: false,
    autonomyW1FrameGate: false,
    enableSelfModel: false,
    enableProphecy: false,
    ...overrides,
  } as Config;
}
