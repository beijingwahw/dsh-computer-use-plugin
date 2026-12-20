import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createCleaner } from './lib/recordCleaner.ts';
import { privateX11, realWorldSkipReason } from './lib/privateX11.ts';
import { createRealExecutionStation } from './realWorldHarness.ts';

test('Private X11 blocks stale actions, concurrent dispatch and retry after a lost receipt, then resets',
  { skip: realWorldSkipReason() }, async t => {
    const driver = await privateX11();
    let sent = 0;
    const world = createCleaner({
      ...driver,
      async click(...args) {
        sent++;
        await driver.click(...args);
        if (sent === 1) throw new Error('transport lost after dispatch');
      },
    });
    t.after(() => world.dispose());
    await world.reset();
    const first = world.state();
    const station = createRealExecutionStation(world);
    for (const x of [-0.1, 1, NaN, Infinity]) await assert.rejects(world.click(x, 0.35), /coordinates/);
    await assert.rejects(world.click(0.4, 0.35, AbortSignal.abort()), /abort/i);
    assert.equal(sent, 0);
    const pending = world.click(0.4, 0.35);
    await Promise.all([assert.rejects(pending, /transport/), assert.rejects(world.click(0.4, 0.35), /busy/)]);
    await assert.rejects(world.click(0.4, 0.35), /reset/);
    assert.equal(sent, 1);
    await world.reset();
    assert.notEqual(world.state().generation, first.generation);
    await assert.rejects(station.execute({ station: 'execution', tokenBudget: 100,
      payload: { kind: 'click_mouse', args: { x: 0.4, y: 0.35 }, rationale: 'stale' } }), /Stale/);
    assert.equal(sent, 1);
    assert.equal(await world.click(0.4, 0.35), 'delete item');
    assert.equal(await world.click(0.725, 0.75), 'clear log');
    assert.deepEqual(world.state().clicks, [{ button: 'delete item' }, { button: 'clear log' }]);
    await assert.rejects(world.click(0.4, 0.35), /closed/);
    assert.equal(sent, 3);
    await world.dispose();
    assert.ok(!existsSync(world.statePath));
    assert.ok(!existsSync(driver.env!.XAUTHORITY!));
    await assert.rejects(world.reset(), /disposed/);
  });
