import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { auditEvidenceGraphSnapshot, summarizeEvidenceGraphAudit } from '../src/evidenceGraphAudit.ts';
import { TaskStateLedger, type TaskStateSnapshot } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import { buildBehaviorNarrative } from '../src/autonomy/behaviorNarrative.ts';
import type { PilotResult, StepRecord } from '../src/autonomy/autoPilot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import {
  ContinuationCarrierLedger,
  verifyContinuationCarrierSnapshot,
  type ContinuationCarrierInput,
} from '../src/autonomy/continuationCarriers.ts';

function progress(criteria: string[], statuses: Array<'unverified' | 'met' | 'violated'> = criteria.map(() => 'unverified')) {
  return {
    phase: 'acting' as const,
    stepIndex: 0,
    criteriaStatus: criteria.map((criterion, index) => ({ criterion, status: statuses[index] ?? 'unverified' as const })),
    startedAt: 100,
    lastUpdateAt: 100,
    blockers: [],
  };
}

function begin(options: { sessionId?: string; surface?: string | null; criteria?: string[]; now?: () => number } = {}) {
  let now = 100;
  const ledger = new TaskStateLedger({ now: options.now ?? (() => now) });
  const criteria = options.criteria ?? ['SECRET-CRITERION'];
  ledger.begin({ spec: { goal: 'SECRET-GOAL', successCriteria: criteria }, sessionId: options.sessionId ?? 'session-secret', surface: options.surface ?? 'host:0', at: now });
  ledger.sync({ spec: { goal: 'SECRET-GOAL', successCriteria: criteria }, progress: progress(criteria), sessionId: options.sessionId ?? 'session-secret', surface: options.surface ?? 'host:0', at: now });
  return { ledger, criteria, setNow: (value: number) => { now = value; } };
}

function action(label = 'SECRET-TARGET'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 1, y0: 1, x1: 2, y2: 2 } as never, center: { x: 1.5, y: 1.5 } },
    rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT',
    utility: 0.8,
    riskTier: 'benign',
  };
}

function input(taskState: TaskStateSnapshot, graph: EvidenceGraph, extra: Partial<ContinuationCarrierInput> = {}): ContinuationCarrierInput {
  return { taskState, evidenceGraph: graph.snapshot(), ...extra };
}

function narrative(): ReturnType<typeof buildBehaviorNarrative> {
  const step: StepRecord = {
    stepIndex: 0,
    action: action(),
    outcome: 'progress',
    snapshotDhash: 'a'.repeat(64),
    at: 100,
    physicalDispatches: 1,
  };
  const result: PilotResult = {
    phase: 'acting', steps: 1, durationMs: 1, trajectory: [step], summary: 'SECRET-SUMMARY', escalated: false,
  };
  return buildBehaviorNarrative(result, { goal: 'SECRET-GOAL' });
}

test('continuation carriers: fold is secret-safe, deterministic, verifiable, and defensive', () => {
  const { ledger } = begin();
  ledger.recordStep({ action: action(), outcome: 'progress', at: 110, physicalDispatches: 1 });
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 120 });
  const first = carriers.fold(input(ledger.snapshot(), graph, { asOf: 120 }));
  assert.ok(first);
  assert.equal(verifyContinuationCarrierSnapshot(first), true);
  assert.equal(first.version, 1);
  assert.equal(first.secretSafe, true);
  assert.equal(first.authority, 'observation-and-planning-only');
  assert.equal(first.carriers.some(carrier => carrier.kind === 'criterion'), true);
  assert.equal(first.carriers.some(carrier => carrier.kind === 'action'), true);
  assert.equal(first.liveTail.actions[0]?.targetDigest, first.liveTail.actions[0]?.targetDigest);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|session-secret|host:0/);
  const second = new ContinuationCarrierLedger({ now: () => 120 }).fold(input(ledger.snapshot(), graph, { asOf: 120 }));
  assert.deepEqual(second, first);
  first.carriers[0]!.textDigest = '0'.repeat(64);
  assert.notEqual(carriers.snapshot()?.carriers[0]?.textDigest, '0'.repeat(64));
});

test('continuation carriers: exact session/surface/subject evidence binds and mismatches stay missing', () => {
  const { ledger } = begin({ sessionId: 's1', surface: 'host:0' });
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledger.snapshot(), { at: 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const bound = carriers.fold(input(ledger.snapshot(), graph, { asOf: 100 }));
  assert.ok(bound);
  const criterion = bound.carriers.find(carrier => carrier.kind === 'criterion');
  assert.equal(criterion?.evidenceStatus, 'bound');
  assert.equal(criterion?.evidenceRefs.length, 1);

  const wrongGraph = new EvidenceGraph({ now: () => 100 });
  wrongGraph.addNode({ kind: 'fact', subject: 'task-criterion:s1:host:0:0', source: 'memory', sessionId: 's1', surface: 'host:1', at: 100 });
  const wrong = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(ledger.snapshot(), wrongGraph, { asOf: 100 }));
  assert.equal(wrong?.carriers.find(carrier => carrier.kind === 'criterion')?.evidenceStatus, 'missing');
});

