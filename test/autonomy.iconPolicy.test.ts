import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { getSharp } from '../src/_legacyDeps.ts';
import { buildAutonomyStack, type RuntimeDeps } from '../src/autonomy/index.ts';
import type { Config } from '../src/config.ts';
import type { PolicyContext } from '../src/autonomy/policyEngine.ts';
import type { UiaPerceptionResult } from '../src/autonomy/uiaPerception.ts';

const icon = 'CLICK ICON: magnifying glass';
const control = {
  source: 'uia', label: 'Search', confidence: 0.98, role: 'button',
  bbox: { x0: 274, x1: 334, y0: 140, y1: 172 },
};
const windowRect = { x0: 100, y0: 50, x1: 500, y1: 250 };
const tree = (): UiaPerceptionResult => ({ elements: [structuredClone(control)], windowRect: { ...windowRect } });

async function harness(t: TestContext, over: Partial<Config> = {}, visibleIcon = false) {
  const sharp = await getSharp();
  const png = (background: string) => sharp({ create: { width: 600, height: 300, channels: 3, background } }).png().toBuffer();
  const white = visibleIcon ? await sharp(Buffer.from(
    '<svg width="600" height="300"><rect width="600" height="300" fill="white"/>' +
    '<rect x="292" y="140" width="8" height="20" fill="black"/></svg>')).png().toBuffer() :
    await png('white');
  const black = await png('black');
  const state = {
    first: tree(), second: tree(), reads: 0, captures: 0, queries: 0,
    id: 'win32:1', changeAt: 0, response: ['[500,500]', '[382,619]'],
    mutate: () => {}, shapes: [] as number[][],
  };
  const deps: RuntimeDeps = {
    capture: async () => ++state.captures === state.changeAt ? black : white,
    targetWindowId: state.id, activeTargetWindowId: () => state.id,
    beforePerceive: async () => {}, uiaElements: async () => ++state.reads === 1 ? state.first : state.second,
    readWords: async () => [], groundVlm: async () => [], popupNotes: async () => [],
  };
  t.mock.method(globalThis, 'fetch', async (_: string, req: RequestInit) => {
    const content = JSON.parse(req.body as string).messages[0].content;
    const pixels = Buffer.from(content[0].image_url.url.split(',')[1], 'base64');
    const { width, height } = await sharp(pixels).metadata();
    state.shapes.push([width, height]);
    state.mutate();
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content: state.response[state.queries++] } }] });
  });
  const stack = buildAutonomyStack({
    autonomyEnabled: true, autonomyAllowTiers: 'benign', autonomyUiaPerception: true,
    autonomyVlmWhenUncertain: false, autonomyW1Exec: false, autonomyW1FrameGate: false,
    enableEpistemicGate: false, enableSelfModel: false, enableProphecy: false,
    localVisionApi: 'http://127.0.0.1:18941/v1/chat/completions', visionApiTimeoutMs: 5000,
    ...over,
  } as Config, deps);
  const context = async (criterion = icon): Promise<PolicyContext> => ({
    snapshot: await stack.perceive(),
    spec: { goal: criterion, successCriteria: [criterion] },
    goal: {
      phase: 'acting', stepIndex: 0, criteriaStatus: [{ criterion, status: 'unverified' }],
      startedAt: 1, lastUpdateAt: 1, blockers: [],
    },
    history: [],
  });
  return { stack, state, context };
}

test('explicit icon criterion only sends window pixels and selects the verified UIA center', async t => {
  const { stack, state, context } = await harness(t);
  const ctx = await context();
  const { action } = await stack.policy.decide(ctx);
  assert.equal(action.kind, 'click');
  assert.deepEqual(action.target, { label: 'Search', center: { x: 304, y: 156 }, bbox: control.bbox });
  assert.deepEqual(action.payload, { criterion: icon, grounding: 'two-views-uia', nativeRole: 'button' });
  assert.equal(action.riskTier, 'benign');
  assert.deepEqual(state.shapes, [[400, 200], [221, 111]]);
  assert.equal(state.reads, 2);
  assert.equal(state.captures, 3);
  ctx.history.push({ action, outcome: 'no_effect' });
  assert.equal((await stack.policy.decide(ctx)).action.payload?.reason, 'icon-no-progress');
  assert.equal(state.queries, 2);
});

for (const [label, criterion, tier] of [
  ['Delete', 'CLICK 图标：垃圾桶', 'destructive'], ['Search', 'CLICK ICON: download', 'sensitive'],
]) {
  test('native control and instruction both enter existing approval rules ' + tier, async t => {
    const { stack, state, context } = await harness(t);
    state.first.elements[0].label = state.second.elements[0].label = label;
    const { action } = await stack.policy.decide(await context(criterion));
    assert.equal(action.riskTier, tier);
    assert.ok(stack.constitution);
    const v = stack.constitution.check(action, { stepsTaken: 0, consecutiveNoEffect: 0 });
    assert.ok(v.requiresApproval || !v.allowed);
  });
}

test('no guessing on missing endpoint, empty target, missing tree or ordinary quoted click', async t => {
  const { stack, state, context } = await harness(t, { localVisionApi: '' });
  for (const criterion of ['CLICK ICON: Search', 'CLICK ICON:']) {
    assert.equal((await stack.policy.decide(await context(criterion))).action.payload?.reason, 'icon-unconfigured');
  }
  const { action } = await stack.policy.decide(await context('CLICK "Search"'));
  assert.equal(action.kind, 'click');
  assert.equal(action.payload?.grounding, undefined);
  assert.equal(state.queries, 0);
});

type State = Awaited<ReturnType<typeof harness>>['state'];
const cases: Array<[string, (s: State) => void, string]> = [
  ['no window rectangle', s => { s.first.windowRect = null; }, 'icon-no-window'],
  ['window pixels changed before inference', s => { s.changeAt = 2; }, 'icon-stale'],
  ['landing changed during inference', s => { s.changeAt = 3; }, 'icon-stale'],
  ['ambiguous controls', s => { s.first.elements.push(control); }, 'icon-ambiguous'],
  ['unnamed control', s => { s.first.elements[0].label = ''; }, 'icon-ambiguous'],
  ['text only', s => { s.first.elements[0].role = 'text'; }, 'icon-ambiguous'],
  ['OCR only', s => { s.first.elements[0].source = 'ocr'; }, 'icon-ambiguous'],
  ['renamed target', s => { s.second.elements[0].label = 'Delete'; }, 'icon-control-changed'],
  ['resized window', s => { s.second.windowRect!.x1--; }, 'icon-control-changed'],
  ['role changed', s => { s.second.elements[0].role = 'tab'; }, 'icon-control-changed'],
  ['disabled during inference', s => { s.second.elements = []; }, 'icon-control-changed'],
  ['target identity changed', s => { s.mutate = () => { s.id = 'win32:2'; }; }, 'icon-stale'],
  ['crop disagrees', s => { s.response[1] = '[0,0]'; }, 'icon-disagreement'],
  ['model declines', s => { s.response[0] = '[-1,-1]'; }, 'icon-refused'],
];
for (const [name, alter, reason] of cases) {
  test('icon abstention when ' + name, async t => {
    const { stack, state, context } = await harness(t);
    alter(state);
    const { action } = await stack.policy.decide(await context());
    assert.equal(action.kind, 'escalate');
    assert.equal(action.payload?.reason, reason);
    assert.equal(action.target, undefined);
  });
}

