// test/vlm.psi9.coordDomainParity.test.ts
// Ψ-9：坐标域反算律的**去平台锁 + 铸造点同律**契约册。
//
// 两条被闭合的 genuine 缺口（勘验取证）：
//   ① 平台锁 —— 反算门此前是 `preset?.id === 'qwen'` + 一条比能力表更窄的名字
//      正则（/qwen[23](?:\.\d+)?-vl/）。同一颗 qwen-vl 脑经硅基流动/OpenRouter/
//      Ollama/vLLM/LM Studio/custom 端点接入时零反算 ⇒ R1-9 金样的 273px 偏差；
//      未来代号（qwen4-vl）与无连字符标签形（qwen2.5vl:7b）同样漏判。
//   ② 铸造点分叉 —— 池/庭经 providers/cast.ts castProvider 铸造，该点只过硬顶
//      包装；且池的结构化路径（ProviderPool.chatJson 与 GlmClient.chatJson 的
//      救回臂）走 chat 文本 + 自行剥壳，**根本不经成员 chatJson** ⇒ 包装也够不着。
//      同一颗脑当主力 1.9px、当备脑 273px。
//
// 金样数字同源 R1-9 实弹（640×400 合成按钮，真值 center(320,190)）：裸回执
// [372,394,625,548]（0-1000 域）⇒ ×(0.64,0.4) ⇒ [238.08,157.6,400,219.2]。
// 铁律：绝不真实联网 —— 一切 fetch 经 fetchImpl 注入假实现。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// ─── 环境隔离：抹掉全部平台 envKeys（与 r21/vlm.glmClient 册同律） ───
const ENV_KEYS = [
  'GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY', 'GLM_BASE_URL', 'GLM_VLM_MODEL',
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
  'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'DASHSCOPE_API_KEY', 'ALIYUN_API_KEY',
  'MOONSHOT_API_KEY', 'ARK_API_KEY', 'VOLCENGINE_API_KEY', 'XAI_API_KEY',
  'GROK_API_KEY', 'SILICONFLOW_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY',
] as const;
const savedEnv = new Map<string, string | undefined>();
for (const k of ENV_KEYS) {
  savedEnv.set(k, process.env[k]);
  delete process.env[k];
}

const glm = await import('../src/vlm/glmClient.ts');
const { castProvider } = await import('../src/vlm/providers/cast.ts');
const { createProviderPool } = await import('../src/vlm/providers/failover.ts');
const { createEnsembleCourt } = await import('../src/vlm/providers/ensemble.ts');
const { getPreset } = await import('../src/vlm/providers/registry.ts');

