import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Config } from '../src/config.ts';
import { resolveFinalStateObserver } from '../src/autonomy/finalStateObserver.ts';
import type { FinalStateSystemDeps } from '../src/autonomy/systemFinalState.ts';
import { createAutonomousRunTool, type AutonomousRunDeps } from '../src/tools/autonomousRun.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';
import { PilotStore } from '../src/autonomy/pilotStore.ts';
import { buildAutonomyStack } from '../src/autonomy/index.ts';
import type { RuntimeInputHolds } from '../src/autonomy/runtime.types.ts';
import { system } from '../src/system.ts';

const GOAL = 'release input holds';
const CRITERION = 'input state is clear';
const PNG = await sharp({
  create: { width: 64, height: 64, channels: 3, background: { r: 127, g: 127, b: 127 } },
}).png().toBuffer();
let dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

function checksFile(check: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-input-hold-final-state-'));
  dirs.push(dir);
  const file = join(dir, 'checks.json');
  writeFileSync(file, JSON.stringify({
    version: 1,
    tasks: [{ goal: GOAL, successCriteria: [CRITERION], checks: [check] }],
  }));
  return file;
}

function observerFor(check: Record<string, unknown>, getInputHolds: () => Promise<unknown>, surface: string | null = 'host:0') {
  const config = { finalStateChecksPath: checksFile(check) } as Config;
  const systemDeps = { getInputHolds } as unknown as FinalStateSystemDeps;
  return resolveFinalStateObserver(config, undefined, systemDeps)!({
    goal: GOAL,
    successCriteria: [CRITERION],
    specRevision: null,
    observedAt: 1_000,
    surface,
  });
}

test('inputHoldsEmpty final-state check passes only for empty physical active holds', async () => {
  const passed = await observerFor({ kind: 'inputHoldsEmpty' }, async () => []);
  assert.equal(passed.status, 'pass');
  assert.equal(passed.checkpoints?.[0]?.kind, 'inputHoldsEmpty');

  const failed = await observerFor({ kind: 'inputHoldsEmpty' }, async () => [{
    hold_id: 'raw-hold-id', kind: 'key', target: 'TOP-SECRET-KEY', ttl_ms: 1_000, remaining_ms: 500,
  }]);
  assert.equal(failed.status, 'fail');
  assert.match(failed.evidence ?? '', /1 active/);
  assert.doesNotMatch(JSON.stringify(failed), /raw-hold-id|TOP-SECRET-KEY/);
});

test('inputHoldsEmpty final-state check fails closed on unreadable or malformed state', async () => {
  const thrown = await observerFor({ kind: 'inputHoldsEmpty' }, async () => { throw new Error('secret read failure'); });
  assert.equal(thrown.status, 'error');
  assert.doesNotMatch(JSON.stringify(thrown), /secret read failure/);

  const malformed = await observerFor({ kind: 'inputHoldsEmpty' }, async () => ({ holds: [] }));
  assert.equal(malformed.status, 'error');
});

test('inputHoldsEmpty final-state check rejects Android and unknown surfaces', async () => {
  const android = await observerFor({ kind: 'inputHoldsEmpty' }, async () => [], 'android:device-1');
  assert.equal(android.status, 'error');
  const unknown = await observerFor({ kind: 'inputHoldsEmpty' }, async () => [], null);
  assert.equal(unknown.status, 'pass', 'an omitted request surface uses the explicit host:0 check binding');
});

function config(overrides: Partial<Config> = {}): Config {
  return {
    autonomyEnabled: true,
    autonomyMaxSteps: 1,
    autonomyTimeBudgetSec: 30,
    autonomyAllowTiers: 'benign',
    autonomyVlmWhenUncertain: false,
    autonomyForbiddenKeywords: '',
    autonomyW1FrameGate: false,
    enableSelfModel: false,
    enableProphecy: false,
    ...overrides,
  } as Config;
}

function inputHolds(getInputHolds: () => Promise<unknown[]>): RuntimeInputHolds {
  return {
    holdKey: async () => { throw new Error('must-not-acquire'); },
    holdMouse: async () => { throw new Error('must-not-acquire'); },
    releaseHold: async () => { throw new Error('must-not-release'); },
    releaseAllHolds: async () => { throw new Error('must-not-release'); },
    getInputHolds: getInputHolds as RuntimeInputHolds['getInputHolds'],
    getInputHoldAudit: async () => { throw new Error('must-not-read-audit'); },
  };
}