test('no image requests for obsolete observation, exhausted budget or other ordered action', async t => {
  const { stack, state, context } = await harness(t);
  const obsolete = await context();
  const current = await context();
  assert.equal((await stack.policy.decide(obsolete)).action.payload?.reason, 'icon-no-window');
  current.budgetRemaining = { steps: 2, ms: 200 };
  assert.equal((await stack.policy.decide(current)).action.payload?.reason, 'icon-budget');
  current.goal.criteriaStatus.unshift({ criterion: 'HOTKEY ctrl+f', status: 'unverified' });
  assert.equal((await stack.policy.decide(current)).action.kind, 'hotkey');
  assert.equal(state.queries, 0);
});

test('quoted native names bind visually selected controls, including punctuation and Chinese quotes', async t => {
  const { stack, context, state } = await harness(t);
  for (const [description, hit] of [
    ['the "Search" button', true], ['the "ＳＥＡＲＣＨ" button', true],
    ['工具栏的「Search」按钮', true], ['the "Search options" button', false],
    ['the "Refresh" button', false], ['the "Search" or "Refresh" button', false],
    ['the "Search button', false], ['工具栏的「」按钮', false],
  ] as const) {
    state.queries = 0;
    const { action } = await stack.policy.decide(await context('CLICK ICON: ' + description));
    assert.equal(action.kind, hit ? 'click' : 'escalate', description);
    assert.equal(state.queries, hit ? 2 : 0);
    if (!hit) assert.equal(action.payload?.reason, 'icon-label-mismatch');
  }
});

test('visual proposals cannot overrule a named native control elsewhere or choose between duplicates', async t => {
  const { stack, context, state } = await harness(t);
  const other = { ...control, label: 'Help', bbox: { x0: 140, x1: 180, y0: 90, y1: 120 } };
  state.first.elements.push(other);
  let result = await stack.policy.decide(await context('CLICK ICON: "Help"'));
  assert.equal(result.action.payload?.reason, 'icon-label-mismatch');
  assert.equal(state.queries, 2);
  state.second.elements.push({ ...other, label: 'Search' });
  result = await stack.policy.decide(await context('CLICK ICON: "Search"'));
  assert.equal(result.action.payload?.reason, 'icon-label-mismatch');
  assert.equal(state.queries, 2);
});

test('an exact spelling takes priority over a second control differing only in case', async t => {
  const { stack, context, state } = await harness(t);
  const second = { ...control, label: 'SEARCH', bbox: { x0: 140, x1: 180, y0: 90, y1: 120 } };
  state.first.elements.push(second);
  state.second.elements.push(second);
  const selected = await stack.policy.decide(await context('CLICK ICON: "Search"'));
  assert.equal(selected.action.target?.label, 'Search');
  const conflict = await stack.policy.decide(await context('CLICK ICON: "search"'));
  assert.equal(conflict.action.payload?.reason, 'icon-label-mismatch');
  assert.equal(state.queries, 2);
});

for (const spelling of ['Search', 'SEARCH']) {
  test('second tree invalidates the original binding when another ' + spelling + ' appears', async t => {
    const { stack, context, state } = await harness(t);
    state.second.elements.push({ ...control, label: spelling, bbox: { x0: 140, x1: 180, y0: 90, y1: 120 } });
    const { action } = await stack.policy.decide(await context('CLICK ICON: "' + spelling + '"'));
    assert.equal(state.queries, 2);
    assert.equal(action.kind, 'escalate');
    assert.equal(action.payload?.reason, 'icon-control-changed');
  });
}

test('even an exact quoted name cannot opt itself into context recovery', async t => {
  const { stack, context, state } = await harness(t);
  state.response = ['[500,500]', '[0,0]', '[556,445]'];
  const { action } = await stack.policy.decide(await context('CLICK ICON: "Search"'));
  assert.equal(state.queries, 2);
  assert.equal(action.kind, 'escalate');
  assert.equal(action.payload?.reason, 'icon-disagreement');
});

test('only exact quoted native evidence permits a third view, still subject to fresh UIA', async t => {
  for (const [criterion, change, expect, queries] of [
    ['CLICK ICON: "Search"', false, 'click', 3],
    ['CLICK ICON: "Search"', true, 'escalate', 3],
    ['CLICK ICON: "search"', false, 'escalate', 2],
    [icon, false, 'escalate', 2],
  ] as const) {
    await t.test(criterion + (change ? ' changed' : ''), async sub => {
      const { stack, context, state } = await harness(sub, { autonomyIconContextCheck: true });
      state.response = ['[500,500]', '[0,0]', '[556,445]'];
      if (change) state.second.elements[0].label = 'Other';
      const { action } = await stack.policy.decide(await context(criterion));
      assert.equal(action.kind, expect);
      assert.equal(state.queries, queries);
      if (expect === 'click') {
        assert.equal(action.payload?.grounding, 'two-views-uia');
        assert.equal(action.payload?.verification, 'context-agreement');
        assert.deepEqual(action.target?.center, { x: 304, y: 156 });
        assert.deepEqual(state.shapes, [[400, 200], [221, 111], [450, 225]]);
      } else {
        assert.equal(action.payload?.reason, change ? 'icon-control-changed' : 'icon-disagreement');
      }
    });
  }
});

test('focus recovery requires exact native evidence and keeps all post-model checks', async t=>{
  for(const mode of ['focus','both','wrong-case','unnamed','control-changed','stale','pixel-veto','off']) {
    await t.test(mode,async sub=>{
      const {stack,context,state}=await harness(sub,{
        autonomyIconFocusCheck:mode!=='off',autonomyIconContextCheck:mode==='both',
        autonomyIconActionabilityCheck:mode==='pixel-veto',
      },true);
      state.response=['[500,500]','[0,0]',...(mode==='both'?['[556,445]']:[]),'[500,500]','NO'];
      if(mode==='control-changed')state.second.elements[0].label='Different';
      if(mode==='stale')state.changeAt=3;
      const criterion=mode==='wrong-case'?'CLICK ICON: "search"':mode==='unnamed'?icon:'CLICK ICON: "Search"';
      const {action}=await stack.policy.decide(await context(criterion));
      if(['off','wrong-case','unnamed'].includes(mode)){
        assert.equal(state.queries,2);
        assert.equal(action.payload?.reason,'icon-disagreement');
      }else if(mode==='control-changed'||mode==='stale'||mode==='pixel-veto'){
        assert.equal(action.kind,'escalate');
        assert.equal(action.payload?.reason,mode==='stale'?'icon-stale':
          mode==='control-changed'?'icon-control-changed':'icon-negative-review');
      }else{
        assert.equal(action.kind,'click');
        assert.equal(state.reads,2);
        assert.deepEqual(action.target?.center,{x:304,y:156});
        assert.equal(action.payload?.verification,mode==='both'?'consensus-agreement':'focus-agreement');
        assert.deepEqual(state.shapes,[[400,200],[221,111],...(mode==='both'?[[450,225]]:[]),[400,200]]);
      }
    });
  }
});

test('pixel-only host guard keeps both native checks without a third call', async t => {
  for (const bright of [true, false]) {
    await t.test(String(bright), async sub => {
      const {stack, context, state} = await harness(sub, {autonomyIconPixelCheck:true}, bright);
      const {action} = await stack.policy.decide(await context());
      assert.equal(state.queries,2);
      if (bright) {
        assert.equal(action.kind,'click');
        assert.equal(action.payload?.pixelChecked,true);
        assert.equal(action.payload?.actionabilityChecked,undefined);
        assert.equal(state.reads,2);
      } else assert.equal(action.payload?.reason,'icon-weak-contrast');
    });
  }
});

