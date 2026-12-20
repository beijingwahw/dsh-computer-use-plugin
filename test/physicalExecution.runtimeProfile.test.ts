import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import { D7PhysicalHostPort } from '../src/physicalExecution/d7HostPort.ts';
import { Config } from '../src/config.ts';

function healthPayload(platform: 'win32' | 'linux' | 'darwin' = 'win32') {
  return {
    status: 'ok',
    version: '0.10.0',
    platform,
    python: '3.12.0',
    screen: { width: 1920, height: 1080 },
    capabilities: ['click', 'type', 'scroll', 'hotkey', 'drag', 'screenshot', 'ui_tree', 'switch_window'],
    switch_window_method: 'native',
    ui_funnel: {
      l1_tree: 'available',
      l2_ocr: 'available',
      l3_vlm: 'disabled',
      l3_arbitration_enabled: false,
    },
    screenshot_transport: 'base64',
    execution_features: {
      surface_routing: true,
      pointer_modifiers: true,
      expected_geometry: true,
      expected_window_identity: true,
      display_selection: true,
      atomic_deadline: true,
      atomic_dry_run: true,
      ui_tree_source: true,
      ui_tree_surface: true,
      uia_value_verification: true,
      effective_hotkey_snapshot: true,
    },
    surfaces: {
      host: ['host:0'],
      android: ['android:emu-5554'],
      android_probed: true,
    },
    controllers: ['input', 'screen', 'funnel', 'window', 'android'],
    pixel_domain: { pixel_domain: 'physical', achieved: true },
    auth: {
      pid_attestation: true,
      capability_token: true,
      attestation_mode: platform === 'win32' ? 'win_kernel' : 'proc_status',
    },
  };
}

async function mockService(initialHealth: unknown = healthPayload()) {
  let health = initialHealth;
  const requests: Array<{ method: string; path: string; body: unknown }> = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ method: req.method ?? '?', path: req.url ?? '?', body });
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && req.url === '/v1/health') {
        res.end(JSON.stringify({ status: 'success', data: health, latency_ms: 0 }));
        return;
      }
      res.end(JSON.stringify({
        status: 'success',
        data: req.url === '/v1/click_mouse'
          ? { pixel: { x: 0, y: 0 }, screen: { width: 1920, height: 1080 } }
          : { transport: 'base64' },
        latency_ms: 0,
      }));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    setHealth: (next: unknown) => { health = next; },
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

function adapterFor(baseUrl: string, runtimeProfile?: boolean): PhysicalExecutionAdapterImpl {
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({
    baseUrl,
    timeoutMs: 1000,
    keyPath: '',
    enableAuth: false,
    ...(runtimeProfile !== undefined ? { runtimeProfile } : {}),
  });
  return adapter;
}

test('guarded Edit requests use dedicated routes and refuse unadvertised, mismatched and legacy input', async t => {
  const service = await mockService();
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  const windowId = 'win32:67';
  const fields = [{ label: 'City', box: [10, 20, 134, 52] as [number, number, number, number], expected: 'Oslo' }];
  const args = { text: 'Oslo', expectedWindowId: windowId, expectedField: 'a'.repeat(64), verifyValue: true };
  assert.equal((await adapter.inspectFields(windowId, fields)).ok, false);
  assert.equal((await adapter.typeText(args)).ok, false);
  assert.equal(service.requests.some(r => r.method === 'POST'), false);
  const health = healthPayload();
  service.setHealth({ ...health, execution_features: { ...health.execution_features, guarded_edit: true } });
  assert.equal((await adapter.inspectFields(windowId, fields)).ok, true);
  assert.equal((await adapter.typeText(args)).ok, true);
  for (const patch of [{ clearFirst: true }, { verifyValue: false }, { surface: 'host:1' },
    { surface: 'android:emu-5554' }, { expectedWindowId: undefined }, { expectedField: '' }]) {
    assert.equal((await adapter.typeText({ ...args, ...patch })).ok, false);
  }
  const sent = service.requests.filter(r => r.method === 'POST');
  assert.deepEqual(sent.map(r => r.path), ['/v1/inspect_fields', '/v1/type_field']);
  assert.deepEqual(sent[0].body, { expected_window_id: windowId, fields });
  assert.deepEqual(sent[1].body, { expected_window_id: windowId, text: 'Oslo', clear_first: false,
    dry_run: false, verify_value: true, expected_field: args.expectedField });
});

