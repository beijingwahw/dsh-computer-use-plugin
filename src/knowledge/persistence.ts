// src/knowledge/persistence.ts
// 跨会话记忆（Anti-Amnesia）：隐知识库 + 世界模型的原子落盘与水合。
//
// 为什么这是认知架构的地基：无持久化的学习系统是逆行性遗忘症患者 ——
// 「越用越懂宿主」的前提是经验能活过进程边界。本模块是那道边界。
//
// 异常诚实铁律：
//   - save/load 一切 Result 降级，绝不 throw（旁路义务：落盘失败绝不击穿流水线）
//   - 原子写：tmp 文件 + rename（半写的状态文件 = 损坏的脑，宁可没有）
//   - 水合先验后写（器官内 restoreSnapshot 执法）：任一非法 ⇒ 整体拒绝，
//     绝不把半具尸体接活
//   - load 缺席/损坏 ⇒ 空脑开局（诚实的新生儿，不是崩溃的病人）
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'fs';
import { join } from 'path';
import type { Result } from './contracts';
import { InMemoryKnowledgeBase } from './knowledgeBase';
import { InMemoryWorldModel } from './worldModel';
import type { actionDynamics } from '../actionDynamics';

/** 状态文件名（stateDir 内布局 —— 器官各一文件，损坏隔离不传染） */
const KNOWLEDGE_FILE = 'knowledge.json';
const WORLD_MODEL_FILE = 'world-model.json';
/** Θ 纪元（海马固化）：反射动力学（前额叶动作记忆）的独立状态文件 */
const REFLEX_FILE = 'reflex-dynamics.json';

/**
 * 原子写（tmp + fsync + rename：读者要么看到完整旧态，要么看到完整新态）。
 * ΝΩ-28 任务6：rename 前补 fsyncSync（对齐 trust store / checkpoint 先例）——
 * rename 可先于数据块持久化，页缓存不算落盘：崩溃窗口内 rename 已生效而
 * 数据块未达盘 ⇒ 读到空/截断档。fsync 把数据块推到盘上再换名，崩溃一致性
 * 收口（脑是可水合的状态 —— 半档比没有更糟）。
 */
function atomicWriteJson(path: string, data: unknown): Result<void, Error> {
  const tmp = `${path}.tmp`;
  try {
    const fd = openSync(tmp, 'w');
    try {
      writeSync(fd, Buffer.from(JSON.stringify(data), 'utf8'));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
    return { ok: true, value: undefined };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: new Error(`atomic write failed for ${path}: ${msg}`) };
  }
}

/** 读 + 解析（缺席 ⇒ null；损坏 ⇒ 保留原文交上层诚实处置） */
function readJson(path: string): { ok: true; value: unknown } | { ok: false; error: Error } {
  try {
    if (!existsSync(path)) return { ok: true, value: null };
    return { ok: true, value: JSON.parse(readFileSync(path, 'utf8')) };
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: new Error(`read/parse failed for ${path}: ${msg}`) };
  }
}

/**
 * 水合失败错误（器官点名）：failed = 实际损坏的器官文件名单（'knowledge' |
 * 'world-model'）。上层损坏隔离据此只隔离真凶 —— 健康器官的档案不许陪葬
 * （器官各一文件，损坏隔离不传染 —— 旧实现任一器官损坏把两个文件都改名）。
 */
export class OrganLoadError extends Error {
  /** 损坏（读失败/快照非法）的器官名单 —— quarantine 的唯一执法依据 */
  readonly failed: Array<'knowledge' | 'world-model'>;

  constructor(failed: Array<'knowledge' | 'world-model'>, message: string) {
    super(message);
    this.name = 'OrganLoadError';
    this.failed = failed;
  }
}

/**
 * 状态仓（两个器官 + 一个账本的守护者）。
 * 与 MetricsLedger 分治：本类管「脑」（可水合的状态），账本管「史」
 * （append-only 的观测记录 —— 历史不可改写，不需要水合回内存）。
 */
export class KnowledgePersistence {
  /** 状态目录（只读公开：流水线 wire 的损坏隔离需要定位状态文件） */
  readonly stateDir: string;

  constructor(stateDir: string) {
    this.stateDir = stateDir;
  }

