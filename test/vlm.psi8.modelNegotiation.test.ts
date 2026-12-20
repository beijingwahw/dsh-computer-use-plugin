// test/vlm.psi8.modelNegotiation.test.ts
// 纪元 Ψ（Ψ-8 万脑归一 · 未来模型能力协商）：openai 方言适配器的三条协商阶梯
// 与思考预算适配的执法册。
//
// 立法依据（genuine 缺口，两条皆有实据）：
//   1. types.ts / modelCaps.ts 的 R3-2 前向兼容注记明写「未来模型硬顶未知 ⇒ 由
//      400 错误体协商阶梯经验发现（openai 适配器）」—— 而适配器此前只有
//      response_format 的 ΝΩ-44/ΝΩ-18 阶梯，max_tokens 被 400 点名即判死该脑。
//   2. src/index.ts 规划器路径的真机战果注记：「推理模型默认把预算烧在思考上
//      （raw len=0）…2048 全被 reasoning 吃掉，text 空」⇒ 该路径已立法
//      reasoningEffort:'off'；视觉路径（grounding/OCR/verdict 的结构化调用）
//      却仍恒送 max_tokens=2048 且从不控制思考 —— 同一病灶在兄弟路径未治。
//      公司脑（deepseek-flash 系）思考默认开启且 temperature 被忽略
//      （api-docs.deepseek.com《Thinking Mode》2026-11-16 核实）。
//   3. 回执 reasoning_content / finish_reason='length' 信号全库零消费 ——
//      思考吃空预算时适配器回 ok:true text:''（静默部分成功，违降级诚实律）。
//
// 铁律：绝不真实联网（fetchImpl 注入假 fetch）；env 保存→清空→恢复；
// 每段断言「拨号次数 / 请求体形状 / meter 恰一条 / 旧路径错误串不变」四面。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recorder, queue, bodyOf } from './lib/fetchRecorder.ts';

import type { OpenAiProviderConfig } from '../src/vlm/providers/openai.ts';
import type { ProviderMeterRecord, VisionChatRequest } from '../src/vlm/providers/types.ts';

const { createOpenAiProvider } = await import('../src/vlm/providers/openai.ts');
const { castProvider } = await import('../src/vlm/providers/cast.ts');
const { getPreset } = await import('../src/vlm/providers/registry.ts');
const { GlmClient } = await import('../src/vlm/glmClient.ts');

function chatOk(content: unknown): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/** 自定义 message/finish_reason 回执（思考 burn 场景用） */
function chatRaw(message: Record<string, unknown>, finishReason?: string): Response {
  return new Response(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', ...message }, ...(finishReason !== undefined ? { finish_reason: finishReason } : {}) }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function http400(message: string, extra?: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({ error: { message, ...(extra ?? {}) } }),
    { status: 400, headers: { 'Content-Type': 'application/json' } },
  );
}

function httpStatus(status: number): Response {
  return new Response('{"error":{"message":"boom"}}', { status, headers: { 'Content-Type': 'application/json' } });
}

const REQ_TIMEOUT = 500;

function req(overrides: Partial<VisionChatRequest> = {}): VisionChatRequest {
  return {
    images: [{ base64: 'QUJD', mime: 'image/png' }],
    prompt: '框出登录按钮',
    timeoutMs: REQ_TIMEOUT,
    maxRetries: 0, // 传输重试与能力协商正交 —— 关掉以精确计拨号次数
    ...overrides,
  };
}

function make(cfg: OpenAiProviderConfig) {
  return createOpenAiProvider(cfg);
}

/** meter 记录收集器 */
function meterSink() {
  const recs: ProviderMeterRecord[] = [];
  return { recs, meter: (r: ProviderMeterRecord) => { recs.push(r); } };
}

/** 公司脑装配（deepseek-flash 现行名） */
function deepseekCfg(fetchImpl: typeof fetch, model = 'deepseek-flash'): OpenAiProviderConfig {
  return { id: 'deepseek', apiKey: 'sk-company-test', baseUrl: 'https://api.deepseek.com', model, fetchImpl };
}

// ─── env 隔离（GlmClient 端到端段用） ───