test('host-reviewed icons require affirmative review, the same control and no disabled overlay', async t => {
  for (const mode of ['allow', 'review-no', 'disabled-at-start', 'disabled-after', 'stale']) {
    await t.test(mode, async sub => {
      const { stack, context, state } = await harness(sub, { autonomyIconActionabilityCheck: true }, true);
      state.response.push(mode === 'review-no' ? 'NO' : 'YES');
      const obstacle = { ...control, label:'Disabled overlay', bbox:{...control.bbox} };
      if (mode === 'disabled-at-start') state.first.disabledControls = [obstacle];
      if (mode === 'disabled-after') state.second.disabledControls = [obstacle];
      if (mode === 'stale') state.changeAt = 3;
      const {action} = await stack.policy.decide(await context());
      assert.equal(state.queries, 3);
      assert.deepEqual(state.shapes, [[400,200],[221,111],[400,200]]);
      if (mode === 'allow') {
        assert.equal(action.kind, 'click');
        assert.deepEqual(action.target?.center,{x:304,y:156});
        assert.equal(action.payload?.actionabilityChecked,true);
      } else {
        assert.equal(action.kind,'escalate');
        assert.equal(action.payload?.reason, mode === 'review-no' ? 'icon-negative-review' :
          mode === 'disabled-at-start' ? 'icon-ambiguous' : mode === 'disabled-after' ? 'icon-control-changed' : 'icon-stale');
      }
    });
  }
});

test('even a corroborated context recovery can be vetoed by the host review', async t => {
  const { stack, context, state } = await harness(t, {
    autonomyIconContextCheck:true, autonomyIconActionabilityCheck:true,
  }, true);
  state.response = ['[500,500]', '[900,100]', '[556,445]', 'NO'];
  const {action} = await stack.policy.decide(await context('CLICK ICON: "Search"'));
  assert.equal(action.kind,'escalate');
  assert.equal(action.payload?.reason,'icon-negative-review');
  assert.equal(state.queries,4);
});

test('popup controls never substitute for an explicit icon', async t => {
  const { stack, context, state } = await harness(t);
  const ctx = await context();
  ctx.snapshot.popups.push('confirm');
  const { action } = await stack.policy.decide(ctx);
  assert.equal(action.kind, 'escalate');
  assert.equal(action.payload?.reason, 'icon-popup');
  assert.equal(state.queries, 0);
});

import { system } from '../src/system.ts';
import { createAutonomousRunTool, type AutonomousRunDeps } from '../src/tools/autonomousRun.ts';

async function withTool(t: TestContext, autonomyIconContextCheck = false, over: Partial<Config> = {}) {
  const sharp = await getSharp();
  const frame = await sharp({ create: { width: 600, height: 300, channels: 3, background: 'white' } }).png().toBuffer();
  const state = {
    id: 'win32:77', modal: false, surface: 'host:0', clicks: 0, captures: 0, requests: 0, hits: 0,
    centerCovered: false, disabledOverlay: false, otherToken: false,
    reads: 0, overlay: false, checkbox: false, radio: false, extraAt: 0, changeRoleAt: 0, blockNext: false, revertOnSettle: false, observedPauses: 0, blockAt: 0, duplicateAt: 0,
    peerHits: 0, peerProbe: false, peerInitiallyOff: false, peerOccluded: false, peerFlipAt: 0,
    showAfterClick: false, checked: undefined as boolean | undefined, ignore: false, flipAt: 0, unknownAt: 0, form: false,
    frames: new Map<number, Buffer>(), readOnlyPauses: 0, clickCaptureCounts: [] as number[],
    identity: false, replacedAt: 0, replacedHit: 0, capturedToken: undefined as string | undefined,
    clickWindow: undefined as string | undefined, landing: [] as number[],
    changeAt: 0, deniedAt: 0, goneAt: 0, roleAt: 0, caseAt: 0, ambientCalls: 0, custom: [] as string[],
  };
  t.mock.method(system, 'getForegroundWindowIdentity', async () =>
    ({ title: 'Work', windowId: state.id, surface: state.surface, isModal: state.modal }));
  t.mock.method(system, 'getScreenSize', async () => ({ width: 600, height: 300 }));
  t.mock.method(system, 'switchWindowById', async () => assert.fail('No switches'));
  t.mock.method(system, 'clickMouse', async (x: number, y: number, _button: string, _count: number, _mods: unknown,
      _size: unknown, guard: () => Promise<string>, token?: string) => {
    state.clickWindow = await guard();
    state.capturedToken = token;
    state.landing = [x, y];
    state.clickCaptureCounts.push(state.captures);
    state.clicks++;
    if (state.showAfterClick) state.form = true;
    if (x < 360 && state.checkbox && typeof state.checked === 'boolean' && !state.ignore) state.checked = !state.checked;
  });
  t.mock.method(globalThis, 'fetch', async () => {
    state.requests++;
    const content = state.custom.shift() ?? (state.requests % 2 === 1 ? '[500,500]' : '[382,619]');
    return Response.json({ choices: [{ finish_reason: 'stop', message: { content } }] });
  });
  const deps: AutonomousRunDeps = {
    capture: async () => {
      if (++state.captures === state.changeAt) state.id = 'win32:99';
      return state.frames.get(state.captures) ?? frame;
    },
    uiaElements: async () => {
      const current = tree();
      if (state.identity) current.elements[0].controlToken = (state.reads + 1 === state.replacedAt ? 'b' : 'a').repeat(64);
      if (state.checkbox) {
        current.elements[0].role = state.radio ? 'radio' : 'checkbox';
        if (state.reads + 1 === state.flipAt) state.checked = !state.checked;
        if (state.reads + 1 !== state.unknownAt) current.elements[0].checked = state.checked;
      }
      if (state.reads + 1 === state.changeRoleAt) current.elements[0].role = 'tab';
      if (state.extraAt && state.reads + 1 >= state.extraAt) current.elements.push({
        ...control, label: 'Extra', role: 'checkbox', checked: state.peerInitiallyOff ? false : !state.peerFlipAt || state.peerHits < state.peerFlipAt,
        bbox: { x0: 130, x1: 150, y0: 60, y1: 90 },
      });
      if (state.form) current.elements.push({ ...control, label: 'Next', bbox: { x0: 380, x1: 430, y0: 120, y1: 151 } });
      if (++state.reads === state.blockAt || state.overlay) current.elements.push(cover);
      if (state.disabledOverlay) current.disabledControls=[cover];
      if (state.centerCovered) current.elements.push({ ...cover, bbox:{ ...cover.bbox,x0:303 } });
      if (state.otherToken) current.elements.push({ ...cover,controlToken:'a'.repeat(64) });
      if (state.reads === state.duplicateAt) current.elements.push({ ...control, bbox: { x0: 130, x1: 150, y0: 60, y1: 90 } });
      return current;
    },
    readWords: async () => [], groundVlm: async () => { state.ambientCalls++; return []; },
    sleep: async ms => {
      if (ms === 60 && !state.clicks) state.readOnlyPauses++;
      if (state.checkbox && state.clicks && ms === 150) {
        state.observedPauses++;
        if (state.revertOnSettle) state.checked = false;
      }
    },
    probe: { hitTestPoint: async (nx: number) => {
      if (state.peerProbe && nx < 0.3) {
        state.peerHits++;
        if (state.peerOccluded && state.peerHits > 1) return null;
        return { available: true, name: 'Extra', enabled: true, classification: 'control', controlType: 'CheckBox' };
      }
      if (state.form && nx > 0.6) return state.blockNext ? null : { available: true, name: 'Next', enabled: true, classification: 'control', controlType: 'Button' };
      if (++state.hits === state.goneAt) return null;
      return { available: true, ...(state.identity ? { controlToken: (state.hits === state.replacedHit ? 'b' : 'a').repeat(64) } : {}),
        name: state.hits === state.caseAt ? 'SEARCH' : 'Search', enabled: state.hits !== state.deniedAt,
        classification: 'control', controlType: state.hits === state.roleAt ? 'TabItem' : state.radio ? 'RadioButton' : state.checkbox ? 'CheckBox' : 'Button' };
    } },
    focusedElementRect: async () => null,
  };
  const cfg = {
    autonomyEnabled: true, autonomyMaxSteps: 4, autonomyTimeBudgetSec: 60, autonomyIconContextCheck, autonomyAllowTiers: 'benign',
    autonomyUiaPerception: true, autonomyVlmWhenUncertain: false, autonomyW1Exec: true, autonomyW1FrameGate: false,
    enableEpistemicGate: false, enableSelfModel: false, enableProphecy: false,
    localVisionApi: 'http://127.0.0.1:18941/v1/chat/completions', visionApiTimeoutMs: 5000,
    ...over,
  } as Config;
  const make = (extra: AutonomousRunDeps) => createAutonomousRunTool(cfg, extra) as unknown as {
    execute(a: Record<string, unknown>): Promise<string>;
  };
  const tool = make(deps);
  const args = { goal: 'open search', success_criteria: [icon], windowId: state.id };
  const invoke = async (over: Record<string, unknown> = {}, active = tool) =>
    JSON.parse(await active.execute({ ...args, ...over }));
  const raw = async (goal: string, options: Record<string, unknown> = {}, active = tool) =>
    JSON.parse(await active.execute(JSON.parse(JSON.stringify({ goal, windowId: args.windowId, native_goal: 'execute', ...options }))));
  return { state, invoke, args, raw, bound: make({ ...deps, targetWindowId: state.id }),
    withSource: (sourceUia: AutonomousRunDeps['sourceUia']) => make({ ...deps, sourceUia }) };
}

