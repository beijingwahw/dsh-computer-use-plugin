// test/vlm.modelCaps.test.ts
// 模型能力单一来源 + 公司（DeepSeek）自有脑挂号的执法册。
// 铁律：全离线 —— 一切拨号经 fetchImpl 注入假实现；env 一律「保存 → 清空 →
// 补丁 → try/finally 恢复」，不受宿主环境与测试顺序影响。
// 证据来源：api-docs.deepseek.com《Your First API Call》《Models & Pricing》
// 《Vision》《Thinking Mode》（2026-11-16 核实）+ 本库 R3-2/R2-1 既有立法。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { modelCaps } = await import('../src/vlm/providers/modelCaps.ts');
const { tokenCapForModel, clampMaxTokensForModel } = await import('../src/vlm/providers/types.ts');
const {
  PLATFORM_PRESETS, getPreset, detectPresetFromBaseUrl, detectPresetFromEnv,
  resolveProviderConfig, listPlatforms,
} = await import('../src/vlm/providers/registry.ts');
const { castProvider } = await import('../src/vlm/providers/cast.ts');
const { GlmClient } = await import('../src/vlm/glmClient.ts');

// ─── 环境隔离（全平台 envKeys 单一来源投影 + GLM 专属覆盖变量） ───

const ALL_ENV_KEYS = [...new Set([
  ...PLATFORM_PRESETS.flatMap(p => [...p.envKeys]),
  'GLM_BASE_URL', 'GLM_VLM_MODEL', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL',
])];

