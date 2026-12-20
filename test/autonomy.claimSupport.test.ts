import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { TaskStateLedger, type TaskStateSnapshot } from '../src/autonomy/taskState.ts';
import { TaskStateEvidenceProjector } from '../src/autonomy/taskStateEvidence.ts';
import {
  ClaimSupportGate,
  evaluateClaimSupport,
  verifyClaimSupportSnapshot,
  type ClaimSupportInput,
} from '../src/autonomy/claimSupport.ts';

const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';
const SPEC = { goal: 'SECRET-GOAL', successCriteria: ['SECRET-CRITERION'] };

function progress(status: 'unverified' | 'met' | 'violated' = 'met') {
  return {
    phase: 'acting' as const,
    stepIndex: 0,
    criteriaStatus: [{ criterion: 'SECRET-CRITERION', status }],
    startedAt: 100,
    lastUpdateAt: 100,
    blockers: [],
  };
}

function taskFixture(options: { status?: 'unverified' | 'met' | 'violated'; checkpoint?: boolean; now?: () => number } = {}) {
  let now = 100;
  const clock = options.now ?? (() => now);
  const taskState = new TaskStateLedger({ now: clock });
  taskState.begin({ spec: SPEC, sessionId: SESSION, surface: SURFACE, at: 100 });
  taskState.sync({ spec: SPEC, progress: progress(options.status ?? 'met'), sessionId: SESSION, surface: SURFACE, at: 100 });
  if (options.checkpoint === true) {
    now = 200;
    taskState.recordFinalState({
      status: 'pass',
      checkpoints: [{ index: 0, kind: 'final', status: 'pass', evidence: 'SECRET-EVIDENCE' }],
    });
  }
  return { taskState, setNow: (value: number) => { now = value; } };
}

function graphFixture(at = 200) {
  return new EvidenceGraph({ now: () => at });
}

function project(taskState: TaskStateLedger, graph: EvidenceGraph, at = 200) {
  const projector = new TaskStateEvidenceProjector(graph, { now: () => at });
  projector.project(taskState.snapshot(), { at });
  return projector;
}

function input(taskState: TaskStateSnapshot, graph: EvidenceGraph, asOf = 200): ClaimSupportInput {
  return { taskState, evidenceGraph: graph.snapshot(), spec: SPEC, asOf };
}

function criterionNode(graph: EvidenceGraph) {
  const node = graph.snapshot().nodes.find(row => row.subject === `task-criterion:${SESSION}:host:0:0`);
  assert.ok(node);
  return node;
}

function addObservableSupport(graph: EvidenceGraph, overrides: Record<string, unknown> = {}) {
  return graph.addNode({
    kind: 'observation', subject: 'SECRET-SUPPORT', claim: 'SECRET-CLAIM', value: { secret: 'SECRET-VALUE' },
    source: 'perception', sessionId: SESSION, surface: SURFACE, at: 200,
    ...overrides,
  });
}

function codes(value: ReturnType<typeof evaluateClaimSupport>): string[] {
  return value.diagnostics.map(row => row.code);
}

test('claim support: checkpoint supports edge yields deterministic secret-safe pass', () => {
  const { taskState } = taskFixture({ checkpoint: true });
  const graph = graphFixture();
  project(taskState, graph);
  const gate = new ClaimSupportGate();
  const first = gate.evaluate(input(taskState.snapshot(), graph));
  const second = gate.evaluate(input(taskState.snapshot(), graph));
  assert.deepEqual(first, second);
  assert.equal(first.verdict, 'pass');
  assert.equal(first.summary.met, 1);
  assert.equal(first.summary.supported, 1);
  assert.equal(first.summary.supportRefs, 1);
  assert.equal(verifyClaimSupportSnapshot(first), true);
  assert.doesNotMatch(JSON.stringify(first), /SECRET-GOAL|SECRET-CRITERION|SECRET-SESSION|SECRET-EVIDENCE|host:0/);
  first.summary.supportRefs = 999;
  assert.notEqual(gate.snapshot()?.summary.supportRefs, 999);
  gate.reset();
  assert.equal(gate.snapshot(), null);
});