const ENV_KEYS = [
  'GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY', 'GLM_BASE_URL', 'GLM_VLM_MODEL',
  'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY',
  'DASHSCOPE_API_KEY', 'ALIYUN_API_KEY', 'MOONSHOT_API_KEY', 'ARK_API_KEY', 'VOLCENGINE_API_KEY',
  'XAI_API_KEY', 'GROK_API_KEY', 'SILICONFLOW_API_KEY', 'OPENROUTER_API_KEY',
];

async function withEnv<T>(patch: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const k of ENV_KEYS) saved.set(k, process.env[k]);
  try {
    for (const k of ENV_KEYS) delete process.env[k];
    for (const [k, v] of Object.entries(patch)) process.env[k] = v;
    return await fn();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// ═══ Ψ-8a max_tokens 400 能力协商阶梯 ═══

test('Ψ-8a-1: 400 点名 max_tokens 且错误体含数值上限（at most N completion tokens）⇒ 按上限重发恰一次', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('max_tokens is too large: 4096. This model supports at most 1024 completion tokens.'),
    () => chatOk('{"bbox":[1,2,3,4]}'),
  );
  const { recs, meter } = meterSink();
  const p = make({ apiKey: 'sk-test', fetchImpl, meter });
  const r = await p.chat(req({ maxTokens: 4096 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2, '首发 + 协商重发 = 2 次拨号');
  assert.equal(bodyOf(calls[0]!).max_tokens, 4096, '首发原预算');
  assert.equal(bodyOf(calls[1]!).max_tokens, 1024, '重发按错误体证据取上限（非折半猜测）');
  assert.equal(recs.length, 1, '一次 chat 恰一条 meter（协商不双计）');
  assert.equal(recs[0]!.ok, true);
});

test('Ψ-8a-2: 中文错误体（GLM code 1210「最大值为 1024」）同样解析上限 —— 错误码不得被误当帽值', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('max_tokens 参数非法，最大值为 1024', { code: '1210' }),
    () => chatOk('ok'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[1]!).max_tokens, 1024, '取「最大值为」后的数，不取 error.code 1210');
});

test('Ψ-8a-3: 400 点名 max_tokens 但无数值证据 ⇒ 折半重发（2048 → 1024）', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('invalid max_tokens for this model'),
    () => chatOk('ok'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[1]!).max_tokens, 1024);
});

test('Ψ-8a-4: 协商有界（至多 3 次重发）—— 恒 400 时拨号 4 次即终败，无循环，meter 恰一条', async () => {
  const { fetchImpl, calls } = recorder(() => http400('invalid max_tokens'));
  const { recs, meter } = meterSink();
  const p = make({ apiKey: 'sk-test', fetchImpl, meter });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, false);
  assert.equal(r.text, '');
  assert.equal(calls.length, 4, '首发 + 3 次协商重发（硬上限，绝不无限循环）');
  assert.deepEqual(calls.map(c => bodyOf(c).max_tokens), [2048, 1024, 512, 256], '逐次折半');
  assert.match(r.error ?? '', /Ψ-8/, '终败归因携带协商轨迹注记');
  assert.equal(recs.length, 1);
  assert.equal(recs[0]!.ok, false);
});

test('Ψ-8a-5: 折半下限律 —— 预算已在下限（256）且无数值证据 ⇒ 不再猜测重发（1 次拨号）', async () => {
  const { fetchImpl, calls } = recorder(() => http400('invalid max_tokens'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 256 }));
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1, '折半到 128 < 下限 ⇒ 无证据不再降');
});

test('Ψ-8a-6: 数值证据优先于折半下限 —— 服务端明示 at most 64 ⇒ 照取 64（证据不猜）', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('max_tokens is too large: this model supports at most 64 completion tokens'),
    () => chatOk('ok'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[1]!).max_tokens, 64, '明示上限低于折半下限也照取（服务端证据优先）');
});

test('Ψ-8a-7: 错误体回显的请求值（≥ 当前预算）不得当帽值 ⇒ 退回折半', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('max_tokens: 4096 exceeds the allowed limit'),
    () => chatOk('ok'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 4096 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[1]!).max_tokens, 2048, '4096 不小于当前预算 ⇒ 非帽值 ⇒ 折半');
});

