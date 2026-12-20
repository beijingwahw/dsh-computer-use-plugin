// src/vlm/providers/modelCaps.ts
// 模型能力单一来源 —— 「适配所有模型 + 未来模型」的前向兼容律。
//
// 为什么存在：本库既往的模型适配是**名字枚举**（R3-2 硬顶表只有 /^glm-4v-flash/i
// 一条；R2-1 坐标域只认 /qwen[23]-vl/ 且被平台 id 锁死）。名字枚举的结构性盲区
// 是**未来模型**：厂商一发新名（公司 V4 系、qwen4-vl、任何未登记的脑），全部
// 适配律同时失效 —— 硬顶不钳制 ⇒ 400 判死该脑；坐标域不反算 ⇒ grounding 偏差
// 数百像素。本模块把「模型名 → 能力」收拢为单一查表面，并立三条前向兼容律：
//
//   1. **前缀家族匹配**（非全名相等）—— 日期后缀/尺寸后缀/量化标签变体自动继承
//      家族能力（glm-4v-flash-250414 ≡ glm-4v-flash；qwen3-vl-plus-2507 ≡ qwen3-vl）；
//   2. **命名空间剥壳** —— 'Qwen/Qwen2.5-VL-72B-Instruct'（硅基流动/OpenRouter 形态）
//      与 'Qwen2.5-VL-72B-Instruct' 同一能力（末段 '/' 之后才是模型本名）；
//   3. **无证据 ⇒ unknown，绝不臆造** —— 未登记的未来模型返回 unknown/null，
//      调用方据此走「经验发现」路径（probe 体检 / 400 错误体协商 / 显式覆写），
//      而不是猜一个能力值。协商执行面见 capabilityNegotiation.ts（Ψ-8：生成
//      硬顶经验发现 + 思考吃空预算的诚实判定，openai 适配器与原生 GLM 路径
//      同源消费）；显式覆写执行面见 coordDomain.ts（Ψ-10：坐标域三态覆写
//      auto/thousand/pixel，宿主旋钮 vlmCoordDomain —— 坐标域既不能由 probe
//      体检也不能由 400 协商发现，故第三条路是未知家族的唯一发现通道）。
//      厂商归属（vendor）与能力（caps）分离：家族可知
//      （deepseek-*）而具体能力未知，是诚实且有用的中间态 —— 方言级适配
//      （如思考模式参数形状）可按厂商施于全家族，无需逐名登记。
//
// 纯查表零 I/O、绝不抛、无外部依赖（types.ts 反向消费本模块 ⇒ 不得回引）。
// 证据纪律：每条能力注记其来源（官方文档/本库实测立法），无来源者一律 unknown。

/** 三态能力判词（yes/no = 有文档化证据；unknown = 无证据，绝不臆造） */
export type TriState = 'yes' | 'no' | 'unknown';

/** 思考模式缺省态（on = 默认输出思维链；off = 默认不输出；unknown = 无证据） */
export type ThinkingDefault = 'on' | 'off' | 'unknown';

/** 坐标域（thousand = 0-1000 归一化整数；pixel = 请求图像素；unknown = 无证据） */
export type CoordDomain = 'thousand' | 'pixel' | 'unknown';

/** 模型能力判词（全字段皆有诚实缺省 —— 未知模型不是错误，是待发现） */
export interface ModelCaps {
  /** 视觉输入能力：no ⇒ 送图必败（调用方应诚实降级，不烧调用）。
   *  Ψ-11 消费面：autoAdopt.pickVisionModel —— 排除 no（绝不收养瞎脑）、
   *  无命名命中兜底时优先 yes（documented 视觉脑不被字母序瞎脑压过）。 */
  vision: TriState;
  /** 思考模式缺省：on ⇒ 生成预算须涵盖思维链，否则 content 可能被吃空 */
  thinking: ThinkingDefault;
  /** max_tokens 硬顶（超此值被拒；null = 无已知硬顶 ⇒ 零钳制） */
  tokenCap: number | null;
  /** 回执 bbox 坐标域（thousand ⇒ 须按请求图宽高反算为像素系 —— 执行面见
   *  coordDomain.ts，主脑委托与池/庭两个铸造点同源消费） */
  coordDomain: CoordDomain;
  /** 厂商归属（方言级适配的依据；家族可知而能力未知时仍有用） */
  vendor: string;
  /** 归因：命中的能力条目 id（未命中 ⇒ 'unknown'；空名 ⇒ 'absent'） */
  via: string;
}