test('anchored requests require a new capability on inspection and on the final dispatch', async t => {
  const health = healthPayload();
  const manifest = { ...health.execution_features, guarded_edit: true };
  const service = await mockService({ ...health, execution_features: manifest });
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  const id = 'win32:12';
  const anchor = { label: 'Town', side: 'right' as const, box: [1, 15, 35, 35] as [number,number,number,number] };
  const fields = [{ label: '', expected: 'Oslo', box: [40, 15, 180, 35] as [number,number,number,number], anchor }];
  const args = { text: 'Oslo', expectedWindowId: id, expectedField: 'b'.repeat(64), verifyValue: true, expectedAnchor: anchor };
  assert.equal((await adapter.inspectFields(id, fields)).ok, false);
  assert.equal((await adapter.typeText(args)).ok, false);
  service.setHealth({ ...health, execution_features: { ...manifest, guarded_edit_anchor: true } });
  assert.equal((await adapter.typeText({ ...args, expectedField: undefined })).ok, false);
  assert.equal((await adapter.inspectFields(id, fields)).ok, true);
  assert.equal((await adapter.typeText(args)).ok, true);
  const posts = service.requests.filter(r => r.method === 'POST');
  assert.deepEqual(posts.map(p => p.path), ['/v1/inspect_fields', '/v1/type_field']);
  assert.deepEqual(posts[0].body, { expected_window_id: id, fields });
  assert.deepEqual(posts[1].body, { text: 'Oslo', expected_window_id: id, expected_field: args.expectedField,
    expected_anchor: anchor, verify_value: true, clear_first: false, dry_run: false });
});

test('Cross-Platform Runtime default off still negotiates the dispatch fence', async t => {
  const service = await mockService();
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl);
  const result = await adapter.clickMouse({ x: 0.5, y: 0.5 });
  assert.equal(result.ok, true);
  assert.deepEqual(service.requests.map(request => request.path), ['/v1/health', '/v1/click_mouse']);
  assert.equal(adapter.runtimeProfile(), null);
});

test('Cross-Platform Runtime opt-in lazily probes health before first profiled dispatch', async t => {
  const service = await mockService();
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  const result = await adapter.clickMouse({ x: 0.5, y: 0.5 });
  assert.equal(result.ok, true);
  assert.deepEqual(service.requests.map(request => request.path), ['/v1/health', '/v1/click_mouse']);
  assert.equal(adapter.runtimeProfile()?.valid, true);
  assert.equal(adapter.runtimeProfile()?.platform, 'win32');
});

test('Cross-Platform Runtime rejects unsupported Android semantics before POST', async t => {
  const service = await mockService();
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  const result = await adapter.clickMouse({
    x: 0.5,
    y: 0.5,
    surface: 'android:emu-5554',
    modifiers: ['ctrl'],
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.kind, 'invalid_args');
  assert.equal(result.error.delivery, 'not_sent');
  assert.match(result.error.detail, /android-modifiers-unsupported/);
  assert.deepEqual(service.requests.map(request => request.path), ['/v1/health']);
});

test('Cross-Platform Runtime malformed health fails closed without dispatch', async t => {
  const service = await mockService({ ...healthPayload(), platform: 'plan9' });
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  const result = await adapter.clickMouse({ x: 0.5, y: 0.5 });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.error.kind, 'invalid_state');
  assert.equal(result.error.delivery, 'not_sent');
  assert.match(result.error.detail, /invalid-profile/);
  assert.deepEqual(service.requests.map(request => request.path), ['/v1/health']);
});

test('Cross-Platform Runtime health refresh replaces profile and reset clears it', async t => {
  const service = await mockService();
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  assert.equal((await adapter.health()).ok, true);
  assert.equal(adapter.runtimeProfile()?.platform, 'win32');
  service.setHealth(healthPayload('linux'));
  assert.equal((await adapter.health(true)).ok, true);
  assert.equal(adapter.runtimeProfile()?.platform, 'linux');
  assert.equal(adapter.runtimeProfile()?.windowFamily, 'x11');
  adapter.reset();
  assert.equal(adapter.runtimeProfile(), null);
});

test('Cross-Platform Runtime leaves unknown endpoints on the legacy no-health path', async t => {
  const service = await mockService();
  t.after(service.close);
  const adapter = adapterFor(service.baseUrl, true);
  const result = await (adapter as any).call('/future_endpoint', { value: 1 });
  assert.equal(result.ok, true);
  assert.deepEqual(service.requests.map(request => request.path), ['/v1/future_endpoint']);
});

test('D7PhysicalHostPort passes runtimeProfile through its lazy adapter config', async t => {
  const service = await mockService();
  t.after(service.close);
  const host = new D7PhysicalHostPort({
    adapter: { runtimeProfile: true, enableAuth: false, timeoutMs: 1000 },
    syncCapabilityOnStartup: false,
  });
  t.mock.method(host.manager, 'start', async () => ({
    ok: true,
    baseUrl: service.baseUrl,
    keyPath: 'unused-runtime-profile-key',
    mmapDir: 'unused-runtime-profile-shots',
    processPid: null,
  }));
  t.mock.method(host.manager, 'dispose', async () => {});
  t.after(() => host.dispose());
  const result = await host.execute({
    kind: 'click_mouse',
    args: { x: 0.5, y: 0.5 },
    rationale: 'runtime profile integration',
  });
  assert.equal(result.status, 'success');
  assert.deepEqual(service.requests.map(request => request.path), ['/v1/health', '/v1/click_mouse']);
});

test('physicalRuntimeProfile config defaults false and rejects non-boolean values', () => {
  const resolve = Config as unknown as (input?: Record<string, unknown>) => Record<string, unknown>;
  assert.equal(resolve({}).physicalRuntimeProfile, false);
  assert.equal(resolve({ physicalRuntimeProfile: true }).physicalRuntimeProfile, true);
  assert.throws(() => resolve({ physicalRuntimeProfile: 'yes' }), /expected boolean/);
});
