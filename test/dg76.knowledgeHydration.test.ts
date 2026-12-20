// test/dg76.knowledgeHydration.test.ts
// D-G76：knowledgeBase 第二通道水合接线执法册（主入口 stateDir → pipeline.wire 水合）。
// 接线代码已在场（index.ts:192 传 stateDir → pipeline.ts:151-172 persistence.load 水合
// KB+worldModel + 损坏隔离 → persistence.ts:127/141 restoreSnapshot；run-end checkpointState
// :605 落盘），但旧执法册只传 reportDir/metricsPath，无一覆盖 wire(stateDir) 集成路径。
// 本册补端到端执法：save → 新 orchestrator wire(同 stateDir) ⇒ 经验跨实例复活；
// 负对照（不传 stateDir 不水合）+ 空目录空脑 + 损坏档 quarantine 改名保留（J 纪元修正）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemoryKnowledgeBase } from '../src/knowledge/knowledgeBase.ts';
import { KnowledgePipelineOrchestrator } from '../src/knowledge/pipeline.ts';
import { DoctorVerdictBridge } from '../src/knowledge/adapters.ts';
import { makeScore } from '../src/doctorEvents.ts';
import type { AtomicAction, ExecutionResult, KnowledgeBase, PipelineConfig } from '../src/knowledge/contracts.ts';

const CONFIG: PipelineConfig = {
  regionGrid: { cols: 2, rows: 2 },
  timeout: { overall: 5000, perStep: 1000, perPerception: 500 },
  retryPolicy: { maxRetries: 2, backoffMs: 1, maxBackoffMs: 4 },
  knowledgeTimeout: 50,
  knowledgeMaxResults: 5,
  knowledgeMaxChars: 300,
};

const MARKER = 'DG76-HYDRATION-MARKER';

function fakeStations(kb: KnowledgeBase, intentId: string) {
  const verdictBridge = new DoctorVerdictBridge();
  verdictBridge.ingest({ subject: `${intentId}:1`, chainTip: 'tip', verdict: 'approved', score: makeScore(90)! });
  return {
    knowledge: kb,
    vision: { async perceive(): Promise<never[]> { return []; } },
    decision: { async decide() { return { kind: 'noop', args: {}, rationale: 'stub' } as AtomicAction; } },
    execution: {
      async execute(env: any): Promise<ExecutionResult> {
        return { action: env.payload as AtomicAction, status: 'success', durationMs: 1 };
      },
    },
    verdictBridge,
    emit: (_ev: string, _p: object) => { /* 旁路 */ },
  };
}

function seed(kb: InMemoryKnowledgeBase): void {
  const r = kb.insert({ category: 'system-quirk', content: `${MARKER} settings gear top-right`, scenario: 'open settings', confidence: 0.9, source: 'manual' });
  assert.ok(r.ok, '种子条目插入成功');
}

test('D-G76 a: wire(stateDir) 跨实例水合 —— run-end 落盘 → 新 orchestrator 水合旧脑', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dg76-hydrate-'));
  try {
    const kb1 = new InMemoryKnowledgeBase();
    seed(kb1);
    const o1 = new KnowledgePipelineOrchestrator();
    o1.configure(CONFIG);
    o1.wire(fakeStations(kb1, 'dg76-a') as any, { stateDir: dir });
    await o1.run({ id: 'dg76-a', description: 'open settings' });
    assert.ok(existsSync(join(dir, 'knowledge.json')), 'run-end checkpointState 落盘 knowledge.json');

    // 新进程语义：全新器官 + 新 orchestrator，wire(同 stateDir) ⇒ 水合旧脑
    const kb2 = new InMemoryKnowledgeBase();
    assert.equal(kb2.snapshot().length, 0, '水合前新脑为空');
    const o2 = new KnowledgePipelineOrchestrator();
    o2.configure(CONFIG);
    o2.wire(fakeStations(kb2, 'dg76-a2') as any, { stateDir: dir });
    assert.ok(kb2.snapshot().some(e => e.content.includes(MARKER)), '第二通道水合：种子经验跨实例复活');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G76 b: 负对照 —— 不传 stateDir ⇒ 不水合（旁路义务，遗忘症模式兼容）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dg76-nostate-'));
  try {
    // 先造一份在盘状态（run-end checkpoint 落盘）
    const kb1 = new InMemoryKnowledgeBase();
    seed(kb1);
    const o1 = new KnowledgePipelineOrchestrator();
    o1.configure(CONFIG);
    o1.wire(fakeStations(kb1, 'dg76-b') as any, { stateDir: dir });
    await o1.run({ id: 'dg76-b', description: 'open settings' });
    assert.ok(existsSync(join(dir, 'knowledge.json')), '盘上状态在场（负对照前提）');

    const kb3 = new InMemoryKnowledgeBase();
    const o3 = new KnowledgePipelineOrchestrator();
    o3.configure(CONFIG);
    o3.wire(fakeStations(kb3, 'dg76-b3') as any, { reportDir: dir }); // 无 stateDir
    assert.equal(kb3.snapshot().length, 0, '不传 stateDir ⇒ 不水合（即使盘上有状态）');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('D-G76 c: 空目录 ⇒ 空脑开局（新生儿语义，不报错）', () => {
  const empty = mkdtempSync(join(tmpdir(), 'dg76-empty-'));
  try {
    const kb = new InMemoryKnowledgeBase();
    const o = new KnowledgePipelineOrchestrator();
    o.configure(CONFIG);
    o.wire(fakeStations(kb, 'dg76-c') as any, { stateDir: empty });
    assert.equal(kb.snapshot().length, 0, '空目录 ⇒ 空脑开局');
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('D-G76 d: 损坏档 ⇒ quarantine 改名保留 + 空脑（J 纪元修正：损坏可取证不无声丢失）', () => {
  const corrupt = mkdtempSync(join(tmpdir(), 'dg76-corrupt-'));
  try {
    writeFileSync(join(corrupt, 'knowledge.json'), '{ this is not json', 'utf8');
    const kb = new InMemoryKnowledgeBase();
    const o = new KnowledgePipelineOrchestrator();
    o.configure(CONFIG);
    o.wire(fakeStations(kb, 'dg76-d') as any, { stateDir: corrupt });
    assert.equal(kb.snapshot().length, 0, '损坏 ⇒ 空脑开局（不半水合）');
    assert.ok(!existsSync(join(corrupt, 'knowledge.json')), '损坏原档被改名（不再以原名覆写）');
    assert.ok(readdirSync(corrupt).some(f => f.startsWith('knowledge.json.corrupt-')), '损坏档改名 .corrupt-<ts> 保留供取证');
  } finally {
    rmSync(corrupt, { recursive: true, force: true });
  }
});