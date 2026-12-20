// test/vlm.psi11.visionAdoption.test.ts
// Ψ-11：视觉能力判词入消费面 + 全视觉模型证据扩展 契约册。
//
// 被闭合的 genuine 缺口（勘验取证，Ψ-9 同型在 vision 字段上的重演）：
//   ① 立法已存、机器缺席 —— modelCaps.ts 字段立法「视觉输入能力：no ⇒ 送图必败
//      （调用方应诚实降级，不烧调用）」；#42 台账更明写「Pro 档诚实判 no，为后续
//      『送图必败不烧调用』的诚实降级提供单一真相源」。然 grep 全 src，
//      `modelCaps(...).vision` **零消费**（只有 .coordDomain/.tokenCap/.vendor 被读）。
//   ② 值未入消费面 —— autoAdopt.pickVisionModel 另持窄正则 VISION_MODEL_RE，不查
//      单一能力表 ⇒ (a) 可能把 documented 瞎脑（vision:no）收养成视觉脑，此后每张
//      截图都烧一次必败拨号；(b) 常见本地视觉脑（glm-4v-flash / gemma3:4b）名字不含
//      vl/vision 时落「排序兜底」，被字母序更前的瞎脑（aya/llama）压过。
//
// 修法：pickVisionModel 接入 modelCaps.vision —— 排除 documented vision:no（绝不
// 收养瞎脑）、无命名命中兜底时优先 documented vision:yes（排序确定性），VISION_MODEL_RE
// 仍为主信号（Λ-1j 逐值零回归）。并按官方文档证据扩展 modelCaps 视觉判词覆盖注册表
// 各视觉缺省模型（外科式家族正则，绝不臆造纯文本变体）。
//
// 铁律：全离线 —— pickVisionModel 纯函数直测；adoptLocalVision 一律注入 fetchImpl
// 假 /models 响应 + ownershipProbe 假件（绝不真实联网/取证）。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { modelCaps } = await import('../src/vlm/providers/modelCaps.ts');
const { pickVisionModel, adoptLocalVision } = await import('../src/vlm/autoAdopt.ts');

// ─── 假 fetch：按 URL 路由回放模型表（绝不真实联网） ───

const OLLAMA_URL = 'http://127.0.0.1:11434/v1/models';
const LMSTUDIO_URL = 'http://127.0.0.1:1234/v1/models';
const VLLM_URL = 'http://127.0.0.1:8000/v1/models';

function fakeModels(routes: Record<string, string[]>): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (url: unknown) => {
    const u = String(url);
    calls.push(u);
    const ids = routes[u];
    if (!ids) return new Response(JSON.stringify({ error: 'no route' }), { status: 404 });
    return new Response(JSON.stringify({ object: 'list', data: ids.map(id => ({ id })) }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// ═══ Ψ-11a 全视觉模型证据扩展：注册表各视觉缺省模型家族判 yes（官方文档为据） ═══

test('Ψ-11a-1: OpenAI gpt-4o 家族（含注册表缺省 gpt-4o-mini）⇒ vision yes', () => {
  for (const n of ['gpt-4o', 'gpt-4o-mini', 'gpt-4o-2024-08-06', 'gpt-4-turbo', 'gpt-4.1-mini', 'chatgpt-4o-latest']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} 文档明列文本+图像处理`);
    assert.equal(modelCaps(n).vendor, 'openai');
  }
});

test('Ψ-11a-2: Anthropic claude-3+/4 家族（含注册表缺省 claude-sonnet-4）⇒ vision yes', () => {
  for (const n of ['claude-sonnet-4', 'claude-3-5-sonnet', 'claude-3-opus', 'claude-opus-4-1', 'claude-haiku-4.5']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} Claude 3.x/4 全系支持图像输入`);
    assert.equal(modelCaps(n).vendor, 'anthropic');
  }
});

test('Ψ-11a-3: Google gemini-1.5+/2+/3 家族（含注册表缺省 gemini-2.0-flash）⇒ vision yes', () => {
  for (const n of ['gemini-2.0-flash', 'gemini-1.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash-001']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} Gemini 原生多模态输入`);
    assert.equal(modelCaps(n).vendor, 'google');
  }
});

test('Ψ-11a-4: 字节 doubao-vision 系（含注册表缺省 doubao-1.5-vision-pro-32k）⇒ vision yes', () => {
  for (const n of ['doubao-1.5-vision-pro-32k', 'doubao-1.5-vision-pro', 'doubao-vision-lite']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} 火山方舟明列 vision 系支持图像输入`);
    assert.equal(modelCaps(n).vendor, 'bytedance');
  }
});

test('Ψ-11a-5: xAI grok-vision 系（含注册表缺省 grok-2-vision-1212）⇒ vision yes', () => {
  for (const n of ['grok-2-vision-1212', 'grok-2-vision-latest', 'grok-vision']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} xAI 文档明列图像输入`);
    assert.equal(modelCaps(n).vendor, 'xai');
  }
});

test('Ψ-11a-6: Moonshot kimi-latest + moonshot-v1-*-vision-preview（注册表缺省 kimi-latest）⇒ vision yes', () => {
  for (const n of ['kimi-latest', 'moonshot-v1-8k-vision-preview', 'moonshot-v1-128k-vision-preview']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} 月之暗面文档明列视觉模型`);
    assert.equal(modelCaps(n).vendor, 'moonshot');
  }
});

