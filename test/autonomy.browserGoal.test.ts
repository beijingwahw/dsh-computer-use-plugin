import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserGoal, parseBrowserGoal, isBrowserCriterion } from '../src/autonomy/browserGoal.ts';
import { createWebBrowserDriver, type WebBrowserTransport } from '../src/autonomy/webBrowser.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import { createExecute } from '../src/autonomy/runtime.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import type { Config } from '../src/config.ts';

const page = 'https://example.invalid/work?q=1';
const request = { label: 'Help', role: 'link' } as const;
const command = 'Click on the link "Help".';
const context = (goal: string, criterion: string) => ({
  spec: { goal, successCriteria: [criterion] }, snapshot: { width: 400, height: 250, popups: [] }, history: [],
} as unknown as PolicyContext);

function fixture() {
  const state = {
    url: page, loader: 'doc', node: 83, same: true, listeners: 1, outcome: 'observed',
    writes: 0, release: 0, close: 0, calls: [] as string[], kind: 'listener-link',
  };
  const transport: WebBrowserTransport = {
    async request(method, params = {}) {
      state.calls.push(method);
      switch (method) {
        case 'Page.getFrameTree': return { frameTree: { frame: { id: 'frame', url: state.url, loaderId: state.loader } } };
        case 'Page.createIsolatedWorld':
          assert.equal(params.frameId, 'frame');
          return { executionContextId: 80 };
        case 'Runtime.evaluate':
          assert.equal(params.contextId, 80);
          assert.equal(params.userGesture, false);
          return { result: { objectId: 'bound' } };
        case 'Runtime.callFunctionOn': {
          const code = String(params.functionDeclaration);
          assert.equal(params.userGesture, false);
          if (code.includes('this.proof')) return { result: { value: { x: .1, y: .2, w: .25, h: .16, kind: state.kind } } };
          if (code.includes('this.node')) return { result: { objectId: 'element' } };
          if (code.includes('this===f')) return { result: { value: state.same } };
          assert.ok(code.includes('this.commit('));
          assert.equal(params.objectId, 'bound');
          state.writes++;
          if (state.outcome === 'lost') throw new Error('transport closed');
          return { result: { value: state.outcome } };
        }
        case 'DOM.describeNode': return { node: { backendNodeId: state.node } };
        case 'DOM.resolveNode':
          assert.equal(params.backendNodeId, state.node);
          return { object: { objectId: 'main' } };
        case 'DOMDebugger.getEventListeners':
          assert.equal(params.objectId, 'main');
          assert.equal(params.depth, 1);
          return { listeners: Array.from({ length: state.listeners }, () =>
            ({ type: 'click', backendNodeId: state.node, handler: { objectId: 'cb' } })) };
        case 'Runtime.releaseObjectGroup':
          state.release++;
          return {};
        default: throw new Error('unexpected method ' + method);
      }
    },
    async close() { state.close++; },
  };
  const options = {
    endpoint: 'http://127.0.0.1:1111', targetId: 'private', expectedPageUrl: page,
    fetch: async () => Response.json([{ type: 'page', id: 'private', webSocketDebuggerUrl: 'ws://127.0.0.1:1111/devtools/page/private' }]),
    connect: async () => transport,
  };
  return { state, options };
}

test('browser grammar requires one literal with a single explicit role', () => {
  for (const text of [command, 'Click on the "Help" link.', '点击链接「Help」', '请点击“Help”链接。']) {
    assert.deepEqual(parseBrowserGoal(text), request);
  }
  assert.deepEqual(parseBrowserGoal('Click on the "Log in" button.'), { role: 'button', label: 'Log in' });
  for (const bad of ['Open Help','Click Help','click "Help"', 'click link Help','click link "Help" link',
    'click button "Help" link', 'Click link "Help" then click "Send"', '点击链接「」','点击链接「 Help」',
    'Click button "a\u200bb"', 'Click button "a\nb"', 'click link "' + 'x'.repeat(129) + '"']) {
    assert.equal(parseBrowserGoal(bad), null, bad);
  }
  assert.ok(isBrowserCriterion('CLICK WEB LINK: "Help"'));
  assert.equal(isBrowserCriterion('CLICK CONTROL LINK: "Help"'), false);
});

