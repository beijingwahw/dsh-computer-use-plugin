import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeValidatedReplayTrace,
  planValidatedReplay,
  ValidatedReplayPlanner,
  type ValidatedReplayObservation,
  type ValidatedReplayStep,
} from '../src/autonomy/validatedReplay.ts';

const d = (hex: string): string => hex.repeat(64).slice(0, 64);
const read = (keyDigest: string, stateDigest: string | null): ValidatedReplayObservation => ({ keyDigest, stateDigest });
const step = (index: number, kind: 'model' | 'tool', keyDigest: string, before: string | null, after: string): ValidatedReplayStep => ({
  index,
  kind,
  actionDigest: d(String(index + 1)),
  modelReplyDigest: kind === 'model' ? d(String(index + 3)) : null,
  reads: [read(keyDigest, before)],
  writes: kind === 'model' ? [] : [{ keyDigest, beforeStateDigest: before, afterStateDigest: after, replayable: true, externalEffect: false }],
});

test('validated replay reuses model replies and replays cheap tools on a stable head', () => {
  const key = d('a');
  const base = d('b');
  const next = d('c');
  const trace = makeValidatedReplayTrace({ version: 1, branchDigest: d('d'), baseRevisionDigest: d('e'), steps: [
    step(0, 'model', key, base, next),
    step(1, 'tool', key, base, next),
    step(2, 'tool', key, next, d('4')),
  ] });
  const result = planValidatedReplay({ trace, head: { revisionDigest: d('f'), observations: [read(key, base)] } });
  assert.equal(result.status, 'replayable');
  assert.equal(result.reusedModelSteps, 1);
  assert.equal(result.replayedToolSteps, 2);
  assert.deepEqual(result.plan[0], { index: 0, kind: 'model-reuse', actionDigest: d('1'), modelReplyDigest: d('3'), writeCount: 0 });
  assert.deepEqual(result.plan.map(item => item.kind), ['model-reuse', 'tool-replay', 'tool-replay']);
  assert.equal(result.traceDigest, trace.digest);
  assert.equal(result.digest.length, 64);
});

test('validated replay rejects stale reads and external writes instead of merging them', () => {
  const key = d('a');
  const trace = makeValidatedReplayTrace({ version: 1, branchDigest: d('d'), baseRevisionDigest: d('e'), steps: [{
    index: 0,
    kind: 'tool',
    actionDigest: d('1'),
    modelReplyDigest: null,
    reads: [read(key, d('b'))],
    writes: [{ keyDigest: key, beforeStateDigest: d('b'), afterStateDigest: d('c'), replayable: true, externalEffect: true }],
  }] });
  const result = planValidatedReplay({ trace, head: { revisionDigest: d('f'), observations: [read(key, d('b'))] } });
  assert.equal(result.status, 'conflict');
  assert.deepEqual(result.conflictKeyDigests, [key]);
  assert.deepEqual(result.plan, []);
  const safe = makeValidatedReplayTrace({ version: 1, branchDigest: d('d'), baseRevisionDigest: d('e'), steps: [
    step(0, 'model', key, d('b'), d('c')), step(1, 'tool', d('5'), d('6'), d('7')),
  ] });
  for (const observations of [[read(key, d('b'))], [read(key, d('b')), read(d('5'), d('9'))]]) {
    const stale = planValidatedReplay({ trace: safe, head: { revisionDigest: d('f'), observations } });
    assert.equal(stale.status, 'conflict');
    assert.deepEqual(stale.plan, []);
    assert.equal(stale.reusedModelSteps, 0);
  }
});

test('validated replay is bounded and malformed traces fail closed', () => {
  const key = d('a');
  const trace = makeValidatedReplayTrace({ version: 1, branchDigest: d('d'), baseRevisionDigest: d('e'), steps: [step(0, 'tool', key, null, d('c'))] });
  const planner = new ValidatedReplayPlanner();
  const malformed = planner.plan({ trace: { ...trace, digest: d('0') }, head: { revisionDigest: d('f'), observations: [] } });
  assert.equal(malformed.status, 'invalid');
  const head = { revisionDigest: d('f'), observations: [read(key, null)] };
  assert.equal(planner.plan({ trace, head, maxSteps: 0 }).status, 'capacity');
  assert.equal(planValidatedReplay({ trace, head, maxSteps: 1 }).status, 'replayable');
  assert.equal(planValidatedReplay({ trace, head, maxSteps: NaN }).status, 'invalid');
  assert.equal(planValidatedReplay({ trace, head: { ...head, observations: [] } }).status, 'conflict');
  for (const steps of [
    Array<ValidatedReplayStep>(1),
    [{ ...step(0, 'model', key, d('1'), d('2')), reads: [] }],
    [{ ...step(0, 'model', key, d('1'), d('2')), writes: trace.steps[0].writes }],
    [{ ...step(0, 'tool', key, null, d('2')), reads: [], writes: [] }],
  ]) {
    const invalid = makeValidatedReplayTrace({ version: 1, branchDigest: d('d'), baseRevisionDigest: d('e'), steps });
    assert.equal(planValidatedReplay({ trace: invalid, head }).status, 'invalid');
  }
});