test('Ψ-8a-8: 400 未点名 max_tokens ⇒ 零协商（1 次拨号），错误串与旧路径逐字节同形（无 Ψ-8 注记）', async () => {
  const { fetchImpl, calls } = recorder(() => http400('model not found: no-such-model'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
  assert.equal(r.error, 'openai http 400 after 1 attempt', '旧错误串不变（零回归红律）');
});

test('Ψ-8a-9: 非 400（5xx）不触发预算协商 —— 传输重试律与能力协商律正交', async () => {
  const { fetchImpl, calls } = recorder(() => httpStatus(503));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxRetries: 1 }));
  assert.equal(r.ok, false);
  assert.equal(calls.length, 2, '503 重试一次（传输律），非协商重发');
  assert.deepEqual(calls.map(c => bodyOf(c).max_tokens), [2048, 2048], '预算不动');
});

test('Ψ-8a-10: 字段名协商 —— 400 点名 max_completion_tokens ⇒ 换字段名重发恰一次（o 系/未来脑方言）', async () => {
  const { fetchImpl, calls } = queue(
    () => http400("Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."),
    () => chatOk('ok'),
  );
  const { recs, meter } = meterSink();
  const p = make({ apiKey: 'sk-test', model: 'gpt-5-turbo', fetchImpl, meter });
  const r = await p.chat(req({ maxTokens: 1024 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  const b0 = bodyOf(calls[0]!);
  const b1 = bodyOf(calls[1]!);
  assert.equal(b0.max_tokens, 1024);
  assert.equal('max_tokens' in b1, false, '旧字段名剥除');
  assert.equal(b1.max_completion_tokens, 1024, '新字段名承接同一预算');
  assert.equal(recs.length, 1);
});

test('Ψ-8a-11: 阶梯合成 —— json_schema 降级（ΝΩ-44）后再遇 max_tokens 400 ⇒ 两律各自生效，meter 仍恰一条', async () => {
  const { fetchImpl, calls } = queue(
    () => http400("Invalid schema: response_format.json_schema is not supported"),
    () => http400('invalid max_tokens'),
    () => chatOk('{"ok":true}'),
  );
  const { recs, meter } = meterSink();
  const p = make({ apiKey: 'sk-test', fetchImpl, meter });
  const r = await p.chatJson(req({ jsonSchema: { type: 'object' }, maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { ok: true });
  assert.equal(calls.length, 3, 'strict → json_object → 预算协商');
  assert.equal(bodyOf(calls[0]!).response_format.type, 'json_schema');
  assert.equal(bodyOf(calls[1]!).response_format.type, 'json_object');
  assert.equal(bodyOf(calls[1]!).max_tokens, 2048);
  assert.equal(bodyOf(calls[2]!).response_format.type, 'json_object', 'format 态保持（协商不回退格式）');
  assert.equal(bodyOf(calls[2]!).max_tokens, 1024);
  assert.equal(recs.length, 1);
});

test('Ψ-8a-12: prompt-only 回退（ΝΩ-18）后的 JSON 铁律后缀在预算协商重发中不丢', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('response_format is not supported'),
    () => http400('invalid max_tokens'),
    () => chatOk('{"ok":1}'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chatJson(req({ maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.equal('response_format' in bodyOf(calls[2]!), false);
  const text = bodyOf(calls[2]!).messages.at(-1).content[0].text;
  assert.match(text, /Respond with a single valid JSON value only/, 'prompt-only 后缀跨协商保持');
  assert.equal(bodyOf(calls[2]!).max_tokens, 1024);
});

test('Ψ-8a-13: 证据门控 —— 400 含 token 上限措辞但未点名生成预算字段 ⇒ 零协商（不臆断病因）', async () => {
  const { fetchImpl, calls } = recorder(() => http400('this model supports at most 64 completion tokens'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1, '未点名 max_tokens ⇒ 不协商');
  assert.equal(r.error, 'openai http 400 after 1 attempt');
});

test('Ψ-8a-14: 协商态不跨调用记忆 —— 同一 provider 第二次 chat 仍从请求预算首发', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('invalid max_tokens'),
    () => chatOk('ok'),
    () => chatOk('ok'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r1 = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r1.ok, true);
  const r2 = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r2.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(bodyOf(calls[2]!).max_tokens, 2048, '临时拒单不得永久降格后续请求');
});

test('Ψ-8a-15: 非帽值病灶不协商 —— 400「max_tokens: Field required」（字段缺失）折半无义 ⇒ 1 次拨号', async () => {
  const { fetchImpl, calls } = recorder(() => http400('max_tokens: Field required'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1, '字段缺失/类型错等非值域病灶不得触发协商');
  assert.equal(r.error, 'openai http 400 after 1 attempt');
});

test('Ψ-8a-16: 非帽值病灶不协商 —— 400「max_tokens: expected number, got string」（类型错）', async () => {
  const { fetchImpl, calls } = recorder(() => http400('max_tokens: expected number, got string'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
});

test('Ψ-8a-17: 同句邻接律 —— 错误体别处的通用 type（invalid_request_error）不得冒充值域证据', async () => {
  const { fetchImpl, calls } = recorder(() =>
    http400('max_tokens: Field required', { type: 'invalid_request_error' }));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1, '病灶措辞与字段名隔了 JSON 结构边界 ⇒ 非值域病灶 ⇒ 不协商');
  assert.equal(r.error, 'openai http 400 after 1 attempt');
});

test('Ψ-8a-18: 同句值域措辞（must be less than or equal to N）⇒ 照取明示帽值重发', async () => {
  const { fetchImpl, calls } = queue(
    () => http400('max_tokens must be less than or equal to 1024'),
    () => chatOk('ok'),
  );
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[1]!).max_tokens, 1024);
});

// ═══ Ψ-8b 思考预算适配（公司脑家族 · 证据门控） ═══

test('Ψ-8b-1: deepseek-flash 结构化调用 ⇒ thinking:{type:disabled}（预算不被思维链吃空）；非结构化 chat 零注入', async () => {
  const { fetchImpl, calls } = recorder(() => chatOk('{"bbox":[1,2,3,4]}'));
  const p = make(deepseekCfg(fetchImpl));
  const rj = await p.chatJson(req());
  assert.equal(rj.ok, true);
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' }, '结构化 ⇒ 关思考（确定性 JSON）');
  const rc = await p.chat(req());
  assert.equal(rc.ok, true);
  assert.equal('thinking' in bodyOf(calls[1]!), false, '非结构化 chat 不注入（旧请求体逐字节不变）');
});

test('Ψ-8b-2: 未来公司模型名（deepseek-v5-flash-0101）零登记同样适配 —— 厂商家族律而非名字枚举', async () => {
  const { fetchImpl, calls } = recorder(() => chatOk('{}'));
  const p = make(deepseekCfg(fetchImpl, 'deepseek-v5-flash-0101'));
  await p.chatJson(req());
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' });
});

test('Ψ-8b-3: 历史别名（deepseek-v4-flash-vision-exp）同律适配', async () => {
  const { fetchImpl, calls } = recorder(() => chatOk('{}'));
  const p = make(deepseekCfg(fetchImpl, 'deepseek-v4-flash-vision-exp'));
  await p.chatJson(req());
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' });
});

test('Ψ-8b-4: 非公司脑零注入（gpt-4o-mini / qwen-vl-max / glm-4v-flash）—— 无证据不臆造方言参数', async () => {
  for (const model of ['gpt-4o-mini', 'qwen-vl-max', 'glm-4v-flash', 'grok-2-vision-1212']) {
    const { fetchImpl, calls } = recorder(() => chatOk('{}'));
    const p = make({ apiKey: 'sk-test', model, fetchImpl });
    await p.chatJson(req());
    assert.equal('thinking' in bodyOf(calls[0]!), false, `${model} 不得被注入公司方言参数`);
  }
});

test('Ψ-8b-5: 网关 400 点名 thinking ⇒ 剥字段重发恰一次（未来模型改名不判死该脑）', async () => {
  const { fetchImpl, calls } = queue(
    () => http400("Unknown parameter: 'thinking' is not supported by this model"),
    () => chatOk('{"ok":true}'),
  );
  const { recs, meter } = meterSink();
  const p = make({ ...deepseekCfg(fetchImpl), meter });
  const r = await p.chatJson(req());
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' });
  assert.equal('thinking' in bodyOf(calls[1]!), false, '重发剥除 thinking');
  assert.equal(recs.length, 1);
});

test('Ψ-8b-6: thinking 剥除后仍 400 点名 thinking ⇒ 终败（恰 2 次拨号，无循环），归因带注记', async () => {
  const { fetchImpl, calls } = recorder(() => http400("thinking parameter rejected"));
  const { recs, meter } = meterSink();
  const p = make({ ...deepseekCfg(fetchImpl), meter });
  const r = await p.chatJson(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 2);
  assert.match(r.error ?? '', /Ψ-8/);
  assert.equal(recs.length, 1);
});

test('Ψ-8b-7: 纯文本公司脑（deepseek-v4-pro，vision:no）结构化调用同样关思考 —— 思考律与视觉律正交', async () => {
  const { fetchImpl, calls } = recorder(() => chatOk('{}'));
  const p = make(deepseekCfg(fetchImpl, 'deepseek-v4-pro'));
  await p.chatJson(req({ images: [] }));
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' });
});

// ═══ Ψ-8c 思考吃空预算的诚实失败（reasoning_content / finish_reason 信号消费） ═══

test('Ψ-8c-1: content 空 + reasoning_content 非空 ⇒ ok:false 诚实归因（不再静默 ok:true text:""）', async () => {
  const { fetchImpl, calls } = recorder(() => chatRaw({ content: '', reasoning_content: '让我想想这张截图……'.repeat(40) }, 'length'));
  const { recs, meter } = meterSink();
  const p = make({ apiKey: 'sk-test', fetchImpl, meter });
  const r = await p.chat(req());
  assert.equal(r.ok, false, '思考吃空预算是失败，不是空成功');
  assert.equal(r.text, '');
  assert.match(r.error ?? '', /reasoning/i, '归因点名 reasoning（可诊断）');
  assert.match(r.error ?? '', /maxTokens|budget/i, '归因给出可操作修法');
  assert.equal(calls.length, 1);
  assert.equal(recs.length, 1);
  assert.equal(recs[0]!.ok, false);
});

test('Ψ-8c-2: content 空 + finish_reason=length（无 reasoning_content）⇒ 同样诚实失败', async () => {
  const { fetchImpl } = recorder(() => chatRaw({ content: '' }, 'length'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /length|budget/i);
});

test('Ψ-8c-3: content 纯空白 + reasoning_content ⇒ 诚实失败（trim 判空）', async () => {
  const { fetchImpl } = recorder(() => chatRaw({ content: '  \n\t ', reasoning_content: '思考…' }));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
});

test('Ψ-8c-4: content 空但无思考证据 ⇒ 旧行为逐字节保持（ok:true text:""，零回归）', async () => {
  const { fetchImpl, calls } = recorder(() => chatRaw({ content: '' }, 'stop'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, true, '无证据不臆造失败');
  assert.equal(r.text, '');
  assert.equal(r.error, undefined);
  assert.equal(calls.length, 1);
});

test('Ψ-8c-5: content 非空 + reasoning_content 在场 + finish_reason=length ⇒ 正常成功（部分文本仍有用）', async () => {
  const { fetchImpl } = recorder(() => chatRaw({ content: '{"bbox":[1,2,3,4]}', reasoning_content: '思考…' }, 'length'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, true);
  assert.equal(r.text, '{"bbox":[1,2,3,4]}');
});

test('Ψ-8c-6: chatJson 遇思考吃空 ⇒ 归因不再是「json extraction failed」（误导）而是预算诚实失败', async () => {
  const { fetchImpl } = recorder(() => chatRaw({ content: '', reasoning_content: 'x'.repeat(2000) }, 'length'));
  const p = make({ apiKey: 'sk-test', fetchImpl });
  const r = await p.chatJson(req());
  assert.equal(r.ok, false);
  assert.equal(r.raw, '');
  assert.doesNotMatch(r.error ?? '', /json extraction failed/, '不得把预算病灶误报为格式病灶');
  assert.match(r.error ?? '', /reasoning/i);
});

// ═══ Ψ-8d 端到端：主脑委托路径 + 池/庭铸造点同律 ═══

test('Ψ-8d-1: GlmClient(platform=deepseek) 结构化调用 —— 关思考 + 公司端点 + meter 恰一条', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = recorder(() => chatOk('{"bbox":[10,20,30,40]}'));
    const recs: Array<{ kind: string; model: string; ok: boolean }> = [];
    const c = new GlmClient({
      platform: 'deepseek',
      apiKey: 'sk-company-e2e',
      fetchImpl,
      meter: r => { recs.push({ kind: r.kind, model: r.model, ok: r.ok }); },
    });
    const r = await c.chatJson(req());
    assert.equal(r.ok, true);
    assert.deepEqual(r.value, { bbox: [10, 20, 30, 40] });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, 'https://api.deepseek.com/chat/completions');
    assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' });
    assert.equal(bodyOf(calls[0]!).model, 'deepseek-flash');
    assert.deepEqual(recs, [{ kind: 'deepseek.chat', model: 'deepseek-flash', ok: true }]);
  });
});

test('Ψ-8d-2: GlmClient(platform=deepseek) 遇 max_tokens 400 ⇒ 委托路径同样协商救回', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = queue(
      () => http400('max_tokens 参数非法，最大值为 1024'),
      () => chatOk('{"ok":true}'),
    );
    const c = new GlmClient({ platform: 'deepseek', apiKey: 'sk-company-e2e', fetchImpl });
    const r = await c.chatJson(req({ maxTokens: 2048 }));
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(bodyOf(calls[1]!).max_tokens, 1024);
  });
});

test('Ψ-8d-3: 池/庭铸造点（castProvider）同律 —— deepseek 预设铸出的脑结构化调用亦关思考', async () => {
  const preset = getPreset('deepseek')!;
  const { fetchImpl, calls } = recorder(() => chatOk('{}'));
  const p = castProvider(preset, 'sk-pool', preset.baseUrl, 'deepseek-flash', fetchImpl);
  const r = await p.chatJson(req());
  assert.equal(r.ok, true);
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' }, '铸造点无需额外接线即享协商律');
});

test('Ψ-8d-4: 未来公司模型名经 castProvider 零登记接入 —— 协商律按厂商家族自动生效', async () => {
  const preset = getPreset('deepseek')!;
  const { fetchImpl, calls } = queue(
    () => http400('invalid max_tokens'),
    () => chatOk('{}'),
  );
  const p = castProvider(preset, 'sk-pool', preset.baseUrl, 'deepseek-v6-ultra-2601', fetchImpl);
  const r = await p.chatJson(req({ maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[1]!).max_tokens, 1024);
  assert.deepEqual(bodyOf(calls[0]!).thinking, { type: 'disabled' });
});

// ═══ Ψ-8e 原生 GLM 路径同律（capabilityNegotiation 单一实现，两路不漂移） ═══

/** 原生路径装配（platform 缺省 glm ⇒ 不走委托适配器） */
function nativeClient(fetchImpl: typeof fetch, model: string, meter?: (r: { kind: string; ok: boolean }) => void) {
  return new GlmClient({
    apiKey: 'sk-native-test',
    model,
    fetchImpl,
    ...(meter ? { meter: r => meter({ kind: r.kind, ok: r.ok }) } : {}),
  });
}

test('Ψ-8e-1: 未来 GLM 模型名（glm-6v-flash-2601，硬顶未登记）400 明示帽值 ⇒ 原生路径按证据重发', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = queue(
      () => http400('max_tokens 参数非法，最大值为 512'),
      () => chatOk('{"ok":true}'),
    );
    const recs: Array<{ kind: string; ok: boolean }> = [];
    const c = nativeClient(fetchImpl, 'glm-6v-flash-2601', r => recs.push(r));
    const r = await c.chatJson(req({ maxTokens: 2048 }));
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(bodyOf(calls[0]!).max_tokens, 2048, '未登记硬顶 ⇒ 零前置钳制（R3-2 恒等律）');
    assert.equal(bodyOf(calls[1]!).max_tokens, 512, '400 证据经验发现帽值');
    assert.deepEqual(recs, [{ kind: 'glm.chat', ok: true }], '原生路径 meter 仍恰一条');
  });
});

test('Ψ-8e-2: 原生路径无数值证据 ⇒ 折半；恒 400 ⇒ 有界 4 次拨号即终败并带 Ψ-8 注记', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = recorder(() => http400('invalid max_tokens'));
    const recs: Array<{ kind: string; ok: boolean }> = [];
    const c = nativeClient(fetchImpl, 'glm-6v-flash-2601', r => recs.push(r));
    const r = await c.chat(req({ maxTokens: 2048 }));
    assert.equal(r.ok, false);
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.map(x => bodyOf(x).max_tokens), [2048, 1024, 512, 256]);
    assert.match(r.error ?? '', /Ψ-8/);
    assert.deepEqual(recs, [{ kind: 'glm.chat', ok: false }]);
  });
});

