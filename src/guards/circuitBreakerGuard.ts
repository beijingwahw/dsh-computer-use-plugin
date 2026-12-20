// src/guards/circuitBreakerGuard.ts
// 熔断守卫。pre 拦截 + post 计数的两点布控，用最小字符串协议实现跨工具聚合统计。
// 融合修复：
//   1. 模块级状态 -> 闭包状态：随插件卸载一并消亡，HMR 重载即重置（符合注册即效果模型）；
//   2. 阈值硬编码 3 -> 由 Config 注入；
//   3. 失败判定：统一走 resultContract（B-2），锚点 JSON 强类型字段 + 前缀协议回退。
// 第六轮：失败记忆自动接线 —— 每次失败即时写入 failureMemory（场景指纹随行），
//   熔断触发时再补记一条聚合症状。技能库只学「什么有效」，此处补全「什么无效」的对称面。
// ΝΩ-7（P1）：后验臂叠加 CUSUM 双侧序贯漂移臂（上行熔断 / 下行提前解除）+
//   冷静期半开探针制；熔断 pre 拦截路径退出恢复疗效账的 failure 臂（去污 ——
//   从未执行的调用不是失败尝试；GUARD_BLOCKED 标记保留 journal 回放通道）。
import type { Context } from '@deepseek-ai/cordis';
import { onToolPre, onToolPost } from './hooks';
import { failureMemory } from '../failureMemory';
import { journal } from '../journal';
import { contextManager } from '../contextManager';
import { telemetry } from '../telemetry';
import { SessionLruCache } from './sessionLru';
import { classifyResult, isFailure, isSuccess } from '../resultContract';
import { regularizedBeta } from '../betaMath';
import { limbic } from '../arousal';
import { RecoveryEfficacy, recoveryEfficacy, classifySyndromeSignature } from '../recoveryEfficacy'; // W2-5（R5）：恢复疗效账
import type { RecoveryActionId } from '../diagnosis'; // W2-5：疗效排序的动作名词空间

/** 把恢复提示附加到结果字符串：锚点 JSON 注入 recovery_hint 字段；非 JSON 则换行追加 */
function appendHint(result: string, hint: string): string {
  try {
    const obj = JSON.parse(result);
    if (obj && typeof obj === 'object') {
      obj.recovery_hint = hint;
      return JSON.stringify(obj, null, 2);
    }
  } catch { /* 前缀协议字符串，走下方追加 */ }
  return `${result}\n[${hint}]`;
}

/** 失败症状提炼：锚点 JSON 取 status/next_step 首句；前缀协议取首行
 *  W1-6：导出供 rootCauseGuard 复用（同上：单一推导源） */
export function extractSymptom(result: string): string {
  try {
    const obj = JSON.parse(result);
    if (obj?.status) {
      const step = typeof obj.next_step === 'string' ? obj.next_step.split(/[.\n]/)[0] : '';
      return `${obj.status}${step ? ': ' + step : ''}`;
    }
  } catch { /* 非锚点格式 */ }
  return result.split('\n')[0].slice(0, 120);
}

/** 动作签名：工具名 + 关键参数摘要（失败记忆的 approach 字段） */
function actionSignature(name: string, args: Record<string, any>): string {
  const keys = ['x', 'y', 'text', 'hotkey', 'direction', 'title', 'index', 'query', 'target_description'];
  const parts = keys.filter(k => args[k] !== undefined).map(k => `${k}=${String(args[k]).slice(0, 40)}`);
  return `${name}(${parts.join(', ')})`;
}

/** 写入失败记忆：query 取当前任务语境（无复杂任务则标注交互态），sceneHash 随行供场景加成
 *  W1-6（R1 鉴别试验）：可选 rootCause —— 鉴别探针的归因结论随行入库/刷新
 *  （同查询+同路径的近重复记录会更新病因字段，见 failureMemory.record）。
 *  导出供 rootCauseGuard 复用：同一套 query/approach/signature 推导，保证
 *  归因刷新命中同一条记录（两套推导 = 一次失败两条记录的污染）。
 *  W2-5（R5）：返回写入/刷新的记录 —— 调用方可回读 effective rootCause
 *  （近重复去重路径会把上一次鉴别结论带回来），喂给恢复疗效账的根因轴。 */
