import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBehaviorNarrative, type BehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import { proposeFailureCurriculum, type FailureCurriculumSource } from '../src/autonomy/failureCurriculum.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

function action(kind: PolicyAction['kind'] = 'click', label = 'Save'): PolicyAction {
  return {
    kind,
    ...(kind === 'click' || kind === 'type' || kind === 'drag' ? {
      target: { label, bbox: { x0: 1, y0: 1, x1: 2, y1: 2 }, center: { x: 1.5, y: 1.5 } },
    } : {}),
    rationale: 'fixture', expectedEffect: 'changed', utility: 0.7, riskTier: 'benign',
    payload: { text: 'TOP-SECRET', approval_token: 'APR-SECRET' },
  };
}

function step(index: number, kind: PolicyAction['kind'], outcome: StepRecord['outcome'], dhash: string | null, dispatches: number | null = 1): StepRecord {
  return {
    stepIndex: index, action: action(kind), outcome, snapshotDhash: dhash,
    at: 100 + index, ...(dispatches === null ? {} : { physicalDispatches: dispatches }), note: 'TOP-SECRET APR-SECRET',
  };
}

function narrative(
  trajectory: StepRecord[],
  finalState: PilotResult['taskState'] extends never ? never : any = { status: 'fail' },
): BehaviorNarrative {
  const result: PilotResult = {
    phase: 'aborted', steps: trajectory.length, durationMs: trajectory.length * 10,
    trajectory, summary: 'SECRET-SUMMARY', escalated: false,
  };
  const value = buildBehaviorNarrative(result, { goal: 'SECRET-GOAL', finalState })!;
  assert.equal(value.version, 1);
  return value;
}

function source(value: BehaviorNarrative, overrides: Partial<FailureCurriculumSource> = {}): FailureCurriculumSource {
  return { narrative: value, ...overrides };
}

function request(sources: FailureCurriculumSource[], overrides: Record<string, unknown> = {}) {
  return { sources, seed: 'curriculum-seed', maxTasks: 32, ...overrides };
}

test('failure curriculum: deterministic proposals classify failures without secret leakage', () => {
  const failed = narrative([
    step(0, 'click', 'progress', 'a'.repeat(64), 0),
    step(1, 'click', 'no_effect', 'a'.repeat(64), 1),
    step(2, 'type', 'error', 'b'.repeat(64), 1),
    step(3, 'drag', 'regress', 'a'.repeat(64), 1),
  ]);
  const left = proposeFailureCurriculum(request([source(failed)]));
  const right = proposeFailureCurriculum(request([source(failed)]));
  assert.ok(left);
  assert.deepEqual(left, right);
  assert.equal(left.version, 1);
  assert.ok(left.tasks.some(task => task.archetype === 'grounding-recovery'));
  assert.ok(left.tasks.some(task => task.archetype === 'verification-recovery'));
  assert.ok(left.tasks.some(task => task.archetype === 'hybrid-routing'));
  assert.match(left.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(left), /TOP-SECRET|APR-SECRET|SECRET-GOAL|SECRET-SUMMARY/);
});

test('failure curriculum: long trajectories produce state tracking and replanning tasks', () => {
  const long = narrative(Array.from({ length: 24 }, (_, index) =>
    step(index, index % 2 ? 'type' : 'click', index % 3 === 0 ? 'error' : 'no_effect', index % 2 ? 'a'.repeat(64) : 'b'.repeat(64))));
  const proposal = proposeFailureCurriculum(request([source(long)]))!;
  const archetypes = new Set(proposal.tasks.map(task => task.archetype));
  assert.ok(archetypes.has('state-tracking'));
  assert.ok(archetypes.has('long-horizon-replanning'));
  assert.ok(proposal.tasks.every(task => task.difficulty >= 1 && task.difficulty <= 5));
});

test('failure curriculum: source-level train/validation split is deterministic and isolated', () => {
  const sources = Array.from({ length: 12 }, (_, index) => source(narrative([
    step(0, 'click', 'no_effect', 'a'.repeat(64)),
    step(1, 'type', 'error', 'b'.repeat(64)),
  ].map(row => ({ ...row, at: row.at + index })))));
  const proposal = proposeFailureCurriculum(request(sources, { validationRatio: 0.25 }))!;
  assert.ok(proposal.split.train > 0);
  assert.ok(proposal.split.validation > 0);
  for (const task of proposal.tasks) {
    for (const sourceDigest of task.sourceDigests) {
      const expected = proposeFailureCurriculum(request([sources.find(item => item.narrative.digest === sourceDigest)!], { validationRatio: 0.25 }))!;
      assert.equal(task.split, expected.tasks[0]?.split);
    }
  }
});

