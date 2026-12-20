import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PilotStore } from '../src/autonomy/pilotStore.ts';
import { Config as ConfigSchema, type Config } from '../src/config.ts';
import { EvidenceGraph } from '../src/evidenceGraph.ts';
import { CommitContractLedger, GoalStateMachine } from '../src/autonomy/index.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';

const spec = { goal: 'Change preference', successCriteria: ['choice verified'] };

function history(t: TestContext, maxRuns?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-form-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'run.jsonl');
  const store = new PilotStore(file, { maxRuns });
  const token = store.begin(spec, 1);
  assert.ok(token);
  return { file, store, token };
}

test('pending workflow recovery blocks both resume paths across stale finishes, reload and compaction', async t => {
  const { file, store, token } = history(t, 2);
  const stale = new PilotStore(file);
  const nonce = store.reservePublication(token, 'workflow-recovery');
  assert.ok(nonce);
  const config = { autonomyEnabled: true, autonomyTracePath: file } as Config;
  let captures = 0;
  const deps = { capture: async () => { captures++; return Buffer.from([1]); } };
  const resume = createAutonomyResumeTool(config, deps);
  const refused = async () => {
    const direct = await runPilotLoop({
      toolName: 'autonomy_resume', config, store: stale, token, spec, deps, goalMachine: new GoalStateMachine(spec),
    });
    for (const response of [direct, await resume.execute({ token })]) {
      const result = JSON.parse(String(response));
      assert.equal(result.status, 'FAILED');
      assert.equal(result.state_anchor.workflow_recovery_commit, 'unknown');
      assert.equal(result.state_anchor.resume_token, undefined);
      assert.equal(result.state_anchor.speculative_commit, undefined);
    }
    assert.equal(captures, 0);
  };
  await refused();
  assert.ok(stale.finish(token, 'aborted', 'generic finish', 2));
  assert.equal(new PilotStore(file).load(token)?.pendingPublication, nonce);
  assert.ok(store.finish(token, 'blocked', 'lost receipt', 3, undefined, undefined, undefined, undefined,
    { workflowRecoveryCommit: 'unknown' }));
  assert.ok(stale.finish(token, 'aborted', 'late finish', 4, undefined, undefined, nonce));
  assert.ok(store.finish(store.begin(spec, 5), 'achieved', 'other', 6));
  assert.ok(store.begin(spec, 7));
  assert.equal(store.dump().compactions, 1);
  const reopened = new PilotStore(file);
  assert.equal(reopened.load(token)?.workflowRecoveryCommit, 'unknown');
  assert.equal(reopened.load(token)?.corruption, undefined);
  for (const kind of ['browser-form', 'speculative', 'application-choice', 'workflow-recovery'] as const) {
    assert.equal(reopened.reservePublication(token, kind), null);
  }
  await refused();
});

