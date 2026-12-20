import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import {
  approval, resetApproval, setConfirmCodeChannel, type ApprovalScope, type ConfirmCodeDelivery,
} from '../src/approval.ts';
import { system } from '../src/system.ts';
import { setAccessibilityProvider, extractInteractiveElements } from '../src/uiExtractor.ts';
import { setFreshnessPort, resetFreshnessProbe } from '../src/popupDetector.ts';
import { createDragMouseTool } from '../src/tools/dragMouse.ts';
import { createPressHotkeyTool } from '../src/tools/pressHotkey.ts';
import { createClickElementTool } from '../src/tools/clickElement.ts';

const CFG = {
  enableApprovalGate: true,
  dangerPatterns: 'delete,删除,recycle bin,send,发送',
  enableRiskGate: false,
  riskPatterns: '',
  maxTextLength: 1000,
  focusMaxAgeMs: 60_000,
  enableNotarizationLock: false,
  verifyActions: false,
  allowUnverifiedDangerous: true,
  dryRun: false,
  adaptiveSettle: false,
  actionSettleMs: 1,
  noopSimilarityThreshold: 0.97,
  regionVerifyRadius: 0.15,
  physicsRules: '',
  intentVerify: false,
  enableOcr: false,
  autoRemember: false,
  enableInteractivityProbe: false,
} as unknown as Config;

beforeEach(() => {
  resetApproval();
  setFreshnessPort({
    groundingHash: () => 'a'.repeat(64),
    captureCurrentHash: async () => 'a'.repeat(64),
  });
});

afterEach(() => {
  resetApproval();
  resetFreshnessProbe();
  setConfirmCodeChannel(null);
  setAccessibilityProvider(null as never);
});

async function execute(tool: unknown, args: unknown): Promise<any> {
  return JSON.parse(await (tool as { execute: (value: unknown) => Promise<string> }).execute(args));
}

function granted(scope: ApprovalScope): string {
  const deliveries: ConfirmCodeDelivery[] = [];
  setConfirmCodeChannel(value => { deliveries.push({ ...value }); });
  const pa = approval.request('scoped dangerous action', { scope });
  assert.equal(
    approval.grantDetailed(pa.token, true, { confirmCode: deliveries[0]?.confirmCode }).ok,
    true,
  );
  return pa.token;
}

function mockPhysicalDispatch(t: TestContext) {
  const click = t.mock.method(system, 'clickMouse', async () => {});
  const drag = t.mock.method(system, 'dragMouse', async () => {});
  const hotkey = t.mock.method(system, 'pressHotkey', async () => {});
  t.mock.method(system, 'getScreenSize', async () => ({ width: 1920, height: 1080 }));
  return { click, drag, hotkey };
}

async function dangerousElementId(): Promise<number> {
  const elements = await extractInteractiveElements(true);
  const element = elements.find(value => value.name === '删除全部');
  assert.ok(element);
  return element.id;
}

test('live hotkey enforces both action and surface capability before dispatch', async t => {
  const dispatch = mockPhysicalDispatch(t);
  const tool = createPressHotkeyTool(CFG);
  const clickOnly = granted({ actions: ['click_mouse'], surface: 'host:1' });
  const wrongAction = await execute(tool, {
    keys: ['enter'], context_description: 'delete confirmation', surface: 'host:1', approval_token: clickOnly,
  });
  assert.equal(wrongAction.status, 'ACTION_REQUIRED');
  assert.equal(wrongAction.state_anchor.reason, 'outside-approval-capability');
  assert.equal(dispatch.hotkey.mock.callCount(), 0);
  assert.equal(approval.status(clickOnly).attempts, 0);

  const surfaceScoped = granted({ actions: ['press_hotkey'], surface: 'host:1' });
  const wrongSurface = await execute(tool, {
    keys: ['enter'], context_description: 'delete confirmation', surface: 'host:2', approval_token: surfaceScoped,
  });
  assert.equal(wrongSurface.status, 'ACTION_REQUIRED');
  assert.equal(wrongSurface.state_anchor.reason, 'outside-approval-capability');
  assert.equal(dispatch.hotkey.mock.callCount(), 0);
  assert.equal(approval.status(surfaceScoped).attempts, 0);

  const allowed = await execute(tool, {
    keys: ['enter'], context_description: 'delete confirmation', surface: 'host:1', approval_token: surfaceScoped,
  });
  assert.equal(allowed.status, 'SUCCESS', JSON.stringify(allowed));
  assert.equal(dispatch.hotkey.mock.callCount(), 1);
  assert.equal(approval.status(surfaceScoped).present, false);
});

