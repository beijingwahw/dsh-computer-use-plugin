import { extractQuotedSpans } from '../intentGrammar.js';
import { imageDigest } from '../perceptualHash.js';
import { locateScreenTarget, viewVerification } from '../vlm/pointGrounding.js';
import { bindControl } from './controlEvidence.js';
import { requiredControlRole, selectionCriterion } from './criteriaEval.js';
import { planButtonRegion, regionButton } from './iconRegion.js';
import { confirmNativeReturn } from './nativeReobserve.js';
import { nativeLanding, sameNativeLanding } from './nativeLanding.js';
import { classifyClickRisk } from './policyEngineUtil.js';
import { captureRuntime } from './runtime.surface.js';
import { normalizeUiaPerceptionPayload } from './uiaPerception.js';
import { observeFrame, sameLandings, visualScope } from './visualFreshness.js';
import { cropBufferForVlmWindow } from './vlmWindowScope.js';
const canonicalName = (s) => s.normalize('NFKC').trim().replace(/\s+/g, ' ');
// A quoted control name is a hard constraint. An empty value signals
// ambiguous or incomplete quoting. No quoted name leaves visual search open.
function requestedName(description) {
    const spans = extractQuotedSpans(description);
    const quotes = /["「」『』“”‘]|(?:^|[^\p{L}\p{N}])['’]/u;
    if (!spans.length)
        return quotes.test(description) ? '' : null;
    if (spans.length > 1)
        return '';
    const { content, range } = spans[0];
    if (quotes.test(description.slice(0, range.start) + ' ' + description.slice(range.end)))
        return '';
    return canonicalName(content);
}
// Apply the same precedence on both observations. During inference a
// duplicate or a better spelling may appear outside the sampled pixels.
function namedControl(tree, name) {
    if (!name)
        return null;
    const lower = name.toLowerCase();
    const folded = tree.elements.filter(el => el.source === 'uia' &&
        (el.role === 'button' || el.role === 'tab') && canonicalName(el.label).toLowerCase() === lower);
    const exact = folded.filter(el => canonicalName(el.label) === name);
    const matches = exact.length ? exact : folded;
    return matches.length === 1 ? matches[0] : null;
}
function sameBox(a, b) {
    return a.x0 === b.x0 && a.y0 === b.y0 && a.x1 === b.x1 && a.y1 === b.y1;
}
function uniqueControl(tree, x, y) {
    const win = tree.windowRect;
    if (tree.disabledControls?.some(({ bbox: b }) => b && b.x0 <= x && x < b.x1 && b.y0 <= y && y < b.y1))
        return null;
    const matches = tree.elements.filter(({ bbox: b }) => b && b.x0 <= x && x < b.x1 && b.y0 <= y && y < b.y1);
    if (!win || matches.length !== 1)
        return null;
    const el = matches[0], b = el.bbox;
    if (el.source !== 'uia' || (el.role !== 'button' && el.role !== 'tab') ||
        !el.label?.trim() || el.label.length > 40 || !Number.isFinite(el.confidence) || el.confidence < 0.8 ||
        b.x0 < win.x0 || b.y0 < win.y0 || b.x1 > win.x1 || b.y1 > win.y1)
        return null;
    return el;
}
/** Explicit native and icon criteria share a scoped observation. The native
 * path never calls a model, and model refusals never select the native path. */
export function createIconPolicy(deps, ref, endpoint, timeoutMs, options) {
    const { allowContextCheck, allowFocusCheck, actionabilityCheck, pixelCheck, requireIdentity, regionMode } = options;
    let latest = null;
    function observe(snapshot, tree) {
        latest = null;
        if (tree?.windowRect)
            latest = { snapshot, tree: structuredClone(tree) };
    }
    async function resolveNative(ctx, criterion, name) {
        const started = performance.now();
        const stop = (reason) => ({
            action: {
                kind: 'escalate', payload: { criterion, reason },
                rationale: '无法确认该具名控件在指定窗口中有唯一且稳定的可用落点',
                expectedEffect: '核对目标和窗口', utility: 0, riskTier: 'benign',
            },
            uncertain: true, degraded: true,
        });
        try {
            const seen = latest, before = ref.current;
            const { snapshot, budgetRemaining: budget } = ctx;
            if (!seen || !before || !deps.uiaElements || !seen.tree.windowRect ||
                seen.snapshot !== snapshot || snapshot.popups.length)
                return stop('native-no-window');
            if (budget && (budget.steps < 1 || budget.ms < 500))
                return stop('native-budget');
            if (ctx.history.some(h => (h.action.kind === 'click' || h.action.kind === 'inspect') &&
                h.action.payload?.criterion === criterion)) {
                return stop('native-repeat');
            }
            const surface = deps.surfaceDirector?.current() ?? null;
            const { width, height } = snapshot;
            const current = () => ref.current === before && latest === seen && deps.lastSnapshotRef?.current === snapshot &&
                (deps.surfaceDirector?.current() ?? null) === surface && visualScope(deps, surface) === before.scope;
            if ((surface !== null && surface !== 'host:0') || !current() ||
                before.grid?.width !== width || before.grid.height !== height)
                return stop('native-stale');
            const required = requiredControlRole(criterion);
            const candidate = nativeLanding(seen.tree, name, width, height, required);
            if (!candidate)
                return stop('native-ambiguous');
            const { control, x, y, win, radius } = candidate;
            const desired = selectionCriterion(criterion);
            if ((required && required !== control.role) || (!desired && control.role === 'radio'))
                return stop('native-role');
            if (desired && (control.role !== desired.role || typeof control.checked !== 'boolean' || desired.name !== name)) {
                return stop('native-state-unknown');
            }
            const observeOnly = !!desired && control.checked === desired.checked;
            const { bbox, role, label } = control;
            const fresh = normalizeUiaPerceptionPayload(await deps.uiaElements({ width, height }));
            const refreshed = nativeLanding(fresh, name, width, height, required);
            if (!current() || (desired && refreshed?.control.checked !== control.checked) || !sameNativeLanding(refreshed, win, bbox, role, { x, y }, radius))
                return stop('native-changed');
            const after = await observeFrame(await captureRuntime(deps, surface), before.scope, before, deps.nativeWatchPoints);
            if (!current())
                return stop('native-stale');
            const point = { nx: x / width, ny: y / height };
            const drift = !sameLandings(before, after, [point]);
            if (drift && (!desired || observeOnly || classifyClickRisk(label) !== 'benign' ||
                !await confirmNativeReturn(deps, before, after, seen.tree, fresh, { ...point, label, role: desired.role }, surface, current, started, budget?.ms ?? 0))) {
                return stop('native-stale');
            }
            if (!bindControl(snapshot, criterion, control, refreshed?.control, deps.activeTargetWindowId?.() ?? deps.targetWindowId, { x, y }, requireIdentity, current, tree => nativeLanding(tree, name, width, height, required)?.control.controlToken === control.controlToken)) {
                return stop('native-identity');
            }
            const risk = classifyClickRisk(label);
            return {
                action: {
                    kind: observeOnly ? 'inspect' : 'click', target: { label, bbox: { ...bbox }, center: { x, y } },
                    payload: { criterion, grounding: 'native-control', nativeRole: role, nativeWindow: { ...win }, radius,
                        ...(control.controlToken ? { controlBound: true } : {}),
                        ...(drift ? { restoredFrames: 2 } : {}) },
                    riskTier: observeOnly ? 'benign' : role === 'link' && risk === 'benign' ? 'sensitive' : risk,
                    utility: Math.min(0.8, control.confidence),
                    rationale: drift ? '所有落点中心未变，原始画面连续两次恢复，控件树和命中身份一致'
                        : '两次 UIA 观察确认同名控件唯一，落点周围与其他控件无重叠',
                    expectedEffect: desired ? (observeOnly ? '仅读取选项状态，不点击' : '操作一次，再核对选项状态')
                        : '点击前再次核对控件、窗口和命中信息',
                },
                uncertain: false, degraded: false,
            };
        }
        catch {
            return stop('native-unavailable');
        }
    }
    async function resolveIcon(ctx, criterion, target) {
        const stop = (reason) => ({
            action: {
                kind: 'escalate', payload: { criterion, reason },
                rationale: '无法将图标唯一绑定到当前窗口中的可用控件', expectedEffect: '重新感知或核对目标',
                utility: 0, riskTier: 'benign',
            },
            uncertain: true, degraded: true,
        });
        try {
            const seen = latest, before = ref.current;
            const { snapshot, budgetRemaining: budget } = ctx;
            if (!target || target.length > 256 || !seen || !before || !deps.uiaElements ||
                !seen.tree.windowRect || snapshot !== seen.snapshot || snapshot.popups.length)
                return stop('icon-no-window');
            if (budget && (budget.steps < 1 || budget.ms < 1000))
                return stop('icon-budget');
            if (ctx.history.some(h => h.action.kind === 'click' && h.action.payload?.criterion === criterion &&
                h.outcome !== 'progress'))
                return stop('icon-no-progress');
            const surface = deps.surfaceDirector?.current() ?? null;
            const current = () => ref.current === before && latest === seen && deps.lastSnapshotRef?.current === snapshot &&
                (deps.surfaceDirector?.current() ?? null) === surface && visualScope(deps, surface) === before.scope;
            if ((surface !== null && surface !== 'host:0') || !current())
                return stop('icon-stale');
            const name = requestedName(target);
            const named = name === null ? null : namedControl(seen.tree, name);
            if (name !== null && !named)
                return stop('icon-label-mismatch');
            const { width, height } = snapshot;
            const literal = regionMode === 'off' ? null : regionButton(target);
            const region = literal && regionMode === 'enabled' && literal === name && deps.probe?.hitTestPoint
                ? planButtonRegion(seen.tree, literal, width, height) : null;
            if (literal !== null && (!region || region.control !== named))
                return stop('icon-region-unavailable');
            const frame = await captureRuntime(deps, surface);
            if (!current() || imageDigest(frame) !== before.digest || !before.grid ||
                before.grid.width !== width || before.grid.height !== height)
                return stop('icon-stale');
            const crop = await cropBufferForVlmWindow(frame, seen.tree.windowRect, width, height);
            if (!crop || !current())
                return stop('icon-stale');
            const found = await locateScreenTarget(crop.buffer, {
                // Only an independently identified native name can justify an extra
                // view. The final hit, refreshed tree, pixel and queue checks still apply.
                endpoint, target, actionabilityCheck, pixelCheck,
                buttonRegion: region?.visual(crop.offsetX, crop.offsetY),
                verify: named && canonicalName(named.label) === name ? viewVerification(allowContextCheck, allowFocusCheck) : true,
                timeoutMs: budget ? Math.min(timeoutMs, Math.floor(budget.ms - 500)) : timeoutMs,
            });
            if (!found.ok)
                return stop('icon-' + found.reason);
            if (!current())
                return stop('icon-stale');
            const x = found.point.x + crop.offsetX, y = found.point.y + crop.offsetY;
            const control = region?.control ?? uniqueControl(seen.tree, x, y);
            if (!control)
                return stop('icon-ambiguous');
            if (named && control !== named)
                return stop('icon-label-mismatch');
            const { bbox, label, role } = control;
            const center = region?.center ?? { x: (bbox.x0 + bbox.x1) / 2, y: (bbox.y0 + bbox.y1) / 2 };
            if (center.x < 0 || center.y < 0 || center.x >= width || center.y >= height ||
                uniqueControl(seen.tree, center.x, center.y) !== control)
                return stop('icon-ambiguous');
            const fresh = normalizeUiaPerceptionPayload(await deps.uiaElements({ width, height }));
            const match = fresh && (region ? uniqueControl(fresh, center.x, center.y) : uniqueControl(fresh, x, y));
            if (!fresh?.windowRect || !sameBox(seen.tree.windowRect, fresh.windowRect) || !match ||
                (name !== null && namedControl(fresh, name) !== match) ||
                !sameBox(match.bbox, bbox) || match.label !== label || match.role !== role ||
                uniqueControl(fresh, center.x, center.y) !== match || !current() ||
                (region && !region.accepts(fresh)))
                return stop('icon-control-changed');
            if (region && !await region.probe(deps, current))
                return stop('icon-region-hit');
            const after = await observeFrame(await captureRuntime(deps, surface), before.scope, before);
            const watched = region?.points ?? [{ x, y }, center];
            if (!current() || !sameLandings(before, after, watched.map(p => ({
                nx: p.x / width, ny: p.y / height,
            }))))
                return stop('icon-stale');
            if (!bindControl(snapshot, criterion, control, match, deps.activeTargetWindowId?.() ?? deps.targetWindowId, center, !!region || requireIdentity, current, tree => {
                if (region)
                    return region.accepts(tree);
                const live = uniqueControl(tree, x, y);
                return !!tree.windowRect && sameBox(tree.windowRect, fresh.windowRect) && !!live &&
                    (name === null || namedControl(tree, name) === live) && live.role === role && live.label === label &&
                    sameBox(live.bbox, bbox) && live.controlToken === control.controlToken &&
                    uniqueControl(tree, center.x, center.y) === live;
            }))
                return stop('icon-identity');
            return {
                action: {
                    kind: 'click', target: { label, bbox: { ...bbox }, center },
                    payload: {
                        criterion, grounding: 'two-views-uia', nativeRole: role,
                        ...(control.controlToken ? { controlBound: true } : {}),
                        ...(region ? { buttonRegion: found.landingReviewed ? 'marked-interior' : 'free-interior' } : {}),
                        ...(found.pixelChecked ? { pixelChecked: true } : {}),
                        ...(found.actionabilityChecked ? { actionabilityChecked: true } : {}),
                        ...(found.evidence.endsWith('-agreement') ? { verification: found.evidence } : {}),
                    },
                    riskTier: classifyClickRisk(target + ' ' + label), utility: Math.min(0.8, control.confidence),
                    rationale: region
                        ? '两次定位均在指定按钮范围内，已核对原生实例和可用落点周围的命中'
                        : found.evidence.endsWith('-agreement')
                            ? '局部裁图有分歧。保留完整上下文的复核视图与具名原生控件一致'
                            : '两次视觉定位命中同一窗口里经复查的唯一 UIA 控件',
                    expectedEffect: '激活该控件，交由执行层核实界面变化',
                },
                uncertain: false, degraded: false,
            };
        }
        catch {
            return stop('icon-unavailable');
        }
    }
    return { observe, resolveIcon, resolveNative };
}
