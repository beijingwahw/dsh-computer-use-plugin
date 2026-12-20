import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMoveMouseTool } from '../src/tools/moveMouse.ts';
import { system } from '../src/system.ts';
import { buildAllTools, MUTATING_TOOL_NAMES } from '../src/tools/index.ts';
import { PLUGIN_TOOL_ALLOWLIST } from '../src/guards/hostToolPolicy.ts';
import { ACTION_TOOLS } from '../src/journal.ts';
import { SCORE_TOOL_SETS } from '../src/processScore.ts';
import { REPLAYABLE } from '../src/skillLibrary.signatures.ts';
import { SANDBOX_ACTION_KINDS } from '../src/sandbox/types.ts';
import { validateActionChainInput } from '../src/sandbox/actionSchema.ts';
import { translateToSandboxActions } from '../src/sandbox/macroRehearsal.ts';
import { VirtualScreen } from '../src/sandbox/virtualScreen.ts';
import { assessReplayStep } from '../src/replayCore.ts';
import { replayOneTraced } from '../src/tools/replayActions.ts';

const CONFIG = { dryRun: false } as any;
const run = async (tool: unknown, args: Record<string, unknown>): Promise<any> => {
  const out = String(await (tool as { execute: (a: unknown) => Promise<string> }).execute(args));
  try { return JSON.parse(out); } catch { return out; }
};

function stubBody(t: any) {
  const moves: Array<[number, number, number]> = [];
  let sizeCalls = 0;
  t.mock.method(system, 'getScreenSize', async () => { sizeCalls++; return { width: 1920, height: 1080 } as never; });
  t.mock.method(system, 'moveMouse', async (x: number, y: number, durationMs?: number) => {
    moves.push([x, y, durationMs ?? 0]);
  });
  return { moves, sizeCalls: () => sizeCalls };
}

test('move_mouse is registered as a complete physical action across all mirrors', () => {
  const tool = createMoveMouseTool(CONFIG) as any;
  assert.equal(tool.name, 'move_mouse');
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(), ['duration_ms', 'x', 'y']);
  assert.ok(buildAllTools({} as any).some(entry => entry.name === 'move_mouse'));
  assert.ok(MUTATING_TOOL_NAMES.has('move_mouse'));
  assert.ok(PLUGIN_TOOL_ALLOWLIST.has('move_mouse'));
  assert.ok(ACTION_TOOLS.includes('move_mouse'));
  assert.ok(SCORE_TOOL_SETS.scored.has('move_mouse'));
  assert.ok(REPLAYABLE.has('move_mouse'));
  assert.ok(SANDBOX_ACTION_KINDS.has('move_mouse'));
});

test('move_mouse rejects invalid coordinates and duration before physical dispatch', async t => {
  const body = stubBody(t);
  const tool = createMoveMouseTool(CONFIG);
  for (const args of [
    { x: -0.01, y: 0.5 }, { x: 1.01, y: 0.5 },
    { x: 0.5, y: 0.5, duration_ms: -1 },
    { x: 0.5, y: 0.5, duration_ms: 2000.1 },
  ]) {
    const out = await run(tool, args as any);
    assert.match(out, /^\[Error\]:/, JSON.stringify(args));
  }
  for (const args of [
    { x: NaN, y: 0.5 }, { x: 0.5, y: Infinity }, { x: '0.5', y: 0.5 },
    { x: 0.5, y: 0.5, duration_ms: '100' },
  ]) {
    await assert.rejects(run(tool, args as any), /invalid arguments|finite JSON number/);
  }
  assert.deepEqual(body.moves, []);
  assert.equal(body.sizeCalls(), 0);
});