test('browser activation binds the origin, page, realm, exact node and handler', async t => {
  for (const failure of ['mismatch', 'navigation', 'node', 'handler', 'closed', 'release', 'guard']) {
    await t.test(failure, async () => {
      const { state, options } = fixture();
      const driver = await createWebBrowserDriver(options);
      const prepared = await driver.prepareClick(request);
      if (failure === 'mismatch') state.url += '#else';
      if (failure === 'navigation') state.loader = 'other';
      if (failure === 'node') state.node = 42;
      if (failure === 'handler') state.same = false;
      if (failure === 'closed') await driver.close();
      if (failure === 'release') await prepared.release();
      const outcome = await prepared.activate(() => {
        if (failure === 'guard') throw new Error('goal changed');
      }).catch(() => 'refused');
      assert.equal(outcome, 'refused');
      assert.equal(state.writes, 0);
      assert.equal(await prepared.activate(() => {}), 'refused');
      await prepared.release();
      await driver.close();
      assert.equal(state.close, 1);
    });
  }
});

test('a handler replaced during a slow host read invalidates the pending action', async () => {
  const {state,options} = fixture();
  const driver = await createWebBrowserDriver(options);
  const target = await driver.prepareClick(request);
  const result = await target.activate(() => assert.fail('must not cross the boundary'), async () => {
    state.same = false;
    return true;
  });
  assert.equal(result,'refused');
  assert.equal(state.writes,0);
  await target.release();
  await driver.close();
});

test('reject missing and ambiguous handlers, unexpected evidence and cross-port targets', async () => {
  for (const kind of ['missing', 'many', 'role', 'unbound', 'socket']) {
    const { state, options } = fixture();
    if (kind === 'socket') {
      options.fetch = async () => Response.json([{type:'page',id:'private',webSocketDebuggerUrl:'ws://127.0.0.1:1112/devtools/page/private'}]);
      await assert.rejects(createWebBrowserDriver(options));
      continue;
    }
    if (kind === 'unbound') options.expectedPageUrl = '';
    if (kind === 'missing') state.listeners = 0;
    if (kind === 'many') state.listeners = 2;
    if (kind === 'role') state.kind = 'button';
    const driver = await createWebBrowserDriver(options);
    await assert.rejects(driver.prepareClick(request));
    assert.equal(state.writes, 0);
    assert.equal(state.release, kind === 'unbound' ? 0 : 1);
    await driver.close();
  }
});

test('native button accepts zero direct handlers but rejects a new one before dispatch', async () => {
  const { state, options } = fixture();
  const driver = await createWebBrowserDriver(options);
  state.kind = 'button';
  state.listeners = 0;
  const first = await driver.prepareClick({ role: 'button', label: 'Next' });
  state.listeners = 1;
  assert.equal(await first.activate(() => assert.fail('changed handler')), 'refused');
  assert.equal(state.writes, 0);
  await first.release();
  state.listeners = 0;
  const second = await driver.prepareClick({ role: 'button', label: 'Next' });
  assert.equal(await second.activate(() => {}), 'observed');
  assert.equal(state.writes, 1);
  await second.release();
  await driver.close();
});

test('one use survives concurrency, malformed receipts and loss of the reply', async () => {
  for (const outcome of ['observed', 'refused', 'lost', 'fabricated']) {
    const { state, options } = fixture();
    state.outcome = outcome;
    const driver = await createWebBrowserDriver(options);
    const plan = await driver.prepareClick(request);
    let issued = 0;
    const [first, second] = await Promise.all([plan.activate(() => { issued++; }), plan.activate(() => { issued++; })]);
    assert.equal(first, outcome === 'lost' || outcome === 'fabricated' ? 'uncertain' : outcome);
    assert.equal(second, 'refused');
    assert.equal(issued, 1);
    assert.equal(state.writes, 1);
    await Promise.all([plan.release(), plan.release()]);
    assert.equal(state.release, 1);
    await driver.close();
  }
});

