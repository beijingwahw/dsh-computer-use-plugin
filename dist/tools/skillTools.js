// src/tools/skillTools.ts
// 第五轮创新的工具面：技能的写 / 查 / 用三件套。
//   save_skill  — 手动把日志片段固化为技能（自动归纳之外的补充入口）
//   match_skill — 新任务先查库：可靠度加权匹配，命中即省去全程探索
//   run_skill   — 一键执行技能；成败回写可靠度（越用越准的闭环）
import { defineTool } from '@deepseek-ai/dsh-tools';
// J 纪元修正：类型改 type-only 导入 —— Node strip-only 运行时下
// `import { Skill }`（接口按值导入）会抛 "does not provide an export named 'Skill'"
import { skillLibrary, betaReliability } from '../skillLibrary.js';
// W4-1（A1）：宏执行面 —— 排练门禁 + 宏链解析（run_skill 的升级原料）
import { resolveMacroChain } from '../macroExecutor.js';
import { sharedMacroRehearsalGate, MACRO_REHEARSAL_GATE } from '../sandbox/macroRehearsal.js';
import { failureMemory } from '../failureMemory.js';
import { journal } from '../journal.js';
import { system } from '../system.js';
// 融合纪（Δ 断桥二 × 审计#1/ΝΩ-5）：宏级预检保留 replayGate 四律 fail-fast；
// 步级执行/令牌审判/预留结算走 replayOneTraced 单源（与 replay_actions 同律）。
import { prescanReplay } from '../replayGate.js';
// Λ 纪元（忆-1/忆-2）：技能 v2 解析（选择器重锚 + 槽绑定）+ 教训正区展示
import { resolveStep } from '../skillResolve.js';
import { readTextAny } from '../textReader.js';
import { replayOneVerified, replayStepExecuted } from './replayActions.js';
import { cleanupReplayInputHolds, loadReplayInputHoldBaseline, replayInputHoldEnabled, ReplayInputHoldTracker, } from '../replayInputHold.js';
import { assertActionAllowed, SAFETY_GATE_BLOCK } from './actionGate.js';
// D-G5（W8-C1 收口 · run_skill 公证）：技能重放的轨迹见证铸证面（replay_actions
// 同款接线 —— 步指纹 + 三态结局 + 整体成败入 notary 锚；公证缺席诚实降级）。
import { anchorReplayTrajectory, replayStepFingerprint, } from '../notary/index.js';
import * as backend from '../physicalBackend.js';
import { normalizeHash, similarity } from '../perceptualHash.js';
// W5-0（A/B 接线）：排练场景的记忆元素面 + 技能联邦本地命中记账
import { uiMemory } from '../uiMemory.js';
import { skillFederation, skillFingerprintOf } from '../skillFederation.js';
import { authorizeSkillProvenance } from '../skillProvenance.js';
// ─── Y-7 技能后置条件（Epoch Y：可靠度回写从「Actor 说了算」到「场景作证」）───
//
// 数学：技能归纳时记录离场指纹 H_exit（终态世界的 dhash）；run_skill 完毕
// 取当前指纹 H_now，verified ⇔ sim(H_exit, H_now) ≥ τ（UI 含时钟等微变，
// dhash 对此鲁棒故阈值取 0.75 而非 0.95）。回写策略：仅 verified 的成功
// 记 successCount；未验证的成功只记 attemptCount 并在锚点声明「未经场景
// 作证」—— 技能的可靠度从此是世界盖戳的量，不是自我报告的量。
export const POSTCONDITION_THRESHOLD = 0.75;
export function judgePostcondition(exitHash, currentHash, threshold = POSTCONDITION_THRESHOLD) {
    if (!exitHash)
        return { verified: false, similarity: null, reason: 'no-exit-fingerprint' };
    if (!currentHash)
        return { verified: false, similarity: null, reason: 'hash-unavailable' };
    const sim = similarity(normalizeHash(exitHash), normalizeHash(currentHash));
    return sim >= threshold
        ? { verified: true, similarity: Math.round(sim * 1000) / 1000, reason: 'verified' }
        : { verified: false, similarity: Math.round(sim * 1000) / 1000, reason: 'below-threshold' };
}
function isExitHash(value) {
    return typeof value === 'string' && (/^[0-9a-f]{16}$/i.test(value) || /^[01]{64}$/.test(value));
}
function exitTargetsOf(steps) {
    const targets = [];
    for (const step of steps) {
        const raw = step.args?.surface;
        let target;
        if ((step.tool === 'click_mouse' || step.tool === 'drag_mouse') && raw !== undefined) {
            if (typeof raw !== 'string')
                throw new Error('[skillTools] invalid surface id');
            const spec = backend.parseSurfaceId(raw);
            target = spec.kind === 'host' ? backend.hostSurface(spec.index) : backend.androidSurface(spec.serial);
        }
        else {
            target = null;
        }
        if (!targets.includes(target))
            targets.push(target);
    }
    return targets;
}
async function captureExitHashes(targets) {
    const hashes = new Map();
    for (const target of targets) {
        try {
            const cap = await backend.captureProcessed({
                metaOnly: true,
                wantHashes: true,
                ...(target !== null ? { surface: target } : {}),
            });
            const sameSurface = target === null ? cap.surface == null : cap.surface === target;
            hashes.set(target, sameSurface && isExitHash(cap.dhash) ? cap.dhash : null);
        }
        catch {
            hashes.set(target, null);
        }
    }
    return hashes;
}
function exitBaselineOf(store, target) {
    const value = target === null
        ? store.exitFingerprint
        : store.exitFingerprintsBySurface && Object.prototype.hasOwnProperty.call(store.exitFingerprintsBySurface, target)
            ? store.exitFingerprintsBySurface[target]
            : undefined;
    return isExitHash(value) ? value : undefined;
}
function summarizePostcondition(checks, includeSurfaces, minted) {
    if (checks.length === 0) {
        return {
            verified: false,
            similarity: null,
            reason: 'hash-unavailable',
            ...(includeSurfaces ? { surfaces: [] } : {}),
        };
    }
    const reason = checks.some(c => c.reason === 'below-threshold') ? 'below-threshold'
        : checks.some(c => c.reason === 'no-exit-fingerprint') ? 'no-exit-fingerprint'
            : checks.some(c => c.reason === 'hash-unavailable') ? 'hash-unavailable'
                : minted ? 'baseline-minted' : 'verified';
    const similarities = checks.map(c => c.similarity).filter((s) => s !== null);
    return {
        verified: reason === 'verified' || reason === 'baseline-minted',
        similarity: similarities.length > 0 ? Math.min(...similarities) : null,
        reason,
        ...(includeSurfaces ? { surfaces: checks } : {}),
    };
}
function evaluateExitPostcondition(store, targets, hashes, mintMissing) {
    const checks = [];
    const surfaceHashes = { ...store.exitFingerprintsBySurface };
    let scalarHash = store.exitFingerprint;
    let minted = false;
    for (const target of targets) {
        const currentHash = hashes.get(target) ?? null;
        const exitHash = exitBaselineOf(store, target);
        if (exitHash === undefined && mintMissing && currentHash !== null) {
            minted = true;
            if (target === null)
                scalarHash = currentHash;
            else
                surfaceHashes[target] = currentHash;
            checks.push({ surface: target, verified: true, similarity: null, reason: 'baseline-minted' });
            continue;
        }
        let verdict;
        try {
            verdict = judgePostcondition(exitHash, currentHash);
        }
        catch {
            verdict = { verified: false, similarity: null, reason: 'hash-unavailable' };
        }
        checks.push({ surface: target, ...verdict });
    }
    if (minted) {
        if (scalarHash !== undefined)
            store.exitFingerprint = scalarHash;
        else
            delete store.exitFingerprint;
        if (Object.keys(surfaceHashes).length > 0)
            store.exitFingerprintsBySurface = surfaceHashes;
    }
    return {
        post: summarizePostcondition(checks, targets.some(target => target !== null), minted),
        minted,
    };
}
function stampExitFingerprints(store, targets, hashes) {
    if (targets.length === 0 || targets.some(target => !isExitHash(hashes.get(target))))
        return false;
    const surfaceHashes = { ...store.exitFingerprintsBySurface };
    for (const target of targets) {
        const hash = hashes.get(target);
        if (target === null)
            store.exitFingerprint = hash;
        else
            surfaceHashes[target] = hash;
    }
    if (Object.keys(surfaceHashes).length > 0)
        store.exitFingerprintsBySurface = surfaceHashes;
    if (!targets.includes(null))
        delete store.exitFingerprint;
    return true;
}
// ΠΑΝ-17：模板首次成功执行按实际绑定 surface 铸造离场基准；旧无 surface
// 模板继续使用 scalar exitFingerprint，显式 surface 绝不回退主屏。
import { sleep } from '../actionVerifier.js';
import { contextManager } from '../contextManager.js';
// ─── W5-0（A 接线 · W4-1 A1）：run_skill 排练场景源 —— 记忆元素面铸造 ───
//
// 工具层此前无帧元素清单（scene: undefined ⇒ 低可靠宏诚实拒绝）。本原语把
// 场景证据接通：uiMemory 的 landmark 是「验证生效过的真实控件位」（autoRemember
// 只在 effect.detected 时 remember —— 记忆即世界盖过戳的元素面）；contextManager
// 的场景指纹（lastImageRecord().hash）作 recall 的场景加成源（gaze/注视经济同源
// 的语境物料）。landmark 是点 ⇒ 铸控件级小窗（±0.04 夹 [0,1]）。零记忆 ⇒
// undefined（诚实缺席，与接线前逐字节一致）；一切面绝不抛（旁路义务）。
const REHEARSAL_LANDMARK_HALFBOX = 0.04;
/** W5-0（A）：排练场景铸造（uiMemory 元素面 + contextManager 场景指纹加成） */
function rehearsalSceneFromMemory(query) {
    try {
        const sceneHash = contextManager.lastImageRecord()?.hash;
        const hits = uiMemory.recall(query, 8, sceneHash);
        if (!Array.isArray(hits) || hits.length === 0)
            return undefined;
        const r = REHEARSAL_LANDMARK_HALFBOX;
        const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0.5));
        return hits
            .filter(lm => lm && typeof lm.description === 'string' && lm.description.trim() !== ''
            && lm.normalized && Number.isFinite(lm.normalized.x) && Number.isFinite(lm.normalized.y))
            .map(lm => {
            const x = clamp01(lm.normalized.x), y = clamp01(lm.normalized.y);
            return {
                label: lm.description.slice(0, 64),
                bbox: { x0: clamp01(x - r), y0: clamp01(y - r), x1: clamp01(x + r), y1: clamp01(y + r) },
            };
        });
    }
    catch {
        return undefined; // 记忆面故障 = 场景缺席（低可靠宏照旧诚实拒绝）
    }
}
// ─── W5-0（B 接线 · W4-2 G3）：本地技能匹配命中 ⇒ 联邦 dormant 激活记账 ───
//
// 注入三律之三的最小挂点：match_skill 命中本地技能时，按上传侧同一指纹式
// （skillFingerprintOf(sceneFingerprint, stepsDigest)——listSkillDigests 的摘要律
// 与 buildSkillUploads 同键）回调 skillFederation.noteLocalHit。未知指纹的命中
// 诚实忽略（联邦候选缺席 ⇒ no-op）；纯记账零行为面 —— 不改召回、不改排序、
// 绝不炸匹配主流程。命中 2 次激活（SKILL_ACTIVATE_LOCAL_HITS）由联邦自身执法。
function noteFederationLocalHits(hits) {
    try {
        if (!Array.isArray(hits) || hits.length === 0)
            return;
        const digests = skillLibrary.listSkillDigests();
        if (!Array.isArray(digests) || digests.length === 0)
            return;
        for (const h of hits) {
            const name = typeof h?.name === 'string' ? h.name : undefined;
            if (name === undefined)
                continue;
            const d = digests.find(x => x && x.skillId === name);
            if (!d)
                continue;
            skillFederation.noteLocalHit(skillFingerprintOf(d.sceneFingerprint, d.stepsDigest));
        }
    }
    catch { /* 联邦记账是旁路义务：失败绝不炸匹配主流程 */ }
}
export function createSaveSkillTool() {
    return defineTool({
        name: 'save_skill',
        description: 'Saves a recent successful action sequence (from the journal) as a reusable named skill. ' +
            'Call this after completing a workflow that may be needed again later.',
        parameters: {
            description: {
                type: 'string', required: true,
                description: 'What task does this skill accomplish? Used for matching future requests (e.g., "打开 GitHub 并搜索仓库").',
            },
            from_step: { type: 'number', description: '0-based start index in the journal. Default: start of the current task.' },
            to_step: { type: 'number', description: '0-based end index (inclusive). Default: latest.' },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            // from_step 钳制下界（与 replayActions 同律）：负数经 slice 语义变成「从尾部倒数」，
            // 会把非预期区段铸成技能；to_step 同律补下界（J 纪元 —— 见 replayActions 注）
            const from = Math.max(0, args.from_step ?? 0);
            const all = journal.list();
            const to = Math.max(from, Math.min(all.length - 1, args.to_step ?? all.length - 1));
            // 过滤不可重放工具：click_element 依赖运行时缓存；dismiss_popup 是模型侧
            // 恢复指令（无机械动作）—— 留在宏里只会让 run_skill 误记失败
            const steps = all.slice(from, to + 1)
                .filter(e => e.tool !== 'click_element' && e.tool !== 'dismiss_popup')
                .map(e => ({ tool: e.tool, args: e.args ?? {} }));
            if (steps.length === 0) {
                return `[Error]: No replayable actions in range [${from}, ${to}].`;
            }
            const skill = skillLibrary.induce(args.description, steps, contextManager.lastImageRecord()?.hash);
            if (!skill) {
                return `[Error]: Skill library is disabled (enableSkillLibrary=false).`;
            }
            // Y-7 后置条件：按实际执行屏幕捕获离场指纹；显式 surface 不借主屏标量。
            let exitNote = '';
            try {
                const targets = exitTargetsOf(skill.steps);
                const hashes = await captureExitHashes(targets);
                if (stampExitFingerprints(skill, targets, hashes)) {
                    skillLibrary.save();
                    exitNote = ' [exit fingerprint recorded]';
                }
            }
            catch {
                exitNote = '';
            }
            const dup = skill.successCount > 1 ? ' (existing skill reinforced)' : '';
            return `[System]: Skill #${skill.id} "${skill.name}" saved with ${skill.steps.length} step(s)${dup}. ` +
                `Reliability ${skill.successCount}/${skill.attemptCount}.${exitNote} Reuse via match_skill + run_skill.`;
        },
    });
}
export function createMatchSkillTool(config) {
    return defineTool({
        name: 'match_skill',
        description: 'Searches the skill library for previously learned workflows matching a task description ' +
            '(exact-token OR semantic-vector match), and surfaces known FAILED approaches from failure memory. ' +
            'When nothing matches, skill DNA recombination may synthesize a new skill from gene segments of related ones. ' +
            'Call this BEFORE planning a complex task.',
        parameters: {
            query: {
                type: 'string', required: true,
                description: 'The task you are about to perform, in natural language.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            const currentScene = contextManager.lastImageRecord()?.hash;
            // 双记忆对照检索：正向技能（什么有效） + 负向失败（什么无效）同时召回
            const query = args.query || journal.currentTask();
            const hits = skillLibrary.match(query, currentScene, 3);
            const antiHits = failureMemory.match(query, currentScene, 3);
            // C-2 DNA 重组：无命中技能时尝试基因拼接合成（想象力的工具面）
            let synthNote = '';
            if (hits.length === 0 && config.enableRecombination && config.enableSkillLibrary) {
                const { skill, plan } = skillLibrary.recombine(query, currentScene);
                if (skill) {
                    const lineage = plan.map(p => `#${p.skillId} (${p.reason})`).join(' + ');
                    synthNote = `\n[Synthesized]: No exact skill matched, so gene segments were recombined into new skill ` +
                        `#${skill.id} "${skill.name}" (${skill.steps.length} steps, lineage: ${lineage}). ` +
                        `It starts unverified (0/0) — run it with confirm=true and the outcome will calibrate its reliability.`;
                    hits.push(skill);
                }
            }
            if (hits.length === 0) {
                // F-1 文法归纳前馈：无技能命中时，从行动日志挖「重复着自己却未被固化」的序列
                // （SEQUITUR：能被短文法压缩的行为就是结构 —— 结构就是技能的胚胎）
                let motifNote = '';
                if (config.enableSkillLibrary) {
                    const motifs = skillLibrary.mineMotifs();
                    if (motifs.length > 0) {
                        const top = motifs.map(m => `- [${m.steps.length} steps × ${m.usage} times] ${m.steps.slice(0, 4).map(s => s.tool).join(' → ')}` +
                            `${m.steps.length > 4 ? ' → …' : ''}`).join('\n');
                        motifNote = `\n[Recurring motifs in your own journal (grammar-induced)]:\n${top}\n` +
                            `These sequences repeat but are not yet skills — call save_skill to crystallize one.`;
                    }
                }
                if (antiHits.length > 0) {
                    const anti = antiHits.map(a => `- tried "${a.approach}" -> ${a.symptom} (score=${a.score})`).join('\n');
                    return `[System]: No matching skills, but ${antiHits.length} known FAILED approach(es) for this context:\n` +
                        `${anti}\n[Next Step]: Avoid repeating the above. The normal explore-act-verify loop still applies — ` +
                        `try a different modality or route from the start.${motifNote}`;
                }
                return `[System]: No matching skills. Proceed with the normal explore-act-verify loop; ` +
                    `consider save_skill afterwards if this workflow is worth remembering.${motifNote}`;
            }
            const lines = hits.map(s => {
                const reliability = s.attemptCount > 0 ? Math.round((s.successCount / s.attemptCount) * 100) : 0;
                const via = s.matched_via ? ` via=${s.matched_via}` : '';
                const synthTag = s.synthesized ? ' [synthesized, unverified]' : '';
                // E-5 透明面：可靠度附 95% 可信区间 —— 「67%±46%」与「67%±9%」是两种决策依据
                const ci = Array.isArray(s.ci95) ? ` ci95=[${s.ci95[0]}, ${s.ci95[1]}]` : '';
                // G-5 多目标透明：非支配候选标注（没有别的候选在相关×可靠×新近全轴更优）
                const pareto = s.pareto_optimal ? ' [Pareto-optimal]' : '';
                const preview = s.steps.slice(0, 5).map((st, i) => `    ${i + 1}. ${st.tool} ${JSON.stringify(st.args).slice(0, 80)}`).join('\n');
                const more = s.steps.length > 5 ? `\n    ... (+${s.steps.length - 5} more)` : '';
                // 忆-7：可执行跨链标注 —— 知识库里挂着此技能的命题条目在场 ⇒ 该技能
                // 的检索命中带「可排练验证」标记（dream_search 一步即可验证肌肉仍真）
                let execTag = '';
                try {
                    const svc = typeof globalThis !== 'undefined'
                        ? globalThis.__dsh_kb_instance : undefined;
                    if (svc && typeof svc.entriesWithExecutable === 'function'
                        && svc.entriesWithExecutable(s.id).length > 0) {
                        execTag = ' [executable: rehearsal-verifiable via dream_search]';
                    }
                }
                catch { /* 知识面缺席 ⇒ 无标注（诚实降级） */ }
                return `- #${s.id} "${s.name}" reliability=${reliability}%${ci} score=${s.score ?? '-'}${via}${pareto}${synthTag}${execTag}\n` +
                    `  does: ${s.description}\n${preview}${more}`;
            });
            // W5-0（B 接线 · W4-2 G3）：本地匹配命中 ⇒ 联邦 dormant 激活记账
            //（上传/激活同键指纹；未知指纹 no-op；纯旁路绝不炸匹配）
            noteFederationLocalHits(hits);
            // W4-1（A1）：matchTemplates 召回附段 —— 参数化模板与字面量技能并列呈现，
            // 两套召回并行模型自选（模板是泛化形态；执行经 run_skill 的 template_id 路径，
            // 洞由当前世界读取绑定，绑定失败自动回退母体技能 —— W3-2 语义）
            let templateSection = '';
            if (config.enableSkillLibrary) {
                try {
                    const tplHits = skillLibrary.matchTemplates({ sceneHash: currentScene ?? undefined, k: 3 });
                    if (tplHits.length > 0) {
                        const tplLines = tplHits.map(t => {
                            const rel = t.attemptCount > 0
                                ? Math.round((t.successCount / t.attemptCount) * 100) : 0;
                            const parents = Array.isArray(t.parents) ? ` parents=${t.parents.join(',')}` : '';
                            const holes = t.steps
                                .flatMap(st => Object.entries(st.args))
                                .filter(([, slot]) => slot?.kind === 'hole')
                                .map(([key, slot]) => `${key}<${slot.type}:${slot.source}>`)
                                .slice(0, 6);
                            return `- ${t.name} (template_id=${t.id}) holes=${t.holes}${parents} reliability=${rel}% via=${t.matched_via} score=${t.score}\n` +
                                `  does: ${t.description}\n` +
                                `  parameter slots: ${holes.length > 0 ? holes.join(', ') : '(none listed)'}`;
                        });
                        templateSection = `\n[Parameterized templates (generalized skills — holes bound at runtime)]:\n${tplLines.join('\n')}\n` +
                            `Execute with run_skill template_id=<id> (bind failure falls back to parent literal skill).`;
                    }
                }
                catch { /* 模板召回是增益不是依赖 —— 失败静默（既有输出零变化） */ }
            }
            // 负向对照：技能命中但同场景存在失败记忆时，显式标注技能步骤中的已知死路段
            let antiSection = '';
            if (antiHits.length > 0) {
                const anti = antiHits.map(a => `- "${a.approach}" failed with: ${a.symptom}`).join('\n');
                antiSection = `\n[Known failures in this context] (do NOT repeat):\n${anti}`;
            }
            // Λ 忆-2：正教训区（tips）—— Mobile-Agent-E 双层经验的 tips 侧：
            // 与负对照同场呈现，检索面从「只警告死路」升格为「正负教训区」
            let tipsSection = '';
            try {
                const tips = failureMemory.tips(3);
                if (tips.length > 0) {
                    tipsSection = '\n[Lessons learned] (recent tips — heuristics, weigh by context):\n' +
                        tips.map(t => `- ${t.lesson}`).join('\n');
                }
            }
            catch { /* tips 旁路缺席不遮挡技能检索 */ }
            // 融合（W4-1 模板召回 × Λ 忆-2 正教训区）：三-section 并列呈现
            return `[System]: ${hits.length} matching skill(s):\n${lines.join('\n')}${templateSection}${antiSection}${tipsSection}\n` +
                `[Next Step]: If a skill fits, call run_skill with confirm=true (verify with take_screenshot afterwards). ` +
                `Otherwise execute manually — skills are priors, not guarantees (UIs change).`;
        },
    });
}
/**
 * W4-1（A1）：run_skill 的宏轨迹摘要 —— 宏解析 + 排练门禁判词的工具结果形态
 * （Token 纪律：紧凑判词，全量证据在 execution_log）。
 */
function macroGateTrace(resolved, gate) {
    const source = resolved.ok
        ? { kind: resolved.source.kind, id: resolved.source.id, name: resolved.source.name }
        : null;
    return {
        resolved: resolved.ok,
        ...(source ? { source } : {
            resolve_error: `${resolved.reason}: ${resolved.detail}`,
        }),
        rehearsal_gate: {
            required: gate.required,
            verdict: gate.verdict,
            allowed: gate.allowed,
            ...(gate.muscleEntryId ? { muscle_entry: gate.muscleEntryId } : {}),
            // ΝΩ-30：词表外步数观测面（诚实归因 —— degraded「为何零证据」第一候选）。
            // producer 已算出却此前整体丢弃；条件展开镜像兄弟 muscle_entry，0/缺席诚实归无。
            ...(gate.unsupportedSteps !== undefined ? { unsupported_steps: gate.unsupportedSteps } : {}),
            note: gate.note,
        },
        ...(resolved.ok && resolved.fallbackReason ? { fallback_reason: resolved.fallbackReason } : {}),
    };
}
export function createRunSkillTool(config) {
    return defineTool({
        name: 'run_skill',
        description: 'Executes a saved skill step-by-step. Skills encode previously verified action sequences. ' +
            'The outcome updates the skill reliability automatically. Requires confirm=true. ' +
            'W4-1: template_id executes a parameterized template (holes bound at runtime; bind failure falls back ' +
            'to the parent literal skill); low-reliability skills and template products must first pass a sandbox ' +
            'virtual rehearsal gate before host dispatch. ' +
            'NΩ-5: skills containing irreversible steps (send/delete/pay/submit...) were recorded with approval ' +
            'tokens that are necessarily expired now — pass a freshly granted approval_token to authorize the ' +
            'dangerous steps of the replay through the same gate chain as live tool calls.',
        parameters: {
            id: { type: 'number', description: 'Skill ID from match_skill (omit when using template_id).' },
            template_id: { type: 'number', description: 'W4-1: Parameterized template ID from match_skill (hole binding; falls back to parent skill on failure).' },
            confirm: { type: 'boolean', required: true, description: 'Must be explicitly true to execute.' },
            text: { type: 'string', description: 'W4-1: Parameterized text argument — overrides type_text steps and binds string holes.' },
            approval_token: {
                type: 'string',
                description: 'NΩ-5: One-shot token from request_approval (freshly granted via grant_approval). ' +
                    'Required when the skill contains irreversible steps (send/delete/pay/submit...): the tokens ' +
                    'recorded inside the skill steps are expired by now, so this parameter replaces them for the ' +
                    'dangerous steps and is validated through the same approval gate as live tool calls. Without it ' +
                    'the dangerous steps fail honestly and are NOT dispatched.',
            },
            params_json: {
                type: 'string',
                description: 'JSON object binding {{slot:name}} placeholders for parameterized (v2) skills, ' +
                    'e.g. "{\\"filename\\":\\"report.txt\\"}". Unbound slots or failed selector re-anchors halt the replay before later steps dispatch.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            // W4-1（A1）：宏解析先行 —— skillId 直取 / templateId 绑洞（text 参数作
            // string 洞的绑定源与 type_text 槽覆盖；绑定失败回退母体字面量技能）
            const textParam = typeof args.text === 'string' && args.text !== '' ? args.text : undefined;
            const resolved = resolveMacroChain({
                ...(typeof args.id === 'number' ? { skillId: args.id } : {}),
                ...(typeof args.template_id === 'number' ? { templateId: args.template_id } : {}),
                ...(textParam !== undefined
                    ? { args: { text: textParam }, holeReader: (req) => (req.type === 'string' ? textParam : undefined) }
                    : {}),
            });
            if (!resolved.ok) {
                return `[Error]: Macro resolution failed (${resolved.reason}): ${resolved.detail}`;
            }
            const skill = resolved.source.kind === 'template'
                ? null
                : skillLibrary.get(resolved.source.id);
            if (resolved.source.kind !== 'template' && !skill) {
                return `[Error]: Skill #${args.id} not found. Call match_skill to list available skills.`;
            }
            // ΠΑΝ-17（模板指纹铸造）：模板路径按实际绑定 surface 逐屏铸造或验收离场
            // 基准；旧无 surface 模板继续使用 scalar exitFingerprint。
            const tpl = resolved.source.kind === 'template'
                ? skillLibrary.getTemplate(resolved.source.id)
                : undefined;
            if (args.confirm !== true) {
                const anchorSkill = skill ?? {
                    id: resolved.source.id, name: resolved.source.name,
                    steps: resolved.steps.length,
                    description: skillLibrary.getTemplate(resolved.source.id)?.description ?? '(template)',
                };
                return JSON.stringify({
                    status: 'ACTION_REQUIRED',
                    state_anchor: {
                        skill: `#${anchorSkill.id} "${anchorSkill.name}"`,
                        steps: anchorSkill.steps,
                        does: anchorSkill.description,
                    },
                    macro_trace: macroGateTrace(resolved, {
                        required: false, verdict: 'not-required', allowed: true,
                        note: '待确认（confirm=false）—— 门禁尚未评估',
                    }),
                    next_step: 'Review the skill steps via match_skill, then call run_skill with confirm=true to execute.',
                }, null, 2);
            }
            if (resolved.steps.length > config.replayMaxSteps) {
                return `[Error]: Skill has ${resolved.steps.length} steps, exceeding replayMaxSteps (${config.replayMaxSteps}).`;
            }
            let skillProvenanceEvidence;
            if (config.autonomySkillProvenance === true) {
                const decision = authorizeSkillProvenance({
                    ...(skill === null ? {} : { skill }),
                    ...(tpl === undefined ? {} : { template: tpl }),
                    steps: resolved.steps,
                    config,
                });
                if (!decision.allowed) {
                    return JSON.stringify({
                        status: 'FAILED',
                        state_anchor: {
                            skill: `#${resolved.source.id} "${resolved.source.name}"`,
                            error: 'skill-provenance-rejected',
                            reason_code: decision.reasonCode,
                            authority: decision.authority,
                            digest: decision.digest,
                        },
                        execution_log: '',
                        next_step: 'Do NOT execute this sensitive or destructive skill from untrusted memory. ' +
                            'Re-learn it from a clean host-authorized run, or have the host bind trusted provenance to the exact current skill content.',
                    }, null, 2);
                }
                skillProvenanceEvidence = decision;
            }
            // ── W4-1（A1）：排练门禁 —— 可靠度 < 0.5 的技能 / 模板绑定产物必须先在
            //    sandbox MuscleMemoryStore 虚拟排练通过才许宿主派发（同律于 runtime
            //    的 macro case）。工具层无当前帧元素清单 ⇒ 场景缺席 ⇒ 低可靠宏诚实
            //    拒绝（防御式：低可靠 + 零世界证据不放行）。
            const reliability = resolved.source.kind === 'template'
                ? betaReliability(skillLibrary.getTemplate(resolved.source.id)?.successCount ?? 0, skillLibrary.getTemplate(resolved.source.id)?.attemptCount ?? 0).mean
                : betaReliability(skill.successCount, skill.attemptCount).mean;
            const gateVerdict = sharedMacroRehearsalGate.gate({
                reliability,
                steps: resolved.steps,
                // W5-0（A 接线 · W4-1 A1）：排练场景源接通 —— uiMemory 元素面
                //（验证生效过的真实控件位）+ contextManager 场景指纹加成。低可靠度
                // 技能从此可在本机记忆证据上虚拟排练（verdict 'passed' 入肌肉记忆），
                // 而非场景缺席的诚实拒绝；零记忆 ⇒ undefined（旧路径逐字节不变）。
                scene: rehearsalSceneFromMemory(`${resolved.source.name} ${skill?.description ?? ''}`.trim()),
                forceRehearsal: resolved.source.kind === 'template',
                trigger: `run_skill ${resolved.source.kind}#${resolved.source.id}`,
            });
            if (!gateVerdict.allowed) {
                return JSON.stringify({
                    status: 'REHEARSAL_GATE_REJECTED',
                    state_anchor: {
                        skill: `#${resolved.source.id} "${resolved.source.name}"`,
                        reliability: Math.round(reliability * 1000) / 1000,
                        gate_threshold: MACRO_REHEARSAL_GATE,
                    },
                    macro_trace: macroGateTrace(resolved, gateVerdict),
                    execution_log: '',
                    next_step: `Skill blocked by the sandbox rehearsal gate (${gateVerdict.note}). ` +
                        'Run the workflow manually once to raise its reliability, or rehearse it in the sandbox first.',
                }, null, 2);
            }
            // Δ 纪元（断桥二）：技能重放同律过闸 —— 四律（边界/描述/凭据）非法步整体
            // 拒发。融合注：danger 步令牌审判下沉步级（replayOneTraced 与 live 工具
            // 同闸门 —— Δ-1d/ΝΩ-5-I 钉死步级失败回执）；预检对象 = resolved.steps
            //（模板路径 skill=null，W4-1 绑洞产物同律受检）。
            const gateCfg = config;
            const prescan = prescanReplay(resolved.steps, gateCfg);
            if (prescan.blocked) {
                const { index, assessment } = prescan.blocked;
                return `[Error]: Skill #${resolved.source.id} rejected at replay-gate — step #${index} (${resolved.steps[index].tool}) ` +
                    `blocked [${assessment.kind}]: ${assessment.reason ?? ''} Re-learn the skill from a clean run (save_skill).`;
            }
            // Λ 忆-1：v2 解析上下文 —— 槽绑定 + OCR 定位器（到时重算的单源注入）
            let slots = {};
            if (typeof args.params_json === 'string' && args.params_json.trim()) {
                try {
                    const parsed = JSON.parse(args.params_json);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                        slots = parsed;
                }
                catch { /* 坏 JSON ⇒ 空绑定：含槽步将诚实失败并指明缺失槽 */ }
            }
            const boundSteps = await Promise.all(resolved.steps.map(step => resolveStep(step, { slots })));
            const boundPrescan = prescanReplay(boundSteps.map(result => ({ tool: result.tool, args: result.args })), gateCfg);
            if (boundPrescan.blocked) {
                const { index, assessment } = boundPrescan.blocked;
                return `[Error]: Skill #${resolved.source.id} rejected at replay-gate — step #${index} (${resolved.steps[index].tool}) ` +
                    `blocked [${assessment.kind}]: ${assessment.reason ?? ''} after slot binding. Re-learn the skill from a clean run (save_skill).`;
            }
            const locate = async (needle) => {
                try {
                    const { words } = await readTextAny(undefined, config.ocrLang);
                    const n = needle.toLowerCase().trim();
                    const w = words.find(x => x.text.toLowerCase().includes(n));
                    return w ? { x: w.center_normalized.x, y: w.center_normalized.y } : null;
                }
                catch {
                    return null;
                }
            };
            let preexistingHoldIds = [];
            if (replayInputHoldEnabled(config) && boundSteps.some(step => step.tool === 'release_hold')) {
                try {
                    preexistingHoldIds = (await loadReplayInputHoldBaseline(config, system)).map(hold => hold.hold_id);
                }
                catch {
                    return JSON.stringify({
                        status: 'FAILED',
                        state_anchor: {
                            skill: `#${resolved.source.id} "${resolved.source.name}"`,
                            error: 'active-input-hold-state-unavailable',
                        },
                        execution_log: '',
                        next_step: 'Active input holds could not be verified; no skill step was dispatched. Check physical-service health and retry.',
                    }, null, 2);
                }
            }
            const log = [];
            let failed = 0;
            // ΠΑΝ-16（open_url 重放契约）：SKIPPED 与 failed 分账 —— 旧实现把 SKIPPED
            // 一并计入 failed，而 open_url 步（journal ACTION_TOOLS 立法可重放）在安检
            // 拒绝时诚实降级为 SKIPPED（verified-absent）⇒ 以 open_url 开头的技能结构
            // 性永远失败、可靠度单调衰减直至被排练门禁永久封死。修法：跳过 = 未执行
            // 且非失败（不惩罚可靠度），单独计数并在锚点诚实标注 —— 模型仍能看见
            // 「有步没跑」，但账本不再把结构性缺席记成世界级失败。
            let skipped = 0;
            const executionTargets = [];
            const inputHoldTracker = new ReplayInputHoldTracker(preexistingHoldIds);
            let haltedInputHoldAnchor;
            let haltedReversibilityLane;
            let haltedCompensationAnchor = {};
            let halted = null;
            // D-G5（W8-C1 收口 · run_skill 公证）：轨迹见证采集 —— 步指纹序列 + 三态
            // 结局（replay_actions 循环同款接线），重放完成时铸入 notary 锚。
            const witnessSteps = [];
            // ── ΝΩ-5（令牌通道）：run_skill 的 approval_token 参数透传 ──
            // 技能步里录制的旧令牌必失效（一次性 + TTL）—— 含危险步的技能此前
            // 结构性永远失败（replayOne 校验 steps 里的旧令牌 ⇒ token-not-granted-
            // or-expired）。修法：调用方新令牌覆盖危险步（click/drag/hotkey）的令牌槽，
            // 走 replayOneTraced 的同一校验链；无参数 ⇒ 旧语义保持（诚实拒绝）。
            const runToken = typeof args.approval_token === 'string' && args.approval_token !== ''
                ? args.approval_token
                : undefined;
            for (const [i, step] of resolved.steps.entries()) {
                // Λ 忆-1：选择器重锚 + 槽绑定（无 v2 特征的步逐位透传 —— 零回归）
                const r = await resolveStep(step, { locate, slots });
                if (r.notes.length > 0)
                    log.push(`  ${step.tool} [v2] ${r.notes.join('; ')}`);
                if (!r.resolved) {
                    // Λ 立法：未绑定槽 = 诚实失败（params_json 契约「Unbound slots fail
                    // their step honestly」）—— 非 ΠΑΝ-16 的 verified-absent 跳过；账本
                    // 计 failed，见证三态取 false 与账本同律（融合注）。
                    failed++;
                    halted = { index: i, tool: step.tool, gate: 'step-unresolved' };
                    log.push(`  ${step.tool}: FAILED (unresolved v2 step — see [v2] notes above)`);
                    witnessSteps.push({
                        index: i,
                        tool: step.tool,
                        fingerprint: replayStepFingerprint(step),
                        executed: false,
                    });
                    break;
                }
                try {
                    for (const target of exitTargetsOf([{ tool: r.tool, args: r.args }])) {
                        if (!executionTargets.includes(target))
                            executionTargets.push(target);
                    }
                }
                catch { /* 非法 surface 由 replay 步自身 fail-closed，不进入取证面 */ }
                // Δ 纪元（审计#1）：重放步与 live 工具同闸门 —— 危险步无有效令牌即失败
                // ΝΩ-5：新令牌只覆盖闸门读令牌的物理危险通道（click/drag/hotkey）；其余步的
                // 录制 args 逐字节保持（type_text 的闸门不读令牌、无预留语义）。
                // 融合注：覆盖作用于 v2 解析产物（重锚/绑洞后的坐标才是合法派发面）。
                let effective = runToken !== undefined &&
                    (r.tool === 'click_mouse' || r.tool === 'drag_mouse' || r.tool === 'press_hotkey')
                    ? { tool: r.tool, args: { ...r.args, approval_token: runToken } }
                    : { tool: r.tool, args: r.args };
                if (replayInputHoldEnabled(config) && r.tool === 'release_hold'
                    && typeof effective.args?.hold_id === 'string') {
                    effective = { ...effective, args: { ...effective.args, hold_id: inputHoldTracker.resolve(effective.args.hold_id) } };
                }
                const dangerousPhysical = (r.tool === 'click_mouse' || r.tool === 'drag_mouse' || r.tool === 'press_hotkey')
                    && assertActionAllowed(r.tool, r.args, config).dangerous;
                const outcome = await replayOneVerified(effective, config);
                inputHoldTracker.record(outcome);
                haltedInputHoldAnchor = outcome.inputHold;
                const line = outcome.line;
                // ΠΑΝ-16：SKIPPED（安检拒绝的 open_url 重发 / 未知工具 / 运行时缓存依赖
                // 步）= 未执行且非失败 —— 不计 failed、不惩罚可靠度，单独入 skipped 账。
                if (line.startsWith('FAILED') || line.startsWith('UNVERIFIED')) {
                    failed++;
                    haltedReversibilityLane = outcome.reversibilityLane;
                    haltedCompensationAnchor = outcome.compensation ?? {};
                    if (dangerousPhysical || line.includes(SAFETY_GATE_BLOCK) || line.includes('approval redemption failed') ||
                        line.includes('effect-verification-required') || line.includes('approval effect')) {
                        halted = { index: i, tool: step.tool, gate: 'approval-unverified' };
                    }
                    else if (step.tool === 'switch_window' || step.tool === 'switch_tab') {
                        const conflict = line.includes('[FOREGROUND_CONFLICT]') || line.includes('[TAB_IDENTITY_CONFLICT]');
                        halted = {
                            index: i,
                            tool: step.tool,
                            gate: line.startsWith('UNVERIFIED:')
                                ? 'effect-unverified'
                                : conflict ? 'effect-conflict' : 'step-failure',
                        };
                    }
                }
                else if (line.startsWith('SKIPPED'))
                    skipped++;
                log.push(`  ${step.tool}: ${line}`);
                witnessSteps.push({
                    index: i,
                    tool: step.tool,
                    fingerprint: replayStepFingerprint(step),
                    executed: replayStepExecuted(line),
                });
                if (halted)
                    break;
                await sleep(150);
            }
            if (replayInputHoldEnabled(config) && halted !== null && inputHoldTracker.holdIds().length > 0) {
                const cleanup = await cleanupReplayInputHolds(inputHoldTracker.holdIds(), config, system);
                for (const item of cleanup) {
                    if (item.ok)
                        inputHoldTracker.record({ releasedHoldId: item.holdId });
                    else
                        log.push('  [CLEANUP] input lease release failed — TTL remains the final fallback');
                }
            }
            const success = failed === 0;
            const fullyExecuted = success
                && skipped === 0
                && witnessSteps.length === resolved.steps.length
                && witnessSteps.every(step => step.executed === true);
            // D-G5（W8-C1 收口 · run_skill 公证）：技能重放完成 ⇒ 轨迹摘要（步指纹序列
            // + 三态结局 + 整体成败）铸入 notary 锚，走 anchorReplayTrajectory 便捷面
            //（replay_actions 同款通道；source='run_skill' 区分证据源 —— 源缺席不猜的
            // primitives 立法自此补上第二源）。success 映射 run_skill 自身成败语义
            //（failed===0）；仅目标切换依赖失败即停，halt 记录真实中止；其他失败步仍走完。
            // 未执行的后续步不进入 witness steps，公证缺席/铸锚失败诚实降级，不阻断重放。
            const skillNotarization = await anchorReplayTrajectory({
                kind: 'replay-trajectory',
                version: 1,
                source: 'run_skill',
                replayedSteps: witnessSteps.filter(s => s.executed === true).length,
                totalSteps: resolved.steps.length,
                success,
                halt: halted === null ? null : {
                    gate: halted.gate,
                    index: halted.index,
                    tool: halted.tool,
                },
                steps: witnessSteps,
            });
            // ── Y-7 后置条件验收：每个实际执行屏幕各取终态指纹并各自对照 ──
            let post = { verified: false, similarity: null, reason: 'hash-unavailable' };
            try {
                const targets = executionTargets;
                const hashes = await captureExitHashes(targets);
                const store = resolved.source.kind === 'template' ? tpl : skill;
                const evaluated = evaluateExitPostcondition(store, targets, hashes, resolved.source.kind === 'template' && fullyExecuted);
                post = evaluated.post;
                if (evaluated.minted)
                    skillLibrary.save();
            }
            catch { /* 指纹不可得：reason 已是 hash-unavailable */ }
            // 回写策略：verified 成功才入 successCount（世界盖戳）；未验证只记尝试。
            // 模板产物 ⇒ recordTemplateOutcome（模板自己的账本 —— W3-2 同律）
            if (resolved.source.kind === 'template') {
                skillLibrary.recordTemplateOutcome(resolved.source.id, success && post.verified);
            }
            else if (success && post.verified) {
                skillLibrary.recordOutcome(skill.id, true);
            }
            else {
                skillLibrary.recordOutcome(skill.id, false);
            }
            // 危险步由 replayOneVerified 按目标 surface 的前后世界证据结算：
            // 阳性 consume；死步/不可证 attemptFailed 并停链；后置条件仍独立盖戳。
            return JSON.stringify({
                status: success ? (post.verified ? 'SUCCESS' : 'SUCCESS_UNVERIFIED') : 'PARTIAL_FAILURE',
                state_anchor: {
                    skill: `#${resolved.source.id} "${resolved.source.name}"`,
                    steps_total: resolved.steps.length,
                    steps_failed: failed,
                    ...(halted ? { halted_at_step: halted.index, halted_tool: halted.tool } : {}),
                    ...(haltedReversibilityLane ? { reversibility_lane: haltedReversibilityLane } : {}),
                    ...(Object.keys(haltedCompensationAnchor).length > 0
                        ? { compensation: haltedCompensationAnchor, compensation_step: halted?.index }
                        : {}),
                    ...(haltedInputHoldAnchor !== undefined ? { input_hold: haltedInputHoldAnchor } : {}),
                    ...(skillProvenanceEvidence === undefined ? {} : {
                        skill_provenance: {
                            decision: 'allowed',
                            reason_code: skillProvenanceEvidence.reasonCode,
                            authority: skillProvenanceEvidence.authority,
                            digest: skillProvenanceEvidence.digest,
                        },
                    }),
                    ...(inputHoldTracker.anchors().length > 0 ? { input_holds: inputHoldTracker.anchors() } : {}),
                    // ΠΑΝ-16：跳过步单独申报（未执行且非失败 —— 不惩罚可靠度）；
                    // 零跳过运行不添键（既有锚点字节形状零回归）。
                    ...(skipped > 0 ? { steps_skipped: skipped } : {}),
                    reliability_now: skill
                        ? `${skill.successCount}/${skill.attemptCount}`
                        : `${skillLibrary.getTemplate(resolved.source.id)?.successCount ?? 0}/${skillLibrary.getTemplate(resolved.source.id)?.attemptCount ?? 0} (template)`,
                    postcondition: {
                        verified: post.verified,
                        final_scene_similarity: post.similarity,
                        reason: post.reason,
                        ...(post.surfaces ? { surfaces: post.surfaces } : {}),
                        note: post.reason === 'baseline-minted'
                            ? 'first fully-successful template run — missing exit baselines were minted per actual surface and persisted; future runs verify each surface against its own baseline'
                            : post.verified
                                ? 'every actual execution surface matches its own recorded exit fingerprint (legacy primary-only skills use the scalar fingerprint)'
                                : 'reliability NOT credited — at least one actual execution surface diverges from its own recorded exit state, lacks a baseline, or lacks usable evidence; no surface can borrow another surface’s fingerprint',
                    },
                    // D-G5（W8-C1）：重放公证事实字段（anchored 带锚哈希/时间背书源；
                    // degraded 带降级归因 —— 公证缺席诚实申报，绝不伪造）
                    notarization: skillNotarization,
                },
                macro_trace: macroGateTrace(resolved, gateVerdict),
                execution_log: log.join('\n'),
                next_step: success
                    ? (skipped > 0
                        // ΠΑΝ-16：跳过步诚实申报 —— 未执行且非失败（如 open_url 重发被安检
                        // 拒绝、运行时缓存依赖步）；不惩罚可靠度但模型必须知道有步没跑。
                        ? `MANDATORY: Call 'take_screenshot' to verify the final state matches the skill's intent. ` +
                            `NOTE: ${skipped} step(s) were SKIPPED (not executed, not failed — see execution_log); ` +
                            'perform them manually if needed.'
                        : "MANDATORY: Call 'take_screenshot' to verify the final state matches the skill's intent.")
                    : halted
                        ? halted.gate === 'step-unresolved'
                            ? 'REPLAY HALTED: a required selector could not be re-anchored or a parameter slot was unbound. ' +
                                'No later steps ran. Inspect the world with take_screenshot and bind params_json or update the stale skill before retrying.'
                            : halted.gate === 'approval-unverified'
                                ? 'REPLAY HALTED: the dangerous step was rejected, its approval could not be redeemed, or its effect was not verified. ' +
                                    'No later steps ran. Inspect the world with take_screenshot and check the approval/binding state before retrying; ' +
                                    'a retained token can be retried only within its remaining budget.'
                                : 'REPLAY HALTED: the switch API may have executed, but the requested ' +
                                    (halted.tool === 'switch_tab' ? 'active tab' : 'foreground window') + ' was ' +
                                    (halted.gate === 'effect-unverified' ? 'not verifiable' : 'contradicted by independent observation') +
                                    '. Call take_screenshot to identify the actual target before any further input; do not assume ' +
                                    'the switch succeeded and do not continue the macro or repeat the switch blindly.'
                        : `${failed} step(s) failed — the UI may have changed since this skill was learned. ` +
                            'Verify with take_screenshot, fix manually, and save_skill to update the library.',
            }, null, 2);
        },
    });
}