/** 无证据缺省（未来模型的诚实形态 —— 一切能力待经验发现） */
const UNKNOWN_CAPS: Readonly<Omit<ModelCaps, 'vendor' | 'via'>> = {
  vision: 'unknown',
  thinking: 'unknown',
  tokenCap: null,
  coordDomain: 'unknown',
};

/** 能力条目（声明序即匹配优先序 —— 具体名在前，家族兜底在后） */
interface CapEntry {
  id: string;
  /** 前缀家族正则（对剥壳小写名匹配；容忍日期/尺寸后缀变体） */
  re: RegExp;
  caps: Partial<Omit<ModelCaps, 'vendor' | 'via'>>;
}

// 公司（DeepSeek）官方 API 现行名与历史别名 —— 证据：api-docs.deepseek.com
// 《Your First API Call》《Models & Pricing》《Vision》《Thinking Mode》
// （2026-11-16 核实）：deepseek-flash 由 DeepSeek-V4.1-Flash-1017 承接，
// 支持视觉；deepseek-v4-pro（V4-Pro-0813）不支持视觉；两者上下文 1M、
// 最大输出 384K；思考模式默认开启（缺省 effort=high）且 temperature 被忽略。
// 旧名 deepseek-v4-flash / deepseek-v4-flash-vision-exp 仍受理（模型已退役，
// 请求由 V4.1-Flash 承接）；deepseek-chat / deepseek-reasoner 已于 2026-07-24 停用。
const DEEPSEEK_FLASH_CAPS: Partial<Omit<ModelCaps, 'vendor' | 'via'>> = {
  vision: 'yes',
  thinking: 'on',
  // 文档「MAX OUTPUT MAXIMUM: 384K」—— 取十进制保守值（宁早钳制，不送必败请求）
  tokenCap: 384_000,
};

const CAP_ENTRIES: readonly CapEntry[] = [
  { id: 'deepseek-flash', re: /^deepseek-flash/i, caps: DEEPSEEK_FLASH_CAPS },
  // 历史别名（含 -vision-exp）：官方明示仍受理且由同一 Flash 模型承接 ⇒ 同能力
  { id: 'deepseek-v4-flash-legacy', re: /^deepseek-v4-flash/i, caps: DEEPSEEK_FLASH_CAPS },
  // Pro 档：文档明列 Vision「Not supported」⇒ 送图必败，诚实判 no
  {
    id: 'deepseek-v4-pro',
    re: /^deepseek-v4-pro/i,
    caps: { vision: 'no', thinking: 'on', tokenCap: 384_000 },
  },
  // R3-2 立法（本库实测 400 code 1210）：glm-4v-flash 免费档生成硬顶 1024
  { id: 'glm-4v-flash', re: /^glm-4v-flash/i, caps: { vision: 'yes', tokenCap: 1024, coordDomain: 'pixel' } },
  // R2-1 立法（R1-9 实弹）：qwen-vl **带世代代号**家族（qwen2-vl / qwen2.5-vl /
  // qwen3-vl，含未来 qwen4-vl…）原生输出 0-1000 归一化整数坐标且谎称像素。
  // 代号必需（\d+）—— 无代号老系（qwen-vl-max/plus）在本库**无实测/文档证据**，
  // 坐标域判 unknown（灰度安全律：不猜域；反算层遇 bbox 回执诚实标注
  // coord-domain-ambiguous，test/r21.qwenCoordDomain.test.ts 钉此契约）。
  // 命名空间剥壳由 canonModelName 承担 ⇒ 'Qwen/Qwen2.5-VL-72B-Instruct'
  //（硅基流动/OpenRouter）与 'qwen2.5vl:7b'（ollama 标签形）与本名同判。
  { id: 'qwen-vl-thousand', re: /^qwen\d+(?:\.\d+)?-?vl/i, caps: { vision: 'yes', coordDomain: 'thousand' } },
  // 视觉家族兜底（含无代号老系）：视觉能力有文档证据，坐标域无 ⇒ 只判 vision
  { id: 'qwen-vl', re: /^qwen\d*(?:\.\d+)?-?vl/i, caps: { vision: 'yes' } },
  // ─── Ψ-11 全视觉模型证据扩展（注册表各视觉缺省模型家族；只 claim vision，
  //     硬顶/坐标域无证据者仍 unknown/null ⇒ 零钳制零反算）。证据纪律：每条注记
  //     官方文档来源，外科式家族正则**排除纯文本变体**（绝不臆造 yes）。
  //     消费面：autoAdopt.pickVisionModel（排除 vision:no 瞎脑 + 兜底优先 vision:yes）。
  // OpenAI gpt-4o/4-turbo/4.1/4.5 系：文档明列「文本+图像处理」（gpt-4 基版/3.5 纯文本不命中）
  { id: 'gpt-4o-vision', re: /^(?:gpt-4o|gpt-4-turbo|gpt-4-vision|gpt-4\.1|gpt-4\.5|chatgpt-4o)/i, caps: { vision: 'yes' } },
  // Anthropic claude-3.x/4 全系支持图像输入（claude-2/instant 纯文本不命中）
  { id: 'claude-vision', re: /^claude-(?:3|4|sonnet|opus|haiku)/i, caps: { vision: 'yes' } },
  // Google gemini-1.5+/2+/3 原生多模态（gemini-pro/1.0 纯文本不命中）
  { id: 'gemini-vision', re: /^gemini-(?:1\.5|2|3)/i, caps: { vision: 'yes' } },
  // 字节豆包 vision 系：火山方舟明列「支持输入图片的模型系列是 Doubao-1.5-vision」（pro/lite 纯文本不命中）
  { id: 'doubao-vision', re: /^doubao.*vision/i, caps: { vision: 'yes' } },
  // xAI grok-vision 系：文档明列图像输入（grok-2-1212/grok-beta 纯文本不命中）
  { id: 'grok-vision', re: /^grok.*vision/i, caps: { vision: 'yes' } },
  // Moonshot kimi-latest（文档明列视觉模型）+ moonshot-v1-*-vision-preview（非 vision 档纯文本不命中）
  { id: 'kimi-latest-vision', re: /^kimi-latest/i, caps: { vision: 'yes' } },
  { id: 'moonshot-vision', re: /^moonshot-v1-\d+k-vision/i, caps: { vision: 'yes' } },
  // Gemma 3 多模态档：Google 明列 4B/12B/27B 处理文本+图像，**1B/270M 纯文本**（正则排除之）
  { id: 'gemma3-vision', re: /^gemma-?3[-:]?(?:4b|12b|27b)/i, caps: { vision: 'yes' } },
];