test('continuation carriers: fold inherits unaffected carriers and versions changed evidence', () => {
  const { ledger, criteria, setNow } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  projector.project(ledger.snapshot(), { at: 100 });
  const first = carriers.fold(input(ledger.snapshot(), graph, { asOf: 100 }))!;
  const firstCriterion = first.carriers.find(carrier => carrier.kind === 'criterion')!;

  setNow(110);
  ledger.recordStep({ action: action(), outcome: 'progress', at: 110, physicalDispatches: 1 });
  projector.project(ledger.snapshot(), { at: 110 });
  const second = carriers.fold(input(ledger.snapshot(), graph, { asOf: 110 }))!;
  const inherited = second.carriers.find(carrier => carrier.kind === 'criterion')!;
  assert.equal(inherited.version, firstCriterion.version);
  assert.equal(inherited.firstSeenAt, firstCriterion.firstSeenAt);
  assert.equal(inherited.digest, firstCriterion.digest);
  assert.ok(second.stats.inherited >= 1);

  setNow(120);
  ledger.sync({ spec: { goal: 'SECRET-GOAL', successCriteria: criteria }, progress: progress(criteria, ['met']), sessionId: 'session-secret', surface: 'host:0', at: 120 });
  projector.project(ledger.snapshot(), { at: 120 });
  const third = carriers.fold(input(ledger.snapshot(), graph, { asOf: 120 }))!;
  const changed = third.carriers.find(carrier => carrier.kind === 'criterion')!;
  assert.equal(changed.version, inherited.version + 1);
  assert.equal(changed.supersedes, inherited.digest);
  assert.equal(changed.status, 'met');
});

test('continuation carriers: semantic updates stale derived facts and advance their versions', () => {
  const { ledger, setNow } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  setNow(110);
  ledger.recordStep({ action: action(), outcome: 'error', at: 110, physicalDispatches: 1 });
  projector.project(ledger.snapshot(), { at: 110 });
  const first = carriers.fold(input(ledger.snapshot(), graph, { asOf: 110 }))!;
  const fact = first.carriers.find(carrier => carrier.kind === 'fact')!;
  assert.equal(fact.status, 'active');

  setNow(120);
  ledger.applySemanticUpdate({ id: 'u1', source: 'teamchat', receivedAt: 120, goal: 'SECRET-GOAL', text: 'SECRET-UPDATE', amendments: [], invalidate: [] });
  projector.project(ledger.snapshot(), { at: 120 });
  const second = carriers.fold(input(ledger.snapshot(), graph, { asOf: 120 }))!;
  const stale = second.carriers.find(carrier => carrier.kind === 'fact')!;
  assert.equal(stale.status, 'stale');
  assert.equal(stale.version, fact.version + 1);
  assert.equal(stale.supersedes, fact.digest);
});

test('continuation carriers: capacity eviction is bounded and counted', () => {
  const { ledger } = begin({ criteria: ['one', 'two', 'three'] });
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100, limits: { maxCarriers: 2 } });
  const snapshot = carriers.fold(input(ledger.snapshot(), graph, { asOf: 100 }))!;
  assert.equal(snapshot.carriers.length, 2);
  assert.equal(snapshot.stats.total, 2);
  assert.ok(snapshot.stats.evictedCarriers >= 1);
  assert.ok(snapshot.stats.omitted >= 1);
  assert.equal(verifyContinuationCarrierSnapshot(snapshot), true);
});

test('continuation carriers: malformed fold preserves the previous snapshot and reset clears it', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const carriers = new ContinuationCarrierLedger({ now: () => 100 });
  const first = carriers.fold(input(ledger.snapshot(), graph, { asOf: 100 }))!;
  const bad = { ...input(ledger.snapshot(), graph), taskState: { ...ledger.snapshot(), revision: -1 } };
  assert.equal(carriers.fold(bad), null);
  assert.deepEqual(carriers.snapshot(), first);
  carriers.reset();
  assert.equal(carriers.snapshot(), null);
});

test('continuation carriers: evidence status preserves stale, conflicted, invalidated, superseded, and expired states', () => {
  const cases = [
    { status: 'stale' as const, expected: 'stale' },
    { status: 'conflicted' as const, expected: 'conflicted' },
    { status: 'invalidated' as const, expected: 'invalidated' },
    { status: 'superseded' as const, expected: 'superseded' },
    { status: 'active' as const, expected: 'expired', expiresAt: 50 },
  ];
  for (const item of cases) {
    const { ledger } = begin({ sessionId: 's1', surface: 'host:0' });
    const graph = new EvidenceGraph({ now: () => 100 });
    graph.addNode({ kind: 'fact', subject: 'task-criterion:s1:host:0:0', source: 'memory', sessionId: 's1', surface: 'host:0', at: 40, status: item.status, ...(item.expiresAt ? { expiresAt: item.expiresAt } : {}) });
    const snapshot = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, { asOf: 100 }))!;
    assert.equal(snapshot.carriers.find(carrier => carrier.kind === 'criterion')?.evidenceStatus, item.expected);
  }
});

