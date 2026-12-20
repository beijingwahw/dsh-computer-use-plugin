// src/actionVerifier.ts
// 行为效果验证引擎。三轮演进：
//   R1 盲点检测（全屏 dHash 前后对比）
//   R2 自适应稳定等待（轮询至屏幕稳定，动画期不误判）
//   R3 双尺度验证（全屏 + 区域指纹）+ 焦点区域放大局部变化
// 判定矩阵：全屏变化 = 页面级效果；仅区域变化 = 元素级效果（光标出现/文字输入）；
// 两者皆未变 = 疑似无效操作（盲点）。
//
// 本轮接线（真机修复）：指纹计算迁至 D-5 服务端（Python PIL）—— Node 端零
// 原生图像依赖。captureBefore/settleAndVerify 的「截屏→本地 dhash」链改为
// 「服务端一次往返：干净帧 dhash + 区域 dhash + 帧环 id」。sharp 可用时保留
// 旧 buffer 路径供物理规则直接消费（DSH_FORCE_LEGACY_SYSTEM=1 或开发仓）。
import { checkInputTime, serialize } from './ioMutex';
import { system } from './system';
import * as backend from './physicalBackend';
import { dhash, regionDhash, hammingDistance, similarity, normalizeHash, spectralHexToBits } from './perceptualHash';
import { oscillationTracker } from './oscillationTracker';
import { noiseCalibrator } from './noiseCalibrator';
import { motorTiming } from './motorTiming';
import { limbic } from './arousal';
import { kernelRegistry } from './kernel/registry';
import type { ExpectedScreenGeometry } from './physicalExecution/contracts';
import type { IntentExpectation, PhysicsVerdict } from './intent';
import { getEnabledPhysicsRules } from './intent';

const ATOMIC_ACTION_MIN_WAIT_MS = 10;
const ATOMIC_ACTION_MAX_WAIT_MS = 10_000;

// ΠΑΝ-127（D-F5 清偿）：sleep 下沉至零出边叶 actionVerifier.shared.ts（卫星
// actionVerifier.stable.ts 回借本桶构成 value 二环；此处再分发保导入面兼容）。
export { sleep } from './actionVerifier.shared';
import { sleep } from './actionVerifier.shared';

async function sharpAvailable(): Promise<boolean> {
  try { const { getSharp } = await import('./_legacyDeps'); await getSharp(); return true; } catch { return false; }
}
export { reportEffect } from './actionVerifier.effect';
export type { EffectReport } from './actionVerifier.effect';
import { reportEffect } from './actionVerifier.effect';
import type { EffectReport } from './actionVerifier.effect';

export interface SettleOptions {
  adaptive: boolean;
  settleMs: number;
  threshold: number;
  /** 区域验证半径（归一化屏幕比例）；0 = 禁用区域验证 */
  regionRadius: number;
  /** surface 在场时所有前后帧必须路由到同一 surface；缺席保持旧主屏路径。 */
  surface?: string;
  /** C-1：物理规则启用清单（空 = 全部）；来自 config.physicsRules */
  physicsRules?: string;
  /** E7（Ψ 纪元·小脑计时）：工具族名 —— 潜伏期节律学习的分桶键 */
  tool?: string;
  /**
   * W4-8 L4 声学证据注入端口：动作 settle 后查询最近 ~2s 回环窗口的
   * **非语义**音频事件（python_service/dsh_physical/audio.py 产出；
   * null = 无事件/通道不可用）。缺席 = 现状逐字节不变（兼容铁律）；
   * 在场 = 门控证据（语义与法条见下方 W4-8 立法块）。防御式：端口抛错
   * 视为证据缺席，绝不毒化判决主链。
   */
  audioEvidence?: () => AudioEvent | null;
  /**
   * W5-3（L3 跨机互证）远程世界变化谓词端口：向对端 peer 取证「A 的动作
   * 效果是否出现在 B 屏」。provider 负责取 B 的前后帧差分（frame_diff +
   * region dhash，visualDiff 方言）并按 expectedRegionHint 裁剪；返回
   * null = 证据缺席（peer 离线/超时/通道不可用 —— 诚实缺席，不误判）。
   * 缺席 = 现状逐字节不变（兼容铁律）；在场 = 只在**视觉阳性**（detected=
   * true 且无退化注记）时被询问（法条见下方 W5-3 立法块）。防御式：端口
   * 抛错视为证据缺席，绝不毒化判决主链。
   */
  remoteEvidence?: (peer: string, expectedRegionHint: RemoteRegion | null) => Promise<RemoteChange | null>;
  /** W5-3：取证的对端清单（缺省/空 ⇒ 端口不被询问 —— remote 键缺席）；上界 REMOTE_PEERS_MAX */
  remotePeers?: readonly string[];
  /** W5-3：期望远程变化区域（归一化坐标 —— visualDiff 方言；缺省 null ⇒ 严格不互证） */
  remoteRegionHint?: RemoteRegion | null;
}