test('failure curriculum: candidates merge only inside the same split and archetype', () => {
  const first = narrative([step(0, 'click', 'no_effect', 'a'.repeat(64))]);
  const second = narrative([step(0, 'click', 'no_effect', 'a'.repeat(64)), step(1, 'type', 'error', 'b'.repeat(64))]);
  const proposal = proposeFailureCurriculum(request([source(first), source(second)], { validationRatio: 0.5 }))!;
  for (const task of proposal.tasks) {
    assert.equal(new Set(task.sourceDigests).size, task.sourceDigests.length);
    assert.deepEqual(task.sourceDigests, [...task.sourceDigests].sort());
  }
  assert.ok(proposal.audit.generatedCount >= proposal.audit.selectedCount);
});

test('failure curriculum: priority filtering and task bounds are explicit', () => {
  const mild = narrative([step(0, 'click', 'no_effect', 'a'.repeat(64))]);
  const filtered = proposeFailureCurriculum(request([source(mild)], { minPriority: 1 }))!;
  assert.equal(filtered.tasks.length, 0);
  assert.equal(filtered.audit.truncated, false);
  const long = narrative(Array.from({ length: 30 }, (_, index) => step(index, 'click', index % 2 ? 'error' : 'no_effect', index % 2 ? 'a'.repeat(64) : 'b'.repeat(64))));
  const bounded = proposeFailureCurriculum(request([source(long)], { maxTasks: 1 }))!;
  assert.equal(bounded.tasks.length, 1);
  assert.equal(bounded.audit.truncated, true);
});

test('failure curriculum: malformed sources, duplicate digests, and invalid options fail closed', () => {
  const valid = source(narrative([step(0, 'click', 'no_effect', 'a'.repeat(64))]));
  assert.equal(proposeFailureCurriculum(request([])), null);
  assert.equal(proposeFailureCurriculum(request([valid, valid])), null);
  assert.equal(proposeFailureCurriculum(request([{ narrative: { ...valid.narrative, goal: 'tampered' } }])), null);
  assert.equal(proposeFailureCurriculum(request([valid], { seed: '   ' })), null);
  assert.equal(proposeFailureCurriculum(request([valid], { validationRatio: 0.01 })), null);
  assert.equal(proposeFailureCurriculum(request([valid], { minPriority: 2 })), null);
  assert.equal(proposeFailureCurriculum(request([valid], { maxTasks: 0 })) !== null, true);
  assert.equal(proposeFailureCurriculum(null as never), null);
});

test('failure curriculum: audit and trust diagnostics influence archetypes and priority', () => {
  const failed = narrative([step(0, 'click', 'progress', 'b'.repeat(64), 1)]);
  const audit = {
    version: 1, digest: 'a'.repeat(64), statusScope: 'snapshot-status-not-historical', secretSafe: true,
    counts: { nodes: 1, edges: 0, events: 1, chains: 0, diagnostics: 1, futureNodesOmitted: 0, futureEdgesOmitted: 0 },
    byKind: {}, byStatus: {}, byRelation: {}, recentEvents: [], chains: [],
    diagnostics: [{ code: 'unresolved-conflict', severity: 'critical', refs: ['ed:1'] }],
  } as any;
  const trust = {
    version: 1, inputPhase: 'achieved', finalPhase: 'failed', ok: false, digest: 'b'.repeat(64),
    violations: [{ code: 'task-state-final-mismatch', severity: 'critical', source: 'task-state', refs: [] }],
    counts: { critical: 1, warning: 0, info: 0 },
    sources: { taskStateRevision: 1, behaviorDigest: failed.digest, evidenceAuditDigest: audit.digest, finalStateStatus: 'pass' },
  } as any;
  const proposal = proposeFailureCurriculum(request([source(failed, { audit, trust })]))!;
  assert.ok(proposal.tasks.some(task => task.archetype === 'verification-recovery'));
  assert.ok(proposal.tasks.some(task => task.archetype === 'state-tracking'));
  assert.ok(proposal.tasks.every(task => task.priority > 0.8));
});
