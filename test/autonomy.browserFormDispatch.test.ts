import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BrowserFormRefused, composeSnapshot, createExecute, createWebBrowserDriver, GoalStateMachine, PilotStore,
  runAutonomousLoop, SpeculativeExecutionLedger, type PolicyAction, type RuntimeDeps, type WebBrowserChoiceResult,
} from '../src/autonomy/index.ts';
import type { Config } from '../src/config.ts';
import { system } from '../src/system.ts';
import { runPilotLoop } from '../src/tools/autonomousRun.ts';
import { createAutonomyResumeTool } from '../src/tools/autonomyResume.ts';

const spec = { goal: 'Choose a region', successCriteria: ['Region shown'], maxSteps: 3 };
const snapshot = composeSnapshot({ width: 800, height: 600, dhash: 'aaaaaaaaaaaa0000', ocrText: 'Region', now: 100 });
const target = { label: 'Region', bbox: { x0: 20, y0: 20, x1: 80, y1: 40 }, center: { x: 50, y: 30 } };
const action: PolicyAction = {
  kind: 'click', target, payload: { value: 'B' }, rationale: 'Choose a region',
  expectedEffect: 'Region set', riskTier: 'benign', utility: 1,
};
const now = () => 100;
const receipt = (): WebBrowserChoiceResult => ({
  name: 'region', type: 'select', value: 'B', validityValid: true, ariaInvalid: false,
});
const policy = { decide: async () => ({ action, candidates: [action], uncertain: false, degraded: false }) };
const fake = () => ({
  now, sleep: async () => {}, capture: async () => Buffer.from([1]), groundVlm: async () => [],
  imageSize: async () => ({ width: 800, height: 600 }), readWords: async () => [{ ...target, confidence: 1 }],
  dhashOf: async () => snapshot.dhash, preDispatchFrameHash: async () => snapshot.dhash,
});
const tutorial = {
  authorize: async () => ({ status: 'allow' as const, stepId: '1', source: 'host', instruction: 'Set region' }),
  acknowledge: async () => true,
};

test('policy object reuse after authorization cannot retarget an approved browser operation', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-authorized-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const approved = join(dir, 'approved.txt');
  const other = join(dir, 'other.txt');
  for (const path of [approved, other]) writeFileSync(path, 'one');
  for (const file of [true, false]) {
    const request = { ...action, target: { ...target }, payload: file ? { filePath: approved } : { value: 'B' } };
    const writes: unknown[] = [];
    let authorized = false;
    const deps: RuntimeDeps = {
      ...fake(), tutorialSteps: tutorial,
      preDispatchFrameHash: async () => {
        if (authorized) {
          request.target.label = 'Other';
          if (file) request.payload.filePath = other;
          else request.payload.value = 'C';
        }
        return snapshot.dhash;
      },
      webBrowserChoice: {
        setChoice: async input => { writes.push(input); throw new Error('lost'); },
        setFileInput: async input => { writes.push(input); throw new Error('lost'); },
      },
    };
    const result = await runAutonomousLoop({
      goal: new GoalStateMachine(spec, now), now, sleep: async () => {}, perceive: async () => snapshot,
      preDispatchFrameHash: deps.preDispatchFrameHash, execute: createExecute({ ...deps, spec }),
      policy: { decide: async () => ({ action: request, candidates: [request], uncertain: false, degraded: false }) },
      tutorialSteps: { ...tutorial, authorize: async input => {
        assert.equal(input.action.target?.label, 'Region');
        assert.equal(input.action.payload?.[file ? 'filePath' : 'value'], file ? approved : 'B');
        authorized = true;
        return tutorial.authorize();
      } },
    });
    assert.equal(result.browserFormCommit, 'unknown');
    assert.equal(request.target.label, 'Other');
    assert.equal(writes.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(writes[0])), file ?
      { label: 'Region', filePath: approved } : { label: 'Region', value: 'B' });
  }
});