test('Ψ-11a-7: Gemma 3 多模态档（4b/12b/27b，Ollama 标签形与 HF 形）⇒ vision yes', () => {
  for (const n of ['gemma3:4b', 'gemma3:12b', 'gemma3:27b', 'gemma-3-4b-it', 'gemma-3-27b-it']) {
    assert.equal(modelCaps(n).vision, 'yes', `${n} Google 明列 4B/12B/27B 多模态`);
    assert.equal(modelCaps(n).vendor, 'google');
  }
});

// ═══ Ψ-11b 证据纪律：纯文本变体绝不臆造 yes（外科式正则不可过宽） ═══

test('Ψ-11b-1: 纯文本变体不命中视觉判词（gpt-3.5/gpt-4 基版/claude-2/gemini-pro/gemma2/gemma3:1b）', () => {
  for (const n of ['gpt-3.5-turbo', 'gpt-4', 'claude-2.1', 'claude-instant-1.2', 'gemini-pro', 'gemma2:9b', 'gemma3:1b', 'gemma-3-270m']) {
    assert.notEqual(modelCaps(n).vision, 'yes', `${n} 无视觉证据 ⇒ 绝不臆造 yes`);
  }
});

test('Ψ-11b-2: doubao-pro/lite 与 grok 文本档与 moonshot 非 vision 档 ⇒ 不判 yes（官方明列纯文本）', () => {
  for (const n of ['doubao-1.5-pro', 'doubao-1.5-lite', 'grok-2-1212', 'grok-beta', 'moonshot-v1-8k', 'moonshot-v1-128k']) {
    assert.notEqual(modelCaps(n).vision, 'yes', `${n} 非 vision 系 ⇒ 不臆造`);
  }
});

test('Ψ-11b-3: 视觉判词扩展不动硬顶/坐标域（只 claim vision，余字段仍诚实 unknown/null）', () => {
  for (const n of ['gpt-4o-mini', 'claude-sonnet-4', 'gemini-2.0-flash', 'gemma3:4b']) {
    const c = modelCaps(n);
    assert.equal(c.vision, 'yes');
    assert.equal(c.tokenCap, null, `${n} 无已知硬顶证据 ⇒ 零钳制`);
    assert.equal(c.coordDomain, 'unknown', `${n} 无坐标域证据 ⇒ 不臆造`);
  }
});

// ═══ Ψ-11c pickVisionModel 消费面：排除瞎脑 + 兜底优先 documented 视觉脑 ═══

test('Ψ-11c-1: 仅 documented 瞎脑（deepseek-v4-pro）⇒ null（绝不收养成视觉脑，旧实现红）', () => {
  assert.equal(modelCaps('deepseek-v4-pro').vision, 'no', '前置：Pro 档判 no');
  assert.equal(pickVisionModel(['deepseek-v4-pro']), null, '唯一瞎脑 ⇒ 诚实弃权（旧：排序兜底收养瞎脑）');
  assert.equal(pickVisionModel(['deepseek-v4-pro', 'deepseek-v4-pro-0813']), null, '瞎脑家族变体同排除');
});

test('Ψ-11c-2: 瞎脑与视觉脑混表 ⇒ 排除瞎脑、挑中视觉脑（即便瞎脑字母序更前）', () => {
  // deepseek-v4-pro 字母序 d < g，旧排序兜底会先挑瞎脑；新律排除之
  assert.equal(pickVisionModel(['deepseek-v4-pro', 'glm-4v-flash']), 'glm-4v-flash');
});

test('Ψ-11c-3: 无命名命中兜底 ⇒ 优先 documented 视觉脑而非字母序瞎脑（gemma3:4b vs aya，旧实现红）', () => {
  // gemma3:4b 与 aya:8b 皆不命中 VISION_MODEL_RE；旧排序兜底取 aya（a<g，瞎脑）
  assert.equal(pickVisionModel(['aya:8b', 'gemma3:4b']), 'gemma3:4b', '新：documented 视觉脑优先');
  assert.equal(pickVisionModel(['gemma3:4b', 'aya:8b']), 'gemma3:4b', '表序无关');
});

test('Ψ-11c-4: glm-4v-flash（名不含 vl/vision）兜底优先于字母序更前的瞎脑（旧实现红）', () => {
  assert.equal(pickVisionModel(['aya:8b', 'glm-4v-flash']), 'glm-4v-flash');
  assert.equal(pickVisionModel(['glm-4v-flash', 'llama3:8b']), 'glm-4v-flash');
});

