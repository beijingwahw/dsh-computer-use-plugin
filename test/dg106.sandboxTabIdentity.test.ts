import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import * as systemNs from '../src/system.ts';
import { physicalBackendHostExecutor } from '../src/sandbox/apply.ts';
import { SandboxEngineImpl } from '../src/sandbox/engine.ts';
import { MuscleMemoryStore } from '../src/sandbox/memory.ts';
import type { SandboxAction } from '../src/sandbox/types.ts';
import { makeScore } from '../src/doctorEvents.ts';
import type { Config } from '../src/config.ts';
import type { TabIdentityElement } from '../src/physicalExecution/tabIdentity.ts';

function tabs(active: number | null, selected?: boolean[]): TabIdentityElement[] {
  return ['Alpha', 'Beta', 'Gamma'].map((name, index) => ({
    role: 'tabitem', name,
    rect: { x: index * 100, y: 0, width: 100, height: 20 },
    ...(active === null && selected === undefined ? {} : { selected: selected?.[index] ?? index === active }),
  }));
}

type Scenario = 'changed' | 'unchanged' | 'ambiguous' | 'unavailable';
const treesFor = (scenario: Scenario): TabIdentityElement[][] => {
  if (scenario === 'changed') return [tabs(0), tabs(1)];
  if (scenario === 'unchanged') return [tabs(0), tabs(0)];
  if (scenario === 'ambiguous') return [tabs(0), tabs(null, [true, true, false])];
  return [tabs(null)];
};

beforeEach(async context => {
  (context as TestContext).mock.method(systemNs.system, 'getInputHolds', async () => []);
  await systemNs.system.configure({ dryRun: false } as Config);
});

afterEach(async () => {
  await systemNs.system.configure({ dryRun: false } as Config);
});

test('D-G106 sandbox: 选中态改变才 ok，previous 方向保留且链效果不依赖视觉相等', async t => {
  const trees = treesFor('changed');
  let captures = 0;
  const chords: string[][] = [];
  t.mock.method(systemNs.system, 'scroll', async () => {});
  t.mock.method(systemNs.system, 'pressHotkey', async (keys: string[]) => { chords.push([...keys]); });
  const markers: Array<Record<string, unknown>> = [];
  const ex = physicalBackendHostExecutor(systemNs, { appendMarker: m => { markers.push(m); } }, {
    captureBeforeProbe: async () => null,
    captureTabIdentityProbe: async () => trees[Math.min(captures++, trees.length - 1)]!,
  });
  const step = { kind: 'switch_tab', args: { direction: 'previous' } } as const;
  const out = await ex.executeAction(step);
  assert.equal(out.ok, true);
  assert.match(out.note, /active tab identity: "Alpha" -> "Beta"/);
  assert.deepEqual(chords, [['ctrl', 'shift', 'tab']]);
  assert.equal(captures, 2);
  assert.equal(markers[0]!.result, 'ok');
  assert.deepEqual(await ex.verifyChainEffect?.({ steps: [step] }), {
    verified: true,
    note: 'active tab identity changed (independent SelectionItem evidence; visual equality is irrelevant)',
  });
});

test('D-G106 sandbox: 显式 surface 贯穿身份探针与热键派发，非法值零派发', async t => {
  const captures: Array<string | undefined> = [];
  const trees = treesFor('changed');
  const calls: Array<{ keys: string[]; surface?: string }> = [];
  t.mock.method(systemNs.system, 'pressHotkey', async (keys: string[], surface?: string) => {
    calls.push({ keys: [...keys], surface });
  });
  const ex = physicalBackendHostExecutor(systemNs, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => null,
    captureTabIdentityProbe: async surface => {
      captures.push(surface);
      return trees[Math.min(captures.length - 1, trees.length - 1)]!;
    },
  });
  const out = await ex.executeAction({ kind: 'switch_tab', args: { direction: 'next', surface: 'host:1' } });
  assert.equal(out.ok, true);
  assert.deepEqual(calls, [{ keys: ['ctrl', 'tab'], surface: 'host:1' }]);
  assert.deepEqual(captures, ['host:1', 'host:1']);
  for (const surface of ['', ' ', null, 1, 'host:x', 'android:']) {
    const rejected = await ex.executeAction({ kind: 'switch_tab', args: { direction: 'next', surface } } as never);
    assert.equal(rejected.ok, false);
    assert.match(rejected.note, /invalid surface/i);
  }
  assert.equal(calls.length, 1);
  assert.equal(captures.length, 2);
});

