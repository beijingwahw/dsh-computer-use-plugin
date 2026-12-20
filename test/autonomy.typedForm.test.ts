import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Config } from '../src/config.ts';
import { resetGlmClient } from '../src/vlm/index.ts';
import { system } from '../src/system.ts';
import { createAutonomousRunTool } from '../src/tools/autonomousRun.ts';
import { createExecFocusSource } from '../src/focusTracker.ts';
import { focusTracker } from '../src/focusTracker.ts';
import { createExecute, buildAutonomyStack, type RuntimeDeps, type PolicyAction } from '../src/autonomy/index.ts';
import { default as sharp } from 'sharp';

const WIDTH = 640;
const HEIGHT = 480;
const CRITERION = '在姓名输入框输入 "Alice"';
const QUOTED_TARGET_CRITERION = '在「姓名」输入框输入 "Alice"';
const FIELDS = [
  { label: '姓名', x0: 40, y0: 100, x1: 280, y1: 160 },
  { label: '备注', x0: 360, y0: 100, x1: 600, y1: 160 },
] as const;
type FieldLabel = typeof FIELDS[number]['label'];

class FormWorld {
  private readonly criterion: string;
  constructor(criterion: string = CRITERION) { this.criterion = criterion; }

  name = '';
  notes = '';
  focused: FieldLabel = '备注';
  clicks: FieldLabel[] = [];
  typed: Array<{ text: string; field: FieldLabel; clearFirst: boolean }> = [];
  acceptClicks = true;
  private readonly frames = new Map<string, Buffer>();
  private readonly controls = new Map<Buffer, ReadonlyArray<typeof FIELDS[number]>>();

  click(x: number, y: number): void {
    const field = FIELDS.find(f => x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1);
    if (field && this.acceptClicks) {
      this.focused = field.label;
      this.clicks.push(field.label);
    }
  }

  type(text: string, clearFirst: boolean): void {
    if (clearFirst) this[this.focused === '姓名' ? 'name' : 'notes'] = '';
    this[this.focused === '姓名' ? 'name' : 'notes'] += text;
    this.typed.push({ text, field: this.focused, clearFirst });
  }

  async capture(): Promise<Buffer> {
    const key = `${this.name}|${this.notes}`;
    let frame = this.frames.get(key);
    if (!frame) {
      const data = Buffer.alloc(WIDTH * HEIGHT * 3, 220);
      for (const [index, f] of FIELDS.entries()) {
        for (let y = f.y0; y < f.y1; y++) {
          for (let x = f.x0; x < f.x1; x++) {
            const i = (y * WIDTH + x) * 3;
            const value = 70 + index * 100 + (this[f.label === '姓名' ? 'name' : 'notes'].length % 10);
            data[i] = value; data[i + 1] = value; data[i + 2] = value;
          }
        }
      }
      const rendered: Buffer = await sharp(data, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).png().toBuffer();
      frame = rendered;
      this.frames.set(key, rendered);
      this.controls.set(rendered, FIELDS);
    }
    return frame;
  }

  words(frame: Buffer): Array<{ label: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number }> {
    const fields = this.controls.get(frame) ?? FIELDS;
    const labels = fields.map(f => `${f.label} ${this[f.label === '姓名' ? 'name' : 'notes']}`);
    if (this.name === 'Alice') labels.push(this.criterion);
    return labels.map((label, i) => ({
      label,
      bbox: i < fields.length ? { ...fields[i] } : { x0: 10, y0: 300, x1: 500, y1: 340 },
      confidence: 0.98,
    }));
  }

  grounded(frame: Buffer): Array<{
    id: string; label: string; role: string; bbox: { x0: number; y0: number; x1: number; y1: number };
    center: { x: number; y: number }; confidence: number; source: 'vlm';
  }> {
    return (this.controls.get(frame) ?? FIELDS).map((f, i) => ({
      id: `field-${i}`, label: f.label, role: 'input', bbox: { ...f },
      center: { x: (f.x0 + f.x1) / 2, y: (f.y0 + f.y1) / 2 },
      confidence: 0.97, source: 'vlm' as const,
    }));
  }

  focusedRect() {
    const field = FIELDS.find(f => f.label === this.focused)!;
    return {
      available: true, control_type: 'EditControl',
      rect: { x: field.x0 / WIDTH, y: field.y0 / HEIGHT, width: (field.x1 - field.x0) / WIDTH, height: (field.y1 - field.y0) / HEIGHT },
    };
  }
}

