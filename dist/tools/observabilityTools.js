// src/tools/observabilityTools.ts（ΑΩ-R29 头注修正：原误记 src/observabilityTools.ts）
// 第七轮创新的工具面：把「系统的自我认知」暴露给模型与用户。
//   get_metrics     —— 运行指标 + 模型自省洞见（noop 率高的工具直接点名）
//   verify_journal  —— 哈希链审计：证明行动日志未被篡改（或定位第一个断点）
//   self_diagnose   —— 子系统活体检查（preflight）：截图管线/感知管线/记忆体/审计链
//   save_checkpoint —— 手动快照全部认知态（里程碑保护；卸载时另有自动档）
// 设计原则：观测是旁路义务 —— 任何检查失败都返回结构化报告，绝不抛异常中断任务。
import { defineTool } from '@deepseek-ai/dsh-tools';
// ΑΝΒ-4（D5 缺席披露 · 通道 c）：组合根装配完成时记的工具面披露账
//（mounted/absent 计数 + 缺席键名清单 —— metricsDashboard 值面导入 config 同律）。
import { getToolFaceDisclosure } from '../config.js';
import { telemetry } from '../telemetry.js';
import { journal } from '../journal.js';
import { queryDurableActionLifecycleRecovery } from '../actionLifecycleRecovery.js';
import { queryDurableInputHoldRecovery } from '../inputHoldRecovery.js';
import { uiMemory } from '../uiMemory.js';
import { skillLibrary } from '../skillLibrary.js';
import { failureMemory } from '../failureMemory.js';
import { saveCheckpoint } from '../checkpoint.js';
import { system } from '../system.js';
import { dhash } from '../perceptualHash.js';
import { diagnose, bayesianBelief, LOOP_ENTROPY_MIN_ACTIONS, LOOP_PHRASE_MIN_ACTIONS } from '../diagnosis.js';
import { fitReactPhases } from '../phaseHmm.js';
import { reactTraceProperties, mineTraceProperties, enforceMinedProperties } from '../ltlf.js';
import { Telemetry } from '../telemetry.js';
import { organCensus } from '../organCensus.js';
import { shapeDriftReport } from '../calibration.js';
// Γ-1（journal 侧合奏 · observational）：真机轨迹的验证栈证据读数
import { scoreTrajectory, trajectoryReading } from '../deliberation/verifierEnsemble.js';
import { actionDynamics } from '../actionDynamics.js';
import { myelinAvailable, wideMyelinAvailable } from '../physicalBackend.js';
// 纪元 Ι（自我模型）：经验胜任度后验单例 —— get_metrics 的自省面（路径显式指到
// 桶文件，目录导入在 Node strip 装载器是 ERR_UNSUPPORTED_DIR_IMPORT，Λ-4 同律）。
import { selfModel } from '../selfmodel/index.js';
// W6-2（doctor smell.magic-number 清偿）：高 noop 洞见判据（数值逐位不变）
// —— noop 率 ≥40% 且 ≥5 次调用的工具进入会诊信号（CognitionSignals 文档同源）。
const NOOP_INSIGHT_RATE_PCT = 40;
const NOOP_INSIGHT_MIN_CALLS = 5;
// ── ΤΕΛ-1（C2-9 主题1 A 级 · enforceMinedProperties 生产接线）：挖掘性质执法基线 ──
//
// 会话内单例（进程生命周期 —— 与 journal 同寿）：{props, traceLen}。首次
// self_diagnose 立法（全迹挖掘）；此后每次诊断对 traceLen 之后的新段执法，
// 然后重立法。journal 复位（unload 的 journal.reset / 测试隔离）⇒ 迹变短 ⇒
// 基线失效重铸。纯内存、绝不外抛 —— 观察式旁路（self_diagnose 的设计原则）。
let minedInvariantBaseline = null;
/** ΤΕΛ-1：mine→enforce 闭环的会话内执法器（self_diagnose 内消费）。
 *  返回 check 行或 null（无可报 —— 诚实缺席：无基线可立法/无新段可执法/
 *  全程异常吞掉均不出行）。立法窗口按 MINE_MIN_SUPPORT 由挖掘器自判。 */
