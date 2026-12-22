// ΠΑΝ-127（D-F5 清偿）：sleep 改自零出边叶导入（原借桶 actionVerifier.ts 构成
// value 二环；桶面同名符号仍经再分发可用）。
import { sleep } from './actionVerifier.shared.js';
import * as backend from './physicalBackend.js';
import { normalizeHash, hammingDistance, dhash } from './perceptualHash.js';
import { kernelRegistry } from './kernel/registry.js';
// 融合（E5 × Ξ-D）：噪声底自标定器入判距 —— 注册表值为地板，标定在其上自适应
import { noiseCalibrator } from './noiseCalibrator.js';
import { system } from './system.js';
/** 轮询直到屏幕稳定：服务端指纹轮询（meta_only —— 不编码不传图）。
 *  判距融合律（Ξ-D × E5）：注册表 verify.stableGap 是判距地板（缺省 1，
 *  双读点同键同步），噪声底自标定器在其上自适应 —— max(注册值, 标定容差)。
 *  标定冷启动 = 1 与旧字面量逐位一致；每次已判稳定的观测距离回喂数据流
 *  （免费同分布 H0 样本），标定随环境漂移在线追踪。
 *  Ψ 纪元（Ψ-1）：本循环是脊髓反射缺席时（服务 <0.6.0）的回退路径；
 *  stable/elapsedMs 字段供 E7 小脑计时在回退路径上继续回喂节律。 */
export async function waitForStableHash(pollMs, maxWaitMs, surface) {
    const stableGap = Math.max(kernelRegistry.getOrDefault('verify.stableGap', 1), noiseCalibrator.stableTolerance());
    const start = Date.now();
    let prev = await backend.captureProcessed({ metaOnly: true, wantHashes: true, ...(surface ? { surface } : {}) });
    if (surface && prev.surface !== surface) {
        throw new Error('Action evidence capture returned a different surface than requested.');
    }
    let prevHash = prev.dhash ? normalizeHash(prev.dhash) : '';
    let prevFrameId = prev.frameId ?? null;
    const maxPollMs = Number.isFinite(pollMs) ? Math.max(1, pollMs) : 1;
    // Most desktop actions settle within a few milliseconds. Start with a short
    // probe and grow only when the frame keeps moving, while retaining the
    // caller's poll interval as the hard ceiling for noisy/slow surfaces.
    let nextPollMs = Math.min(maxPollMs, 5);
    while (Date.now() - start < maxWaitMs) {
        // Deadline-aware backoff keeps the fallback path honest for short budgets.
        // A fixed poll interval could turn a 40 ms verification budget into a
        // 150 ms sleep before the loop even notices the deadline.
        const remaining = maxWaitMs - (Date.now() - start);
        if (remaining <= 0)
            break;
        // Do not start a new capture when the next complete interval reaches the
        // deadline. This keeps very short budgets deterministic even when the
        // timer fires a little early on a fast or instrumented runner.
        if (remaining <= nextPollMs) {
            await sleep(remaining);
            break;
        }
        await sleep(Math.min(nextPollMs, remaining));
        nextPollMs = Math.min(maxPollMs, Math.max(nextPollMs + 1, Math.ceil(nextPollMs * 2)));
        if (Date.now() - start >= maxWaitMs)
            break;
        const cur = await backend.captureProcessed({ metaOnly: true, wantHashes: true, ...(surface ? { surface } : {}) });
        if (surface && cur.surface !== surface) {
            throw new Error('Action evidence capture returned a different surface than requested.');
        }
        const hash = cur.dhash ? normalizeHash(cur.dhash) : '';
        const d = hammingDistance(prevHash, hash);
        if (hash && d <= stableGap) {
            noiseCalibrator.record(d); // 稳定观测 ⇒ H0 噪声底的免费样本
            return { hash, frameId: cur.frameId ?? null, stable: true, elapsedMs: Date.now() - start };
        }
        prevHash = hash;
        prevFrameId = cur.frameId ?? null; // 超时返回 (hash, frameId) 必须同帧 —— 指纹与帧环 id 配对错位会误导下游锚定
    }
    return { hash: prevHash, frameId: prevFrameId, stable: false, elapsedMs: Date.now() - start };
}
/** legacy 路径：buffer 轮询（sharp 可用且显式保留 buffer 时）—— 判距融合律同 hash 路径 */
export async function waitForStableFrame(pollMs, maxWaitMs) {
    const stableGap = Math.max(kernelRegistry.getOrDefault('verify.stableGap', 1), noiseCalibrator.stableTolerance());
    const start = Date.now();
    let prevBuf = await system.captureScreen();
    let prevHash = await dhash(prevBuf);
    const maxPollMs = Number.isFinite(pollMs) ? Math.max(1, pollMs) : 1;
    let nextPollMs = Math.min(maxPollMs, 5);
    while (Date.now() - start < maxWaitMs) {
        const remaining = maxWaitMs - (Date.now() - start);
        if (remaining <= 0)
            break;
        if (remaining <= nextPollMs) {
            await sleep(remaining);
            break;
        }
        await sleep(Math.min(nextPollMs, remaining));
        nextPollMs = Math.min(maxPollMs, Math.max(nextPollMs + 1, Math.ceil(nextPollMs * 2)));
        if (Date.now() - start >= maxWaitMs)
            break;
        const buf = await system.captureScreen();
        const hash = await dhash(buf);
        const d = hammingDistance(prevHash, hash);
        if (d <= stableGap) {
            noiseCalibrator.record(d);
            return { buffer: buf, hash };
        }
        prevBuf = buf;
        prevHash = hash;
    }
    return { buffer: prevBuf, hash: prevHash };
}
