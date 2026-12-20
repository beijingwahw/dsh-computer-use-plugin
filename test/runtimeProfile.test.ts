import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RUNTIME_PROFILE_MAX_SURFACES,
  RuntimeProfileMachine,
  evaluateRuntimeEndpoint,
  normalizeRuntimeProfile,
} from '../src/physicalExecution/runtimeProfile.ts';

function health(platform: 'win32' | 'linux' | 'darwin' = 'win32'): any {
  return {
    status: 'ok',
    version: '0.10.0',
    platform,
    python: '3.12.0',
    screen: { width: 1920, height: 1080 },
    capabilities: ['click', 'type', 'click', 'future_cap'],
    switch_window_method: 'native',
    ui_funnel: {
      l1_tree: 'available',
      l2_ocr: 'available',
      l3_vlm: 'disabled',
      l3_arbitration_enabled: false,
    },
    screenshot_transport: 'shm',
    execution_features: {
      surface_routing: true,
      expected_window_identity: true,
      pointer_modifiers: true,
      expected_geometry: true,
      display_selection: true,
      atomic_deadline: true,
      atomic_dry_run: true,
      ui_tree_source: true,
      ui_tree_surface: true,
      uia_value_verification: true,
      effective_hotkey_snapshot: true,
      double_click: false,
    },
    surfaces: {
      host: ['host:1', 'host:0', 'host:0'],
      android: ['android:emu-5554'],
      android_probed: true,
    },
    controllers: ['input', 'screen', 'funnel', 'window', 'android'],
    pixel_domain: { pixel_domain: 'physical', achieved: true },
    auth: {
      pid_attestation: true,
      capability_token: true,
      attestation_mode: 'win_kernel',
    },
  };
}

test('Cross-Platform Runtime normalizes Windows health deterministically', () => {
  const profile = normalizeRuntimeProfile(health());
  assert.equal(profile.valid, true);
  assert.equal(profile.platform, 'win32');
  assert.equal(profile.windowFamily, 'win32');
  assert.deepEqual(profile.screen, { width: 1920, height: 1080 });
  assert.deepEqual(profile.capabilities, ['click', 'type']);
  assert.deepEqual(profile.surfaces.host, [0, 1]);
  assert.deepEqual(profile.surfaces.android, ['emu-5554']);
  assert.equal(profile.surfaces.androidController, 'present');
  assert.equal(profile.features.double_click, undefined);
  assert.equal(profile.features.surface_routing, true);
  assert.equal(profile.pixelDomain, 'physical');
  assert.deepEqual(profile.issues, ['unknown-capability']);
  assert.deepEqual(normalizeRuntimeProfile(health()), profile);
});

test('Cross-Platform Runtime maps Linux and macOS to canonical window families', () => {
  const linux = normalizeRuntimeProfile(health('linux'));
  const macos = normalizeRuntimeProfile(health('darwin'));
  assert.equal(linux.valid, true);
  assert.equal(linux.windowFamily, 'x11');
  assert.equal(macos.valid, true);
  assert.equal(macos.windowFamily, 'macos');
  assert.equal(evaluateRuntimeEndpoint(linux, '/switch_window_by_id', { window_id: 'x11:42' }).ok, true);
  assert.equal(evaluateRuntimeEndpoint(macos, '/switch_window_by_id', { window_id: 'macos:42' }).ok, true);
});

test('Cross-Platform Runtime treats unknown additive capabilities and features as non-authorizing', () => {
  const source = health();
  source.execution_features.future_feature = true;
  const profile = normalizeRuntimeProfile(source);
  assert.equal(profile.valid, true);
  assert.equal((profile.features as Record<string, unknown>).future_feature, undefined);
  assert.deepEqual(profile.issues, ['unknown-capability', 'unknown-feature']);
});

test('Cross-Platform Runtime fails closed on malformed critical health fields', () => {
  for (const mutate of [
    (h: ReturnType<typeof health>) => { h.status = 'broken'; },
    (h: ReturnType<typeof health>) => { h.platform = 'plan9'; },
    (h: ReturnType<typeof health>) => { h.capabilities = 'click'; },
    (h: ReturnType<typeof health>) => { h.switch_window_method = 'maybe'; },
    (h: ReturnType<typeof health>) => { h.screenshot_transport = 'carrier-pigeon'; },
    (h: ReturnType<typeof health>) => { h.ui_funnel = null; },
    (h: ReturnType<typeof health>) => { h.surfaces = { host: ['host:0'] }; },
    (h: ReturnType<typeof health>) => { h.auth = null; },
  ]) {
    const source = health();
    mutate(source as any);
    const profile = normalizeRuntimeProfile(source);
    assert.equal(profile.valid, false);
    assert.equal(evaluateRuntimeEndpoint(profile, '/click_mouse', { x: 0.5, y: 0.5 }).ok, false);
  }
});

