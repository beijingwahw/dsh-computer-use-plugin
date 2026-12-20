import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CapabilityRouterMachine,
  isSafeCapabilityRoute,
  isSafeCapabilityRouteAtSnapshot,
  summarizeCapabilityRoute,
  type CapabilityDescriptor,
} from '../src/autonomy/capabilityRouter.ts';
import type { PolicyAction } from '../src/autonomy/policyEngine.ts';
import type { WorldSnapshot } from '../src/autonomy/worldSnapshot.ts';

function routeRequest(request: Parameters<CapabilityRouterMachine['route']>[0]) {
  return new CapabilityRouterMachine().route(request);
}

function click(label = 'STATE', criterion = 'select STATE=NY'): PolicyAction {
  return {
    kind: 'click',
    target: { label, bbox: { x0: 10, y0: 10, x1: 50, y1: 30 }, center: { x: 30, y: 20 } },
    payload: { criterion, matchScore: 0.9 },
    rationale: 'set field',
    expectedEffect: 'value updated',
    utility: 0.9,
    riskTier: 'benign',
  };
}

function snapshot(role = 'select', label = 'STATE'): WorldSnapshot {
  return {
    takenAt: 1_000,
    width: 800,
    height: 600,
    dhash: 'a'.repeat(64),
    elements: [{
      label, role, bbox: { x0: 10, y0: 10, x1: 50, y1: 30 },
      center: { x: 30, y: 20 }, confidence: 0.95, source: 'uia' as never, interactive: true,
    }],
    textDigest: '', popups: [], focusedRegion: null, sceneLabel: '', degraded: [],
  };
}

function capabilities(webDom = true, file = true): CapabilityDescriptor[] {
  return [
    { kind: 'gui', available: true, supportedKinds: ['click'], cost: 0.7, reliability: 0.55, sideEffect: true, verifiable: true, reason: 'gui' },
    { kind: 'web-dom', available: webDom, supportedKinds: ['click'], cost: 0.2, reliability: 0.95, sideEffect: true, verifiable: true, reason: 'dom' },
    { kind: 'file', available: file, supportedKinds: ['click', 'escalate'], cost: 0.35, reliability: 0.9, sideEffect: true, verifiable: true, reason: 'file' },
  ];
}

test('capability router: ordinary GUI intent is retained with a complete audit trail', () => {
  const action = click('Save', 'click Save');
  const route = routeRequest({ action, snapshot: snapshot('button', 'Save'), capabilities: capabilities() });
  assert.equal(route.selected, 'gui');
  assert.equal(route.rewritten, false);
  assert.deepEqual(route.action, action);
  assert.ok(route.candidates.some(candidate => candidate.capability === 'web-dom'));
  assert.ok(route.checks.some(item => item.id === 'default-gui' && item.status === 'pass'));
});

test('capability router: select criterion rewrites a unique GUI click to verified DOM choice', () => {
  const route = routeRequest({ action: click(), snapshot: snapshot(), capabilities: capabilities() });
  assert.equal(route.selected, 'web-dom');
  assert.equal(route.rewritten, true);
  assert.deepEqual(route.action.payload, { criterion: 'select STATE=NY', matchScore: 0.9, value: 'NY' });
  assert.equal(route.action.kind, 'click');
  assert.ok(route.checks.every(item => item.status === 'pass'));
  assert.ok(route.snapshotBinding);
  assert.ok(route.capabilityBinding);
  assert.ok(route.criterionBinding);
  assert.equal(isSafeCapabilityRouteAtSnapshot(click(), route, snapshot()), true);
  const drifted = snapshot();
  drifted.dhash = 'b'.repeat(64);
  assert.equal(isSafeCapabilityRouteAtSnapshot(click(), route, drifted), false);
  const moved = snapshot();
  moved.elements[0]!.bbox = { x0: 11, y0: 10, x1: 51, y1: 30 };
  assert.equal(isSafeCapabilityRouteAtSnapshot(click(), route, moved), false);
});

test('capability router: checkbox and radio criteria preserve exact checked semantics', () => {
  const checkbox = routeRequest({
    action: click('NEWS', 'checkbox NEWS=no'), snapshot: snapshot('checkbox', 'NEWS'), capabilities: capabilities(),
  });
  assert.equal(checkbox.action.payload?.checked, false);
  assert.equal(checkbox.action.payload?.value, 'no');

  const radio = routeRequest({
    action: click('PLAN', 'radio PLAN=pro'), snapshot: snapshot('radiobutton', 'PLAN'), capabilities: capabilities(),
  });
  assert.equal(radio.action.payload?.checked, true);
  assert.equal(radio.action.payload?.value, 'pro');
});

