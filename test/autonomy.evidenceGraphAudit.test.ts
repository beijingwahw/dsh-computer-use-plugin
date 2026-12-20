import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Config, type Config as ConfigType } from '../src/config.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { GoalStateMachine, PilotStore } from '../src/autonomy/index.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';

const resolve = Config as unknown as (input?: Record<string, unknown>) => ConfigType;

async function run(enabled: boolean): Promise<Record<string, any>> {
  const graph = new EvidenceGraph({ now: () => 100 });
  graph.addNode({
    kind: 'observation', subject: 'SECRET-SUBJECT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sourceRef: 'SECRET-REF', sessionId: 'SECRET-SESSION', surface: 'host:0', at: 1,
  });
  const store = new PilotStore();
  const spec = { goal: 'g', successCriteria: ['never'], maxSteps: 1 };
  const token = store.begin(spec, 0)!;
  const goal = new GoalStateMachine(spec, () => 0);
  goal.addBlocker('stop');
  const out = await runPilotLoop({
    toolName: 'autonomous_run',
    config: resolve({
      autonomyEnabled: true,
      autonomyEvidenceGraph: true,
      autonomyEvidenceGraphAudit: enabled,
      autonomyW1Exec: false,
      autonomyW1FrameGate: false,
      enableProphecy: false,
      enableSelfModel: false,
      enableEpistemicGate: false,
    }),
    deps: { now: () => 100, sleep: async () => {}, evidenceGraph: graph },
    spec,
    goalMachine: goal,
    store,
    token,
  });
  return JSON.parse(out);
}

test('autonomy evidence graph audit: default off preserves the historical anchor shape', async () => {
  const out = await run(false);
  assert.equal(Object.hasOwn(out.state_anchor, 'evidence_graph_audit'), false);
});

test('autonomy evidence graph audit: opt-in returns a bounded secret-safe summary', async () => {
  const out = await run(true);
  const audit = out.state_anchor.evidence_graph_audit;
  assert.ok(audit);
  assert.equal(audit.version, 1);
  assert.equal(audit.secretSafe, true);
  assert.equal(audit.statusScope, 'snapshot-status-not-historical');
  assert.equal(audit.counts.nodes, 1);
  assert.match(audit.digest, /^[0-9a-f]{64}$/);
  assert.equal(Object.hasOwn(audit, 'nodes'), false);
  assert.equal(Object.hasOwn(audit, 'edges'), false);
  assert.doesNotMatch(JSON.stringify(audit), /SECRET-SUBJECT|SECRET-CLAIM|SECRET-VALUE|SECRET-REF|SECRET-SESSION/);
});
