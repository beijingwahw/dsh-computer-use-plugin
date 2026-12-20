// test/r33.stepPace.test.ts
// ΤΕΛ-6：Provider-RPM 感知步速 pacing —— 纯函数判据 + 钩子集成（假 ctx 捕获
// tools/pre-execute 包装）。真机立法背景：kimi org max RPM 3，宿主+插件共享配额，
// burst 同窗全 429 ⇒ 会话夭折；最小步间隔把合计调用率压在配额下。缺省 0 零回归。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paceDelayMs, registerStepPaceGuard } from '../src/guards/stepPaceGuard.ts';

test('ΤΕΛ-6 pace a: 纯函数 —— interval≤0 / 首步 ⇒ 0；不足间隔 ⇒ 补足差值', () => {
  assert.equal(paceDelayMs(0, 1000, 45000), 0);
  assert.equal(paceDelayMs(1000, 1500, 0), 0);
  assert.equal(paceDelayMs(1000, 1500, -5), 0);
  assert.equal(paceDelayMs(1000, 1500, 45000), 44500);
  assert.equal(paceDelayMs(1000, 46000, 45000), 0);
  assert.equal(paceDelayMs(1000, 999, 45000), 45001); // 时钟回拨不产生负等待
});

test('ΤΕΛ-6 pace b: interval=0 ⇒ 不注册钩子（零回归）', () => {
  let registered = false;
  const ctx = { on: () => { registered = true; } } as any;
  registerStepPaceGuard(ctx, 0);
  assert.equal(registered, false);
});

test('ΤΕΛ-6 pace c: 钩子集成 —— 连续两步间隔 ≥ interval，next 透传', async () => {
  let pre: any = null;
  const ctx = { on: (ev: string, fn: any) => { if (ev === 'tools/pre-execute') pre = fn; } } as any;
  registerStepPaceGuard(ctx, 80);
  assert.ok(pre);
  const next = async () => ({ kind: 'allow' });
  const t0 = Date.now();
  const r1 = await pre({ name: 'take_screenshot', args: {} }, next);
  const t1 = Date.now();
  const r2 = await pre({ name: 'click_mouse', args: {} }, next);
  const t2 = Date.now();
  assert.deepEqual(r1, { kind: 'allow' });
  assert.deepEqual(r2, { kind: 'allow' });
  assert.ok(t1 - t0 < 40, 'first step not delayed');
  assert.ok(t2 - t1 >= 75, `second step paced (got ${t2 - t1}ms)`);
});