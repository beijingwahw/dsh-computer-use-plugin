// src/vlm/providers/coordDomain.ts
// R2-1 坐标域反算律的**单一实现**（原居 glmClient.ts，Ψ-9 上提为共享叶子）。
//
// 为什么独立成件：反算律此前只挂在 glmClient.castDelegate 的 openai 分支上，
// 且门是 `preset?.id === 'qwen'`（平台锁）+ 一条比能力表更窄的名字正则。两处
// 结构性盲区：
//   1. **平台锁** —— 同一颗 qwen-vl 脑经硅基流动/OpenRouter/Ollama/vLLM/
//      LM Studio/custom 端点接入时（'Qwen/Qwen2.5-VL-72B-Instruct'、
//      'qwen2.5vl:7b' 皆是常见形态）完全不反算 ⇒ grounding 偏差数百像素；
//   2. **铸造点分叉** —— failover 池与合议庭经 cast.ts castProvider 铸造，
//      该点只过硬顶包装不过反算 ⇒ 同一颗脑当主力时精确、当备脑时偏差，
//      违背 cast.ts「单一铸造点单一执法」的自述立法。
// 故上提为零依赖叶子，两个铸造点共用（杜绝 BC-5 函数体克隆虫型）。
//
// 实战背景（R1-9 实弹）：Qwen3-VL 系（含 qwen2/2.5-vl 家族）**原生输出 0-1000
// 归一化整数坐标，且会在文本里谎称「图片像素」**——插件 grounding/OCR 器按
// 提示词声明的像素系原样消费（vlm:as-is），640×400 合成按钮上实测中心偏差
// 273px/IoU=0（比 glm 免费档 102.6px 还差）。修正法（R1-9 裸探针验证）：
// 按请求图实际宽高把 bbox ×(W/1000, H/1000) 反算回像素系 —— 同一张样张
// 反算后中心误差 1.9px/IoU 0.94（生产级）。
//
// 灰度安全律（三门齐开才反算）：模型家族（modelCaps.coordDomain==='thousand'
// —— 能力单一来源，前缀家族 + 命名空间剥壳 ⇒ 未来代号零登记继承）、请求图
// 宽高（PNG IHDR/JPEG SOF 解析）、节点签名（4 坐标全为 [0,1000] 整数）三者
// 齐备才反算；任一缺席且回执确含 bbox 节点 ⇒ note 'coord-domain-ambiguous'
// 原样透传（诚实标注，绝不猜域）。反算生效 ⇒ note 'qwen-coord-rescaled'。
//
// 铁律：纯函数零 I/O（除 base64 头部解码）、绝不抛、绝不改 ok/error/raw、
// ok:false 回执零接触；无家族证据且无平台提示 ⇒ 恒等返回 inner（零包装零开销）。
//
// Ψ-10（显式覆写发现路）：modelCaps 头注立法三条经验发现路 —— probe 体检 /
// 400 错误体协商 / **显式覆写**。前两条各有执行面（Ψ-7 / Ψ-8），唯独第三条
// 长期无机器实现；而坐标域恰恰前两条都发现不了（probe 的 visionGuessed 只判
// 视觉有无，400 错误体从不携带坐标域）。故未登记家族（公司未来视觉模型、
// 无代号老系 qwen-vl-max、本地微调 VL）的千分域回执只能被当像素消费或永远
// ambiguous —— 用户从厂商文档得来的确切知识无法进入机器。本叶子因此收一个
// 三态覆写（auto/thousand/pixel，宿主旋钮 vlmCoordDomain 经 configureVlm 注入）：
//   - thousand ⇒ 补上「家族证据」这一闸（另两闸不打折），使任何未来名可反算；
//   - pixel    ⇒ 用户明示像素域，零接触零注记（连 ambiguous 也不发）；
//   - auto     ⇒ 缺省，Ψ-9 行为逐字不变（未供参部署零行为变化）。
// 注记诚实归因：家族证据驱动 ⇒ 'qwen-coord-rescaled'（R2-1 原注记）；仅覆写
// 驱动 ⇒ 'coord-domain-rescaled'（绝不冒领 qwen 出处）。覆写是**铸造期**旋钮
// （configureVlm 先设覆写再铸单例/池/庭 ⇒ 四路消费面同源生效）。

import { modelCaps } from './modelCaps';
import type { VisionChatRequest, VisionProvider } from './types';

/** 遍历深度上限（elements→[{bbox:[…]}] 仅 3 层；防深巢/环兜底） */
const MAX_DEPTH = 8;

