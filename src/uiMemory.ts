// src/uiMemory.ts
// 突破二：场景式 UI 记忆（Episodic Landmark Memory）。
// 滑动窗口只记得「最近几张图」；本模块让 Agent 拥有跨任务的位置记忆：
// 「上次在 VS Code 里，设置按钮在 (0.93, 0.04)」—— 成功点击过的目标被记为
// landmark，之后用自然语言召回，直接获得高置信坐标先验（仍需截图验证）。
// 检索打分 = 文本重合度 + 成功次数加成 + 时间衰减 + 场景指纹匹配加成，全部本地零成本。
import { similarity, hexToBits } from './perceptualHash';
import { registerAutonomic } from './autonomic';
import {
  digestMemoryProvenanceContent,
  isMemoryProvenanceBinding,
  resetMemoryProvenance,
  type MemoryProvenanceBinding,
} from './memoryProvenance';

/** Y-8：地标放射性半衰期（小时）—— 一周（测试的事实源） */
export const LANDMARK_HALF_LIFE_H = 168;

export interface Landmark {
  id: number;
  description: string;            // 模型对目标的自然语言描述
  appHint?: string;               // 可选的应用/上下文线索
  sceneHash?: string;             // 记忆形成时的整屏指纹：场景匹配加成的事实源
  regionHash?: string;            // 目标邻域外观指纹：点击前核实「目标还在原位」的事实源
  /** 指纹生产端必须随证据保留：PIL 与 sharp 的灰度/重采样核不等价。 */
  regionHashOrigin?: 'node' | 'python';
  regionRadius?: number;          // 生成 regionHash 时的屏幕归一化半径，保证预验同尺
  /** surface 在场时 normalized 为该 surface 的局部坐标；缺席时保留旧全屏坐标语义。 */
  surface?: string;
  /** 主机显示器索引快照（android surface 可缺席）；用于审计与召回披露。 */
  display?: number;
  normalized: { x: number; y: number };
  successCount: number;           // 该位置被验证成功的次数
  /** 进化纪元：验证失败的次数（成败双证 Beta 信任的负证据臂；缺省 0 = 旧语义） */
  failCount?: number;
  lastUsedAt: number;
  /** Λ 忆-5：正向附注（「该按钮需先展开高级设置」—— recall 时透传给
   *  调用方；缺席 = 旧语义零回归） */
  tips?: string;
  /** Opt-in secret-safe provenance binding; absent means unknown authority. */
  provenance?: MemoryProvenanceBinding;
}

/** 分词：拉丁词 + CJK 单字 + CJK 二元组 —— 中英混合描述都能命中 */
export function tokenize(text: string): string[] {
  const latin = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const cjk = text.match(/[\u4e00-\u9fff]/g) ?? [];
  const bigrams: string[] = [];
  for (let i = 0; i < cjk.length - 1; i++) bigrams.push(cjk[i] + cjk[i + 1]);
  return [...latin, ...cjk, ...bigrams];
}

/** 重合系数：|A∩B| / min(|A|,|B|)，短查询也能命中长描述。
 *  E4 修复：分母与交集都按**去重集**计 —— 重复 token（CJK 二元组常见）
 *  曾令系数 >1（实测可达 3.0），下游 0.9 类阈值全部失真。集合语义下
 *  恒 ≤1（overlap coefficient 的本义）。 */
export function overlapCoefficient(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a), setB = new Set(b);
  const inter = new Set(a.filter(t => setB.has(t))).size; // 交集去重
  return inter / Math.min(setA.size, setB.size);
}

function landmarkContent(landmark: Landmark): Record<string, unknown> {
  return {
    description: landmark.description,
    appHint: landmark.appHint,
    sceneHash: landmark.sceneHash,
    regionHash: landmark.regionHash,
    regionHashOrigin: landmark.regionHashOrigin,
    regionRadius: landmark.regionRadius,
    surface: landmark.surface,
    display: landmark.display,
    normalized: landmark.normalized,
    tips: landmark.tips,
  };
}