test('Ψ-8e-3: 原生路径 400 病因无关 ⇒ 零协商，错误串与旧路径逐字节同形', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = recorder(() => http400('model not found: no-such-model'));
    const c = nativeClient(fetchImpl, 'glm-6v-flash-2601');
    const r = await c.chat(req());
    assert.equal(r.ok, false);
    assert.equal(calls.length, 1);
    assert.equal(r.error, 'glm chat/completions HTTP 400: {"error":{"message":"model not found: no-such-model"}}');
  });
});

test('Ψ-8e-4: 原生路径思考吃空预算 ⇒ 诚实失败（glm 前缀 + 可操作归因）', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = recorder(() => chatRaw({ content: '', reasoning_content: '思考…'.repeat(50) }, 'length'));
    const c = nativeClient(fetchImpl, 'glm-6v-flash-2601');
    const r = await c.chat(req());
    assert.equal(r.ok, false);
    assert.equal(r.text, '');
    assert.match(r.error ?? '', /^glm empty reply: generation budget consumed by reasoning/);
    assert.equal(calls.length, 1);
  });
});

test('Ψ-8e-5: 原生路径无证据空回执 ⇒ 旧行为保持（ok:true text:""，零回归）', async () => {
  await withEnv({}, async () => {
    const { fetchImpl } = recorder(() => chatRaw({ content: '' }, 'stop'));
    const c = nativeClient(fetchImpl, 'glm-6v-flash-2601');
    const r = await c.chat(req());
    assert.equal(r.ok, true);
    assert.equal(r.text, '');
  });
});