function enforceMinedInvariants(entries) {
    try {
        // 基线失效防御：journal 复位后迹变短 ⇒ 旧法对新世界无管辖权，重开立法窗
        if (minedInvariantBaseline !== null && entries.length < minedInvariantBaseline.traceLen) {
            minedInvariantBaseline = null;
        }
        if (minedInvariantBaseline === null) {
            const props = mineTraceProperties(entries);
            if (props.length === 0)
                return null; // 迹不足以立法（< 支持度门槛或无一铁律）—— 诚实缺席
            minedInvariantBaseline = { props, traceLen: entries.length };
            return {
                subsystem: 'mined-invariant-enforcement',
                status: 'GREEN',
                detail: `${props.length} mined invariant(s) legislated on ${entries.length}-step history ` +
                    `(e.g. ${props[0].formula}); future self_diagnose runs enforce them on new trace segments.`,
            };
        }
        const seg = entries.slice(minedInvariantBaseline.traceLen);
        if (seg.length === 0) {
            return {
                subsystem: 'mined-invariant-enforcement',
                status: 'GREEN',
                detail: `${minedInvariantBaseline.props.length} invariant(s) armed; no new trace since last diagnosis — nothing to enforce.`,
            };
        }
        const verdicts = enforceMinedProperties(seg, minedInvariantBaseline.props);
        const violated = verdicts.filter(v => v.violations.length > 0);
        // 重立法（世界变了/没变都要以最新全迹为准 —— 零反例律自动淘汰被违反的旧法）
        const reLegislated = mineTraceProperties(entries);
        minedInvariantBaseline = reLegislated.length > 0
            ? { props: reLegislated, traceLen: entries.length }
            : null;
        if (violated.length > 0) {
            return {
                subsystem: 'mined-invariant-enforcement',
                status: 'AMBER',
                detail: violated.slice(0, 3).map(v => `${v.id} violated at segment step(s) ${v.violations.slice(0, 3).join(',')}`).join('; ') +
                    (violated.length > 3 ? ` +${violated.length - 3} more` : '') +
                    ' — the world changed (or the law was overfitted); violated invariants are dropped from the re-legislated baseline.',
            };
        }
        return {
            subsystem: 'mined-invariant-enforcement',
            status: 'GREEN',
            detail: `${verdicts.length} invariant(s) hold on ${seg.length} new step(s) — baseline re-legislated.`,
        };
    }
    catch {
        return null; // 执法是旁路：任何故障零行零影响（self_diagnose 观察式铁律）
    }
}
export function createGetMetricsTool() {
    return defineTool({
        name: 'get_metrics',
        description: 'Returns runtime telemetry: per-tool success/no-op rates, latency percentiles (P50/P95/P99), ' +
            'and memory hit rates, plus actionable insights about your own recent performance. ' +
            'Call this when you suspect you are repeating ineffective actions.',
        parameters: {},
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute() {
            const insights = telemetry.insights();
            // F-2 极值延迟洞见：ξ ≥ 0.25 的重尾点名（P99 看不见的黑天鹅，p999 外推给数字）
            // I-2 法医升级：拟合优度不合格时如实降级 —— 不可信的估计宁可不出手
            const tail = telemetry.tailReport();
            // O 纪元 #12 同律（telemetry.ts:237）：consistent=false（双估计器分歧）与
            // AD 拒绝（fit poor）同为不可信信号 —— 洞见层一律降级，p999 外推宁可不出手。
            if (tail && tail.xi >= 0.25 && tail.fit === 'ok' && tail.consistent) {
                insights.push(`HEAVY LATENCY TAIL (ξ=${tail.xi}): occasional extreme stalls are structural, not bad luck — ` +
                    `p99.9 extrapolates to ~${tail.p999}ms. Prefer fewer, larger actions over rapid retries in this regime.`);
            }
            if (tail && tail.fit === 'poor') {
                insights.push(`TAIL ESTIMATE UNRELIABLE (Anderson-Darling A²=${tail.adStat} > 3): the latency tail does not ` +
                    'follow a GPD shape — treat any p99.9 extrapolation skeptically until more samples arrive.');
            }
            else if (tail && !tail.consistent) {
                insights.push('TAIL ESTIMATE UNRELIABLE (MoM vs PWM estimator divergence |Δξ|>0.1): the two GPD shape ' +
                    'estimators disagree — treat any p99.9 extrapolation skeptically until more samples arrive.');
            }
            // F-4 行为复杂度洞见：动作流近周期（屏幕可能不变而动作在转 —— 行为侧卡死签名）。
            // 判据双臂：归一化熵率 ≤0.3（渐近域）或 短语数 ≤6 且样本 ≥LOOP_PHRASE_MIN_ACTIONS（短序列的
            // 倍增签名 —— 归一化在小 n 时通胀，短语绝对数不受此影响）
            // W6-2：阈值具名自 diagnosis（与 isLoop 同律 —— 一处立法），数值逐位不变。
            const behav = journal.actionComplexity();
            const nearPeriodic = (behav.normalized !== null && behav.normalized <= 0.3 && behav.length >= LOOP_ENTROPY_MIN_ACTIONS) ||
                (behav.phrases <= 6 && behav.length >= LOOP_PHRASE_MIN_ACTIONS);
            if (nearPeriodic) {
                insights.push(`LOW BEHAVIORAL COMPLEXITY (${behav.phrases} phrases / ${behav.length} actions, ` +
                    `entropy-rate ${behav.normalized}): your action stream is near-periodic — you are probably spinning. ` +
                    'Break the cycle: what_if for counterfactual routes, match_skill for a verified path, or ask the user.');
            }
            // G-2 变点洞见（O 纪元 #27：双边 —— 恶化 + 痊愈都是 regime 变点）
            const regimeShifts = telemetry.regimeShifts();
            for (const rs of regimeShifts) {
                if (rs.direction === 'up') {
                    insights.push(`REGIME SHIFT: ${rs.tool} failure rate has JUMPED recently (CUSUM ${rs.cusum} ≥ 2.5 vs ` +
                        `baseline ${Math.round(rs.baselineFailureRate * 100)}%, ${rs.baselineSource}) — the environment changed under you. ` +
                        'Re-observe with take_screenshot; what worked before may need a new route now.');
                }
                else {
                    insights.push(`RECOVERY SHIFT: ${rs.tool} failure rate has DROPPED recently (CUSUM ${rs.cusum} ≥ 2.5 vs ` +
                        `baseline ${Math.round(rs.baselineFailureRate * 100)}%, ${rs.baselineSource}) — the environment healed or a fix landed. ` +
                        'Routes that were abandoned as broken may work again: retry once and re-verify.');
                }
            }
            // G-6 行为长程依赖：Hurst > 0.6 ⇒ 失败扎堆（持续性强）—— 失败后立即重试是最差策略
            const H = telemetry.hurst();
            if (H !== null && H > 0.6) {
                insights.push(`STREAKY OUTCOMES (Hurst H=${H}): failures cluster in time — after a failure the next attempt ` +
                    'is MORE likely to fail too. Do not blind-retry: switch modality (press_hotkey), zoom_inspect, or recall_ui immediately.');
            }
            // H-4 联合诊断皮层：多引擎信号会诊（症候群 > 孤立异常 —— 规则可审计）
            // W6-2：noop 洞见判据具名（CognitionSignals.highNoopTools 文档同源：≥40% 且 ≥5 调用）
            const highNoopTools = telemetry.snapshot().tools
                .filter(t => t.noop_rate !== null && t.noop_rate >= NOOP_INSIGHT_RATE_PCT && t.calls >= NOOP_INSIGHT_MIN_CALLS)
                .map(t => t.tool);
            const dx = diagnose({
                regimeShiftTools: regimeShifts.filter(r => r.direction === 'up').map(r => r.tool),
                hurst: H,
                behavior: behav,
                heavyLatencyTail: !!(tail && tail.xi >= 0.25),
                highNoopTools,
            });
            if (dx) {
                insights.push(`DIAGNOSIS [${dx.syndrome}]: ${dx.diagnosis} → ${dx.prescription}`);
            }
            // K 纪元（留白兑现）：贝叶斯信念侧写 —— 规则表给处方，信念表给证据组合
            // 的全景（含未被规则命中的竞争假设）；后验和 = 1（枚举精确归一）。
            const belief = bayesianBelief({
                shifted: regimeShifts.length > 0,
                hurstHigh: H === null ? null : H > 0.6,
                loop: !!(behav && behav.normalized !== null &&
                    ((behav.normalized <= 0.3 && behav.length >= LOOP_ENTROPY_MIN_ACTIONS) || (behav.phrases <= 6 && behav.length >= LOOP_PHRASE_MIN_ACTIONS))),
                heavyTail: !!(tail && tail.xi >= 0.25),
                highNoop: highNoopTools.length > 0,
            });
            if (belief) {
                const top = belief[0];
                insights.push(`BELIEF (bayesian): ${top.syndrome} p=${top.posterior}` +
                    (belief[1] ? ` | runner-up ${belief[1].syndrome} p=${belief[1].posterior}` : ''));
            }
            // H-3 Thompson 模态仲裁：后验抽样推荐（探索与利用按证据强度成比例）
            const modality = telemetry.suggestModality();
            // I-3 HMM 相态透视：Viterbi 解码当前行为相态（隐态：progress/retry/explore/stuck）
            const phase = fitReactPhases(journal.list(true).map(e => e.tool));
            if (phase && (phase.current === 'stuck' || phase.occupancy.stuck >= 0.4)) {
                insights.push(`PHASE PORTRAIT (HMM): currently ${phase.current.toUpperCase()} ` +
                    `(stuck occupancy ${(phase.occupancy.stuck * 100).toFixed(0)}%, longest run ${phase.longestStuckRun}) — ` +
                    'the hidden mode behind your action stream is grinding. Change the unit of work: bigger steps, different modality.');
            }
            // I-5 置换检验：两模态显著差的证书（精确枚举 —— 无渐近假设的小样本正道）
            const toolList = telemetry.snapshot().tools.filter(t => t.calls >= 8);
            const rawByTool = new Map(telemetry.rawCounts().map(r => [r.tool, r]));
            // 证书机读收集：与 prose 同源同刻（兄弟 latency_dominance 有结构键，此独无 ⇒ 补齐对称）
            const significance = [];
            for (let i = 0; i < toolList.length; i++) {
                for (let j = i + 1; j < toolList.length; j++) {
                    const a = toolList[i], b = toolList[j];
                    const rawA = rawByTool.get(a.tool), rawB = rawByTool.get(b.tool);
                    const stat = Telemetry.permutationTest2Prop(rawA.successes, rawA.calls, rawB.successes, rawB.calls);
                    if (stat && stat.pValue < 0.05) {
                        const better = (a.success_rate ?? 0) >= (b.success_rate ?? 0) ? a.tool : b.tool;
                        const worse = better === a.tool ? b.tool : a.tool;
                        significance.push({ better, worse, mode: stat.mode, p_value: stat.pValue, observed_diff: stat.observedDiff });
                        insights.push(`CERTIFIED SIGNIFICANCE (${stat.mode}, p=${stat.pValue.toFixed(3)}): ` +
                            `${better} is reliably more effective than ${worse} — prefer ${better} when both apply.`);
                    }
                }
            }
            // I-6 一阶随机占优：延迟的全序裁决（每个分位都不晚才算快 —— 交叉分布不裁）
            const domPairs = telemetry.latencyDominancePairs();
            for (const d of domPairs.slice(0, 3)) {
                // K 纪元后配对含 SSD（二阶）裁决 —— 分位可交叉但坏尾累积更轻，措辞须按 order 区分
                insights.push(`LATENCY DOMINANCE: ${d.faster} stochastically dominates ${d.slower} ` +
                    (d.order === 'SSD'
                        ? '(second-order: lower bad-tail accumulation at every threshold, percentiles may cross).'
                        : '(faster at every percentile — no trade-off).'));
            }
            // 纪元 Ι（自我模型）自省面：最擅长/最不擅长的（动作类×场景桶）格子各 3 条
            // + 总格子数 + 总证据量 ——「知道自己不擅长什么」正是本纪元的立意。
            // introspect 禁用时返回 null ⇒ 字段整体缺席（既有字段与结构零变化）。
            const smView = selfModel.introspect(3);
            // ΑΝΒ-4（D5 缺席披露 · 通道 c）：工具面挂载/缺席计数 + 缺席键名
            //（组合根未记账 —— 如裸测试语境 —— ⇒ 字段整体缺席，不伪造观察）。
            const toolFace = getToolFaceDisclosure();
            return JSON.stringify({
                status: 'SUCCESS',
                metrics: telemetry.snapshot(),
                ...(toolFace ? {
                    tool_face: {
                        mounted_tools: toolFace.mounted,
                        absent_tools: toolFace.absentTools.length,
                        absent_gates: toolFace.absentGates.map(g => ({ key: g.key, tools: g.tools, gate_on: g.gateOn })),
                    },
                } : {}),
                ...(tail ? { latency_tail: tail } : {}),
                behavioral_complexity: behav,
                ...(regimeShifts.length > 0 ? { regime_shifts: regimeShifts } : {}),
                ...(H !== null ? { outcome_hurst: H } : {}),
                ...(dx ? { diagnosis: dx } : {}),
                // belief 块：diagnosis.ts:57 契约 —— 规则诊断之外附六症候群后验全景（含未被规则命中的竞争假设）
                ...(belief ? { belief } : {}),
                ...(modality ? { modality_arbitration: modality } : {}),
                // react_phase 收敛证据：log_likelihoods（Baum-Welch 运行时证据）+ trace_length（解码全迹长）—— producer 已算出却此前整体丢弃，同源同刻补全。
                ...(phase ? { react_phase: { current: phase.current, occupancy: phase.occupancy, longest_stuck_run: phase.longestStuckRun, log_likelihoods: phase.logLikelihoods, trace_length: phase.traceLength } } : {}),
                ...(domPairs.length > 0 ? { latency_dominance: domPairs } : {}),
                ...(significance.length > 0 ? { significance_tests: significance } : {}),
                ...(smView ? { selfModel: smView } : {}),
                insights: insights.length > 0
                    ? insights
                    : ['No anomalies detected. Keep using verify-effective strategies.'],
            }, null, 2);
        },
    });
}
export function createVerifyJournalTool(config) {
    return defineTool({
        name: 'verify_journal',
        description: 'Audits the action journal hash chain (SHA-256, tamper-evident). ' +
            'OK = the recorded history is provably intact. A broken index means the log was modified ' +
            'after the fact — treat everything after that point as untrusted.',
        parameters: {
            tail: { type: 'number', description: 'Also show the last N entries (default 5).' },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            const v = journal.verify();
            const n = Math.min(Math.max(args.tail ?? 5, 0), 20);
            // n=0 必须显式给空数组：slice(-0) === slice(0) 会倾倒整个日志（上限 1000 条）
            const tail = (n === 0 ? [] : journal.list().slice(-n)).map((e, i) => `${i + 1}. ${e.tool} ${e.status}${e.effect_detected === false ? ' (no effect)' : ''} ${e.hash?.slice(0, 12) ?? ''}`);
            const durable = config?.actionSpineLifecycleDurable === true
                ? queryDurableActionLifecycleRecovery(undefined, { limit: 1, includeIntegrityIssues: false })
                : undefined;
            const durableHolds = config?.actionSpineLifecycleDurable === true && config.actionSpineInputHoldLifecycle === true
                ? queryDurableInputHoldRecovery(undefined, { limit: 1, includeIntegrityIssues: false })
                : undefined;
            const status = !v.ok || durable?.status === 'FAILED' || durableHolds?.status === 'FAILED'
                ? 'FAILED'
                : durable?.status === 'DEGRADED' || durableHolds?.status === 'DEGRADED' ? 'DEGRADED' : 'SUCCESS';
            const nextStep = !v.ok
                ? `The journal chain breaks at entry #${v.brokenAt}. Entries after it are not trustworthy; ` +
                    'investigate what modified the log before replaying anything from it.'
                : durable !== undefined && (durable.status !== 'SUCCESS' || durableHolds?.status !== 'SUCCESS')
                    ? 'The in-memory journal chain is intact, but durable execution recovery needs attention; call execution_recovery.'
                    : undefined;
            return JSON.stringify({
                status: status,
                state_anchor: {
                    chain_integrity: v.ok ? 'INTACT' : 'BROKEN',
                    entries: v.length,
                    first_broken_at_index: v.brokenAt,
                    ...(durable !== undefined ? {
                        durable_wal: {
                            status: durable.status,
                            capability: durable.state_anchor.capability,
                            counts: durable.state_anchor.counts,
                            quarantined: durable.state_anchor.quarantined,
                            evicted: durable.state_anchor.evicted,
                            truncated: durable.state_anchor.truncated,
                            ...(durableHolds !== undefined ? {
                                input_holds: {
                                    status: durableHolds.status,
                                    counts: durableHolds.state_anchor.counts,
                                    quarantined: durableHolds.state_anchor.quarantined,
                                    evicted: durableHolds.state_anchor.evicted,
                                    truncated: durableHolds.state_anchor.truncated,
                                },
                            } : {}),
                        },
                    } : {}),
                },
                recent_entries: tail,
                next_step: nextStep,
            }, null, 2);
        },
    });
}
export function createExecutionRecoveryTool(config) {
    const inputHoldEnabled = config.actionSpineInputHoldLifecycle === true;
    return defineTool({
        name: 'execution_recovery',
        description: inputHoldEnabled
            ? 'Read-only query over the durable Action Lifecycle and Input Hold WAL. Reports interrupted, settled, orphan, ' +
                'duplicate or incomplete executions and unresolved input leases with secret-safe recovery guidance. ' +
                'Never replays, approves, settles, acquires, releases or compensates. Available only when actionSpineLifecycleDurable is enabled.'
            : 'Read-only query over the durable Action Lifecycle WAL. Reports interrupted, settled, orphan, duplicate or ' +
                'incomplete executions with secret-safe recovery guidance. Never replays, approves, settles, acquires, releases ' +
                'or compensates. Available only when actionSpineLifecycleDurable is enabled.',
        parameters: {
            limit: { type: 'number', description: 'Maximum recoveries to return (1..50, default 10).' },
            surface: { type: 'string', description: 'Optional canonical surface filter: host:<index> or android:<serial>.' },
            run_id: { type: 'string', description: 'Optional secret-safe 16-hex autonomous run correlation filter.' },
            classification: {
                type: 'string',
                enum: [
                    'aborted-or-not-dispatched', 'interrupted-post-boundary', 'settled',
                    'orphan-settlement', 'orphan-event', 'duplicate-terminal', 'incomplete-history',
                ],
                description: 'Optional recovery classification filter.',
            },
            include_settled: { type: 'boolean', description: 'Include settled lifecycles (default false).' },
            ...(inputHoldEnabled ? {
                hold_classification: {
                    type: 'string',
                    enum: [
                        'acquire-unknown', 'held', 'expiry-unverified', 'release-unknown',
                        'release-failed', 'released', 'orphan', 'duplicate', 'incomplete',
                    ],
                    description: 'Optional input-hold recovery classification filter.',
                },
                include_released_holds: { type: 'boolean', description: 'Include released input holds (default false).' },
            } : {}),
            include_integrity_issues: { type: 'boolean', description: 'Include bounded WAL integrity issues (default true).' },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args) {
            const result = queryDurableActionLifecycleRecovery(undefined, {
                limit: args.limit,
                surface: args.surface,
                runId: args.run_id,
                classification: args.classification,
                includeSettled: args.include_settled === true,
                includeIntegrityIssues: args.include_integrity_issues !== false,
            });
            const holds = inputHoldEnabled
                ? queryDurableInputHoldRecovery(undefined, {
                    limit: args.limit,
                    classification: args.hold_classification,
                    includeReleased: args.include_released_holds === true,
                    includeIntegrityIssues: args.include_integrity_issues !== false,
                })
                : null;
            const status = result.status === 'FAILED' || holds?.status === 'FAILED'
                ? 'FAILED'
                : result.status === 'DEGRADED' || holds?.status === 'DEGRADED' ? 'DEGRADED' : 'SUCCESS';
            const nextStep = result.status === 'FAILED'
                ? result.next_step
                : holds?.status === 'FAILED'
                    ? holds.next_step
                    : result.status === 'DEGRADED'
                        ? result.next_step
                        : holds?.status === 'DEGRADED' ? holds.next_step : result.next_step;
            return JSON.stringify({
                status: status,
                state_anchor: result.state_anchor,
                recoveries: result.recoveries,
                ...(holds !== null ? { input_holds: holds } : {}),
                integrity_issues: result.integrity_issues,
                next_step: nextStep,
                ...(result.error !== undefined ? { error: result.error } : holds?.error !== undefined ? { error: holds.error } : {}),
            }, null, 2);
        },
    });
}
// 安-4：溯源导出 —— 哈希链 → W3C PROV-JSON（外部取证生态可读）+ 请求键清单
//（AgentRR K(s)：同键 = 可确定性重放的同一物理请求；缓存面后续纪元）。
export function createExportProvenanceTool() {
    return defineTool({
        name: 'export_provenance',
        description: 'Exports the tamper-evident journal as a W3C PROV-JSON document (entities/activities/derivations) ' +
            'plus the request-key manifest (sha256 of tool+args — deterministic replay keys). ' +
            'Writes <journalPath>.prov.json and returns a compact summary.',
        parameters: {
            include_full: { type: 'boolean', description: 'Include the full PROV document in the response (default false — summary only).' },
        },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
        async execute(args) {
            const { journalToProv, provSummary } = await import('../prov.js');
            const { writeFileSync } = await import('node:fs');
            const entries = journal.list(false);
            const doc = journalToProv(entries);
            const keys = new Map();
            for (const e of entries) {
                if (e.reqKey)
                    keys.set(e.reqKey, (keys.get(e.reqKey) ?? 0) + 1);
            }
            const dupKeys = [...keys.values()].filter(n => n > 1).length;
            const outPath = journal.exportPath() + '.prov.json';
            try {
                writeFileSync(outPath, JSON.stringify(doc, null, 1), 'utf8');
            }
            catch (e) {
                return `[Error]: provenance export failed: ${e?.message ?? e}`;
            }
            return JSON.stringify({
                status: 'SUCCESS',
                state_anchor: {
                    path: outPath,
                    summary: provSummary(entries),
                    request_keys: keys.size,
                    duplicate_request_keys: dupKeys,
                    note: 'PROV-JSON per W3C PROV-DM; requestKey = sha256(tool+canonical(args))[:32] (deterministic replay keys)',
                },
                ...(args.include_full ? { document: doc } : {}),
                next_step: 'Hand the PROV document to your forensics/provenance tooling; duplicate request keys mark replayable requests.',
            }, null, 2);
        },
    });
}
// 安-5（M3）：抽样复查 —— 四类监督职能中仅抽样能发现慢失效（被误导的
// 同意、缓慢累积的越权）。确定性种子（缺省按日轮换）。
export function createReviewSampleTool() {
    return defineTool({
        name: 'review_sample',
        description: 'Samples past CONSUMED approvals for post-hoc human review (the only oversight function that catches ' +
            'slow failures — misguided consents accumulate quietly). Returns description/uses/scope/outcome per sample. ' +
            'Present these to the user periodically.',
        parameters: {
            k: { type: 'number', description: 'Sample size (default 5).' },
            seed: { type: 'number', description: 'Deterministic sampling seed (default: derived from the day).' },
        },
        output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
        async execute(args) {
            const { sampleApprovals } = await import('../approval.js');
            const { mulberry32 } = await import('../benchScience.js');
            const k = Math.max(1, Math.min(20, Math.floor(args.k ?? 5)));
            const seed = typeof args.seed === 'number' ? args.seed : Math.floor(Date.now() / 86400000);
            const rows = sampleApprovals(k, mulberry32(seed));
            return JSON.stringify({
                status: 'SUCCESS',
                state_anchor: {
                    sample_size: rows.length,
                    seed,
                    note: rows.length === 0
                        ? 'no consumed approvals in this session yet — nothing to review'
                        : 'present these to the user: each row is a consent that was cashed into a real-world effect',
                    samples: rows.map((r, i) => ({
                        i: i + 1,
                        at: new Date(r.at).toISOString(),
                        description: r.description.slice(0, 120),
                        uses: r.uses,
                        outcome: r.outcome,
                        scope: r.scope ? { actions: r.scope.actions, maxUses: r.scope.maxUses, region: r.scope.region ? 'bounded' : undefined } : 'global',
                    })),
                },
                next_step: 'Ask the user to confirm each sampled consent was intended. Unexpected rows indicate misuse or drift — tighten scopes in request_approval.',
            }, null, 2);
        },
    });
}
export function createSelfDiagnoseTool(config) {
    return defineTool({
        name: 'self_diagnose',
        description: 'Runs live health checks on all subsystems: screen capture pipeline, perceptual hashing, ' +
            'memory stores (UI/skills/failures), journal audit chain, and telemetry. ' +
            'Call this at session start, or whenever tool results seem inconsistent with reality.',
        parameters: {},
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute() {
            const checks = [];
            // 1. 截图管线（一切视觉能力的地基）
            try {
                const buf = await system.captureScreen();
                checks.push({ subsystem: 'screen-capture', status: buf.length > 0 ? 'GREEN' : 'RED', detail: `${buf.length} bytes` });
                // 2. 感知管线：对真实截图像指纹（端到端活体检测，非单测）
                const hash = await dhash(buf);
                checks.push({
                    subsystem: 'perceptual-hash',
                    status: /^[01]{64}$/.test(hash) ? 'GREEN' : 'RED',
                    detail: `fingerprint ${hash.slice(0, 12)}…`,
                });
            }
            catch (e) {
                checks.push({ subsystem: 'screen-capture', status: 'RED', detail: e.message });
                checks.push({ subsystem: 'perceptual-hash', status: 'RED', detail: 'skipped (capture failed)' });
            }
            // 3. 记忆体
            checks.push({ subsystem: 'ui-memory', status: uiMemory.size > 0 ? 'GREEN' : 'AMBER', detail: `${uiMemory.size} landmark(s)` });
            checks.push({ subsystem: 'skill-library', status: skillLibrary.list().length > 0 ? 'GREEN' : 'AMBER', detail: `${skillLibrary.list().length} skill(s)` });
            checks.push({ subsystem: 'failure-memory', status: failureMemory.size > 0 ? 'GREEN' : 'AMBER', detail: `${failureMemory.size} record(s)` });
            // 4. 审计链
            const v = journal.verify();
            checks.push({
                subsystem: 'journal-chain',
                status: v.ok ? 'GREEN' : 'RED',
                detail: v.ok ? `${v.length} entries intact` : `BROKEN at #${v.brokenAt}`,
            });
            if (config.actionSpineLifecycleDurable === true) {
                const recovery = queryDurableActionLifecycleRecovery(undefined, { limit: 5 });
                checks.push({
                    subsystem: 'durable-action-lifecycle',
                    status: recovery.status === 'SUCCESS' ? 'GREEN' : recovery.status === 'DEGRADED' ? 'AMBER' : 'RED',
                    detail: recovery.status === 'FAILED'
                        ? `durable WAL unavailable (${recovery.error ?? 'wal-unreadable'})`
                        : `${recovery.state_anchor.counts.interrupted_post_boundary} interrupted, ` +
                            `${recovery.state_anchor.counts.orphan} orphan, ${recovery.state_anchor.counts.duplicate_terminal} duplicate, ` +
                            `${recovery.state_anchor.quarantined} quarantined`,
                });
                if (config.actionSpineInputHoldLifecycle === true) {
                    const holds = queryDurableInputHoldRecovery(undefined, { limit: 5 });
                    checks.push({
                        subsystem: 'durable-input-hold',
                        status: holds.status === 'SUCCESS' ? 'GREEN' : holds.status === 'DEGRADED' ? 'AMBER' : 'RED',
                        detail: holds.status === 'FAILED'
                            ? `durable WAL unavailable (${holds.error ?? 'wal-unreadable'})`
                            : `${holds.state_anchor.counts.held} held, ${holds.state_anchor.counts.acquire_unknown} acquire-unknown, ` +
                                `${holds.state_anchor.counts.release_unknown} release-unknown, ${holds.state_anchor.counts.release_failed} release-failed, ` +
                                `${holds.state_anchor.counts.orphan + holds.state_anchor.counts.duplicate + holds.state_anchor.counts.incomplete} integrity, ` +
                                `${holds.state_anchor.quarantined} quarantined`,
                    });
                }
            }
            // 5. 全局运行指标
            const snap = telemetry.snapshot();
            checks.push({
                subsystem: 'telemetry',
                status: 'GREEN',
                detail: `${snap.global.calls} calls, success ${snap.global.success_rate ?? '-'}%, noop ${snap.global.noop_rate ?? '-'}%`,
            });
            // 6. 干跑模式警示（动作全部只记录不执行 —— 非常容易忘记）
            if (config.dryRun) {
                checks.push({ subsystem: 'dry-run-mode', status: 'AMBER', detail: 'ACTIONS ARE NOT EXECUTED (dryRun=true)' });
            }
            // 7. I-1 LTLf 形式性质：ReAct 教义的可机检判决（违例逐位定位）
            const traceProps = reactTraceProperties(journal.list(true).map(e => ({ tool: e.tool, observed: e.observe !== undefined, effect: e.effect_detected })));
            const propViolations = traceProps.filter(p => p.violations.length > 0);
            if (propViolations.length > 0) {
                checks.push({
                    subsystem: 'react-temporal-properties',
                    status: 'AMBER',
                    detail: propViolations.map(p => `${p.id} ×${p.violations.length} @${p.violations.slice(0, 3).join(',')}`).join('; '),
                });
            }
            else if (traceProps.length > 0) {
                checks.push({ subsystem: 'react-temporal-properties', status: 'GREEN', detail: 'all LTLf properties hold' });
            }
            // O 纪元（#23）：性质挖掘 —— 行动迹自动铸造的时序不变量（支持度成文；
            // 弱模式不立 —— 性质库是判据不是倾向表）
            const fullTrace = journal.list(true).map(e => ({
                tool: e.tool, observed: e.observe !== undefined, effect: e.effect_detected,
            }));
            const mined = mineTraceProperties(fullTrace);
            if (mined.length > 0) {
                checks.push({
                    subsystem: 'mined-temporal-invariants',
                    status: 'GREEN',
                    detail: mined.slice(0, 4).map(m => `${m.formula} (${m.support}×)`).join('; ') +
                        (mined.length > 4 ? ` +${mined.length - 4} more` : ''),
                });
            }
            // ΤΕΛ-1（C2-9 主题1 A 级 · enforceMinedProperties 生产接线）：挖掘性质的
            // 在线执法 —— mine→enforce 闭环（S-5 立法注释：「性质库从描述统计升格为
            // 在线规约」此前只有前半句通电）。会话内基线立法制：首次诊断把全迹挖掘
            // 铸为性质基线；此后每次诊断对**上次诊断以来的新迹段**执法 —— 违例 =
            // 世界变了或立法过拟合（两者都该被看见，AMBER 上报）；随后以全迹重立法
            // （挖掘零反例律保证被违反的性质自然出局 —— 世界变了，旧法作废）。
            // 基线随 journal 复位（迹变短）⇒ 视为新一轮立法窗口。观察式旁路铁律：
            // 一切异常吞掉、零违例可报时不出行（诚实缺席，不凑行数）。
            const enforcement = enforceMinedInvariants(fullTrace);
            if (enforcement !== null) {
                checks.push(enforcement);
            }
            // U 纪元（U-4 自省层）：器官册 census —— 33 件数学器官逐件点名
            const census = organCensus();
            checks.push({
                subsystem: 'organ-census',
                status: census.degraded.length === 0 ? 'GREEN' : 'AMBER',
                detail: census.degraded.length === 0
                    ? `${census.healthy}/${census.total} organs healthy`
                    : `degraded: ${census.degraded.join(', ')} (${census.healthy}/${census.total} healthy)`,
            });
            // Γ-1 权重换血披露（>30% 偏离要自己说出来 —— 与 shape-calibration 同律）
            try {
                const { ensembleWeightDrift, activeEnsembleWeights } = await import('../deliberation/verifierEnsemble.js');
                const drift = ensembleWeightDrift().filter(d => d.driftPct > 30);
                if (drift.length > 0) {
                    checks.push({
                        subsystem: 'ensemble-weights',
                        status: 'AMBER',
                        detail: `fitted weights drifted from canonical: ${drift.map(d => `${d.key} ${d.canonical}→${d.active} (+${d.driftPct}%)`).join('; ')} (active: ${JSON.stringify(activeEnsembleWeights())})`,
                    });
                }
            }
            catch { /* 披露旁路 */ }
            // 感-5：id 引用占比 —— 同号对齐的验收度量（编号引用 vs 裸坐标引用）
            try {
                const { idReferenceRatio } = await import('../benchScience.js');
                const r = idReferenceRatio(journal.list(true));
                if (r.ratio !== null) {
                    checks.push({
                        subsystem: 'id-reference-ratio',
                        status: r.ratio >= 0.6 ? 'GREEN' : 'AMBER',
                        detail: `click_element vs click_mouse = ${r.byId}:${r.byCoord} (ratio ${r.ratio.toFixed(2)}; target >= 0.60 — id addressing is cheaper and stabler than raw coordinates)`,
                    });
                }
            }
            catch { /* 度量旁路义务 */ }
            // Γ-1（journal 侧合奏 · observational）：当前任务轨迹的验证栈证据读数 ——
            // 只报告不拦截（拦截权在既有闸门；权重拟合后接入选择面）
            try {
                const ensemble = scoreTrajectory(journal.list(true));
                checks.push({
                    subsystem: 'verifier-ensemble',
                    status: ensemble.score === null ? 'GREEN' : ensemble.score >= 0.5 ? 'GREEN' : 'AMBER',
                    detail: trajectoryReading(ensemble),
                });
            }
            catch { /* observational 旁路义务 */ }
            // 证-1（Π-3）：形状常数漂移披露 —— 拟合值偏离出册值 >20% 要自己说出来
            //（标定换血是大事：显著漂移未披露 = 装懂）。无装载 ⇒ GREEN 静默。
            const drift = shapeDriftReport();
            if (drift.length > 0) {
                const flagged = drift.filter(d => d.flagged);
                checks.push({
                    subsystem: 'shape-calibration',
                    status: flagged.length === 0 ? 'GREEN' : 'AMBER',
                    detail: drift.slice(0, 4).map(d => `${d.name}: ${d.canonical} → ${d.fitted} (${d.driftPct}%${d.flagged ? ', FLAGGED' : ''})`).join('; ')
                        + (drift.length > 4 ? ` +${drift.length - 4} more` : ''),
                });
            }
            // Θ 纪元（世界图景体检）：反射世界模型活体检查 —— 类型学规模、转移覆盖、
            // 有效证据（折旧后）与最可信的已知路线。AMBER 不是病：新生儿的世界图景
            // 本来就是空的（诚实降级，与记忆体检查同律）。
            {
                const dyn = actionDynamics.stats();
                const digest = actionDynamics.bestRouteDigest();
                checks.push({
                    subsystem: 'world-dynamics',
                    status: dyn.types > 0 ? 'GREEN' : 'AMBER',
                    detail: dyn.types > 0
                        ? `${dyn.types} scene types, ${dyn.transitions} transitions (${dyn.observations} effective obs)` +
                            (digest ? `; best known route: ${digest}` : '')
                        : 'no scene types learned yet',
                });
            }
            // Σ 纪元（Σ-5 运动髓鞘体检）：动作-证据原子的运行时覆盖面 —— 服务版本
            // 在场则报宽/窄髓鞘与全编动词清单；未启动 = AMBER（物理服务尚未拉起，
            // 首个动作时会懒启动 —— 不是病，是"还没醒"）。
            {
                const wide = wideMyelinAvailable();
                const myelin = myelinAvailable();
                checks.push({
                    subsystem: 'motor-myelin',
                    status: wide ? 'GREEN' : 'AMBER',
                    detail: wide
                        ? 'wide myelin (>=0.8.0): all 5 action verbs atomic (click/scroll/hotkey/type/drag) + dual-region evidence'
                        : myelin
                            ? 'myelin only (0.7.x): click/scroll/hotkey atomic; type_text/drag_mouse fall back to the 3-RTT legacy path'
                            : 'physical service not started yet (lazy start on first action)',
                });
            }
            // Σ 纪元（Σ-4 罗盘体检）：世界图景的语义覆盖率 —— 已命名类型占比与
            // 建议可用性。无名类型 ⇒ 罗盘哑火（意图匹配无面可撞）。
            {
                const dyn = actionDynamics.stats();
                const labeled = actionDynamics.labeledTypes();
                checks.push({
                    subsystem: 'compass',
                    status: labeled > 0 ? 'GREEN' : 'AMBER',
                    detail: dyn.types === 0
                        ? 'no scene types yet (compass silent by honest ignorance)'
                        : `${labeled}/${dyn.types} scene types labeled (planner route advice ${labeled > 0 ? 'available' : 'unavailable — label votes come from click target_description'})`,
                });
            }
            const red = checks.filter(c => c.status === 'RED').length;
            const amber = checks.filter(c => c.status === 'AMBER').length;
            return JSON.stringify({
                status: red > 0 ? 'FAILED' : 'SUCCESS',
                state_anchor: {
                    overall: red > 0 ? 'RED' : amber > 0 ? 'AMBER' : 'GREEN',
                    red, amber, green: checks.length - red - amber,
                },
                checks,
                next_step: red > 0
                    ? 'Critical subsystem(s) down. Do NOT attempt UI automation until the RED items are fixed ' +
                        '(check display/access permissions first — headless environments cannot capture screens).'
                    : amber > 0 && config.dryRun
                        ? 'Healthy but in dry-run mode: actions will be logged, not executed.'
                        : 'All critical subsystems healthy. Proceed with the task.',
            }, null, 2);
        },
    });
}
export function createSaveCheckpointTool(config) {
    return defineTool({
        name: 'save_checkpoint',
        description: 'Snapshots the entire cognitive state (UI memory, skills, failure memory, journal chain, metrics) ' +
            'to the configured checkpoint file (atomic write). Call it after completing valuable milestones ' +
            'so a crash can never erase them. Requires checkpointPath in config.',
        parameters: {},
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute() {
            const r = saveCheckpoint(config.checkpointPath);
            return r.ok
                ? `[System]: Checkpoint saved atomically (${r.steps} journal entries chained). ` +
                    'Crash-safe from this point on.'
                : `[Error]: Checkpoint not saved — ${r.error}`;
        },
    });
}