/** 动作前状态：全屏指纹 + 可选的区域指纹（同一帧截屏，区域由 focus 决定） */
export interface BeforeState {
  screen: string;
  /** 干净帧 pHash（Q-2 频谱第二指纹 —— 佐证判决；D-5 服务端返回） */
  phash?: string | null;
  region: string | null;
  focus: { x: number; y: number } | null;
  /** C-1：动作前帧 buffer（物理规则需要前后两帧对比；无验证需求时不保留引用）
   *  仅 sharp 可用时存在（legacy/开发路径）；D-5 路径用 frameId 服务端消费 */
  buffer?: Buffer;
  /** D-5 路径：动作前帧环 id（frame_stats/frame_rowmeans 的引用锚） */
  frameId?: number | null;
  /** 证据所属 surface；与 opts.surface 不一致时拒绝作为基线。 */
  surface?: string;
}

/** 动作前快照：服务端一次往返取全屏/区域指纹（+ 帧环 id 供物理规则消费） */
export async function captureBefore(
  focus?: { x: number; y: number } | null,
  regionRadius = 0,
  keepBuffer = false,
  surface?: string,
): Promise<BeforeState> {
  const wantBuf = !surface && keepBuffer && await sharpAvailable();
  const r = await backend.captureProcessed({
    format: 'jpeg', quality: 60, maxWidth: 1440,
    wantHashes: true,
    ...(surface ? { surface } : {}),
    wantRegionHash: focus && regionRadius > 0 ? { x: focus.x, y: focus.y, r: regionRadius } : undefined,
    // Ω 纪元（Ω-2）：前帧恒入环 —— 变化定位（frameDiff 需要前后帧 id）从此
    // 对一切验证动作可用，不再仅限声明了 expected_effect 的调用。服务端帧环
    // 容量 8（半分辨率）有界，代价是每动作一个环槽，收益是锚点携带「变化发生在哪」。
    keepFrame: true,
    ...(wantBuf ? {} : { metaOnly: true }),
  });
  if (surface && r.surface !== surface) {
    throw new Error('Action evidence capture returned a different surface than requested.');
  }
  const screen = r.dhash ? normalizeHash(r.dhash) : '';
  const region = r.regionDhash ? normalizeHash(r.regionDhash) : null;
  return {
    screen, phash: r.phash ?? null, region,
    focus: focus ?? null,
    buffer: wantBuf && r.buffer ? r.buffer : undefined,
    frameId: r.frameId ?? null,
    ...(surface ? { surface } : {}),
  };
}

// W6-2（doctor smell.over-engineering 清偿）：CombinedEffect 与稳定帧轮询已分区提取至
// actionVerifier.stable.ts；EffectReport/reportEffect → actionVerifier.effect.ts（行为零变化）。
export { waitForStableHash, waitForStableFrame } from './actionVerifier.stable';
export type { CombinedEffect } from './actionVerifier.stable';
import { waitForStableHash, waitForStableFrame } from './actionVerifier.stable';
import type { CombinedEffect } from './actionVerifier.stable';




// ─── W5-3（L3 跨机互证）远程世界变化谓词：A 的动作效果必须出现在 B 屏 ───
//
// 法条（与 W4-8 声学通道对称立法 —— 音频补强视觉阴性，远程互证核对视觉阳性）：
//   · 视觉阳性门控：只有本屏给出确定性阳性判决（detected=true 且无退化注记）
//     时才向对端取证 —— 本屏无效果却去 B 屏找「对应变化」是伪证题；视觉
//     阴性/未验证（unverifiable，Δ-7 同律）都不触发互证。
//   · 判决只旁路：corroborated/unverified 是旁路车道的事实报告，绝不改写
//     detected/scale/intent 等任何既有判决字段 —— 互证是证据增益，不是第二审判。
//   · 谓词严格（立法常量 REMOTE_EVIDENCE_OVERLAP_MIN）：无期望区域（no-hint）
//     ⇒ 严格不互证（说不出效果该出现在哪，就无权说「对上了」）；判据 =
//     对端 frame_diff 变化区域与期望区域的交叠覆盖率（交集面积/期望面积）
//     ≥ 0.25；无变化区域/证据缺席 ⇒ 诚实 unverified，绝不臆造 corroborated。
//   · 防御式：端口抛错/载荷形状非法 ⇒ 证据缺席（unverified），绝不抛、
//     绝不毒化判决主链；取证 peer 数上界 REMOTE_PEERS_MAX=4（旁路不透支）。