for (const mode of ['verified', 'unconfirmed', 'unavailable'] as const) {
  test(`workflow recovery reserves the run before keyboard input and settles only confirmed effects (${mode})`, async t => {
    const { file, store, token } = history(t);
    const config = (ConfigSchema as unknown as (input: Record<string, unknown>) => Config)({
      autonomyEnabled: true, autonomyTracePath: file, autonomyWorkflowStageRecovery: true,
      autonomyWorkflowStages: true, autonomyTaskStateLedger: true, autonomyEvidenceGraph: true,
      autonomyMaxSteps: 1, autonomyTimeBudgetSec: 30, autonomyAllowTiers: 'benign', autonomyVlmWhenUncertain: false,
      autonomyForbiddenKeywords: '', autonomyW1Exec: false, autonomyW1FrameGate: false,
      enableSelfModel: false, enableProphecy: false, enableEpistemicGate: false,
    });
    const surface = 'host:0';
    let clock = 1_000;
    const now = () => clock;
    const graph = new EvidenceGraph({ now });
    const proof = graph.addNode({ kind: 'fact', source: 'verifier', subject: 'ready', sessionId: token, surface,
      at: 999, expiresAt: 9_000 })!;
    let calls = 0, locked = false, pending: string | undefined;
    if (mode === 'unavailable') t.mock.method(store, 'reservePublication', () => null);
    const result = JSON.parse(await runPilotLoop({
      toolName: 'autonomous_run', config, store, token, spec, goalMachine: new GoalStateMachine({ ...spec, maxSteps: 1 }, now),
      initialTrajectory: [{ stepIndex: 0, action: { kind: 'inspect', rationale: 'read', expectedEffect: 'read',
        riskTier: 'benign', utility: 0.4, payload: { criterion: spec.successCriteria[0] } },
        outcome: 'progress', at: 998, snapshotDhash: null }],
      initialSemanticUpdates: [{ id: 'redo', source: 'host-user', goal: spec.goal, receivedAt: 999, text: 'redo', invalidate: [0] }],
      deps: {
        now, pilotId: token, evidenceGraph: graph, evidenceSurface: () => surface, sleep: async () => {},
        workflowStagePlan: { version: 1, terminalStageIds: ['prepare'], stages: [{
          id: 'prepare', kind: 'prepare', title: 'prepare', required: true, dependsOn: [], entryCriteria: [],
          exitCriteria: [0], requiredCheckpointIds: [], evidenceNodeIds: [proof.id], requiredEvidenceKinds: ['fact'],
          recoveryActions: [{ kind: 'hotkey', keys: ['escape'] }],
        }] },
        capture: async () => { clock++; return Buffer.from([1]); },
        imageSize: async () => ({ width: 512, height: 384 }), readWords: async () => [],
        dhashOf: async () => (calls ? 'b' : 'a').repeat(16), preDispatchFrameHash: async () => 'a'.repeat(16),
        pressHotkey: async (keys, guard) => {
          await guard?.(keys);
          const other = new PilotStore(file);
          pending = other.load(token)?.pendingPublicationKind;
          const claim = other.acquireResume(token);
          if (claim.ok) claim.lease.release();
          locked = !claim.ok && claim.reason === 'busy';
          calls++;
          clock++;
        },
        commitContracts: new CommitContractLedger({ now }),
        commitContractRegistry: { resolve: ({ action }) => ({
          version: 1, id: 'action', action, issuedAt: 900, expiresAt: 9_000, maxUses: 1, maxPhysicalDispatches: 1,
          expectedPreconditionRevision: 'a'.repeat(64), maxPreconditionAgeMs: 100, preconditions: [],
          postconditions: [{ id: 'changed', channel: 'gui', kind: 'changed', required: true }],
          readbackChannels: ['gui'], maxReadbackAgeMs: 100, evidenceRefs: [],
        }) },
        commitStateObserver: { observe: ({ phase, action: { sessionDigest } }) => ({
          sessionDigest, surface, observations: [{ channel: 'gui', surface, sessionDigest, observedAt: now(),
            available: phase === 'precondition' || mode === 'verified', revision: (phase === 'precondition' ? 'a' : 'b').repeat(64),
            stateDigest: 'c'.repeat(64), evidenceRefs: [] }],
        }) },
      },
    }));
    assert.equal(calls, mode === 'unavailable' ? 0 : 1, result.state_anchor.error);
    if (mode !== 'unavailable') {
      assert.equal(locked, true);
      assert.equal(pending, 'workflow-recovery');
    }
    const reopened = new PilotStore(file);
    const record = reopened.load(token);
    const unknown = mode === 'unconfirmed' ? 'unknown' : undefined;
    assert.equal(record?.workflowRecoveryCommit, unknown);
    assert.equal(record?.pendingPublicationKind, unknown ? 'workflow-recovery' : undefined);
    assert.equal(result.state_anchor.workflow_recovery_commit, unknown);
    assert.equal(result.state_anchor.resume_token, mode === 'verified' ? token : undefined);
    const after = reopened.acquireResume(token);
    assert.ok(after.ok);
    after.lease.release();
  });
}