test('move_mouse dry-run reports the mapped pixel but never moves', async t => {
  const body = stubBody(t);
  const out = await run(createMoveMouseTool({ dryRun: true } as any), { x: 0.5, y: 1, duration_ms: 250 });
  assert.equal(out.status, 'SUCCESS');
  assert.equal(out.state_anchor.dry_run, true);
  assert.deepEqual(out.state_anchor.absolute_pixels, { x: 960, y: 1079 });
  assert.equal(out.state_anchor.button_pressed, undefined);
  assert.deepEqual(body.moves, []);
});

test('move_mouse converts normalized coordinates to pixels and never clicks', async t => {
  const body = stubBody(t);
  const out = await run(createMoveMouseTool(CONFIG), { x: 0.25, y: 0.5, duration_ms: 250 });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(body.moves, [[480, 540, 250]]);
  assert.deepEqual(out.state_anchor.normalized, { x: 0.25, y: 0.5 });
  assert.deepEqual(out.state_anchor.absolute_pixels, { x: 480, y: 540 });
  assert.equal(out.state_anchor.button_pressed, false);
});

test('move_mouse clamps 1.0 to the last physical row and column', async t => {
  const body = stubBody(t);
  const out = await run(createMoveMouseTool(CONFIG), { x: 1, y: 1 });
  assert.equal(out.status, 'SUCCESS');
  assert.deepEqual(body.moves, [[1919, 1079, 0]]);
  assert.deepEqual(out.state_anchor.absolute_pixels, { x: 1919, y: 1079 });
  assert.equal(out.state_anchor.button_pressed, false);
});

test('move_mouse converts backend failures into structured FAILED receipts', async t => {
  stubBody(t);
  t.mock.method(system, 'moveMouse', async () => { throw new Error('physical service unavailable'); });
  const out = await run(createMoveMouseTool(CONFIG), { x: 0.5, y: 0.5 });
  assert.equal(out.status, 'FAILED');
  assert.match(out.state_anchor.error, /physical service unavailable/);
  assert.match(out.next_step, /Do not substitute click_mouse/);
});

test('move_mouse replay validates bounds and dispatches the same no-click primitive', async t => {
  const body = stubBody(t);
  const cfg = { enableApprovalGate: true, dangerPatterns: '', riskPatterns: '' } as any;
  assert.equal(assessReplayStep({ tool: 'move_mouse', args: { x: 0.5, y: 1 } }, cfg).ok, true);
  assert.equal(assessReplayStep({ tool: 'move_mouse', args: { x: 2, y: 1 } }, cfg).kind, 'bounds');
  assert.equal(assessReplayStep({ tool: 'move_mouse', args: { x: 0.5, y: 1, duration_ms: 2001 } }, cfg).kind, 'bounds');
  const out = await replayOneTraced({ tool: 'move_mouse', args: { x: 0.5, y: 1, duration_ms: 100 } }, cfg);
  assert.equal(out.line, 'moved without clicking');
  assert.deepEqual(body.moves, [[960, 1079, 100]]);
});

test('move_mouse sandbox schema, translation and virtual evidence stay no-click', () => {
  const valid = validateActionChainInput([{ kind: 'move_mouse', args: { x: 0.5, y: 1, duration_ms: 0 } }]);
  assert.equal(valid.ok, true);
  assert.equal(validateActionChainInput([{ kind: 'move_mouse', args: { x: 0.5, y: 1, surface: 'host:1' } }]).ok, false);
  assert.equal(validateActionChainInput([{ kind: 'move_mouse', args: { x: 0.5, y: 1, duration_ms: 2001 } }]).ok, false);
  const translated = translateToSandboxActions([{ tool: 'move_mouse', args: { x: 0.5, y: 1 } }]);
  assert.equal(translated[0].kind, 'move_mouse');
  const screen = new VirtualScreen([{ role: 'button', name: 'Start', rect: { x: 0.4, y: 0.9, width: 0.1, height: 0.05 } }]);
  const evidence = screen.applyAction(translated[0]);
  assert.equal(evidence.effectDetected, true);
  assert.match(evidence.note ?? '', /without clicking/);
});
