// test/akme5.discardCensus.test.ts
// ΑΚΜΗ-5（死输出普查）：「计算了却丢弃」缺陷族（fusion #22-#38，26+ 例）的
// 机械免疫执法册。普查器（scripts/discard_census.mjs）= 注册表驱动的字段级
// 消费面巡检 —— 在册字段消费面零引用 ⇒ verify 第六闸红。本册执法：
//   · 真注册表全绿（在册 30 字段全部有消费面：#22-#38 族 20 + ΑΚΜΗ-6 新件 10）；
//   · 检测器灵敏度（合成违例必被抓：union 语义 + allOf 孪生同律）；
//   · 豁免册短路（登记理由后不误报）；
//   · 注释不算消费（字符串/注释提及不豁免零引用）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const load = (p: string): Promise<any> => import(p);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const censusUrl = new URL('../scripts/discard_census.mjs', import.meta.url).href;
const census = await load(censusUrl);

const REGISTRY = readFileSync(path.join(ROOT, 'scripts', 'discard-census.registry.json'), 'utf8');
const EXEMPTIONS = readFileSync(path.join(ROOT, 'scripts', 'discard-census.exemptions.json'), 'utf8');

test('ΑΚΜΗ-5 a: 真注册表全绿 —— 在册 30 字段全部有消费面引用', () => {
  const violations = census.runCensus(REGISTRY, EXEMPTIONS);
  assert.deepEqual(violations, [], `在册字段不得零引用：${JSON.stringify(violations)}`);
  const registry = JSON.parse(REGISTRY);
  const total = registry.entries.reduce((n: number, e: any) => n + (e.fields?.length ?? 0), 0);
  assert.equal(total, 30, '注册表恰 30 字段（#22-#38 族 20 + ΑΚΜΗ-1 新件 + ΑΚΜΗ-6 SubtaskAggregate 10）');
});

test('ΑΚΜΗ-5 b: 检测器灵敏度 —— 合成违例必被抓（union 语义）', () => {
  const synthetic = JSON.stringify({
    entries: [{
      producer: 'src/verifiedFacts.ts', interface: 'SyntheticReport',
      fields: [
        { name: 'definitelyNotAFieldAnywhere' },
        { name: 'criterion' }, // 真实存在（union 命中）
      ],
    }],
  });
  const exemptions = JSON.stringify({});
  const violations = census.runCensus(synthetic, exemptions);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].key, 'SyntheticReport.definitelyNotAFieldAnywhere');
});

test('ΑΚΜΗ-5 c: allOf 孪生同律 —— 任一孪生缺引用即红', () => {
  // expectationMet 双孪生（dreamSearchTool + sandbox/index）真实两处都在 —— 先证全绿
  const twins = JSON.stringify({
    entries: [{
      producer: 'src/deliberation/dreamSearch.ts', interface: 'DreamRankEntry',
      fields: [{ name: 'expectationMet', consumers: ['src/tools/dreamSearchTool.ts', 'src/sandbox/index.ts'], allOf: true }],
    }],
  });
  assert.deepEqual(census.runCensus(twins, '{}'), []);
  // 换一个「只有一个孪生消费」的字段：unverifiable 在 sandbox 侧无引用 ⇒ allOf 红
  const brokenTwins = JSON.stringify({
    entries: [{
      producer: 'src/actionVerifier.ts', interface: 'CombinedEffect',
      fields: [{ name: 'unverifiable', consumers: ['src/tools/pressHotkey.ts', 'src/sandbox/index.ts'], allOf: true }],
    }],
  });
  const violations = census.runCensus(brokenTwins, '{}');
  assert.equal(violations.length, 1, 'sandbox 孪生缺 unverifiable 引用 ⇒ allOf 抓获');
  assert.deepEqual(violations[0].consumers, ['src/sandbox/index.ts']);
});

test('ΑΚΜΗ-5 d: 豁免册短路 —— 登记理由后不误报（但下划线元键不算豁免）', () => {
  const synthetic = JSON.stringify({
    entries: [{ producer: 'x.ts', interface: 'I', fields: [{ name: 'definitelyNotAFieldAnywhere' }] }],
  });
  const exempted = JSON.stringify({ 'I.definitelyNotAFieldAnywhere': '有意为内部面（登记理由）' });
  assert.deepEqual(census.runCensus(synthetic, exempted), [], '豁免键命中 ⇒ 零违例');
  const withMeta = JSON.stringify({ _comment: 'meta key', 'I.definitelyNotAFieldAnywhere': 'reason' });
  assert.deepEqual(census.runCensus(synthetic, withMeta), []);
});

test('ΑΚΜΗ-5 e: 注释不算消费 —— 代码行成员访问才算', () => {
  // 'w1Info' 在 diffView.ts 是真代码消费（displacement.w1Info）—— 注释剥离后仍命中
  const consumed = census.fieldConsumed(census.collectSources('src/tools/diffView.ts'), 'w1Info');
  assert.equal(consumed, true);
  // 全仓无任何代码访问的合成字段
  const allTools = [
    ...census.collectSources('src/tools/**/*.ts'),
    ...census.collectSources('src/index.ts'),
  ];
  assert.equal(census.fieldConsumed(allTools, 'definitelyNotAFieldAnywhere'), false);
});

test('ΑΚΜΗ-5 f: CLI --check exit 0（verify 第六闸接线）', () => {
  const out = execFileSync('node', [path.join(ROOT, 'scripts', 'discard_census.mjs'), '--check'], { encoding: 'utf8' });
  assert.match(out, /\[discard_census\] OK/);
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts.verify, /lint:discard/, 'verify 链必须含第六闸');
  assert.equal(pkg.scripts['lint:discard'], 'node scripts/discard_census.mjs --check');
});