export function rememberFailure(
  name: string,
  args: Record<string, any>,
  symptom: string,
  rootCause?: import('../diagnosis').RootCauseId,
): import('../failureMemory').FailureRecord {
  const query = journal.currentTask() || 'interactive session (no complex task)';
  return failureMemory.record(query, actionSignature(name, args), symptom, contextManager.lastImageRecord()?.hash, rootCause);
}

// ── R 纪元（R-3 熔断层）：Beta-Bernoulli 序贯后验臂 ──
// 连续计数的盲区：交替成败型坏路线（fail-success-fail-…，真实失败率 50%+）
// 永远凑不满连续阈值 —— 旧熔断在此**永不触发**。后验臂：滚动窗内
// P(失败率 > θ | 窗口证据) ≥ 0.95 即熔断（Beta(a=f+1, b=s+1) 的上尾质量，
// 正则化不完全 Beta 函数 I_θ(a,b) —— Lentz 连分式，Numerical Recipes 形）。
// Φ 纪元立法：lgamma/I_x 三件套单源化至 betaMath.ts（前额叶预演同门数学）；
// 此处保留 re-export —— 既有消费面（epoch 测试 / 守卫内部）零迁移。

/** ln Γ 与 I_x 的公共单源（Φ 纪元：betaMath.ts） */
// 融合注：远程此处曾与 kernel/calibrator.ts 同体双份（ΝΩ-41 BC-5 知情申报）；
// 本地 Φ 单源化立法收编该重复 —— re-export 保持既有消费面零迁移。
export { regularizedBeta } from '../betaMath';

/**
 * 滚动窗熔断判决（纯函数）：窗口内 f 败 s 胜 ⇒ P(失败率 > θ) 的后验质量。
 * ≥ 0.95 且窗口 ≥ minWindow ⇒ 熔断（θ=0.5：一半以上调用在坏路线上）。
 * 进化纪元：先验参数可注入（缺省 Beta(1,1) —— 单会话/冷启动行为与旧版逐位一致）。
 */
export function posteriorTripProbability(
  failures: number, successes: number, theta = 0.5,
  priorA = 1, priorB = 1,
): number {
  const a = failures + priorA, b = successes + priorB;
  return Math.round((1 - regularizedBeta(theta, a, b)) * 10000) / 10000;
}

// ─── 进化纪元（熔断层）：经验贝叶斯层级先验 ───
//
// 固定 Beta(1,1) 的盲区：每个会话从零知识起步 —— 环境级的事实（这个桌面
// 的这条工具链今天就是不稳定：分辨率切换/焦点抢占/服务重启）在每个新会话
// 都要重新用 ≥8 次调用才能学到。层级模型把「舰队经验」蒸馏成先验：
//   ① 池化：全体会话的 (f_i, s_i) → 会话级失败率 r_i = f_i/n_i；
//   ② 矩法拟合（method of moments）：组间方差 v 与伯努利方差 p̄(1−p̄) 的
//      比值给出集中度 c = p̄(1−p̄)/v − 1（Beta-Binomial 的经典矩方程）；
//      a₀ = p̄·c，b₀ = (1−p̄)·c；
//   ③ 限幅：c ∈ [2, 12]（先验伪计数上限 12 ≈ 单会话最小判决窗 8×1.5 ——
//      舰队先验永远压不过单会话自己的证据；下限 2 防止 v≈0 时先验坍缩成
//      点质量）。样本不足（<2 个有效会话）⇒ 诚实退回 Beta(1,1)。
// 收缩语义（James–Stein 同族）：会话窗口小 ⇒ 后验被拉向舰队均值；窗口
// 满 20 ⇒ 会话自己的证据主导。故障舰队（a₀ 大）让冷会话更早熔断（正确：
// 环境就是坏的）；健康舰队（b₀ 大）让偶发 3 连败更难触发后验臂（也正确：
// 不是路线坏，是世界噪）。

/** 会话证据样本（经验贝叶斯池化的输入单元） */
export interface SessionEvidence { failures: number; successes: number }

export const BETA_PRIOR_STRENGTH = { min: 2, max: 12 } as const;

/**
 * 矩法 Beta 先验拟合（纯函数）：跨会话证据 → (a₀, b₀)。
 * 诚实边界：<2 个非空会话 / 退化数据 ⇒ (1,1)（无信息先验，旧行为）。
 */
