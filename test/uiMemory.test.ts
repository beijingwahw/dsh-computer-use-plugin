// test/uiMemory.test.ts
// 场景式 UI 记忆：去重强化 / 召回排序 / 按 ID 取回（记忆预验的地基）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uiMemory, tokenize, overlapCoefficient } from '../src/uiMemory.ts';

test('tokenize: latin + CJK 单字 + CJK 二元组', () => {
  const t = tokenize('GitHub 搜索');
  assert.ok(t.includes('github'));
  assert.ok(t.includes('搜'));
  assert.ok(t.includes('搜索')); // bigram
});

test('overlapCoefficient: 空集安全 / 交集归一', () => {
  assert.equal(overlapCoefficient([], ['a']), 0);
  assert.equal(overlapCoefficient(['a', 'b'], ['a']), 1); // /min(2,1)
  assert.equal(overlapCoefficient(['a'], ['a', 'b']), 1);
  // E4 修复回归：重复 token（CJK 二元组常见）曾令系数 >1 —— 集合语义下恒 ≤1
  assert.equal(overlapCoefficient(['a', 'a', 'a'], ['a']), 1);
});

test('remember: 同描述同位置强化而非新建；邻近位置不合并', () => {
  uiMemory.reset();
  const a = uiMemory.remember('Submit button', 0.5, 0.5);
  const b = uiMemory.remember('Submit button', 0.505, 0.498); // 距离 < 0.02 → 合并
  assert.equal(b.id, a.id);
  assert.equal(b.successCount, 2);

  const c = uiMemory.remember('Submit button', 0.7, 0.5); // 距离远 → 新条目
  assert.notEqual(c.id, a.id);
  assert.equal(uiMemory.size, 2);
});

test('remember: 区域指纹 provenance 随更新保留，关闭预验时清除', () => {
  uiMemory.reset();
  const lm = uiMemory.remember('Python 按钮', 0.5, 0.5, undefined, undefined, '1'.repeat(64), 0.15, 'python');
  assert.equal(lm.regionHashOrigin, 'python');
  uiMemory.remember('Python 按钮', 0.5, 0.5, undefined, undefined, '0'.repeat(64), 0.15, 'python');
  assert.equal(lm.regionHashOrigin, 'python');
  uiMemory.remember('Python 按钮', 0.5, 0.5, undefined, undefined, undefined, 0);
  assert.equal(lm.regionHash, undefined);
  assert.equal(lm.regionHashOrigin, undefined);
});

test('recall: 文本命中排序 + 阈值过滤', () => {
  uiMemory.reset();
  uiMemory.remember('GitHub 搜索框', 0.5, 0.1);
  uiMemory.remember('browser refresh button', 0.9, 0.05);
  const hits = uiMemory.recall('GitHub 搜索');
  assert.ok(hits.length >= 1);
  assert.ok(hits[0].description.includes('GitHub'));
  assert.ok(hits.every(h => h.score > 0.05));
});

test('recall: 明确当前 surface 时隔离其他 surface 的先验', () => {
  uiMemory.reset();
  try {
    uiMemory.remember('同一按钮', 0.4, 0.6, undefined, undefined, undefined, undefined, undefined, 'host:0', 0);
    uiMemory.remember('同一按钮', 0.7, 0.2, undefined, undefined, undefined, undefined, undefined, 'host:1', 1);
    const hits = uiMemory.recall('同一按钮', 5, undefined, 'host:0');
    assert.equal(hits.length, 1);
    assert.equal(hits[0].surface, 'host:0');
    assert.deepEqual(hits[0].normalized, { x: 0.4, y: 0.6 });
    assert.equal(uiMemory.recall('同一按钮', 5).length, 2, '无当前 surface 时保留跨屏检索');
  } finally {
    uiMemory.reset();
  }
});

test('get: 按 ID 精确取回（记忆预验依赖）', () => {
  uiMemory.reset();
  const lm = uiMemory.remember('close button', 0.95, 0.04);
  assert.equal(uiMemory.get(lm.id)?.description, 'close button');
  assert.equal(uiMemory.get(99999), undefined);
});

test('dump/restore: 认知快照往返无损（ID 发号器进度保留）', () => {
  uiMemory.reset();
  uiMemory.remember('menu', 0.1, 0.1);
  const last = uiMemory.remember('settings', 0.2, 0.2);
  const dump = uiMemory.dump();
  uiMemory.reset();
  assert.equal(uiMemory.size, 0);
  uiMemory.restore(dump);
  assert.equal(uiMemory.size, 2);
  assert.equal(uiMemory.get(last.id)?.description, 'settings');
  const next = uiMemory.remember('new item', 0.3, 0.3);
  assert.equal(next.id, last.id + 1); // 发号器不回退 → ID 永不冲突
});