test('web plan and runtime retain approval, exact semantics and private event receipts', async () => {
  const { state, options } = fixture();
  const driver = await createWebBrowserDriver(options);
  const plan = await driver.prepareClick(request);
  const session = createBrowserGoal(command, request, plan, performance.now() + 20_000);
  const ctx = context(command, session.criterion);
  const { action } = await session.decide(ctx);
  assert.equal(action.riskTier, 'sensitive');
  assert.equal((await session.decide(ctx)).action.kind, 'escalate');
  assert.equal(JSON.stringify(action).includes(page), false);
  const execute = createExecute({ browserGoal: session, spec: ctx.spec });
  await execute({ ...action, riskTier: 'benign' });
  assert.equal(state.writes, 0);
  assert.equal(session.proves(session.criterion), false);
  const answer = await execute(action);
  assert.equal(answer.outcome, 'progress', String(answer.note));
  assert.equal(answer.physicalDispatches, 0);
  assert.equal(session.proves(session.criterion), true);
  assert.equal(session.report().downstream_verified, false);
  assert.equal((await execute(action)).outcome, 'no_effect');
  assert.equal(state.writes, 1);
  assert.equal((await createExecute({spec:ctx.spec})(action)).outcome, 'no_effect');
  await plan.release();
  await driver.close();
});

test('browser tool preview has no dispatch and serialized criteria cannot replay it', async () => {
  const { state, options } = fixture();
  const tool = createAutonomousRunTool({ autonomyEnabled: true, autonomyTimeBudgetSec: 30 } as Config,
    { webBrowserDriver: options }) as unknown as { execute(args: Record<string, unknown>): Promise<string> };
  const preview = JSON.parse(await tool.execute({goal:command,browser_goal:'preview'}));
  assert.equal(preview.state_anchor.evidence, 'listener-link');
  assert.equal(state.close, 1);
  const calls = state.calls.length;
  for (const arg of [{native_goal:'execute',browser_goal:'execute'}, {windowId:'win32:2',browser_goal:'execute'},
      {browser_goal:'execute',success_criteria:['done']}, {success_criteria:['CLICK WEB LINK: "Help"']}]) {
    assert.equal(JSON.parse(await tool.execute({goal:command,...arg})).status,'FAILED');
  }
  assert.equal(state.calls.length, calls);
  assert.equal(state.writes, 0);
});

const navigationGoal = 'Switch between the tabs to find and click on the link "Help".';
const search = { ...request, route: { kind: 'tabs' } } as const;

test('browser navigation grammar confines a search and an optional visible outcome', () => {
  assert.deepEqual(parseBrowserGoal(navigationGoal), search);
  assert.deepEqual(parseBrowserGoal('切换标签页，找到并点击「Help」链接。'), search);
  const accordion = { ...request, route: { kind: 'sections' } };
  assert.deepEqual(parseBrowserGoal('请展开折叠区，找到并点击「Help」链接。'), accordion);
  assert.deepEqual(parseBrowserGoal('Expand the sections below, to find and click on the link "Help".'), accordion);
  const expected = { role: 'button', label: 'Save', route: { kind: 'tabs', within: 'Account' }, expectedStatus: 'Saved' };
  assert.deepEqual(parseBrowserGoal('在「Account」标签页中点击「Save」按钮，然后确认状态「Saved」'), expected);
  assert.deepEqual(parseBrowserGoal('In the tab "Account", click button "Save", then verify status "Saved".'), expected);
  assert.deepEqual(parseBrowserGoal('In section "News", click link "Help"'),
    { ...request, route: { kind: 'sections', within: 'News' } });
  assert.deepEqual(parseBrowserGoal('点击「保存」按钮，然后确认状态「已保存」'),
    { role: 'button', label: '保存', expectedStatus: '已保存' });
  for (const value of ['Switch between the tabs and click "Help".', 'In the tab "", click link "Help"',
    'In the tab "News", click link "Help", then click button "Next"', 'Click button "Save", then verify status ""',
    'Click button "Save", then verify status " Saved"', 'Click button "Save" then verify status "x" then verify status "y"',
    '在「一」或「二」标签页中点击「好」按钮', '展开折叠区，点击「好」链接', 'In the tab "a\u200cb", click button "OK"',
    'Click button "OK" then verify status "s\nu"']) assert.equal(parseBrowserGoal(value), null, value);
});

test('exploration requires host opt-in before opening a socket', async () => {
  const { state, options } = fixture();
  for (const mode of ['preview', 'execute']) {
    const tool = createAutonomousRunTool({ autonomyEnabled: true, autonomyTimeBudgetSec: 30 } as Config,
      { webBrowserDriver: options }) as unknown as { execute(args: Record<string, unknown>): Promise<string> };
    assert.equal(JSON.parse(await tool.execute({goal:navigationGoal,browser_goal:mode})).status, 'FAILED');
  }
  assert.equal(state.calls.length, 0);
});

