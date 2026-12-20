// src/autonomic.ts
// Ψ 纪元（Ψ-3 自主神经）：有状态器官的自复位注册表。
//
// 旧律的债（研究报告 §12.2）：卸载清理链是 index.ts 里的手写清单
// （telemetry.reset() / contextManager.reset() / ... 逐个点名）—— 清单靠
// 人维护，历史上已漏过 approval 与 channelEMA 两只。新律：有状态器官在
// **自己的出生地**向自主神经系统注册复位反射 —— 脑（index.ts 卸载序）只
// 发一条指令 `runAutonomicReset()`，不再需要知道身体里有哪些器官。
// "新增器官忘记入卸载链"的失效模式从此在结构上不可表达：你写器官时
// 就在它旁边写注册，两者在同一屏代码里。
//
// 律：
//   - 注册序 = 复位序（可带 order 覆盖，与旧手写清单的次序对齐 —— 保险律）；
//   - 同 id 重复注册 = 替换（测试重导入不累积）；
//   - 单器官复位 throw 不打断全链（卸载不允许 throw）：记入 failed，
//     其余器官的复位义务照常执行 —— 诚实 = 把剩下的义务做完并如实上报。
//   - 双重复位幂等（器官自己的 reset 幂等是入册前提）。

export interface AutonomicOrgan {
  id: string;
  /** 复位反射（同步、幂等、不 throw —— throw 也被兜住记入 failed） */
  reset: () => void;
  /** 复位次序（缺省按注册序）；与旧手写清单次序对齐用 */
  order?: number;
  note?: string;
}

interface Entry extends AutonomicOrgan {
  seq: number; // 注册序（order 相同时的稳定次序）
}

const organs = new Map<string, Entry>();
let seqCounter = 0;

/** 器官入册（同 id 替换 —— 热重载/测试重导入不累积） */
export function registerAutonomic(o: AutonomicOrgan): void {
  organs.set(o.id, { ...o, seq: ++seqCounter });
}

/** 点名册（审计面：census/诊断消费） */
export function autonomicRoster(): string[] {
  return [...organs.values()]
    .sort((a, b) => (a.order ?? a.seq) - (b.order ?? b.seq) || a.seq - b.seq)
    .map(o => o.id);
}

/** 全链复位（卸载序唯一入口）：返回执行报告 —— failed 如实上报 */
export function runAutonomicReset(): { reset: string[]; failed: Array<{ id: string; error: string }> } {
  const reset: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const ordered = [...organs.values()]
    .sort((a, b) => (a.order ?? a.seq) - (b.order ?? b.seq) || a.seq - b.seq);
  for (const o of ordered) {
    try {
      o.reset();
      reset.push(o.id);
    } catch (e: any) {
      failed.push({ id: o.id, error: String(e?.message ?? e) });
    }
  }
  return { reset, failed };
}