function patchSystem(world: FormWorld): () => void {
  const host = system as unknown as Record<string, unknown>;
  const saved = { clickMouse: host.clickMouse, typeText: host.typeText, getScreenSize: host.getScreenSize, getFocusedElementRect: host.getFocusedElementRect };
  host.getScreenSize = async () => ({ width: WIDTH, height: HEIGHT });
  host.clickMouse = async (x: number, y: number) => world.click(x, y);
  host.typeText = async (text: string, clearFirst?: boolean) => world.type(text, clearFirst === true);
  host.getFocusedElementRect = async () => world.focusedRect();
  return () => Object.assign(host, saved);
}

function config(): Config {
  return {
    autonomyEnabled: true, autonomyMaxSteps: 6, autonomyTimeBudgetSec: 60,
    autonomyAllowTiers: 'benign', autonomyVlmWhenUncertain: false, autonomyForbiddenKeywords: '',
  } as Config;
}

function deps(world: FormWorld): RuntimeDeps {
  return {
    capture: async () => world.capture(),
    readWords: async frame => world.words(frame),
    groundVlm: async frame => world.grounded(frame),
    now: (() => { let t = 1000; return () => (t += 50); })(),
    sleep: async () => undefined,
    focus: createExecFocusSource(),
    focusedElementRect: async () => world.focusedRect(),
    probe: {
      hitTestPoint: async (x, y) => {
        const field = FIELDS.find(f => x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1);
        return field
          ? { available: true, classification: 'control', controlType: 'EditControl' }
          : { available: true, classification: 'unknown', controlType: null };
      },
    },
  };
}

async function withOfflineWorld<T>(fn: (world: FormWorld) => Promise<T>, criterion: string = CRITERION): Promise<T> {
  const keys = ['GLM_API_KEY', 'ZHIPUAI_API_KEY', 'ZAI_API_KEY', 'GLM_BASE_URL', 'GLM_VLM_MODEL'] as const;
  const saved = keys.map(k => [k, process.env[k]] as const);
  for (const k of keys) delete process.env[k];
  resetGlmClient();
  focusTracker.clear();
  const world = new FormWorld(criterion);
  const restore = patchSystem(world);
  try {
    return await fn(world);
  } finally {
    restore();
    focusTracker.clear();
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    resetGlmClient();
  }
}

test('D-G100①: 生产自主环将 Alice 写入判决目标姓名框，预聚焦备注保持空', async () => {
  await withOfflineWorld(async world => {
    const tool = createAutonomousRunTool(config(), deps(world));
    const out = JSON.parse(String(await tool.execute({ goal: '填写表单', success_criteria: [CRITERION] })));
    assert.equal(world.name, 'Alice');
    assert.equal(world.notes, '');
    assert.ok(world.typed.length >= 1, '至少发生一次真实键入');
    assert.ok(world.typed.every(call => call.field === '姓名' && call.text === 'Alice' && call.clearFirst), '重试始终保持姓名值幂等');
    assert.deepEqual(world.clicks, ['姓名'], '仅聚焦判决目标一次');
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.phase, 'achieved');
  });
});

test('D-G101: 生产自主环区分加引号目标标签与输入载荷，姓名精确 Alice', async () => {
  await withOfflineWorld(async world => {
    const tool = createAutonomousRunTool(config(), deps(world));
    const out = JSON.parse(String(await tool.execute({ goal: '填写表单', success_criteria: [QUOTED_TARGET_CRITERION] })));
    assert.equal(world.name, 'Alice');
    assert.equal(world.notes, '');
    assert.ok(world.typed.length >= 1);
    assert.ok(world.typed.every(call => call.field === '姓名' && call.text === 'Alice' && call.clearFirst));
    assert.deepEqual(world.clicks, ['姓名']);
    assert.equal(out.status, 'SUCCESS');
    assert.equal(out.state_anchor.phase, 'achieved');
  }, QUOTED_TARGET_CRITERION);
});

test('D-G100②: 目标已新鲜聚焦时不重复点击', async () => {
  await withOfflineWorld(async world => {
    world.focused = '姓名';
    world.name = 'Bob';
    const runtimeDeps = deps(world);
    runtimeDeps.focus!.set(0.25, 130 / HEIGHT, false);
    runtimeDeps.probe = {
      hitTestPoint: async () => ({ available: true, classification: 'text', controlType: 'EditControl' }),
    };
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(world.name, 'Alice');
    assert.deepEqual(world.clicks, []);
  });
});