test('context recovery never bypasses the final point probe in the native queue', async t => {
  const { state, invoke } = await withTool(t, true);
  state.custom = ['[500,500]', '[0,0]', '[556,445]'];
  state.deniedAt = 2;
  const result = await invoke({ success_criteria: ['CLICK ICON: "Search"'] });
  assert.notEqual(result.status, 'SUCCESS');
  assert.equal(state.requests, 3);
  assert.equal(state.hits, 2);
  assert.equal(state.clicks, 0);
});

test('autonomous_run binds a fresh foreground identity through the queued click guard', async t => {
  const { state, invoke, args } = await withTool(t);
  const receipt = await invoke();
  assert.equal(receipt.status, 'SUCCESS', JSON.stringify(receipt).slice(0, 1200));
  assert.equal(receipt.state_anchor.phase, 'achieved');
  assert.equal(state.requests, 2);
  assert.equal(state.ambientCalls, 0);
  assert.equal(state.clicks, 1);
  assert.deepEqual(state.landing, [304, 156]);
  assert.equal(state.clickWindow, args.windowId);
  state.id = 'win32:99';
  assert.equal((await invoke()).status, 'FAILED');
  assert.equal(state.clicks, 1);
});

test('foreground-only tool input cannot select a background window, modal, different display or override host', async t => {
  const { state, invoke, bound } = await withTool(t);
  for (const over of [{ windowId: 'win32:2' }, { windowId: ' ' }, { success_criteria: ['CLICK "Search"'] }]) {
    assert.equal((await invoke(over)).status, 'FAILED');
  }
  assert.equal((await invoke({}, bound)).status, 'FAILED');
  state.modal = true;
  assert.equal((await invoke()).status, 'FAILED');
  state.modal = false;
  state.surface = 'host:1';
  assert.equal((await invoke()).status, 'FAILED');
  assert.deepEqual([state.captures, state.requests, state.clicks], [0, 0, 0]);
});

for (const [fault, at] of [['changeAt', 1], ['goneAt', 1], ['deniedAt', 2], ['roleAt', 2], ['caseAt', 2]] as const) {
  test('no dispatch after loss of foreground or control identity ' + fault, async t => {
    const { state, invoke } = await withTool(t);
    state[fault] = at;
    const receipt = await invoke();
    assert.notEqual(receipt.status, 'SUCCESS');
    assert.equal(state.clicks, 0);
    if (fault === 'changeAt') assert.equal(state.requests, 0);
    else assert.ok(state.hits >= at);
  });
}

const nativeArgs = { success_criteria: ['CLICK CONTROL: "Search"'] };
const regionConfig = { autonomyNativeControl: true, autonomyIconRegionCheck: true };
const regionButtonArgs = { success_criteria: ['CLICK ICON: "Search" button'] };

test('button regions bind both visual votes, a free square and a private token through dispatch', async t => {
  for (const mode of ['stable', 'chinese', 'separate', 'center-covered', 'identity', 'changed', 'queued', 'moved',
    'no-permission', 'disabled', 'different-button', 'duplicate', 'too-far', 'refused', 'second-refused',
    'corner', 'center', 'late-probe', 'wrong-role', 'unmarked', 'context-veto', 'other-instance', 'off']) {
    await t.test(mode, async sub => {
      const { state, invoke } = await withTool(sub, mode==='context-veto', {
        autonomyIconRegionCheck: mode!=='off', autonomyNativeControl: mode!=='no-permission',
      });
      state.identity = mode!=='identity';
      if (mode==='separate' || mode==='context-veto' || mode==='off') {
        // First vote at 300,150 and crop vote at 308,150. The 4 px point
        // tolerance fails, but both are inside this exact 60x32 button.
        state.custom = ['[500,500]','[417,619]','[0,0]'];
      }
      if (mode==='refused') state.custom=['[-1,-1]'];
      if (mode==='second-refused') state.custom=['[500,500]','[-1,-1]'];
      if (mode==='too-far') state.custom=['[500,500]','[470,619]'];
      if (mode==='different-button') state.custom=['[580,500]','[398,619]'];
      if (mode==='corner') state.replacedHit=3;
      if (mode==='center') state.deniedAt=5;
      if (mode==='late-probe') state.replacedHit=7;
      if (mode==='changed') state.replacedAt=2;
      if (mode==='queued') state.replacedAt=3;
      if (mode==='other-instance') state.otherToken=true;
      if (mode==='moved') state.blockAt=3;
      if (mode==='wrong-role') state.changeRoleAt=1;
      if (mode==='duplicate') state.duplicateAt=1;
      if (mode==='unmarked') state.overlay=true;
      if (mode==='disabled') state.disabledOverlay=true;
      if (mode==='center-covered') state.centerCovered=true;
      const result = await invoke(mode==='chinese' ? {success_criteria:['CLICK 图标：「Search」按钮']} : regionButtonArgs);
      const success=['stable','chinese','separate','center-covered'].includes(mode);
      assert.equal(state.clicks,success ? 1 : 0);
      assert.equal(state.capturedToken,success ? 'a'.repeat(64) : undefined);
      assert.ok(!JSON.stringify(result).includes('a'.repeat(64)));
      if(success) {
        assert.equal(state.requests,2);
        assert.ok(state.hits>=7);
        assert.ok(state.reads>=3);
        assert.deepEqual(state.landing,mode==='center-covered' ? [288,156] : [304,156]);
      } else {
        assert.notEqual(result.status,'SUCCESS');
      }
      if(['identity','no-permission','other-instance','duplicate','wrong-role'].includes(mode)) assert.equal(state.requests,0);
      if(['queued','moved'].includes(mode)) assert.ok(state.reads>=3);
      if(mode==='late-probe') assert.ok(state.hits>=7);
      if(mode==='context-veto') assert.equal(state.requests,3);
    });
  }
});