export function landmarkContentDigest(landmark: Landmark): string {
  return digestMemoryProvenanceContent(landmarkContent(landmark));
}

function matchingProvenance(landmark: Landmark, provenance: MemoryProvenanceBinding | undefined): MemoryProvenanceBinding | undefined {
  return isMemoryProvenanceBinding(provenance) && provenance.contentDigest === landmarkContentDigest(landmark)
    ? { ...provenance }
    : undefined;
}

class UIMemory {
  private landmarks: Landmark[] = [];
  private capacity = 200;
  private nextId = 1;

  configure(capacity: number) {
    this.capacity = capacity;
  }

  reset() {
    this.landmarks = [];
  }

  /** 记录（或强化）一个 landmark：同描述就近复用，成功次数 +1；sceneHash/regionHash 记录当时外观 */
  remember(description: string, x: number, y: number, appHint?: string, sceneHash?: string, regionHash?: string, regionRadius?: number, regionHashOrigin?: 'node' | 'python', surface?: string, display?: number, provenance?: MemoryProvenanceBinding): Landmark {
    const existing = this.landmarks.find(l =>
      l.description.toLowerCase() === description.toLowerCase() &&
      l.surface === surface &&
      Math.abs(l.normalized.x - x) < 0.02 && Math.abs(l.normalized.y - y) < 0.02,
    );
    if (existing) {
      existing.successCount++;
      existing.lastUsedAt = Date.now();
      existing.sceneHash = sceneHash ?? existing.sceneHash;   // 场景指纹滚动更新
      existing.regionHash = regionHash ?? existing.regionHash; // 目标外观滚动更新
      if (regionHash !== undefined) existing.regionHashOrigin = regionHashOrigin ?? 'node';
      existing.regionRadius = regionRadius ?? existing.regionRadius;
      if (regionRadius === 0) {
        existing.regionHash = undefined;
        existing.regionHashOrigin = undefined;
      }
      const bound = matchingProvenance(existing, provenance);
      if (bound === undefined) delete existing.provenance;
      else existing.provenance = bound;
      return existing;
    }

    const landmark: Landmark = {
      id: this.nextId++,
      description,
      appHint,
      sceneHash,
      regionHash,
      regionHashOrigin: regionHash !== undefined ? regionHashOrigin ?? 'node' : undefined,
      regionRadius,
      ...(surface !== undefined ? { surface, display } : {}),
      normalized: { x, y },
      successCount: 1,
      lastUsedAt: Date.now(),
    };
    const bound = matchingProvenance(landmark, provenance);
    if (bound !== undefined) landmark.provenance = bound;
    this.landmarks.push(landmark);

    // 容量驱逐：优先淘汰「低成功 + 陈旧」的条目
    // P2b-2（缺陷修复，出处=全库遍历报告）：旧公式 successCount × lastUsedAt 是
    // 量纲失衡的乘积排序 —— lastUsedAt（epoch 毫秒，~1.8e12）与 successCount
    //（1~几十）相乘后，乘积序实际只被相对离散度更大的那一维决定（同会话内地标
    // 时间戳的相对差 <0.1%，成功计数的相对差可达几十倍 ⇒ 新旧地标的排序话语权
    // 被成功数独占，「陈旧该逐」的设计维度近乎为零），「低成功 + 陈旧」的二维
    // 意图退化成一维。新公式把两维各自归一到可比尺度再相乘：
    //   score = log1p(successCount) × 2^(-ageH / LANDMARK_HALF_LIFE_H)
    // · log1p：成功计数压到 [0.69, ~4]（s=1..50）—— 保序但边际递减（第 50 次
    //   成功不该有第 1 次的 50 倍权重），同新近度下 score 退化为 log1p(s)，
    //   成功计数独占话语（s=8 是 s=1 的 3.2 倍 —— 真实话语权，不再被 epoch
    //   毫秒基数淹没）；
    // · 半衰因子：复用库内放射性半衰期常量 LANDMARK_HALF_LIFE_H=168h（Y-8 立法，
    //   recall 的信任衰减同族同源 —— 同一地标在「召回打分」与「容量驱逐」按
    //   同一时钟衰变，不引入新魔法数）。陈旧惩罚呈指数：一周减半、两周 1/4。
    // 两维都有真实否决权：成功再多也敌不过时间 —— s=100（log1p≈4.6）在 3 个
    // 半衰期后衰减 8 倍至 ~0.58，低于新鲜 s=1 的 0.69 ⇒ 该逐；时间再新也挡不住
    // 成功劣势 —— 同龄下 s=1 恒败给 s=8。
    if (this.landmarks.length > this.capacity) {
      const now = Date.now();
      const keepScore = (l: Landmark) =>
        Math.log1p(l.successCount) * Math.pow(2, -((now - l.lastUsedAt) / 3_600_000) / LANDMARK_HALF_LIFE_H);
      this.landmarks.sort((a, b) => keepScore(b) - keepScore(a));
      this.landmarks = this.landmarks.slice(0, this.capacity);
    }
    return landmark;
  }

