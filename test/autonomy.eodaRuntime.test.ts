import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import {
  EodaPendingActionLedger,
  verifyEodaSnapshot,
  type EodaReconcileAssessment,
} from '../src/autonomy/eodaLedger.ts';
import {
  EodaRuntime,
  EodaRuntimeRejection,
  type EodaAssessmentPort,
  type EodaAssessmentRequest,
  type EodaChangeSourcePort,
} from '../src/autonomy/eodaRuntime.ts';
import { digestOf } from '../src/autonomy/runtimeActionIdentity.ts';
import { composeSnapshot, type WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';

const SESSION = 'SECRET-SESSION';
const SURFACE = 'host:0';

function snapshot(dhash = 'a'.repeat(16), takenAt = 100): WorldSnapshot {
  return composeSnapshot({ width: 512, height: 384, dhash, now: takenAt });
}

function clickAction(): PolicyAction {
  return {
    kind: 'click',
    target: { label: 'SECRET-TARGET', bbox: { x0: 200, y0: 160, x1: 312, y1: 224 }, center: { x: 256, y: 192 } },
    payload: {},
    rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT',
    utility: 0.5,
    riskTier: 'benign',
  };
}

function hotkeyAction(): PolicyAction {
  return {
    kind: 'hotkey', payload: { keys: ['esc'] }, rationale: 'SECRET-RATIONALE',
    expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
}

function assessorFor(overrides: Partial<EodaAssessmentRequest> = {}) {
  return {
    assess(input: EodaAssessmentRequest): EodaReconcileAssessment {
      const request = { ...input, ...overrides };
      return {
        assessedAt: request.now,
        basedOnObservationIds: request.observationIds,
        operation: 'valid',
        arguments: request.proposal.arguments.map(argument => argument.status === 'unbound'
          ? { nameDigest: argument.nameDigest, status: 'unbound' }
          : {
              nameDigest: argument.nameDigest,
              status: 'fresh',
              resolvedValueDigest: argument.valueDigest,
              sourceObservationId: argument.sourceObservationId,
            }),
        evidenceRefs: request.proposal.evidenceNodeIds,
      };
    },
  };
}

function fixture(options: { assessor?: EodaAssessmentPort; changeSource?: EodaChangeSourcePort; now?: () => number } = {}) {
  let now = 100;
  const clock = options.now ?? (() => now);
  const graph = new EvidenceGraph({ now: clock });
  const ledger = new EodaPendingActionLedger({ sessionId: SESSION, surface: SURFACE, now: clock });
  const runtime = new EodaRuntime({
    ledger,
    assessor: options.assessor ?? assessorFor(),
    evidenceGraph: graph,
    sessionId: SESSION,
    surface: SURFACE,
    now: clock,
    ...(options.changeSource !== undefined ? { changeSource: options.changeSource } : {}),
  });
  return { graph, ledger, runtime, setNow: (value: number) => { now = value; } };
}

test('EODA runtime: observation auto-binds evidence and O/proposal/D/A stays secret-safe', async () => {
  const { runtime, ledger, graph } = fixture();
  const observation = runtime.recordObservation(snapshot());
  assert.ok(observation);
  assert.equal(graph.snapshot().nodes.length, 1);
  const pending = runtime.propose(clickAction());
  assert.ok(pending);
  assert.equal(runtime.pendingSnapshot()?.phase, 'proposed');
  assert.equal(runtime.snapshot().pending?.phase, 'proposed');
  assert.deepEqual(runtime.observationEventIds(), [observation.eventId]);
  assert.equal((await runtime.reconcile())?.recommendation, 'keep');
  assert.equal(await runtime.ensureCommitted(clickAction()), true);
  assert.equal(await runtime.ensureCommitted(clickAction()), true);
  runtime.settle({ outcome: 'progress', physicalDispatches: 1 }, 1);
  const value = ledger.snapshot();
  assert.equal(value.events.map(event => event.kind).join(','), 'O,D,A');
  assert.equal(value.pending?.phase, 'receipted');
  assert.equal(value.summary.byKind.D, 1);
  assert.equal(runtime.pendingSnapshot(), null);
  assert.equal(runtime.snapshot().pending?.phase, 'receipted');
  assert.equal(verifyEodaSnapshot(value), true);
  assert.doesNotMatch(JSON.stringify(value), /SECRET-SESSION|SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|host:0/);
});

test('EODA runtime: explicit proposal deadline is preserved and expires deterministically', async () => {
  const { runtime, ledger, setNow } = fixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction(), runtime.observationEventIds()[0]!, undefined, 105));
  assert.equal(runtime.pendingSnapshot()?.deadlineAt, 105);
  setNow(106);
  assert.equal((await runtime.reconcile())?.recommendation, 'abort');
  assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'late');
});

test('EODA runtime: explicit unbound arguments may keep without invented values', async () => {
  const { runtime, ledger } = fixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(hotkeyAction()));
  assert.equal((await runtime.reconcile())?.recommendation, 'keep');
  assert.equal(await runtime.ensureCommitted(hotkeyAction()), true);
  runtime.settle({ outcome: 'progress', physicalDispatches: 1 }, 1);
  assert.equal(ledger.snapshot().pending?.phase, 'receipted');
});

