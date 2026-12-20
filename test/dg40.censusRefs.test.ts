// test/dg40.censusRefs.test.ts
// D-G40 执法册：wiring_census countRefs 两处词法盲区收口（spread / 三元值位）。
// 病灶：绑定引用正则 (?<![\w$.])NAME(?![\w$])(?!\s*:) ——
//   ① 前置 . 环视把 spread 消费位 ...NAME 误排除（第三点撞 .member 成员访问排除）；
//   ② 冒号前瞻把三元值位 ? NAME : 误排除（" :" 撞对象属性键排除）。
// 两者实为绑定引用（生产在用），误判 orphan ⇒ 16+ 符号被 internal-surface 兜底在册
// （豁免理由已明示「census 引用判定面修复后本条应随幽灵律出册」）。修法：前置增
// spread 肯定环视 (?<=\.\.\.)，冒号前瞻增三元肯定环视 (?<=\?\s*) —— 严格超集
// （单调只增引用），member 访问 / 属性键负对照仍排除（不过匹配）。先复现红后修绿。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const load = (p: string): Promise<any> => import(p);
const census: any = await load(new URL('../scripts/wiring_census.mjs', import.meta.url).href);

test('D-G40①: spread 消费位 ...NAME 判 wired（前置 . 环视盲区收口）', () => {
  const tree = new Map<string, string>([
    ['src/organ.ts', 'export const SPREAD_ME = [1, 2];\n'],
    ['src/comp.ts', "import { SPREAD_ME } from './organ';\nexport const arr = [...SPREAD_ME];\n"],
  ]);
  const r = census.runCensus(tree, null);
  const e = r.entries.find((x: any) => x.name === 'SPREAD_ME');
  assert.equal(e?.status, 'wired', '...SPREAD_ME 是绑定引用（spread 消费），非 orphan');
});

test('D-G40②: 三元值位 ? NAME : 判 wired（冒号前瞻盲区收口）', () => {
  const tree = new Map<string, string>([
    ['src/organ.ts', 'export const TERNARY_ME = 7;\n'],
    ['src/comp.ts', "import { TERNARY_ME } from './organ';\nexport const v = true ? TERNARY_ME : 0;\n"],
  ]);
  const r = census.runCensus(tree, null);
  const e = r.entries.find((x: any) => x.name === 'TERNARY_ME');
  assert.equal(e?.status, 'wired', '? TERNARY_ME : 是绑定引用（三元值位），非 orphan');
});

test('D-G40③: 负对照 —— member 访问 obj.NAME / 属性键 { NAME: } 仍判 orphan（不过匹配）', () => {
  const tree = new Map<string, string>([
    ['src/organ.ts', 'export const MEMBER_ONLY = 1;\nexport const KEY_ONLY = 2;\n'],
    ['src/comp.ts', "import { MEMBER_ONLY, KEY_ONLY } from './organ';\nexport const a = obj.MEMBER_ONLY;\nexport const b = { KEY_ONLY: 5 };\n"],
  ]);
  const r = census.runCensus(tree, null);
  const byName = new Map<string, any>(r.entries.map((e: any) => [e.name, e]));
  assert.equal(byName.get('MEMBER_ONLY')?.status, 'orphan', 'obj.MEMBER_ONLY 是成员访问，非绑定引用');
  assert.equal(byName.get('KEY_ONLY')?.status, 'orphan', '{ KEY_ONLY: 5 } 是属性键，非绑定引用');
});

test('D-G40④: 普通消费对照（裸名引用）恒 wired —— 修法不伤既有判定', () => {
  const tree = new Map<string, string>([
    ['src/organ.ts', 'export const PLAIN_ME = 3;\n'],
    ['src/comp.ts', "import { PLAIN_ME } from './organ';\nexport const p = PLAIN_ME + 1;\n"],
  ]);
  const r = census.runCensus(tree, null);
  const e = r.entries.find((x: any) => x.name === 'PLAIN_ME');
  assert.equal(e?.status, 'wired', '裸名引用判定不受修法影响');
});