test('browser reservation survives a process exit between the form effect and its receipt', t => {
  const { file, store, token } = history(t);
  const child = spawnSync(process.execPath, [
    '--import', new URL('./register.mjs', import.meta.url).href, '--input-type=module', '--eval', `
      import { appendFileSync } from 'node:fs';
      import { PilotStore } from ${JSON.stringify(new URL('../src/autonomy/pilotStore.ts', import.meta.url).href)};
      const [file, token] = process.argv.slice(1);
      const store = new PilotStore(file);
      if (!store.reservePublication(token, 'browser-form')) process.exit(1);
      appendFileSync(file + '.effect', 'changed');
      process.exit(73);
    `, file, token,
  ], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
  assert.ifError(child.error);
  assert.equal(child.status, 73, child.stderr);
  assert.equal(readFileSync(file + '.effect', 'utf8'), 'changed');
  const pending = new PilotStore(file).load(token);
  assert.equal(pending?.pendingPublicationKind, 'browser-form');
  assert.match(pending?.pendingPublication ?? '', /^[a-f0-9]{64}$/);
  assert.equal(pending?.corruption, undefined);
  // This process still has its original pre-reservation cache.
  assert.equal(store.reservePublication(token), null);
  assert.equal(store.load(token)?.pendingPublication, pending?.pendingPublication);
  assert.deepEqual(readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).type),
    ['begin', 'publication']);
});

test('only the matching nonce clears a pending browser form and a stale nonce cannot settle a later run', t => {
  const { file, store, token } = history(t, 2);
  const nonce = store.reservePublication(token, 'browser-form');
  assert.ok(nonce);
  assert.equal(store.reservePublication(token, 'browser-form'), null);
  assert.equal(store.finish(token, 'aborted', 'wrong nonce', 2, undefined, undefined, 'a'.repeat(64)), false);
  assert.equal(store.finish(token, 'aborted', 'no nonce', 3), true);
  assert.equal(store.finish(store.begin(spec, 4), 'achieved', 'other', 5), true);
  assert.ok(store.begin(spec, 6));
  assert.equal(store.dump().compactions, 1);
  const reopened = new PilotStore(file);
  assert.equal(reopened.load(token)?.pendingPublication, nonce);
  assert.equal(reopened.load(token)?.pendingPublicationKind, 'browser-form');
  assert.ok(reopened.finish(token, 'aborted', 'settled', 7, undefined, undefined, nonce));
  const settled = new PilotStore(file).load(token);
  assert.equal(settled?.pendingPublicationKind, undefined);
  assert.equal(settled?.pendingPublication, undefined);
  assert.equal(settled?.browserFormCommit, undefined);
  const next = reopened.reservePublication(token);
  assert.ok(next && next !== nonce);
  assert.equal(store.finish(token, 'aborted', 'late', 8, undefined, undefined, nonce), false);
  assert.equal(store.load(token)?.pendingPublication, next);
  const last = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1)!);
  assert.deepEqual(last, { type: 'publication', token, nonce: next });
  assert.ok(reopened.finish(token, 'achieved', 'verified', 9, undefined, undefined, next));
  assert.equal(new PilotStore(file).load(token)?.corruption, undefined);
});

