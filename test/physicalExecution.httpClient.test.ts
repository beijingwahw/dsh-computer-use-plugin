// test/physicalExecution.httpClient.test.ts
// W6R-A6 定向单测：microFetch 统一请求入口的两项防御加固 ——
//   1. 防重放配套：每个请求必带 X-Request-Id（缺席注入 randomUUID、在场不覆盖）
//   2. 401 识别：Python 端认证失败自 HTTP 200 改 401（错误信封 JSON 结构不变）
//      ⇒ kind='unauthorized' + 密钥/时钟偏移类清晰提示；非 401 的非 2xx 仍走
//      transport_error（原语义回归守护）
//
// ΑΩ-R3 追加：UDS（http+unix://）传输全兑现 —— 可注入 fake fetch/dispatcher
// 离线验证（不依赖真 socket）：(a) UDS 基址走 undici 路径且 socketPath 正确；
// (b) 宿主桥最优先；(c) undici 不可用 ⇒ 诚实 transport_error（undici-unavailable）。
//
// 测试形态：node:http 本地 mock 服务（127.0.0.1:0 临时端口）—— 不依赖真实
// Python 服务（那由 physicalExecution.adapter.http.test.ts 按 skip 闸门负责），
// 本文件只测 TS 客户端自身的协议行为。
import { test, mock, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getEventListeners } from 'node:events';
import { createServer, type Server } from 'node:http';
import { microFetch, setUndiciBridge, type HttpClientConfig } from '../src/physicalExecution/httpClient.ts';
import { PhysicalErrorKind, type PhysicalError, type Result } from '../src/physicalExecution/contracts.ts';
import { PhysicalExecutionAdapterImpl } from '../src/physicalExecution/adapter.ts';
import { PhysicalActionRouterImpl } from '../src/physicalExecution/router.ts';

import { TaskDeadline } from '../src/taskDeadline.ts';
import { isPhysicalInput } from '../src/ioMutex.ts';

test('the input budget covers every HID route, excluding diagnostics and cleanup', () => {
  for (const verb of ['click', 'move', 'drag', 'scroll', 'hotkey', 'type_text']) {
    assert.equal(isPhysicalInput('/v1/hid/' + verb + '/?trace=1'), true, verb);
    assert.equal(isPhysicalInput('hid/' + verb), true, verb);
  }
  for (const path of ['click', '/v1/hid/status', '/release_hold', '/health?next=/hid/click', '/diagnostics/move']) {
    assert.equal(isPhysicalInput(path), false, path);
  }
});

test('a serialization error is explicitly unsent', async t => {
  const { config, server, recorded } = await startMock(() => ({ status: 500, body: '' }));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const result = await microFetch(config, '/hid/click', {
    body: { toJSON() { throw new Error('cannot encode input'); } },
  });
  assert.ok(!result.ok);
  assert.equal(result.error.delivery, 'not_sent');
  assert.equal(recorded.length, 0);
});

