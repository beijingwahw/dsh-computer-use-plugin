// src/vlm/semanticFovea.ts
// PG-5 语义中央凹：把「意图 × UI 记忆显著性 × 世界模型注意包络」融合成
// 确定性的注视候选。只有意图、相关记忆与模型空间证据同时成立时才允许改
// 注视；否则原样返回调用方的 Γ2 基准判决，保证无 intent 路径逐字节不变。
import { overlapCoefficient, tokenize } from '../uiMemory.js';
import { gazeRouter } from './codec.js';
function clamp01(n) {
    return Math.min(1, Math.max(0, n));
}
function finiteCenter(raw) {
    if (raw === null || typeof raw !== 'object')
        return null;
    const x = raw.x;
    const y = raw.y;
    if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y))
        return null;
    return { x: clamp01(x), y: clamp01(y) };
}
function cleanBase(raw) {
    if (raw === null || typeof raw !== 'object')
        return gazeRouter([]);
    const candidate = raw;
    if (!finiteCenter(candidate.center) || typeof candidate.route !== 'string' ||
        typeof candidate.score !== 'number' || !Number.isFinite(candidate.score) ||
        typeof candidate.fellBack !== 'boolean' || !Array.isArray(candidate.ranked)) {
        return gazeRouter([]);
    }
    return raw;
}
function cleanLandmarks(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const item of raw) {
        if (item === null || typeof item !== 'object')
            continue;
        const description = item.description;
        const center = finiteCenter(item.normalized);
        if (typeof description !== 'string' || description.trim() === '' || center === null)
            continue;
        const rawScore = item.score;
        const score = typeof rawScore === 'number' && Number.isFinite(rawScore) ? Math.max(0, rawScore) : undefined;
        out.push({ description, normalized: center, center, ...(score !== undefined ? { score } : {}) });
    }
    return out;
}
function cleanEnvelope(raw) {
    if (!Array.isArray(raw))
        return [];
    const out = [];
    for (const item of raw) {
        if (item === null || typeof item !== 'object')
            continue;
        const x = item.x;
        const y = item.y;
        const weight = item.weight;
        if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y) ||
            typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0)
            continue;
        out.push({ x: clamp01(x), y: clamp01(y), weight: clamp01(weight) });
    }
    return out;
}
/** 局部高斯采样：单格证据随距离衰减，绝不会把远处权重归一化成满置信。 */
function sampleEnvelope(envelope, center) {
    const sigma = 0.18;
    let weight = 0;
    for (const cell of envelope) {
        const dx = center.x - cell.x;
        const dy = center.y - cell.y;
        weight += cell.weight * Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma));
    }
    return clamp01(weight);
}
/**
 * PG-5 主入口：语义候选得分 = intent 文本重合度 × 归一化 uiMemory 显著性
 * × 世界模型局部包络权重，再交统一 gazeRouter 的路由先验裁决。候选分数
 * 不超过基准判决时原样返回 base，避免弱证据推动注视抖动。
 */
export function semanticFoveaRouter(input) {
    const raw = input !== null && typeof input === 'object' ? input : {};
    const base = cleanBase(raw.base);
    const intent = typeof raw.intent === 'string' ? raw.intent.trim() : '';
    if (intent === '')
        return base;
    const landmarks = cleanLandmarks(raw.landmarks);
    const envelope = cleanEnvelope(raw.envelope);
    if (landmarks.length === 0 || envelope.length === 0)
        return base;
    const intentTokens = tokenize(intent);
    if (intentTokens.length === 0)
        return base;
    const explicitScores = landmarks.map(l => l.score).filter((n) => n !== undefined);
    const maxMemory = explicitScores.length > 0 ? Math.max(...explicitScores) : 1;
    const candidates = [];
    const evidence = [];
    for (let i = 0; i < landmarks.length; i++) {
        const landmark = landmarks[i];
        const intentRelevance = overlapCoefficient(intentTokens, tokenize(landmark.description));
        if (intentRelevance <= 0)
            continue;
        const memorySalience = landmark.score === undefined ? 1 : maxMemory > 0 ? landmark.score / maxMemory : 0;
        const envelopeWeight = sampleEnvelope(envelope, landmark.center);
        const score = clamp01(intentRelevance * memorySalience * envelopeWeight);
        if (score <= 0)
            continue;
        candidates.push({ route: 'semantic', center: landmark.center, taskRelevance: score });
        evidence.push({ landmarkIndex: i, intentRelevance, memorySalience, envelopeWeight, score });
    }
    if (candidates.length === 0)
        return base;
    const routed = gazeRouter(candidates);
    if (routed.fellBack || routed.score <= base.score)
        return base;
    let winnerIndex = 0;
    for (let i = 1; i < evidence.length; i++) {
        const rounded = Math.round(evidence[i].score * 1000) / 1000;
        const best = Math.round(evidence[winnerIndex].score * 1000) / 1000;
        if (rounded > best)
            winnerIndex = i;
    }
    const winner = evidence[winnerIndex];
    return winner ? { ...routed, semantic: winner } : routed;
}
/**
 * 从世界模型读取 4×4 点击格转移首名概率，形成确定性注意包络。
 * 键方言与 prophecy/counterfactual 单源：click@xy；任何单格故障仅跳过该格。
 */
export function worldModelAttentionEnvelope(port, fromType) {
    if (port === null || port === undefined || typeof port.predict !== 'function')
        return [];
    if (typeof fromType !== 'string' || fromType === '')
        return [];
    const out = [];
    for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
            try {
                const prediction = port.predict(fromType, `click@${x}${y}`);
                const prob = prediction?.top?.prob;
                if (typeof prob !== 'number' || !Number.isFinite(prob) || prob <= 0)
                    continue;
                out.push({ x: (x + 0.5) / 4, y: (y + 0.5) / 4, weight: clamp01(prob) });
            }
            catch {
                // 读模型是旁路增益：单格故障不毒化整张包络。
            }
        }
    }
    return out;
}