  /** 保存两器官（各自独立成败：知识库写失败不阻断世界模型落盘） */
  save(kb: InMemoryKnowledgeBase, wm: InMemoryWorldModel): Result<{ saved: Array<'knowledge' | 'world-model'> }, Error> {
    try {
      mkdirSync(this.stateDir, { recursive: true });
      const saved: Array<'knowledge' | 'world-model'> = [];
      const kbR = atomicWriteJson(join(this.stateDir, KNOWLEDGE_FILE), kb.exportSnapshot());
      if (kbR.ok) saved.push('knowledge');
      // 两器官独立落盘：先到的失败不短路后到的写入（saved 数组如实上报部分成功）
      const wmR = atomicWriteJson(join(this.stateDir, WORLD_MODEL_FILE), wm.exportSnapshot());
      if (wmR.ok) saved.push('world-model');
      const firstError = !kbR.ok ? kbR.error : !wmR.ok ? wmR.error : null;
      if (firstError) return { ok: false, error: firstError };
      return { ok: true, value: { saved } };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: new Error(`persistence save fault: ${msg}`) };
    }
  }

  /**
   * 水合两器官（in-place：调用方持有的实例被换脑）。
   * 缺席 ⇒ 空脑开局；损坏 ⇒ 诚实错误（上层决定重置还是停机）——
   * 绝不把损坏文件静默吞掉当空脑（那是数据丢失的伪装）。
   * 器官各一文件，损坏隔离不传染：一器官失败不阻断另一器官水合，
   * 失败面经 OrganLoadError.failed 点名（上层只隔离真凶文件）。
   */
  load(kb: InMemoryKnowledgeBase, wm: InMemoryWorldModel): Result<{ loaded: Array<'knowledge' | 'world-model'> }, Error> {
    try {
      const loaded: Array<'knowledge' | 'world-model'> = [];
      const failed: Array<'knowledge' | 'world-model'> = [];
      const failures: Array<{ organ: 'knowledge' | 'world-model'; error: Error }> = [];
      const kbRaw = readJson(join(this.stateDir, KNOWLEDGE_FILE));
      if (!kbRaw.ok) {
        failures.push({ organ: 'knowledge', error: kbRaw.error });
        failed.push('knowledge');
      } else if (kbRaw.value !== null) {
        const r = kb.restoreSnapshot(kbRaw.value);
        if (!r.ok) {
          const err = new Error(`knowledge snapshot corrupt: ${r.error.field}: ${r.error.reason}`);
          failures.push({ organ: 'knowledge', error: err });
          failed.push('knowledge');
        } else {
          loaded.push('knowledge');
        }
      }
      const wmRaw = readJson(join(this.stateDir, WORLD_MODEL_FILE));
      if (!wmRaw.ok) {
        failures.push({ organ: 'world-model', error: wmRaw.error });
        failed.push('world-model');
      } else if (wmRaw.value !== null) {
        const r = wm.restoreSnapshot(wmRaw.value);
        if (!r.ok) {
          const err = new Error(`world-model snapshot corrupt: ${r.error.field}: ${r.error.reason}`);
          failures.push({ organ: 'world-model', error: err });
          failed.push('world-model');
        } else {
          loaded.push('world-model');
        }
      }
      if (failures.length > 0) {
        return { ok: false, error: new OrganLoadError(failed, failures.map(f => f.error.message).join('; ')) };
      }
      return { ok: true, value: { loaded } };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: new Error(`persistence load fault: ${msg}`) };
    }
  }

  /**
   * Θ 纪元（海马固化）：反射动力学的独立落盘/水合。
   * 与 save/load（D-7 流水线的两器官生命周期）分治：actionDynamics 是全局
   * 单例，生命周期跟随插件（index.ts apply 水合 / 卸载落盘），不跟随单条
   * 流水线 run。契约同律：原子写、缺席 ⇒ 空脑开局、损坏 ⇒ 诚实错误。
   */
  saveReflex(ad: typeof actionDynamics): Result<boolean, Error> {
    try {
      mkdirSync(this.stateDir, { recursive: true });
      const r = atomicWriteJson(join(this.stateDir, REFLEX_FILE), ad.exportSnapshot());
      if (!r.ok) return { ok: false, error: r.error };
      return { ok: true, value: true };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: new Error(`persistence saveReflex fault: ${msg}`) };
    }
  }

  /** Θ 纪元：反射动力学水合（in-place 换脑；缺席 ⇒ 新生儿，损坏 ⇒ 病历） */
  loadReflex(ad: typeof actionDynamics): Result<boolean, Error> {
    try {
      const raw = readJson(join(this.stateDir, REFLEX_FILE));
      if (!raw.ok) return { ok: false, error: raw.error };
      if (raw.value === null) return { ok: true, value: false };
      const r = ad.restoreSnapshot(raw.value);
      if (!r.ok) {
        return { ok: false, error: new Error(`reflex snapshot corrupt: ${r.error.field}: ${r.error.reason}`) };
      }
      return { ok: true, value: true };
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: new Error(`persistence loadReflex fault: ${msg}`) };
    }
  }
}
