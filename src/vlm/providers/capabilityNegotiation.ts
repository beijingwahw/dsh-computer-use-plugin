// src/vlm/providers/capabilityNegotiation.ts
// 纪元 Ψ（Ψ-8 万脑归一 · 未来模型能力协商）：协商律的**单一实现**。
//
// 为什么独立成件：生成预算硬顶的经验发现（400 错误体 ⇒ 明示帽值/折半）与
// 「思考吃空预算」的诚实判定，同时被 openai 方言适配器（十一家云脑 + 三家本地脑
// + 公司脑全家族）与 glmClient 原生 GLM 路径消费。两处各持一份拷贝正是 BC-5
// 函数体克隆虫型（bug_class_lint --strict 检出即执法）—— 故上提为零依赖叶子。
//
// 三条纪律：
//   1. **证据门控** —— 帽值只认错误体明示的数值（且须小于当前预算：错误体常
//      回显请求值本身，那不是上限）；思考吃空只认 reasoning_content 非空或
//      finish_reason='length'。无证据一律不猜（返回 null）。
//   2. **有界无循环** —— 折半猜测有下限，重发次数有硬上限（计数由调用方持有）。
//   3. **纯函数零 I/O、绝不抛** —— 脏入参安静返回 null，与全库不抛铁律同调。
//
// 立法依据：types.ts / modelCaps.ts 的 R3-2 前向兼容注记（「未来模型硬顶未知 ⇒
// 由 400 错误体协商阶梯经验发现」）；src/index.ts 规划器路径的真机战果
// （「2048 全被 reasoning 吃掉，text 空」⇒ 该路径已立法 reasoningEffort:'off'）。

/** 预算协商重发次数硬上限（无循环铁律的计数面 —— 调用方 while 条件消费） */
export const TOKEN_NEGOTIATION_MAX = 3;

/** 折半猜测的下限 —— 低于此值的生成预算装不下结构化回执，再猜无义（明示帽值不受此限） */
const TOKEN_HALVING_FLOOR = 256;

