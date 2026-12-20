import { irreversibleClickText } from './autonomyConstitution.js';
import { parseNumeric, generationLimit } from './browserNumeric.js';
import { parseSuggestion } from './browserSuggestion.js';
import { hasSuggestion, suggestionBinding } from './browserSuggestionDriver.js';
import { hasNumeric, numericBinding } from './browserNumericDriver.js';
import { parseTree } from './browserTree.js';
import { hasTree, treeBinding } from './browserTreeDriver.js';
import { parseScroll } from './browserScroll.js';
import { scrollBinding, hasScroll } from './browserScrollDriver.js';
import { parseMenu, menuSteps } from './browserMenu.js';
import { hasMenu, menuBinding } from './browserMenuDriver.js';
import { parsePanelAction } from './browserPanelAction.js';
import { parseDialog } from './browserDialog.js';
import { gestureSubmitEvidence } from './browserMouse.js';
import { parsePlacement } from './browserPlacement.js';
import { placementBinding, hasPlacement } from './browserPlacementDriver.js';
import { parseReorder } from './browserReorder.js';
import { hasHighlight, highlightBinding } from './browserHighlightDriver.js';
import { parseSpanGoal } from './textSpan.js';
import { hasReorder, reorderBinding } from './browserReorderDriver.js';
import { parseCalendar } from './browserCalendar.js';
import { hasCalendar, calendarBinding } from './browserCalendarDriver.js';
import { parseRange } from './browserRange.js';
import { hasRange, rangeBinding } from './browserRangeDriver.js';
import { parseFigure, figureLabel } from './browserFigure.js';
import { figureBinding, hasFigure } from './browserFigureDriver.js';
import { matchesEdit } from './browserEditPlan.js';
import { BrowserEditRun } from './browserEditRun.js';
import { parseForm, validForm } from './browserForm.js';
import { parsePages } from './browserPages.js';
import { parseSpatial } from './browserSpatial.js';
import { acceptCalibratedPoint, isSpatialAction, spatialBinding } from './browserSpatialDriver.js';
import { panelStep, dialogContext, soleTarget, pageBinding, boundTransfer, formScopeMatches, isTransferAction } from './browserTarget.js';
import { parseTransfer } from './browserTransfer.js';
import { parseFocus, validFocus } from './browserFocus.js';
import { isField } from './browserFields.js';
import { parseBrowserText, browserTextMarker, validBrowserText } from './browserText.js';
import { parseButtonSequence, validSequence } from './browserSequence.js';
import { parseBrowserChoices } from './browserChoices.js';
import { classifyClickRisk } from './policyEngineUtil.js';
const savedSuffix = /(?:,? then verify (saved|committed) fields|[，,]然后核对(已保存字段|提交凭据))[.。]?$/iu;
/** Each quoted name stays literal. Extra verbs, criteria, or free-form
 * navigation instructions cannot become a search or an extra dispatch. */