test('an overlapping prediction must pass an independent review at the exposed point', async t => {
  for(const mode of ['yes','no','malformed','disagree','denied','changed','pixel','double-veto','double-pass']) {
    await t.test(mode,async sub=>{
      const { state, invoke } = await withTool(sub, false, {
        ...regionConfig, autonomyIconActionabilityCheck:mode.startsWith('double'),
      });
      state.identity=true;
      state.overlay=true;
      const sharp=await getSharp();
      const scene=await sharp(Buffer.from('<svg width="600" height="300"><rect width="600" height="300" fill="white"/>'+
        '<rect x="280" y="140" width="8" height="20" fill="black"/></svg>')).png().toBuffer();
      if(mode!=='pixel') for(let i=1;i<=12;i++)state.frames.set(i,scene);
      state.custom=['[500,500]',mode==='disagree'?'[417,619]':'[382,619]',
        mode==='no'?'NO':mode==='malformed'?'maybe':'YES',mode==='double-veto'?'NO':'YES'];
      if(mode==='denied')state.deniedAt=7;
      if(mode==='changed')state.replacedAt=3;
      await invoke(regionButtonArgs);
      assert.equal(state.requests,mode.startsWith('double')?4:['pixel','disagree'].includes(mode)?2:3);
      assert.equal(state.clicks,mode==='yes'||mode==='double-pass'?1:0);
      if(state.clicks)assert.deepEqual(state.landing,[286,156]);
    });
  }
});

const nativeConfig = { autonomyNativeControl: true, localVisionApi: '', autonomyW1Exec: true };

for (const native of [true, false]) {
  test((native ? 'native' : 'icon') + ' binds a private identity through dispatch', async t => {
    for (const mode of ['stable', 'legacy', 'changed', 'queued', 'probe', 'late-probe', 'obstacle']) {
      await t.test(mode, async sub => {
        const { state, invoke } = await withTool(sub, false, {
          ...(native ? nativeConfig : {}), autonomyRequireControlIdentity: mode === 'legacy',
        });
        state.identity = mode !== 'legacy';
        if (mode === 'changed') state.replacedAt = 2;
        if (mode === 'queued') state.replacedAt = 3;
        if (mode === 'probe') state.replacedHit = 1;
        if (mode === 'late-probe') state.replacedHit = 2;
        if (mode === 'obstacle') state.blockAt = 3;
        const result = await invoke(native ? nativeArgs : {});
        assert.equal(state.clicks, mode === 'stable' ? 1 : 0);
        assert.equal(state.capturedToken, mode === 'stable' ? 'a'.repeat(64) : undefined);
        assert.equal(JSON.stringify(result).includes('a'.repeat(64)), false);
        if (mode === 'queued') assert.ok(state.reads >= 3);
      });
    }
  });
}

test('raw plan rejects a same-name replacement before policy, including preview', async t => {
  for (const mode of ['preview', 'execute']) await t.test(mode, async sub => {
    const { state, raw } = await withTool(sub, false, nativeConfig);
    state.identity = true;
    state.replacedAt = 2;
    assert.equal((await raw('Click button Search', { native_goal: mode })).status, 'FAILED');
    assert.equal(state.hits, 0);
    assert.equal(state.clicks, 0);
  });
});
const cover = { ...control, label: 'Other', bbox: { ...control.bbox, x0: 298 } };

test('native control requires explicit host opt-in, probes, UIA and window scope', async t => {
  for (const over of [{ autonomyNativeControl: false }, { autonomyW1Exec: false }, { autonomyUiaPerception: false }]) {
    await t.test(JSON.stringify(over), async sub => {
      const { state, invoke } = await withTool(sub, false, { ...nativeConfig, ...over });
      assert.equal((await invoke(nativeArgs)).status, 'FAILED');
      assert.equal(state.clicks + state.captures + state.requests + state.ambientCalls, 0);
    });
  }
});

const reobserveConfig = { ...nativeConfig, autonomyNativeReobserve: true };

async function markedFrame(points: number[][]) {
  const sharp = await getSharp();
  const rgb = Buffer.alloc(600 * 300 * 3, 255);
  for (const [x, y] of points) {
    const offset = (y * 600 + x) * 3;
    rgb.fill(0, offset, offset + 3);
  }
  return sharp(rgb, { raw: { width: 600, height: 300, channels: 3 } }).png().toBuffer();
}

for (const radio of [false, true]) {
  test('native reobservation requires two exact returns before one input, radio=' + radio, async t => {
    const { state, raw } = await withTool(t, false, reobserveConfig);
    Object.assign(state, { checkbox: true, radio, checked: false });
    state.frames.set(2, await markedFrame([[318, 156]]));
    const receipt = await raw('Select Search');
    assert.equal(receipt.status, 'SUCCESS', JSON.stringify(receipt).slice(0, 300));
    assert.equal(state.readOnlyPauses, 2);
    assert.equal(state.clicks, 1);
    assert.equal(state.checked, true);
    assert.equal(state.requests + state.ambientCalls, 0);
  });
}

for (const [scenario, changes, marks, expectedPauses] of [
  ['flag off', {}, [2], 0],
  ['center differs', {}, [2], 0],
  ['other planned center differs', { form: true }, [2], 0],
  ['ordinary button', { checkbox: false }, [2], 0],
  ['first restoration missing', {}, [2, 3], 1],
  ['second restoration missing', {}, [2, 4], 2],
  ['returned with distant changes', {}, [2, 4], 2],
  ['moved foreground', { changeAt: 3 }, [2], 1],
  ['temporary wrong role at point', { roleAt: 2 }, [2], 0],
  ['temporary disabled point', { deniedAt: 3 }, [2], 1],
  ['lost selection in restoration', { unknownAt: 6 }, [2], 1],
  ['unrequested member', { extraAt: 6 }, [2], 1],
  ['lost last point', { goneAt: 4 }, [2], 2],
  ['insufficient time left', {}, [2], 0],
] as const) {
  test('reobservation refuses ' + scenario, async t => {
    const { state, raw } = await withTool(t, false, scenario === 'flag off' ? nativeConfig : reobserveConfig);
    Object.assign(state, { checkbox: true, checked: false }, changes);
    for (const index of marks) {
      const points = scenario === 'center differs' ? [[304, 156]]
        : scenario === 'other planned center differs' ? [[318, 156], [405, 135]]
        : scenario === 'returned with distant changes' && index === 4 ? [[10, 10]] : [[318, 156]];
      state.frames.set(index, await markedFrame(points));
    }
    const receipt = await raw(!state.checkbox ? 'Click Search' : state.form ? 'Select Search and click Next.' : 'Select Search',
      scenario === 'insufficient time left' ? { time_budget_sec: 1 } : {});
    assert.notEqual(receipt.status, 'SUCCESS');
    assert.equal(state.clicks, 0);
    assert.equal(state.readOnlyPauses, expectedPauses);
  });
}

for (const restored of [false, true]) {
  test('pre-dispatch drift invalidates the old decision before a fresh pass, restored=' + restored, async t => {
    const { state, raw } = await withTool(t, false, reobserveConfig);
    Object.assign(state, { checkbox: true, checked: false });
    const pixel = await markedFrame([[318, 156]]);
    if (restored) state.frames.set(2, pixel);
    const staleAt = restored ? 5 : 3;
    state.frames.set(staleAt, pixel);
    const receipt = await raw('Select Search');
    assert.equal(receipt.status, 'SUCCESS');
    assert.equal(state.readOnlyPauses, restored ? 2 : 0);
    assert.equal(state.clicks, 1);
    assert.ok(state.clickCaptureCounts[0] >= staleAt + 3, JSON.stringify(state.clickCaptureCounts));
  });
}

