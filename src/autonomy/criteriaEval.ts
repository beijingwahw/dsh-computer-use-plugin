// OCR criteria have a shared evaluation path for dispatch and same-frame review.
// Evidence for actions such as a file selection is checked against the actual request.
import { normalizeWs as foldText } from '../dialects/tokenizer';
import { approximateSubstring, approximateSubstringWeighted, fuzzyIncludes } from '../fuzzy';
import { extractQuotedSpans } from '../intentGrammar';

// ─── DSL：否定判据前缀（以现有判据结构为准，不臆造新结构字段） ───

/**
 * 否定前缀的折叠形态识别表（parseCriterion 消费）：
 *   · 'mustnotappear:'（原文 mustNotAppear: —— 大小写/空白折叠后识别）；
 *   · 'must not appear:'（带空格的自然写法 —— 折叠后单空格形态）；
 *   · '不得出现：' / '不得出现:'（中文形态，兼容全/半角冒号）。
 * 冒号是 DSL 边界：'屏幕不得出现错误提示'（无冒号紧跟）仍是普通字面判据，
 * 只有「前缀 + 冒号 + 禁词」的形态才升格为否定判据（防自然语句误伤）。
 */
const NEGATIVE_PREFIXES: readonly string[] = [
  'mustnotappear:',
  'mustnotappear：',
  'must not appear:',
  'must not appear：',
  '不得出现：',
  '不得出现:',
];

/** 单条判据的解析产物（polarity = 极性；needle = 去前缀后的折叠禁词/期望词） */
export interface ParsedCriterion {
  /** 'must-appear'（默认：屏幕须出现）/ 'must-not-appear'（否定：屏幕不得再出现） */
  polarity: 'must-appear' | 'must-not-appear';
  /** 折叠后的比对词（前缀已剥；空串 = 非法判据，评估时整条跳过） */
  needle: string;
}

/**
 * 解析单条判据的极性与比对词（纯函数、绝不抛）。
 * 非字符串 / 空白串 ⇒ { polarity: 'must-appear', needle: '' }（按非法处理，
 * 与 runtime.checkCriteria 对非法判据的过滤律一致 —— 不得平移后续判据下标）。
 */
export function parseCriterion(raw: unknown): ParsedCriterion {
  const folded = foldText(raw);
  if (folded === '') return { polarity: 'must-appear', needle: '' };
  for (const prefix of NEGATIVE_PREFIXES) {
    if (folded.startsWith(prefix)) {
      // 前缀后可能是半角冒号已随前缀消费；剩余部分再折叠一次（前缀剥除可能
      // 留下首部空白），空 remainder ⇒ 非法否定判据（needle 空 ⇒ 跳过）
      const rest = foldText(folded.slice(prefix.length));
      return { polarity: 'must-not-appear', needle: rest };
    }
  }
  return { polarity: 'must-appear', needle: folded };
}

// ─── 评估：OCR 语料 × 判据账 ⇒ 三态证据 ───

/** 单条证据（index 锚定 spec.successCriteria 原位 —— goal.recordCriterion 同律） */
export interface CriterionEvidenceEntry {
  index: number;
  status: 'met' | 'violated';
  /** 极性随行（消费方可按极性过滤 —— autoPilot ⑧′ 只消费否定面） */
  polarity: 'must-appear' | 'must-not-appear';
}

/** 一次评估的产出：证据 + 诚实降级标记 */
export interface CriteriaEvaluation {
  /** 逐条证据（非法判据 / 语料缺席 / 未命中 ⇒ 不产出 —— 宁缺毋错） */
  evidence: CriterionEvidenceEntry[];
  /** true = OCR 语料缺席/不可读或仅为部分证据（否定判据不从不完整语料自动为真） */
  degraded: boolean;
  /** 证据链注记（审计/测试观察面） */
  notes: string[];
}

/** fuzzy 短模式护栏（与 tools/actionGate.ts 的 wholeHit 同律：< 3 字符只走精确匹配） */
const FUZZY_MIN_PATTERN_LEN = 3;

