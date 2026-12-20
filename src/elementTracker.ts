// src/elementTracker.ts
// R 纪元（R-5 视觉层）：跨帧稳定元素 ID —— IoU 贪心跟踪器官。
//
// 问题：叠加图元素标签每帧重铸（帧 1 的 "3" 与帧 2 的 "3" 未必是同一控件）
// ⇒ 模型的「点 3 号」指令跨帧漂移，click_element 的 ID 语义每帧作废。
// 数学：交并比 IoU(a,b) = |a∩b|/|a∪b|；贪心二部图匹配（对偶按 IoU 降序
// 择配，阈值 0.4 —— 控件半重叠仍可跟，全移位不误认）配连续性代价 O(n²)，
// n = 屏上元素数（<50），微秒级。标签稳定性 = 帧间连续性的直接兑现：
// 同一物理控件跨帧保号；消失 5 帧后号码退役（防号码无限膨胀 + 复活误连）。
// 纯模块（跨调用记忆 —— 与 focusTracker 同生命周期形态）；reset 归零。
//
// ─── 进化纪元：滚动等变跟踪（位移假设投票 + 补偿质量评分）───
//
// 贪心 IoU 的结构性盲区：scroll_page 后**所有**内容按行距整体平移 —— 小控件
//（行高 ≈ 自身高度）平移后与原轨 IoU ≈ 0，全标签集体退役重铸；更阴险的是
// **错行陷阱**：均匀列表平移 ≈ k×行距 + 残差时，原轨 i 与新行 i−k 的局部
// 重叠 ≥ 阈值 —— 贪心把标签保给了**错误的物理元素**（静默的身份错认）。
// 等变跟踪的 RANSAC 形态：
//   ① 假设生成：全体 (轨道, 新矩形) 对的中心对齐偏移量化到 0.01 网格投票
//     —— 真实平移拿到 n 票（每条轨都给它的真身投票）；错行偏移也拿票
//    （周期布局的固有歧义）—— 歧义在评分阶段消解；
//   ② 假设评分：每个候选位移（含基线 (0,0)）跑补偿贪心匹配
//    （平移后 IoU 与原位 IoU 取最大 —— 钉死 chrome 与滚动人群两族通吃），
//     得分 = Σ 匹配对的 IoU。真实平移把真身对齐到 IoU≈1；错行假设只
//     拿到部分重叠（IoU≈0.67）—— 质量差消解周期歧义；
//   ③ 择优：最高分指派胜出；平手取基线（保守：静态帧零回归）。
// 纯确定性（票数/评分/坐标三级排序键）。O(候选数 × n²)，n < 50 ⇒ 微秒级。

export interface TrackedRect { x: number; y: number; width: number; height: number }

interface Track { label: number; rect: TrackedRect; missed: number }

const IOU_MATCH = 0.4;
const MAX_MISSED = 5;
/** 位移假设的量化网格（0.01 归一化 ≈ 20px@1080p —— 与 T-1 签名网格同律） */
const SHIFT_GRID = 100;
/** 假设的最小票数（<3 票的位移不配当假设 —— 可能是局部动画的偶然重合） */
const SHIFT_MIN_VOTES = 3;
/** 参与评分的非基线假设上限（票数降序 top-K） */
const SHIFT_MAX_CANDIDATES = 3;

let tracks: Track[] = [];
let nextLabel = 1;

function iou(a: TrackedRect, b: TrackedRect): number {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (inter <= 0) return 0;
  const union = a.width * a.height + b.width * b.height - inter;
  return union > 0 ? inter / union : 0;
}

/** 平移矩形（纯函数） */
function shiftRect(r: TrackedRect, dx: number, dy: number): TrackedRect {
  return { x: r.x + dx, y: r.y + dy, width: r.width, height: r.height };
}

/** 补偿 IoU：平移后位置与原位取最大 —— 滚动人群与钉死 chrome 两族通吃 */
function iouCompensated(track: TrackedRect, rect: TrackedRect, dx: number, dy: number): number {
  const moved = iou(shiftRect(track, dx, dy), rect);
  return (dx === 0 && dy === 0) ? moved : Math.max(moved, iou(track, rect));
}

/**
 * 位移假设投票：全体 (轨道, 新矩形) 对的中心对齐偏移 → 量化 → 计票。
 * 返回票数降序（平手取坐标字典序）的 top-K 非零位移候选。
 */