function deps(port: RuntimeInputHolds): AutonomousRunDeps {
  return {
    capture: async () => PNG,
    imageSize: async () => ({ width: 64, height: 64 }),
    dhashOf: async () => 'a'.repeat(16),
    readWords: async () => [{ label: CRITERION, bbox: { x0: 10, y0: 10, x1: 120, y1: 40 }, confidence: 0.99 }],
    groundVlm: async () => [],
    uiaElements: null,
    inputHolds: port,
    now: () => 1_000,
    sleep: async () => {},
  };
}

async function withInertSystem<T>(run: () => Promise<T>): Promise<T> {
  const host = system as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  const replacements: Record<string, unknown> = {
    getScreenSize: async () => ({ width: 1_920, height: 1_080 }),
    clickMouse: async () => {},
    typeText: async () => {},
    scroll: async () => {},
    pressHotkey: async () => {},
  };
  for (const [key, value] of Object.entries(replacements)) {
    saved.set(key, host[key]);
    host[key] = value;
  }
  try {
    return await run();
  } finally {
    for (const [key, value] of saved) host[key] = value;
  }
}

test('production autonomous_run consumes inputHoldsEmpty and blocks non-empty physical state', async () => {
  const file = checksFile({ kind: 'inputHoldsEmpty' });
  await withInertSystem(async () => {
    const blocked = JSON.parse(String(await createAutonomousRunTool(
      config({ finalStateChecksPath: file }),
      deps(inputHolds(async () => [{ hold_id: 'raw-hold-id', kind: 'key', target: 'TOP-SECRET-KEY', ttl_ms: 1_000, remaining_ms: 500 }])),
    ).execute({ goal: GOAL, success_criteria: [CRITERION], max_steps: 1 })));
    assert.equal(blocked.status, 'FAILED');
    assert.match(blocked.state_anchor.error, /inputHoldsEmpty/);
    assert.doesNotMatch(JSON.stringify(blocked), /raw-hold-id|TOP-SECRET-KEY/);

    const passed = JSON.parse(String(await createAutonomousRunTool(
      config({ finalStateChecksPath: file }),
      deps(inputHolds(async () => [])),
    ).execute({ goal: GOAL, success_criteria: [CRITERION], max_steps: 1 })));
    assert.equal(passed.status, 'SUCCESS');
  });
});

test('production autonomy_resume consumes the same inputHoldsEmpty check', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-input-hold-resume-'));
  dirs.push(dir);
  const tracePath = join(dir, 'pilots.jsonl');
  const file = checksFile({ kind: 'inputHoldsEmpty' });
  const store = new PilotStore(tracePath);
  const token = store.begin({ goal: GOAL, successCriteria: [CRITERION], maxSteps: 1 }, 1_000)!;
  assert.equal(store.finish(token, 'aborted', 'resume fixture', 1_100, [{ criterion: CRITERION, status: 'unverified' }]), true);
  await withInertSystem(async () => {
    const out = JSON.parse(String(await createAutonomyResumeTool(
      config({ autonomyTracePath: tracePath, finalStateChecksPath: file }),
      deps(inputHolds(async () => [{ hold_id: 'raw-hold-id', kind: 'mouse', target: 'left', ttl_ms: 1_000, remaining_ms: 500 }])),
    ).execute({ token })));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /inputHoldsEmpty/);
    assert.doesNotMatch(JSON.stringify(out), /raw-hold-id|TOP-SECRET-KEY/);
  });
});

test('buildAutonomyStack injects the input-hold port into configured final-state observation', async () => {
  const file = checksFile({ kind: 'inputHoldsEmpty' });
  const stack = buildAutonomyStack(
    config({ autonomyVerifierEnsemble: true, finalStateChecksPath: file }),
    deps(inputHolds(async () => [])),
  );
  assert.equal(typeof stack.finalStateObserver, 'function');
  const observation = await stack.finalStateObserver!({
    goal: GOAL,
    successCriteria: [CRITERION],
    specRevision: null,
    observedAt: 1_000,
    surface: 'host:0',
  });
  assert.equal(observation.status, 'pass');
});
