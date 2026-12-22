import { EMPTY_CATCH_FIX, finding, lines, MARKER_TOOLS } from './doctorRules.helpers.js';
// ΠΑΝ-116（F2-1 移交项⑤ 收口）：escrow WAL 篡改观测面的检视消费方 —— 只读
// reversalEscrow.stats()（模块无环：其依赖图 = node 内建 + perceptualHash，
// 不回指 doctor 族；CLI 语境下模块态全新 ⇒ 计数恒零 ⇒ 规则静默，无误报）。
import { reversalEscrow } from './reversalEscrow.js';
// ΑΝΒ-4（D5 缺席披露 · 通道 a）：缺席披露的立法面（配置门控工具册 + 预测函数，
// src/config.ts 单源）。glmClient 为 env 敏感门（ask_screen/vlm_platforms）的
// 只读探测面 —— 依赖图 vlm 内部零回指 doctor 族，无环。
import { predictConfigToolAbsence } from './config.js';
import { isGlmConfigured } from './vlm/glmClient.js';
// ─── 规则注册表（数据驱动静态配置 —— 进化记忆绝不反向修改） ───
export const DOCTOR_RULES_CORE = [
    {
        id: 'genesis.io-mutex', category: 'genesis', severity: 'critical', laws: ['io-serialization'],
        baseWeight: 2, tags: ['genesis'], description: '防腐层纪律：nut-js 只允许 system.ts 导入（IO 串行化铁律）',
        async scan(ctx) {
            const out = [];
            for (const f of ctx.sources) {
                if (f.path === 'system.ts')
                    continue;
                for (const [i, l] of lines(f.content).entries()) {
                    if (/from\s+['"]@nut-tree\/nut-js['"]/.test(l) || /require\(['"]@nut-tree\/nut-js['"]\)/.test(l)) {
                        out.push(finding(this, 'structural', f.path, i + 1, l, 'nut-js imported outside the anti-corruption layer (system.ts) — bypasses serialize() IO mutex', 'Route the call through system.ts (the single serialized IO boundary).'));
                    }
                }
            }
            return out;
        },
    },
    {
        id: 'genesis.token-leak', category: 'genesis', severity: 'major', laws: ['token-discipline'],
        baseWeight: 1.5, tags: ['genesis'], description: '白盒/潜意识原始数据不得进入工具文本输出（Token 零损耗铁律）',
        async scan(ctx) {
            const out = [];
            for (const f of ctx.sources.filter(s => s.path.startsWith('tools/'))) {
                for (const [i, l] of lines(f.content).entries()) {
                    if (/(quantumOverlays|WhiteboxOverlay|dumpSubconscious|subconscious)/.test(l) &&
                        /(JSON\.stringify|toolOk\(|toolErr\()/.test(l)) {
                        out.push(finding(this, 'structural', f.path, i + 1, l, 'structured-sense raw data flows into a textual tool output on the same statement line', 'Keep whitebox/subconscious data out of conversation-facing strings; bounded counts only.'));
                    }
                }
            }
            return out;
        },
    },
    {
        id: 'genesis.premature-impl', category: 'genesis', severity: 'major', laws: ['architecture-void'],
        // K 纪元演化：WindowsAdapter 已由预留槽合法落成（PowerShell + P/Invoke）——
        // 规则从「不得实现」演化为「注入纪律」：实现必须经 AdapterDeps（可测性铁律），
        // 类体内的裸进程调用仍是违规（防退化为不可测的脚本糊面）。
        baseWeight: 1.5, tags: ['genesis'], description: '平台适配器实现必须经 AdapterDeps 注入（可测性铁律 —— 类体零裸进程调用）',
        async scan(ctx) {
            const f = ctx.sources.find(s => s.path.endsWith('environmentShaper.ts'));
            if (!f)
                return [];
            const text = f.content;
            const start = text.indexOf('class WindowsAdapter');
            if (start < 0)
                return [];
            const end = text.indexOf('export class', start + 10);
            const block = text.slice(start, end < 0 ? undefined : end);
            const out = [];
            if (/execFile|spawnSync|spawn\(|child_process|powershell|ffi|DllImport/.test(block) &&
                !/this\.(execFn|probe)/.test(block)) {
                const line = lines(text.slice(0, start)).length;
                out.push(finding(this, 'structural', f.path, line, 'class WindowsAdapter { … }', 'WindowsAdapter class body contains raw process calls without AdapterDeps injection — implementation is legal, untestable wiring is not', 'Route execution through constructor-injected AdapterDeps (see LinuxAdapter); keep command names at module level.'));
            }
            return out;
        },
    },
    {
        id: 'genesis.zero-intrusion-guard', category: 'genesis', severity: 'critical', laws: ['zero-intrusion'],
        baseWeight: 2, tags: ['genesis', 'self'],
        description: '手术锁金丝雀：heal 写盘路径必须保有 structural 拒绝守卫（零侵入铁律的结构断言）',
        async scan(ctx) {
            const f = ctx.sources.find(s => s.path.endsWith('qualityDoctor.ts'));
            if (!f)
                return [];
            if (!/riskLevel\s*!==\s*'mechanical'/.test(f.content)) {
                const line = Math.max(1, lines(f.content).findIndex(l => l.includes('async heal')) + 1);
                return [finding(this, 'structural', f.path, line, 'heal() write path', 'the structural-write guard literal is missing from heal() — the surgery lock may have been removed', 'Restore the guard: patches with riskLevel !== mechanical must never reach writeFileSync.')];
            }
            return [];
        },
    },
    {
        id: 'smell.magic-number', category: 'smell', severity: 'minor', laws: ['config-driven'],
        baseWeight: 0.5, tags: ['smell'], description: '比较表达式中的两位数裸字面量应提取为具名常量/枚举（配置化铁律）',
        async scan(ctx) {
            const out = [];
            for (const f of ctx.sources) {
                if (f.path === 'config.ts' || f.path.endsWith('.d.ts'))
                    continue;
                for (const [i, l] of lines(f.content).entries()) {
                    if (l.includes('doctor-exempt'))
                        continue;
                    const trimmed = l.trim();
                    // 注释行豁免（如「Node >= 18」是文档不是代码）
                    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
                        continue;
                    const m = l.match(/(?:===|!==|==|!=|>=|<=)\s*(\d{2,})\b/);
                    if (m) {
                        out.push(finding(this, 'structural', f.path, i + 1, l, `bare numeric literal ${m[1]} in a comparison — intent is unreadable and unconfigurable`, `Extract to a named constant (or move the threshold into config.ts); add "doctor-exempt" comment if intentional.`));
                    }
                }
            }
            return out;
        },
    },
    {
        id: 'smell.empty-catch', category: 'smell', severity: 'minor', laws: ['honest-degradation'],
        baseWeight: 1, tags: ['smell'], description: '空 catch 且无注释豁免 = 静默吞错（异常诚实铁律；有意吞错必须写明原因）',
        async scan(ctx) {
            const out = [];
            for (const f of ctx.sources) {
                const ls = lines(f.content);
                for (let i = 0; i < ls.length; i++) {
                    const l = ls[i];
                    // 单行空 catch（catch 可在行中 —— 尾部锚定；块内含注释则不匹配 = 豁免）
                    if (/catch\s*(\([^)]*\))?\s*\{\s*\}\s*$/.test(l)) {
                        out.push(finding(this, 'mechanical', f.path, i + 1, l, 'empty catch block with no comment — swallowed errors are silent lies', `Insert a comment stating the intent, e.g. /* ${EMPTY_CATCH_FIX} */`));
                        continue;
                    }
                    // 多行空 catch：open 行以「catch (...) {」结尾，其后到关闭括号之间全为空白
                    if (/catch\s*(\([^)]*\))?\s*\{\s*$/.test(l)) {
                        let j = i + 1;
                        while (j < ls.length && ls[j].trim() === '')
                            j++;
                        if (j < ls.length && /^\s*\}\s*$/.test(ls[j])) {
                            out.push(finding(this, 'mechanical', f.path, i + 1, l, 'multi-line empty catch block with no comment — swallowed errors are silent lies', `Add an intent comment inside the block, e.g. // ${EMPTY_CATCH_FIX}`));
                        }
                    }
                }
            }
            return out;
        },
    },
    {
        id: 'smell.over-engineering', category: 'smell', severity: 'info', laws: [],
        baseWeight: 0.5, tags: ['smell'], description: '单文件 >500 行是拆分信号（最小复杂度铁律）',
        async scan(ctx) {
            const out = [];
            for (const f of ctx.sources) {
                const n = lines(f.content).length;
                if (n > 500) {
                    out.push(finding(this, 'structural', f.path, 1, `// ${n} lines`, `file has ${n} lines (>500) — cohesion is drifting`, 'Split along responsibility boundaries (rule registry / engine / persistence).'));
                }
            }
            return out;
        },
    },
    {
        id: 'sec.exec-concat', category: 'security', severity: 'major', laws: [],
        baseWeight: 1.5, tags: ['security'], description: '子进程参数中的未消毒字符串插值（命令注入面）',
        async scan(ctx) {
            const out = [];
            const SANITIZED = /Math\.(round|floor|min|max)|Number\(|String\(|parseInt|encodeURIComponent/;
            for (const f of ctx.sources) {
                // Only a bare `exec(...)` imported from child_process is a process
                // boundary. Injected execution ports use the same method name and
                // must not be mistaken for shell command construction.
                const childProcessImport = /(?:from\s+|require\s*\(\s*)['"](?:node:)?child_process['"]/.test(f.content);
                const ls = lines(f.content);
                for (let i = 0; i < ls.length; i++) {
                    // 负向后顾排除方法调用：regex.exec() / coordinator.spawn() 不是子进程
                    const call = ls[i].match(/(?<![\w.])\b(execFile|execFileSync|spawnSync|spawn|exec)\s*\(/);
                    if (!call || (call[1] === 'exec' && !childProcessImport))
                        continue;
                    const stmt = ls.slice(i, Math.min(i + 4, ls.length)).join(' ');
                    for (const m of stmt.matchAll(/\$\{([^}]*)\}/g)) {
                        if (!SANITIZED.test(m[1])) {
                            out.push(finding(this, 'structural', f.path, i + 1, ls[i], `unsanitized interpolation "${m[1].trim().slice(0, 60)}" inside a child-process call`, 'Coerce through Math.round/Number/String before interpolating into exec args.'));
                            break;
                        }
                    }
                }
            }
            return out;
        },
    },
    {
        id: 'sec.hardcoded-secret', category: 'security', severity: 'critical', laws: [],
        baseWeight: 2, tags: ['security'], description: '疑似硬编码凭据（password/secret/api key/token 赋字面量）',
        async scan(ctx) {
            const out = [];
            for (const f of ctx.sources) {
                for (const [i, l] of lines(f.content).entries()) {
                    if (l.includes('process.env') || l.includes('doctor-exempt'))
                        continue;
                    const m = l.match(/(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*['"][^'"]{8,}['"]/i);
                    if (m) {
                        out.push(finding(this, 'structural', f.path, i + 1, l, 'credential-like literal assigned in source', 'Load from environment/config; never commit secrets.'));
                    }
                }
            }
            return out;
        },
    },
    {
        id: 'chain.agent-pairing', category: 'chain', severity: 'major', laws: [],
        baseWeight: 1.5, tags: ['chain'], description: 'AGENT_BEGIN 必有配对 AGENT_END（生命周期不得撒谎）',
        async scan(ctx) {
            const out = [];
            const ended = new Set();
            for (const e of ctx.chain.entries)
                if (e.tool === 'AGENT_END')
                    ended.add(String(e.args.taskId));
            for (const e of ctx.chain.entries) {
                if (e.tool === 'AGENT_BEGIN' && !ended.has(String(e.args.taskId))) {
                    out.push(finding(this, 'structural', 'journal', 0, `AGENT_BEGIN ${e.args.taskId}`, `sub-agent "${e.args.taskId}" born but never ended (crash or lifecycle lie)`, 'Ensure abort()/report() always appends the AGENT_END marker.'));
                }
            }
            return out;
        },
    },
    {
        id: 'chain.shaper-parity', category: 'chain', severity: 'major', laws: [],
        baseWeight: 1, tags: ['chain'], description: '撤销义务与 ENV_SHAPED 链证对账（做了没记 = 复原义务来源不明）',
        async scan(ctx) {
            if (!ctx.snapshot?.shaper?.undoLog)
                return [];
            const envCount = ctx.chain.entries.filter(e => e.tool === 'ENV_SHAPED').length;
            const undoLen = ctx.snapshot.shaper.undoLog.length;
            if (undoLen > envCount) {
                return [finding(this, 'structural', 'journal', 0, `undoLog=${undoLen} ENV_SHAPED=${envCount}`, `undo log holds ${undoLen} duties but the chain evidences only ${envCount} shaping actions — origin unknown`, 'Restore parity: every apply() must append its ENV_SHAPED marker.')];
            }
            return [];
        },
    },
    {
        id: 'chain.sense-legality', category: 'chain', severity: 'critical', laws: ['honest-degradation'],
        baseWeight: 2, tags: ['chain'], description: '降级叠加态前必须有硬失败证据（simulated rescue 与 simulated success 同罪）',
        async scan(ctx) {
            const out = [];
            let fails = 0;
            for (const e of ctx.chain.entries) {
                if (e.tool === 'SENSE_SHIFT') {
                    if (String(e.args.to) === 'superposition' && fails === 0) {
                        out.push(finding(this, 'structural', 'journal', 0, `SENSE_SHIFT → ${e.args.to} with 0 prior failures`, 'degraded to superposition without any verified failure — rescue without evidence', 'Only recordEffect(false) evidence may trigger the shift (quantum state machine contract).'));
                    }
                    fails = 0;
                }
                else if (e.effect_detected === false) {
                    fails++;
                }
            }
            return out;
        },
    },
    {
        id: 'chain.marker-purity', category: 'chain', severity: 'critical', laws: [],
        baseWeight: 1.5, tags: ['chain'], description: '标记事件必须保持 MARKER 语义（不得混入动作流）',
        async scan(ctx) {
            const out = [];
            for (const [i, e] of ctx.chain.entries.entries()) {
                if (MARKER_TOOLS.has(e.tool) && e.status !== 'MARKER') {
                    out.push(finding(this, 'structural', 'journal', i, `${e.tool} status=${e.status}`, 'lifecycle marker with non-MARKER status — the D-1 gating bypass may be broken', 'Markers must go through appendMarker (status恒为MARKER), never append.'));
                }
            }
            return out;
        },
    },
    {
        // ΠΑΝ-116（F2-1 移交项⑤ / F1-1 对接点④同族）：WAL/链篡改计数的检视消费方。
        // 病灶：ΠΑΝ-35 给 escrow WAL 装了行哈希链（重放面逐行校验、篡改行弃置不
        // 应用、walTamperedLines 计数入 stats()），journal 自带 verify() 链校验 ——
        // 但两个篡改观测面都没有 doctor 消费方：「档的完整性已被触碰」这个安全
        // 事件只沉在 stats()/warnings 里等宿主主动轮询，诊断报告（红action面）对
        // 它不可见。本规则把两路观测接进医生报告：
        //   · escrow WAL：stats().walTamperedLines 持续非零 ⇒ critical finding
        //    （恢复面已 fail-closed：篡改行弃置 + 在途预案转人工 —— 本规则的义务
        //     是让「必须人工检视」这件事在报告里红着，不是重新执法）；
        //   · journal：ctx.chain.chainIntact=false（qualityDoctor 喂入的 verify()
        //     结果）⇒ 同律 critical finding。
        // 防御式：stats() 读取故障 ⇒ 该臂缺席（规则契约：失败返回 [] 不抛）。
        id: 'chain.wal-tampered', category: 'chain', severity: 'critical', laws: ['honest-degradation'],
        baseWeight: 2, tags: ['chain', 'integrity'],
        description: 'WAL/链篡改计数非零 = 档完整性已被触碰（红action报告：恢复面已弃置篡改行，宿主必须人工检视）',
        async scan(ctx) {
            const out = [];
            try {
                const st = reversalEscrow.stats();
                if (typeof st.walTamperedLines === 'number' && st.walTamperedLines > 0) {
                    out.push(finding(this, 'structural', 'escrow-wal.jsonl', 0, `walTamperedLines=${st.walTamperedLines}`, `escrow WAL chain verification rejected ${st.walTamperedLines} tampered line(s) — the reversal archive's integrity has been touched; tampered events were discarded (fail-closed) and affected in-flight plans escalated to human attention`, 'RED ACTION: inspect escrow-wal.jsonl and its rotations — someone or something rewrote history. Re-derive in-flight reversal plans by hand; treat recent ledger entries as unverified until cross-checked against independent evidence.'));
                }
            }
            catch {
                return out; // stats 面故障 = 观测缺席（绝不炸诊断主流程）
            }
            if (!ctx.chain.chainIntact) {
                out.push(finding(this, 'structural', 'journal', 0, 'chainIntact=false', 'journal action-chain verification reports a broken link — entries may be tampered with or corrupted', 'RED ACTION: cross-check the journal JSONL on disk against the in-memory chain; treat post-break entries as unverified evidence and investigate the write path.'));
            }
            return out;
        },
    },
    {
        // ── ΑΝΒ-4（D5 缺席披露 · 披露通道 a）：config.silent-tool-absence ──
        //
        // 病灶（R5-1 王炸③ / T4 回声洞）：工具面缺席是静默的 —— read_text/find_text
        // 曾因 enableOcr 缺省关「部署首日即不可达」，六轮 retry 中工具根本不存在且
        // 零告警。本规则把「因配置缺席未挂载的工具清单 + 开启键名」接进诊断报告
        //（info 级 —— 不扣 genesis 判决、不进手术提案；新部署跑一次体检即一眼
        // 看见自己缺哪些工具、开哪些键）。缺席 ≠ 违规：opt-in 是安全/资源姿态
        //（D5-C：autonomyEnabled/enableElementIdMode 保持缺省关），**静默**才是病灶
        //—— 本规则的义务是让缺席永远有名字。
        //
        // 预测面（predictConfigToolAbsence）：医生只有 config 无装配观察，按册上
        // 谓词预测。env 敏感门（ask_screen/vlm_platforms）经 isGlmConfigured() 只读
        // 探测（config 字面关 + env 在场 = 已挂载，不误报）。CLI 未绑定插件配置
        //（pluginConfig=null ⇒ ctx.config = {} 空对象 cast）⇒ 键集为空 = 无从观察
        // ⇒ 诚实返回 []（绝不拿全空 config 伪造「全缺席」洪水）。
        id: 'config.silent-tool-absence', category: 'genesis', severity: 'info',
        laws: ['honest-degradation', 'config-driven'],
        baseWeight: 0.5, tags: ['config'], description: '工具面缺席披露：因配置未挂载的工具清单 + 开启键名（缺席不是病，静默才是 —— D5/ΑΝΒ-4）',
        async scan(ctx) {
            try {
                const cfg = ctx.config;
                if (!cfg || typeof cfg !== 'object' || Object.keys(cfg).length === 0)
                    return [];
                let vlmLive = false;
                try {
                    vlmLive = isGlmConfigured();
                }
                catch {
                    vlmLive = false;
                }
                const absence = predictConfigToolAbsence(cfg, { vlmLive });
                if (absence.length === 0)
                    return [];
                const byGate = absence
                    .map(g => `${g.key}: ${g.tools.join(', ')}${g.note ? ` (${g.note})` : ''}`)
                    .join('; ');
                const tools = absence.flatMap(g => g.tools);
                return [finding(this, 'structural', 'config (effective view)', 0, `absent=[${tools.join(',')}]`, `${tools.length} gated tool(s) NOT mounted under the current config — ${byGate}. ` +
                        'Tools absent by config are invisible to the model (calls fail with "unknown tool"), yet prompts and task criteria may still reference them (the R5-1 read_text/find_text day-one trap)', 'Not a violation by itself (opt-in is a deliberate posture — D5-C keeps autonomyEnabled/enableElementIdMode default-off). ' +
                        `To light the absent tools up, set the enabling key(s): ${absence.map(g => g.key).join(', ')}. ` +
                        'Verify with the startup disclosure line (tools.mounted/absent) or get_metrics tool_face after reload.')];
            }
            catch {
                return []; // 披露是旁路义务：规则契约 —— 失败返回 []，绝不炸诊断主流程
            }
        },
    },
];
