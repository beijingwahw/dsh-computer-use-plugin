import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Config } from '../src/config.ts';
import { PilotStore } from '../src/autonomy/pilotStore.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';
import { system } from '../src/system.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

const PNG = await sharp({
  create: { width: 64, height: 64, channels: 3, background: { r: 127, g: 127, b: 127 } },
}).png().toBuffer();

function config(tracePath: string): Config {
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
    autonomyTracePath: tracePath,
  } as Config;
}

function action(kind: PolicyAction['kind']): PolicyAction {
  return {
    kind,
    payload: {},
    rationale: `resume ${kind}`,
    expectedEffect: 'state retained',
    utility: 0.5,
    riskTier: 'benign',
  };
}

test('autonomy_resume preserves input-hold and macro action kinds in restored history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-resume-input-hold-'));
  const tracePath = join(dir, 'pilots.jsonl');
  const store = new PilotStore(tracePath);
  const criterion = 'never-visible-resume-criterion';
  const token = store.begin({ goal: 'resume input holds and macros', successCriteria: [criterion], maxSteps: 1 }, 1_000)!;
  const kinds: Array<PolicyAction['kind'] | 'macro'> = [
    'hold_key', 'hold_mouse', 'release_hold', 'release_all_holds', 'input_holds', 'input_hold_audit', 'macro',
  ];
  for (const [index, kind] of kinds.entries()) {
    assert.equal(store.recordStep(token, {
      stepIndex: index,
      action: action(kind as PolicyAction['kind']),
      outcome: kind === 'input_holds' || kind === 'input_hold_audit' ? 'no_effect' : 'progress',
      snapshotDhash: null,
      at: 1_100 + index,
    }, [{ criterion, status: 'unverified' }]), true);
  }
  assert.equal(store.finish(token, 'aborted', 'resume fixture', 1_200, [{ criterion, status: 'unverified' }]), true);

  const tried: string[][] = [];
  const host = system as unknown as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  for (const key of ['getScreenSize', 'clickMouse', 'typeText', 'scroll', 'pressHotkey', 'holdKey', 'holdMouse', 'releaseHold', 'releaseAllHolds']) {
    saved.set(key, host[key]);
    host[key] = async () => { throw new Error(`resume fixture must not call ${key}`); };
  }
  try {
    const tool = createAutonomyResumeTool(config(tracePath), {
      capture: async () => PNG,
      readWords: async () => [],
      groundVlm: async () => [],
      now: (() => { let t = 2_000; return () => (t += 50); })(),
      sleep: async () => {},
      branchLedger: {
        record: (_options, context) => { tried.push([...(context.triedActionKeys ?? [])]); },
        generateCard: () => null,
      },
    });
    const out = JSON.parse(String(await tool.execute({ token })));
    assert.equal(out.status, 'FAILED');
    assert.ok(tried.length > 0, 'resume must reach policy/branch accounting');
    assert.deepEqual(tried[0]?.slice(0, kinds.length), kinds.map(kind => `${kind}:`));
  } finally {
    for (const [key, value] of saved) host[key] = value;
    rmSync(dir, { recursive: true, force: true });
  }
});