test('Cross-Platform Runtime keeps screen and pixel-domain degradation non-critical', () => {
  const source = health();
  source.screen = { error: 'display unavailable' };
  source.pixel_domain = { pixel_domain: 'mystery' };
  const profile = normalizeRuntimeProfile(source);
  assert.equal(profile.valid, true);
  assert.equal(profile.screen, null);
  assert.equal(profile.pixelDomain, 'unknown');
  assert.ok(profile.issues.includes('screen-unavailable'));
  assert.ok(profile.issues.includes('invalid-pixel-domain'));
});

test('Cross-Platform Runtime bounds surface inventories and reports truncation', () => {
  const source = health();
  source.surfaces.host = Array.from({ length: RUNTIME_PROFILE_MAX_SURFACES + 1 }, (_, i) => `host:${i}`);
  const profile = normalizeRuntimeProfile(source);
  assert.equal(profile.valid, false);
  assert.equal(profile.surfaces.host.length, RUNTIME_PROFILE_MAX_SURFACES);
  assert.ok(profile.issues.includes('surface-list-truncated'));
});

test('Cross-Platform Runtime machine snapshots are defensive and reset is explicit', () => {
  const machine = new RuntimeProfileMachine();
  assert.equal(machine.snapshot(), null);
  const first = machine.update(health());
  first.surfaces.host.push(99);
  first.capabilities.push('admin');
  assert.deepEqual(machine.snapshot()?.surfaces.host, [0, 1]);
  assert.ok(!machine.snapshot()?.capabilities.includes('admin'));
  assert.equal(machine.getRevision(), 1);
  machine.reset();
  assert.equal(machine.snapshot(), null);
  assert.equal(machine.getRevision(), 2);
});

test('Cross-Platform Runtime validates declared host surfaces before dispatch', () => {
  const profile = normalizeRuntimeProfile(health());
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/click_mouse', { surface: 'host:0' }),
    { ok: true, surface: 'host:0' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/click_mouse', { surface: 'host:9' }),
    { ok: false, issue: 'surface-not-declared' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/click_mouse', { surface: 'web:0' }),
    { ok: false, issue: 'invalid-surface' },
  );
  profile.features.surface_routing = undefined;
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/click_mouse', { surface: 'host:0' }),
    { ok: false, issue: 'surface-feature-unavailable' },
  );
});

test('Cross-Platform Runtime distinguishes absent, unknown, and probed Android inventories', () => {
  const absent = health();
  absent.controllers = ['input', 'screen'];
  absent.surfaces.android = [];
  const absentProfile = normalizeRuntimeProfile(absent);
  assert.deepEqual(
    evaluateRuntimeEndpoint(absentProfile, '/scroll_page', { surface: 'android:emu-5554' }),
    { ok: false, issue: 'android-unavailable' },
  );

  const unknown = health();
  delete unknown.surfaces;
  delete unknown.controllers;
  const unknownProfile = normalizeRuntimeProfile(unknown);
  assert.equal(unknownProfile.surfaces.androidController, 'unknown');
  assert.equal(evaluateRuntimeEndpoint(unknownProfile, '/scroll_page', { surface: 'android:emu-5554' }).ok, true);

  const probed = health();
  probed.surfaces.android = [];
  const probedProfile = normalizeRuntimeProfile(probed);
  assert.deepEqual(
    evaluateRuntimeEndpoint(probedProfile, '/scroll_page', { surface: 'android:emu-5554' }),
    { ok: false, issue: 'surface-not-declared' },
  );
});