for (const scenario of ['unchanged', 'ambiguous', 'unavailable'] as const) {
  test(`D-G106 sandbox: ${scenario} 返回失败并只派发一次，不把 API 交付冒充切换成功`, async t => {
    const trees = treesFor(scenario);
    let captures = 0;
    let dispatches = 0;
    t.mock.method(systemNs.system, 'scroll', async () => {});
    t.mock.method(systemNs.system, 'pressHotkey', async () => { dispatches++; });
    const markers: Array<Record<string, unknown>> = [];
    const ex = physicalBackendHostExecutor(systemNs, { appendMarker: m => { markers.push(m); } }, {
      captureBeforeProbe: async () => null,
      captureTabIdentityProbe: async () => trees[Math.min(captures++, trees.length - 1)]!,
    });
    const out = await ex.executeAction({ kind: 'switch_tab', args: { direction: 'next' } });
    assert.equal(out.ok, false);
    assert.match(out.note, scenario === 'unchanged'
      ? /TAB_IDENTITY_CONFLICT/ : new RegExp(`TAB_IDENTITY_${scenario.toUpperCase()}`));
    if (scenario !== 'unchanged') assert.match(out.note, /API may have executed/);
    assert.equal(dispatches, 1);
    assert.equal(captures, scenario === 'unavailable' ? 1 : 2);
    assert.equal(markers[0]!.result, 'failed');
  });
}

test('D-G106 sandbox: 身份探针故障不阻止首次交付，但结果明确不可证', async t => {
  let dispatches = 0;
  t.mock.method(systemNs.system, 'scroll', async () => {});
  t.mock.method(systemNs.system, 'pressHotkey', async () => { dispatches++; });
  const ex = physicalBackendHostExecutor(systemNs, { appendMarker: () => {} }, {
    captureBeforeProbe: async () => null,
    captureTabIdentityProbe: async () => { throw new Error('identity probe down'); },
  });
  const out = await ex.executeAction({ kind: 'switch_tab', args: { direction: 'next' } });
  assert.equal(out.ok, false);
  assert.match(out.note, /TAB_IDENTITY_UNAVAILABLE/);
  assert.equal(dispatches, 1);
});

for (const scenario of ['unchanged', 'ambiguous', 'unavailable'] as const) {
  test(`D-G106 sandbox engine: ${scenario} 切签中止整链，后续 type_text 零派发`, async t => {
    const trees = treesFor(scenario);
    let captures = 0;
    let dispatches = 0;
    let typed = 0;
    t.mock.method(systemNs.system, 'scroll', async () => {});
    t.mock.method(systemNs.system, 'pressHotkey', async () => { dispatches++; });
    t.mock.method(systemNs.system, 'typeText', async () => { typed++; });
    const markers: Array<Record<string, unknown>> = [];
    const executor = physicalBackendHostExecutor(systemNs, { appendMarker: m => { markers.push(m); } }, {
      captureBeforeProbe: async () => null,
      captureTabIdentityProbe: async () => trees[Math.min(captures++, trees.length - 1)]!,
    });
    const engine = new SandboxEngineImpl(null, new MuscleMemoryStore());
    engine.configure({});
    engine.wireHostExecutor(executor);
    const steps: SandboxAction[] = [
      { kind: 'switch_tab', args: { direction: 'next' } },
      { kind: 'type_text', args: { text: 'must not leak' } },
    ];
    const fp = '01'.repeat(32);
    const consolidated = engine.consolidate({
      chainId: `chain-dg106-${scenario}`, snapshotId: 'snap-dg106', verdict: 'passed',
      steps: steps.map((action, index) => ({
        index, action, effectDetected: true, expectationMet: null, latencyMs: 1,
      })),
      failedAtIndex: null, score: makeScore(50)!, verificationLayers: [],
      totalLatencyMs: 2, chainTip: 'tip-dg106', reportPath: 'in-memory',
      entrySceneFingerprint: fp, createdAt: 1,
    } as never, 'approved');
    assert.ok(consolidated.ok && consolidated.value);
    const entryId = consolidated.value!.id;
    engine.noteHostObservation(fp);
    const out = await engine.replayOnHost(entryId, { confirmToken: engine.requestReplayToken(entryId) });
    assert.equal(out.verdict, 'failed');
    assert.equal(out.divergences.length, 1);
    assert.equal(out.divergences[0]!.stepIndex, 0);
    assert.match(String(out.divergences[0]!.hostDid), scenario === 'unchanged'
      ? /TAB_IDENTITY_CONFLICT/ : new RegExp(`TAB_IDENTITY_${scenario.toUpperCase()}`));
    assert.equal(dispatches, 1);
    assert.equal(typed, 0);
    assert.equal(markers.length, 1);
    assert.equal(markers[0]!.result, 'failed');
  });
}