test('claim support: missing criterion node and met claim without support fail closed', () => {
  const missing = taskFixture({ checkpoint: false });
  const emptyGraph = graphFixture();
  const missingNode = evaluateClaimSupport(input(missing.taskState.snapshot(), emptyGraph));
  assert.equal(missingNode.verdict, 'fail');
  assert.ok(codes(missingNode).includes('criterion-node-missing'));
  assert.ok(codes(missingNode).includes('support-missing'));

  const noSupport = taskFixture({ checkpoint: false });
  const graph = graphFixture();
  project(noSupport.taskState, graph);
  const unsupported = evaluateClaimSupport(input(noSupport.taskState.snapshot(), graph));
  assert.equal(unsupported.verdict, 'fail');
  assert.ok(codes(unsupported).includes('support-missing'));
  assert.equal(unsupported.summary.unsupported, 1);
});

test('claim support: explicit observable evidence ref can support a met criterion', () => {
  const base = taskFixture({ checkpoint: false });
  const graph = graphFixture();
  const support = addObservableSupport(graph);
  assert.ok(support);
  const snapshot = base.taskState.snapshot();
  snapshot.criteria[0]!.evidenceRefs = [support.id];
  const imported = new TaskStateLedger({ now: () => 200 });
  assert.equal(imported.importSnapshot(snapshot).ok, true);
  project(imported, graph);
  const result = evaluateClaimSupport(input(imported.snapshot(), graph));
  assert.equal(result.verdict, 'pass');
  assert.equal(result.summary.supported, 1);
  assert.equal(result.criteria[0]?.explicitRefs, 1);
  assert.equal(result.criteria[0]?.supportRefs[0]?.relation, null);
});

test('claim support: unresolved contradiction vetoes while resolved contradiction is informational', () => {
  const unresolved = taskFixture({ checkpoint: true });
  const graph = graphFixture();
  project(unresolved.taskState, graph);
  const criterion = criterionNode(graph);
  const contradiction = addObservableSupport(graph, { subject: 'SECRET-CONTRADICTION' });
  assert.ok(contradiction);
  assert.ok(graph.addEdge({ from: contradiction.id, to: criterion.id, relation: 'contradicts', at: 200 }));
  const failed = evaluateClaimSupport(input(unresolved.taskState.snapshot(), graph));
  assert.equal(failed.verdict, 'fail');
  assert.ok(codes(failed).includes('unresolved-contradiction'));
  assert.equal(failed.summary.contradicted, 1);

  const resolved = taskFixture({ checkpoint: true });
  const resolvedGraph = graphFixture();
  project(resolved.taskState, resolvedGraph);
  const resolvedCriterion = criterionNode(resolvedGraph);
  const resolvedContradiction = addObservableSupport(resolvedGraph, { subject: 'SECRET-RESOLVED' });
  assert.ok(resolvedContradiction);
  assert.ok(resolvedGraph.addEdge({
    from: resolvedContradiction.id, to: resolvedCriterion.id, relation: 'contradicts', at: 200, resolved: true,
  }));
  const passed = evaluateClaimSupport(input(resolved.taskState.snapshot(), resolvedGraph));
  assert.equal(passed.verdict, 'pass');
  assert.ok(codes(passed).includes('resolved-contradiction'));
});

test('claim support: cross-scope, inactive, expired, future, and non-observable supports do not count', () => {
  const cases: Array<{ overrides: Record<string, unknown>; code: string }> = [
    { overrides: { sessionId: 'other-session' }, code: 'support-cross-session' },
    { overrides: { surface: 'host:1' }, code: 'support-cross-surface' },
    { overrides: { status: 'invalidated' }, code: 'support-inactive' },
    { overrides: { at: 100, expiresAt: 150 }, code: 'support-expired' },
    { overrides: { at: 300 }, code: 'support-future' },
    { overrides: { source: 'memory' }, code: 'support-non-observable' },
    { overrides: { kind: 'prediction', source: 'model' }, code: 'support-non-observable' },
  ];
  for (const item of cases) {
    const fixture = taskFixture({ checkpoint: true });
    const graph = graphFixture();
    project(fixture.taskState, graph);
    const criterion = criterionNode(graph);
    const support = addObservableSupport(graph, item.overrides);
    assert.ok(support);
    assert.ok(graph.addEdge({ from: support.id, to: criterion.id, relation: 'supports', at: 200 }));
    const result = evaluateClaimSupport(input(fixture.taskState.snapshot(), graph));
    assert.equal(result.verdict, 'warn', item.code);
    assert.ok(codes(result).includes(item.code), item.code);
    assert.equal(result.summary.supported, 1, 'checkpoint support remains valid');
  }
});

