// test/w8.arch.test.ts
// W8-B4（任务二：包级循环依赖破除）架构执法测试 —— 源码级文本断言（w6r 源码
// 取证先例：readFileSync + assert.match/doesNotMatch）+ 装配运行时验证：
//   ① canaryLogic.ts（纯逻辑区）对 autonomy 包零 import —— 三张认识论面
//      （adviseAction / costPriorOfCall / scoreOptions 包装）全部改经
//      CanaryEpistemicPorts 端口注入，由 canaryGuard 装配时喂参；
//   ② autoPilot.ts 对 tools 侧会话实现零 import —— steer 会话工厂经
//      bindSteerSessionFactory 晚绑定注册器注入（steerTools 装载即注册）；
//   ③ autonomy 包全域对 '../tools' 零 import（tools↔autonomy 环彻底断开 ——
//      依赖方向恒 tools/guards → autonomy 单向）；
//   ④ 装配运行时验证：装载 steerTools/canaryGuard 的进程里注册位非空；
//   ⑤ 判据证伪面接线在册：autoPilot 源内 evaluateCriteria 消费点（⑧′）存在。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
// 装载即注册的两侧装配面（运行时验证用）
import '../src/tools/steerTools.ts';
import '../src/guards/canaryGuard.ts';
import { boundSteerSessionFactory } from '../src/autonomy/autoPilot.ts';
import { boundCanaryEpistemicPorts } from '../src/guards/canaryLogic.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 源码取证读取（w6r 先例同法） */
function srcOf(rel: string): string {
  return readFileSync(join(ROOT, 'src', rel), 'utf8');
}

// ─── ① canaryLogic：纯逻辑区对 autonomy 零 import（含 type import —— 文本级禁绝） ───