// Both agents see the same screen. Only the application knows its revision.
// Vary the other writer's target and position relative to the validated read.
for (const scenario of [
  'preserves disjoint edits', 'refuses changed model input',
  'loses the revision race', 'stops after a lost acknowledgement',
] as const) {
  test(`SQLite validated replay ${scenario}`, { skip: Number(process.versions.node.split('.')[0]) < 24 }, async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { createHash } = await import('node:crypto');
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { SpeculativeExecutionLedger, speculativeSnapshotDigest } = await import('../src/autonomy/speculativeExecution.ts');
    const { runAutonomousLoop } = await import('../src/autonomy/autoPilot.ts');
    const { GoalStateMachine } = await import('../src/autonomy/goalState.ts');
    const { composeSnapshot } = await import('../src/autonomy/worldSnapshot.ts');
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    const changedInput = scenario === 'refuses changed model input';
    const race = scenario === 'loses the revision race';
    const lost = scenario === 'stops after a lost acknowledgement';
    const snapshot = composeSnapshot({ width: 800, height: 600, dhash: 'aaaaaaaaaaaa0000', ocrText: 'Editor', now: 100 });
    const spec = { goal: 'Append normalized text', successCriteria: ['text:done'], maxSteps: 3 };
    const action = {
      kind: 'click' as const, rationale: 'Append', expectedEffect: 'Update document', utility: 1, riskTier: 'benign' as const,
      target: { label: 'Append', bbox: { x0: 2, y0: 2, x1: 42, y1: 22 }, center: { x: 22, y: 12 } },
    };
    const directory = mkdtempSync(join(tmpdir(), 'dsh-replay-'));
    const file = join(directory, 'doc.sqlite');
    const first = new DatabaseSync(file);
    const second = new DatabaseSync(file);
    try {
      first.exec(`CREATE TABLE doc (source TEXT, answer TEXT, comment TEXT, revision TEXT, writer TEXT);
        CREATE TABLE effects (writer TEXT);
        CREATE TRIGGER audit AFTER UPDATE ON doc BEGIN INSERT INTO effects VALUES (NEW.writer); END`);
      first.prepare('INSERT INTO doc VALUES (?, ?, ?, ?, ?)').run('alpha', '', '', sha('initial'), '');
      function agent(db: typeof first, field: 'answer' | 'source' | 'comment', peerWrite?: () => Promise<void>) {
        const get = () => db.prepare('SELECT * FROM doc').get() as Record<string, string>;
        const prompt = (source: string) => JSON.stringify(['normalize-v1', source]);
        const counts = { model: 0, reuse: 0, cas: 0 };
        const readReplayHead = () => {
          const live = get();
          return { revisionDigest: live.revision, observations: [
            read(sha('prompt'), sha(prompt(live.source))), read(sha(field), sha(live[field])),
          ] };
        };
        let reply = '';
        let traceDigest = '';
        const ledger = new SpeculativeExecutionLedger({
          atomicReplayBoundary: true,
          begin(input) {
            const fork = get();
            counts.model++;
            const id = field + '-' + counts.model;
            // Stand-in for a cached model call, with its entire input hashed.
            reply = fork.source.toUpperCase();
            const trace = makeValidatedReplayTrace({
              version: 1, branchDigest: sha(id), baseRevisionDigest: speculativeSnapshotDigest(input.snapshot),
              steps: [
                { index: 0, kind: 'model', actionDigest: sha('normalize'), modelReplyDigest: sha(reply),
                  reads: [read(sha('prompt'), sha(prompt(fork.source)))], writes: [] },
                { index: 1, kind: 'tool', actionDigest: sha('append-' + field), modelReplyDigest: null,
                  reads: [read(sha(field), sha(fork[field]))], writes: [{ keyDigest: sha(field),
                    beforeStateDigest: sha(fork[field]), afterStateDigest: sha(fork[field] + reply),
                    replayable: true, externalEffect: false }] },
              ],
            });
            traceDigest = trace.digest;
            // In the stale-input arm the second connection publishes only after
            // authorization, while the first branch is still waiting for ready.
            const ready = peerWrite && changedInput
              ? new Promise<void>(resolve => setImmediate(resolve)).then(peerWrite)
              : Promise.resolve();
            return { id, trace, ready: ready.then(() => ({ outcome: 'progress' as const })) };
          },
          async commit({ branchId, replayPlan, replayTraceDigest, expectedRevisionDigest }) {
            const [model, tool] = replayPlan ?? [];
            if (!expectedRevisionDigest || traceDigest !== replayTraceDigest || replayPlan?.length !== 2 ||
                model?.kind !== 'model-reuse' || model.actionDigest !== sha('normalize') || model.modelReplyDigest !== sha(reply) ||
                tool?.kind !== 'tool-replay' || tool.actionDigest !== sha('append-' + field)) return null;
            counts.reuse++;
            if (race) await peerWrite?.();
            counts.cas++;
            const write = db.prepare(`UPDATE doc SET ${field} = ${field} || ?, revision = ?, writer = ? WHERE revision = ?`);
            if (write.run(reply, sha(branchId), field, expectedRevisionDigest).changes !== 1) return null;
            if (field === 'answer' && lost) throw new Error('reply lost after SQL commit');
            return { outcome: 'progress' };
          },
        }, { liveCommitBoundary: true, now: () => 100 });
        return { ledger, readReplayHead, counts, get };
      }

      const peer = agent(second, changedInput ? 'source' : 'comment');
      const preparation = peer.ledger.prepare({ snapshot, spec, action });
      assert.ok(preparation);
      const publishPeer = async () => {
        await peer.ledger.commit({ preparation, snapshot, spec, action, readReplayHead: peer.readReplayHead });
      };
      const local = agent(first, 'answer', publishPeer);
      let decisions = 0;
      let fallback = 0;
      const receipts: import('../src/autonomy/runtime.types.ts').ExecOutcome[] = [];
      const result = await runAutonomousLoop({
        goal: new GoalStateMachine(spec, () => 100), now: () => 100, sleep: async () => {},
        perceive: async () => snapshot, preDispatchFrameHash: async () => snapshot.dhash,
        policy: { decide: async () => {
          const next = ++decisions === 1 || lost ? action : { ...action, kind: 'escalate' as const };
          return { action: next, candidates: [next], uncertain: false, degraded: false };
        } },
        speculativeExecution: local.ledger, validatedReplayHead: local.readReplayHead,
        tutorialSteps: {
          authorize: async () => {
            if (!race && !changedInput) await publishPeer();
            return { status: 'allow', source: 'fixture', instruction: 'append', stepId: 's1' };
          },
          acknowledge: (_authorization, receipt) => { receipts.push(receipt); },
        },
        execute: async () => {
          fallback++;
          // An ordinary retry would append again. Leave it visible to both observers.
          first.prepare("UPDATE doc SET answer = answer || upper(source), writer = 'fallback', revision = ?")
            .run(sha('fallback-' + fallback));
          return { outcome: 'progress' };
        },
      });

      assert.equal(peer.ledger.snapshot().committed, 1);
      assert.deepEqual(peer.counts, { model: 1, reuse: 1, cas: 1 });
      const attempted = changedInput ? 0 : 1;
      assert.deepEqual(local.counts, { model: 1, reuse: attempted, cas: attempted });
      const applied = !race && !changedInput;
      // An update trigger counts each committed effect, including identical writes.
      const observed = peer.get();
      const status = local.ledger.snapshot();
      assert.equal(status.uncertain, lost ? 1 : 0);
      assert.equal(status.replayed, applied && !lost ? 1 : 0);
      assert.equal(status.replayConflicts, applied ? 0 : 1);
      assert.equal(observed.source, changedInput ? 'alphaALPHA' : 'alpha');
      assert.equal(observed.comment, changedInput ? '' : 'ALPHA');
      assert.equal(observed.answer, applied ? 'ALPHA' : '');
      assert.deepEqual(second.prepare('SELECT writer FROM effects ORDER BY rowid').all().map(row => row.writer),
        [changedInput ? 'source' : 'comment', ...(applied ? ['answer'] : [])]);
      assert.equal(fallback, 0);
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0].outcome, lost ? 'error' : applied ? 'progress' : 'no_effect');
      if (!applied) {
        assert.equal(receipts[0].dispatchFreshness, 'stale');
        assert.equal(receipts[0].physicalDispatches, 0);
      }
      if (lost) {
        assert.equal(receipts[0].speculativeCommit, 'unknown');
        assert.equal(decisions, 1);
        assert.equal(result.phase, 'blocked');
      }
    } finally {
      first.close();
      second.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