test('capability router: Chinese choice dialects parse conservatively', () => {
  const select = routeRequest({
    action: click('州', '选择 州 为 NY'), snapshot: snapshot('combobox', '州'), capabilities: capabilities(),
  });
  assert.equal(select.action.payload?.value, 'NY');
  const uncheck = routeRequest({
    action: click('订阅', '取消勾选 订阅'), snapshot: snapshot('checkbox', '订阅'), capabilities: capabilities(),
  });
  assert.equal(uncheck.action.payload?.checked, false);
});

test('capability router: ambiguous targets, field mismatches, and role conflicts are not rewritten', () => {
  const ambiguous = snapshot();
  ambiguous.elements.push({ ...ambiguous.elements[0]! });
  const cases = [
    { action: click(), snapshot: ambiguous, capabilities: capabilities() },
    { action: click('STATE', 'select OTHER=NY'), snapshot: snapshot(), capabilities: capabilities() },
    { action: click('STATE', 'checkbox STATE=yes'), snapshot: snapshot('select'), capabilities: capabilities() },
    { action: click(), snapshot: snapshot(), capabilities: capabilities(false) },
  ];
  for (const request of cases) {
    const route = routeRequest(request);
    assert.equal(route.rewritten, false);
    assert.equal(route.selected, 'gui');
  }
});

test('capability router: structured payloads are retained and never fall back to pixels', () => {
  const action = click('STATE', 'select STATE=NY');
  action.payload = { value: 'NY' };
  const route = routeRequest({ action, snapshot: snapshot(), capabilities: capabilities(false) });
  assert.equal(route.selected, 'web-dom');
  assert.equal(route.rewritten, false);
  assert.deepEqual(route.action.payload, { value: 'NY' });
  assert.ok(route.checks.some(item => item.id === 'web-dom-available' && item.status === 'fail'));
});

test('capability router: structured channels require declared action support', () => {
  const action = click();
  const route = routeRequest({ action, snapshot: snapshot(), capabilities: [
    { kind: 'gui', available: true, supportedKinds: ['click'], cost: 0.7, reliability: 0.55, sideEffect: true, verifiable: true, reason: 'gui' },
    { kind: 'web-dom', available: true, supportedKinds: [], cost: 0.2, reliability: 0.95, sideEffect: true, verifiable: true, reason: 'dom' },
  ] });
  assert.equal(route.rewritten, false);
  assert.equal(route.selected, 'gui');
  assert.ok(route.checks.some(item => item.id === 'web-dom-support' && item.status === 'fail'));
});

test('capability router: file selection without host path escalates instead of clicking', () => {
  const route = routeRequest({
    action: click('DOCUMENT', 'select proof.txt DOCUMENT'),
    snapshot: snapshot('button', 'DOCUMENT'),
    capabilities: capabilities(true, false),
  });
  assert.equal(route.selected, 'file');
  assert.equal(route.rewritten, true);
  assert.equal(route.action.kind, 'escalate');
  assert.equal(route.action.payload?.reason, 'file-selection-requires-host-tutorial');
  assert.equal(route.action.target, undefined);
});

test('capability router: host file escalation binds even without a pixel target', () => {
  const action = {
    kind: 'click',
    rationale: 'open chooser',
    expectedEffect: 'choose a file',
    utility: 0.4,
    riskTier: 'sensitive',
    payload: { criterion: 'choose a file named report.csv' },
  } as PolicyAction;
  const current = snapshot();
  const route = routeRequest({ action, snapshot: current, capabilities: [
    { kind: 'gui', available: true, supportedKinds: ['click'], cost: 0.7, reliability: 0.55, sideEffect: true, verifiable: true, reason: 'gui' },
    { kind: 'file', available: true, supportedKinds: ['escalate'], cost: 0.1, reliability: 0.95, sideEffect: false, verifiable: true, reason: 'host tutorial' },
  ] });
  assert.equal(route.selected, 'file');
  assert.equal(route.rewritten, true);
  assert.ok(route.snapshotBinding);
  assert.equal(isSafeCapabilityRouteAtSnapshot(action, route, current), true);
});

test('capability router: rewritten routes reject capability declaration drift', () => {
  const action = click('STATE', 'select STATE=NY');
  const current = snapshot();
  const capabilitiesNow = capabilities();
  const route = routeRequest({ action, snapshot: current, capabilities: capabilitiesNow });
  assert.equal(route.rewritten, true);
  assert.equal(isSafeCapabilityRouteAtSnapshot(action, route, current, capabilitiesNow), true);
  const changed = capabilitiesNow.map(item => item.kind === 'web-dom' ? { ...item, available: false } : item);
  assert.equal(isSafeCapabilityRouteAtSnapshot(action, route, current, changed), false);
});