function sequence(name = 'Account', index = 1) {
  const calls: string[] = [];
  const target = {
    proof: { kind: 'listener-link' as const, x:.1, y:.1, w:.2, h:.1 },
    async capture() { return Buffer.alloc(1); },
    async activate(before: () => void) { before(); calls.push('target'); return 'observed' as const; },
    async release() {},
  };
  const panel = {
    ...target,
    proof: { ...target.proof, kind: 'tab' as const, navigation: { name, index, count: 2 } },
    async activate(before: () => void) { before(); calls.push('panel'); return 'observed' as const; },
    async followUp() { calls.push('checked'); return { confirmed: true, next: target }; },
  };
  return { calls, target, panel };
}

test('a confirmed switch is progress only, with a new policy decision and stale step rejection', async () => {
  const { calls, panel } = sequence('Help'); // deliberately same label as final target
  const session = createBrowserGoal(navigationGoal, search, panel, performance.now()+3000);
  const ctx = context(navigationGoal, session.criterion);
  const execute = createExecute({ browserGoal: session, spec: ctx.spec });
  const first = await session.decide(ctx);
  assert.equal(first.action.riskTier, 'sensitive');
  assert.equal((await execute(first.action)).outcome, 'progress');
  assert.deepEqual(calls, ['panel', 'checked']);
  assert.equal(session.proves(session.criterion), false);
  assert.equal(session.report().event, 'not_sent');
  assert.deepEqual(session.report().navigation, [{index:1,event:'observed',verified:true}]);
  const second = await session.decide({...ctx, history:[{}] as PolicyContext['history']});
  assert.equal((await execute(first.action)).outcome,'no_effect');
  assert.equal((await execute(second.action)).outcome,'progress');
  assert.deepEqual(calls, ['panel','checked','target']);
  assert.equal(session.proves(session.criterion), true);
  assert.equal(session.proves('CLICK WEB LINK: "other"'), false);
  assert.equal((await execute(second.action)).outcome,'no_effect');
});

test('no continuation after an unverified switch, lost reply, changed goal or unexpected panel', async () => {
  for (const mode of ['missing', 'lost', 'timeout', 'different', 'danger', 'not-authorized', 'loop', 'wrong-panel']) {
    const { panel, calls } = sequence(mode === 'danger' ? 'Delete' : 'Account');
    const plan = {
      ...panel,
      async followUp() {
        if (mode === 'timeout') throw Error('lost observation');
        return {confirmed: mode !== 'missing', next: panel};
      },
    };
    const query = mode === 'not-authorized' ? request :
      mode === 'wrong-panel' ? { ...search, route: { ...search.route, within: 'Other' } } : search;
    const session = createBrowserGoal(navigationGoal, query,
      mode === 'lost' ? { ...plan, async activate(before) { before(); return 'uncertain'; } } : plan,
      performance.now()+3000);
    const ctx = context(mode === 'different' ? 'other' : navigationGoal, session.criterion);
    const { action } = await session.decide(ctx);
    if (['different', 'danger', 'not-authorized', 'wrong-panel'].includes(mode)) {
      assert.equal(action.kind,'escalate');
      assert.equal(await session.activate(()=>{}),'refused');
      assert.deepEqual(calls,[]);
    } else {
      assert.equal(await session.activate(()=>{}), mode === 'lost' ? 'uncertain' : mode === 'loop' ? 'advanced' : 'incomplete');
      assert.equal((await session.decide({...ctx,history:[{}] as PolicyContext['history']})).action.kind,'escalate');
      assert.equal(await session.activate(()=>{}),'refused');
    }
    assert.equal(session.proves(session.criterion),false);
    assert.equal(session.report().event,'not_sent');
  }
});

test('an observed click alone cannot prove a visible-status requirement', async () => {
  for (const confirmed of [true, false]) {
    const { target, calls } = sequence();
    const session = createBrowserGoal(command, {...request, expectedStatus:'Done'},
      {...target, async followUp() { return { confirmed }; }}, performance.now()+3000);
    await session.decide(context(command, session.criterion));
    assert.equal(await session.activate(()=>{}),confirmed ? 'observed' : 'incomplete');
    assert.equal(session.report().event,'observed');
    assert.equal(session.report().status_verified,confirmed);
    assert.equal(session.proves(session.criterion),confirmed);
    assert.equal(session.report().downstream_verified,false);
    assert.deepEqual(calls,['target']);
  }
});