export function fitBetaPriorMoM(
  evidence: readonly SessionEvidence[],
): { a: number; b: number; sessions: number; pooledRate: number } {
  const valid = evidence.filter(e => e.failures + e.successes > 0);
  if (valid.length < 2) return { a: 1, b: 1, sessions: valid.length, pooledRate: 0 };
  const rates = valid.map(e => e.failures / (e.failures + e.successes));
  const pBar = rates.reduce((a, b) => a + b, 0) / rates.length;
  const v = rates.reduce((s, r) => s + (r - pBar) ** 2, 0) / (rates.length - 1);
  const bern = pBar * (1 - pBar);
  if (!(bern > 1e-9) || !(v > 1e-9)) {
    // 退化：全体同率（v=0）或全败/全胜（bern=0）—— 集中度不可估，按上限收缩
    const c = BETA_PRIOR_STRENGTH.max;
    return { a: pBar * c, b: (1 - pBar) * c, sessions: valid.length, pooledRate: pBar };
  }
  const c = Math.min(BETA_PRIOR_STRENGTH.max, Math.max(BETA_PRIOR_STRENGTH.min, bern / v - 1));
  return {
    a: Math.max(0.5, pBar * c),
    b: Math.max(0.5, (1 - pBar) * c),
    sessions: valid.length,
    pooledRate: pBar,
  };
}

const BREAKER_WINDOW = 20;  // 滚动窗容量（后验臂的证据上限）
const BREAKER_MIN_WINDOW = 8; // 最小判决样本（先验不越数据）
const BREAKER_TRIP_MASS = 0.95; // 后验质量阈值（误熔断率 ≈ 5%）

// ── Ω 纪元（Ω-3）：递进冷却 ──
// 旧语义：熔断即重置计数 ⇒ 恰好拦截一次调用，下一调用立即放行 —— 模型若
// 不读提示继续蛮干，进「3 败 → 拦 1 次 → 3 败 → 拦 1 次」的方波，拦截占空
// 比仅 25%，钱照烧。递进冷却：同一会话内连续第 k 次熔断追加 2^(k-1) 轮
// 强制冷静（1→2→4，封顶 8）—— 持续蛮干的代价指数上升；任一成功即归零。
// 数学根基：重复拦截间的失败再生时间服从几何分布，固定冷却对其无记忆；
// 指数退避是该场景的方差吞噬器（与 T-4 全抖动退避同族，这里是策略层）。
// 融合注：Ω-3 的「冷却轮」由 ΝΩ-7 半开探针制承接 —— 阶梯不再折算拦截轮，
// 而是放大探针预算（probeBudget = 6 × nextCooldownRounds(k)）：蛮干路线
// 要用更多真实派发结局自证康复，递进代价与恢复证据累积两律同时成立。
const BREAKER_COOLDOWN_CAP = 8;

/** C8：只读感知工具豁免名单 —— 冷却拒绝文本自己推荐「re-plan from a fresh
 *  take_screenshot」，拦它（还烧冷却预算）自相矛盾；豁免后既不占探针位、
 *  也不进证据窗（感知成败不是坏路线恢复的证据，post 侧同名单短路）。 */
const PERCEPTION_TOOLS: ReadonlySet<string> = new Set([
  'take_screenshot', 'zoom_inspect', 'find_text', 'read_text',
]);

/** 冷却轮数（纯函数）：第 k 次连续熔断追加的强制冷静轮数 */
export function nextCooldownRounds(tripStreak: number): number {
  return Math.min(2 ** Math.max(0, tripStreak - 1), BREAKER_COOLDOWN_CAP);
}