test('a missing form acknowledgement blocks both publication kinds after stale finishes and compaction', t => {
  const { file, store, token } = history(t);
  const stale = new PilotStore(file, { maxRuns: 1 });
  const retry = new PilotStore(file);
  const nonce = store.reservePublication(token, 'browser-form');
  assert.ok(nonce);
  assert.ok(store.finish(token, 'blocked', 'lost reply', 2, undefined, undefined, nonce, 'unknown'));
  assert.equal(store.load(token)?.browserFormCommit, 'unknown');
  assert.equal(store.load(token)?.speculativeCommit, undefined);
  assert.equal(store.reservePublication(token), null);
  assert.ok(stale.finish(token, 'aborted', 'unrelated', 3));
  // Stale eviction candidates must be checked against the current disk history.
  assert.ok(stale.begin(spec, 4));
  assert.equal(stale.dump().compactions, 1);
  assert.equal(stale.load(token)?.browserFormCommit, 'unknown');
  assert.equal(retry.reservePublication(token, 'browser-form'), null);
  assert.equal(retry.load(token)?.browserFormCommit, 'unknown');
  const reopened = new PilotStore(file);
  const rec = reopened.load(token);
  assert.ok(rec);
  assert.equal(rec.browserFormCommit, 'unknown');
  assert.equal(rec.speculativeCommit, undefined);
  assert.equal(rec.pendingPublication, undefined);
  assert.equal(rec.pendingPublicationKind, undefined);
  assert.equal(rec.corruption, undefined);
  assert.equal(reopened.reservePublication(token, 'browser-form'), null);
  assert.ok(reopened.finish(token, 'blocked', 'second failure', 5, undefined, 'unknown'));
  assert.ok(reopened.finish(token, 'aborted', 'ordinary', 6));
  const both = new PilotStore(file).load(token);
  assert.equal(both?.browserFormCommit, 'unknown');
  assert.equal(both?.speculativeCommit, 'unknown');
});

test('malformed browser publication markers fail closed on input, event replay and snapshot reload', t => {
  const { file, store, token } = history(t);
  assert.equal(store.reservePublication(token, 'invalid' as never), null);
  assert.equal(store.finish(token, 'aborted', 'bad', 3, undefined, undefined, undefined, false as never), false);
  const original = readFileSync(file, 'utf8');
  const record = store.load(token);
  for (const fields of [
    { pendingPublicationKind: 'browser-form' },
    { pendingPublicationKind: 'invalid', pendingPublication: 'f'.repeat(64) },
    { pendingPublicationKind: null, pendingPublication: 'f'.repeat(64) },
    { browserFormCommit: false },
  ]) {
    writeFileSync(file, JSON.stringify({ type: 'snapshot', record: { ...record, ...fields } }) + '\n');
    const reopened = new PilotStore(file);
    assert.match(reopened.load(token)?.corruption ?? '', /reservation kind|browser form commit marker/);
    assert.equal(reopened.reservePublication(token, 'browser-form'), null);
  }
  for (const event of [
    { type: 'publication', token, kind: 'invalid', nonce: 'f'.repeat(64) },
    { type: 'publication', token, kind: 'browser-form', nonce: 'bad' },
    { type: 'finish', token, phase: 'blocked', status: 'aborted', browserFormCommit: 'success' },
  ]) {
    writeFileSync(file, original);
    appendFileSync(file, JSON.stringify(event) + '\n');
    const reopened = new PilotStore(file);
    assert.match(reopened.load(token)?.corruption ?? '', /reservation|browser form commit marker/);
    assert.equal(reopened.reservePublication(token), null);
  }
});

test('a duplicate begin or stale snapshot cannot erase a pending or unconfirmed form input', t => {
  const { file, store, token } = history(t);
  const before = store.load(token);
  const nonce = store.reservePublication(token, 'browser-form');
  assert.ok(nonce);
  const pending = readFileSync(file, 'utf8');
  assert.ok(store.finish(token, 'blocked', 'lost reply', 2, undefined, undefined, nonce, 'unknown'));
  const unknown = readFileSync(file, 'utf8');
  for (const prefix of [pending, unknown]) {
    for (const duplicate of [
      { type: 'snapshot', record: before },
      { type: 'begin', token, goal: spec, startedAt: 1 },
    ]) {
      writeFileSync(file, prefix + JSON.stringify(duplicate) + '\n');
      const reopened = new PilotStore(file);
      const rec = reopened.load(token);
      assert.match(rec?.corruption ?? '', /unresolved publication/);
      if (prefix === pending) assert.equal(rec?.pendingPublication, nonce);
      else assert.equal(rec?.browserFormCommit, 'unknown');
      assert.equal(reopened.reservePublication(token, 'browser-form'), null);
    }
  }
});

