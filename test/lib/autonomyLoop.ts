import { Config as ConfigSchema, type Config } from '../../src/config.ts';
import { GoalStateMachine, type AutonomyDeps } from '../../src/autonomy/index.ts';
import type { PolicyAction } from '../../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../../src/autonomy/worldSnapshot.ts';
import { autonomyConfig } from './autonomyConfig.ts';

// Integration tests exercise schema defaults as well as the one-step loop.
const resolve = ConfigSchema as unknown as (input?: Record<string, unknown>) => Config;

export function inspectionConfig(overrides: Partial<Config> = {}): Config {
  return resolve({ ...autonomyConfig(), enableEpistemicGate: false, ...overrides });
}

export function snapshot(): WorldSnapshot {
  return {
    takenAt: 1_000, width: 1_920, height: 1_080, dhash: 'a'.repeat(64),
    elements: [], textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [],
  };
}

export function inspect(): PolicyAction {
  return {
    kind: 'inspect', rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT',
    utility: 0.4, riskTier: 'benign',
  };
}

export function clickSave(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'Save', bbox: { x0: 100, y0: 100, x1: 180, y1: 140 }, center: { x: 140, y: 120 } },
    rationale: 'save', expectedEffect: 'saved', utility: 0.8, riskTier: 'benign',
  };
}

function loopDeps(scenario: 'inspect' | 'save', overrides: Partial<AutonomyDeps>): AutonomyDeps {
  const inspection = scenario === 'inspect';
  const spec = inspection
    ? { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'], maxSteps: 1 }
    : { goal: 'save', successCriteria: ['text:saved'], maxSteps: 1 };
  const action = inspection ? inspect : clickSave;
  return {
    goal: new GoalStateMachine(spec, () => 1_000),
    perceive: async () => snapshot(),
    policy: { decide: async () => ({ action: action(), uncertain: false, degraded: false }) },
    execute: async () => ({ outcome: 'no_effect', physicalDispatches: inspection ? 0 : 1 }),
    sleep: async () => {},
    now: () => 1_000,
    ...overrides,
  };
}

export function inspectionLoopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return loopDeps('inspect', overrides);
}

export function saveLoopDeps(overrides: Partial<AutonomyDeps> = {}): AutonomyDeps {
  return loopDeps('save', overrides);
}