function voteShiftHypotheses(valid: TrackedRect[]): Array<{ dx: number; dy: number; votes: number }> {
  const votes = new Map<string, { dx: number; dy: number; votes: number }>();
  for (const t of tracks) {
    const tcx = t.rect.x + t.rect.width / 2, tcy = t.rect.y + t.rect.height / 2;
    for (const r of valid) {
      const dx = Math.round((r.x + r.width / 2 - tcx) * SHIFT_GRID) / SHIFT_GRID;
      const dy = Math.round((r.y + r.height / 2 - tcy) * SHIFT_GRID) / SHIFT_GRID;
      if (dx === 0 && dy === 0) continue; // 基线独立评分
      const key = `${dx},${dy}`;
      const v = votes.get(key) ?? { dx, dy, votes: 0 };
      v.votes += 1;
      votes.set(key, v);
    }
  }
  return [...votes.values()]
    .filter(v => v.votes >= SHIFT_MIN_VOTES)
    .sort((a, b) => b.votes - a.votes || a.dx - b.dx || a.dy - b.dy)
    .slice(0, SHIFT_MAX_CANDIDATES);
}

/** 补偿贪心匹配（IoU 降序择配，平手取先出现者）—— 返回指派与 ΣIoU 评分 */
function greedyMatch(
  valid: TrackedRect[],
  dx: number, dy: number,
): { assign: Map<number, number>; score: number } {
  const pairs: Array<{ t: number; r: number; v: number }> = [];
  for (let t = 0; t < tracks.length; t++) {
    for (let r = 0; r < valid.length; r++) {
      const v = iouCompensated(tracks[t].rect, valid[r], dx, dy);
      if (v >= IOU_MATCH) pairs.push({ t, r, v });
    }
  }
  pairs.sort((a, b) => b.v - a.v || a.t - b.t || a.r - b.r);
  const trackTaken = new Set<number>(), rectTaken = new Set<number>();
  const assign = new Map<number, number>(); // rectIdx → trackIdx
  let score = 0;
  for (const p of pairs) {
    if (trackTaken.has(p.t) || rectTaken.has(p.r)) continue;
    trackTaken.add(p.t); rectTaken.add(p.r);
    assign.set(p.r, p.t);
    score += p.v;
  }
  return { assign, score: Math.round(score * 1e6) / 1e6 };
}

/**
 * 跟踪一帧：输入本帧元素矩形（任意顺序），输出**稳定标签**（同一物理
 * 控件跨帧保号；滚动帧经位移假设投票后保号）。纯确定性。
 */
export function trackElements(rects: readonly TrackedRect[]): number[] {
  const valid = rects.filter(r =>
    [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0);

  // 假设池：基线 (0,0) + 投票 top-K；评分 = 补偿贪心匹配的 ΣIoU，平手取基线
  let best = greedyMatch(valid, 0, 0);
  for (const hyp of voteShiftHypotheses(valid)) {
    const m = greedyMatch(valid, hyp.dx, hyp.dy);
    if (m.score > best.score) best = m;
  }
  const assign = best.assign;

  // 更新：命中轨更新矩形 + missed=0；未命中轨 missed++（≤MAX_MISSED 保留）
  const out: number[] = [];
  const newTracks: Track[] = [];
  for (let r = 0; r < valid.length; r++) {
    const t = assign.get(r);
    if (t !== undefined) {
      tracks[t].rect = { ...valid[r] }; // E6：入轨即克隆 —— 防调用方随后改写共享矩形腐蚀跟踪态
      tracks[t].missed = 0;
      newTracks.push(tracks[t]);
      out.push(tracks[t].label);
    } else {
      // E6：同上 —— 调用方持有的 readonly 输入对象不驻留为内部状态
      const tr: Track = { label: nextLabel++, rect: { ...valid[r] }, missed: 0 };
      newTracks.push(tr);
      out.push(tr.label);
    }
  }
  // 消失轨保留窗口（短暂遮挡/滚动后回归可续号）
  const taken = new Set(assign.values());
  for (let t = 0; t < tracks.length; t++) {
    if (taken.has(t)) continue;
    tracks[t].missed += 1;
    if (tracks[t].missed <= MAX_MISSED) newTracks.push(tracks[t]);
  }
  tracks = newTracks;
  return out;
}

/** 生命周期归零（插件卸载 / 测试隔离） */
export function resetElementTracker(): void {
  tracks = [];
  nextLabel = 1;
}