test('a single-use choice blocks a plain resume before and after finish, including after compaction', async t => {
  const { file, store, token } = history(t, 2);
  const stale = new PilotStore(file);
  const config = { autonomyEnabled: true, autonomyTracePath: file } as Config;
  let writes = 0, captures = 0;
  const plainResume = createAutonomyResumeTool(config, {
    capture: async () => { captures++; return Buffer.from([1]); },
    webBrowserChoice: { setChoice: async () => { writes++; throw new Error('replayed'); } },
  });
  const refused = async (pending: boolean) => {
    const result = JSON.parse(String(await plainResume.execute({ token })));
    assert.equal(result.status, 'FAILED');
    assert.match(result.state_anchor.error, /single-use/);
    assert.match(result.next_step, /read-only/);
    assert.equal(result.state_anchor.resume_token, undefined);
    assert.equal(result.state_anchor.browser_form_commit, pending ? 'unknown' : undefined);
    assert.equal(result.state_anchor.speculative_commit, undefined);
    assert.equal(captures + writes, 0);
  };
  const nonce = store.reservePublication(token, 'application-choice');
  assert.ok(nonce);
  assert.equal(store.load(token)?.applicationChoice, true);
  const pending = new PilotStore(file).load(token);
  assert.equal(pending?.pendingPublicationKind, 'application-choice');
  assert.equal(pending?.applicationChoice, true);
  await refused(true);
  // A verified effect can still fail the overall goal. No ambiguous-write
  // flag should be necessary to keep this token permanently non-resumable.
  assert.ok(store.finish(token, 'aborted', 'screen criterion not met', 2, undefined, undefined, nonce));
  assert.equal(stale.reservePublication(token, 'browser-form'), null);
  assert.equal(stale.load(token)?.applicationChoice, true);
  await refused(false);
  const older = store.begin(spec, 0);
  assert.ok(store.finish(older, 'achieved', 'other', 3));
  assert.ok(store.begin(spec, 4));
  assert.equal(store.dump().compactions, 1);
  const reopened = new PilotStore(file);
  const rec = reopened.load(token);
  assert.equal(rec?.applicationChoice, true);
  assert.equal(rec?.pendingPublicationKind, undefined);
  assert.equal(rec?.pendingPublication, undefined);
  assert.equal(rec?.browserFormCommit, undefined);
  assert.equal(rec?.corruption, undefined);
  for (const kind of ['speculative', 'browser-form', 'application-choice'] as const) {
    assert.equal(reopened.reservePublication(token, kind), null);
  }
  await refused(false);
});

test('choice snapshots reject conflicting markers and later records cannot replace a settled token', t => {
  const { file, store, token } = history(t);
  const before = store.load(token);
  const nonce = store.reservePublication(token, 'application-choice');
  assert.ok(nonce);
  const pending = store.load(token);
  assert.ok(store.finish(token, 'blocked', 'not confirmed', 2, undefined, undefined, nonce, 'unknown'));
  const settled = store.load(token);
  assert.equal(settled?.browserFormCommit, 'unknown');
  assert.equal(settled?.applicationChoice, true);
  for (const record of [
    { ...pending, applicationChoice: undefined }, { ...pending, pendingPublicationKind: 'browser-form' },
    { ...pending, pendingPublicationKind: undefined }, { ...settled, applicationChoice: false },
  ]) {
    writeFileSync(file, JSON.stringify({ type: 'snapshot', record }) + '\n');
    assert.match(new PilotStore(file).load(token)?.corruption ?? '', /application choice marker/);
  }
  // A settled marker alone must guard against replacing the original token.
  const snapshot = JSON.stringify({ type: 'snapshot', record: { ...settled, browserFormCommit: undefined } });
  for (const duplicate of [
    { type: 'begin', token, goal: spec, startedAt: 1 },
    { type: 'snapshot', record: before },
    { type: 'publication', token, nonce },
  ]) {
    writeFileSync(file, snapshot + '\n' + JSON.stringify(duplicate) + '\n');
    const rec = new PilotStore(file).load(token);
    assert.equal(rec?.applicationChoice, true);
    assert.match(rec?.corruption ?? '', /application choice|overlapping publication/);
  }
});
