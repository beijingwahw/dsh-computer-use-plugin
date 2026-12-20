import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { KnowledgePipelineOrchestrator } from '../../src/knowledge/pipeline.ts';
import { InMemoryKnowledgeBase } from '../../src/knowledge/knowledgeBase.ts';
import { ReflexiveDecisionStation } from '../../src/knowledge/stations.ts';
import { DoctorVerdictBridge } from '../../src/knowledge/adapters.ts';
import { createRealVisionStation, createRealExecutionStation } from '../realWorldHarness.ts';
import type { RealWorld } from './recordCleaner.ts';
import { prepareOcr } from './benchOcr.ts';

interface RunOptions { seeds?: boolean; stateDir?: string; metricsPath?: string }
export interface Probe { executions: number; trapHits: number; l3Rounds: number }

export async function runIntent(world: RealWorld, description: string, opts: RunOptions = {}) {
  const start = performance.now();
  // 0.55 is exactly the suppression boundary and starts decaying at 1s.
  // Charge both cold starts to the run, then insert the original fresh seeds.
  const [resetMs, ocrReadyMs] = await Promise.all([
    world.reset().then(() => performance.now() - start),
    prepareOcr().then(() => performance.now() - start),
  ]);
  const kb = new InMemoryKnowledgeBase();
  if (opts.seeds) {
    kb.insert({ category: 'error-pattern', content: 'delete item button is broken, clicks fail', scenario: 'record cleanup', confidence: 0.55, source: 'manual' });
    kb.insert({ category: 'workflow', content: 'clear log after erasing records', scenario: 'record cleanup', confidence: 0.6, source: 'manual' });
  }
  const vision = createRealVisionStation(world);
  const execution = createRealExecutionStation(world);
  const windows = process.platform === 'win32';
  const pipeline = new KnowledgePipelineOrchestrator();
  assert.ok(pipeline.configure({
    timeout: windows ? { overall: 90_000, perStep: 15_000, perPerception: 25_000 }
      : { overall: 60_000, perStep: 10_000, perPerception: 15_000 },
    retryPolicy: { maxRetries: 2, backoffMs: 1, maxBackoffMs: 2 },
    knowledgeTimeout: 200, knowledgeMaxResults: 5, knowledgeMaxChars: 300,
    // The restored workflow must be retrieved using the current scene,
    // including the safe alternative that is absent from the intent text.
    firstRoundSerialKnowledge: true,
  }).ok);
  let attempts = 0, l3Rounds = 0;
  let fault: unknown;
  const visionMs: number[] = [], dispatchToReceiptMs: number[] = [];
  pipeline.wire({
    vision: {
      async perceive(env, signal) {
        if (env.payload.forceL3) l3Rounds++;
        const before = performance.now();
        const result = await vision.perceive(env, signal).catch(error => { fault ??= error; throw error; });
        visionMs.push(performance.now() - before);
        return result;
      },
    },
    execution: {
      async execute(env, signal) {
        attempts++;
        const before = performance.now();
        const result = await execution.execute(env, signal).catch(error => { fault ??= error; throw error; });
        dispatchToReceiptMs.push(performance.now() - before);
        return result;
      },
    },
    decision: new ReflexiveDecisionStation({ chat: null }),
    knowledge: kb, verdictBridge: new DoctorVerdictBridge(), emit: () => {},
  }, { stateDir: opts.stateDir, metricsPath: opts.metricsPath });
  const report = await pipeline.run({ id: randomUUID(), description });
  if (fault) throw fault;
  const { done, clicks } = world.state();
  const timing = { resetMs, ocrReadyMs, visionMs, dispatchToReceiptMs, totalMs: performance.now() - start };
  assert.ok(visionMs.length && clicks.length,
    'Incomplete physical run (frames=' + visionMs.length + ', attempts=' + attempts + '): ' + report.terminalReason);
  assert.equal(attempts, clicks.length, 'Execution count differs from application callbacks');
  assert.equal(dispatchToReceiptMs.length, clicks.length, 'Incomplete execution receipt');
  assert.equal(done, report.verdict === 'completed', 'Pipeline and application disagree');
  const probe: Probe = { executions: clicks.length, trapHits: clicks.filter(c => c.button === 'delete item').length, l3Rounds };
  return { report, probe, timing };
}
