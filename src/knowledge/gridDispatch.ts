// src/knowledge/gridDispatch.ts
// ΠΑΝ-127（D-F5 清偿）：网格分派纯函数下沉零环基座 —— physicalExecution/
// d7HostPort.ts 回借 knowledge/stations.ts 的 faultPatches/dispatchElementsToGrid
//（value 边）构成 physicalExecution↔knowledge 跨模块环的一臂（W3-9 在案的
// knowledge↔physicalExecution 薄环）。按「纯函数下沉零出边基座」方言拆环：
// 网格分区三件（gridRegions/faultPatches/dispatchElementsToGrid，实现逐字保留）
// 入住本叶（类型面 type-import 自 contracts —— type 边豁免）；stations 与
// d7HostPort 皆改 import 本叶；stations 面经再导出保导入面零破坏（epochX/
// harness 等测试面照旧）。行为零变化 —— 纯结构搬家。
import type { ScenePatch } from './contracts';
import type { RegionSpec } from '../orchestration/contracts';

// ─── 网格分区铸造（'g{col}x{row}' —— D-6 坐标同一性方案复刻，跨轮稳定）───

// exempt(ΝΩ-41 BC-5)：与 orchestration/pipeline.helpers.ts 同体有意双份（knowledge 与 orchestration 互不 import 的器官边界律，行为由 D-6 同一性测试锁定）—— 知情申报
// ΠΑΝ-127：件内私有（下沉前即 stations 私有函数 —— 不新增导出面，wiring census 零新孤）。
function gridRegions(grid: { cols: number; rows: number }): RegionSpec[] {
  const regions: RegionSpec[] = [];
  for (let col = 0; col < grid.cols; col++) {
    for (let row = 0; row < grid.rows; row++) {
      regions.push({
        id: `g${col}x${row}`,
        x: col / grid.cols, y: row / grid.rows,
        width: 1 / grid.cols, height: 1 / grid.rows,
      });
    }
  }
  return regions;
}

/** 故障补丁铸造：扫描失败 ≠ 真空（两种空，两种决策 —— 对齐 D-6 ScenePatch.fault 契约）。
 *  导出：D-5 微服务感知端口（d7HostPort）同方言复用 —— 感知失败的形状全机体统一。 */
export function faultPatches(grid: { cols: number; rows: number }, detail: string): ScenePatch[] {
  const capturedAt = Date.now();
  return gridRegions(grid).map(region => ({
    region,
    elements: [],
    funnelDepth: 'empty' as const,
    fault: { source: 'L1' as const, detail },
    capturedAt,
  }));
}

/** 感知分派公用件：归一化元素（中心落区即入区）→ 网格分区补丁。
 *  capability 源（本机 a11y/OCR）与 D-5 微服务源（远端 UI 树）共用同一分派律 ——
 *  'g{col}x{row}' 坐标同一性方言跨源稳定。
 *  分派语义：半开区间 [x0, x1) —— 中心恰落在格线上归属右侧分区（最右/最下
 *  边缘夹回末区）。双闭区间会把居中元素（中心恰为 0.5）重复派进两个分区，
 *  破坏 reflexArc 的最优/次优区分与 deliberate 的亚军比较。 */
type GridElement = Pick<ScenePatch['elements'][number],
  'role' | 'name' | 'state' | 'selected' | 'score' | 'rect'> & {
    source?: ScenePatch['elements'][number]['source'];
  };

export function dispatchElementsToGrid(
  els: GridElement[],
  grid: { cols: number; rows: number },
  depth: 'L1' | 'L2' | 'L3',
  sourceLabel: 'L1-tree' | 'L2-ocr' | 'L3-vlm',
): ScenePatch[] {
  const capturedAt = Date.now();
  const byRegion = new Map<string, GridElement[]>();
  for (const e of els) {
    const col = Math.max(0, Math.min(grid.cols - 1, Math.floor((e.rect.x + e.rect.width / 2) * grid.cols)));
    const row = Math.max(0, Math.min(grid.rows - 1, Math.floor((e.rect.y + e.rect.height / 2) * grid.rows)));
    const id = `g${col}x${row}`;
    const bucket = byRegion.get(id);
    if (bucket) bucket.push(e);
    else byRegion.set(id, [e]);
  }
  return gridRegions(grid).map(region => {
    const inRegion = byRegion.get(region.id) ?? [];
    return {
      region,
      elements: inRegion.map(e => ({ source: sourceLabel, ...e })),
      funnelDepth: inRegion.length > 0 ? depth : 'empty',
      capturedAt,
    };
  });
}
