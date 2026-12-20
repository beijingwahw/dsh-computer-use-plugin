import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { actionDynamics } from '../src/actionDynamics.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const HASH = '0'.repeat(16);
const PHASH = 'a'.repeat(16);

test('actionDynamics keeps identical scenes and current state separate per surface', () => {
  actionDynamics.reset();
  const primary = actionDynamics.classify(HASH, PHASH);
  const secondary = actionDynamics.classify(HASH, PHASH, 'host:1');

  assert.ok(primary);
  assert.ok(secondary);
  assert.notEqual(primary, secondary);
  assert.equal(actionDynamics.stats().types, 2);
  assert.equal(actionDynamics.currentType(), secondary, '无参 current 仍表示最近判归');
  assert.equal(actionDynamics.currentType(null), primary, '旧主屏有独立 current');
  assert.equal(actionDynamics.currentType('host:1'), secondary, '副屏有独立 current');
  assert.equal(actionDynamics.currentType('host:2'), null, '未分类屏幕不得借用其他屏 current');
});

test('actionDynamics does not transfer action history or surprise across surfaces', () => {
  actionDynamics.reset();
  const primary = actionDynamics.classify(HASH, PHASH)!;
  const secondary = actionDynamics.classify(HASH, PHASH, 'host:1')!;
  const action = 'click_mouse@11';

  for (let i = 0; i < 3; i++) actionDynamics.observe(primary, action, primary, true);

  assert.equal(actionDynamics.foresee(primary, action)?.evidence, 3);
  assert.equal(actionDynamics.foresee(secondary, action), null, '副屏不得借用主屏成功史');
  assert.equal(actionDynamics.surprise(secondary, action, secondary), null, '副屏不得借用主屏转移基线');
  assert.equal(actionDynamics.observe(primary, action, secondary, true), false, '登记层拒绝跨 surface 转移');
  assert.equal(actionDynamics.route(primary, secondary), null, '不同 surface 之间没有跨屏动作路线');
});

test('actionDynamics snapshots preserve surface identity and accept legacy primary types', () => {
  actionDynamics.reset();
  const primary = actionDynamics.classify(HASH, PHASH)!;
  const secondary = actionDynamics.classify(HASH, PHASH, 'host:1')!;
  const snapshot = JSON.parse(JSON.stringify(actionDynamics.exportSnapshot()));

  assert.equal(snapshot.types.find((t: any) => t.id === primary).surface, null);
  assert.equal(snapshot.types.find((t: any) => t.id === secondary).surface, 'host:1');

  actionDynamics.reset();
  assert.equal(actionDynamics.restoreSnapshot(snapshot).ok, true);
  assert.equal(actionDynamics.currentType(), null, '快照不复活运行时 current');
  assert.equal(actionDynamics.classify(HASH, PHASH), primary);
  assert.equal(actionDynamics.classify(HASH, PHASH, 'host:1'), secondary);

  const legacy = JSON.parse(JSON.stringify(snapshot));
  for (const type of legacy.types) delete type.surface;
  actionDynamics.reset();
  assert.equal(actionDynamics.restoreSnapshot(legacy).ok, true, '旧快照无 surface 字段仍兼容');
  assert.equal(actionDynamics.classify(HASH, PHASH), primary, '旧类型按旧主屏语义水合');
  assert.notEqual(actionDynamics.classify(HASH, PHASH, 'host:1'), primary);

  const malformed = JSON.parse(JSON.stringify(snapshot));
  malformed.types[0].surface = 7;
  const before = actionDynamics.exportSnapshot();
  assert.equal(actionDynamics.restoreSnapshot(malformed).ok, false, '畸形 surface 快照整体拒绝');
  assert.deepEqual(actionDynamics.exportSnapshot(), before, '拒绝水合不伤原脑');

  const crossSurface = JSON.parse(JSON.stringify(snapshot));
  crossSurface.transitions = [{
    from: primary, action: 'nav', total: 1, success: 1, next: [[secondary, 1]], lastSeen: 0,
  }];
  assert.equal(actionDynamics.restoreSnapshot(crossSurface).ok, false, '快照不得注入跨 surface 转移');
  assert.deepEqual(actionDynamics.exportSnapshot(), before, '跨屏快照拒绝不伤原脑');
});

test('type and hotkey action dynamics use the actual execution surface', () => {
  const type = readFileSync(join(ROOT, 'src/tools/typeText.ts'), 'utf8');
  const hotkey = readFileSync(join(ROOT, 'src/tools/pressHotkey.ts'), 'utf8');

  for (const [name, source] of [['type', type], ['hotkey', hotkey]] as const) {
    assert.ok(source.includes('actionDynamics.currentType(surface)'), `${name} explicit surface uses its own current scene`);
    assert.ok(source.includes('actionDynamics.currentType(null)'), `${name} legacy atomic path must not borrow the most recent explicit surface`);
    assert.equal(source.includes('actionDynamics.currentType()'), false, `${name} must not consume the cross-surface current pointer`);
    assert.ok(source.includes('actionDynamics.classify(before.screen, before.phash, surface)'), `${name} before evidence is classified on the requested surface`);
  }
});

test('click and drag action dynamics use the actual execution surface', () => {
  const click = readFileSync(join(ROOT, 'src/tools/clickMouse.ts'), 'utf8');
  const drag = readFileSync(join(ROOT, 'src/tools/dragMouse.ts'), 'utf8');

  assert.ok(click.includes('actionDynamics.classify(before.screen, before.phash, surface ?? null)'), 'click before 按实际 surface 分类');
  assert.ok(click.includes('actionDynamics.classify(effect.afterHash, effect.afterPhash ?? null, surface ?? null)'), 'click after 按同一 surface 分类');
  assert.ok(click.includes('actionDynamics.currentType(null)'), 'click 原子主屏路径不得借用副屏 current');
  assert.ok(drag.includes('actionDynamics.currentType(null)'), 'drag 原子主屏路径不得借用副屏 current');
});