after(() => {
  glm.attachFailoverPool(null);
  glm.resetGlmClient();
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// ─── 素材工厂 ───

/** 合成截图头（PNG IHDR / JPEG SOF0 载宽高）—— 反算层只读头部 */
function shotB64(width: number, height: number, codec: 'png' | 'jpeg' = 'png'): string {
  if (codec === 'png') {
    const b = Buffer.alloc(24);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(width, 16);
    b.writeUInt32BE(height, 20);
    return b.toString('base64');
  }
  const b = Buffer.alloc(32);
  b.set([0xff, 0xd8, 0xff, 0xc0], 0);
  b.writeUInt16BE(17, 4);
  b[8] = 8;
  b.writeUInt16BE(height, 7);
  b.writeUInt16BE(width, 9);
  return b.toString('base64');
}

const GARBAGE = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3OA==';
const RAW = [372, 394, 625, 548];
const WANT = [372 * 0.64, 394 * 0.4, 625 * 0.64, 548 * 0.4];
const ELEMENTS = JSON.stringify({ elements: [{ id: 'e1', label: '提交订单', role: 'button', bbox: [...RAW] }] });

type Dialect = 'openai' | 'anthropic' | 'gemini';

/** 按线协议方言回放一条成功回执（content 为模型正文） */
function dialectReply(content: string, dialect: Dialect): Response {
  const payload = dialect === 'anthropic'
    ? { content: [{ type: 'text', text: content }] }
    : dialect === 'gemini'
      ? { candidates: [{ content: { parts: [{ text: content }] } }] }
      : { choices: [{ message: { role: 'assistant', content } }] };
  return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
}

/** 假 fetch：记录拨号并按方言回放（status 可注入失败） */
function fake(content: string, dialect: Dialect = 'openai', status = 200): {
  fetchImpl: typeof fetch;
  calls: Array<{ url: string; body: any }>;
} {
  const calls: Array<{ url: string; body: any }> = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    if (status !== 200) {
      return new Response('{"error":{"message":"boom"}}', { status, headers: { 'Content-Type': 'application/json' } });
    }
    return dialectReply(content, dialect);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function req(b64 = shotB64(640, 400)): any {
  return { images: [{ base64: b64, mime: 'image/png' }], prompt: '列出元素', timeoutMs: 500, maxRetries: 0 };
}

/** 断言四坐标已反算（1e-9 容差） */
function assertRescaled(bbox: number[], label: string): void {
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(bbox[i]! - WANT[i]!) < 1e-9, `${label} 坐标[${i}] ${bbox[i]} ≈ ${WANT[i]}`);
  }
}

// ═══ Ψ-9a 平台锁拆除：同一颗脑经任何平台同精度 ═══

test('Ψ-9a-1: 硅基流动 + 命名空间形 Qwen/Qwen2.5-VL-72B-Instruct ⇒ 反算（旧平台锁下零反算）', async () => {
  const { fetchImpl, calls } = fake(ELEMENTS);
  const client = new glm.GlmClient({
    platform: 'siliconflow', model: 'Qwen/Qwen2.5-VL-72B-Instruct', apiKey: 'sk-test-sf', fetchImpl,
  });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.ok(calls[0]!.url.includes('siliconflow'), '确经硅基流动端点');
  assertRescaled(r.value!.elements[0]!.bbox, '硅基流动');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9a-2: OpenRouter + qwen3-vl-plus ⇒ 反算（旧平台锁下零反算）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({ platform: 'openrouter', model: 'qwen3-vl-plus', apiKey: 'sk-test-or', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assertRescaled(r.value!.elements[0]!.bbox, 'OpenRouter');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9a-3: Ollama 本地免钥 + 标签形 qwen2.5vl:7b ⇒ 反算（旧正则要求连字符，漏判）', async () => {
  const { fetchImpl, calls } = fake(ELEMENTS);
  const client = new glm.GlmClient({ platform: 'ollama', model: 'qwen2.5vl:7b', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true, '本地脑免钥直连');
  assert.ok(calls[0]!.url.includes('11434'), 'Ollama 端点');
  assertRescaled(r.value!.elements[0]!.bbox, 'Ollama');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9a-4: vLLM / LM Studio 本地脑 + qwen2.5-vl-7b-instruct ⇒ 反算', async () => {
  for (const platform of ['vllm', 'lmstudio']) {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform, model: 'qwen2.5-vl-7b-instruct', fetchImpl });
    const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
    assert.equal(r.ok, true, `${platform} 免钥直连`);
    assertRescaled(r.value!.elements[0]!.bbox, platform);
    assert.equal(r.note, 'qwen-coord-rescaled', `${platform} 注记`);
  }
});

test('Ψ-9a-5: custom 未登记端点（registry 查无）+ qwen3-vl-plus ⇒ 反算（家族证据与平台名无关）', async () => {
  const { fetchImpl, calls } = fake(ELEMENTS);
  const client = new glm.GlmClient({
    platform: 'my-gateway', baseUrl: 'https://gw.internal/v1', model: 'qwen3-vl-plus', apiKey: 'sk-gw', fetchImpl,
  });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.equal(calls[0]!.url, 'https://gw.internal/v1/chat/completions');
  assertRescaled(r.value!.elements[0]!.bbox, 'custom 端点');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9a-6: 未来代号 qwen4-vl-235b-a22b（零登记）经非 qwen 平台 ⇒ 反算（前缀家族前向兼容）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({
    platform: 'siliconflow', model: 'Qwen/Qwen4-VL-235B-A22B-Instruct-2601', apiKey: 'sk-test-sf', fetchImpl,
  });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assertRescaled(r.value!.elements[0]!.bbox, '未来代号');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9a-7: 命名空间形与本名逐值同判（剥壳律在反算面生效）', async () => {
  const outs: number[][] = [];
  for (const model of ['Qwen/Qwen2.5-VL-72B-Instruct', 'Qwen2.5-VL-72B-Instruct']) {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'siliconflow', model, apiKey: 'sk-test-sf', fetchImpl });
    const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
    assert.equal(r.ok, true);
    outs.push(r.value!.elements[0]!.bbox);
  }
  assert.deepEqual(outs[0], outs[1], 'vendor/ 前缀不影响反算结果');
});

test('Ψ-9a-8: JPEG 生产形态 + 对象方言 bbox 在非 qwen 平台同样反算', async () => {
  const content = JSON.stringify({ words: [{ text: '提交订单', bbox: { x0: 372, y0: 394, x1: 625, y1: 548 } }] });
  const { fetchImpl } = fake(content);
  const client = new glm.GlmClient({ platform: 'openrouter', model: 'qwen3-vl-plus', apiKey: 'sk-or', fetchImpl });
  const r = await client.chatJson<{ words: Array<{ bbox: { x0: number; y0: number; x1: number; y1: number } }> }>(
    req(shotB64(640, 400, 'jpeg')),
  );
  assert.equal(r.ok, true);
  const w = r.value!.words[0]!.bbox;
  assert.ok(Math.abs(w.x0 - WANT[0]!) < 1e-9 && Math.abs(w.y1 - WANT[3]!) < 1e-9);
  assert.equal(r.note, 'qwen-coord-rescaled');
});