test('live drag capability uses the destination rather than the grab point', async t => {
  const dispatch = mockPhysicalDispatch(t);
  const tool = createDragMouseTool(CFG);
  const token = granted({
    actions: ['drag_mouse'],
    region: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 },
  });
  const rejected = await execute(tool, {
    startX: 0.5, startY: 0.5, endX: 0.1, endY: 0.1,
    target_description: 'delete file', approval_token: token,
  });
  assert.equal(rejected.status, 'ACTION_REQUIRED', JSON.stringify(rejected));
  assert.equal(rejected.state_anchor.reason, 'outside-approval-capability');
  assert.equal(dispatch.drag.mock.callCount(), 0);
  assert.equal(approval.status(token).attempts, 0);

  const allowed = await execute(tool, {
    startX: 0.1, startY: 0.1, endX: 0.5, endY: 0.5,
    target_description: 'delete file', approval_token: token,
  });
  assert.equal(allowed.status, 'SUCCESS', JSON.stringify(allowed));
  assert.equal(dispatch.drag.mock.callCount(), 1);
  assert.equal(approval.status(token).present, false);
});

test('live click_element capability uses the resolved element center', async t => {
  const dispatch = mockPhysicalDispatch(t);
  setAccessibilityProvider(async () => ({
    children: [{ role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } }],
  }));
  const token = granted({
    actions: ['click_element'],
    region: { x: 0.23, y: 0.48, width: 0.01, height: 0.01 },
  });
  const out = await execute(createClickElementTool(CFG), {
    id: await dangerousElementId(), approval_token: token,
  });
  assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
  assert.equal(dispatch.click.mock.callCount(), 1);
  assert.equal(approval.status(token).present, false);
});

test('live click_element rechecks capability after an amended landing point', async t => {
  const dispatch = mockPhysicalDispatch(t);
  setAccessibilityProvider(async () => ({
    children: [{ role: 'button', name: '删除全部', rect: { x: 400, y: 500, width: 100, height: 40 } }],
  }));
  let landing = { x: 0.8, y: 0.8 };
  t.mock.method(approval, 'applyAmendment', (_token: string, plan: Record<string, unknown>) => ({
    ...plan, ...landing,
  }));
  t.mock.method(approval, 'amendmentOf', () => ({
    note: 'use the corrected landing point',
    targetDescriptionDelta: { original: '删除全部', corrected: '删除全部' },
    actionShapeCorrection: landing,
    amendedAt: 1,
  }));
  const id = await dangerousElementId();
  const originalRegionToken = granted({
    actions: ['click_element'],
    region: { x: 0.23, y: 0.48, width: 0.01, height: 0.01 },
  });
  const escaped = await execute(createClickElementTool(CFG), { id, approval_token: originalRegionToken });
  assert.equal(escaped.status, 'ACTION_REQUIRED');
  assert.equal(escaped.state_anchor.reason, 'outside-approval-capability');
  assert.equal(dispatch.click.mock.callCount(), 0);
  assert.equal(approval.status(originalRegionToken).attempts, 0);

  landing = { x: 0.8, y: 0.8 };
  const correctedRegionToken = granted({
    actions: ['click_element'],
    region: { x: 0.79, y: 0.79, width: 0.02, height: 0.02 },
  });
  const corrected = await execute(createClickElementTool(CFG), { id, approval_token: correctedRegionToken });
  assert.equal(corrected.status, 'SUCCESS', JSON.stringify(corrected));
  assert.equal(corrected.state_anchor.amendment.corrected.x, 0.8);
  assert.equal(dispatch.click.mock.callCount(), 1);
  assert.equal(approval.status(correctedRegionToken).present, false);
});