test('the last send guard checks the task clock after body serialization and still permits release', async () => {
  const { config, server, recorded } = await startMock(() => ({
    status: 200, body: JSON.stringify({ status: 'success', data: {} }),
  }));
  let elapsed = 0;
  const deadline = new TaskDeadline(10_000, () => elapsed);
  try {
    await deadline.dispatch(async () => {
      const result = await microFetch(config, '/action/?trace=1', {
        body: { toJSON() { elapsed = 10_001; return {}; } },
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.kind, PhysicalErrorKind.CLIENT_TIMEOUT);
      assert.equal(result.error.delivery, 'not_sent');
      assert.equal(deadline.expiredAt, 'input-preflight');
      await microFetch(config, '/release_hold', { body: {} });
    });
    assert.deepEqual(recorded.map(req => req.path), ['/v1/release_hold']);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

/** mock 服务：可编程响应 + 请求头录像（每请求一条，含 X-Request-Id） */
interface Recorded {
  method: string;
  path: string;
  requestId: string | undefined;
  dispatchFence: string | undefined;
  requiredFeatures?: string;
  dispatchBudgetMs?: number;
}

async function startMock(
  respond: (req: Recorded, body: string) => { status: number; body: string },
): Promise<{ server: Server; recorded: Recorded[]; config: HttpClientConfig }> {
  const recorded: Recorded[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      recorded.push({
        method: req.method ?? '?',
        path: req.url ?? '?',
        requestId: req.headers['x-request-id'] as string | undefined,
        dispatchFence: req.headers['x-dispatch-fence'] as string | undefined,
        ...(req.headers['x-dispatch-budget-ms'] ? { dispatchBudgetMs: Number(req.headers['x-dispatch-budget-ms']) } : {}),
        ...(req.headers['x-required-features'] ? { requiredFeatures: String(req.headers['x-required-features']) } : {}),
      });
      const r = respond(
        recorded[recorded.length - 1],
        Buffer.concat(chunks).toString('utf-8'),
      );
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(r.body);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { server, recorded, config: { baseUrl: `http://127.0.0.1:${port}/v1`, defaultTimeoutMs: 3000 } };
}

async function startStalledBody(status: number): Promise<{
  server: Server;
  config: HttpClientConfig;
  recorded: Recorded[];
}> {
  const recorded: Recorded[] = [];
  const server = createServer((req, res) => {
    recorded.push({ method: req.method ?? '?', path: req.url ?? '?', requestId: undefined, dispatchFence: undefined });
    req.resume();
    req.on('end', () => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.flushHeaders();
      res.socket?.setTimeout(0);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    server,
    config: { baseUrl: `http://127.0.0.1:${port}/v1`, defaultTimeoutMs: 3000 },
    recorded,
  };
}

async function within<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`did not settle within ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Each request waits for an explicit release. Joining after the first POST
// has reached the server exercises an active transfer, not just one JS turn.
const frameA = Buffer.from('frame A').toString('base64');
const frameB = Buffer.from('frame B').toString('base64');
type OcrReply = Awaited<ReturnType<PhysicalExecutionAdapterImpl['ocrImage']>>;

async function openOcrEndpoint(t: TestContext) {
  const posts: Array<{ image: string; reply(label: string, fail?: boolean): void; closed: Promise<void> }> = [];
  const arrivals = new Map<number, () => void>();
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/v1/ocr_image');
      const { image_base64: image } = JSON.parse(body);
      assert.deepEqual(JSON.parse(body), { image_base64: image });
      const closed = new Promise<void>(resolve => res.once('close', resolve));
      const index = posts.push({
        image, closed,
        reply(label, fail = false) {
          const data = {
            image_sha256: createHash('sha256').update(Buffer.from(image, 'base64')).digest('hex'),
            width: 100, height: 80,
            elements: [{ source: 'L2-ocr', name: label, role: 'text', score: 0.9,
              rect: { x: 0.25, y: 0.5, width: 0.5, height: 0.15 } }],
          };
          res.end(JSON.stringify(fail
            ? { status: 'failure', error: { kind: 'invalid_args', detail: label }, latency_ms: 1 }
            : { status: 'success', data, latency_ms: 1 }));
        },
      }) - 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.flushHeaders();
      arrivals.get(index)?.();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    const stopped = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await stopped;
  });
  const config = { baseUrl: 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/v1',
    timeoutMs: 10_000, keyPath: '', enableAuth: false };
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure(config);
  const arrival = async (index: number) => {
    if (!posts[index]) await within(new Promise<void>(resolve => arrivals.set(index, resolve)));
    return posts[index]!;
  };
  const read = (imageBase64 = frameA, signal?: AbortSignal) => adapter.ocrImage({ imageBase64, signal });
  return { posts, arrival, config, adapter, read };
}

function validOcr(reply: OcrReply, label: string) {
  assert.ok(reply.ok);
  assert.equal(reply.value.elements[0].name, label);
  return reply.value;
}

function cancelledOcr(reply: OcrReply) {
  assert.ok(!reply.ok);
  assert.equal(reply.error.kind, PhysicalErrorKind.CLIENT_TIMEOUT);
}

test('OCR HTTP: a clone failure settles all readers and allows a fresh request', async t => {
  const { read, arrival } = await openOcrEndpoint(t);
  const readers = Promise.all([read(), read()]);
  const post = await arrival(0);
  const clone = t.mock.method(globalThis, 'structuredClone', () => { throw new RangeError('fixture'); });
  post.reply('nested');
  const replies = await within(readers);
  clone.mock.restore();
  for (const reply of replies) {
    assert.equal(reply.ok, false);
    assert.equal(reply.error.kind, PhysicalErrorKind.INTERNAL_ERROR);
  }
  const retry = read();
  (await arrival(1)).reply('ok');
  validOcr(await retry, 'ok');
});

test('OCR HTTP: five concurrent identical reads use one POST, with private results and no completed cache', async t => {
  const { read, posts, arrival } = await openOcrEndpoint(t);
  const first = read();
  const original = await arrival(0);
  const others = Array.from({ length: 4 }, () => read());
  const different = read(frameB);
  const second = await arrival(1);
  assert.equal(second.image, frameB);
  second.reply('other');
  validOcr(await within(different), 'other');
  original.reply('shared');
  const responses = await within(Promise.all([first, ...others]));
  const copies = responses.map(r => validOcr(r, 'shared'));
  assert.equal(posts.length, 2);
  assert.equal(new Set(responses).size, responses.length);
  assert.equal(new Set(copies).size, responses.length);
  copies[0].elements[0].name = 'changed';
  copies[0].elements[0].rect.x = 0;
  copies[0].elements.length = 0;
  for (const copy of copies.slice(1)) {
    assert.equal(copy.elements[0].name, 'shared');
    assert.equal(copy.elements[0].rect.x, 0.25);
  }
  const fresh = read();
  (await arrival(2)).reply('fresh');
  validOcr(await within(fresh), 'fresh');
  assert.deepEqual(posts.map(p => p.image), [frameA, frameB, frameA]);
});

test('OCR HTTP: cancelling the first reader leaves peers live and pre-aborted calls never subscribe', async t => {
  const { read, posts, arrival } = await openOcrEndpoint(t);
  const first = new AbortController(), peer = new AbortController();
  cancelledOcr(await read(frameB, AbortSignal.abort()));
  const abandoned = read(frameA, first.signal);
  const original = await arrival(0);
  const live = read(frameA, peer.signal);
  const plain = read();
  first.abort(new Error('caller left'));
  cancelledOcr(await within(abandoned));
  assert.equal(getEventListeners(first.signal, 'abort').length, 0);
  original.reply('retained');
  for (const reply of await within(Promise.all([live, plain]))) validOcr(reply, 'retained');
  assert.equal(getEventListeners(peer.signal, 'abort').length, 0);
  assert.deepEqual(posts.map(p => p.image), [frameA]);
});

test('OCR HTTP: last cancellation closes the held response and cannot poison a same-frame retry', async t => {
  const { read, posts, arrival } = await openOcrEndpoint(t);
  const one = new AbortController(), two = new AbortController();
  const first = read(frameA, one.signal);
  const original = await arrival(0);
  const second = read(frameA, two.signal);
  const third = read(frameA, two.signal);
  one.abort();
  two.abort();
  // Retry immediately, before the old transport can deliver its failure.
  const retry = read();
  for (const response of await within(Promise.all([first, second, third]))) cancelledOcr(response);
  await within(original.closed);
  const joined = read();
  (await arrival(1)).reply('retried');
  for (const reply of await within(Promise.all([retry, joined]))) validOcr(reply, 'retried');
  assert.equal(posts.length, 2);
  for (const ctrl of [one, two]) assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
});

test('OCR HTTP: shared failure is isolated per caller and retires before a new request', async t => {
  const { read, posts, arrival } = await openOcrEndpoint(t);
  const first = read();
  const second = read();
  (await arrival(0)).reply('invalid frame', true);
  const [a,b] = await within(Promise.all([first,second]));
  assert.ok(!a.ok && !b.ok);
  assert.equal(a.error.kind, PhysicalErrorKind.INVALID_ARGS);
  assert.notEqual(a.error, b.error);
  a.error.detail = 'private';
  assert.equal(b.error.detail, 'invalid frame');
  const retry = read();
  (await arrival(1)).reply('current');
  validOcr(await within(retry), 'current');
  assert.equal(posts.length, 2);
});

test('OCR HTTP: a retired request cannot cross the initial asynchronous configuration barrier', async t => {
  const { adapter, read, config, posts, arrival } = await openOcrEndpoint(t);
  const first = read(frameA);
  const peer = read(frameA);
  adapter.configure(config);
  for (const response of await within(Promise.all([first, peer]))) cancelledOcr(response);
  const live = read(frameB);
  const post = await arrival(0);
  assert.equal(post.image, frameB);
  post.reply('new');
  validOcr(await within(live), 'new');
  assert.equal(posts.length, 1);
});

for (const change of ['instance','configure','reset'] as const) {
  test('OCR HTTP: old work and new work are isolated across ' + change, async t => {
    const { read, posts, arrival, adapter, config } = await openOcrEndpoint(t);
    const first = read();
    const original = await arrival(0);
    const next = change === 'instance' ? new PhysicalExecutionAdapterImpl() : adapter;
    if (change === 'reset') next.reset();
    // Reuse even the endpoint and image. A separate adapter generation must
    // own its request regardless of the older generation's completion order.
    next.configure(config);
    const fresh = next.ocrImage({ imageBase64: frameA });
    const current = await arrival(1);
    if (change === 'instance') {
      original.reply('old');
      validOcr(await within(first), 'old');
    } else {
      cancelledOcr(await within(first));
      await within(original.closed);
    }
    const joined = next.ocrImage({ imageBase64: frameA });
    current.reply('new');
    for (const reply of await within(Promise.all([fresh,joined]))) validOcr(reply, 'new');
    assert.deepEqual(posts.map(p => p.image), [frameA,frameA]);
  });
}

const CURRENT_EXECUTION_FEATURES = {
  double_click: true,
  pointer_modifiers: true,
  expected_geometry: true,
  expected_window_identity: true,
  region_hash_v2: true,
  frame_evidence_hash: true,
  surface_routing: true,
  display_selection: true,
  atomic_dry_run: true,
  atomic_deadline: true,
  effective_hotkey_snapshot: true,
  ui_tree_source: true,
  ui_tree_surface: true,
  uia_value_verification: true,
};

test('adapter click payload preserves explicit double-click and omits the legacy default', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '0.9.0', execution_features: CURRENT_EXECUTION_FEATURES },
      }) };
    }
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{"click_count":2}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({
    baseUrl: config.baseUrl,
    timeoutMs: config.defaultTimeoutMs,
    keyPath: '',
    enableAuth: false,
  });
  try {
    const single = await adapter.clickMouse({ x: 0.25, y: 0.75 });
    assert.equal(single.ok, true);
    const double = await adapter.clickMouse({ x: 0.25, y: 0.75, clickCount: 2 });
    assert.equal(double.ok, true);
    assert.deepEqual(bodies, [
      { x: 0.25, y: 0.75, button: 'left', dry_run: false },
      { x: 0.25, y: 0.75, button: 'left', click_count: 2, dry_run: false },
    ]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('screenshot preflight is mandatory on both endpoints and travels only with primary geometry', async () => {
  const bodies: any[] = [];
  let enabled = false;
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') return { status: 200, body: JSON.stringify({
      status: 'success', data: { status: 'ok', version: '0.10.0',
        execution_features: { ...CURRENT_EXECUTION_FEATURES, click_frame_check: enabled } },
    }) };
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  const expectedClickFrame = 'cd'.repeat(16);
  const expectedGeometry = { width: 800, height: 640 };
  const click = { x: .25, y: .55, expectedGeometry, expectedClickFrame };
  const atomic = { verb: 'click_mouse' as const, params: { x: .25, y: .55, expected_click_frame: expectedClickFrame }, expectedGeometry };
  try {
    for (const result of [await adapter.clickMouse(click), await adapter.atomicAction(atomic)]) {
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.delivery, 'not_sent');
        assert.match(result.error.detail, /click_frame_check/);
      }
    }
    enabled = true;
    for (const result of [
      await adapter.clickMouse({ ...click, surface: 'host:0' }),
      await adapter.clickMouse({ ...click, expectedGeometry: undefined }),
      await adapter.clickMouse({ ...click, expectedClickFrame: 'invalid' }),
      await adapter.atomicAction({ ...atomic, expectedGeometry: undefined }),
      await adapter.atomicAction({ ...atomic, verb: 'scroll_page' }),
      await adapter.atomicAction({ ...atomic, params: { ...atomic.params, expected_click_frame: null } }),
    ]) assert.equal(result.ok, false);
    assert.equal(bodies.length, 0);
    assert.equal((await adapter.clickMouse(click)).ok, true);
    assert.equal((await adapter.atomicAction(atomic)).ok, true);
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].expected_click_frame, expectedClickFrame);
    assert.equal(bodies[1].params.expected_click_frame, expectedClickFrame);
    assert.deepEqual(bodies[0].expected_geometry, expectedGeometry);
    assert.deepEqual(bodies[1].expected_geometry, expectedGeometry);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('guarded control clicks require service support and an exact token on the wire', async () => {
  const writes: Array<Record<string, unknown>> = [];
  let capable = false;
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') return { status: 200, body: JSON.stringify({
      status: 'success', data: { status: 'ok', version: '0.10.0',
        execution_features: { ...CURRENT_EXECUTION_FEATURES, ...(capable ? { expected_control_identity: true } : {}) } },
    }) };
    writes.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  const args = { x: .2, y: .3, expectedControlToken: 'a'.repeat(64), expectedWindowId: 'win32:100' };
  try {
    for (const change of [{}, { expectedWindowId: undefined }, { expectedControlToken: 'bad' }, { clickCount: 2 as const }]) {
      const result = await adapter.clickMouse({ ...args, ...change });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error.delivery, 'not_sent');
    }
    assert.equal(writes.length, 0);
    capable = true;
    assert.equal((await adapter.clickMouse(args)).ok, true);
    assert.deepEqual(writes, [{ x: .2, y: .3, button: 'left', dry_run: false,
      expected_control_token: args.expectedControlToken, expected_window_id: args.expectedWindowId }]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter serializes expected window identity and preserves omission for legacy callers', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES },
      }) };
    }
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    assert.equal((await adapter.clickMouse({ x: 0.25, y: 0.75, expectedWindowId: 'win32:100' })).ok, true);
    assert.equal((await adapter.clickMouse({ x: 0.25, y: 0.75 })).ok, true);
    assert.equal((await adapter.atomicAction({
      verb: 'click_mouse', params: { x: 0.25, y: 0.75 }, expectedWindowId: 'win32:100',
    })).ok, true);
    assert.equal((await adapter.atomicAction({ verb: 'click_mouse', params: { x: 0.25, y: 0.75 } })).ok, true);
    assert.equal(bodies[0]?.expected_window_id, 'win32:100');
    assert.equal(Object.hasOwn(bodies[1]!, 'expected_window_id'), false);
    assert.equal((bodies[2]?.params as Record<string, unknown>).expected_window_id, 'win32:100');
    assert.equal(Object.hasOwn((bodies[3]?.params as Record<string, unknown>), 'expected_window_id'), false);
    assert.equal(Object.hasOwn(bodies[2]!, 'expected_window_id'), false);
    assert.equal((await adapter.typeText({ text: 'hello', clearFirst: true, expectedWindowId: 'win32:100' })).ok, true);
    assert.equal((await adapter.typeText({ text: 'hello', clearFirst: true })).ok, true);
    assert.equal((await adapter.atomicAction({
      verb: 'type_text', params: { text: 'hello', clear_first: true }, expectedWindowId: 'win32:100',
    })).ok, true);
    assert.equal((await adapter.atomicAction({
      verb: 'type_text', params: { text: 'hello', clear_first: true },
    })).ok, true);
    assert.deepEqual(bodies[4], { text: 'hello', clear_first: true, dry_run: false, expected_window_id: 'win32:100' });
    assert.deepEqual(bodies[5], { text: 'hello', clear_first: true, dry_run: false });
    assert.equal((bodies[6]?.params as Record<string, unknown>).expected_window_id, 'win32:100');
    assert.equal(Object.hasOwn((bodies[7]?.params as Record<string, unknown>), 'expected_window_id'), false);
    assert.equal(Object.hasOwn(bodies[6]!, 'expected_window_id'), false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

const WINDOW_ID_ORDINARY_CALLS: Array<{
  name: string;
  call: (adapter: PhysicalExecutionAdapterImpl, expectedWindowId?: string) => Promise<Result<unknown, PhysicalError>>;
  legacyBody: Record<string, unknown>;
}> = [
  {
    name: 'drag',
    call: (adapter, expectedWindowId) => adapter.dragMouse({
      start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 },
      ...(expectedWindowId !== undefined ? { expectedWindowId } : {}),
    } as Parameters<PhysicalExecutionAdapterImpl['dragMouse']>[0]),
    legacyBody: { start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 }, dry_run: false },
  },
  {
    name: 'hotkey',
    call: (adapter, expectedWindowId) => adapter.pressHotkey({
      keys: ['ctrl', 's'],
      ...(expectedWindowId !== undefined ? { expectedWindowId } : {}),
    } as Parameters<PhysicalExecutionAdapterImpl['pressHotkey']>[0]),
    legacyBody: { keys: ['ctrl', 's'], dry_run: false },
  },
];

for (const action of WINDOW_ID_ORDINARY_CALLS) {
  test(`#505 adapter ordinary ${action.name} serializes identity and preserves the omitted body`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { server, config } = await startMock((req, body) => req.path === '/v1/health'
      ? { status: 200, body: JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES,
      } }) }
      : (bodies.push(JSON.parse(body)), { status: 200, body: '{"status":"success","data":{}}' }));
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    try {
      assert.equal((await action.call(adapter, 'win32:100')).ok, true);
      assert.equal((await action.call(adapter)).ok, true);
      assert.deepEqual(bodies, [
        { ...action.legacyBody, expected_window_id: 'win32:100' },
        action.legacyBody,
      ]);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

for (const verb of ['drag_mouse', 'press_hotkey'] as const) {
  test(`#505 atomic ${verb} accepts identity and preserves it inside params`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const { server, config } = await startMock((req, body) => req.path === '/v1/health'
      ? { status: 200, body: JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES,
      } }) }
      : (bodies.push(JSON.parse(body)), { status: 200, body: '{"status":"success","data":{}}' }));
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    const params = verb === 'drag_mouse'
      ? { start: { x: 0.2, y: 0.3 }, end: { x: 0.8, y: 0.9 }, modifiers: ['ctrl'], surface: 'host:1' }
      : { keys: ['ctrl', 's'], surface: 'host:1' };
    try {
      const result = await adapter.atomicAction({ verb, params, expectedWindowId: 'win32:100' });
      assert.equal(result.ok, true);
      assert.equal(bodies.length, 1);
      assert.deepEqual(bodies[0]?.params, { ...params, expected_window_id: 'win32:100' });
      assert.equal(Object.hasOwn(bodies[0]!, 'expected_window_id'), false, 'atomic identity belongs inside params');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

for (const verb of ['scroll_page', 'move_mouse']) {
  test(`#505 atomic ${verb} still rejects window identity before POST`, async () => {
    const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
      ? { status: 200, body: JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES,
      } }) }
      : { status: 200, body: '{"status":"success","data":{}}' });
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    try {
      const result = await adapter.atomicAction({
        verb: verb as 'scroll_page', params: { direction: 'down', amount: 1 }, expectedWindowId: 'win32:100',
      });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, PhysicalErrorKind.INVALID_ARGS);
        assert.equal(result.error.delivery, 'not_sent');
      }
      assert.equal(recorded.filter(r => r.method === 'POST').length, 0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

for (const placement of ['outer', 'params'] as const) {
  test(`#505 Android atomic hotkey rejects host identity supplied in ${placement} before POST`, async () => {
    const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
      ? { status: 200, body: JSON.stringify({ status: 'success', data: {
        status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES,
      } }) }
      : { status: 200, body: '{"status":"success","data":{}}' });
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    const params: Record<string, unknown> = { keys: ['enter'], surface: 'android:emulator-5554' };
    if (placement === 'params') params.expected_window_id = 'win32:100';
    try {
      const result = await adapter.atomicAction({
        verb: 'press_hotkey', params,
        ...(placement === 'outer' ? { expectedWindowId: 'win32:100' } : {}),
      });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, PhysicalErrorKind.INVALID_ARGS);
        assert.equal(result.error.delivery, 'not_sent');
      }
      assert.equal(recorded.filter(r => r.method === 'POST').length, 0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

test('adapter ordinary and atomic hotkeys send the approved effective-key snapshot', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES },
      }) };
    }
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const guarded = await adapter.pressHotkey({ keys: ['v'], expectedEffectiveKeys: ['v', 'ctrl'] });
    const ordinaryLegacy = await adapter.pressHotkey({ keys: ['v'] });
    const atomicGuarded = await adapter.atomicAction({
      verb: 'press_hotkey', params: { keys: ['v'] }, expectedEffectiveKeys: ['v', 'ctrl'],
    });
    const atomicLegacy = await adapter.atomicAction({ verb: 'press_hotkey', params: { keys: ['v'] } });
    assert.equal(guarded.ok, true);
    assert.equal(ordinaryLegacy.ok, true);
    assert.equal(atomicGuarded.ok, true);
    assert.equal(atomicLegacy.ok, true);
    assert.deepEqual(bodies[0]?.expected_effective_keys, ['v', 'ctrl']);
    assert.equal(Object.hasOwn(bodies[1]!, 'expected_effective_keys'), false);
    assert.deepEqual(bodies[2]?.expected_effective_keys, ['v', 'ctrl']);
    assert.equal(Object.hasOwn(bodies[3]!, 'expected_effective_keys'), false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter rejects Android UIA value verification before health or dispatch', async () => {
  const { server, recorded, config } = await startMock(() => ({ status: 200, body: '{"status":"success","data":{}}' }));
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const ordinary = await adapter.typeText({ text: 'x', surface: 'android:emulator-5554', verifyValue: true });
    const atomic = await adapter.atomicAction({
      verb: 'type_text', params: { text: 'x', surface: 'android:emulator-5554', verify_value: true },
    });
    for (const result of [ordinary, atomic]) {
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, PhysicalErrorKind.INVALID_ARGS);
        assert.equal(result.error.delivery, 'not_sent');
        assert.match(result.error.detail, /UIA|verify_value/);
      }
    }
    assert.equal(recorded.some(row => row.path === '/v1/health'), false);
    assert.equal(recorded.filter(row => row.method === 'POST').length, 0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter ordinary UIA value verification serializes the explicit request', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let healthReads = 0;
  const { server, config } = await startMock((req, body) => req.path === '/v1/health'
    ? (healthReads++, { status: 200, body: JSON.stringify({ status: 'success', data: {
      status: 'ok', version: '0.10.0', execution_features: CURRENT_EXECUTION_FEATURES,
    } }) })
    : (bodies.push(JSON.parse(body)), { status: 200, body: '{"status":"success","data":{"typed_chars":5}}' }));
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.typeText({ text: 'hello', verifyValue: true });
    assert.equal(result.ok, true);
    assert.equal(healthReads, 1);
    assert.deepEqual(bodies, [{ text: 'hello', clear_first: false, dry_run: false, verify_value: true }]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter atomic UIA value verification independently requires its service capability', async () => {
  let dispatchCount = 0;
  const { server, config } = await startMock((req) => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({ status: 'success', data: {
      status: 'ok', version: '0.10.0', execution_features: {
        ...CURRENT_EXECUTION_FEATURES, uia_value_verification: false,
      },
    } }) }
    : (dispatchCount++, { status: 200, body: '{"status":"success","data":{}}' }));
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.atomicAction({
      verb: 'type_text', params: { text: 'hello', verify_value: true },
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.kind, PhysicalErrorKind.INVALID_STATE);
      assert.equal(result.error.delivery, 'not_sent');
      assert.match(result.error.detail, /uia_value_verification/);
    }
    assert.equal(dispatchCount, 0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter ordinary snapshot fails closed without the service capability', async () => {
  let dispatchCount = 0;
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '0.10.0', execution_features: {
          ...CURRENT_EXECUTION_FEATURES, effective_hotkey_snapshot: false,
        } },
      }) };
    }
    dispatchCount++;
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.pressHotkey({ keys: ['f4'], expectedEffectiveKeys: ['f4'] });
    assert.equal(result.ok, false);
    assert.equal(dispatchCount, 0);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter surface UI tree sends the target and requires fresh ui_tree_surface capability', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  let healthReads = 0;
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      healthReads++;
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '0.9.0', execution_features: CURRENT_EXECUTION_FEATURES },
      }) };
    }
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{"elements":[],"funnel_depth":"L1","captured_at":1,"l3_invoked":false}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.getUiTree({ source: 'tree', funnelCeiling: 'L1', surface: 'host:1' });
    assert.equal(result.ok, true);
    assert.equal(healthReads, 1);
    assert.deepEqual(bodies, [{
      source: 'tree', funnel_ceiling: 'L1', deep_l1: false, surface: 'host:1', timeout_ms: 3000,
    }]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter window-scoped UI tree sends deep flag and exact native identity', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '0.9.0', execution_features: CURRENT_EXECUTION_FEATURES },
      }) };
    }
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{"elements":[],"funnel_depth":"L1","captured_at":1,"l3_invoked":false}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.getUiTree({
      source: 'tree', funnelCeiling: 'L1', deepL1: true, windowId: 'win32:4242',
    });
    assert.equal(result.ok, true);
    assert.deepEqual(bodies, [{
      source: 'tree', funnel_ceiling: 'L1', deep_l1: true,
      window_id: 'win32:4242', timeout_ms: 3000,
    }]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter wait endpoints send the actual HTTP request budget without changing poll semantics', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const { server, config } = await startMock((_req, body) => {
    bodies.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{"stable":true,"changed":false,"dhash":"0000000000000000","stable_distance":0,"polls":0,"elapsed_ms":0,"distance":null}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const stable = await adapter.waitStable({ pollMs: 20, maxWaitMs: 80 });
    const changed = await adapter.waitChange({ referenceDhash: '0000000000000000', timeoutMs: 250, pollMs: 20 });
    assert.equal(stable.ok, true);
    assert.equal(changed.ok, true);
    assert.deepEqual(bodies, [
      {
        poll_ms: 20, max_wait_ms: 80, tolerance: 1,
        want_region_hash: null, keep_frame: false, timeout_ms: 3000,
      },
      {
        reference_dhash: '0000000000000000', min_distance: 4,
        timeout_ms: 250, poll_ms: 20, request_timeout_ms: 3000,
      },
    ]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('adapter surface UI tree independently requires ui_tree_surface when tree source is supported', async () => {
  let surfaceCapability: unknown = true;
  const posts: Array<Record<string, unknown>> = [];
  let healthReads = 0;
  const { server, config } = await startMock((req, body) => {
    if (req.path === '/v1/health') {
      healthReads++;
      return { status: 200, body: JSON.stringify({
        status: 'success',
        data: {
          status: 'ok', version: '0.9.0',
          execution_features: { ...CURRENT_EXECUTION_FEATURES, ui_tree_surface: surfaceCapability },
        },
      }) };
    }
    posts.push(JSON.parse(body));
    return { status: 200, body: '{"status":"success","data":{"elements":[],"funnel_depth":"L1"}}' };
  });
  try {
    for (const capability of [undefined, false, 'true', 1, null, []]) {
      surfaceCapability = capability;
      const adapter = new PhysicalExecutionAdapterImpl();
      adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
      const result = await adapter.getUiTree({
        source: 'tree', funnelCeiling: 'L1', surface: 'host:1',
      });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, PhysicalErrorKind.INVALID_STATE);
        assert.equal(result.error.delivery, 'not_sent');
      }
    }
    assert.equal(healthReads, 6);
    assert.deepEqual(posts, []);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

const FEATURE_REQUIRED_ACTIONS: Array<{
  name: string;
  run: (adapter: PhysicalExecutionAdapterImpl) => Promise<Result<unknown, PhysicalError>>;
}> = [
  { name: 'double click', run: a => a.clickMouse({ x: 0.5, y: 0.5, clickCount: 2 }) },
  { name: 'modified click', run: a => a.clickMouse({ x: 0.5, y: 0.5, modifiers: ['ctrl'] }) },
  { name: 'geometry-checked click', run: a => a.clickMouse({ x: 0.5, y: 0.5, expectedGeometry: { width: 1920, height: 1080, displayKey: 'primary' } }) },
  { name: 'window-identity click', run: a => a.clickMouse({ x: 0.5, y: 0.5, expectedWindowId: 'win32:100' }) },
  { name: 'window-identity atomic click', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5 }, expectedWindowId: 'win32:100' }) },
  { name: 'window-identity typing', run: a => a.typeText({ text: 'hello', expectedWindowId: 'win32:100' }) },
  { name: 'UIA-value-verified typing', run: a => a.typeText({ text: 'hello', verifyValue: true }) },
  { name: 'UIA-value-verified atomic typing', run: a => a.atomicAction({ verb: 'type_text', params: { text: 'hello', verify_value: true } }) },
  { name: 'window-identity atomic typing', run: a => a.atomicAction({ verb: 'type_text', params: { text: 'hello' }, expectedWindowId: 'win32:100' }) },
  { name: 'window-identity drag', run: a => a.dragMouse({ start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, expectedWindowId: 'win32:100' } as Parameters<PhysicalExecutionAdapterImpl['dragMouse']>[0]) },
  { name: 'window-identity hotkey', run: a => a.pressHotkey({ keys: ['ctrl', 's'], expectedWindowId: 'win32:100' } as Parameters<PhysicalExecutionAdapterImpl['pressHotkey']>[0]) },
  { name: 'window-identity atomic drag', run: a => a.atomicAction({ verb: 'drag_mouse', params: { start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 } }, expectedWindowId: 'win32:100' }) },
  { name: 'window-identity atomic hotkey', run: a => a.atomicAction({ verb: 'press_hotkey', params: { keys: ['ctrl', 's'] }, expectedWindowId: 'win32:100' }) },
  { name: 'modified drag', run: a => a.dragMouse({ start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, modifiers: ['shift'] }) },
  { name: 'geometry-checked drag', run: a => a.dragMouse({ start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, expectedGeometry: { width: 1920, height: 1080 } }) },
  { name: 'atomic double click', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5, click_count: 2 } }) },
  { name: 'atomic modifiers', run: a => a.atomicAction({ verb: 'drag_mouse', params: { start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, modifiers: ['ctrl'] } }) },
  { name: 'atomic malformed modifiers', run: a => a.atomicAction({ verb: 'drag_mouse', params: { start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, modifiers: 'ctrl' } }) },
  { name: 'atomic invalid click count', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5, click_count: 0 } }) },
  { name: 'atomic geometry', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5 }, expectedGeometry: { width: 1920, height: 1080 } }) },
  { name: 'atomic region hash', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5 }, wantRegionHash: { x: 0.5, y: 0.5, r: 0.1 } }) },
  { name: 'screenshot region hash', run: a => a.takeScreenshot({ wantRegionHash: { x: 0.5, y: 0.5, r: 0.1 } }) },
  { name: 'stable region hash', run: a => a.waitStable({ wantRegionHash: { x: 0.5, y: 0.5, r: 0.1 } }) },
  { name: 'frame evidence hash', run: a => a.frameRegionHash(7, { x: 0.5, y: 0.5, r: 0.1 }) },
  { name: 'retained frame evidence', run: a => a.takeScreenshot({ keepEvidence: true }) },
  { name: 'surface-routed click', run: a => a.clickMouse({ x: 0.5, y: 0.5, surface: 'host:1' }) },
  { name: 'surface-routed type', run: a => a.typeText({ text: 'x', surface: 'host:1' }) },
  { name: 'surface-routed scroll', run: a => a.scrollPage({ direction: 'down', amount: 1, surface: 'host:1' }) },
  { name: 'surface-routed hotkey', run: a => a.pressHotkey({ keys: ['ctrl', 'a'], surface: 'host:1' }) },
  { name: 'surface-routed drag', run: a => a.dragMouse({ start: { x: 0.2, y: 0.2 }, end: { x: 0.8, y: 0.8 }, surface: 'host:1' }) },
  { name: 'surface-routed move', run: a => a.moveMouse({ x: 0.5, y: 0.5, surface: 'host:1' }) },
  { name: 'surface-routed screenshot', run: a => a.takeScreenshot({ surface: 'host:1' }) },
  { name: 'display-selected screenshot', run: a => a.takeScreenshot({ display: 1 }) },
  { name: 'atomic dry run', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5, dry_run: true } }) },
  { name: 'atomic malformed dry run', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5, dry_run: 'yes' } }) },
  { name: 'atomic unsupported surface', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5, surface: 'host:1' } }) },
  { name: 'atomic server deadline', run: a => a.atomicAction({ verb: 'click_mouse', params: { x: 0.5, y: 0.5 } }) },
  { name: 'atomic effective hotkey snapshot', run: a => a.atomicAction({ verb: 'press_hotkey', params: { keys: ['v'] }, expectedEffectiveKeys: ['v'] }) },
  { name: 'ui tree source constraint', run: a => a.getUiTree({ source: 'ocr', funnelCeiling: 'L3' }) },
  { name: 'surface ui tree identity', run: a => a.getUiTree({ source: 'tree', funnelCeiling: 'L1', surface: 'host:1' }) },
];