test('a lost browser form receipt cannot issue a second choice or file change', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-form-fault-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'fixture.txt');
  writeFileSync(filePath, 'one');
  const fallback = t.mock.method(system, 'clickMouse', async () => {});
  for (const mode of ['timeout', 'throw', 'mismatch'] as const) {
    for (const file of [false, true]) {
      let calls = 0, effects = 0, stopped = 0, acknowledgments = 0;
      const late: (() => void)[] = [];
      const write = async (signal?: AbortSignal) => {
        calls++;
        if (mode === 'timeout') {
          signal?.addEventListener('abort', () => { stopped++; });
          await new Promise<void>(resolve => late.push(resolve));
        }
        effects++;
        if (mode === 'throw') throw new Error('private exception');
      };
      const deps: RuntimeDeps = {
        ...fake(), tutorialSteps: tutorial, webBrowserChoiceTimeoutMs: mode === 'timeout' ? 10 : 2000,
        webBrowserChoice: {
          setChoice: async (_, signal) => { await write(signal); return { ...receipt(), value: 'other' }; },
          setFileInput: async (_, signal) => {
            await write(signal);
            return { name: 'attachment', type: 'file', fileName: 'fixture.txt', size: 10,
              validityValid: true, ariaInvalid: false };
          },
        },
      };
      const request = file ? { ...action, payload: { filePath } } : action;
      const result = await runAutonomousLoop({
        goal: new GoalStateMachine(spec, now), now, sleep: async () => {}, perceive: async () => snapshot,
        preDispatchFrameHash: deps.preDispatchFrameHash, execute: createExecute({ ...deps, spec }),
        policy: { decide: async () => ({ action: request, candidates: [request], uncertain: false, degraded: false }) },
        tutorialSteps: { ...tutorial, acknowledge: async (_, response) => {
          acknowledgments++;
          assert.equal(response.browserFormCommit, 'unknown');
          Reflect.deleteProperty(response, 'browserFormCommit');
          return true;
        } },
      });
      assert.equal(result.phase, 'blocked');
      assert.equal(result.steps, 1);
      assert.equal(result.browserFormCommit, 'unknown');
      assert.equal(result.speculativeCommit, undefined);
      assert.equal(result.trajectory[0].physicalDispatches, undefined);
      assert.doesNotMatch(result.summary, /private exception|fixture\.txt/);
      assert.equal(stopped, Number(mode === 'timeout'));
      assert.equal(acknowledgments, 1);
      late.forEach(release => release());
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.equal((await createExecute({ ...deps, spec })(request)).browserFormCommit, 'unknown');
      assert.equal(calls, 1);
      assert.equal(effects, 1);
    }
  }
  assert.equal(fallback.mock.callCount(), 0);
});

test('a confirmed pre-write refusal is distinct from a lost form receipt', async () => {
  let calls = 0;
  const execute = createExecute({ ...fake(), spec, webBrowserChoice: {
    setChoice: async () => {
      if (++calls === 1) throw new BrowserFormRefused('wrong document');
      return receipt();
    },
  } });
  const before = await execute(action);
  assert.equal(before.outcome, 'no_effect');
  assert.equal(before.browserFormCommit, undefined);
  assert.equal((await execute(action)).outcome, 'progress');
  assert.equal(calls, 2);
});