  /** 按 ID 精确取回 landmark（记忆预验用）；不存在返回 undefined */
  get(id: number): Landmark | undefined {
    return this.landmarks.find(l => l.id === id);
  }

  /** Host-only binding for the exact current semantic content; model tools never call this. */
  bindProvenance(id: number, provenance: MemoryProvenanceBinding): boolean {
    const landmark = this.landmarks.find(l => l.id === id);
    if (landmark === undefined) return false;
    const bound = matchingProvenance(landmark, provenance);
    if (bound === undefined) {
      delete landmark.provenance;
      return false;
    }
    landmark.provenance = bound;
    return true;
  }

  /**
   * 进化纪元（成败双证）：地标引导的动作结果回写。
   * 信任的旧形态是成功计数单证 ——Beta(s+1, s+2) 只见正证据，坏地标
   * （UI 改版后描述仍匹配、位置已漂移）要靠一周放射性衰变慢慢退场，
   * 期间每次召回都高居榜首误导模型。失败证据直接进后验分母：
   * trust = (s+1)/(s+f+2) —— 三次失败即把信任腰斩（Beta-Binoulli 后验
   * 均值的诚实收缩）；成功仍然滚存（UI 复活后信任可恢复）。
   * 成功路径等价 remember 强化（不新建卡）；失败不刷 lastUsedAt
   * （衰变时钟继续走 —— 失败的地标同时在时间轴上退场）。
   */
  reportOutcome(id: number, success: boolean): Landmark | undefined {
    const l = this.landmarks.find(m => m.id === id);
    if (!l) return undefined;
    if (success) {
      l.successCount++;
      l.lastUsedAt = Date.now();
    } else {
      l.failCount = (l.failCount ?? 0) + 1;
    }
    return l;
  }

  get size(): number {
    return this.landmarks.length;
  }

  /** checkpoint 序列化：完整内存态 + ID 发号器进度 */
  dump(): { landmarks: Landmark[]; nextId: number } {
    return { landmarks: this.landmarks, nextId: this.nextId };
  }

  restore(data: { landmarks?: Landmark[]; nextId?: number } | undefined): void {
    if (!data?.landmarks) return;
    this.landmarks = data.landmarks.map(landmark => {
      const bound = matchingProvenance(landmark, landmark.provenance);
      if (bound === undefined) {
        const copy = { ...landmark };
        delete copy.provenance;
        return copy;
      }
      return { ...landmark, provenance: bound };
    });
    this.nextId = data.nextId ?? (this.landmarks.at(-1)?.id ?? 0) + 1;
  }