// ── ΝΩ-7：CUSUM 双侧序贯漂移臂（叠加进复合判据 —— 既有臂只增不减）──
// 病灶：后验臂在 BREAKER_WINDOW=20 的窗内需真实失败率 ≳68%（14 败 6 胜才把
// Beta 上尾顶过 0.95）才满窗触发 —— 50-65% 的慢坏路线永不熔断。CUSUM
//（Page 1954 序贯检验）不做窗截断：逐结局累积对数似然比，漂移证据跨窗滚动
// 累加，专治「不够极端但持续在坏」的路线。全部参数冻结（纯闭式、无随机、
// 无墙钟 —— 判决只消费这些字面常量，可审计可回放）：
const CUSUM_P0 = 0.30; // 受控失败率基线（健康路线可容忍的失败水平）
const CUSUM_P1 = 0.60; // 想尽快检出的失控失败率（漂移靶）
// 伯努利 LLR 闭式增量：败 x=1 ⇒ +ln(p1/p0)=ln2；胜 x=0 ⇒ +ln((1-p1)/(1-p0))=ln(4/7)（负）
const CUSUM_W_FAILURE = Math.log(CUSUM_P1 / CUSUM_P0);            // ≈ +0.6931
const CUSUM_W_SUCCESS = Math.log((1 - CUSUM_P1) / (1 - CUSUM_P0)); // ≈ -0.5596
// 上阈 h（ARL 校准论证，Wald 型近似 e^h−1−h / |漂移|；判决只用冻结常量本身）：
//   受控漂移 E0[W] = 0.30·ln2 + 0.70·ln(4/7) ≈ −0.1838/样本 ⇒ ARL0 ≈ (e^4−5)/0.1838
//   ≈ 270 —— 270 次健康调用才一次误熔，且误熔的代价只是冷静期数个拦截位
//   （非锁死），可接受。失控漂移 E1[W] = 0.60·ln2 + 0.40·ln(4/7) ≈ +0.1920/样本
//   ⇒ ARL1 ≈ h/E1[W] ≈ 21 次调用检出；55% 慢坏路线 E[W] ≈ +0.1294 ⇒ ≈ 31 次
//   —— 恰落在后验臂的盲区段（55-65%），本臂补上。
const CUSUM_TRIP_MASS = 4; // 上行臂 S⁺ ≥ 4 ⇒ 熔断
// 下阈 |h⁻|（恢复判决的判别力论证）：康复率 0.10 下 E[W] ≈ −0.4344/样本 ⇒
// ≈ 5 个净胜结局即解除；只回到基线 p0 的未康复路线 E[W] = −0.1838 ⇒
// ARL ≈ (e²−3)/0.1838 ≈ 24 —— 真康复快解除、未康复久拖。
const CUSUM_RELEASE_MASS = 2; // 下行臂 S⁻ ≤ −2 ⇒ 提前解除冷静期
// 冷静期探针预算：半开探针的真实派发结局数达此值即无条件解除冷静期
//（「强制冷静后还给机会，而非永久锁死」的边界承诺 —— 不靠墙钟、不无限拖）。
const BREAKER_PROBE_BUDGET = 6;

// ── W2-5（R5 恢复策略疗效归因）：恢复提示的动作面 ──
// 规范动作（diagnosis.RecoveryActionId）→ 提示文本。前两条是历史递进提示的
// 逐字节原文（冷启动零回归承诺：n<5 时疗效表返回的固定梯子恰好命中它们）；
// 其余四条按 ROOT_CAUSE_LADDER / RC_HYPOTHESIS 语义撰写 —— 疗效表样本量
// 充足后，提示从固定递进改为后验均值排序的动态处方。
// 导出供 metrics/doctor 消费（处方文案单一事实源），测试锁死冷启动等价性。
export const RECOVERY_HINT_TEXT: Record<RecoveryActionId, string> = {
  'zoom-refine': "Recovery hint: call 'zoom_inspect' around the target to refine coordinates before retrying.",
  'switch-modality': 'Recovery hint: switch modality — try keyboard navigation via press_hotkey (tab/enter), '
    + "or scroll_page if the target may be off-screen. Also try recall_ui for remembered locations.",
  're-observe': "Recovery hint: re-observe before retrying — take_screenshot (or diff_view) to refresh the "
    + 'world model; the screen may have changed under you.',
  'ground-target': 'Recovery hint: ground the target first — find_text to locate the labeled control, '
    + 'or probe_interactivity to verify the point is actually clickable.',
  'wait-settle': 'Recovery hint: the world may be stalling — let it settle (wait longer) before the next '
    + 'action; avoid rapid retries that amplify tail latency.',
  'stop-ask-user': 'Recovery hint: recovery attempts are not working — STOP retrying and ask the user for help.',
};

