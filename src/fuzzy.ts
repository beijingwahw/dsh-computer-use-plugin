// src/fuzzy.ts
// R 纪元（模糊层）：近似子串搜索 —— OCR 世界的容错匹配器官。
//
// 理论根基：子串编辑距离 = min over j 的 D(m, j)（模式全长 vs 以 j 结尾的
// 任意子串），经典 Wagner–Fischer DP 的行进形态，O(mn) 时间 / O(m) 空间。
// 已知更快的 Myers 1999 位向量法是 O(⌈m/w⌉·n) —— 本器官**有意选经典 DP**：
// ① 实用域（OCR 词/短语 m ≤ 64、行文本 n ≤ 数百）下 mn ≤ 10⁵，两位字运算
//    与 DP 的常数差在此域不可感；② DP 逐格可审计（每一分判据都能画表回放），
//    位并行的差分编码是审计黑盒 —— 本仓「证据先于修辞」律优先。
// 若未来 m 进入千字符域（文档级模糊对齐），再立 Myers 器官（推导已备案）。
//
// 为什么这个器官存在：OCR 把 'l' 读成 '1'、'O' 读成 '0'、吞空格 ——
// expected_text 的**逐字节 includes 对照**在真机上必然漏判（"找到了但判
// 没找到"）。容错 ≤ ⌈m/6⌉ 的近似匹配把 OCR 噪声从判据中滤掉。
// 纯函数、零依赖、确定性。

/**
 * 近似子串搜索：模式 pattern 在 text 中的最小编辑距离（Levenshtein：
 * 插入/删除/替换）与命中终点。空模式返回 null（语义交调用方）。
 */
export function approximateSubstring(
  pattern: string,
  text: string,
): { distance: number; endAt: number } | null {
  const m = pattern.length;
  const n = text.length;
  if (m === 0) return null;
  let prev = Array.from({ length: m + 1 }, (_, i) => i);
  let best = { distance: m, endAt: -1 };
  for (let j = 1; j <= n; j++) {
    const cur = new Array<number>(m + 1);
    cur[0] = 0; // 子串语义：任意起点免费起跑（与全序列编辑距离的分野）
    for (let i = 1; i <= m; i++) {
      const cost = pattern[i - 1] === text[j - 1] ? 0 : 1;
      cur[i] = Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + cost);
    }
    if (cur[m] < best.distance) best = { distance: cur[m], endAt: j - 1 };
    prev = cur;
  }
  return best;
}

/** 容错命中判决：编辑距离 ≤ ⌈m/6⌉（OCR 每六字符容一错的经验律；可显式覆写） */
export function fuzzyIncludes(pattern: string, text: string, tolerance?: number): boolean {
  if (pattern.length === 0) return true;
  const hit = approximateSubstring(pattern, text);
  if (!hit) return true;
  const k = tolerance ?? Math.ceil(pattern.length / 6);
  return hit.distance <= k;
}

// ─── 进化纪元（语义层）：OCR 混淆加权对齐 ───
//
// 平坦容差的盲区：⌈m/6⌉ 对**错误种类**不敏感 —— 'l'→'1'（传感器结构噪声）
// 与 'x'→'l'（根本不是那个词）同价。短模式（m≤2，容差 1）下任何单字符
// 误配都放行："确定" 能命中 "确宝"。混淆加权把噪声模型结构化：
//   · OCR 混淆对（0/O、1/l/I、5/S、8/B、rn/m、ﬁ/fi…）替换代价 0.25 ——
//     同一感光错误族的证据，近乎免费；
//   · 一般替换代价 1.0 —— 真正的语义偏离，全价；
//   · 预算随长度亚线性放宽，但**全价错误的额度收紧一半**（每 6 字符 0.75
//     个全价位 + 0.25 起步金）—— 精度换来的空间反哺召回（混淆族免费）。
// 预算函数：m ≤ 3 ⇒ 0.5（两只混淆免费，一只全价拒绝）；否则
//   0.25 + 0.75·⌈m/6⌉。与旧容差的可证关系：混淆命中恒更宽（0.25 ≪ 1），
// 随机误配恒更严（m=2 旧放 1 全价 / 新拒；m=12 旧放 2 / 新放 1+3 混淆）。
// NFKC 归一（全角/连字/上标）先行 —— 两侧对称，'Ｓend' 与 'send' 零代价。

/** OCR 混淆族：同族单字符互替代价 0.25（传感器错误族；跨族全价 1.0）
 *  M1 战役（感-3②）：CJK 形近族入册 —— 旧表 12 族纯拉丁，而默认场景恰是
 *  中文 UI（己/已、末/未 在 RapidOCR 小字号下互混是真机实况）。策展原则：
 *  只收「笔画级形近」的高频单字对（值即边界 —— 新增一行零风险，纯数据）；
 *  语义近形（如 拆/析）不收 —— 混淆族是传感器噪声模型，不是语义模型。 */
