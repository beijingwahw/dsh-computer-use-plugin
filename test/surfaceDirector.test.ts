import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRuntimeProfile, type RuntimeProfile } from '../src/physicalExecution/runtimeProfile.ts';
import {
  RuntimeSurfaceDirector,
  selectRuntimeSurface,
  type SurfaceDirectorIssue,
} from '../src/autonomy/surfaceDirector.ts';

function health(overrides: Record<string, unknown> = {}): RuntimeProfile {
  return normalizeRuntimeProfile({
    status: 'ok',
    version: '0.10.0',
    platform: 'win32',
    screen: { width: 1920, height: 1080 },
    capabilities: ['click', 'type'],
    switch_window_method: 'native',
    ui_funnel: { l1_tree: 'available', l2_ocr: 'available', l3_vlm: 'disabled' },
    screenshot_transport: 'shm',
    execution_features: { surface_routing: true, expected_window_identity: true },
    surfaces: {
      host: ['host:1', 'host:0'],
      android: ['android:emu-5554'],
      android_probed: true,
    },
    controllers: ['screen', 'input', 'android'],
    pixel_domain: { pixel_domain: 'physical' },
    auth: { pid_attestation: true, capability_token: true },
    ...overrides,
  });
}

function issue(result: ReturnType<typeof selectRuntimeSurface>): SurfaceDirectorIssue | null {
  return result.ok ? null : result.issue;
}

test('Surface Director selects host:0 deterministically and never auto-selects Android', () => {
  const profile = health();
  assert.deepEqual(selectRuntimeSurface(profile), {
    ok: true,
    surface: 'host:0',
    spec: { kind: 'host', index: 0 },
    reason: 'host-primary',
  });
  const onlyAndroid = health({
    surfaces: { host: [], android: ['android:emu-5554'], android_probed: true },
  });
  assert.equal(issue(selectRuntimeSurface(onlyAndroid)), 'surface-selection-required');
});

test('Surface Director selects a sole non-zero host and accepts explicit configured surfaces', () => {
  const sole = health({ surfaces: { host: ['host:2'], android: [], android_probed: true } });
  const soleSelection = selectRuntimeSurface(sole);
  assert.equal(soleSelection.ok ? soleSelection.surface : null, 'host:2');
  const profile = health();
  const host = selectRuntimeSurface(profile, { configuredSurface: 'host:1' });
  assert.equal(host.ok ? host.surface : null, 'host:1');
  const android = selectRuntimeSurface(profile, { configuredSurface: 'android:emu-5554' });
  assert.equal(android.ok ? android.surface : null, 'android:emu-5554');
});

test('Surface Director fails closed on missing, invalid, or incapable profiles', () => {
  assert.equal(issue(selectRuntimeSurface(null)), 'profile-unavailable');
  assert.equal(issue(selectRuntimeSurface(health({ status: 'broken' }))), 'invalid-profile');
  assert.equal(issue(selectRuntimeSurface(health({ execution_features: {} }))), 'surface-routing-unavailable');
});

test('Surface Director strictly requires declared host and Android inventory', () => {
  const profile = health();
  assert.equal(issue(selectRuntimeSurface(profile, { configuredSurface: 'host:9' })), 'surface-not-declared');
  assert.equal(issue(selectRuntimeSurface(profile, { configuredSurface: 'android:other' })), 'surface-not-declared');
  assert.equal(issue(selectRuntimeSurface(health({
    surfaces: { host: ['host:0'], android: [], android_probed: false },
  }), { configuredSurface: 'android:emu-5554' })), 'android-inventory-unknown');
  assert.equal(issue(selectRuntimeSurface(health({
    surfaces: { host: ['host:0'], android: [], android_probed: true },
    controllers: ['screen', 'input'],
  }), { configuredSurface: 'android:emu-5554' })), 'android-unavailable');
  assert.equal(issue(selectRuntimeSurface(health({
    surfaces: undefined,
  }), { configuredSurface: 'host:0' })), 'surface-not-declared');
});