/** 厂商家族（方言级适配依据 —— 与能力表分离：家族可知而能力未知是诚实中间态） */
const VENDOR_ENTRIES: ReadonlyArray<{ vendor: string; re: RegExp }> = [
  { vendor: 'deepseek', re: /^deepseek/i },
  { vendor: 'zhipu', re: /^glm|^chatglm/i },
  { vendor: 'alibaba', re: /^qwen|^qwq/i },
  { vendor: 'openai', re: /^gpt-|^o[1-9]-|^chatgpt-/i },
  { vendor: 'anthropic', re: /^claude/i },
  { vendor: 'google', re: /^gemini|^gemma/i },
  { vendor: 'xai', re: /^grok/i },
  { vendor: 'bytedance', re: /^doubao|^seed-/i },
  { vendor: 'moonshot', re: /^kimi|^moonshot/i },
];

/** 模型名规范化：trim + 小写 + 命名空间剥壳（末段 '/' 之后才是本名）；脏值 ⇒ '' */
function canonModelName(model: unknown): string {
  try {
    if (typeof model !== 'string') return '';
    const trimmed = model.trim();
    if (trimmed === '') return '';
    const slash = trimmed.lastIndexOf('/');
    return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).toLowerCase();
  } catch {
    return '';
  }
}

/** 厂商归属（未命中任何家族 ⇒ 'unknown'） */
function vendorOf(canon: string): string {
  for (const v of VENDOR_ENTRIES) if (v.re.test(canon)) return v.vendor;
  return 'unknown';
}

/**
 * 模型名 → 能力判词（纯查表、绝不抛）。
 * 空名/脏值 ⇒ 全 unknown + via='absent'；未登记名 ⇒ 全 unknown + 厂商家族归属
 * （未来模型的诚实形态：能力待经验发现，方言可按厂商适配）。
 */
export function modelCaps(model: unknown): ModelCaps {
  const canon = canonModelName(model);
  if (canon === '') return { ...UNKNOWN_CAPS, vendor: 'unknown', via: 'absent' };
  const vendor = vendorOf(canon);
  for (const e of CAP_ENTRIES) {
    if (e.re.test(canon)) return { ...UNKNOWN_CAPS, ...e.caps, vendor, via: e.id };
  }
  return { ...UNKNOWN_CAPS, vendor, via: 'unknown' };
}