test('claim support: criterion node mismatch, inactive, expired, and future states fail closed', () => {
  const cases: Array<{ node: Record<string, unknown>; code: string }> = [
    { node: { at: 150, value: { index: 0, status: 'met', text: 'WRONG' } }, code: 'criterion-node-mismatch' },
    { node: { at: 150, status: 'invalidated' }, code: 'criterion-node-inactive' },
    { node: { at: 150, expiresAt: 180 }, code: 'criterion-node-expired' },
    { node: { at: 300 }, code: 'criterion-node-future' },
  ];
  for (const item of cases) {
    const fixture = taskFixture({ checkpoint: true });
    const graph = graphFixture();
    project(fixture.taskState, graph, 100);
    const baseValue = { index: 0, status: 'met', text: 'SECRET-CRITERION' };
    const node = graph.addNode({
      kind: 'fact', subject: `task-criterion:${SESSION}:host:0:0`, claim: 'SECRET-CRITERION',
      value: baseValue, source: 'memory', sessionId: SESSION, surface: SURFACE,
      at: 200, ...item.node,
    });
    assert.ok(node);
    const result = evaluateClaimSupport(input(fixture.taskState.snapshot(), graph));
    assert.equal(result.verdict, 'fail', item.code);
    assert.ok(codes(result).includes(item.code), item.code);
  }
});

test('claim support: invalid and non-node explicit refs are disclosed without inventing evidence', () => {
  const fixture = taskFixture({ checkpoint: true });
  const graph = graphFixture();
  project(fixture.taskState, graph);
  const snapshot = fixture.taskState.snapshot();
  snapshot.criteria[0]!.evidenceRefs = ['step:1', 'ev:9999'];
  const imported = new TaskStateLedger({ now: () => 200 });
  assert.equal(imported.importSnapshot(snapshot).ok, true);
  const result = evaluateClaimSupport(input(imported.snapshot(), graph));
  assert.equal(result.verdict, 'fail');
  assert.ok(codes(result).includes('evidence-ref-invalid'));
  assert.ok(codes(result).includes('evidence-ref-missing'));
  assert.equal(result.summary.nonNodeRefs, 1);
});

test('claim support: spec mismatch, malformed input, and digest tampering fail closed', () => {
  const fixture = taskFixture({ checkpoint: true });
  const graph = graphFixture();
  project(fixture.taskState, graph);
  const mismatch = evaluateClaimSupport({
    ...input(fixture.taskState.snapshot(), graph),
    spec: { goal: 'SECRET-GOAL', successCriteria: ['OTHER-CRITERION'] },
  });
  assert.equal(mismatch.verdict, 'fail');
  assert.ok(codes(mismatch).includes('criterion-spec-mismatch'));

  const valid = evaluateClaimSupport(input(fixture.taskState.snapshot(), graph));
  assert.equal(verifyClaimSupportSnapshot(valid), true);
  assert.equal(verifyClaimSupportSnapshot({ ...valid, extra: 'SECRET' }), false);
  const tampered = structuredClone(valid);
  tampered.digest = '0'.repeat(64);
  assert.equal(verifyClaimSupportSnapshot(tampered), false);
  assert.equal(evaluateClaimSupport({}).verdict, 'fail');
});

test('claim support: bounded refs disclose capacity omission', () => {
  const fixture = taskFixture({ checkpoint: false });
  const graph = graphFixture();
  project(fixture.taskState, graph);
  const criterion = criterionNode(graph);
  for (let index = 0; index < 70; index++) {
    const support = addObservableSupport(graph, { subject: `SUPPORT-${index}` });
    assert.ok(support);
    assert.ok(graph.addEdge({ from: support.id, to: criterion.id, relation: 'supports', at: 200 }));
  }
  const result = evaluateClaimSupport(input(fixture.taskState.snapshot(), graph));
  assert.equal(result.verdict, 'warn');
  assert.equal(result.summary.supportRefs, 64);
  assert.equal(result.summary.omitted, 6);
  assert.ok(codes(result).includes('capacity-omission'));
  assert.equal(verifyClaimSupportSnapshot(result), true);
});