export function registerCircuitBreakerGuard(
  ctx: Context,
  maxFailures: number,
  /** W2-5（R5）：恢复疗效账的注入缝 —— 缺省进程级单例（guards/index.ts 零改动接线）；
   *  测试注入隔离实例（离线确定性）。账本绝不抛，喂入/查询失败的成本是
   *  「这一笔没记上 / 用固定梯子」，绝不是熔断路径异常。 */
  efficacy: RecoveryEfficacy = recoveryEfficacy,
  /** ΠΑΝ-76：注入钟（缺省真钟；测试离线确定性驱动翻窗/陈旧清扫） */
  clock: () => number = Date.now,
): void {
  // Y6 会话隔离：与 repeatActionGuard 同源的真机战果 —— 熔断器挂在进程级
  // 管线上，看见所有会话的调用。旧实现的连续计数与滚动窗是共享闭包状态：
  // 会话 A 末尾的 3 连败会让会话 B 的第一个调用直接熔断（B 的模型对"A 走
  // 过弯路"一无所知）。状态按会话分键；无会话标识的旧表面退化为 '_anon'。
  interface BreakerState {
    recentFailures: number;
    // R-3：滚动窗（true=失败）—— 交替成败的证据在此累积，连续计数看不见它们
    window: boolean[];
    // Ω-3：连续熔断次数（成功归零）—— 阶梯在 trip 时刻快照放大探针预算
    tripStreak: number;
    // C1：放行登记簿 —— pre 放行时记下调用签名（有界 FIFO），post 配对销账。
    // 融合注：登记簿从「唯一事实源」降级为「配对销账」—— ΝΩ-7 半开探针不经
    // pre 尾登记（探针位直接 next()），post-only 测试驱动也要求计数；伪证
    // 防线改由拦截标记嗅探承担（见 post 面证据门）。
    allowedPending: string[];
    // ΝΩ-7：CUSUM 双侧统计 —— 同一 LLR 增量 W 的镜像累积（Page 双侧标准形）：
    //   S⁺ = max(0, S⁺ + W) 上行臂（漂向更坏，越上阈 ⇒ 熔断）
    //   S⁻ = min(0, S⁻ + W) 下行臂（漂向康复，越下阈 ⇒ 提前解除冷静期）
    cusumUp: number;
    cusumDown: number;
    // ΝΩ-7：冷静期（半开探针制）。旧「一拦即全复位」下，熔断后第一个重试
    // 直接过闸 —— 恢复证据无从累积，下行臂没有可解除的对象。现熔断后进入
    // 冷静期：拦截位与半开探针位交替。探针是真实派发，其结局喂双侧 CUSUM。
    paused: boolean; // 冷静期在场
    probeSkip: boolean; // true = 下一个调用占拦截位；false = 占半开探针位（放行）
    probeOutcomes: number; // 冷静期内已发生的真实派发结局数（探针预算计数）
    // Ω-3 × ΝΩ-7 融合：探针预算 = BREAKER_PROBE_BUDGET × nextCooldownRounds(k)，
    // trip 时刻快照 —— 递进蛮干要用更多真实派发结局自证康复
    probeBudget: number;
  }
  const MAX_TRACKED_SESSIONS = 16;
  const MAX_PENDING_ALLOWED = 16; // 放行登记容量（真实管线 pre→post 间距极短，16 深度远超所需）
  // ΠΑΝ-76（C2-1 F10）：会话 LRU 换用分保护区统一件 —— 旧 Map 插入序淘汰可被
  // 会话洪泛静默逐出：攻者批量新建会话即可冲掉目标会话的熔断冷静期（paused）
  // 与失败证据（熔断被绕过）。新件三律：安全态键（冷静期在场/失败证据在册/
  // CUSUM 漂移在途）不参与普通逐出；全局上界 16；每窗新键接纳上限 8，超限新
  // 键降级为「无历史」临时态（不驱逐任何旧键——可用性优先，只是不计账）。
  const bySession = new SessionLruCache<BreakerState>({
    capacity: MAX_TRACKED_SESSIONS,
    // 融合注：isProtected 追加 tripStreak > 0 —— Ω-3 递进阶梯同为安全态，
    // 会话洪泛不得静默逐出连续熔断的阶梯记忆
    isProtected: s => s.paused || s.recentFailures > 0 || s.window.length > 0 || s.cusumUp > 0 || s.probeOutcomes > 0 || s.tripStreak > 0,
    maxNewKeysPerWindow: 8,
    windowMs: 60_000,
    protectedIdleMs: 30 * 60_000,
    now: clock,
    onNewKeyLimited: () => { try { telemetry.note('circuit-breaker:new-session-limited', false); } catch { /* 记账面故障：吞 */ } },
  });
  const stateFor = (sessionId: string | undefined): BreakerState =>
    bySession.admit(sessionId ?? '_anon', () => ({
      recentFailures: 0, window: [], tripStreak: 0, allowedPending: [],
      cusumUp: 0, cusumDown: 0, paused: false, probeSkip: false, probeOutcomes: 0,
      probeBudget: BREAKER_PROBE_BUDGET,
    })).value;
  // C1：调用签名（name + 参数序列化）—— pre/post 各自收到独立的事件载荷，
  // 无稳定调用 id 可用，内容签名是唯一可配对的稳定身份
  const callSig = (name: string, args: Record<string, any>): string =>
    `${name}:${JSON.stringify(args ?? {})}`;
  const rememberAllowed = (st: BreakerState, sig: string): void => {
    st.allowedPending.push(sig);
    if (st.allowedPending.length > MAX_PENDING_ALLOWED) st.allowedPending.shift();
  };
  const consumeAllowed = (st: BreakerState, sig: string): boolean => {
    const idx = st.allowedPending.indexOf(sig);
    if (idx < 0) return false;
    st.allowedPending.splice(idx, 1);
    return true;
  };

  // 1. 执行前：三臂复合判决（连续 / 后验 / ΝΩ-7 CUSUM 上行）任一越线 -> 熔断。
  //    ΝΩ-7：熔断不再是「一拦即全复位」—— 进入冷静期（半开探针制）：本位拦截后，
  //    拦截位与半开探针位交替。探针是真实派发（其结局走 post 面喂双侧 CUSUM）：
  //    S⁻ 越下阈 ⇒ 提前解除；探针预算耗尽 ⇒ 兜底解除。半开放行保证冷静期永不
  //    演化为永久锁死（既有「强制冷静后还给机会」语义的保持）。
  //    C8：只读感知工具豁免 —— 冷静期内不拦、不占探针位、不进证据窗。
  onToolPre(ctx, async (toolCall, next) => {
    const st = stateFor(toolCall.sessionId);
    if (st.paused && !PERCEPTION_TOOLS.has(toolCall.name)) {
      if (st.probeSkip) {
        st.probeSkip = false; // 本拦截位让位后，下一位轮到半开探针
        // U 纪元（U-3）：守卫裁决入链 —— 冷静期拦截同样是可被 MMR 证明的历史事实
        void journal.appendMarker({ kind: 'GUARD_BLOCKED', guard: 'circuit-breaker', reason: 'cooldown' }).catch(() => { /* 存证旁路 */ });
        return '[Guard Blocked]: Circuit Breaker cooldown (forced pause continues). ' +
          'The next call will be admitted as a recovery probe — re-observe and change the strategy instead of blind retries.';
      }
      st.probeSkip = true; // 探针位放行（真实派发）；其后一位回到拦截位（若冷静期仍未解除）
      return next();
    }
    // R-3 后验臂：交替成败型坏路线（连续计数永不满足）的熔断判决。
    // 进化纪元：Beta(1,1) → 舰队经验先验（矩法拟合全体会话窗口；单会话/
    // 冷启动时 fitBetaPriorMoM 诚实退回 (1,1) —— 与旧判决逐位一致）。
    const f = st.window.filter(Boolean).length;
    const suc = st.window.length - f;
    let tripMass = 0;
    if (st.window.length >= BREAKER_MIN_WINDOW) {
      const prior = fitBetaPriorMoM(bySession.entries().map(([, s]) => ({
        failures: s.window.filter(Boolean).length,
        successes: s.window.length - s.window.filter(Boolean).length,
      })));
      tripMass = posteriorTripProbability(f, suc, 0.5, prior.a, prior.b);
    }
    const posteriorTrip = tripMass >= BREAKER_TRIP_MASS;
    // ΝΩ-7 上行臂：慢漂移（55-65% 失败率，后验臂满窗也不够线）的序贯检出。
    // 复合判据 = 任一臂越线 ⇒ 熔断（既有保护只增不减）。
    const cusumTrip = st.cusumUp >= CUSUM_TRIP_MASS;
    if (st.recentFailures >= maxFailures || posteriorTrip || cusumTrip) {
      const why = cusumTrip
        ? `CUSUM arm: S+ = ${st.cusumUp.toFixed(3)} >= ${CUSUM_TRIP_MASS} (sequential drift from p0=${CUSUM_P0} toward p1=${CUSUM_P1} failure rate)`
        : posteriorTrip
          ? `posterior arm: P(failure rate > 50% | last ${st.window.length} calls) = ${tripMass} ≥ 0.95 (flaky-broken route)`
          : `${maxFailures} consecutive failures`;
      // 聚合症状补记一条：按真实触发臂归因（match_skill 检索时作为强负向信号）
      const tripSymptom = `circuit-breaker: ${why} triggered a forced pause`;
      rememberFailure(toolCall.name, toolCall.args, tripSymptom);
      // ΝΩ-7 疗效账去污：拦截路径不再向恢复疗效账 ingest failure。论证：
      //   1) 被拦截的调用从未执行 —— 计为「失败尝试」会把疗效账的回合划定污染成
      //      拦截风暴：无回合在场时开幽灵回合（其后的常态成功被误记为一次恢复）；
      //      有回合在场时把被拦截的恢复动作（如 zoom_inspect）记成失败观察，
      //      教坏处方排序（恢复建议恰恰会引来更多被拦截的恢复动作 —— 正反馈污染）。
      //   2) recoveryEfficacy 的事件词汇表只有 failure/success/unknown：喂
      //      'blocked' 会被防御归一降级为 unknown —— 仍消耗回合窗位、可记名工具
      //      仍计失败观察，去污不彻底。故最小且干净的改法 = 拦截路径跳过失败臂，
      //      疗效账只记真实派发的结局（post 面）。
      //   3) 证据不丢：GUARD_BLOCKED 标记仍逐次入链 —— journal 回放通道
      //      （recoveryEventsFromJournal）把标记映射回 failure 事件，离线回放
      //      仍可从熔断事件起算回合；去掉的只是活账上的双计。
      // U 纪元（U-3）：守卫裁决入链 —— 拦截即防篡改存证（proof 器官闭环到守卫层：
      // 每次拦截都是可被 MMR 证明的历史事实，事后不可抵赖）
      void journal.appendMarker({ kind: 'GUARD_BLOCKED', guard: 'circuit-breaker', reason: cusumTrip ? 'cusum' : posteriorTrip ? 'posterior' : 'consecutive' }).catch(() => { /* 存证旁路 */ });
      // Φ-2（边缘系统）：守卫拦截喂醒 —— 决策面刹车与全局唤醒同源触发
      limbic.stimulate('guard-blocked');
      // 熔断即冷静：全部证据清零后转入冷静期（既有复位语义保持 + 可解除的在场态）
      st.recentFailures = 0;
      st.window.length = 0;
      st.cusumUp = 0; // 信号即重置（CUSUM 律）：漂移已上报，从零再积累
      st.cusumDown = 0; // 解除证据只认熔断后的新派发（熔断前的旧胜局不作数）
      // Ω-3 × ΝΩ-7 融合：递进阶梯在 trip 时刻快照进探针预算 —— 连续第 k 次
      // 熔断，康复自证所需的真实派发结局数 ×nextCooldownRounds(k)（封顶 8 倍）
      st.tripStreak += 1;
      st.probeBudget = BREAKER_PROBE_BUDGET * nextCooldownRounds(st.tripStreak);
      st.paused = true;
      st.probeSkip = false; // 熔断本位已拦截；下一个调用轮到半开探针位
      st.probeOutcomes = 0;
      return `[Guard Blocked]: Circuit Breaker triggered (${why})! ` +
        `Please STOP and re-evaluate the overall strategy or ask the user for help.` +
        (st.tripStreak > 1 ? ` (trip #${st.tripStreak}: probe budget extended to ${st.probeBudget}.)` : '');
    }
    // C1：放行登记 —— 感知工具除外（C8 豁免，其成败不进证据窗）
    if (!PERCEPTION_TOOLS.has(toolCall.name)) {
      rememberAllowed(st, callSig(toolCall.name, toolCall.args));
    }
    return next();
  });

  // 2. 执行后：经统一契约解析器判定成败（B-2：不再依赖序列化格式巧合）；
  //    第 1/2 次失败注入递进式恢复提示（waterfall 允许改写透传值）
  onToolPost(ctx, async (toolCall, result, next) => {
    if (typeof result === 'string') {
      const st = stateFor(toolCall.sessionId);
      // C1 证据门（融合：嗅探 fail-closed + 登记配对销账）：
      //   · 感知豁免（C8）与拦截标记嗅探 ⇒ 跳过 —— 其他守卫拦截的调用以
      //     Error: [Guard Blocked] 面貌重放进 post，嗅探兜底拒绝采信伪证；
      //   · 放行登记对得上号 ⇒ 销账；对不上（半开探针直放 / post-only 驱动）
      //     不再一票否决 —— ΝΩ-7 探针不经 pre 尾登记，远程疗效账测试要求计数。
      if (
        PERCEPTION_TOOLS.has(toolCall.name) ||
        /^\s*Error: \[Guard Blocked\]/.test(result)
      ) {
        return next(result);
      }
      consumeAllowed(st, callSig(toolCall.name, toolCall.args));
      const c = classifyResult(result);

      st.window.push(isFailure(c));
      if (st.window.length > BREAKER_WINDOW) st.window.shift();
      // ΝΩ-7：改写值先记账后透传（单一出口）—— 保证下面的冷静期解除判定
      // 对「带恢复提示的失败」也照常执行（提示路径不再提前 return 跳过它）。
      let rewritten: string | null = null;
      if (isFailure(c)) {
        // ΝΩ-7：CUSUM 只吃可判定结局（unknown 弃权 —— 与疗效账的诚实弃权同律）
        st.cusumUp = Math.max(0, st.cusumUp + CUSUM_W_FAILURE);
        st.cusumDown = Math.min(0, st.cusumDown + CUSUM_W_FAILURE);
        st.recentFailures++;
        // 失败即时入记忆：下一次 match_skill 即可召回「这条路走不通」
        const symptom = extractSymptom(result);
        const record = rememberFailure(toolCall.name, toolCall.args, symptom);
        // W2-5（R5）：失败事件喂疗效账（回合划定从失败事件起算；症候签名 ×
        // 回读病因 —— 近重复去重可能带回上一次鉴别结论，垃圾值由账本收口）
        efficacy.ingest({
          kind: 'failure', tool: toolCall.name, symptom,
          ...(record?.rootCause !== undefined ? { rootCause: record.rootCause } : {}),
        });
        // 递进式恢复策略：第一次失败教「放大精定位」，第二次教「换模态」
        // W2-5（R5）：提示选择消费疗效表排序 —— n<5 冷启动 = 固定递进梯子
        // （与历史行为逐字节等价）；n≥5 = 后验均值降序的动态处方
        if (st.recentFailures === 1 || st.recentFailures === 2) {
          const order = efficacy.prescriptionOrder(
            classifySyndromeSignature(symptom, toolCall.name),
            record?.rootCause,
          );
          const action = order[Math.min(st.recentFailures, order.length) - 1];
          rewritten = appendHint(result, RECOVERY_HINT_TEXT[action]);
        }
      } else if (isSuccess(c)) {
        // ΝΩ-7：胜局把 S⁺ 压回零界、把 S⁻ 推向下阈（同一增量的双侧语义）
        st.cusumUp = Math.max(0, st.cusumUp + CUSUM_W_SUCCESS);
        st.cusumDown = Math.min(0, st.cusumDown + CUSUM_W_SUCCESS);
        st.recentFailures = 0; // 成功即重置
        st.tripStreak = 0;     // Ω-3：成功证明路线复活 —— 冷却阶梯归零
        efficacy.ingest({ kind: 'success', tool: toolCall.name }); // W2-5：恢复回合的闭合事件
      } else {
        // W2-5：不可判定结果仍消耗恢复回合窗口（是一次真实尝试），但不产生疗效观察
        efficacy.ingest({ kind: 'unknown', tool: toolCall.name });
      }
      // ΝΩ-7：冷静期解除判定 —— 只由真实派发结局驱动（拦截不产结局，故解除
      // 证据天然去污）。预算计数对可判定与不可判定结局一视同仁（都是真实派发，
      // 都占了探针位）；S⁻ 提前解除只认累积胜局证据（unknown 无证据含量）。
      if (st.paused) {
        st.probeOutcomes++;
        // Ω-3 融合：预算读 trip 时刻的快照（首熔 = 6；递进熔断 ×2^(k-1) 封顶 8 倍）
        if (st.cusumDown <= -CUSUM_RELEASE_MASS || st.probeOutcomes >= st.probeBudget) {
          st.paused = false; // S⁻ 越下阈提前解除 / 探针预算耗尽兜底解除
          st.probeSkip = false;
          st.probeOutcomes = 0;
        }
      }
      if (rewritten !== null) return next(rewritten);
    }
    return next(result); // 必须把 result 透传给下一个
  });
}