// ═══ Ψ-9b 线协议无关：anthropic/gemini 方言网关上的 qwen 脑 ═══

test('Ψ-9b-1: anthropic 方言网关 + qwen3-vl-plus ⇒ 反算（旧代码只在 openai 分支挂包装）', async () => {
  const { fetchImpl, calls } = fake(ELEMENTS, 'anthropic');
  const client = new glm.GlmClient({ platform: 'anthropic', model: 'qwen3-vl-plus', apiKey: 'sk-an', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.ok(calls[0]!.url.endsWith('/v1/messages'), 'Messages 方言');
  assertRescaled(r.value!.elements[0]!.bbox, 'anthropic 方言');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9b-2: gemini 方言网关 + qwen2.5-vl-72b-instruct ⇒ 反算', async () => {
  const { fetchImpl, calls } = fake(ELEMENTS, 'gemini');
  const client = new glm.GlmClient({ platform: 'gemini', model: 'qwen2.5-vl-72b-instruct', apiKey: 'sk-gm', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.ok(calls[0]!.url.includes(':generateContent'), 'generateContent 方言');
  assertRescaled(r.value!.elements[0]!.bbox, 'gemini 方言');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

// ═══ Ψ-9c 铸造点同律：池/庭备脑与主力同精度 ═══

test('Ψ-9c-1: castProvider（池/庭唯一铸造点）+ 硅基流动 qwen-vl ⇒ chatJson 反算', async () => {
  const preset = getPreset('siliconflow');
  assert.ok(preset !== null, '硅基流动预设在册');
  const { fetchImpl } = fake(ELEMENTS);
  const p = castProvider(preset!, 'sk-test-sf', preset!.baseUrl, 'Qwen/Qwen2.5-VL-72B-Instruct', fetchImpl);
  const r = await p.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assertRescaled(r.value!.elements[0]!.bbox, 'castProvider');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9c-2: ProviderPool.chatJson（自行剥壳路径）⇒ 反算 + 注记（包装够不着的那条路）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const pool = createProviderPool({
    provider: 'siliconflow', apiKey: 'sk-test-sf', model: 'Qwen/Qwen2.5-VL-72B-Instruct', fetchImpl,
  });
  assert.equal(pool.size, 1);
  const r = await pool.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assertRescaled(r.value!.elements[0]!.bbox, '池结构化路径');
  assert.equal(r.note, 'qwen-coord-rescaled');
});

test('Ψ-9c-3: GlmClient 救回臂 —— 主力全败、备脑（Ollama qwen2.5vl:7b）救回 ⇒ 备脑坐标同样反算', async () => {
  const calls: string[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    void init;
    // 主力（openai 云）恒 500；备脑（本机 Ollama）回放 0-1000 域回执
    if (u.includes('11434')) return dialectReply(ELEMENTS, 'openai');
    return new Response('{"error":{"message":"primary down"}}', { status: 500, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const pool = createProviderPool({
    provider: 'openai', apiKey: 'sk-primary', fallbacks: ['ollama=qwen2.5vl:7b'], fetchImpl,
  });
  assert.ok(pool.size >= 2, '主力 + 备脑入池');
  glm.attachFailoverPool(pool);
  const client = new glm.GlmClient({ platform: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-primary', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true, '备脑救回');
  assertRescaled(r.value!.elements[0]!.bbox, '救回臂备脑');
  assert.equal(r.note, 'qwen-coord-rescaled', '备脑坐标域注记（旧路径此处零反算 ⇒ 273px 偏差）');
  assert.ok(calls.some(u => u.includes('11434')), '确经备脑拨号');
  glm.attachFailoverPool(null); // 池是模块级注入 —— 用毕即摘，免污染后续用例
});

test('Ψ-9c-4: 合议庭（createEnsembleCourt → castProvider）⇒ 融合元素中心落在反算后的真值上', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const court = createEnsembleCourt({ extraProviders: ['ollama=qwen2.5vl:7b'], fetchImpl });
  const e = await court.askElements({ images: [{ base64: shotB64(640, 400) }], prompt: '列出元素' });
  assert.ok(e.fusedFrom >= 1);
  assert.equal(e.elements.length, 1);
  const c = e.elements[0]!.center;
  // 反算后中心 (319.04,188.4) ≈ 真值 (320,190)；未反算则中心 (498.5,471) 偏差 >250px
  assert.ok(Math.hypot(c.x - 320, c.y - 190) < 2, `庭内反算中心误差 ${Math.hypot(c.x - 320, c.y - 190).toFixed(2)}px < 2px`);
});

// ═══ Ψ-9d 零影响律 + 灰度安全（新路径同守三门） ═══

test('Ψ-9d-1: 非 qwen 家族脑经硅基流动 ⇒ 值原样、无注记（零影响）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({
    platform: 'siliconflow', model: 'deepseek-ai/DeepSeek-V3.2', apiKey: 'sk-sf', fetchImpl,
  });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.elements[0]!.bbox, RAW, '无家族证据 ⇒ 不动');
  assert.equal(r.note, undefined);
});

test('Ψ-9d-2: 公司自有脑 deepseek-flash ⇒ 坐标域 unknown ⇒ 值原样、无注记（绝不臆造域）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({ platform: 'deepseek', model: 'deepseek-flash', apiKey: 'sk-ds', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.elements[0]!.bbox, RAW);
  assert.equal(r.note, undefined, '公司脑坐标域无文档证据 ⇒ 不猜（待实测/显式立法）');
});

test('Ψ-9d-3: 灰度 —— 请求图宽高不可解析（脏 base64）⇒ 原样 + ambiguous（新平台同律）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({ platform: 'openrouter', model: 'qwen3-vl-plus', apiKey: 'sk-or', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req(GARBAGE));
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.elements[0]!.bbox, RAW);
  assert.equal(r.note, 'coord-domain-ambiguous');
});

test('Ψ-9d-4: 灰度 —— 节点签名不过（>1000 / 非整数）⇒ 该节点原样 + ambiguous', async () => {
  const content = JSON.stringify({ elements: [{ bbox: [1536, 100, 2000, 400] }, { bbox: [372.5, 394, 625, 548] }] });
  const { fetchImpl } = fake(content);
  const client = new glm.GlmClient({ platform: 'siliconflow', model: 'Qwen/Qwen2.5-VL-72B-Instruct', apiKey: 'sk-sf', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req(shotB64(1920, 1080)));
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.elements[0]!.bbox, [1536, 100, 2000, 400]);
  assert.deepEqual(r.value!.elements[1]!.bbox, [372.5, 394, 625, 548]);
  assert.equal(r.note, 'coord-domain-ambiguous');
});

test('Ψ-9d-5: 灰度 —— 回执无 bbox 节点 ⇒ 无注记零干扰；ok:false ⇒ 零接触', async () => {
  const okNoBbox = fake(JSON.stringify({ verdict: 'confirmed', confidence: 1 }));
  const c1 = new glm.GlmClient({ platform: 'openrouter', model: 'qwen3-vl-plus', apiKey: 'sk-or', fetchImpl: okNoBbox.fetchImpl });
  const r1 = await c1.chatJson<{ verdict: string }>(req());
  assert.equal(r1.ok, true);
  assert.equal(r1.value!.verdict, 'confirmed');
  assert.equal(r1.note, undefined);

  const failed = fake(ELEMENTS, 'openai', 500);
  const c2 = new glm.GlmClient({ platform: 'openrouter', model: 'qwen3-vl-plus', apiKey: 'sk-or', fetchImpl: failed.fetchImpl });
  const r2 = await c2.chatJson(req());
  assert.equal(r2.ok, false);
  assert.equal(r2.note, undefined);
});

test('Ψ-9d-6: qwen 预设 + 无代号老系 qwen-vl-max ⇒ 平台提示仍诚实标注 ambiguous（与 MC-7b 同律）', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({ platform: 'qwen', model: 'qwen-vl-max', apiKey: 'sk-qwen', fetchImpl });
  const r = await client.chatJson<{ elements: Array<{ bbox: number[] }> }>(req());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value!.elements[0]!.bbox, RAW, '无家族证据 ⇒ 不猜域');
  assert.equal(r.note, 'coord-domain-ambiguous');
});

test('Ψ-9d-7: 反算律不改 ok/error/raw，且 chat 纯文本路径零接触', async () => {
  const { fetchImpl } = fake(ELEMENTS);
  const client = new glm.GlmClient({ platform: 'siliconflow', model: 'Qwen/Qwen2.5-VL-72B-Instruct', apiKey: 'sk-sf', fetchImpl });
  const j = await client.chatJson<{ elements: unknown[] }>(req());
  assert.equal(j.ok, true);
  assert.equal(j.raw, ELEMENTS, 'raw 恒为模型原文（未被反算改写）');
  const t = await client.chat(req());
  assert.equal(t.ok, true);
  assert.equal(t.text, ELEMENTS, 'chat 文本路径无坐标可修 ⇒ 原文直传');
  assert.equal((t as { note?: string }).note, undefined);
});