test('Surface Director rejects malformed surfaces and cross-surface action requests', () => {
  const profile = health();
  assert.equal(issue(selectRuntimeSurface(profile, { configuredSurface: 'host:x' })), 'invalid-surface');
  assert.equal(issue(selectRuntimeSurface(profile, { requestedSurface: 'android:emu-5554' })), 'surface-mismatch');
  assert.equal(issue(selectRuntimeSurface(profile, {
    configuredSurface: 'host:1',
    requestedSurface: 'host:0',
  })), 'surface-mismatch');
});

test('Surface Director uses only declared host surface hints and never Android hints', () => {
  const profile = health();
  const hinted = selectRuntimeSurface(profile, { surfaceHint: 'host:1', windowId: 'win32:42' });
  assert.equal(hinted.ok ? hinted.surface : null, 'host:1');
  assert.equal(hinted.ok ? hinted.reason : null, 'window-hint');
  assert.equal(issue(selectRuntimeSurface(profile, { surfaceHint: 'host:x' })), 'invalid-surface');
  assert.equal(issue(selectRuntimeSurface(profile, { surfaceHint: 'host:9' })), 'surface-not-declared');
  assert.equal(issue(selectRuntimeSurface(profile, { surfaceHint: 'android:emu-5554' })), 'window-surface-conflict');
  const configured = selectRuntimeSurface(profile, { configuredSurface: 'host:0', surfaceHint: 'host:1' });
  assert.equal(configured.ok ? configured.surface : null, 'host:0');
});

test('Surface Director keeps native window identity separate from surface identity', () => {
  const profile = health();
  assert.equal(issue(selectRuntimeSurface(profile, { windowId: 'win32:42' })), 'surface-selection-required');
  assert.equal(issue(selectRuntimeSurface(profile, {
    configuredSurface: 'android:emu-5554', windowId: 'win32:42',
  })), 'window-surface-conflict');
  assert.equal(issue(selectRuntimeSurface(profile, {
    configuredSurface: 'host:1', windowId: 'x11:42',
  })), 'window-family-mismatch');
  assert.equal(issue(selectRuntimeSurface(profile, {
    configuredSurface: 'host:1', windowId: 'window:42',
  })), 'invalid-window-id');
  const oneHost = health({ surfaces: { host: ['host:0'], android: [], android_probed: true } });
  assert.equal(selectRuntimeSurface(oneHost, { windowId: 'win32:42' }).ok, true);
});

test('Runtime Surface Director is lazy, pins one surface, and rejects mid-run switches', async () => {
  let reads = 0;
  let profile = health();
  const director = new RuntimeSurfaceDirector({ profileSource: () => { reads++; return profile; } });
  assert.equal(reads, 0);
  assert.equal(director.current(), null);
  const first = await director.resolve();
  assert.equal(first.ok ? first.surface : null, 'host:0');
  assert.equal(reads, 1);
  assert.equal(director.current(), 'host:0');
  const switched = await director.resolve({ requestedSurface: 'host:1' });
  assert.equal(switched.ok ? null : switched.issue, 'surface-mismatch');
  profile = health({ surfaces: { host: ['host:1'], android: [], android_probed: true } });
  const vanished = await director.resolve();
  assert.equal(vanished.ok ? null : vanished.issue, 'surface-not-declared');
  assert.equal(director.current(), 'host:0');
});

test('Runtime Surface Director snapshots are defensive and reset is explicit', async () => {
  const director = new RuntimeSurfaceDirector({ profileSource: () => health() });
  const first = await director.resolve();
  assert.equal(first.ok, true);
  if (first.ok) first.profile.surfaces.host.push(99);
  const snapshot = director.snapshot();
  assert.deepEqual(snapshot?.surfaces.host, [0, 1]);
  director.reset();
  assert.equal(director.current(), null);
  assert.equal(director.snapshot(), null);
});

test('Runtime Surface Director honors configured Android and contains profile-source failures', async () => {
  const director = new RuntimeSurfaceDirector({
    profileSource: () => health(),
    configuredSurface: 'android:emu-5554',
  });
  const selected = await director.resolve();
  assert.equal(selected.ok ? selected.surface : null, 'android:emu-5554');
  const broken = new RuntimeSurfaceDirector({ profileSource: () => { throw new Error('secret'); } });
  const failed = await broken.resolve();
  assert.equal(failed.ok ? null : failed.issue, 'profile-unavailable');
  assert.equal(failed.ok ? '' : failed.message.includes('secret'), false);
});