test('ordinary browser form publication is durable and refuses explicit resume', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-form-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const trace = join(dir, 'runs.jsonl');
  const config = {
    autonomyEnabled: true, autonomySpeculativeExecution: true, autonomyTracePath: trace,
    autonomyMaxSteps: 3, autonomyTimeBudgetSec: 30, autonomyAllowTiers: 'benign',
    autonomyForbiddenKeywords: '', autonomyVlmWhenUncertain: false, autonomyW1Exec: false,
    autonomyW1FrameGate: false, enableSelfModel: false, enableProphecy: false, enableEpistemicGate: false,
  } as Config;
  t.mock.method(system, 'getScreenSize', async () => ({ width: 800, height: 600 }));
  const pixels = t.mock.method(system, 'clickMouse', async () => {});
  for (const failure of ['lost', 'finish', 'reserve', 'none'] as const) {
    const store = new PilotStore(trace);
    const token = store.begin(spec, 100);
    let writes = 0, branches = 0, reserved = false;
    const deps = {
      ...fake(), policy,
      webBrowserChoice: { setChoice: async () => {
        writes++;
        const disk = new PilotStore(trace);
        reserved = disk.load(token)?.pendingPublicationKind === 'browser-form' && !disk.acquireResume(token).ok;
        if (failure !== 'none') throw new Error('private application error');
        return receipt();
      } },
      speculativeExecution: new SpeculativeExecutionLedger({
        begin() { branches++; return null; }, commit: () => null,
      }, { liveCommitBoundary: true }),
    };
    if (failure === 'finish') t.mock.method(store, 'finish', () => false);
    if (failure === 'reserve') t.mock.method(store, 'reservePublication', () => null);
    const result = JSON.parse(await runPilotLoop({
      toolName: 'autonomous_run', config, deps, spec, store, token, goalMachine: new GoalStateMachine(spec, now),
    }));
    assert.equal(branches, 0);
    const current = new PilotStore(trace);
    const persisted = current.load(token);
    if (failure === 'reserve') {
      assert.equal(writes, 0);
      assert.equal(result.status, 'FAILED');
      continue;
    }
    assert.ok(reserved, JSON.stringify(result));
    if (failure === 'none') {
      assert.ok(writes > 0);
      assert.equal(persisted?.pendingPublication, undefined);
      assert.equal(persisted?.pendingPublicationKind, undefined);
      assert.equal(persisted?.browserFormCommit, undefined);
      continue;
    }
    assert.equal(writes, 1);
    assert.equal(result.state_anchor.browser_form_commit, 'unknown');
    assert.doesNotMatch(JSON.stringify(result), /private application error|resume_token|AUTO-/);
    if (failure === 'finish') assert.equal(persisted?.pendingPublicationKind, 'browser-form');
    else assert.equal(persisted?.browserFormCommit, 'unknown');
    const direct = JSON.parse(await runPilotLoop({
      toolName: 'autonomy_resume', config, deps, spec, store: current, token, goalMachine: new GoalStateMachine(spec, now),
    }));
    assert.equal(direct.state_anchor.browser_form_commit, 'unknown');
    const refused = JSON.parse(String(await createAutonomyResumeTool(config, deps).execute({ token })));
    assert.equal(refused.status, 'FAILED');
    assert.equal(refused.state_anchor.browser_form_commit, 'unknown');
    assert.equal(refused.state_anchor.resume_token, undefined);
    assert.equal(writes, 1);
  }
  assert.equal(pixels.mock.callCount(), 0);
});

test('specialized actions retain executor guards even with a custom speculative port', async () => {
  let preparations = 0;
  const ledger = new SpeculativeExecutionLedger({
    begin() { preparations++; return null; }, commit: () => null,
  }, { liveCommitBoundary: true });
  const custom = {
    liveCommitBoundary: true as const,
    prepare() { preparations++; return null; }, commit: () => null,
    discard() {}, snapshot: () => ledger.snapshot(),
  };
  for (const change of [
    { payload: { filePath: 'file' } }, { payload: { value: 'B' } }, { payload: { checked: false } },
    { payload: { grounding: 'native-control' } }, { payload: { grounding: 'browser-control' } },
    { payload: { grounding: 'two-views-uia' } }, { kind: 'hotkey' as const, payload: { keys: ['enter'] } },
    { kind: 'type' as const, payload: { text: 'sample' } },
  ]) {
    const request = { ...action, ...change };
    assert.equal(ledger.prepare({ action: request, snapshot, spec, now: 100 }), null);
    let ordinary = 0;
    await runAutonomousLoop({
      goal: new GoalStateMachine({ ...spec, maxSteps: 1 }, now), now, sleep: async () => {},
      perceive: async () => snapshot, preDispatchFrameHash: async () => snapshot.dhash,
      policy: { decide: async () => ({ action: request, candidates: [request], uncertain: false, degraded: false }) },
      speculativeExecution: custom,
      execute: async () => { ordinary++; return { outcome: 'no_effect' }; },
    });
    assert.equal(ordinary, 1);
    assert.equal(preparations, 0);
  }
});

