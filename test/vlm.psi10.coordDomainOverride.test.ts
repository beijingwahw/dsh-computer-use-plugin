// test/vlm.psi10.coordDomainOverride.test.ts
// Ψ-10：坐标域的**显式覆写发现路**契约册（modelCaps 立法的第三条路）。
//
// 被闭合的 genuine 缺口（勘验取证）：modelCaps.ts 头注立法「无证据 ⇒ unknown，
// 调用方据此走经验发现路径（probe 体检 / 400 错误体协商 / **显式覆写**）」——
// 前两条各有实现（Ψ-7 probe / Ψ-8 capabilityNegotiation），第三条全仓零机器面。
// 而坐标域**恰恰两条都发现不了**：probe 的 visionGuessed 只判视觉有无，400 错误
// 体从不携带坐标域信息。故未登记家族（公司未来视觉模型 deepseek-v9-*、无代号
// 老系 qwen-vl-max、本地微调 VL）的千分域回执只有两种命运：被当像素原样消费
// （R1-9 金样 273px/IoU=0 误差族），或永远 ambiguous。用户从厂商文档得来的
// 确切知识**无法进入机器** —— 这正是「适配所有模型以及未来该公司的模型」的
// 最后一公里。
//
// 修法：coordDomain 单一叶子加三态覆写（auto/thousand/pixel），经 config 新旋钮
// vlmCoordDomain → configureVlm 接线；Ψ-9 的四路消费面（两铸造点 + 池 chatJson +
// 单例救回臂）同源生效。注记诚实归因：家族证据驱动 ⇒ 'qwen-coord-rescaled'；
// 仅显式覆写驱动 ⇒ 'coord-domain-rescaled'（绝不冒领 qwen 出处）。
// 铁律：绝不真实联网 —— fetchImpl 注入或 globalThis.fetch 覆写（用毕即还原）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// ─── 环境隔离：抹掉全部平台 envKeys（与 r21/Ψ-9 册同律） ───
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
const { setCoordDomainOverride, wrapCoordDomain } = await import('../src/vlm/providers/coordDomain.ts');
const { createOpenAiProvider } = await import('../src/vlm/providers/openai.ts');
const vlmBarrel = await import('../src/vlm/index.ts');
const { Config } = await import('../src/config.ts');

const savedFetch = globalThis.fetch;

after(() => {
  setCoordDomainOverride('auto');
  vlmBarrel.configureVlm({}); // 池/级联/覆写摘除（幂等）—— 不留模块级状态
  glm.attachFailoverPool(null);
  glm.resetGlmClient();
  globalThis.fetch = savedFetch;
  for (const [k, v] of savedEnv) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// ─── 素材工厂（与 Ψ-9 册同源金样数字） ───

function shotB64(width: number, height: number): string {
  const b = Buffer.alloc(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b.toString('base64');
}

const GARBAGE = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVoxMjM0NTY3OA==';
const RAW = [372, 394, 625, 548];
const WANT = [372 * 0.64, 394 * 0.4, 625 * 0.64, 548 * 0.4];
const ELEMENTS = JSON.stringify({ elements: [{ id: 'e1', label: '提交订单', role: 'button', bbox: [...RAW] }] });
/** 公司未来视觉模型名（能力表无登记 ⇒ coordDomain unknown） */
const FUTURE_DS = 'deepseek-v9-omni';

function reply(content: string, status = 200): Response {
  if (status !== 200) {
    return new Response('{"error":{"message":"boom"}}', { status, headers: { 'Content-Type': 'application/json' } });
  }
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function fake(content: string, status = 200): { fetchImpl: typeof fetch; calls: Array<{ url: string; body: any }> } {
  const calls: Array<{ url: string; body: any }> = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return reply(content, status);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function req(b64 = shotB64(640, 400)): any {
  return { images: [{ base64: b64, mime: 'image/png' }], prompt: '列出元素', timeoutMs: 500, maxRetries: 0 };
}

function assertRescaled(bbox: number[], label: string): void {
  for (let i = 0; i < 4; i++) {
    assert.ok(Math.abs(bbox[i]! - WANT[i]!) < 1e-9, `${label} 坐标[${i}] ${bbox[i]} ≈ ${WANT[i]}`);
  }
}

/** 覆写作用域（try/finally 还原 auto —— 模块级状态不留给后续用例） */
async function withMode(mode: unknown, fn: () => Promise<void>): Promise<void> {
  setCoordDomainOverride(mode);
  try {
    await fn();
  } finally {
    setCoordDomainOverride('auto');
  }
}

type Elements = { elements: Array<{ bbox: number[] }> };

// ═══ Ψ-10a 核心律：三态覆写 × 家族证据 × 诚实归因 ═══

test('Ψ-10a-1: 公司未来视觉模型（能力表 unknown）+ 明示 thousand ⇒ 反算生效 + coord-domain-rescaled', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl, calls } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'deepseek', model: FUTURE_DS, apiKey: 'sk-ds', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assert.equal(calls[0]!.url, 'https://api.deepseek.com/chat/completions');
    assertRescaled(r.value!.elements[0]!.bbox, '公司未来脑');
    assert.equal(r.note, 'coord-domain-rescaled', '显式覆写驱动的注记（不冒领 qwen 出处）');
  });
});

test('Ψ-10a-2: 全未登记名（some-future-brain-9000）+ 明示 thousand ⇒ 同样反算（零登记接入）', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'openai', model: 'some-future-brain-9000', apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assertRescaled(r.value!.elements[0]!.bbox, '未登记脑');
    assert.equal(r.note, 'coord-domain-rescaled');
  });
});