test('D-G100②-b: 全窗 PaneControl 覆盖目标不得冒充已聚焦输入框', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    let observations = 0;
    runtimeDeps.focusedElementRect = async () => {
      observations++;
      if (observations === 1) {
        return { available: true, control_type: 'PaneControl', rect: { x: 0, y: 0, width: 1, height: 1 } };
      }
      return world.focusedRect();
    };
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'progress');
    assert.deepEqual(world.clicks, ['姓名'], 'PaneControl 仅证明窗口聚焦，必须先点击真实输入框');
    assert.equal(world.name, 'Alice');
    assert.equal(world.notes, '', '不得把载荷写入原焦点备注框');
  });
});

test('D-G100②-c: 全页 DocumentControl 覆盖目标不得冒充已聚焦输入框', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    let observations = 0;
    runtimeDeps.focusedElementRect = async () => {
      observations++;
      if (observations === 1) {
        return { available: true, control_type: 'DocumentControl', rect: { x: 0, y: 0, width: 1, height: 1 } };
      }
      return world.focusedRect();
    };
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'progress');
    assert.deepEqual(world.clicks, ['姓名'], '全页 Document 仅证明容器聚焦，必须先点击真实输入框');
    assert.equal(world.name, 'Alice');
    assert.equal(world.notes, '', '不得把载荷写入原焦点备注框');
  });
});

test('D-G100②-d: 与目标同矩形的 DocumentControl 仍是已聚焦文档框', async () => {
  await withOfflineWorld(async world => {
    world.focused = '姓名';
    const runtimeDeps = deps(world);
    runtimeDeps.focusedElementRect = async () => ({ ...world.focusedRect(), control_type: 'DocumentControl' });
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'progress');
    assert.deepEqual(world.clicks, [], '真实文档编辑框与目标同矩形时无需重复点击');
    assert.equal(world.name, 'Alice');
  });
});

test('D-G100②-e: UIA 焦点值命中可将画面无变化的 type 判为 progress', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    const still = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: '#cccccc' } }).png().toBuffer();
    runtimeDeps.capture = async () => still;
    runtimeDeps.imageSize = async () => ({ width: WIDTH, height: HEIGHT });
    runtimeDeps.dhashOf = async () => 'ab'.repeat(32);
    runtimeDeps.readWords = async () => [];
    runtimeDeps.groundVlm = async () => [];
    runtimeDeps.probe = {
      hitTestPoint: async () => ({ available: true, classification: 'control', controlType: 'EditControl' }),
      sampleFrame: async () => ({ dhash: 'ab'.repeat(32), regionDhash: 'cd'.repeat(32), frameId: 1, width: WIDTH, height: HEIGHT }),
      frameDiff: async () => null,
      frameRowMeans: async () => [],
    };
    const host = system as unknown as Record<string, unknown>;
    const savedAvailable = host.uiaValueVerificationAvailable;
    const savedType = host.typeText;
    host.uiaValueVerificationAvailable = () => true;
    host.typeText = async (text: string, clearFirst?: boolean) => {
      world.type(text, clearFirst === true);
      return { typed_chars: text.length, value_match: { available: true, matched: true, reason: 'matched', control_type: 'EditControl', source: 'value-pattern' } };
    };
    try {
      const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
      const out = await execute(typeAction());
      assert.equal(out.outcome, 'progress');
      assert.match(out.note ?? '', /UIA/);
      assert.equal(world.name, 'Alice');
    } finally {
      host.uiaValueVerificationAvailable = savedAvailable;
      host.typeText = savedType;
    }
  });
});

test('D-G100③: 无法证实目标可编辑时拒写，绝不落入其他焦点框', async () => {
  await withOfflineWorld(async world => {
    focusTracker.set(0.75, 130 / HEIGHT, false);
    const execute = createExecute({
      ...deps(world), width: WIDTH, height: HEIGHT,
      spec: { goal: '填写表单', successCriteria: [CRITERION] },
      probe: { hitTestPoint: async () => ({ available: false, classification: 'unavailable', controlType: null }) },
      focusedElementRect: async () => ({ ...world.focusedRect(), control_type: null }),
    });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'no_effect');
    assert.match(out.note ?? '', /焦点|输入框/);
    assert.equal(world.name, '');
    assert.equal(world.notes, '');
    assert.deepEqual(world.typed, []);
  });
});

test('D-G102: 点击未改变真实焦点时拒写，预测登记不得自证目标聚焦', async () => {
  await withOfflineWorld(async world => {
    world.acceptClicks = false;
    const execute = createExecute({ ...deps(world), width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(world.name, '');
    assert.equal(world.notes, '', '点击未聚焦却把载荷写入原焦点备注');
    assert.deepEqual(world.typed, []);
    assert.equal(out.outcome, 'no_effect');
    assert.match(out.note ?? '', /焦点/);
    assert.equal(world.focused, '备注');
  });
});

test('D-G102②: 新鲜预测与 UIA 真焦点冲突时以独立观察为准并重新聚焦', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    runtimeDeps.focus!.set(0.25, 130 / HEIGHT, false);
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(world.name, 'Alice');
    assert.equal(world.notes, '');
    assert.deepEqual(world.clicks, ['姓名']);
  });
});