// A numeric prefix, filename stem, or the "paid" in "unpaid" is not a witness.
// Check only the edges that are part of a word. Han text may abut a label.
const wordChar = /[\p{Script=Latin}\p{N}_]/u;
const negativePrefix = /(?:(?:\b(?:no|not|never|without|cannot|pending)|n['’]t)(?: (?:longer|yet|currently|been)){0,2}|[未没无不非待]|没有|并非|尚未|不能|未能|不予|禁止|无法|未被|尚待)\s*$/u;
const stateMarker = /[未没无不非]|待(?:付|审|提|批|办|确)|失败|拒绝|取消|停用|禁用/u;
function validSpan(text: string, start: number, end: number, forbidden: boolean): boolean {
  const before = text[start - 1] ?? '', after = text[end] ?? '';
  const first = text[start], last = text[end - 1];
  if (wordChar.test(first)) {
    if (wordChar.test(before) || /[.@/-]/.test(before) && wordChar.test(text[start - 2] ?? '')) return false;
    if (/\p{N}/u.test(first) && (/[+\-−]/.test(before) ||
        before === ',' && /\p{N}/u.test(text[start - 2] ?? ''))) return false;
  }
  if (wordChar.test(last)) {
    if (wordChar.test(after) || /[.@/-]/.test(after) && wordChar.test(text[end + 1] ?? '')) return false;
    if (/\p{N}/u.test(last) && (after === '%' ||
        after === ',' && /\p{N}/u.test(text[end + 1] ?? ''))) return false;
  }
  // A ban concerns the presence of the literal word, even in "not approved".
  return forbidden || !negativePrefix.test(text.slice(Math.max(0, start - 32), start));
}

// OCR may join adjacent English words. No skipped text, lost punctuation,
// or joins across a digit. Walk one possible alignment per starting position.
function compactTokenCoverage(needle: string, text: string): boolean {
  const split = /[a-z] [a-z]/.exec(needle);
  if (!split) return false;
  const prefix = needle.slice(0, split.index + 1);
  for (let start = text.indexOf(prefix); start !== -1; start = text.indexOf(prefix, start + 1)) {
    let cursor = start + prefix.length, joined = 0;
    let i = prefix.length;
    for (; i < needle.length; i++) {
      if (text[cursor] === needle[i]) {
        if (needle[i] === ' ') joined = 0;
        cursor++;
      } else if (needle[i] !== ' ' || !/[a-z]/.test(needle[i - 1]) || !/[a-z]/.test(needle[i + 1] ?? '') ||
          ++joined >= 8) break;
    }
    if (i === needle.length && validSpan(text, start, cursor, false)) return true;
  }
  return false;
}

// Restrict noisy Latin matches to whole, aligned words. A bare edit distance
// cannot distinguish different IDs or opposing options such as North/South.
// At least one edit must match a known OCR confusion.
function noisyWords(needle: string, text: string, budget: number, forbidden: boolean): boolean {
  const words = needle.split(' ');
  // OCR often repeats the same rows. Bound the per-criterion distance cache.
  const distances = new Map<string, number>();
  const candidates = text.matchAll(/[a-z]+(?: [a-z]+)*/g);
  for (const run of candidates) {
    const tokens = run[0].split(' ');
    let start = run.index!;
    for (let i = 0; i <= tokens.length - words.length; i++) {
      let j = 0, remaining = budget, end = start;
      for (; j < words.length; j++) {
        const word = words[j], actual = tokens[i + j];
        if (j) end++;
        end += actual.length;
        if (word === actual) continue;
        if (remaining < 1 || Math.min(word.length, actual.length) < 5 ||
            Math.abs(word.length - actual.length) > 2) break;
        if (word.length > 64 || actual.length > 64) break;
        const key = word + ' ' + actual;
        let distance = distances.get(key);
        if (distance === undefined) {
          // Anchor both ends for a two-edit budget in the substring matcher.
          const a = '\0\0' + word + '\0\0', b = '\0\0' + actual + '\0\0';
          distance = approximateSubstring(a, b)!.distance;
          if (distance > 2 || approximateSubstringWeighted(a, b)!.cost >= distance) distance = Infinity;
          if (distances.size < 128) distances.set(key, distance);
        }
        if (distance > remaining) break;
        remaining -= distance;
      }
      if (j === words.length && validSpan(text, start, end, forbidden)) return true;
      start += tokens[i].length + 1;
    }
  }
  return false;
}

/**
 * ΠΑΝ-61（否定面容错收紧）：否定判据的 fuzzy 容差推导 —— 在 fuzzy.ts 立法
 * ⌈m/6⌉ 之上叠加两道收紧闸：
 *   · 硬证据闸：容差 ≤ m−2（fuzzy 命中须留下 ≥2 字的精确一致证据 —— 两字禁词
 *     的「一字噪声即可假 violated」病理就此封堵：m=2 ⇒ 容差 0 ⇒ 只走精确，
 *     「册除」不再误判「删除」在场）；
 *   · 占比闸：容差 ≤ ⌊m/3⌋（错误占比 ≤ 1/3 —— 否定面是证伪通道，宽容是
 *     误杀；肯定面的 ⌈m/6⌉ 宽容不受影响〔肯定面宽容是美德，否定面宽容是
 *     假 violated 的温床〕）。
 * 纯函数：m ≤ 2 ⇒ 0（精确）；随 m 增长逐渐放回到 ⌈m/6⌉ 原律（m ≥ 6 时三闸
 * 同值 —— 长禁词的既有容错不收紧）。
 */
export function negativeFuzzyTolerance(m: number): number {
  if (typeof m !== 'number' || !Number.isFinite(m) || m <= 0) return 0;
  const base = Math.ceil(m / 6);
  return Math.max(0, Math.min(base, m - 2, Math.floor(m / 3)));
}

/** Literal occurrences have priority. Never let OCR repair a number, a file
 * extension, an identifier separator, or negation into a successful action. */
function textHits(
  needle: string,
  foldedCorpus: string,
  tolerance: number | undefined,
  negative: boolean,
  identifier: boolean,
): boolean {
  for (let start = foldedCorpus.indexOf(needle); start !== -1; start = foldedCorpus.indexOf(needle, start + 1)) {
    if (validSpan(foldedCorpus, start, start + needle.length, negative)) return true;
  }
  if (identifier || needle.length < FUZZY_MIN_PATTERN_LEN) return false;
  if (!negative && compactTokenCoverage(needle, foldedCorpus)) return true;
  const budget = negative ? negativeFuzzyTolerance(needle.length) : tolerance ?? Math.ceil(needle.length / 6);
  if (budget < 1) return false;
  if (/^[a-z ]+$/.test(needle)) return noisyWords(needle, foldedCorpus, budget, negative);
  // Han does not require space-delimited word boundaries. Keep OCR tolerance
  // within a phrase, without editing across an explicit negative marker.
  if (!/^\p{Script=Han}+$/u.test(needle) || stateMarker.test(needle) ||
      /已|[零〇一二三四五六七八九十百千万亿]{2}/.test(needle)) return false;
  for (const run of foldedCorpus.matchAll(/\p{Script=Han}+/gu)) {
    if (run[0].length < needle.length || stateMarker.test(run[0]) ||
        !validSpan(foldedCorpus, run.index!, run.index! + run[0].length, negative)) continue;
    if (fuzzyIncludes(needle, run[0], budget)) return true;
  }
  return false;
}

/**
 * 判据账评估（纯函数、绝不抛）。
 *
 * @param criteria  判据对（text + 原始下标 —— 下标锚定 spec.successCriteria 原位）
 * @param ocrText   OCR 全文语料（null/undefined/非字符串/折叠后为空 ⇒ 诚实降级：
 *                  零证据 + degraded=true —— 肯定判据不证真，否定判据更不证真）
 * @param opts.tolerance  fuzzy 容错阈值覆写（缺省 = fuzzy.ts 立法 ⌈m/6⌉；负数按缺省）
 * @param opts.corpusIncomplete  语料为部分证据：肯定命中仍可证真、否定命中仍可证伪，
 *                  但否定未命中不得当“确认不存在”
 *
 * 判决律（逐条独立）：
 *   · 肯定判据：命中（精确 ∪ fuzzy）⇒ met；未命中 ⇒ 零证据（不产 violated ——
 *     「没找到」不是「被证伪」，与 runtime「宁缺毋错」同律）；
 *   · 否定判据：命中（精确 ∪ fuzzy）⇒ violated（证伪面本体）；完整语料在场且
 *     未命中 ⇒ met；部分语料未命中 ⇒ 零证据（截断盲区不能证明「不存在」）；
 *   · 非法判据（非字符串/空白/空 needle）⇒ 整条跳过（不产出、不下结论）。
 */
export function evaluateCriteria(
  criteria: Array<{ text: unknown; index: number }>,
  ocrText: string | null | undefined,
  opts?: { tolerance?: number; corpusIncomplete?: boolean },
): CriteriaEvaluation {
  const pairs = Array.isArray(criteria) ? criteria : [];
  const foldedCorpus = foldText(ocrText);
  const corpusIncomplete = opts?.corpusIncomplete === true;
  if (foldedCorpus === '') {
    return {
      evidence: [],
      degraded: true,
      notes: ['OCR 语料缺席/不可读 —— 判据不证真也不证伪（诚实降级，否定判据不自动为真）'],
    };
  }
  const tolerance =
    typeof opts?.tolerance === 'number' && Number.isFinite(opts.tolerance) && opts.tolerance >= 0
      ? opts.tolerance
      : undefined;
  const evidence: CriterionEvidenceEntry[] = [];
  const notes: string[] = [];
  for (const pair of pairs) {
    if (pair === null || typeof pair !== 'object') continue;
    if (typeof pair.index !== 'number' || !Number.isInteger(pair.index) || pair.index < 0) continue;
    // Text shown on screen cannot prove the state of a native checkbox.
    if (selectionCriterion(pair.text)) continue;
    const parsed = parseCriterion(pair.text);
    if (parsed.needle === '') {
      notes.push(`第 ${pair.index + 1} 条判据非法（非字符串/空白/空禁词），整条跳过`);
      continue;
    }
    // Detect case transitions before folding. Strip the DSL prefix so its
    // camelCase spelling cannot disable tolerance for all negative criteria.
    const raw = typeof pair.text === 'string' ? pair.text : '';
    const identifier = /[a-z][A-Z]/.test(parsed.polarity === 'must-not-appear' ? raw.replace(/^[^:：]*[:：]/, '') : raw);
    const hit = textHits(parsed.needle, foldedCorpus, tolerance, parsed.polarity === 'must-not-appear', identifier);
    if (parsed.polarity === 'must-not-appear') {
      if (hit) {
        evidence.push({ index: pair.index, status: 'violated', polarity: 'must-not-appear' });
        notes.push(
          `否定判据「${parsed.needle.slice(0, 24)}」命中禁词 ⇒ violated（证伪）`,
        );
      } else if (corpusIncomplete) {
        notes.push(
          `否定判据「${parsed.needle.slice(0, 24)}」部分语料未命中 ⇒ 零证据（不得确认不存在）`,
        );
      } else {
        evidence.push({ index: pair.index, status: 'met', polarity: 'must-not-appear' });
        notes.push(
          `否定判据「${parsed.needle.slice(0, 24)}」语料在场且未命中 ⇒ met`,
        );
      }
    } else if (hit) {
      evidence.push({ index: pair.index, status: 'met', polarity: 'must-appear' });
      notes.push(`肯定判据「${parsed.needle.slice(0, 24)}」命中（精确∪fuzzy）⇒ met`);
    }
    // 肯定判据未命中 ⇒ 零证据（不证伪 —— 与 runtime 主路径同律）
  }
  return { evidence, degraded: corpusIncomplete, notes };
}

/**
 * 从 spec.successCriteria 铸判据对（原始下标锚定，非法条目剔除但**不平移**下标 ——
 * 与 runtime.createExecute 的判据对铸造同律）。非数组 ⇒ 空账。
 */
export function buildCriteriaPairs(
  successCriteria: unknown,
): Array<{ text: string; index: number }> {
  if (!Array.isArray(successCriteria)) return [];
  const out: Array<{ text: string; index: number }> = [];
  successCriteria.forEach((c, index) => {
    if (typeof c === 'string' && c.trim() !== '') out.push({ text: c, index });
  });
  return out;
}

// The host accepts extensionless names and multi-word field labels. Only a
// complete UI expression can override that grammar. Neither a partial quote
// nor text found on screen can convert an upload into a pixel click.
function selectionRoute(raw: unknown): 'file' | 'click' | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  const verb = /^(select|choose)\s+/i.exec(text);
  if (!verb) return null;
  const body = foldText(text.slice(verb[0].length));
  const legacy = body.includes(' ') && !/[^\x00-\x7f]/.test(body) ? 'file' : null;
  if (/[/\\]|\.\S|\b(?:upload|file|filename|attachment)\b/.test(body)) return legacy;
  if (/^["'“‘「『]/u.test(body)) {
    const [caption] = extractQuotedSpans(body);
    return caption?.range.start === 0 && caption.range.end === body.length ? 'click' : legacy;
  }
  // Uppercase SELECT/CHOOSE keeps the host's original two-field syntax,
  // including e.g. a file named "12" in an input labelled "pt".
  if (verb[1] === verb[1].toUpperCase()) return legacy;
  // Natural UI selections with an unquoted label are still clicks when the
  // remainder names a visible control surface. Keep file-oriented nouns and
  // path-like values on the host file-selection route above.
  if (/^.+ (?:in|from|on|under|within) (?:the |an? )?(?:[a-z\d -]+ )?(?:list|menu|menu item|chooser|picker|dialog|panel|page|sheet|tab|playlist|dropdown|drop-down|font chooser)(?: .+)?\.?$/i.test(body)
      || /^.+ (?:as|for) (?:the |an? )?[a-z\d '-]+(?: option|choice|style|setting|preset|item)?\.?$/i.test(body)) return 'click';
  return /^(?:[1-9]\d{0,3} (?:pt|px)|the [a-z\d-]+(?: [a-z\d-]+){0,5} (?:menu|menu item|tab|button|link|checkbox))\.?$/.test(body)
    ? 'click' : legacy;
}

/** SELECT/CHOOSE 文件判据是动作事实：只能由精确文件选择回执结算，OCR 既不能证真也不能撤回。 */
export function isFileSelectionCriterion(raw: unknown): boolean {
  return selectionRoute(raw) === 'file';
}

function normalizeHotkeyKey(key: string): string {
  if (key === 'control') return 'ctrl';
  if (key === 'command' || key === 'cmd') return 'meta';
  return key;
}

/** 识别 TYPE 动作判据；判据文本本身不是键入证据。 */
export function isTypeCriterion(raw: unknown): boolean {
  return typeof raw === 'string' && /^type\b/i.test(raw.trim());
}

/** 严格解析 `TYPE "<text>"`；空串、控制字符、双引号或超长文本返回 null。 */
export function parseTypeCriterion(raw: unknown): string | null {
  if (typeof raw !== 'string' || !isTypeCriterion(raw)) return null;
  const match = /^type\s+"([^"]*)"$/i.exec(raw.trim());
  if (!match) return null;
  const text = match[1];
  if (text.trim() === '' || text.length > 200 || /[\x00-\x1F\x7F]/.test(text)) return null;
  return text;
}

/** 精确键入判据证据：仅当判据解析出的文本与实际键入文本逐字一致时回填。 */
export function typeCriteriaEvidence(
  criteria: ReadonlyArray<{ text: unknown; index: number }>,
  text: string,
): Array<{ index: number; status: 'met' }> {
  const out: Array<{ index: number; status: 'met' }> = [];
  for (const pair of Array.isArray(criteria) ? criteria : []) {
    if (pair === null || typeof pair !== 'object' || typeof pair.index !== 'number' ||
        !Number.isInteger(pair.index) || pair.index < 0) continue;
    if (parseTypeCriterion(pair.text) === text) out.push({ index: pair.index, status: 'met' });
  }
  return out;
}

/** 识别 CLICK 动作判据；判据文本本身不是点击证据。 */
export function isClickCriterion(raw: unknown): boolean {
  return typeof raw === 'string' && (/^click\b/i.test(raw.trim()) || selectionRoute(raw) === 'click');
}

/** A state goal, distinct from the imperative to click exactly once. */
export function checkboxCriterion(raw: unknown): { name: string; checked: boolean } | null {
  if (typeof raw !== 'string' || !/^(?:checkbox\b|复选框)/i.test(raw.trim())) return null;
  const m = /^(?:checkbox\s+(on|off)\b|复选框\s*(勾选|取消勾选))\s*[:：]([\s\S]*)$/i.exec(raw.trim());
  if (!m) return { name: '', checked: false };
  return { name: nativeCriterionTarget('CLICK CONTROL:' + m[3]) ?? '',
    checked: m[1]?.toLowerCase() === 'on' || m[2] === '勾选' };
}

/** Radio choice is one-way. The label and state are always checked together. */
export function selectionCriterion(raw: unknown): { name: string; checked: boolean; role: 'radio' | 'checkbox' } | null {
  const toggle = checkboxCriterion(raw);
  if (toggle) return { ...toggle, role: 'checkbox' };
  if (typeof raw !== 'string' || !/^(?:radio\s+(?:on|off)\b|单选按钮\s*选中)/i.test(raw.trim())) return null;
  const payload = /^(?:radio\s+on|单选按钮\s*选中)\s*[:：]([\s\S]*)$/i.exec(raw.trim());
  const name = payload && nativeCriterionTarget('CLICK CONTROL:' + payload[1]);
  return { name: name ?? '', role: 'radio', checked: true };
}

export function requiredControlRole(raw: unknown): 'button' | 'tab' | 'link' | null {
  if (typeof raw !== 'string') return null;
  const role = /^click\s+control\s+(button|tab|link)\s*[:：]/i.exec(raw.trim())?.[1].toLowerCase();
  return role === 'button' || role === 'tab' || role === 'link' ? role : null;
}

export function isNativeCriterion(raw: unknown): boolean {
  return nativeCriterionTarget(raw) !== null || selectionCriterion(raw) !== null;
}

/** Reserved form. A malformed name stays on the refusal path. */
export function nativeCriterionTarget(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const prefix = /^click\s+(?:control\b(?:\s+(?:button|tab|link)\b)?|控件)/i.exec(raw.trim());
  if (!prefix) return null;
  const match = /^\s*[:：]\s*(?:"([^"]+)"|「([^」]+)」|“([^”]+)”)$/u.exec(raw.trim().slice(prefix[0].length));
  const name = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
  return name.length <= 40 && name.trim() === name &&
    !/[\p{Cc}\p{Cf}"「」“”]/u.test(name) ? name : '';
}

/** An empty string is a malformed reserved request, never a keyword fallback. */
export function iconCriterionTarget(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = raw.trim().match(/^click\s+(?:icon|图标)\s*[:：]([\s\S]*)$/i);
  return match ? match[1].trim() : null;
}

/** 识别 HOTKEY 动作判据；畸形判据仍归动作通道，绝不被 OCR 文本冒充成功。 */
export function isHotkeyCriterion(raw: unknown): boolean {
  return typeof raw === 'string' && /^hotkey\b/i.test(raw.trim());
}

/** 严格解析 `HOTKEY <chord>`；畸形、空串或超长和弦返回 null。 */
export function parseHotkeyCriterion(raw: unknown): string[] | null {
  if (typeof raw !== 'string' || !isHotkeyCriterion(raw)) return null;
  const match = /^hotkey\s+(.+)$/i.exec(raw.trim());
  if (!match) return null;
  const chord = match[1].trim();
  if (!/^[a-z0-9]+(?:\s*\+\s*[a-z0-9]+)*$/i.test(chord)) return null;
  const keys = chord.split(/\s*\+\s*/).map(key => normalizeHotkeyKey(key.toLowerCase()));
  return keys.length > 0 && keys.length <= 8 ? keys : null;
}

/** 精确快捷键判据证据：仅当判据解析出的和弦与实际派发键逐项一致时回填。 */
export function hotkeyCriteriaEvidence(
  criteria: ReadonlyArray<{ text: unknown; index: number }>,
  keys: readonly string[],
): Array<{ index: number; status: 'met' }> {
  const actual = keys.map(key => normalizeHotkeyKey(key.toLowerCase()));
  if (actual.length === 0 || actual.length > 8) return [];
  const out: Array<{ index: number; status: 'met' }> = [];
  for (const pair of Array.isArray(criteria) ? criteria : []) {
    if (pair === null || typeof pair !== 'object' || typeof pair.index !== 'number' ||
        !Number.isInteger(pair.index) || pair.index < 0) continue;
    const expected = parseHotkeyCriterion(pair.text);
    if (expected === null || expected.length !== actual.length) continue;
    if (expected.every((key, index) => key === actual[index])) out.push({ index: pair.index, status: 'met' });
  }
  return out;
}

/** 识别 SCROLL 动作判据；判据文本本身不是滚动证据。 */
export function isScrollCriterion(raw: unknown): boolean {
  return typeof raw === 'string' && /^scroll\b/i.test(raw.trim());
}

export interface ScrollCriterion {
  direction: 'up' | 'down' | 'left' | 'right';
  amount: number;
}

/** 严格解析 `SCROLL <direction> [amount]`；缺省行数 5，范围 1..1000。 */
export function parseScrollCriterion(raw: unknown): ScrollCriterion | null {
  if (typeof raw !== 'string' || !isScrollCriterion(raw)) return null;
  const match = /^scroll\s+(up|down|left|right)(?:\s+(\d+))?$/i.exec(raw.trim());
  if (!match) return null;
  const amount = match[2] === undefined ? 5 : Number(match[2]);
  if (!Number.isInteger(amount) || amount < 1 || amount > 1000) return null;
  return { direction: match[1].toLowerCase() as ScrollCriterion['direction'], amount };
}

/** 精确滚动判据证据：仅当方向与实际派发行数逐项一致时回填。 */
export function scrollCriteriaEvidence(
  criteria: ReadonlyArray<{ text: unknown; index: number }>,
  direction: unknown,
  amount: unknown,
): Array<{ index: number; status: 'met' }> {
  if (typeof direction !== 'string' || typeof amount !== 'number' || !Number.isInteger(amount)) return [];
  const out: Array<{ index: number; status: 'met' }> = [];
  for (const pair of Array.isArray(criteria) ? criteria : []) {
    if (pair === null || typeof pair !== 'object' || typeof pair.index !== 'number' ||
        !Number.isInteger(pair.index) || pair.index < 0) continue;
    const expected = parseScrollCriterion(pair.text);
    if (expected !== null && expected.direction === direction.toLowerCase() && expected.amount === amount) {
      out.push({ index: pair.index, status: 'met' });
    }
  }
  return out;
}

/**
 * Only SELECT/CHOOSE <exact filename> <label> denotes file selection.
 * A receipt for the control does not prove an upload. Preserve the case,
 * punctuation and interior spaces of the name. Fold only the UI label.
 */
export function fileSelectionCriteriaEvidence(
  criteria: ReadonlyArray<{ text: unknown; index: number }>,
  selection: { label: unknown; fileName: unknown },
): Array<{ index: number; status: 'met' }> {
  const label = foldText(selection.label);
  const fileName = typeof selection.fileName === 'string' ? selection.fileName : '';
  if (!label || !fileName || fileName.trim() !== fileName || /[^\x20-\x7E]/.test(fileName + label)) return [];
  const out: Array<{ index: number; status: 'met' }> = [];
  for (const pair of Array.isArray(criteria) ? criteria : []) {
    if (!Number.isInteger(pair?.index) || pair.index < 0 ||
        typeof pair.text !== 'string' || !isFileSelectionCriterion(pair.text)) continue;
    const rest = pair.text.trim().replace(/^(?:select|choose)\s+/i, '');
    if (rest.startsWith(fileName) && /\s/.test(rest.charAt(fileName.length)) &&
        foldText(rest.slice(fileName.length)) === label) {
      out.push({ index: pair.index, status: 'met' });
    }
  }
  return out;
}