for (const action of FEATURE_REQUIRED_ACTIONS) {
  test(`old physical service cannot silently downgrade ${action.name}`, async () => {
    const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
      ? { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok', version: '0.9.0' } }) }
      : { status: 200, body: '{"status":"success","data":{}}' });
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    try {
      const result = await action.run(adapter);
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, PhysicalErrorKind.INVALID_STATE);
        assert.equal(result.error.delivery, 'not_sent');
      }
      assert.equal(recorded.filter(r => r.method === 'POST').length, 0, 'required semantics must be rejected before dispatch');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

test('legacy physical calls remain compatible without an execution feature manifest', async () => {
  const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok', version: '0.9.0' } }) }
    : { status: 200, body: '{"status":"success","data":{}}' });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const single = await adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 1 });
    const typed = await adapter.typeText({ text: 'legacy' });
    assert.equal(single.ok, true);
    assert.equal(typed.ok, true);
    assert.equal(recorded.filter(r => r.method === 'POST').length, 2);
    assert.equal(recorded.filter(r => r.path === '/v1/health').length, 1, 'first physical write negotiates health once');
    assert.equal(recorded.filter(r => r.path !== '/v1/health').every(r => r.dispatchFence === undefined), true);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('declared execution features allow required semantics and fresh health catches service downgrade', async () => {
  let features: unknown = CURRENT_EXECUTION_FEATURES;
  const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok', version: '0.9.0', execution_features: features } }) }
    : { status: 200, body: '{"status":"success","data":{}}' });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const first = await adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 2 });
    assert.equal(first.ok, true);
    features = undefined;
    const second = await adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 2 });
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.error.kind, PhysicalErrorKind.INVALID_STATE);
    assert.equal(recorded.filter(r => r.path === '/v1/health').length, 2, 'cached capability must not authorize a changed service');
    assert.equal(recorded.filter(r => r.method === 'POST').length, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('malformed execution feature declarations fail closed without dispatch', async () => {
  for (const features of [null, [], 'true', { double_click: 'true' }, { double_click: 1 }, { double_click: false }]) {
    const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
      ? { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok', version: '0.9.0', execution_features: features } }) }
      : { status: 200, body: '{"status":"success","data":{}}' });
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    try {
      const result = await adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 2 });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, PhysicalErrorKind.INVALID_STATE);
        assert.equal(result.error.delivery, 'not_sent');
      }
      assert.equal(recorded.filter(r => r.method === 'POST').length, 0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});