test('D-G181：聚焦后世界变化 ⇒ 聚焦点击发生但文本零派发', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    const baseline = 'ab'.repeat(32);
    const hashes = [baseline, baseline, 'ff' + 'ab'.repeat(31)];
    let freshnessCalls = 0;
    runtimeDeps.dhashOf = async () => baseline;
    runtimeDeps.preDispatchFrameHash = async () => hashes[Math.min(freshnessCalls++, hashes.length - 1)];
    runtimeDeps.lastSnapshotRef = { current: {
      takenAt: 1, width: WIDTH, height: HEIGHT, dhash: baseline,
      elements: [], textDigest: '', popups: [], focusedRegion: null,
      sceneLabel: '', degraded: [],
    } };
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.deepEqual(world.clicks, ['姓名']);
    assert.deepEqual(world.typed, []);
    assert.equal(world.name, '');
    assert.equal(out.outcome, 'no_effect');
    assert.equal(out.dispatchFreshness, undefined, '聚焦点击已产生物理效果，不得按零派发重规划');
    assert.match(out.note ?? '', /新鲜度|画面已变化/);
  });
});

test('D-G102③: 独立焦点观察端口缺席时零点击零键入', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    delete runtimeDeps.focusedElementRect;
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'no_effect');
    assert.match(out.note ?? '', /独立焦点观察缺席/);
    assert.deepEqual(world.clicks, []);
    assert.deepEqual(world.typed, []);
  });
});

test('D-G102④: UIA 焦点异步迟到时有限重试，确认后才键入', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps = deps(world);
    let observations = 0;
    runtimeDeps.focusedElementRect = async () => ++observations < 3 ? {
      available: true, control_type: 'EditControl',
      rect: { x: 360 / WIDTH, y: 100 / HEIGHT, width: 240 / WIDTH, height: 60 / HEIGHT },
    } : {
      available: true, control_type: 'EditControl',
      rect: { x: 40 / WIDTH, y: 100 / HEIGHT, width: 240 / WIDTH, height: 60 / HEIGHT },
    };
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(observations, 3);
    assert.equal(world.name, 'Alice');
    assert.equal(world.notes, '');
    assert.deepEqual(world.clicks, ['姓名']);
  });
});

test('D-G102⑤: 生产栈补挂独立 UIA 焦点观察端口', async () => {
  await withOfflineWorld(async world => {
    const runtimeDeps: RuntimeDeps = {};
    buildAutonomyStack(config(), runtimeDeps);
    assert.equal(typeof runtimeDeps.focusedElementRect, 'function');
    assert.deepEqual(await runtimeDeps.focusedElementRect!(), world.focusedRect());
  });
});

test('D-G102⑥: UIA 证实已聚焦时无需预测登记也不重击', async () => {
  await withOfflineWorld(async world => {
    world.focused = '姓名';
    const runtimeDeps = deps(world);
    delete runtimeDeps.focus;
    const execute = createExecute({ ...runtimeDeps, width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    const out = await execute(typeAction());
    assert.equal(out.outcome, 'progress');
    assert.equal(world.name, 'Alice');
    assert.deepEqual(world.clicks, []);
  });
});

test('D-G100④: 显式 clearFirst=false 保留追加语义', async () => {
  await withOfflineWorld(async world => {
    world.name = 'Alice';
    const execute = createExecute({ ...deps(world), width: WIDTH, height: HEIGHT, spec: { goal: '填写表单', successCriteria: [CRITERION] } });
    await execute({ ...typeAction(), payload: { text: '!', clearFirst: false } });
    assert.equal(world.name, 'Alice!');
    assert.equal(world.notes, '');
  });
});

function typeAction(): PolicyAction {
  const field = FIELDS[0];
  return {
    kind: 'type', target: {
      bbox: { x0: field.x0, y0: field.y0, x1: field.x1, y1: field.y1 },
      center: { x: (field.x0 + field.x1) / 2, y: (field.y0 + field.y1) / 2 }, label: field.label,
    },
    payload: { text: 'Alice' }, rationale: CRITERION, expectedEffect: '姓名获得 Alice',
    utility: 0.99, riskTier: 'benign',
  };
}