test('W8-架构①: canaryLogic.ts 无任何 autonomy 包 import —— 认识论面全经端口注入', () => {
  const src = srcOf('guards/canaryLogic.ts');
  assert.doesNotMatch(src, /autonomy\//, 'canaryLogic 源内不得出现指向 autonomy 包的路径（import/type 均禁）');
  assert.match(src, /export interface CanaryEpistemicPorts/, '端口契约在册');
  assert.match(src, /export function bindCanaryEpistemicPorts/, '注册器在册');
});

test('W8-架构①′: canaryGuard.ts 是生产装配点 —— 模块装载即喂入三张真身', () => {
  const src = srcOf('guards/canaryGuard.ts');
  assert.match(src, /from '\.\.\/autonomy\/uncertainty'/, '装配点合法持有 autonomy 依赖边（单向）');
  assert.match(src, /bindCanaryEpistemicPorts\(\{/, '装载即注册（生产面喂参）');
  assert.match(src, /adviseAction,\s*\n?\s*costPriorOfCall,\s*\n?\s*predictEffects:/, '三张面齐喂');
  // 运行时验证：本测试进程装载了 canaryGuard ⇒ 注册位非空
  assert.notEqual(boundCanaryEpistemicPorts(), null, '注册位已绑定生产面');
  assert.equal(typeof boundCanaryEpistemicPorts()!.adviseAction, 'function');
});

// ─── ② autoPilot：对 tools 侧会话实现零 import（晚绑定注册器破环） ───

test('W8-架构②: autoPilot.ts 无 tools 侧会话实现 import —— 工厂经注册器注入', () => {
  const src = srcOf('autonomy/autoPilot.ts');
  assert.doesNotMatch(src, /steerTools/, 'autoPilot 源内不得出现会话实现模块名（静态/动态 import 均禁）');
  assert.match(src, /export function bindSteerSessionFactory/, '晚绑定注册器在册');
  assert.match(src, /export interface PilotSteerSession/, '结构端口契约在册');
});

test('W8-架构②′: steerTools.ts 装载即注册生产工厂 —— 注册位运行时验证', () => {
  const src = srcOf('tools/steerTools.ts');
  assert.match(src, /bindSteerSessionFactory\(createSteerSession\)/, '装载即注册（生产真身）');
  assert.notEqual(boundSteerSessionFactory(), null, '本测试进程（已装载 steerTools）注册位非空');
});

// ─── ③ autonomy 包全域对 '../tools' 零 import（环彻底断开） ───
// ΠΑΝ-56（宏执行入宪）窄白名单：tools/actionGate 是 F1 波（ΠΑΝ-12/14）确立的
// **纯判定闭集事实源**（ActionKind 物理写通道宇宙 + assertActionAllowed 纯函数），
// 其依赖面（riskGate/fuzzy/approval/focusTracker/system.hotkeyPolicy）零 autonomy
// 回依赖 —— runtime.ts 的宏步闸 import 它不构成环。白名单执法面收窄到该文件
// 本体（再分发桶/其他 tools 模块仍一律禁止）—— 宏的内部键鼠操作自此与直接
// 点击同过一道闸（C1-4 高-1 修复的立法前提）。
const ARCH_TOOLS_WHITELIST: ReadonlySet<string> = new Set(['../tools/actionGate']);

test('W8-架构③: autonomy 包全域无 ../tools import —— tools↔autonomy 双向依赖已破（ΠΑΝ-56 白名单：actionGate 纯判定面）', () => {
  const dir = join(ROOT, 'src', 'autonomy');
  const files = readdirSync(dir).filter(f => f.endsWith('.ts'));
  assert.ok(files.length > 0, 'autonomy 包在册');
  const offenders: string[] = [];
  for (const f of files) {
    const text = readFileSync(join(dir, f), 'utf8');
    const specs = [...text.matchAll(/from ['"](\.\.\/tools\/[^'"]+)['"]/g)].map(m => m[1]);
    for (const spec of specs) {
      if (!ARCH_TOOLS_WHITELIST.has(spec)) offenders.push(`${f} → ${spec}`);
    }
  }
  assert.deepEqual(offenders, [], `以下文件仍反向 import tools（白名单外）：${offenders.join(', ')}`);
});

// ─── ④ 判据证伪面接线在册（任务一与 autoPilot 的缝合点） ───

test('W8-架构④: autoPilot ⑧′ 消费 criteriaEval —— 正反判据同帧证真与撤回接进闭环', () => {
  const src = srcOf('autonomy/autoPilot.ts');
  assert.match(src, /from '\.\/criteriaEval'/, '闭环依赖 criteriaEval 器官');
  assert.match(src, /evaluateCriteria\(visualCriteriaPairs, corpus, \{ corpusIncomplete \}\)/,
    '⑧′ 评估复核语料，并消费摘要语料完整性');
  assert.match(src, /visualCriteriaPairs = w8CriteriaPairs\.filter\(pair =>\s*!isBrowserCriterion\(pair\.text\) &&\s*!isHotkeyCriterion\(pair\.text\) && !isTypeCriterion\(pair\.text\) && !isScrollCriterion\(pair\.text\) &&\s*!isFileSelectionCriterion\(pair\.text\) && !mcpCriteriaEvidence\.has\(pair\.index\) && !cliCriteriaEvidence\.has\(pair\.index\)\)/,
    '浏览器会话、HOTKEY/TYPE/SCROLL/SELECT/CHOOSE 动作判据与 MCP/CLI 独立环境证据不得进入 OCR 评估通道');
  assert.match(src, /scrollCriteriaMet\.has\(pair\.index\)/,
    'SCROLL 必须由本轮动作证据锁定后才可跨帧保留');
  assert.match(src, /exactScrollMet\.has\(evidence\.index\)/,
    'SCROLL 回执必须与判据方向/行数精确一致');
  assert.match(src, /typeCriteriaMet\.has\(pair\.index\)/,
    'TYPE 必须由本轮动作证据锁定后才可跨帧保留');
  assert.match(src, /exactTypeMet\.has\(evidence\.index\)/,
    'TYPE 回执必须与判据文本精确一致');
  assert.match(src, /exec\.physicalDispatches <= 0/,
    'TYPE 只认真实物理派发次数');
  assert.match(src, /pendingClickCriteria\.has\(pair\.index\) && freshMet\.has\(pair\.index\)/,
    'CLICK 必须本轮真实派发且当帧新鲜命中才锁定');
  assert.match(src, /if \(pair && \(isClickCriterion\(pair\.text\) \|\| isTypeCriterion\(pair\.text\) \|\| isScrollCriterion\(pair\.text\) \|\| isFileSelectionCriterion\(pair\.text\)\)\) continue;/,
    'OCR 不得绕过动作证据通道直接回填 CLICK/TYPE/SCROLL/SELECT/CHOOSE');
  assert.match(src, /exec\.physicalDispatches > 0/, 'CLICK 只认真实物理派发次数');
  assert.match(src, /const freshMet = new Set\(fresh/, '只有新鲜帧命中可构成终局肯定证据');
  assert.match(src, /recheckAll && !freshMet\.has\(pair\.index\)/,
    '新鲜帧缺席的旧肯定 met 必须撤回');
  assert.match(src, /corpus === null && allowSnapshotFallback && typeof recheck !== 'function'/,
    '重采端口故障时禁止回落旧帧，旧摘要仅服务无端口兼容路径');
  assert.match(src, /criteriaReview\(postCriteriaRevision, lastGateEligibility === 'no-impact'\)/,
    '只有无视觉影响动作可请求旧摘要兼容');
  assert.match(srcOf('autonomy/criteriaEval.ts'), /from '\.\.\/fuzzy'/, 'fuzzy 容错已接入判据匹配路径');
});
