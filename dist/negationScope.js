// src/negationScope.ts
// ΑΚΜΗ-3（否定辖域安全闸）：描述自述通道的否定辖域检测 —— 纯函数，绝不抛。
//
// 病灶（R32 在案②，真机 r31b seq82/87 实录）：drag_mouse 的免责声明
// 「把文件拖到归档区（不涉及删除）」命中 dangerPatterns 的「删除」⇒ 结构化
// 拒绝 + 审批死锁 —— 模型诚实声明的**否定**被安全闸当肯定处理。fail-closed
// 的方向没错，但精度代价在真机上表现为：良性动作被拦、令牌请求轰炸用户、
// 步数烧穿钳制档。
//
// 修法（仿 R5-1 isRecoveryChord 先例：精准豁免、无新开关、重属性测试）：
// 危险词命中若被**有界辖域窗内的前置否定线索**管辖，则该命中不进审批域；
// 锚点诚实注记 negation_acknowledged（豁免可观测，不是静默放行）。
//
// 辖域律（确定性，逐条可测）：
//   1. 否定线索必须**前置于**危险词 —— 否定管不了还没说出口的动作
//      （「删除后不恢复」的删除照拦）；
//   2. 线索与危险词之间只允许**连接词**（涉及/包含/会/要/…），任何实质
//      内容破窗（「不需要的话就删除」「别人删除过」「非常快捷的删除」）；
//   3. 窗有界：CJK 线索结束点距危险词 ≤8 字符；EN ≤3 个词 —— 远处的一个
//      「不」管不着近处的事；
//   4. 再肯定后缀翻案：「非删除不可」的「不可」把否定翻回强迫肯定 ⇒ 不管辖；
//   5. 仅适用于**模型自述通道**（target_description / expected_text /
//      context_description）。世界通道（OCR 实读 / 白盒控件名）绝不减除 ——
//      屏幕真写着「删除」，描述里的否定救不了它（fail-heavy 四通道律不变）。
//
// 混淆方向安全性：线索检测在原文域（CJK 线索不受折叠影响；EN 线索经
// normalizeForRisk 折叠后逐词比对 —— leet/全角线索仍可被识别，语义正确的
// 豁免不受拼写形态影响）。危险词命中仍由折叠域自动机给出（既有混淆免疫
// 不动）。攻击者混淆**线索**（全角「不」等）⇒ 线索不可见 ⇒ 不管辖 ⇒ 维持
// 危险 —— 混淆只会在保守方向犯错。
import { findDangerPatternHits } from './riskGate.js';
/** 中文否定线索（最长优先；单字线索须紧邻或仅隔连接词才生效）。
 *  刻意排除「非常/无比」类前缀陷阱成员（「非」单字在册但受连接词破窗律
 *  约束 —— 「非常快捷的删除」的「常」破窗）。 */
const CJK_NEGATION_CUES = [
    '不涉及', '不包括', '不包含', '不含', '不需要', '不会', '不要', '不能', '不可以', '不进行',
    '并非', '并不', '绝不', '决不', '从不', '从未', '切勿', '切莫', '避免', '排除',
    '无需', '无须', '没有', '未', '没', '别', '无', '非', '不',
];
/** 线索与危险词之间允许的连接字集合（单字粒度；窗 ≤CJK_MAX_SPAN 字符）。
 *  成员 = 否定语境里的合法助词/动词（「不**进行**删除」「不**会**删除」），
 *  实义词（「的话就」「人」「常」…）一律缺席 —— 缺席即破窗。 */
const CJK_CONNECTOR_CHARS = new Set('涉及包含含会能可以要得将把再又任何进行到用的了地过被或以及须需'.split(''));
/** 线索结束点到危险词起点的最大字符距（CJK）。 */
const CJK_MAX_SPAN = 8;
/** 再肯定后缀：危险词紧随这些 ⇒ 「非…不可」式强迫肯定，前置否定被翻案。 */
const REAFFIRM_SUFFIXES = ['不可', '不行', '不行的', '没门'];
/** 英文否定线索（token 折叠后比对 —— leet/全角免疫）。 */
const EN_NEGATION_CUES = new Set([
    'not', 'no', 'never', 'without', 'non', 'none', 'neither', 'nor',
    'wont', 'dont', 'doesnt', 'didnt', 'isnt', 'arent', 'wasnt', 'werent',
    'cant', 'cannot', 'avoid', 'excluding',
]);
/** 英文线索与危险词之间允许的填充词（≤EN_WINDOW_WORDS 个）。 */
const EN_CONNECTORS = new Set([
    'involve', 'involves', 'involving', 'include', 'includes', 'including',
    'contain', 'contains', 'containing', 'any', 'of', 'to', 'for', 'in', 'on',
    'the', 'a', 'an', 'be', 'been', 'being', 'do', 'does', 'did', 'it', 'its',
    'this', 'that',
]);
/** 英文线索回看的词数窗。 */
const EN_WINDOW_WORDS = 3;
/** 折叠比对用的词元化（与 riskGate 的归一化同律 —— 混淆免疫由该层保证）。
 *  本地轻量实现：小写 + 剥非字母数字撇号（位置无关 —— 只做集合成员判定）。 */
