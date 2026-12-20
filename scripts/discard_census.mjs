#!/usr/bin/env node
// scripts/discard_census.mjs — ΑΚΜΗ-5（死输出普查）：「计算了却丢弃」缺陷族的机械免疫。
//
// 缺陷族史（fusion 纪元 #22-#38，26+ 例）：producer 接口的字段被算出、被测试
// 钉死，却在工具消费面**零引用**（EvolutionReport.weightAdjustments、
// SelfAuditReport.findings/advice、SpatialDisplacement 信息视图三键、
// DreamRankEntry.expectationMet、CombinedEffect.unverifiable、swarm federatedSkills
// …）—— 每一例都靠人肉 triage 才发现。本普查把该 triage 铸成常设 verify 闸：
//
//   注册表（scripts/discard-census.registry.json）：producer 接口 → 字段 → 消费面
//   （glob 列表）。普查 = 每个在册字段须在消费面文件中至少出现一次
//   `.<field>` 成员访问（读源码文本，零执行；注释与字符串字面量不算消费）。
//   豁免册（scripts/discard-census.exemptions.json）：`<Interface>.<field>` 键 +
//   理由 —— 有意为内部/测试面/暂缓消费的字段显式登记，不静默漏网。
//
// 红律：在册字段消费面零引用 ⇒ exit 1（verify 链断）—— 该缺陷族从「人肉发现」
// 升格为「机械灭绝」。新增字段进注册表 = 一行 JSON；删消费引用 = 闸红（除非豁免）。
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY_PATH = path.join(ROOT, 'scripts', 'discard-census.registry.json');
const EXEMPTIONS_PATH = path.join(ROOT, 'scripts', 'discard-census.exemptions.json');

const DEFAULT_CONSUMERS = ['src/tools/**/*.ts', 'src/index.ts'];

/** 递归收集 glob（`**` 任意深度 / `*` 单段通配；只收 .ts）。防御式：读不到即跳过。
 *  实现：首字面段定根，整树走 .ts 文件，相对路径对 glob 编译正则全匹配。 */
export function collectSources(glob) {
  const norm = String(glob).replace(/\\/g, '/');
  const segs = norm.split('/').filter(Boolean);
  // 段自携分隔符拼接：`**` 自带「零或多个整段」（零目录形态也命中）；
  // 字面段尾随 '/'，末段的 '/' 剥除。
  const quoted = (seg) => seg.replace(/[.+?^${}()|[\]]/g, '\\$&').replace(/\*/g, '[^/]*') + '/';
  let pattern = '';
  for (const seg of segs) pattern += seg === '**' ? '(?:[^/]+/)*' : quoted(seg);
  pattern = pattern.replace(/\/$/, '');
  const rx = new RegExp('^' + pattern + '$');
  const rootSeg = segs[0] === '**' ? '' : segs[0];
  const rootDir = rootSeg ? path.join(ROOT, rootSeg) : ROOT;
  const out = [];
  const walk = (dir) => {
    let entries;
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e);
      let st;
      try { st = statSync(full); } catch { continue; }
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && e.endsWith('.ts')) {
        const rel = path.relative(ROOT, full).replace(/\\/g, '/');
        if (rx.test(rel)) out.push(full);
      }
    }
  };
  walk(rootDir);
  return out;
}

/** 消费判定：源码文本中存在 `.<field>` 成员访问（词边界）。注释行（// 与 *）
 *  与字符串字面量里的提及不算消费 —— census 面向机读面/变量流。
 *  ΠΑΛΙΓΓΕΝΕΣΙΑ 遍历 P1 清偿（带 B10）：旧版只剥注释不剥字符串 —— 头注宣称
 *  「字符串不算消费」而 `'… .field …'` 字面量可满足判定（执法面可绕过）；
 *  现同律剥引号域（跨行模板串的单行残留仍可漏剥 —— 已知限界，如实注记）。 */
export function fieldConsumed(sources, field) {
  const re = new RegExp(`\\.${field}\\b`);
  for (const f of sources) {
    let text;
    try { text = readFileSync(f, 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      const code = line
        .replace(/\/\/.*$/, '')
        .replace(/^\s*\*/, '')
        .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
        .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
        .replace(/`(?:[^`\\\n]|\\.)*`/g, '``');
      if (re.test(code)) return true;
    }
  }
  return false;
}

/** 主检查：注册表 × 豁免册 ⇒ 违例清单（消费面零引用且未豁免）。
 *  字段级 `allOf: true` ⇒ **每个**消费 glob 都须各自命中（孪生同律执法 ——
 *  双孪生只改一处即红，#32「两处同改」立法的机械面）；缺省 ⇒ 并集语义
 *  （任一消费面命中即可）。 */
export function runCensus(registryJson, exemptionsJson) {
  const envelope = JSON.parse(registryJson);
  const registry = Array.isArray(envelope) ? envelope : (envelope.entries ?? []);
  const exemptions = JSON.parse(exemptionsJson);
  const violations = [];
  for (const entry of registry) {
    for (const f of entry.fields ?? []) {
      const key = `${entry.interface}.${f.name}`;
      if (exemptions[key] !== undefined) continue;
      const globs = f.consumers ?? DEFAULT_CONSUMERS;
      if (f.allOf === true) {
        const missing = globs.filter((g) => !fieldConsumed(collectSources(g), f.name));
        if (missing.length > 0) {
          violations.push({ key, producer: entry.producer, field: f.name, consumers: missing, allOf: true });
        }
      } else {
        const sources = [...new Set(globs.flatMap((g) => collectSources(g)))];
        if (!fieldConsumed(sources, f.name)) {
          violations.push({ key, producer: entry.producer, field: f.name, consumers: globs });
        }
      }
    }
  }
  return violations;
}

function main() {
  const registryJson = readFileSync(REGISTRY_PATH, 'utf8');
  const exemptionsJson = readFileSync(EXEMPTIONS_PATH, 'utf8');
  const violations = runCensus(registryJson, exemptionsJson);
  const envelope = JSON.parse(registryJson);
  const registry = Array.isArray(envelope) ? envelope : (envelope.entries ?? []);
  const exemptions = JSON.parse(exemptionsJson);
  const totalFields = registry.reduce((n, e) => n + (e.fields?.length ?? 0), 0);
  if (violations.length > 0) {
    console.error(`[discard_census] FAIL — ${violations.length} 个在册字段消费面零引用（「计算了却丢弃」缺陷族复发）：`);
    for (const v of violations) {
      const scope = v.allOf === true ? `（孪生同律：以下消费面缺引用 ${v.consumers.join(', ')}）` : `（消费面 ${v.consumers.join(', ')}）`;
      console.error(`  - ${v.key}（producer ${v.producer}）${scope}`);
    }
    console.error('  修法：把字段透传进消费面锚点/机读面；或确属内部面 ⇒ scripts/discard-census.exemptions.json 登记理由。');
    process.exit(1);
  }
  const exemptionCount = Object.keys(exemptions).filter((k) => !k.startsWith('_')).length;
  console.log(`[discard_census] OK — ${totalFields} 个在册字段全部有消费面引用；豁免 ${exemptionCount} 条（有理由登记）。`);
}

// 直接执行（非 import）才跑 main
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