  /**
   * 召回 top-k：score = overlap + 0.05*min(successCount,6) + 时间衰减 + 场景匹配加成。
   * currentSceneHash 与 landmark 形成时同场景（相似度>=0.9）⇒ +0.3 强加成 ——
   * 「还是那个界面」时，历史坐标的置信度显著更高。
   */
  /** Λ 忆-5：给地标附正向教训（成功路径上的操作提示） */
  setTip(id: number, tip: string): boolean {
    const lm = this.landmarks.find(l => l.id === id);
    if (!lm || !tip.trim()) return false;
    lm.tips = tip.trim().slice(0, 200);
    delete lm.provenance;
    return true;
  }

  recall(query: string, k = 5, currentSceneHash?: string, currentSurface?: string): Array<Landmark & { score: number; stale: boolean; decay: number }> {
    const qTokens = tokenize(query);
    const now = Date.now();
    return this.landmarks
      .filter(l => currentSurface === undefined || l.surface === currentSurface)
      .map(l => {
        const lTokens = tokenize(l.description + ' ' + (l.appHint ?? ''));
        const text = overlapCoefficient(qTokens, lTokens);
        // S 纪元（S-4）：Beta(1,1) 后验信任 —— (s+1)/(s+2) 取代线性截断 min(s,6)。
        // 同域 [0.05→0.3]：贝叶斯 grounded（一次成功不配满信任；渐近饱和），
        // 曲率由后验自带而非硬帽。0.3 = 0.05×6 的旧上界保持量纲。
        // E3 修复：旧式 0.1×beta+0.05 的渐近线是 0.15 —— 与本 docblock 宣称的
        // [0.05→0.3] 域不符（锚点：s=0,f=0 无衰变时 0.05+0.25×0.5=0.175；
        // s→∞ 饱和 0.3；f→∞ / 衰变把信任压回 0.05 地板）。现按文档域实现。
        // Y 纪元（Y-8）：放射性衰变半衰期 —— 信任再高也要随时间衰变：
        // w(t) = 2^(-t/T½)，T½ = 168h（一周）。UI 演化令旧地标的先验价值
        // 指数衰减；成功使用重置衰变时钟（remember 强化时 lastUsedAt 已滚动）。
        // 进化纪元：成败双证 —— 分母 s+f+2（失败证据进后验；f=0 时与旧式
        // 逐位一致，存量记忆零迁移成本）。
        const ageH = (now - l.lastUsedAt) / 3_600_000;
        const decay = Math.pow(2, -ageH / 168);
        const f0 = l.failCount ?? 0;
        const trust = (0.05 + 0.25 * ((l.successCount + 1) / (l.successCount + f0 + 2))) * decay;
        const recency = 0.1 * Math.exp(-ageH / 24);
        const stale = ageH > 2 * 168;
        let sceneBonus = 0;
        if (currentSurface === l.surface && currentSceneHash && l.sceneHash && similarity(hexToBits(currentSceneHash) ?? currentSceneHash, hexToBits(l.sceneHash) ?? l.sceneHash) >= 0.9) {
          sceneBonus = 0.3;
        }
        return { ...l, stale, decay: Math.round(decay * 1000) / 1000, score: Math.round((text + trust + recency + sceneBonus) * 1000) / 1000 };
      })
      // 设计决策（J 纪元立法，此前无文档）：信任/新近分量可独立过线 —— 零文本
      // 重合的地标允许作为 top-k 填充（探索性召回：老位置即使换任务也有先验价值）。
      // 若需严格文本相关，把过滤改为 overlap > 0 || sceneMatch 即可 —— 行为变更
      // 需同步 uiMemory.test 的阈值断言。
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

// 单例：跨会话的肌肉记忆
export const uiMemory = new UIMemory();

// Ψ 纪元（Ψ-3 自主神经）：复位反射在器官出生地入册 —— 卸载序经 runAutonomicReset() 统一点名
registerAutonomic({ id: 'ui-memory', order: 40, reset: () => { uiMemory.reset(); resetMemoryProvenance(); }, note: '清空场景记忆与溯源账' });