async function transferTool(t: TestContext, enabled = true) {
  const host = await withTool(t, false, { ...nativeConfig, autonomyNativeTransfer: enabled });
  const { state, raw } = host;
  Object.assign(state, { checkbox: true, checked: false });
  const source = { checked: true, reads: 0, changeOnClick: false, changeAfter: 0 };
  const sourceWindowId = 'win32:88';
  t.mock.method(system, 'listWindows', async () => ({ method: 'native',
    windows: [sourceWindowId, 'win32:77'].map((id, i) => ({
      window_id: id, title: 'App' + i, process_id: 45 + i, surface: 'host:0',
      rect: { x: 0, y: 0, width: 600, height: 300 },
    })),
  }));
  const tool = host.withSource(async args => {
    assert.deepEqual(args, { source: 'tree', windowId: sourceWindowId, deepL1: true, funnelCeiling: 'L1' });
    if (++source.reads === source.changeAfter || (source.changeOnClick && state.clicks)) source.checked = false;
    return { elements: [
      { source: 'L1-tree', role: 'window', name: 'App0', rect: { x: 0, y: 0, width: 1, height: 1 } },
      { source: 'L1-tree', role: 'checkbox', name: 'Mirror', state: source.checked ? 'checked' : 'unchecked',
        rect: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } },
    ], fault: null, l3_invoked: false, captured_at: Date.now(), funnel_depth: 'L1' };
  });
  const run = (over: Record<string, unknown> = {}) =>
    raw('Copy checkbox "Mirror" to "Search".', { sourceWindowId, ...over }, tool);
  return { source, state, run };
}

test('transfer preview is read-only, execute replans from a fresh source, repeat is idempotent', async t => {
  const { source, state, run } = await transferTool(t);
  const preview = await run({ native_goal: 'preview' });
  assert.equal(preview.status, 'SUCCESS');
  assert.equal(preview.state_anchor.steps[0].expected_input, 'click');
  assert.equal(preview.state_anchor.may_stop_after_partial_input, true);
  assert.equal(state.clicks + state.captures, 0);
  source.checked = false;
  assert.equal((await run()).state_anchor.native_transfer.clicks_confirmed, 0);
  source.checked = true;
  assert.equal((await run()).state_anchor.native_transfer.clicks_confirmed, 1);
  const again = await run();
  assert.equal(again.status, 'SUCCESS');
  assert.equal(again.state_anchor.native_transfer.final_reads, 2);
  assert.equal(state.clicks, 1);
  assert.equal(state.clickWindow, 'win32:77');
  assert.equal(state.requests + state.ambientCalls, 0);
});

test('transfer rejects missing opt-in before querying another window', async t => {
  const { run, source, state } = await transferTool(t, false);
  assert.equal((await run()).status, 'FAILED');
  assert.equal(source.reads + state.clicks, 0);
});

test('transfer never falls back to ordinary goals or arbitrary criteria', async t => {
  const { run, source, state } = await transferTool(t);
  for (const args of [{ sourceWindowId: 'win32:77' }, { native_goal: undefined },
    { success_criteria: [icon] }, { goal: 'Check "Search"' }, { windowId: 'win32:99' }]) {
    assert.equal((await run(args)).status, 'FAILED');
  }
  assert.equal(source.reads + state.clicks, 0);
});

test('transfer does not preview stale values when source changes during point checks', async t => {
  const { run, source, state } = await transferTool(t);
  source.changeAfter = 3;
  assert.equal((await run({ native_goal: 'preview' })).status, 'FAILED');
  assert.equal(state.clicks, 0);
});

test('transfer cannot succeed or resume on stale source after dispatch', async t => {
  const { run, source, state } = await transferTool(t);
  source.changeOnClick = true;
  const receipt = await run();
  assert.equal(receipt.status, 'FAILED');
  assert.equal(receipt.state_anchor.native_transfer.complete, false);
  assert.equal(receipt.state_anchor.native_transfer.stopped, 'binding-changed');
  assert.equal(receipt.state_anchor.resume_token, undefined);
  assert.equal(state.clicks, 1);
});

const batchConfig = { ...nativeConfig, autonomyNativeBatchReadback: true };
const twoFields = 'Check "Search" and check "Extra".';

for (const checked of [false, true]) {
  test('one decision confirms two exact native criteria with required clicks=' + Number(!checked), async t => {
    const { state, raw } = await withTool(t, false, batchConfig);
    Object.assign(state, { checked, checkbox: true, extraAt: 1, peerProbe: true });
    const preview = await raw(twoFields, { native_goal: 'preview', max_steps: 1 });
    assert.equal(preview.status, 'SUCCESS');
    assert.equal(preview.state_anchor.native_readback.decisions_planned, 1);
    assert.equal(preview.state_anchor.steps.length, 2);
    assert.equal(state.clicks + state.captures, 0);
    const result = await raw(twoFields, { max_steps: 1 });
    assert.equal(result.status, 'SUCCESS');
    assert.deepEqual(result.state_anchor.criteria, { met: 2, total: 2 });
    assert.equal(result.state_anchor.steps, 1);
    assert.equal(result.state_anchor.native_readback.fields_verified_together, 1);
    assert.equal(state.peerHits, 3);
    assert.equal(state.clicks, Number(!checked));
    assert.equal(state.requests, 0);
  });
}

test('batch preserves separate final button action and rejects a one-decision budget before input', async t => {
  const { state, raw } = await withTool(t, false, batchConfig);
  Object.assign(state, { checked: false, checkbox: true, extraAt: 1, peerProbe: true, form: true });
  const withButton = 'Check "Search" and check "Extra" then click button Next.';
  assert.equal((await raw(withButton, { max_steps: 1 })).status, 'FAILED');
  assert.equal(state.clicks, 0);
  const receipt = await raw(withButton, { max_steps: 2 });
  assert.equal(receipt.status, 'SUCCESS');
  assert.deepEqual(receipt.state_anchor.criteria, { met: 3, total: 3 });
  assert.equal(state.clicks, 2);
});

test('a policy restriction on a read-only criterion is enforced before the anchor click', async t => {
  const { state, raw } = await withTool(t, false, { ...batchConfig, autonomyForbiddenKeywords: 'checkbox off' });
  Object.assign(state, { checked: false, checkbox: true, extraAt: 1, peerProbe: true, peerInitiallyOff: true });
  const result = await raw('Check "Search" and uncheck "Extra".');
  assert.notEqual(result.status, 'SUCCESS');
  assert.equal(result.state_anchor.escalate_reason, 'approval-required');
  assert.equal(state.clicks, 0);
  assert.equal(state.requests, 0);
});

test('host without opt-in keeps the original per-field budget', async t => {
  const { state, raw } = await withTool(t, false, nativeConfig);
  Object.assign(state, { checked: true, checkbox: true, extraAt: 1, peerProbe: true });
  assert.equal((await raw(twoFields, { max_steps: 1 })).status, 'FAILED');
  assert.equal(state.clicks + state.captures, 0);
  assert.equal((await raw(twoFields, { max_steps: 2 })).state_anchor.steps, 2);
});

for (const fault of ['occlusion', 'state change', 'preview expired']) {
  test('batch rejects stale peer evidence with no further dispatch or replay — ' + fault, async t => {
    const { state, raw } = await withTool(t, false, batchConfig);
    Object.assign(state, { checked: false, checkbox: true, extraAt: 1, peerProbe: true,
      peerOccluded: fault === 'occlusion', peerFlipAt: fault === 'state change' ? 2 : fault === 'preview expired' ? 1 : 0 });
    const result = await raw(twoFields, { native_goal: fault === 'preview expired' ? 'preview' : 'execute' });
    assert.equal(result.status, 'FAILED');
    assert.equal(state.clicks, fault === 'preview expired' ? 0 : 1);
    if (fault !== 'preview expired') {
      assert.equal(result.state_anchor.resume_token, undefined);
      assert.equal(result.state_anchor.native_readback.fields_verified_together, 0);
      assert.equal(result.state_anchor.criteria.met, 0);
    }
  });
}

const transitionConfig = { ...nativeConfig, autonomyNativeTransitions: true };
const onAppear = 'Click button Search, then click button Next when it appears.';