// #40「计算了却丢弃」：recall() 算出 stale（输出布尔旗标）+ decay（3dp display-rounded
// 与 score 同律）却全 src 零消费者、recall_ui 渲染整体丢弃。本册钉死同源透传两态。
test('recall_ui 透传 stale/decay 召回诚实观测面（#40 display-rounded 死输出补全）', async () => {
  const { createRecallUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const exec = (t: unknown) => (t as { execute: (a: unknown) => Promise<string> }).execute;
  uiMemory.reset();
  const lm = uiMemory.remember('高级设置按钮', 0.9, 0.1);

  // 新鲜地标：producer 算出 decay=1（2^0）/ stale=false —— 同源交叉核对
  const fresh = uiMemory.recall('高级设置')[0];
  assert.equal(fresh.decay, 1, 'producer 新鲜 decay=1（display-rounded 3dp）');
  assert.equal(fresh.stale, false, 'producer 新鲜 stale=false');
  const outFresh = await exec(createRecallUiTool())({ query: '高级设置' });
  // 修复面：stale/decay 透传入召回渲染行（此前整体丢弃，零消费者）
  assert.ok(outFresh.includes(`decay=${fresh.decay}`), `decay 同源透传：${outFresh}`);
  assert.ok(outFresh.includes(`stale=${fresh.stale}`), `stale 同源透传：${outFresh}`);
  assert.ok(outFresh.includes(`score=${fresh.score}`), 'score 兄弟零回归');

  // 老化地标（>2 周）：stale=true / decay<1 —— 证同源透传非占位常量
  lm.lastUsedAt = Date.now() - 3 * 168 * 3_600_000;
  const aged = uiMemory.recall('高级设置')[0];
  assert.equal(aged.stale, true, 'producer 老化 stale=true（ageH>2*168）');
  assert.ok(aged.decay < 1, 'producer 老化 decay<1');
  const outAged = await exec(createRecallUiTool())({ query: '高级设置' });
  assert.ok(outAged.includes('stale=true'), `老化 stale 透传：${outAged}`);
  assert.ok(outAged.includes(`decay=${aged.decay}`), `老化 decay 同源透传：${outAged}`);

  uiMemory.reset();
});

test('remember_ui 将全局坐标映射到同一截图并保存可预验指纹', async () => {
  const { default: sharp } = await import('sharp');
  const { dhash, regionDhash } = await import('../src/perceptualHash.ts');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const raw = Buffer.alloc(800 * 600 * 3);
  for (let y = 0; y < 600; y++) for (let x = 0; x < 800; x++) {
    const offset = (y * 800 + x) * 3;
    raw[offset] = x % 256;
    raw[offset + 1] = y % 256;
    raw[offset + 2] = (x + y) % 256;
  }
  const full = await sharp(raw, { raw: { width: 800, height: 600, channels: 3 } }).png().toBuffer();
  const png = await sharp(full).extract({ left: 200, top: 100, width: 400, height: 300 }).toBuffer();
  const sceneHash = 'ab'.repeat(8);
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`, sceneHash, {
      coordinateMap: { x: 0.25, y: 1 / 6, width: 0.5, height: 0.5, screen_width: 800, screen_height: 600 },
    });
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '发送按钮', x: 0.5, y: 5 / 12, screenshot_id: added.currentId }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.screenshot_id, added.currentId);
    const lm = uiMemory.get(out.state_anchor.landmark_id);
    assert.equal(lm?.sceneHash, await dhash(png), '场景指纹必须从截图像素重新铸造，不能盲信元数据');
    assert.equal(lm?.regionHash, await regionDhash(full, 0.5, 5 / 12, 0.15), '裁剪指纹必须与全屏同物理邻域等价');
    assert.equal(lm?.regionHashOrigin, 'node', '本地 sharp 指纹必须保留生产端 provenance');
    assert.match(out.next_step, /pre-verify/);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 对带叠加层截图使用干净帧证据而非标注像素', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const { system } = await import('../src/system.ts');
  const clean = await sharp(Buffer.alloc(64 * 64 * 3, 128), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  const annotated = await sharp(Buffer.alloc(64 * 64 * 3, 255), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  const original = system.frameRegionHash;
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${annotated.toString('base64')}`, '0'.repeat(64), {
      coordinateMap: { x: 0, y: 0, width: 1, height: 1, screen_width: 64, screen_height: 64 },
      sessionId: 'overlay-session', annotated: true, frameId: 77,
    });
    system.frameRegionHash = async (frameId) => {
      assert.equal(frameId, 77);
      return '0'.repeat(64);
    };
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown, e?: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute(
      { description: '干净帧按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId },
      { agent: { id: 'overlay-session' } },
    ));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.pre_verifiable, true);
    assert.equal(uiMemory.get(out.state_anchor.landmark_id)?.regionHash, '0'.repeat(64));
    assert.equal(uiMemory.get(out.state_anchor.landmark_id)?.regionHashOrigin, 'python', '原帧证据由 Python 生产');
  } finally {
    system.frameRegionHash = original;
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 哈希期间截图被取代时拒绝落库', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const { system } = await import('../src/system.ts');
  const png = await sharp(Buffer.alloc(64 * 64 * 3, 128), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  const data = `data:image/png;base64,${png.toString('base64')}`;
  const original = system.frameRegionHash;
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(data, '0'.repeat(64), {
      coordinateMap: { x: 0, y: 0, width: 1, height: 1, screen_width: 64, screen_height: 64 }, annotated: true, frameId: 78,
    });
    system.frameRegionHash = async () => {
      await contextManager.addScreenshot(data, '0'.repeat(64));
      return '0'.repeat(64);
    };
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '竞态按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /superseded/);
    assert.equal(uiMemory.size, 0);
  } finally {
    system.frameRegionHash = original;
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 的区域半径为 0 时不铸造或启用预验指纹', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const png = await sharp(Buffer.alloc(64 * 64 * 3, 128), { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`);
    const tool = createRememberUiTool({ regionVerifyRadius: 0 } as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '关闭预验按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.pre_verifiable, false);
    assert.equal(uiMemory.get(out.state_anchor.landmark_id)?.regionHash, undefined);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 保存的地标在点击前真实拦截外观漂移', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const { createClickMouseTool } = await import('../src/tools/clickMouse.ts');
  const { system } = await import('../src/system.ts');
  const flat = await sharp(Buffer.alloc(64 * 64 * 3, 128), {
    raw: { width: 64, height: 64, channels: 3 },
  }).png().toBuffer();
  const gradient = Buffer.alloc(64 * 64 * 3);
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const offset = (y * 64 + x) * 3;
    gradient[offset] = x * 4;
    gradient[offset + 1] = y * 4;
    gradient[offset + 2] = 128;
  }
  const changed = await sharp(gradient, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer();
  const originalCapture = system.captureScreen;
  const originalSize = system.getScreenSize;
  const originalClick = system.clickMouse;
  let clicks = 0;
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${flat.toString('base64')}`, '0'.repeat(16));
    const remember = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const saved = JSON.parse(await remember.execute({ description: '会漂移的按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    system.captureScreen = async () => changed;
    system.getScreenSize = async () => ({ width: 64, height: 64 });
    system.clickMouse = async () => { clicks++; };
    const click = createClickMouseTool({
      dryRun: false,
      enableApprovalGate: false,
      enableRiskGate: false,
      dangerPatterns: '',
      verifyActions: false,
      enableNotarizationLock: false,
      enableOcr: false,
      autoRemember: false,
      regionVerifyRadius: 0.15,
    } as unknown as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await click.execute({ x: 0.5, y: 0.5, target_description: '会漂移的按钮', from_memory_id: saved.state_anchor.landmark_id }));
    assert.equal(out.status, 'FAILED');
    assert.equal(out.state_anchor.pre_verification?.verdict, 'target-changed', JSON.stringify(out));
    assert.equal(clicks, 0, '外观漂移必须在物理派发前拦截');
    assert.equal(uiMemory.get(saved.state_anchor.landmark_id)?.failCount, 1);
  } finally {
    system.captureScreen = originalCapture;
    system.getScreenSize = originalSize;
    system.clickMouse = originalClick;
    contextManager.reset();
    uiMemory.reset();
  }
});

test('Python 地标预验只消费 Python 区域指纹，不落入 sharp 跨域比较', async () => {
  const { createClickMouseTool } = await import('../src/tools/clickMouse.ts');
  const { system } = await import('../src/system.ts');
  const backend = await import('../src/physicalBackend.ts');
  const originalCapture = system.captureScreen;
  const originalSize = system.getScreenSize;
  const originalClick = system.clickMouse;
  const requests: Array<Record<string, unknown>> = [];
  let serverRegionHash = 'f'.repeat(16);
  let clicks = 0;
  await backend.stopBackend();
  backend._setAdapterForTests({
    takeScreenshot: async (request: Record<string, unknown>) => {
      requests.push(request);
      return { ok: true, value: {
        dhash: '0'.repeat(16), region_dhash: serverRegionHash, width: 64, height: 64,
        unchanged: false, frame_id: null, transport: 'base64',
      } };
    },
  } as never);
  uiMemory.reset();
  try {
    const lm = uiMemory.remember('Python 漂移按钮', 0.4, 0.6, undefined, undefined,
      '1'.repeat(64), 0.15, 'python');
    system.captureScreen = async () => { throw new Error('Python 预验不得本地自截'); };
    system.getScreenSize = async () => ({ width: 64, height: 64 });
    system.clickMouse = async () => { clicks++; };
    const click = createClickMouseTool({
      dryRun: false, enableApprovalGate: false, enableRiskGate: false, dangerPatterns: '',
      verifyActions: false, enableNotarizationLock: false, enableOcr: false,
      autoRemember: false, regionVerifyRadius: 0.15,
    } as unknown as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await click.execute({
      x: 0.4, y: 0.6, target_description: 'Python 漂移按钮', from_memory_id: lm.id,
    }));
    assert.equal(out.status, 'FAILED');
    assert.equal(out.state_anchor.pre_verification?.verdict, 'target-changed');
    assert.equal(clicks, 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].metaOnly, true);
    assert.deepEqual(requests[0].wantRegionHash, { x: 0.4, y: 0.6, r: 0.15 });
    serverRegionHash = '0'.repeat(16);
    const unchanged = JSON.parse(await click.execute({
      x: 0.4, y: 0.6, target_description: 'Python 漂移按钮', from_memory_id: lm.id,
    }));
    assert.equal(unchanged.status, 'SUCCESS', JSON.stringify(unchanged));
    assert.equal(unchanged.pre_verified.appearance_match, true);
    assert.equal(clicks, 1, '同生产端同指纹必须放行物理点击');
  } finally {
    backend._setAdapterForTests(null);
    system.captureScreen = originalCapture;
    system.getScreenSize = originalSize;
    system.clickMouse = originalClick;
    uiMemory.reset();
  }
});

test('recall_ui 对无外观指纹的旧地标明确披露不可自动预验', async () => {
  const { createRecallUiTool } = await import('../src/tools/uiMemoryTools.ts');
  uiMemory.reset();
  try {
    uiMemory.remember('旧版无指纹按钮', 0.5, 0.5);
    const tool = createRecallUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ query: '旧版无指纹按钮' }));
    assert.match(out.state_anchor.landmarks[0], /pre_verifiable=false/);
    assert.match(out.next_step, /pre_verifiable=true/);
  } finally {
    uiMemory.reset();
  }
});

test('recall_ui 对缺少生产端 provenance 的旧指纹拒绝自动预验', async () => {
  const { createRecallUiTool } = await import('../src/tools/uiMemoryTools.ts');
  uiMemory.reset();
  try {
    uiMemory.restore({ landmarks: [{
      id: 1, description: '旧版未知指纹按钮', regionHash: '1'.repeat(64), regionRadius: 0.15,
      normalized: { x: 0.5, y: 0.5 }, successCount: 1, lastUsedAt: Date.now(),
    }], nextId: 2 });
    const tool = createRecallUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ query: '旧版未知指纹按钮' }));
    assert.match(out.state_anchor.landmarks[0], /pre_verifiable=false/);
  } finally {
    uiMemory.reset();
  }
});

test('recall_ui 不把其他 surface 的同名地标混入当前截图召回', async () => {
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRecallUiTool } = await import('../src/tools/uiMemoryTools.ts');
  contextManager.reset();
  uiMemory.reset();
  try {
    uiMemory.remember('同名按钮', 0.4, 0.6, undefined, undefined, undefined, undefined, undefined, 'host:0', 0);
    uiMemory.remember('同名按钮', 0.7, 0.2, undefined, undefined, undefined, undefined, undefined, 'host:1', 1);
    await contextManager.addScreenshot('data:image/png;base64,bm90LWFuLWltYWdl', undefined, { display: 0 });
    const recall = createRecallUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await recall.execute({ query: '同名按钮' }));
    assert.equal(out.state_anchor.landmarks.length, 1);
    assert.match(out.state_anchor.landmarks[0], /surface=host:0/);
    assert.doesNotMatch(out.state_anchor.landmarks[0], /host:1/);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 无截图证据时拒绝落库且不留半成品', async () => {
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  contextManager.reset();
  uiMemory.reset();
  try {
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '仅估计的按钮', x: 0.5, y: 0.5, screenshot_id: 999 }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.next_step, /take_screenshot/i);
    assert.equal(uiMemory.size, 0);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 截图解码失败时拒绝落库且不留半成品', async () => {
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot('data:image/png;base64,bm90LWFuLWltYWdl', 'ab'.repeat(8));
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '损坏截图中的按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(out.status, 'FAILED');
    assert.equal(uiMemory.size, 0);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 拒绝被新截图取代的旧截图身份', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#808080' } }).png().toBuffer();
  contextManager.reset();
  uiMemory.reset();
  try {
    const first = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`);
    await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`);
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '旧图按钮', x: 0.5, y: 0.5, screenshot_id: first.currentId }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /latest|fresh|superseded/i);
    assert.equal(uiMemory.size, 0);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 拒绝非法坐标图与裁剪区域外坐标', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#808080' } }).png().toBuffer();
  const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
  for (const scenario of [
    { map: { x: -0.1, y: 0, width: 0.5, height: 0.5, screen_width: 320, screen_height: 240 }, x: 0.5 },
    { map: { x: 0.25, y: 0, width: 0.5, height: 0.5, screen_width: 320, screen_height: 240 }, x: 0.001 },
  ]) {
    contextManager.reset();
    uiMemory.reset();
    try {
      const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`, undefined, { coordinateMap: scenario.map });
      const out = JSON.parse(await tool.execute({ description: '非法证据按钮', x: scenario.x, y: 0.5, screenshot_id: added.currentId }));
      assert.equal(out.status, 'FAILED');
      assert.equal(uiMemory.size, 0);
    } finally {
      contextManager.reset();
      uiMemory.reset();
    }
  }
});