function withEnv(patch: Record<string, string | undefined>, fn: () => void): void {
  const saved = new Map<string, string | undefined>();
  for (const k of ALL_ENV_KEYS) saved.set(k, process.env[k]);
  try {
    for (const k of ALL_ENV_KEYS) delete process.env[k];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ─── 假 fetch（记录调用 + 可控回执） ───

interface FetchCall { url: string; init: RequestInit | undefined }

function recorder(body: () => Response): { fetchImpl: typeof fetch; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return body();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function chatOk(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/** 1x1 PNG（真实 IHDR —— 坐标域/图宽高解析面可消费） */
const PNG_1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// ─── ① 公司现行模型：能力判词逐字段（官方文档为据） ───

test('MC-1: deepseek-flash —— 视觉 yes / 思考默认 on / 硬顶 384K / 厂商 deepseek', () => {
  const c = modelCaps('deepseek-flash');
  assert.equal(c.vision, 'yes', 'Flash 档文档明列 Vision ✓');
  assert.equal(c.thinking, 'on', '思考模式默认开启（缺省 effort=high）');
  assert.equal(c.tokenCap, 384_000, '文档 MAX OUTPUT MAXIMUM: 384K');
  assert.equal(c.vendor, 'deepseek');
  assert.equal(c.via, 'deepseek-flash');
});

test('MC-2: 历史别名 deepseek-v4-flash / -vision-exp —— 官方仍受理，能力同 Flash', () => {
  for (const name of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
    const c = modelCaps(name);
    assert.equal(c.vision, 'yes', `${name} 由 V4.1-Flash 承接 ⇒ 视觉 yes`);
    assert.equal(c.thinking, 'on');
    assert.equal(c.tokenCap, 384_000);
    assert.equal(c.via, 'deepseek-v4-flash-legacy');
  }
});

test('MC-3: deepseek-v4-pro —— 视觉 no（文档明列 Not supported，送图必败须诚实）', () => {
  const c = modelCaps('deepseek-v4-pro');
  assert.equal(c.vision, 'no', 'Pro 档不支持视觉 —— 绝不臆造 yes');
  assert.equal(c.thinking, 'on');
  assert.equal(c.tokenCap, 384_000);
  assert.equal(c.vendor, 'deepseek');
});

test('MC-4: 日期后缀变体继承家族能力（前缀匹配律）', () => {
  assert.equal(modelCaps('deepseek-flash-260101').vision, 'yes');
  assert.equal(modelCaps('deepseek-v4-pro-0813').vision, 'no');
  assert.equal(modelCaps('DeepSeek-Flash').via, 'deepseek-flash', '大小写不敏感');
  assert.equal(modelCaps('  deepseek-flash  ').via, 'deepseek-flash', '首尾空白容忍');
});

test('MC-5: 未来公司模型 —— 能力 unknown 但厂商可知（绝不臆造，方言仍可适配）', () => {
  for (const name of ['deepseek-v5-pro', 'deepseek-omni', 'deepseek-v9-flash-x']) {
    const c = modelCaps(name);
    if (/^deepseek-flash/i.test(name)) continue; // flash 前缀家族按律继承
    assert.equal(c.vision, 'unknown', `${name} 无文档证据 ⇒ unknown`);
    assert.equal(c.thinking, 'unknown');
    assert.equal(c.tokenCap, null, '无已知硬顶 ⇒ 零钳制（交由 400 协商发现）');
    assert.equal(c.coordDomain, 'unknown');
    assert.equal(c.vendor, 'deepseek', '厂商家族可知 ⇒ 方言级适配无需逐名登记');
    assert.equal(c.via, 'unknown');
  }
});

// ─── ② 命名空间剥壳 + 坐标域家族前向兼容 ───

test('MC-6: 命名空间剥壳 —— 硅基流动/OpenRouter 形态与本名同能力', () => {
  const a = modelCaps('Qwen/Qwen2.5-VL-72B-Instruct');
  const b = modelCaps('Qwen2.5-VL-72B-Instruct');
  assert.equal(a.coordDomain, 'thousand');
  assert.deepEqual(a, b, 'vendor/ 前缀不影响能力判词');
  const ds = modelCaps('deepseek-ai/deepseek-vl2-tiny');
  assert.equal(ds.vendor, 'deepseek', '剥壳后仍认厂商');
  assert.equal(ds.vision, 'unknown', '开源 VL2 无官方 API 文档证据 ⇒ 不臆造');
});

test('MC-7: qwen-vl 带代号家族全域前向兼容（含 ollama 标签形与未来代号）', () => {
  const names = [
    'qwen2.5vl:7b',                        // ollama 平台缺省（标签形，无连字符）
    'qwen2-vl-7b-instruct', 'qwen2.5-vl-72b-instruct', 'qwen3-vl-plus',
    'qwen4-vl-235b-a22b', 'qwen10-vl-next', // 未来代号
  ];
  for (const n of names) {
    assert.equal(modelCaps(n).coordDomain, 'thousand', `${n} 属 0-1000 域家族（R2-1 立法）`);
    assert.equal(modelCaps(n).vision, 'yes', `${n} 是视觉家族`);
  }
});

test('MC-7b: 无代号老系（qwen-vl-max/plus）—— 视觉 yes 但坐标域 unknown（无证据不猜，与 R2-1 灰度契约同律）', () => {
  for (const n of ['qwen-vl-max', 'qwen-vl-plus']) {
    const c = modelCaps(n);
    assert.equal(c.vision, 'yes', `${n} 是视觉家族（文档证据）`);
    assert.equal(c.coordDomain, 'unknown', `${n} 本库无 0-1000 域实测/文档证据 ⇒ 不臆造（反算层据此标注 ambiguous）`);
    assert.equal(c.via, 'qwen-vl', '命中视觉家族兜底条目，非 thousand 条目');
    assert.equal(c.vendor, 'alibaba');
  }
});

test('MC-8: 非视觉 qwen 名不误命中坐标域（家族正则不可过宽）', () => {
  for (const n of ['qwen-max', 'qwen-plus', 'qwen2.5-72b-instruct', 'qwen-turbo']) {
    assert.equal(modelCaps(n).coordDomain, 'unknown', `${n} 非 VL 家族 ⇒ 不臆造坐标域`);
    assert.equal(modelCaps(n).vendor, 'alibaba');
  }
});

test('MC-9: glm-4v-flash 家族 —— R3-2 硬顶 1024 与 R2-1 真像素域立法保留', () => {
  for (const n of ['glm-4v-flash', 'glm-4v-flash-250414']) {
    const c = modelCaps(n);
    assert.equal(c.tokenCap, 1024, '免费档 400 code 1210 的界');
    assert.equal(c.coordDomain, 'pixel', 'glm 原生路径真像素（R2-1：不经反算）');
    assert.equal(c.vision, 'yes');
    assert.equal(c.vendor, 'zhipu');
  }
});

test('MC-10: 未登记名与脏值 —— 全 unknown / via absent，绝不抛', () => {
  const u = modelCaps('some-future-brain-9000');
  assert.deepEqual(
    { vision: u.vision, thinking: u.thinking, tokenCap: u.tokenCap, coordDomain: u.coordDomain, vendor: u.vendor, via: u.via },
    { vision: 'unknown', thinking: 'unknown', tokenCap: null, coordDomain: 'unknown', vendor: 'unknown', via: 'unknown' },
  );
  for (const dirty of [null, undefined, 42, {}, [], '', '   ', true]) {
    const c = modelCaps(dirty);
    assert.equal(c.via, 'absent', `脏值 ${String(dirty)} ⇒ absent`);
    assert.equal(c.tokenCap, null);
    assert.equal(c.vision, 'unknown');
  }
});

// ─── ③ 硬顶投影 parity（R3-2 单一来源收编后行为不变） ───

test('MC-11: tokenCapForModel 委托 modelCaps —— 旧立法逐值保留 + 新家族生效', () => {
  assert.equal(tokenCapForModel('glm-4v-flash'), 1024);
  assert.equal(tokenCapForModel('glm-4v-flash-250414'), 1024, '日期后缀变体继承');
  assert.equal(tokenCapForModel('qwen3-vl-plus'), null, 'R2-1 §4 D：实测 4096 无碍 ⇒ 零钳制');
  assert.equal(tokenCapForModel('gpt-4o-mini'), null);
  assert.equal(tokenCapForModel('deepseek-flash'), 384_000);
  assert.equal(tokenCapForModel(''), null);
  assert.equal(tokenCapForModel(null), null);
  assert.equal(tokenCapForModel(123), null);
});

test('MC-12: clampMaxTokensForModel —— 界内恒等、超顶钳制（含公司新脑）', () => {
  assert.equal(clampMaxTokensForModel('glm-4v-flash', 2048), 1024);
  assert.equal(clampMaxTokensForModel('glm-4v-flash', 512), 512, '界内原值');
  assert.equal(clampMaxTokensForModel('deepseek-flash', 2048), 2048, '384K 界内 ⇒ 零行为变化');
  assert.equal(clampMaxTokensForModel('deepseek-flash', 400_000), 384_000);
  assert.equal(clampMaxTokensForModel('unknown-future-model', 999_999), 999_999, '无证据不钳制');
});

// ─── ④ 平台挂号：花名册 / env 亲和序 / baseUrl 识别 / 四路解析 ───

test('MC-13: getPreset(deepseek) —— 协议/基址/env/缺省模型/中文备注全字段', () => {
  const p = getPreset('deepseek')!;
  assert.equal(p.id, 'deepseek');
  assert.equal(p.protocol, 'openai', 'OpenAI 兼容方言 ⇒ 未来新名零改码');
  assert.equal(p.baseUrl, 'https://api.deepseek.com', '官方 canonical 基址');
  assert.deepEqual(p.envKeys, ['DEEPSEEK_API_KEY']);
  assert.equal(p.defaultModel, 'deepseek-flash', '缺省取唯一支持视觉的档');
  assert.ok(typeof p.notes === 'string' && /[\u4e00-\u9fff]/.test(p.notes!), '中文接入备注');
  assert.match(p.notes!, /deepseek-v4-pro/, '备注须点名纯文本档陷阱');
  assert.equal(getPreset('DEEPSEEK')!.id, 'deepseek', '大小写不敏感');
  assert.equal(getPreset(' DeepSeek ')!.id, 'deepseek', '空白容忍');
});

test('MC-14: 花名册 14 项 —— GLM 首位（兼容律不变）、DeepSeek 次位（公司亲和）', () => {
  assert.equal(PLATFORM_PRESETS.length, 14);
  assert.equal(PLATFORM_PRESETS[0]!.id, 'glm');
  assert.equal(PLATFORM_PRESETS[1]!.id, 'deepseek');
  assert.equal(new Set(PLATFORM_PRESETS.map(p => p.id)).size, 14, 'id 全表唯一');
});

test('MC-15: detectPresetFromEnv —— 公司 key 单设即命中；GLM 兼容首位不变', () => {
  withEnv({ DEEPSEEK_API_KEY: 'sk-ds' }, () => {
    assert.equal(detectPresetFromEnv()!.id, 'deepseek');
  });
  withEnv({ GLM_API_KEY: 'g', DEEPSEEK_API_KEY: 'sk-ds' }, () => {
    assert.equal(detectPresetFromEnv()!.id, 'glm', 'GLM 首位兼容律逐字不变');
  });
  withEnv({ DEEPSEEK_API_KEY: 'sk-ds', OPENAI_API_KEY: 'o' }, () => {
    assert.equal(detectPresetFromEnv()!.id, 'deepseek', '公司脑优先于第三方云脑');
  });
  withEnv({ DEEPSEEK_API_KEY: '   ' }, () => {
    assert.equal(detectPresetFromEnv(), null, '空白串视为缺席');
  });
});

test('MC-16: detectPresetFromBaseUrl —— canonical/v1/端点路径皆命中；后缀仿冒不中', () => {
  for (const u of [
    'https://api.deepseek.com',
    'https://api.deepseek.com/v1',
    'https://api.deepseek.com/chat/completions',
    'https://api.deepseek.com/v1/',
  ]) {
    assert.equal(detectPresetFromBaseUrl(u)?.id, 'deepseek', `${u} 须命中`);
  }
  assert.equal(detectPresetFromBaseUrl('https://api.deepseek.com.evil.tld/v1'), null, '后缀仿冒不匹配');
  assert.equal(detectPresetFromBaseUrl('https://deepseek.com/api'), null, '官网非 API 主机');
});

test('MC-17: resolveProviderConfig(explicit) —— 公司脑三物料优先级与模型覆写', () => {
  withEnv({ DEEPSEEK_API_KEY: 'env-ds-key' }, () => {
    const r = resolveProviderConfig({ provider: 'deepseek' })!;
    assert.equal(r.preset.id, 'deepseek');
    assert.equal(r.via, 'explicit');
    assert.equal(r.apiKey, 'env-ds-key', 'env 回填');
    assert.equal(r.baseUrl, 'https://api.deepseek.com');
    assert.equal(r.model, 'deepseek-flash');
    // 显式纯文本档覆写（用户明知故选 ⇒ 尊重，不静默换模型）
    const pro = resolveProviderConfig({ provider: 'deepseek', model: 'deepseek-v4-pro' })!;
    assert.equal(pro.model, 'deepseek-v4-pro');
    // 未来模型名直传（前向兼容：无需改码）
    const future = resolveProviderConfig({ provider: 'deepseek', model: 'deepseek-v9-omni' })!;
    assert.equal(future.model, 'deepseek-v9-omni');
    // opts 三物料全覆写
    const o = resolveProviderConfig({
      provider: 'deepseek', apiKey: 'opt-key', baseUrl: 'https://ds-mirror.example.com/v1', model: 'm',
    })!;
    assert.equal(o.apiKey, 'opt-key');
    assert.equal(o.baseUrl, 'https://ds-mirror.example.com/v1');
    assert.equal(o.model, 'm');
  });
});

test('MC-18: resolveProviderConfig(baseurl) —— canonical 裸基址不再落 custom 而丢 key', () => {
  withEnv({ DEEPSEEK_API_KEY: 'env-ds-key' }, () => {
    const r = resolveProviderConfig({ baseUrl: 'https://api.deepseek.com' })!;
    assert.equal(r.preset.id, 'deepseek', '裸基址命中预设（旧行为：custom ⇒ envKeys 空 ⇒ 丢 key）');
    assert.equal(r.via, 'baseurl');
    assert.equal(r.apiKey, 'env-ds-key', '公司 key 经预设 envKeys 回填');
    assert.equal(r.model, 'deepseek-flash');
  });
});

test('MC-19: listPlatforms —— 公司脑随 env 点亮，不动注册表本体', () => {
  withEnv({}, () => {
    assert.equal(listPlatforms().find(p => p.id === 'deepseek')!.configured, false);
  });
  withEnv({ DEEPSEEK_API_KEY: 'sk-ds' }, () => {
    assert.equal(listPlatforms().find(p => p.id === 'deepseek')!.configured, true);
  });
  assert.equal('configured' in PLATFORM_PRESETS.find(p => p.id === 'deepseek')!, false, '注册表本体不被污染');
});

// ─── ⑤ 端到端离线拨号（委托路径 + 池/庭铸造点） ───

test('MC-20: GlmClient(platform=deepseek) —— 端点/模型/鉴权/多模态形态/遥测归因', async () => {
  const { fetchImpl, calls } = recorder(() => chatOk('ok'));
  const meters: Array<{ kind: string; model: string }> = [];
  const client = new GlmClient({
    platform: 'deepseek',
    apiKey: 'sk-test-deepseek-key',
    fetchImpl,
    meter: rec => meters.push({ kind: rec.kind, model: rec.model }),
  });
  assert.equal(client.platform, 'deepseek');
  assert.equal(client.configured, true);
  const res = await client.chat({ images: [{ base64: PNG_1x1, mime: 'image/png' }], prompt: '回复 ok' });
  assert.equal(res.ok, true);
  assert.equal(res.text, 'ok');
  assert.equal(res.providerId, 'deepseek');
  assert.equal(res.model, 'deepseek-flash');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://api.deepseek.com/chat/completions');
  const headers = calls[0]!.init!.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer sk-test-deepseek-key');
  const body = JSON.parse(String(calls[0]!.init!.body));
  assert.equal(body.model, 'deepseek-flash');
  assert.equal(body.messages[0].content[1].type, 'image_url');
  assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
  assert.deepEqual(meters, [{ kind: 'deepseek.chat', model: 'deepseek-flash' }], '恰一条遥测且归因公司脑');
});

test('MC-21: 未来公司模型零改码 —— 新名直传拨号（前向兼容端到端）', async () => {
  const { fetchImpl, calls } = recorder(() => chatOk('ok'));
  const client = new GlmClient({
    platform: 'deepseek', model: 'deepseek-v9-omni', apiKey: 'sk-test-deepseek-key', fetchImpl,
  });
  const res = await client.chat({ images: [], prompt: 'hi' });
  assert.equal(res.ok, true);
  assert.equal(JSON.parse(String(calls[0]!.init!.body)).model, 'deepseek-v9-omni');
  assert.equal(res.model, 'deepseek-v9-omni');
});

test('MC-22: castProvider（池/合议庭铸造点）—— 公司脑同律接入 + 硬顶包装不误伤', async () => {
  const preset = getPreset('deepseek')!;
  const { fetchImpl, calls } = recorder(() => chatOk('ok'));
  const p = castProvider(preset, 'sk-test-deepseek-key', preset.baseUrl, 'deepseek-flash', fetchImpl);
  assert.equal(p.id, 'deepseek');
  assert.equal(p.model, 'deepseek-flash');
  assert.equal(p.configured, true);
  const res = await p.chat({ images: [], prompt: 'hi', maxTokens: 2048 });
  assert.equal(res.ok, true);
  assert.equal(calls[0]!.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(JSON.parse(String(calls[0]!.init!.body)).max_tokens, 2048, '384K 界内 ⇒ 预算原样');
});

test('MC-23: env 自动识别端到端 —— 只设公司 key 即铸公司脑（宿主无感）', async () => {
  await new Promise<void>(resolve => {
    withEnv({ DEEPSEEK_API_KEY: 'sk-env-deepseek' }, () => {
      const { fetchImpl, calls } = recorder(() => chatOk('ok'));
      const resolved = resolveProviderConfig()!;
      assert.equal(resolved.preset.id, 'deepseek');
      const p = castProvider(resolved.preset, resolved.apiKey, resolved.baseUrl, resolved.model, fetchImpl);
      void p.chat({ images: [], prompt: 'hi' }).then(res => {
        assert.equal(res.ok, true);
        assert.equal(res.providerId, 'deepseek');
        const headers = calls[0]!.init!.headers as Record<string, string>;
        assert.equal(headers.Authorization, 'Bearer sk-env-deepseek');
        resolve();
      });
    });
  });
});