export function parseBrowserGoal(goal, dateOrder, searchTemplate, implicitSubmit = false, placementSubmit = false, suggestionSubmit = false) {
    if (typeof goal !== 'string' || goal.length > 640 || /[\p{Cc}\p{Cf}]/u.test(goal))
        return null;
    const saved = savedSuffix.exec(goal);
    // A persistence requirement cannot fall through to another goal grammar.
    if (!saved) {
        if (/^(?:(?:please )?click (?:the|the only) button\.?|点击(?:唯一的)?按钮。?)$/iu.test(goal))
            return { role: 'button', label: 'Sole button', sole: true };
        const suggestion = parseSuggestion(goal, suggestionSubmit);
        if (suggestion)
            return suggestion;
        const numeric = parseNumeric(goal);
        if (numeric)
            return numeric;
        const tree = parseTree(goal);
        if (tree)
            return tree;
        const region = parseScroll(goal);
        if (region)
            return region;
        const menu = parseMenu(goal);
        if (menu)
            return menu;
        const panel = parsePanelAction(goal);
        if (panel)
            return panel;
        const dialog = parseDialog(goal);
        if (dialog)
            return dialog;
        const placement = parsePlacement(goal, placementSubmit);
        if (placement)
            return placement;
        const ordered = parseReorder(goal, implicitSubmit);
        if (ordered)
            return ordered;
        const date = parseCalendar(goal, dateOrder);
        if (date)
            return date;
        const range = parseRange(goal);
        if (range)
            return range;
        const visual = parseFigure(goal);
        if (visual)
            return visual;
        const spatial = parseSpatial(goal);
        if (spatial)
            return spatial;
        const pages = parsePages(goal);
        if (pages)
            return pages;
        const focus = parseFocus(goal);
        if (focus)
            return focus;
    }
    const request = {};
    if (saved) {
        request.verifySaved = saved[1]?.toLowerCase() === 'committed' || saved[2] === '提交凭据' ? 'commit' : true;
        goal = goal.slice(0, saved.index);
    }
    const suffix = /(?:,? then verify (?:the )?status |[，,]然后确认状态)(?:"([^"]+)"|「([^」]+)」|“([^”]+)”)[.。]?$/iu.exec(goal);
    const text = (m) => m[1] ?? m[2] ?? m[3];
    const valid = (s) => s.length <= 128 && s.replace(/\s+/gu, ' ').trim() === s && !/["「」“”]/u.test(s);
    if (suffix) {
        if (!valid(text(suffix)))
            return null;
        request.expectedStatus = text(suffix);
        goal = goal.slice(0, suffix.index);
    }
    if (saved) {
        const fields = parseBrowserText(goal, dateOrder);
        return fields ? { ...request, ...fields, role: 'button' } : null;
    }
    const transfer = parseTransfer(goal);
    if (transfer)
        return { ...request, ...transfer };
    const fill = parseBrowserText(goal, dateOrder);
    if (fill)
        return { ...request, ...fill, role: 'button' };
    const compound = parseForm(goal, searchTemplate);
    if (compound)
        return compound.formPlan.finish === 'review' && suffix ? null : { ...request, ...compound };
    // A bare single token has the same lexical boundary as in a sequence.
    // No free-form tail, role inference or fallback to the first button.
    const named = /^(?:please )?click (?:the )?button ([\p{L}\p{N}][\p{L}\p{N}_-]{0,79})\.?$/iu.exec(goal);
    if (named && classifyClickRisk(named[1]) === 'benign' && !/^(?:here|below|above|it|only|again|twice)$/iu.test(named[1]))
        return { ...request, label: named[1], role: 'button' };
    const sequence = parseButtonSequence(goal);
    if (sequence)
        return { ...request, sequence, label: sequence[sequence.length - 1].label, role: 'button' };
    const prefix = /^(?:(Switch between (?:the )?tabs|Expand (?:the )?sections(?: below)?),? to find and |(请?切换标签页|请?展开折叠区)[，,]找到并)/iu.exec(goal);
    const en = /^In (?:the )?(tab|section) "([^"]+)", /iu.exec(goal);
    const zh = /^请?在「([^」]+)」(标签页|折叠区)中/iu.exec(goal);
    if (prefix) {
        request.route = { kind: /^(?:switch|请?切换)/iu.test(prefix[0]) ? 'tabs' : 'sections' };
        goal = goal.slice(prefix[0].length);
    }
    else if (en || zh) {
        const within = en?.[2] ?? zh[1];
        if (!valid(within))
            return null;
        request.route = { kind: /^(?:tab|标签页)$/iu.test(en?.[1] ?? zh[2]) ? 'tabs' : 'sections', within };
        goal = goal.slice((en ?? zh)[0].length);
    }
    if (!prefix) {
        const form = parseBrowserChoices(goal);
        if (form)
            return { ...request, ...form, role: 'button' };
        if (!suffix && !request.route) {
            const highlight = parseSpanGoal(goal);
            if (highlight)
                return highlight;
        }
    }
    const m = /^(?:(?:please\s+)?click\s+(?:on\s+)?(?:the\s+)?|请?\s*(?:点击|单击)\s*)(?:(button|link)\s+|(按钮|链接)\s*)?(?:"([^"]+)"|「([^」]+)」|“([^”]+)”)(?:\s+(button|link)|\s*(按钮|链接))?[.。]?$/iu.exec(goal);
    if (!m || !!(m[1] || m[2]) === !!(m[6] || m[7]))
        return null;
    const label = m[3] ?? m[4] ?? m[5];
    if (!label || !valid(label))
        return null;
    const type = (m[1] ?? m[2] ?? m[6] ?? m[7]).toLowerCase();
    return { ...request, label, role: type === 'link' || type === '链接' ? 'link' : 'button' };
}
export const isBrowserCriterion = (raw) => typeof raw === 'string' && /^(?:click|focus|review|place|reorder|highlight|scroll)\s+web\b/i.test(raw.trim());
// The default browser OCR reader always returns an empty list. Omit its
// intermediate screenshot only once per fully verified, newly bound prefix.
// Keep the final capture, uncertain outcomes and every explicit host review.
export function browserCriteriaRecheck(session, current, capture) {
    let reviewed = 0;
    return async () => {
        const step = session.step;
        if (step > reviewed && isBrowserCriterion(session.criterion) && session.matches(current()) &&
            !session.proves(session.criterion) && session.canOffer() &&
            (session.verifiedChoiceCount(step - 1) === step || session.verifiedSequenceCount(step - 1) === step)) {
            reviewed = step;
            return null;
        }
        return capture();
    };
}
export function createBrowserGoal(goal, query, prepared, deadline, state, maxSteps = Infinity, searchTemplate, dateOrder, implicitSubmit = false, placementSubmit = false, suggestionSubmit = false) {
    if (query.text || query.choices || query.transfer || query.formPlan)
        query = structuredClone(query);
    const first = prepared;
    const { role, route, expectedStatus, choices } = query;
    const layout = prepared.layout, record = prepared.record;
    const labels = record?.labels ?? layout?.labels;
    const label = layout?.button ?? query.label;
    const placement = query.placement && structuredClone(query.placement);
    const placeStep = () => placementBinding(prepared, placement, label);
    const initialPlacement = placeStep();
    const requestedPlacement = parsePlacement(goal, placementSubmit);
    const issuedPlacement = !!initialPlacement && !!requestedPlacement && requestedPlacement.label === label &&
        placementBinding(prepared, requestedPlacement.placement, label) === initialPlacement;
    const reorder = query.reorder && structuredClone(query.reorder);
    const orderStep = () => reorderBinding(prepared, reorder, label);
    const initialOrder = orderStep();
    const requestedOrder = reorder && parseReorder(goal, implicitSubmit);
    const issuedOrder = !!initialOrder && !!requestedOrder && requestedOrder.label === label &&
        reorderBinding(prepared, requestedOrder.reorder, label) === initialOrder;
    const highlight = query.highlight && structuredClone(query.highlight);
    const textStep = () => highlightBinding(prepared, highlight, label);
    const initialText = textStep();
    const requestedText = highlight && parseBrowserGoal(goal, dateOrder, searchTemplate, implicitSubmit);
    const issuedText = !!initialText && !!requestedText?.highlight && requestedText.label === label &&
        highlightBinding(prepared, requestedText.highlight, label) === initialText;
    const dragStep = () => textStep() ?? orderStep() ?? placeStep();
    const orderEntries = [];
    const suggestion = query.suggestion && structuredClone(query.suggestion);
    const requestedSuggestion = parseSuggestion(goal, suggestionSubmit);
    const suggestionStep = () => suggestionBinding(prepared, suggestion, label);
    const firstSuggestion = suggestionStep();
    const authorizedSuggestion = !!firstSuggestion && !!requestedSuggestion && requestedSuggestion.label === label &&
        suggestionBinding(prepared, requestedSuggestion.suggestion, label) === firstSuggestion;
    const numeric = query.numeric && structuredClone(query.numeric);
    const requestedNumeric = parseNumeric(goal);
    const numberStep = () => numericBinding(prepared, numeric, label);
    const firstNumber = numberStep();
    const authorizedNumeric = !!firstNumber && !!requestedNumeric && requestedNumeric.label === label &&
        numericBinding(prepared, requestedNumeric.numeric, label) === firstNumber;
    // Both loops use a one-shot offer, a verified input and a read-only continuation.
    const feedbackStep = () => suggestion ? suggestionStep() : numberStep();
    const feedbackLog = [];
    let feedbackStop;
    const tree = query.tree && structuredClone(query.tree);
    const requestedTree = parseTree(goal);
    const treeStep = () => treeBinding(prepared, tree, label);
    const firstTree = treeStep();
    const authorizedTree = !!firstTree && !!requestedTree && requestedTree.label === label &&
        treeBinding(prepared, requestedTree.tree, label) === firstTree;
    const branches = [];
    const region = query.regionScroll && structuredClone(query.regionScroll);
    const issuedScroll = parseScroll(goal);
    const regionStep = () => scrollBinding(prepared, region, label);
    const firstRegion = regionStep();
    const authorizedScroll = !!firstRegion && !!issuedScroll && issuedScroll.label === label &&
        scrollBinding(prepared, issuedScroll.regionScroll, label) === firstRegion;
    const wheels = [];
    const menu = query.menu && structuredClone(query.menu);
    const originalMenu = menu && parseMenu(goal);
    const menuStep = () => menuBinding(prepared, menu);
    const firstMenu = menuStep();
    const authorizedMenu = !!firstMenu && !!originalMenu && originalMenu.label === label &&
        menuBinding(prepared, originalMenu.menu) === firstMenu;
    const menuEntries = [];
    const calendar = query.calendar && structuredClone(query.calendar);
    const origin = calendarBinding(prepared, calendar, label);
    const requestedDate = calendar && parseCalendar(goal, dateOrder);
    const issuedDate = !!origin && !!requestedDate && requestedDate.label === label &&
        calendarBinding(prepared, requestedDate.calendar, label) === origin;
    const dateStep = () => calendarBinding(prepared, calendar, label);
    const dateEntries = [];
    const range = query.range && structuredClone(query.range);
    const binding = rangeBinding(prepared, range, label);
    const issuedRange = range && parseRange(goal);
    const authorizedRange = !!binding && !!issuedRange && issuedRange.label === label &&
        rangeBinding(prepared, issuedRange.range, label) === binding;
    const figure = query.figure && structuredClone(query.figure);
    const selection = figureBinding(prepared, figure);
    const visualStep = () => figureBinding(prepared, figure);
    const serial = selection?.finding.order;
    const card = selection?.finding.cards;
    const mark = selection?.finding.mark;
    const visualEvents = [];
    const originalFigure = parseFigure(goal)?.figure;
    const authorizedFigure = !!figure && !!figureBinding(prepared, originalFigure);
    const dialog = query.dialog && structuredClone(query.dialog);
    const panel = query.panel && structuredClone(query.panel);
    const requestedPanel = parsePanelAction(goal);
    const panelSteps = panel?.button ? 2 : 1;
    const requestedDialog = parseDialog(goal);
    const dialogRisk = dialogContext(prepared, dialog, label);
    const sole = query.sole === true;
    const focus = query.focus && structuredClone(query.focus);
    const sequence = query.sequence && structuredClone(query.sequence);
    const transfer = query.transfer && structuredClone(query.transfer);
    const formPlan = query.formPlan && structuredClone(query.formPlan);
    const review = formPlan?.finish === 'review';
    const counts = query.text?.fields.flatMap(f => f.kind === 'multiselect' ? [f.values.length] : []) ?? [];
    const hasEdits = !!(query.text || choices || formPlan || transfer);
    const requireSaved = !!query.verifySaved || savedSuffix.test(goal);
    const fromGoal = hasEdits ? parseBrowserGoal(goal, dateOrder, searchTemplate) : null;
    const bound = boundTransfer(prepared, query);
    const instruction = transfer && parseBrowserGoal(goal);
    const authorized = !!transfer && !query.text && !!instruction?.transfer &&
        !!bound && boundTransfer(prepared, instruction) === bound;
    const text = bound?.text ?? (query.text && structuredClone(query.text));
    const typed = text?.fields.some(f => f.kind && f.kind !== 'textbox');
    const spatial = query.spatial && structuredClone(query.spatial);
    const issued = parseSpatial(goal);
    const spatialAction = prepared;
    const gesture = () => spatialBinding(prepared, spatial, label);
    const placing = () => !!spatial && gesture()?.stage !== 'submit';
    const spatialAuthorized = issued && issued.label === label && !!spatialBinding(prepared, issued.spatial, label);
    const pages = query.pages && structuredClone(query.pages);
    const paged = pages && parsePages(goal);
    const pageAuthorized = !!paged && paged.role === role && paged.label === query.label &&
        !!pageBinding(prepared, paged.pages) && !!pageBinding(prepared, pages);
    const pageEntries = [];
    const sessionGoal = suggestion || numeric || tree || region || menu || text || transfer || formPlan || highlight || reorder || placement || calendar || range || pages ? browserTextMarker : goal;
    const criterion = suggestion ? 'CLICK WEB SUGGESTION' : numeric ? 'CLICK WEB NUMERIC FEEDBACK' : tree ? 'CLICK WEB TREE ITEM' : region ? (region.submit ? 'CLICK WEB SCROLL SUBMIT' : 'SCROLL WEB REGION') : menu ? 'CLICK WEB MENU ITEM' : panel ? 'CLICK WEB PANEL ' + panel.kind.toUpperCase() + (panel.button ? ' AND BUTTON' : '') : dialog ? 'CLICK WEB DIALOG BUTTON: "' + label + '"' + (dialog.close ? ' VERIFY CLOSED' : '') : highlight ? 'HIGHLIGHT WEB TEXT' : placement ? 'PLACE WEB OBJECTS' : reorder ? 'REORDER WEB LIST' : review ? 'REVIEW WEB FORM' : focus ? 'FOCUS WEB ' + focus.mode.toUpperCase() + ': "' + label + '"' : 'CLICK WEB ' + role.toUpperCase() + ': "' + label + '"' +
        (expectedStatus ? ' VERIFY STATUS "' + expectedStatus + '"' : '');
    const tier = classifyClickRisk(label) === 'destructive' ||
        !!dialogRisk && (classifyClickRisk(dialogRisk) === 'destructive' || irreversibleClickText(dialogRisk)) ||
        sequence?.some(s => classifyClickRisk(s.label) === 'destructive') ||
        choices?.fields.some(f => classifyClickRisk(f.label) === 'destructive') ? 'destructive' : 'sensitive';
    let offered = false, consumed = false, complete = false, statusVerified = false;
    // Only a successful check of this offer authorizes its one dispatch.
    let approved;
    // A perceptual change invalidates an offer before activation. Reserve
    // one new observation per form step, never a second dispatch.
    let refreshedStep = -1, refreshedCount = 0;
    const observation = () => refreshedStep === step ? refreshedCount : undefined;
    let receipt = 'not_sent';
    const native = prepared.inputMode === 'native';
    const buttons = [];
    const panelEvents = [];
    const switches = [];
    let stopped;
    let step = 0, width = 0, height = 0;
    const views = prepared.views?.plan;
    const run = hasEdits ? new BrowserEditRun(prepared.proof.form, review, views) : undefined;
    const currentEdit = () => run?.current(step);
    const scrolling = () => currentEdit()?.kind === 'scroll';
    const editPlan = () => {
        const b = run?.binding;
        return b && Object.freeze({ changes: b.plan.writes, steps: b.steps, required: b.required });
    };
    const field = () => currentEdit()?.slot;
    const matches = (spec) => spec?.goal === sessionGoal && spec.successCriteria.length === 1 && spec.successCriteria[0] === criterion;
    const slot = () => formPlan?.fields[field() ?? -1];
    const inspecting = () => review && !scrolling() && field() === undefined;
    const typing = () => prepared.pageStep?.stage === 'type' || !!text && field() !== undefined || slot()?.kind === 'textbox';
    const rangeEntries = [];
    const change = () => binding?.plan.changes[step];
    const validRangePayload = (p) => {
        const m = change();
        return !!range && (m?.key ? Array.isArray(p.keys) && p.keys.length === 1 && p.keys[0] === m.key && p.presses === m.count :
            p.keys === undefined && p.presses === undefined);
    };
    const operation = () => feedbackStep()?.round.stage === 'write' ? 'type' : region && prepared.proof.kind === 'scroll' ? 'scroll' : menuStep()?.stage === 'hover' ? 'hover' : dragStep()?.end ? 'drag' : range && change()?.key ? 'hotkey' : spatial && step === 0 ? gesture()?.kind ?? 'click' : scrolling() ? 'scroll' : inspecting() ? 'inspect' : focus ? 'focus' : typing() ? 'type' : 'click';
    const currentLabel = () => suggestion ? 'Suggestion step ' + (step + 1) : numeric ? 'Numeric step ' + (step + 1) : tree ? 'Tree step ' + (step + 1) : region ? (regionStep()?.wheel ? 'Scroll region ' + (step + 1) : label) : menu ? 'Menu step ' + (step + 1) : panel && step === 0 ? panel.name ?? 'Expand section' : highlight ? (step ? label : 'Select text') : placement ? (placeStep()?.end ? 'Place object ' + (step + 1) : label) : reorder ? (orderStep()?.end ? 'Move item ' + (step + 1) : label) : calendar ? 'Calendar ' + (step + 1) + ' ' + dateStep()?.stage : range && change() ? 'Adjust ' + prepared.proof.kind + ' ' + (change().slot + 1) : placing() ? (step ? 'Adjust diagram ' : 'Diagram ') + spatial.op : pages ? 'Page step ' + (step + 1) + ' ' + prepared.pageStep?.stage : scrolling() ? (views.steps[step].to > views.steps[step].y ? 'Scroll page down' : 'Scroll page up') : slot() ? slot().kind + ' field ' + (field() + 1) : typing() && transfer ? 'Textbox ' + (field() + 1) : typing() ? text.fields[field()].label || (text.fields[field()].kind ?? 'Text') + ' field' : sequence?.[step]?.label ?? choices?.fields[field() ?? -1]?.label ?? prepared.proof.navigation?.name ?? label;
    const validBoundAction = (action) => {
        if (hasEdits || region || tree || numeric || suggestion) {
            const { x, y, w, h, point } = prepared.proof, box = action.target?.bbox, c = action.target?.center;
            const p = action.payload;
            return !!box && !!c && !!p && width > 0 && height > 0 && box.x0 === x * width && box.y0 === y * height &&
                box.x1 === (x + w) * width && box.y1 === (y + h) * height &&
                c.x === (point ? point.x / point.width * width : (x + w / 2) * width) &&
                c.y === (point ? point.y / point.height * height : (y + h / 2) * height) &&
                p.evidence === prepared.proof.kind && p.browserObservation === observation() &&
                Object.keys(p).every(k => ['grounding', 'evidence', 'browserStep', 'criterion'].includes(k) ||
                    k === 'browserObservation' && observation() !== undefined);
        }
        if (placement) {
            const live = placeStep(), p = prepared.proof.point, box = action.target?.bbox, c = action.target?.center;
            const end = action.payload?.end;
            const { x, y, w, h } = prepared.proof;
            return !!live && !!p && !!c && !!box && width > 0 && height > 0 && c.x === p.x / p.width * width && c.y === p.y / p.height * height &&
                box.x0 === x * width && box.y0 === y * height && box.x1 === (x + w) * width && box.y1 === (y + h) * height &&
                action.payload?.evidence === prepared.proof.kind && action.payload.browserObservation === observation() &&
                Object.keys(action.payload).every(k => ['grounding', 'evidence', 'browserStep', 'criterion', 'end', 'browserObservation'].includes(k)) &&
                (live.end ? !!end && Object.keys(end).length === 2 && end.x === live.end.x / p.width * width && end.y === live.end.y / p.height * height : end === undefined);
        }
        if (!native || !sequence && !dialog && !panel && !menu && !figure && !gesture()?.refinement)
            return true;
        const { point: p, x, y, w, h } = prepared.proof, box = action.target?.bbox;
        const center = action.target?.center;
        return !!p && !!box && !!center && width > 0 && height > 0 &&
            center.x === p.x / p.width * width && center.y === p.y / p.height * height &&
            box.x0 === x * width && box.x1 === (x + w) * width && box.y0 === y * height && box.y1 === (y + h) * height &&
            action.payload?.evidence === (panel || menu || figure || spatial ? prepared.proof.kind : 'button') && action.payload.text === undefined &&
            action.payload.end === undefined && action.payload.keys === undefined &&
            (!dialog && !panel && !menu && !figure && !spatial ||
                (!mark || action.payload.browserObservation === observation()) &&
                    Object.keys(action.payload).every(k => ['grounding', 'evidence', 'browserStep', 'criterion'].includes(k) ||
                        !!mark && k === 'browserObservation' && observation() !== undefined));
    };
    const allowed = () => {
        if (requireSaved && (!query.verifySaved || !text || !state?.bindsSavedFields(goal, text.fields, query.verifySaved === 'commit')))
            return false;
        const { navigation, form, kind } = prepared.proof;
        if (suggestion || requestedSuggestion || hasSuggestion(prepared)) {
            const live = suggestionStep(), stage = live?.round.stage, plan = state?.report();
            return !!suggestion && authorizedSuggestion && !!live && live.chain === firstSuggestion?.chain && live.touch === firstSuggestion.touch && live.index === step &&
                step + live.minimum <= maxSteps && !!prepared.proof.point && !form && !navigation && role === 'button' &&
                (plan?.step_count === undefined || plan.current_step === step && plan.step_count === step + live.minimum) &&
                kind === (stage === 'write' ? 'textbox' : stage === 'choose' ? 'option' : 'button') &&
                prepared.inputMode === (stage === 'write' ? 'dom' : 'native') &&
                Object.keys(query).every(k => ['role', 'label', 'suggestion', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (numeric || requestedNumeric || hasNumeric(prepared)) {
            const live = numberStep(), write = live?.round.stage === 'write';
            const plan = state?.report();
            if (plan?.step_count !== undefined && (numeric?.kind !== 'sample' || plan.step_count > maxSteps ||
                step !== plan.current_step || step >= plan.step_count || (live?.round.stage === 'submit') !== (step === plan.step_count - 1)))
                return false;
            return !!numeric && authorizedNumeric && !!live && live.chain === firstNumber?.chain && live.index === step &&
                step + live.minimum <= maxSteps && !!prepared.proof.point && !form && !navigation && role === 'button' &&
                kind === (write ? 'number' : 'button') && prepared.inputMode === (write ? 'dom' : 'native') &&
                Object.keys(query).every(k => ['role', 'label', 'numeric', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (tree || requestedTree || hasTree(prepared)) {
            const live = treeStep();
            return !!tree && authorizedTree && !!live && live.chain === firstTree?.chain && live.index === step &&
                step + live.minimum <= Math.min(maxSteps, live.limit) && !!prepared.proof.point && !form && !navigation &&
                kind === 'treeitem' && role === 'button' && native && prepared.inputMode === 'native' &&
                Object.keys(query).every(k => ['role', 'label', 'tree', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (region || issuedScroll || hasScroll(prepared)) {
            const live = regionStep();
            return !!region && authorizedScroll && !!live && live.plan === firstRegion?.plan && live.index === step &&
                step < live.plan.steps && maxSteps >= live.plan.steps && !!prepared.proof.point && !form && !navigation &&
                kind === (live.wheel ? 'scroll' : 'button') && role === 'button' && native && prepared.inputMode === 'native' &&
                Object.keys(query).every(k => ['role', 'label', 'regionScroll', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (menu || hasMenu(prepared) || originalMenu) {
            const live = menuStep();
            return !!menu && authorizedMenu && !!live && live.chain === firstMenu?.chain && live.index === step &&
                step < menuSteps(menu) && maxSteps >= menuSteps(menu) && !form && !navigation && !!prepared.proof.point &&
                kind === (live.stage === 'open' ? 'button' : 'menuitem') && role === 'button' && native && prepared.inputMode === 'native' &&
                Object.keys(query).every(k => ['role', 'label', 'menu', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (panel || requestedPanel || panelStep(prepared) !== undefined) {
            return !!panel && !!requestedPanel && label === requestedPanel.label &&
                panelStep(prepared, panel, label) === step && panelStep(prepared, requestedPanel.panel, label) === step &&
                native && prepared.inputMode === 'native' && role === 'button' && !!prepared.proof.point &&
                step < panelSteps && maxSteps >= panelSteps && !form && prepared.proof.sequenceIndex === undefined &&
                (step === 0 ? kind === (panel.kind === 'tabs' ? 'tab' : 'section') && !!navigation &&
                    (panel.name ? navigation.name === panel.name : navigation.count === 1) :
                    kind === 'button' && !navigation && panelEvents.length === 1 && panelEvents[0].verified) &&
                Object.keys(query).every(k => ['role', 'label', 'panel', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (dialog || dialogRisk !== undefined || requestedDialog) {
            return !!dialog && !!requestedDialog && !!dialogRisk && label === requestedDialog.label &&
                dialogContext(prepared, requestedDialog.dialog, label) === dialogRisk &&
                role === 'button' && native && step === 0 && maxSteps >= 1 && !!prepared.proof.point && kind === 'button' &&
                !form && !navigation && prepared.proof.sequenceIndex === undefined &&
                Object.keys(query).every(k => ['role', 'label', 'dialog', 'nativeInput', 'reachCheck'].includes(k));
        }
        if (placement || requestedPlacement || hasPlacement(prepared)) {
            const live = placeStep();
            return !!placement && issuedPlacement && !!live && live.index === step && live.plan === initialPlacement?.plan &&
                live.plan.steps <= maxSteps && step < live.plan.steps && role === 'button' && native && prepared.inputMode === 'native' &&
                !!prepared.proof.point && kind === (live.end ? 'diagram' : 'button') && !navigation && !form && !views &&
                Object.keys(query).every(k => ['role', 'label', 'placement', 'reachCheck', 'nativeInput'].includes(k));
        }
        if (highlight || hasHighlight(prepared) || reorder || hasReorder(prepared)) {
            const live = dragStep();
            const issued = highlight ? !reorder && issuedText && live?.plan === initialText?.plan :
                !hasHighlight(prepared) && issuedOrder && live?.plan === initialOrder?.plan;
            return issued && !!live && live.index === step &&
                live.plan.steps <= maxSteps && !!prepared.proof.point && (live.end ? kind === (highlight ? 'selection' : 'sortable') : kind === 'button') &&
                !calendar && !range && !sole && !figure && !spatial && !text && !formPlan && !focus && !route && !choices &&
                !sequence && !transfer && !expectedStatus && !pages && !form && !navigation && !views &&
                role === 'button' && native && prepared.inputMode === 'native';
        }
        if (calendar || hasCalendar(prepared)) {
            const live = dateStep();
            return issuedDate && !!live && live.chain === origin?.chain && live.index === step &&
                step + live.remaining <= maxSteps && !!prepared.proof.point && !!prepared.terminal?.point &&
                !range && !sole && !figure && !spatial && !text && !formPlan && !focus && !route && !choices &&
                !sequence && !transfer && !expectedStatus && !pages && !form && !navigation && !views &&
                role === 'button' && native && prepared.inputMode === 'native';
        }
        if (range || hasRange(prepared)) {
            const live = rangeBinding(prepared, range, label);
            return !!live && !!binding && authorizedRange && live.plan === binding.plan && live.index === step &&
                step <= live.plan.changes.length && live.plan.changes.length + 1 <= maxSteps &&
                prepared.proof === live.proofs[change()?.slot ?? live.plan.terminal] && !!prepared.proof.point &&
                !sole && !figure && !spatial && !text && !formPlan && !focus && !route && !choices && !sequence &&
                !transfer && !expectedStatus && !pages && !form && !navigation && !views && role === 'button' &&
                native && prepared.inputMode === 'native';
        }
        if (figure || originalFigure || hasFigure(prepared)) {
            const current = visualStep();
            return !!figure && authorizedFigure && !!current && current.chain === selection?.chain && label === figureLabel &&
                (figure.op === 'order' ? !!serial && serial.step === 0 && step < serial.count && current.finding.order?.step === step &&
                    current.finding.order.count === serial.count && maxSteps >= serial.count :
                    figure.op === 'mark' ? !!mark && mark.step === 0 && current.finding.mark?.step === step &&
                        current.finding.mark.count === mark.count && step <= mark.count && maxSteps >= mark.count + 1 :
                        figure.op === 'cards' ? !!card && card.step === 0 && current.finding.cards?.step === step &&
                            current.finding.cards.count === card.count && maxSteps >= card.count + 2 : step === 0) &&
                Object.keys(query).every(k => ['role', 'label', 'figure', 'nativeInput', 'reachCheck'].includes(k)) &&
                !sole && !spatial && !text && !formPlan && !focus && !route && !choices && !sequence && !transfer &&
                !expectedStatus && !pages && !form && !navigation && !views && native && prepared.inputMode === 'native' && maxSteps >= 1 &&
                role === 'button' && !!prepared.proof.point && kind === (current.finding.answer ? 'button' : 'diagram');
        }
        if (spatial || issued || isSpatialAction(prepared)) {
            const b = gesture();
            return !!spatial && !!spatialAuthorized && !!b &&
                Object.keys(query).every(k => ['role', 'label', 'spatial', 'nativeInput', 'reachCheck'].includes(k)) &&
                !sole && role === 'button' && maxSteps >= (b.refinement ? 3 : 2) && (!b.refinement || !state) &&
                !text && !formPlan && !focus && !route && !choices && !sequence && !transfer && !expectedStatus &&
                !pages && !form && !navigation && !views && native && prepared.inputMode === 'native' && !!prepared.proof.point &&
                (step === 0 && kind === 'diagram' && b.stage === 'gesture' ||
                    step === 1 && kind === 'diagram' && b.stage === 'adjust' && !!b.refinement?.predicted && !b.refinement.attempted ||
                    step === (b.refinement?.verified ? 2 : 1) && kind === 'button' && b.stage === 'submit' &&
                        (!b.refinement?.predicted || b.refinement.verified) && b.receipt.geometry && b.receipt.pixels && b.receipt.events);
        }
        if (sole || soleTarget(prepared) !== undefined) {
            return sole && !!soleTarget(prepared) && parseBrowserGoal(goal)?.sole === true && label === 'Sole button' &&
                role === 'button' && kind === 'button' && !!prepared.proof.point && step === 0 &&
                !route && !sequence && !text && !transfer && !pages && !formPlan && !choices && !focus &&
                !form && !navigation && !expectedStatus && prepared.proof.sequenceIndex === undefined;
        }
        if (isTransferAction(prepared) !== !!transfer ||
            transfer && (!authorized || focus || !text || boundTransfer(prepared, query) !== bound))
            return false;
        if (!!views !== !!formPlan?.scroll || prepared.views?.plan !== views ||
            views && (prepared.views?.index !== step || views.steps[step]?.kind !== kind))
            return false;
        if (prepared.record !== record || !!record !== !!formPlan?.record)
            return false;
        if (!formScopeMatches(prepared, query, first) || prepared.layout !== layout || layout && !formPlan?.rows)
            return false;
        const plan = run?.binding?.plan;
        if (hasEdits) {
            if (!fromGoal || !formScopeMatches(prepared, fromGoal, first))
                return false;
            if (!navigation && (!plan || !matchesEdit(plan, currentEdit(), prepared.proof)))
                return false;
        }
        if (pages || prepared.pageStep) {
            const p = prepared.pageStep;
            return !!p && !!pages && pageAuthorized && !!pageBinding(prepared, pages) && step === p.index &&
                !text && !formPlan && !focus && !route && !choices && !sequence && !transfer && !expectedStatus &&
                !form && !navigation && !native && !!prepared.proof.point && prepared.inputMode === 'dom' &&
                (typing() ? kind === 'textbox' : kind === 'button' || kind === 'anchor');
        }
        if (formPlan) {
            return validForm(formPlan, query.label) && !text && !choices && !focus && !route && !sequence &&
                !transfer && !navigation && role === 'button' && (scrolling() || !!prepared.proof.point) &&
                prepared.proof.sequenceIndex === undefined && !(review && (native || expectedStatus)) &&
                prepared.inputMode === (native ? 'native' : 'dom');
        }
        if (focus || role === 'textbox') {
            return !!focus && validFocus(focus, label) && role === 'textbox' && kind === 'textbox' && step === 0 &&
                !native && !!prepared.proof.point && !route && !choices && !navigation && !sequence && !text &&
                !form && !expectedStatus && prepared.proof.sequenceIndex === undefined;
        }
        if (text || isField(kind)) {
            return !!text && (!!bound || validBrowserText(text)) && !!form && !!prepared.proof.point &&
                prepared.inputMode === (native ? 'native' : 'dom') && !route && !choices && !navigation &&
                !sequence && role === 'button' && classifyClickRisk(label) !== 'destructive';
        }
        if (stopped || native && (!prepared.proof.point || prepared.inputMode !== 'native' || kind !== 'button'))
            return false;
        if (sequence) {
            return role === 'button' && !choices && !route && !form && !navigation &&
                validSequence(sequence, label) && sequence.length <= maxSteps && step < sequence.length &&
                kind === 'button' && prepared.proof.sequenceIndex === step;
        }
        if (prepared.proof.sequenceIndex !== undefined)
            return false;
        if (choices && navigation) {
            return !form && !plan && step === 0 && !!route?.within && route.within === navigation.name &&
                kind === (route.kind === 'tabs' ? 'tab' : 'section') &&
                classifyClickRisk(navigation.name) !== 'destructive';
        }
        if (choices || form || kind === 'checkbox' || kind === 'radio') {
            return !!choices && !!plan && !!form && !navigation && (!route || !!route.within) &&
                !!prepared.proof.point && prepared.inputMode === 'dom';
        }
        return !navigation || !!route && switches.length < 8 && !switches.some(s => s.index === navigation.index) &&
            classifyClickRisk(navigation.name) !== 'destructive' && (!route.within || route.within === navigation.name);
    };
    return {
        criterion, tier, matches, sessionGoal, spatial: !!spatial, textForm: !!suggestion || !!numeric || !!tree || !!region || !!menu || !!highlight || !!reorder || !!placement || !!calendar || !!range || !!figure || !!text || !!formPlan || !!pages || sole || !!spatial, focusing: !!focus, reviewing: review,
        get observation() { return observation(); },
        discardUnsentOffer(at) {
            // An observed frame change can invalidate one unsent decision per step.
            // The original board and its verified prefix must still match on activation.
            if (!suggestion && !numeric && !tree && !region && !hasEdits && !pages && !range && !calendar && !highlight && !reorder && !placement && !mark ||
                at !== step || refreshedStep === step || !offered || consumed || complete ||
                performance.now() >= deadline || !allowed())
                return;
            offered = false;
            approved = undefined;
            refreshedStep = step;
            refreshedCount++;
        },
        get editPlan() { return editPlan(); },
        get placementPlan() { return initialPlacement?.plan; },
        get reorderPlan() { return initialOrder?.plan; },
        get rangePlan() { return binding?.plan; },
        validRangePayload,
        get figurePlan() { return selection?.finding; },
        get spatialPlan() {
            const g = gesture();
            return g ? { start: g.start, end: g.end, waypoints: g.count, kind: g.kind,
                ...(g.refinement ? { refinement: { maximum: 1, requires_replacement: true,
                        ...(g.refinement.policy ? { policy: g.refinement.policy, radius_px: 3 } : {}) } } : {}),
                ...(g.prediction ? { prediction: g.prediction } : {}),
                ...(g.receipt.calibration ? { calibration: structuredClone(g.receipt.calibration) } : {}) } : undefined;
        },
        acceptPointCalibration() {
            if (spatial && complete && receipt === 'observed' && (!state || state.report().status === 'matched'))
                acceptCalibratedPoint(spatialAction);
        },
        get actionEvidence() { return prepared.proof.kind; },
        get actionKind() { return operation(); },
        validBoundAction,
        // Values remain out of action history. Check the actual literal against
        // the host policy transiently and discard free-form reasons on this path.
        constitution(base) {
            if (!suggestion && !numeric && !tree && !region && !menu && !hasEdits && !pages && !sole && !spatial && !figure && !range && !calendar && !highlight && !placement && !reorder &&
                !panel && !dialog && !(native && sequence))
                return base;
            return { check(action, context) {
                    approved = undefined;
                    const reject = { allowed: false, requiresApproval: false, riskTier: 'sensitive',
                        reason: panel ? '网页面板与本步授权不符' : dialog ? '网页对话框与本步授权不符' : native && sequence ? '网页按钮序列与本步授权不符' : '网页表单未获授权' };
                    try {
                        if (action.kind === 'escalate')
                            return base.check(action, context);
                        if (context.goalText !== sessionGoal || !allowed() || !offered || consumed ||
                            action.kind !== operation() || action.target?.label !== currentLabel() ||
                            action.payload?.browserStep !== step || action.payload?.browserObservation !== observation() ||
                            action.payload?.criterion !== criterion ||
                            action.riskTier !== tier || action.payload?.evidence !== prepared.proof.kind ||
                            action.payload?.grounding !== 'browser-control' || action.payload?.text !== undefined)
                            return reject;
                        if (panel) {
                            if (!validBoundAction(action))
                                return reject;
                            const decision = base.check(action, context);
                            if (!decision.allowed || decision.requiresApproval)
                                return decision;
                            const name = prepared.proof.navigation?.name;
                            if (!name || name === action.target.label)
                                return decision;
                            const verdict = base.check({ ...action, target: { ...action.target, label: name } }, context);
                            return { ...verdict, reason: '已复核折叠区标题和操作权限' };
                        }
                        if (dialog) {
                            if (!validBoundAction(action) || !dialogRisk)
                                return reject;
                            // Apply host risk rules to the live prompt even if the requested
                            // button only says "OK". Keep page text out of traces and reasons.
                            const initial = base.check(action, context);
                            if (!initial.allowed || initial.requiresApproval)
                                return initial;
                            const verdict = base.check({ ...action, target: { ...action.target, label: dialogRisk } }, context);
                            return { allowed: verdict.allowed, requiresApproval: verdict.requiresApproval, riskTier: verdict.riskTier,
                                reason: verdict.allowed && !verdict.requiresApproval ? '已核对对话框操作' : '对话框操作需要宿主审核' };
                        }
                        if (numeric || suggestion) {
                            const live = feedbackStep();
                            if (!live || !validBoundAction(action) || (!suggestion || suggestion.submit) && !prepared.terminal?.point)
                                return reject;
                            const write = live.round.stage === 'write';
                            const value = write ? (suggestion ? suggestion.prefix : String(numberStep().round.value)) : undefined;
                            const original = { ...context, goalText: goal };
                            const check = base.check({ ...action, target: { ...action.target, label: live.name },
                                payload: { ...action.payload, ...(value !== undefined ? { text: value } : {}) } }, original);
                            if (!check.allowed || check.requiresApproval || check.riskTier === 'destructive')
                                return reject;
                            // Preflight the paired button too. This check is a veto only.
                            if (prepared.terminal?.point && live.round.stage !== 'submit' && live.round.stage !== 'check') {
                                const { x, y, w, h, point } = prepared.terminal;
                                const end = base.check({ ...action, kind: 'click', target: { label, bbox: { x0: x * width, y0: y * height,
                                            x1: (x + w) * width, y1: (y + h) * height }, center: { x: point.x / point.width * width, y: point.y / point.height * height } },
                                    payload: { criterion, grounding: 'browser-control', evidence: 'button', browserStep: suggestion ? 2 : step + 1 } }, original);
                                if (!end.allowed || end.requiresApproval || end.riskTier === 'destructive')
                                    return reject;
                            }
                            approved = prepared;
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: suggestion ? '已核对候选操作及本步权限' : '已核对数值反馈及本步权限' };
                        }
                        if (tree) {
                            const live = treeStep();
                            if (!live || !validBoundAction(action))
                                return reject;
                            // The journal contains only step numbers. Check the actual node
                            // and final name transiently with the original host instruction.
                            for (const name of new Set([live.name, label])) {
                                const verdict = base.check({ ...action, target: { ...action.target, label: name } }, { ...context, goalText: goal });
                                if (!verdict.allowed || verdict.requiresApproval || verdict.riskTier === 'destructive')
                                    return reject;
                            }
                            approved = prepared;
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: '已核对树节点与目标权限' };
                        }
                        if (region) {
                            if (!validBoundAction(action))
                                return reject;
                            const contextWithGoal = { ...context, goalText: goal };
                            const current = regionStep();
                            const verdict = base.check({ ...action, target: { ...action.target,
                                    label: current.wheel ? region.name ?? currentLabel() : label } }, contextWithGoal);
                            if (!verdict.allowed || verdict.requiresApproval || verdict.riskTier === 'destructive')
                                return reject;
                            if (current.wheel && region.submit) {
                                const end = prepared.terminal;
                                if (!end?.point)
                                    return reject;
                                const button = base.check({ ...action, kind: 'click', target: { label, bbox: { x0: end.x * width, y0: end.y * height,
                                            x1: (end.x + end.w) * width, y1: (end.y + end.h) * height },
                                        center: { x: end.point.x / end.point.width * width, y: end.point.y / end.point.height * height } },
                                    payload: { criterion, grounding: 'browser-control', browserStep: current.plan.steps - 1, evidence: 'button' } }, contextWithGoal);
                                if (!button.allowed || button.requiresApproval || button.riskTier === 'destructive')
                                    return reject;
                            }
                            approved = prepared;
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: '已核对滚动目标及剩余步骤权限' };
                        }
                        if (menu) {
                            const live = menuStep();
                            if (!live || !validBoundAction(action))
                                return reject;
                            const verdict = base.check({ ...action, target: { ...action.target, label: live.name } }, { ...context, goalText: goal });
                            if (verdict.riskTier === 'destructive')
                                return reject;
                            return { allowed: verdict.allowed, requiresApproval: verdict.requiresApproval, riskTier: verdict.riskTier,
                                reason: '核对菜单层级、操作及目标权限' };
                        }
                        if (native && sequence)
                            return validBoundAction(action) ? base.check(action, context) : reject;
                        if (spatial) {
                            const g = gesture(), p = prepared.proof.point;
                            const box = action.target.bbox, { x, y, w, h } = prepared.proof;
                            if (!g || !p || !box || box.x0 !== x * width || box.x1 !== (x + w) * width || box.y0 !== y * height || box.y1 !== (y + h) * height ||
                                Object.keys(action.payload).some(k => !['grounding', 'evidence', 'browserStep', 'criterion', 'end'].includes(k)) ||
                                action.target.center.x !== p.x / p.width * width || action.target.center.y !== p.y / p.height * height)
                                return reject;
                            const end = action.payload.end;
                            if (step === 0 && g.kind === 'drag'
                                ? !end || end.x !== g.end.x / p.width * width || end.y !== g.end.y / p.height * height
                                : end !== undefined)
                                return reject;
                        }
                        const original = { ...context, goalText: goal };
                        if (highlight || placement || reorder) {
                            if (placement && !validBoundAction(action))
                                return reject;
                            const live = dragStep(), p = prepared.proof.point, end = prepared.terminal;
                            const target = action.payload.end;
                            if (!live || !p || action.payload.keys !== undefined || action.payload.presses !== undefined ||
                                action.target.center.x !== p.x / p.width * width || action.target.center.y !== p.y / p.height * height ||
                                (live.end ? !target || target.x !== live.end.x / p.width * width || target.y !== live.end.y / p.height * height :
                                    target !== undefined))
                                return reject;
                            const decision = base.check({ ...action, target: { ...action.target, label: live.name } }, original);
                            if (!decision.allowed || decision.requiresApproval || decision.riskTier === 'destructive')
                                return reject;
                            if (live.end && live.plan.submit) {
                                if (!end?.point)
                                    return reject;
                                const stop = base.check({ ...action, kind: 'click', target: { label, bbox: { x0: end.x * width, y0: end.y * height,
                                            x1: (end.x + end.w) * width, y1: (end.y + end.h) * height },
                                        center: { x: end.point.x / end.point.width * width, y: end.point.y / end.point.height * height } },
                                    payload: { criterion, grounding: 'browser-control', browserStep: live.plan.steps - 1, evidence: 'button' } }, original);
                                if (!stop.allowed || stop.requiresApproval || stop.riskTier === 'destructive')
                                    return reject;
                            }
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: highlight ? '已核对文字范围和权限' : placement ? '已核对拖动目标和放置范围' : '已核对重排目标和权限' };
                        }
                        if (calendar) {
                            const live = dateStep(), p = prepared.proof.point, end = prepared.terminal;
                            if (!live || !p || !end?.point || action.payload.end !== undefined || action.payload.keys !== undefined ||
                                action.target.center.x !== p.x / p.width * width || action.target.center.y !== p.y / p.height * height)
                                return reject;
                            const decision = base.check({ ...action, target: { ...action.target, label: live.name } }, original);
                            if (!decision.allowed || decision.requiresApproval || decision.riskTier === 'destructive')
                                return reject;
                            if (live.stage !== 'submit') {
                                const stop = base.check({ ...action, target: { label, bbox: { x0: end.x * width, y0: end.y * height,
                                            x1: (end.x + end.w) * width, y1: (end.y + end.h) * height },
                                        center: { x: end.point.x / end.point.width * width, y: end.point.y / end.point.height * height } },
                                    payload: { criterion, grounding: 'browser-control', browserStep: step + live.remaining - 1, evidence: 'button' } }, original);
                                if (!stop.allowed || stop.requiresApproval || stop.riskTier === 'destructive')
                                    return reject;
                            }
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: '已核对日历操作及提交权限' };
                        }
                        if (range) {
                            if (!binding || !validRangePayload(action.payload))
                                return reject;
                            const actual = binding;
                            const slots = [...actual.plan.changes.map(m => m.slot), actual.plan.terminal];
                            if (action.payload.end !== undefined || !prepared.proof.point ||
                                action.target.center.x !== prepared.proof.point.x / prepared.proof.point.width * width ||
                                action.target.center.y !== prepared.proof.point.y / prepared.proof.point.height * height)
                                return reject;
                            // Check future controls before the first edit, then recheck
                            // each approval with the fresh frame and exact press count.
                            for (let i = step; i < slots.length; i++) {
                                const j = slots[i], p = actual.proofs[j], m = actual.plan.changes[i], at = p.point;
                                const decision = base.check({ ...action, kind: m?.key ? 'hotkey' : 'click',
                                    target: { label: actual.names[j], bbox: { x0: p.x * width, y0: p.y * height, x1: (p.x + p.w) * width, y1: (p.y + p.h) * height },
                                        center: { x: at.x / at.width * width, y: at.y / at.height * height } },
                                    payload: { criterion, grounding: 'browser-control', evidence: p.kind, browserStep: i,
                                        ...(i === step && observation() !== undefined ? { browserObservation: observation() } : {}),
                                        ...(m?.key ? { keys: [m.key], presses: m.count } : {}) } }, original);
                                if (!decision.allowed || decision.requiresApproval || decision.riskTier === 'destructive')
                                    return { ...decision, allowed: false, reason: '网页控件操作需要宿主审核' };
                            }
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: '已核对网页控件、步数和提交按钮' };
                        }
                        if (figure) {
                            const p = prepared.proof.point;
                            if (!selection || !validBoundAction(action) || !p || action.target.center.x !== p.x / p.width * width || action.target.center.y !== p.y / p.height * height ||
                                action.payload.end !== undefined)
                                return reject;
                            return base.check({ ...action, target: { ...action.target, label: visualStep().name } }, original);
                        }
                        if (pages || sole) {
                            const name = sole ? soleTarget(prepared) : pageBinding(prepared, pages)?.name;
                            const binding = typeof name === 'string' ? { name } : undefined;
                            if (!binding || typing() && (!pages || !('term' in pages)))
                                return reject;
                            const verdict = base.check({ ...action, target: { ...action.target, label: binding.name || 'Search textbox' },
                                payload: { ...action.payload, ...(typing() && pages && 'term' in pages ? { text: pages.term } : {}) } }, original);
                            return { allowed: verdict.allowed, requiresApproval: verdict.requiresApproval, riskTier: verdict.riskTier,
                                reason: verdict.allowed && !verdict.requiresApproval ? '网页操作已获授权' : '网页操作需要宿主审核' };
                        }
                        if (hasEdits) {
                            if (prepared.proof.navigation) {
                                if (!validBoundAction(action))
                                    return reject;
                                const check = base.check(action, original);
                                if (!check.allowed || check.requiresApproval || check.riskTier === 'destructive')
                                    return { ...check, allowed: false, reason: '网页表单需要宿主审核' };
                                approved = prepared;
                                return check;
                            }
                            if (!run?.binding || !prepared.pendingFields || !validBoundAction(action))
                                return reject;
                            const { plan, steps: schedule, offset } = run.binding;
                            // Rebuild a private policy action for every remaining mutation.
                            // Future decisions are vetoes only. They never authorize a send.
                            const future = prepared.pendingFields;
                            let cursor = 0;
                            for (const item of schedule.slice(step - offset)) {
                                const here = item.step === step;
                                const { slot: index, kind } = item;
                                if (index === undefined && kind !== 'button') {
                                    if (!here)
                                        continue; // A future scroll or review is a separate decision.
                                    const v = base.check(action, original);
                                    if (!v.allowed || v.requiresApproval || v.riskTier === 'destructive')
                                        return { ...v, allowed: false, reason: '网页表单需要宿主审核' };
                                    continue;
                                }
                                const p = here ? prepared.proof : index === undefined ? prepared.terminal : future[cursor++];
                                if (!p?.point || !matchesEdit(plan, item, p))
                                    return reject;
                                const { x, y, w, h, point } = p;
                                const t = index === undefined ? undefined : text?.fields[index];
                                const mixed = index === undefined ? undefined : formPlan?.fields[index];
                                const name = index === undefined ? label : mixed ? labels?.[index] || mixed.label || mixed.kind + ' ' + mixed.ordinal :
                                    t ? t.label || (bound ? 'Textbox ' + (index + 1) : (t.kind ?? 'Text') + ' field') : choices?.fields[index].label;
                                if (!name)
                                    return reject;
                                const values = t?.kind === 'multiselect' ? t.values : [t?.expected ?? (mixed?.kind === 'textbox' ? mixed.expected : undefined)];
                                const target = { label: name, bbox: { x0: x * width, y0: y * height, x1: (x + w) * width, y1: (y + h) * height },
                                    center: { x: point.x / point.width * width, y: point.y / point.height * height } };
                                for (const value of values) {
                                    const check = base.check({ ...action, kind: value === undefined ? 'click' : 'type', target,
                                        payload: { criterion, grounding: 'browser-control', evidence: kind, browserStep: item.step,
                                            ...(here && observation() !== undefined ? { browserObservation: observation() } : {}),
                                            ...(value === undefined ? {} : { text: value }) } }, original);
                                    if (!check.allowed || check.requiresApproval || check.riskTier === 'destructive')
                                        return { ...check, allowed: false, reason: '网页表单需要宿主审核' };
                                }
                            }
                            if (cursor !== future.length)
                                return reject;
                            approved = prepared;
                            return { allowed: true, requiresApproval: false, riskTier: 'sensitive', reason: '已核对表单操作和剩余步骤' };
                        }
                        const decision = base.check(action, original);
                        if (placing() && decision.allowed && !decision.requiresApproval) {
                            const end = prepared.terminal;
                            if (!end?.point)
                                return reject;
                            const verdict = base.check({ ...action, kind: 'click', target: { label, bbox: { x0: end.x * width, y0: end.y * height,
                                        x1: (end.x + end.w) * width, y1: (end.y + end.h) * height },
                                    center: { x: end.point.x / end.point.width * width, y: end.point.y / end.point.height * height } },
                                payload: { criterion, grounding: 'browser-control', browserStep: step + 1, evidence: 'button' } }, original);
                            if (!verdict.allowed || verdict.requiresApproval || verdict.riskTier === 'destructive')
                                return reject;
                        }
                        return { ...decision, reason: decision.allowed && !decision.requiresApproval ? '网页操作已获授权' : '网页操作需要宿主审核' };
                    }
                    catch {
                        return reject;
                    }
                } };
        },
        get label() { return currentLabel(); },
        get step() { return step; },
        canOffer: allowed,
        // A partial sequence only counts after the next button has been bound.
        verifiedSequenceCount(actionStep) {
            if (serial || card || mark)
                return !offered && !consumed && step > 0 && actionStep === step - 1 &&
                    step === visualEvents.length && allowed() && visualEvents.every(e => e.event === 'observed' && e.verified) ? step : 0;
            if (suggestion || numeric)
                return !offered && !consumed && step > 0 && actionStep === step - 1 && step === feedbackLog.length &&
                    allowed() && feedbackLog.every(e => e.verified && e.event === 'observed') ? step : 0;
            if (tree)
                return !offered && !consumed && step > 0 && actionStep === step - 1 && step === branches.length &&
                    allowed() && branches.every(e => e.verified && e.stage === 'expand' && e.event === 'observed') ? step : 0;
            if (region)
                return !offered && !consumed && step > 0 && actionStep === step - 1 && step === wheels.length &&
                    allowed() && wheels.every(w => w.verified) ? step : 0;
            if (menu)
                return !offered && !consumed && step > 0 && actionStep === step - 1 &&
                    step === menuEntries.length && allowed() && menuEntries.every(e => e.event === 'observed' && e.verified) ? step : 0;
            if (panel)
                return !offered && !consumed && actionStep === 0 && step === 1 && allowed() ? 1 : 0;
            if (highlight || placement || reorder)
                return !offered && !consumed && step > 0 && actionStep === step - 1 &&
                    step === orderEntries.length && allowed() && orderEntries.every(e => e.event === 'observed' && e.ack) ? step : 0;
            if (calendar)
                return !offered && !consumed && step > 0 && actionStep === step - 1 &&
                    step === dateEntries.length && allowed() && dateEntries.every(e => e.event === 'observed' && e.verified) ? step : 0;
            if (range)
                return !offered && !consumed && step > 0 && actionStep === step - 1 && step === rangeEntries.length &&
                    allowed() && rangeEntries.every(e => e.event === 'observed' && (!e.requested || e.verified === e.requested)) ? step : 0;
            if (spatial)
                return !offered && !consumed && actionStep === step - 1 && step > 0 && allowed() ? step : 0;
            if (pages)
                return !offered && !consumed && actionStep === step - 1 && step === pageEntries.length && allowed() &&
                    pageEntries.every(p => p.verified && p.event === 'observed') ? step : 0;
            if (!sequence || offered || consumed || !allowed() || actionStep !== step - 1 ||
                step !== buttons.length || step >= sequence.length)
                return 0;
            return buttons.every((s, i) => s.index === i && s.event === 'observed' && s.next_bound) ? step : 0;
        },
        // A form additionally requires full vector readback after each edit.
        verifiedChoiceCount(actionStep) {
            if (!run || offered || consumed || actionStep !== step - 1 || !allowed())
                return 0;
            return run.verifiedPrefix(step);
        },
        report(accepted = false) {
            const transition = state?.report();
            const drawing = spatial && spatialBinding(spatialAction, spatial, label);
            const event = run?.terminal ?? receipt;
            const verified = accepted && (run?.complete ?? complete) && event === 'observed' && transition?.status === 'matched';
            // The browser witness proves activation.  Only the independent goal
            // verifier can promote it to a settled world commit.
            const submitEvidence = prepared.proof.kind === 'button' && (highlight || placement || reorder || spatial) ?
                gestureSubmitEvidence(prepared.mouse, { worldVerified: verified }) : undefined;
            const history = run?.snapshot(verified, transition, prepared.editInterruption);
            const movements = history?.movements ?? [];
            const plan = run?.binding?.plan;
            return {
                role: suggestion && !suggestion.submit ? 'option' : tree ? 'treeitem' : region && !region.submit ? 'region' : highlight ? 'selection' : placement ? 'diagram' : reorder ? 'list' : review ? 'form' : selection && !visualStep()?.finding.answer ? 'diagram' : role, evidence: prepared.proof.kind, event,
                ...(suggestion && firstSuggestion ? { suggestion: { submit: suggestion.submit, steps: firstSuggestion.minimum,
                        ...(firstSuggestion.touch ? { pointer_type: 'touch' } : {}),
                        entries: feedbackLog.map(e => ({ ...e })), selection_verified: feedbackLog.some(e => e.stage === 'choose' && e.feedback === 'accepted'),
                        submit_click_verified: suggestion.submit && complete && receipt === 'observed',
                        ...(feedbackStop ? { stop: feedbackStop } : {}), automatic_retry: false } } : {}),
                ...(numeric && firstNumber ? { numeric: { kind: numeric.kind,
                        ...(firstNumber.touch ? { pointer_type: 'touch' } : {}),
                        entries: feedbackLog.map(e => ({ ...e })), matched: complete && receipt === 'observed',
                        maximum_steps: numeric.kind === 'search' ? firstNumber.minimum : Math.min(maxSteps, generationLimit + 1),
                        ...(feedbackStop ? { stop: feedbackStop } : {}), automatic_retry: false } } : {}),
                ...(tree && firstTree ? { tree: { mode: tree.mode, limit: Math.min(firstTree.limit, maxSteps),
                        entries: branches.map(b => ({ ...b })), selected: complete && receipt === 'observed' } } : {}),
                ...(region && firstRegion ? { region_scroll: { kind: region.kind, edge: region.edge, named: !!region.name,
                        steps: firstRegion.plan.steps, submit: !!region.submit, wheels: wheels.map(w => ({ ...w })),
                        reached: wheels.length === firstRegion.plan.offsets.length - 1 && wheels.every(w => w.verified),
                        submitted: !!region.submit && complete && receipt === 'observed' } } : {}),
                ...(menu ? { menu: { entries: menuEntries.map(e => ({ ...e })), requested: menuSteps(menu),
                        selected: complete && receipt === 'observed' } } : {}),
                ...(panel ? { panel: { kind: panel.kind, named: !!panel.name, requested: panelSteps,
                        entries: panelEvents.map(e => ({ ...e })), active_verified: panelEvents[0]?.verified === true } } : {}),
                ...(dialog ? { dialog: { named: dialog.title !== undefined, close_requested: dialog.close,
                        ...(dialog.close ? { closed: complete && receipt === 'observed' } : {}) } } : {}),
                ...(highlight && initialText ? { highlight: { kind: highlight.kind, submit: initialText.plan.submit,
                        entries: orderEntries.map(({ event, release, ack }) => ({ event, release, ack })),
                        selection_verified: orderEntries[0]?.event === 'observed', verified: complete && receipt === 'observed' } } : {}),
                ...(placement && initialPlacement ? { placement: { pieces: initialPlacement.plan.pieces, bins: initialPlacement.plan.bins,
                        moves: initialPlacement.plan.moves.length, retained: initialPlacement.plan.retained,
                        submit: placement.submit, entries: structuredClone(orderEntries),
                        recovery: { confirmed_moves: orderEntries.filter(e => e.from !== undefined && e.event === 'observed' && e.ack).length,
                            effect: orderEntries.at(-1)?.visible_after_lost_release ? 'visible_unacknowledged' :
                                orderEntries.at(-1)?.event === 'uncertain' ? 'unknown' :
                                    complete && receipt === 'observed' ? 'observed' : 'incomplete',
                            automatic_retry: false },
                        verified: complete && receipt === 'observed' } } : {}),
                ...(reorder && initialOrder ? { reorder: { columns: initialOrder.plan.width, moves: initialOrder.plan.moves.length,
                        entries: structuredClone(orderEntries), submit: reorder.kind === 'sort' ? reorder.submit : 'none',
                        verified: complete && receipt === 'observed' } } : {}),
                ...(calendar ? { calendar: { entries: dateEntries.map(e => ({ ...e })), verified_at_submit: complete && receipt === 'observed' } } : {}),
                ...(binding && range ? { range: { kind: range.kind, controls: range.targets.length, presses: binding.plan.presses,
                        entries: rangeEntries.map(e => ({ ...e })), verified_at_submit: complete && receipt === 'observed' } } : {}),
                ...(selection ? { figure: selection.finding } : {}),
                ...(mark ? { visual_choices: { count: mark.count, discarded_offers: refreshedCount, entries: visualEvents.map(e => ({ ...e })),
                        verified: complete && receipt === 'observed' } } : {}),
                ...(card ? { card_choice: { count: card.count, entries: visualEvents.map(e => ({ ...e })),
                        verified: complete && receipt === 'observed' } } : {}),
                ...(serial ? { number_order: { requested: serial.count, entries: visualEvents.map(e => ({ ...e })),
                        verified: complete && receipt === 'observed' } } : {}),
                ...(spatial ? { spatial: { operation: spatial.op, gesture: drawing?.receipt,
                        ...(drawing?.refinement ? { refinement: drawing.refinement,
                            final_relation: drawing.refinement.attempted ? drawing.refinement.second?.relation : drawing.receipt.relation } : {}),
                        submit_verified: complete && receipt === 'observed' } } : {}),
                ...(pages ? { pagination: { mode: pages.mode, checked: prepared.pageStep?.checked ?? 0,
                        entries: pageEntries.map(p => ({ ...p })), target_observed: complete && receipt === 'observed' } } : {}),
                ...(views ? { viewport_scan: { scrolls: views.scrolls, preflight: views.preflight,
                        entries: movements, verified: movements.filter(m => m.verified).length } } : {}),
                ...(focus ? { focus: { mode: focus.mode, retention: prepared.focusResult ?? 'unconfirmed' } } : {}),
                ...(!sequence && !review && !pages && prepared.proof.point ? { point: prepared.proof.point } : {}),
                downstream_verified: verified,
                ...(transition?.operation_bound ? { commit_verified: verified && transition.sample_span_ms !== undefined } : {}),
                ...(transition ? { state_transition: transition } : {}),
                ...(submitEvidence ? { gesture_submit: submitEvidence } : {}),
                ...((suggestion || numeric ? prepared.inputMode === 'native' : native) ? { input_mode: 'native', ...(!sequence ? { mouse: prepared.mouse } : {}) } : {}),
                ...(sequence ? { sequence: { requested: sequence.length, observed: buttons.filter(b => b.event === 'observed').length,
                        entries: buttons.map(b => ({ ...b })), terminal_verified: complete && receipt === 'observed' } } : {}),
                ...(history ? { edit_history: history.path, ...(!plan ? { pending_feedback: history.feedback } : {}) } : {}),
                ...(plan && history && (choices || text || formPlan) ? { form: { requested: (choices ?? text ?? formPlan).fields.length, required: plan.writes.length,
                        edit_plan: run?.binding?.steps,
                        feedback: history.feedback,
                        ...(refreshedCount ? { discarded_offers: refreshedCount } : {}),
                        ...(formPlan ? { input: 'dom_form', field_types: [...plan.types], preserved: formPlan.fields.length - plan.writes.length,
                            finish: formPlan.finish, reviewed: review && !!run?.complete, search_template: !!formPlan.tableTitle,
                            ...(record ? { record_binding: { wildcards: record.wildcards, reformatted: record.reformatted, scoped: record.scoped, adjacent: record.adjacent, identifiers: record.identifiers } } : {}),
                            ...(layout ? { row_binding: { side: layout.side, aliases: layout.aliasCount, titled: layout.titled, ...(review ? {} : { button: layout.button }) } } : {}),
                            custom_button: !!(prepared.terminal?.custom || prepared.proof.custom) } : {}),
                        ...(transfer ? { source: transfer.source, ...(transfer.source === 'derived' ?
                                { operation: transfer.program.op, source_kind: transfer.program.from, operands: bound.operands.length } : {}) } : {}),
                        ...(text ? { input: transfer ? 'dom_transfer' : typed ? 'dom_fields' : 'dom_text',
                            ...(counts.length ? { selection_counts: [...counts] } : {}),
                            ...(requireSaved ? { saved_fields_required: true } : {}),
                            ...(typed ? { field_types: [...plan.types] } : {}), preserved: text.fields.length - plan.writes.length } : {}),
                        edits: history.edits, verified_at_button: !review && event === 'observed' } } : {}),
                ...(route ? { navigation: history?.navigation ?? switches.map(s => ({ ...s })), mode: route.kind,
                    ...(stopped ? { panel_stop: stopped } : {}) } : {}),
                ...(expectedStatus ? { status_verified: statusVerified } : {}),
            };
        },
        proves: (text) => (run?.complete ?? (complete && receipt === 'observed')) && text === criterion,
        async decide({ snapshot, history, spec }) {
            if (offered || consumed || history.length !== step || !allowed() || !matches(spec) ||
                snapshot.popups.length || performance.now() >= deadline || !(snapshot.width > 0 && snapshot.height > 0))
                return {
                    action: { kind: 'escalate', payload: { criterion }, riskTier: 'benign', utility: 0,
                        rationale: '网页目标已失效或已尝试操作', expectedEffect: '重新观察当前页面' },
                    uncertain: true, degraded: true,
                };
            ({ width, height } = snapshot);
            approved = undefined;
            offered = true;
            const { x, y, w, h, navigation, point } = prepared.proof;
            const center = point ? { x: point.x / point.width * width, y: point.y / point.height * height } :
                { x: (x + w / 2) * width, y: (y + h / 2) * height };
            const move = spatial && step === 0 && gesture();
            const dest = dragStep()?.end ?? (move && move.kind === 'drag' ? move.end : undefined);
            const end = dest && point ? { x: dest.x / point.width * width, y: dest.y / point.height * height } : undefined;
            const bbox = { x0: x * width, y0: y * height, x1: (x + w) * width, y1: (y + h) * height };
            return {
                action: {
                    kind: operation(), riskTier: tier, utility: 0.85,
                    target: { label: currentLabel(), bbox, center },
                    payload: { criterion, grounding: 'browser-control', evidence: prepared.proof.kind, browserStep: step,
                        ...(end ? { end } : {}),
                        ...(range && change()?.key ? { keys: [change().key], presses: change().count } : {}),
                        ...(observation() === undefined ? {} : { browserObservation: observation() }) },
                    rationale: suggestion ? '只选择当前列表中符合原始条件的可见候选项' : numeric ? '只根据原数值区中已复核的反馈决定下一步' : tree ? '在已核对的树内按可见行查找目标，逐步授权' : region ? '按指令核对滚动区域、页面位置和本步权限' : menu ? '按指定路径核对当前可见菜单项' : panel ? (step ? '只点击已切换面板中的指定按钮' : '核对指定面板、控件和整组选择状态') : dialog ? '核对唯一对话框的上下文、按钮身份和命中范围' : highlight ? '仅在原文字范围和当前授权均通过核验后执行' : placement ? '按已绑定的对象与区域逐步拖动，提交前复核完整布局' : reorder ? '按已绑定的目标排列逐步执行，每次重新检查权限' : calendar ? '每次只批准一个日历动作，翻月后重新绑定候选日期' : range ? '按控件核对完整数值向量与操作授权，最后单独提交' : figure ? '按指令筛选已核验的图元，检查命中区域和答题按钮' : spatial ? (step ? (placing() ? '按已观察到的偏移单独请求一次标记校正' : '已复核图形与轨迹，单独请求提交') : '按几何约束在已核验的绘图区执行一次鼠标操作') : pages ? '根据已核对的页码和记录执行下一步' : scrolling() ? '按已核对的表单布局滚动到下一视口' : inspecting() ? '只读核对已绑定的整张表单' : focus ? '仅聚焦已核验的文本框，不点击或输入' : typing() && transfer ? '复核原始数据和字段，仅向已绑定的空白文本框填入相应值' : typing() ? '仅向已绑定的空白字段填写指令中指定的内容' : sequence ? '按指令顺序逐个核对同一文档中的具名按钮' : field() !== undefined ? '仅更改当前与指令不符的选项' : navigation ? '仅在已绑定的面板组内查找指定目标' : '指定页面上的唯一目标通过文字、类型和命中检查',
                    expectedEffect: suggestion ? '核对当前阶段的输入、候选回填或已授权的提交点击' : numeric ? (operation() === 'type' ? '复核数字输入框及预期值' : '核对新反馈或满足条件后的提交点击') : tree ? (treeStep()?.stage === 'expand' ? '核对唯一分支展开和原有节点顺序' : '核对目标行的可信点击') : region ? (regionStep()?.wheel ? '复核原区域的滚动终点和滚轮事件' : '复查滚动终点并核对指定按钮上的可信点击') : menu ? (menuStep()?.stage === 'select' ? '核对菜单项激活事件' : '确认下一层菜单已展开') : panel ? (step ? '核对面板内指定按钮的可信点击' : '确认原面板组切换到指定状态') : dialog ? (dialog.close ? '核对原对话框已关闭且没有替代弹窗' : '在对话框的原按钮上核对可信点击') : highlight ? (end ? '回读完整选区及起止位置' : '核对原选区和按钮点击事件') : placement ? (end ? '核对完整包含关系和其他对象位置' : '核对提交按钮上的可信点击') : reorder ? (end ? '复核插入位置和整组节点顺序' : '核对已排序列表及提交事件') : calendar ? '确认月份变化、日期回读或独立提交事件' : range ? (change() ? '逐次核对目标值变化并确认其余控件保持不变' : '提交前复验全部控件的读数') : spatial ? (!placing() ? '观察指定按钮上的真实点击' : '核对轨迹、图形位置和实际渲染变化') : pages ? '复核页面变化或观察唯一目标上的点击' : scrolling() ? '复核当前位置、字段身份和可见区域' : inspecting() ? '核对各字段的最终值并保留草稿' : focus ? '观察聚焦事件并核对焦点是否保留' : typing() ? '精确回读目标值并验证整张表的其他字段' : sequence && step + 1 < sequence.length ? '观察本次点击并核对下一个按钮' : field() !== undefined ? '核对整组选择状态和其余控件身份' : navigation ? '确认面板已选中并显示' : expectedStatus ? '点击后核对新出现的状态' : '在原节点上观察到一次点击事件',
                },
                uncertain: false, degraded: false,
            };
        },
        async activate(beforeSend, guard) {
            if (!offered || consumed || !allowed())
                return 'refused';
            if ((region || tree || numeric || suggestion) && approved !== prepared)
                return 'refused';
            if (run && (approved !== prepared || (run.binding?.required ?? 2) > maxSteps))
                return 'refused';
            approved = undefined;
            consumed = true;
            if (serial || card || mark) {
                const finding = visualStep().finding, turn = finding.cards, choice = finding.mark;
                const entry = { step, hidden: choice ? false : turn ? turn.stage !== 'submit' : finding.order.hidden,
                    ...(choice ? { stage: choice.stage, index: choice.index } : {}),
                    ...(turn ? { stage: turn.stage, index: turn.index, seen: turn.seen } : {}), event: 'not_sent', verified: false };
                visualEvents.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard());
                const outcome = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired visual action');
                    beforeSend();
                    entry.event = receipt = 'uncertain';
                }, state?.preflight, fresh);
                const proof = entry.mouse = prepared.mouse;
                const observed = outcome === 'observed' && proof?.stage === 'verified' && proof.trusted_click &&
                    proof.press === 'acknowledged' && proof.release === 'normal' && proof.release_acknowledged;
                entry.event = observed ? 'observed' : outcome === 'refused' ? 'not_sent' : 'uncertain';
                if (!observed) {
                    if (entry.event === 'uncertain')
                        await state?.reconcile();
                    return entry.event === 'not_sent' ? 'refused' : 'uncertain';
                }
                if (serial ? step + 1 === serial.count : (turn ?? choice)?.stage === 'submit') {
                    entry.verified = complete = true;
                    receipt = 'observed';
                    return 'observed';
                }
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                entry.verified = true;
                consumed = offered = false;
                return 'advanced';
            }
            if (numeric || suggestion) {
                const active = feedbackStep();
                const { round } = active;
                const entry = { stage: round.stage, ...('attempt' in round ? { attempt: round.attempt } : {}), event: 'not_sent', verified: false };
                feedbackLog.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard());
                const result = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired feedback step');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (round.stage === 'submit' || round.stage === 'check' || round.stage === 'choose' && !suggestion?.submit)
                        receipt = 'uncertain';
                }, state?.preflight, fresh);
                const m = entry.mouse = prepared.mouse;
                const observed = result === 'observed' && (round.stage === 'write' || m?.trusted_click && m.stage === 'verified' &&
                    m.pointer_type === (active.touch ? 'touch' : undefined) &&
                    m.press === 'acknowledged' && m.release === 'normal' && m.release_acknowledged);
                entry.event = observed ? 'observed' : result === 'refused' ? 'not_sent' : 'uncertain';
                if (!observed) {
                    feedbackStop = result === 'refused' ? 'refused' : 'uncertain';
                    if (result === 'refused')
                        return 'refused';
                    await state?.reconcile();
                    return 'uncertain';
                }
                const next = await prepared.followUp?.().catch(() => undefined);
                if (active.reread)
                    entry.read_repeated = true;
                if (active.response)
                    entry.feedback = active.response;
                if (!next?.confirmed || performance.now() >= deadline) {
                    feedbackStop = performance.now() >= deadline ? 'expired' : active.reason ?? 'unconfirmed';
                    await state?.reconcile();
                    return 'incomplete';
                }
                if (!next.next) {
                    if (round.stage !== 'check' && round.stage !== 'submit' && !(round.stage === 'choose' && suggestion && !suggestion.submit))
                        return 'incomplete';
                    entry.verified = complete = true;
                    receipt = 'observed';
                    return 'observed';
                }
                receipt = 'not_sent';
                if (state && !await state.advance(step)) {
                    feedbackStop = 'checkpoint';
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed()) {
                    feedbackStop = state?.report().step_count !== undefined ? 'checkpoint' :
                        step + (feedbackStep()?.minimum ?? 0) > maxSteps ? 'budget' : 'unconfirmed';
                    return 'incomplete';
                }
                entry.verified = true;
                consumed = offered = false;
                return 'advanced';
            }
            if (tree) {
                const { stage, depth, visible } = treeStep();
                const last = stage === 'select';
                const entry = { stage, depth, visible, event: 'not_sent', verified: false };
                branches.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard());
                const result = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired tree action');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (last)
                        receipt = 'uncertain';
                }, state?.preflight, fresh);
                const m = entry.mouse = prepared.mouse;
                const observed = result === 'observed' && m?.trusted_click && m.stage === 'verified' &&
                    m.press === 'acknowledged' && m.release === 'normal' && m.release_acknowledged;
                entry.event = observed ? 'observed' : result === 'refused' ? 'not_sent' : 'uncertain';
                if (last)
                    receipt = entry.event;
                if (!observed) {
                    if (result === 'refused')
                        return 'refused';
                    await state?.reconcile();
                    return 'uncertain';
                }
                if (last) {
                    entry.verified = complete = true;
                    return 'observed';
                }
                if (state && !await state.advance(step))
                    return 'incomplete';
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                entry.verified = true;
                consumed = offered = false;
                return 'advanced';
            }
            if (region) {
                const here = regionStep();
                const last = step + 1 === here.plan.steps;
                const fresh = () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard());
                const result = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired scroll action');
                    beforeSend();
                    if (last)
                        receipt = 'uncertain';
                }, state?.preflight, fresh);
                const w = here.wheel, m = prepared.mouse;
                if (w)
                    wheels.push(w);
                const observed = result === 'observed' && (w ? w.verified && w.sent && w.acknowledged && w.settled :
                    m?.trusted_click && m.stage === 'verified' && m.press === 'acknowledged' && m.release === 'normal' && m.release_acknowledged);
                if (!observed) {
                    if (result === 'refused')
                        return 'refused';
                    await state?.reconcile();
                    return 'uncertain';
                }
                if (last) {
                    complete = true;
                    receipt = 'observed';
                    return 'observed';
                }
                if (state && !await state.advance(step))
                    return 'incomplete';
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                consumed = offered = false;
                return 'advanced';
            }
            if (menu) {
                const { stage } = menuStep();
                const last = stage === 'select';
                const entry = { stage, event: 'not_sent', verified: false };
                menuEntries.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard());
                const outcome = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired menu action');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (last)
                        receipt = 'uncertain';
                }, state?.preflight, fresh);
                if (prepared.mouse)
                    entry.press = prepared.mouse.press;
                if (menu.radial && outcome === 'observed') {
                    if (prepared.mouse?.trusted_mouseup)
                        entry.activation = 'mouseup';
                    else if (prepared.mouse?.trusted_click)
                        entry.activation = 'click';
                }
                entry.event = outcome === 'refused' ? 'not_sent' : outcome;
                if (last)
                    receipt = entry.event;
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (last) {
                    entry.verified = complete = true;
                    return 'observed';
                }
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                entry.verified = true;
                consumed = offered = false;
                return 'advanced';
            }
            if (panel) {
                const last = step + 1 === panelSteps;
                const entry = { index: step, event: 'not_sent', verified: false, point: prepared.proof.point };
                panelEvents.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard());
                const result = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired panel action');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (last)
                        receipt = 'uncertain';
                }, state?.preflight, fresh);
                const mouse = entry.mouse = prepared.mouse;
                const trusted = mouse?.stage === 'verified' && mouse.press === 'acknowledged' && mouse.release === 'normal' &&
                    mouse.release_acknowledged && mouse.trusted_click;
                const outcome = result === 'observed' && !trusted ? 'uncertain' : result;
                entry.event = outcome === 'refused' ? 'not_sent' : outcome;
                if (last)
                    receipt = entry.event;
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (step === 0) {
                    const next = await prepared.followUp?.().catch(() => undefined);
                    entry.verified = !!next?.confirmed;
                    if (!entry.verified || !next || performance.now() >= deadline || (last ? !!next.next : !next.next)) {
                        await state?.reconcile();
                        return 'incomplete';
                    }
                    if (next.next) {
                        if (state && !await state.advance(step))
                            return 'incomplete';
                        prepared = next.next;
                        step++;
                        consumed = offered = false;
                        return allowed() ? 'advanced' : 'incomplete';
                    }
                }
                entry.verified = complete = true;
                return 'observed';
            }
            if (highlight || placement || reorder) {
                const live = dragStep(), move = (orderStep() ?? placeStep())?.plan.moves[step], last = step + 1 === live.plan.steps;
                const entry = { ...(move ? { from: move.from, to: move.to } : {}), event: 'not_sent', ...live.log() };
                orderEntries.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh());
                const outcome = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired pointer step');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (last)
                        receipt = 'uncertain';
                }, state?.preflight, fresh, guard);
                Object.assign(entry, live.log());
                entry.event = outcome === 'refused' ? 'not_sent' : outcome;
                if (last)
                    receipt = entry.event;
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (last) {
                    complete = true;
                    return 'observed';
                }
                if (state && !await state.advance(step))
                    return 'incomplete';
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                consumed = offered = false;
                return 'advanced';
            }
            if (calendar) {
                const { stage, remaining } = dateStep();
                const entry = { stage, remaining, event: 'not_sent', verified: false };
                dateEntries.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh());
                const outcome = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired calendar offer');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (stage === 'submit')
                        receipt = 'uncertain';
                }, state?.preflight, fresh, guard);
                entry.event = outcome === 'refused' ? 'not_sent' : outcome;
                if (stage === 'submit')
                    receipt = entry.event;
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (stage === 'submit') {
                    entry.verified = complete = true;
                    return 'observed';
                }
                if (stage === 'pick' && state && !await state.advance(0))
                    return 'incomplete';
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                entry.verified = true;
                consumed = offered = false;
                return 'advanced';
            }
            if (range && binding) {
                const current = rangeBinding(prepared, range, label);
                const move = current.plan.changes[step];
                const entry = { index: step, kind: prepared.proof.kind, event: 'not_sent', attempted: 0, verified: 0,
                    ...(move?.key ? { requested: move.count } : {}) };
                rangeEntries.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh());
                const outcome = await prepared.activate(() => {
                    if (!fresh())
                        throw Error('Expired range step');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (!move)
                        receipt = 'uncertain';
                }, state?.preflight, fresh, guard);
                entry.attempted = current.attempted;
                entry.verified = current.completed;
                entry.event = outcome === 'refused' ? 'not_sent' : outcome;
                if (!move)
                    receipt = entry.event;
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (!move) {
                    complete = true;
                    return 'observed';
                }
                if (state && !await state.advance(step))
                    return 'incomplete';
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                consumed = offered = false;
                return 'advanced';
            }
            if (placing()) {
                const outcome = await prepared.activate(() => {
                    if (performance.now() >= deadline || state && !state.fresh())
                        throw new Error('Expired gesture');
                    beforeSend();
                }, state?.preflight, () => performance.now() < deadline && (!state || state.fresh()) && (!guard || guard()), () => performance.now() < deadline && (!guard || guard()));
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (state && !await state.advance(0))
                    return 'incomplete';
                const next = await prepared.followUp?.().catch(() => undefined);
                if (!next?.confirmed || !next.next || performance.now() >= deadline)
                    return 'incomplete';
                prepared = next.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                consumed = offered = false;
                return 'advanced';
            }
            if (pages) {
                const { stage, page, remaining } = prepared.pageStep;
                if (step + remaining > maxSteps)
                    return 'refused';
                const entry = { stage, page, event: 'not_sent', verified: false };
                pageEntries.push(entry);
                const fresh = () => performance.now() < deadline && (!state || state.fresh());
                const outcome = await prepared.activate(() => {
                    if (!fresh())
                        throw new Error('Expired page action');
                    beforeSend();
                    entry.event = 'uncertain';
                    if (stage === 'open')
                        receipt = 'uncertain';
                }, state?.preflight, fresh);
                entry.event = outcome === 'refused' ? 'not_sent' : outcome;
                if (stage === 'open')
                    receipt = entry.event;
                if (outcome !== 'observed') {
                    if (outcome === 'uncertain')
                        await state?.reconcile();
                    return outcome;
                }
                if (stage === 'open') {
                    entry.verified = complete = true;
                    return 'observed';
                }
                const result = await prepared.followUp?.().catch(() => undefined);
                if (!result?.confirmed || !result.next || performance.now() >= deadline || !pageBinding(result.next, pages)) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                prepared = result.next;
                step++;
                if (!allowed())
                    return 'incomplete';
                entry.verified = true;
                if (step + prepared.pageStep.remaining > maxSteps)
                    return 'incomplete';
                consumed = offered = false;
                return 'advanced';
            }
            const button = sequence ? { index: step, event: 'not_sent', next_bound: false } : undefined;
            const intermediate = !!sequence && step + 1 < sequence.length;
            if (button) {
                if (prepared.proof.point)
                    button.point = prepared.proof.point;
                if (prepared.repositioned)
                    button.repositioned = prepared.repositioned;
                buttons.push(button);
            }
            const nav = prepared.proof.navigation;
            if (run && guard && !guard())
                return 'refused';
            const attempt = run?.begin(step, nav?.index);
            const entry = nav && !run ? { index: nav.index, event: 'not_sent', verified: false } : undefined;
            if (entry)
                switches.push(entry);
            const advancing = !!nav || scrolling() || field() !== undefined;
            const dispatched = await prepared.activate(() => {
                if (performance.now() >= deadline || state && !state.fresh() || run && guard && !guard())
                    throw new Error('Browser action expired');
                beforeSend();
                if (button)
                    button.event = 'uncertain';
                if (attempt)
                    attempt.sent();
                else if (entry)
                    entry.event = 'uncertain';
                else if (!intermediate)
                    receipt = 'uncertain';
            }, state?.preflight, () => performance.now() < deadline && (!state || state.fresh()) &&
                (!guard || !run && (!native || !sequence && !dialog && !figure && !spatial) || guard()));
            const proof = prepared.mouse;
            const outcome = dispatched === 'observed' && native && !typing() && !slot() && (proof?.stage !== 'verified' ||
                proof.press !== 'acknowledged' || proof.release !== 'normal' || !proof.release_acknowledged || !proof.trusted_click)
                ? 'uncertain' : dispatched;
            const event = outcome === 'refused' ? 'not_sent' : outcome;
            if (button) {
                button.event = event;
                if (event === 'observed' && step > 0)
                    button.interval_ms = prepared.intervalMs;
                if (proof)
                    button.mouse = proof;
            }
            if (attempt)
                attempt.finish(outcome);
            else if (entry)
                entry.event = event;
            else if (!intermediate)
                receipt = event;
            if (outcome !== 'observed') {
                if (outcome === 'uncertain' && !entry)
                    await state?.reconcile();
                return outcome;
            }
            if (intermediate && button) {
                if (state && !await state.advance(step))
                    return 'incomplete';
                const result = await prepared.followUp?.().catch(() => undefined);
                const next = result?.next;
                if (!result?.confirmed || !next || next.proof.kind !== 'button' ||
                    native && (next.inputMode !== 'native' || !next.proof.point) ||
                    next.proof.sequenceIndex !== step + 1 || next.proof.navigation || next.proof.form ||
                    performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
                button.next_bound = true;
                prepared = next;
                step++;
                consumed = offered = false;
                return 'advanced';
            }
            if (focus) {
                const result = await prepared.followUp?.().catch(() => undefined);
                if (!result?.confirmed || result.next || performance.now() >= deadline ||
                    !(prepared.focusResult === 'held' || focus.mode === 'event' && prepared.focusResult === 'released')) {
                    await state?.reconcile();
                    return 'incomplete';
                }
            }
            if (dialog?.close) {
                const result = await prepared.followUp?.().catch(() => undefined);
                if (!result?.confirmed || result.next || performance.now() >= deadline) {
                    await state?.reconcile();
                    return 'incomplete';
                }
            }
            if (advancing || expectedStatus) {
                const result = await prepared.followUp?.().catch(() => undefined);
                if (!result?.confirmed || performance.now() >= deadline) {
                    if (!entry)
                        await state?.reconcile();
                    return 'incomplete';
                }
                if (advancing) {
                    attempt?.confirm();
                    if (entry)
                        entry.verified = true;
                    if (field() !== undefined && (text || formPlan) && state &&
                        !await state.advance(currentEdit().at))
                        return 'incomplete';
                    if (!result.next) {
                        if (nav)
                            stopped = result.missing ? 'target_not_seen' : 'unconfirmed';
                        return 'incomplete';
                    }
                    if (nav && choices) {
                        if (!run || !result.next.proof.form || result.next.proof.navigation || run.binding ||
                            !formScopeMatches(result.next, query, first)) {
                            stopped = 'unconfirmed';
                            return 'incomplete';
                        }
                        if (run.bindAfterPanel(result.next.proof.form) > maxSteps) {
                            stopped = 'insufficient_steps';
                            return 'incomplete';
                        }
                    }
                    prepared = result.next;
                    step++;
                    if (run && !allowed())
                        return 'incomplete';
                    consumed = offered = false;
                    return 'advanced';
                }
                statusVerified = true;
            }
            if (attempt)
                attempt.confirm();
            else
                complete = true;
            return 'observed';
        },
    };
}