test('EODA runtime: unknown receipt has no fabricated digest and close is conservative', async () => {
  const unknown = fixture();
  assert.ok(unknown.runtime.recordObservation(snapshot()));
  assert.ok(unknown.runtime.propose(clickAction()));
  assert.equal(await unknown.runtime.ensureCommitted(clickAction()), true);
  unknown.runtime.settle({ outcome: 'error' }, null);
  const unknownSnapshot = unknown.ledger.snapshot();
  assert.equal(unknownSnapshot.pending?.phase, 'unknown');
  assert.equal(unknownSnapshot.events.find(event => event.kind === 'A')?.receiptDigest, null);
  assert.equal(verifyEodaSnapshot(unknownSnapshot), true);

  const closed = fixture();
  assert.ok(closed.runtime.recordObservation(snapshot()));
  assert.ok(closed.runtime.propose(clickAction()));
  assert.equal(await closed.runtime.ensureCommitted(clickAction()), true);
  closed.runtime.close(110);
  assert.equal(closed.ledger.snapshot().pending?.phase, 'unknown');
});

test('EODA runtime: host-known receipt time enables invalidated diagnosis without inventing unknown time', async () => {
  const { runtime, ledger, setNow } = fixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction()));
  assert.equal(await runtime.ensureCommitted(clickAction()), true);
  setNow(105);
  const topicDigest = digestOf({ scope: 'autonomy-eoda', surface: SURFACE });
  assert.ok(ledger.recordEvent({
    kind: 'E', time: { occurredAt: 103, availableAt: 104 }, topicDigests: [topicDigest],
    dependsOn: [], evidenceRefs: [], changeDigest: 'b'.repeat(64), changeOrigin: 'independent',
  }));
  setNow(110);
  runtime.settle({ outcome: 'progress', physicalDispatches: 1 }, 1, 109);
  assert.equal(ledger.snapshot().lastRecommendation?.temporalFailure, 'invalidated');
  assert.ok(ledger.snapshot().lastRecommendation?.reasonCodes.includes('invalidated'));
});

test('EODA runtime: proposed actions abort and assessor faults fail closed', async () => {
  const aborted = fixture();
  assert.ok(aborted.runtime.recordObservation(snapshot()));
  assert.ok(aborted.runtime.propose(clickAction()));
  aborted.runtime.settle({ outcome: 'no_effect', physicalDispatches: 0 }, 0);
  assert.equal(aborted.ledger.snapshot().pending?.phase, 'aborted');

  for (const assessor of [
    { assess: () => null },
    { assess: () => { throw new Error('SECRET-FAULT'); } },
  ] as const) {
    const fault = fixture({ assessor });
    assert.ok(fault.runtime.recordObservation(snapshot()));
    assert.ok(fault.runtime.propose(clickAction()));
    assert.equal(await fault.runtime.reconcile(), null);
    assert.equal(await fault.runtime.ensureCommitted(clickAction()), false);
    assert.match(new EodaRuntimeRejection().message, /eoda:commit-rejected/);
  }
});

test('EODA runtime: async assessor cannot invent a future assessment timestamp', async () => {
  let now = 100;
  const { runtime } = fixture({
    now: () => now,
    assessor: {
      assess: async input => {
        now += 10;
        return {
          assessedAt: input.now,
          basedOnObservationIds: input.observationIds,
          operation: 'valid',
          arguments: input.proposal.arguments.map(argument => argument.status === 'unbound'
            ? { nameDigest: argument.nameDigest, status: 'unbound' as const }
            : { nameDigest: argument.nameDigest, status: 'fresh' as const, resolvedValueDigest: argument.valueDigest, sourceObservationId: argument.sourceObservationId }),
          evidenceRefs: input.proposal.evidenceNodeIds,
        };
      },
    },
  });
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction()));
  assert.equal((await runtime.reconcile())?.recommendation, 'keep');
  assert.equal(now, 110);
});

test('EODA runtime: action and surface mismatch cannot reuse a pending commitment', async () => {
  const { runtime } = fixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction()));
  assert.equal(await runtime.ensureCommitted(hotkeyAction()), false);
  assert.equal(await runtime.ensureCommitted(clickAction(), 'host:1'), false);
  assert.equal(await runtime.ensureCommitted(clickAction()), true);
});

test('EODA runtime: host change events are recorded and change-source faults surface', async () => {
  const topicDigest = digestOf({ scope: 'autonomy-eoda', surface: SURFACE });
  const changeSource: EodaChangeSourcePort = {
    list: () => [{
      kind: 'E', time: { occurredAt: 100, availableAt: 100 }, topicDigests: [topicDigest],
      dependsOn: [], evidenceRefs: [], changeDigest: 'b'.repeat(64), changeOrigin: 'independent',
    }],
  };
  const changed = fixture({ changeSource });
  assert.ok(changed.runtime.recordObservation(snapshot()));
  await changed.runtime.recordChanges();
  assert.equal(changed.ledger.snapshot().summary.byKind.E, 1);

  const fault = fixture({ changeSource: { list: () => { throw new Error('SECRET-FAULT'); } } });
  assert.ok(fault.runtime.recordObservation(snapshot()));
  await assert.rejects(() => fault.runtime.recordChanges(), /SECRET-FAULT/);
});

test('EODA runtime: reset clears observations, pending state, and statistics', () => {
  const { runtime, ledger } = fixture();
  assert.ok(runtime.recordObservation(snapshot()));
  assert.ok(runtime.propose(clickAction()));
  runtime.reset();
  const value = ledger.snapshot();
  assert.equal(value.events.length, 0);
  assert.equal(value.pending, null);
  assert.equal(value.stats.proposals, 0);
  assert.deepEqual(runtime.observationEventIds(), []);
});
