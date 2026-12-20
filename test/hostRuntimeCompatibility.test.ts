import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

test('D-G99①: Node 引擎区间覆盖当前 DSH 的 Node 24 宿主运行时', () => {
  const range = /^>=(\d+) <(\d+)$/.exec(pkg.engines?.node ?? '');
  assert.ok(range, `Node 引擎区间应保持可审计的主版本下界/上界：${pkg.engines?.node}`);
  const minimum = Number(range[1]);
  const exclusiveMaximum = Number(range[2]);
  assert.equal(minimum, 20, '不得无故抬高既有 Node 20 支持下界');
  assert.equal(exclusiveMaximum, 25, '必须覆盖 Node 24，同时不得未验证宣称支持 Node 25+');
  assert.ok(24 >= minimum && 24 < exclusiveMaximum, 'DSH 44.7.0 的 Node 24.21.0 必须位于支持区间');
  assert.deepEqual(lock.packages[''].engines, pkg.engines, '锁文件根包引擎契约不得漂移');
});
