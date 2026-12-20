// src/prov.ts
// 安-4（M3）：审计链的标准化溯源面 —— W3C PROV 映射 + 请求键。
//
// 学术依据：PROV-AGENT（arXiv 2025-08：基于 W3C PROV 的 agent 溯源统一
// 本体）；AgentRR（arXiv 2025-05）+ 确定性重放形式化（2026：请求键匹配
// K(s) + 不变式 ⇒ 重放可被证明）——「审计链兼任可复现回归测试」的钥匙。
//
// 两件兵器：
//   ① journalToProv：哈希链条目 → PROV-JSON 文档（entity = 世界观察锚，
//      activity = 工具动作，wasGeneratedBy = 动作产出的链上条目，
//      wasDerivedFrom = 哈希链的前驱关系）。外部取证工具（PROV 消费生态）
//      从此可读我们的链 —— IETF agent-audit-trail 对话的现成输入。
//   ② requestKey：动作请求的确定性键（sha256(tool + canonical(args))）——
//      同键请求 = 可缓存/可确定性重放的同一物理请求。v1 落在 journal 条目
//      上（审计可见），响应缓存面是后续纪元（诚实分期）。
//
// 纯函数、零依赖、确定性（canonical 键排序与 journal 同律）。

import { createHash } from 'node:crypto';
import type { JournalEntry } from './journal';
// ΠΑΝ-49 单源收编（融合缝补全）：请求键的稳定序列化改用 dialects 单源 canonicalJson。
// 此前 prov 自持一份无守卫 canonical（真环/超深无限递归栈溢出、BigInt 硬拒抛出），
// 与 journal/notary 的 ΝΩ-24 守卫形态漂移 —— journal.append 铸请求键时病态 args
// 在防御域外炸出击穿观察位。收编后全库同律：环/超深 ⇒ 哨兵（确定性稳定），BigInt
// 照实抛（由 journal.append 的防御 catch 降级为安全字符串）。
import { canonicalJson } from './dialects';

/** 动作请求键：sha256(tool + canonical(args)) —— AgentRR K(s) 的工程形态 */
export function requestKey(tool: string, args: Record<string, unknown> = {}): string {
  return createHash('sha256').update(`${tool}\u0000${canonicalJson(args)}`).digest('hex').slice(0, 32);
}

/**
 * W3C PROV-JSON 文档（https://www.w3.org/Submission/prov-json/，#59 标准符合性）：
 *   entity/activity = 按标识符索引的**对象映射**（§3.1.1/§3.1.3，非数组）；
 *   wasGeneratedBy/wasDerivedFrom = 按关系 id 索引的**对象映射**（§3.2），无显式
 *   id 的关系铸 blank-node id（_:，§2.1 —— PROV-JSON 关系 id 恒必需）。
 * 官方 schema 顶层 additionalProperties:false ⇒ 文档**不含任何非标准键**；溯源摘要
 * 另由 provSummary 提供（工具输出面 Token 纪律，非 PROV 数据模型成员）。
 */
export interface ProvDocument {
  prefix: Record<string, string>;
  entity: Record<string, Record<string, unknown>>;
  activity: Record<string, Record<string, unknown>>;
  wasGeneratedBy: Record<string, Record<string, unknown>>;
  wasDerivedFrom: Record<string, Record<string, unknown>>;
}

/** 溯源摘要（工具输出面 —— Token 纪律；非 PROV 文档成员） */
export interface ProvSummary {
  entries: number; actions: number; markers: number; derivedEdges: number;
}

const MARKERS = new Set([
  'AGENT_BEGIN', 'AGENT_END', 'ENV_SHAPED', 'SENSE_SHIFT', 'GUARD_BLOCKED',
  'TAINT_SUSPECT', 'AUDIT_PRE', 'AGENT_NOTE', 'GUARD_PROBE', 'SANDBOX_HOST_REPLAY',
  'ACTION_LIFECYCLE',
  'ACTION_LIFECYCLE_EVENT',
  'INPUT_HOLD_EVENT',
  'ACTION_COMPENSATION',
]);

/** 链摘要（entries/actions/markers/derivedEdges）—— 与 journalToProv 同一 MARKERS 闭集 */
export function provSummary(entries: readonly JournalEntry[]): ProvSummary {
  const actions = entries.filter(e => !MARKERS.has(e.tool)).length;
  return {
    entries: entries.length,
    actions,
    markers: entries.length - actions,
    derivedEdges: Math.max(0, entries.length - 1),
  };
}

/**
 * 哈希链 → W3C PROV-JSON（纯函数，#59 标准符合性）：
 *   entity          = 每条链上条目（dsh:e<i> 键，携带 hash/status/tool/reqKey 属性）
 *   activity        = 动作类条目的执行活动（dsh:a<i> 键，prov:type = dsh:ToolAction）
 *   wasGeneratedBy  = 条目由其活动产出（_:wGB<i> 键；标记条目无活动 —— 系统事件非动作）
 *   wasDerivedFrom  = 哈希链前驱（_:wDF<i> 键，entry_i derivedFrom entry_{i-1} ——
 *                     防篡改结构在 PROV 语义下的等价表达）
 * 属性值俱字符串（W3C attributeValues 不含 null ⇒ 缺席属性省略而非置 null）。
 */
export function journalToProv(entries: readonly JournalEntry[]): ProvDocument {
  const entity: ProvDocument['entity'] = {};
  const activity: ProvDocument['activity'] = {};
  const wasGeneratedBy: ProvDocument['wasGeneratedBy'] = {};
  const wasDerivedFrom: ProvDocument['wasDerivedFrom'] = {};

  entries.forEach((e, i) => {
    const eid = `dsh:e${i}`;
    entity[eid] = {
      ...(e.hash ? { 'dsh:hash': e.hash } : {}),
      'dsh:tool': e.tool,
      'dsh:status': e.status,
      ...(e.reqKey ? { 'dsh:reqKey': e.reqKey } : {}),
      ...(e.observe ? { 'dsh:observe': e.observe.slice(0, 80) } : {}),
    };
    if (!MARKERS.has(e.tool)) {
      const aid = `dsh:a${i}`;
      const time = new Date(e.ts).toISOString();
      activity[aid] = { 'prov:type': 'dsh:ToolAction', 'prov:startTime': time };
      wasGeneratedBy[`_:wGB${i}`] = { 'prov:entity': eid, 'prov:activity': aid, 'prov:time': time };
    }
    if (i > 0) {
      wasDerivedFrom[`_:wDF${i}`] = { 'prov:usedEntity': `dsh:e${i - 1}`, 'prov:generatedEntity': eid };
    }
  });

  return {
    prefix: { dsh: 'urn:dsh:computer-use:' },
    entity, activity, wasGeneratedBy, wasDerivedFrom,
  };
}