/** W5-3：归一化矩形（visualDiff 方言 —— DiffRegion.bbox_normalized 同构） */
export interface RemoteRegion {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** W5-3：对端一次取证的证据载荷（provider 产出：B 屏前后帧差分 + 区域指纹） */
export interface RemoteChange {
  /** 对端稳定帧全屏 dhash（hex；审计面 —— 不参与交叠判决） */
  screen: string;
  /** 对端期望区域 dhash（与 frame_diff 并列的第二证据；null = 未取到） */
  region?: string | null;
  /** 对端屏 frame_diff 变化区域清单（归一化坐标，visualDiff 方言，只读复用） */
  regions: RemoteRegion[];
}

/** W5-3：互证谓词阈值（立法常量 —— 交叠覆盖率下限；改此值 = 修法，须过 w5cross 断言） */
export const REMOTE_EVIDENCE_OVERLAP_MIN = 0.25 as const;

/** W5-3：单动作取证 peer 数上界（旁路义务不透支主路预算） */
export const REMOTE_PEERS_MAX = 4 as const;

/** W5-3：互证判决（corroborated = 对端屏在期望区域看到变化；unverified = 诚实缺席/不达阈） */
export type RemoteCorroborateVerdict = 'corroborated' | 'unverified';

/** W5-3：互证判决报告（overlap = 最优交叠覆盖率，4 位小数确定性） */
export interface RemoteJudgement {
  verdict: RemoteCorroborateVerdict;
  overlap: number;
  reason?: string;
}

// W6-2（doctor smell.over-engineering 清偿）：W5-3 判决函数与 W4-8 类型/净化面已
// 分区提取至 actionVerifier.channels.ts（行为零变化；立法常量按「立法在源」测试
// 锁定留守本文件）；导入面不变。
// ΠΑΝ-127（D-F5 清偿）：卫星 channels 曾回借本桶的立法常量
// REMOTE_EVIDENCE_OVERLAP_MIN 构成 value 二环 —— 现按「纯函数端口注入」方言拆
// 环：channels 的判决核心改收阈值参数（judgeRemoteChangeCore），本桶以立法
// 常量铸公开二参包装（签名与语义零变化 —— w5cross 消费面两参照旧）。
import { judgeRemoteChange as judgeRemoteChangeCore, sanitizeAudioEvent, sanitizeRemoteRegion, sanitizeRemoteChange } from './actionVerifier.channels';
export type { AudioEventKind, AudioEvent, AudioGatedVerdict } from './actionVerifier.channels';
import type { AudioEvent, AudioEventKind, AudioGatedVerdict } from './actionVerifier.channels';

/** W5-3：跨机互证谓词公开面（阈值 = 立法常量 REMOTE_EVIDENCE_OVERLAP_MIN，
 *  立法在源本文件 —— w5cross ⑩ 源级锁定；纯核心见 actionVerifier.channels） */
export function judgeRemoteChange(
  hint: RemoteRegion | null,
  change: RemoteChange | null,
): RemoteJudgement {
  return judgeRemoteChangeCore(hint, change, REMOTE_EVIDENCE_OVERLAP_MIN);
}

// ─── W4-8 L4 声学证据通道（有节制的破戒）：非语义物理证据，恒低于视觉 ───
//
// 破戒范围（创新提案 L4）：系统音频只作**非语义**物理证据 —— 五类声学纹理
// 事件（通知叮声/错误提示/成功提示/按键音/静默），由物理层
// python_service/dsh_physical/audio.py（WASAPI 回环 + 阈值级联分类）产出。
// 绝不做语音识别/说话人识别/内容转录：声学**纹理**是证据，声学**内容**不是。
//
// 法条一（视觉优先律，立法为常量 AUDIO_VISUAL_PRIORITY）：
//   音频证据的证明力恒低于视觉。视觉通道给出确定性判决时（detected=true
//   的阳性，或 detected=false 且无指纹退化的阴性），音频**一律不改判** ——
//   最多作为 audioEvent 附注被记录；视觉阳性在场时连门控判决（audioGated）
//   都不产出。音频可以补强视觉的阴性，绝无权推翻视觉的阳性。
// 法条二（置信封顶，立法为常量 AUDIO_EVIDENCE_CONFIDENCE_CAP）：
//   音频单通道升级的效果判决，置信度硬上限 0.5 —— 恒低于任何视觉确定性
//   证据（1.0）。封顶是立法不是调参：改此值 = 修法，须过 w4audio 封顶断言。
//
// 门控语义（仅视觉阴性时计算 audioGated）：
//   · success_chime ⇒ no_effect 升级 probable_effect（置信 ≤ 法条二封顶）；
//   · error_beep   ⇒ 触发复核（recheck）—— 判决不动，要求再看一眼；
//   · notification_ding / key_click / silence ⇒ 只记录，不参与判决。
//   视觉「未验证」（unverifiable，指纹退化）不是视觉阴性 —— 音频不得在
//   视觉缺席处制造确定性（Δ-7 同律：证据不可用 ≠ 无变化）。

/** 法条一（W4-8 视觉优先律）：音频证据恒低权于视觉 —— 立法文本见上方注释块 */
export const AUDIO_VISUAL_PRIORITY = true as const;
/** 法条二（W4-8 置信封顶）：音频单通道效果判决的置信硬上限（0.5 < 视觉 1.0） */
export const AUDIO_EVIDENCE_CONFIDENCE_CAP = 0.5 as const;

// W6-2：音频事件类型与净化面已随 channels 分区提取（AudioEventKind/AudioEvent/
// AudioGatedVerdict/sanitizeAudioEvent → actionVerifier.channels.ts，经上方再导出回流）。

/** Ω-2（纯函数）：frameDiff 区域清单 → 动作锚定的 top-3 定位（面积降序） */
export function localizeChange(
  regions: Array<{ x: number; y: number; width: number; height: number }>,
  focus: { x: number; y: number } | null,
  maxRegions = 3,
): Array<{ rect: { x: number; y: number; width: number; height: number }; center: { x: number; y: number }; distance: number | null }> {
  return [...regions]
    .sort((a, b) => (b.width * b.height) - (a.width * a.height))
    .slice(0, maxRegions)
    .map(r => {
      const center = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      const distance = focus
        ? Math.round(Math.hypot(center.x - focus.x, center.y - focus.y) * 1000) / 1000
        : null;
      return { rect: { x: r.x, y: r.y, width: r.width, height: r.height }, center, distance };
    });
}

/** 一次动作后的采集结果（判决的全部感官输入 —— 渲染纯函数化 Φ-3 的地基） */
interface AfterAcquisition {
  afterScreen: string;
  afterRegion: string | null;
  afterBuf: Buffer;
  afterFrameId: number | null;
  afterPhash: string | null;
}


/**
 * 判决渲染（纯感官 → CombinedEffect）：双尺度对比 + 振荡环 + Ω-2 变化定位 +
 * C-1 意图裁决 + Q-2 pHash 佐证。Φ 纪元（Φ-3）从 settleAndVerify 提取为
 * 独立函数 —— 髓鞘通道（actWithEvidence）与旧三段通路共用同一份判决代码，
 * 判决语义的单一真理源。
 */
async function renderVerdict(
  before: BeforeState,
  acq: AfterAcquisition,
  opts: SettleOptions,
  expectation?: IntentExpectation | null,
): Promise<CombinedEffect> {
  const useLegacyBuffers = !!(before.buffer && await sharpAvailable());
  const { afterScreen, afterRegion, afterBuf, afterFrameId, afterPhash } = acq;

  const screen = reportEffect(before.screen, afterScreen, opts.threshold);
  let region: EffectReport | null = null;
  if (before.region && afterRegion) {
    region = reportEffect(before.region, afterRegion, opts.threshold);
  }

  // Δ-7 派生保守律：EffectReport 的 null（指纹退化）**不得**上浮为
  // CombinedEffect.detected —— quantumSense.recordEffect 的调用方契约
  // （src/quantumSense.ts:119-127）由类型系统（纯 boolean）与测试
  // （undefined 直通锁）双重锁死，null 不是合法载体。故 unknown ⇒ 保守 false
  //（绝不当变化采信：不写地标、不焚毁审批令牌、不虚报成功），并携带
  // unverifiable 注记让消费方可区分「未验证」与「判定无变化」。
  const detected = screen.effect_detected === true || region?.effect_detected === true;
  const scale: CombinedEffect['scale'] = screen.effect_detected === true
    ? 'page-level'
    : region?.effect_detected === true ? 'element-level' : 'none';
  // 注记只在「保守 false」时在场：detected=true 时退化通道已被另一通道的
  // 硬证据顶替（无歧义）；detected=false 且有通道为 null 时，false 是降级
  // 保守值而非测量结论 —— 不注记就会与真「无变化」混淆
  const unverifiableParts: string[] = [];
  if (!detected) {
    if (screen.effect_detected === null) unverifiableParts.push(`screen:${screen.unverifiable}`);
    if (region?.effect_detected === null) unverifiableParts.push(`region:${region.unverifiable}`);
  }
  const unverifiable = unverifiableParts.length > 0 ? unverifiableParts.join(';') : undefined;

  // 振荡检测（第六轮）：稳定帧指纹顺手入环，零额外截图
  const oscillation = oscillationTracker.observe(afterScreen, opts.surface ?? before.surface ?? '');

  // ── Ω 纪元（Ω-2）：动作锚定变化定位（旁路义务 —— 失败不毒化判决）──
  // 检测到变化时用服务端 frameDiff 在前后帧上算出变化区域 —— 锚点从
  // 「有没有变化」升级为「变化发生在哪、离我动作的点多远」。模型不必再
  // 调一次 diff_view 才能拿到因果距离。无变化时跳过（无区域可报）；
  // 帧已出环/差分失败 ⇒ undefined（诚实缺席）。
  let changedRegions: CombinedEffect['changedRegions'];
  if (!useLegacyBuffers && detected && before.frameId != null && afterFrameId != null) {
    try {
      const diff = await backend.frameDiff({ frameA: before.frameId, frameB: afterFrameId, annotate: false });
      if (Array.isArray(diff.changed_regions) && diff.changed_regions.length > 0) {
        changedRegions = localizeChange(diff.changed_regions, before.focus);
      }
    } catch { /* 定位是旁路：缺席不毒化双尺度判决 */ }
  }

  // ── C-1 意图裁决（L2 物理证据）：带着预期找证据，而非盲目找不同 ──
  let intent: CombinedEffect['intent'];
  if (expectation && (before.buffer || before.frameId)) {
    const rules = getEnabledPhysicsRules(opts.physicsRules ?? '');
    const rule = rules.get(expectation.kind);
    if (rule) {
      let verdict: PhysicsVerdict;
      try {
        verdict = await rule.check({
          beforeBuf: before.buffer ?? Buffer.alloc(0),
          afterBuf,
          beforeFrameId: before.frameId ?? null,
          afterFrameId,
          focus: before.focus,
          regionRadius: opts.regionRadius,
        });
      } catch (e: any) {
        verdict = { satisfied: false, evidence: `physics rule error: ${e.message}`, notApplicable: true };
      }
      intent = {
        expected: expectation.kind,
        satisfied: verdict.satisfied,
        evidence: verdict.notApplicable
          ? `rule not applicable (${verdict.evidence}); fell back to dual-scale verdict`
          : verdict.evidence,
      };
    } else {
      // 语义/委托类期望或规则被 config 裁剪：不裁决，交给 L0/L1/L3 既有通道
      intent = {
        expected: expectation.kind,
        satisfied: detected,
        evidence: 'no physics rule for this kind; verdict delegated to dual-scale detection',
      };
    }
  }

  // ── Q 纪元（Q-2）：pHash 频谱佐证（旁路义务 —— 失败不毒化判决，诚实缺席）──
  // 语义：前后 pHash 相似度 < 0.9 = 频谱域看到变化；与 dHash 的 detected 同判 ⇒ true
  // 纪元 Ξ（Ξ-D 生产接线）：佐证门读内核注册表 —— verify.phashGate（缺省 0.9，
  // 双读点同键同步）。未注册 ⇒ getOrDefault 回声字面量，逐字节不变。
  const phashGate = kernelRegistry.getOrDefault('verify.phashGate', 0.9);
  let phashCorroborates: boolean | undefined;
  if (afterPhash && before.phash) {
    try {
      const { similarity } = await import('./perceptualHash');
      // pHash 族走 spectralHexToBits（E1：服务端 pHash LSB 打包**同极性**，
      // 只换位序不反相 —— 与 dHash 族 normalizeHash 的反相律不同，勿混用）
      const pb = spectralHexToBits(before.phash ?? '');
      const pa = spectralHexToBits(afterPhash);
      // Δ-7 同律：任一侧 pHash 全零（平坦帧 —— 63 个 AC 系数无离散度，中位阈值
      // 产出零信息指纹）时比对是边界假信号 —— 佐证诚实缺席，绝不当同判采信
      if (!/^0+$/.test(pb) && !/^0+$/.test(pa)) {
        phashCorroborates = (similarity(pb, pa) < phashGate) === detected;
      }
    } catch { phashCorroborates = undefined; }
  } else if (useLegacyBuffers && before.buffer) {
    try {
      const { dualSimilarity } = await import('./perceptualHash');
      const dual = await dualSimilarity(before.buffer, afterBuf);
      phashCorroborates = (dual.phash < phashGate) === detected;
    } catch { phashCorroborates = undefined; }
  }

  // ── W4-8 L4 声学证据（门控旁路）：防御式绝不抛 —— 端口故障 = 证据缺席 ──
  // 端口缺席（opts.audioEvidence 未注入）⇒ 本块整体短路，返回体逐字节不变。
  let audio: AudioEvent | null = null;
  if (opts.audioEvidence) {
    try {
      audio = sanitizeAudioEvent(opts.audioEvidence());
    } catch { audio = null; } // 防御式：证据通道的故障绝不毒化判决主链
  }
  let audioGated: CombinedEffect['audioGated'];
  if (audio && AUDIO_VISUAL_PRIORITY) {
    // 门控前提（法条一）：视觉阴性 = detected=false 且无退化注记。
    //   视觉阳性 ⇒ 音频静默（连门控判决都不产出 —— audioEvent 仍附注）；
    //   视觉未验证（unverifiable）⇒ 不升级（Δ-7 同律：证据不可用 ≠ 无变化）。
    const visualNegative = detected === false && !unverifiable;
    if (visualNegative) {
      if (audio.event === 'success_chime') {
        audioGated = {
          verdict: 'probable_effect',
          event: audio.event,
          // 法条二（置信封顶）：音频单通道升级的置信硬上限 —— 立法不是调参
          confidence: Math.min(audio.confidence, AUDIO_EVIDENCE_CONFIDENCE_CAP),
        };
      } else if (audio.event === 'error_beep') {
        audioGated = {
          verdict: 'recheck',
          event: audio.event,
          confidence: Math.min(audio.confidence, AUDIO_EVIDENCE_CONFIDENCE_CAP),
        };
      }
      // 其余事件（notification_ding / key_click / silence）：只记录不判决
    }
  }

  // ── W5-3（L3 跨机互证）：远程世界变化谓词（旁路义务 —— 失败不毒化判决）──
  // 门控（法条）：视觉阳性（detected=true 且无退化注记）+ 端口在场 + peers
  // 非空，三者齐备才取证 —— 与 W4-8 声学通道的「视觉阴性门控」对称立法。
  // 端口缺席/门控不中 ⇒ 本块整体短路，返回体逐字节不变（兼容铁律）。
  let remote: CombinedEffect['remote'];
  if (typeof opts.remoteEvidence === 'function' && Array.isArray(opts.remotePeers) &&
    opts.remotePeers.length > 0 && detected === true && !unverifiable) {
    const hint = sanitizeRemoteRegion(opts.remoteRegionHint) ?? null; // 非法 hint = 未声明 ⇒ 严格 no-hint
    const perPeer: Array<{ peer: string } & RemoteJudgement> = [];
    for (const rawPeer of opts.remotePeers.slice(0, REMOTE_PEERS_MAX)) {
      if (typeof rawPeer !== 'string' || rawPeer === '') {
        perPeer.push({ peer: '', verdict: 'unverified', overlap: 0, reason: 'bad-peer' });
        continue;
      }
      let change: RemoteChange | null = null;
      let portError = false;
      try {
        change = await opts.remoteEvidence(rawPeer, hint);
      } catch {
        portError = true; // 防御式：证据通道的故障绝不毒化判决主链
      }
      if (portError) {
        perPeer.push({ peer: rawPeer, verdict: 'unverified', overlap: 0, reason: 'port-error' });
        continue;
      }
      const j = judgeRemoteChange(hint, sanitizeRemoteChange(change));
      perPeer.push({ peer: rawPeer, ...j });
    }
    remote = {
      hint,
      perPeer,
      corroborated: perPeer.filter(p => p.verdict === 'corroborated').length,
      unverified: perPeer.filter(p => p.verdict !== 'corroborated').length,
    };
  }

  return {
    detected, screen, region, scale,
    afterBuffer: afterBuf, afterHash: afterScreen, oscillation,
    afterRegionHash: afterRegion, afterRegion2: undefined,
    intent, phashCorroborates, unverifiable, afterFrameId, afterPhash, changedRegions,
    // W4-8：端口缺席 ⇒ 两键均不落（逐字节不变）；在场 ⇒ audioEvent 恒附
    //（null = 已查询无事件/事件形状非法），audioGated 仅门控命中时在场。
    ...(opts.audioEvidence ? { audioEvent: audio, ...(audioGated ? { audioGated } : {}) } : {}),
    // W5-3：门控不中 ⇒ remote 键整体缺席（逐字节不变）；门控命中 ⇒ 旁路互证
    // 报告（只读证据 —— 不改写任何视觉判决字段）。
    ...(remote ? { remote } : {}),
  };
}

/**
 * 动作后统一入口：自适应等待稳定帧，然后双尺度对比。
 * 决策矩阵：全屏变 = page-level；仅区域变 = element-level；都没变 = none（盲点）。
 * C-1：传入 expectation 时，物理规则引擎在双尺度之后追加意图裁决（L2 证据阶梯）。
 *   物理规则命中 ⇒ intent.satisfied 为裁决结论（可与 detected 分歧 —— 变了但不是预期的变化）；
 *   规则不适用/未启用 ⇒ intent 标注 not-applicable，行为回退纯双尺度（零回归）。
 * Φ-2（边缘系统）：settle/maxWait 乘唤醒乘子 —— 受惊多等（唤醒 0 ⇒ 乘子恒 1，逐位回归）。
 */
export async function settleAndVerify(
  before: BeforeState,
  opts: SettleOptions,
  expectation?: IntentExpectation | null,
): Promise<CombinedEffect> {
  const surface = opts.surface ?? before.surface;
  if (before.surface !== surface) {
    throw new Error('Action evidence surface mismatch; capture a fresh baseline on the target surface.');
  }
  const useLegacyBuffers = !surface && !!(before.buffer && await sharpAvailable());
  const settleMul = limbic.settleMultiplier();
  // 纪元 Ξ（Ξ-D 生产接线）× E7（小脑计时）融合：轮询节奏读内核注册表 ——
  // verify.pollMs 覆盖优先，缺席 ⇒ 工具族潜伏节律自适应（冷启动 150ms 与旧
  // 字面量逐位一致）；verify.settleFactor（缺省 4，maxWaitMs = settleMs × 此值）。
  // min 护栏 Math.max(1,…)：0 轮询间隔会退化成忙等、0 倍率会把等待窗直接清零 ——
  // 区间之外的病值就地夹正，未注册 ⇒ 回声缺省，逐字节不变。
  const pollMs = Math.max(1, kernelRegistry.getOrDefault('verify.pollMs', motorTiming.suggestPollMs(opts.tool)));
  const settleFactor = Math.max(1, kernelRegistry.getOrDefault('verify.settleFactor', 4));
  // Keep the polling cadence inside the action's actual deadline. This prevents
  // a learned 150 ms cadence from dominating a short verification budget.
  const maxWaitMs = opts.settleMs * settleFactor * settleMul;
  const deadlinePollMs = Math.min(pollMs, Math.max(1, maxWaitMs));

  let acq: AfterAcquisition;

  if (useLegacyBuffers) {
    if (opts.adaptive) {
      const stable = await waitForStableFrame(deadlinePollMs, maxWaitMs);
      acq = { afterScreen: stable.hash, afterRegion: null, afterBuf: stable.buffer, afterFrameId: null, afterPhash: null };
    } else {
      await sleep(opts.settleMs * settleMul);
      const buf = await system.captureScreen();
      acq = { afterScreen: await dhash(buf), afterRegion: null, afterBuf: buf, afterFrameId: null, afterPhash: null };
    }
    if (before.region && before.focus && opts.regionRadius > 0) {
      acq.afterRegion = await regionDhash(acq.afterBuf, before.focus.x, before.focus.y, opts.regionRadius);
    }
  } else {
    // D-5 路径。Ψ-1（脊髓反射下沉）：稳定轮询下沉服务端 —— 一次往返 =
    // 稳定等待 + 最终证据帧（dhash/phash/region_dhash/frame_id 同帧携带），
    // 旧拓扑的 N 次轮询 + 1 次终帧捕获（N+1 次跨进程往返）坍缩为 1 次。
    // 旧服务（<0.6.0）/端点缺席 ⇒ 诚实回退客户端轮询 + 独立终帧捕获（零回归）。
    // E7（小脑计时）：首查间隔随工具族潜伏节律自适应（冷启动 150ms 与旧字面量
    // 逐位一致）；Ψ-1 的 elapsed_ms 是免费同纪元节律样本，无需任何额外截图。
    const wantRegion = before.region && before.focus && opts.regionRadius > 0 && before.focus
      ? { x: before.focus.x, y: before.focus.y, r: opts.regionRadius } : undefined;
    const keepFrame = !!before.frameId || !!expectation;
    let spinalFinal = false;
    if (opts.adaptive) {
      let spinal: backend.StableWaitResult | null = null;
      if (!surface && backend.spinalReflexAvailable()) {
        try {
          spinal = await backend.waitStable({
            pollMs,
          maxWaitMs,
            tolerance: noiseCalibrator.stableTolerance(),
            wantRegionHash: wantRegion ?? null,
            keepFrame,
          });
        } catch { spinal = null; } // 版本偏斜/端点缺席 —— 诚实回退客户端循环
      }
      if (spinal) {
        if (spinal.stable) {
          // E5 噪声底样本流不断供 + E7 节律回喂 —— 脊髓带回的观测照常记账
          noiseCalibrator.record(spinal.stableDistance ?? 0);
          motorTiming.observe(opts.tool, spinal.elapsedMs);
          spinalFinal = true; // 稳定帧即证据帧 —— 第二次捕获往返免除
        }
        acq = {
          afterScreen: spinal.dhash ? normalizeHash(spinal.dhash) : '',
          afterRegion: spinal.regionDhash ? normalizeHash(spinal.regionDhash) : null,
          afterBuf: Buffer.alloc(0),
          afterFrameId: spinal.frameId,
          afterPhash: spinal.phash ?? null,
        };
      } else {
        const stable = await waitForStableHash(deadlinePollMs, maxWaitMs, surface);
        acq = {
          afterScreen: stable.hash,
          afterRegion: null,
          afterBuf: Buffer.alloc(0),
          afterFrameId: stable.frameId,
          afterPhash: null,
        };
        if (stable.stable) motorTiming.observe(opts.tool, stable.elapsedMs);
      }
    } else {
      await sleep(opts.settleMs * settleMul);
      acq = { afterScreen: '', afterRegion: null, afterBuf: Buffer.alloc(0), afterFrameId: null, afterPhash: null };
    }
    if (!spinalFinal) {
      const finalCap = await backend.captureProcessed({
        format: 'jpeg', quality: 60, maxWidth: 1440,
        wantHashes: true,
        ...(surface ? { surface } : {}),
        wantRegionHash: wantRegion,
        // Ω-2：前帧在环 ⇒ 终帧也入环（frameDiff 定位需要成对帧）；物理规则同需求
        keepFrame,
      });
      if (surface && finalCap.surface !== surface) {
        throw new Error('Action evidence capture returned a different surface than requested.');
      }
      // ΠΑΝ-32（终帧同帧原子采用律）：afterHash 与 afterFrameId 必须来自**同一次
      // 采集**—— afterFrameId 是下游物理规则/语义锚的服务端帧环引用（frame_stats/
      // frame_rowmeans 按 id 取行统计），配对错位 = 用另一帧的统计检验这一帧的
      // 判决。旧实现逐字段独立覆盖：终帧带 dhash 无 frameId 时产出「hash 来自终
      // 帧、frameId 来自稳定环」的跨帧错配对；终帧带 frameId 无 dhash 时反向错配
      // （hash 留稳定帧、frameId 跳终帧）；且终帧 dhash 无条件顶替还会作废稳定轮
      // 询的「已稳定」保证（稳定检测与终帧之间动画可已重启，运动被当效果）。
      // 修法：终帧哈希只在两种情形下被采纳 —— ① 携带同帧 frameId（原子元组）；
      // ② 本就无稳定配对可错位（非自适应路径，afterFrameId 起点为 null，采用后
      // 帧环引用诚实缺席而非错配）。区域指纹/pHash/buffer 无帧环引用面，维持
      // 逐字段采用（行为兼容）。脊髓终帧（spinalFinal）免采 —— 其 hash/frameId
      // 由服务端同锁同帧携带，配对纪律天然成立。
      const finalFrameId = typeof finalCap.frameId === 'number' ? finalCap.frameId : null;
      if (finalCap.dhash && (finalFrameId !== null || !opts.adaptive)) {
        acq.afterScreen = normalizeHash(finalCap.dhash);
        acq.afterFrameId = finalFrameId !== null ? finalFrameId : acq.afterFrameId;
      }
      acq.afterPhash = finalCap.phash ?? null;
      acq.afterRegion = finalCap.regionDhash ? normalizeHash(finalCap.regionDhash) : acq.afterRegion;
      acq.afterBuf = finalCap.buffer ?? Buffer.alloc(0);
    }
  }

  return renderVerdict(before, acq, opts, expectation);
}

// Only pre-dispatch unsupported may fall back; uncertain execution must propagate errors to prevent duplicate input.
export async function actWithEvidence(
  verb: 'click_mouse' | 'scroll_page' | 'press_hotkey' | 'type_text' | 'drag_mouse',
  params: Record<string, unknown>,
  focus: { x: number; y: number } | null,
  opts: SettleOptions,
  expectation?: IntentExpectation | null,
  region2?: { x: number; y: number } | null,
  expectedGeometry?: ExpectedScreenGeometry,
  dispatchGuard?: (effectiveKeys: readonly string[]) => Promise<void | string | undefined>,
  onDispatchBoundary?: () => void,
): Promise<{ before: BeforeState; effect: CombinedEffect; receipt: Record<string, unknown> } | null> {
  const wide = verb === 'type_text' || verb === 'drag_mouse';
  if (wide ? !backend.wideMyelinAvailable() : !backend.myelinAvailable()) return null;
  const maxWaitMs = Math.round(
    opts.settleMs * Math.max(1, kernelRegistry.getOrDefault('verify.settleFactor', 4)) * limbic.settleMultiplier(),
  );
  // Python /v1/action accepts 10–10000ms; unsupported budgets must fall back before any world write.
  if (maxWaitMs < ATOMIC_ACTION_MIN_WAIT_MS || maxWaitMs > ATOMIC_ACTION_MAX_WAIT_MS) return null;
  const wantRegion = focus && opts.regionRadius > 0
    ? { x: focus.x, y: focus.y, r: opts.regionRadius } : null;
  const wantRegion2 = region2 && opts.regionRadius > 0
    ? { x: region2.x, y: region2.y, r: opts.regionRadius } : null;
  const validHotkeyParams = verb !== 'press_hotkey' || (
    Array.isArray(params.keys)
    && params.keys.length > 0
    && params.keys.every(key => typeof key === 'string' && key.length > 0)
  );
  // Resolve focus and identity only after acquiring the same lane as legacy inputs.
  const ev = await serialize(async () => {
    const expectedEffectiveKeys = validHotkeyParams && verb === 'press_hotkey'
      ? await system.effectiveHotkeyKeys(params.keys as string[])
      : undefined;
    const expectedWindowId = dispatchGuard && validHotkeyParams
      ? await dispatchGuard(expectedEffectiveKeys ?? [])
      : undefined;
    const paramsWindowId = params.expected_window_id;
    if ((expectedWindowId !== undefined && typeof expectedWindowId !== 'string')
        || (paramsWindowId !== undefined && typeof paramsWindowId !== 'string')) {
      throw new Error('[action-verifier] expected window identity must be a string');
    }
    if (expectedWindowId !== undefined && paramsWindowId !== undefined && expectedWindowId !== paramsWindowId) {
      throw new Error('[action-verifier] conflicting expected window identities');
    }
    const windowId = expectedWindowId ?? paramsWindowId;
    if (windowId !== undefined && verb !== 'click_mouse' && verb !== 'type_text'
        && verb !== 'drag_mouse' && verb !== 'press_hotkey') {
      throw new Error('[action-verifier] expected window identity is only valid for click_mouse, type_text, drag_mouse, or press_hotkey');
    }
    if (windowId !== undefined && typeof params.surface === 'string' && params.surface.startsWith('android:')) {
      throw new Error('[action-verifier] Android actions cannot inherit host window identity');
    }
    checkInputTime();
    onDispatchBoundary?.();
    return backend.atomicAction({
      verb,
      params,
      // D-G98（遍历 P2-01）：与 settleAndVerify 同律 —— 轮询节奏读内核键
      // verify.pollMs（覆盖优先），缺席 ⇒ 工具族潜伏节律自适应（回声字面量，
      // 逐字节不变）。旧实现只读 motorTiming 节律 ⇒ 该旋钮对髓鞘通道失灵。
      // Audit anchor: pollMs: Math.max(1, kernelRegistry.getOrDefault('verify.pollMs', motorTiming.suggestPollMs(opts.tool)))
      pollMs: Math.min(
        Math.max(1, kernelRegistry.getOrDefault('verify.pollMs', motorTiming.suggestPollMs(opts.tool))),
        Math.max(1, maxWaitMs),
      ),
      maxWaitMs,
      tolerance: noiseCalibrator.stableTolerance(),
      wantRegionHash: wantRegion,
      wantRegionHash2: wantRegion2,
      keepFrame: true,
      ...(expectedEffectiveKeys !== undefined ? { expectedEffectiveKeys } : {}),
      ...(expectedGeometry !== undefined ? { expectedGeometry } : {}),
      ...(windowId !== undefined ? { expectedWindowId: windowId } : {}),
    });
  });
  if (ev.after.stable) {
    noiseCalibrator.record(ev.after.stableDistance ?? 0);
    motorTiming.observe(opts.tool, ev.after.elapsedMs);
  }
  const before: BeforeState = {
    screen: ev.before.dhash ? normalizeHash(ev.before.dhash) : '',
    phash: ev.before.phash ?? null,
    region: ev.before.regionDhash ? normalizeHash(ev.before.regionDhash) : null,
    focus,
    buffer: undefined,
    frameId: ev.before.frameId,
  };
  const effect = await renderVerdict(before, {
    afterScreen: ev.after.dhash ? normalizeHash(ev.after.dhash) : '',
    afterRegion: ev.after.regionDhash ? normalizeHash(ev.after.regionDhash) : null,
    afterBuf: Buffer.alloc(0),
    afterFrameId: ev.after.frameId,
    afterPhash: ev.after.phash ?? null,
  }, opts, expectation);
  effect.afterRegion2 = wantRegion2 && ev.after.regionDhash2
    ? normalizeHash(ev.after.regionDhash2) : null;
  return { before, effect, receipt: ev.receipt };
}