test('Cross-Platform Runtime restricts expected window identity to Windows host input', () => {
  const windows = normalizeRuntimeProfile(health());
  assert.deepEqual(
    evaluateRuntimeEndpoint(windows, '/click_mouse', { expected_window_id: 'win32:100' }),
    { ok: true, windowId: 'win32:100' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(windows, '/click_mouse', { expected_window_id: 'x11:100' }),
    { ok: false, issue: 'invalid-window-id' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(windows, '/click_mouse', { surface: 'android:emu-5554', expected_window_id: 'win32:100' }),
    { ok: false, issue: 'expected-window-unsupported' },
  );
  const linux = normalizeRuntimeProfile(health('linux'));
  assert.deepEqual(
    evaluateRuntimeEndpoint(linux, '/press_hotkey', { expected_window_id: 'x11:100' }),
    { ok: false, issue: 'expected-window-unsupported' },
  );
  windows.features.expected_window_identity = undefined;
  assert.deepEqual(
    evaluateRuntimeEndpoint(windows, '/type_text', { expected_window_id: 'win32:100' }),
    { ok: false, issue: 'expected-window-feature-unavailable' },
  );
});

test('Cross-Platform Runtime exact window switching requires family match and native method', () => {
  const linux = normalizeRuntimeProfile(health('linux'));
  assert.deepEqual(
    evaluateRuntimeEndpoint(linux, '/switch_window_by_id', { window_id: 'win32:100' }),
    { ok: false, issue: 'window-family-mismatch' },
  );
  linux.switchWindowMethod = 'hotkey_only';
  assert.deepEqual(
    evaluateRuntimeEndpoint(linux, '/switch_window_by_id', { window_id: 'x11:100' }),
    { ok: false, issue: 'window-switch-unavailable' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(linux, '/switch_window', { keyword: '' }),
    { ok: true },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(linux, '/switch_window', { keyword: 'Editor' }),
    { ok: false, issue: 'window-switch-unavailable' },
  );
});

test('Cross-Platform Runtime rejects unsupported Android input semantics', () => {
  const profile = normalizeRuntimeProfile(health());
  const surface = 'android:emu-5554';
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/click_mouse', { surface, modifiers: ['ctrl'] }),
    { ok: false, issue: 'android-modifiers-unsupported' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/drag_mouse', { surface, expected_geometry: { width: 1, height: 1 } }),
    { ok: false, issue: 'android-geometry-unsupported' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/type_text', { surface, verify_value: true }),
    { ok: false, issue: 'android-value-verification-unsupported' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/move_mouse', { surface }),
    { ok: false, issue: 'android-hover-unsupported' },
  );
});

test('Cross-Platform Runtime enforces Windows-only UI tree identity semantics', () => {
  const windows = normalizeRuntimeProfile(health());
  assert.equal(evaluateRuntimeEndpoint(windows, '/get_ui_tree', {
    source: 'tree', surface: 'host:0', window_id: 'win32:100',
  }).ok, true);
  assert.deepEqual(
    evaluateRuntimeEndpoint(windows, '/get_ui_tree', { source: 'ocr', surface: 'host:0' }),
    { ok: false, issue: 'ui-tree-surface-unsupported' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(windows, '/get_ui_tree', { source: 'tree', surface: 'android:emu-5554' }),
    { ok: false, issue: 'ui-tree-surface-unsupported' },
  );
  const linux = normalizeRuntimeProfile(health('linux'));
  assert.deepEqual(
    evaluateRuntimeEndpoint(linux, '/get_ui_tree', { source: 'tree', window_id: 'x11:100' }),
    { ok: false, issue: 'ui-tree-window-unsupported' },
  );
});

test('Cross-Platform Runtime atomic actions reuse verb and top-level identity gates', () => {
  const profile = normalizeRuntimeProfile(health());
  assert.equal(evaluateRuntimeEndpoint(profile, '/action', {
    verb: 'click_mouse',
    params: { surface: 'host:0', x: 0.5, y: 0.5 },
    expected_window_id: 'win32:100',
  }).ok, true);
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/action', {
      verb: 'click_mouse',
      params: { surface: 'android:emu-5554', modifiers: ['ctrl'] },
    }),
    { ok: false, issue: 'android-modifiers-unsupported' },
  );
  assert.deepEqual(
    evaluateRuntimeEndpoint(profile, '/action', { verb: 'hover', params: {} }),
    { ok: false, issue: 'invalid-atomic-verb' },
  );
});

test('Cross-Platform Runtime leaves unknown endpoints on the legacy path', () => {
  const profile = normalizeRuntimeProfile(health());
  profile.valid = false;
  assert.deepEqual(evaluateRuntimeEndpoint(profile, '/future_endpoint', {}), { ok: true });
});