// An injected CDP transport has no built-in request timeout or target
// ownership. Reproduce a stalled read on either side of the native command.
test('file dispatch distinguishes a delayed preflight, missing receipt and stalled cleanup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-file-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'fixture.txt');
  writeFileSync(filePath, 'one');
  for (const mode of ['preflight', 'aborted', 'closed', 'invalid-ack', 'wrong-source', 'cleanup'] as const) {
    let writes = 0, releases = 0, reads = 0;
    const stop = new AbortController();
    let continueRead!: () => void;
    const delayed = new Promise<void>(resolve => { continueRead = resolve; });
    let waiting!: () => void;
    const atRead = new Promise<void>(resolve => { waiting = resolve; });
    const driver = await createWebBrowserDriver({
      endpoint: 'http://127.0.0.1:9222', targetId: 'p', timeoutMs: 100,
      fetch: async () => new Response(JSON.stringify([{
        id: 'p', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/p',
      }])),
      connect: async () => ({
        close: async () => {},
        request: async (method, params) => {
          if (method === 'Runtime.evaluate') return { result: { objectId: 'binding' } };
          if (method === 'Runtime.callFunctionOn') {
            reads++;
            if (reads === 1) {
              waiting();
              await delayed;
              return { result: { objectId: 'node' } };
            }
            if (!params?.returnByValue) return { result: { objectId: 'selected' } };
            return { result: { value: { name: 'attachment', type: 'file', fileName: 'fixture.txt',
              size: 3, validityValid: true, ariaInvalid: false } } };
          }
          if (method === 'DOM.setFileInputFiles') {
            writes++;
            return mode === 'invalid-ack' ? { invalid: true } : {};
          }
          if (method === 'DOM.getFileInfo') return { path: mode === 'wrong-source' ? filePath + '.other' : filePath };
          if (method === 'Runtime.releaseObjectGroup') {
            releases++;
            if (mode === 'cleanup') await new Promise(() => {});
            return {};
          }
          throw new Error('Unexpected CDP operation');
        },
      }),
    });
    try {
      const request = { label: 'Attachment', filePath };
      const pending = driver.setFileInput(request, stop.signal);
      await atRead;
      await assert.rejects(driver.setChoice({ label: 'Region', value: 'B' }), /in progress/);
      if (mode === 'closed') await driver.close();
      if (mode === 'aborted') stop.abort();
      if (mode !== 'preflight') continueRead();
      if (mode === 'preflight' || mode === 'closed' || mode === 'aborted') {
        await assert.rejects(pending, BrowserFormRefused);
        continueRead();
        await new Promise<void>(resolve => setImmediate(resolve));
        assert.equal(writes, 0);
      } else {
        if (mode === 'cleanup') assert.equal((await pending).size, 3);
        else {
          await assert.rejects(pending, error => error instanceof Error && !(error instanceof BrowserFormRefused));
          await assert.rejects(driver.setFileInput(request), /unconfirmed/);
        }
        assert.equal(writes, 1);
      }
      assert.equal(releases, 1);
    } finally { await driver.close(); }
  }
});

test('an active browser form port cannot be issued concurrently by two executors', async () => {
  let writes = 0;
  let finish!: (result: WebBrowserChoiceResult) => void;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const port = { setChoice: () => {
    writes++;
    entered();
    return new Promise<WebBrowserChoiceResult>(resolve => { finish = resolve; });
  } };
  const deps = { ...fake(), spec, webBrowserChoice: port };
  const pending = createExecute(deps)(action);
  await ready;
  assert.equal((await createExecute(deps)(action)).browserFormCommit, 'unknown');
  finish(receipt());
  assert.equal((await pending).outcome, 'progress');
  assert.equal(writes, 1);
});

