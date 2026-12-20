// test/lambda7.execTagFace.test.ts
// 忆-7 消费方义务兑现执法册（「计算了却丢弃」缺陷族第十四例 · #36）。
// skillTools.ts match_skill 渲染循环算就 execTag（:266 let / :276 赋值 —— KB 服务
// __dsh_kb_instance 在场且 entriesWithExecutable(skillId) 非空 ⇒
// ' [executable: rehearsal-verifiable via dream_search]'），但 return 行（:279）
// 只拼 ${synthTag} 独漏 ${execTag} —— execTag 全文仅 2 处赋值零消费（dead computation）。
// 立法（skillTools.ts:264-265 忆-7）：「知识库里挂着此技能的命题条目在场 ⇒ 该技能
// 的检索命中带『可排练验证』标记（dream_search 一步即可验证肌肉仍真）」。
// 既有 epochLambda.test.ts:294 只是源级金丝雀（断言源码含字符串），不验输出渲染
// ⇒ 漏网。本册补执行级测试：KB 挂链在场 ⇒ match_skill 输出含标记。
// 修复：return 行纯加法补 ${execTag}（紧邻 synthTag；execTag='' 常见案逐字节零回归）。
// 全离线确定性：skillLibrary 内存态 + InMemoryKnowledgeBase 挂链 —— 零网络/零真截屏。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { skillLibrary } from '../src/skillLibrary.ts';
import { createMatchSkillTool } from '../src/tools/skillTools.ts';
import { InMemoryKnowledgeBase } from '../src/knowledge/knowledgeBase.ts';

const CFG = {
  enableSkillLibrary: true, enableRecombination: false,
} as unknown as Config;

type Exec = (a: unknown) => Promise<string>;
const exec = (t: unknown): Exec => (t as unknown as { execute: Exec }).execute;

after(() => {
  skillLibrary.reset();
  delete (globalThis as Record<string, unknown>).__dsh_kb_instance;
});

/** 内存态诱导一个可精确命中的技能（query 与 name 同文 ⇒ exact-tokens 高分过 floor）。 */
function seedSkill() {
  skillLibrary.reset();
  skillLibrary.configure(true, '', 50); // 内存态（无落盘）
  const skill = skillLibrary.induce('打开设置面板展开高级选项', [
    { tool: 'click_mouse', args: { x: 0.5, y: 0.5, target_description: '设置' } },
  ]);
  assert.ok(skill, '技能诱导成功');
  return skill!;
}

test('忆-7 #36 match_skill: KB 挂链在场 ⇒ 检索命中渲染可排练验证标记（execTag 消费）', async () => {
  const skill = seedSkill();
  // KB 服务：命题条目挂链到此技能 ⇒ entriesWithExecutable(skillId) 非空。
  const kb = new InMemoryKnowledgeBase();
  kb.insert({ category: 'ui-pattern', content: '设置面板高级选项需先展开', scenario: 'settings', confidence: 0.8, source: 'manual' } as never);
  kb.linkExecutable(e => e.scenario === 'settings', { kind: 'skill', skillId: skill.id });
  assert.ok(kb.entriesWithExecutable(skill.id).length > 0, '挂链在场（producer 反查非空）');
  (globalThis as Record<string, unknown>).__dsh_kb_instance = kb;
  const out = await exec(createMatchSkillTool(CFG))({ query: '打开设置面板展开高级选项' });
  assert.ok(out.includes(`#${skill.id}`), '检索命中该技能（渲染面在场）');
  // 忆-7 消费方义务：可排练验证标记必须渲染 —— 修复前 execTag 算出却整体丢弃。
  assert.ok(out.includes('[executable: rehearsal-verifiable via dream_search]'),
    '忆-7 可排练验证标记渲染在场（修复前 execTag dead computation ⇒ 缺席）');
});

// 负对照：KB 服务缺席 ⇒ 无标记（诚实降级，execTag='' 常见案逐字节零回归）。
test('忆-7 #36 match_skill: KB 服务缺席 ⇒ 无标记（诚实降级，常见案零回归）', async () => {
  const skill = seedSkill();
  delete (globalThis as Record<string, unknown>).__dsh_kb_instance;
  const out = await exec(createMatchSkillTool(CFG))({ query: '打开设置面板展开高级选项' });
  assert.ok(out.includes(`#${skill.id}`), '检索命中该技能');
  assert.ok(!out.includes('rehearsal-verifiable'), 'KB 缺席 ⇒ 无标记（诚实降级，不硬造）');
});