test('Ψ-10a-3: 无代号老系 qwen-vl-max（本库无域证据）+ 明示 thousand ⇒ 反算（用户知识补机器盲区）', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'qwen', model: 'qwen-vl-max', apiKey: 'sk-qw', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assertRescaled(r.value!.elements[0]!.bbox, '老系');
    assert.equal(r.note, 'coord-domain-rescaled', '平台提示不足以反算，覆写才是证据 ⇒ 归因覆写');
  });
});

test('Ψ-10a-4: 家族已有证据（qwen3-vl-plus）+ 明示 thousand ⇒ 注记仍归因家族 qwen-coord-rescaled', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'qwen', model: 'qwen3-vl-plus', apiKey: 'sk-qw', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assertRescaled(r.value!.elements[0]!.bbox, '家族脑');
    assert.equal(r.note, 'qwen-coord-rescaled', 'R2-1 既有注记逐字不变（r21 钉死契约）');
  });
});

test('Ψ-10a-5: 明示 pixel + qwen3-vl-plus ⇒ 值原样、零注记（用户明示压过家族推定）', async () => {
  await withMode('pixel', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'qwen', model: 'qwen3-vl-plus', apiKey: 'sk-qw', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assert.deepEqual(r.value!.elements[0]!.bbox, RAW, '明示像素域 ⇒ 绝不反算');
    assert.equal(r.note, undefined);
  });
});

test('Ψ-10a-6: 明示 pixel ⇒ wrapCoordDomain 恒等返回 inner（零包装零开销）', async () => {
  await withMode('pixel', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const inner = createOpenAiProvider({ model: 'qwen3-vl-plus', apiKey: 'sk-qw', fetchImpl });
    assert.equal(wrapCoordDomain(inner), inner, 'pixel 覆写 ⇒ 不包装');
    assert.equal(wrapCoordDomain(inner, true), inner, '平台提示亦不包装');
  });
});

test('Ψ-10a-7: auto（缺省）⇒ Ψ-9 行为逐字保留（未来脑不动、qwen 家族反算）', async () => {
  await withMode('auto', async () => {
    const a = fake(ELEMENTS);
    const future = new glm.GlmClient({ platform: 'deepseek', model: FUTURE_DS, apiKey: 'sk-ds', fetchImpl: a.fetchImpl });
    const rf = await future.chatJson<Elements>(req());
    assert.equal(rf.ok, true);
    assert.deepEqual(rf.value!.elements[0]!.bbox, RAW, '无证据不猜（Ψ-9 律）');
    assert.equal(rf.note, undefined);
    const b = fake(ELEMENTS);
    const qwen = new glm.GlmClient({ platform: 'qwen', model: 'qwen3-vl-plus', apiKey: 'sk-qw', fetchImpl: b.fetchImpl });
    const rq = await qwen.chatJson<Elements>(req());
    assertRescaled(rq.value!.elements[0]!.bbox, 'auto 下的家族脑');
    assert.equal(rq.note, 'qwen-coord-rescaled');
  });
});