test('continuation carriers: checkpoint support and contradiction edges bind the criterion', () => {
  for (const status of ['pass', 'fail'] as const) {
    const { ledger } = begin({ sessionId: 's1', surface: 'host:0' });
    const graph = new EvidenceGraph({ now: () => 100 });
    const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
    ledger.recordFinalState({ status: status === 'pass' ? 'pass' : 'fail', evidence: 'SECRET', checkpoints: [{ index: 0, kind: 'fileContains', status, evidence: 'SECRET' }] });
    projector.project(ledger.snapshot(), { at: 100 });
    const snapshot = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, { asOf: 100 }))!;
    const checkpoint = snapshot.carriers.find(carrier => carrier.kind === 'checkpoint')!;
    assert.equal(checkpoint.evidenceRefs.some(ref => ref.relation === (status === 'pass' ? 'supports' : 'contradicts')), true);
  }
});

test('continuation carriers: live tail truncation and evidence ref caps are explicit', () => {
  const { ledger, setNow } = begin();
  for (let index = 0; index < 4; index++) {
    setNow(110 + index);
    ledger.recordStep({ action: action(`target-${index}`), outcome: 'progress', at: 110 + index, physicalDispatches: 1 });
  }
  const graph = new EvidenceGraph({ now: () => 100 });
  const snapshot = new ContinuationCarrierLedger({ now: () => 200, limits: { maxLiveTail: 1, maxEvidenceRefs: 1 } }).fold(input(ledger.snapshot(), graph, { asOf: 200 }))!;
  assert.equal(snapshot.liveTail.actions.length, 1);
  assert.equal(snapshot.liveTail.truncated, true);
  assert.ok(snapshot.liveTail.omitted >= 3);
  assert.ok(snapshot.stats.omitted >= 3);
});

test('continuation carriers: non-node explicit refs are partial and cross-session refs are rejected', () => {
  const { ledger } = begin({ sessionId: 's1', surface: 'host:0' });
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledger.snapshot(), { at: 100 });
  const task = ledger.snapshot();
  task.criteria[0]!.evidenceRefs = ['step:1'];
  const partial = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(task, graph, { asOf: 100 }))!;
  assert.equal(partial.carriers.find(carrier => carrier.kind === 'criterion')?.evidenceStatus, 'partial');

  const other = new EvidenceGraph({ now: () => 100 });
  for (let index = 0; index < 10; index++) {
    other.addNode({ kind: 'fact', subject: `other-${index}`, source: 'memory', sessionId: 's2', surface: 'host:0', at: 100 });
  }
  task.criteria[0]!.evidenceRefs = [other.snapshot().nodes.at(-1)!.id];
  const rejected = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(task, graph, { asOf: 100 }))!;
  assert.equal(rejected.carriers.find(carrier => carrier.kind === 'criterion')?.evidenceStatus, 'partial');
});

test('continuation carriers: optional audit and narrative are bound by digest and malformed values fail closed', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const projector = new TaskStateEvidenceProjector(graph, { now: () => 100 });
  projector.project(ledger.snapshot(), { at: 100 });
  const audit = summarizeEvidenceGraphAudit(auditEvidenceGraphSnapshot(graph.snapshot(), { asOf: 100 })!);
  const story = narrative();
  assert.ok(story);
  const snapshot = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, { asOf: 100, evidenceAudit: audit, behaviorNarrative: story }))!;
  assert.equal(snapshot.evidence.auditDigest, audit.digest);
  assert.equal(snapshot.executionContext.behaviorNarrativeDigest, story.digest);
  assert.equal(snapshot.liveTail.narrativeActions.length, 1);
  const malformed = { ...story, goal: 'tampered' };
  assert.equal(new ContinuationCarrierLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, { asOf: 100, behaviorNarrative: malformed })), null);
});

test('continuation carriers: verifier rejects extra secret fields and digest tampering', () => {
  const { ledger } = begin();
  const graph = new EvidenceGraph({ now: () => 100 });
  const snapshot = new ContinuationCarrierLedger({ now: () => 100 }).fold(input(ledger.snapshot(), graph, { asOf: 100 }))!;
  assert.equal(verifyContinuationCarrierSnapshot({ ...snapshot, secret: 'SECRET' }), false);
  const tampered = structuredClone(snapshot);
  tampered.carriers[0]!.digest = '0'.repeat(64);
  assert.equal(verifyContinuationCarrierSnapshot(tampered), false);
});