const OCR_CONFUSION_GROUPS: readonly string[][] = [
  ['0', 'o', 'O', 'Q', 'D', '〇'],
  ['1', 'l', 'I', '|', '!', '一'],
  ['5', 'S', 's'],
  ['8', 'B'],
  ['2', 'Z', 'z'],
  ['6', 'b'],
  ['9', 'g', 'q'],
  ['C', 'G', 'c'],
  ['U', 'V', 'v', 'u'],
  ['H', 'N'],
  ['K', 'X', 'x'],
  ['T', 'F', 'f', 't'],
  // ── CJK 形近族（感-3② 策展：OCR 高频互混的笔画级近形组）──
  ['己', '已', '巳'],
  ['末', '未'],
  ['日', '曰'],
  ['土', '士'],
  ['干', '千', '于'],
  ['人', '入', '八'],
  ['儿', '几'],
  ['午', '牛'],
  ['大', '太', '天', '夫'],
  ['田', '由', '甲', '申'],
  ['石', '右'],
  ['力', '刀'],
  ['问', '向', '同'],
  ['盲', '肓'],
  ['崇', '祟'],
];

/** 双字符混淆族：{rn→m} 型 —— 键是双字符侧，值是单字符侧（对称，代价 0.5） */
export const OCR_BIGRAM_CONFUSIONS: ReadonlyArray<readonly [string, string]> = [
  ['rn', 'm'], ['cl', 'd'], ['vv', 'w'], ['nn', 'm'], ['ck', 'k'],
];

/** OCR 域归一：NFKC（全角/连字）+ 小写 + 空白折叠（两侧对称，幂等） */
export function ocrNormalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

const groupOf = new Map<string, number>();
OCR_CONFUSION_GROUPS.forEach((g, i) => g.forEach(ch => groupOf.set(ch, i)));
const bigramToSingle = new Map<string, string>(OCR_BIGRAM_CONFUSIONS.map(([bi, s]) => [bi, s]));
const singleToBigram = new Map<string, string[]>([]);
for (const [bi, s] of OCR_BIGRAM_CONFUSIONS) {
  const list = singleToBigram.get(s) ?? [];
  list.push(bi);
  singleToBigram.set(s, list);
}

/** 单字符替换代价：相同 0 / 同混淆族 0.25 / 跨族 1.0（精确二进制浮点） */
export function confusionSubCost(a: string, b: string): number {
  if (a === b) return 0;
  const ga = groupOf.get(a), gb = groupOf.get(b);
  if (ga !== undefined && ga === gb) return 0.25;
  return 1;
}

/**
 * 混淆加权近似子串搜索：模式在文本中的最小**代价**对齐与命中终点。
 * DP 形态与 approximateSubstring 同构（可审计行进），追加两条双字符边：
 *   p[i-2..i) ↔ t[j-1]（rn→m）与 p[i-1] ↔ t[j-2..j)（m→rn），代价 0.5。
 * 空模式返回 null（语义交调用方）。代价域 {0, 0.25, 0.5, 1} —— 二进制精确。
 */
export function approximateSubstringWeighted(
  pattern: string,
  text: string,
): { cost: number; endAt: number } | null {
  const p = ocrNormalize(pattern);
  const t = ocrNormalize(text);
  const m = p.length, n = t.length;
  if (m === 0) return null;
  let prev2 = new Array<number>(m + 1).fill(Infinity); // 行 j-2（双字符文本边的起点）
  let prev = Array.from({ length: m + 1 }, (_, i) => i); // 行 j-1（首行 = 空文本前缀）
  let best = { cost: m, endAt: -1 };
  for (let j = 1; j <= n; j++) {
    const cur = new Array<number>(m + 1);
    cur[0] = 0; // 子串语义：任意起点免费起跑
    for (let i = 1; i <= m; i++) {
      let v = Math.min(
        prev[i - 1] + confusionSubCost(p[i - 1], t[j - 1]),
        prev[i] + 1,        // 模式侧删（文本缺该字符）
        cur[i - 1] + 1,     // 模式侧插（文本多出字符）
      );
      if (i >= 2) {
        // 双字符模式侧 ↔ 单字符文本侧（rn → m）：起点 (i-2, j-1)
        const bi = bigramToSingle.get(p.slice(i - 2, i));
        if (bi === t[j - 1]) v = Math.min(v, prev[i - 2] + 0.5);
      }
      // 单字符模式侧 ↔ 双字符文本侧（m → rn）：起点 (i-1, j-2)
      const biText = singleToBigram.get(p[i - 1]);
      if (biText && j >= 2 && biText.includes(t.slice(j - 2, j))) {
        v = Math.min(v, prev2[i - 1] + 0.5);
      }
      cur[i] = v;
    }
    if (cur[m] < best.cost) best = { cost: cur[m], endAt: j - 1 };
    prev2 = prev;
    prev = cur;
  }
  return best;
}

/** 混淆容错预算：m ≤ 3 ⇒ 0.5；否则 0.25 + 0.75·⌈m/6⌉（亚线性放宽） */
export function ocrCostBudget(patternLength: number): number {
  return patternLength <= 3 ? 0.5 : 0.25 + 0.75 * Math.ceil(patternLength / 6);
}

/** 混淆加权命中判决（语义核对主通道；预算可显式覆写） */
export function ocrFuzzyIncludes(pattern: string, text: string, budget?: number): boolean {
  if (pattern.length === 0) return true;
  const hit = approximateSubstringWeighted(pattern, text);
  if (!hit) return true;
  return hit.cost <= (budget ?? ocrCostBudget(ocrNormalize(pattern).length));
}