test('transition preview only points at known controls and reports a pending target honestly', async t => {
  const { state, raw } = await withTool(t, false, transitionConfig);
  const preview = await raw(onAppear, { native_goal: 'preview' });
  assert.equal(preview.status, 'SUCCESS');
  assert.equal(preview.state_anchor.executed, false);
  assert.equal(preview.state_anchor.may_stop_after_partial_input, true);
  assert.equal(preview.state_anchor.steps[1].transition.preflight, 'pending');
  assert.equal(state.hits, 1);
  assert.equal(state.captures + state.clicks + state.requests, 0);
  state.form = true;
  assert.equal((await raw(onAppear)).status, 'FAILED');
  assert.equal(state.clicks, 0);
});

test('raw transition executes each newly verified button once without issuing a model request', async t => {
  const { state, raw } = await withTool(t, false, transitionConfig);
  state.showAfterClick = true;
  const result = await raw(onAppear);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.state_anchor.native_transitions.complete, true);
  assert.deepEqual(result.state_anchor.native_transitions.receipts.map((r: { condition: string }) => r.condition),
    ['visible', 'appears']);
  assert.equal(state.clicks, 2);
  assert.equal(state.requests, 0);
});

test('a terminal verification reports the result without pressing the new control', async t => {
  const { state, raw } = await withTool(t, false, transitionConfig);
  state.showAfterClick = true;
  const goal = 'Click button Search, then verify button Next appears.';
  const preview = await raw(goal, { native_goal: 'preview' });
  assert.equal(preview.state_anchor.postcondition.label, 'Next');
  assert.equal(preview.state_anchor.steps.length, 1);
  const result = await raw(goal);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.state_anchor.native_transitions.result_verified, true);
  assert.equal(state.clicks, 1);
});

test('late overlay leaves a partial receipt without a resume capability or a second click', async t => {
  const { state, raw } = await withTool(t, false, transitionConfig);
  state.showAfterClick = true;
  state.blockNext = true;
  const result = await raw(onAppear);
  assert.equal(result.status, 'FAILED');
  assert.equal(result.state_anchor.native_transitions.stopped, 'covered');
  assert.equal(result.state_anchor.native_transitions.receipts.length, 1);
  assert.equal(result.state_anchor.resume_token, undefined);
  assert.equal(state.clicks, 1);
});

test('lack of transition opt-in blocks a deferred instruction before any input', async t => {
  const { state, raw } = await withTool(t, false, nativeConfig);
  assert.equal((await raw(onAppear)).status, 'FAILED');
  assert.equal(state.clicks, 0);
});

test('a transition flag never weakens ordinary preflight or permits unaffordable delays', async t => {
  const { state, raw } = await withTool(t, false, transitionConfig);
  assert.equal((await raw('Click button Search, then click button Next.')).status, 'FAILED');
  assert.equal((await raw(onAppear, { max_steps: 1 })).status, 'FAILED');
  state.form = true;
  assert.equal((await raw('Click button Search, wait 5 seconds, then click button Next.',
    { time_budget_sec: 2 })).status, 'FAILED');
  assert.equal(state.clicks, 0);
});

test('semantic preview, dispatch and late form checks use the resolved literal name', async t => {
  const { state, raw } = await withTool(t, false, { ...nativeConfig, autonomyNativeWordChoices: true });
  Object.assign(state, { checkbox: true, checked: false, form: true });
  const goal = 'Select synonyms of seek and click Next.';
  const preview = await raw(goal, { native_goal: 'preview' });
  assert.equal(preview.status, 'SUCCESS');
  assert.equal(preview.state_anchor.steps[0].criterion, 'CHECKBOX ON: "Search"');
  assert.equal(preview.state_anchor.steps[0].word_match.requested, 'seek');
  assert.equal(preview.state_anchor.steps[0].word_match.relation, 'synset');
  assert.equal(state.clicks, 0);
  const applied = await raw(goal);
  assert.equal(applied.status, 'SUCCESS');
  assert.equal(state.clicks, 2);
  assert.equal(state.checked, true);
  state.extraAt = state.reads + 5;
  assert.notEqual((await raw(goal)).status, 'SUCCESS');
  assert.equal(state.clicks, 2);
  assert.equal(state.requests + state.ambientCalls, 0);
});

test('the tool caller cannot switch on semantic selection', async t => {
  const { state, raw } = await withTool(t, false, nativeConfig);
  Object.assign(state, { checkbox: true, checked: false, form: true });
  const goal = 'Select synonyms of seek and click Next.';
  assert.equal((await raw(goal)).status, 'FAILED');
  assert.equal(state.requests + state.ambientCalls + state.clicks + state.hits, 0);
});

test('native preview is read only, returns only requested labels, and grants no future action', async t => {
  const { state, raw } = await withTool(t, false, nativeConfig);
  Object.assign(state, { checkbox: true, checked: true, form: true });
  const receipt = await raw('勾选「Search」', { native_goal: 'preview' });
  assert.equal(receipt.status, 'SUCCESS');
  assert.equal(receipt.state_anchor.executed, false);
  assert.equal(receipt.state_anchor.steps[0].expected_input, 'observe');
  assert.equal(JSON.stringify(receipt.state_anchor).includes('Next'), false);
  assert.equal(state.reads, 2);
  assert.equal(state.hits, 1);
  assert.equal(state.clicks + state.requests + state.ambientCalls + state.captures, 0);
  state.modal = true;
  assert.equal((await raw('Check Search then click Next')).status, 'FAILED');
  assert.equal(state.clicks, 0);
});

test('the second confirmation catches a toggle that reverts while the UI settles', async t => {
  const { state, raw } = await withTool(t, false, nativeConfig);
  Object.assign(state, { checkbox: true, checked: false, form: true, revertOnSettle: true });
  const receipt = await raw('Check Search then click Next.');
  assert.notEqual(receipt.status, 'SUCCESS');
  assert.equal(state.observedPauses, 1);
  assert.equal(state.checked, false);
  assert.equal(state.clicks, 1);
});

test('preflight checks a blocked later target before editing any earlier control', async t => {
  const { state, raw } = await withTool(t, false, nativeConfig);
  Object.assign(state, { checkbox: true, checked: false, form: true, blockNext: true });
  for (const native_goal of ['preview', 'execute']) {
    const response = await raw('Select Search and click Next.', { native_goal });
    assert.equal(response.status, 'FAILED');
    assert.match(response.state_anchor.error, /Step 2/);
  }
  assert.equal(state.checked, false);
  assert.equal(state.clicks + state.captures + state.requests, 0);
});

test('native goals reject missing binding, mixed authority, invalid mode and incomplete plans before acting', async t => {
  const { state, raw, bound } = await withTool(t, false, nativeConfig);
  for (const option of [{ windowId: undefined }, { windowId: 'win32:34' },
    { success_criteria: [] }, { success_criteria: ['Search'] }]) {
    assert.equal((await raw('Click Search', option)).status, 'FAILED');
  }
  await assert.rejects(() => raw('Click Search', { native_goal: 'auto' }), /invalid arguments/i);
  assert.equal((await raw('Click Search', {}, bound)).status, 'FAILED');
  assert.equal((await raw('Click Search and click Absent')).status, 'FAILED');
  state.form = true;
  assert.equal((await raw('Click Search and click Next', { max_steps: 1 })).status, 'FAILED');
  assert.equal(state.clicks + state.requests + state.ambientCalls + state.hits + state.captures, 0);
});

test('native goal requires the native host capability even for previews', async t => {
  const { state, raw } = await withTool(t);
  assert.equal((await raw('Click Search', { native_goal: 'preview' })).status, 'FAILED');
  assert.equal(state.reads + state.clicks + state.requests, 0);
});