/** 错误体中的「生成上限」数值证据（英中方言；按优先序取首个合法帽值） */
const TOKEN_CEILING_PATTERNS: readonly RegExp[] = [
  // "supports at most 1024 completion tokens" / "maximum of 1024" / "最大值为 1024"
  /(?:at most|maximum(?:\s+of)?|less than or equal to|<=|≤|最大值为|最大值|上限为|上限|不超过|不能超过)\D{0,12}?(\d{1,7})/i,
  // "max_tokens: 1024" / "max_tokens=1024"（回显请求值时由「须小于当前预算」守卫剔除）
  /max(?:_completion)?_tokens["']?\s*(?:[:=]|must be|is)\s*(\d{1,7})/i,
  // Anthropic 比较形："max_tokens: 4096 > 1024, which is the maximum allowed…"
  //（左操作数是请求值、右操作数才是帽值 —— 故要求 '>' 前必有数字）
  /\d{1,7}\s*>\s*(\d{1,7})/,
];

/** 从 400 错误体解析生成硬顶证据 —— 命中且 1 ≤ cap < 当前预算才算帽值；无证据 ⇒ null */
function parseTokenCeiling(body: string, budget: number): number | null {
  try {
    for (const re of TOKEN_CEILING_PATTERNS) {
      const m = re.exec(body);
      if (!m) continue;
      const cap = Number(m[1]);
      if (Number.isFinite(cap) && cap >= 1 && cap < budget) return Math.floor(cap);
    }
  } catch { /* 解析故障视为无证据 */ }
  return null;
}

/**
 * 下一级生成预算：明示帽值优先（证据，可低于折半下限），否则折半（猜测）；
 * 折半低于下限 / 预算脏值 ⇒ null（停止协商，诚实终败）。绝不抛。
 */
export function nextTokenBudget(budget: number, body: string): number | null {
  if (!Number.isFinite(budget) || budget < 1) return null;
  const evidenced = parseTokenCeiling(body, budget);
  if (evidenced !== null) return evidenced;
  const halved = Math.floor(budget / 2);
  return halved >= TOKEN_HALVING_FLOOR ? halved : null;
}

/** 生成预算字段名（三方言：OpenAI 旧名 / o 系新名 / Gemini 驼峰名） */
const BUDGET_FIELD_SRC = 'max(?:_completion)?_tokens|maxoutputtokens';
const BUDGET_FIELD_RE = new RegExp(BUDGET_FIELD_SRC, 'i');

/**
 * 「值域病灶」措辞（英中方言）—— 错误体须明示预算值太大/非法/超范围。
 * 用于把**帽值病灶**与**非帽值病灶**分开：'max_tokens: Field required'
 * （字段缺失）、'max_tokens: expected number'（类型错）之类折半无义，
 * 不得触发协商（否则白烧三次拨号还改写错误串 —— 零回归红律）。
 */
const BUDGET_LIMIT_SIGNAL_SRC =
  'too large|too big|too high|exceed\\w*|maximum|at most|less than|<=|≤|out of range|' +
  'must be between|invalid|unsupported|not supported|not allowed|上限|最大|超过|不能超过|非法|无效';

/**
 * 同句邻接律：病灶措辞必须与字段名同处一个子句 —— 中间的填充不得跨越引号/
 * 逗号/括号（JSON 结构边界与散文引号皆止）。否则错误体里**别处**的通用词会
 * 冒充证据：Anthropic 的 `"type":"invalid_request_error"` 与
 * `"message":"max_tokens: Field required"` 同体，裸词匹配会把「字段缺失」
 * 误诊为「值太大」而白烧三次折半拨号（既有 Ψ-3 契约测试即钉此律）。
 */
const CLAUSE_FILLER = '[^"\'\\,{}\\[\\]]{0,40}?';
const BUDGET_LIMIT_ADJACENT = new RegExp(
  `(?:${BUDGET_FIELD_SRC})${CLAUSE_FILLER}(?:${BUDGET_LIMIT_SIGNAL_SRC})` +
  `|(?:${BUDGET_LIMIT_SIGNAL_SRC})${CLAUSE_FILLER}(?:${BUDGET_FIELD_SRC})`,
  'i',
);

/**
 * 是否该发起生成预算协商（四路消费点共用的证据门 —— 单一判定，杜绝各适配器
 * 自持正则漂移）：错误体点名生成预算字段（max_tokens / maxOutputTokens 方言），
 * 且**或**能解析出数值帽值、**或**同句明示值域病灶。二者皆无 ⇒ false（不猜）。
 * 绝不抛；脏入参安静 false。
 */
export function budgetCeilingRejected(body: unknown, budget: number): boolean {
  try {
    const text = typeof body === 'string' ? body : '';
    if (text === '') return false;
    if (!BUDGET_FIELD_RE.test(text)) return false;
    return parseTokenCeiling(text, budget) !== null || BUDGET_LIMIT_ADJACENT.test(text);
  } catch {
    return false;
  }
}

/**
 * 回执是否「思考吃空了生成预算」—— content 空/纯空白，且 reasoning_content
 * 非空 或 finish_reason='length'。命中 ⇒ 调用方应诚实失败（ok:false）并给出
 * 可操作归因，绝不静默 ok:true text:''（那会让调用方把预算病灶当「屏幕上什么
 * 都没有」，结构化路径还会误报 json extraction failed）。
 * 无证据的空回执 ⇒ null（旧行为 ok:true text:'' 逐字节保持，零回归）。
 */
export function reasoningBurnedBudget(
  body: unknown,
  content: string,
): { chars: number; truncated: boolean } | null {
  try {
    if (typeof content !== 'string' || content.trim() !== '') return null;
    const choice = (body as { choices?: { message?: { reasoning_content?: unknown }; finish_reason?: unknown }[] } | null)
      ?.choices?.[0];
    const rc = choice?.message?.reasoning_content;
    const chars = typeof rc === 'string' ? rc.trim().length : 0;
    const truncated = choice?.finish_reason === 'length';
    return chars > 0 || truncated ? { chars, truncated } : null;
  } catch {
    return null;
  }
}

/** 思考吃空的诚实归因串（两路适配器同文 —— 可诊断 + 可操作，不含任何凭据） */
export function reasoningBurnError(burned: { chars: number; truncated: boolean }): string {
  return `empty reply: generation budget consumed by reasoning (reasoning_content ${burned.chars} chars` +
    `${burned.truncated ? ', finish_reason=length' : ''}) - raise maxTokens or disable thinking`;
}