test('Ψ-10a-8: 脏值消毒 —— 非三态字面量一律归 auto；trim + 大小写容忍', async () => {
  for (const dirty of [null, undefined, 42, {}, [], '', '   ', 'banana', 'thousand-ish', true]) {
    await withMode(dirty, async () => {
      const { fetchImpl } = fake(ELEMENTS);
      const client = new glm.GlmClient({ platform: 'openai', model: 'some-future-brain-9000', apiKey: 'sk-oai', fetchImpl });
      const r = await client.chatJson<Elements>(req());
      assert.deepEqual(r.value!.elements[0]!.bbox, RAW, `脏值 ${String(dirty)} ⇒ auto ⇒ 不动`);
      assert.equal(r.note, undefined);
    });
  }
  await withMode('  THOUSAND  ', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'openai', model: 'some-future-brain-9000', apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assertRescaled(r.value!.elements[0]!.bbox, 'trim+大小写');
  });
  await withMode('Pixel', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'qwen', model: 'qwen3-vl-plus', apiKey: 'sk-qw', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.deepEqual(r.value!.elements[0]!.bbox, RAW, 'Pixel ⇒ pixel');
  });
});

// ═══ Ψ-10b 三闸安全在覆写下不打折（明示只补「家族证据」这一闸） ═══

test('Ψ-10b-1: 明示 thousand + 图宽高不可解析 ⇒ 值不动 + ambiguous（第二闸仍执法）', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'openai', model: FUTURE_DS, apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<Elements>(req(GARBAGE));
    assert.equal(r.ok, true);
    assert.deepEqual(r.value!.elements[0]!.bbox, RAW, '无宽高 ⇒ 绝不猜比例');
    assert.equal(r.note, 'coord-domain-ambiguous');
  });
});

test('Ψ-10b-2: 明示 thousand + 越域签名（>1000 / 非整数）⇒ 该节点不动 + ambiguous（第三闸仍执法）', async () => {
  await withMode('thousand', async () => {
    const content = JSON.stringify({ elements: [{ bbox: [1536, 100, 2000, 400] }, { bbox: [372.5, 394, 625, 548] }] });
    const { fetchImpl } = fake(content);
    const client = new glm.GlmClient({ platform: 'openai', model: FUTURE_DS, apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<Elements>(req(shotB64(1920, 1080)));
    assert.equal(r.ok, true);
    assert.deepEqual(r.value!.elements[0]!.bbox, [1536, 100, 2000, 400], '像素域特征 ⇒ 不动');
    assert.deepEqual(r.value!.elements[1]!.bbox, [372.5, 394, 625, 548], '非整数 ⇒ 不猜');
    assert.equal(r.note, 'coord-domain-ambiguous');
  });
});

test('Ψ-10b-3: 明示 thousand + 回执无 bbox ⇒ 零注记零干扰', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(JSON.stringify({ verdict: 'confirmed', confidence: 1 }));
    const client = new glm.GlmClient({ platform: 'openai', model: FUTURE_DS, apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<{ verdict: string }>(req());
    assert.equal(r.ok, true);
    assert.equal(r.value!.verdict, 'confirmed');
    assert.equal(r.note, undefined);
  });
});

test('Ψ-10b-4: 明示 thousand + ok:false 回执 ⇒ 零接触（error/raw 原样、无注记）', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake('', 500);
    const client = new glm.GlmClient({ platform: 'openai', model: FUTURE_DS, apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, false);
    assert.equal(r.note, undefined);
    assert.match(r.error!, /openai/);
  });
});