/** Ψ-10：坐标域三态覆写（auto = 只认家族证据；thousand/pixel = 用户明示） */
export type CoordDomainMode = 'auto' | 'thousand' | 'pixel';

let mode: CoordDomainMode = 'auto';

/**
 * Ψ-10 宿主接线点（configureVlm 消费）：设坐标域显式覆写。
 * 脏值消毒 —— 非 string / 非三态字面量一律归 'auto'（trim + 大小写容忍）；绝不抛。
 * 幂等：configureVlm({}) 即回 auto，不留全局脏状态。
 */
export function setCoordDomainOverride(value: unknown): void {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  mode = s === 'thousand' || s === 'pixel' ? s : 'auto';
}

/** 请求首图像素宽高解析（PNG IHDR / JPEG SOF 段扫描）—— 失败 null，绝不抛 */
function imageDims(imgs: readonly unknown[] | undefined): { width: number; height: number } | null {
  try {
    const b64 = (imgs as ReadonlyArray<{ base64?: unknown }> | undefined)?.[0]?.base64;
    if (typeof b64 !== 'string' || b64.length < 32) return null;
    // 只解码头部（base64 前 88000 字符 = 二进制 66000 字节，4 对齐）：PNG IHDR
    // 固定在偏移 16；JPEG SOF 位于量化/哈夫曼表之后，屏幕截图量级恒在前 64KB
    const b = Buffer.from(b64.slice(0, 88_000), 'base64');
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      const w = b.readUInt32BE(16);
      const h = b.readUInt32BE(20);
      return w >= 1 && h >= 1 ? { width: w, height: h } : null;
    }
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const m = b[i + 1];
        if (m === 0x01 || m === 0xd8 || (m >= 0xd0 && m <= 0xd9)) { i += 2; continue; }
        const seg = b.readUInt16BE(i + 2);
        // SOF0..SOF15 除 JPG 系（C4/C8/CC）外皆载宽高（baseline/progressive 全覆盖）
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          const h = b.readUInt16BE(i + 5);
          const w = b.readUInt16BE(i + 7);
          return w >= 1 && h >= 1 ? { width: w, height: h } : null;
        }
        if (seg < 2) return null; // 段长非法 —— 头部脏，诚实放弃
        i += 2 + seg;
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** bbox 四元组提取 —— [x0,y0,x1,y1] 数组或 {x0,y0,x1,y1} 对象（器官双方言） */
function quadOf(v: unknown): [number, number, number, number] | null {
  if (Array.isArray(v)) {
    if (v.length !== 4 || !v.every(n => typeof n === 'number' && Number.isFinite(n))) return null;
    return [v[0], v[1], v[2], v[3]];
  }
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const ns = [o.x0, o.y0, o.x1, o.y1];
    if (!ns.every(n => typeof n === 'number' && Number.isFinite(n))) return null;
    return ns as [number, number, number, number];
  }
  return null;
}

/** 0-1000 整数域签名 —— qwen-vl 系回执坐标的判别特征（R1-9 实测形态） */
function thousandDomain(q: readonly number[]): boolean {
  return q.every(n => Number.isInteger(n) && n >= 0 && n <= 1000);
}

/** 就地反算写回（数组/对象双形态）；dry=true 只探测不改（灰度安全） */
function applyRescale(target: unknown, q: readonly number[], sx: number, sy: number, dry: boolean): void {
  if (dry) return;
  const v = [q[0] * sx, q[1] * sy, q[2] * sx, q[3] * sy];
  if (Array.isArray(target)) {
    for (let i = 0; i < 4; i++) target[i] = v[i];
  } else {
    const o = target as Record<string, unknown>;
    o.x0 = v[0]; o.y0 = v[1]; o.x1 = v[2]; o.y1 = v[3];
  }
}

/**
 * 深度受限遍历 —— 对每个 bbox 节点（'bbox' 键下的四元组，或直接携带
 * x0/y0/x1/y1 的对象，与 grounding/OCR 提示词方言对齐）做域判定与反算。
 * acc：touched=发现过 bbox 节点；rescaled=反算节点数；offDomain=签名不过数。
 */
function walk(node: unknown, sx: number, sy: number, dry: boolean, depth: number,
  acc: { touched: boolean; rescaled: number; offDomain: number }): void {
  if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, sx, sy, dry, depth + 1, acc);
    return;
  }
  const o = node as Record<string, unknown>;
  const holder = o.bbox !== undefined ? o.bbox : (o.x0 !== undefined ? o : undefined);
  const q = holder !== undefined ? quadOf(holder) : null;
  if (q !== null) {
    acc.touched = true;
    if (thousandDomain(q)) {
      applyRescale(holder, q, sx, sy, dry);
      if (!dry) acc.rescaled++;
    } else {
      acc.offDomain++;
    }
  }
  for (const child of Object.values(o)) walk(child, sx, sy, dry, depth + 1, acc);
}