test('remember_ui 拒绝跨会话截图证据', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#808080' } }).png().toBuffer();
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`, undefined, { sessionId: 'session-a' });
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown, exec?: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute(
      { description: '跨会话按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId },
      { agent: { session: { id: 'session-b' } } },
    ));
    assert.equal(out.status, 'FAILED');
    assert.equal(uiMemory.size, 0);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 保存配置区域半径，避免预验使用不同尺度', async () => {
  const { default: sharp } = await import('sharp');
  const { regionDhash } = await import('../src/perceptualHash.ts');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#808080' } }).png().toBuffer();
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`);
    const tool = createRememberUiTool({ regionVerifyRadius: 0.05 } as import('../src/config.ts').Config);
    const out = JSON.parse(await tool.execute({ description: '小半径按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(out.status, 'SUCCESS');
    const lm = uiMemory.get(out.state_anchor.landmark_id);
    assert.equal(lm?.regionRadius, 0.05);
    assert.equal(lm?.regionHash, await regionDhash(png, 0.5, 0.5, 0.05));
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});

test('recall 场景加成统一本地位串与服务端 hex 指纹域', async () => {
  const { bitsToHex } = await import('../src/perceptualHash.ts');
  const bits = '1'.repeat(64);
  uiMemory.reset();
  try {
    uiMemory.remember('hex 场景按钮', 0.5, 0.5, undefined, bitsToHex(bits));
    const withScene = uiMemory.recall('hex 场景按钮', 5, bits)[0];
    assert.ok(withScene, '同域场景指纹必须命中');
    uiMemory.reset();
    uiMemory.remember('hex 场景按钮', 0.5, 0.5);
    const withoutScene = uiMemory.recall('hex 场景按钮', 5, bits)[0];
    assert.ok(Math.abs((withScene.score - withoutScene.score) - 0.3) < 0.01, JSON.stringify({ withScene, withoutScene }));
  } finally {
    uiMemory.reset();
  }
});

test('remember_ui 使用原帧证据，不因成功交互后的屏幕变化拒绝保存', async () => {
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const { system } = await import('../src/system.ts');
  const original = system.frameRegionHash;
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot('data:image/png;base64,bm90LWFuLWltYWdl', 'a'.repeat(16), {
      coordinateMap: { x: 0, y: 0, width: 1, height: 1, screen_width: 64, screen_height: 64 },
      annotated: true, frameId: 91,
    });
    system.frameRegionHash = async (frameId, region) => {
      assert.equal(frameId, 91);
      assert.deepEqual(region, { x: 0.5, y: 0.5, r: 0.15 });
      return 'b'.repeat(16);
    };
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({ description: '交互后菜单项', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(uiMemory.get(out.state_anchor.landmark_id)?.regionHash,
      (await import('../src/perceptualHash.ts')).normalizeHash('b'.repeat(16)));
  } finally {
    system.frameRegionHash = original;
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 保存副屏局部坐标、身份与原帧指纹，召回披露坐标域', async () => {
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool, createRecallUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const { system } = await import('../src/system.ts');
  const original = system.frameRegionHash;
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot('data:image/png;base64,bm90LWFuLWltYWdl', 'a'.repeat(16), {
      annotated: true, frameId: 92, display: 1,
    });
    system.frameRegionHash = async (frameId, region) => {
      assert.equal(frameId, 92);
      assert.deepEqual(region, { x: 0.25, y: 0.75, r: 0.15 });
      return 'b'.repeat(16);
    };
    const remember = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await remember.execute({
      description: '副屏按钮', x: 0.25, y: 0.75, screenshot_id: added.currentId,
    }));
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.surface, 'host:1');
    assert.equal(out.state_anchor.display, 1);
    assert.equal(out.state_anchor.coordinate_space, 'surface_local');
    const lm = uiMemory.get(out.state_anchor.landmark_id)!;
    assert.deepEqual(lm.normalized, { x: 0.25, y: 0.75 });
    assert.equal(lm.surface, 'host:1');
    assert.equal(lm.display, 1);
    const recall = createRecallUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const recalled = JSON.parse(await recall.execute({ query: '副屏按钮' }));
    assert.match(recalled.state_anchor.landmarks[0], /surface=host:1/);
    assert.match(recalled.state_anchor.landmarks[0], /display=1/);
    assert.match(recalled.state_anchor.landmarks[0], /coordinate_space=surface_local/);
  } finally {
    system.frameRegionHash = original;
    contextManager.reset();
    uiMemory.reset();
  }
});