test('failed fresh health prevents advanced action dispatch', async () => {
  for (const healthResponse of [
    { status: 503, body: '{"detail":"unavailable"}' },
    { status: 200, body: '{"status":"failure","error":{"kind":"internal_error","detail":"probe failed"}}' },
  ]) {
    const { server, recorded, config } = await startMock(req => req.path === '/v1/health'
      ? healthResponse
      : { status: 200, body: '{"status":"success","data":{}}' });
    const adapter = new PhysicalExecutionAdapterImpl();
    adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
    try {
      const result = await adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 2 });
      assert.equal(result.ok, false);
      assert.equal(recorded.filter(r => r.method === 'POST').length, 0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  }
});

test('abort signal cuts the fresh health probe before action dispatch', async () => {
  const { server, recorded, config } = await startStalledBody(200);
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  const controller = new AbortController();
  try {
    const pending = adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 2, signal: controller.signal });
    controller.abort();
    const result = await within(pending);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.kind, PhysicalErrorKind.CLIENT_TIMEOUT);
    assert.equal(recorded.some(r => r.method === 'POST'), false);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('current execution manifest authorizes every advanced semantic entry point', async () => {
  const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok', version: '0.9.0', execution_features: CURRENT_EXECUTION_FEATURES } }) }
    : { status: 200, body: '{"status":"success","data":{}}' });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    for (const action of FEATURE_REQUIRED_ACTIONS) {
      const result = await action.run(adapter);
      assert.equal(result.ok, true, action.name);
    }
    assert.equal(recorded.filter(r => r.path === '/v1/health').length, FEATURE_REQUIRED_ACTIONS.length);
    assert.equal(recorded.filter(r => r.method === 'POST').length, FEATURE_REQUIRED_ACTIONS.length);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('explicit legacy defaults do not require new execution features', async () => {
  const { server, recorded, config } = await startMock((req) => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok', version: '0.9.0' } }) }
    : { status: 200, body: '{"status":"success","data":{}}' });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const results = await Promise.all([
      adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 1, modifiers: [] }),
      adapter.typeText({ text: 'legacy', verifyValue: false }),
      adapter.takeScreenshot({ wantRegionHash: undefined, keepEvidence: false }),
      adapter.waitStable({ wantRegionHash: null }),
    ]);
    assert.equal(results.every(result => result.ok), true);
    assert.equal(recorded.filter(r => r.path === '/v1/health').length, 1);
    assert.equal(recorded.filter(r => r.method === 'POST').length, results.length);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('service dispatch fencing negotiates before the first physical write', async () => {
  const { server, recorded, config } = await startMock((req) => {
    if (req.path === '/v1/health') {
      return {
        status: 200,
        body: JSON.stringify({
          status: 'success',
          data: { status: 'ok', version: '1.0.0', dispatch_fencing: true, dispatch_fence_epoch: 'epoch-1' },
        }),
      };
    }
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.clickMouse({ x: 0.5, y: 0.5 });
    assert.equal(result.ok, true);
    assert.deepEqual(recorded.map(r => [r.method, r.path, r.dispatchFence]), [
      ['GET', '/v1/health', undefined],
      ['POST', '/v1/click_mouse', 'epoch-1'],
    ]);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('cached capabilities travel with the epoch and a rejected body is never replayed', async t => {
  let epoch = 'first';
  const { server, recorded, config } = await startMock(req => {
    if (req.path === '/v1/health') return { status: 200, body: JSON.stringify({ status: 'success', data: {
      dispatch_fencing: true, dispatch_feature_check: true, dispatch_fence_epoch: epoch,
      execution_features: { double_click: true, expected_window_identity: true },
    } }) };
    if (req.dispatchFence !== epoch) return { status: 409, body: JSON.stringify({ status: 'failure',
      error: { kind: 'invalid_state', delivery: 'not_sent', detail: 'dispatch fencing epoch missing or stale' },
    }) };
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const adapter = new PhysicalExecutionAdapterImpl();
  const transitions: (string | null)[] = [];
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: 3000, keyPath: '', enableAuth: false,
    onHealthChange: info => {
      transitions.push(info?.dispatch_fence_epoch ?? null);
      if (info) info.dispatch_fence_epoch = 'mutated';
    },
  });
  const click = () => adapter.clickMouse({ x: 0.5, y: 0.5, clickCount: 2, expectedWindowId: 'owned' });
  const external = await adapter.health();
  assert.ok(external.ok);
  external.value.dispatch_fence_epoch = 'poisoned';
  external.value.execution_features!.double_click = false;
  assert.ok((await click()).ok);
  assert.ok((await click()).ok);
  epoch = 'second';
  const stale = await click();
  assert.ok(!stale.ok && stale.error.delivery === 'not_sent');
  assert.deepEqual(recorded.map(req => req.dispatchFence), [undefined, 'first', 'first', 'first']);
  assert.ok((await click()).ok);
  assert.deepEqual(recorded.map(req => req.dispatchFence), [undefined, 'first', 'first', 'first', undefined, 'second']);
  assert.ok(recorded.filter(req => req.method === 'POST').every(req =>
    req.requiredFeatures === 'double_click,expected_window_identity' &&
    Number.isInteger(req.dispatchBudgetMs) && req.dispatchBudgetMs! > 0 && req.dispatchBudgetMs! <= 3000));
  assert.deepEqual(transitions, ['first', null, 'second']);
  assert.ok(recorded.filter(req => req.method === 'GET').every(req => req.dispatchBudgetMs === undefined));
});

test('a caller can leave a shared physical preflight without cancelling either peer', async t => {
  const { server, recorded, config } = await startMock(req => ({ status: 200,
    body: JSON.stringify({ status: 'success', data: req.method === 'GET'
      ? { dispatch_fencing: true, dispatch_fence_epoch: 'current' } : {} }),
  }));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: 3000, keyPath: '', enableAuth: false });
  const click = (signal?: AbortSignal) => adapter.clickMouse({ x: 0.5, y: 0.5, signal });
  const skipped = await click(AbortSignal.abort());
  assert.ok(!skipped.ok && skipped.error.delivery === 'not_sent');
  assert.equal(recorded.length, 0);
  const owner = new AbortController();
  const abandoned = click(owner.signal);
  const live = click();
  owner.abort();
  const cancelled = await abandoned;
  assert.ok(!cancelled.ok && cancelled.error.kind === 'client_timeout' && cancelled.error.delivery === 'not_sent');
  assert.equal(getEventListeners(owner.signal, 'abort').length, 0);
  const late = click();
  assert.ok((await Promise.all([live, late])).every(result => result.ok));
  assert.deepEqual(recorded.map(req => req.dispatchFence), [undefined, 'current', 'current']);
});

test('failed refresh, malformed epoch and fencing downgrade cannot reopen a cached action', async t => {
  const manifests: unknown[] = [
    { dispatch_fencing: true, dispatch_fence_epoch: 'initial' },
    { dispatch_fencing: true, dispatch_fence_epoch: 'bad epoch' },
    { dispatch_fencing: false },
    { dispatch_fencing: true, dispatch_fence_epoch: 'other' },
  ];
  const { server, recorded, config } = await startMock(() => ({ status: 200,
    body: JSON.stringify({ status: 'success', data: manifests.shift() }) }));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const adapter = new PhysicalExecutionAdapterImpl();
  const settings = { baseUrl: config.baseUrl, timeoutMs: 3000, keyPath: '', enableAuth: false };
  adapter.configure(settings);
  assert.ok((await adapter.health()).ok);
  assert.equal((await adapter.health(true)).ok, false);
  const click = () => adapter.clickMouse({ x: 0.5, y: 0.5 });
  assert.equal((await click()).ok, false);
  adapter.configure({ ...settings, dispatchFenceEpoch: 'initial' });
  assert.equal((await click()).ok, false);
  assert.deepEqual(recorded.map(req => req.method), ['GET', 'GET', 'GET', 'GET']);
});

test('serialization cannot extend a deadline or change the sending configuration', async t => {
  const { server, recorded, config } = await startMock(() => ({ status: 200, body: '{}' }));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const expired = await microFetch(config, '/click_mouse', { deadline: performance.now() - 1, retries: 2 });
  assert.ok(!expired.ok && expired.error.kind === 'client_timeout' && expired.error.delivery === 'not_sent');
  let valid = true;
  const changed = await microFetch({ ...config, beforeSend: () => valid ? undefined :
    { kind: 'invalid_state', detail: 'changed', delivery: 'not_sent' } }, '/click_mouse', {
    body: { toJSON() { valid = false; return {}; } },
  });
  assert.ok(!changed.ok && changed.error.delivery === 'not_sent');
  assert.deepEqual(recorded, []);
});

test('concurrent fresh health probes single-flight into one round trip', async () => {
  const { server, recorded, config } = await startMock(req => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({
      status: 'success',
      data: { status: 'ok', version: '1.0.0', dispatch_fencing: true, dispatch_fence_epoch: 'epoch-1' },
    }) }
    : { status: 200, body: '{"status":"success","data":{}}' });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const probes = await Promise.all([
      adapter.health(true),
      adapter.health(true),
      adapter.health(true),
    ]);
    assert.equal(probes.every(result => result.ok), true);
    assert.equal(recorded.filter(request => request.path === '/v1/health').length, 1,
      'three concurrent callers share one fresh health round trip');
    assert.equal((await adapter.health(true)).ok, true);
    assert.equal(recorded.filter(request => request.path === '/v1/health').length, 2,
      'a later explicit fresh probe still observes a new service fact');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('failed single-flight health probe retires so recovery can re-probe', async () => {
  let probes = 0;
  const { server, recorded, config } = await startMock(req => {
    if (req.path !== '/v1/health') return { status: 200, body: '{"status":"success","data":{}}' };
    probes += 1;
    return probes === 1
      ? { status: 503, body: '{"detail":"warming"}' }
      : { status: 200, body: JSON.stringify({
        status: 'success',
        data: { status: 'ok', version: '1.0.0', dispatch_fencing: true, dispatch_fence_epoch: 'epoch-2' },
      }) };
  });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const [first, joined] = await Promise.all([adapter.health(true), adapter.health(true)]);
    assert.equal(first.ok, false);
    assert.equal(joined.ok, false);
    assert.equal(recorded.filter(request => request.path === '/v1/health').length, 1);
    const recovered = await adapter.health(true);
    assert.equal(recovered.ok, true);
    assert.equal(recorded.filter(request => request.path === '/v1/health').length, 2);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('malformed replies cannot certify dispatch or non-delivery', async t => {
  const error = { kind: 'invalid_state', detail: 'dispatch fencing epoch missing or stale', delivery: 'not_sent' };
  const replies = [
    { status: 409, body: JSON.stringify({ error }) },
    { status: 409, body: JSON.stringify({ status: 'success', error, data: {} }) },
    { status: 409, body: JSON.stringify({ status: 'failure', error, data: {} }) },
    { status: 422, body: JSON.stringify({ status: 'success', detail: [{ loc: ['body'], type: 'value_error' }] }) },
    { status: 200, body: JSON.stringify({ status: 'failure', error: null }) },
    { status: 200, body: JSON.stringify({ status: 'failure', error, data: {} }) },
    { status: 200, body: JSON.stringify({ status: 'success', data: null }) },
    { status: 200, body: JSON.stringify({ status: 'success', data: {}, error }) },
  ];
  let next = 0;
  const { server, config, recorded } = await startMock(() => replies[next++] ?? { status: 500, body: '' });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  for (const reply of replies) {
    const result = await microFetch(config, '/hid/click', { body: {}, retries: 2 });
    assert.ok(!result.ok, reply.body);
    assert.equal(result.error.delivery, undefined, reply.body);
  }
  assert.equal(recorded.length, replies.length);
});

test('reconfiguration during a physical write cannot settle it or declare it unsent', async t => {
  const adapter = new PhysicalExecutionAdapterImpl();
  const { server, config, recorded } = await startMock(req => {
    if (req.method === 'POST') adapter.reset();
    return { status: 200, body: JSON.stringify({ status: 'success', data: {} }) };
  });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: 3000, keyPath: '', enableAuth: false });
  const result = await adapter.clickMouse({ x: .25, y: .75 });
  assert.ok(!result.ok);
  assert.equal(result.error.kind, PhysicalErrorKind.INVALID_STATE);
  assert.equal(result.error.delivery, undefined);
  assert.deepEqual(recorded.map(req => req.method), ['GET', 'POST']);
});

test('service dispatch fencing never retries a sent or malformed challenge', async () => {
  const { server, recorded, config } = await startMock((req) => req.path === '/v1/click_mouse'
    ? {
      status: 409,
      body: JSON.stringify({ status: 'failure', error: { kind: 'invalid_state', detail: 'dispatch fencing epoch missing or stale' }, latency_ms: 0 }),
    }
    : { status: 200, body: JSON.stringify({ status: 'success', data: { status: 'ok' } }) });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const result = await adapter.clickMouse({ x: 0.5, y: 0.5 });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.kind, PhysicalErrorKind.INVALID_STATE);
    assert.deepEqual(recorded.map(r => r.path), ['/v1/health', '/v1/click_mouse']);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

for (const status of [200, 500]) {
  test(`microFetch: external signal keeps the internal deadline on a stalled ${status} body`, async () => {
    const { server, config } = await startStalledBody(status);
    const external = new AbortController();
    try {
      const result = await within(microFetch(config, '/click_mouse', {
        method: 'POST', body: {}, timeoutMs: 50, signal: external.signal,
      }));
      assert.ok(!result.ok);
      assert.equal(result.error.kind, PhysicalErrorKind.CLIENT_TIMEOUT);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test(`microFetch: external abort still cuts a stalled ${status} response body after headers`, async () => {
    const { server, config } = await startStalledBody(status);
    const external = new AbortController();
    const originalFetch = globalThis.fetch;
    let markClientHeaders!: () => void;
    const clientHeaders = new Promise<void>(resolve => { markClientHeaders = resolve; });
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const response = await originalFetch(input, init);
      markClientHeaders();
      return response;
    };
    try {
      const pending = microFetch(config, '/click_mouse', {
        method: 'POST', body: {}, timeoutMs: 30_000, signal: external.signal,
      });
      await within(clientHeaders);
      await new Promise<void>(resolve => setImmediate(resolve));
      external.abort();
      const result = await within(pending);
      assert.ok(!result.ok);
      assert.equal(result.error.kind, PhysicalErrorKind.CLIENT_TIMEOUT);
    } finally {
      globalThis.fetch = originalFetch;
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

for (const retries of [0, 2]) for (const failure of ['socket-reset', 'http-500', 'invalid-json']) {
  test(`Pacemaker must not repeat applied POST after ${failure} with retries=${retries}`, async () => {
    const { pacemaker, resetPacemaker } = await import('../src/pacemaker.ts');
    let applied = 0, probes = 0, revives = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        applied++;
        if (failure === 'socket-reset') req.socket.destroy();
        else if (failure === 'http-500') { res.writeHead(500); res.end('failed after input'); }
        else res.end('not JSON after input');
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    resetPacemaker();
    pacemaker.wire({
      probe: async () => { probes++; return false; },
      revive: async () => { revives++; return true; },
    });
    try {
      const result = await pacemaker.execute(async () => {
        const r = await microFetch({ baseUrl: `http://127.0.0.1:${port}/v1`, defaultTimeoutMs: 1000 },
          '/type_text', { body: { text: 'offline' }, retries });
        return r.ok ? { ok: true as const, value: r.response } : r;
      });
      assert.equal(result.ok, false);
      assert.equal(applied, 1, 'Neither HTTP retries nor resurrection may replay ambiguous input');
      assert.equal(probes, 0);
      assert.equal(revives, 0);
    } finally {
      resetPacemaker();
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

test('microFetch never follows a redirect after a mutating request', async () => {
  let attempts = 0;
  const { server, config } = await startMock(() => {
    attempts++;
    return { status: 200, body: '{"status":"success","data":{}}' };
  });
  const redirected = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      attempts++;
      res.writeHead(307, { Location: config.baseUrl + '/type_text' });
      res.end();
    });
  });
  await new Promise<void>(resolve => redirected.listen(0, '127.0.0.1', resolve));
  try {
    const port = (redirected.address() as { port: number }).port;
    const result = await microFetch({ ...config, baseUrl: `http://127.0.0.1:${port}` }, '/type_text', { body: {} });
    assert.equal(result.ok, false);
    assert.equal(attempts, 1, 'Redirects cannot turn connection refusal at another address into proof of no dispatch');
  } finally {
    redirected.closeAllConnections();
    server.closeAllConnections();
    await Promise.all([redirected, server].map(s => new Promise<void>(resolve => s.close(() => resolve()))));
  }
});

test('Pacemaker can recover confirmed connection refusal before any input was sent', async () => {
  const { pacemaker, resetPacemaker } = await import('../src/pacemaker.ts');
  let applied = 0, attempts = 0, revives = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => { applied++; res.end('{"status":"success","data":{}}'); });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  const config = { baseUrl: `http://127.0.0.1:${port}`, defaultTimeoutMs: 1000 };
  const refused = await microFetch(config, '/type_text', { body: {} });
  assert.equal(refused.ok, false);
  assert.ok(!refused.ok && refused.error.delivery === 'not_sent');
  resetPacemaker();
  pacemaker.wire({
    probe: async () => false,
    revive: async () => {
      revives++;
      await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
      return true;
    },
  });
  try {
    const result = await pacemaker.execute(async () => {
      attempts++;
      const r = await microFetch(config, '/type_text', { body: {} });
      return r.ok ? { ok: true as const, value: r.response } : r;
    });
    assert.equal(result.ok, true);
    assert.equal(attempts, 2);
    assert.equal(revives, 1);
    assert.equal(applied, 1);
  } finally {
    resetPacemaker();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: X-Request-Id 缺席自动注入（randomUUID 格式，逐请求唯一）', async () => {
  const { server, recorded, config } = await startMock(() => ({
    status: 200, body: JSON.stringify({ status: 'success', data: {} }),
  }));
  try {
    // 无 headers 回调（enableAuth=false 的诊断路径同形态）—— 注入必须兜底
    const r1 = await microFetch(config, '/health', { method: 'GET' });
    const r2 = await microFetch(config, '/click_mouse', { method: 'POST', body: { x: 1, y: 2 } });
    assert.ok(r1.ok && r2.ok, 'mock 200 success 信封必须通过');
    assert.equal(recorded.length, 2, '两个请求都被录像');
    assert.ok(recorded[0].requestId, 'GET /health 请求带 X-Request-Id');
    assert.ok(recorded[1].requestId, 'POST 业务请求带 X-Request-Id');
    assert.match(recorded[0].requestId!, UUID_RE, 'randomUUID 规范格式');
    assert.match(recorded[1].requestId!, UUID_RE, 'randomUUID 规范格式');
    assert.notEqual(recorded[0].requestId, recorded[1].requestId, '逐请求唯一（防重放 nonce 语义）');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: X-Request-Id 在场不覆盖（adapter 鉴权回调 / extraHeaders 优先）', async () => {
  const { server, recorded, config } = await startMock(() => ({
    status: 200, body: JSON.stringify({ status: 'success', data: {} }),
  }));
  try {
    // 1. headers 回调提供（adapter buildAuthHeadersSync 的 mintNonce 形态）
    const withCallback: HttpClientConfig = {
      ...config, headers: () => ({ 'X-Cap-Token': 'tok', 'X-Request-Id': 'nonce-from-adapter' }),
    };
    await microFetch(withCallback, '/cursor', { method: 'GET' });
    assert.equal(recorded[0].requestId, 'nonce-from-adapter', '回调值优先，不被 randomUUID 覆盖');

    // 2. extraHeaders 提供（调用点显式指定）
    await microFetch(config, '/displays', { method: 'GET', extraHeaders: { 'X-Request-Id': 'nonce-from-extra' } });
    assert.equal(recorded[1].requestId, 'nonce-from-extra', 'extraHeaders 值优先');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: HTTP 401（JSON 错误信封）→ unauthorized + 密钥/时钟偏移类提示', async () => {
  const { server, config } = await startMock(() => ({
    status: 401,
    body: JSON.stringify({
      status: 'failure',
      error: { kind: 'unauthorized', detail: 'token invalid: invalid signature' },
    }),
  }));
  try {
    const r = await microFetch(config, '/take_screenshot', { method: 'POST', body: {} });
    assert.ok(!r.ok, '401 必须落失败臂');
    if (r.ok) return;
    assert.equal(r.error.kind, PhysicalErrorKind.UNAUTHORIZED, '401 归因 unauthorized（非 transport_error）');
    assert.ok(r.error.detail.includes('401'), 'detail 含状态码 401');
    assert.ok(r.error.detail.includes('invalid signature'), '透传 Python 端信封 detail');
    // 区分性提示：密钥/时钟偏移问题 vs 服务内部错误
    assert.ok(r.error.detail.includes('密钥'), '提示密钥类成因');
    assert.ok(r.error.detail.includes('时钟偏移'), '提示时钟偏移类成因');
    assert.ok(r.error.detail.includes('不是服务内部错误'), '明确与内部错误区分');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: HTTP 401（非 JSON 包体）→ 仍 unauthorized，退回原文截断', async () => {
  const { server, config } = await startMock(() => ({ status: 401, body: 'proxy says no' }));
  try {
    const r = await microFetch(config, '/get_ui_tree', { method: 'POST', body: {} });
    assert.ok(!r.ok);
    if (r.ok) return;
    assert.equal(r.error.kind, PhysicalErrorKind.UNAUTHORIZED);
    assert.ok(r.error.detail.includes('proxy says no'), '非 JSON 信封时透传原文');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('HTTP 422 structured validation failure crosses adapter and router as invalid-args', async () => {
  const { server, recorded, config } = await startMock(req => req.path === '/v1/health'
    ? { status: 200, body: JSON.stringify({ status: 'success', data: {} }) }
    : {
      status: 422,
      body: JSON.stringify({
        status: 'failure',
        error: { kind: 'invalid_args', detail: 'body.amount: Input should be less than or equal to 1000', delivery: 'not_sent' },
        latency_ms: 0,
      }),
    });
  const adapter = new PhysicalExecutionAdapterImpl();
  adapter.configure({ baseUrl: config.baseUrl, timeoutMs: config.defaultTimeoutMs, keyPath: '', enableAuth: false });
  try {
    const router = new PhysicalActionRouterImpl(adapter);
    const result = await router.dispatch({ kind: 'scroll_page', args: { direction: 'down', amount: 1001 } }, 1);
    assert.equal(result.failure?.kind, 'invalid-args');
    assert.equal(result.effectDetected, false);
    assert.match(result.failure?.detail ?? '', /\[invalid_args\].*body\.amount/);
    assert.deepEqual(recorded.map(req => req.path), ['/v1/health', '/v1/scroll_page']);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: structured 422 is invalid_args/not_sent and never retried', async () => {
  const { server, recorded, config } = await startMock(() => ({
    status: 422,
    body: JSON.stringify({
      status: 'failure',
      error: { kind: 'invalid_args', detail: 'body.keys: too many items', delivery: 'not_sent' },
      latency_ms: 0,
    }),
  }));
  try {
    const result = await microFetch(config, '/press_hotkey', { method: 'GET', retries: 2 });
    assert.ok(!result.ok);
    assert.equal(result.error.kind, PhysicalErrorKind.INVALID_ARGS);
    assert.equal(result.error.delivery, 'not_sent');
    assert.match(result.error.detail, /body\.keys/);
    assert.equal(recorded.length, 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: legacy FastAPI 422 detail array remains invalid_args/not_sent', async () => {
  const { server, config } = await startMock(() => ({
    status: 422,
    body: JSON.stringify({ detail: [{ loc: ['body', 'modifiers'], msg: 'Value error, unknown pointer modifier: SECRET-LEGACY-MSG-ECHO', type: 'value_error' }] }),
  }));
  try {
    const result = await microFetch(config, '/scroll_page', { body: { direction: 'down', amount: 1001 } });
    assert.ok(!result.ok);
    assert.equal(result.error.kind, PhysicalErrorKind.INVALID_ARGS);
    assert.equal(result.error.delivery, 'not_sent');
    assert.match(result.error.detail, /body\.modifiers/);
    assert.doesNotMatch(result.error.detail, /SECRET-LEGACY-ECHO|SECRET-LEGACY-MSG-ECHO/);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

for (const body of [
  '{"message":"upstream rejected payload"}',
  'proxy says no',
  '{"detail":[]}',
  '{"detail":[{"loc":[],"msg":"invalid"}]}',
  '{"detail":[{"loc":["body",{"secret":"nested"}],"msg":"invalid"}]}',
  '{"detail":[{"loc":["body","amount"],"msg":"valid"},{"loc":[],"msg":"invalid"}]}',
  '{"detail":[{"loc":["body","amount"]}]}',
  '{"status":"failure","error":{"kind":"internal_error","detail":"not validation"}}',
  '{"status":"success","error":{"kind":"invalid_args","detail":"not a failure"}}',
]) {
  test(`microFetch: unrecognized 422 body stays transport_error (${body.slice(0, 12)})`, async () => {
    const { server, config } = await startMock(() => ({ status: 422, body }));
    try {
      const result = await microFetch(config, '/scroll_page', { body: { direction: 'down', amount: 1001 } });
      assert.ok(!result.ok);
      assert.equal(result.error.kind, PhysicalErrorKind.TRANSPORT_ERROR);
      assert.equal(result.error.delivery, undefined);
      assert.match(result.error.detail, /HTTP 422/);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
}

test('microFetch: 非 401 的非 2xx（如 500）→ transport_error（原语义回归守护）', async () => {
  const { server, config } = await startMock(() => ({
    status: 500, body: JSON.stringify({ status: 'failure', error: { kind: 'internal_error', detail: 'boom' } }),
  }));
  try {
    const r = await microFetch(config, '/switch_window', { method: 'POST', body: {} });
    assert.ok(!r.ok);
    if (r.ok) return;
    assert.equal(r.error.kind, PhysicalErrorKind.TRANSPORT_ERROR, '5xx 仍按传输层异常归因');
    assert.ok(r.error.detail.includes('500'), 'detail 含原始状态码');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('microFetch: 200 + failure 信封（旧形态 unauthorized）→ 信封透传路径不变', async () => {
  // Python 端改版过渡期/旧版本：认证失败仍可能以 200+failure 表达 ——
  // 该路径必须继续工作（信封解析在 resp.ok 之后，不受 401 分支影响）
  const { server, config } = await startMock(() => ({
    status: 200,
    body: JSON.stringify({
      status: 'failure',
      error: { kind: 'unauthorized', detail: 'missing X-Cap-Token header' },
    }),
  }));
  try {
    const r = await microFetch(config, '/health', { method: 'GET' });
    assert.ok(r.ok, '200 + failure 信封在 microFetch 层是 ok 臂（信封由调用方裁决）');
    if (!r.ok) return;
    assert.equal(r.response.status, 'failure');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

// ─── ΑΩ-R3：UDS（http+unix://）传输全兑现 —— 可注入 fake fetch/dispatcher 离线验证 ───

/** ΑΩ-R3 fake undici 载面：Agent 录构造 opts + 实例（含 closed 位）；
 *  fetch 录每次调用（url/init）并回放固定 200 success 信封。 */
function makeFakeUndici(respond: () => Response) {
  const agentOpts: { connections?: number; connect?: { socketPath?: string } }[] = [];
  const agents: { closed: boolean }[] = [];
  const fetchCalls: { url: string; init: Record<string, any> }[] = [];
  class FakeAgent {
    closed = false;
    constructor(opts: { connections?: number; connect?: { socketPath?: string } }) {
      agentOpts.push(opts);
      agents.push(this);
    }
    close(): Promise<void> {
      this.closed = true;
      return Promise.resolve();
    }
  }
  const fetchImpl = (url: string, init: Record<string, any>): Promise<Response> => {
    fetchCalls.push({ url, init });
    return Promise.resolve(respond());
  };
  return { agentOpts, agents, fetchCalls, carrier: { Agent: FakeAgent, fetch: fetchImpl } };
}

const okEnvelope = (): Response =>
  new Response(JSON.stringify({ status: 'success', data: {} }), { status: 200 });

test('ΑΩ-R3 microFetch UDS: 走 undici 路径 —— Agent 按 socketPath 建池（带 connections 上限），dispatcher 注入，同 socket 复用不重建', async () => {
  const fake = makeFakeUndici(okEnvelope);
  setUndiciBridge(fake.carrier);
  try {
    const config: HttpClientConfig = {
      baseUrl: 'http+unix:///tmp/aor3-fake.sock/v1',
      defaultTimeoutMs: 3000,
      headers: () => ({ 'X-Cap-Token': 'tok-aor3' }), // 头处理与 TCP 路径同律（X-Cap-Token 透传）
    };
    const r = await microFetch(config, '/health', { method: 'GET' });
    assert.ok(r.ok, 'fake undici fetch 200 success 信封照常通过');
    if (!r.ok) return;
    assert.equal(r.response.status, 'success');
    // (a) 走 undici 路径：请求进的是注入的 fetch（若误走全局 fetch，fake 不会被调）
    assert.equal(fake.fetchCalls.length, 1, '请求经 undici 方言 fetch 传输');
    assert.equal(fake.fetchCalls[0].url, 'http://localhost/v1/health', 'UDS 方言 URL 翻译 + path 拼接同律');
    assert.equal(fake.agentOpts.length, 1, 'Agent 懒建一次');
    assert.equal(fake.agentOpts[0].connect?.socketPath, '/tmp/aor3-fake.sock', 'Agent 经 connect.socketPath 拨 UDS（关键断言）');
    assert.equal(typeof fake.agentOpts[0].connections, 'number', '连接池显式封顶');
    assert.ok(fake.fetchCalls[0].init.dispatcher instanceof fake.carrier.Agent, 'dispatcher 即该 Agent 实例');
    const h = fake.fetchCalls[0].init.headers as Record<string, string>;
    assert.match(h['X-Request-Id'], UUID_RE, 'UDS 路径同样必带 X-Request-Id');
    assert.equal(h['X-Cap-Token'], 'tok-aor3', 'headers 回调（X-Cap-Token）透传不丢');
    // 池复用（生命周期）：同 socket 第二次请求不重建 Agent
    const r2 = await microFetch(config, '/click_mouse', { method: 'POST', body: { x: 1, y: 2 } });
    assert.ok(r2.ok);
    assert.equal(fake.agentOpts.length, 1, '同 socket 复用连接池（不每请求新建）');
    assert.equal(fake.fetchCalls.length, 2);
    // 异 socket ⇒ 另建一池
    await microFetch({ ...config, baseUrl: 'http+unix:///tmp/aor3-other.sock/v1' }, '/health', { method: 'GET' });
    assert.equal(fake.agentOpts.length, 2, '不同 socketPath 各一池');
    assert.equal(fake.agentOpts[1].connect?.socketPath, '/tmp/aor3-other.sock');
  } finally {
    setUndiciBridge(null);
  }
});

test('ΑΩ-R3 microFetch UDS: 宿主桥最优先 —— 桥的 fetch/Agent 压过缺省 undici；半桥缺失半边自动补齐', async () => {
  // 缺省路径（无桥）懒加载 npm undici 本仓在装 —— 若实现误让缺省抢跑，fake
  // 不会被调且请求将真拨不存在的 socket ⇒ 失败。断言 fake 被调 + 成功即证桥优先。
  const fake = makeFakeUndici(okEnvelope);
  setUndiciBridge(fake.carrier);
  try {
    const r = await microFetch(
      { baseUrl: 'http+unix:///tmp/aor3-bridge.sock/v1', defaultTimeoutMs: 3000 }, '/health', { method: 'GET' },
    );
    assert.ok(r.ok, '桥在场 ⇒ 桥 fetch 接管并成功（桥最优先）');
    assert.equal(fake.fetchCalls.length, 1, '被调的是桥 fetch（非缺省 undici.fetch）');
    assert.ok(fake.fetchCalls[0].init.dispatcher instanceof fake.carrier.Agent, 'dispatcher 是桥 Agent（非缺省 undici Agent）');
  } finally {
    setUndiciBridge(null);
  }
  // 半桥（只注入 fetch）：Agent 由缺省 undici 补齐 —— 字段级覆盖语义（epochO 的只注 Agent 形态对偶）
  const fakeFetchOnly = makeFakeUndici(okEnvelope);
  setUndiciBridge({ fetch: fakeFetchOnly.carrier.fetch });
  try {
    const half = await microFetch(
      { baseUrl: 'http+unix:///tmp/aor3-half.sock/v1', defaultTimeoutMs: 3000 }, '/health', { method: 'GET' },
    );
    assert.ok(half.ok, '半桥（仅 fetch）成立：Agent 由缺省 undici 补齐');
    assert.equal(fakeFetchOnly.fetchCalls.length, 1, '桥 fetch 仍最优先');
    assert.ok(!!fakeFetchOnly.fetchCalls[0].init.dispatcher, '补齐的 Agent 实例作为 dispatcher 注入');
  } finally {
    setUndiciBridge(null);
  }
});

test('ΑΩ-R3 microFetch UDS: undici 不可用 ⇒ 诚实 transport_error（undici-unavailable 归因），绝不静默走 TCP', async () => {
  setUndiciBridge(false); // 宿主明示不可用 —— 与 import('undici') 失败判决同一条诚实降级路径
  try {
    const r = await microFetch(
      { baseUrl: 'http+unix:///tmp/aor3-never.sock/v1', defaultTimeoutMs: 3000 }, '/health', { method: 'GET' },
    );
    assert.ok(!r.ok, '不可用 ⇒ 失败臂');
    if (r.ok) return;
    assert.equal(r.error.kind, PhysicalErrorKind.TRANSPORT_ERROR, '归类 transport_error');
    assert.ok(r.error.detail.includes('undici-unavailable'), 'detail 归因 undici-unavailable');
    assert.ok(r.error.detail.includes('/tmp/aor3-never.sock'), 'detail 指名 socket 路径');
    assert.ok(r.error.detail.includes('127.0.0.1'), '给出 TCP 替代指引（提示而非自动回退）');
  } finally {
    setUndiciBridge(null);
  }
});

test('ΑΩ-R3 microFetch UDS 生命周期: 清桥/换桥 ⇒ 旧桥连接池 best-effort 关闭（防句柄泄漏）', async () => {
  const fake1 = makeFakeUndici(okEnvelope);
  setUndiciBridge(fake1.carrier);
  const cfg: HttpClientConfig = { baseUrl: 'http+unix:///tmp/aor3-lc.sock/v1', defaultTimeoutMs: 3000 };
  await microFetch(cfg, '/health', { method: 'GET' });
  assert.equal(fake1.agents.length, 1);
  assert.ok(fake1.agents.every(a => !a.closed), '在役池未被误关');
  setUndiciBridge(null); // 清桥 ⇒ 关池
  assert.equal(fake1.agents.length, 1);
  assert.ok(fake1.agents.every(a => a.closed), '清桥 ⇒ 旧池 close（不泄漏）');
  // 清桥后旧缓存不残留 ⇒ 新桥重新建池、dispatcher 来自新桥
  const fake2 = makeFakeUndici(okEnvelope);
  setUndiciBridge(fake2.carrier);
  try {
    await microFetch(cfg, '/health', { method: 'GET' });
    assert.equal(fake2.agents.length, 1, '新桥新池（旧池不残留复用）');
    assert.ok(fake2.fetchCalls[0].init.dispatcher instanceof fake2.carrier.Agent, 'dispatcher 来自新桥 Agent');
  } finally {
    setUndiciBridge(null);
  }
});

// ─── ΝΩ-27：UDS Agent 池 TTL 回收与失效重建（假计时器）───

test('ΝΩ-27 UDS 池 TTL 回收: 60s 无请求 ⇒ close+逐出；请求时刷新；回收后重拨新建池', async () => {
  const fake = makeFakeUndici(okEnvelope);
  setUndiciBridge(fake.carrier);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const cfg: HttpClientConfig = { baseUrl: 'http+unix:///tmp/no27-ttl.sock/v1', defaultTimeoutMs: 3000 };
    await microFetch(cfg, '/health', { method: 'GET' });
    assert.equal(fake.agents.length, 1, '首请求建池');
    assert.ok(!fake.agents[0]!.closed, '在役池未被误关');

    mock.timers.tick(59_999);
    assert.ok(!fake.agents[0]!.closed, 'TTL 内（59.999s）不回收');

    // 请求时刷新：再来一请求 ⇒ 空闲时钟从该请求重计
    await microFetch(cfg, '/click_mouse', { method: 'POST', body: { x: 1, y: 2 } });
    mock.timers.tick(30_000);
    assert.ok(!fake.agents[0]!.closed, '刷新后 30s：距最近请求未满 60s，不回收');
    mock.timers.tick(30_001);
    assert.ok(fake.agents[0]!.closed, '距最近请求满 60s ⇒ 池 close（服务换路径重启时旧池不再泄漏）');

    // 回收后同 socketPath 再请求 ⇒ 重建新 Agent（失效重建语义）
    const before = fake.agents.length;
    await microFetch(cfg, '/health', { method: 'GET' });
    assert.equal(fake.agents.length, before + 1, 'TTL 逐出后重拨新建池');
    assert.ok(!fake.agents[before]!.closed, '新池在役');
  } finally {
    mock.timers.reset();
    setUndiciBridge(null);
  }
});

test('ΝΩ-27 UDS 池 TTL 回收: 在飞请求保护 —— 到期时 inFlight>0 顺延不回收', async () => {
  const fake = makeFakeUndici(okEnvelope);
  setUndiciBridge(fake.carrier);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const cfg: HttpClientConfig = { baseUrl: 'http+unix:///tmp/no27-busy.sock/v1', defaultTimeoutMs: 3000 };
    // 第一请求在飞（慢响应 —— fake fetch 挂起，请求未 settle ⇒ inFlight=1）
    let releaseFetch!: () => void;
    fake.carrier.fetch = (url: string, init: Record<string, any>) => {
      fake.fetchCalls.push({ url, init });
      return new Promise<Response>(resolve => { releaseFetch = () => resolve(okEnvelope()); });
    };
    const pending = microFetch(cfg, '/health', { method: 'GET' });
    // 等足够多的微任务轮次：microFetch 内部多跳 await（resolveUndici/udsTransport）
    // 后才抵达挂起的 fetchFn —— setImmediate 轮转保证微任务队列排空
    await new Promise<void>(r => setImmediate(r));
    assert.equal(fake.agents.length, 1);

    mock.timers.tick(60_000); // 在飞中 TTL 到期
    assert.ok(!fake.agents[0]!.closed, '在飞 ⇒ 顺延不回收（不能关在役池）');

    releaseFetch();
    const r = await pending;
    assert.ok(r.ok, '在飞请求正常完成');
    mock.timers.tick(59_999);
    assert.ok(!fake.agents[0]!.closed, '请求结束但未满新 TTL：不回收');
    mock.timers.tick(1);
    assert.ok(fake.agents[0]!.closed, 'settle 后满 60s ⇒ 回收');
  } finally {
    mock.timers.reset();
    setUndiciBridge(null);
  }
});

test('ΝΩ-27 transport_error 失效重建: fetch 网络级抛错 ⇒ 该 socketPath 池立即 close+逐出，下次请求重拨', async () => {
  // 可编程 fake：首请求网络级失败（ECONNREFUSED 形态），其后恢复 200
  let failNext = true;
  const fake = makeFakeUndici(() => {
    if (failNext) {
      failNext = false;
      return Promise.reject(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:80'), {
        cause: { code: 'ECONNREFUSED' },
      })) as unknown as Response;
    }
    return okEnvelope();
  });
  setUndiciBridge(fake.carrier);
  try {
    const cfg: HttpClientConfig = { baseUrl: 'http+unix:///tmp/no27-inval.sock/v1', defaultTimeoutMs: 3000 };
    const r1 = await microFetch(cfg, '/health', { method: 'GET' });
    assert.ok(!r1.ok && r1.error.kind === PhysicalErrorKind.TRANSPORT_ERROR, '网络级失败归 transport_error');
    assert.ok(fake.agents[0]!.closed, 'transport_error ⇒ 旧池立即 close（失效）');
    // 逐出验证：同 socketPath 恢复后重拨必新建池（不复用已 close 的死池）
    const r2 = await microFetch(cfg, '/health', { method: 'GET' });
    assert.ok(r2.ok, '恢复后请求成功');
    assert.equal(fake.agents.length, 2, '失效重建：新 Agent（不复用旧池）');
    assert.ok(!fake.agents[1]!.closed, '新池在役');
  } finally {
    setUndiciBridge(null);
  }
});

test('HTTP 422 over UDS is invalid_args/not_sent without invalidating the live pool', async () => {
  let status = 422;
  const fake = makeFakeUndici(() => status === 422
    ? new Response(JSON.stringify({ detail: [{ loc: ['body', 'amount'], msg: 'out of range', type: 'greater_than_equal' }] }), { status })
    : okEnvelope());
  setUndiciBridge(fake.carrier);
  try {
    const config: HttpClientConfig = { baseUrl: 'http+unix:///tmp/dg186-422.sock/v1', defaultTimeoutMs: 3000 };
    const rejected = await microFetch(config, '/scroll_page', { body: { direction: 'down', amount: 1001 } });
    assert.ok(!rejected.ok);
    assert.equal(rejected.error.kind, PhysicalErrorKind.INVALID_ARGS);
    assert.equal(rejected.error.delivery, 'not_sent');
    assert.equal(fake.agents.length, 1);
    assert.equal(fake.agents[0]!.closed, false);
    status = 200;
    assert.equal((await microFetch(config, '/health', { method: 'GET' })).ok, true);
    assert.equal(fake.agents.length, 1);
  } finally {
    setUndiciBridge(null);
  }
});

test('ΝΩ-27 失效边界: HTTP 5xx（transport_error 归因但服务活着）与 401 不失效重建池', async () => {
  let status = 503;
  const fake = makeFakeUndici(() => new Response('boom', { status }) as Response);
  setUndiciBridge(fake.carrier);
  try {
    const cfg: HttpClientConfig = { baseUrl: 'http+unix:///tmp/no27-5xx.sock/v1', defaultTimeoutMs: 3000 };
    const r1 = await microFetch(cfg, '/health', { method: 'GET' });
    assert.ok(!r1.ok && r1.error.kind === PhysicalErrorKind.TRANSPORT_ERROR, '5xx 仍归 transport_error（原语义）');
    assert.ok(!fake.agents[0]!.closed, '5xx：服务应答了 ⇒ 池有效不失效');
    status = 401;
    const r2 = await microFetch(cfg, '/health', { method: 'GET' });
    assert.ok(!r2.ok && r2.error.kind === PhysicalErrorKind.UNAUTHORIZED, '401 归 unauthorized');
    assert.equal(fake.agents.length, 1, '401 也不失效 —— 认证问题不是连接问题');
    assert.ok(!fake.agents[0]!.closed, '池仍在役复用');
  } finally {
    setUndiciBridge(null);
  }
});