test('Ψ-8e-6: R3-2 名字表硬顶仍前置钳制 —— glm-4v-flash 首发即 1024（不必烧一次 400）', async () => {
  await withEnv({}, async () => {
    const { fetchImpl, calls } = recorder(() => chatOk('ok'));
    const c = nativeClient(fetchImpl, 'glm-4v-flash');
    const r = await c.chat(req({ maxTokens: 2048 }));
    assert.equal(r.ok, true);
    assert.equal(calls.length, 1, '已知硬顶前置钳制 ⇒ 零协商拨号');
    assert.equal(bodyOf(calls[0]!).max_tokens, 1024);
  });
});

// ═══ Ψ-8f 三协议同律（anthropic / gemini 方言的生成预算协商） ═══

const { createAnthropicProvider } = await import('../src/vlm/providers/anthropic.ts');
const { createGeminiProvider } = await import('../src/vlm/providers/gemini.ts');

/** Messages 成功响应（content 块数组方言） */
function anthropicOk(text: string): Response {
  return new Response(
    JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', content: [{ type: 'text', text }], model: 'claude-sonnet-4' }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/** Messages 错误体方言 */
function anthropic400(message: string): Response {
  return new Response(
    JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }),
    { status: 400, headers: { 'Content-Type': 'application/json' } },
  );
}