test('remember_ui 的副屏裁剪图按局部坐标取原帧区域指纹', async () => {
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const { system } = await import('../src/system.ts');
  const original = system.frameRegionHash;
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot('data:image/png;base64,bm90LWFuLWltYWdl', 'a'.repeat(16), {
      annotated: true, frameId: 93, display: 1,
      coordinateMap: { x: 0.25, y: 0.25, width: 0.5, height: 0.5, screen_width: 1280, screen_height: 720 },
    });
    system.frameRegionHash = async (frameId, region) => {
      assert.equal(frameId, 93);
      assert.deepEqual(region, { x: 0.5, y: 0.5, r: 0.15 });
      return 'b'.repeat(16);
    };
    const tool = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await tool.execute({
      description: '副屏裁剪按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId,
    }));
    assert.equal(out.status, 'SUCCESS');
    assert.deepEqual(out.state_anchor.normalized, { x: 0.5, y: 0.5 });
    assert.equal(out.state_anchor.surface, 'host:1');
    assert.equal(out.state_anchor.coordinate_space, 'surface_local');
  } finally {
    system.frameRegionHash = original;
    contextManager.reset();
    uiMemory.reset();
  }
});

test('地标按 surface 去重并在 dump/restore 后保留身份', () => {
  uiMemory.reset();
  try {
    const primary = uiMemory.remember('同一按钮', 0.5, 0.5, undefined, undefined, undefined, undefined, undefined, 'host:0', 0);
    const secondary = uiMemory.remember('同一按钮', 0.5, 0.5, undefined, undefined, undefined, undefined, undefined, 'host:1', 1);
    assert.notEqual(primary.id, secondary.id);
    assert.equal(uiMemory.remember('同一按钮', 0.5, 0.5, undefined, undefined, undefined, undefined, undefined, 'host:1', 1).id, secondary.id);
    const dump = uiMemory.dump();
    uiMemory.reset();
    uiMemory.restore(dump);
    assert.equal(uiMemory.get(secondary.id)?.surface, 'host:1');
    assert.equal(uiMemory.get(secondary.id)?.display, 1);
  } finally {
    uiMemory.reset();
  }
});

