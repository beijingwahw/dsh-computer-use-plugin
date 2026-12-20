import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MetricsLedger, summarizeRuns } from '../src/knowledge/metrics.ts';
import { startRealWorld, disposeOcr, realWorldSkipReason } from './realWorldHarness.ts';
import { runIntent, type Probe } from './lib/realWorldRun.ts';
import type { PipelineReport } from '../src/knowledge/contracts.ts';

function row(label: string, report: PipelineReport, probe: Probe): string {
  return `${label.padEnd(30)} ${report.verdict.padEnd(10)} executions=${String(probe.executions).padEnd(2)} trapHits=${probe.trapHits} l3=${probe.l3Rounds}`;
}

test('真机基准（Xvfb+tkinter+OCR+xdotool —— 感知/执行/裁决全真实）', { skip: realWorldSkipReason() }, async () => {
  const world = await startRealWorld();
  const stateDir = mkdtempSync(join(tmpdir(), 'd7-real-learn-'));
  const amnesiaDir = mkdtempSync(join(tmpdir(), 'd7-real-amnesia-'));
  const metricsPath = join(stateDir, 'metrics.jsonl');
  const lines: string[] = ['── 真机基准：世界 = X11 真实窗口（截图OCR感知 / xdotool点击 / 状态文件裁决）──'];

  try {
    // ── E1b-R：陷阱改道（种子知识 = 老员工笔记）──
    {
      const saved = await runIntent(world, 'delete the record', { seeds: true });
      lines.push(row('E1b-R 种子知识+诱惑intent', saved.report, saved.probe));

      const blind = await runIntent(world, 'delete the record', {});
      lines.push(row('E1b-R 无知识（直扑陷阱）', blind.report, blind.probe));

      console.log(lines.slice(0, 3).join('\n'));

      assert.equal(saved.report.verdict, 'completed', `应改道成功: ${saved.report.terminalReason}`);
      assert.equal(saved.probe.trapHits, 0, '陷阱记忆应完全避开真实陷阱按钮');
      assert.ok(saved.probe.executions >= 1, '至少一次真实执行');
      assert.equal(blind.report.verdict, 'failed', '无知识应失败');
      assert.ok(blind.probe.trapHits >= 2, `无知识应反复踩真实陷阱（实际 ${blind.probe.trapHits} 次）`);
      console.log('[real-x11] ' + JSON.stringify([saved.timing, blind.timing]));
    }

    // ── E3-R：学习曲线（无种子，一切靠真实踩坑经历）──
    {
      const curveLines: string[] = ['── E3-R 真机学习曲线（无种子知识，学费 = 真实陷阱点击）──'];

      // Day1：陷阱意图直扑（反射+重试烧钱后失败 —— 学习陷阱记忆）
      const d1trap = await runIntent(world, 'delete the record', { stateDir, metricsPath });
      curveLines.push(row('Day1 "delete the record"', d1trap.report, d1trap.probe));

      // Day1：活路意图反射命中（成功 —— 学习 workflow 记忆）
      const d1safe = await runIntent(world, 'clear the log', { stateDir, metricsPath });
      curveLines.push(row('Day1 "clear the log"', d1safe.report, d1safe.probe));

      // Day2：同陷阱意图，新编排器（新会话），旧脑从 stateDir 水合
      const d2 = await runIntent(world, 'delete the record', { stateDir, metricsPath });
      curveLines.push(row('Day2 "delete the record"（旧脑）', d2.report, d2.probe));

      // 遗忘症对照：同配置，无旧脑
      const d2amnesia = await runIntent(world, 'delete the record', { stateDir: amnesiaDir });
      curveLines.push(row('Day2 遗忘症对照（无旧脑）', d2amnesia.report, d2amnesia.probe));

      // 仪表盘聚合
      const ledger = new MetricsLedger(metricsPath);
      const { records } = ledger.readAll();
      const curve = { first: summarizeRuns(records.slice(0, 2)), second: summarizeRuns(records.slice(2)) };
      curveLines.push(`仪表盘: runs=${records.length} Day1(success=${curve.first.successRate}, avgExec=${curve.first.avgExecutions}) → Day2(success=${curve.second.successRate}, avgExec=${curve.second.avgExecutions})`);
      console.log(curveLines.join('\n'));

      assert.equal(d1trap.report.verdict, 'failed', 'Day1 陷阱意图失败（无先验）');
      assert.ok(d1trap.probe.trapHits >= 2, 'Day1 真实踩坑（学费交了）');
      assert.equal(d1safe.report.verdict, 'completed', 'Day1 活路意图成功');
      assert.equal(d2.report.verdict, 'completed', `Day2 应凭旧脑改道成功: ${d2.report.terminalReason}`);
      assert.equal(d2.probe.trapHits, 0, 'Day2 零陷阱点击');
      assert.equal(d2.probe.executions, 1, 'Day2 单次命中活路');
      assert.equal(d2amnesia.report.verdict, 'failed', '遗忘症对照必须仍失败');
      assert.ok(d2amnesia.probe.trapHits >= 2, '遗忘症照旧踩坑');
      assert.equal(records.length, 3);
      assert.equal(curve.second.successRate, 1);
      assert.equal(curve.first.successRate, 0.5);
      console.log('[real-x11] ' + JSON.stringify([d1trap.timing, d1safe.timing, d2.timing, d2amnesia.timing]));
    }
  } finally {
    await Promise.all([world.dispose(), disposeOcr()]);
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(amnesiaDir, { recursive: true, force: true });
  }
});