test('Ψ-10b-5: 明示 pixel + qwen 预设老系 ⇒ 连 ambiguous 也不发（用户已明示，无歧义可报）', async () => {
  await withMode('pixel', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'qwen', model: 'qwen-vl-max', apiKey: 'sk-qw', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assert.deepEqual(r.value!.elements[0]!.bbox, RAW);
    assert.equal(r.note, undefined, 'pixel 明示 ⇒ 不再报 ambiguous');
  });
});

test('Ψ-10b-6: 覆写只动 bbox —— raw 原文与 chat 纯文本路径逐字不变', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const client = new glm.GlmClient({ platform: 'openai', model: FUTURE_DS, apiKey: 'sk-oai', fetchImpl });
    const r = await client.chatJson<Elements>(req());
    assert.equal(r.raw, ELEMENTS, 'raw 永不改写（审计面保真）');
    const t = await client.chat(req());
    assert.equal(t.ok, true);
    assert.equal(t.text, ELEMENTS, 'chat 文本路径零接触');
    assert.equal((t as { note?: string }).note, undefined);
  });
});

// ═══ Ψ-10c 四路消费面同律（Ψ-9 单一叶子的红利：覆写一处落地，四路皆生效） ═══

test('Ψ-10c-1: castProvider（池/庭铸造点）+ 硅基流动未来名 ⇒ 覆写生效', async () => {
  await withMode('thousand', async () => {
    const preset = getPreset('siliconflow')!;
    const { fetchImpl } = fake(ELEMENTS);
    const p = castProvider(preset, 'sk-sf', preset.baseUrl, 'vendorX/Future-VL-9000', fetchImpl);
    const r = await p.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assertRescaled(r.value!.elements[0]!.bbox, 'castProvider');
    assert.equal(r.note, 'coord-domain-rescaled');
  });
});

test('Ψ-10c-2: ProviderPool.chatJson（自行剥壳路径）⇒ 覆写生效', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const pool = createProviderPool({ provider: 'openai', apiKey: 'sk-oai', model: FUTURE_DS, fetchImpl });
    assert.equal(pool.size, 1);
    const r = await pool.chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assertRescaled(r.value!.elements[0]!.bbox, '池结构化路径');
    assert.equal(r.note, 'coord-domain-rescaled');
  });
});

test('Ψ-10c-3: GlmClient 救回臂 —— 主力全败、备脑（Ollama 未来名）救回 ⇒ 覆写同律', async () => {
  await withMode('thousand', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: unknown) => {
      const u = String(url);
      calls.push(u);
      if (u.includes('11434')) return reply(ELEMENTS);
      return reply('', 500);
    }) as typeof fetch;
    const pool = createProviderPool({
      provider: 'openai', apiKey: 'sk-primary', fallbacks: [`ollama=${FUTURE_DS}`], fetchImpl,
    });
    assert.ok(pool.size >= 2, '主力 + 备脑入池');
    glm.attachFailoverPool(pool);
    try {
      const client = new glm.GlmClient({ platform: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-primary', fetchImpl });
      const r = await client.chatJson<Elements>(req());
      assert.equal(r.ok, true, '备脑救回');
      assertRescaled(r.value!.elements[0]!.bbox, '救回臂备脑');
      assert.equal(r.note, 'coord-domain-rescaled');
      assert.ok(calls.some(u => u.includes('11434')), '确经备脑拨号');
    } finally {
      glm.attachFailoverPool(null); // 模块级注入用毕即摘
    }
  });
});

test('Ψ-10c-4: 合议庭 askElements ⇒ 覆写后融合中心落在真值 (320,190) 2px 内', async () => {
  await withMode('thousand', async () => {
    const { fetchImpl } = fake(ELEMENTS);
    const court = createEnsembleCourt({ extraProviders: [`ollama=${FUTURE_DS}`], fetchImpl });
    const res = await court.askElements({ images: [{ base64: shotB64(640, 400), mime: 'image/png' }], prompt: '列出元素' });
    assert.ok(res.elements.length >= 1, '庭有元素产出');
    const c = res.elements[0]!.center;
    assert.ok(Math.hypot(c.x - 320, c.y - 190) < 2, `中心 (${c.x},${c.y}) 距真值 <2px（未反算则 273px）`);
  });
});