test('Ψ-11c-5: 兜底优先视觉脑亦守排序确定性（多 documented 视觉脑乱序两次同果）', () => {
  const a = pickVisionModel(['gemma3:27b', 'gemma3:4b', 'aya:8b']);
  const b = pickVisionModel(['aya:8b', 'gemma3:4b', 'gemma3:27b']);
  assert.equal(a, b, '服务端顺序不稳 ⇒ 结果仍确定');
  assert.equal(a, 'gemma3:27b', '排序后首个 documented 视觉脑（gemma3:27b < gemma3:4b）');
});

test('Ψ-11c-6: 全 unknown 名（无视觉证据）⇒ 排序兜底逐字保留（Λ-1j 零回归）', () => {
  assert.equal(pickVisionModel(['zeta', 'alpha', 'delta']), 'alpha');
  assert.equal(pickVisionModel(['delta', 'zeta', 'alpha']), 'alpha');
});

// ═══ Ψ-11d Λ-1j 主信号零回归：VISION_MODEL_RE 命名命中仍优先（视觉词压过 documented） ═══

test('Ψ-11d-1: 视觉词命名命中仍取表序首个（即便排序更前的纯文本模型在场）', () => {
  assert.equal(pickVisionModel(['llama3.1:8b', 'llava:13b', 'qwen2.5:7b']), 'llava:13b');
  assert.equal(pickVisionModel(['zzz-model', 'Qwen2.5-VL-7B', 'aaa']), 'Qwen2.5-VL-7B');
  assert.equal(pickVisionModel(['minicpm-v', 'moondream']), 'minicpm-v');
});

test('Ψ-11d-2: gemma-3-vision 命名命中优先于 gemma-3-27b（Λ-1j 逐值保留，新证据不改主信号）', () => {
  assert.equal(pickVisionModel(['gemma-3-27b-it', 'gemma-3-vision-12b']), 'gemma-3-vision-12b');
});

test('Ψ-11d-3: 空表/全垃圾/空白容忍 ⇒ null（Λ-1j 逐值保留）', () => {
  assert.equal(pickVisionModel([]), null);
  assert.equal(pickVisionModel(['   ', '\t', '']), null);
  assert.equal(pickVisionModel([42, null, undefined, true] as unknown as string[]), null);
  assert.equal(pickVisionModel(['  llava:7b  ', 42] as unknown as string[]), 'llava:7b');
});

// ═══ Ψ-11e adoptLocalVision 端到端（假 fetch + 假归属取证）：消费面在真实收养路生效 ═══

test('Ψ-11e-1: 本地仅服务瞎脑 ⇒ 全候选探后 null（诚实「无视觉脑」，旧实现会收养瞎脑）', async () => {
  const { fetchImpl, calls } = fakeModels({
    [OLLAMA_URL]: ['deepseek-v4-pro'],
    [LMSTUDIO_URL]: ['deepseek-v4-pro-0813'],
    [VLLM_URL]: ['deepseek-v4-pro'],
  });
  const r = await adoptLocalVision({ fetchImpl, ownershipProbe: () => 'same-user' });
  assert.equal(r, null, '三候选皆瞎脑 ⇒ 不收养');
  assert.deepEqual(calls, [OLLAMA_URL, LMSTUDIO_URL, VLLM_URL], '诚实尝试全序');
});

test('Ψ-11e-2: 本地服务 gemma3:4b + aya:8b ⇒ 收养 documented 视觉脑 gemma3:4b（旧实现红：取 aya）', async () => {
  const { fetchImpl } = fakeModels({ [OLLAMA_URL]: ['aya:8b', 'gemma3:4b'] });
  const r = await adoptLocalVision({ fetchImpl, ownershipProbe: () => 'same-user' });
  assert.notEqual(r, null);
  assert.equal(r!.platform, 'ollama');
  assert.equal(r!.model, 'gemma3:4b', '兜底优先 documented 视觉脑');
  assert.deepEqual(r!.models, ['aya:8b', 'gemma3:4b'], '完整模型表原始顺序随行');
});

test('Ψ-11e-3: 瞎脑让位次候选视觉脑（首候选仅瞎脑 ⇒ null 让位，次候选接管）', async () => {
  const { fetchImpl, calls } = fakeModels({
    [OLLAMA_URL]: ['deepseek-v4-pro'],
    [LMSTUDIO_URL]: ['qwen2.5vl:7b'],
  });
  const r = await adoptLocalVision({ fetchImpl, ownershipProbe: () => 'same-user' });
  assert.notEqual(r, null);
  assert.equal(r!.platform, 'lmstudio');
  assert.equal(r!.model, 'qwen2.5vl:7b');
  assert.deepEqual(calls, [OLLAMA_URL, LMSTUDIO_URL], '首候选瞎脑弃权 ⇒ 让位次候选');
});

test('Ψ-11e-4: 视觉词命名仍优先（llava 在场 ⇒ 取 llava，端到端零回归 Λ-1k）', async () => {
  const { fetchImpl } = fakeModels({ [OLLAMA_URL]: ['llama3.1:8b', 'llava:13b', 'nomic-embed-text'] });
  const r = await adoptLocalVision({ fetchImpl, ownershipProbe: () => 'same-user' });
  assert.notEqual(r, null);
  assert.equal(r!.model, 'llava:13b');
});