for (const before of [false, true]) {
  test('raw single-choice goal verifies the selection before continuing, previously selected=' + before, async t => {
    const { state, raw } = await withTool(t, false, nativeConfig);
    Object.assign(state, { checkbox: true, radio: true, checked: before, form: true });
    const receipt = await raw('Select Search and click Next.');
    assert.equal(receipt.status, 'SUCCESS', JSON.stringify(receipt).slice(0, 550));
    assert.equal(state.checked, true);
    assert.equal(state.clicks, before ? 1 : 2);
    assert.equal(state.requests + state.ambientCalls, 0);
  });
}

for (const [name, changes, clicks] of [
  ['selection changed in preflight', { flipAt: 2 }, 0],
  ['role changed after planning', { changeRoleAt: 3 }, 0],
  ['choice appeared in queue', { extraAt: 5 }, 0],
  ['wrong point type', { radio: true, roleAt: 1 }, 0],
  ['wrong point after preflight', { radio: true, roleAt: 2 }, 0],
  ['ignored radio input', { radio: true, ignore: true }, 1],
  ['lost radio state after input', { radio: true, unknownAt: 6 }, 1],
  ['new selection before commit', { checked: true, extraAt: 9 }, 0],
  ['radio reverted before commit', { checked: true, radio: true, flipAt: 9 }, 0],
] as const) {
  test('raw goal blocks unsafe follow-up when ' + name, async t => {
    const { state, raw } = await withTool(t, false, nativeConfig);
    Object.assign(state, { checkbox: true, checked: false, form: true }, changes);
    const response = await raw('Select Search and click Next.');
    assert.notEqual(response.status, 'SUCCESS');
    assert.equal(state.clicks, clicks);
    assert.equal(state.requests + state.ambientCalls, 0);
  });
}

test('an overlapping button gets a free interior point, three tree reads and no model fallback', async t => {
  const { state, invoke, args } = await withTool(t, false, nativeConfig);
  state.overlay = true;
  assert.equal((await invoke({ ...nativeArgs, windowId: '' })).status, 'FAILED');
  assert.equal((await invoke({ success_criteria: [...nativeArgs.success_criteria, icon] })).status, 'FAILED');
  const receipt = await invoke(nativeArgs);
  assert.equal(receipt.status, 'SUCCESS', JSON.stringify(receipt).slice(0, 800));
  assert.equal(state.clickWindow, args.windowId);
  assert.deepEqual(state.landing, [286, 156]);
  assert.ok(state.reads >= 3);
  assert.equal(state.requests + state.ambientCalls, 0);
  assert.equal(state.clicks, 1);
});

for (const [before, desired] of [[true, true], [true, false], [false, true], [false, false]] as const) {
  test('checkbox verifies desired state ' + before + ' -> ' + desired, async t => {
    const { state, invoke } = await withTool(t, false, nativeConfig);
    state.checkbox = true;
    state.checked = before;
    const response = await invoke({ success_criteria: ['CHECKBOX ' + (desired ? 'ON' : 'OFF') + ': "Search"'] });
    assert.equal(response.status, 'SUCCESS', JSON.stringify(response).slice(0, 650));
    assert.equal(state.clicks, Number(before !== desired));
    assert.equal(state.checked, desired);
    assert.ok(state.reads >= (before === desired ? 4 : 5));
    assert.equal(state.requests + state.ambientCalls, 0);
  });
}

for (const [name, changes, clicks] of [
  ['missing toggle pattern', { checked: undefined }, 0],
  ['wrong role', { checkbox: false }, 0],
  ['changed before decision', { flipAt: 2 }, 0],
  ['changed inside queue', { flipAt: 3 }, 0],
  ['state missing inside queue', { unknownAt: 3 }, 0],
  ['provider ignored click', { ignore: true }, 1],
  ['removed after click', { unknownAt: 4 }, 1],
  ['reverted on confirmation', { flipAt: 5 }, 1],
  ['disabled after click', { deniedAt: 3 }, 1],
  ['read-only value changed', { checked: true, flipAt: 3 }, 0],
] as const) {
  test('state goal refuses unverified checkbox ' + name, async t => {
    const { state, invoke } = await withTool(t, false, nativeConfig);
    Object.assign(state, { checkbox: true, checked: false }, changes);
    const response = await invoke({ success_criteria: ['复选框 勾选：「Search」'] });
    assert.notEqual(response.status, 'SUCCESS');
    assert.equal(state.clicks, clicks);
    assert.equal(state.requests + state.ambientCalls, 0);
  });
}

for (const change of [false, true]) {
  test('later native button rechecks the preceding checkbox at dispatch, changed=' + change, async t => {
    const { state, invoke } = await withTool(t, false, nativeConfig);
    Object.assign(state, { checkbox: true, checked: true, form: true, flipAt: change ? 7 : 0 });
    const response = await invoke({ success_criteria: ['CHECKBOX ON: "Search"', 'CLICK CONTROL: "Next"'] });
    assert.equal(response.status === 'SUCCESS', !change, JSON.stringify(response).slice(0, 700));
    assert.equal(state.clicks, change ? 0 : 1);
    assert.ok(state.reads >= 7);
  });
}

test('a live checkbox requires the Windows CheckBox role', async t => {
  const { state, invoke } = await withTool(t, false, nativeConfig);
  state.checkbox = true;
  assert.equal((await invoke(nativeArgs)).status, 'SUCCESS');
  assert.equal(state.clicks, 1);
  assert.equal(state.requests + state.ambientCalls, 0);
});

for (const [fault, at] of [['changeAt', 1], ['goneAt', 1], ['deniedAt', 2], ['roleAt', 2], ['caseAt', 2],
  ['blockAt', 2], ['blockAt', 3], ['duplicateAt', 3]] as const) {
  test('native click stops before dispatch on ' + fault + ' ' + at, async t => {
    const { state, invoke } = await withTool(t, false, nativeConfig);
    state[fault] = at;
    assert.notEqual((await invoke(nativeArgs)).status, 'SUCCESS');
    assert.equal(state.clicks + state.requests + state.ambientCalls, 0);
    if (fault === 'blockAt' || fault === 'duplicateAt') assert.ok(state.reads >= at);
  });
}

test('malformed native names, popups, stale pixels and exact-name mismatches abstain', async t => {
  const { stack, context, state } = await harness(t, nativeConfig);
  for (const criterion of ['CLICK CONTROL: "search"', 'CLICK CONTROL: "Ｓｅａｒｃｈ"', 'CLICK CONTROL: Search']) {
    assert.equal((await stack.policy.decide(await context(criterion))).action.kind, 'escalate');
  }
  const ctx = await context(nativeArgs.success_criteria[0]);
  ctx.snapshot.popups.push('warning');
  assert.equal((await stack.policy.decide(ctx)).action.payload?.reason, 'native-popup');
  const stale = await context(nativeArgs.success_criteria[0]);
  state.changeAt = state.captures + 1;
  assert.equal((await stack.policy.decide(stale)).action.payload?.reason, 'native-stale');
  assert.equal(state.queries, 0);
});

test('native submit retains approval and cannot silently toggle twice', async t => {
  const { stack, context, state } = await harness(t, nativeConfig);
  state.first.elements[0].label = state.second.elements[0].label = 'Submit';
  const ctx = await context('CLICK CONTROL: "Submit"');
  const { action } = await stack.policy.decide(ctx);
  assert.equal(action.riskTier, 'sensitive');
  const v = stack.constitution!.check(action, { stepsTaken: 0, consecutiveNoEffect: 0 });
  assert.ok(v.requiresApproval || !v.allowed);
  ctx.history.push({ action, outcome: 'progress' });
  assert.equal((await stack.policy.decide(ctx)).action.payload?.reason, 'native-repeat');
});