// ═══ Ψ-10d 宿主配置面接线（config 旋钮 → configureVlm → 四路） ═══

test('Ψ-10d-1: config 新旋钮 vlmCoordDomain —— 缺省 auto（零行为变化）+ 三态字面量穿透', () => {
  const resolve = Config as unknown as (v: unknown) => Record<string, unknown>;
  assert.equal(resolve({}).vlmCoordDomain, 'auto', '缺省 auto ⇒ 未供参部署逐字节不变');
  assert.equal(resolve({ vlmCoordDomain: 'thousand' }).vlmCoordDomain, 'thousand');
  assert.equal(resolve({ vlmCoordDomain: 'pixel' }).vlmCoordDomain, 'pixel');
});

test('Ψ-10d-2: configureVlm 端到端 —— 明示 thousand 铸公司未来脑即反算；configureVlm({}) 幂等回 auto', async () => {
  const calls: Array<{ url: string; body: any }> = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return reply(ELEMENTS);
  }) as typeof fetch;
  try {
    vlmBarrel.configureVlm({
      vlmProvider: 'deepseek', vlmApiKey: 'sk-ds-test', vlmModel: FUTURE_DS, vlmCoordDomain: 'thousand',
    });
    const r = await vlmBarrel.getGlmClient().chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assert.equal(calls[0]!.url, 'https://api.deepseek.com/chat/completions', '宿主 config 平台直达公司端点');
    assert.equal(calls[0]!.body.model, FUTURE_DS, '宿主 config 未来模型名直达拨号体（零登记）');
    assertRescaled(r.value!.elements[0]!.bbox, '宿主接线');
    assert.equal(r.note, 'coord-domain-rescaled');

    vlmBarrel.configureVlm({}); // 幂等摘除 —— 覆写不得残留成全局脏状态
    vlmBarrel.resetGlmClient();
    vlmBarrel.configureVlm({ vlmProvider: 'deepseek', vlmApiKey: 'sk-ds-test', vlmModel: FUTURE_DS });
    const r2 = await vlmBarrel.getGlmClient().chatJson<Elements>(req());
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.value!.elements[0]!.bbox, RAW, '回 auto ⇒ 无证据不猜');
    assert.equal(r2.note, undefined);
  } finally {
    globalThis.fetch = savedFetch;
    vlmBarrel.configureVlm({});
    vlmBarrel.resetGlmClient();
  }
});

test('Ψ-10d-3: configureVlm 明示 pixel ⇒ 家族脑也不反算（宿主明示压过推定）', async () => {
  globalThis.fetch = (async () => reply(ELEMENTS)) as typeof fetch;
  try {
    vlmBarrel.configureVlm({
      vlmProvider: 'qwen', vlmApiKey: 'sk-qw-test', vlmModel: 'qwen3-vl-plus', vlmCoordDomain: 'pixel',
    });
    const r = await vlmBarrel.getGlmClient().chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assert.deepEqual(r.value!.elements[0]!.bbox, RAW);
    assert.equal(r.note, undefined);
  } finally {
    globalThis.fetch = savedFetch;
    vlmBarrel.configureVlm({});
    vlmBarrel.resetGlmClient();
  }
});

test('Ψ-10d-4: configureVlm 脏旋钮值 ⇒ 归 auto（配置面不撒谎，也不抛）', async () => {
  globalThis.fetch = (async () => reply(ELEMENTS)) as typeof fetch;
  try {
    vlmBarrel.configureVlm({
      vlmProvider: 'openai', vlmApiKey: 'sk-oai-test', vlmModel: 'some-future-brain-9000',
      vlmCoordDomain: '  BANANA  ',
    });
    const r = await vlmBarrel.getGlmClient().chatJson<Elements>(req());
    assert.equal(r.ok, true);
    assert.deepEqual(r.value!.elements[0]!.bbox, RAW, '脏值 ⇒ auto ⇒ 不动');
    assert.equal(r.note, undefined);
  } finally {
    globalThis.fetch = savedFetch;
    vlmBarrel.configureVlm({});
    vlmBarrel.resetGlmClient();
  }
});