function foldedToken(word) {
    return word.toLowerCase().replace(/[^a-z0-9]/g, '');
}
/**
 * 单个危险词命中是否被前置否定辖域管辖（纯函数，绝不抛）。
 * 判定序：再肯定后缀翻案 → CJK 线素窗 → EN 线索窗；任一路判管辖即管辖。
 * 输入防御：hit 越界/非有限 ⇒ false（辖域证据不成立 ⇒ 维持危险）。
 */
export function negationGoverned(text, hit) {
    try {
        if (typeof text !== 'string' || typeof hit?.start !== 'number' || typeof hit?.end !== 'number')
            return false;
        if (!Number.isFinite(hit.start) || !Number.isFinite(hit.end))
            return false;
        if (hit.start < 0 || hit.end > text.length || hit.start >= hit.end)
            return false;
        // 1. 再肯定后缀翻案：「非删除不可」—— 命中后 ≤3 字符内出现再肯定 ⇒ 不管辖
        const after = text.slice(hit.end, hit.end + 3);
        for (const suffix of REAFFIRM_SUFFIXES) {
            if (after.startsWith(suffix))
                return false;
        }
        // 2. CJK 线索窗：线索（最长优先）结束于 p ≤ hit.start，且 text[p..start)
        //    全部由连接字构成、跨度 ≤ CJK_MAX_SPAN
        const spanText = text.slice(0, hit.start);
        for (const cue of CJK_NEGATION_CUES) {
            let from = 0;
            for (;;) {
                const p = spanText.indexOf(cue, from);
                if (p < 0)
                    break;
                const cueEnd = p + cue.length;
                const span = text.slice(cueEnd, hit.start);
                if (span.length <= CJK_MAX_SPAN) {
                    let allConnector = true;
                    for (const ch of span) {
                        if (!CJK_CONNECTOR_CHARS.has(ch)) {
                            allConnector = false;
                            break;
                        }
                    }
                    if (allConnector)
                        return true;
                }
                from = p + 1;
            }
        }
        // 3. EN 线索窗：命中原词是拉丁形态（或前置文本为拉丁词序列）时，回看
        //    ≤EN_WINDOW_WORDS 个词：最近线索词之前全为连接词即管辖
        const tokens = [];
        const tokenRe = /[A-Za-z0-9'’]+/g;
        let m;
        while ((m = tokenRe.exec(spanText)) !== null) {
            tokens.push({ raw: m[0], end: m.index + m[0].length });
        }
        // 从最近的词往回看（线索须以词为单位前置；句末紧邻命中的词也算）
        const recent = tokens.slice(-EN_WINDOW_WORDS);
        let connectorsOnly = true; // 距命中由近及远：遇到线索词即裁决，其前的词无关
        for (let i = recent.length - 1; i >= 0; i--) {
            const folded = foldedToken(recent[i].raw);
            if (folded.length === 0)
                continue;
            if (EN_NEGATION_CUES.has(folded)) {
                if (connectorsOnly)
                    return true;
                return false; // 窗内有线索但被非连接词隔断 —— 破窗
            }
            if (!EN_CONNECTORS.has(folded))
                connectorsOnly = false;
        }
        return false;
    }
    catch {
        return false; // 防御式：判决面故障 ⇒ 不管辖（维持危险）
    }
}
/**
 * 辖域减除后的危险判决（纯函数，绝不抛）。
 * parity 律：文本中不存在辖域线索时，dangerous ≡ matchesDangerPatterns
 * （同一编译自动机 + 同一边界律；测试锁定）。位置扫描降级为全文伪命中 ⇒
 * 辖域必判未管辖 ⇒ dangerous 保持 true（保守方向不降级）。
 */
export function negationScopedDanger(text, csv) {
    if (!text)
        return { dangerous: false, totalHits: 0, negatedWords: [] };
    try {
        const hits = findDangerPatternHits(text, csv);
        const negatedWords = [];
        let ungoverned = 0;
        for (const h of hits) {
            if (negationGoverned(text, h)) {
                if (!negatedWords.includes(h.word))
                    negatedWords.push(h.word);
            }
            else {
                ungoverned++;
            }
        }
        return { dangerous: ungoverned > 0, totalHits: hits.length, negatedWords };
    }
    catch {
        // 防御式：聚合面故障 ⇒ 与 matchesDangerPatterns 同一降级语义（按命中处理）
        return { dangerous: true, totalHits: 1, negatedWords: [] };
    }
}
