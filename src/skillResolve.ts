// src/skillResolve.ts
// Λ 纪元（Λ-1 锚点化技能 · M2 战役忆-1）：技能步从「绝坐标宏」升格为「到时重算的策略」。
//
// 学术依据：状态接地在线技能学习（arXiv:2606.04391：以 UI 状态为技能触发
// 条件）；Mem^p（arXiv:2508.06433 双粒度程序记忆）；SkillWeaver（参数化
// API 化）。旧形态的债：技能 = 绝坐标回放宏，UI 漂移即失效（可靠度衰减是
// 被动免疫，不是主动重锚）。v2 两件兵器：
//   · 选择器（selector）：click 步携带 findText —— 回放时经 OCR 到时重算
//     坐标（+offset 微调），窗口位移/分辨率变化从「技能失效」变成「重锚成功」；
//   · 参数槽（{{slot:name}}）：args 中的占位符在 run_skill 时由 params 绑定
//     —— 同一技能跨任务复用（「保存为 X」的 X 是参数不是数据）。
//
// 零回归律：无 selector 且无槽占位的步逐位透传（resolved=true，args 不动）；
// v1 技能（旧格式）自动兼容 —— selector/slots 是可选字段。
// 纯函数岛纪律：resolveStep 依赖全注入（locate 槽测试注入桩）。

import { clampUnit as clamp01 } from './dialects/numbers';
import type { SkillStep, StepSelector } from './skillLibrary';

/** 槽占位符：{{slot:name}}（value 内可嵌入 —— "保存 {{slot:filename}}.txt"） */
export const SLOT_PATTERN = /\{\{slot:([A-Za-z0-9_]+)\}\}/g;

export interface ResolveCtx {
  /** 文字 → 归一化中心（缺省由 run_skill 组合根注入 OCR 定位；测试注入桩） */
  locate?: (needle: string) => Promise<{ x: number; y: number } | null>;
  /** 参数槽绑定（run_skill 的 params_json 解析产物） */
  slots?: Record<string, string>;
}

export interface ResolvedStep {
  tool: string;
  args: Record<string, any>;
  /** 全部解析成功（无待解析项也算成功 —— 透传） */
  resolved: boolean;
  /** 解析审计（哪枚坐标被重锚、哪个槽被绑定/缺席 —— 进 execution_log） */
  notes: string[];
}

/** 深走 args 绑定槽占位（字符串内嵌替换；非字符串叶原样） */
function bindSlotsDeep(value: unknown, slots: Record<string, string> | undefined, bound: string[], missing: string[]): unknown {
  if (typeof value === 'string') {
    return value.replace(SLOT_PATTERN, (_m, name: string) => {
      const v = slots?.[name];
      if (v === undefined) {
        missing.push(name);
        return _m; // 缺席占位保留原样（调用方按 resolved=false 处置）
      }
      bound.push(name);
      return v;
    });
  }
  if (Array.isArray(value)) return value.map(v => bindSlotsDeep(v, slots, bound, missing));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = bindSlotsDeep(v, slots, bound, missing);
    return out;
  }
  return value;
}

/**
 * 技能步 v2 解析（选择器重锚 + 槽绑定）。
 *   · 无 selector/槽 ⇒ 逐位透传（零回归）；
 *   · selector 只对 click_mouse 生效（v1 立法面；drag 的双坐标重锚后续批次）；
 *   · locate 缺席/落空 ⇒ resolved=false + note（诚实失败：重锚不成不硬点）。
 */
export async function resolveStep(
  step: SkillStep,
  ctx: ResolveCtx = {},
): Promise<ResolvedStep> {
  const notes: string[] = [];
  // D-G94：成败走显式标志。notes 是审计面（自由文本 —— 选择器文案/槽名可自带
  // 'FAILED'/'MISSING' 字样），旧律扫注记字样反推成败 ⇒「Show FAILED tests」按钮
  // 成功重锚、slot:MISSING_count 成功绑定都被冤判失败（步被 SKIPPED、技能可靠度
  // 冤枉衰减）。文案逐字节不变，只是不再兼任裁决依据。
  let failed = false;

  // ① 槽绑定
  const bound: string[] = [];
  const missing: string[] = [];
  const args = bindSlotsDeep(step.args ?? {}, ctx.slots, bound, missing) as Record<string, any>;
  if (bound.length > 0) notes.push(`slots bound: ${bound.join(',')}`);
  if (missing.length > 0) {
    notes.push(`slots MISSING: ${missing.join(',')} (bind via run_skill params_json)`);
    failed = true;
  }

  // ② 选择器重锚（click_mouse 专属 —— v1 立法面）
  let finalArgs = args;
  const sel: StepSelector | undefined = step.selector;
  if (sel?.findText) {
    if (step.tool !== 'click_mouse') {
      notes.push(`selector ignored for ${step.tool} (v1: click_mouse only)`);
    } else if (!ctx.locate) {
      notes.push('selector present but no locator wired (honest: cannot re-anchor)');
      failed = true;
    } else {
      const hit = await ctx.locate(sel.findText);
      if (!hit) {
        notes.push(`re-anchor FAILED: "${sel.findText.slice(0, 30)}" not found on screen (UI drifted beyond text)`);
        failed = true;
      } else {
        const x = clamp01(hit.x + (sel.offset?.x ?? 0));
        const y = clamp01(hit.y + (sel.offset?.y ?? 0));
        finalArgs = { ...args, x, y };
        notes.push(`re-anchored "${sel.findText.slice(0, 30)}" → (${x.toFixed(3)}, ${y.toFixed(3)})`);
      }
    }
  }

  return { tool: step.tool, args: finalArgs, resolved: !failed, notes };
}

/** 步是否携带 v2 特征（选择器或槽占位）—— 诱导面/展示面的判定单源 */
export function isV2Step(step: SkillStep): boolean {
  const hasSelector = !!step.selector?.findText;
  const raw = JSON.stringify(step.args ?? {});
  const hasSlot = new RegExp(SLOT_PATTERN.source).test(raw);
  return hasSelector || hasSlot;
}