/** generateContent 成功响应（candidates.parts 方言） */
function geminiOk(text: string): Response {
  return new Response(
    JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] } }] }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

/** generateContent 错误体方言 */
function gemini400(message: string): Response {
  return new Response(
    JSON.stringify({ error: { code: 400, message, status: 'INVALID_ARGUMENT' } }),
    { status: 400, headers: { 'Content-Type': 'application/json' } },
  );
}

test('Ψ-8f-1: anthropic 方言 —— 400 明示 max_tokens 帽值 ⇒ 按证据重发恰一次，meter 恰一条', async () => {
  const { fetchImpl, calls } = queue(
    () => anthropic400('max_tokens: 4096 > 1024, which is the maximum allowed for this model'),
    () => anthropicOk('{"ok":true}'),
  );
  const { recs, meter } = meterSink();
  const p = createAnthropicProvider({ apiKey: 'sk-ant-test', model: 'claude-sonnet-4', fetchImpl, meter });
  const r = await p.chatJson(req({ maxTokens: 4096 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[0]!).max_tokens, 4096);
  assert.equal(bodyOf(calls[1]!).max_tokens, 1024);
  assert.equal(recs.length, 1);
});

test('Ψ-8f-2: anthropic 方言协商有界 —— 恒 400 时 4 次拨号即终败并带 Ψ-8 注记', async () => {
  const { fetchImpl, calls } = recorder(() => anthropic400('invalid max_tokens'));
  const { recs, meter } = meterSink();
  const p = createAnthropicProvider({ apiKey: 'sk-ant-test', fetchImpl, meter });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, false);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(c => bodyOf(c).max_tokens), [2048, 1024, 512, 256]);
  assert.match(r.error ?? '', /Ψ-8/);
  assert.equal(recs.length, 1);
});