/**
 * 坐标域反算**核心律**（纯函数、就地改 value、绝不抛）—— 一切「从脑回执拿到
 * 结构化值」的路径共用此单一实现：
 *   1. wrapCoordDomain（适配器 chatJson 出口 —— 主脑委托 + 合议庭成员）；
 *   2. GlmClient.chatJson 的故障切换救回臂（池走 chat 文本 + 自行剥壳，
 *      不经成员 chatJson ⇒ 必须在此同律，否则备脑坐标被当像素消费）；
 *   3. ProviderPool.chatJson（同 2 的剥壳形态）。
 *
 * @param value 已剥壳的结构化回执（就地反算；非对象 ⇒ 零接触）
 * @param images 请求图序列（首图宽高是反算的比例依据）
 * @param model 该脑**自报的已解析模型名**（家族证据的唯一依据）
 * @param platformMayNormalize 平台级提示（该平台脑可能用归一化域但本名无证据）
 * @returns 观测注记：'qwen-coord-rescaled'（家族证据驱动的反算）/
 *   'coord-domain-rescaled'（Ψ-10 仅显式覆写驱动的反算）/ 'coord-domain-ambiguous'
 *   （含 bbox 但三门不齐 ⇒ 原样透传不猜域）/ undefined（无 bbox 或无证据无提示）
 */
export function applyCoordDomain(
  value: unknown,
  images: readonly unknown[] | undefined,
  model: string,
  platformMayNormalize = false,
): string | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  if (mode === 'pixel') return undefined; // 用户明示像素域 ⇒ 零接触（无歧义可报）
  const family = modelCaps(model).coordDomain === 'thousand';
  const evidenced = family || mode === 'thousand';
  if (!evidenced && !platformMayNormalize) return undefined;
  try {
    const dims = imageDims(images);
    const dry = !(dims !== null && evidenced);
    const acc = { touched: false, rescaled: 0, offDomain: 0 };
    walk(value, dims ? dims.width / 1000 : 0, dims ? dims.height / 1000 : 0, dry, 0, acc);
    if (acc.rescaled > 0) return family ? 'qwen-coord-rescaled' : 'coord-domain-rescaled';
    if (acc.touched) return 'coord-domain-ambiguous';
    return undefined;
  } catch {
    return undefined; // 反算面自身故障 ⇒ 原样透传（不抛铁律；宁可不修，不可修错）
  }
}

/**
 * 坐标域包装 —— 只包 chatJson（chat 纯文本路径无坐标可修）。
 *
 * @param inner 已铸造的适配器（model 取适配器自报的已解析真名，非铸造参数）
 * @param platformMayNormalize 平台级提示：该平台的脑**可能**用归一化域但本名
 *   无文档证据（当前唯一来源＝qwen 预设）。true 时即使家族证据缺席也包装，
 *   以便回执含 bbox 时诚实标注 'coord-domain-ambiguous'（绝不猜域）；
 *   false（缺省）且家族证据缺席 ⇒ 恒等返回 inner（零包装，旧路径逐字节不变）。
 *
 * 三门齐开（家族 + 宽高 + 逐节点 0-1000 签名）⇒ 反算为请求图像素系；任一
 * 缺席且回执含 bbox ⇒ 'coord-domain-ambiguous' 原样透传。绝不抛、绝不改
 * ok/error/raw；ok:false 回执零接触。
 *
 * Ψ-10：覆写为铸造期判据 —— 'thousand' 时即使家族证据缺席也包装（未来名可
 * 反算）；'pixel' 时恒等返回 inner（用户明示像素域，零包装零注记）。
 */
export function wrapCoordDomain(
  inner: VisionProvider,
  platformMayNormalize = false,
): VisionProvider {
  if (mode === 'pixel') return inner;
  if (mode !== 'thousand' && modelCaps(inner.model).coordDomain !== 'thousand' && !platformMayNormalize) return inner;
  return {
    ...inner,
    async chatJson<T>(req: VisionChatRequest) {
      const res = await inner.chatJson<T>(req);
      if (!res.ok) return res;
      const note = applyCoordDomain(res.value, req.images, inner.model, platformMayNormalize);
      return note !== undefined ? { ...res, note } : res;
    },
  };
}