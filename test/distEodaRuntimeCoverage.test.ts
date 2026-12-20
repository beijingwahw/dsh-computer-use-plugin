import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { EvidenceGraph } = require('../dist/evidenceGraph.js');
const { EodaPendingActionLedger, verifyEodaSnapshot } = require('../dist/autonomy/eodaLedger.js');
const { EodaRuntime, EodaRuntimeRejection } = require('../dist/autonomy/eodaRuntime.js');
const { composeSnapshot } = require('../dist/autonomy/worldSnapshot.js');

const SESSION = 'dist-eoda-session';
const SURFACE = 'dist-eoda-surface';

function action() {
  return {
    kind: 'click',
    target: { label: 'SECRET-TARGET', bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, center: { x: 2, y: 3 } },
    payload: {}, rationale: 'SECRET-RATIONALE', expectedEffect: 'SECRET-EFFECT', utility: 0.5, riskTier: 'benign',
  };
}

function fixture(assessor?: { assess(input: any): any }) {
  const graph = new EvidenceGraph({ now: () => 100 });
  const ledger = new EodaPendingActionLedger({ sessionId: SESSION, surface: SURFACE, now: () => 100 });
  const runtime = new EodaRuntime({
    ledger,
    assessor: assessor ?? {
      assess(input: any) {
        return {
          assessedAt: input.now,
          basedOnObservationIds: input.observationIds,
          operation: 'valid',
          arguments: input.proposal.arguments.map((argument: any) => argument.status === 'unbound'
            ? { nameDigest: argument.nameDigest, status: 'unbound' }
            : { nameDigest: argument.nameDigest, status: 'fresh', resolvedValueDigest: argument.valueDigest, sourceObservationId: argument.sourceObservationId }),
          evidenceRefs: input.proposal.evidenceNodeIds,
        };
      },
    },
    evidenceGraph: graph,
    sessionId: SESSION,
    surface: SURFACE,
    now: () => 100,
  });
  const snapshot = composeSnapshot({ width: 512, height: 384, dhash: 'a'.repeat(16), now: 100 });
  return { graph, ledger, runtime, snapshot };
}

test('dist EODA runtime: O/proposal/D/A lifecycle is verifiable and secret-safe', async () => {
  const { ledger, runtime, snapshot } = fixture();
  assert.ok(runtime.recordObservation(snapshot));
  assert.ok(runtime.propose(action()));
  assert.equal((await runtime.reconcile())?.recommendation, 'keep');
  assert.equal(await runtime.ensureCommitted(action()), true);
  runtime.settle({ outcome: 'progress', physicalDispatches: 1 }, 1);
  const value = ledger.snapshot();
  assert.equal(value.events.map((event: any) => event.kind).join(','), 'O,D,A');
  assert.equal(value.pending?.phase, 'receipted');
  assert.equal(verifyEodaSnapshot(value), true);
  assert.doesNotMatch(JSON.stringify(value), /SECRET-TARGET|SECRET-RATIONALE|SECRET-EFFECT|dist-eoda-session|dist-eoda-surface/);
});

test('dist EODA runtime: unknown receipts, assessor faults, and close fail closed', async () => {
  const unknown = fixture();
  assert.ok(unknown.runtime.recordObservation(unknown.snapshot));
  assert.ok(unknown.runtime.propose(action()));
  assert.equal(await unknown.runtime.ensureCommitted(action()), true);
  unknown.runtime.settle({ outcome: 'error' }, null);
  const unknownValue = unknown.ledger.snapshot();
  assert.equal(unknownValue.pending?.phase, 'unknown');
  assert.equal(unknownValue.events.find((event: any) => event.kind === 'A')?.receiptDigest, null);
  assert.equal(verifyEodaSnapshot(unknownValue), true);

  const fault = fixture({ assess: () => { throw new Error('SECRET-FAULT'); } });
  assert.ok(fault.runtime.recordObservation(fault.snapshot));
  assert.ok(fault.runtime.propose(action()));
  assert.equal(await fault.runtime.reconcile(), null);
  assert.equal(await fault.runtime.ensureCommitted(action()), false);
  assert.match(new EodaRuntimeRejection().message, /eoda:commit-rejected/);
});