test('capability router: rewritten routes reject criterion drift', () => {
  const action = click();
  const current = snapshot();
  const caps = capabilities();
  const route = routeRequest({ action, snapshot: current, criterion: 'select STATE=NY', capabilities: caps });
  assert.equal(isSafeCapabilityRouteAtSnapshot(action, route, current, caps, 'select STATE=NY'), true);
  assert.equal(isSafeCapabilityRouteAtSnapshot(action, route, current, caps, 'select STATE=CA'), false);
});

test('capability router: malformed requests fail soft and output is deterministic', () => {
  const malformed = routeRequest(null as never);
  assert.equal(malformed.selected, 'gui');
  assert.equal(malformed.rewritten, false);
  const request = { action: click(), snapshot: snapshot(), capabilities: capabilities() };
  assert.deepEqual(routeRequest(request), routeRequest(request));
});

test('capability router: injected routes must preserve target, risk, and action semantics', () => {
  const action = click();
  const valid = routeRequest({ action, snapshot: snapshot(), capabilities: capabilities() });
  assert.equal(isSafeCapabilityRoute(action, valid), true);
  assert.equal(isSafeCapabilityRoute(action, routeRequest({ action, snapshot: snapshot('button', 'Save'), capabilities: capabilities() })), true);

  const riskDowngrade = structuredClone(valid);
  riskDowngrade.action.riskTier = 'benign';
  assert.equal(isSafeCapabilityRoute({ ...action, riskTier: 'sensitive' }, riskDowngrade), false);

  const targetChange = structuredClone(valid);
  targetChange.action.target!.center.x += 1;
  assert.equal(isSafeCapabilityRoute(action, targetChange), false);

  const payloadInjection = structuredClone(valid);
  payloadInjection.action.payload!.text = 'SECRET';
  assert.equal(isSafeCapabilityRoute(action, payloadInjection), false);

  const hiddenMutation = structuredClone(valid);
  hiddenMutation.rewritten = false;
  hiddenMutation.action.payload!.value = 'NJ';
  assert.equal(isSafeCapabilityRoute(action, hiddenMutation), false);

  const unbounded = structuredClone(valid);
  unbounded.reason = 'x'.repeat(513);
  assert.equal(isSafeCapabilityRoute(action, unbounded), false);
  assert.equal(isSafeCapabilityRoute(action, null), false);
});

test('capability router: file escalation preserves the original risk tier', () => {
  const action = { ...click('DOCUMENT', 'select proof.txt DOCUMENT'), riskTier: 'sensitive' as const };
  const route = routeRequest({ action, snapshot: snapshot('button', 'DOCUMENT'), capabilities: capabilities() });
  assert.equal(route.action.kind, 'escalate');
  assert.equal(route.action.riskTier, 'sensitive');
  assert.equal(isSafeCapabilityRoute(action, route), true);
});

test('capability router: candidate ordering is code-point deterministic across input permutations', () => {
  const action = click('Save', 'click Save');
  const a = capabilities();
  const b = [...a].reverse();
  const left = routeRequest({ action, snapshot: snapshot('button', 'Save'), capabilities: a });
  const right = routeRequest({ action, snapshot: snapshot('button', 'Save'), capabilities: b });
  assert.deepEqual(left.candidates, right.candidates);
  assert.equal(routeRequest({
    action: click('PLAN', 'radio PLAN=pro'), snapshot: snapshot('radiobutton', 'PLAN'), capabilities: capabilities(),
  }).action.payload?.value, 'pro');
});

test('capability router: redacted routes remove typed text, paths, and approval tokens', () => {
  const action: PolicyAction = {
    ...click('Password', 'type Password'),
    kind: 'type',
    payload: { text: 'TOP-SECRET', filePath: 'C:/private/file.txt', approval_token: 'APR-SECRET', criterion: 'type Password' },
  };
  const route = routeRequest({ action, snapshot: snapshot('input', 'Password'), capabilities: capabilities() });
  const redacted = summarizeCapabilityRoute(route);
  const serialized = JSON.stringify(redacted);
  assert.doesNotMatch(serialized, /TOP-SECRET|C:\/private\/file\.txt|APR-SECRET/);
  assert.equal(redacted.action.payloadFlags.text, true);
  assert.equal(redacted.action.payloadFlags.filePath, true);
  assert.equal(redacted.action.payloadFlags.approvalToken, true);
  assert.deepEqual(redacted.action.payloadKeys, ['approval_token', 'criterion', 'filePath', 'text']);
  assert.equal(new CapabilityRouterMachine().route({ action, snapshot: snapshot(), capabilities: capabilities() }).selected, 'web-dom');
});
