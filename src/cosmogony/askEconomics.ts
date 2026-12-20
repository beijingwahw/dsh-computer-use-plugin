// src/cosmogony/askEconomics.ts
// ΠΑΛΙΓΓΕΝΕΣΙΑ-6（问询经济学）：价值-信息决策 —— 「何时打扰人」的经济学。
//
// 病灶：uncertainty 门 / 审批流的打扰阈值是拍的常数——过度问询把人磨成
// 「自动点允许」（ approvals 疲劳），漏问放高危径行。修法（决策论）：
//   · 四动作期望成本（同一货币单位，消费方定标）：
//       proceed = pError × harmCost
//       verify  = verifyCost + (1 − verifyPower) × pError × harmCost
//                 （廉复核以检出力 verifyPower 消减残余风险，但自身有成本）
//       ask     = askCost（人工中断成本 —— 现值付清，残余不确定性归零后由人裁）
//       abort   = abortCost（弃权成本 —— 与不确定性无关的确定损失）
//   · argmin 取最小；破平按**干预升序** proceed < verify < ask < abort
//     （能不打扰就不打扰 —— 干预最小化是破平法，不是次优化目标）。
//   · 噪声带立法（DEFAULT_NOISE_EPS=0.05）：ask/abort 的**资格律** —— 须净胜
//     风险容忍动作（proceed/verify）在 **pError−ε 保守评估**下的成本（噪声只
//     影响 pError 项：资格用其下界 ⇒ 决策对校准噪声稳健；低价区
//     (pError+ε)·harm < askCost ⇒ 问询结构性无资格 —— 绝不问）。ask 与
//     abort 之间纯 argmin（两者皆「安全动作」，互比无需噪声带）。
//   · 单调律（执法册 kg6 d）：harm 扫升 ⇒ 干预等级只升不降。
//
// 诚实铁律：入参域外（pError∉[0,1]、成本非正有限、verifyPower∉[0,1)…
// ask/abort 成本须 >0 —— 零成本问询=无限问询）⇒ null（消费方回退旧路径，
// 零回归律）；纯函数无钟无随机；永不抛。消费方（L6 宪法 / L10 审批）自定
// 成本单位与 harm 道定价，本器官只裁数学。

/** 校准噪声带 ε（立法值）：pError 的测量噪声以 ε·harmCost 计入问询/中止的
 *  净胜 margin —— 防噪声抖动下的反复打扰与漏报 */
export const DEFAULT_NOISE_EPS = 0.05;

/** 决策动作（干预升序 —— 破平法） */
export type AskAction = 'proceed' | 'verify' | 'ask' | 'abort';

/** 决策入参（同一货币单位的成本族 —— 消费方定标） */
export interface AskInput {
  /** 校准误概率（如 1 − hierSelfModel 置信）∈ [0,1] */
  pError: number;
  /** 失败/伤害的代价（货币单位）> 0 */
  harmCost: number;
  /** 廉复核成本（再截屏/zoom/read_text 级）≥ 0 */
  verifyCost: number;
  /** 问人成本（中断/等待）> 0 */
  askCost: number;
  /** 中止成本（弃权损失）> 0 */
  abortCost: number;
  /** 廉复核的检出力（查出问题的概率）∈ [0,1)（=1 ⇒ 免费全知，域外） */
  verifyPower: number;
  /** 噪声带 ε（缺省 DEFAULT_NOISE_EPS）∈ [0, 0.2] */
  noiseEps?: number;
}

/** 决策报告：动作 + 全成本明细（审计面 —— 决策可解释） */
export interface AskDecision {
  action: AskAction;
  /** 所选动作的期望成本 */
  expectedCost: number;
  /** 各动作期望成本明细 */
  costs: Record<AskAction, number>;
  /** ask/abort 的净胜 margin（ε·harmCost —— 噪声带立法的实数） */
  margin: number;
  source: 'ask-economics';
}

/**
 * 问询经济学决策（纯函数，确定性，永不抛；域外 ⇒ null）。
 * 律：argmin + 干预升序破平 + ask/abort 须以噪声带 margin 净胜。
 */
export function decideAsk(input: unknown): AskDecision | null {
  try {
    if (!input || typeof input !== 'object') return null;
    const x = input as Partial<AskInput>;
    const pError = x.pError, harm = x.harmCost, vCost = x.verifyCost,
      aCost = x.askCost, bCost = x.abortCost, power = x.verifyPower;
    const eps = x.noiseEps ?? DEFAULT_NOISE_EPS;
    // 域法：pError [0,1]；harm>0；vCost≥0；ask/abort>0（零成本问询=无限问询）；
    // power [0,1)（=1 ⇒ 免费全知，不在本器官辖域）；eps [0,0.2]
    for (const v of [pError, harm, vCost, aCost, bCost, power, eps] as Array<unknown>) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    }
    if (pError! < 0 || pError! > 1) return null;
    if (!(harm! > 0) || !(aCost! > 0) || !(bCost! > 0) || vCost! < 0) return null;
    if (power! < 0 || power! >= 1) return null;
    if (eps! < 0 || eps! > 0.2) return null;

    const eProceed = pError! * harm!;
    const eVerify = vCost! + (1 - power!) * eProceed;
    const margin = eps! * harm!;
    const costs: Record<AskAction, number> = {
      proceed: eProceed,
      verify: eVerify,
      ask: aCost!,
      abort: bCost!,
    };
    // 资格律（噪声带）：ask/abort 须净胜风险容忍动作在 pError−ε 下的保守评估
    //（噪声只作用在 pError 项 —— 安全动作的资格对校准噪声稳健）
    const robustP = Math.max(0, pError! - eps!);
    const robustProceed = robustP * harm!;
    const robustVerify = vCost! + (1 - power!) * robustProceed;
    const riskTolerantFloor = Math.min(robustProceed, robustVerify);
    // 干预升序（破平法：同成本取干预小者）
    const order: AskAction[] = ['proceed', 'verify', 'ask', 'abort'];
    let best: AskAction = 'proceed';
    let bestCost = costs.proceed;
    for (const act of order) {
      if ((act === 'ask' || act === 'abort') && costs[act] > riskTolerantFloor) {
        continue; // 无资格：噪声带下净不胜风险容忍动作 ⇒ 安全动作让位
      }
      const c = costs[act];
      if (c < bestCost - 1e-12 || (Math.abs(c - bestCost) <= 1e-12 && order.indexOf(act) < order.indexOf(best))) {
        best = act;
        bestCost = c;
      }
    }
    return {
      action: best,
      expectedCost: costs[best],
      costs,
      margin,
      source: 'ask-economics',
    };
  } catch {
    return null; // 决策绝不抛（运行层铁律）
  }
}