test('Ψ-8f-3: anthropic 方言 400 病因无关 ⇒ 零协商，错误串逐字节同形', async () => {
  const { fetchImpl, calls } = recorder(() => anthropic400('model not found'));
  const p = createAnthropicProvider({ apiKey: 'sk-ant-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
  assert.equal(r.error, 'anthropic messages HTTP 400: model not found');
});

test('Ψ-8f-4: anthropic 阶梯合成 —— tool_use 剥除（ΝΩ-44）后预算协商不复活 tools', async () => {
  const { fetchImpl, calls } = queue(
    () => anthropic400('tools: Extra inputs are not permitted'),
    () => anthropic400('invalid max_tokens'),
    () => anthropicOk('{"ok":1}'),
  );
  const p = createAnthropicProvider({ apiKey: 'sk-ant-test', fetchImpl });
  const r = await p.chatJson(req({ jsonSchema: { type: 'object' }, maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(Array.isArray(bodyOf(calls[0]!).tools), true, '首发 tool_use 强 schema');
  assert.equal('tools' in bodyOf(calls[2]!), false, '协商重发不得复活已剥的 tools');
  assert.equal(bodyOf(calls[2]!).max_tokens, 1024);
  assert.match(bodyOf(calls[2]!).messages[0].content.at(-1).text, /JSON/, '提示词后缀模式保持');
});

test('Ψ-8f-5: gemini 方言 —— 400 明示 maxOutputTokens 上限 ⇒ 按证据重发（generationConfig 内）', async () => {
  const { fetchImpl, calls } = queue(
    () => gemini400("The requested maxOutputTokens (16384) exceeds the model's maximum (8192)"),
    () => geminiOk('{"ok":true}'),
  );
  const { recs, meter } = meterSink();
  const p = createGeminiProvider({ apiKey: 'sk-gem-test', fetchImpl, meter });
  const r = await p.chatJson(req({ maxTokens: 16384 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(bodyOf(calls[0]!).generationConfig.maxOutputTokens, 16384);
  assert.equal(bodyOf(calls[1]!).generationConfig.maxOutputTokens, 8192);
  assert.equal(recs.length, 1);
});

test('Ψ-8f-6: gemini 方言无数值证据 ⇒ 折半；恒 400 ⇒ 有界 4 次拨号', async () => {
  const { fetchImpl, calls } = recorder(() => gemini400('invalid maxOutputTokens value'));
  const p = createGeminiProvider({ apiKey: 'sk-gem-test', fetchImpl });
  const r = await p.chat(req({ maxTokens: 2048 }));
  assert.equal(r.ok, false);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(c => bodyOf(c).generationConfig.maxOutputTokens), [2048, 1024, 512, 256]);
  assert.match(r.error ?? '', /Ψ-8/);
});

test('Ψ-8f-7: gemini 阶梯合成 —— responseSchema 剥除后预算协商不复活 schema', async () => {
  const { fetchImpl, calls } = queue(
    () => gemini400('responseSchema: unsupported field'),
    () => gemini400('invalid maxOutputTokens'),
    () => geminiOk('{"ok":1}'),
  );
  const p = createGeminiProvider({ apiKey: 'sk-gem-test', fetchImpl });
  const r = await p.chatJson(req({ jsonSchema: { type: 'object' }, maxTokens: 2048 }));
  assert.equal(r.ok, true);
  assert.equal(calls.length, 3);
  assert.equal(bodyOf(calls[0]!).generationConfig.responseSchema !== undefined, true);
  assert.equal('responseSchema' in bodyOf(calls[2]!).generationConfig, false, '已剥 schema 不复活');
  assert.equal('responseMimeType' in bodyOf(calls[2]!).generationConfig, false);
  assert.equal(bodyOf(calls[2]!).generationConfig.maxOutputTokens, 1024);
});

test('Ψ-8f-8: gemini 方言 400 病因无关 ⇒ 零协商，错误串逐字节同形', async () => {
  const { fetchImpl, calls } = recorder(() => gemini400('model not found'));
  const p = createGeminiProvider({ apiKey: 'sk-gem-test', fetchImpl });
  const r = await p.chat(req());
  assert.equal(r.ok, false);
  assert.equal(calls.length, 1);
  assert.equal(r.error, 'gemini HTTP 400: model not found');
});