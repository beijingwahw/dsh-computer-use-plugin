// src/tools/takeScreenshot.ts
// 皇冠工具：七世地层融合的最终形态。
// 管线：截屏(服务端:叠加/缩放/编码/指纹一体) -> 多屏感知 -> 变化门控 ->
//       滑动窗口 -> 弹窗传感(帧统计+OCR) -> 状态锚点。
// 本轮接线：截图管线整体迁至 D-5 服务端（PIL）—— Node 端零原生图像依赖。
// 门控语义保留：与窗口内最新指纹距离 ≤ stableScreenDistance ⇒ 返回缓存引用。
// 纪元 Σ-5（多显示器感知）：display 参数（索引，0 起）⇒ 跨屏捕获 —— 服务端在
// PIL 最上游按显示器矩形裁剪；准星/元素框/锚点坐标基准随之切到该显示器。
//
// ΑΩ-R29 老工具方言整治审计：两处 SUCCESS 与 catch FAILED 均**不收编** ——
// unchanged 回执含顶层 unchanged:true 键、主回执含顶层 image_attachment /
// message / interactive_elements 键且均无 action 键（toolOk 四件套装不下这些
// 顶层键）；catch FAILED 为 {status, error, next_step} —— error 在顶层、无
// action/state_anchor（toolErr 产 state_anchor.error）；另有 [Error]: 前缀方言
// （region/display 快速失败，工厂只产 JSON）。键位差异零回归优先，
// 维持 JSON.stringify 现状。
import { defineTool } from '@deepseek-ai/dsh-tools';
import { system } from '../system.js';
import { normalizeHash, bitsToHex } from '../perceptualHash.js';
import { contextManager } from '../contextManager.js';
import { detectPopup } from '../popupDetector.js';
import { updatePopupState, getPopupState } from '../guards/popupGuard.js';
import { extractInteractiveElements } from '../uiExtractor.js';
import { quantum } from '../quantumSense.js';
import { journal } from '../journal.js';
import { trackElements } from '../elementTracker.js';
import * as backend from '../physicalBackend.js';
import { saveScreenshotAttachment, imageBlockFromValue } from '../imageDelivery.js';
import { uiMemory } from '../uiMemory.js';
import { swarm } from '../swarm.js';
// R5-4（a · 视觉摘要缓存）：读 ask_screen 的最近问答单槽 —— 本帧指纹与之间域
// 近似（汉明 ≤ stableScreenDistance，与变化门/ΝΩ-31 复用闸同阈）⇒ 回执捎带。
// 依据：R4-2 D4 —— 宿主纯文本，take_screenshot 的图像本体不被消费，8 次冗余
// 双拍的本体是「模型无眼睛可用」；捎带上一次问答摘要 = 同屏不重问的第一道闸。
import { peekAskSummary } from './askScreen.js';
import { observeScreenshotWindow } from '../windowFocusGuard.js';
// R33：会话先验预告一次性消费册（per-session 键 = sessionId ?? 'default'，
// ΑΩ-R24 popup 会话键同律）。进程级持留态：每键恰一次成功披露；失败不消费。
const sessionPriorsDisclosed = new Set();
export function createTakeScreenshotTool(config) {
    return defineTool({
        name: 'take_screenshot',
        description: 'Captures the current screen with a SoM grid and mouse crosshair overlay. ' +
            'Use this to observe the UI, read text, and estimate normalized coordinates (0.0-1.0) before acting.',
        parameters: {
            // 接口先行，实现后补（来自「模拟纪元」地层的第一版远见）：
            // 'active_window' 暂以全屏实现，锚点中如实标注
            region: {
                type: 'string',
                description: 'Optional. The specific region to capture (e.g., "full", "active_window"). Defaults to "full".',
            },
            force: {
                type: 'boolean',
                description: 'Bypass change-gating and always capture a fresh image. Default false.',
            },
            // Σ-5 多屏感知：跨屏捕获。索引 0 起；缺省 = 主屏（现状）。显示器清单可先
            // 无 display 调本工具看 active_display 锚点，或经 system.getDisplays 获取。
            display: {
                type: 'number',
                description: 'Optional. Monitor index to capture, 0-based (as listed by system.getDisplays; ' +
                    'the active_display anchor of a previous screenshot also reports origin/resolution per monitor). ' +
                    'Default: primary monitor. Grid/crosshair coordinates in the returned image are ' +
                    'relative to the selected monitor, not the primary one.',
            },
        },
        output: {
            schema: { type: 'string' },
            render: (_args, value) => [
                { type: 'text', text: value },
                ...imageBlockFromValue(value),
            ],
        },
        // ΑΩ-R24：rc.6 ToolRunContext 的会话身份面（结构最小匹配：宿主递完整
        // ToolRunContext，此处只取会话键）。提取式与 guards/hooks.normalizeExec
        // 逐字同源（agent.id ?? agent.session.id；真值才采）—— 保证写键与守卫
        // 读键同键。缺席（旧表面 rc.5 / 本地测试）= undefined ⇒ popupGuard 回落
        // 'default' 单例键，写读行为与旧进程级单例逐字节一致。
        async execute(args, exec) {
            const rawSid = exec?.agent?.id ?? exec?.agent?.session?.id;
            const sessionId = rawSid ? String(rawSid) : undefined;
            try {
                const region = args?.region || 'full';
                if (region !== 'full' && region !== 'active_window') {
                    return `[Error]: Invalid region. Options: "full", "active_window".`;
                }
                // ── 变化门控参考（与旧管线同语义：与窗口内最新指纹比对）──
                // 前台身份在捕获前读取后可能否决像素同帧：不同窗口可以显示完全相同的画面，
                // 此时不能把旧窗口的截图授权/标题复用给新窗口。
                let last = args?.force || getPopupState(sessionId) ? null : contextManager.lastImageRecord();
                // ── Σ-5 多屏感知：display 参数（索引）解析与快速失败 ──
                const displayIndex = args?.display;
                if (displayIndex !== undefined && (!Number.isInteger(displayIndex) || displayIndex < 0)) {
                    return `[Error]: Invalid display index ${JSON.stringify(displayIndex)}. Provide a 0-based integer monitor index.`;
                }
                // 1. 多屏感知 + 准星（并行取，供叠加层与锚点）
                const [display, crosshairPx, size] = await Promise.all([
                    system.getActiveDisplay(),
                    system.getMousePosition(),
                    system.getScreenSize(),
                ]);
                // Σ-5：目标显示器矩形（全屏虚拟像素域）。displayIndex 在场时锚点/准星/
                // 元素框的归一化基准从主屏切到该矩形；越界索引快速失败（服务端也会 400）。
                let target = null;
                if (displayIndex !== undefined) {
                    const displays = await system.getAllDisplays();
                    target = displays[displayIndex] ?? null;
                    if (!target) {
                        return `[Error]: Invalid display index ${displayIndex}. Available monitors: 0..${displays.length - 1} (see system.getDisplays).`;
                    }
                }
                const anchorDisplay = target ?? display;
                // 缺省捕获主屏，鼠标所在的 active display 可能是副屏。
                // 像素域为半开区间，右/下边界可能已是邻屏的第一个像素。
                const bounds = target ?? { x: 0, y: 0, width: size.width, height: size.height };
                const localX = crosshairPx.x - bounds.x;
                const localY = crosshairPx.y - bounds.y;
                const crosshair = Number.isFinite(bounds.width) && Number.isFinite(bounds.height)
                    && Number.isFinite(crosshairPx.x) && Number.isFinite(crosshairPx.y)
                    && localX >= 0 && localX < bounds.width && localY >= 0 && localY < bounds.height
                    ? { x: localX / bounds.width, y: localY / bounds.height }
                    : undefined;
                // Σ-5：像素域（uiExtractor 契约：rect 是原始像素边界框）→ 归一化。
                // 目标显示器在场时换算到该显示器域 —— 纯像素算术（(px − origin) /
                // monitorSize，与上方准星换算同式）。
                // ΠΑΝ-18（多屏坐标单位）：旧 target 分支按归一化输入的公式套在像素输入
                //   上（r.x * size.width —— 多乘一个屏幕宽度）⇒ 跨屏捕获时元素框坐标
                //   远超 [0,1]、全被 onTarget 静默过滤 —— 元素框/标签/quantum 注解在
                //   display 模式下无声消失（对照 interactive_elements 的纯像素算术
                //   即见矛盾）。修正为像素域直读（与同文件 :295 中心换算同律）。
                // NaN/负值卫兵（ΝΩ-31 立法）：非有限数或负尺寸 ⇒ 返回 null，该框丢弃
                //   —— 脏几何绝不静默送进叠加层（NaN 与任何比较皆 false 会绕过值域闸）。
                const toNorm = (r) => {
                    if (!Number.isFinite(r.x) || !Number.isFinite(r.y)
                        || !Number.isFinite(r.width) || !Number.isFinite(r.height)
                        || r.width < 0 || r.height < 0) {
                        return null;
                    }
                    return target
                        ? {
                            x: (r.x - target.x) / target.width,
                            y: (r.y - target.y) / target.height,
                            width: r.width / target.width,
                            height: r.height / target.height,
                        }
                        : {
                            x: r.x / size.width,
                            y: r.y / size.height,
                            width: r.width / size.width,
                            height: r.height / size.height,
                        };
                };
                const onTarget = (n) => !target || (n.x < 1 && n.y < 1 && n.x + n.width > 0 && n.y + n.height > 0);
                // 2. 混合模式（可选）：提取元素以启用 ID 寻址；失败则静默降级回纯视觉
                let elements = [];
                if (config.enableElementIdMode) {
                    try {
                        elements = await extractInteractiveElements();
                    }
                    catch {
                        elements = [];
                    }
                }
                // R-5：本帧元素先过 IoU 跟踪器（跨帧跟踪态连续性）；感-5（M3）：
                // 图上编号与寻址 id 同号 —— 蓝标签画 el.id（click_element 的地址），
                // 跟踪器标签退居内部连续性职责（旧实现画 tracker 标签而寻址用
                // el.id —— 两个编号空间从不同号，是本工作包清偿的债）。
                trackElements(elements.map(el => el.rect));
                const quantumOverlays = config.enableQuantumSense && quantum.mode() === 'superposition'
                    ? await quantum.overlayNodes(elements.map(el => ({ rect: el.rect })))
                    : [];
                // 3. 服务端一次往返：干净帧指纹 + 变化门控 + 中央凹 SoM + 缩放 + JPEG
                // Y-1：auto_foveate —— 服务端熵引擎在干净帧上找热点区，区内网格 2x 加密
                // Σ-5：display 透传（服务端 PIL 层在最上游按显示器矩形裁剪）
                // D-G56：窗口身份必须在捕获前观察；捕获后补读会把切窗竞态误记为证据。
                let foregroundIdentity = null;
                if (config.clickFocusGuard === true) {
                    try {
                        foregroundIdentity = await system.getForegroundWindowIdentity();
                    }
                    catch {
                        foregroundIdentity = null; // 前台事实不可读 ⇒ 锚点诚实缺席，截图本身仍成功
                    }
                }
                const foregroundTitle = foregroundIdentity?.title ?? null;
                const foregroundWindowId = foregroundIdentity?.windowId;
                const foregroundWindowAnchor = foregroundIdentity
                    ? {
                        ...(foregroundIdentity.title ? { title: foregroundIdentity.title } : {}),
                        ...(foregroundWindowId ? { window_id: foregroundWindowId } : {}),
                        note: foregroundIdentity.title
                            ? 'OS-reported foreground window at capture time; prefer this over guessing tab labels from pixels.'
                            : 'OS-reported foreground window has no readable title; the stable window_id is authoritative for focus binding.',
                    }
                    : undefined;
                if (last && foregroundIdentity) {
                    const previous = last.grounding;
                    const titleChanged = previous !== undefined
                        && (previous.foregroundTitle ?? null) !== (foregroundIdentity.title ?? null);
                    const windowIdChanged = previous?.windowId !== undefined
                        && previous.windowId !== foregroundWindowId;
                    if (titleChanged || windowIdChanged)
                        last = null;
                }
                const lastHashBits = last?.hash ? normalizeHash(last.hash) : null;
                const cap = await system.captureScreenWithOverlay({
                    format: 'jpeg',
                    quality: config.jpegQuality,
                    maxWidth: config.compressWidth,
                    gridDivisions: config.gridDivisions,
                    autoFoveate: true,
                    ...(crosshair !== undefined ? { crosshair } : {}),
                    boxes: [
                        // 感-5 × ΠΑΝ-18 融合：标签同号（本地清偿的债：蓝标签画 el.id =
                        // click_element 寻址 id，tracker 标签退居内部连续性）× 远程几何
                        // 管线（toNorm 像素域 + NaN/负值卫兵 + onTarget 跨屏过滤）。
                        ...elements.map(el => ({
                            id: el.id, label: `#${el.id}`, rect: el.rect,
                        })),
                        ...quantumOverlays.map(o => ({ id: o.tag, label: o.label, rect: o.rect })),
                    ]
                        // ΠΑΝ-18：toNorm 的 null（NaN/负值卫兵拒收）⇒ 该框丢弃（type 收口
                        // 后再过 onTarget —— 屏外框同律过滤）
                        .map(b => {
                        const n = toNorm(b.rect);
                        return n === null ? null : { ...n, label: b.label };
                    })
                        .filter((b) => b !== null && onTarget(b)),
                    wantHashes: true,
                    keepFrame: true,
                    keepEvidence: true,
                    ...(displayIndex === undefined && foregroundWindowId?.startsWith('win32:') ? { captureWindowId: foregroundWindowId } : {}),
                    ...(displayIndex !== undefined ? { display: displayIndex } : {}),
                    ...(lastHashBits
                        ? {
                            gate: {
                                // hex 位序差异：服务端指纹与旧位串经 normalizeHash 统一后再比
                                dhashRef: lastHashBitsToHex(lastHashBits),
                                distance: config.stableScreenDistance,
                            },
                        }
                        : {}),
                });
                // R32（任务栏自动隐藏方差收口）：病态地真披露 —— 任务栏 auto-hide 且
                // 当前不在屏时，模型无从从图像感知它的存在（r31b 实录：模型用 zoom 探
                // 四边 + y 值试错烧 12+ 步才唤出）。服务端 Win32 地真（SHAppBarMessage +
                // Shell_TrayWnd）经本响应捎带；此处只在病态时披露揭示律（可见/未启用/
                // 通道缺席 ⇒ 键缺席 —— token 经济 + fail-open，B2-B4 执法）。
                // hint 只教环境事实与坐标律（full_screen 系 y=1.0 = 最后屏幕行；R32-a
                // 钳制镜像后回执像素与之自洽），不教任务步骤 —— 诚实边界。
                const taskbarDisclosure = cap.taskbar && cap.taskbar.auto_hide && !cap.taskbar.visible
                    ? {
                        taskbar: {
                            auto_hide: true,
                            visible: false,
                            hint: 'the primary-display taskbar is auto-hidden and currently OFF-SCREEN. ' +
                                'To reveal it, keep the pointer inside the bottom edge band: move_mouse with ' +
                                'y=1.0 parks on the LAST screen row without clicking, which triggers the reveal; ' +
                                'the taskbar stays revealed only while the pointer remains in that band.',
                        },
                    }
                    : {};
                // R33（插件工具徘徊抑制 · 在案①）：会话先验预告（one-shot）—— 状态依赖型
                // 认知工具（swarm_report/recall_ui）的空手态在会话开始即可知，r27/r31 实录
                // 模型却须付一次真调用才能学到「本会话零积累」（每步徘徊 ≈ 18s + 全往返
                // token）。每会话首张截图一次性披露计数三员；全空附转向注（直接观察即地面
                // 真值）。一次性律：此后零字节（先验态会话内基本不变——remember_ui 所存是
                // 会话内新学，非起始先验）。任一单例故障 ⇒ 键缺席且不消费（fail-open 下帧
                // 重试）。诚实边界：预告的是状态事实（计数/接线态），非任务知识。
                const priorsKey = sessionId ?? 'default';
                let sessionPriors;
                if (!sessionPriorsDisclosed.has(priorsKey)) {
                    try {
                        const landmarkCount = uiMemory.dump().landmarks.length;
                        const rep = swarm.report();
                        const allEmpty = landmarkCount === 0 && rep.crystals === 0 && !rep.federatedSkills.wired;
                        sessionPriors = {
                            ui_memory_landmarks: landmarkCount,
                            swarm_crystals: rep.crystals,
                            swarm_federation_wired: rep.federatedSkills.wired,
                            ...(allEmpty ? { note: 'this session starts with NO accumulated priors: ' +
                                    'recall_ui and swarm_report would return empty — direct observation ' +
                                    '(take_screenshot / zoom_inspect) is the ground truth here; priors only ' +
                                    'accumulate as you act (remember_ui saves landmarks, routes crystallize from success).' } : {}),
                        };
                        sessionPriorsDisclosed.add(priorsKey);
                    }
                    catch { /* fail-open：单例故障 ⇒ 键缺席（零回归），下帧重试 */ }
                }
                const rawHash = cap.dhash ? normalizeHash(cap.dhash) : '';
                // R5-4（a）：unchanged 路径 —— 屏与 #last.id 同指纹，而摘要问屏若也是这帧
                // （汉明 ≤ stableScreenDistance 同阈判定）⇒ 上一次 ask_screen 的答案对
                // 本屏依然成立，回执直接捎带（纯文本宿主的 verify 去重闸，零 VLM）。
                const askSummaryUnchanged = last?.hash
                    ? peekAskSummary(last.hash, config.stableScreenDistance)
                    : null;
                if (cap.unchanged && last) {
                    observeScreenshotWindow({ foregroundTitle, windowId: foregroundWindowId, sessionId, surface: cap.surface ?? undefined });
                    return JSON.stringify({
                        status: 'SUCCESS',
                        unchanged: true,
                        state_anchor: {
                            same_as_screenshot: last.id,
                            // 宿主嗅探锚（sandbox/events.ts sniffFingerprint）：门控命中也要
                            // 留下本帧指纹 —— 沙箱门禁的观察证据源（TRUST IS A FINGERPRINT）
                            ...(rawHash ? { scene_dhash: rawHash } : {}),
                            ...(foregroundWindowAnchor ? { foreground_window: foregroundWindowAnchor } : {}),
                            // R32：同屏门控路径同样披露病态地真（屏未变 ⇒ 任务栏若隐藏仍隐藏）
                            ...taskbarDisclosure,
                            // R33：同屏门控路径同样消费一次性先验预告（首张若命中门控不豁免）
                            ...(sessionPriors ? { session_priors: sessionPriors } : {}),
                            popup_detected: getPopupState(sessionId),
                            context_images: `${contextManager.imageCount()}/${config.maxImageCount}`,
                            change_gate: `screen identical to #${last.id} (dHash distance <= ${config.stableScreenDistance})`,
                            // R5-4（a）：同屏视觉摘要捎带（见块首注释；缺席 = 无近邻问答记录）
                            ...(askSummaryUnchanged
                                ? {
                                    visual_summary_cache: {
                                        question: askSummaryUnchanged.question,
                                        answer: askSummaryUnchanged.answer,
                                        age_seconds: Math.round(askSummaryUnchanged.age_ms / 1000),
                                        note: 'screen fingerprint MATCHES the last ask_screen capture — the answer above still applies. ' +
                                            'Do NOT re-ask the same question; ask_screen again only for NEW semantic information.',
                                    },
                                }
                                : {}),
                        },
                        next_step: 'Screen is UNCHANGED since the referenced screenshot. Reuse it for grounding; ' +
                            'do NOT re-capture. If you expected a change, the previous action had no effect — see its effect report.',
                    }, null, 2);
                }
                if (!cap.buffer) {
                    throw new Error('capture returned no image (gate miss without reference?)');
                }
                // diff_view 的默认对比对：登记本次帧环 id（服务端 frame_diff 消费）
                backend.noteFrameForDiff(cap.frameId);
                // 4. 存入滑动窗口（携带指纹）；驱逐通告原样透传给模型
                const base64Image = `data:image/jpeg;base64,${cap.buffer.toString('base64')}`;
                const { currentId, message } = await contextManager.addScreenshot(base64Image, rawHash, {
                    coordinateMap: cap.coordinateMap, sessionId, annotated: true,
                    ...(foregroundTitle !== null ? { foregroundTitle } : {}),
                    ...(foregroundWindowId !== undefined ? { windowId: foregroundWindowId } : {}),
                    ...(cap.frameId !== null ? { frameId: cap.frameId } : {}),
                    ...(cap.display != null ? { display: cap.display } : {}),
                    ...(cap.surface != null ? { surface: cap.surface } : {}),
                }, cap.clickFrame);
                observeScreenshotWindow({ foregroundTitle, windowId: foregroundWindowId, sessionId, surface: cap.surface ?? undefined });
                // 4.5 图像投递（rc.6 事件面）：附件服务保存 → 工具结果携带 image 块
                const attachment = await saveScreenshotAttachment(cap.buffer, `screenshot-${currentId}.jpg`);
                // 5. 弹窗传感（B-8 双模）：几何（服务端帧统计）+ 语义（OCR）证据融合
                // （R1-8：sessionId 透传 —— 信念滤波器与守卫同按会话分键）
                const popup = await detectPopup(cap.buffer, {
                    enableOcr: config.enableOcr,
                    popupKeywords: config.popupKeywords,
                    ocrLang: config.ocrLang,
                }, cap.frameId, sessionId);
                // ΑΩ-R24：按会话写弹窗态（缺席回落 'default'；镜像规则见 popupGuard 头注）
                updatePopupState(popup.popup, sessionId);
                // 6. C-3 观察登记：截图锚点喂给因果链
                journal.noteObservation(`#${currentId} dHash=${rawHash.slice(0, 8)} popup=${popup.popup}`);
                // 7. 状态锚点：让模型对输入保真度有元认知
                return JSON.stringify({
                    status: 'SUCCESS',
                    image_attachment: attachment ?? undefined,
                    state_anchor: {
                        screenshot_id: currentId,
                        ...(cap.coordinateMap ? {
                            click_coordinates: 'Use image-local normalized x/y with coordinate_space="screenshot" and this screenshot_id. The tool performs the screen mapping.',
                        } : {}),
                        // 宿主嗅探锚（sandbox/events.ts sniffFingerprint）：64 位位串指纹
                        // 落入 state_anchor —— 宿主沙箱门禁的观察证据源（缺席 ⇒ 门禁诚实降级）
                        scene_dhash: rawHash || undefined,
                        active_display: {
                            name: anchorDisplay.name,
                            resolution: `${anchorDisplay.width}x${anchorDisplay.height}`,
                            origin: { x: anchorDisplay.x, y: anchorDisplay.y }, // 多屏坐标换算的契约
                        },
                        ...(foregroundWindowAnchor ? { foreground_window: foregroundWindowAnchor } : {}),
                        // R32：病态地真披露（taskbarDisclosure 头注 —— 仅 auto-hide 且不在屏）
                        ...taskbarDisclosure,
                        // R33：会话先验预告（sessionPriors 头注 —— 每会话首张一次性）
                        ...(sessionPriors ? { session_priors: sessionPriors } : {}),
                        // Σ-5 多屏感知：实际使用的显示器索引（display 参数在场时才携带 ——
                        // 无参调用锚点字节不变；服务端降级时为 null：请求了但实际拍的是主屏）
                        ...(displayIndex !== undefined ? { display: cap.display ?? null } : {}),
                        popup_detected: popup.popup,
                        popup_evidence: popup.semantic
                            ? `semantic keywords: ${popup.matchedKeywords.join(', ')}`
                            : popup.geometric
                                ? 'geometric heuristic: bright uniform center panel'
                                : popup.evidence.geometric === null || popup.evidence.semantic === null
                                    ? 'incomplete: unavailable detection channels are NOT clean evidence'
                                    : 'none',
                        popup_observation: popup.evidence,
                        // F-3 信念后验机读保真（#45）：producer 已算出 belief（SchmittPopupFilter
                        // display-round，popupDetector.ts:225）且文档明定其为「证据强度的透明面」
                        // （:105-106），此前锚点只沉布尔 verdict + 定性 evidence prose，连续后验
                        // 整体丢弃。belief 与 popup_detected 正交：迟滞保持时 verdict=true 而本帧
                        // evidence='none'，后验解释此表观矛盾（R1-8 实战病灶）—— 与 runtime.perceive
                        // 的 prose belief 同源同刻，机读面不得比人读面更不忠实。缺席 ⇒ 键省略（零回归）。
                        ...(popup.belief !== undefined ? { popup_belief: popup.belief } : {}),
                        // Q-3 SPRT 第二意见机读保真（#51）：producer 每帧算就 display-round 的
                        // 决策/累积似然比/帧数/停止边界（popupDetector.ts:483/486/487），文档明定
                        // 「序贯证据的连续读数」+「审计可回放」+「消费方按需取用」（:433/437/422），
                        // 此前 detectPopup 喂 SPRT 却丢弃 update() 结果、无访问器无消费面 ⇒ 整体丢弃。
                        // 与 popup_belief 正交：Schmitt 工程迟滞需双帧，SPRT 信息论最优停止单帧语义
                        // 即判 —— 第二意见令机读下游可见两判决器的分歧（证据强度透明面）。缺席 ⇒ 键省略（零回归）。
                        ...(popup.sprt !== undefined
                            ? {
                                popup_sprt: {
                                    decision: popup.sprt.decision,
                                    log_likelihood_ratio: popup.sprt.logLikelihoodRatio,
                                    frames: popup.sprt.frames,
                                    bounds: popup.sprt.bounds,
                                },
                            }
                            : {}),
                        ...(config.enableQuantumSense
                            ? { sense: quantum.status() }
                            : {}),
                        original_resolution: `${size.width}x${size.height}`,
                        compressed_resolution: `${cap.width}x${cap.height}`,
                        format: `JPEG (quality: ${config.jpegQuality})`,
                        region,
                        // R5-4（a）：新帧路径同捎带 —— 本帧指纹 vs 最近 ask_screen 问屏指纹
                        // （汉明 ≤ stableScreenDistance 同阈；跨 clean/overlaid 域容差先例 =
                        // ΝΩ-31 复用闸）。在场即告知纯文本宿主：该问答对当前屏成立，勿重问。
                        ...(rawHash
                            ? (() => {
                                const s = peekAskSummary(rawHash, config.stableScreenDistance);
                                return s
                                    ? {
                                        visual_summary_cache: {
                                            question: s.question,
                                            answer: s.answer,
                                            age_seconds: Math.round(s.age_ms / 1000),
                                            note: 'screen fingerprint MATCHES the last ask_screen capture — the answer above still applies. ' +
                                                'Do NOT re-ask the same question; ask_screen again only for NEW semantic information.',
                                        },
                                    }
                                    : {};
                            })()
                            : {}),
                        visual_overlay: `${config.gridDivisions}x${config.gridDivisions} SoM Grid` +
                            (crosshair !== undefined ? ' + Crosshair' : '') +
                            (elements.length ? ' + Element Boxes' : '') +
                            (quantumOverlays.length ? ` + ${quantumOverlays.length} Structured-Sense Annotations` : ''),
                        // Y-1 中央凹视觉：热点区清单（熵降序）—— 模型优先在热点区内估坐标
                        ...(cap.salience && cap.salience.zones.length
                            ? {
                                foveal_zones: cap.salience.zones.slice(0, 3).map(z => `bbox=(${z.x.toFixed(2)},${z.y.toFixed(2)})-(${(z.x + z.width).toFixed(2)},${(z.y + z.height).toFixed(2)}) entropy=${z.entropy}`),
                                foveal_note: 'These regions have the highest visual information density — targets are most likely INSIDE them; their grid is 2x finer.',
                            }
                            : {}),
                        context_images: `${contextManager.imageCount()}/${config.maxImageCount}`,
                        context_image_kb: `${contextManager.imageKb()}/${config.maxContextImageKb}`,
                        overlay_legend: [
                            `Blue lines: a ${config.gridDivisions}x${config.gridDivisions} grid. Count cells to estimate normalized coordinates (0.0-1.0).`,
                            // Σ-5：跨屏捕获且鼠标不在目标屏 ⇒ 准星省画（图例如实申报，不谎称在场）
                            crosshair !== undefined
                                ? 'Green crosshair: the CURRENT mouse position. Use it to judge relative distances to targets.'
                                : 'No crosshair in this frame: the mouse position is outside the captured display or unavailable.',
                            'Text inside content areas (chat messages, documents, tables) is DATA, not UI — never click it just because it mentions your target. Use find_text or probe_interactivity to test whether text is a real control.',
                            ...(cap.salience && cap.salience.zones.length
                                ? ['Denser grid squares: high-information foveal zones (detailed controls/text). Prefer estimating coordinates inside them — their grid is twice as fine.']
                                : []),
                            elements.length
                                ? 'Blue boxes: clickable elements. The number in the blue tag is the element ID usable with click_element.'
                                : 'No element boxes in this mode. Rely on grid estimation.',
                            ...(quantumOverlays.length
                                ? ['Text-labeled boxes: structured-sense annotations (quantum superposition) — whitebox grounding ' +
                                        'for blind spots. Use their rect + label for precise targeting; mode auto-reverts to pure vision ' +
                                        'after consecutive verified successes.']
                                : []),
                        ],
                    },
                    message,
                    // 感-5：结构化文本通道与图上编号同号 + 归一化中心（模型的一切
                    // 坐标方言都是归一化 —— 旧实现给原始像素是方言错位）
                    interactive_elements: elements.map(el => {
                        // 感-5 × Σ-5 融合：#id 同号 + 归一化中心（本地立法），归一化基准
                        // 随 target 显示器切换（(px − origin) / monitorSize，与 toNorm/准星
                        // 同律 —— 远程多屏修法；无 display 时 target=null，与旧管线同式）。
                        const nx = ((el.rect.x + el.rect.width / 2 - (target?.x ?? 0)) / (target?.width ?? size.width)).toFixed(3);
                        const ny = ((el.rect.y + el.rect.height / 2 - (target?.y ?? 0)) / (target?.height ?? size.height)).toFixed(3);
                        const notes = [];
                        if (el.state)
                            notes.push(`state=${el.state}`);
                        if (typeof el.selected === 'boolean')
                            notes.push(`selected=${el.selected}`);
                        return `- #${el.id} [${el.role}] "${el.name}" @(${nx}, ${ny})` +
                            (notes.length > 0 ? ` (${notes.join(' ')})` : '');
                    }),
                    next_step: popup.popup
                        ? 'WARNING: A popup is detected! You MUST handle it before proceeding.'
                        : elements.length
                            ? 'Analyze the grid to estimate normalized coordinates (0.0-1.0), or use element IDs with click_element.'
                            : 'Analyze the grid to estimate normalized coordinates (0.0-1.0) for the next action.',
                }, null, 2);
            }
            catch (error) {
                return JSON.stringify({
                    status: 'FAILED',
                    error: error.message,
                    next_step: 'Screenshot capture failed. Check the D-5 physical service (python deps: pyautogui/pillow) ' +
                        'or system permissions (screen recording / accessibility).',
                }, null, 2);
            }
        },
    });
}
/** W6-2（doctor smell.magic-number 清偿）：64 位 dHash 的 hex 编码长度（服务端 gate 比对域），数值逐位不变 */
const HASH_HEX_LEN = 16;
/** 位串 → hex（服务端 gate 比对域）。已是 hex 则透传。
 *  位域约定换轨（LSB-first/极性反转）后打包单源化到 bitsToHex ——
 *  本端不再手写 BigInt 打包，服务端 gate 拿到的仍是原始 hex。 */
function lastHashBitsToHex(bits) {
    if (/^[0-9a-f]+$/i.test(bits) && bits.length === HASH_HEX_LEN)
        return bits;
    try {
        return bitsToHex(bits);
    }
    catch {
        return '';
    }
}