test('副屏记忆点击在同 surface 预验、前后取证并派发，自动记忆保留身份', async () => {
  const { resetVerifiedFactsForTests, listVerifiedFacts } = await import('../src/verifiedFacts.ts');
  const { createClickMouseTool } = await import('../src/tools/clickMouse.ts');
  const { system } = await import('../src/system.ts');
  const { focusTracker } = await import('../src/focusTracker.ts');
  const backend = await import('../src/physicalBackend.ts');
  const originalSize = system.getScreenSize;
  const originalClick = system.clickMouse;
  const originalSurfaceClick = (system as unknown as { clickMouseSurface?: unknown }).clickMouseSurface;
  const requests: Array<Record<string, unknown>> = [];
  const dispatched: Array<unknown[]> = [];
  let frameId = 0;
  await backend.stopBackend();
  backend._setAdapterForTests({
    takeScreenshot: async (request: Record<string, unknown>) => {
      requests.push(request);
      const after = requests.length >= 3;
      return { ok: true, value: {
        dhash: after ? 'a'.repeat(16) : '0'.repeat(16),
        phash: null,
        region_dhash: after ? 'a'.repeat(16) : '0'.repeat(16),
        width: 1280, height: 720, surface: request.surface,
        unchanged: false, frame_id: ++frameId,
        ...(request.metaOnly ? {} : { image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nWQAAAAASUVORK5CYII=' }),
        transport: 'base64',
      } };
    },
    frameDiff: async () => ({ ok: true, value: { changed_regions: [], region_count: 0 } }),
    getDisplays: async () => ({ ok: true, value: { displays: [
      { name: 'primary', x: 0, y: 0, width: 1920, height: 1080, primary: true },
      { name: 'secondary', x: 1920, y: 0, width: 1280, height: 720 },
    ] } }),
  } as never);
  uiMemory.reset();
  resetVerifiedFactsForTests();
  focusTracker.clear();
  focusTracker.set(0.2, 0.3, false);
  try {
    const lm = uiMemory.remember('副屏密码框', 0.4, 0.6, undefined, undefined, '0'.repeat(16), 0.15, 'python', 'host:1', 1);
    system.getScreenSize = async () => { throw new Error('副屏点击不得读取主屏尺寸'); };
    (system as unknown as { clickMouseSurface: (...args: unknown[]) => Promise<void> }).clickMouseSurface = async (...args) => {
      dispatched.push(args);
    };
    const click = createClickMouseTool({
      dryRun: false, enableApprovalGate: false, enableRiskGate: true, riskPatterns: '密码', dangerPatterns: '',
      verifyActions: true, adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.85,
      enableNotarizationLock: false, enableOcr: false, enableInteractivityProbe: false,
      autoRemember: true, regionVerifyRadius: 0.15, enableActionDynamics: false,
    } as unknown as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await click.execute({
      x: 0.4, y: 0.6, target_description: '副屏密码框', from_memory_id: lm.id,
      expected_change: '副屏面板展开',
    }));
    assert.equal(out.status, 'SUCCESS', JSON.stringify(out));
    assert.equal(out.state_anchor.surface, 'host:1');
    assert.equal(out.state_anchor.coordinate_space, 'surface_local');
    assert.equal(out.state_anchor.screen_resolution, '1280x720');
    assert.deepEqual(out.state_anchor.absolute_pixels, { x: 512, y: 432 });
    assert.ok(requests.length >= 3, '预验、前帧、后帧都必须真实采集');
    assert.ok(requests.every(r => r.surface === 'host:1'), JSON.stringify(requests));
    assert.equal(dispatched.length, 1);
    assert.deepEqual(dispatched[0].slice(0, 4), [0.4, 0.6, 'left', 'host:1']);
    const remembered = uiMemory.get(lm.id)!;
    assert.equal(remembered.surface, 'host:1');
    assert.equal(remembered.display, 1);
    assert.equal(remembered.successCount, 2);
    assert.deepEqual(focusTracker.get(), { x: 0.2, y: 0.3 }, '副屏局部坐标不得改写主屏焦点锚');
    assert.equal(focusTracker.isSensitive(), true, '副屏凭据点击必须保守保留全局敏感标记');
    const facts = listVerifiedFacts();
    assert.equal(facts.length, 1);
    assert.equal(facts[0].surface, 'host:1', '副屏点击的已证事实必须保留 surface 身份');
    assert.deepEqual(facts[0].point, { x: 0.4, y: 0.6 });
  } finally {
    resetVerifiedFactsForTests();
    focusTracker.clear();
    backend._setAdapterForTests(null);
    system.getScreenSize = originalSize;
    system.clickMouse = originalClick;
    const restored = system as unknown as { clickMouseSurface?: unknown };
    if (originalSurfaceClick === undefined) delete restored.clickMouseSurface;
    else restored.clickMouseSurface = originalSurfaceClick;
    uiMemory.reset();
  }
});

test('副屏记忆预验拒绝跨 surface 回执且零派发', async () => {
  const { createClickMouseTool } = await import('../src/tools/clickMouse.ts');
  const { system } = await import('../src/system.ts');
  const backend = await import('../src/physicalBackend.ts');
  const originalSurfaceSize = system.getSurfaceSize;
  const originalSurfaceClick = (system as unknown as { clickMouseSurface?: unknown }).clickMouseSurface;
  let dispatches = 0;
  await backend.stopBackend();
  backend._setAdapterForTests({
    takeScreenshot: async () => ({ ok: true, value: {
      dhash: 'a'.repeat(16), region_dhash: 'a'.repeat(16), width: 1280, height: 720,
      surface: 'host:0', unchanged: false, frame_id: 1,
    } }),
  } as never);
  uiMemory.reset();
  try {
    const lm = uiMemory.remember('副屏外观按钮', 0.4, 0.6, undefined, undefined, 'a'.repeat(16), 0.15, 'python', 'host:1', 1);
    system.getSurfaceSize = async () => ({ width: 1280, height: 720 });
    (system as unknown as { clickMouseSurface: (...args: unknown[]) => Promise<void> }).clickMouseSurface = async () => { dispatches++; };
    const click = createClickMouseTool({
      dryRun: false, enableApprovalGate: false, enableRiskGate: true, riskPatterns: '', dangerPatterns: '',
      verifyActions: true, adaptiveSettle: false, actionSettleMs: 1, noopSimilarityThreshold: 0.85,
      enableNotarizationLock: false, enableOcr: false, enableInteractivityProbe: false,
      autoRemember: false, regionVerifyRadius: 0.15, enableActionDynamics: false,
    } as unknown as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await click.execute({
      x: 0.4, y: 0.6, target_description: '副屏外观按钮', from_memory_id: lm.id,
    }));
    assert.equal(out.status, 'FAILED', JSON.stringify(out));
    assert.match(JSON.stringify(out), /different surface/);
    assert.equal(dispatches, 0, '跨屏外观证据不得授权点击');
  } finally {
    backend._setAdapterForTests(null);
    system.getSurfaceSize = originalSurfaceSize;
    const restored = system as unknown as { clickMouseSurface?: unknown };
    if (originalSurfaceClick === undefined) delete restored.clickMouseSurface;
    else restored.clickMouseSurface = originalSurfaceClick;
    uiMemory.reset();
  }
});

test('动作取证拒绝服务端回执的跨 surface 冒名', async () => {
  const backend = await import('../src/physicalBackend.ts');
  const { captureBefore, settleAndVerify } = await import('../src/actionVerifier.ts');
  await backend.stopBackend();
  backend._setAdapterForTests({
    takeScreenshot: async () => ({ ok: true, value: {
      dhash: 'a'.repeat(16), phash: null, region_dhash: null,
      transport: 'base64',
      image_base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      width: 1280, height: 720, surface: 'host:0', unchanged: false, frame_id: 1,
    } }),
  } as never);
  try {
    await assert.rejects(
      captureBefore({ x: 0.5, y: 0.5 }, 0.15, false, 'host:1'),
      /different surface/,
    );
    await assert.rejects(
      settleAndVerify(
        { screen: 'a'.repeat(64), region: null, focus: null, surface: 'host:1' },
        { tool: 'click', adaptive: false, settleMs: 0, threshold: 0.85, regionRadius: 0, surface: 'host:1' },
      ),
      /different surface/,
    );
  } finally {
    backend._setAdapterForTests(null);
  }
});

test('审批能力域按 surface 隔离，request_approval 保留目标 surface 绑定', async () => {
  const { approval, resetApproval, setConfirmCodeChannel } = await import('../src/approval.ts');
  const { createRequestApprovalTool } = await import('../src/tools/approvalTools.ts');
  resetApproval();
  let code = '';
  setConfirmCodeChannel(d => { code = d.confirmCode; });
  try {
    const tool = createRequestApprovalTool({ enableApprovalGate: true } as import('../src/config.ts').Config);
    const out = JSON.parse(await tool.execute({
      description: '仅副屏删除', scope_surface: 'host:1', scope_actions: 'click_mouse',
      target: { tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:1', target_description: '副屏删除记录' },
    }));
    assert.equal(out.state_anchor.target_binding.bound, true);
    const token = out.state_anchor.token as string;
    assert.equal(approval.validateCapability(token, { tool: 'click_mouse', surface: 'host:1' }).ok, true);
    const cross = approval.validateCapability(token, { tool: 'click_mouse', surface: 'host:0' });
    assert.equal(cross.ok, false);
    assert.match(cross.reason ?? '', /surface/i);
    assert.equal(approval.grantDetailed(token, true, { confirmCode: code }).ok, true);
    assert.equal(approval.validate(token, {
      tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:1', target_description: '副屏删除记录',
    }), true);
    assert.equal(approval.validate(token, {
      tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:0', target_description: '副屏删除记录',
    }), false);
  } finally {
    setConfirmCodeChannel(null);
    resetApproval();
  }
});

test('request_approval 将广告的动词/区域/次数能力域真实铸入令牌', async () => {
  const { approval, resetApproval, setConfirmCodeChannel } = await import('../src/approval.ts');
  const { createRequestApprovalTool } = await import('../src/tools/approvalTools.ts');
  resetApproval();
  let code = '';
  setConfirmCodeChannel(d => { code = d.confirmCode; });
  try {
    const tool = createRequestApprovalTool({ enableApprovalGate: true } as import('../src/config.ts').Config);
    const out = JSON.parse(await tool.execute({
      description: '仅删除副屏左上区域一次',
      scope_actions: 'click_mouse, drag_mouse',
      scope_surface: 'host:1',
      scope_region_x: 0, scope_region_y: 0, scope_region_w: 0.25, scope_region_h: 0.25,
      scope_max_uses: 1,
    }));
    const token = out.state_anchor.token as string;
    assert.equal(approval.validateCapability(token, {
      tool: 'click_mouse', x: 0.2, y: 0.2, surface: 'host:1',
    }).ok, true);
    assert.equal(approval.validateCapability(token, {
      tool: 'press_hotkey', x: 0.2, y: 0.2, surface: 'host:1',
    }).ok, false, '广告的动词白名单必须真实执法');
    assert.equal(approval.validateCapability(token, {
      tool: 'click_mouse', x: 0.8, y: 0.2, surface: 'host:1',
    }).ok, false, '广告的区域能力域必须真实执法');
    assert.equal(approval.grantDetailed(token, true, { confirmCode: code }).ok, true);
    assert.equal(approval.consume(token, {
      tool: 'click_mouse', x: 0.2, y: 0.2, surface: 'host:1',
    }), true);
    const invalid = await tool.execute({
      description: '非法次数', scope_max_uses: 0,
    });
    assert.match(String(invalid), /Invalid scope_max_uses/);
    const invalidSurface = await tool.execute({
      description: '非法副屏身份',
      target: { tool: 'click_mouse', x: 0.2, y: 0.2, surface: 'host:not-an-index' },
    });
    assert.match(String(invalidSurface), /Invalid surface identity/);
  } finally {
    setConfirmCodeChannel(null);
    resetApproval();
  }
});

test('危险副屏令牌点击缺少同屏新鲜度证据时在派发前 fail-closed', async () => {
  const { approval, resetApproval, setConfirmCodeChannel } = await import('../src/approval.ts');
  const { createClickMouseTool } = await import('../src/tools/clickMouse.ts');
  const { system } = await import('../src/system.ts');
  let clicks = 0;
  const original = system.clickMouseSurface;
  const originalSize = system.getSurfaceSize;
  (system as unknown as { clickMouseSurface: (...args: unknown[]) => Promise<void> }).clickMouseSurface = async () => { clicks++; };
  system.getSurfaceSize = async () => ({ width: 1280, height: 720 });
  resetApproval();
  let code = '';
  setConfirmCodeChannel(d => { code = d.confirmCode; });
  try {
    const pa = approval.request('副屏删除记录', {
      target: { tool: 'click_mouse', x: 0.5, y: 0.5, surface: 'host:1', target_description: '副屏删除记录' },
      scope: { surface: 'host:1', actions: ['click_mouse'] },
    });
    assert.equal(approval.grantDetailed(pa.token, true, { confirmCode: code }).ok, true);
    const click = createClickMouseTool({
      dryRun: false, verifyActions: true, enableApprovalGate: true, enableRiskGate: true,
      dangerPatterns: '删除', enableNotarizationLock: false, autoRemember: false,
    } as unknown as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await click.execute({
      x: 0.5, y: 0.5, coordinate_space: 'surface', surface: 'host:1',
      target_description: '副屏删除记录', approval_token: pa.token,
    }));
    assert.equal(out.status, 'ACTION_REQUIRED', JSON.stringify(out));
    assert.equal(out.state_anchor.reason, 'surface-freshness-unsupported');
    assert.equal(out.state_anchor.freshness_probe.note, 'surface-grounding-freshness-unsupported');
    assert.equal(clicks, 0, '缺同屏证据的危险动作不得派发');
    assert.equal(approval.status(pa.token).attempts, 0, '阻断不得消耗审批尝试预算');
  } finally {
    setConfirmCodeChannel(null);
    resetApproval();
    (system as unknown as { clickMouseSurface?: unknown }).clickMouseSurface = original;
    system.getSurfaceSize = originalSize;
  }
});

test('from_memory_id 拒绝把副屏地标坐标当主屏坐标点击', async () => {
  const { createClickMouseTool } = await import('../src/tools/clickMouse.ts');
  const { system } = await import('../src/system.ts');
  let clicks = 0;
  const original = system.clickMouse;
  system.clickMouse = async () => { clicks++; };
  uiMemory.reset();
  try {
    const lm = uiMemory.remember('副屏危险按钮', 0.5, 0.5, undefined, undefined, undefined, 0.15, 'python', 'host:1', 1);
    const click = createClickMouseTool({
      dryRun: false, verifyActions: false, enableApprovalGate: false, enableRiskGate: false,
      dangerPatterns: '', enableNotarizationLock: false, autoRemember: false,
    } as unknown as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await click.execute({
      x: 0.5, y: 0.5, coordinate_space: 'surface', surface: 'host:0',
      target_description: '副屏危险按钮', from_memory_id: lm.id,
    }));
    assert.equal(out.status, 'FAILED');
    assert.match(out.state_anchor.error, /surface/i);
    assert.equal(clicks, 0);
  } finally {
    system.clickMouse = original;
    uiMemory.reset();
  }
});

test('remember_ui 关闭预验时清除同地标旧指纹且召回同步披露', async () => {
  const { default: sharp } = await import('sharp');
  const { contextManager } = await import('../src/contextManager.ts');
  const { createRememberUiTool, createRecallUiTool } = await import('../src/tools/uiMemoryTools.ts');
  const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#808080' } }).png().toBuffer();
  contextManager.reset();
  uiMemory.reset();
  try {
    const added = await contextManager.addScreenshot(`data:image/png;base64,${png.toString('base64')}`);
    const enabled = createRememberUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const first = JSON.parse(await enabled.execute({ description: '可切换预验按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(first.state_anchor.pre_verifiable, true);
    const disabled = createRememberUiTool({ regionVerifyRadius: 0 } as import('../src/config.ts').Config) as unknown as { execute: (a: unknown) => Promise<string> };
    const second = JSON.parse(await disabled.execute({ description: '可切换预验按钮', x: 0.5, y: 0.5, screenshot_id: added.currentId }));
    assert.equal(second.state_anchor.landmark_id, first.state_anchor.landmark_id);
    assert.equal(second.state_anchor.pre_verifiable, false);
    assert.equal(uiMemory.get(first.state_anchor.landmark_id)?.regionHash, undefined);
    const recall = createRecallUiTool() as unknown as { execute: (a: unknown) => Promise<string> };
    const out = JSON.parse(await recall.execute({ query: '可切换预验按钮' }));
    assert.match(out.state_anchor.landmarks[0], /pre_verifiable=false/);
  } finally {
    contextManager.reset();
    uiMemory.reset();
  }
});
